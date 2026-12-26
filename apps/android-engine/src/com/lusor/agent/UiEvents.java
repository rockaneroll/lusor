package com.lusor.agent;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityEvent;

final class UiEvents {

    static final long QUIET_MS = 150;
    static final long MAX_MS = 1_000;
    private static final long ARM_EXPIRY_MS = 5_000;

    private static final long WATCHDOG_MS = 1_000;
    private static final long BASELINE_BUDGET_MS = 60;

    private static final int SETTLE_TYPES = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
            | AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED
            | AccessibilityEvent.TYPE_WINDOWS_CHANGED
            | AccessibilityEvent.TYPE_VIEW_SCROLLED
            | AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED
            | AccessibilityEvent.TYPE_VIEW_SELECTED
            | AccessibilityEvent.TYPE_VIEW_FOCUSED;

    static final int BASE_GUARDED_TYPES = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED | AccessibilityEvent.TYPE_VIEW_SCROLLED;

    private static final String PROGRESS_BAR_CLASS = "android.widget.ProgressBar";

    interface WindowConsumer {
        void onWindowEvent(AccessibilityEvent event);
    }

    private final UiCapture ui;
    private final boolean guardEnabled;
    private volatile WindowConsumer windowConsumer;
    private volatile boolean broken;

    private final Object maskLock = new Object();
    private volatile UiAutomation registeredOn;
    private AccessibilityServiceInfo info;
    private int baseTypes;
    private int connectedFlags;
    private int connectedFeedback;
    private int appliedFlags;
    private int appliedFeedback;
    private boolean appliedTool;
    private Long applyFailedFor;
    private volatile long armedAt;

    private final Object lock = new Object();
    private final SettleQuiet quiet = new SettleQuiet();
    private boolean loading;
    private boolean focusMoved;
    private volatile java.util.List<SettleConfirmPolicy.Win> baseline;
    private volatile long armSnapMs = -1;
    private final java.util.concurrent.atomic.AtomicBoolean windowEventSinceCapture =
            new java.util.concurrent.atomic.AtomicBoolean(true);

    boolean takeWindowEvent() {
        if (broken || registeredOn == null) return true;
        return windowEventSinceCapture.getAndSet(false);
    }

    UiEvents(UiCapture ui, boolean guardEnabled) {
        this.ui = ui;
        this.guardEnabled = guardEnabled;
    }

    void setWindowConsumer(WindowConsumer consumer) {
        this.windowConsumer = consumer;
    }

    boolean broken() {
        return broken;
    }

    void start() {
        Thread t = new Thread(this::watchdogLoop, "ui-events-watchdog");
        t.setDaemon(true);
        t.start();
    }

    private void watchdogLoop() {
        while (!broken) {
            try {
                UiAutomation a = ui.automationOrNull();
                synchronized (maskLock) {
                    if (a != null && a != registeredOn) attachLocked(a);
                    if (armedAt != 0 && SystemClock.uptimeMillis() - armedAt > ARM_EXPIRY_MS) {
                        log("settle arm expired without a settle. Mask restored.");
                        disarmLocked();
                    }
                }
            } catch (Throwable t) {
                log("events watchdog error: " + t);
            }
            SystemClock.sleep(WATCHDOG_MS);
        }
    }

    private void attachLocked(UiAutomation a) {
        try {
            AccessibilityServiceInfo current = a.getServiceInfo();
            baseTypes = guardEnabled ? BASE_GUARDED_TYPES : current.eventTypes;
            current.eventTypes = baseTypes;
            connectedFlags = current.flags;
            connectedFeedback = current.feedbackType;
            appliedFlags = connectedFlags;
            appliedFeedback = connectedFeedback;
            appliedTool = false;
            int dbg = DebugFlags.current();
            int wantFlags = connectedFlags | DebugFlags.serviceFlags(dbg);
            int wantFeedback = connectedFeedback | DebugFlags.feedbackTypes(dbg);
            boolean applied = false;
            if (wantFlags != connectedFlags || wantFeedback != connectedFeedback) {
                current.flags = wantFlags;
                current.feedbackType = wantFeedback;
                setAccessibilityTool(current, DebugFlags.accessibilityTool(dbg));
                try {
                    a.setServiceInfo(current);
                    appliedFlags = wantFlags;
                    appliedFeedback = wantFeedback;
                    appliedTool = DebugFlags.accessibilityTool(dbg);
                    applied = true;
                    log("service info applied at attach: " + describeInfo(dbg));
                } catch (Throwable t) {
                    log("service info apply failed at attach (" + describeInfo(dbg) + "): " + t);
                    current.flags = connectedFlags;
                    current.feedbackType = connectedFeedback;
                    setAccessibilityTool(current, false);
                }
            }
            if (!applied) a.setServiceInfo(current);
            a.setOnAccessibilityEventListener(this::onEvent);
            info = current;
            registeredOn = a;
            armedAt = 0;
            log("accessibility listener attached (base mask 0x" + Integer.toHexString(baseTypes) + ")");
        } catch (Throwable t) {
            broken = true;
            registeredOn = null;
            log("accessibility listener attach failed (" + t + "). No settle signal; guard polls.");
        }
    }

