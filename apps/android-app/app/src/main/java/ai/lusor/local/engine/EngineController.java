package ai.lusor.local.engine;

import android.content.Context;
import android.graphics.Rect;
import android.os.Build;
import android.view.WindowManager;

import com.lusor.agent.LocalEngineBridge;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.locks.ReentrantLock;

import ai.lusor.local.BuildConfig;
import ai.lusor.local.LocalStore;
import ai.lusor.local.adb.WirelessDebugging;
import ai.lusor.local.notify.NotificationStore;
import ai.lusor.local.shizuku.ShizukuBridge;

/**
 * Unified dual-mode engine facade. Prefers a healthy Full Access
 * {@link DexBackend} when connected. Read-only calls fall back to
 * {@link AccessibilityBackend} on disconnect; mutating actions never replay
 * after DEX dispatch may have started and instead report an unknown outcome.
 */
public final class EngineController {

    public static final String DEX_DISPATCH_LOST_ERROR =
            "DEX connection lost during action; outcome unknown; re-read screen before retrying";

    @FunctionalInterface
    public interface MutationAdmission {
        boolean isAdmitted();
    }

    public static final class ServerStoppedException extends IllegalStateException {
        public ServerStoppedException() {
            super("server stopped");
        }
    }

    // INVARIANT: Serializes all focus-changing and mutating device actions while
    // leaving reads, screenshots, overlay toggles, and UI refreshes unblocked.
    static final class MutationGate {
        interface Permit extends AutoCloseable {
            @Override
            void close();
        }

        private final ReentrantLock lock = new ReentrantLock(true);

        Permit acquire(MutationAdmission admission) throws InterruptedException {
            checkAdmitted(admission);
            try {
                lock.lockInterruptibly();
            } catch (InterruptedException e) {
                if (admission != null && !admission.isAdmitted()) {
                    Thread.currentThread().interrupt();
                    throw new ServerStoppedException();
                }
                throw e;
            }
            try {
                checkAdmitted(admission);
            } catch (Throwable t) {
                lock.unlock();
                throw t;
            }
            return lock::unlock;
        }

        static void checkAdmitted(MutationAdmission admission) throws InterruptedException {
            if (admission != null && !admission.isAdmitted()) {
                throw new ServerStoppedException();
            }
            if (Thread.currentThread().isInterrupted()) {
                throw new InterruptedException("mutation interrupted");
            }
        }
    }

    private static final CopyOnWriteArrayList<Runnable> STATE_LISTENERS = new CopyOnWriteArrayList<>();

    private final Context appContext;
    private final LocalStore store;
    private final AccessibilityBackend a11y;
    private final DexBackend dex;
    private final NotificationStore notifications;
    private final MutationGate mutationGate = new MutationGate();

    public EngineController(
            Context context,
            LocalStore store,
            NotificationStore notifications) {
        this.appContext = context.getApplicationContext();
        this.store = store;
        this.a11y = new AccessibilityBackend(appContext);
        this.dex = new DexBackend(appContext, store);
        this.notifications = notifications;
        this.notifications.addChangeListener(EngineController::notifyStateChanged);
    }

    public static void addStateListener(Runnable listener) {
        if (listener != null) STATE_LISTENERS.addIfAbsent(listener);
    }

    public static void removeStateListener(Runnable listener) {
        STATE_LISTENERS.remove(listener);
    }

    public static void notifyStateChanged() {
        for (Runnable r : STATE_LISTENERS) {
            try { r.run(); } catch (Throwable ignored) {}
        }
    }

    public LocalStore store() {
        return store;
    }

    public AccessibilityBackend accessibility() {
        return a11y;
    }

    public DexBackend dex() {
        return dex;
    }

    public NotificationStore notifications() {
        return notifications;
    }

    public String activeMode() {
        if (dex.isConnected()) return "dex";
        if (a11y.isConnected()) return "accessibility";
        return "none";
    }

