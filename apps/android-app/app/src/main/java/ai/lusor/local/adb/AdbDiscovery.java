package ai.lusor.local.adb;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.SocketException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class AdbDiscovery {
    public static final String CONNECT = "_adb-tls-connect._tcp";
    public static final String PAIRING = "_adb-tls-pairing._tcp";

    private static final long RESOLVE_MS = 5_000;
    private static final long SETTLE_MS = 1_500;
    private static final int PROBE_MS = 300;
    private static final Pattern RENAME_SUFFIX = Pattern.compile(" \\((\\d+)\\)$");

    private AdbDiscovery() {}

    static boolean nameMatches(String guid, String name) {
        return guid == null
                || (name != null && (guid.equals(name) || guid.equals(name.replaceFirst(" \\(\\d+\\)$", ""))));
    }

    private static boolean accepts(int port) {
        try (Socket s = new Socket()) {
            s.connect(new InetSocketAddress("127.0.0.1", port), PROBE_MS);
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    private static final class Candidate {
        final int port;
        final int rename;
        final int order;

        Candidate(int port, int rename, int order) {
            this.port = port;
            this.rename = rename;
            this.order = order;
        }
    }

    private static int rename(String name) {
        Matcher m = RENAME_SUFFIX.matcher(name == null ? "" : name);
        if (!m.find()) return 1;
        try {
            return Integer.parseInt(m.group(1));
        } catch (NumberFormatException e) {
            return 1;
        }
    }

    /**
     * Finds a loopback CONNECT port that accepts TCP connections, or -1 after
     * {@code timeoutMs}. Never used for pairing ports, which are one-shot.
     */
    public static int find(Context context, String type, String guid, long timeoutMs) throws InterruptedException {
        List<Integer> ports = search(context, type, guid, timeoutMs, true);
        return ports.isEmpty() ? -1 : ports.get(0);
    }

    /**
     * Returns resolved own-address ports for {@code type}, newest first, without
     * probing any port.
     */
    public static List<Integer> findAll(Context context, String type, String guid, long timeoutMs)
            throws InterruptedException {
        return search(context, type, guid, timeoutMs, false);
    }

    @SuppressWarnings("deprecation")
    private static List<Integer> search(Context context, String type, String guid, long timeoutMs, boolean probe)
            throws InterruptedException {
        NsdManager nsd = context.getSystemService(NsdManager.class);
        if (nsd == null) return Collections.emptyList();
        BlockingQueue<NsdServiceInfo> found = new ArrayBlockingQueue<>(32);
        BlockingQueue<Integer> failed = new ArrayBlockingQueue<>(1);
        List<Candidate> candidates = new ArrayList<>();
        NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
            @Override public void onStartDiscoveryFailed(String t, int code) { failed.offer(-1); }
            @Override public void onStopDiscoveryFailed(String t, int code) {}
            @Override public void onDiscoveryStarted(String t) {}
            @Override public void onDiscoveryStopped(String t) {}
            @Override public void onServiceLost(NsdServiceInfo info) {}
            @Override public void onServiceFound(NsdServiceInfo info) {
                if (nameMatches(guid, info.getServiceName())) found.offer(info);
            }
        };
        nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener);
        long deadline = System.currentTimeMillis() + timeoutMs;
        long lastActivity = System.currentTimeMillis();
        int order = 0;
        try {
            while (true) {
                long now = System.currentTimeMillis();
                long left = deadline - now;
                if (left <= 0) break;
                if (!probe && !candidates.isEmpty() && now - lastActivity >= SETTLE_MS) break;
                if (failed.poll() != null) break;
                NsdServiceInfo info = found.poll(Math.min(left, 500), TimeUnit.MILLISECONDS);
                if (info == null) continue;
                lastActivity = System.currentTimeMillis();
                NsdServiceInfo resolved = resolve(nsd, info,
                        Math.max(1, Math.min(RESOLVE_MS, deadline - System.currentTimeMillis())));
                lastActivity = System.currentTimeMillis();
                if (resolved == null) continue;
                if (resolved.getPort() <= 0 || !isOwnAddress(resolved.getHost())) continue;
                if (!probe) {
                    candidates.add(new Candidate(resolved.getPort(), rename(info.getServiceName()), order++));
                    continue;
                }
                if (accepts(resolved.getPort())) {
                    return Collections.singletonList(resolved.getPort());
                }
            }
        } finally {
            try { nsd.stopServiceDiscovery(listener); } catch (IllegalArgumentException ignored) {}
        }
        candidates.sort((x, y) -> x.rename != y.rename
                ? Integer.compare(y.rename, x.rename)
                : Integer.compare(y.order, x.order));
        List<Integer> ports = new ArrayList<>(candidates.size());
        for (Candidate c : candidates) ports.add(c.port);
        return ports;
    }

    @SuppressWarnings("deprecation")
    private static NsdServiceInfo resolve(NsdManager nsd, NsdServiceInfo info, long waitMs)
            throws InterruptedException {
        BlockingQueue<NsdServiceInfo> resolved = new ArrayBlockingQueue<>(1);
        nsd.resolveService(info, new NsdManager.ResolveListener() {
            @Override public void onResolveFailed(NsdServiceInfo i, int code) { resolved.offer(i); }
            @Override public void onServiceResolved(NsdServiceInfo i) { resolved.offer(i); }
        });
        NsdServiceInfo r = resolved.poll(waitMs, TimeUnit.MILLISECONDS);
        return r != null && r.getPort() > 0 && r.getHost() != null ? r : null;
    }

    public interface PortListener {
        void onPort(int port);
    }

    public static final class Watch {
        private final NsdManager nsd;
        private final NsdManager.DiscoveryListener listener;
        private final Thread thread;

        private Watch(NsdManager nsd, NsdManager.DiscoveryListener listener, Thread thread) {
            this.nsd = nsd;
            this.listener = listener;
            this.thread = thread;
        }

        public void close() {
            thread.interrupt();
            try { nsd.stopServiceDiscovery(listener); } catch (IllegalArgumentException ignored) {}
        }
    }

    public static Watch watch(Context context, String type, PortListener onPort) {
        NsdManager nsd = context.getSystemService(NsdManager.class);
        if (nsd == null) return null;
        BlockingQueue<NsdServiceInfo> found = new ArrayBlockingQueue<>(32);
        NsdManager.DiscoveryListener listener = new NsdManager.DiscoveryListener() {
            @Override public void onStartDiscoveryFailed(String t, int code) {}
            @Override public void onStopDiscoveryFailed(String t, int code) {}
            @Override public void onDiscoveryStarted(String t) {}
            @Override public void onDiscoveryStopped(String t) {}
            @Override public void onServiceLost(NsdServiceInfo info) {}
            @Override public void onServiceFound(NsdServiceInfo info) { found.offer(info); }
        };
        Thread thread = new Thread(() -> {
            try {
                while (!Thread.currentThread().isInterrupted()) {
                    NsdServiceInfo info = found.take();
                    NsdServiceInfo resolved = resolve(nsd, info, RESOLVE_MS);
                    if (resolved != null && resolved.getPort() > 0 && isOwnAddress(resolved.getHost())) {
                        onPort.onPort(resolved.getPort());
                    }
                }
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            } catch (RuntimeException ignored) {
            }
        }, "lusor-adb-watch");
        thread.setDaemon(true);
        thread.start();
        try {
            nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, listener);
        } catch (Throwable t) {
            thread.interrupt();
            try { nsd.stopServiceDiscovery(listener); } catch (Throwable ignored) {}
            throw t;
        }
        return new Watch(nsd, listener, thread);
    }

    private static boolean isOwnAddress(InetAddress host) {
        if (host == null) return false;
        if (host.isLoopbackAddress()) return true;
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                for (InetAddress a : Collections.list(nif.getInetAddresses())) {
                    if (a.equals(host)) return true;
                }
            }
        } catch (SocketException ignored) {
            return false;
        }
        return false;
    }
}
