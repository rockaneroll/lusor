package ai.lusor.local.notify;

import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import java.util.Arrays;
import java.util.Comparator;

import ai.lusor.local.LocalApp;

public final class LusorNotificationService extends NotificationListenerService {

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        NotificationStore store = LocalApp.get().notifications();
        store.setListenerConnected(true);
        try {
            StatusBarNotification[] active = getActiveNotifications();
            if (active != null && active.length > 0) {
                Arrays.sort(active, Comparator.comparingLong(StatusBarNotification::getPostTime));
                for (StatusBarNotification sbn : active) {
                    store.record(sbn, false);
                }
            }
        } catch (RuntimeException ignored) {
        }
    }

    @Override
    public void onListenerDisconnected() {
        super.onListenerDisconnected();
        LocalApp.get().notifications().setListenerConnected(false);
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        LocalApp.get().notifications().record(sbn, true);
    }
}