    public JSONObject buildInfo(boolean serverRunning, String bindHost, int port, boolean lanEnabled)
            throws Exception {
        int[] dims = displaySize();
        JSONObject info = new JSONObject();
        info.put("ok", true);
        info.put("app", "lusor-local");
        info.put("version", BuildConfig.VERSION_NAME);
        info.put("mode", activeMode());

        JSONObject device = new JSONObject();
        device.put("model", Build.MODEL);
        device.put("manufacturer", Build.MANUFACTURER);
        device.put("brand", Build.BRAND);
        device.put("android_release", Build.VERSION.RELEASE);
        device.put("sdk_int", Build.VERSION.SDK_INT);
        JSONObject display = new JSONObject();
        display.put("width", dims[0]);
        display.put("height", dims[1]);
        device.put("display", display);
        info.put("device", device);

        JSONObject perms = new JSONObject();
        perms.put("accessibility", a11y.isConnected());
        perms.put("notifications", notifications.isListenerConnected());
        perms.put("overlay", a11y.isOverlayEnabled());
        perms.put("dex_connected", dex.isConnected());
        perms.put("dex_transport", dex.transportName());
        perms.put("shizuku", ShizukuBridge.isUsable());
        perms.put("wireless_debugging", WirelessDebugging.isEnabled(appContext));
        perms.put("lan_enabled", lanEnabled);
        perms.put("port", port);
        info.put("permissions", perms);

        JSONObject server = new JSONObject();
        server.put("running", serverRunning);
        server.put("bind_host", bindHost);
        server.put("port", port);
        server.put("lan_enabled", lanEnabled);
        info.put("server", server);
        return info;
    }

    public JSONObject captureTree(LocalEngineBridge.CaptureOptions opts) throws Exception {
        if (dex.isConnected()) {
            try {
                JSONObject req = new JSONObject();
                req.put("op", "capture");
                if (opts != null) {
                    JSONObject o = new JSONObject();
                    o.put("min_size_px", opts.minSizePx);
                    o.put("include_invisible", opts.includeInvisible);
                    o.put("include_offscreen", opts.includeOffscreen);
                    o.put("offscreen_rows", opts.offscreenRows);
                    o.put("ime_window", opts.imeWindow);
                    o.put("sr_text", opts.srText);
                    o.put("include_keyboard", opts.includeKeyboard);
                    if (opts.maxDepth != null) o.put("max_depth", opts.maxDepth);
                    req.put("opts", o);
                }
                JSONObject dexReply = dex.request(req);
                if (!dexReply.optBoolean("ok", false)) {
                    throw new IllegalStateException(dexReply.optString("error", "capture failed"));
                }
                JSONObject out = new JSONObject();
                out.put("ok", true);
                out.put("mode", "dex");
                out.put("capture", dexReply.getJSONObject("capture"));
                return out;
            } catch (DexBackend.RequestInterruptedException interrupted) {
                throw interrupted;
            } catch (IOException fallback) {
                if (!a11y.isConnected()) throw fallback;
            }
        }
        JSONObject capture = a11y.captureTree(opts);
        JSONObject out = new JSONObject();
        out.put("ok", true);
        out.put("mode", "accessibility");
        out.put("capture", capture);
        return out;
    }

    public byte[] takeScreenshot(String format, int quality) throws IOException {
        if (a11y.isConnected()) {
            return a11y.takeScreenshot(format, quality);
        }
        if (dex.isConnected()) {
            return dex.takeScreenshotOverAdb(format, quality);
        }
        throw new IOException("enable Accessibility Service or connect Full Access DEX to capture screenshots");
    }

    public JSONObject tap(float x, float y, Long count, Long intervalMs, Long holdMs) throws Exception {
        return tap(x, y, count, intervalMs, holdMs, null);
    }

