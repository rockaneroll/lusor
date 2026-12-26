package com.lusor.agent;

final class SettleQuiet {

    long lastEventTime;
    long lastDeliveredAt;
    int eventCount;
    boolean windowChanged;
    long lastWindowsChangedAt = Long.MIN_VALUE;

    void reset() {
        windowChanged = false;
        eventCount = 0;
    }

    void onEvent(boolean windowsChanged, boolean windowState, long created, long now) {
        if (windowsChanged || windowState) windowChanged = true;
        if (windowsChanged) {
            lastWindowsChangedAt = now;
            return;
        }
        lastEventTime = Math.max(lastEventTime, created);
        lastDeliveredAt = now;
        eventCount++;
    }
}
