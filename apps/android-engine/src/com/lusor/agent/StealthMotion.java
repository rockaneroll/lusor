package com.lusor.agent;

import java.util.Random;

final class StealthMotion {

    private StealthMotion() {}

    static final long TAP_HOLD_MIN_MS = 45;
    static final long TAP_HOLD_MAX_MS = 110;
    static final float TAP_JITTER_PX = 2f;

    static final long KEY_DELAY_MIN_MS = 45;
    static final long KEY_DELAY_MAX_MS = 120;
    static final double THINK_PAUSE_CHANCE = 0.15;
    static final long THINK_PAUSE_MIN_MS = 150;
    static final long THINK_PAUSE_MAX_MS = 320;
    static final long TYPE_BUDGET_MS = 6_000;
    static final long KEY_DELAY_FLOOR_MS = 8;
    static final int MAX_STEALTH_TEXT_CHARS = (int) (TYPE_BUDGET_MS / KEY_DELAY_FLOOR_MS);
    private static final double NOMINAL_MEAN_MS =
            (KEY_DELAY_MIN_MS + KEY_DELAY_MAX_MS) / 2.0
                    + THINK_PAUSE_CHANCE * (THINK_PAUSE_MIN_MS + THINK_PAUSE_MAX_MS) / 2.0;

    static final int SWIPE_POINTS = 16;
    static final int SWIPE_SHORT_POINTS = 6;
    static final double SWIPE_SHORT_PX = 100;
    private static final double CURVE_MIN = 0.08;
    private static final double CURVE_MAX = 0.25;
    static final double SWIPE_JITTER_MAX_PX = 2;

    static float clamp(float v, int size) {
        if (v < 0) return 0;
        if (size > 0 && v > size - 1) return size - 1;
        return v;
    }

    static long tapHoldMs(Random r) {
        return TAP_HOLD_MIN_MS + (long) (r.nextDouble() * (TAP_HOLD_MAX_MS - TAP_HOLD_MIN_MS));
    }

    static float jitterPoint(float v, int size, Random r) {
        return clamp(v + (float) ((r.nextDouble() * 2 - 1) * TAP_JITTER_PX), size);
    }

    static boolean textTooLongForStealth(int chars) {
        return chars > MAX_STEALTH_TEXT_CHARS;
    }

    static long[] keyDelaysMs(int chars, Random r) {
        if (chars <= 0) return new long[0];
        if (textTooLongForStealth(chars)) {
            throw new IllegalArgumentException(
                    "text too long for stealth typing: " + chars + " > " + MAX_STEALTH_TEXT_CHARS);
        }
        long[] out = new long[chars];
        if (chars == 1) return out;
        double perKeyBudget = (double) TYPE_BUDGET_MS / (chars - 1);
        double scale = Math.min(1.0, perKeyBudget / NOMINAL_MEAN_MS);
        long remaining = TYPE_BUDGET_MS;
        for (int i = 1; i < chars; i++) {
            int left = chars - i;
            double draw = KEY_DELAY_MIN_MS + r.nextDouble() * (KEY_DELAY_MAX_MS - KEY_DELAY_MIN_MS);
            if (r.nextDouble() < THINK_PAUSE_CHANCE) {
                draw += THINK_PAUSE_MIN_MS + r.nextDouble() * (THINK_PAUSE_MAX_MS - THINK_PAUSE_MIN_MS);
            }
            long d = Math.round(draw * scale);
            long ceiling = remaining - KEY_DELAY_FLOOR_MS * (left - 1);
            if (d > ceiling) d = ceiling;
            if (d < KEY_DELAY_FLOOR_MS) d = KEY_DELAY_FLOOR_MS;
            out[i] = d;
            remaining -= d;
        }
        return out;
    }

    static float[][] swipePath(float x1, float y1, float x2, float y2, int width, int height, Random r) {
        double dx = x2 - x1;
        double dy = y2 - y1;
        double distance = Math.sqrt(dx * dx + dy * dy);
        int n = distance < SWIPE_SHORT_PX ? SWIPE_SHORT_POINTS : SWIPE_POINTS;

        double curve = CURVE_MIN + r.nextDouble() * (CURVE_MAX - CURVE_MIN);
        double offset = (r.nextDouble() * 2 - 1) * distance * curve;
        double perpX = distance > 0 ? -dy / distance : 0;
        double perpY = distance > 0 ? dx / distance : 0;
        double ctrlX = (x1 + x2) / 2.0 + perpX * offset;
        double ctrlY = (y1 + y2) / 2.0 + perpY * offset;

        double jitterPx = Math.min(SWIPE_JITTER_MAX_PX, distance * 0.01);
        double phaseX = r.nextDouble() * Math.PI * 2;
        double phaseY = r.nextDouble() * Math.PI * 2;

        float[][] points = new float[n][2];
        for (int i = 0; i < n; i++) {
            double t = (double) i / (n - 1);
            double e = easeInOutCubic(t);
            double x = (1 - e) * (1 - e) * x1 + 2 * (1 - e) * e * ctrlX + e * e * x2;
            double y = (1 - e) * (1 - e) * y1 + 2 * (1 - e) * e * ctrlY + e * e * y2;
            if (i > 0 && i < n - 1) {
                double taper = Math.sin(Math.PI * t);
                x += Math.sin(t * 6 + phaseX) * jitterPx * taper;
                y += Math.sin(t * 6 + phaseY) * jitterPx * taper;
            }
            points[i][0] = clamp((float) x, width);
            points[i][1] = clamp((float) y, height);
        }
        points[0][0] = clamp(x1, width);
        points[0][1] = clamp(y1, height);
        points[n - 1][0] = clamp(x2, width);
        points[n - 1][1] = clamp(y2, height);
        return points;
    }

    static double easeInOutCubic(double t) {
        return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    }

    static final float PRESSURE_MIN = 0.45f;
    static final float PRESSURE_MAX = 0.75f;
    static final float PRESSURE_DRIFT = 0.04f;
    static final float TOUCH_MAJOR_MIN_PX = 36f;
    static final float TOUCH_MAJOR_MAX_PX = 56f;
    static final float TOUCH_DRIFT_PX = 3f;
    static final float TOUCH_MINOR_RATIO = 0.85f;

    static float[] contactBase(Random r) {
        return new float[] {
            PRESSURE_MIN + (float) r.nextDouble() * (PRESSURE_MAX - PRESSURE_MIN),
            TOUCH_MAJOR_MIN_PX + (float) r.nextDouble() * (TOUCH_MAJOR_MAX_PX - TOUCH_MAJOR_MIN_PX),
        };
    }

    static float[] contact(float[] base, Random r) {
        float pressure = base[0] + (float) ((r.nextDouble() * 2 - 1) * PRESSURE_DRIFT);
        float major = base[1] + (float) ((r.nextDouble() * 2 - 1) * TOUCH_DRIFT_PX);
        pressure = Math.max(0.05f, Math.min(1f, pressure));
        return new float[] {pressure, major, major * TOUCH_MINOR_RATIO};
    }
}
