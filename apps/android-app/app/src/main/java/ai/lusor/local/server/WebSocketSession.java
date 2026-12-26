package ai.lusor.local.server;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Base64;
import java.util.Iterator;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Minimal RFC 6455 WebSocket server session. Enforces client-to-server masking,
 * non-zero RSV rejection, minimal length encoding, close status/UTF-8
 * validation, bounded 64 KiB messages, bounded outbound queueing with write
 * deadlines, and lock-free socket closure.
 */
final class WebSocketSession implements Closeable {

    static final int MAX_MESSAGE_BYTES = 64 * 1024;
    static final int OUTBOUND_QUEUE_CAPACITY = 64;
    static final long DEFAULT_WRITE_DEADLINE_MS = 10_000L;
    private static final long CLOSE_FLUSH_WAIT_MS = 500L;
    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    private static final int OP_CONT = 0x0;
    private static final int OP_TEXT = 0x1;
    private static final int OP_BINARY = 0x2;
    private static final int OP_CLOSE = 0x8;
    private static final int OP_PING = 0x9;
    private static final int OP_PONG = 0xA;

    private static final ScheduledThreadPoolExecutor WRITE_WATCHDOG = createWatchdog();

    private static ScheduledThreadPoolExecutor createWatchdog() {
        ScheduledThreadPoolExecutor exec = new ScheduledThreadPoolExecutor(1, r -> {
            Thread t = new Thread(r, "lusor-io-write-watchdog");
            t.setDaemon(true);
            return t;
        });
        exec.setRemoveOnCancelPolicy(true);
        return exec;
    }

    static ScheduledFuture<?> scheduleWriteDeadline(Runnable onTimeout, long timeoutMs) {
        return WRITE_WATCHDOG.schedule(onTimeout, Math.max(1L, timeoutMs), TimeUnit.MILLISECONDS);
    }

    interface TextHandler {
        String onText(String text);
    }

    private static final class OutboundFrame {
        final int opcode;
        final byte[] payload;
        final boolean droppable;
        final boolean closeAfter;
        final CountDownLatch written;

        OutboundFrame(
                int opcode,
                byte[] payload,
                boolean droppable,
                boolean closeAfter,
                CountDownLatch written) {
            this.opcode = opcode;
            this.payload = payload;
            this.droppable = droppable;
            this.closeAfter = closeAfter;
            this.written = written;
        }
    }

    private final Socket socket;
    private final InputStream in;
    private final OutputStream out;
    private final long writeDeadlineMs;
    private final ArrayBlockingQueue<OutboundFrame> outbound =
            new ArrayBlockingQueue<>(OUTBOUND_QUEUE_CAPACITY);
    private final Object enqueueLock = new Object();
    private final AtomicBoolean closed = new AtomicBoolean(false);
    private final AtomicBoolean writerStarted = new AtomicBoolean(false);
    private volatile Thread writerThread;

    WebSocketSession(Socket socket, InputStream in, OutputStream out) {
        this(socket, in, out, DEFAULT_WRITE_DEADLINE_MS);
    }

    WebSocketSession(Socket socket, InputStream in, OutputStream out, long writeDeadlineMs) {
        this.socket = socket;
        this.in = in;
        this.out = out;
        this.writeDeadlineMs = Math.max(1L, writeDeadlineMs);
    }

