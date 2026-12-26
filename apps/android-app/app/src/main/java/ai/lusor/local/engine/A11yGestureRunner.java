package ai.lusor.local.engine;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.graphics.Path;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.view.Display;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;

import com.lusor.agent.A11yHeldDragPlan;
import com.lusor.agent.LocalEngineBridge;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Executes touch gestures, global actions, and text input through Android's
 * AccessibilityService APIs without extra pre- or post-action delays.
 */
public final class A11yGestureRunner {

    public static final int MAX_TYPE_CHARS = 4_096;
    private static final long TAP_MS = 50L;
    private static final long GESTURE_SLACK_MS = 2_000L;

    private final AccessibilityService service;
    private final LocalEngineBridge bridge;
    private final Handler main;

    public A11yGestureRunner(AccessibilityService service, LocalEngineBridge bridge) {
        this(service, bridge, new Handler(Looper.getMainLooper()));
    }

    A11yGestureRunner(AccessibilityService service, LocalEngineBridge bridge, Handler main) {
        this.service = service;
        this.bridge = bridge;
        this.main = main;
    }

    public int tap(float x, float y, Double count, Double intervalMs, Double holdMs) {
        return tap(x, y, count, intervalMs, holdMs, null);
    }

    public int tap(
            float x, float y, Double count, Double intervalMs, Double holdMs,
            EngineController.MutationAdmission admission) {
        LocalEngineBridge.ValidatedTap tap = LocalEngineBridge.validateTap(count, intervalMs, holdMs);
        long pressMs = tap.holdMs > 0 ? tap.holdMs : TAP_MS;
        checkBeforeDispatch(admission, "gesture");
        bridge.noteGesture();
        for (int i = 0; i < tap.count; i++) {
            if (i > 0) {
                try {
                    Thread.sleep(tap.intervalMs);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    if (admission != null && !admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    throw new IllegalStateException("gesture interrupted", e);
                }
            }
            GestureDescription.Builder builder = new GestureDescription.Builder();
            builder.addStroke(new GestureDescription.StrokeDescription(pointPath(x, y), 0, pressMs));
            dispatch(builder.build(), pressMs, admission, null);
        }
        return tap.count;
    }

    public long swipe(float x1, float y1, float x2, float y2, long durationMs) {
        return swipe(x1, y1, x2, y2, durationMs, null);
    }

    public long swipe(
            float x1, float y1, float x2, float y2, long durationMs,
            EngineController.MutationAdmission admission) {
        if (durationMs < 1 || durationMs > LocalEngineBridge.MAX_SWIPE_DURATION_MS) {
            throw new IllegalArgumentException(
                    "duration_ms must be 1-" + LocalEngineBridge.MAX_SWIPE_DURATION_MS);
        }
        Path path = new Path();
        path.moveTo(x1, y1);
        path.lineTo(x2, y2);
        checkBeforeDispatch(admission, "gesture");
        bridge.noteGesture();
        GestureDescription.Builder builder = new GestureDescription.Builder();
        builder.addStroke(new GestureDescription.StrokeDescription(path, 0, durationMs));
        dispatch(builder.build(), durationMs, admission, null);
        return durationMs;
    }

    public long[] heldDrag(float x1, float y1, float x2, float y2, long durationMs, double holdMs) {
        return heldDrag(x1, y1, x2, y2, durationMs, holdMs, null);
    }

    public long[] heldDrag(
            float x1, float y1, float x2, float y2, long durationMs, double holdMs,
            EngineController.MutationAdmission admission) {
        Rect display = service.getSystemService(WindowManager.class)
                .getMaximumWindowMetrics().getBounds();
        A11yHeldDragPlan.Plan plan = A11yHeldDragPlan.plan(
                x1, y1, x2, y2, durationMs, holdMs,
                display.width(), display.height(), sampleMs());
        checkBeforeDispatch(admission, "gesture");
        bridge.noteGesture();
        long start = SystemClock.uptimeMillis();
        GestureDescription.StrokeDescription travel = new GestureDescription.StrokeDescription(
                strokePath(plan.travel), 0, plan.travel.durationMs, true);
        GestureDescription down = new GestureDescription.Builder().addStroke(travel).build();
        GestureDescription hold = new GestureDescription.Builder()
                .addStroke(travel.continueStroke(strokePath(plan.hold), 0, plan.hold.durationMs, false))
                .build();
        float[] end = plan.travel.points;
        GestureDescription lift = new GestureDescription.Builder()
                .addStroke(travel.continueStroke(pointPath(end[2], end[3]), 0, 1, false))
                .build();
        boolean[] downAccepted = new boolean[1];
        try {
            dispatch(down, plan.travel.durationMs, admission, downAccepted);
            dispatch(hold, plan.hold.durationMs, admission, null);
        } catch (RuntimeException e) {
            if (downAccepted[0]) {
                try {
                    dispatchInternal(lift, 1, null, null);
                } catch (RuntimeException liftFailed) {
                    e.addSuppressed(liftFailed);
                }
            }
            throw e;
        }
        long lateMs = Math.max(0L, SystemClock.uptimeMillis() - start - plan.liftMs());
        return new long[] {plan.liftMs(), plan.hold.durationMs, lateMs};
    }

    public void performGlobal(int globalAction, String name) {
        performGlobal(globalAction, name, null);
    }

    public void performGlobal(
            int globalAction, String name, EngineController.MutationAdmission admission) {
        checkBeforeDispatch(admission, "global action");
        bridge.noteGesture();
        if (!service.performGlobalAction(globalAction)) {
            throw new IllegalStateException("global action " + name + " refused by accessibility service");
        }
    }

    public void key(int keyCode) {
        key(keyCode, null);
    }

    public void key(int keyCode, EngineController.MutationAdmission admission) {
        switch (keyCode) {
            case LocalEngineBridge.KEYCODE_BACK:
                performGlobal(AccessibilityService.GLOBAL_ACTION_BACK, "back", admission);
                return;
            case LocalEngineBridge.KEYCODE_HOME:
                performGlobal(AccessibilityService.GLOBAL_ACTION_HOME, "home", admission);
                return;
            case LocalEngineBridge.KEYCODE_APP_SWITCH:
                performGlobal(AccessibilityService.GLOBAL_ACTION_RECENTS, "recents", admission);
                return;
            case LocalEngineBridge.KEYCODE_ENTER:
                withFocusedNode(admission, node -> {
                    checkBeforeDispatch(admission, "accessibility action");
                    if (!node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) {
                        throw new IllegalStateException("focused field refused Enter");
                    }
                    return null;
                });
                return;
            case LocalEngineBridge.KEYCODE_DEL:
                withFocusedNode(admission, node -> {
                    performBackspace(node, admission);
                    return null;
                });
                return;
            default:
                throw new IllegalArgumentException(
                        "key " + keyCode + " requires Full Access (DEX) mode");
        }
    }

    public int type(String text, boolean clear, boolean secret) {
        return type(text, clear, secret, null);
    }

    public int type(
            String text, boolean clear, boolean secret,
            EngineController.MutationAdmission admission) {
        if (text == null) throw new IllegalArgumentException("text must be a string");
        if (text.length() > MAX_TYPE_CHARS) {
            throw new IllegalArgumentException("text exceeds maximum length of " + MAX_TYPE_CHARS + " characters");
        }
        checkBeforeDispatch(admission, "accessibility action");
        if (secret && !text.isEmpty()) {
            LocalEngineBridge.rememberSecret(text);
        }
        bridge.noteGesture();
        return withFocusedNode(admission, node -> typeIntoNode(node, text, clear, secret, admission));
    }

    public void clear() {
        clear(null);
    }

    public void clear(EngineController.MutationAdmission admission) {
        checkBeforeDispatch(admission, "accessibility action");
        bridge.noteGesture();
        withFocusedNode(admission, node -> {
            if (!setText(node, "", admission)) {
                throw new IllegalStateException("focused field refused clear");
            }
            return null;
        });
    }

    private int typeIntoNode(
            AccessibilityNodeInfo node,
            String text,
            boolean clear,
            boolean secret,
            EngineController.MutationAdmission admission) {
        boolean password = node.isPassword();
        if (password && !clear && !currentText(node, admission).isEmpty()) {
            throw new IllegalStateException(
                    "password field is not empty; pass clear=true to replace it in accessibility mode");
        }
        StringBuilder passwordBuffer = password ? new StringBuilder() : null;
        int delivered = 0;
        int from = 0;
        boolean replaceNext = clear;
        while (from <= text.length()) {
            int nl = text.indexOf('\n', from);
            String part = text.substring(from, nl < 0 ? text.length() : nl);
            if (!part.isEmpty() || replaceNext) {
                checkBeforeDispatch(admission, "accessibility action");
                String value;
                if (replaceNext) {
                    value = part;
                } else if (password) {
                    value = passwordBuffer + part;
                } else {
                    value = currentText(node, admission) + part;
                }
                boolean ok = setText(node, value, admission);
                if (!ok && !part.isEmpty()) {
                    ok = pasteFallback(node, part, replaceNext, secret, admission);
                }
                if (!ok) {
                    throw new IllegalStateException(
                            "focused field refused text; delivered " + delivered + "/" + text.length() + " chars");
                }
                replaceNext = false;
                if (password) passwordBuffer.append(part);
                delivered += part.length();
            }
            if (nl < 0) break;
            checkBeforeDispatch(admission, "accessibility action");
            node.refresh();
            checkBeforeDispatch(admission, "accessibility action");
            if (!node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) {
                throw new IllegalStateException(
                        "focused field refused Enter; delivered " + delivered + "/" + text.length() + " chars");
            }
            delivered++;
            from = nl + 1;
        }
        return delivered;
    }

    public static final class BackspaceEdit {
        public final String text;
        public final int caret;
        public final boolean changed;

        public BackspaceEdit(String text, int caret, boolean changed) {
            this.text = text;
            this.caret = caret;
            this.changed = changed;
        }
    }

    static void performBackspace(AccessibilityNodeInfo node) {
        performBackspace(node, null);
    }

    static void performBackspace(
            AccessibilityNodeInfo node, EngineController.MutationAdmission admission) {
        if (node.isPassword()) {
            throw new IllegalStateException(
                    "Delete in a password field is not supported in accessibility mode; use clear");
        }
        String existing = currentText(node, admission);
        BackspaceEdit edit = computeBackspaceEdit(
                existing, node.getTextSelectionStart(), node.getTextSelectionEnd());
        if (edit == null) {
            throw new IllegalStateException(
                    "focused field does not expose cursor selection for Delete in accessibility mode");
        }
        if (edit.changed) {
            if (!setText(node, edit.text, admission)) {
                throw new IllegalStateException("focused field refused Delete");
            }
            if (edit.caret != edit.text.length()) {
                Bundle sel = new Bundle();
                sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, edit.caret);
                sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, edit.caret);
                checkBeforeDispatch(admission, "accessibility action");
                if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)) {
                    throw new IllegalStateException(
                            "backspace edited text but failed to restore cursor position");
                }
            }
        }
    }

    public static BackspaceEdit computeBackspaceEdit(String existing, int selStart, int selEnd) {
        if (existing == null || existing.isEmpty()) {
            return new BackspaceEdit("", 0, false);
        }
        int len = existing.length();
        if (selStart < 0 || selEnd < 0 || selStart > len || selEnd > len) {
            return null;
        }
        int start = Math.min(selStart, selEnd);
        int end = Math.max(selStart, selEnd);
        if (end > start) {
            String next = existing.substring(0, start) + existing.substring(end);
            return new BackspaceEdit(next, start, true);
        }
        if (start == 0) {
            return new BackspaceEdit(existing, 0, false);
        }
        int cut = existing.offsetByCodePoints(start, -1);
        String next = existing.substring(0, cut) + existing.substring(start);
        return new BackspaceEdit(next, cut, true);
    }

    private boolean pasteFallback(
            AccessibilityNodeInfo node,
            String part,
            boolean replaceFirst,
            boolean secret,
            EngineController.MutationAdmission admission) {
        if (replaceFirst) {
            String existing = currentText(node, admission);
            if (!existing.isEmpty()) {
                Bundle sel = new Bundle();
                sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, 0);
                sel.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, existing.length());
                checkBeforeDispatch(admission, "accessibility action");
                if (!node.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, sel)) {
                    return false;
                }
            }
        }
        checkBeforeDispatch(admission, "accessibility action");
        final Thread callerThread = Thread.currentThread();
        CountDownLatch clipDone = new CountDownLatch(1);
        AtomicBoolean clipSet = new AtomicBoolean(false);
        AtomicBoolean workerCancelled = new AtomicBoolean(false);
        AtomicBoolean clipRejectedByStop = new AtomicBoolean(false);
        AtomicBoolean clipCleaned = new AtomicBoolean(false);
        // INVARIANT: Recheck admission and cancellation inside the main-thread callback
        // right before setPrimaryClip, and always clear a secret clip if it was written.
        boolean posted = main.post(() -> {
            try {
                if (admission != null && !admission.isAdmitted()) {
                    clipRejectedByStop.set(true);
                    return;
                }
                if (workerCancelled.get() || callerThread.isInterrupted()) {
                    return;
                }
                ClipboardManager cm = service.getSystemService(ClipboardManager.class);
                if (cm == null) {
                    return;
                }
                ClipData clip = ClipData.newPlainText("lusor_input", part);
                if (secret && Build.VERSION.SDK_INT >= 33) {
                    PersistableBundle extras = new PersistableBundle();
                    extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
                    clip.getDescription().setExtras(extras);
                }
                if (admission != null && !admission.isAdmitted()) {
                    clipRejectedByStop.set(true);
                    return;
                }
                if (workerCancelled.get() || callerThread.isInterrupted()) {
                    return;
                }
                cm.setPrimaryClip(clip);
                clipSet.set(true);
                if (secret
                        && (workerCancelled.get() || callerThread.isInterrupted())
                        && clipCleaned.compareAndSet(false, true)) {
                    clearPrimaryClipQuietly(cm);
                }
            } catch (Throwable ignored) {
            } finally {
                clipDone.countDown();
            }
        });
        if (!posted) {
            checkBeforeDispatch(admission, "accessibility action");
            return false;
        }
        try {
            if (!clipDone.await(2, TimeUnit.SECONDS)) {
                workerCancelled.set(true);
                if (secret && clipSet.get() && clipCleaned.compareAndSet(false, true)) {
                    postClearClipboard(clipSet);
                }
                checkBeforeDispatch(admission, "accessibility action");
                return false;
            }
        } catch (InterruptedException e) {
            workerCancelled.set(true);
            Thread.currentThread().interrupt();
            if (secret && clipSet.get() && clipCleaned.compareAndSet(false, true)) {
                postClearClipboard(clipSet);
            }
            checkBeforeDispatch(admission, "accessibility action");
            return false;
        }
        if (clipRejectedByStop.get()) {
            throw new EngineController.ServerStoppedException();
        }
        if (!clipSet.get()) {
            checkBeforeDispatch(admission, "accessibility action");
            return false;
        }
        try {
            checkBeforeDispatch(admission, "accessibility action");
            return node.performAction(AccessibilityNodeInfo.ACTION_PASTE);
        } finally {
            if (secret && clipSet.get() && clipCleaned.compareAndSet(false, true)) {
                postClearClipboard(clipSet);
            }
        }
    }

    private void postClearClipboard(AtomicBoolean clipSet) {
        main.post(() -> {
            if (!clipSet.get()) return;
            try {
                ClipboardManager cm = service.getSystemService(ClipboardManager.class);
                clearPrimaryClipQuietly(cm);
            } catch (Throwable ignored) {
            }
        });
    }

    private static void clearPrimaryClipQuietly(ClipboardManager cm) {
        if (cm == null) return;
        try {
            cm.clearPrimaryClip();
        } catch (Throwable ignored) {
        }
    }

    private static String currentText(
            AccessibilityNodeInfo node, EngineController.MutationAdmission admission) {
        checkBeforeDispatch(admission, "accessibility action");
        node.refresh();
        checkBeforeDispatch(admission, "accessibility action");
        CharSequence t = node.getText();
        boolean showingHint = t != null && (node.isShowingHintText() || isUnflaggedEmptyHint(node, t));
        String v = LocalEngineBridge.hintValue(t, showingHint);
        checkBeforeDispatch(admission, "accessibility action");
        return v == null ? "" : v;
    }

    // INVARIANT: Treat text equal to hintText as empty only when the editable
    // node has no selection bounds or text-selection actions so user input
    // matching the hint is never erased on append.
    private static boolean isUnflaggedEmptyHint(AccessibilityNodeInfo node, CharSequence text) {
        if (text.length() == 0 || !node.isEditable() || node.isPassword()) return false;
        CharSequence hint = node.getHintText();
        if (hint == null || hint.length() == 0 || !text.toString().contentEquals(hint)) return false;
        if (node.getTextSelectionStart() >= 0 || node.getTextSelectionEnd() >= 0) return false;
        List<AccessibilityNodeInfo.AccessibilityAction> actions = node.getActionList();
        if (actions == null) return false;
        for (AccessibilityNodeInfo.AccessibilityAction action : actions) {
            int id = action.getId();
            if (id == AccessibilityNodeInfo.ACTION_SET_SELECTION
                    || id == AccessibilityNodeInfo.ACTION_NEXT_AT_MOVEMENT_GRANULARITY
                    || id == AccessibilityNodeInfo.ACTION_PREVIOUS_AT_MOVEMENT_GRANULARITY) {
                return false;
            }
        }
        return true;
    }

    private static boolean setText(
            AccessibilityNodeInfo node, String value, EngineController.MutationAdmission admission) {
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        checkBeforeDispatch(admission, "accessibility action");
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
    }

    private interface NodeOp<T> {
        T run(AccessibilityNodeInfo node);
    }

    private <T> T withFocusedNode(EngineController.MutationAdmission admission, NodeOp<T> op) {
        checkBeforeDispatch(admission, "accessibility action");
        AccessibilityNodeInfo node = service.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        try {
            checkBeforeDispatch(admission, "accessibility action");
            if (node != null && !node.isEditable()) {
                AccessibilityNodeInfo editable = findFocusedEditable(node, 0, admission);
                if (editable != null) {
                    node.recycle();
                    node = editable;
                }
            }
            if (node == null || !node.isEditable()) {
                checkBeforeDispatch(admission, "accessibility action");
                AccessibilityNodeInfo root = service.getRootInActiveWindow();
                if (root != null) {
                    try {
                        AccessibilityNodeInfo editable = findFocusedEditable(root, 0, admission);
                        if (editable != null) {
                            if (node != null) node.recycle();
                            node = editable;
                        }
                    } finally {
                        root.recycle();
                    }
                }
            }
            checkBeforeDispatch(admission, "accessibility action");
            if (node == null) {
                throw new IllegalStateException("no focused field");
            }
            return op.run(node);
        } finally {
            if (node != null) {
                node.recycle();
            }
        }
    }

    private static AccessibilityNodeInfo findFocusedEditable(
            AccessibilityNodeInfo node, int depth, EngineController.MutationAdmission admission) {
        if (node == null || depth > 40) return null;
        checkBeforeDispatch(admission, "accessibility action");
        if (node.isFocused() && node.isEditable()) {
            return AccessibilityNodeInfo.obtain(node);
        }
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            checkBeforeDispatch(admission, "accessibility action");
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) continue;
            try {
                AccessibilityNodeInfo found = findFocusedEditable(child, depth + 1, admission);
                if (found != null) return found;
            } finally {
                child.recycle();
            }
        }
        return null;
    }

    private long sampleMs() {
        DisplayManager dm = service.getSystemService(DisplayManager.class);
        Display d = dm == null ? null : dm.getDisplay(Display.DEFAULT_DISPLAY);
        float hz = d == null ? 0f : d.getRefreshRate();
        return hz > 0f ? (long) (1000f / hz) : 0L;
    }

    private static Path strokePath(A11yHeldDragPlan.Stroke stroke) {
        float[] p = stroke.points;
        Path path = new Path();
        path.moveTo(p[0], p[1]);
        for (int i = 2; i < p.length; i += 2) {
            path.lineTo(p[i], p[i + 1]);
        }
        return path;
    }

    private static Path pointPath(float x, float y) {
        Path p = new Path();
        p.moveTo(x, y);
        return p;
    }

    static void checkBeforeDispatch(
            EngineController.MutationAdmission admission, String what) {
        if (admission != null && !admission.isAdmitted()) {
            throw new EngineController.ServerStoppedException();
        }
        if (Thread.currentThread().isInterrupted()) {
            throw new IllegalStateException(what + " interrupted");
        }
    }

    private void dispatch(
            GestureDescription gesture,
            long durationMs,
            EngineController.MutationAdmission admission,
            boolean[] acceptedOut) {
        checkBeforeDispatch(admission, "gesture");
        dispatchInternal(gesture, durationMs, admission, acceptedOut);
    }

    private void dispatchInternal(
            GestureDescription gesture,
            long durationMs,
            EngineController.MutationAdmission admission,
            boolean[] acceptedOut) {
        CountDownLatch done = new CountDownLatch(1);
        AtomicBoolean completed = new AtomicBoolean();
        boolean accepted = service.dispatchGesture(gesture, new AccessibilityService.GestureResultCallback() {
            @Override
            public void onCompleted(GestureDescription g) {
                completed.set(true);
                done.countDown();
            }

            @Override
            public void onCancelled(GestureDescription g) {
                done.countDown();
            }
        }, null);
        if (!accepted) {
            throw new IllegalStateException("gesture refused by accessibility service");
        }
        if (acceptedOut != null) {
            acceptedOut[0] = true;
        }
        try {
            if (!done.await(durationMs + GESTURE_SLACK_MS, TimeUnit.MILLISECONDS)) {
                throw new IllegalStateException("gesture timed out");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            if (admission != null && !admission.isAdmitted()) {
                throw new EngineController.ServerStoppedException();
            }
            throw new IllegalStateException("gesture interrupted", e);
        }
        if (!completed.get()) {
            throw new IllegalStateException("gesture cancelled");
        }
    }
}
