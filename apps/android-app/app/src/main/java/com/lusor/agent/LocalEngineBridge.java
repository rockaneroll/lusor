package com.lusor.agent;

import android.accessibilityservice.AccessibilityService;
import android.os.SystemClock;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityEvent;

import org.json.JSONObject;

/**
 * Public facade over the shared package-private android-engine primitives so
 * {@code ai.lusor.local} uses the exact same UI tree capture, gesture bounds,
 * hint rules, item counts, and secret redaction without duplicating source.
 */
public final class LocalEngineBridge {

    public static final int MAX_TAP_COUNT = TapGesture.MAX_COUNT;
    public static final long DEFAULT_TAP_INTERVAL_MS = TapGesture.DEFAULT_INTERVAL_MS;
    public static final long MIN_TAP_INTERVAL_MS = TapGesture.MIN_INTERVAL_MS;
    public static final long MAX_TAP_INTERVAL_MS = TapGesture.MAX_INTERVAL_MS;
    public static final long MIN_TAP_HOLD_MS = TapGesture.MIN_HOLD_MS;
    public static final long MAX_TAP_HOLD_MS = TapGesture.MAX_HOLD_MS;
    public static final long DEFAULT_SWIPE_DURATION_MS = Gesture.DEFAULT_SWIPE_DURATION_MS;
    public static final long MAX_SWIPE_DURATION_MS = Gesture.MAX_SWIPE_DURATION_MS;
    public static final long HELD_DRAG_HOLD_MIN_MS = HeldDrag.HOLD_MIN_MS;
    public static final long HELD_DRAG_HOLD_MAX_MS = HeldDrag.HOLD_MAX_MS;

    public static final int KEYCODE_HOME = InputInjector.KEYCODE_HOME;
    public static final int KEYCODE_BACK = InputInjector.KEYCODE_BACK;
    public static final int KEYCODE_ENTER = 66;
    public static final int KEYCODE_DEL = InputInjector.KEYCODE_DEL;
    public static final int KEYCODE_APP_SWITCH = InputInjector.KEYCODE_APP_SWITCH;
    public static final int MAX_TYPE_CHARS = 4_096;

    public interface CharKeyMapper {
        boolean hasKeyEvents(char ch);
    }

    private static final SecretRedactor REDACTOR = new SecretRedactor();

    public static final class CaptureOptions {
        public int minSizePx = 0;
        public boolean includeInvisible = false;
        public boolean includeOffscreen = false;
        public boolean offscreenRows = true;
        public boolean imeWindow = true;
        public boolean srText = false;
        public boolean includeKeyboard = true;
        public Integer maxDepth = null;
    }

    public static final class ValidatedTap {
        public final int count;
        public final long intervalMs;
        public final long holdMs;

        ValidatedTap(int count, long intervalMs, long holdMs) {
            this.count = count;
            this.intervalMs = intervalMs;
            this.holdMs = holdMs;
        }
    }

    private final UiCapture uiCapture;
    private volatile long lastGestureAtMs;

    public LocalEngineBridge(AccessibilityService service) {
        EngineLog.setTags("[lusor-local]", "[lusor-local-ui]");
        this.uiCapture = new UiCapture(new A11yTreeSource(service));
    }

    public JSONObject captureTree(CaptureOptions options) throws Exception {
        UiCapture.Opts opts = new UiCapture.Opts();
        if (options != null) {
            opts.minSizePx = Math.max(0, options.minSizePx);
            opts.includeInvisible = options.includeInvisible;
            opts.includeOffscreen = options.includeOffscreen;
            opts.offscreenRows = options.offscreenRows;
            opts.imeWindow = options.imeWindow;
            opts.srText = options.srText;
            opts.includeKeyboard = options.includeKeyboard;
            opts.maxDepth = options.maxDepth;
        }
        opts.gestureAtMs = lastGestureAtMs;
        JSONObject result = uiCapture.capture(opts);
        REDACTOR.redact(result);
        return result;
    }

    public void noteGesture() {
        lastGestureAtMs = SystemClock.uptimeMillis();
    }

    public static void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        int type = event.getEventType();
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
            ItemCounts.SHARED.clear();
        } else if (type == AccessibilityEvent.TYPE_VIEW_SCROLLED) {
            CharSequence cls = event.getClassName();
            if (cls != null) {
                ItemCounts.SHARED.put(
                        event.getWindowId(),
                        cls.toString(),
                        event.getItemCount(),
                        event.getFromIndex(),
                        event.getToIndex(),
                        SystemClock.uptimeMillis());
            }
        }
    }

    public static ValidatedTap validateTap(Double count, Double intervalMs, Double holdMs) {
        TapGesture gesture = TapGesture.of(count, intervalMs, holdMs);
        return new ValidatedTap(gesture.count, gesture.intervalMs, gesture.holdMs);
    }

    public static void validateDexTypeText(String text) {
        if (text == null) {
            throw new IllegalArgumentException("parameter 'text' must be a string");
        }
        if (text.length() > MAX_TYPE_CHARS) {
            throw new IllegalArgumentException(
                    "type text exceeds maximum length of " + MAX_TYPE_CHARS + " characters");
        }
        for (int i = 0; i < text.length(); i++) {
            if (Character.isSurrogate(text.charAt(i))) {
                throw new IllegalArgumentException("text contains unsupported supplementary character");
            }
        }
        if (text.isEmpty()) return;
        KeyCharacterMap kcm = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD);
        if (kcm == null) {
            throw new IllegalArgumentException("virtual keyboard mapping unavailable");
        }
        validateDexTypeText(text, ch -> {
            KeyEvent[] events = kcm.getEvents(new char[] {ch});
            return events != null && events.length > 0;
        });
    }

    public static void validateDexTypeText(String text, CharKeyMapper mapper) {
        if (text == null) {
            throw new IllegalArgumentException("parameter 'text' must be a string");
        }
        if (text.length() > MAX_TYPE_CHARS) {
            throw new IllegalArgumentException(
                    "type text exceeds maximum length of " + MAX_TYPE_CHARS + " characters");
        }
        int len = text.length();
        for (int i = 0; i < len; i++) {
            if (Character.isSurrogate(text.charAt(i))) {
                throw new IllegalArgumentException("text contains unsupported supplementary character");
            }
        }
        if (len == 0) return;
        int unmapped = 0;
        for (int i = 0; i < len; i++) {
            if (!mapper.hasKeyEvents(text.charAt(i))) {
                unmapped++;
            }
        }
        if (unmapped > 0) {
            throw new IllegalArgumentException(
                    "text contains " + unmapped + " character(s) with no virtual keyboard mapping");
        }
    }

    public static String hintValue(CharSequence text, boolean showingHint) {
        return HintText.value(text, showingHint);
    }

    public static void rememberSecret(String value) {
        REDACTOR.remember(value);
    }

    public static void redactJson(JSONObject object) {
        REDACTOR.redact(object);
    }
}
