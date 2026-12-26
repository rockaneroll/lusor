package ai.lusor.local.adb;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.locks.ReentrantLock;

import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocket;

/**
 * Local ADB over TLS 1.3 client targeting this device's own adbd over Wireless
 * Debugging. Supports one-shot {@link #exec}/{@link #execIn} before entering
 * multiplexed stream mode via {@link #openService}.
 */
public final class AdbConnection implements Closeable, ShellTransport {
    private static final int A_CNXN = 0x4e584e43;
    private static final int A_OPEN = 0x4e45504f;
    private static final int A_OKAY = 0x59414b4f;
    private static final int A_CLSE = 0x45534c43;
    private static final int A_WRTE = 0x45545257;
    private static final int A_AUTH = 0x48545541;
    private static final int A_STLS = 0x534c5453;
    private static final int A_VERSION = 0x01000001;
    private static final int A_STLS_VERSION = 0x01000000;
    private static final int OUR_MAX_PAYLOAD = 256 * 1024;
    private static final int MAX_OUTPUT = 1 << 20;

    public static final class NotPairedException extends IOException {
        NotPairedException(Throwable cause) { super("adb_key_not_paired", cause); }
    }

    @FunctionalInterface
    public interface WriteGuard {
        void checkBeforeWrite() throws IOException;
    }

    public interface GuardedOutput {
        void writeGuarded(byte[] b, int off, int len, WriteGuard beforeWrite) throws IOException;
    }

    public static final class WriteCancelledException extends InterruptedIOException {
        public WriteCancelledException(String message) {
            super(message);
        }

        public WriteCancelledException(String message, Throwable cause) {
            super(message);
            initCause(cause);
        }
    }

    private final SSLSocket socket;
    private final DataInputStream in;
    private final OutputStream out;
    private final int maxPayload;
    private int nextLocalId = 1;
    private Streams streams;

    private AdbConnection(SSLSocket socket, int maxPayload) throws IOException {
        this.socket = socket;
        this.in = new DataInputStream(socket.getInputStream());
        this.out = socket.getOutputStream();
        this.maxPayload = maxPayload;
    }

    public static AdbConnection connect(String host, int port, AdbKey key) throws IOException {
        Socket plain = new Socket();
        try {
            plain.connect(new InetSocketAddress(host, port), 10_000);
            plain.setSoTimeout(30_000);
            DataInputStream pin = new DataInputStream(plain.getInputStream());
            OutputStream pout = plain.getOutputStream();
            send(pout, A_CNXN, A_VERSION, OUR_MAX_PAYLOAD,
                    "host::features=shell_v2,cmd\0".getBytes(StandardCharsets.US_ASCII));
            Packet first = Packet.read(pin, OUR_MAX_PAYLOAD);
            if (first.command == A_AUTH) throw new IOException("adb_tls_not_offered");
            if (first.command != A_STLS) throw new IOException("adb_unexpected_handshake");
            send(pout, A_STLS, A_STLS_VERSION, 0, new byte[0]);
            SSLSocket tls;
            try {
                tls = key.tlsSocket(plain, host, port);
                tls.startHandshake();
            } catch (SSLException e) {
                throw new NotPairedException(e);
            } catch (GeneralSecurityException e) {
                throw new IOException("adb_tls_unavailable", e);
            }
            DataInputStream tin = new DataInputStream(tls.getInputStream());
            Packet cnxn;
            try {
                cnxn = Packet.read(tin, OUR_MAX_PAYLOAD);
            } catch (SSLException e) {
                throw new NotPairedException(e);
            }
            if (cnxn.command != A_CNXN) throw new IOException("adb_unexpected_handshake");
            return new AdbConnection(tls, Math.min(cnxn.arg1, OUR_MAX_PAYLOAD));
        } catch (IOException | RuntimeException e) {
            try { plain.close(); } catch (IOException ignored) {}
            throw e;
        }
    }

