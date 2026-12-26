package com.lusor.agent;

import android.os.Process;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.InputEvent;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.MotionEvent;

final class InputInjector {

    private static final int INJECT_WAIT = 2;
    private static final int INJECT_ASYNC = 0;

    static final int KEYCODE_BACK = 4;
    static final int KEYCODE_HOME = 3;
    static final int KEYCODE_APP_SWITCH = 187;
    static final int KEYCODE_DEL = 67;
    static final int KEYCODE_ENTER = 66;
    static final int KEYCODE_A = 29;
    static final int KEYCODE_V = 50;
    static final int META_CTRL_ON = 0x1000;

    private static final java.util.Random STEALTH_RNG = new java.util.Random();

    private static Object inputManager() {
        try {
            return Class.forName("android.hardware.input.InputManager")
                    .getMethod("getInstance").invoke(null);
        } catch (Exception legacy) {
            try {
                return Class.forName("android.hardware.input.InputManagerGlobal")
                        .getMethod("getInstance").invoke(null);
            } catch (Exception e) {
                throw new RuntimeException("InputManager getInstance failed (legacy + InputManagerGlobal)", e);
            }
        }
    }

    static final long TAP_HOLD_MS = 16;

    static void tap(float x, float y) {
        runGesture(PLAIN, p -> Gesture.tap(p, x, y, TAP_HOLD_MS));
    }

    static void stealthTap(float x, float y) {
        int[] size = DisplaySize.current();
        float jx = StealthMotion.jitterPoint(x, size[0], STEALTH_RNG);
        float jy = StealthMotion.jitterPoint(y, size[1], STEALTH_RNG);
        runStealthGesture(p -> Gesture.tap(p, jx, jy, StealthMotion.tapHoldMs(STEALTH_RNG)));
    }

    private static void runStealthGesture(GestureBody body) {
        float[] contactBase = StealthMotion.contactBase(STEALTH_RNG);
        runGesture(() -> StealthMotion.contact(contactBase, STEALTH_RNG), body);
    }

    private static void runGesture(java.util.function.Supplier<float[]> contact, GestureBody body) {
        Object im = inputManager();
        long downTime = SystemClock.uptimeMillis();
        Gesture.Pointer pointer = new Gesture.Pointer() {
            @Override
            public boolean down(float x, float y) {
                return injectTouchChecked(im, downTime, MotionEvent.ACTION_DOWN, x, y, contact.get());
            }

            @Override
            public boolean move(float x, float y) {
                return injectTouchChecked(im, downTime, MotionEvent.ACTION_MOVE, x, y, contact.get());
            }

            @Override
            public boolean up(float x, float y) {
                return injectTouchChecked(im, downTime, MotionEvent.ACTION_UP, x, y, contact.get());
            }

            @Override
            public boolean cancel(float x, float y) {
                return injectTouchChecked(im, downTime, MotionEvent.ACTION_CANCEL, x, y, contact.get());
            }

            @Override
            public void sleep(long ms) {
                SystemClock.sleep(ms);
            }

            @Override
            public long now() {
                return SystemClock.uptimeMillis();
            }
        };
        try {
            body.run(pointer);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException("gesture interrupted", e);
        }
    }

    private interface GestureBody {
        void run(Gesture.Pointer pointer) throws InterruptedException;
    }

    static int tap(float x, float y, TapGesture g, java.util.function.BooleanSupplier alive) {
        long press = g.holdMs > 0 ? g.holdMs : TAP_HOLD_MS;
        for (int i = 0; i < g.count; i++) {
            if (i > 0) SystemClock.sleep(g.intervalMs);
            if (!alive.getAsBoolean()) return i;
            runGesture(PLAIN, p -> Gesture.tap(p, x, y, press));
        }
        return g.count;
    }

    static void swipe(float x1, float y1, float x2, float y2, long durationMs) {
        runGesture(PLAIN, p -> Gesture.linearSwipe(p, x1, y1, x2, y2, durationMs));
    }

    static SwipeCatch.Result swipeCatch(float x1, float y1, float x2, float y2, long durationMs,
            double catchAfterMs, double catchHoldMs, double catchBackPx, CatchGuard.Screen screen) {
        int[] size = DisplaySize.current();
        SwipeCatch.Plan plan = SwipeCatch.plan(x1, y1, x2, y2, durationMs, catchAfterMs, catchHoldMs,
                catchBackPx, density(), size[0], size[1], screen);
        SwipeCatch.Injected sent = injectPlanned(plan.events);
        return new SwipeCatch.Result(plan, sent.lateMs, sent.catchGapMs);
    }

