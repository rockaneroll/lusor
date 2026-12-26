package com.lusor.agent;

import java.util.function.BooleanSupplier;

interface InputBackend {

    boolean tapGestures();

    boolean stealthInput();

    void tap(float x, float y);

    void stealthTap(float x, float y);

    int tap(float x, float y, TapGesture gesture, BooleanSupplier alive);

    void swipe(float x1, float y1, float x2, float y2, long durationMs);

    void stealthSwipe(float x1, float y1, float x2, float y2, long durationMs);

    int swipeCatchSchema();

    SwipeCatch.Result swipeCatch(float x1, float y1, float x2, float y2, long durationMs,
            double catchAfterMs, double catchHoldMs, double catchBackPx, CatchGuard.Screen screen);

    int heldDragSchema();

    HeldDrag.Result heldDrag(float x1, float y1, float x2, float y2, long durationMs, double holdMs);

    void key(int keyCode);

    void clearFocused();

    int typeText(String text);

    int stealthTypeText(String text);

    int typeSecret(String text);

    int stealthTypeSecret(String text);

    default int replaceText(String text) {
        clearFocused();
        return typeText(text);
    }

    default int stealthReplaceText(String text) {
        clearFocused();
        return stealthTypeText(text);
    }

    default int replaceSecret(String text) {
        clearFocused();
        return typeSecret(text);
    }

    default int stealthReplaceSecret(String text) {
        clearFocused();
        return stealthTypeSecret(text);
    }
}
