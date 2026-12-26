package com.lusor.agent;

/**
 * Pure two-stroke planner for accessibility held drags: travel to the target
 * point, then hold with a 1 px cross-axis wobble so the accessibility injector
 * emits MOVE samples and zeroes fling velocity before lift.
 */
public final class A11yHeldDragPlan {

    public static final float WOBBLE_PX = 1f;
    public static final long DEFAULT_SAMPLE_MS = 16L;

    private A11yHeldDragPlan() {}

    public static final class Stroke {
        public final float[] points;
        public final long durationMs;

        Stroke(float[] points, long durationMs) {
            this.points = points;
            this.durationMs = durationMs;
        }
    }

    public static final class Plan {
        public final Stroke travel;
        public final Stroke hold;

        Plan(Stroke travel, Stroke hold) {
            this.travel = travel;
            this.hold = hold;
        }

        public long liftMs() {
            return travel.durationMs + hold.durationMs;
        }
    }

    public static Plan plan(float x1, float y1, float x2, float y2, long durationMs, double holdMs,
            int width, int height, long sampleMs) {
        if (durationMs < 0 || durationMs > HeldDrag.MAX_DURATION_MS) {
            throw new IllegalArgumentException(
                    "duration_ms must be 1-" + HeldDrag.MAX_DURATION_MS + ", got " + durationMs);
        }
        if (Double.isInfinite(holdMs)) {
            throw new IllegalArgumentException("hold_ms must be finite");
        }
        long dur = durationMs == 0
                ? HeldDrag.DEFAULT_DURATION_MS
                : Math.max(durationMs, HeldDrag.MIN_DURATION_MS);
        double requestedHold = Double.isNaN(holdMs) ? HeldDrag.HOLD_MIN_MS : holdMs;
        long hold = (long) Math.min(Math.max(requestedHold, HeldDrag.HOLD_MIN_MS), HeldDrag.HOLD_MAX_MS);

        x1 = clamp(x1, width);
        y1 = clamp(y1, height);
        x2 = clamp(x2, width);
        y2 = clamp(y2, height);
        double len = Math.hypot(x2 - x1, y2 - y1);
        if (len < 1.0) {
            throw new IllegalArgumentException(
                    "start and end clamp to the same on-screen point; nothing injected");
        }

        x2 = Math.round(x2);
        y2 = Math.round(y2);
        double ux = (x2 - x1) / len;
        double uy = (y2 - y1) / len;
        float wx = Float.NaN;
        float wy = Float.NaN;
        double bestAlong = Double.MAX_VALUE;
        double bestAcross = -Double.MAX_VALUE;
        for (int dx = -1; dx <= 1; dx++) {
            for (int dy = -1; dy <= 1; dy++) {
                float cx = x2 + dx * WOBBLE_PX;
                float cy = y2 + dy * WOBBLE_PX;
                if ((dx == 0 && dy == 0) || clamp(cx, width) != cx || clamp(cy, height) != cy) {
                    continue;
                }
                double along = Math.abs(dx * ux + dy * uy);
                double across = -dx * uy + dy * ux;
                if (along < bestAlong - 1e-9 || (along < bestAlong + 1e-9 && across > bestAcross)) {
                    bestAlong = along;
                    bestAcross = across;
                    wx = cx;
                    wy = cy;
                }
            }
        }
        if (Float.isNaN(wx)) {
            throw new IllegalArgumentException(
                    "no on-screen pixel beside the end point to hold on; nothing injected");
        }

        long sample = sampleMs > 0 ? sampleMs : DEFAULT_SAMPLE_MS;
        int corners = (int) Math.max(2, 2 * ((hold + 2 * sample - 1) / (2 * sample)));
        while (corners > 2 && corners * sample > HeldDrag.HOLD_MAX_MS) {
            corners -= 2;
        }
        hold = corners * sample;
        float[] holdPoints = new float[2 * (corners + 1)];
        for (int k = 0; k <= corners; k++) {
            boolean off = (k & 1) == 1;
            holdPoints[2 * k] = off ? wx : x2;
            holdPoints[2 * k + 1] = off ? wy : y2;
        }
        return new Plan(new Stroke(new float[] {x1, y1, x2, y2}, dur), new Stroke(holdPoints, hold));
    }

    private static float clamp(float value, int size) {
        if (value < 0f) return 0f;
        return size > 0 && value > size - 1 ? size - 1 : value;
    }
}
