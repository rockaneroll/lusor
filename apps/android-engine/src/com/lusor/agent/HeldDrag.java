package com.lusor.agent;

final class HeldDrag {

    private HeldDrag() {}

    static final long SETTLE_MS = 80;
    static final float FIRST_STEP_DP = 12f;
    static final long STEP_PAUSE_MS = 48;
    static final long HOLD_MIN_MS = 150;
    static final long HOLD_MAX_MS = 500;
    static final long DEFAULT_DURATION_MS = Gesture.DEFAULT_SWIPE_DURATION_MS;
    static final long MIN_DURATION_MS = 2 * SwipeCatch.STEP_MS;
    static final long MAX_DURATION_MS = Gesture.MAX_SWIPE_DURATION_MS;

    static final class Plan {
        final SwipeCatch.Event[] events;
        final long liftMs;
        final long holdMs;
        final float firstStepPx;

        Plan(SwipeCatch.Event[] events, long liftMs, long holdMs, float firstStepPx) {
            this.events = events;
            this.liftMs = liftMs;
            this.holdMs = holdMs;
            this.firstStepPx = firstStepPx;
        }
    }

    static final class Result {
        final Plan plan;
        final long lateMs;

        Result(Plan plan, long lateMs) {
            this.plan = plan;
            this.lateMs = lateMs;
        }
    }

    static Plan plan(float x1, float y1, float x2, float y2, long durationMs, double holdMs,
            float density, int width, int height) {
        if (durationMs < 0 || durationMs > MAX_DURATION_MS) {
            throw new IllegalArgumentException("duration_ms must be 0-" + MAX_DURATION_MS + ", got " + durationMs);
        }
        if (Double.isInfinite(holdMs)) {
            throw new IllegalArgumentException("hold_ms must be finite");
        }
        long dur = durationMs == 0 ? DEFAULT_DURATION_MS : Math.max(durationMs, MIN_DURATION_MS);
        long hold = Double.isNaN(holdMs) ? HOLD_MIN_MS
                : (long) Math.min(Math.max(holdMs, HOLD_MIN_MS), HOLD_MAX_MS);
        x1 = clamp(x1, width);
        y1 = clamp(y1, height);
        x2 = clamp(x2, width);
        y2 = clamp(y2, height);
        float dp = density > 0 ? density : 1f;
        double len = Math.hypot(x2 - x1, y2 - y1);
        if (len < 1) {
            throw new IllegalArgumentException("start and end clamp to the same on-screen point; nothing injected");
        }
        float step = (float) Math.min(FIRST_STEP_DP * dp, len / 2);
        float nx = (float) ((x2 - x1) / len);
        float ny = (float) ((y2 - y1) / len);
        float sx = x1 + nx * step;
        float sy = y1 + ny * step;

        java.util.ArrayList<SwipeCatch.Event> ev = new java.util.ArrayList<>();
        ev.add(new SwipeCatch.Event(SwipeCatch.DOWN, x1, y1, 0));
        long ts = SETTLE_MS;
        ev.add(new SwipeCatch.Event(SwipeCatch.MOVE, sx, sy, ts));
        ts += STEP_PAUSE_MS;
        long step8 = SwipeCatch.STEP_MS;
        for (long k = 1; (k - 1) * step8 < dur; k++) {
            long at = Math.min(k * step8, dur);
            float f = (float) at / (float) dur;
            ev.add(new SwipeCatch.Event(SwipeCatch.MOVE, sx + (x2 - sx) * f, sy + (y2 - sy) * f, ts + at));
        }
        long te = ts + dur;
        for (long h = step8; h <= hold; h += step8) {
            ev.add(new SwipeCatch.Event(SwipeCatch.MOVE, x2, y2, te + h));
        }
        long up = te + hold + 1;
        ev.add(new SwipeCatch.Event(SwipeCatch.UP, x2, y2, up));
        return new Plan(ev.toArray(new SwipeCatch.Event[0]), up, hold, step);
    }

    private static float clamp(float v, int size) {
        if (v < 0) return 0;
        return size > 0 && v > size - 1 ? size - 1 : v;
    }
}
