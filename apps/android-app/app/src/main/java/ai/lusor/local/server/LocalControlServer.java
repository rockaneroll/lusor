package ai.lusor.local.server;

import android.content.Context;

import com.lusor.agent.LocalEngineBridge;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.Semaphore;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;

import ai.lusor.local.BuildConfig;
import ai.lusor.local.LocalStore;
import ai.lusor.local.engine.A11yGestureRunner;
import ai.lusor.local.engine.AccessibilityBackend;
import ai.lusor.local.engine.EngineController;
import ai.lusor.local.notify.NotificationStore;

/**
 * Pure-Java local HTTP/1.1 + RFC 6455 WebSocket + MJPEG live-stream server.
 * Binds 127.0.0.1:8080 by default; optional LAN mode (0.0.0.0) enforces
 * constant-time Bearer token verification on every endpoint except GET /health.
 */
public final class LocalControlServer {

    private static final int MAX_REQUEST_LINE_BYTES = 4 * 1024;
    private static final int MAX_HEADERS_BYTES = 16 * 1024;
    private static final int MAX_HEADERS_COUNT = 64;
    private static final int MAX_BODY_BYTES = 64 * 1024;
    private static final int MAX_CONCURRENT_SOCKETS = 16;
    private static final int MAX_STREAM_CLIENTS = 2;
    private static final int MAX_WS_CLIENTS = 8;
    private static final int HTTP_SO_TIMEOUT_MS = 15_000;
    private static final int STREAM_WRITE_TIMEOUT_MS = 10_000;
    private static final int MAX_BIND_RECONCILE_ATTEMPTS = 8;
    private static final Pattern STRICT_INT = Pattern.compile("^[+-]?\\d+$");
    private static final Pattern HEADER_NAME = Pattern.compile("^[!#$%&'*+\\-.^_`|~0-9A-Za-z]+$");
    private static final Pattern STRICT_CONTENT_LEN = Pattern.compile("^\\d{1,7}$");

    private final Context appContext;
    private final LocalStore store;
    private final EngineController engine;
    private final NotificationStore notifications;
    private final Object lifecycleLock = new Object();
    private final Semaphore socketSlots = new Semaphore(MAX_CONCURRENT_SOCKETS);
    private final Semaphore streamSlots = new Semaphore(MAX_STREAM_CLIENTS);
    private final Semaphore wsSlots = new Semaphore(MAX_WS_CLIENTS);
    private final Set<WebSocketSession> wsSessions = ConcurrentHashMap.newKeySet();
    private final Set<Socket> activeStreams = ConcurrentHashMap.newKeySet();
    private final Set<Socket> activeHttpSockets = ConcurrentHashMap.newKeySet();

    private ExecutorService workers;
    private ServerSocket serverSocket;
    private Thread acceptThread;
    private long lifecycleGeneration;
    private boolean restartPending;
    private boolean explicitlyStopped;
    private long nextRunGeneration;
    private volatile long activeRunGeneration;
    private volatile boolean running;
    private volatile boolean starting;
    private volatile boolean desiredRunning;
    private volatile boolean lanEnabled;
    private volatile int port;
    private volatile String bindHost = "127.0.0.1";
    private volatile String activeBearerToken;

    private final NotificationStore.Listener notificationListener = this::broadcastNotification;

    public LocalControlServer(
            Context context,
            LocalStore store,
            EngineController engine,
            NotificationStore notifications) {
        this.appContext = context.getApplicationContext();
        this.store = store;
        this.engine = engine;
        this.notifications = notifications;
    }

    public boolean isRunning() {
        return running;
    }

    public boolean isDesiredRunning() {
        return desiredRunning;
    }

    public boolean isRunningOrStarting() {
        return running || starting || desiredRunning;
    }

    public boolean isLanEnabled() {
        return lanEnabled;
    }

    public int port() {
        return port > 0 ? port : store.getPort();
    }

    public String bindHost() {
        return bindHost;
    }

    public String displayAddress() {
        int p = port();
        if (!lanEnabled) return "http://127.0.0.1:" + p;
        String lanIp = findLanIpv4();
        return "http://" + (lanIp != null ? lanIp : "0.0.0.0") + ":" + p;
    }

    public long nextLifecycleGeneration() {
        return nextLifecycleGeneration(null);
    }

    public long nextLifecycleGeneration(Runnable onAdvance) {
        synchronized (lifecycleLock) {
            desiredRunning = true;
            explicitlyStopped = false;
            long gen = ++lifecycleGeneration;
            if (onAdvance != null) {
                onAdvance.run();
            }
            return gen;
        }
    }

    public long nextRestartGeneration() {
        return nextRestartGeneration(null);
    }

    public long nextRestartGeneration(Runnable onAdvance) {
        synchronized (lifecycleLock) {
            restartPending = true;
            desiredRunning = true;
            explicitlyStopped = false;
            long gen = ++lifecycleGeneration;
            if (onAdvance != null) {
                onAdvance.run();
            }
            return gen;
        }
    }

    public long admitLifecycleIntent(
            boolean isNullIntent,
            boolean restart,
            long intentGeneration,
            BooleanSupplier isServerRequested,
            Runnable onAccept) {
        synchronized (lifecycleLock) {
            if (isNullIntent) {
                if (explicitlyStopped
                        || isServerRequested == null
                        || !isServerRequested.getAsBoolean()) {
                    return -1L;
                }
                desiredRunning = true;
                if (lifecycleGeneration == 0L) {
                    lifecycleGeneration = 1L;
                }
                return lifecycleGeneration;
            }
            if (intentGeneration > 0L) {
                if (intentGeneration != lifecycleGeneration
                        || explicitlyStopped
                        || !desiredRunning) {
                    return -1L;
                }
                if (restart) {
                    restartPending = true;
                }
                if (onAccept != null) {
                    onAccept.run();
                }
                return intentGeneration;
            }
            if (explicitlyStopped || lifecycleGeneration > 0L) {
                return -1L;
            }
            if (restart) {
                restartPending = true;
            }
            desiredRunning = true;
            long gen = ++lifecycleGeneration;
            if (onAccept != null) {
                onAccept.run();
            }
            return gen;
        }
    }

    public long currentLifecycleGeneration() {
        synchronized (lifecycleLock) {
            return lifecycleGeneration;
        }
    }

    public void start() throws IOException {
        boolean notify = false;
        try {
            synchronized (lifecycleLock) {
                lifecycleGeneration++;
                desiredRunning = true;
                explicitlyStopped = false;
                starting = true;
                try {
                    if (!running) {
                        if (startLocked(null)) {
                            notify = true;
                        }
                    } else if (needsRebindLocked()) {
                        notify = stopRunningLocked();
                        if (startLocked(null)) {
                            notify = true;
                        }
                    }
                } catch (IOException | RuntimeException e) {
                    if (!running && desiredRunning) {
                        desiredRunning = false;
                        notify = true;
                    }
                    throw e;
                } finally {
                    starting = false;
                }
            }
        } finally {
            if (notify) {
                EngineController.notifyStateChanged();
            }
        }
    }

    public boolean startIfCurrent(long expectedGeneration, BooleanSupplier allowed)
            throws IOException {
        return startIfCurrent(expectedGeneration, allowed, null);
    }

