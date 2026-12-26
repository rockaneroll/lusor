package ai.lusor.local.adb;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.provider.Settings;

public final class WirelessDebugging {
    private static final String ADB_WIFI_ENABLED = "adb_wifi_enabled";

    private WirelessDebugging() {}

    public static boolean isDeveloperOptionsOn(Context context) {
        return Settings.Global.getInt(context.getContentResolver(),
                Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1
                || isEnabled(context);
    }

    public static boolean isEnabled(Context context) {
        return Settings.Global.getInt(context.getContentResolver(), ADB_WIFI_ENABLED, 0) == 1;
    }

    public static boolean canWriteSecureSettings(Context context) {
        return context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS)
                == PackageManager.PERMISSION_GRANTED;
    }

    public static boolean enableIfPermitted(Context context) {
        if (isEnabled(context)) return true;
        if (!canWriteSecureSettings(context)) return false;
        try {
            Settings.Global.putInt(context.getContentResolver(), ADB_WIFI_ENABLED, 1);
            return isEnabled(context);
        } catch (SecurityException e) {
            return false;
        }
    }
}
