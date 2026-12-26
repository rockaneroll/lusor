package com.lusor.agent;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.UiAutomation;
import android.os.HandlerThread;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.List;

final class UiAutomationSource implements TreeSource {

    private final boolean retrieveInteractiveWindows;
    private HandlerThread uiThread;
    private UiAutomation ui;
    private volatile Bridge bridge;
    private volatile UiAutomation interactiveWindowsAppliedOn;
    private long connectedAt;
    private boolean cacheClearUnavailableLogged;
    private String cacheClearPathLogged;

    UiAutomationSource() {
        this(false);
    }

    UiAutomationSource(boolean retrieveInteractiveWindows) {
        this.retrieveInteractiveWindows = retrieveInteractiveWindows;
    }

    @Override
    public synchronized void ensureConnected() throws Exception {
        if (ui != null) return;
        HandlerThread ht = null;
        UiAutomation u = null;
        try {
            ht = new HandlerThread("uisrv-ui-auto");
            ht.start();
            Class<?> uiCls = Class.forName("android.app.UiAutomation");
            Constructor<?> ctor = uiCls.getDeclaredConstructor(
                    Class.forName("android.os.Looper"),
                    Class.forName("android.app.IUiAutomationConnection"));
            ctor.setAccessible(true);
            Object conn = Class.forName("android.app.UiAutomationConnection")
                    .getDeclaredConstructor().newInstance();
            u = (UiAutomation) ctor.newInstance(ht.getLooper(), conn);
            String connectMode;
            Method connectM;
            try {
                connectM = uiCls.getDeclaredMethod("connect", int.class);
                connectM.setAccessible(true);
                connectM.invoke(u, UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
                connectMode = "dont_suppress_a11y";
            } catch (NoSuchMethodException noFlags) {
                connectM = uiCls.getDeclaredMethod("connect");
                connectM.setAccessible(true);
                connectM.invoke(u);
                connectMode = "default (connect(int) absent)";
            }
            if (retrieveInteractiveWindows) {
                applyInteractiveWindowsLocked(u);
            }
            this.uiThread = ht;
            this.ui = u;
            this.bridge = new Bridge(u);
            this.connectedAt = SystemClock.uptimeMillis();
            log("UiAutomation connected mode=" + connectMode);
        } catch (Throwable t) {
            if (u != null) {
                disconnectQuietly(u);
            }
            if (ht != null) {
                try { ht.quitSafely(); } catch (Throwable ignored) {}
            }
            throw t;
        }
    }

    @Override
    public synchronized void disconnect() {
        if (ui != null) {
            disconnectQuietly(ui);
        }
        if (uiThread != null) {
            try { uiThread.quitSafely(); } catch (Throwable ignored) {}
        }
        uiThread = null;
        ui = null;
        bridge = null;
        interactiveWindowsAppliedOn = null;
    }

    void ensureInteractiveWindows() {
        if (!retrieveInteractiveWindows) return;
        UiAutomation live = automationOrNull();
        if (live == null || interactiveWindowsAppliedOn == live) return;
        synchronized (this) {
            if (ui == null || interactiveWindowsAppliedOn == ui) return;
            applyInteractiveWindowsLocked(ui);
        }
    }

    private void applyInteractiveWindowsLocked(UiAutomation target) {
        try {
            AccessibilityServiceInfo info = target.getServiceInfo();
            if (info == null) return;
            int want = info.flags | AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            if (info.flags != want) {
                info.flags = want;
                target.setServiceInfo(info);
            }
            interactiveWindowsAppliedOn = target;
        } catch (Throwable t) {
            log("interactive windows opt-in failed: " + t);
        }
    }

    private static void disconnectQuietly(UiAutomation target) {
        try {
            Method m = target.getClass().getDeclaredMethod("disconnect");
            m.setAccessible(true);
            m.invoke(target);
        } catch (Throwable ignored) {}
    }

    synchronized UiAutomation automationOrNull() {
        return ui;
    }

    @Override
    public TreeSource.Bridge current() {
        return bridge;
    }

    private final class Bridge implements TreeSource.Bridge {
        private final UiAutomation u;

        Bridge(UiAutomation u) {
            this.u = u;
        }

        @Override
        public AccessibilityNodeInfo getRootInActiveWindow() {
            return u.getRootInActiveWindow();
        }

        @Override
        public List<AccessibilityWindowInfo> getWindows() {
            return u.getWindows();
        }

        @Override
        public void clearCache() {
            UiAutomationSource.this.clearCache(u);
        }
    }

    private void clearCache(UiAutomation u) {
        if (android.os.Build.VERSION.SDK_INT >= 34) {
            u.clearCache();
            logCacheClearPath("UiAutomation.clearCache()");
            return;
        }
        try {
            Class<?> c = Class.forName("android.view.accessibility.AccessibilityInteractionClient");
            Object client = c.getMethod("getInstance").invoke(null);
            Method noArg;
            try {
                noArg = c.getMethod("clearCache");
            } catch (NoSuchMethodException e) {
                noArg = null;
            }
            if (noArg != null) {
                noArg.invoke(client);
                logCacheClearPath("AccessibilityInteractionClient.clearCache()");
            } else {
                java.lang.reflect.Field f = UiAutomation.class.getDeclaredField("mConnectionId");
                f.setAccessible(true);
                int connectionId = f.getInt(u);
                c.getMethod("clearCache", int.class).invoke(client, connectionId);
                logCacheClearPath("AccessibilityInteractionClient.clearCache(connectionId)");
            }
        } catch (Throwable t) {
            if (!cacheClearUnavailableLogged) {
                cacheClearUnavailableLogged = true;
                log("accessibility cache clear unavailable (" + t + "). Captures may read cached nodes.");
            }
        }
    }

    private void logCacheClearPath(String path) {
        if (!path.equals(cacheClearPathLogged)) {
            cacheClearPathLogged = path;
            log("accessibility cache clear via " + path);
        }
    }

    private static void log(String m) {
        EngineLog.log(m);
    }
}
