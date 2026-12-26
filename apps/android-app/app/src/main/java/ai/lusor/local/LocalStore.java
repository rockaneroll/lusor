package ai.lusor.local;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Local-only app-private storage. Sensitive values (ADB RSA keypair, LAN Bearer
 * token) are stored in Android Keystore AES-256-GCM encrypted atomic files with
 * the document name bound as AAD. Non-sensitive server settings use private
 * SharedPreferences.
 */
public final class LocalStore {

    public static final int DEFAULT_PORT = 8080;
    public static final int MIN_PORT = 1024;
    public static final int MAX_PORT = 65535;

    private static final String KEY_ALIAS = "lusor_local_keystore_v1";
    private static final int IV_BYTES = 12;
    private static final String PREFS = "lusor_local_prefs";
    private static final String DOC_AUTH = "server_auth";
    private static final String DOC_ADB_STATE = "adb_state";
    private static final String PREF_LAN_ENABLED = "lan_enabled";
    private static final String PREF_PORT = "server_port";
    private static final String PREF_SERVER_REQUESTED = "server_requested";

    private final File secureDir;
    private final SharedPreferences prefs;

    public LocalStore(Context context) {
        Context app = context.getApplicationContext();
        this.secureDir = new File(app.getFilesDir(), "secure");
        this.prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public boolean isLanEnabled() {
        return prefs.getBoolean(PREF_LAN_ENABLED, false);
    }

    public void setLanEnabled(boolean enabled) {
        prefs.edit().putBoolean(PREF_LAN_ENABLED, enabled).apply();
    }

    public int getPort() {
        int p = prefs.getInt(PREF_PORT, DEFAULT_PORT);
        return (p >= MIN_PORT && p <= MAX_PORT) ? p : DEFAULT_PORT;
    }

    public void setPort(int port) {
        if (port < MIN_PORT || port > MAX_PORT) {
            throw new IllegalArgumentException("port must be in " + MIN_PORT + "-" + MAX_PORT);
        }
        prefs.edit().putInt(PREF_PORT, port).apply();
    }

    public boolean isServerRequested() {
        return prefs.getBoolean(PREF_SERVER_REQUESTED, false);
    }

    public void setServerRequested(boolean requested) {
        prefs.edit().putBoolean(PREF_SERVER_REQUESTED, requested).apply();
    }

    public synchronized String getOrCreateBearerToken() throws IOException {
        try {
            JSONObject doc = readSecure(DOC_AUTH);
            if (doc != null) {
                String token = doc.optString("token", "");
                if (isValidToken(token)) {
                    return token;
                }
            }
        } catch (IOException ignored) {
        }
        return rotateBearerToken();
    }

    public synchronized String rotateBearerToken() throws IOException {
        String token = generateHexToken(32);
        try {
            writeSecure(DOC_AUTH, new JSONObject().put("token", token));
        } catch (JSONException e) {
            throw new IOException("token_encode_failed", e);
        }
        return token;
    }

    public synchronized String getPairedGuid() {
        try {
            JSONObject doc = readSecure(DOC_ADB_STATE);
            if (doc == null) return null;
            String guid = doc.optString("guid", "");
            return guid.isEmpty() ? null : guid;
        } catch (IOException e) {
            return null;
        }
    }

    public synchronized void savePairedGuid(String guid) throws IOException {
        try {
            JSONObject doc = new JSONObject();
            doc.put("guid", guid == null ? "" : guid);
            doc.put("paired", guid != null && !guid.isEmpty());
            writeSecure(DOC_ADB_STATE, doc);
        } catch (JSONException e) {
            throw new IOException("adb_state_encode_failed", e);
        }
    }

    public synchronized JSONObject readSecure(String name) throws IOException {
        validateDocName(name);
        AtomicFile file = new AtomicFile(new File(secureDir, name));
        byte[] blob;
        try {
            blob = file.readFully();
        } catch (FileNotFoundException e) {
            return null;
        }
        if (blob.length <= IV_BYTES) throw new IOException("secure_state_invalid");
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, keystoreKey(),
                    new GCMParameterSpec(128, Arrays.copyOfRange(blob, 0, IV_BYTES)));
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            byte[] plain = cipher.doFinal(blob, IV_BYTES, blob.length - IV_BYTES);
            try {
                return new JSONObject(new String(plain, StandardCharsets.UTF_8));
            } finally {
                Arrays.fill(plain, (byte) 0);
            }
        } catch (GeneralSecurityException | JSONException e) {
            throw new IOException("secure_state_invalid", e);
        }
    }

    public synchronized void writeSecure(String name, JSONObject value) throws IOException {
        validateDocName(name);
        if (!secureDir.isDirectory() && !secureDir.mkdirs()) {
            throw new IOException("secure_storage_unavailable");
        }
        byte[] plain = value.toString().getBytes(StandardCharsets.UTF_8);
        byte[] blob;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, keystoreKey());
            cipher.updateAAD(name.getBytes(StandardCharsets.UTF_8));
            byte[] sealed = cipher.doFinal(plain);
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length != IV_BYTES) {
                throw new IOException("secure_storage_unavailable");
            }
            blob = new byte[IV_BYTES + sealed.length];
            System.arraycopy(iv, 0, blob, 0, IV_BYTES);
            System.arraycopy(sealed, 0, blob, IV_BYTES, sealed.length);
        } catch (GeneralSecurityException e) {
            throw new IOException("secure_storage_unavailable", e);
        } finally {
            Arrays.fill(plain, (byte) 0);
        }
        AtomicFile file = new AtomicFile(new File(secureDir, name));
        FileOutputStream out = file.startWrite();
        try {
            out.write(blob);
            file.finishWrite(out);
        } catch (IOException e) {
            file.failWrite(out);
            throw e;
        }
    }

    public static boolean constantTimeEquals(String provided, String expected) {
        if (provided == null || expected == null || expected.isEmpty()) return false;
        return MessageDigest.isEqual(
                provided.getBytes(StandardCharsets.UTF_8),
                expected.getBytes(StandardCharsets.UTF_8));
    }

    public static String maskToken(String token) {
        if (token == null || token.length() < 8) return "********";
        return "••••••••" + token.substring(token.length() - 6);
    }

    private static boolean isValidToken(String token) {
        return token != null && token.length() == 64 && token.matches("[0-9a-f]{64}");
    }

    private static String generateHexToken(int numBytes) {
        byte[] bytes = new byte[numBytes];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(numBytes * 2);
        for (byte b : bytes) {
            sb.append(String.format("%02x", b & 0xff));
        }
        Arrays.fill(bytes, (byte) 0);
        return sb.toString();
    }

    private static void validateDocName(String name) throws IOException {
        if (name == null || !name.matches("[a-z0-9_-]{1,40}")) {
            throw new IOException("invalid_doc_name");
        }
    }

    private static SecretKey keystoreKey() throws GeneralSecurityException, IOException {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        KeyStore.Entry entry = ks.getEntry(KEY_ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) {
            return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return generator.generateKey();
    }
}
