package com.lusor.agent;

import java.util.Arrays;

final class FocusWait {

    interface Probe {
        int[] focusedBounds() throws Exception;
    }

    interface Clock {
        long nowMs();
    }

    interface Sleeper {
        void sleep(long ms);
    }

    enum Outcome {
        FOCUSED,
        TIMEOUT,
        UNAVAILABLE
    }

    static final class Result {
        final Outcome outcome;
        final long waitedMs;

        Result(Outcome outcome, long waitedMs) {
            this.outcome = outcome;
            this.waitedMs = waitedMs;
        }
    }

    static boolean tookFocus(int[] before, int[] now, float x, float y) {
        if (now == null || now.length != 4) return false;
        if (x >= now[0] && x < now[2] && y >= now[1] && y < now[3]) return true;
        return !Arrays.equals(before, now);
    }

    static Result await(Probe probe, Clock clock, Sleeper sleeper, int[] before, float x, float y,
                        long timeoutMs, long pollMs) {
        long start = clock.nowMs();
        while (true) {
            int[] now;
            try {
                now = probe.focusedBounds();
            } catch (Exception e) {
                return new Result(Outcome.UNAVAILABLE, clock.nowMs() - start);
            }
            long waited = clock.nowMs() - start;
            if (tookFocus(before, now, x, y)) return new Result(Outcome.FOCUSED, waited);
            if (waited >= timeoutMs) return new Result(Outcome.TIMEOUT, waited);
            sleeper.sleep(Math.min(pollMs, timeoutMs - waited));
        }
    }

    private FocusWait() {}
}