    static HeldDrag.Result heldDrag(float x1, float y1, float x2, float y2, long durationMs, double holdMs) {
        int[] size = DisplaySize.current();
        HeldDrag.Plan plan = HeldDrag.plan(x1, y1, x2, y2, durationMs, holdMs, density(), size[0], size[1]);
        return new HeldDrag.Result(plan, injectPlanned(plan.events).lateMs);
    }

    private static SwipeCatch.Injected injectPlanned(SwipeCatch.Event[] events) {
        Object im = inputManager();
        int priority = Process.getThreadPriority(Process.myTid());
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_DISPLAY);
        } catch (SecurityException | IllegalArgumentException refused) {
            EngineLog.log("planned gesture: display priority refused: " + refused);
        }
        try {
            return SwipeCatch.inject(events, new SwipeCatch.Injector() {
                @Override
                public long now() {
                    return SystemClock.uptimeMillis();
                }

                @Override
                public void sleep(long ms) {
                    SystemClock.sleep(ms);
                }

                @Override
                public boolean inject(int action, float x, float y, long downTime, long eventTime) {
                    MotionEvent ev = fingerEvent(downTime, eventTime, action, x, y, PLAIN_CONTACT);
                    try {
                        return injectChecked(im, ev, INJECT_ASYNC);
                    } finally {
                        ev.recycle();
                    }
                }
            });
        } finally {
            Process.setThreadPriority(priority);
        }
    }

    private static float density() {
        int dpi = android.util.DisplayMetrics.DENSITY_DEVICE_STABLE;
        return dpi > 0 ? dpi / 160f : 2.625f;
    }

    static void stealthSwipe(float x1, float y1, float x2, float y2, long durationMs) {
        if (durationMs < 0 || durationMs > Gesture.MAX_SWIPE_DURATION_MS) {
            throw new IllegalArgumentException(
                    "duration_ms must be 0-" + Gesture.MAX_SWIPE_DURATION_MS + ", got " + durationMs);
        }
        final long duration = durationMs == 0 ? Gesture.DEFAULT_SWIPE_DURATION_MS : durationMs;
        int[] size = DisplaySize.current();
        float[][] path = StealthMotion.swipePath(x1, y1, x2, y2, size[0], size[1], STEALTH_RNG);
        runStealthGesture(p -> Gesture.swipe(p, path, duration));
    }

    private static long gestureDownTime = -1;
    private static float lastX;
    private static float lastY;
    private static int liveRejected;

    static void touch(String action, float x, float y) {
        Object im = inputManager();
        long now = SystemClock.uptimeMillis();
        switch (action) {
            case "down":
                if (gestureDownTime >= 0) {
                    liveInject(im, MotionEvent.ACTION_UP, lastX, lastY);
                    endLiveGesture();
                }
                gestureDownTime = now;
                liveInject(im, MotionEvent.ACTION_DOWN, x, y);
                break;
            case "move":
                if (gestureDownTime < 0) return;
                liveInject(im, MotionEvent.ACTION_MOVE, x, y);
                break;
            case "up":
                if (gestureDownTime < 0) return;
                liveInject(im, MotionEvent.ACTION_UP, x, y);
                endLiveGesture();
                return;
            case "cancel":
                cancelTouch();
                return;
            default:
                return;
        }
        lastX = x;
        lastY = y;
    }

    static void cancelTouch() {
        if (gestureDownTime < 0) return;
        liveInject(inputManager(), MotionEvent.ACTION_CANCEL, lastX, lastY);
        endLiveGesture();
    }

    private static void liveInject(Object im, int action, float x, float y) {
        if (!injectTouchChecked(im, gestureDownTime, action, x, y, PLAIN_CONTACT)) liveRejected++;
    }

    private static void endLiveGesture() {
        if (liveRejected > 0) {
            EngineLog.log("live gesture: " + liveRejected
                    + " event(s) rejected by the input system");
        }
        liveRejected = 0;
        gestureDownTime = -1;
    }

    private static boolean injectTouchChecked(Object im, long downTime, int action, float x, float y,
            float[] contact) {
        MotionEvent ev = fingerEvent(downTime, SystemClock.uptimeMillis(), action, x, y, contact);
        try {
            return injectChecked(im, ev);
        } finally {
            ev.recycle();
        }
    }

    private static boolean injectChecked(Object im, InputEvent ev) {
        return injectChecked(im, ev, INJECT_WAIT);
    }

    private static boolean injectChecked(Object im, InputEvent ev, int mode) {
        try {
            Object result = im.getClass().getMethod("injectInputEvent", InputEvent.class, int.class)
                    .invoke(im, ev, mode);
            return !(result instanceof Boolean) || (Boolean) result;
        } catch (Exception e) {
            throw new RuntimeException("injectInputEvent failed", e);
        }
    }

    private static final float[] PLAIN_CONTACT = {0.6f, 46f, 46f * StealthMotion.TOUCH_MINOR_RATIO};

    /** The ordinary gestures' contact: the same fixed fingertip on every event. */
    private static final java.util.function.Supplier<float[]> PLAIN = () -> PLAIN_CONTACT;

    private static final float TOUCH_SIZE_FULL_PX = 1000f;

    private static MotionEvent fingerEvent(long downTime, long eventTime, int action, float x, float y,
            float[] contact) {
        MotionEvent.PointerProperties props = new MotionEvent.PointerProperties();
        props.id = 0;
        props.toolType = MotionEvent.TOOL_TYPE_FINGER;
        MotionEvent.PointerCoords coords = new MotionEvent.PointerCoords();
        coords.x = x;
        coords.y = y;
        coords.pressure = contact[0];
        coords.touchMajor = contact[1];
        coords.touchMinor = contact[2];
        coords.size = (contact[1] + contact[2]) / 2f / TOUCH_SIZE_FULL_PX;
        return MotionEvent.obtain(downTime, eventTime, action, 1,
                new MotionEvent.PointerProperties[] {props}, new MotionEvent.PointerCoords[] {coords},
                0 , 0 , 1f, 1f, 0 , 0 ,
                InputDevice.SOURCE_TOUCHSCREEN, 0 );
    }

    static void key(int keyCode) {
        Gesture.press(keyPress(inputManager(), keyCode, 0));
    }

    static void clearFocused() {
        Object im = inputManager();
        Gesture.press(keyPress(im, KEYCODE_A, META_CTRL_ON));
        SystemClock.sleep(30);
        Gesture.press(keyPress(im, KEYCODE_DEL, 0));
        SystemClock.sleep(30);
    }

    private static Gesture.Key keyPress(Object im, int keyCode, int metaState) {
        long downTime = SystemClock.uptimeMillis();
        return new Gesture.Key() {
            @Override
            public boolean down() {
                return injectChecked(im, keyEvent(downTime, KeyEvent.ACTION_DOWN, keyCode, metaState, 0));
            }

            @Override
            public boolean up() {
                return injectChecked(im, keyEvent(downTime, KeyEvent.ACTION_UP, keyCode, metaState, 0));
            }

            @Override
            public boolean cancel() {
                return injectChecked(im, keyEvent(downTime, KeyEvent.ACTION_UP, keyCode, metaState,
                        KeyEvent.FLAG_CANCELED));
            }
        };
    }

    private static KeyEvent stamped(KeyEvent e, long downTime, long eventTime) {
        return new KeyEvent(downTime, eventTime, e.getAction(), e.getKeyCode(),
                e.getRepeatCount(), e.getMetaState(), e.getDeviceId(), e.getScanCode(), e.getFlags(),
                InputDevice.SOURCE_KEYBOARD);
    }

    private static KeyEvent releaseEvent(KeyEvent downEvent, KeyEvent[] sequence, int fromIndex,
            long downTime, long eventTime) {
        int keyCode = downEvent.getKeyCode();
        for (int i = fromIndex; i < sequence.length; i++) {
            KeyEvent candidate = sequence[i];
            if (candidate.getAction() == KeyEvent.ACTION_UP && candidate.getKeyCode() == keyCode) {
                return new KeyEvent(downTime, eventTime, KeyEvent.ACTION_UP, keyCode,
                        0, candidate.getMetaState(), candidate.getDeviceId(), candidate.getScanCode(),
                        candidate.getFlags() | KeyEvent.FLAG_CANCELED, InputDevice.SOURCE_KEYBOARD);
            }
        }
        return new KeyEvent(downTime, eventTime, KeyEvent.ACTION_UP, keyCode,
                0, 0, downEvent.getDeviceId(), downEvent.getScanCode(),
                downEvent.getFlags() | KeyEvent.FLAG_CANCELED, InputDevice.SOURCE_KEYBOARD);
    }

    private static KeyEvent keyEvent(long downTime, int action, int keyCode, int metaState, int flags) {
        return new KeyEvent(downTime, SystemClock.uptimeMillis(), action, keyCode, 0, metaState,
                KeyCharacterMap.VIRTUAL_KEYBOARD, 0, flags, InputDevice.SOURCE_KEYBOARD);
    }

    static int typeText(String text) {
        return typeText(text, false, false);
    }

    static int stealthTypeText(String text) {
        return typeText(text, false, true);
    }

    static int stealthTypeSecret(String text) {
        return typeText(text, true, true);
    }

    static int typeSecret(String text) {
        return typeText(text, true, false);
    }

    private static final long PLAIN_KEY_DELAY_MS = 20;
    private static final long PLAIN_SHIFT_STEP_MS = 4;
    private static final long PLAIN_TYPE_BUDGET_MS = 4_000;
    private static final long CLIPBOARD_PASTE_DELAY_MS = 20;

    interface KeySink {
        boolean inject(KeyEvent event);
    }

    static final class TypeResult {
        final int injected;
        final int expected;

        TypeResult(int injected, int expected) {
            this.injected = injected;
            this.expected = expected;
        }

        boolean ok() {
            return injected == expected;
        }
    }

    static TypeResult typeStrict(String text) {
        return typeStrict(text, false);
    }

    static TypeResult typeStrict(String text, boolean secret) {
        int len = text.length();
        if (secret) {
            for (int i = 0; i < len; i++) {
                if (Character.isSurrogate(text.charAt(i))) {
                    throw new IllegalArgumentException("text contains unsupported supplementary character");
                }
            }
        }
        if (len == 0) return new TypeResult(0, 0);
        KeyCharacterMap kcm = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD);
        if (secret) {
            KeyEvent[][] keys = new KeyEvent[len][];
            long steps = 0;
            int unmapped = 0;
            for (int i = 0; i < len; i++) {
                keys[i] = kcm.getEvents(new char[]{text.charAt(i)});
                if (keys[i] == null || keys[i].length == 0) {
                    unmapped++;
                } else {
                    steps += keys[i].length - 1;
                }
            }
            if (unmapped > 0) {
                throw new IllegalArgumentException(
                        "text contains " + unmapped + " character(s) with no virtual keyboard mapping");
            }
            Object im;
            try {
                im = inputManager();
            } catch (Throwable ignored) {
                return new TypeResult(0, len);
            }
            return injectPlainStrict(im, keys, steps);
        }
        KeyEvent[][] keys = mapKeyEvents(kcm, text);
        Object im;
        try {
            im = inputManager();
        } catch (Throwable ignored) {
            return new TypeResult(0, len);
        }
        if (keys != null) {
            return injectPlainStrict(im, keys, countSteps(keys));
        }
        int injected = typeUnicodeLines(im, kcm, text, false);
        return new TypeResult(injected, len);
    }

    private static TypeResult injectPlainStrict(Object im, KeyEvent[][] keys, long steps) {
        int len = keys.length;
        long plannedMs = PLAIN_KEY_DELAY_MS * Math.max(0, len - 1) + PLAIN_SHIFT_STEP_MS * steps;
        long scale = Math.max(PLAIN_TYPE_BUDGET_MS, plannedMs);
        long keyDelay = PLAIN_KEY_DELAY_MS * PLAIN_TYPE_BUDGET_MS / scale;
        long stepDelay = PLAIN_SHIFT_STEP_MS * PLAIN_TYPE_BUDGET_MS / scale;
        return injectStrictSequences(keys, keyDelay, stepDelay,
                SystemClock::sleep, SystemClock::uptimeMillis, ev -> injectChecked(im, ev));
    }

    static TypeResult injectStrictSequences(KeyEvent[][] keys, long keyDelay, long stepDelay,
            java.util.function.LongConsumer sleeper, java.util.function.LongSupplier clock,
            KeySink sink) {
        int len = keys.length;
        int injected = 0;
        for (int i = 0; i < len; i++) {
            if (i > 0 && keyDelay > 0) sleeper.accept(keyDelay);
            if (!injectKeySequence(keys[i], stepDelay, sleeper, clock, sink, false)) {
                break;
            }
            injected++;
        }
        return new TypeResult(injected, len);
    }

    static boolean injectKeySequence(KeyEvent[] events, long stepDelay,
            java.util.function.LongConsumer sleeper, java.util.function.LongSupplier clock,
            KeySink sink, boolean propagateErrors) {
        long downTime = clock.getAsLong();
        java.util.ArrayList<KeyEvent> pressed = new java.util.ArrayList<>(2);
        java.util.ArrayList<Integer> pressedIndices = new java.util.ArrayList<>(2);
        boolean failed = false;
        Throwable thrown = null;
        try {
            for (int j = 0; j < events.length; j++) {
                if (j > 0 && stepDelay > 0) sleeper.accept(stepDelay);
                KeyEvent template = events[j];
                KeyEvent ev = stamped(template, downTime, clock.getAsLong());
                boolean accepted;
                try {
                    accepted = sink.inject(ev);
                } catch (Throwable t) {
                    failed = true;
                    thrown = t;
                    break;
                }
                if (!accepted) {
                    failed = true;
                    break;
                }
                if (template.getAction() == KeyEvent.ACTION_DOWN) {
                    pressed.add(template);
                    pressedIndices.add(j + 1);
                } else if (template.getAction() == KeyEvent.ACTION_UP) {
                    for (int k = pressed.size() - 1; k >= 0; k--) {
                        if (pressed.get(k).getKeyCode() == template.getKeyCode()) {
                            pressed.remove(k);
                            pressedIndices.remove(k);
                            break;
                        }
                    }
                }
            }
        } finally {
            if (!pressed.isEmpty()) {
                for (int k = pressed.size() - 1; k >= 0; k--) {
                    KeyEvent release = releaseEvent(
                            pressed.get(k), events, pressedIndices.get(k), downTime, clock.getAsLong());
                    try {
                        sink.inject(release);
                    } catch (Throwable ignored) {
                    }
                }
            }
        }
        if (thrown != null && propagateErrors) {
            if (thrown instanceof RuntimeException) throw (RuntimeException) thrown;
            if (thrown instanceof Error) throw (Error) thrown;
            throw new RuntimeException(thrown);
        }
        return !failed;
    }

    static int injectTextSequences(KeyEvent[][] keys, long[] delays, long keyDelay, long stepDelay,
            java.util.function.LongConsumer sleeper, java.util.function.LongSupplier clock,
            KeySink sink, boolean logUnmapped) {
        int len = keys.length;
        int injected = 0;
        int unmapped = 0;
        for (int i = 0; i < len; i++) {
            long delay = delays != null ? delays[i] : i > 0 ? keyDelay : 0;
            if (delay > 0) sleeper.accept(delay);
            KeyEvent[] events = keys[i];
            if (events == null) {
                unmapped++;
                continue;
            }
            if (!injectKeySequence(events, stepDelay, sleeper, clock, sink, true)) {
                break;
            }
            injected++;
        }
        if (logUnmapped && unmapped > 0) {
            EngineLog.log("type: " + unmapped + " character(s) with no key mapping skipped");
        }
        return injected;
    }

    private static KeyEvent[][] mapKeyEvents(KeyCharacterMap kcm, String text) {
        int len = text.length();
        KeyEvent[][] keys = new KeyEvent[len][];
        for (int i = 0; i < len; i++) {
            char c = text.charAt(i);
            if (Character.isSurrogate(c)) return null;
            KeyEvent[] events = kcm.getEvents(new char[]{c});
            if (events == null || events.length == 0) return null;
            keys[i] = events;
        }
        return keys;
    }

    private static long countSteps(KeyEvent[][] keys) {
        long steps = 0;
        for (KeyEvent[] events : keys) {
            if (events != null) steps += events.length - 1;
        }
        return steps;
    }

    private static boolean injectChord(Object im, int keyCode, int metaState) {
        KeyEvent[] events = new KeyEvent[] {
            keyEvent(0, KeyEvent.ACTION_DOWN, keyCode, metaState, 0),
            keyEvent(0, KeyEvent.ACTION_UP, keyCode, metaState, 0)
        };
        return injectKeySequence(events, 0, SystemClock::sleep, SystemClock::uptimeMillis,
                ev -> injectChecked(im, ev), false);
    }

    private static int injectAsciiSegment(Object im, KeyEvent[][] keys, boolean stealth) {
        int len = keys.length;
        long steps = countSteps(keys);
        long[] delays = stealth ? StealthMotion.keyDelaysMs(len, STEALTH_RNG) : null;
        long plannedMs = PLAIN_KEY_DELAY_MS * Math.max(0, len - 1) + PLAIN_SHIFT_STEP_MS * steps;
        long scale = Math.max(PLAIN_TYPE_BUDGET_MS, plannedMs);
        long keyDelay = PLAIN_KEY_DELAY_MS * PLAIN_TYPE_BUDGET_MS / scale;
        long stepDelay = stealth ? 0 : PLAIN_SHIFT_STEP_MS * PLAIN_TYPE_BUDGET_MS / scale;
        int injected = 0;
        for (int i = 0; i < len; i++) {
            long delay = delays != null ? delays[i] : i > 0 ? keyDelay : 0;
            if (delay > 0) SystemClock.sleep(delay);
            if (!injectKeySequence(keys[i], stepDelay, SystemClock::sleep,
                    SystemClock::uptimeMillis, ev -> injectChecked(im, ev), false)) {
                break;
            }
            injected++;
        }
        return injected;
    }

    private static boolean pasteSegment(Object im, String segment) {
        try {
            ClipboardMain.writeText(segment);
        } catch (Throwable t) {
            Throwable cause = t instanceof java.lang.reflect.InvocationTargetException && t.getCause() != null
                    ? t.getCause() : t;
            EngineLog.log("type: clipboard write failed: " + cause.getClass().getSimpleName());
            return false;
        }
        SystemClock.sleep(CLIPBOARD_PASTE_DELAY_MS);
        if (!injectChord(im, KEYCODE_V, META_CTRL_ON)) {
            EngineLog.log("type: paste key injection failed");
            return false;
        }
        return true;
    }

    private static int typeUnicodeLines(Object im, KeyCharacterMap kcm, String text, boolean stealth) {
        int len = text.length();
        int injected = 0;
        int start = 0;
        while (start <= len) {
            int nl = text.indexOf('\n', start);
            int end = nl >= 0 ? nl : len;
            if (end > start) {
                String segment = text.substring(start, end);
                KeyEvent[][] segKeys = mapKeyEvents(kcm, segment);
                if (segKeys != null) {
                    int segInjected = injectAsciiSegment(im, segKeys, stealth);
                    injected += segInjected;
                    if (segInjected < segment.length()) {
                        EngineLog.log("type: key injection failed");
                        return injected;
                    }
                } else {
                    if (!pasteSegment(im, segment)) {
                        return injected;
                    }
                    injected += segment.length();
                }
            }
            if (nl < 0) break;
            if (!injectChord(im, KEYCODE_ENTER, 0)) {
                EngineLog.log("type: enter key injection failed");
                return injected;
            }
            injected += 1;
            start = nl + 1;
        }
        return injected;
    }

    private static int injectTimedKeySequences(Object im, KeyEvent[][] keys, long steps,
            boolean stealth, boolean logUnmapped) {
        int len = keys.length;
        long[] delays = stealth ? StealthMotion.keyDelaysMs(len, STEALTH_RNG) : null;
        long plannedMs = PLAIN_KEY_DELAY_MS * Math.max(0, len - 1) + PLAIN_SHIFT_STEP_MS * steps;
        long scale = Math.max(PLAIN_TYPE_BUDGET_MS, plannedMs);
        long keyDelay = PLAIN_KEY_DELAY_MS * PLAIN_TYPE_BUDGET_MS / scale;
        long stepDelay = stealth ? 0 : PLAIN_SHIFT_STEP_MS * PLAIN_TYPE_BUDGET_MS / scale;
        return injectTextSequences(keys, delays, keyDelay, stepDelay,
                SystemClock::sleep, SystemClock::uptimeMillis, ev -> injectChecked(im, ev), logUnmapped);
    }

    private static int typeText(String text, boolean secret, boolean stealth) {
        int len = text.length();
        if (len == 0) return 0;
        Object im = inputManager();
        KeyCharacterMap kcm = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD);
        if (!secret) {
            KeyEvent[][] mapped = mapKeyEvents(kcm, text);
            if (mapped != null) {
                return injectTimedKeySequences(im, mapped, countSteps(mapped), stealth, true);
            }
            return typeUnicodeLines(im, kcm, text, stealth);
        }
        KeyEvent[][] keys = new KeyEvent[len][];
        long steps = 0;
        for (int i = 0; i < len; i++) {
            keys[i] = kcm.getEvents(new char[]{text.charAt(i)});
            if (keys[i] != null) steps += keys[i].length - 1;
        }
        return injectTimedKeySequences(im, keys, steps, stealth, false);
    }
}
