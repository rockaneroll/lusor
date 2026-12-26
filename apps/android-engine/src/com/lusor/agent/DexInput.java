package com.lusor.agent;

import java.util.function.BooleanSupplier;

final class DexInput implements InputBackend {

    @Override
    public boolean tapGestures() {
        return true;
    }

    @Override
    public boolean stealthInput() {
        return true;
    }

    @Override
    public void tap(float x, float y) {
        InputInjector.tap(x, y);
    }

    @Override
    public void stealthTap(float x, float y) {
        InputInjector.stealthTap(x, y);
    }

    @Override
    public int tap(float x, float y, TapGesture gesture, BooleanSupplier alive) {
        return InputInjector.tap(x, y, gesture, alive);
    }

    @Override
    public void swipe(float x1, float y1, float x2, float y2, long durationMs) {
        InputInjector.swipe(x1, y1, x2, y2, durationMs);
    }

    @Override
    public void stealthSwipe(float x1, float y1, float x2, float y2, long durationMs) {
        InputInjector.stealthSwipe(x1, y1, x2, y2, durationMs);
    }

    @Override
    public int swipeCatchSchema() {
        return 2;
    }

    @Override
    public SwipeCatch.Result swipeCatch(float x1, float y1, float x2, float y2, long durationMs,
            double catchAfterMs, double catchHoldMs, double catchBackPx, CatchGuard.Screen screen) {
        return InputInjector.swipeCatch(x1, y1, x2, y2, durationMs, catchAfterMs, catchHoldMs, catchBackPx, screen);
    }

    @Override
    public int heldDragSchema() {
        return 1;
    }

    @Override
    public HeldDrag.Result heldDrag(float x1, float y1, float x2, float y2, long durationMs, double holdMs) {
        return InputInjector.heldDrag(x1, y1, x2, y2, durationMs, holdMs);
    }

    @Override
    public void key(int keyCode) {
        InputInjector.key(keyCode);
    }

    @Override
    public void clearFocused() {
        InputInjector.clearFocused();
    }

    @Override
    public int typeText(String text) {
        return InputInjector.typeText(text);
    }

    @Override
    public int stealthTypeText(String text) {
        return InputInjector.stealthTypeText(text);
    }

    @Override
    public int typeSecret(String text) {
        return InputInjector.typeSecret(text);
    }

    @Override
    public int stealthTypeSecret(String text) {
        return InputInjector.stealthTypeSecret(text);
    }
}