    public boolean startIfCurrent(
            long expectedGeneration, BooleanSupplier allowed, Runnable onFailureIfCurrent)
            throws IOException {
        boolean notify = false;
        try {
            synchronized (lifecycleLock) {
                if (expectedGeneration != lifecycleGeneration
                        || explicitlyStopped
                        || (allowed != null && !allowed.getAsBoolean())) {
                    return false;
                }
                desiredRunning = true;
                starting = true;
                try {
                    if (!running) {
                        if (!startLocked(allowed)) {
                            if (!running && expectedGeneration == lifecycleGeneration && desiredRunning) {
                                desiredRunning = false;
                                notify = true;
                            }
                            return false;
                        }
                        notify = true;
                    } else if (needsRebindLocked()) {
                        notify = stopRunningLocked();
                        if (!startLocked(allowed)) {
                            if (!running && expectedGeneration == lifecycleGeneration && desiredRunning) {
                                desiredRunning = false;
                                notify = true;
                            }
                            return false;
                        }
                        notify = true;
                    }
                } catch (IOException | RuntimeException e) {
                    if (!running
                            && expectedGeneration == lifecycleGeneration
                            && (allowed == null || allowed.getAsBoolean())) {
                        if (desiredRunning) {
                            desiredRunning = false;
                            notify = true;
                        }
                        if (onFailureIfCurrent != null) {
                            onFailureIfCurrent.run();
                        }
                    }
                    throw e;
                } finally {
                    starting = false;
                }
            }
            return true;
        } finally {
            if (notify) {
                EngineController.notifyStateChanged();
            }
        }
    }

    public void stop() {
        requestStop(null);
    }

    public void stop(Runnable onStop) {
        requestStop(onStop);
    }

    public long requestStop(Runnable onStop) {
        boolean changed;
        long gen;
        synchronized (lifecycleLock) {
            // INVARIANT: Always advance lifecycleGeneration under lifecycleLock so
            // queued start/restart tasks scheduled before stop() can never re-open.
            gen = ++lifecycleGeneration;
            restartPending = false;
            boolean wasActive = running || starting || desiredRunning;
            desiredRunning = false;
            explicitlyStopped = true;
            if (onStop != null) {
                onStop.run();
            }
            changed = stopRunningLocked() || wasActive;
        }
        if (changed) {
            EngineController.notifyStateChanged();
        }
        return gen;
    }

    public long admitStopIntent(long intentGeneration, Runnable onStop) {
        boolean changed;
        long acceptedGen;
        synchronized (lifecycleLock) {
            if (intentGeneration > 0L && intentGeneration != lifecycleGeneration) {
                return -1L;
            }
            if (intentGeneration <= 0L) {
                lifecycleGeneration++;
            }
            acceptedGen = lifecycleGeneration;
            restartPending = false;
            boolean wasActive = running || starting || desiredRunning;
            desiredRunning = false;
            explicitlyStopped = true;
            if (onStop != null) {
                onStop.run();
            }
            changed = stopRunningLocked() || wasActive;
        }
        if (changed) {
            EngineController.notifyStateChanged();
        }
        return acceptedGen;
    }

    public boolean stopIfNotSuperseded(long intentGeneration, Runnable onStop) {
        return admitStopIntent(intentGeneration, onStop) > 0L;
    }

    public boolean stopForServiceDestroy(long serviceGeneration) {
        boolean changed;
        synchronized (lifecycleLock) {
            if (serviceGeneration <= 0L || serviceGeneration != lifecycleGeneration) {
                return false;
            }
            // INVARIANT: Scope teardown to the retiring service generation so a newer
            // explicit Start/Restart is never invalidated, and keep explicitlyStopped
            // unchanged so persisted sticky restarts recover after OS service teardown.
            lifecycleGeneration++;
            restartPending = false;
            boolean wasActive = running || starting || desiredRunning;
            desiredRunning = false;
            changed = stopRunningLocked() || wasActive;
        }
        if (changed) {
            EngineController.notifyStateChanged();
        }
        return true;
    }

    boolean isRunActive(long runGen) {
        return runGen > 0L && running && activeRunGeneration == runGen;
    }

    EngineController.MutationAdmission mutationAdmission(long runGen) {
        return () -> isRunActive(runGen);
    }

    public void restart() throws IOException {
        boolean notify = false;
        try {
            synchronized (lifecycleLock) {
                lifecycleGeneration++;
                boolean wasRunning = running;
                if (wasRunning) {
                    desiredRunning = true;
                    explicitlyStopped = false;
                    starting = true;
                }
                try {
                    notify = stopRunningLocked();
                    if (wasRunning) {
                        if (startLocked(null)) {
                            notify = true;
                        }
                    }
                } catch (IOException | RuntimeException e) {
                    if (!running && desiredRunning) {
                        desiredRunning = false;
                        notify = true;
                    }
                    throw e;
                } finally {
                    starting = false;
                }
            }
        } finally {
            if (notify) {
                EngineController.notifyStateChanged();
            }
        }
    }

    public boolean restartIfCurrent(long expectedGeneration, BooleanSupplier allowed)
            throws IOException {
        return restartIfCurrent(expectedGeneration, allowed, null);
    }

    public boolean restartIfCurrent(
            long expectedGeneration, BooleanSupplier allowed, Runnable onFailureIfCurrent)
            throws IOException {
        boolean notify = false;
        try {
            synchronized (lifecycleLock) {
                if (expectedGeneration != lifecycleGeneration
                        || explicitlyStopped
                        || (allowed != null && !allowed.getAsBoolean())) {
                    return false;
                }
                desiredRunning = true;
                starting = true;
                try {
                    notify = stopRunningLocked();
                    if (!startLocked(allowed)) {
                        if (!running && expectedGeneration == lifecycleGeneration && desiredRunning) {
                            desiredRunning = false;
                            notify = true;
                        }
                        return false;
                    }
                    notify = true;
                } catch (IOException | RuntimeException e) {
                    if (!running
                            && expectedGeneration == lifecycleGeneration
                            && (allowed == null || allowed.getAsBoolean())) {
                        if (desiredRunning) {
                            desiredRunning = false;
                            notify = true;
                        }
                        if (onFailureIfCurrent != null) {
                            onFailureIfCurrent.run();
                        }
                    }
                    throw e;
                } finally {
                    starting = false;
                }
            }
            return true;
        } finally {
            if (notify) {
                EngineController.notifyStateChanged();
            }
        }
    }

    private boolean needsRebindLocked() throws IOException {
        if (restartPending || serverSocket == null || serverSocket.isClosed()) {
            return true;
        }
        boolean wantLan = store.isLanEnabled();
        int wantPort = store.getPort();
        String wantHost = wantLan ? "0.0.0.0" : "127.0.0.1";
        if (wantLan != this.lanEnabled
                || wantPort != this.port
                || !wantHost.equals(this.bindHost)) {
            return true;
        }
        String wantToken = store.getOrCreateBearerToken();
        return !LocalStore.constantTimeEquals(this.activeBearerToken, wantToken);
    }

