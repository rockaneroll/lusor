package ai.lusor.local.engine;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.graphics.Bitmap;
import android.hardware.HardwareBuffer;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;

import com.lusor.agent.LocalEngineBridge;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * On-device AccessibilityService powering Mode A (zero computer or ADB setup):
 * structured UI tree capture via {@link LocalEngineBridge}, gestures, text
 * input, API 30+ screenshots, and the optional element overlay.
 */
public final class LusorAccessibilityService extends AccessibilityService {

    private static final long SCREENSHOT_TIMEOUT_MS = 5_000L;
    private static final long SCREENSHOT_CACHE_MS = 350L;
    private static final long OVERLAY_REFRESH_DEBOUNCE_MS = 250L;

    private static volatile LusorAccessibilityService activeInstance;

    private LocalEngineBridge bridge;
    private A11yGestureRunner gestures;
    private ElementOverlayController overlay;
    private ExecutorService screenshotExecutor;
    private ExecutorService overlayExecutor;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object screenshotLock = new Object();
    private final ScreenshotCache screenshotCache = new ScreenshotCache();

    private final Object overlayRefreshLock = new Object();
    private long lastOverlayRefreshMs;
    private boolean overlayRefreshPending;
    private final AtomicBoolean overlayTaskQueued = new AtomicBoolean(false);
    private final Runnable trailingOverlayRefresh = () -> {
        synchronized (overlayRefreshLock) {
            overlayRefreshPending = false;
            lastOverlayRefreshMs = SystemClock.uptimeMillis();
        }
        scheduleOverlayRefresh();
    };

    private static final class CachedFrame {
        final byte[] bytes;
        final String format;
        final int quality;
        final long capturedAtMs;
        final long generation;

        CachedFrame(byte[] bytes, String format, int quality, long capturedAtMs, long generation) {
            this.bytes = bytes;
            this.format = format;
            this.quality = quality;
            this.capturedAtMs = capturedAtMs;
            this.generation = generation;
        }
    }

    // INVARIANT: Generation and cached frame are checked and mutated together
    // under one lock so invalidation never races with storing or reading a frame.
    static final class ScreenshotCache {
        private final Object lock = new Object();
        private long generation;
        private CachedFrame frame;

        long currentGeneration() {
            synchronized (lock) {
                return generation;
            }
        }

        void invalidate() {
            synchronized (lock) {
                generation++;
                frame = null;
            }
        }

        byte[] getIfFresh(String format, int quality, long maxAgeMs, long nowMs) {
            synchronized (lock) {
                CachedFrame cf = frame;
                if (cf != null
                        && cf.generation == generation
                        && cf.format.equals(format)
                        && cf.quality == quality
                        && nowMs - cf.capturedAtMs <= maxAgeMs) {
                    return cf.bytes;
                }
                return null;
            }
        }

        boolean putIfCurrent(
                byte[] bytes, String format, int quality, long capturedAtMs, long captureGen) {
            synchronized (lock) {
                if (captureGen != generation) {
                    return false;
                }
                frame = new CachedFrame(bytes, format, quality, capturedAtMs, captureGen);
                return true;
            }
        }
    }

