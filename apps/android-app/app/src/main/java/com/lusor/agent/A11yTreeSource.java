package com.lusor.agent;

import android.accessibilityservice.AccessibilityService;
import android.os.Build;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.util.List;

final class A11yTreeSource implements TreeSource {
    private final Bridge bridge;

    A11yTreeSource(AccessibilityService service) {
        this.bridge = new Bridge() {
            @Override
            public AccessibilityNodeInfo getRootInActiveWindow() {
                return service.getRootInActiveWindow();
            }

            @Override
            public List<AccessibilityWindowInfo> getWindows() {
                return service.getWindows();
            }

            @Override
            public void clearCache() {
                if (Build.VERSION.SDK_INT >= 34) {
                    service.clearCache();
                }
            }
        };
    }

    @Override
    public void ensureConnected() {}

    @Override
    public void disconnect() {}

    @Override
    public Bridge current() {
        return bridge;
    }
}