    public JSONObject tap(
            float x, float y, Long count, Long intervalMs, Long holdMs, MutationAdmission admission)
            throws Exception {
        LocalEngineBridge.ValidatedTap validated = LocalEngineBridge.validateTap(
                count == null ? null : count.doubleValue(),
                intervalMs == null ? null : intervalMs.doubleValue(),
                holdMs == null ? null : holdMs.doubleValue());
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            try {
                if (dex.isConnected()) {
                    try {
                        JSONObject req = new JSONObject();
                        req.put("op", "tap");
                        req.put("x", x);
                        req.put("y", y);
                        if (count != null) req.put("count", count);
                        if (intervalMs != null) req.put("interval_ms", intervalMs);
                        if (holdMs != null) req.put("hold_ms", holdMs);
                        JSONObject reply = dex.request(req, admission);
                        reply.put("mode", "dex");
                        return reply;
                    } catch (DexBackend.NotConnectedException notDispatched) {
                        MutationGate.checkAdmitted(admission);
                        if (!a11y.isConnected()) throw notDispatched;
                    } catch (DexBackend.RequestInterruptedException notDispatched) {
                        throw notDispatched;
                    } catch (IOException lostAfterDispatch) {
                        return unknownOutcome("tap");
                    }
                }
                MutationGate.checkAdmitted(admission);
                int tapped = a11y.tap(
                        x, y,
                        count == null ? null : count.doubleValue(),
                        intervalMs == null ? null : intervalMs.doubleValue(),
                        holdMs == null ? null : holdMs.doubleValue(),
                        admission);
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "tap");
                resp.put("mode", "accessibility");
                resp.put("x", x);
                resp.put("y", y);
                resp.put("count", tapped);
                if (validated.holdMs > 0) resp.put("hold_ms", validated.holdMs);
                return resp;
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    public JSONObject swipe(float x1, float y1, float x2, float y2, long durationMs) throws Exception {
        return swipe(x1, y1, x2, y2, durationMs, null);
    }

    public JSONObject swipe(
            float x1, float y1, float x2, float y2, long durationMs, MutationAdmission admission)
            throws Exception {
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            try {
                if (dex.isConnected()) {
                    try {
                        JSONObject req = new JSONObject();
                        req.put("op", "swipe");
                        req.put("x1", x1);
                        req.put("y1", y1);
                        req.put("x2", x2);
                        req.put("y2", y2);
                        req.put("duration_ms", durationMs);
                        JSONObject reply = dex.request(req, admission);
                        reply.put("mode", "dex");
                        return reply;
                    } catch (DexBackend.NotConnectedException notDispatched) {
                        MutationGate.checkAdmitted(admission);
                        if (!a11y.isConnected()) throw notDispatched;
                    } catch (DexBackend.RequestInterruptedException notDispatched) {
                        throw notDispatched;
                    } catch (IOException lostAfterDispatch) {
                        return unknownOutcome("swipe");
                    }
                }
                MutationGate.checkAdmitted(admission);
                long dur = a11y.swipe(x1, y1, x2, y2, durationMs, admission);
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "swipe");
                resp.put("mode", "accessibility");
                resp.put("duration_ms", dur);
                return resp;
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    public JSONObject swipeCatch(
            float x1, float y1, float x2, float y2, long durationMs,
            Double catchAfterMs, Double catchHoldMs, Double catchBackPx) throws Exception {
        return swipeCatch(x1, y1, x2, y2, durationMs, catchAfterMs, catchHoldMs, catchBackPx, null);
    }

    public JSONObject swipeCatch(
            float x1, float y1, float x2, float y2, long durationMs,
            Double catchAfterMs, Double catchHoldMs, Double catchBackPx,
            MutationAdmission admission) throws Exception {
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            try {
                if (!dex.isConnected()) {
                    throw new UnsupportedOperationException("swipe_catch requires Full Access (DEX) mode");
                }
                JSONObject req = new JSONObject();
                req.put("op", "swipe_catch");
                req.put("x1", x1);
                req.put("y1", y1);
                req.put("x2", x2);
                req.put("y2", y2);
                req.put("duration_ms", durationMs);
                if (catchAfterMs != null) req.put("catch_after_ms", catchAfterMs);
                if (catchHoldMs != null) req.put("catch_hold_ms", catchHoldMs);
                if (catchBackPx != null) req.put("catch_back_px", catchBackPx);
                try {
                    JSONObject reply = dex.request(req, admission);
                    reply.put("mode", "dex");
                    return reply;
                } catch (DexBackend.NotConnectedException notDispatched) {
                    MutationGate.checkAdmitted(admission);
                    throw new UnsupportedOperationException("swipe_catch requires Full Access (DEX) mode");
                } catch (DexBackend.RequestInterruptedException notDispatched) {
                    throw notDispatched;
                } catch (IOException lostAfterDispatch) {
                    return unknownOutcome("swipe_catch");
                }
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    public JSONObject heldDrag(float x1, float y1, float x2, float y2, long durationMs, Double holdMs)
            throws Exception {
        return heldDrag(x1, y1, x2, y2, durationMs, holdMs, null);
    }

    public JSONObject heldDrag(
            float x1, float y1, float x2, float y2, long durationMs, Double holdMs,
            MutationAdmission admission) throws Exception {
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            try {
                if (dex.isConnected()) {
                    try {
                        JSONObject req = new JSONObject();
                        req.put("op", "held_drag");
                        req.put("x1", x1);
                        req.put("y1", y1);
                        req.put("x2", x2);
                        req.put("y2", y2);
                        req.put("duration_ms", durationMs);
                        if (holdMs != null) req.put("hold_ms", holdMs);
                        JSONObject reply = dex.request(req, admission);
                        reply.put("mode", "dex");
                        return reply;
                    } catch (DexBackend.NotConnectedException notDispatched) {
                        MutationGate.checkAdmitted(admission);
                        if (!a11y.isConnected()) throw notDispatched;
                    } catch (DexBackend.RequestInterruptedException notDispatched) {
                        throw notDispatched;
                    } catch (IOException lostAfterDispatch) {
                        return unknownOutcome("held_drag");
                    }
                }
                MutationGate.checkAdmitted(admission);
                long[] timing = a11y.heldDrag(
                        x1, y1, x2, y2, durationMs,
                        holdMs == null ? Double.NaN : holdMs,
                        admission);
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "held_drag");
                resp.put("mode", "accessibility");
                resp.put("lift_ms", timing[0]);
                resp.put("hold_ms", timing[1]);
                resp.put("late_ms", timing[2]);
                return resp;
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    public JSONObject key(int keyCode) throws Exception {
        return key(keyCode, null);
    }

    public JSONObject key(int keyCode, MutationAdmission admission) throws Exception {
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            try {
                if (dex.isConnected()) {
                    try {
                        JSONObject req = new JSONObject();
                        req.put("op", "key");
                        req.put("key_code", keyCode);
                        JSONObject reply = dex.request(req, admission);
                        reply.put("mode", "dex");
                        return reply;
                    } catch (DexBackend.NotConnectedException notDispatched) {
                        MutationGate.checkAdmitted(admission);
                        if (!a11y.isConnected()) throw notDispatched;
                    } catch (DexBackend.RequestInterruptedException notDispatched) {
                        throw notDispatched;
                    } catch (IOException lostAfterDispatch) {
                        return unknownOutcome("key");
                    }
                }
                MutationGate.checkAdmitted(admission);
                a11y.key(keyCode, admission);
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "key");
                resp.put("mode", "accessibility");
                resp.put("key_code", keyCode);
                return resp;
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    public JSONObject globalAction(String action) throws Exception {
        return globalAction(action, null);
    }

    public JSONObject globalAction(String action, MutationAdmission admission) throws Exception {
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            if ("back".equals(action)) return key(LocalEngineBridge.KEYCODE_BACK, admission);
            if ("home".equals(action)) return key(LocalEngineBridge.KEYCODE_HOME, admission);
            if ("recents".equals(action)) return key(LocalEngineBridge.KEYCODE_APP_SWITCH, admission);
            try {
                MutationGate.checkAdmitted(admission);
                a11y.globalAction(action, admission);
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", action);
                resp.put("mode", "accessibility");
                return resp;
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    public JSONObject type(String text, boolean clear, boolean secret) throws Exception {
        return type(text, clear, secret, null);
    }

    public JSONObject type(String text, boolean clear, boolean secret, MutationAdmission admission)
            throws Exception {
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            if (secret && text != null && !text.isEmpty()) {
                LocalEngineBridge.rememberSecret(text);
            }
            try {
                if (dex.isConnected()) {
                    if (clear) {
                        LocalEngineBridge.validateDexTypeText(text);
                    }
                    try {
                        JSONObject reply;
                        if (clear) {
                            reply = dex.replaceText(text, secret, admission);
                        } else {
                            JSONObject req = new JSONObject();
                            req.put("op", "type");
                            req.put("text", text);
                            req.put("secret", secret);
                            reply = dex.request(req, admission);
                        }
                        reply.put("mode", "dex");
                        return reply;
                    } catch (DexBackend.NotConnectedException notDispatched) {
                        MutationGate.checkAdmitted(admission);
                        if (!a11y.isConnected()) throw notDispatched;
                    } catch (DexBackend.RequestInterruptedException notDispatched) {
                        throw notDispatched;
                    } catch (IOException lostAfterDispatch) {
                        return unknownOutcome("type");
                    }
                }
                MutationGate.checkAdmitted(admission);
                int delivered = a11y.type(text, clear, secret, admission);
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "type");
                resp.put("mode", "accessibility");
                resp.put("injected", delivered);
                resp.put("expected", text.length());
                return resp;
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    public JSONObject clear() throws Exception {
        return clear(null);
    }

    public JSONObject clear(MutationAdmission admission) throws Exception {
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            try {
                if (dex.isConnected()) {
                    try {
                        JSONObject req = new JSONObject();
                        req.put("op", "clear");
                        JSONObject reply = dex.request(req, admission);
                        reply.put("mode", "dex");
                        return reply;
                    } catch (DexBackend.NotConnectedException notDispatched) {
                        MutationGate.checkAdmitted(admission);
                        if (!a11y.isConnected()) throw notDispatched;
                    } catch (DexBackend.RequestInterruptedException notDispatched) {
                        throw notDispatched;
                    } catch (IOException lostAfterDispatch) {
                        return unknownOutcome("clear");
                    }
                }
                MutationGate.checkAdmitted(admission);
                a11y.clear(admission);
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "clear");
                resp.put("mode", "accessibility");
                return resp;
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    public JSONObject setOverlay(boolean enabled) throws Exception {
        return setOverlay(enabled, null);
    }

    public JSONObject setOverlay(boolean enabled, MutationAdmission admission) throws Exception {
        MutationGate.checkAdmitted(admission);
        try {
            a11y.setOverlayEnabled(enabled, admission);
            JSONObject resp = new JSONObject();
            resp.put("ok", true);
            resp.put("op", "overlay");
            resp.put("enabled", a11y.isOverlayEnabled());
            return resp;
        } finally {
            a11y.invalidateScreenshotCache();
        }
    }

    public JSONArray listApps() throws Exception {
        return a11y.listApps();
    }

    public JSONObject openApp(String packageName) throws Exception {
        return openApp(packageName, null);
    }

    public JSONObject openApp(String packageName, MutationAdmission admission) throws Exception {
        try (MutationGate.Permit ignored = mutationGate.acquire(admission)) {
            try {
                MutationGate.checkAdmitted(admission);
                a11y.openApp(packageName, admission);
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "open_app");
                resp.put("package", packageName);
                return resp;
            } finally {
                a11y.invalidateScreenshotCache();
            }
        }
    }

    private static JSONObject unknownOutcome(String op) throws Exception {
        JSONObject resp = new JSONObject();
        resp.put("ok", false);
        resp.put("op", op);
        resp.put("mode", "dex");
        resp.put("outcome_unknown", true);
        resp.put("error", DEX_DISPATCH_LOST_ERROR);
        return resp;
    }

    private int[] displaySize() {
        try {
            WindowManager wm = appContext.getSystemService(WindowManager.class);
            if (wm != null) {
                Rect bounds = wm.getMaximumWindowMetrics().getBounds();
                return new int[] {bounds.width(), bounds.height()};
            }
        } catch (Throwable ignored) {
        }
        return new int[] {0, 0};
    }
}
