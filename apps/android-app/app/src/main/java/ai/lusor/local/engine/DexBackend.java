package ai.lusor.local.engine;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;

import com.lusor.agent.LocalEngineBridge;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.BooleanSupplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import ai.lusor.local.LocalStore;
import ai.lusor.local.R;
import ai.lusor.local.adb.AdbConnection;
import ai.lusor.local.adb.AdbDiscovery;
import ai.lusor.local.adb.AdbKey;
import ai.lusor.local.adb.AdbPairing;
import ai.lusor.local.adb.ShellProofReceiver;
import ai.lusor.local.shizuku.LocalShellUserService;
import ai.lusor.local.shizuku.ShizukuBridge;

/**
 * Mode B backend (Full Access DEX engine). Stages the bundled standalone DEX
 * asset to {@code /data/local/tmp/lusor-local-engine.dex} (mode 0444, only when
 * SHA-256 differs) and runs a persistent {@code LocalMain serve-stdin} session
 * over either Shizuku or local Wireless Debugging (ADB TLS 1.3).
 */
public final class DexBackend {

    public static final String ASSET_DEX = "lusor-android-engine.dex";
    public static final String REMOTE_DEX_PATH = LocalShellUserService.DEX_PATH;
    private static final int REQUEST_TIMEOUT_MS = 15_000;
    private static final int MAX_REPLY_CHARS = 4 * 1024 * 1024;
    private static final int MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024;
    private static final Pattern SHA256_LINE = Pattern.compile("^([0-9a-f]{64})\\s", Pattern.MULTILINE);

    public static final class NotConnectedException extends IOException {
        public NotConnectedException() {
            super("dex_not_connected");
        }
    }

    public static final class RequestInterruptedException extends InterruptedIOException {
        public RequestInterruptedException(String message) {
            super(message);
        }
    }

    private static final class DetachedHandles {
        final ShizukuBridge shizuku;
        final AdbConnection.Service adbService;
        final AdbConnection adbConnection;
        final boolean changed;

        DetachedHandles(
                ShizukuBridge shizuku,
                AdbConnection.Service adbService,
                AdbConnection adbConnection,
                boolean changed) {
            this.shizuku = shizuku;
            this.adbService = adbService;
            this.adbConnection = adbConnection;
            this.changed = changed;
        }
    }