    private boolean startLocked(BooleanSupplier allowed) throws IOException {
        for (int attempt = 0; attempt < MAX_BIND_RECONCILE_ATTEMPTS; attempt++) {
            if (allowed != null && !allowed.getAsBoolean()) {
                return false;
            }
            boolean nextLan = store.isLanEnabled();
            int nextPort = store.getPort();
            String token = store.getOrCreateBearerToken();
            String host = nextLan ? "0.0.0.0" : "127.0.0.1";
            InetAddress addr = InetAddress.getByName(host);
            ServerSocket ss = new ServerSocket();
            try {
                ss.setReuseAddress(true);
                ss.bind(new InetSocketAddress(addr, nextPort), 32);
            } catch (IOException | RuntimeException e) {
                try { ss.close(); } catch (IOException ignored) {}
                throw e;
            }

            if (allowed != null && !allowed.getAsBoolean()) {
                try { ss.close(); } catch (IOException ignored) {}
                return false;
            }

            boolean latestLan = store.isLanEnabled();
            int latestPort = store.getPort();
            String latestHost = latestLan ? "0.0.0.0" : "127.0.0.1";
            String latestToken;
            try {
                latestToken = store.getOrCreateBearerToken();
            } catch (IOException | RuntimeException e) {
                try { ss.close(); } catch (IOException ignored) {}
                throw e;
            }

            if (latestLan != nextLan
                    || latestPort != nextPort
                    || !latestHost.equals(host)
                    || !LocalStore.constantTimeEquals(token, latestToken)) {
                try { ss.close(); } catch (IOException ignored) {}
                continue;
            }

            this.serverSocket = ss;
            this.lanEnabled = nextLan;
            this.port = nextPort;
            this.bindHost = host;
            this.activeBearerToken = token;
            this.restartPending = false;
            this.workers = Executors.newCachedThreadPool(r -> {
                Thread t = new Thread(r, "lusor-http-worker");
                t.setDaemon(true);
                return t;
            });
            long runGen = ++this.nextRunGeneration;
            this.activeRunGeneration = runGen;
            this.running = true;
            notifications.addListener(notificationListener);
            Thread acceptor = new Thread(() -> acceptLoop(ss, runGen), "lusor-http-accept");
            acceptor.setDaemon(true);
            this.acceptThread = acceptor;
            acceptor.start();
            return true;
        }
        throw new IOException("server configuration changed repeatedly during bind");
    }

    private boolean stopRunningLocked() {
        restartPending = false;
        if (!running && serverSocket == null && activeRunGeneration == 0L) return false;
        // INVARIANT: Invalidate activeRunGeneration before socket close or
        // worker interruption so queued mutations fail admission before dispatch.
        activeRunGeneration = 0L;
        running = false;
        notifications.removeListener(notificationListener);
        ServerSocket ss = serverSocket;
        serverSocket = null;
        if (ss != null) {
            try { ss.close(); } catch (IOException ignored) {}
        }
        closeAllActiveSessions();
        ExecutorService pool = workers;
        workers = null;
        if (pool != null) pool.shutdownNow();
        Thread acceptor = acceptThread;
        acceptThread = null;
        if (acceptor != null) acceptor.interrupt();
        return true;
    }

    public String rotateBearerToken() throws IOException {
        String next = store.rotateBearerToken();
        synchronized (lifecycleLock) {
            this.activeBearerToken = next;
            closeAllActiveSessions();
        }
        EngineController.notifyStateChanged();
        return next;
    }

    private void closeAllActiveSessions() {
        // INVARIANT: Snapshot before per-element removal and snapshot activeHttpSockets
        // before wsSessions so sockets accepted concurrently during rotation are never
        // untracked and sockets upgrading to WebSocket are never missed.
        final java.util.List<Socket> closingHttpSockets = new java.util.ArrayList<>(activeHttpSockets);
        final java.util.List<Socket> closingStreams = new java.util.ArrayList<>(activeStreams);
        final java.util.List<WebSocketSession> closingWs = new java.util.ArrayList<>(wsSessions);
        for (WebSocketSession ws : closingWs) {
            wsSessions.remove(ws);
            activeHttpSockets.remove(ws.socket());
            closingHttpSockets.remove(ws.socket());
            ws.sendCloseAsync(1001);
        }
        for (Socket s : closingStreams) {
            activeStreams.remove(s);
            activeHttpSockets.remove(s);
            closingHttpSockets.remove(s);
            closeQuietly(s);
        }
        for (Socket s : closingHttpSockets) {
            activeHttpSockets.remove(s);
            closeQuietly(s);
        }
    }

    private void acceptLoop(ServerSocket ss, long runGen) {
        while (isRunActive(runGen) && !ss.isClosed()) {
            Socket client;
            try {
                client = ss.accept();
            } catch (IOException e) {
                if (!isRunActive(runGen)) break;
                continue;
            }
            if (!socketSlots.tryAcquire()) {
                rejectBusy(client);
                continue;
            }
            boolean handedOff = false;
            activeHttpSockets.add(client);
            try {
                ExecutorService pool = workers;
                if (pool == null || pool.isShutdown() || !isRunActive(runGen)) {
                    break;
                }
                pool.execute(() -> {
                    try {
                        if (!isRunActive(runGen)) {
                            return;
                        }
                        handleConnection(client, runGen);
                    } finally {
                        activeHttpSockets.remove(client);
                        closeQuietly(client);
                        socketSlots.release();
                    }
                });
                handedOff = true;
            } catch (RejectedExecutionException ignored) {
                if (!isRunActive(runGen)) break;
            } finally {
                if (!handedOff) {
                    activeHttpSockets.remove(client);
                    closeQuietly(client);
                    socketSlots.release();
                }
            }
        }
    }

    private static void rejectBusy(Socket client) {
        try {
            client.setSoTimeout(2_000);
            writeJsonResponse(client.getOutputStream(), 503, "Service Unavailable",
                    errorJson("server busy"), null);
        } catch (IOException ignored) {
        } finally {
            closeQuietly(client);
        }
    }

