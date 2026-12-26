package ai.lusor.local.shizuku;

import android.content.ComponentName;
import android.content.Context;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.os.IBinder;
import android.os.RemoteException;

import java.io.Closeable;
import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Function;

import rikka.shizuku.Shizuku;

/**
 * Optional Shizuku bridge (MIT Shizuku-API). Used only when Shizuku is
 * installed, running with shell uid 2000, and explicitly granted by the user.
 */
public final class ShizukuBridge implements Closeable {

    private static final int SHELL_UID = 2000;
    private static final long DEFAULT_BIND_TIMEOUT_MS = 15_000L;
    private static final String TAG_PREFIX =
            "local_shell_" + UUID.randomUUID().toString().substring(0, 8) + "_";
    private static final AtomicLong BIND_SEQ = new AtomicLong(0L);

    interface BindOps {
        void bindUserService(Shizuku.UserServiceArgs args, ServiceConnection connection);
        void unbindUserService(Shizuku.UserServiceArgs args, ServiceConnection connection, boolean remove);
    }

    private static final BindOps DEFAULT_BIND_OPS = new BindOps() {
        @Override
        public void bindUserService(Shizuku.UserServiceArgs args, ServiceConnection connection) {
            Shizuku.bindUserService(args, connection);
        }

        @Override
        public void unbindUserService(
                Shizuku.UserServiceArgs args, ServiceConnection connection, boolean remove) {
            Shizuku.unbindUserService(args, connection, remove);
        }
    };

    private final Shizuku.UserServiceArgs args;
    private final String serviceTag;
    private final ServiceConnection connection;
    private final IBinder binder;
    private final ILocalShellService service;
    private final Runnable onDisconnect;
    private final BindOps bindOps;
    private final AtomicBoolean disconnectNotified = new AtomicBoolean(false);
    private final AtomicBoolean closed = new AtomicBoolean(false);
    private final IBinder.DeathRecipient deathRecipient;
    private final Object livenessLock = new Object();
    private int activeEngineGeneration;
    private int highestExitedGeneration;
    private final IShellExitCallback.Stub exitCallback = new IShellExitCallback.Stub() {
        @Override
        public void onEngineExited(int generation) {
            handleEngineExited(generation);
        }
    };
    private volatile boolean alive = true;

    ShizukuBridge(
            Shizuku.UserServiceArgs args,
            String serviceTag,
            ServiceConnection connection,
            IBinder binder,
            ILocalShellService service,
            Runnable onDisconnect,
            BindOps bindOps) {
        this.args = args;
        this.serviceTag = serviceTag;
        this.connection = connection;
        this.binder = binder;
        this.service = service;
        this.onDisconnect = onDisconnect;
        this.bindOps = bindOps != null ? bindOps : DEFAULT_BIND_OPS;
        this.deathRecipient = this::markDisconnected;
        try {
            binder.linkToDeath(deathRecipient, 0);
            service.setExitCallback(exitCallback);
        } catch (RemoteException e) {
            markDisconnected();
        }
    }

    static String nextServiceTag() {
        return TAG_PREFIX + BIND_SEQ.incrementAndGet();
    }

    static Shizuku.UserServiceArgs createUserServiceArgs(String packageName, String tag) {
        return new Shizuku.UserServiceArgs(
                new ComponentName(packageName, LocalShellUserService.class.getName()))
                .tag(tag)
                .daemon(false)
                .processNameSuffix("local_shell")
                .debuggable(false)
                .version(1);
    }

    String serviceTag() {
        return serviceTag;
    }

    Shizuku.UserServiceArgs userServiceArgs() {
        return args;
    }