    @Override
    public synchronized String exec(String command) throws IOException {
        if (streams != null) throw new IOException("adb_stream_mode");
        int local = open("exec:" + command);
        Stream s = awaitOpen(local);
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        while (true) {
            Packet p = Packet.read(in, maxPayload);
            if (p.arg1 != local) continue;
            if (p.command == A_WRTE) {
                if (output.size() + p.data.length > MAX_OUTPUT) {
                    send(out, A_CLSE, local, s.remote, new byte[0]);
                    throw new IOException("adb_output_too_large");
                }
                output.write(p.data, 0, p.data.length);
                send(out, A_OKAY, local, s.remote, new byte[0]);
            } else if (p.command == A_CLSE) {
                return output.toString(StandardCharsets.UTF_8.name());
            }
        }
    }

    @Override
    public synchronized void execIn(String command, InputStream stdin) throws IOException {
        if (streams != null) throw new IOException("adb_stream_mode");
        int local = open("exec:" + command);
        Stream s = awaitOpen(local);
        byte[] chunk = new byte[maxPayload];
        int n;
        while ((n = stdin.read(chunk)) > 0) {
            byte[] data = n == chunk.length ? chunk.clone() : Arrays.copyOf(chunk, n);
            send(out, A_WRTE, local, s.remote, data);
            Arrays.fill(data, (byte) 0);
            while (true) {
                Packet p = Packet.read(in, maxPayload);
                if (p.arg1 != local) continue;
                if (p.command == A_OKAY) break;
                if (p.command == A_WRTE) { send(out, A_OKAY, local, s.remote, new byte[0]); continue; }
                if (p.command == A_CLSE) throw new IOException("adb_stream_closed_early");
            }
        }
        Arrays.fill(chunk, (byte) 0);
        while (true) {
            Packet p = Packet.read(in, maxPayload);
            if (p.arg1 != local) continue;
            if (p.command == A_WRTE) { send(out, A_OKAY, local, s.remote, new byte[0]); continue; }
            if (p.command == A_CLSE) return;
        }
    }

    private int open(String service) throws IOException {
        int local = nextLocalId++;
        send(out, A_OPEN, local, 0, (service + "\0").getBytes(StandardCharsets.UTF_8));
        return local;
    }

    private Stream awaitOpen(int local) throws IOException {
        while (true) {
            Packet p = Packet.read(in, maxPayload);
            if (p.arg1 != local) continue;
            if (p.command == A_OKAY) return new Stream(p.arg0);
            if (p.command == A_CLSE) throw new IOException("adb_open_refused");
        }
    }

    @Override
    public void close() {
        try { socket.close(); } catch (IOException ignored) {}
        Streams s = streams;
        if (s != null) s.closeAll();
    }

    public boolean isAlive() {
        Streams s = streams;
        return !socket.isClosed() && (s == null || !s.dead);
    }

    public synchronized Service openService(String service) throws IOException {
        if (streams == null) {
            socket.setSoTimeout(0);
            streams = new Streams();
            streams.start();
        }
        return streams.open(service);
    }

    public final class Service implements Closeable {
        private final Pipe pipe;

        private Service(Pipe pipe) {
            this.pipe = pipe;
        }

        public InputStream input() {
            return pipe.input;
        }

        public OutputStream output() {
            return pipe.output;
        }

        public void write(byte[] data, WriteGuard beforeWrite) throws IOException {
            pipe.write(data, 0, data.length, beforeWrite);
        }

        public void write(byte[] data, int off, int len, WriteGuard beforeWrite) throws IOException {
            pipe.write(data, off, len, beforeWrite);
        }

        public void setReadTimeoutMs(long timeoutMs) {
            pipe.readTimeoutMs = Math.max(0L, timeoutMs);
        }

        public boolean isAlive() {
            return !pipe.ended && AdbConnection.this.isAlive();
        }

        public void setOnClose(Runnable listener) {
            pipe.setOnClose(listener);
        }

        @Override
        public void close() {
            pipe.close();
        }
    }

    private static final byte[] EMPTY = new byte[0];
    private static final long STREAM_OPEN_MS = 10_000;
    private static final long STREAM_WRITE_MS = 30_000;
    private static final long STREAM_DELIVER_MS = 30_000;

