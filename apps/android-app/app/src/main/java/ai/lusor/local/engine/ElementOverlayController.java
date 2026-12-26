package ai.lusor.local.engine;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Non-touchable TYPE_ACCESSIBILITY_OVERLAY window that draws bounding boxes and
 * index pills for interactive UI nodes from the active tree. Disabled by default.
 */
public final class ElementOverlayController {

    private static final int MAX_BOXES = 150;
    private static final long DEFAULT_WAIT_TIMEOUT_MS = 3_000L;
    private static final int MAX_ENABLE_REACQUIRE_ATTEMPTS = 2;

    private static final class Box {
        final int index;
        final Rect rect;
        final int color;

        Box(int index, Rect rect, int color) {
            this.index = index;
            this.rect = rect;
            this.color = color;
        }
    }

    interface Host {
        boolean isOnMainThread();
        boolean postToMain(Runnable task);
        Object attachView();
        void detachView(Object view);
        void updateBoxes(Object view, List<Box> boxes);
        void onStateChanged();
        default void onCleanupError(Throwable error) {}
    }

    private static final class AndroidHost implements Host {
        private final AccessibilityService service;
        private final WindowManager windowManager;
        private final Handler main;

        AndroidHost(AccessibilityService service, Handler main) {
            this.service = service;
            this.windowManager = service.getSystemService(WindowManager.class);
            this.main = main;
        }

        @Override
        public boolean isOnMainThread() {
            Looper mainLooper = main.getLooper();
            return mainLooper != null && Looper.myLooper() == mainLooper;
        }

        @Override
        public boolean postToMain(Runnable task) {
            return main.post(task);
        }

        @Override
        public Object attachView() {
            if (windowManager == null) {
                throw new IllegalStateException("window manager unavailable for element overlay");
            }
            OverlayView view = new OverlayView(service);
            WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                            | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                            | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                            | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                    PixelFormat.TRANSLUCENT);
            params.gravity = Gravity.TOP | Gravity.START;
            try {
                windowManager.addView(view, params);
            } catch (Throwable t) {
                throw new IllegalStateException("failed to attach element overlay: " + t.getMessage(), t);
            }
            return view;
        }

        @Override
        public void detachView(Object view) {
            if (!(view instanceof View)) return;
            if (windowManager == null) {
                throw new IllegalStateException("window manager unavailable for element overlay");
            }
            try {
                windowManager.removeViewImmediate((View) view);
            } catch (IllegalArgumentException alreadyDetached) {
                // INVARIANT: WindowManager throws IllegalArgumentException when the view is already detached.
            } catch (Throwable t) {
                throw new IllegalStateException("failed to remove element overlay: " + t.getMessage(), t);
            }
        }

        @Override
        public void updateBoxes(Object view, List<Box> boxes) {
            if (view instanceof OverlayView) {
                ((OverlayView) view).setBoxes(boxes);
            }
        }

        @Override
        public void onStateChanged() {
            EngineController.notifyStateChanged();
        }

