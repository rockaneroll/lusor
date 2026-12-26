package ai.lusor.local.notify;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.os.Bundle;
import android.os.Parcelable;
import android.service.notification.StatusBarNotification;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Thread-safe bounded ring buffer (max 100 entries) for captured device
 * notifications, with bounded asynchronous fan-out to live WebSocket
 * subscribers.
 */
public final class NotificationStore {

    public static final int MAX_ENTRIES = 100;
    public static final int MAX_DISPATCH_QUEUE = 128;
    private static final int MAX_FIELD_CHARS = 4_096;

    public interface Listener {
        void onNotification(JSONObject entryJson);
    }

    private final Context appContext;
    private final Object lock = new Object();
    private final ArrayDeque<JSONObject> ring = new ArrayDeque<>(MAX_ENTRIES);
    private final AtomicLong nextId = new AtomicLong(1);
    private final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private final CopyOnWriteArrayList<Runnable> changeListeners = new CopyOnWriteArrayList<>();
    private final ArrayBlockingQueue<Runnable> dispatchQueue = new ArrayBlockingQueue<>(MAX_DISPATCH_QUEUE);
    private final ThreadPoolExecutor dispatchExecutor = new ThreadPoolExecutor(
            1,
            1,
            0L,
            TimeUnit.MILLISECONDS,
            dispatchQueue,
            r -> {
                Thread t = new Thread(r, "lusor-notify-fanout");
                t.setDaemon(true);
                return t;
            },
            new ThreadPoolExecutor.DiscardOldestPolicy());
    private volatile boolean listenerConnected;

    public NotificationStore(Context context) {
        this.appContext = context == null ? null : context.getApplicationContext();
    }

    public void addListener(Listener listener) {
        if (listener != null) listeners.addIfAbsent(listener);
    }

    public void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    public void addChangeListener(Runnable listener) {
        if (listener != null) changeListeners.addIfAbsent(listener);
    }

    public void removeChangeListener(Runnable listener) {
        changeListeners.remove(listener);
    }

    public int pendingDispatchCount() {
        return dispatchQueue.size();
    }

    public boolean isListenerConnected() {
        return listenerConnected;
    }

    public void setListenerConnected(boolean connected) {
        this.listenerConnected = connected;
        notifyChangeListeners();
    }

    public boolean isAccessGranted() {
        if (appContext == null) return false;
        try {
            NotificationManager nm = appContext.getSystemService(NotificationManager.class);
            if (nm == null) return false;
            return nm.isNotificationListenerAccessGranted(
                    new ComponentName(appContext.getPackageName(), LusorNotificationService.class.getName()));
        } catch (RuntimeException e) {
            return false;
        }
    }

    public void record(StatusBarNotification sbn, boolean broadcast) {
        if (sbn == null) return;
        if (shouldSkip(sbn)) return;
        JSONObject entry = toJson(sbn, nextId.getAndIncrement());
        if (entry == null) return;
        recordEntry(entry, broadcast);
    }

    void recordEntry(JSONObject entry, boolean broadcast) {
        if (entry == null) return;
        synchronized (lock) {
            while (ring.size() >= MAX_ENTRIES) {
                ring.removeFirst();
            }
            ring.addLast(entry);
        }
        notifyChangeListeners();
        if (broadcast && !listeners.isEmpty()) {
            final JSONObject copy = cloneJson(entry);
            dispatchExecutor.execute(() -> {
                for (Listener l : listeners) {
                    try {
                        l.onNotification(copy);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }
    }

    public JSONArray listNotifications() {
        List<JSONObject> snapshot;
        synchronized (lock) {
            snapshot = new ArrayList<>(ring);
        }
        JSONArray out = new JSONArray();
        for (int i = snapshot.size() - 1; i >= 0; i--) {
            out.put(cloneJson(snapshot.get(i)));
        }
        return out;
    }

    public int count() {
        synchronized (lock) {
            return ring.size();
        }
    }

    public void clearNotifications() {
        synchronized (lock) {
            ring.clear();
        }
        notifyChangeListeners();
    }

    private void notifyChangeListeners() {
        for (Runnable r : changeListeners) {
            try {
                r.run();
            } catch (Throwable ignored) {
            }
        }
    }

    private boolean shouldSkip(StatusBarNotification sbn) {
        Notification n = sbn.getNotification();
        if (n == null) return true;
        if (appContext != null
                && appContext.getPackageName().equals(sbn.getPackageName())
                && (n.flags & (Notification.FLAG_ONGOING_EVENT | Notification.FLAG_FOREGROUND_SERVICE)) != 0) {
            return true;
        }
        return false;
    }

    private static JSONObject toJson(StatusBarNotification sbn, long id) {
        try {
            Notification n = sbn.getNotification();
            Bundle ex = n.extras != null ? n.extras : Bundle.EMPTY;
            JSONObject obj = new JSONObject();
            obj.put("id", id);
            obj.put("key", safeStr(sbn.getKey()));
            obj.put("package", safeStr(sbn.getPackageName()));
            obj.put("title", extractTitle(ex));
            obj.put("text", extractText(ex));
            obj.put("sub_text", extractSubText(ex));
            obj.put("timestamp_ms", sbn.getPostTime());
            obj.put("ongoing", (n.flags & Notification.FLAG_ONGOING_EVENT) != 0);
            obj.put("category", n.category == null ? JSONObject.NULL : n.category);
            return obj;
        } catch (Exception e) {
            return null;
        }
    }

    private static Object extractTitle(Bundle ex) {
        CharSequence t = ex.getCharSequence(Notification.EXTRA_TITLE_BIG);
        if (t == null) t = ex.getCharSequence(Notification.EXTRA_TITLE);
        return t == null ? JSONObject.NULL : clamp(t.toString());
    }

    private static Object extractText(Bundle ex) {
        Parcelable[] messages = ex.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (messages != null && messages.length > 0 && messages[messages.length - 1] instanceof Bundle) {
            CharSequence last = ((Bundle) messages[messages.length - 1]).getCharSequence("text");
            if (last != null) return clamp(last.toString());
        }
        CharSequence big = ex.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (big != null) return clamp(big.toString());
        CharSequence text = ex.getCharSequence(Notification.EXTRA_TEXT);
        return text == null ? JSONObject.NULL : clamp(text.toString());
    }

    private static Object extractSubText(Bundle ex) {
        CharSequence sub = ex.getCharSequence(Notification.EXTRA_SUB_TEXT);
        return sub == null ? JSONObject.NULL : clamp(sub.toString());
    }

    private static String safeStr(String s) {
        return s == null ? "" : clamp(s);
    }

    private static String clamp(String s) {
        return s.length() <= MAX_FIELD_CHARS ? s : s.substring(0, MAX_FIELD_CHARS);
    }

    private static JSONObject cloneJson(JSONObject src) {
        try {
            return new JSONObject(src.toString());
        } catch (Exception e) {
            return src;
        }
    }
}
