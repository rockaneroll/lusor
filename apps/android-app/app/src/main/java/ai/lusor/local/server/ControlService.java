package ai.lusor.local.server;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;

import ai.lusor.local.LocalApp;
import ai.lusor.local.LocalStore;
import ai.lusor.local.R;
import ai.lusor.local.adb.AdbDiscovery;
import ai.lusor.local.engine.EngineController;
import ai.lusor.local.ui.MainActivity;

/**
 * Foreground service hosting {@link LocalControlServer} and managing Wireless
 * Debugging inline-reply pairing and Full Access DEX connection lifecycle.
 */
public final class ControlService extends Service {

    public static final String ACTION_START_SERVER = "ai.lusor.local.START_SERVER";
    public static final String ACTION_STOP_SERVER = "ai.lusor.local.STOP_SERVER";
    public static final String ACTION_RESTART_SERVER = "ai.lusor.local.RESTART_SERVER";
    public static final String ACTION_WATCH_PAIRING = "ai.lusor.local.WATCH_PAIRING";
    public static final String ACTION_PAIR_SUBMIT = "ai.lusor.local.PAIR_SUBMIT";
    public static final String ACTION_CONNECT_DEX = "ai.lusor.local.CONNECT_DEX";
    public static final String ACTION_DISCONNECT_DEX = "ai.lusor.local.DISCONNECT_DEX";

    public static final String EXTRA_PORT = "pairing_port";
    public static final String EXTRA_CODE = "pairing_code";
    public static final String EXTRA_REQUEST_GENERATION = "request_generation";
    private static final String REMOTE_INPUT_CODE = "pairing_code_input";

    public static final String CHANNEL_SERVER = "lusor_local_server";
    public static final String CHANNEL_PAIRING = "lusor_local_pairing";
    private static final int SERVER_NOTIFICATION_ID = 1001;
    private static final int PAIRING_NOTIFICATION_ID = 1002;
    private static final long PAIRING_WATCH_TIMEOUT_MS = 10 * 60_000L;

