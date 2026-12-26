package ai.lusor.local.server;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import ai.lusor.local.LocalApp;
import ai.lusor.local.LocalStore;

/**
 * Shell-only configuration receiver guarded by {@code android.permission.DUMP}
 * in the manifest so only ADB shell or system can invoke it. Never prints or
 * returns secrets.
 */
public final class LocalConfigureReceiver extends BroadcastReceiver {

    public static final String ACTION_CONFIGURE = "ai.lusor.local.ACTION_CONFIGURE";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !ACTION_CONFIGURE.equals(intent.getAction())) return;
        LocalStore store = LocalApp.get().store();
        LocalControlServer server = LocalApp.get().server();

        boolean needRestart = false;
        if (intent.hasExtra("port")) {
            int port = intent.getIntExtra("port", LocalStore.DEFAULT_PORT);
            if (port >= LocalStore.MIN_PORT && port <= LocalStore.MAX_PORT) {
                store.setPort(port);
                needRestart = true;
            }
        }
        if (intent.hasExtra("lan")) {
            store.setLanEnabled(intent.getBooleanExtra("lan", false));
            needRestart = true;
        }
        if (intent.getBooleanExtra("rotate_token", false)) {
            try {
                server.rotateBearerToken();
            } catch (Exception ignored) {
            }
        }
        if (intent.hasExtra("overlay")) {
            boolean enabled = intent.getBooleanExtra("overlay", false);
            try {
                LocalApp.get().engine().setOverlay(enabled);
            } catch (Exception ignored) {
            }
        }
        if (intent.hasExtra("server")) {
            boolean wantRunning = intent.getBooleanExtra("server", true);
            if (wantRunning) {
                if (needRestart && server.isRunningOrStarting()) {
                    ControlService.restartServer(context);
                } else {
                    ControlService.startServer(context);
                }
            } else {
                ControlService.stopServer(context);
            }
            return;
        }
        if (needRestart && server.isRunningOrStarting()) {
            ControlService.restartServer(context);
        }
    }
}
