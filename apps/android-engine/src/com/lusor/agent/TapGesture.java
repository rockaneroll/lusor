package com.lusor.agent;

final class TapGesture {

    static final int MAX_COUNT = 10;
    static final long DEFAULT_INTERVAL_MS = 120;
    static final long MIN_INTERVAL_MS = 40;
    static final long MAX_INTERVAL_MS = 500;
    static final long MIN_HOLD_MS = 300;
    static final long MAX_HOLD_MS = 3000;

    final int count;
    final long intervalMs;
    final long holdMs;

    private TapGesture(int count, long intervalMs, long holdMs) {
        this.count = count;
        this.intervalMs = intervalMs;
        this.holdMs = holdMs;
    }

    static final TapGesture SINGLE = new TapGesture(1, DEFAULT_INTERVAL_MS, 0);

    static TapGesture of(Double count, Double intervalMs, Double holdMs) {
        long c = integer("count", count, 1, MAX_COUNT, 1);
        long i = integer("interval_ms", intervalMs, MIN_INTERVAL_MS, MAX_INTERVAL_MS, DEFAULT_INTERVAL_MS);
        long h = integer("hold_ms", holdMs, MIN_HOLD_MS, MAX_HOLD_MS, 0);
        if (h > 0 && c > 1) {
            throw new IllegalArgumentException("hold_ms is a single long press; it cannot be combined with count > 1");
        }
        return new TapGesture((int) c, i, h);
    }

    private static long integer(String key, Double value, long min, long max, long absent) {
        if (value == null) return absent;
        double v = value;
        if (Double.isNaN(v) || v != Math.rint(v) || v < min || v > max) {
            throw new IllegalArgumentException(key + " must be an integer " + min + "-" + max + ", got " + value);
        }
        return (long) v;
    }

    String describe() {
        if (holdMs > 0) return "long press " + holdMs + "ms";
        if (count > 1) return count + " taps " + intervalMs + "ms apart";
        return "tap";
    }
}
