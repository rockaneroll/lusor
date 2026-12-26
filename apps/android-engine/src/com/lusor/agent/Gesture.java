package com.lusor.agent;

final class Gesture {

    private Gesture() {}

    static final long SWIPE_STEP_MS = 16;
    static final long DEFAULT_SWIPE_DURATION_MS = 300;
    static final long MAX_SWIPE_DURATION_MS = 5_000;

    interface Pointer {
        boolean down(float x, float y);

        boolean move(float x, float y);

        boolean up(float x, float y);

        boolean cancel(float x, float y);

        void sleep(long ms) throws InterruptedException;

        long now();
    }

    interface Key {
        boolean down();

        boolean up();

        boolean cancel();
    }

    static final class InputRejected extends IllegalStateException {
        InputRejected(String event) {
            super("input rejected: the input system did not accept the " + event
                    + " event (injectInputEvent returned false)");
        }
    }

    static void tap(Pointer p, float x, float y, long holdMs) throws InterruptedException {
        stroke(p, x, y, x, y, s -> p.sleep(holdMs));
    }

    static void swipe(Pointer p, float[][] path, long durationMs) throws InterruptedException {
        if (durationMs < 0 || durationMs > MAX_SWIPE_DURATION_MS) {
            throw new IllegalArgumentException("duration_ms must be 0-" + MAX_SWIPE_DURATION_MS + ", got " + durationMs);
        }
        int last = path.length - 1;
        stroke(p, path[0][0], path[0][1], path[last][0], path[last][1], s -> {
            long start = p.now();
            for (int i = 1; i < last; i++) {
                long wait = start + (durationMs * i) / last - p.now();
                if (wait > 0) p.sleep(wait);
                s.move(path[i][0], path[i][1]);
            }
            long wait = start + durationMs - p.now();
            if (wait > 0) p.sleep(wait);
        });
    }

    static void linearSwipe(Pointer p, float x1, float y1, float x2, float y2, long durationMs)
            throws InterruptedException {
        if (durationMs < 0 || durationMs > MAX_SWIPE_DURATION_MS) {
            throw new IllegalArgumentException("duration_ms must be 0-" + MAX_SWIPE_DURATION_MS + ", got " + durationMs);
        }
        long duration = durationMs == 0 ? DEFAULT_SWIPE_DURATION_MS : durationMs;
        stroke(p, x1, y1, x2, y2, s -> {
            long start = p.now();
            while (true) {
                float t = Math.min(1.0f, (float) (p.now() - start) / (float) duration);
                s.move(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
                if (t >= 1.0f) return;
                p.sleep(SWIPE_STEP_MS);
            }
        });
    }

    static void press(Key k) {
        if (!k.down()) {
            quietly(k::cancel);
            throw new InputRejected("key DOWN");
        }
        boolean released = false;
        try {
            released = k.up();
        } finally {
            if (!released) quietly(k::cancel);
        }
        if (!released) throw new InputRejected("key UP");
    }

    private interface Moves {
        void run(Stroke s) throws InterruptedException;
    }

    private static final class Stroke {
        private final Pointer p;
        float x;
        float y;

        Stroke(Pointer p, float x, float y) {
            this.p = p;
            this.x = x;
            this.y = y;
        }

        void move(float nx, float ny) {
            x = nx;
            y = ny;
            if (!p.move(nx, ny)) throw new InputRejected("touch MOVE");
        }
    }

    private static void stroke(Pointer p, float x0, float y0, float x1, float y1, Moves moves)
            throws InterruptedException {
        if (!p.down(x0, y0)) {
            quietly(() -> p.cancel(x0, y0));
            throw new InputRejected("touch DOWN");
        }
        Stroke s = new Stroke(p, x0, y0);
        boolean released = false;
        boolean upSent = false;
        try {
            moves.run(s);
            s.x = x1;
            s.y = y1;
            upSent = true;
            if (!p.up(x1, y1)) throw new InputRejected("touch UP");
            released = true;
        } finally {
            if (!released) release(p, s.x, s.y, upSent);
        }
    }

    /** A cancel whose result says nothing: after a rejected DOWN or UP, or a key UP that threw. */
    private static void quietly(java.util.function.BooleanSupplier cancel) {
        try {
            cancel.getAsBoolean();
        } catch (RuntimeException ignored) {
        }
    }

    private static void release(Pointer p, float x, float y, boolean upSent) {
        if (!upSent) {
            try {
                if (p.up(x, y)) return;
            } catch (Throwable upFailed) {
            }
        }
        try {
            if (!p.cancel(x, y)) {
                EngineLog.log("gesture: ACTION_CANCEL rejected; pointer may be stuck");
            }
        } catch (Throwable cancelFailed) {
            EngineLog.log("gesture: pointer release failed: "
                    + cancelFailed.getClass().getSimpleName());
        }
    }
}