    private final class Streams {
        private final Map<Integer, Pipe> open = new ConcurrentHashMap<>();
        private final ReentrantLock writeLock = new ReentrantLock();
        private volatile boolean dead;

        void start() {
            Thread t = new Thread(this::readLoop, "lusor-adb-streams");
            t.setDaemon(true);
            t.start();
        }

        Service open(String service) throws IOException {
            if (dead) throw new IOException("adb_connection_closed");
            int local = nextLocalId++;
            Pipe pipe = new Pipe(local);
            open.put(local, pipe);
            boolean sent = false;
            try {
                writeLock.lockInterruptibly();
                try {
                    if (dead) throw new IOException("adb_connection_closed");
                    send(out, A_OPEN, local, 0, (service + "\0").getBytes(StandardCharsets.UTF_8));
                    sent = true;
                } finally {
                    writeLock.unlock();
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                open.remove(local);
                throw new InterruptedIOException("adb open interrupted");
            } catch (IOException | RuntimeException e) {
                if (!sent) open.remove(local);
                throw e;
            }
            String refused = pipe.awaitOpen();
            if (refused != null) {
                open.remove(local);
                throw new IOException(refused);
            }
            return new Service(pipe);
        }

        private void readLoop() {
            try {
                while (true) {
                    Packet p = Packet.read(in, maxPayload);
                    Pipe pipe = open.get(p.arg1);
                    if (pipe == null) continue;
                    switch (p.command) {
                        case A_OKAY:
                            pipe.acknowledge(p.arg0);
                            break;
                        case A_WRTE:
                            if (pipe.deliver(p.data)) {
                                writePacket(A_OKAY, pipe.local, pipe.remote);
                            } else {
                                open.remove(pipe.local);
                                writePacket(A_CLSE, pipe.local, pipe.remote);
                            }
                            break;
                        case A_CLSE:
                            open.remove(pipe.local);
                            pipe.finish();
                            break;
                        default:
                            break;
                    }
                }
            } catch (IOException ignored) {
            } finally {
                dead = true;
                for (Pipe pipe : open.values()) pipe.ended(null);
                open.clear();
            }
        }

        void writePacket(int command, int local, int remote) {
            try {
                writeLock.lock();
                try {
                    send(out, command, local, remote, EMPTY);
                } finally {
                    writeLock.unlock();
                }
            } catch (IOException e) {
                closeAll();
            }
        }

        void closeAll() {
            dead = true;
            for (Pipe pipe : open.values()) pipe.ended(null);
            open.clear();
        }
    }

    private final class Pipe {
        final int local;
        final InputStream input = new PipeInput();
        final OutputStream output = new PipeOutput();
        private final ArrayBlockingQueue<byte[]> inbound = new ArrayBlockingQueue<>(8);
        private final byte[] eof = new byte[0];
        private final Object openLock = new Object();
        private final Object ackLock = new Object();
        private volatile int remote;
        private volatile boolean opened;
        private volatile boolean ended;
        private volatile boolean ackPending;
        private volatile String refused;
        private volatile long readTimeoutMs;
        private volatile Runnable onCloseListener;
        private final AtomicBoolean closeNotified = new AtomicBoolean(false);

        Pipe(int local) {
            this.local = local;
        }

        void setOnClose(Runnable listener) {
            this.onCloseListener = listener;
            if (ended && listener != null && closeNotified.compareAndSet(false, true)) {
                try {
                    listener.run();
                } catch (Throwable ignored) {
                }
            }
        }

        private void notifyClosed() {
            Runnable listener = onCloseListener;
            if (listener != null && closeNotified.compareAndSet(false, true)) {
                try {
                    listener.run();
                } catch (Throwable ignored) {
                }
            }
        }

        String awaitOpen() {
            long deadline = System.currentTimeMillis() + STREAM_OPEN_MS;
            synchronized (openLock) {
                while (!opened && refused == null) {
                    long left = deadline - System.currentTimeMillis();
                    if (left <= 0) return "adb_open_timeout";
                    try {
                        openLock.wait(left);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return "adb_open_interrupted";
                    }
                }
            }
            return refused;
        }

