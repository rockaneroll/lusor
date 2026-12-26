package ai.lusor.local.adb;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import java.io.IOException;
import java.security.SecureRandom;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Guarded by {@code android.permission.DUMP} in the manifest so only the shell
 * uid (adbd) or system can deliver a matching nonce broadcast.
 */
public final class ShellProofReceiver extends BroadcastReceiver {
    private static final ConcurrentHashMap<String, CountDownLatch> WAITING = new ConcurrentHashMap<>();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String nonce = intent.getStringExtra("nonce");
        if (nonce == null) return;
        CountDownLatch latch = WAITING.get(nonce);
        if (latch != null) latch.countDown();
    }

    public static void verify(Context context, ShellTransport transport) throws IOException {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        StringBuilder nonce = new StringBuilder(32);
        for (byte x : bytes) nonce.append(String.format("%02x", x & 0xff));
        String token = nonce.toString();
        CountDownLatch latch = new CountDownLatch(1);
        WAITING.put(token, latch);
        try {
            transport.exec("am broadcast -n " + context.getPackageName() + "/" + ShellProofReceiver.class.getName()
                    + " --es nonce " + token + " >/dev/null 2>&1");
            if (!latch.await(10, TimeUnit.SECONDS)) {
                throw new IOException("adb_endpoint_unproven");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("interrupted", e);
        } finally {
            WAITING.remove(token);
        }
    }
}
