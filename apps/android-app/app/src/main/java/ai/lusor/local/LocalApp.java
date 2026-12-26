package ai.lusor.local;

import android.app.Application;

import ai.lusor.local.engine.EngineController;
import ai.lusor.local.notify.NotificationStore;
import ai.lusor.local.server.LocalControlServer;

public final class LocalApp extends Application {

    private static volatile LocalApp instance;

    private LocalStore store;
    private NotificationStore notifications;
    private EngineController engine;
    private LocalControlServer server;

    @Override
    public void onCreate() {
        super.onCreate();
        this.store = new LocalStore(this);
        this.notifications = new NotificationStore(this);
        this.engine = new EngineController(this, store, notifications);
        this.server = new LocalControlServer(this, store, engine, notifications);
        instance = this;
    }

    public static LocalApp get() {
        LocalApp app = instance;
        if (app == null) {
            throw new IllegalStateException("LocalApp is not initialized");
        }
        return app;
    }

    public LocalStore store() {
        return store;
    }

    public NotificationStore notifications() {
        return notifications;
    }

    public EngineController engine() {
        return engine;
    }

    public LocalControlServer server() {
        return server;
    }
}