        void acknowledge(int remoteId) {
            synchronized (openLock) {
                if (!opened) {
                    remote = remoteId;
                    opened = true;
                    openLock.notifyAll();
                    return;
                }
            }
            synchronized (ackLock) {
                ackPending = false;
                ackLock.notifyAll();
            }
        }

        boolean deliver(byte[] data) {
            if (ended) return false;
            byte[] chunk = Arrays.copyOf(data, data.length);
            try {
                if (!inbound.offer(chunk, STREAM_DELIVER_MS, TimeUnit.MILLISECONDS)) {
                    ended("adb_stream_stalled");
                    return false;
                }
                return true;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                ended("adb_stream_interrupted");
                return false;
            }
        }

        void finish() {
            try {
                if (!ended && inbound.offer(eof, STREAM_DELIVER_MS, TimeUnit.MILLISECONDS)) ended = true;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            ended(null);
        }

        void ended(String why) {
            synchronized (openLock) {
                if (!opened && refused == null) refused = why != null ? why : "adb_open_refused";
                openLock.notifyAll();
            }
            synchronized (ackLock) {
                ackPending = false;
                ackLock.notifyAll();
            }
            if (!ended) {
                ended = true;
                inbound.clear();
                inbound.offer(eof);
            }
            notifyClosed();
        }

        void close() {
            if (!ended) {
                Streams s = streams;
                if (s != null && !s.dead) {
                    s.open.remove(local);
                    s.writePacket(A_CLSE, local, remote);
                }
            }
            ended("adb_stream_closed");
        }

        private final class PipeInput extends InputStream {
            private byte[] pending;
            private int pendingOff;

            @Override
            public int read() throws IOException {
                byte[] one = new byte[1];
                int n = read(one, 0, 1);
                return n < 0 ? -1 : (one[0] & 0xff);
            }

            @Override
            public int read(byte[] b, int off, int len) throws IOException {
                if (len == 0) return 0;
                if (pending == null) {
                    byte[] chunk;
                    try {
                        long timeout = readTimeoutMs;
                        if (timeout > 0) {
                            chunk = inbound.poll(timeout, TimeUnit.MILLISECONDS);
                            if (chunk == null) {
                                throw new SocketTimeoutException("adb stream read timed out");
                            }
                        } else {
                            chunk = inbound.take();
                        }
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new InterruptedIOException("adb stream interrupted");
                    }
                    if (chunk == eof) return -1;
                    pending = chunk;
                    pendingOff = 0;
                }
                int n = Math.min(len, pending.length - pendingOff);
                System.arraycopy(pending, pendingOff, b, off, n);
                pendingOff += n;
                if (pendingOff >= pending.length) pending = null;
                return n;
            }
        }

        void write(byte[] b, int off, int len, WriteGuard beforeWrite) throws IOException {
            if (b == null) throw new NullPointerException();
            if (off < 0 || len < 0 || off > b.length - len) {
                throw new IndexOutOfBoundsException();
            }
            if (len == 0) {
                checkBeforeFirstWrite(beforeWrite);
                return;
            }
            int at = off;
            int left = len;
            boolean wroteAnyBytes = false;
            while (left > 0) {
                if (!wroteAnyBytes) {
                    checkBeforeFirstWrite(beforeWrite);
                }
                Streams s = streams;
                if (ended || s == null || s.dead) throw new IOException("adb_stream_closed");
                // INVARIANT: Acquire writeLock interruptibly and recheck admission and
                // interruption under writeLock before preparing or writing any packet bytes.
                try {
                    s.writeLock.lockInterruptibly();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    if (!wroteAnyBytes) {
                        if (beforeWrite != null) {
                            beforeWrite.checkBeforeWrite();
                        }
                        throw new WriteCancelledException("adb stream write interrupted", e);
                    }
                    throw new InterruptedIOException("adb stream write interrupted");
                }
                boolean sent = false;
                boolean ackArmed = false;
                try {
                    if (!wroteAnyBytes) {
                        checkBeforeFirstWrite(beforeWrite);
                    } else if (Thread.currentThread().isInterrupted()) {
                        throw new InterruptedIOException("adb stream write interrupted");
                    }
                    if (ended || s.dead) throw new IOException("adb_stream_closed");
                    int n = Math.min(left, maxPayload);
                    byte[] chunk = Arrays.copyOfRange(b, at, at + n);
                    synchronized (ackLock) {
                        if (ended) throw new IOException("adb_stream_closed");
                        ackPending = true;
                        ackArmed = true;
                    }
                    wroteAnyBytes = true;
                    send(out, A_WRTE, local, remote, chunk);
                    sent = true;
                    at += n;
                    left -= n;
                } finally {
                    if (ackArmed && !sent) {
                        synchronized (ackLock) {
                            ackPending = false;
                            ackLock.notifyAll();
                        }
                    }
                    s.writeLock.unlock();
                }
                awaitAck();
            }
        }

        private void awaitAck() throws IOException {
            long deadline = System.currentTimeMillis() + STREAM_WRITE_MS;
            synchronized (ackLock) {
                while (ackPending && !ended) {
                    long left = deadline - System.currentTimeMillis();
                    if (left <= 0) throw new IOException("adb_stream_write_timeout");
                    try {
                        ackLock.wait(left);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new InterruptedIOException("adb stream write interrupted");
                    }
                }
            }
            if (ended) throw new IOException("adb_stream_closed");
        }

        private final class PipeOutput extends OutputStream implements GuardedOutput {
            @Override
            public void write(int b) throws IOException {
                write(new byte[] {(byte) b}, 0, 1);
            }

            @Override
            public void write(byte[] b, int off, int len) throws IOException {
                Pipe.this.write(b, off, len, null);
            }

            @Override
            public void writeGuarded(byte[] b, int off, int len, WriteGuard beforeWrite)
                    throws IOException {
                Pipe.this.write(b, off, len, beforeWrite);
            }
        }
    }