    static String computeAcceptKey(String clientKey) {
        try {
            byte[] sha1 = MessageDigest.getInstance("SHA-1")
                    .digest((clientKey + WS_GUID).getBytes(StandardCharsets.US_ASCII));
            return Base64.getEncoder().encodeToString(sha1);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static boolean isValidClientKey(String key) {
        if (key == null || key.length() != 24 || !key.endsWith("==")) return false;
        try {
            byte[] decoded = Base64.getDecoder().decode(key);
            return decoded.length == 16 && Base64.getEncoder().encodeToString(decoded).equals(key);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    static boolean isValidInboundCloseCode(int code) {
        return (code >= 1000 && code <= 1003)
                || (code >= 1007 && code <= 1014)
                || (code >= 3000 && code <= 4999);
    }

    static int serverReplyCloseCode(int inboundCode) {
        if (!isValidInboundCloseCode(inboundCode)) {
            return 1002;
        }
        // RFC 6455 section 7.4.1 reserves 1010 for clients only.
        if (inboundCode == 1010) {
            return 1000;
        }
        return inboundCode;
    }

    static boolean isValidUtf8(byte[] data, int off, int len) {
        try {
            StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(data, off, len));
            return true;
        } catch (CharacterCodingException e) {
            return false;
        }
    }

    int outboundQueueSize() {
        return outbound.size();
    }

    boolean isClosed() {
        return closed.get();
    }

    Socket socket() {
        return socket;
    }

    void runLoop(TextHandler handler) {
        ensureWriterStarted();
        ByteArrayOutputStream fragmented = null;
        try {
            while (!closed.get() && !socket.isClosed()) {
                int b0 = in.read();
                if (b0 == -1) break;
                int b1 = readByte();

                boolean fin = (b0 & 0x80) != 0;
                int rsv = b0 & 0x70;
                int opcode = b0 & 0x0F;
                boolean masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7F;

                if (rsv != 0 || !masked) {
                    sendClose(1002);
                    break;
                }

                if (len == 126) {
                    len = ((readByte() & 0xFFL) << 8) | (readByte() & 0xFFL);
                    if (len < 126) {
                        sendClose(1002);
                        break;
                    }
                } else if (len == 127) {
                    len = 0;
                    for (int i = 0; i < 8; i++) {
                        len = (len << 8) | (readByte() & 0xFFL);
                    }
                    if (len < 65536) {
                        sendClose(1002);
                        break;
                    }
                }

                boolean isControl = (opcode & 0x08) != 0;
                if (isControl) {
                    if (!fin || len > 125) {
                        sendClose(1002);
                        break;
                    }
                } else if (len > MAX_MESSAGE_BYTES) {
                    sendClose(1009);
                    break;
                }

                byte[] mask = new byte[4];
                readFully(mask);
                byte[] payload = new byte[(int) len];
                readFully(payload);
                for (int i = 0; i < payload.length; i++) {
                    payload[i] ^= mask[i & 3];
                }

                if (opcode == OP_PING) {
                    enqueueControlFrame(OP_PONG, payload);
                    continue;
                }
                if (opcode == OP_PONG) {
                    continue;
                }
                if (opcode == OP_CLOSE) {
                    sendClose(resolveCloseReplyCode(payload));
                    break;
                }
                if (opcode == OP_BINARY) {
                    sendClose(1003);
                    break;
                }

                if (opcode == OP_TEXT) {
                    if (fragmented != null) {
                        sendClose(1002);
                        break;
                    }
                    if (fin) {
                        if (!deliverText(payload, handler)) break;
                    } else {
                        fragmented = new ByteArrayOutputStream(payload.length);
                        fragmented.write(payload);
                    }
                } else if (opcode == OP_CONT) {
                    if (fragmented == null) {
                        sendClose(1002);
                        break;
                    }
                    if (fragmented.size() + payload.length > MAX_MESSAGE_BYTES) {
                        sendClose(1009);
                        break;
                    }
                    fragmented.write(payload);
                    if (fin) {
                        byte[] complete = fragmented.toByteArray();
                        fragmented = null;
                        if (!deliverText(complete, handler)) break;
                    }
                } else {
                    sendClose(1002);
                    break;
                }
            }
        } catch (IOException ignored) {
        } finally {
            forceClose();
        }
    }

    static int resolveCloseReplyCode(byte[] payload) {
        if (payload.length == 0) {
            return 1000;
        }
        if (payload.length == 1) {
            return 1002;
        }
        int code = ((payload[0] & 0xFF) << 8) | (payload[1] & 0xFF);
        if (!isValidInboundCloseCode(code)) {
            return 1002;
        }
        if (payload.length > 2 && !isValidUtf8(payload, 2, payload.length - 2)) {
            return 1007;
        }
        return serverReplyCloseCode(code);
    }

    private boolean deliverText(byte[] utf8, TextHandler handler) throws IOException {
        String text;
        try {
            CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT);
            text = decoder.decode(ByteBuffer.wrap(utf8)).toString();
        } catch (CharacterCodingException e) {
            sendClose(1007);
            return false;
        }
        String reply = handler.onText(text);
        if (reply != null) {
            sendText(reply);
        }
        return true;
    }

    /**
     * Non-blocking notification push. Drops the oldest queued notification if
     * the bounded outbound queue is full, or disconnects the client if the
     * queue is full of non-droppable frames.
     */
    boolean trySendNotification(String text) {
        if (closed.get()) return false;
        ensureWriterStarted();
        OutboundFrame frame = new OutboundFrame(
                OP_TEXT, text.getBytes(StandardCharsets.UTF_8), true, false, null);
        synchronized (enqueueLock) {
            if (closed.get()) return false;
            if (outbound.offer(frame)) return true;
            if (dropOldestDroppableLocked() && outbound.offer(frame)) return true;
        }
        forceClose();
        return false;
    }

    void sendText(String text) throws IOException {
        if (closed.get()) throw new IOException("websocket closed");
        ensureWriterStarted();
        OutboundFrame frame = new OutboundFrame(
                OP_TEXT, text.getBytes(StandardCharsets.UTF_8), false, false, null);
        boolean queued;
        synchronized (enqueueLock) {
            if (closed.get()) throw new IOException("websocket closed");
            queued = outbound.offer(frame);
            if (!queued && dropOldestDroppableLocked()) {
                queued = outbound.offer(frame);
            }
        }
        if (!queued) {
            forceClose();
            throw new IOException("websocket outbound queue full");
        }
    }

    private void enqueueControlFrame(int opcode, byte[] payload) throws IOException {
        if (closed.get()) throw new IOException("websocket closed");
        ensureWriterStarted();
        OutboundFrame frame = new OutboundFrame(opcode, payload, false, false, null);
        boolean queued;
        synchronized (enqueueLock) {
            if (closed.get()) throw new IOException("websocket closed");
            queued = outbound.offer(frame);
            if (!queued && dropOldestDroppableLocked()) {
                queued = outbound.offer(frame);
            }
        }
        if (!queued) {
            forceClose();
            throw new IOException("websocket outbound queue full");
        }
    }

    void sendCloseAsync(int statusCode) {
        if (closed.get()) return;
        ensureWriterStarted();
        byte[] payload = new byte[] {(byte) (statusCode >>> 8), (byte) statusCode};
        OutboundFrame frame = new OutboundFrame(OP_CLOSE, payload, false, true, null);
        boolean queued;
        synchronized (enqueueLock) {
            if (closed.get()) return;
            outbound.clear();
            queued = outbound.offer(frame);
        }
        if (!queued) {
            forceClose();
            return;
        }
        scheduleWriteDeadline(this::forceClose, CLOSE_FLUSH_WAIT_MS);
    }

    void sendClose(int statusCode) {
        if (closed.get()) return;
        ensureWriterStarted();
        byte[] payload = new byte[] {(byte) (statusCode >>> 8), (byte) statusCode};
        CountDownLatch written = new CountDownLatch(1);
        OutboundFrame frame = new OutboundFrame(OP_CLOSE, payload, false, true, written);
        boolean queued;
        synchronized (enqueueLock) {
            if (closed.get()) return;
            outbound.clear();
            queued = outbound.offer(frame);
        }
        if (queued) {
            try {
                written.await(CLOSE_FLUSH_WAIT_MS, TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        forceClose();
    }

    private boolean dropOldestDroppableLocked() {
        Iterator<OutboundFrame> it = outbound.iterator();
        while (it.hasNext()) {
            if (it.next().droppable) {
                it.remove();
                return true;
            }
        }
        return false;
    }

    private void ensureWriterStarted() {
        if (closed.get() || !writerStarted.compareAndSet(false, true)) return;
        Thread t = new Thread(this::writerLoop, "lusor-ws-writer");
        t.setDaemon(true);
        this.writerThread = t;
        t.start();
        if (closed.get()) {
            t.interrupt();
        }
    }

    private void writerLoop() {
        try {
            while (!closed.get()) {
                OutboundFrame frame = outbound.take();
                try {
                    writeFrameWithDeadline(frame.opcode, frame.payload);
                } finally {
                    if (frame.written != null) frame.written.countDown();
                }
                if (frame.closeAfter) {
                    forceClose();
                    break;
                }
            }
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        } catch (IOException ignored) {
            forceClose();
        } finally {
            drainRemainingLatches();
        }
    }

    private void writeFrameWithDeadline(int opcode, byte[] payload) throws IOException {
        ScheduledFuture<?> deadline = scheduleWriteDeadline(this::forceClose, writeDeadlineMs);
        try {
            if (closed.get()) throw new IOException("websocket closed");
            out.write(0x80 | (opcode & 0x0F));
            int len = payload.length;
            if (len <= 125) {
                out.write(len);
            } else if (len <= 65535) {
                out.write(126);
                out.write((len >>> 8) & 0xFF);
                out.write(len & 0xFF);
            } else {
                out.write(127);
                long l = len;
                for (int i = 7; i >= 0; i--) {
                    out.write((int) ((l >>> (8 * i)) & 0xFF));
                }
            }
            if (len > 0) out.write(payload);
            out.flush();
        } finally {
            deadline.cancel(false);
        }
    }

    private void drainRemainingLatches() {
        OutboundFrame pending;
        while ((pending = outbound.poll()) != null) {
            if (pending.written != null) pending.written.countDown();
        }
    }

    private int readByte() throws IOException {
        int b = in.read();
        if (b == -1) throw new EOFException();
        return b;
    }

    private void readFully(byte[] dst) throws IOException {
        int off = 0;
        while (off < dst.length) {
            int n = in.read(dst, off, dst.length - off);
            if (n < 0) throw new EOFException();
            off += n;
        }
    }

    // INVARIANT: Close the socket directly without waiting for any write lock so
    // shutdown, rotation, and write deadlines unblock stalled peers immediately.
    void forceClose() {
        if (!closed.compareAndSet(false, true)) {
            try { socket.close(); } catch (IOException ignored) {}
            return;
        }
        try { socket.close(); } catch (IOException ignored) {}
        Thread wt = writerThread;
        if (wt != null) wt.interrupt();
        drainRemainingLatches();
    }

    @Override
    public void close() {
        forceClose();
    }
}