    private final Context appContext;
    private final LocalStore store;
    private final Object connectLock = new Object();
    private final ReentrantLock requestLock = new ReentrantLock();
    private final ExecutorService cleanupExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "lusor-dex-cleanup");
        t.setDaemon(true);
        return t;
    });

    enum StatusKind {
        NOT_CONNECTED(R.string.dex_status_not_connected, "Not connected", false),
        PAIRING_CODE_INVALID(R.string.dex_status_pairing_code_invalid, "Pairing code must be 6 digits", false),
        PAIRING_INTERRUPTED(R.string.dex_status_pairing_interrupted, "Pairing interrupted", false),
        PAIRING_FAILED(R.string.dex_status_pairing_failed, "Pairing failed: %s", true),
        NO_PAIRING_PORT_FOUND(R.string.dex_status_no_pairing_port_found, "No pairing port found", false),
        PAIRED(R.string.dex_status_paired, "Paired with Wireless Debugging", false),
        PAIRING_CODE_WRONG(R.string.dex_status_pairing_code_wrong, "Incorrect pairing code", false),
        RECONNECTING(R.string.dex_status_reconnecting, "Reconnecting", false),
        CONNECTED_SHIZUKU(R.string.dex_status_connected_shizuku, "Connected (Shizuku)", false),
        SHIZUKU_FAILED_TRYING_WIRELESS(
                R.string.dex_status_shizuku_failed_trying_wireless,
                "Shizuku failed, trying Wireless Debugging",
                false),
        DISCOVERY_INTERRUPTED(
                R.string.dex_status_discovery_interrupted,
                "Wireless Debugging discovery interrupted",
                false),
        WIRELESS_PORT_NOT_FOUND(
                R.string.dex_status_wireless_port_not_found,
                "Wireless Debugging port not found",
                false),
        CONNECTED_WIRELESS(
                R.string.dex_status_connected_wireless,
                "Connected (Wireless Debugging)",
                false),
        CONNECT_FAILED(R.string.dex_status_connect_failed, "Connect failed: %s", true),
        DISCONNECTED(R.string.dex_status_disconnected, "Disconnected", false),
        ADB_DISCONNECTED(R.string.dex_status_adb_disconnected, "ADB engine disconnected", false),
        SHIZUKU_DISCONNECTED(R.string.dex_status_shizuku_disconnected, "Shizuku engine disconnected", false),
        SHIZUKU_LOST(R.string.dex_status_shizuku_lost, "Shizuku engine lost", false),
        ADB_LOST(R.string.dex_status_adb_lost, "ADB engine lost", false);

        final int stringResId;
        final String englishFallback;
        final boolean hasDetail;

        StatusKind(int stringResId, String englishFallback, boolean hasDetail) {
            this.stringResId = stringResId;
            this.englishFallback = englishFallback;
            this.hasDetail = hasDetail;
        }
    }

    static final class StatusState {
        final StatusKind kind;
        final String detail;

        StatusState(StatusKind kind, String detail) {
            this.kind = kind;
            this.detail = detail;
        }

        static StatusState of(StatusKind kind) {
            return new StatusState(kind, null);
        }

        static StatusState of(StatusKind kind, String detail) {
            return new StatusState(kind, detail);
        }

        String englishText() {
            if (kind.hasDetail) {
                return String.format(Locale.US, kind.englishFallback, detail == null ? "" : detail);
            }
            return kind.englishFallback;
        }

        String format(Context context) {
            if (context == null) {
                return englishText();
            }
            if (kind.hasDetail) {
                return context.getString(kind.stringResId, detail == null ? "" : detail);
            }
            return context.getString(kind.stringResId);
        }
    }

    private volatile boolean connected;
    private volatile String transportName = "none";
    private volatile StatusState statusState = StatusState.of(StatusKind.NOT_CONNECTED);
    private volatile String lastError;
    private volatile int disconnectGeneration;
    private volatile ShizukuBridge shizuku;
    private volatile AdbConnection adbConnection;
    private volatile AdbConnection.Service adbEngineService;
    private BufferedReader adbReader;
    private OutputStream adbWriter;

    public DexBackend(Context context, LocalStore store) {
        this.appContext = context.getApplicationContext();
        this.store = store;
    }

    // INVARIANT: Lock-free volatile reads only so UI refreshes never block on IPC or connect waits.
    public boolean isConnected() {
        if (!connected) return false;
        ShizukuBridge s = shizuku;
        if (s != null) {
            return s.isAlive();
        }
        AdbConnection conn = adbConnection;
        AdbConnection.Service svc = adbEngineService;
        return conn != null && svc != null && conn.isAlive() && svc.isAlive();
    }

    public String transportName() {
        return isConnected() ? transportName : "none";
    }

    public String activeTransport() {
        return transportName();
    }

    public String lastStatus() {
        return statusState.englishText();
    }

    public String formatStatus(Context context) {
        return statusState.format(context);
    }

    public String lastError() {
        return lastError;
    }

    interface PairingTransport {
        String pair(int port) throws IOException;
        List<Integer> discoverPorts() throws InterruptedException;
        void savePairedGuid(String guid) throws IOException;
    }

    static final class PairingOutcome {
        final String result;
        final String status;
        final StatusState statusState;

        PairingOutcome(String result, StatusState statusState) {
            this.result = result;
            this.statusState = statusState;
            this.status = statusState.englishText();
        }
    }

    public String pairWirelessDebugging(String code, int preferredPort) {
        return pairWirelessDebugging(code, preferredPort, null);
    }

    public String pairWirelessDebugging(String code, int preferredPort, BooleanSupplier cancelled) {
        if (code == null || !code.matches("[0-9]{6}")) {
            statusState = StatusState.of(StatusKind.PAIRING_CODE_INVALID);
            EngineController.notifyStateChanged();
            return "pairing_code_invalid";
        }
        if (isPairingCancelled(cancelled)) {
            statusState = StatusState.of(StatusKind.PAIRING_INTERRUPTED);
            EngineController.notifyStateChanged();
            return "pairing_interrupted";
        }
        final AdbKey key;
        try {
            key = AdbKey.loadOrCreate(store);
        } catch (IOException e) {
            if (isPairingCancelled(cancelled)) {
                statusState = StatusState.of(StatusKind.PAIRING_INTERRUPTED);
                EngineController.notifyStateChanged();
                return "pairing_interrupted";
            }
            statusState = StatusState.of(StatusKind.PAIRING_FAILED, e.getMessage());
            EngineController.notifyStateChanged();
            return "pairing_failed";
        }
        PairingOutcome outcome = runPairing(preferredPort, new PairingTransport() {
            @Override
            public String pair(int port) throws IOException {
                return AdbPairing.pair("127.0.0.1", port, code, key);
            }

            @Override
            public List<Integer> discoverPorts() throws InterruptedException {
                return AdbDiscovery.findAll(appContext, AdbDiscovery.PAIRING, null, 8_000);
            }

            @Override
            public void savePairedGuid(String guid) throws IOException {
                store.savePairedGuid(guid);
            }
        }, cancelled);
        statusState = outcome.statusState;
        EngineController.notifyStateChanged();
        return outcome.result;
    }

    static PairingOutcome runPairing(
            int preferredPort, PairingTransport transport, BooleanSupplier cancelled) {
        try {
            IOException[] lastErr = new IOException[1];
            if (preferredPort > 0) {
                PairingOutcome outcome = tryPairPort(preferredPort, transport, cancelled, lastErr);
                if (outcome != null) return outcome;
            }
            if (isPairingCancelled(cancelled)) {
                return new PairingOutcome("pairing_interrupted", StatusState.of(StatusKind.PAIRING_INTERRUPTED));
            }
            List<Integer> ports = transport.discoverPorts();
            for (int port : ports) {
                if (port == preferredPort) continue;
                PairingOutcome outcome = tryPairPort(port, transport, cancelled, lastErr);
                if (outcome != null) return outcome;
            }
            StatusState status = lastErr[0] != null
                    ? StatusState.of(StatusKind.PAIRING_FAILED, lastErr[0].getMessage())
                    : StatusState.of(StatusKind.NO_PAIRING_PORT_FOUND);
            return new PairingOutcome("pairing_failed", status);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return new PairingOutcome("pairing_interrupted", StatusState.of(StatusKind.PAIRING_INTERRUPTED));
        }
    }

    private static PairingOutcome tryPairPort(
            int port,
            PairingTransport transport,
            BooleanSupplier cancelled,
            IOException[] lastErr) {
        if (isPairingCancelled(cancelled)) {
            return new PairingOutcome("pairing_interrupted", StatusState.of(StatusKind.PAIRING_INTERRUPTED));
        }
        try {
            String guid = transport.pair(port);
            transport.savePairedGuid(guid);
            return new PairingOutcome("paired", StatusState.of(StatusKind.PAIRED));
        } catch (AdbPairing.WrongCodeException e) {
            return new PairingOutcome("pairing_code_wrong", StatusState.of(StatusKind.PAIRING_CODE_WRONG));
        } catch (SocketTimeoutException e) {
            // INVARIANT: SocketTimeoutException extends InterruptedIOException; treat
            // ordinary network timeouts as retryable I/O failure unless cancelled.
            if (isPairingCancelled(cancelled)) {
                return new PairingOutcome("pairing_interrupted", StatusState.of(StatusKind.PAIRING_INTERRUPTED));
            }
            lastErr[0] = e;
            return null;
        } catch (InterruptedIOException e) {
            Thread.currentThread().interrupt();
            return new PairingOutcome("pairing_interrupted", StatusState.of(StatusKind.PAIRING_INTERRUPTED));
        } catch (IOException e) {
            if (isPairingCancelled(cancelled)) {
                return new PairingOutcome("pairing_interrupted", StatusState.of(StatusKind.PAIRING_INTERRUPTED));
            }
            lastErr[0] = e;
            return null;
        }
    }

    static boolean isPairingCancelled(BooleanSupplier cancelled) {
        return Thread.currentThread().isInterrupted()
                || (cancelled != null && cancelled.getAsBoolean());
    }

    public void connect() throws IOException {
        synchronized (connectLock) {
            if (isConnectedLive()) return;
            disconnectInternal(StatusState.of(StatusKind.RECONNECTING), null, false);
            int startGen = disconnectGeneration;

            byte[] dexBytes = loadBundledDex();
            String wantSha = sha256Hex(dexBytes);

            if (ShizukuBridge.isUsable()) {
                ShizukuBridge bridge = null;
                try {
                    final AtomicReference<ShizukuBridge> bridgeRef = new AtomicReference<>();
                    bridge = ShizukuBridge.open(appContext, () -> {
                        ShizukuBridge b = bridgeRef.get();
                        if (b != null) onShizukuDisconnected(b);
                    });
                    if (bridge != null) {
                        bridgeRef.set(bridge);
                        String existingSha = bridge.dexSha256();
                        if (!wantSha.equals(existingSha) && !bridge.stageDex(dexBytes)) {
                            throw new IOException("shizuku_dex_stage_failed");
                        }
                        if (!bridge.startEngine()) {
                            throw new IOException("shizuku_engine_start_failed");
                        }
                        requestLock.lock();
                        try {
                            if (disconnectGeneration != startGen) {
                                throw new IOException("connect_cancelled");
                            }
                            if (!bridge.isAlive()) {
                                throw new IOException("shizuku_disconnected");
                            }
                            this.shizuku = bridge;
                            this.transportName = "shizuku";
                            this.connected = true;
                            this.statusState = StatusState.of(StatusKind.CONNECTED_SHIZUKU);
                            this.lastError = null;
                        } finally {
                            requestLock.unlock();
                        }
                        if (!bridge.isAlive()) {
                            requestLock.lock();
                            try {
                                if (this.shizuku == bridge) {
                                    this.shizuku = null;
                                    this.connected = false;
                                    this.transportName = "none";
                                }
                            } finally {
                                requestLock.unlock();
                            }
                            throw new IOException("shizuku_disconnected");
                        }
                        EngineController.notifyStateChanged();
                        return;
                    }
                } catch (IOException e) {
                    if (bridge != null) bridge.close();
                    if ("connect_cancelled".equals(e.getMessage())) throw e;
                    statusState = StatusState.of(StatusKind.SHIZUKU_FAILED_TRYING_WIRELESS);
                    lastError = e.getMessage();
                }
            }

            connectWirelessDebugging(dexBytes, wantSha, startGen);
        }
    }

    private void connectWirelessDebugging(byte[] dexBytes, String wantSha, int startGen) throws IOException {
        String savedGuid = store.getPairedGuid();
        int port;
        try {
            port = savedGuid != null
                    ? AdbDiscovery.find(appContext, AdbDiscovery.CONNECT, savedGuid, 4_000)
                    : -1;
            if (port <= 0) {
                port = AdbDiscovery.find(appContext, AdbDiscovery.CONNECT, null, 5_000);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            statusState = StatusState.of(StatusKind.DISCOVERY_INTERRUPTED);
            lastError = "adb_discovery_interrupted";
            EngineController.notifyStateChanged();
            throw new IOException("adb_discovery_interrupted", e);
        }
        if (port <= 0) {
            statusState = StatusState.of(StatusKind.WIRELESS_PORT_NOT_FOUND);
            lastError = "wireless_debugging_not_found";
            EngineController.notifyStateChanged();
            throw new IOException("wireless_debugging_not_found");
        }
        if (disconnectGeneration != startGen) {
            throw new IOException("connect_cancelled");
        }

        AdbKey key = AdbKey.loadOrCreate(store);
        AdbConnection conn = AdbConnection.connect("127.0.0.1", port, key);
        AdbConnection.Service svc = null;
        try {
            ShellProofReceiver.verify(appContext, conn);
            stageDexOverAdb(conn, dexBytes, wantSha);
            svc = conn.openService(
                    "exec:CLASSPATH=" + REMOTE_DEX_PATH
                            + " /system/bin/app_process /system/bin com.lusor.agent.LocalMain serve-stdin 2>/dev/null");
            svc.setReadTimeoutMs(REQUEST_TIMEOUT_MS);
            BufferedReader reader = new BufferedReader(new InputStreamReader(svc.input(), StandardCharsets.UTF_8));
            OutputStream writer = svc.output();

            JSONObject ping = sendAdbRequest(writer, reader, "{\"op\":\"ping\"}", null);
            if (!ping.optBoolean("ok", false)) {
                throw new IOException("dex_ping_failed");
            }
            final AdbConnection publishedConn = conn;
            final AdbConnection.Service publishedSvc = svc;
            requestLock.lock();
            try {
                if (disconnectGeneration != startGen) {
                    throw new IOException("connect_cancelled");
                }
                if (!publishedConn.isAlive() || !publishedSvc.isAlive()) {
                    throw new IOException("adb_engine_eof");
                }
                this.adbConnection = publishedConn;
                this.adbEngineService = publishedSvc;
                this.adbReader = reader;
                this.adbWriter = writer;
                this.transportName = "adb";
                this.connected = true;
                this.statusState = StatusState.of(StatusKind.CONNECTED_WIRELESS);
                this.lastError = null;
            } finally {
                requestLock.unlock();
            }
            publishedSvc.setOnClose(() -> onAdbPipeClosed(publishedConn, publishedSvc));
            EngineController.notifyStateChanged();
        } catch (IOException | RuntimeException e) {
            closeHandlesQuietly(null, svc, conn);
            if (!connected && !"connect_cancelled".equals(e.getMessage())) {
                statusState = StatusState.of(StatusKind.CONNECT_FAILED, e.getMessage());
                lastError = e.getMessage();
                EngineController.notifyStateChanged();
            }
            if (e instanceof IOException) throw (IOException) e;
            throw new IOException("dex_connect_failed", e);
        }
    }

    private static void stageDexOverAdb(AdbConnection conn, byte[] dexBytes, String wantSha) throws IOException {
        String checkOut = conn.exec(
                "[ -f " + REMOTE_DEX_PATH + " ] && [ ! -L " + REMOTE_DEX_PATH + " ] && sha256sum " + REMOTE_DEX_PATH);
        if (wantSha.equals(firstSha(checkOut))) {
            return;
        }
        String tmpPath = REMOTE_DEX_PATH + ".tmp";
        conn.execIn(
                "umask 022; rm -f " + tmpPath + "; head -c " + dexBytes.length + " > " + tmpPath
                        + " && chmod 0444 " + tmpPath + " && mv -f " + tmpPath + " " + REMOTE_DEX_PATH,
                new ByteArrayInputStream(dexBytes));
        String verifyOut = conn.exec(
                "[ -f " + REMOTE_DEX_PATH + " ] && [ ! -L " + REMOTE_DEX_PATH + " ] && sha256sum " + REMOTE_DEX_PATH);
        if (!wantSha.equals(firstSha(verifyOut))) {
            throw new IOException("dex_stage_sha_mismatch");
        }
    }

    public JSONObject request(JSONObject payload) throws IOException {
        return request(payload, null);
    }

    public JSONObject request(JSONObject payload, EngineController.MutationAdmission admission)
            throws IOException {
        checkRequestAdmitted(admission);
        String line = payload.toString();
        DetachedHandles detached = null;
        try {
            // INVARIANT: Acquire requestLock interruptibly, recheck admission before
            // writing, and detach any failing transport before releasing requestLock.
            acquireRequestLockInterruptibly(admission);
            try {
                checkRequestAdmitted(admission);
                try {
                    return sendSingleLocked(line, admission);
                } catch (NotConnectedException e) {
                    detached = detachIfDeadLocked();
                    throw e;
                } catch (RequestInterruptedException e) {
                    throw e;
                } catch (AdbConnection.WriteCancelledException e) {
                    if (admission != null && !admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    throw new RequestInterruptedException(e.getMessage());
                } catch (IOException e) {
                    detached = detachCurrentLocked(lostTransportStatus(), e.getMessage(), false);
                    throw e;
                }
            } finally {
                requestLock.unlock();
            }
        } finally {
            finishDetached(detached, false);
        }
    }

    /**
     * Atomically clears the focused field and types replacement text inside one
     * single-flight IPC lock so no concurrent request can interleave between
     * clear and type.
     */
    public JSONObject replaceText(String text, boolean secret) throws IOException {
        return replaceText(text, secret, null);
    }

    public JSONObject replaceText(
            String text, boolean secret, EngineController.MutationAdmission admission)
            throws IOException {
        checkRequestAdmitted(admission);
        String clearLine;
        String typeLine;
        try {
            clearLine = new JSONObject().put("op", "clear").toString();
            typeLine = new JSONObject()
                    .put("op", "type")
                    .put("text", text)
                    .put("secret", secret)
                    .toString();
        } catch (Exception e) {
            throw new IOException("replace_encode_failed", e);
        }
        DetachedHandles detached = null;
        try {
            // INVARIANT: Hold requestLock across clear and type, recheck admission before
            // each write, and detach any failing transport before releasing requestLock.
            acquireRequestLockInterruptibly(admission);
            try {
                checkRequestAdmitted(admission);
                if (!isTransportReadyBeforeDispatchLocked()) {
                    detached = detachIfDeadLocked();
                    throw new NotConnectedException();
                }
                JSONObject clearReply;
                try {
                    clearReply = sendSingleLocked(clearLine, admission);
                } catch (NotConnectedException notDispatched) {
                    detached = detachIfDeadLocked();
                    throw notDispatched;
                } catch (RequestInterruptedException notDispatched) {
                    throw notDispatched;
                } catch (AdbConnection.WriteCancelledException notDispatched) {
                    if (admission != null && !admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    throw new RequestInterruptedException(notDispatched.getMessage());
                } catch (IOException e) {
                    detached = detachCurrentLocked(lostTransportStatus(), e.getMessage(), false);
                    throw e;
                }
                if (!clearReply.optBoolean("ok", false)) {
                    return clearReply;
                }
                checkRequestAdmitted(admission);
                try {
                    return sendSingleLocked(typeLine, admission);
                } catch (NotConnectedException lostAfterClear) {
                    detached = detachCurrentLocked(lostTransportStatus(), "dex_lost_after_clear", false);
                    throw new IOException("dex_lost_after_clear", lostAfterClear);
                } catch (RequestInterruptedException notDispatched) {
                    throw notDispatched;
                } catch (AdbConnection.WriteCancelledException notDispatched) {
                    if (admission != null && !admission.isAdmitted()) {
                        throw new EngineController.ServerStoppedException();
                    }
                    throw new RequestInterruptedException(notDispatched.getMessage());
                } catch (IOException e) {
                    detached = detachCurrentLocked(lostTransportStatus(), e.getMessage(), false);
                    throw e;
                }
            } finally {
                requestLock.unlock();
            }
        } finally {
            finishDetached(detached, false);
        }
    }

    private void acquireRequestLockInterruptibly(EngineController.MutationAdmission admission)
            throws IOException {
        try {
            requestLock.lockInterruptibly();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            if (admission != null && !admission.isAdmitted()) {
                throw new EngineController.ServerStoppedException();
            }
            throw new RequestInterruptedException("dex request interrupted");
        }
    }

    private static void checkRequestAdmitted(EngineController.MutationAdmission admission)
            throws IOException {
        if (admission != null && !admission.isAdmitted()) {
            throw new EngineController.ServerStoppedException();
        }
        if (Thread.currentThread().isInterrupted()) {
            throw new RequestInterruptedException("dex request interrupted");
        }
    }

    /**
     * Fallback screenshot via ADB {@code screencap -p} when Accessibility is off
     * and only Wireless Debugging DEX mode is active.
     */
    public byte[] takeScreenshotOverAdb(String format, int quality) throws IOException {
        AdbConnection conn = adbConnection;
        if (!connected || conn == null || !conn.isAlive()) {
            throw new IOException("adb screenshot unavailable");
        }
        try (AdbConnection.Service svc = conn.openService("exec:screencap -p")) {
            svc.setReadTimeoutMs(5_000L);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = svc.input().read(buf)) > 0) {
                if (out.size() + n > MAX_SCREENSHOT_BYTES) {
                    throw new IOException("screenshot too large");
                }
                out.write(buf, 0, n);
            }
            byte[] png = out.toByteArray();
            if (png.length < 8) {
                throw new IOException("screencap returned empty output");
            }
            if (!"jpeg".equals(format)) {
                return png;
            }
            Bitmap bmp = BitmapFactory.decodeByteArray(png, 0, png.length);
            if (bmp == null) throw new IOException("failed to decode screencap PNG");
            try {
                ByteArrayOutputStream jpegOut = new ByteArrayOutputStream();
                if (!bmp.compress(Bitmap.CompressFormat.JPEG, quality, jpegOut)) {
                    throw new IOException("failed to encode JPEG");
                }
                return jpegOut.toByteArray();
            } finally {
                bmp.recycle();
            }
        }
    }

    public void disconnect() {
        disconnectInternal(StatusState.of(StatusKind.DISCONNECTED), null, true, true);
    }

    private boolean isConnectedLive() {
        ShizukuBridge s = shizuku;
        if (s != null) {
            return connected && s.isAlive() && s.isEngineRunning();
        }
        AdbConnection conn = adbConnection;
        AdbConnection.Service svc = adbEngineService;
        return connected && conn != null && svc != null && conn.isAlive() && svc.isAlive();
    }

    private boolean isTransportReadyBeforeDispatchLocked() {
        if (shizuku != null) {
            return shizuku.isAlive();
        }
        return adbConnection != null
                && adbEngineService != null
                && adbConnection.isAlive()
                && adbEngineService.isAlive()
                && adbWriter != null
                && adbReader != null;
    }

    private JSONObject sendSingleLocked(String line, EngineController.MutationAdmission admission)
            throws IOException {
        if (shizuku != null) {
            if (!shizuku.isAlive()) {
                throw new NotConnectedException();
            }
            checkRequestAdmitted(admission);
            String reply = shizuku.sendEngineRequest(line, REQUEST_TIMEOUT_MS);
            if (reply == null) {
                throw new IOException("shizuku_engine_eof");
            }
            try {
                JSONObject parsed = new JSONObject(reply);
                LocalEngineBridge.redactJson(parsed);
                return parsed;
            } catch (Exception e) {
                throw new IOException("shizuku_bad_reply", e);
            }
        }
        if (adbConnection != null && adbEngineService != null) {
            if (!adbConnection.isAlive() || !adbEngineService.isAlive()
                    || adbWriter == null || adbReader == null) {
                throw new NotConnectedException();
            }
            JSONObject parsed = sendAdbRequest(adbWriter, adbReader, line, admission);
            LocalEngineBridge.redactJson(parsed);
            return parsed;
        }
        throw new NotConnectedException();
    }

    private static JSONObject sendAdbRequest(
            OutputStream writer,
            BufferedReader reader,
            String jsonLine,
            EngineController.MutationAdmission admission)
            throws IOException {
        if (writer == null || reader == null) {
            throw new IOException("adb_stream_closed");
        }
        checkRequestAdmitted(admission);
        byte[] payloadBytes = (jsonLine + "\n").getBytes(StandardCharsets.UTF_8);
        if (writer instanceof AdbConnection.GuardedOutput) {
            ((AdbConnection.GuardedOutput) writer).writeGuarded(
                    payloadBytes, 0, payloadBytes.length, () -> checkRequestAdmitted(admission));
        } else {
            checkRequestAdmitted(admission);
            writer.write(payloadBytes);
            writer.flush();
        }
        String reply = readBoundedLine(reader, MAX_REPLY_CHARS);
        if (reply == null) {
            throw new IOException("adb_engine_eof");
        }
        try {
            return new JSONObject(reply);
        } catch (Exception e) {
            throw new IOException("dex_invalid_json_reply", e);
        }
    }

    private void onAdbPipeClosed(AdbConnection closedConn, AdbConnection.Service closedSvc) {
        if (adbEngineService != closedSvc) return;
        cleanupExecutor.execute(() -> {
            AdbConnection.Service svc = null;
            AdbConnection conn = null;
            boolean changed = false;
            requestLock.lock();
            try {
                if (adbEngineService == closedSvc) {
                    svc = adbEngineService;
                    adbEngineService = null;
                    adbReader = null;
                    adbWriter = null;
                    conn = adbConnection;
                    adbConnection = null;
                    connected = false;
                    transportName = "none";
                    statusState = StatusState.of(StatusKind.ADB_DISCONNECTED);
                    lastError = "adb_engine_eof";
                    changed = true;
                }
            } finally {
                requestLock.unlock();
            }
            if (changed) {
                closeHandlesQuietly(null, svc, conn);
                EngineController.notifyStateChanged();
            }
        });
    }

    private void onShizukuDisconnected(ShizukuBridge closedBridge) {
        if (shizuku != closedBridge) return;
        cleanupExecutor.execute(() -> {
            ShizukuBridge s = null;
            boolean changed = false;
            requestLock.lock();
            try {
                if (shizuku == closedBridge) {
                    s = shizuku;
                    shizuku = null;
                    connected = false;
                    transportName = "none";
                    statusState = StatusState.of(StatusKind.SHIZUKU_DISCONNECTED);
                    lastError = "shizuku_disconnected";
                    changed = true;
                }
            } finally {
                requestLock.unlock();
            }
            if (changed) {
                closeHandlesQuietly(s, null, null);
                EngineController.notifyStateChanged();
            }
        });
    }

    private StatusState lostTransportStatus() {
        return StatusState.of("shizuku".equals(transportName) ? StatusKind.SHIZUKU_LOST : StatusKind.ADB_LOST);
    }

    private DetachedHandles detachIfDeadLocked() {
        if (shizuku != null && !shizuku.isAlive()) {
            return detachCurrentLocked(
                    StatusState.of(StatusKind.SHIZUKU_DISCONNECTED), "shizuku_disconnected", false);
        }
        if ((adbConnection != null || adbEngineService != null)
                && (adbConnection == null || !adbConnection.isAlive()
                        || adbEngineService == null || !adbEngineService.isAlive()
                        || adbWriter == null || adbReader == null)) {
            return detachCurrentLocked(
                    StatusState.of(StatusKind.ADB_DISCONNECTED), "adb_engine_eof", false);
        }
        return null;
    }

    private DetachedHandles detachCurrentLocked(
            StatusState reason, String error, boolean incrementGeneration) {
        if (incrementGeneration) {
            disconnectGeneration++;
        }
        ShizukuBridge s = shizuku;
        shizuku = null;
        AdbConnection.Service svc = adbEngineService;
        adbEngineService = null;
        adbReader = null;
        adbWriter = null;
        AdbConnection conn = adbConnection;
        adbConnection = null;
        boolean wasConnected = connected || s != null || svc != null || conn != null;
        connected = false;
        transportName = "none";
        statusState = reason;
        lastError = error;
        return new DetachedHandles(s, svc, conn, wasConnected);
    }

    private void disconnectInternal(StatusState reason, String error, boolean incrementGeneration) {
        disconnectInternal(reason, error, incrementGeneration, false);
    }

    private void disconnectInternal(
            StatusState reason, String error, boolean incrementGeneration, boolean alwaysNotify) {
        DetachedHandles detached;
        requestLock.lock();
        try {
            detached = detachCurrentLocked(reason, error, incrementGeneration);
        } finally {
            requestLock.unlock();
        }
        finishDetached(detached, alwaysNotify);
    }

    private static void finishDetached(DetachedHandles detached, boolean alwaysNotify) {
        if (detached == null) {
            if (alwaysNotify) EngineController.notifyStateChanged();
            return;
        }
        closeHandlesQuietly(detached.shizuku, detached.adbService, detached.adbConnection);
        if (detached.changed || alwaysNotify) {
            EngineController.notifyStateChanged();
        }
    }

    private static void closeHandlesQuietly(
            ShizukuBridge s, AdbConnection.Service svc, AdbConnection conn) {
        if (s != null) {
            try { s.close(); } catch (Throwable ignored) {}
        }
        if (svc != null) {
            try { svc.close(); } catch (Throwable ignored) {}
        }
        if (conn != null) {
            try { conn.close(); } catch (Throwable ignored) {}
        }
    }

    private byte[] loadBundledDex() throws IOException {
        try (InputStream in = appContext.getAssets().open(ASSET_DEX)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[32 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            if (out.size() == 0) throw new IOException("bundled_dex_empty");
            return out.toByteArray();
        }
    }

    private static String readBoundedLine(BufferedReader reader, int maxChars) throws IOException {
        StringBuilder sb = new StringBuilder();
        int ch;
        boolean sawAny = false;
        while ((ch = reader.read()) != -1) {
            sawAny = true;
            if (ch == '\n') break;
            if (ch == '\r') continue;
            if (sb.length() >= maxChars) throw new IOException("dex reply exceeded limit");
            sb.append((char) ch);
        }
        return sawAny ? sb.toString() : null;
    }

    private static String firstSha(String out) {
        if (out == null) return null;
        Matcher m = SHA256_LINE.matcher(out);
        return m.find() ? m.group(1) : null;
    }

    private static String sha256Hex(byte[] data) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
            StringBuilder sb = new StringBuilder(64);
            for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
