package com.lusor.agent;

import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.util.List;

interface TreeSource {

    void ensureConnected() throws Exception;

    void disconnect();

    Bridge current();

    interface Bridge {
        AccessibilityNodeInfo getRootInActiveWindow();

        List<AccessibilityWindowInfo> getWindows();

        void clearCache();
    }
}