    private void handleConnection(Socket socket, long runGen) {
        try {
            socket.setSoTimeout(HTTP_SO_TIMEOUT_MS);
            socket.setTcpNoDelay(true);
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream(), 8192);
            OutputStream out = socket.getOutputStream();

            HttpRequest req;
            try {
                req = readHttpRequest(in);
            } catch (HttpError err) {
                writeJsonResponse(out, err.status, err.reason, errorJson(err.getMessage()), null);
                return;
            }
            if (req == null) return;

            if (!lanEnabled) {
                InetAddress remote = socket.getInetAddress();
                if (remote == null || !remote.isLoopbackAddress()) {
                    writeJsonResponse(out, 403, "Forbidden", errorJson("loopback only"), null);
                    return;
                }
                if (!isAllowedLoopbackHost(req.header("host"))) {
                    writeJsonResponse(out, 403, "Forbidden", errorJson("invalid host header"), null);
                    return;
                }
            }

            if ("GET".equals(req.method) && "/health".equals(req.path)) {
                JSONObject health = new JSONObject();
                health.put("ok", true);
                health.put("app", "lusor-local");
                health.put("version", BuildConfig.VERSION_NAME);
                writeJsonResponse(out, 200, "OK", health, null);
                return;
            }

            if (!isAllowedOrigin(req.header("origin"))) {
                writeJsonResponse(out, 403, "Forbidden", errorJson("cross-origin request refused"), null);
                return;
            }

            if (lanEnabled) {
                if (req.duplicateAuthorization || !isAuthorizedBearer(req.header("authorization"))) {
                    writeJsonResponse(out, 401, "Unauthorized",
                            errorJson("unauthorized"),
                            "WWW-Authenticate: Bearer realm=\"lusor-local\"\r\n");
                    return;
                }
            }

            routeRequest(socket, in, out, req, runGen);
        } catch (Exception e) {
            try {
                writeJsonResponse(socket.getOutputStream(), 500, "Internal Server Error",
                        errorJson("internal server error"), null);
            } catch (IOException ignored) {
            }
        }
    }

    private void routeRequest(
            Socket socket, InputStream in, OutputStream out, HttpRequest req, long runGen)
            throws Exception {
        switch (req.path) {
            case "/info":
                if (!"GET".equals(req.method)) {
                    writeMethodNotAllowed(out, "GET");
                    return;
                }
                JSONObject info = engine.buildInfo(isRunActive(runGen), bindHost, port(), lanEnabled);
                writeJsonResponse(out, 200, "OK", info, null);
                return;

            case "/tree":
                if (!"GET".equals(req.method)) {
                    writeMethodNotAllowed(out, "GET");
                    return;
                }
                try {
                    LocalEngineBridge.CaptureOptions opts = parseTreeQuery(req.query);
                    JSONObject tree = engine.captureTree(opts);
                    writeJsonResponse(out, 200, "OK", tree, null);
                } catch (IllegalArgumentException e) {
                    writeJsonResponse(out, 400, "Bad Request", errorJson(e.getMessage()), null);
                } catch (IllegalStateException | IOException e) {
                    writeJsonResponse(out, 503, "Service Unavailable", errorJson(e.getMessage()), null);
                }
                return;

            case "/screenshot":
                if (!"GET".equals(req.method)) {
                    writeMethodNotAllowed(out, "GET");
                    return;
                }
                handleScreenshot(out, req.query);
                return;

            case "/stream":
                if (!"GET".equals(req.method)) {
                    writeMethodNotAllowed(out, "GET");
                    return;
                }
                handleMjpegStream(socket, out, req.query, runGen);
                return;

            case "/apps":
                if (!"GET".equals(req.method)) {
                    writeMethodNotAllowed(out, "GET");
                    return;
                }
                JSONObject appsResp = new JSONObject();
                appsResp.put("ok", true);
                appsResp.put("apps", engine.listApps());
                writeJsonResponse(out, 200, "OK", appsResp, null);
                return;

            case "/apps/open":
                if (!"POST".equals(req.method)) {
                    writeMethodNotAllowed(out, "POST");
                    return;
                }
                handleOpenApp(out, req.bodyText, runGen);
                return;

            case "/notifications":
                if (!"GET".equals(req.method)) {
                    writeMethodNotAllowed(out, "GET");
                    return;
                }
                JSONObject notifResp = new JSONObject();
                notifResp.put("ok", true);
                notifResp.put("listener_connected", notifications.isListenerConnected());
                notifResp.put("notifications", notifications.listNotifications());
                writeJsonResponse(out, 200, "OK", notifResp, null);
                return;

            case "/notifications/clear":
                if (!"POST".equals(req.method)) {
                    writeMethodNotAllowed(out, "POST");
                    return;
                }
                if (!isRunActive(runGen)) {
                    writeJsonResponse(out, 503, "Service Unavailable", errorJson("server stopped"), null);
                    return;
                }
                notifications.clearNotifications();
                JSONObject cleared = new JSONObject();
                cleared.put("ok", true);
                writeJsonResponse(out, 200, "OK", cleared, null);
                return;

            case "/action":
                if (!"POST".equals(req.method)) {
                    writeMethodNotAllowed(out, "POST");
                    return;
                }
                handleActionHttp(out, req.bodyText, runGen);
                return;

            case "/ws":
                if (!"GET".equals(req.method)) {
                    writeMethodNotAllowed(out, "GET");
                    return;
                }
                handleWebSocketUpgrade(socket, in, out, req, runGen);
                return;

            default:
                writeJsonResponse(out, 404, "Not Found", errorJson("not found"), null);
        }
    }

    private void handleScreenshot(OutputStream out, Map<String, String> query) throws IOException {
        String format = query.getOrDefault("format", "png").trim().toLowerCase(Locale.ROOT);
        if (!"png".equals(format) && !"jpeg".equals(format)) {
            writeJsonResponse(out, 400, "Bad Request",
                    errorJson("format must be 'png' or 'jpeg'"), null);
            return;
        }
        int quality = 80;
        if (query.containsKey("quality")) {
            Integer parsed = parseStrictInt(query.get("quality"));
            if (parsed == null || parsed < 30 || parsed > 90) {
                writeJsonResponse(out, 400, "Bad Request",
                        errorJson("quality must be an integer in 30-90"), null);
                return;
            }
            quality = parsed;
        }
        byte[] bytes;
        try {
            bytes = engine.takeScreenshot(format, quality);
        } catch (IOException e) {
            writeJsonResponse(out, 503, "Service Unavailable", errorJson(e.getMessage()), null);
            return;
        }
        String mime = "jpeg".equals(format) ? "image/jpeg" : "image/png";
        String headers = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: " + mime + "\r\n"
                + "Content-Length: " + bytes.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n"
                + "\r\n";
        out.write(headers.getBytes(StandardCharsets.US_ASCII));
        out.write(bytes);
        out.flush();
    }

    private void handleMjpegStream(Socket socket, OutputStream out, Map<String, String> query, long runGen)
            throws IOException {
        int fps = 2;
        if (query.containsKey("fps")) {
            Integer parsed = parseStrictInt(query.get("fps"));
            if (parsed == null) {
                writeJsonResponse(out, 400, "Bad Request", errorJson("fps must be an integer"), null);
                return;
            }
            fps = Math.max(1, Math.min(5, parsed));
        }
        int quality = 70;
        if (query.containsKey("quality")) {
            Integer parsed = parseStrictInt(query.get("quality"));
            if (parsed == null) {
                writeJsonResponse(out, 400, "Bad Request", errorJson("quality must be an integer"), null);
                return;
            }
            quality = Math.max(30, Math.min(90, parsed));
        }
        if (!streamSlots.tryAcquire()) {
            writeJsonResponse(out, 503, "Service Unavailable",
                    errorJson("maximum concurrent stream clients reached"), null);
            return;
        }
        try {
            activeStreams.add(socket);
            if (!isRunActive(runGen)) return;
            socket.setSoTimeout(STREAM_WRITE_TIMEOUT_MS);
            byte[] firstFrame;
            try {
                firstFrame = engine.takeScreenshot("jpeg", quality);
            } catch (IOException e) {
                writeJsonResponse(out, 503, "Service Unavailable", errorJson(e.getMessage()), null);
                return;
            }
            String headers = "HTTP/1.1 200 OK\r\n"
                    + "Content-Type: multipart/x-mixed-replace; boundary=lusorframe\r\n"
                    + "Cache-Control: no-store, no-cache, must-revalidate\r\n"
                    + "Pragma: no-cache\r\n"
                    + "Connection: close\r\n"
                    + "\r\n";
            ScheduledFuture<?> headerDeadline = WebSocketSession.scheduleWriteDeadline(
                    () -> closeQuietly(socket), STREAM_WRITE_TIMEOUT_MS);
            try {
                out.write(headers.getBytes(StandardCharsets.US_ASCII));
                writeMjpegPart(out, firstFrame);
            } finally {
                headerDeadline.cancel(false);
            }
            long lastFrameSentMs = System.nanoTime() / 1_000_000L;

            long frameIntervalMs = 1_000L / fps;
            while (isRunActive(runGen) && !socket.isClosed()) {
                long nowMs = System.nanoTime() / 1_000_000L;
                long sleepMs = frameIntervalMs - (nowMs - lastFrameSentMs);
                if (sleepMs > 0) {
                    try {
                        Thread.sleep(sleepMs);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
                if (!isRunActive(runGen) || socket.isClosed()) break;
                byte[] frame;
                try {
                    frame = engine.takeScreenshot("jpeg", quality);
                } catch (IOException e) {
                    break;
                }
                ScheduledFuture<?> frameDeadline = WebSocketSession.scheduleWriteDeadline(
                        () -> closeQuietly(socket), STREAM_WRITE_TIMEOUT_MS);
                try {
                    writeMjpegPart(out, frame);
                } finally {
                    frameDeadline.cancel(false);
                }
                lastFrameSentMs = System.nanoTime() / 1_000_000L;
            }
        } catch (IOException ignored) {
        } finally {
            activeStreams.remove(socket);
            streamSlots.release();
        }
    }

    private static void writeMjpegPart(OutputStream out, byte[] jpeg) throws IOException {
        String partHeader = "--lusorframe\r\n"
                + "Content-Type: image/jpeg\r\n"
                + "Content-Length: " + jpeg.length + "\r\n"
                + "\r\n";
        out.write(partHeader.getBytes(StandardCharsets.US_ASCII));
        out.write(jpeg);
        out.write("\r\n".getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    private void handleOpenApp(OutputStream out, String bodyText, long runGen) throws IOException {
        try {
            Map<String, Object> req = LocalJsonParser.parseObject(bodyText);
            String pkg = LocalJsonParser.requireString(req, "package");
            JSONObject resp = engine.openApp(pkg, mutationAdmission(runGen));
            writeJsonResponse(out, 200, "OK", resp, null);
        } catch (LocalJsonParser.InvalidJsonException e) {
            writeJsonResponse(out, 400, "Bad Request", errorJson("invalid JSON request"), null);
        } catch (AccessibilityBackend.AppNotFoundException e) {
            writeJsonResponse(out, 404, "Not Found", errorJson(e.getMessage()), null);
        } catch (IllegalArgumentException e) {
            writeJsonResponse(out, 400, "Bad Request", errorJson(e.getMessage()), null);
        } catch (IllegalStateException | IOException e) {
            writeJsonResponse(out, 503, "Service Unavailable", errorJson(e.getMessage()), null);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            writeJsonResponse(out, 503, "Service Unavailable", errorJson("request interrupted"), null);
        } catch (Exception e) {
            writeJsonResponse(out, 500, "Internal Server Error", errorJson(e.getMessage()), null);
        }
    }

    private void handleActionHttp(OutputStream out, String bodyText, long runGen) throws IOException {
        try {
            Map<String, Object> req = LocalJsonParser.parseObject(bodyText);
            JSONObject resp = dispatchCommand(req, false, runGen);
            if (resp.optBoolean("ok", false)) {
                writeJsonResponse(out, 200, "OK", resp, null);
            } else if (resp.optBoolean("outcome_unknown", false)) {
                writeJsonResponse(out, 503, "Service Unavailable", resp, null);
            } else {
                writeJsonResponse(out, 400, "Bad Request", resp, null);
            }
        } catch (LocalJsonParser.InvalidJsonException e) {
            writeJsonResponse(out, 400, "Bad Request", errorJson("invalid JSON request"), null);
        } catch (AccessibilityBackend.AppNotFoundException e) {
            writeJsonResponse(out, 404, "Not Found", errorJson(e.getMessage()), null);
        } catch (UnsupportedOperationException e) {
            writeJsonResponse(out, 501, "Not Implemented", errorJson(e.getMessage()), null);
        } catch (IllegalArgumentException e) {
            writeJsonResponse(out, 400, "Bad Request", errorJson(e.getMessage()), null);
        } catch (IllegalStateException | IOException e) {
            writeJsonResponse(out, 503, "Service Unavailable", errorJson(e.getMessage()), null);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            writeJsonResponse(out, 503, "Service Unavailable", errorJson("request interrupted"), null);
        } catch (Exception e) {
            writeJsonResponse(out, 500, "Internal Server Error", errorJson(e.getMessage()), null);
        }
    }

    static String validateWebSocketUpgrade(
            String method,
            String version,
            String host,
            String upgrade,
            String connection,
            String wsVersion,
            String wsKey) {
        if (!"GET".equals(method)) return "websocket upgrade requires GET";
        if (!"HTTP/1.1".equals(version)) return "websocket upgrade requires HTTP/1.1";
        if (host == null || host.trim().isEmpty()) return "websocket upgrade requires Host header";
        if (upgrade == null || !headerHasToken(upgrade, "websocket")) {
            return "invalid websocket Upgrade header";
        }
        if (connection == null || !headerHasToken(connection, "upgrade")) {
            return "invalid websocket Connection header";
        }
        if (!"13".equals(wsVersion == null ? "" : wsVersion.trim())) {
            return "unsupported Sec-WebSocket-Version";
        }
        if (!WebSocketSession.isValidClientKey(wsKey == null ? null : wsKey.trim())) {
            return "invalid Sec-WebSocket-Key";
        }
        return null;
    }

    private void handleWebSocketUpgrade(
            Socket socket, InputStream in, OutputStream out, HttpRequest req, long runGen)
            throws IOException {
        String upgrade = req.header("upgrade");
        String connection = req.header("connection");
        String wsVersion = req.header("sec-websocket-version");
        String key = req.header("sec-websocket-key");
        String upgradeError = validateWebSocketUpgrade(
                req.method, req.version, req.header("host"), upgrade, connection, wsVersion, key);
        if (upgradeError != null) {
            String extra = "unsupported Sec-WebSocket-Version".equals(upgradeError)
                    ? "Sec-WebSocket-Version: 13\r\n"
                    : null;
            writeJsonResponse(out, 400, "Bad Request", errorJson(upgradeError), extra);
            return;
        }
        if (!wsSlots.tryAcquire()) {
            writeJsonResponse(out, 503, "Service Unavailable",
                    errorJson("maximum concurrent websocket clients reached"), null);
            return;
        }
        WebSocketSession session = null;
        try {
            String accept = WebSocketSession.computeAcceptKey(key.trim());
            String handshake = "HTTP/1.1 101 Switching Protocols\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Accept: " + accept + "\r\n"
                    + "\r\n";
            ScheduledFuture<?> hsDeadline = WebSocketSession.scheduleWriteDeadline(
                    () -> closeQuietly(socket), HTTP_SO_TIMEOUT_MS);
            try {
                out.write(handshake.getBytes(StandardCharsets.US_ASCII));
                out.flush();
            } finally {
                hsDeadline.cancel(false);
            }

            socket.setSoTimeout(0);
            session = new WebSocketSession(socket, in, out);
            wsSessions.add(session);
            activeHttpSockets.remove(socket);
            if (!isRunActive(runGen)) {
                session.forceClose();
                return;
            }
            session.runLoop(text -> handleWebSocketText(text, runGen));
        } finally {
            if (session != null) {
                wsSessions.remove(session);
                session.forceClose();
            } else {
                closeQuietly(socket);
            }
            wsSlots.release();
        }
    }

    private String handleWebSocketText(String text, long runGen) {
        Object requestId = null;
        try {
            Map<String, Object> req = LocalJsonParser.parseObject(text);
            if (req.containsKey("id")) {
                Object idVal = req.get("id");
                if (idVal instanceof String) {
                    requestId = idVal;
                } else if (idVal instanceof LocalJsonParser.JsonNumber) {
                    requestId = ((LocalJsonParser.JsonNumber) idVal).raw;
                }
            }
            JSONObject resp = dispatchCommand(req, true, runGen);
            attachId(resp, requestId);
            return resp.toString();
        } catch (LocalJsonParser.InvalidJsonException e) {
            JSONObject err = errorJson("invalid JSON request");
            attachId(err, requestId);
            return err.toString();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            JSONObject err = errorJson("request interrupted");
            attachId(err, requestId);
            return err.toString();
        } catch (Exception e) {
            JSONObject err = errorJson(e.getMessage());
            attachId(err, requestId);
            return err.toString();
        }
    }

    private static void attachId(JSONObject obj, Object requestId) {
        if (requestId == null) return;
        try {
            obj.put("id", requestId);
        } catch (Exception ignored) {
        }
    }

    private void broadcastNotification(JSONObject entryJson) {
        if (wsSessions.isEmpty()) return;
        String frame;
        try {
            JSONObject envelope = new JSONObject();
            envelope.put("event", "notification");
            envelope.put("notification", entryJson);
            frame = envelope.toString();
        } catch (Exception e) {
            return;
        }
        for (WebSocketSession ws : wsSessions) {
            if (!ws.trySendNotification(frame)) {
                wsSessions.remove(ws);
            }
        }
    }

    private JSONObject dispatchCommand(Map<String, Object> req, boolean allowWsReadOps, long runGen)
            throws Exception {
        String rawOp = LocalJsonParser.requireString(req, "op");
        String op = rawOp.trim().toLowerCase(Locale.ROOT);
        if (op.isEmpty()) throw new IllegalArgumentException("op must be non-empty");
        EngineController.MutationAdmission admission = mutationAdmission(runGen);

        switch (op) {
            case "tap": {
                float x = LocalJsonParser.requireCoordinate(req, "x");
                float y = LocalJsonParser.requireCoordinate(req, "y");
                Long count = LocalJsonParser.optExactLong(req, "count", 1, LocalEngineBridge.MAX_TAP_COUNT);
                Long intervalMs = LocalJsonParser.optExactLong(req, "interval_ms",
                        LocalEngineBridge.MIN_TAP_INTERVAL_MS, LocalEngineBridge.MAX_TAP_INTERVAL_MS);
                Long holdMs = LocalJsonParser.optExactLong(req, "hold_ms",
                        LocalEngineBridge.MIN_TAP_HOLD_MS, LocalEngineBridge.MAX_TAP_HOLD_MS);
                return engine.tap(x, y, count, intervalMs, holdMs, admission);
            }
            case "swipe": {
                float x1 = LocalJsonParser.requireCoordinate(req, "x1");
                float y1 = LocalJsonParser.requireCoordinate(req, "y1");
                float x2 = LocalJsonParser.requireCoordinate(req, "x2");
                float y2 = LocalJsonParser.requireCoordinate(req, "y2");
                Long dur = LocalJsonParser.optExactLong(req, "duration_ms",
                        1, LocalEngineBridge.MAX_SWIPE_DURATION_MS);
                long durationMs = dur != null ? dur : LocalEngineBridge.DEFAULT_SWIPE_DURATION_MS;
                return engine.swipe(x1, y1, x2, y2, durationMs, admission);
            }
            case "swipe_catch":
            case "swipe-catch": {
                float x1 = LocalJsonParser.requireCoordinate(req, "x1");
                float y1 = LocalJsonParser.requireCoordinate(req, "y1");
                float x2 = LocalJsonParser.requireCoordinate(req, "x2");
                float y2 = LocalJsonParser.requireCoordinate(req, "y2");
                Long dur = LocalJsonParser.optExactLong(req, "duration_ms",
                        1, LocalEngineBridge.MAX_SWIPE_DURATION_MS);
                long durationMs = dur != null ? dur : LocalEngineBridge.DEFAULT_SWIPE_DURATION_MS;
                Double afterMs = LocalJsonParser.optNonNegativeDouble(req, "catch_after_ms");
                Double holdMs = LocalJsonParser.optNonNegativeDouble(req, "catch_hold_ms");
                Double backPx = LocalJsonParser.optNonNegativeDouble(req, "catch_back_px");
                return engine.swipeCatch(x1, y1, x2, y2, durationMs, afterMs, holdMs, backPx, admission);
            }
            case "held_drag":
            case "held-drag": {
                float x1 = LocalJsonParser.requireCoordinate(req, "x1");
                float y1 = LocalJsonParser.requireCoordinate(req, "y1");
                float x2 = LocalJsonParser.requireCoordinate(req, "x2");
                float y2 = LocalJsonParser.requireCoordinate(req, "y2");
                Long dur = LocalJsonParser.optExactLong(req, "duration_ms",
                        1, LocalEngineBridge.MAX_SWIPE_DURATION_MS);
                long durationMs = dur != null ? dur : LocalEngineBridge.DEFAULT_SWIPE_DURATION_MS;
                Double holdMs = LocalJsonParser.optNonNegativeDouble(req, "hold_ms");
                return engine.heldDrag(x1, y1, x2, y2, durationMs, holdMs, admission);
            }
            case "key": {
                return dispatchKey(req, admission);
            }
            case "type": {
                String text = LocalJsonParser.requireString(req, "text");
                if (text.length() > A11yGestureRunner.MAX_TYPE_CHARS) {
                    throw new IllegalArgumentException(
                            "text exceeds maximum length of " + A11yGestureRunner.MAX_TYPE_CHARS + " characters");
                }
                boolean clear = LocalJsonParser.optBoolean(req, "clear", false);
                boolean secret = LocalJsonParser.optBoolean(req, "secret", false);
                return engine.type(text, clear, secret, admission);
            }
            case "clear":
                return engine.clear(admission);
            case "notifications": {
                boolean openShade = LocalJsonParser.optBoolean(req, "action", false);
                if (allowWsReadOps && !openShade) {
                    JSONObject notifResp = new JSONObject();
                    notifResp.put("ok", true);
                    notifResp.put("op", "notifications");
                    notifResp.put("listener_connected", notifications.isListenerConnected());
                    notifResp.put("notifications", notifications.listNotifications());
                    return notifResp;
                }
                return engine.globalAction(op, admission);
            }
            case "back":
            case "home":
            case "recents":
            case "quick_settings":
                return engine.globalAction(op, admission);
            case "overlay": {
                boolean enabled = LocalJsonParser.requireBoolean(req, "enabled");
                return engine.setOverlay(enabled, admission);
            }
            case "open_app": {
                String pkg = LocalJsonParser.requireString(req, "package");
                return engine.openApp(pkg, admission);
            }
            case "ping": {
                if (!allowWsReadOps) throw new IllegalArgumentException("unknown op: ping");
                JSONObject pong = new JSONObject();
                pong.put("ok", true);
                pong.put("op", "ping");
                pong.put("mode", engine.activeMode());
                return pong;
            }
            case "info": {
                if (!allowWsReadOps) throw new IllegalArgumentException("unknown op: info");
                JSONObject info = engine.buildInfo(isRunActive(runGen), bindHost, port(), lanEnabled);
                info.put("op", "info");
                return info;
            }
            case "tree": {
                if (!allowWsReadOps) throw new IllegalArgumentException("unknown op: tree");
                LocalEngineBridge.CaptureOptions opts = parseTreeMap(req);
                JSONObject tree = engine.captureTree(opts);
                tree.put("op", "tree");
                return tree;
            }
            case "notifications_clear": {
                if (!allowWsReadOps) throw new IllegalArgumentException("unknown op: notifications_clear");
                if (!admission.isAdmitted()) throw new EngineController.ServerStoppedException();
                notifications.clearNotifications();
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "notifications_clear");
                return resp;
            }
            case "apps": {
                if (!allowWsReadOps) throw new IllegalArgumentException("unknown op: apps");
                JSONObject resp = new JSONObject();
                resp.put("ok", true);
                resp.put("op", "apps");
                resp.put("apps", engine.listApps());
                return resp;
            }
            default:
                throw new IllegalArgumentException("unknown op: " + shortToken(op));
        }
    }

    private JSONObject dispatchKey(
            Map<String, Object> req, EngineController.MutationAdmission admission)
            throws Exception {
        boolean hasCode = req.containsKey("key_code");
        boolean hasKey = req.containsKey("key");
        if (hasCode && hasKey) {
            throw new IllegalArgumentException("specify either 'key' or 'key_code', not both");
        }
        if (hasCode) {
            Long code = LocalJsonParser.optExactLong(req, "key_code", 0, 1000);
            return engine.key(code.intValue(), admission);
        }
        if (!hasKey) {
            throw new IllegalArgumentException("key requires 'key' or 'key_code'");
        }
        String raw = LocalJsonParser.requireString(req, "key").trim().toLowerCase(Locale.ROOT);
        if (raw.isEmpty()) throw new IllegalArgumentException("key requires 'key' or 'key_code'");
        switch (raw) {
            case "back":
                return engine.key(LocalEngineBridge.KEYCODE_BACK, admission);
            case "home":
                return engine.key(LocalEngineBridge.KEYCODE_HOME, admission);
            case "recent":
            case "recents":
            case "app_switch":
                return engine.key(LocalEngineBridge.KEYCODE_APP_SWITCH, admission);
            case "enter":
            case "return":
                return engine.key(LocalEngineBridge.KEYCODE_ENTER, admission);
            case "del":
            case "delete":
            case "backspace":
                return engine.key(LocalEngineBridge.KEYCODE_DEL, admission);
            case "notifications":
                return engine.globalAction("notifications", admission);
            case "quick_settings":
                return engine.globalAction("quick_settings", admission);
            default:
                Integer parsed = parseStrictInt(raw);
                if (parsed == null || parsed < 0 || parsed > 1000) {
                    throw new IllegalArgumentException("unknown key: " + shortToken(raw));
                }
                return engine.key(parsed, admission);
        }
    }

    private static LocalEngineBridge.CaptureOptions parseTreeQuery(Map<String, String> query) {
        LocalEngineBridge.CaptureOptions opts = new LocalEngineBridge.CaptureOptions();
        if (query.containsKey("ime_window")) {
            opts.imeWindow = parseStrictBool(query.get("ime_window"), "ime_window");
        }
        if (query.containsKey("max_depth")) {
            Integer depth = parseStrictInt(query.get("max_depth"));
            if (depth == null || depth < 1 || depth > 200) {
                throw new IllegalArgumentException("max_depth must be an integer in 1-200");
            }
            opts.maxDepth = depth;
        }
        if (query.containsKey("min_size_px")) {
            Integer minSize = parseStrictInt(query.get("min_size_px"));
            if (minSize == null || minSize < 0 || minSize > 4096) {
                throw new IllegalArgumentException("min_size_px must be an integer in 0-4096");
            }
            opts.minSizePx = minSize;
        }
        if (query.containsKey("include_invisible")) {
            opts.includeInvisible = parseStrictBool(query.get("include_invisible"), "include_invisible");
        }
        if (query.containsKey("include_offscreen")) {
            opts.includeOffscreen = parseStrictBool(query.get("include_offscreen"), "include_offscreen");
        }
        if (query.containsKey("offscreen_rows")) {
            opts.offscreenRows = parseStrictBool(query.get("offscreen_rows"), "offscreen_rows");
        }
        if (query.containsKey("include_keyboard")) {
            opts.includeKeyboard = parseStrictBool(query.get("include_keyboard"), "include_keyboard");
        }
        return opts;
    }

    @SuppressWarnings("unchecked")
    private static LocalEngineBridge.CaptureOptions parseTreeMap(Map<String, Object> req) {
        Map<String, Object> src = req;
        if (req.containsKey("opts")) {
            Object raw = req.get("opts");
            if (!(raw instanceof Map<?, ?>)) {
                throw new IllegalArgumentException("parameter 'opts' must be an object");
            }
            src = (Map<String, Object>) raw;
        }
        LocalEngineBridge.CaptureOptions opts = new LocalEngineBridge.CaptureOptions();
        opts.imeWindow = LocalJsonParser.optBoolean(src, "ime_window", true);
        opts.includeInvisible = LocalJsonParser.optBoolean(src, "include_invisible", false);
        opts.includeOffscreen = LocalJsonParser.optBoolean(src, "include_offscreen", false);
        opts.offscreenRows = LocalJsonParser.optBoolean(src, "offscreen_rows", true);
        opts.includeKeyboard = LocalJsonParser.optBoolean(src, "include_keyboard", true);
        Long minSize = LocalJsonParser.optExactLong(src, "min_size_px", 0, 4096);
        if (minSize != null) opts.minSizePx = minSize.intValue();
        Long maxDepth = LocalJsonParser.optExactLong(src, "max_depth", 1, 200);
        if (maxDepth != null) opts.maxDepth = maxDepth.intValue();
        return opts;
    }

    private boolean isAuthorizedBearer(String authHeader) {
        if (authHeader == null) return false;
        String trimmed = authHeader.trim();
        if (!trimmed.startsWith("Bearer ")) return false;
        String provided = trimmed.substring("Bearer ".length());
        if (provided.isEmpty()) return false;
        for (int i = 0; i < provided.length(); i++) {
            if (Character.isWhitespace(provided.charAt(i))) return false;
        }
        return LocalStore.constantTimeEquals(provided, activeBearerToken);
    }

    private boolean isAllowedOrigin(String origin) {
        if (origin == null || origin.isEmpty()) return true;
        String lower = origin.trim().toLowerCase(Locale.ROOT);
        int p = port();
        return lower.equals("http://127.0.0.1:" + p)
                || lower.equals("http://localhost:" + p)
                || lower.equals("http://[::1]:" + p);
    }

    private static boolean isAllowedLoopbackHost(String hostHeader) {
        if (hostHeader == null || hostHeader.isEmpty()) return true;
        String h = hostHeader.trim().toLowerCase(Locale.ROOT);
        if (h.startsWith("[")) {
            int close = h.indexOf(']');
            if (close < 0) return false;
            h = h.substring(0, close + 1);
            return "[::1]".equals(h);
        }
        int colon = h.indexOf(':');
        if (colon >= 0) h = h.substring(0, colon);
        return "127.0.0.1".equals(h) || "localhost".equals(h);
    }

    private static boolean headerHasToken(String header, String token) {
        for (String part : header.split(",")) {
            if (token.equalsIgnoreCase(part.trim())) return true;
        }
        return false;
    }

    private static final class HttpError extends Exception {
        final int status;
        final String reason;

        HttpError(int status, String reason, String message) {
            super(message);
            this.status = status;
            this.reason = reason;
        }
    }

    private static final class HttpRequest {
        final String method;
        final String path;
        final String version;
        final Map<String, String> query;
        final Map<String, String> headers;
        final boolean duplicateAuthorization;
        final String bodyText;

        HttpRequest(
                String method,
                String path,
                String version,
                Map<String, String> query,
                Map<String, String> headers,
                boolean duplicateAuthorization,
                String bodyText) {
            this.method = method;
            this.path = path;
            this.version = version;
            this.query = query;
            this.headers = headers;
            this.duplicateAuthorization = duplicateAuthorization;
            this.bodyText = bodyText;
        }

        String header(String lowerName) {
            return headers.get(lowerName);
        }
    }

    private static HttpRequest readHttpRequest(InputStream in) throws IOException, HttpError {
        String requestLine = readCrlfLine(in, MAX_REQUEST_LINE_BYTES, 414, "URI Too Long");
        if (requestLine == null) return null;
        String[] parts = requestLine.split(" ");
        if (parts.length != 3) {
            throw new HttpError(400, "Bad Request", "malformed request line");
        }
        String method = parts[0];
        String target = parts[1];
        String version = parts[2];
        if (!"HTTP/1.1".equals(version) && !"HTTP/1.0".equals(version)) {
            throw new HttpError(400, "Bad Request", "unsupported HTTP version");
        }
        if (!target.startsWith("/")) {
            throw new HttpError(400, "Bad Request", "invalid request target");
        }

        String path = target;
        Map<String, String> query = Collections.emptyMap();
        int qIdx = target.indexOf('?');
        if (qIdx >= 0) {
            path = target.substring(0, qIdx);
            query = parseQueryString(target.substring(qIdx + 1));
        }

        Map<String, String> headers = new LinkedHashMap<>();
        int totalHeaderBytes = 0;
        int headerCount = 0;
        boolean duplicateAuth = false;
        while (true) {
            String line = readCrlfLine(in, MAX_HEADERS_BYTES, 431, "Request Header Fields Too Large");
            if (line == null) {
                throw new HttpError(400, "Bad Request", "unexpected EOF in headers");
            }
            if (line.isEmpty()) break;
            headerCount++;
            totalHeaderBytes += line.length() + 2;
            if (headerCount > MAX_HEADERS_COUNT || totalHeaderBytes > MAX_HEADERS_BYTES) {
                throw new HttpError(431, "Request Header Fields Too Large", "headers too large");
            }
            int colon = line.indexOf(':');
            if (colon <= 0) {
                throw new HttpError(400, "Bad Request", "malformed header");
            }
            String rawName = line.substring(0, colon);
            if (!HEADER_NAME.matcher(rawName).matches()) {
                throw new HttpError(400, "Bad Request", "invalid header name");
            }
            String name = rawName.toLowerCase(Locale.ROOT);
            String value = line.substring(colon + 1).trim();
            if ("transfer-encoding".equals(name)) {
                throw new HttpError(501, "Not Implemented", "transfer-encoding is not supported");
            }
            if ("content-length".equals(name) && headers.containsKey("content-length")) {
                throw new HttpError(400, "Bad Request", "duplicate content-length header");
            }
            if ("authorization".equals(name) && headers.containsKey("authorization")) {
                duplicateAuth = true;
            }
            if ("host".equals(name) && headers.containsKey("host")) {
                throw new HttpError(400, "Bad Request", "duplicate host header");
            }
            if (("origin".equals(name)
                    || "sec-websocket-key".equals(name)
                    || "sec-websocket-version".equals(name))
                    && headers.containsKey(name)) {
                throw new HttpError(400, "Bad Request", "duplicate " + name + " header");
            }
            if (("connection".equals(name) || "upgrade".equals(name)) && headers.containsKey(name)) {
                headers.put(name, headers.get(name) + ", " + value);
            } else {
                headers.put(name, value);
            }
        }

        String bodyText = "";
        String clHeader = headers.get("content-length");
        if (clHeader != null) {
            if (!STRICT_CONTENT_LEN.matcher(clHeader).matches()) {
                throw new HttpError(400, "Bad Request", "invalid content-length");
            }
            int contentLen = Integer.parseInt(clHeader);
            if (contentLen > MAX_BODY_BYTES) {
                throw new HttpError(413, "Payload Too Large", "request body exceeds 64 KiB limit");
            }
            if (contentLen > 0) {
                byte[] body = new byte[contentLen];
                int off = 0;
                while (off < contentLen) {
                    int n = in.read(body, off, contentLen - off);
                    if (n < 0) {
                        throw new HttpError(400, "Bad Request", "truncated request body");
                    }
                    off += n;
                }
                bodyText = decodeStrictUtf8(body);
            }
        }
        return new HttpRequest(method, path, version, query, headers, duplicateAuth, bodyText);
    }

    private static String decodeStrictUtf8(byte[] bytes) throws HttpError {
        try {
            return StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(java.nio.charset.CodingErrorAction.REPORT)
                    .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT)
                    .decode(java.nio.ByteBuffer.wrap(bytes))
                    .toString();
        } catch (java.nio.charset.CharacterCodingException e) {
            throw new HttpError(400, "Bad Request", "invalid UTF-8 request body");
        }
    }

    private static String readCrlfLine(InputStream in, int maxBytes, int overflowStatus, String overflowReason)
            throws IOException, HttpError {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(128);
        boolean sawAny = false;
        while (true) {
            int b = in.read();
            if (b == -1) {
                if (!sawAny) return null;
                throw new HttpError(400, "Bad Request", "unterminated HTTP line");
            }
            sawAny = true;
            if (b == '\r') {
                int next = in.read();
                if (next != '\n') {
                    throw new HttpError(400, "Bad Request", "bare CR in HTTP header");
                }
                return new String(buf.toByteArray(), StandardCharsets.US_ASCII);
            }
            if (b == '\n' || b == 0 || (b < 0x20 && b != '\t')) {
                throw new HttpError(400, "Bad Request", "illegal control character in HTTP header");
            }
            if (buf.size() >= maxBytes) {
                throw new HttpError(overflowStatus, overflowReason, "HTTP line exceeds limit");
            }
            buf.write(b);
        }
    }

    private static Map<String, String> parseQueryString(String raw) throws HttpError {
        Map<String, String> map = new LinkedHashMap<>();
        if (raw.isEmpty()) return map;
        for (String pair : raw.split("&")) {
            if (pair.isEmpty()) continue;
            int eq = pair.indexOf('=');
            String k = eq < 0 ? pair : pair.substring(0, eq);
            String v = eq < 0 ? "" : pair.substring(eq + 1);
            try {
                map.put(URLDecoder.decode(k, "UTF-8"), URLDecoder.decode(v, "UTF-8"));
            } catch (Exception e) {
                throw new HttpError(400, "Bad Request", "malformed query parameter");
            }
        }
        return map;
    }

    private static boolean parseStrictBool(String raw, String name) {
        if ("true".equals(raw)) return true;
        if ("false".equals(raw)) return false;
        throw new IllegalArgumentException(name + " must be 'true' or 'false'");
    }

    private static Integer parseStrictInt(String raw) {
        if (raw == null || !STRICT_INT.matcher(raw).matches()) return null;
        try {
            return Integer.parseInt(raw);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static void writeMethodNotAllowed(OutputStream out, String allow) throws IOException {
        writeJsonResponse(out, 405, "Method Not Allowed",
                errorJson("method not allowed"), "Allow: " + allow + "\r\n");
    }

    private static void writeJsonResponse(
            OutputStream out, int status, String reason, JSONObject body, String extraHeaders)
            throws IOException {
        byte[] payload = body.toString().getBytes(StandardCharsets.UTF_8);
        StringBuilder sb = new StringBuilder(256);
        sb.append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n");
        sb.append("Content-Type: application/json; charset=utf-8\r\n");
        sb.append("Content-Length: ").append(payload.length).append("\r\n");
        sb.append("Cache-Control: no-store\r\n");
        if (extraHeaders != null) sb.append(extraHeaders);
        sb.append("Connection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
        out.write(payload);
        out.flush();
    }

    private static JSONObject errorJson(String message) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("ok", false);
            obj.put("error", message == null || message.isEmpty() ? "request failed" : message);
        } catch (Exception ignored) {
        }
        return obj;
    }

    private static String shortToken(String raw) {
        if (raw == null) return "";
        return raw.length() <= 32 ? raw : raw.substring(0, 32) + "...";
    }

    private static void closeQuietly(Socket socket) {
        try { socket.close(); } catch (IOException ignored) {}
    }

    public static String findLanIpv4() {
        try {
            for (NetworkInterface nif : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!nif.isUp() || nif.isLoopback()) continue;
                for (InetAddress addr : Collections.list(nif.getInetAddresses())) {
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress() && !addr.isLinkLocalAddress()) {
                        return addr.getHostAddress();
                    }
                }
            }
        } catch (SocketException ignored) {
        }
        return null;
    }
}
