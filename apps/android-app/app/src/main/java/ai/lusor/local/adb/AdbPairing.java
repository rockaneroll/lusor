package ai.lusor.local.adb;

import android.net.ssl.SSLSockets;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.SSLSocket;

public final class AdbPairing {
    private static final String EXPORTER_LABEL = "adb-label\0";
    private static final int EXPORTER_LEN = 64;
    private static final int HEADER_LEN = 6;
    private static final int VERSION = 1;
    private static final int TYPE_SPAKE2 = 0;
    private static final int TYPE_PEER_INFO = 1;
    private static final int PEER_INFO_SIZE = 8192;
    private static final int PEER_RSA_PUB_KEY = 0;
    private static final int PEER_DEVICE_GUID = 1;
    private static final int MAX_PAYLOAD = 16384;
    private static final int TAG_LEN = 16;

    private AdbPairing() {}

    public static final class WrongCodeException extends IOException {
        WrongCodeException() { super("pairing_code_wrong"); }
    }

    public static String pair(String host, int port, String code, AdbKey key) throws IOException {
        if (code == null || !code.matches("[0-9]{6}")) throw new IOException("pairing_code_invalid");
        try (Socket plain = new Socket()) {
            plain.connect(new InetSocketAddress(host, port), 10_000);
            plain.setSoTimeout(30_000);
            try (SSLSocket tls = key.tlsSocket(plain, host, port)) {
                tls.startHandshake();
                byte[] exported = SSLSockets.exportKeyingMaterial(tls, EXPORTER_LABEL, null, EXPORTER_LEN);
                if (exported == null || exported.length != EXPORTER_LEN) {
                    throw new IOException("pairing_exporter_unavailable");
                }
                byte[] password = concat(code.getBytes(StandardCharsets.US_ASCII), exported);
                byte[] random = new byte[64];
                new SecureRandom().nextBytes(random);
                Spake2 spake2 = new Spake2(Spake2.Role.ALICE, Spake2.CLIENT_NAME, Spake2.SERVER_NAME, password, random);
                Arrays.fill(random, (byte) 0);
                Arrays.fill(password, (byte) 0);

                OutputStream out = tls.getOutputStream();
                DataInputStream in = new DataInputStream(tls.getInputStream());
                send(out, TYPE_SPAKE2, spake2.message());
                byte[] theirs = recv(in, TYPE_SPAKE2);
                byte[] keyMaterial;
                try {
                    keyMaterial = spake2.finish(theirs);
                } catch (IllegalArgumentException e) {
                    throw new IOException("pairing_spake2_invalid", e);
                }
                PairingCipher cipher = new PairingCipher(keyMaterial);
                Arrays.fill(keyMaterial, (byte) 0);

                byte[] mine = new byte[PEER_INFO_SIZE];
                byte[] line = key.adbPublicKeyLine().getBytes(StandardCharsets.US_ASCII);
                if (line.length > PEER_INFO_SIZE - 2) throw new IOException("pairing_peer_info_too_long");
                mine[0] = PEER_RSA_PUB_KEY;
                System.arraycopy(line, 0, mine, 1, line.length);
                send(out, TYPE_PEER_INFO, cipher.seal(mine));

                byte[] answer = recv(in, TYPE_PEER_INFO);
                if (answer.length != PEER_INFO_SIZE + TAG_LEN) throw new IOException("pairing_peer_info_size");
                byte[] opened = cipher.open(answer);
                if (opened == null) throw new WrongCodeException();
                if (opened[0] != PEER_DEVICE_GUID) throw new IOException("pairing_peer_info_type");
                int end = 1;
                while (end < opened.length && opened[end] != 0) end++;
                if (end == opened.length) throw new IOException("pairing_peer_info_unterminated");
                return new String(opened, 1, end - 1, StandardCharsets.UTF_8);
            }
        } catch (GeneralSecurityException e) {
            throw new IOException("pairing_crypto_unavailable", e);
        }
    }

    private static void send(OutputStream out, int type, byte[] payload) throws IOException {
        byte[] frame = new byte[HEADER_LEN + payload.length];
        frame[0] = VERSION;
        frame[1] = (byte) type;
        int n = payload.length;
        frame[2] = (byte) (n >>> 24);
        frame[3] = (byte) (n >>> 16);
        frame[4] = (byte) (n >>> 8);
        frame[5] = (byte) n;
        System.arraycopy(payload, 0, frame, HEADER_LEN, n);
        out.write(frame);
        out.flush();
    }

    private static byte[] recv(DataInputStream in, int expected) throws IOException {
        byte[] header = new byte[HEADER_LEN];
        in.readFully(header);
        if (header[0] != VERSION) throw new IOException("pairing_frame_version");
        if (header[1] != expected) throw new IOException("pairing_frame_type");
        long n = ((header[2] & 0xffL) << 24)
                | ((header[3] & 0xffL) << 16)
                | ((header[4] & 0xffL) << 8)
                | (header[5] & 0xffL);
        if (n > MAX_PAYLOAD) throw new IOException("pairing_frame_length");
        byte[] payload = new byte[(int) n];
        in.readFully(payload);
        return payload;
    }

    private static byte[] concat(byte[] a, byte[] b) {
        byte[] out = Arrays.copyOf(a, a.length + b.length);
        System.arraycopy(b, 0, out, a.length, b.length);
        return out;
    }

    static final class PairingCipher {
        private final SecretKeySpec key;
        private long encryptCounter;
        private long decryptCounter;

        PairingCipher(byte[] keyMaterial) throws GeneralSecurityException {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(new byte[32], "HmacSHA256"));
            byte[] prk = mac.doFinal(keyMaterial);
            mac.init(new SecretKeySpec(prk, "HmacSHA256"));
            mac.update("adb pairing_auth aes-128-gcm key".getBytes(StandardCharsets.US_ASCII));
            mac.update((byte) 1);
            this.key = new SecretKeySpec(Arrays.copyOf(mac.doFinal(), 16), "AES");
            Arrays.fill(prk, (byte) 0);
        }

        byte[] seal(byte[] plain) throws GeneralSecurityException {
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, nonce(encryptCounter)));
            byte[] out = c.doFinal(plain);
            encryptCounter++;
            return out;
        }

        byte[] open(byte[] sealed) {
            try {
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, nonce(decryptCounter)));
                byte[] out = c.doFinal(sealed);
                decryptCounter++;
                return out;
            } catch (GeneralSecurityException e) {
                return null;
            }
        }

        private static byte[] nonce(long counter) {
            byte[] n = new byte[12];
            for (int i = 0; i < 8; i++) n[i] = (byte) (counter >>> (8 * i));
            return n;
        }
    }
}
