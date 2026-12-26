package ai.lusor.local.shizuku;

import android.system.Os;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/**
 * Shizuku user-service running as uid 2000 (shell). Executes only fixed-argv
 * commands for staging and running the bundled standalone DEX engine; never
 * invokes a shell interpreter with caller-supplied strings.
 */
public final class LocalShellUserService extends ILocalShellService.Stub {

    public static final String DEX_PATH = "/data/local/tmp/lusor-local-engine.dex";
    private static final int MAX_DEX_BYTES = 1024 * 1024;
    private static final int MAX_REQUEST_CHARS = 64 * 1024;
    private static final int MAX_REPLY_CHARS = 4 * 1024 * 1024;
    private static final int DEFAULT_TIMEOUT_MS = 15_000;
    private static final int MAX_TIMEOUT_MS = 30_000;

    private final Object lock = new Object();
    private final ExecutorService readerExec = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "lusor-shizuku-reader");
        t.setDaemon(true);
        return t;
    });

    private Process process;
    private OutputStream stdin;
    private InputStream stdoutRaw;
    private BufferedReader stdout;
    private Future<String> activeRead;
    private int engineGeneration;
    private IShellExitCallback exitCallback;

    @Override
    public void destroy() {
        stopEngine();
        readerExec.shutdownNow();
        System.exit(0);
    }

    @Override
    public String dexSha256() {
        File f = new File(DEX_PATH);
        if (!f.isFile() || Files.isSymbolicLink(f.toPath())) return null;
        try {
            return sha256File(f);
        } catch (Exception e) {
            return null;
        }
    }

    @Override
    public boolean stageDex(byte[] dexBytes) {
        if (dexBytes == null || dexBytes.length == 0 || dexBytes.length > MAX_DEX_BYTES) {
            return false;
        }
        File target = new File(DEX_PATH);
        if (Files.isSymbolicLink(target.toPath())) {
            target.delete();
        }
        File tmp = new File(DEX_PATH + ".tmp." + android.os.Process.myPid());
        try {
            if (Files.isSymbolicLink(tmp.toPath())) {
                tmp.delete();
            }
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(dexBytes);
                out.getFD().sync();
            }
            Os.chmod(tmp.getPath(), 0444);
            Os.rename(tmp.getPath(), target.getPath());
            String want = sha256Bytes(dexBytes);
            String got = sha256File(target);
            return want.equals(got);
        } catch (Exception e) {
            tmp.delete();
            return false;
        }
    }

    @Override
    public boolean startEngine() {
        synchronized (lock) {
            stopEngineLocked();
            File dex = new File(DEX_PATH);
            if (!dex.isFile() || Files.isSymbolicLink(dex.toPath())) {
                return false;
            }
            try {
                ProcessBuilder pb = new ProcessBuilder(
                        "/system/bin/app_process",
                        "/system/bin",
                        "com.lusor.agent.LocalMain",
                        "serve-stdin");
                pb.environment().put("CLASSPATH", DEX_PATH);
                pb.redirectError(ProcessBuilder.Redirect.to(new File("/dev/null")));
                Process p = pb.start();
                int gen = ++this.engineGeneration;
                this.process = p;
                this.stdin = p.getOutputStream();
                this.stdoutRaw = p.getInputStream();
                this.stdout = new BufferedReader(
                        new InputStreamReader(this.stdoutRaw, StandardCharsets.UTF_8));
                String pong = sendLocked("{\"op\":\"ping\"}", 10_000);
                if (pong == null || !pong.contains("\"ok\":true")) {
                    stopEngineLocked();
                    return false;
                }
                startExitWatcher(p, gen);
                return true;
            } catch (Exception e) {
                stopEngineLocked();
                return false;
            }
        }
    }

    @Override
    public String sendEngineRequest(String jsonLine, int timeoutMs) {
        if (jsonLine == null
                || jsonLine.isEmpty()
                || jsonLine.length() > MAX_REQUEST_CHARS
                || jsonLine.indexOf('\n') >= 0
                || jsonLine.indexOf('\r') >= 0) {
            return null;
        }
        int clampedTimeout = timeoutMs <= 0
                ? DEFAULT_TIMEOUT_MS
                : Math.min(timeoutMs, MAX_TIMEOUT_MS);
        synchronized (lock) {
            return sendLocked(jsonLine, clampedTimeout);
        }
    }

    @Override
    public void stopEngine() {
        synchronized (lock) {
            stopEngineLocked();
        }
    }

    @Override
    public boolean isEngineRunning() {
        synchronized (lock) {
            return process != null && process.isAlive();
        }
    }

    @Override
    public void setExitCallback(IShellExitCallback callback) {
        IShellExitCallback notifyNow = null;
        int notifyGen = 0;
        synchronized (lock) {
            this.exitCallback = callback;
            if (callback != null && process != null && !process.isAlive()) {
                notifyNow = callback;
                notifyGen = engineGeneration;
            }
        }
        if (notifyNow != null) {
            try {
                notifyNow.onEngineExited(notifyGen);
            } catch (Throwable ignored) {
            }
        }
    }

    @Override
    public int engineGeneration() {
        synchronized (lock) {
            return engineGeneration;
        }
    }

    void startExitWatcher(Process watchedProcess, int generation) {
        Thread watcher = new Thread(() -> {
            try {
                watchedProcess.waitFor();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
            IShellExitCallback cb;
            synchronized (lock) {
                if (process != watchedProcess || engineGeneration != generation) {
                    return;
                }
                cb = exitCallback;
            }
            if (cb != null) {
                try {
                    cb.onEngineExited(generation);
                } catch (Throwable ignored) {
                }
            }
        }, "lusor-shizuku-child-watch-" + generation);
        watcher.setDaemon(true);
        watcher.start();
    }

    private String sendLocked(String jsonLine, int timeoutMs) {
        if (process == null || !process.isAlive() || stdin == null || stdout == null) {
            return null;
        }
        Future<String> future = null;
        try {
            stdin.write((jsonLine + "\n").getBytes(StandardCharsets.UTF_8));
            stdin.flush();
            final BufferedReader reader = stdout;
            future = readerExec.submit(() -> readBoundedLine(reader, MAX_REPLY_CHARS));
            activeRead = future;
            String reply = future.get(timeoutMs, TimeUnit.MILLISECONDS);
            if (reply == null) {
                stopEngineLocked(future);
            }
            return reply;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            stopEngineLocked(future);
            return null;
        } catch (Exception e) {
            stopEngineLocked(future);
            return null;
        } finally {
            if (activeRead == future) {
                activeRead = null;
            }
        }
    }

    private void stopEngineLocked() {
        stopEngineLocked(activeRead);
    }

    private void stopEngineLocked(Future<String> pendingRead) {
        Process p = process;
        process = null;
        OutputStream in = stdin;
        stdin = null;
        InputStream rawOut = stdoutRaw;
        stdoutRaw = null;
        BufferedReader out = stdout;
        stdout = null;
        if (activeRead == pendingRead) {
            activeRead = null;
        }
        // INVARIANT: Terminate child and close raw pipes before closing BufferedReader,
        // whose close() shares an internal lock with a blocked read().
        if (p != null) {
            try { p.destroyForcibly(); } catch (Throwable ignored) {}
        }
        if (in != null) {
            try { in.close(); } catch (IOException ignored) {}
        }
        if (rawOut != null) {
            try { rawOut.close(); } catch (IOException ignored) {}
        }
        if (p != null) {
            try {
                p.waitFor(2, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (Throwable ignored) {
            }
        }
        if (pendingRead != null) {
            pendingRead.cancel(true);
            try {
                pendingRead.get(2, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (Throwable ignored) {
            }
        }
        if (out != null && (pendingRead == null || pendingRead.isDone())) {
            try { out.close(); } catch (IOException ignored) {}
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
            if (sb.length() >= maxChars) {
                throw new IOException("engine reply exceeded limit");
            }
            sb.append((char) ch);
        }
        return sawAny ? sb.toString() : null;
    }

    private static String sha256File(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[16 * 1024];
        try (InputStream in = new FileInputStream(f)) {
            int n;
            while ((n = in.read(buf)) > 0) {
                md.update(buf, 0, n);
            }
        }
        return toHex(md.digest());
    }

    private static String sha256Bytes(byte[] data) throws Exception {
        return toHex(MessageDigest.getInstance("SHA-256").digest(data));
    }

    private static String toHex(byte[] digest) {
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }
}