    void syncInteractiveWindows() {
        int dbg = DebugFlags.current();
        synchronized (maskLock) {
            if (broken) return;
            UiAutomation live = ui.automationOrNull();
            if (live != null && live != registeredOn) {
                attachLocked(live);
                return;
            }
            if (registeredOn == null || info == null) return;
            int wantFlags = connectedFlags | DebugFlags.serviceFlags(dbg);
            int wantFeedback = connectedFeedback | DebugFlags.feedbackTypes(dbg);
            if (wantFlags == appliedFlags && wantFeedback == appliedFeedback) return;
            int beforeFlags = info.flags;
            int beforeFeedback = info.feedbackType;
            try {
                info.flags = wantFlags;
                info.feedbackType = wantFeedback;
                setAccessibilityTool(info, DebugFlags.accessibilityTool(dbg));
                registeredOn.setServiceInfo(info);
                appliedFlags = wantFlags;
                appliedFeedback = wantFeedback;
                appliedTool = DebugFlags.accessibilityTool(dbg);
                applyFailedFor = null;
                log("service info applied: " + describeInfo(dbg));
            } catch (Throwable t) {
                info.flags = beforeFlags;
                info.feedbackType = beforeFeedback;
                setAccessibilityTool(info, appliedTool);
                long key = ((long) wantFlags << 32) | (wantFeedback & 0xffffffffL);
                if (applyFailedFor == null || applyFailedFor != key) {
                    applyFailedFor = key;
                    log("service info apply failed, state kept (" + describeInfo(dbg) + "): " + t);
                }
            }
        }
    }

    private static String describeInfo(int dbg) {
        return "interactive_windows=" + (DebugFlags.interactiveWindows(dbg) ? "on" : "off")
                + " a11y_tool=" + ((dbg & DebugFlags.A11Y_TOOL) != 0 ? "on" : "off")
                + " a11y_touch_explore=" + ((dbg & DebugFlags.A11Y_TOUCH_EXPLORE) != 0 ? "on" : "off");
    }

    private static void setAccessibilityTool(AccessibilityServiceInfo info, boolean tool) {
        try {
            AccessibilityServiceInfo.class.getMethod("setAccessibilityTool", boolean.class).invoke(info, tool);
        } catch (Throwable ignored) {
        }
    }

    private void setMaskLocked(int types) {
        info.eventTypes = types;
        registeredOn.setServiceInfo(info);
    }

    private void disarmLocked() {
        armedAt = 0;
        try {
            if (registeredOn != null) setMaskLocked(baseTypes);
        } catch (Throwable t) {
            log("settle mask restore failed: " + t);
        }
    }

    boolean arm() {
        syncInteractiveWindows();
        java.util.List<SettleConfirmPolicy.Win> before = null;
        long snapFrom = SystemClock.uptimeMillis();
        boolean skipSnap = (DebugFlags.current() & DebugFlags.NO_ARM_SNAPSHOT) != 0;
        if (!skipSnap) before = ui.windowSnapshot(BASELINE_BUDGET_MS);
        armSnapMs = skipSnap ? -1 : SystemClock.uptimeMillis() - snapFrom;
        synchronized (maskLock) {
            UiAutomation live = ui.automationOrNull();
            if (broken || live == null || live != registeredOn) return false;
            baseline = before;
            synchronized (lock) {
                loading = false;
                focusMoved = false;
                quiet.reset();
                armedAt = SystemClock.uptimeMillis();
            }
            try {
                setMaskLocked(baseTypes | SETTLE_TYPES);
            } catch (Throwable t) {
                log("settle arm failed: " + t);
                disarmLocked();
                return false;
            }
            return true;
        }
    }