    public static LusorAccessibilityService getActive() {
        return activeInstance;
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        this.bridge = new LocalEngineBridge(this);
        this.gestures = new A11yGestureRunner(this, bridge);
        this.overlay = new ElementOverlayController(this);
        this.screenshotExecutor = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "lusor-a11y-shot");
            t.setDaemon(true);
            return t;
        });
        this.overlayExecutor = Executors.newSingleThreadExecutor(r -> {
            Thread t = new Thread(r, "lusor-a11y-overlay");
            t.setDaemon(true);
            return t;
        });
        activeInstance = this;
        EngineController.notifyStateChanged();
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        LocalEngineBridge.onAccessibilityEvent(event);
        if (event != null && event.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            invalidateScreenshotCache();
        }
        ElementOverlayController ov = overlay;
        if (ov != null && ov.isEnabled()) {
            requestOverlayRefresh(false);
        }
    }

    @Override
    public void onInterrupt() {}

    @Override
    public boolean onUnbind(Intent intent) {
        teardown();
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        teardown();
        super.onDestroy();
    }

    private void teardown() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        cancelPendingOverlayRefresh();
        ElementOverlayController ov = overlay;
        if (ov != null) ov.detach();
        ExecutorService se = screenshotExecutor;
        if (se != null) se.shutdownNow();
        ExecutorService oe = overlayExecutor;
        if (oe != null) oe.shutdownNow();
        invalidateScreenshotCache();
        EngineController.notifyStateChanged();
    }

    public void invalidateScreenshotCache() {
        screenshotCache.invalidate();
    }

    public LocalEngineBridge bridge() {
        return bridge;
    }

    public A11yGestureRunner gestures() {
        return gestures;
    }

    public boolean isOverlayEnabled() {
        ElementOverlayController ov = overlay;
        return ov != null && ov.isEnabled();
    }

    public void setOverlayEnabled(boolean enabled) throws Exception {
        setOverlayEnabled(enabled, null);
    }

    public void setOverlayEnabled(boolean enabled, EngineController.MutationAdmission admission)
            throws Exception {
        ElementOverlayController ov = overlay;
        if (ov == null) throw new IllegalStateException("accessibility service unavailable");
        try {
            if (!enabled) {
                ov.setEnabled(false, admission);
                cancelPendingOverlayRefresh();
                return;
            }
            ov.setEnabled(true, admission);
            requestOverlayRefresh(true);
        } finally {
            EngineController.notifyStateChanged();
        }
    }

    private void cancelPendingOverlayRefresh() {
        synchronized (overlayRefreshLock) {
            overlayRefreshPending = false;
            mainHandler.removeCallbacks(trailingOverlayRefresh);
        }
    }

    private void requestOverlayRefresh(boolean immediate) {
        ElementOverlayController ov = overlay;
        if (ov == null || !ov.isEnabled()) return;
        boolean runNow = false;
        long delayMs = 0L;
        synchronized (overlayRefreshLock) {
            long now = SystemClock.uptimeMillis();
            long elapsed = now - lastOverlayRefreshMs;
            if (immediate || elapsed >= OVERLAY_REFRESH_DEBOUNCE_MS) {
                mainHandler.removeCallbacks(trailingOverlayRefresh);
                overlayRefreshPending = false;
                lastOverlayRefreshMs = now;
                runNow = true;
            } else if (!overlayRefreshPending) {
                overlayRefreshPending = true;
                delayMs = OVERLAY_REFRESH_DEBOUNCE_MS - elapsed;
            }
        }
        if (runNow) {
            scheduleOverlayRefresh();
        } else if (delayMs > 0) {
            mainHandler.postDelayed(trailingOverlayRefresh, delayMs);
        }
    }

    private void scheduleOverlayRefresh() {
        ExecutorService oe = overlayExecutor;
        if (oe == null || oe.isShutdown()) return;
        if (!overlayTaskQueued.compareAndSet(false, true)) return;
        try {
            oe.execute(() -> {
                overlayTaskQueued.set(false);
                ElementOverlayController ov = overlay;
                LocalEngineBridge b = bridge;
                if (ov == null || !ov.isEnabled() || b == null) return;
                try {
                    ov.updateFromCapture(b.captureTree(new LocalEngineBridge.CaptureOptions()));
                } catch (Throwable ignored) {
                }
            });
        } catch (RuntimeException e) {
            overlayTaskQueued.set(false);
        }
    }

    /**
     * Captures the default display via API 30+ AccessibilityService.takeScreenshot,
     * serialized under a lock and closing HardwareBuffer + Bitmaps in finally.
     */
    public byte[] captureScreenshot(String format, int quality) throws IOException {
        boolean jpeg = "jpeg".equals(format);
        synchronized (screenshotLock) {
            byte[] cached = screenshotCache.getIfFresh(
                    format, quality, SCREENSHOT_CACHE_MS, SystemClock.uptimeMillis());
            if (cached != null) {
                return cached;
            }
            for (int attempt = 0; attempt < 2; attempt++) {
                long captureGen = screenshotCache.currentGeneration();
                AtomicReference<byte[]> outRef = new AtomicReference<>();
                AtomicReference<IOException> errRef = new AtomicReference<>();
                AtomicInteger errorCode = new AtomicInteger(-1);
                CountDownLatch latch = new CountDownLatch(1);
                ExecutorService exec = screenshotExecutor;
                if (exec == null || exec.isShutdown()) {
                    throw new IOException("accessibility service stopped");
                }
                takeScreenshot(Display.DEFAULT_DISPLAY, exec, new TakeScreenshotCallback() {
                    @Override
                    public void onSuccess(ScreenshotResult screenshot) {
                        HardwareBuffer buffer = null;
                        Bitmap hwBitmap = null;
                        Bitmap swBitmap = null;
                        try {
                            buffer = screenshot.getHardwareBuffer();
                            hwBitmap = Bitmap.wrapHardwareBuffer(buffer, screenshot.getColorSpace());
                            if (hwBitmap == null) {
                                errRef.set(new IOException("failed to wrap hardware buffer"));
                                return;
                            }
                            swBitmap = hwBitmap.copy(Bitmap.Config.ARGB_8888, false);
                            if (swBitmap == null) {
                                errRef.set(new IOException("failed to copy screenshot bitmap"));
                                return;
                            }
                            ByteArrayOutputStream baos = new ByteArrayOutputStream();
                            Bitmap.CompressFormat fmt = jpeg
                                    ? Bitmap.CompressFormat.JPEG
                                    : Bitmap.CompressFormat.PNG;
                            if (!swBitmap.compress(fmt, jpeg ? quality : 100, baos)) {
                                errRef.set(new IOException("failed to encode screenshot"));
                                return;
                            }
                            outRef.set(baos.toByteArray());
                        } catch (Throwable t) {
                            errRef.set(new IOException("screenshot failed: " + t.getMessage(), t));
                        } finally {
                            if (swBitmap != null) swBitmap.recycle();
                            if (hwBitmap != null) hwBitmap.recycle();
                            if (buffer != null) {
                                try { buffer.close(); } catch (Throwable ignored) {}
                            }
                            latch.countDown();
                        }
                    }

                    @Override
                    public void onFailure(int code) {
                        errorCode.set(code);
                        latch.countDown();
                    }
                });
                try {
                    if (!latch.await(SCREENSHOT_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                        throw new IOException("screenshot timed out");
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new IOException("screenshot interrupted", e);
                }
                if (outRef.get() != null) {
                    byte[] bytes = outRef.get();
                    screenshotCache.putIfCurrent(
                            bytes, format, quality, SystemClock.uptimeMillis(), captureGen);
                    return bytes;
                }
                if (errRef.get() != null) {
                    throw errRef.get();
                }
                int code = errorCode.get();
                if (code == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) {
                    byte[] recent = screenshotCache.getIfFresh(
                            format, quality, 1_500L, SystemClock.uptimeMillis());
                    if (recent != null) {
                        return recent;
                    }
                    if (attempt == 0) {
                        SystemClock.sleep(350L);
                        continue;
                    }
                }
                throw new IOException("takeScreenshot failed with error code " + code);
            }
            throw new IOException("screenshot unavailable");
        }
    }
}