    public enum PairingNotificationState {
        AVAILABLE,
        PERMISSION_DENIED,
        NOTIFICATIONS_DISABLED,
        CHANNEL_DISABLED
    }

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "lusor-control-worker");
        t.setDaemon(true);
        return t;
    });
    private final Object watchLock = new Object();
    private final AtomicInteger activeWorkerTasks = new AtomicInteger(0);
    private final AtomicLong pairingGen = new AtomicLong(0);
    private final AtomicLong serviceGeneration = new AtomicLong(0);
    private final Runnable watchTimeout = () -> {
        pairingGen.incrementAndGet();
        endPairingWatch();
        stopSelfIfIdle();
    };
    private final Runnable engineStateListener = this::updateServerNotificationOnMain;
    private volatile boolean destroyed;
    private volatile boolean foregroundActive;
    private String lastServerNotificationTitle;
    private String lastServerNotificationBody;
    private boolean pairingActive;
    private AdbDiscovery.Watch pairingWatch;
    private int watchGeneration;
    private int lastPairingMessageResId;
    private int lastPairingPort = -1;

    public static PairingNotificationState checkPairingNotifications(Context context) {
        ensureChannels(context);
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return PairingNotificationState.PERMISSION_DENIED;
        }
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null || !nm.areNotificationsEnabled()) {
            return PairingNotificationState.NOTIFICATIONS_DISABLED;
        }
        NotificationChannel ch = nm.getNotificationChannel(CHANNEL_PAIRING);
        if (ch != null && ch.getImportance() == NotificationManager.IMPORTANCE_NONE) {
            return PairingNotificationState.CHANNEL_DISABLED;
        }
        return PairingNotificationState.AVAILABLE;
    }

    public static void ensureChannels(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm == null) return;
        nm.createNotificationChannel(new NotificationChannel(
                CHANNEL_SERVER,
                context.getString(R.string.channel_server_name),
                NotificationManager.IMPORTANCE_LOW));
        nm.createNotificationChannel(new NotificationChannel(
                CHANNEL_PAIRING,
                context.getString(R.string.channel_pairing_name),
                NotificationManager.IMPORTANCE_HIGH));
    }

    public static void startServer(Context context) {
        LocalApp app = LocalApp.get();
        long gen = app.server().nextLifecycleGeneration(() -> app.store().setServerRequested(true));
        context.startForegroundService(new Intent(context, ControlService.class)
                .setAction(ACTION_START_SERVER)
                .putExtra(EXTRA_REQUEST_GENERATION, gen));
    }

    public static void stopServer(Context context) {
        LocalApp app = LocalApp.get();
        long gen = app.server().requestStop(() -> app.store().setServerRequested(false));
        try {
            context.startService(new Intent(context, ControlService.class)
                    .setAction(ACTION_STOP_SERVER)
                    .putExtra(EXTRA_REQUEST_GENERATION, gen));
        } catch (IllegalStateException ignored) {
        }
    }

    public static void restartServer(Context context) {
        LocalApp app = LocalApp.get();
        long gen = app.server().nextRestartGeneration(() -> app.store().setServerRequested(true));
        context.startForegroundService(new Intent(context, ControlService.class)
                .setAction(ACTION_RESTART_SERVER)
                .putExtra(EXTRA_REQUEST_GENERATION, gen));
    }

    public static void startPairingWatch(Context context) {
        context.startForegroundService(new Intent(context, ControlService.class).setAction(ACTION_WATCH_PAIRING));
    }

    public static void connectDex(Context context) {
        context.startForegroundService(new Intent(context, ControlService.class).setAction(ACTION_CONNECT_DEX));
    }

    public static void disconnectDex(Context context) {
        try {
            context.startService(new Intent(context, ControlService.class).setAction(ACTION_DISCONNECT_DEX));
        } catch (IllegalStateException ignored) {
            LocalApp.get().engine().dex().disconnect();
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannels(this);
        EngineController.addStateListener(engineStateListener);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        ensureChannels(this);
        updateServerNotificationOnMain();
        repostPairingNotificationIfActiveOnMain();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureChannels(this);
        LocalStore store = LocalApp.get().store();
        LocalControlServer server = LocalApp.get().server();

        if (intent == null) {
            final long gen = admitServerIntent(
                    server, true, false, -1L, store::isServerRequested,
                    () -> store.setServerRequested(true));
            if (gen <= 0L) {
                clearForegroundState();
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
                return START_NOT_STICKY;
            }
            recordServiceGeneration(gen);
            promoteForeground(ACTION_START_SERVER);
            runWorkerTask(() -> {
                if (executeServerTransition(
                        server, false, gen, () -> !destroyed, () -> store.setServerRequested(false))) {
                    updateServerNotificationOnMain();
                }
            });
            return START_STICKY;
        }

        String action = intent.getAction();
        long intentGen = intent.getLongExtra(EXTRA_REQUEST_GENERATION, -1L);

        if (ACTION_STOP_SERVER.equals(action)) {
            long stopGen = admitStopIntentGeneration(
                    server, intentGen, () -> store.setServerRequested(false));
            if (stopGen <= 0L) {
                return (server.isDesiredRunning() || store.isServerRequested())
                        ? START_STICKY
                        : START_NOT_STICKY;
            }
            recordServiceGeneration(stopGen);
            pairingGen.incrementAndGet();
            endPairingWatch();
            clearForegroundState();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_DISCONNECT_DEX.equals(action)) {
            runWorkerTask(() -> {
                LocalApp.get().engine().dex().disconnect();
                updateServerNotificationOnMain();
            });
            return store.isServerRequested() ? START_STICKY : START_NOT_STICKY;
        }

        promoteForeground(action);

        if (ACTION_START_SERVER.equals(action) || ACTION_RESTART_SERVER.equals(action)) {
            final boolean restart = ACTION_RESTART_SERVER.equals(action);
            final long gen = admitServerIntent(
                    server, false, restart, intentGen, store::isServerRequested,
                    () -> store.setServerRequested(true));
            if (gen <= 0L) {
                if (!server.isRunningOrStarting()
                        && !server.isDesiredRunning()
                        && !store.isServerRequested()
                        && !isWatchingPairing()
                        && activeWorkerTasks.get() == 0) {
                    clearForegroundState();
                    stopForeground(STOP_FOREGROUND_REMOVE);
                    stopSelf(startId);
                    return START_NOT_STICKY;
                }
                return (server.isDesiredRunning() || store.isServerRequested())
                        ? START_STICKY
                        : START_NOT_STICKY;
            }
            recordServiceGeneration(gen);
            runWorkerTask(() -> {
                if (executeServerTransition(
                        server, restart, gen, () -> !destroyed, () -> store.setServerRequested(false))) {
                    updateServerNotificationOnMain();
                }
            });
            return START_STICKY;
        }

        if (ACTION_WATCH_PAIRING.equals(action)) {
            if (checkPairingNotifications(this) != PairingNotificationState.AVAILABLE) {
                stopSelfIfIdle();
                return store.isServerRequested() ? START_STICKY : START_NOT_STICKY;
            }
            pairingGen.incrementAndGet();
            beginPairingWatch();
            postPairingNotification(R.string.notification_pairing_prompt, -1);
            return store.isServerRequested() ? START_STICKY : START_NOT_STICKY;
        }

        if (ACTION_PAIR_SUBMIT.equals(action)) {
            Bundle results = RemoteInput.getResultsFromIntent(intent);
            CharSequence typed = results == null ? null : results.getCharSequence(REMOTE_INPUT_CODE);
            String code = typed != null ? typed.toString().trim() : intent.getStringExtra(EXTRA_CODE);
            int port = intent.getIntExtra(EXTRA_PORT, -1);
            endPairingWatch();
            final long gen = pairingGen.incrementAndGet();
            runWorkerTask(() -> {
                if (shouldAbortPairingAttempt(
                        destroyed, gen, pairingGen.get(), Thread.currentThread().isInterrupted())) {
                    return;
                }
                String result = LocalApp.get().engine().dex().pairWirelessDebugging(
                        code, port, () -> destroyed || gen != pairingGen.get());
                if (shouldAbortPairingAttempt(
                        destroyed, gen, pairingGen.get(), Thread.currentThread().isInterrupted())) {
                    return;
                }
                if ("paired".equals(result)) {
                    try {
                        LocalApp.get().engine().dex().connect();
                    } catch (IOException ignored) {
                    }
                    if (!destroyed) {
                        updateServerNotificationOnMain();
                    }
                } else if (isRetryablePairingResult(result)) {
                    int retryMsgResId = ("pairing_code_wrong".equals(result) || "pairing_code_invalid".equals(result))
                            ? R.string.notification_pairing_retry_wrong_code
                            : R.string.notification_pairing_retry_failed;
                    main.post(() -> {
                        if (destroyed || gen != pairingGen.get()) {
                            return;
                        }
                        if (checkPairingNotifications(this) == PairingNotificationState.AVAILABLE) {
                            beginPairingWatch();
                            postPairingNotification(retryMsgResId, -1);
                        }
                    });
                }
            });
            return store.isServerRequested() ? START_STICKY : START_NOT_STICKY;
        }

        if (ACTION_CONNECT_DEX.equals(action)) {
            runWorkerTask(() -> {
                try {
                    LocalApp.get().engine().dex().connect();
                } catch (IOException ignored) {
                }
                updateServerNotificationOnMain();
            });
            return store.isServerRequested() ? START_STICKY : START_NOT_STICKY;
        }

        stopSelfIfIdle();
        return START_NOT_STICKY;
    }

    private void recordServiceGeneration(long gen) {
        if (gen > 0L) {
            serviceGeneration.accumulateAndGet(gen, Math::max);
        }
    }

    static long admitServerIntent(
            LocalControlServer server,
            boolean isNullIntent,
            boolean restart,
            long intentGeneration,
            BooleanSupplier isServerRequested,
            Runnable onAccept) {
        return server.admitLifecycleIntent(
                isNullIntent, restart, intentGeneration, isServerRequested, onAccept);
    }

    static long admitStopIntentGeneration(
            LocalControlServer server,
            long intentGeneration,
            Runnable onStop) {
        return server.admitStopIntent(intentGeneration, onStop);
    }

    static boolean admitStopIntent(
            LocalControlServer server,
            long intentGeneration,
            Runnable onStop) {
        return admitStopIntentGeneration(server, intentGeneration, onStop) > 0L;
    }

    static boolean teardownServiceServer(LocalControlServer server, long ownedGeneration) {
        return server.stopForServiceDestroy(ownedGeneration);
    }

    static boolean executeServerTransition(
            LocalControlServer server,
            boolean restart,
            long expectedGeneration,
            BooleanSupplier allowed,
            Runnable onFailureIfCurrent) {
        if (allowed != null && !allowed.getAsBoolean()) {
            return false;
        }
        if (expectedGeneration != server.currentLifecycleGeneration()) {
            return false;
        }
        try {
            return restart
                    ? server.restartIfCurrent(expectedGeneration, allowed, onFailureIfCurrent)
                    : server.startIfCurrent(expectedGeneration, allowed, onFailureIfCurrent);
        } catch (IOException e) {
            return false;
        }
    }

    static boolean shouldAbortPairingAttempt(
            boolean destroyed, long attemptGen, long currentGen, boolean interrupted) {
        return destroyed || attemptGen != currentGen || interrupted;
    }

    static boolean isRetryablePairingResult(String result) {
        return result != null
                && !"paired".equals(result)
                && !"pairing_interrupted".equals(result);
    }

    private void clearForegroundState() {
        foregroundActive = false;
        lastServerNotificationTitle = null;
        lastServerNotificationBody = null;
    }

    private void promoteForeground(String action) {
        String title = getString(R.string.app_name);
        String body = buildServerNotificationBody();
        Notification notification = buildServerNotification(title, body);
        int type = (ACTION_WATCH_PAIRING.equals(action)
                || ACTION_PAIR_SUBMIT.equals(action)
                || ACTION_CONNECT_DEX.equals(action))
                ? ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
                : ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE;
        try {
            startForeground(SERVER_NOTIFICATION_ID, notification, type);
        } catch (RuntimeException e) {
            startForeground(SERVER_NOTIFICATION_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        }
        lastServerNotificationTitle = title;
        lastServerNotificationBody = body;
        foregroundActive = true;
    }

    private void updateServerNotificationOnMain() {
        if (destroyed || !foregroundActive) return;
        main.post(() -> {
            if (!destroyed && foregroundActive) {
                updateServerNotification();
            }
        });
    }

    private void updateServerNotification() {
        if (destroyed || !foregroundActive) return;
        String title = getString(R.string.app_name);
        String body = buildServerNotificationBody();
        if (title.equals(lastServerNotificationTitle)
                && body.equals(lastServerNotificationBody)) {
            return;
        }
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) {
            nm.notify(SERVER_NOTIFICATION_ID, buildServerNotification(title, body));
            lastServerNotificationTitle = title;
            lastServerNotificationBody = body;
        }
    }

    private String buildServerNotificationBody() {
        LocalControlServer server = LocalApp.get().server();
        EngineController engine = LocalApp.get().engine();
        String mode = engine.activeMode();
        String modeLabel = "dex".equals(mode)
                ? getString(R.string.mode_full_access_dex)
                : "accessibility".equals(mode)
                ? getString(R.string.mode_accessibility)
                : getString(R.string.notification_mode_setup_needed);
        return server.isRunning()
                ? getString(R.string.notification_server_running, server.displayAddress(), modeLabel)
                : getString(R.string.notification_server_active, modeLabel);
    }

    private Notification buildServerNotification(String title, String body) {
        PendingIntent openApp = PendingIntent.getActivity(
                this,
                SERVER_NOTIFICATION_ID,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        return new Notification.Builder(this, CHANNEL_SERVER)
                .setSmallIcon(R.drawable.ic_stat_lusor)
                .setContentTitle(title)
                .setContentText(body)
                .setContentIntent(openApp)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .build();
    }

    private void beginPairingWatch() {
        if (destroyed) return;
        main.removeCallbacks(watchTimeout);
        main.postDelayed(watchTimeout, PAIRING_WATCH_TIMEOUT_MS);
        synchronized (watchLock) {
            if (destroyed) {
                main.removeCallbacks(watchTimeout);
                return;
            }
            pairingActive = true;
            if (pairingWatch != null) return;
            int gen = ++watchGeneration;
            pairingWatch = AdbDiscovery.watch(this, AdbDiscovery.PAIRING, port -> {
                synchronized (watchLock) {
                    if (destroyed || gen != watchGeneration || !pairingActive) return;
                    int msgResId = lastPairingMessageResId != 0
                            ? lastPairingMessageResId
                            : R.string.notification_pairing_prompt;
                    postPairingNotification(msgResId, port);
                }
            });
        }
    }

    private boolean isWatchingPairing() {
        synchronized (watchLock) {
            return pairingActive || pairingWatch != null;
        }
    }

    private void endPairingWatch() {
        main.removeCallbacks(watchTimeout);
        AdbDiscovery.Watch w;
        synchronized (watchLock) {
            watchGeneration++;
            pairingActive = false;
            lastPairingMessageResId = 0;
            lastPairingPort = -1;
            w = pairingWatch;
            pairingWatch = null;
        }
        if (w != null) w.close();
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(PAIRING_NOTIFICATION_ID);
    }

    private void repostPairingNotificationIfActiveOnMain() {
        if (destroyed) return;
        main.post(() -> {
            if (destroyed) return;
            int msgResId;
            int port;
            synchronized (watchLock) {
                if (!pairingActive || lastPairingMessageResId == 0) return;
                msgResId = lastPairingMessageResId;
                port = lastPairingPort;
            }
            postPairingNotification(msgResId, port);
        });
    }

    private void postPairingNotification(int messageResId, int port) {
        synchronized (watchLock) {
            if (pairingActive) {
                lastPairingMessageResId = messageResId;
                lastPairingPort = port;
            }
        }
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        PendingIntent reply = PendingIntent.getForegroundService(
                this,
                PAIRING_NOTIFICATION_ID,
                new Intent(this, ControlService.class)
                        .setAction(ACTION_PAIR_SUBMIT)
                        .putExtra(EXTRA_PORT, port),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE);
        RemoteInput input = new RemoteInput.Builder(REMOTE_INPUT_CODE)
                .setLabel(getString(R.string.notification_pairing_input_label))
                .build();
        Notification.Action action = new Notification.Action.Builder(
                null, getString(R.string.notification_pairing_action), reply)
                .addRemoteInput(input)
                .setAllowGeneratedReplies(false)
                .build();
        Notification notification = new Notification.Builder(this, CHANNEL_PAIRING)
                .setSmallIcon(R.drawable.ic_stat_lusor)
                .setContentTitle(getString(R.string.notification_pairing_title))
                .setContentText(getString(messageResId))
                .setCategory(Notification.CATEGORY_STATUS)
                .addAction(action)
                .setOngoing(true)
                .build();
        nm.notify(PAIRING_NOTIFICATION_ID, notification);
    }

    private void runWorkerTask(Runnable task) {
        activeWorkerTasks.incrementAndGet();
        try {
            worker.execute(() -> {
                try {
                    task.run();
                } finally {
                    activeWorkerTasks.decrementAndGet();
                    stopSelfIfIdle();
                }
            });
        } catch (RuntimeException e) {
            activeWorkerTasks.decrementAndGet();
            stopSelfIfIdle();
        }
    }

    private void stopSelfIfIdle() {
        if (destroyed) return;
        main.post(() -> {
            if (destroyed) return;
            LocalControlServer server = LocalApp.get().server();
            LocalStore store = LocalApp.get().store();
            if (!server.isRunningOrStarting()
                    && !server.isDesiredRunning()
                    && !store.isServerRequested()
                    && !isWatchingPairing()
                    && activeWorkerTasks.get() == 0) {
                clearForegroundState();
                stopForeground(STOP_FOREGROUND_REMOVE);
                stopSelf();
            }
        });
    }

    @Override
    public void onDestroy() {
        destroyed = true;
        pairingGen.incrementAndGet();
        EngineController.removeStateListener(engineStateListener);
        clearForegroundState();
        endPairingWatch();
        main.removeCallbacksAndMessages(null);
        teardownServiceServer(LocalApp.get().server(), serviceGeneration.get());
        worker.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