        @Override
        public void onCleanupError(Throwable error) {
            try {
                android.util.Log.w("ElementOverlay", "async overlay cleanup failed", error);
            } catch (Throwable ignored) {
            }
        }
    }

    private static final class EnableRequest {
        final long seq;
        final long epoch;
        final EngineController.MutationAdmission admission;
        final Thread callerThread;
        boolean aborted;
        boolean superseded;
        boolean reusedExistingView;

        EnableRequest(
                long seq,
                long epoch,
                EngineController.MutationAdmission admission,
                Thread callerThread) {
            this.seq = seq;
            this.epoch = epoch;
            this.admission = admission;
            this.callerThread = callerThread;
        }
    }

    private static final class DisableRequest {
        final long seq;
        final EngineController.MutationAdmission admission;
        final Thread callerThread;
        boolean aborted;

        DisableRequest(
                long seq,
                EngineController.MutationAdmission admission,
                Thread callerThread) {
            this.seq = seq;
            this.admission = admission;
            this.callerThread = callerThread;
        }
    }

    private final Host host;
    private final long waitTimeoutMs;
    private final Object stateLock = new Object();
    private final List<EnableRequest> activeEnables = new ArrayList<>();
    private final List<DisableRequest> pendingDisables = new ArrayList<>();
    private long opSeq;
    private long enableEpoch;
    private boolean desiredEnabled;
    private boolean committedDesired;
    private long committedSeq;
    private long lastAppliedDisableSeq;
    private long pendingDisableToken;
    // INVARIANT: attached, attachedToken, attachInFlight, inFlightAttachToken,
    // detachingView, detachingToken, pendingDisableToken, and overlayView track
    // main-thread WindowManager attachment; isEnabled() publishes attachment.
    private volatile boolean attached;
    private long attachedToken;
    private boolean attachInFlight;
    private long inFlightAttachToken;
    private Thread attachThread;
    private Object detachingView;
    private long detachingToken;
    private Thread detachingThread;
    private Object overlayView;

    public ElementOverlayController(AccessibilityService service) {
        this(service, new Handler(Looper.getMainLooper()), DEFAULT_WAIT_TIMEOUT_MS);
    }

    ElementOverlayController(AccessibilityService service, Handler main, long waitTimeoutMs) {
        this(new AndroidHost(service, main), waitTimeoutMs);
    }

    ElementOverlayController(Host host, long waitTimeoutMs) {
        this.host = host;
        this.waitTimeoutMs = Math.max(1L, waitTimeoutMs);
    }

    public boolean isEnabled() {
        return attached;
    }

    public void setEnabled(boolean nextEnabled) {
        setEnabled(nextEnabled, null);
    }

    public void setEnabled(boolean nextEnabled, EngineController.MutationAdmission admission) {
        if (!nextEnabled) {
            disableSync(true, admission);
            return;
        }
        checkAdmittedOrThrow(admission, "attaching");
        final EnableRequest req;
        synchronized (stateLock) {
            checkAdmittedOrThrow(admission, "attaching");
            if (attached
                    && overlayView != null
                    && overlayView != detachingView
                    && detachingView == null
                    && committedDesired
                    && desiredEnabled
                    && pendingDisableToken == 0L
                    && !hasLivePendingDisableAfterLocked(committedSeq)) {
                return;
            }
            desiredEnabled = true;
            long seq = ++opSeq;
            req = new EnableRequest(seq, enableEpoch, admission, Thread.currentThread());
            activeEnables.add(req);
        }
        long deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(waitTimeoutMs);
        for (int attempt = 0; ; attempt++) {
            boolean allowReacquire = attempt < MAX_ENABLE_REACQUIRE_ATTEMPTS;
            if (host.isOnMainThread()) {
                try {
                    attachOnMainOrThrow(req);
                } catch (Throwable t) {
                    finishEnableAborted(req, true);
                    if (t instanceof RuntimeException) throw (RuntimeException) t;
                    throw new IllegalStateException("failed to attach element overlay: " + t.getMessage(), t);
                }
            } else {
                long remainingNs = deadlineNs - System.nanoTime();
                if (attempt > 0 && remainingNs <= 0L) {
                    finishEnableAborted(req, true);
                    if (admission != null && !admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    throw new IllegalStateException("timed out attaching element overlay");
                }
                CountDownLatch done = new CountDownLatch(1);
                AtomicReference<Throwable> err = new AtomicReference<>();
                if (!host.postToMain(() -> {
                    try {
                        attachOnMainOrThrow(req);
                    } catch (Throwable t) {
                        err.set(t);
                    } finally {
                        done.countDown();
                    }
                })) {
                    finishEnableAborted(req, false);
                    throw new IllegalStateException("main looper unavailable for element overlay");
                }
                try {
                    long awaitNs = attempt == 0
                            ? TimeUnit.MILLISECONDS.toNanos(waitTimeoutMs)
                            : Math.max(1L, deadlineNs - System.nanoTime());
                    if (!done.await(awaitNs, TimeUnit.NANOSECONDS)) {
                        finishEnableAborted(req, true);
                        if (admission != null && !admission.isAdmitted()) {
                            throw new EngineController.ServerStoppedException();
                        }
                        throw new IllegalStateException("timed out attaching element overlay");
                    }
                } catch (InterruptedException e) {
                    finishEnableAborted(req, true);
                    Thread.currentThread().interrupt();
                    if (admission != null && !admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    throw new IllegalStateException("interrupted attaching element overlay", e);
                }
                Throwable t = err.get();
                if (t != null) {
                    finishEnableAborted(req, true);
                    if (t instanceof RuntimeException) throw (RuntimeException) t;
                    throw new IllegalStateException("failed to attach element overlay: " + t.getMessage(), t);
                }
            }
            if (!finishEnableAttempt(req, allowReacquire)) {
                return;
            }
        }
    }

    public void updateFromCapture(JSONObject capture) {
        if (!isEnabled() || capture == null) return;
        final long token;
        synchronized (stateLock) {
            if (!attached || !desiredEnabled || pendingDisableToken != 0L
                    || detachingView != null || overlayView == null) {
                return;
            }
            token = attachedToken;
        }
        List<Box> boxes = extractBoxes(capture);
        host.postToMain(() -> {
            Object v;
            synchronized (stateLock) {
                if (!attached || !desiredEnabled || pendingDisableToken != 0L
                        || detachingView != null || attachedToken != token || overlayView == null) {
                    return;
                }
                v = overlayView;
            }
            host.updateBoxes(v, boxes);
        });
    }

    public void detach() {
        disableSync(false, null);
    }

    private void disableSync(boolean throwOnIncomplete, EngineController.MutationAdmission admission) {
        final DisableRequest dReq;
        final long disableSeq;
        if (admission != null) {
            checkAdmittedOrThrow(admission, "removing");
            synchronized (stateLock) {
                checkAdmittedOrThrow(admission, "removing");
                if (!attached
                        && !attachInFlight
                        && detachingView == null
                        && pendingDisableToken == 0L
                        && !desiredEnabled
                        && activeEnables.isEmpty()) {
                    return;
                }
                disableSeq = ++opSeq;
                dReq = new DisableRequest(disableSeq, admission, Thread.currentThread());
                pendingDisables.add(dReq);
            }
        } else {
            synchronized (stateLock) {
                desiredEnabled = false;
                committedDesired = false;
                enableEpoch++;
                disableSeq = ++opSeq;
                lastAppliedDisableSeq = Math.max(lastAppliedDisableSeq, disableSeq);
                if (overlayView != null) {
                    pendingDisableToken = attachedToken;
                }
                if (!attached && !attachInFlight && detachingView == null && pendingDisableToken == 0L) {
                    return;
                }
            }
            dReq = null;
        }
        if (host.isOnMainThread()) {
            try {
                removeOnMain(dReq, disableSeq);
            } catch (RuntimeException e) {
                if (throwOnIncomplete) throw e;
                return;
            }
            if (throwOnIncomplete && isDisableIncomplete(disableSeq)) {
                throw new IllegalStateException("failed to remove element overlay");
            }
            return;
        }
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<Throwable> err = new AtomicReference<>();
        if (!host.postToMain(() -> {
            try {
                removeOnMain(dReq, disableSeq);
            } catch (Throwable t) {
                err.set(t);
            } finally {
                done.countDown();
            }
        })) {
            abortPendingDisable(dReq);
            if (throwOnIncomplete && isDisableIncomplete(disableSeq)) {
                throw new IllegalStateException("main looper unavailable to remove element overlay");
            }
            return;
        }
        try {
            if (!done.await(waitTimeoutMs, TimeUnit.MILLISECONDS)) {
                abortPendingDisable(dReq);
                if (throwOnIncomplete) {
                    if (admission != null && !admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    if (isDisableIncomplete(disableSeq)) {
                        throw new IllegalStateException("timed out removing element overlay");
                    }
                }
                return;
            }
        } catch (InterruptedException e) {
            abortPendingDisable(dReq);
            Thread.currentThread().interrupt();
            if (throwOnIncomplete) {
                if (admission != null && !admission.isAdmitted()) {
                    throw new EngineController.ServerStoppedException();
                }
                if (isDisableIncomplete(disableSeq)) {
                    throw new IllegalStateException("interrupted removing element overlay", e);
                }
            }
            return;
        }
        Throwable t = err.get();
        if (t != null && throwOnIncomplete) {
            if (t instanceof RuntimeException) throw (RuntimeException) t;
            throw new IllegalStateException("failed to remove element overlay: " + t.getMessage(), t);
        }
        if (throwOnIncomplete && isDisableIncomplete(disableSeq)) {
            throw new IllegalStateException("failed to remove element overlay");
        }
    }

    private void abortPendingDisable(DisableRequest dReq) {
        if (dReq == null) return;
        synchronized (stateLock) {
            dReq.aborted = true;
            pendingDisables.remove(dReq);
        }
    }

    private boolean isDisableIncomplete(long disableSeq) {
        synchronized (stateLock) {
            if (committedDesired && committedSeq > disableSeq) {
                return false;
            }
            if (overlayView != null && attachedToken <= disableSeq) {
                return true;
            }
            if (attachInFlight && inFlightAttachToken <= disableSeq) {
                return true;
            }
            if (detachingView != null && detachingToken <= disableSeq) {
                return true;
            }
            if (hasLiveEnableAtOrBeforeLocked(disableSeq)) {
                return true;
            }
            return pendingDisableToken != 0L
                    && pendingDisableToken <= disableSeq
                    && (attached || attachInFlight || detachingView != null);
        }
    }

    private boolean finishEnableAttempt(EnableRequest req, boolean allowReacquire) {
        boolean postCleanup = false;
        RuntimeException failure = null;
        synchronized (stateLock) {
            if (req.superseded || req.seq <= lastAppliedDisableSeq || req.seq < committedSeq) {
                activeEnables.remove(req);
                postCleanup = reconcileOrphanedEnableLocked(true);
            } else if (req.epoch != enableEpoch || !desiredEnabled) {
                activeEnables.remove(req);
                if (req.admission != null && !req.admission.isAdmitted()) {
                    failure = new EngineController.ServerStoppedException();
                } else if (Thread.currentThread().isInterrupted()) {
                    failure = new IllegalStateException("interrupted attaching element overlay");
                }
                postCleanup = reconcileOrphanedEnableLocked(true);
            } else if (req.admission != null && !req.admission.isAdmitted()) {
                req.aborted = true;
                activeEnables.remove(req);
                failure = new EngineController.ServerStoppedException();
                postCleanup = reconcileOrphanedEnableLocked(true);
            } else if (Thread.currentThread().isInterrupted()) {
                req.aborted = true;
                activeEnables.remove(req);
                failure = new IllegalStateException("interrupted attaching element overlay");
                postCleanup = reconcileOrphanedEnableLocked(true);
            } else if (!attached || overlayView == null || overlayView == detachingView) {
                if (hasLivePendingDisableAfterLocked(req.seq)) {
                    req.superseded = true;
                    activeEnables.remove(req);
                    postCleanup = reconcileOrphanedEnableLocked(true);
                } else if (allowReacquire && req.reusedExistingView) {
                    // INVARIANT: Keep the enable active so an older disable retiring a
                    // reused view token cannot defeat a newer admitted enable before commit.
                    req.reusedExistingView = false;
                    return true;
                } else {
                    req.aborted = true;
                    activeEnables.remove(req);
                    failure = new IllegalStateException("failed to attach element overlay");
                    postCleanup = reconcileOrphanedEnableLocked(true);
                }
            } else {
                activeEnables.remove(req);
                if (attachedToken < req.seq || pendingDisableToken != 0L) {
                    attachedToken = Math.max(attachedToken, req.seq);
                    pendingDisableToken = 0L;
                }
                committedDesired = true;
                committedSeq = Math.max(committedSeq, req.seq);
            }
        }
        if (postCleanup) {
            postAsyncCleanup();
        }
        if (failure != null) {
            throw failure;
        }
        return false;
    }

    private void finishEnableAborted(EnableRequest req, boolean allowCleanupPost) {
        boolean postCleanup = false;
        synchronized (stateLock) {
            req.aborted = true;
            activeEnables.remove(req);
            postCleanup = reconcileOrphanedEnableLocked(allowCleanupPost);
        }
        if (postCleanup) {
            postAsyncCleanup();
        }
    }

    private boolean reconcileOrphanedEnableLocked(boolean allowCleanupPost) {
        if (!committedDesired
                && desiredEnabled
                && !hasEligibleLiveEnableInEpochLocked(enableEpoch)) {
            desiredEnabled = false;
            enableEpoch++;
            opSeq++;
            if (overlayView != null) {
                pendingDisableToken = attachedToken;
            }
            return allowCleanupPost && (overlayView != null || attachInFlight);
        }
        return false;
    }

    private void postAsyncCleanup() {
        if (!host.postToMain(this::runAsyncCleanupOnMain)) {
            synchronized (stateLock) {
                if (overlayView != null && !committedDesired) {
                    pendingDisableToken = attachedToken;
                }
            }
        }
    }

    private void runAsyncCleanupOnMain() {
        try {
            removeOnMain(null, 0L);
        } catch (Throwable t) {
            host.onCleanupError(t);
        }
    }

    private void removeOnMain(DisableRequest dReq, long disableSeq) {
        Object v;
        long tokenToRemove;
        synchronized (stateLock) {
            try {
                if (dReq != null) {
                    if (dReq.admission != null && !dReq.admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    if (dReq.aborted || dReq.callerThread.isInterrupted()) {
                        throw new IllegalStateException("interrupted removing element overlay");
                    }
                }

                long deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(waitTimeoutMs);
                while ((detachingView != null && detachingThread != Thread.currentThread())
                        || (attachInFlight && attachThread != Thread.currentThread())) {
                    if (dReq != null) {
                        if (dReq.admission != null && !dReq.admission.isAdmitted()) {
                            throw new EngineController.ServerStoppedException();
                        }
                        if (dReq.aborted || dReq.callerThread.isInterrupted()) {
                            throw new IllegalStateException("interrupted removing element overlay");
                        }
                    }
                    long remainingMs = TimeUnit.NANOSECONDS.toMillis(deadlineNs - System.nanoTime());
                    if (remainingMs <= 0L) {
                        throw new IllegalStateException("timed out removing element overlay");
                    }
                    try {
                        stateLock.wait(Math.min(remainingMs, 50L));
                    } catch (InterruptedException ie) {
                        Thread.currentThread().interrupt();
                        throw new IllegalStateException("interrupted removing element overlay", ie);
                    }
                }

                if (dReq != null) {
                    if (dReq.admission != null && !dReq.admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    if (dReq.aborted || dReq.callerThread.isInterrupted()) {
                        throw new IllegalStateException("interrupted removing element overlay");
                    }
                    if (committedDesired && committedSeq > dReq.seq) {
                        return;
                    }
                    lastAppliedDisableSeq = Math.max(lastAppliedDisableSeq, dReq.seq);
                    if (!hasLiveEnableAfterLocked(dReq.seq)) {
                        desiredEnabled = false;
                        committedDesired = false;
                        enableEpoch++;
                    } else {
                        committedDesired = false;
                    }
                    if (overlayView != null && attachedToken <= dReq.seq) {
                        pendingDisableToken = attachedToken;
                    }
                }

                // INVARIANT: Keep a pending disable armed against its original view token until
                // removal succeeds or a newer enable commits, so tentative enables never suppress it.
                boolean pendingForCurrent = pendingDisableToken != 0L
                        && overlayView != null
                        && attachedToken == pendingDisableToken;
                boolean staleForThisDisable = disableSeq > 0L
                        && overlayView != null
                        && attachedToken <= disableSeq
                        && !(committedDesired && committedSeq > disableSeq);
                if (desiredEnabled && !pendingForCurrent && !staleForThisDisable) {
                    return;
                }
                v = overlayView;
                if (v == null) {
                    attached = false;
                    attachedToken = 0L;
                    committedDesired = false;
                    pendingDisableToken = 0L;
                    return;
                }
                if (v == detachingView) {
                    return;
                }
                tokenToRemove = attachedToken;
                detachingView = v;
                detachingToken = tokenToRemove;
                detachingThread = Thread.currentThread();
            } finally {
                if (dReq != null) {
                    pendingDisables.remove(dReq);
                }
            }
        }
        Throwable detachErr = null;
        try {
            host.detachView(v);
        } catch (IllegalArgumentException alreadyDetached) {
        } catch (Throwable t) {
            detachErr = t;
        }
        boolean changed = false;
        synchronized (stateLock) {
            if (detachingView == v && detachingToken == tokenToRemove) {
                detachingView = null;
                detachingToken = 0L;
                detachingThread = null;
            }
            if (detachErr == null && overlayView == v && attachedToken == tokenToRemove) {
                overlayView = null;
                attached = false;
                attachedToken = 0L;
                committedDesired = false;
                if (pendingDisableToken == tokenToRemove) {
                    pendingDisableToken = 0L;
                }
                changed = true;
            } else if (detachErr != null
                    && overlayView == v
                    && attachedToken == tokenToRemove
                    && !committedDesired) {
                pendingDisableToken = tokenToRemove;
            }
            stateLock.notifyAll();
        }
        if (changed) {
            host.onStateChanged();
        }
        if (detachErr != null) {
            throw wrapDetachError(detachErr);
        }
    }

    private void attachOnMainOrThrow(EnableRequest req) {
        synchronized (stateLock) {
            req.reusedExistingView = false;
            if (req.aborted) {
                return;
            }
            if (req.admission != null && !req.admission.isAdmitted()) {
                throw new EngineController.ServerStoppedException();
            }
            if (req.callerThread.isInterrupted()) {
                throw new IllegalStateException("interrupted attaching element overlay");
            }
            if (isSupersededEnableLocked(req)) {
                req.superseded = true;
                return;
            }

            long deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(waitTimeoutMs);
            while ((detachingView != null && detachingThread != Thread.currentThread())
                    || (attachInFlight && attachThread != Thread.currentThread())) {
                if (req.aborted) {
                    return;
                }
                if (req.admission != null && !req.admission.isAdmitted()) {
                    throw new EngineController.ServerStoppedException();
                }
                if (req.callerThread.isInterrupted()) {
                    throw new IllegalStateException("interrupted attaching element overlay");
                }
                if (isSupersededEnableLocked(req)) {
                    req.superseded = true;
                    return;
                }
                long remainingMs = TimeUnit.NANOSECONDS.toMillis(deadlineNs - System.nanoTime());
                if (remainingMs <= 0L) {
                    throw new IllegalStateException("timed out attaching element overlay");
                }
                try {
                    stateLock.wait(Math.min(remainingMs, 50L));
                } catch (InterruptedException ie) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("interrupted attaching element overlay", ie);
                }
            }

            if (req.aborted) {
                return;
            }
            if (req.admission != null && !req.admission.isAdmitted()) {
                throw new EngineController.ServerStoppedException();
            }
            if (req.callerThread.isInterrupted()) {
                throw new IllegalStateException("interrupted attaching element overlay");
            }
            if (isSupersededEnableLocked(req)) {
                req.superseded = true;
                return;
            }

            if (overlayView != null && overlayView != detachingView) {
                req.reusedExistingView = true;
                attached = true;
                return;
            }
            attachInFlight = true;
            inFlightAttachToken = req.seq;
            attachThread = Thread.currentThread();
        }
        Object view;
        try {
            view = host.attachView();
        } catch (Throwable t) {
            synchronized (stateLock) {
                attachInFlight = false;
                inFlightAttachToken = 0L;
                attachThread = null;
                stateLock.notifyAll();
            }
            if (t instanceof RuntimeException) throw (RuntimeException) t;
            throw new IllegalStateException("failed to attach element overlay: " + t.getMessage(), t);
        }
        boolean admitted;
        boolean interrupted;
        boolean superseded;
        boolean shouldCommit;
        synchronized (stateLock) {
            admitted = req.admission == null || req.admission.isAdmitted();
            interrupted = req.aborted || req.callerThread.isInterrupted();
            superseded = isSupersededEnableLocked(req);
            boolean canAttach = overlayView == null || overlayView == detachingView;
            shouldCommit = admitted && !interrupted && !superseded && canAttach;
            if (shouldCommit) {
                overlayView = view;
                attached = true;
                attachedToken = req.seq;
                attachInFlight = false;
                inFlightAttachToken = 0L;
                attachThread = null;
                stateLock.notifyAll();
            } else if (superseded && admitted && !interrupted) {
                req.superseded = true;
            }
        }
        if (!shouldCommit) {
            // INVARIANT: Keep attachInFlight true until rollback detach completes so
            // concurrent disables never observe an idle state while the view is still attached.
            Throwable rollbackErr = null;
            try {
                host.detachView(view);
            } catch (IllegalArgumentException alreadyDetached) {
            } catch (Throwable t) {
                rollbackErr = t;
            }
            boolean statePublished = false;
            synchronized (stateLock) {
                attachInFlight = false;
                inFlightAttachToken = 0L;
                attachThread = null;
                if (rollbackErr != null && (overlayView == null || overlayView == detachingView)) {
                    overlayView = view;
                    attached = true;
                    attachedToken = req.seq;
                    committedDesired = false;
                    pendingDisableToken = req.seq;
                    statePublished = true;
                }
                stateLock.notifyAll();
            }
            if (statePublished) {
                host.onStateChanged();
            }
            if (rollbackErr != null) {
                throw wrapDetachError(rollbackErr);
            }
            if (!admitted) {
                throw new EngineController.ServerStoppedException();
            }
            if (interrupted) {
                throw new IllegalStateException("interrupted attaching element overlay");
            }
            return;
        }
        host.onStateChanged();
    }

    private boolean hasLivePendingDisableAfterLocked(long seq) {
        for (DisableRequest d : pendingDisables) {
            if (d.seq > seq
                    && !d.aborted
                    && !d.callerThread.isInterrupted()
                    && (d.admission == null || d.admission.isAdmitted())) {
                return true;
            }
        }
        return false;
    }

    private boolean isSupersededEnableLocked(EnableRequest req) {
        return req.epoch != enableEpoch
                || !desiredEnabled
                || req.seq <= lastAppliedDisableSeq
                || req.seq < committedSeq
                || hasLivePendingDisableAfterLocked(req.seq);
    }

    private boolean isEligibleLiveEnableLocked(EnableRequest e, long epoch) {
        return e.epoch == epoch
                && !e.aborted
                && !e.superseded
                && e.seq > lastAppliedDisableSeq
                && e.seq >= committedSeq
                && !e.callerThread.isInterrupted()
                && (e.admission == null || e.admission.isAdmitted());
    }

    private boolean hasLiveEnableAfterLocked(long seq) {
        for (EnableRequest e : activeEnables) {
            if (e.seq > seq && isEligibleLiveEnableLocked(e, enableEpoch)) {
                return true;
            }
        }
        return false;
    }

    private boolean hasLiveEnableAtOrBeforeLocked(long seq) {
        for (EnableRequest e : activeEnables) {
            if (e.seq <= seq && isEligibleLiveEnableLocked(e, enableEpoch)) {
                return true;
            }
        }
        return false;
    }

    private boolean hasEligibleLiveEnableInEpochLocked(long epoch) {
        for (EnableRequest e : activeEnables) {
            if (isEligibleLiveEnableLocked(e, epoch)) {
                return true;
            }
        }
        return false;
    }

    private static void checkAdmittedOrThrow(
            EngineController.MutationAdmission admission, String verb) {
        if (admission != null && !admission.isAdmitted()) {
            throw new EngineController.ServerStoppedException();
        }
        if (Thread.currentThread().isInterrupted()) {
            throw new IllegalStateException("interrupted " + verb + " element overlay");
        }
    }

    private static RuntimeException wrapDetachError(Throwable t) {
        if (t instanceof RuntimeException) return (RuntimeException) t;
        return new IllegalStateException("failed to remove element overlay: " + t.getMessage(), t);
    }

    private static List<Box> extractBoxes(JSONObject capture) {
        if (capture == null) return Collections.emptyList();
        JSONArray nodes = capture.optJSONArray("nodes");
        if (nodes == null) return Collections.emptyList();
        List<Box> out = new ArrayList<>();
        int idx = 0;
        for (int i = 0; i < nodes.length() && out.size() < MAX_BOXES; i++) {
            JSONObject n = nodes.optJSONObject(i);
            if (n == null || n.optBoolean("offscreen", false)) continue;
            JSONObject flags = n.optJSONObject("flags");
            if (flags == null) continue;
            boolean clickable = flags.optBoolean("clickable", false);
            boolean scrollable = flags.optBoolean("scrollable", false);
            boolean checkable = flags.optBoolean("checkable", false);
            boolean focusable = flags.optBoolean("focusable", false);
            boolean longClickable = flags.optBoolean("long_clickable", false);
            if (!clickable && !scrollable && !checkable && !focusable && !longClickable) continue;
            JSONObject b = n.optJSONObject("bounds");
            if (b == null) continue;
            int l = b.optInt("left", 0);
            int t = b.optInt("top", 0);
            int r = b.optInt("right", 0);
            int bt = b.optInt("bottom", 0);
            if (r - l <= 4 || bt - t <= 4) continue;
            int color = clickable
                    ? Color.argb(220, 25, 103, 210)
                    : scrollable
                    ? Color.argb(200, 19, 115, 51)
                    : Color.argb(200, 176, 96, 0);
            out.add(new Box(idx++, new Rect(l, t, r, bt), color));
        }
        return out;
    }

    private static final class OverlayView extends View {
        private final Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint pillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final float density;
        private List<Box> boxes = Collections.emptyList();

        OverlayView(Context context) {
            super(context);
            this.density = context.getResources().getDisplayMetrics().density;
            strokePaint.setStyle(Paint.Style.STROKE);
            strokePaint.setStrokeWidth(Math.max(2f, 1.5f * density));
            pillPaint.setStyle(Paint.Style.FILL);
            textPaint.setColor(Color.WHITE);
            textPaint.setTextSize(10f * density);
            textPaint.setFakeBoldText(true);
        }

        void setBoxes(List<Box> next) {
            this.boxes = next == null ? Collections.emptyList() : next;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float padH = 4f * density;
            float padV = 2f * density;
            float radius = 3f * density;
            Paint.FontMetrics fm = textPaint.getFontMetrics();
            float textH = fm.descent - fm.ascent;
            for (Box box : boxes) {
                strokePaint.setColor(box.color);
                canvas.drawRect(box.rect, strokePaint);
                String label = Integer.toString(box.index);
                float tw = textPaint.measureText(label);
                float left = Math.max(0f, box.rect.left);
                float top = Math.max(0f, box.rect.top);
                RectF pill = new RectF(left, top, left + tw + 2f * padH, top + textH + 2f * padV);
                pillPaint.setColor(box.color);
                canvas.drawRoundRect(pill, radius, radius, pillPaint);
                canvas.drawText(label, left + padH, top + padV - fm.ascent, textPaint);
            }
        }
    }
}
