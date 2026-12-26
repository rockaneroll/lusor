package com.lusor.agent;

final class SwipeCatch {

    private SwipeCatch() {}

    static final long REST_MS = 80;
    static final long STEP_MS = 8;
    static final long DEFAULT_DURATION_MS = Gesture.DEFAULT_SWIPE_DURATION_MS;
    static final long MIN_DURATION_MS = 2 * STEP_MS;
    static final long MAX_DURATION_MS = Gesture.MAX_SWIPE_DURATION_MS;
    static final long AFTER_MAX_MS = 300;
    static final long AFTER_DEFAULT_MS = 150;
    static final long HOLD_MIN_MS = 100;
    static final long HOLD_MAX_MS = 300;
    static final long HOLD_DEFAULT_MS = 150;
    static final float NUDGE_DP = 14f;
    static final long NUDGE_MS = 40;

    static final float TOUCH_SLOP_DP = 8f;
    static final String SKIP_NO_ROOM = "no_room";

    static final int DOWN = 0;
    static final int UP = 1;
    static final int MOVE = 2;

    static final class Event {
        final int action;
        final float x;
        final float y;
        final long atMs;

        Event(int action, float x, float y, long atMs) {
            this.action = action;
            this.x = x;
            this.y = y;
            this.atMs = atMs;
        }
    }

    static final class Plan {
        final Event[] events;
        final long liftMs;
        final long catchGapMs;
        final String skipReason;
        final float catchMovedPx;

        Plan(Event[] events, long liftMs, long catchGapMs, String skipReason, float catchMovedPx) {
            this.events = events;
            this.liftMs = liftMs;
            this.catchGapMs = catchGapMs;
            this.skipReason = skipReason;
            this.catchMovedPx = catchMovedPx;
        }

        long totalMs() {
            return events[events.length - 1].atMs;
        }
    }

    static final class Result {
        final Plan plan;
        final long lateMs;
        final long catchGapMs;

        Result(Plan plan, long lateMs, long catchGapMs) {
            this.plan = plan;
            this.lateMs = lateMs;
            this.catchGapMs = catchGapMs;
        }
    }

    static final int CANCEL = 3;

    interface Injector {
        long now();

        void sleep(long ms);

        boolean inject(int action, float x, float y, long downTime, long eventTime);
    }

    static final class Injected {
        final long lateMs;
        final long catchGapMs;

        Injected(long lateMs, long catchGapMs) {
            this.lateMs = lateMs;
            this.catchGapMs = catchGapMs;
        }
    }

    static Injected inject(Event[] events, Injector in) {
        long t0 = in.now() + 5;
        long down = -1;
        Event last = null;
        long late = 0;
        long upSent = -1;
        long upAtMs = 0;
        long gap = -1;
        try {
            for (Event e : events) {
                long at = upSent < 0 ? t0 + e.atMs : upSent + e.atMs - upAtMs;
                long now = in.now();
                if (at > now) {
                    in.sleep(at - now);
                    now = in.now();
                }
                late = Math.max(late, now - at);
                if (e.action == DOWN) down = at;
                if (!in.inject(e.action, e.x, e.y, down, at)) {
                    if (e.action == DOWN) down = -1;
                    throw new Gesture.InputRejected("swipe " + ACTION_NAMES[e.action]);
                }
                last = e;
                long sent = in.now();
                if (e.action == UP) {
                    down = -1;
                    upSent = sent;
                    upAtMs = e.atMs;
                } else if (e.action == DOWN && upSent >= 0 && gap < 0) {
                    gap = sent - upSent;
                }
            }
        } finally {
            if (down >= 0 && last != null) {
                try {
                    in.inject(CANCEL, last.x, last.y, down, in.now());
                } catch (RuntimeException ignored) {
                }
            }
        }
        return new Injected(late, gap);
    }

    private static final String[] ACTION_NAMES = {"ACTION_DOWN", "ACTION_UP", "ACTION_MOVE"};

