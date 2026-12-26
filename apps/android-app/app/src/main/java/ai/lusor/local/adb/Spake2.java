package ai.lusor.local.adb;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

final class Spake2 {
    static final byte[] CLIENT_NAME = "adb pair client\0".getBytes(StandardCharsets.US_ASCII);
    static final byte[] SERVER_NAME = "adb pair server\0".getBytes(StandardCharsets.US_ASCII);

    private static final BigInteger P = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19));
    private static final BigInteger L = BigInteger.ONE.shiftLeft(252)
            .add(new BigInteger("27742317777372353535851937790883648493"));
    private static final BigInteger D = BigInteger.valueOf(-121665)
            .multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P);
    private static final BigInteger D2 = D.shiftLeft(1).mod(P);
    private static final BigInteger SQRT_M1 = BigInteger.valueOf(2).modPow(P.subtract(BigInteger.ONE).shiftRight(2), P);

    private static final Point BASE = Point.decode(hex("5866666666666666666666666666666666666666666666666666666666666666"));
    private static final Point M = Point.decode(sha256("edwards25519 point generation seed (M)"));
    private static final Point N = Point.decode(sha256("edwards25519 point generation seed (N)"));

    enum Role { ALICE, BOB }

    private final Role role;
    private final byte[] myName;
    private final byte[] theirName;
    private final BigInteger privateKey;
    private final byte[] passwordHash;
    private final BigInteger passwordScalar;
    private final byte[] myMsg;

    Spake2(Role role, byte[] myName, byte[] theirName, byte[] password, byte[] random64) {
        if (random64.length != 64) throw new IllegalArgumentException("random64");
        this.role = role;
        this.myName = myName.clone();
        this.theirName = theirName.clone();
        this.privateKey = le(random64).mod(L).shiftLeft(3);
        this.passwordHash = sha512(password);
        BigInteger s = le(passwordHash).mod(L);
        BigInteger order = L;
        for (int bit = 0; bit < 3; bit++) {
            if (s.testBit(bit)) s = s.add(order);
            order = order.shiftLeft(1);
        }
        this.passwordScalar = s;
        Point mask = (role == Role.ALICE ? M : N).mul(passwordScalar);
        this.myMsg = BASE.mul(privateKey).add(mask).encode();
    }

    byte[] message() {
        return myMsg.clone();
    }

    byte[] finish(byte[] theirMsg) {
        if (theirMsg.length != 32) throw new IllegalArgumentException("spake2 message is not 32 bytes");
        Point masked = Point.decode(theirMsg);
        Point peerMask = (role == Role.ALICE ? N : M).mul(passwordScalar);
        byte[] shared = masked.add(peerMask.negate()).mul(privateKey).encode();
        boolean alice = role == Role.ALICE;
        MessageDigest sha = digest("SHA-512");
        absorb(sha, alice ? myName : theirName);
        absorb(sha, alice ? theirName : myName);
        absorb(sha, alice ? myMsg : theirMsg);
        absorb(sha, alice ? theirMsg : myMsg);
        absorb(sha, shared);
        absorb(sha, passwordHash);
        return sha.digest();
    }

    private static void absorb(MessageDigest sha, byte[] data) {
        long n = data.length;
        for (int i = 0; i < 8; i++) sha.update((byte) (n >>> (8 * i)));
        sha.update(data);
    }

    private static final class Point {
        final BigInteger x, y, z, t;

        Point(BigInteger x, BigInteger y, BigInteger z, BigInteger t) {
            this.x = x; this.y = y; this.z = z; this.t = t;
        }

        static Point identity() {
            return new Point(BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO);
        }

        static Point decode(byte[] s) {
            if (s.length != 32) throw new IllegalArgumentException("point encoding is not 32 bytes");
            byte[] c = s.clone();
            boolean sign = (c[31] & 0x80) != 0;
            c[31] &= 0x7f;
            BigInteger y = le(c);
            if (y.compareTo(P) >= 0) throw new IllegalArgumentException("not a curve point");
            BigInteger y2 = y.multiply(y).mod(P);
            BigInteger u = y2.subtract(BigInteger.ONE).mod(P);
            BigInteger v = D.multiply(y2).add(BigInteger.ONE).mod(P);
            BigInteger x2 = u.multiply(v.modInverse(P)).mod(P);
            BigInteger x = x2.modPow(P.add(BigInteger.valueOf(3)).shiftRight(3), P);
            if (!x.multiply(x).mod(P).equals(x2)) x = x.multiply(SQRT_M1).mod(P);
            if (!x.multiply(x).mod(P).equals(x2)) throw new IllegalArgumentException("not a curve point");
            if (x.signum() == 0 && sign) throw new IllegalArgumentException("not a curve point");
            if (x.testBit(0) != sign) x = P.subtract(x);
            return new Point(x, y, BigInteger.ONE, x.multiply(y).mod(P));
        }

        byte[] encode() {
            BigInteger zi = z.modInverse(P);
            BigInteger ax = x.multiply(zi).mod(P);
            BigInteger ay = y.multiply(zi).mod(P);
            byte[] out = toLe32(ay);
            if (ax.testBit(0)) out[31] |= (byte) 0x80;
            return out;
        }

        Point add(Point q) {
            BigInteger a = y.subtract(x).multiply(q.y.subtract(q.x)).mod(P);
            BigInteger b = y.add(x).multiply(q.y.add(q.x)).mod(P);
            BigInteger c = t.multiply(D2).multiply(q.t).mod(P);
            BigInteger d = z.shiftLeft(1).multiply(q.z).mod(P);
            BigInteger e = b.subtract(a), f = d.subtract(c), g = d.add(c), h = b.add(a);
            return new Point(e.multiply(f).mod(P), g.multiply(h).mod(P),
                    f.multiply(g).mod(P), e.multiply(h).mod(P));
        }

        Point negate() {
            return new Point(P.subtract(x).mod(P), y, z, P.subtract(t).mod(P));
        }

        Point mul(BigInteger k) {
            Point acc = identity();
            for (int i = k.bitLength() - 1; i >= 0; i--) {
                acc = acc.add(acc);
                if (k.testBit(i)) acc = acc.add(this);
            }
            return acc;
        }
    }

    private static BigInteger le(byte[] bytes) {
        byte[] be = new byte[bytes.length];
        for (int i = 0; i < bytes.length; i++) be[i] = bytes[bytes.length - 1 - i];
        return new BigInteger(1, be);
    }

    private static byte[] toLe32(BigInteger v) {
        byte[] be = v.toByteArray();
        byte[] out = new byte[32];
        for (int i = 0; i < 32 && i < be.length; i++) out[i] = be[be.length - 1 - i];
        return out;
    }

    private static byte[] sha256(String seed) {
        return digest("SHA-256").digest(seed.getBytes(StandardCharsets.US_ASCII));
    }

    private static byte[] sha512(byte[] data) {
        return digest("SHA-512").digest(data);
    }

    private static MessageDigest digest(String name) {
        try {
            return MessageDigest.getInstance(name);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static byte[] hex(String s) {
        byte[] out = new byte[s.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
        return out;
    }
}