    private void onEvent(AccessibilityEvent event) {
        try {
            int type = event.getEventType();
            if (type == AccessibilityEvent.TYPE_WINDOWS_CHANGED
                    || type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                windowEventSinceCapture.set(true);
            }
            if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) ItemCounts.SHARED.clear();
            else if (type == AccessibilityEvent.TYPE_VIEW_SCROLLED) {
                CharSequence scrolledCls = event.getClassName();
                if (scrolledCls != null) ItemCounts.SHARED.put(event.getWindowId(), scrolledCls.toString(), event.getItemCount(),
                        event.getFromIndex(), event.getToIndex(), SystemClock.uptimeMillis());
            }
            if (armedAt != 0 && (type & SETTLE_TYPES) != 0) {
                long now = SystemClock.uptimeMillis();
                long created = event.getEventTime() > 0 ? event.getEventTime() : now;
                synchronized (lock) {
                    long since = armedAt;
                    if (since != 0 && created >= since) {
                        quiet.onEvent(type == AccessibilityEvent.TYPE_WINDOWS_CHANGED,
                                type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED, created, now);
                        if (type == AccessibilityEvent.TYPE_VIEW_FOCUSED) focusMoved = true;
                        CharSequence cls = event.getClassName();
                        if (cls != null && PROGRESS_BAR_CLASS.contentEquals(cls) && event.getItemCount() > 0) {
                            loading = event.getCurrentItemIndex() < event.getItemCount();
                        }
                        lock.notifyAll();
                    }
                }
            }
            WindowConsumer c = windowConsumer;
            if (c != null && type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                c.onWindowEvent(event);
            }
        } catch (Throwable ignored) {}
    }

    /**
     * Wait, at most {@code maxMs} from now, until a counted event created after
     * the arm is followed by {@code quietMs} without one and no page is loading,
     * then restore the mask. {@code maxMs} 0 only restores it.
     *
     * @return true when settled, false when the cap ran out first (still
     *     changing, loading, or no screen change at all), null when not armed
     *     (no signal: answered at once)
     */
    Boolean awaitSettle(long quietMs, long maxMs, String verb) throws InterruptedException {
        long since = armedAt;
        if (since == 0) return null;
        final long t0 = SystemClock.uptimeMillis();
        final boolean noConfirm = (DebugFlags.current() & DebugFlags.NO_SETTLE_CONFIRM) != 0;
        final boolean confirmInput = "tap".equals(verb) || "type".equals(verb);
        long quietAfter = -1;
        long classifyMs = 0;
        long confirmMs = 0;
        int winRetries = 0;
        String outcome = "cap";
        String why = "";
        try {
            long deadline = SystemClock.uptimeMillis() + Math.max(0, Math.min(maxMs, MAX_MS));
            while (true) {
                boolean viaWindow;
                long quietAt;
                synchronized (lock) {
                    while (true) {
                        long now = SystemClock.uptimeMillis();
                        boolean changed = quiet.lastEventTime >= since;
                        if (changed && !loading && now - quiet.lastDeliveredAt >= quietMs) break;
                        if (now >= deadline) {
                            outcome = loading ? "cap_loading" : changed ? "cap_busy" : "cap_no_event";
                            return false;
                        }
                        long wakeAt = changed && !loading ? Math.min(deadline, quiet.lastDeliveredAt + quietMs) : deadline;
                        lock.wait(Math.max(1, wakeAt - now));
                    }
                    viaWindow = quiet.windowChanged;
                    quietAt = SystemClock.uptimeMillis();
                }
                if (quietAfter < 0) quietAfter = quietAt - t0;
                if (noConfirm || (!viaWindow && !confirmInput)) {
                    outcome = viaWindow ? "quiet_flag" : "quiet";
                    return true;
                }
                int flags = DebugFlags.current();
                if (!confirmInput) {
                    boolean readable = reader.read(deadline - SystemClock.uptimeMillis(),
                            () -> ui.activeTreeReadable() ? "1" : null) != null;
                    java.util.List<SettleConfirmPolicy.Win> windows = readable
                            ? ui.windowSnapshot(deadline - SystemClock.uptimeMillis()) : null;
                    long now = SystemClock.uptimeMillis();
                    boolean gateLoading = GATE.loading();
                    long gateEventAt = GATE.lastEventAt();
                    long gateWindowsAt = GATE.lastWindowsChangedAt();
                    SettleConfirmPolicy.Outcome decision = SettleConfirmPolicy.resolve(readable, baseline, windows,
                            (flags & DebugFlags.CONFIRM_UNKNOWN_QUIET) != 0, gateLoading, gateEventAt, gateWindowsAt,
                            winRetries, quietAt, now, deadline);
                    classifyMs += now - quietAt;
                    why = SettleConfirmPolicy.describe(readable, baseline, windows);
                    if (decision == SettleConfirmPolicy.Outcome.SETTLED) {
                        outcome = "skip";
                        return true;
                    }
                    if (decision == SettleConfirmPolicy.Outcome.RETRY) {
                        if (now >= deadline || SystemClock.uptimeMillis() >= deadline) {
                            outcome = "cap";
                            return false;
                        }
                        outcome = "retry";
                        if (SettleConfirmPolicy.windowOnlyRetry(gateLoading, gateEventAt, gateWindowsAt, quietAt, now, deadline)) {
                            winRetries++;
                        }
                        continue;
                    }
                }
                if (reader.busy()) {
                    outcome = "busy";
                    return false;
                }
                long confirmFrom = SystemClock.uptimeMillis();
                boolean ok = StableConfirm.confirm(SystemClock::uptimeMillis,
                        SettleConfirmPolicy.confirmDeadline((flags & DebugFlags.CONFIRM_CAP_150) != 0, deadline, quietAt),
                        STABLE_GAP_MS, quietMs,
                        budget -> readSignature(budget, confirmInput), GATE, SystemClock::sleep);
                confirmMs = SystemClock.uptimeMillis() - confirmFrom;
                outcome = ok ? "confirmed" : "confirm_fail";
                return ok;
            }
        } finally {
            if (maxMs > 0) logSettle(verb, quietAfter, classifyMs, confirmMs, outcome, SystemClock.uptimeMillis() - t0, why, winRetries);
            synchronized (maskLock) {
                if (armedAt == since) disarmLocked();
            }
        }
    }

    private void logSettle(String verb, long quietAfter, long classifyMs, long confirmMs, String outcome, long total, String why,
            int winRetries) {
        int events;
        boolean window;
        synchronized (lock) {
            events = quiet.eventCount;
            window = quiet.windowChanged;
        }
        StringBuilder v = new StringBuilder();
        if (verb != null) {
            for (int i = 0; i < verb.length() && v.length() < 16; i++) {
                char c = verb.charAt(i);
                if ((c >= 'a' && c <= 'z') || c == '_') v.append(c);
            }
        }
        log("settle verb=" + (v.length() == 0 ? "-" : v) + " quiet_ms=" + quietAfter + " events=" + events
                + " window_event=" + window + " classify_ms=" + classifyMs + " confirm_ms=" + confirmMs
                + " arm_snap_ms=" + armSnapMs + " win_retries=" + winRetries + " outcome=" + outcome + " total_ms=" + total
                + (why.isEmpty() ? "" : " " + why));
    }

    private static final long STABLE_GAP_MS = 100;

    private final BoundedRead reader = new BoundedRead();

    private final StableConfirm.Gate GATE = new StableConfirm.Gate() {
        @Override public boolean loading() {
            synchronized (lock) { return loading; }
        }
        @Override public long lastEventAt() {
            synchronized (lock) { return quiet.lastDeliveredAt; }
        }
        @Override public long lastWindowsChangedAt() {
            synchronized (lock) { return quiet.lastWindowsChangedAt; }
        }
        @Override public boolean pending(long budgetMs) {
            boolean focus;
            synchronized (lock) {
                focus = focusMoved;
            }
            Boolean pending = reader.call(budgetMs, () -> {
                java.util.List<SettleConfirmPolicy.Win> windows = ui.windowSnapshot(budgetMs);
                int[] display = DisplaySize.current();
                if (StableConfirm.windowMoving(windows, display[0], display[1])) return true;
                if (!focus) return false;
                Boolean editable;
                try {
                    editable = ui.focusedEditable();
                } catch (Exception e) {
                    editable = null;
                }
                return StableConfirm.imePending(editable, () -> windows);
            });
            return pending == null || pending;
        }
    };

    private String readSignature(long budgetMs, boolean includeIme) {
        return reader.read(budgetMs, () -> {
            try {
                UiCapture.Opts o = new UiCapture.Opts();
                o.offscreenRows = false;
                o.imeWindow = includeIme;
                org.json.JSONArray nodes = ui.capture(o).getJSONArray("nodes");
                return nodes.length() == 0 ? null : nodes.toString();
            } catch (Throwable t) {
                return null;
            }
        });
    }

    private static void log(String m) {
        EngineLog.ui(m);
    }
}