    static Plan plan(float x1, float y1, float x2, float y2, long durationMs,
            double catchAfterMs, double catchHoldMs, double catchBackPx,
            float density, int width, int height, CatchGuard.Screen screen) {
        if (durationMs < 0 || durationMs > MAX_DURATION_MS) {
            throw new IllegalArgumentException("duration_ms must be 0-" + MAX_DURATION_MS + ", got " + durationMs);
        }
        if (Double.isInfinite(catchAfterMs) || Double.isInfinite(catchHoldMs) || Double.isInfinite(catchBackPx)) {
            throw new IllegalArgumentException("catch parameters must be finite");
        }
        long dur = durationMs == 0 ? DEFAULT_DURATION_MS : Math.max(durationMs, MIN_DURATION_MS);
        long after = Double.isNaN(catchAfterMs) ? AFTER_DEFAULT_MS
                : (long) Math.min(Math.max(catchAfterMs, 0), AFTER_MAX_MS);
        long hold = Double.isNaN(catchHoldMs) ? HOLD_DEFAULT_MS
                : (long) Math.min(Math.max(catchHoldMs, HOLD_MIN_MS), HOLD_MAX_MS);

        x1 = clamp(x1, width);
        y1 = clamp(y1, height);
        x2 = clamp(x2, width);
        y2 = clamp(y2, height);
        float dp = density > 0 ? density : 1f;
        double len = Math.hypot(x2 - x1, y2 - y1);
        if (len < TOUCH_SLOP_DP * dp) {
            throw new IllegalArgumentException("start and end clamp to on-screen points under "
                    + (int) TOUCH_SLOP_DP + " dp apart; nothing injected");
        }
        java.util.ArrayList<Event> ev = new java.util.ArrayList<>();
        long lift = stroke(ev, 0, x1, y1, x2, y2, REST_MS, dur, 0);

        float nx = (float) ((x2 - x1) / len);
        float ny = (float) ((y2 - y1) / len);
        double back = Double.isNaN(catchBackPx) ? 0 : Math.min(Math.max(catchBackPx, 0), len);
        float cx = clamp((float) (x2 - nx * back), width);
        float cy = clamp((float) (y2 - ny * back), height);
        float nudge = NUDGE_DP * dp;
        float tx = clamp(cx + nx * nudge, width);
        float ty = clamp(cy + ny * nudge, height);
        if (Math.hypot(tx - cx, ty - cy) < nudge - 0.5f) {
            tx = clamp(cx - nx * nudge, width);
            ty = clamp(cy - ny * nudge, height);
            if (Math.hypot(tx - cx, ty - cy) < nudge - 0.5f) {
                return new Plan(ev.toArray(new Event[0]), lift, -1, SKIP_NO_ROOM, 0);
            }
        }
        CatchGuard.Verdict v = screen.check(x1, y1, x2, y2, cx, cy, tx, ty, dp);
        if (v.skipReason != null) return new Plan(ev.toArray(new Event[0]), lift, -1, v.skipReason, 0);
        stroke(ev, lift + after, cx + v.dx, cy + v.dy, tx + v.dx, ty + v.dy, 0, NUDGE_MS, hold - NUDGE_MS);
        return new Plan(ev.toArray(new Event[0]), lift, after, null, (float) Math.hypot(v.dx, v.dy));
    }

    private static long stroke(java.util.List<Event> ev, long t, float x1, float y1, float x2, float y2,
            long restMs, long durMs, long holdMs) {
        ev.add(new Event(DOWN, x1, y1, t));
        long ts = t + restMs;
        for (long k = 1; (k - 1) * STEP_MS < durMs; k++) {
            long at = Math.min(k * STEP_MS, durMs);
            float f = (float) at / (float) durMs;
            ev.add(new Event(MOVE, x1 + (x2 - x1) * f, y1 + (y2 - y1) * f, ts + at));
        }
        long te = ts + durMs;
        for (long h = STEP_MS; h <= holdMs; h += STEP_MS) ev.add(new Event(MOVE, x2, y2, te + h));
        long up = te + Math.max(holdMs, 0) + 1;
        ev.add(new Event(UP, x2, y2, up));
        return up;
    }

    private static float clamp(float v, int size) {
        if (v < 0) return 0;
        return size > 0 && v > size - 1 ? size - 1 : v;
    }
}