    public static boolean isBinderAvailable() {
        try {
            return Shizuku.pingBinder() && Shizuku.getUid() == SHELL_UID;
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static boolean isUsable() {
        try {
            return isBinderAvailable()
                    && Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static void requestPermission(int requestCode) {
        try {
            if (isBinderAvailable() && !Shizuku.isPreV11()) {
                Shizuku.requestPermission(requestCode);
            }
        } catch (Throwable ignored) {
        }
    }

    public static ShizukuBridge open(Context context) throws IOException {
        return open(context, null);
    }

    public static ShizukuBridge open(Context context, Runnable onDisconnect) throws IOException {
        if (!isUsable()) return null;
        return open(
                context.getPackageName(),
                onDisconnect,
                DEFAULT_BIND_OPS,
                ILocalShellService.Stub::asInterface,
                DEFAULT_BIND_TIMEOUT_MS);
    }

    static ShizukuBridge open(
            String packageName,
            Runnable onDisconnect,
            BindOps ops,
            Function<IBinder, ILocalShellService> binderAdapter,
            long bindTimeoutMs)
            throws IOException {
        // INVARIANT: Each bind gets a unique service tag retained through close() so
        // delayed unbind(remove=true) never tears down a replacement Shizuku service.
        String serviceTag = nextServiceTag();
        Shizuku.UserServiceArgs args = createUserServiceArgs(packageName, serviceTag);
        BlockingQueue<IBinder> bound = new ArrayBlockingQueue<>(1);
        AtomicReference<ShizukuBridge> bridgeRef = new AtomicReference<>();
        AtomicBoolean disconnectedEarly = new AtomicBoolean(false);
        ServiceConnection connection = new ServiceConnection() {
            @Override
            public void onServiceConnected(ComponentName name, IBinder binder) {
                bound.offer(binder);
            }

            @Override
            public void onServiceDisconnected(ComponentName name) {
                disconnectedEarly.set(true);
                ShizukuBridge b = bridgeRef.get();
                if (b != null) b.markDisconnected();
            }
        };
        try {
            ops.bindUserService(args, connection);
        } catch (RuntimeException e) {
            unbindQuietly(ops, args, connection, false);
            throw new IOException("shizuku_bind_failed", e);
        }
        try {
            IBinder binder = bound.poll(bindTimeoutMs, TimeUnit.MILLISECONDS);
            if (binder == null || !binder.pingBinder()) {
                unbindAndRemoveQuietly(ops, args, connection);
                throw new IOException("shizuku_bind_timeout");
            }
            ShizukuBridge bridge = new ShizukuBridge(
                    args,
                    serviceTag,
                    connection,
                    binder,
                    binderAdapter.apply(binder),
                    onDisconnect,
                    ops);
            bridgeRef.set(bridge);
            if (disconnectedEarly.get()) {
                bridge.markDisconnected();
            }
            return bridge;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            unbindAndRemoveQuietly(ops, args, connection);
            throw new IOException("interrupted", e);
        }
    }

    public boolean isAlive() {
        return alive && binder.isBinderAlive();
    }

    private void handleEngineExited(int generation) {
        boolean shouldDisconnect = false;
        synchronized (livenessLock) {
            if (generation > highestExitedGeneration) {
                highestExitedGeneration = generation;
            }
            if (activeEngineGeneration > 0 && generation == activeEngineGeneration) {
                shouldDisconnect = true;
            }
        }
        if (shouldDisconnect) {
            markDisconnected();
        }
    }

    private void markDisconnected() {
        alive = false;
        if (onDisconnect != null && disconnectNotified.compareAndSet(false, true)) {
            try {
                onDisconnect.run();
            } catch (Throwable ignored) {
            }
        }
    }

    public String dexSha256() throws IOException {
        try {
            return service.dexSha256();
        } catch (RemoteException e) {
            throw new IOException("shizuku_ipc_failed", e);
        }
    }

    public boolean stageDex(byte[] dexBytes) throws IOException {
        try {
            return service.stageDex(dexBytes);
        } catch (RemoteException e) {
            throw new IOException("shizuku_ipc_failed", e);
        }
    }

    public boolean startEngine() throws IOException {
        try {
            if (!service.startEngine()) {
                return false;
            }
            int gen = service.engineGeneration();
            boolean alreadyExited = false;
            synchronized (livenessLock) {
                activeEngineGeneration = gen;
                if (gen > 0 && highestExitedGeneration >= gen) {
                    alreadyExited = true;
                }
            }
            if (alreadyExited) {
                markDisconnected();
                return false;
            }
            return true;
        } catch (RemoteException e) {
            throw new IOException("shizuku_ipc_failed", e);
        }
    }

    public String sendEngineRequest(String jsonLine, int timeoutMs) throws IOException {
        try {
            return service.sendEngineRequest(jsonLine, timeoutMs);
        } catch (RemoteException e) {
            throw new IOException("shizuku_ipc_failed", e);
        }
    }

    public boolean isEngineRunning() {
        if (!alive) return false;
        try {
            return binder.pingBinder() && service.isEngineRunning();
        } catch (Throwable ignored) {
            return false;
        }
    }

    @Override
    public void close() {
        alive = false;
        disconnectNotified.set(true);
        if (!closed.compareAndSet(false, true)) {
            return;
        }
        try { service.setExitCallback(null); } catch (Throwable ignored) {}
        try { binder.unlinkToDeath(deathRecipient, 0); } catch (Throwable ignored) {}
        try { service.stopEngine(); } catch (Throwable ignored) {}
        if (args != null && connection != null) {
            unbindAndRemoveQuietly(bindOps, args, connection);
        }
    }

    private static void unbindAndRemoveQuietly(
            BindOps ops, Shizuku.UserServiceArgs args, ServiceConnection connection) {
        unbindQuietly(ops, args, connection, false);
        unbindQuietly(ops, args, connection, true);
    }

    private static void unbindQuietly(
            BindOps ops, Shizuku.UserServiceArgs args, ServiceConnection connection, boolean remove) {
        try {
            ops.unbindUserService(args, connection, remove);
        } catch (Throwable ignored) {
        }
    }
}