    private static void checkBeforeFirstWrite(WriteGuard beforeWrite) throws IOException {
        if (beforeWrite != null) {
            beforeWrite.checkBeforeWrite();
        }
        if (Thread.currentThread().isInterrupted()) {
            throw new WriteCancelledException("adb stream write interrupted");
        }
    }

    private static final class Stream {
        final int remote;
        Stream(int remote) { this.remote = remote; }
    }

    private static void send(OutputStream out, int command, int arg0, int arg1, byte[] data) throws IOException {
        byte[] h = new byte[24];
        long sum = 0;
        for (byte b : data) sum += b & 0xff;
        putLe(h, 0, command);
        putLe(h, 4, arg0);
        putLe(h, 8, arg1);
        putLe(h, 12, data.length);
        putLe(h, 16, (int) sum);
        putLe(h, 20, ~command);
        out.write(h);
        out.write(data);
        out.flush();
    }

    private static void putLe(byte[] b, int off, int v) {
        b[off] = (byte) v;
        b[off + 1] = (byte) (v >>> 8);
        b[off + 2] = (byte) (v >>> 16);
        b[off + 3] = (byte) (v >>> 24);
    }

    private static final class Packet {
        final int command, arg0, arg1;
        final byte[] data;

        Packet(int command, int arg0, int arg1, byte[] data) {
            this.command = command;
            this.arg0 = arg0;
            this.arg1 = arg1;
            this.data = data;
        }

        static Packet read(DataInputStream in, int maxPayload) throws IOException {
            byte[] h = new byte[24];
            in.readFully(h);
            int command = le(h, 0);
            int arg0 = le(h, 4);
            int arg1 = le(h, 8);
            int len = le(h, 12);
            int magic = le(h, 20);
            if (magic != ~command) throw new IOException("adb_bad_magic");
            if (len < 0 || len > Math.max(maxPayload, OUR_MAX_PAYLOAD)) throw new IOException("adb_bad_length");
            byte[] data = new byte[len];
            in.readFully(data);
            return new Packet(command, arg0, arg1, data);
        }

        private static int le(byte[] b, int off) {
            return (b[off] & 0xff)
                    | ((b[off + 1] & 0xff) << 8)
                    | ((b[off + 2] & 0xff) << 16)
                    | ((b[off + 3] & 0xff) << 24);
        }
    }
}
