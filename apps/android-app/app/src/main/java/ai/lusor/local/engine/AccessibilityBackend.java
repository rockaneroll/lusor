package ai.lusor.local.engine;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.provider.Settings;

import com.lusor.agent.LocalEngineBridge;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Mode A backend backed by {@link LusorAccessibilityService}. Works right after
 * APK install and enabling Accessibility in Android Settings with no computer
 * or ADB connection required.
 */
public final class AccessibilityBackend {

    private static final Pattern PACKAGE_NAME = Pattern.compile(
            "^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$");

    private final Context appContext;

    public AccessibilityBackend(Context context) {
        this.appContext = context.getApplicationContext();
    }

    public boolean isConnected() {
        return LusorAccessibilityService.getActive() != null;
    }

    public boolean isEnabledInSettings() {
        String enabled = Settings.Secure.getString(
                appContext.getContentResolver(),
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        if (enabled == null || enabled.isEmpty()) return false;
        String expected = appContext.getPackageName() + "/" + LusorAccessibilityService.class.getName();
        String shortName = appContext.getPackageName() + "/.engine.LusorAccessibilityService";
        for (String entry : enabled.split(":")) {
            if (expected.equals(entry) || shortName.equals(entry)) return true;
        }
        return false;
    }

    public boolean isOverlayEnabled() {
        LusorAccessibilityService svc = LusorAccessibilityService.getActive();
        return svc != null && svc.isOverlayEnabled();
    }

    public void setOverlayEnabled(boolean enabled) throws Exception {
        setOverlayEnabled(enabled, null);
    }

    public void setOverlayEnabled(boolean enabled, EngineController.MutationAdmission admission)
            throws Exception {
        requireService().setOverlayEnabled(enabled, admission);
    }

    public JSONObject captureTree(LocalEngineBridge.CaptureOptions options) throws Exception {
        return requireService().bridge().captureTree(options);
    }

    public byte[] takeScreenshot(String format, int quality) throws IOException {
        LusorAccessibilityService svc = LusorAccessibilityService.getActive();
        if (svc == null) throw new IOException("accessibility service is not enabled");
        return svc.captureScreenshot(format, quality);
    }

    public void invalidateScreenshotCache() {
        LusorAccessibilityService svc = LusorAccessibilityService.getActive();
        if (svc != null) {
            svc.invalidateScreenshotCache();
        }
    }

    public int tap(float x, float y, Double count, Double intervalMs, Double holdMs) {
        return tap(x, y, count, intervalMs, holdMs, null);
    }

    public int tap(
            float x, float y, Double count, Double intervalMs, Double holdMs,
            EngineController.MutationAdmission admission) {
        return requireService().gestures().tap(x, y, count, intervalMs, holdMs, admission);
    }

    public long swipe(float x1, float y1, float x2, float y2, long durationMs) {
        return swipe(x1, y1, x2, y2, durationMs, null);
    }

    public long swipe(
            float x1, float y1, float x2, float y2, long durationMs,
            EngineController.MutationAdmission admission) {
        return requireService().gestures().swipe(x1, y1, x2, y2, durationMs, admission);
    }

    public long[] heldDrag(float x1, float y1, float x2, float y2, long durationMs, double holdMs) {
        return heldDrag(x1, y1, x2, y2, durationMs, holdMs, null);
    }

    public long[] heldDrag(
            float x1, float y1, float x2, float y2, long durationMs, double holdMs,
            EngineController.MutationAdmission admission) {
        return requireService().gestures().heldDrag(x1, y1, x2, y2, durationMs, holdMs, admission);
    }

    public void key(int keyCode) {
        key(keyCode, null);
    }

    public void key(int keyCode, EngineController.MutationAdmission admission) {
        requireService().gestures().key(keyCode, admission);
    }

    public void globalAction(String name) {
        globalAction(name, null);
    }

    public void globalAction(String name, EngineController.MutationAdmission admission) {
        A11yGestureRunner g = requireService().gestures();
        switch (name) {
            case "back":
                g.performGlobal(AccessibilityService.GLOBAL_ACTION_BACK, name, admission);
                return;
            case "home":
                g.performGlobal(AccessibilityService.GLOBAL_ACTION_HOME, name, admission);
                return;
            case "recents":
                g.performGlobal(AccessibilityService.GLOBAL_ACTION_RECENTS, name, admission);
                return;
            case "notifications":
                g.performGlobal(AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS, name, admission);
                return;
            case "quick_settings":
                g.performGlobal(AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS, name, admission);
                return;
            default:
                throw new IllegalArgumentException("unsupported global action: " + name);
        }
    }

    public int type(String text, boolean clear, boolean secret) {
        return type(text, clear, secret, null);
    }

    public int type(
            String text, boolean clear, boolean secret,
            EngineController.MutationAdmission admission) {
        return requireService().gestures().type(text, clear, secret, admission);
    }

    public void clear() {
        clear(null);
    }

    public void clear(EngineController.MutationAdmission admission) {
        requireService().gestures().clear(admission);
    }

    public JSONArray listApps() throws Exception {
        PackageManager pm = appContext.getPackageManager();
        Intent launcher = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> resolved = pm.queryIntentActivities(launcher, 0);
        Map<String, String> byPackage = new LinkedHashMap<>();
        for (ResolveInfo info : resolved) {
            if (info == null || info.activityInfo == null) continue;
            String pkg = info.activityInfo.packageName;
            if (pkg == null || pkg.isEmpty() || byPackage.containsKey(pkg)) continue;
            CharSequence label = info.loadLabel(pm);
            byPackage.put(pkg, label == null ? pkg : label.toString());
        }
        List<Map.Entry<String, String>> entries = new ArrayList<>(byPackage.entrySet());
        entries.sort(Comparator.comparing(e -> e.getValue().toLowerCase(java.util.Locale.ROOT)));
        JSONArray out = new JSONArray();
        for (Map.Entry<String, String> e : entries) {
            JSONObject obj = new JSONObject();
            obj.put("package", e.getKey());
            obj.put("label", e.getValue());
            out.put(obj);
        }
        return out;
    }

    public void openApp(String packageName) {
        openApp(packageName, null);
    }

    public void openApp(String packageName, EngineController.MutationAdmission admission) {
        if (packageName == null
                || packageName.length() > 255
                || !PACKAGE_NAME.matcher(packageName).matches()) {
            throw new IllegalArgumentException("invalid package name");
        }
        PackageManager pm = appContext.getPackageManager();
        Intent launch = pm.getLaunchIntentForPackage(packageName);
        if (launch == null) {
            throw new AppNotFoundException("app not found or not launchable: " + packageName);
        }
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        if (admission != null && !admission.isAdmitted()) {
            throw new EngineController.ServerStoppedException();
        }
        if (Thread.currentThread().isInterrupted()) {
            throw new IllegalStateException("open_app interrupted");
        }
        appContext.startActivity(launch);
    }

    public static final class AppNotFoundException extends RuntimeException {
        public AppNotFoundException(String message) {
            super(message);
        }
    }

    private static LusorAccessibilityService requireService() {
        LusorAccessibilityService svc = LusorAccessibilityService.getActive();
        if (svc == null) {
            throw new IllegalStateException("accessibility service is not enabled");
        }
        return svc;
    }
}
