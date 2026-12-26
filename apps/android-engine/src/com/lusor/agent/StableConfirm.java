package com.lusor.agent;

import java.util.List;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

final class StableConfirm {

    interface Reader {
        String read(long budgetMs);
    }

    interface Gate {
        boolean loading();

        long lastEventAt();

        default long lastWindowsChangedAt() {
            return Long.MIN_VALUE;
        }

        default boolean pending(long budgetMs) {
            return false;
        }
    }

    interface Sleeper {
        void sleep(long ms);
    }

    private StableConfirm() {}

    static boolean imePending(Boolean editable, Supplier<List<SettleConfirmPolicy.Win>> windows) {
        if (Boolean.FALSE.equals(editable)) return false;
        List<SettleConfirmPolicy.Win> snapshot = windows.get();
        if (snapshot == null) return true;
        for (SettleConfirmPolicy.Win w : snapshot) {
            if (w.type == ImeWindows.TYPE_INPUT_METHOD && w.width > 0 && w.height > 0) return false;
        }
        return true;
    }

    static boolean windowMoving(List<SettleConfirmPolicy.Win> windows, int displayWidth, int displayHeight) {
        if (windows == null || displayWidth <= 0 || displayHeight <= 0) return true;
        for (SettleConfirmPolicy.Win w : windows) {
            if (w.type != SettleConfirmPolicy.TYPE_APPLICATION && w.type != ImeWindows.TYPE_INPUT_METHOD) continue;
            if (w.left < 0 || w.top < 0 || w.right > displayWidth || w.bottom > displayHeight) return true;
        }
        return false;
    }

    static boolean confirm(LongSupplier now, long deadline, long gapMs, long quietMs,
            Reader reader, Gate gate, Sleeper sleeper) {
        while (true) {
            if (now.getAsLong() >= deadline) return false;
            long since = now.getAsLong();
            if (gate.pending(deadline - since)) {
                if (!pause(now, deadline, gapMs, sleeper)) return false;
                continue;
            }
            String first = reader.read(deadline - now.getAsLong());
            if (!pause(now, deadline, gapMs, sleeper)) return false;
            if (first == null) continue;
            String second = reader.read(deadline - now.getAsLong());
            if (now.getAsLong() > deadline) return false;
            if (second == null || !first.equals(second)) continue;
            long last = gate.lastEventAt();
            if (!gate.loading() && last < since && gate.lastWindowsChangedAt() < since
                    && now.getAsLong() - last >= quietMs) return true;
        }
    }

    private static boolean pause(LongSupplier now, long deadline, long gapMs, Sleeper sleeper) {
        long rem = deadline - now.getAsLong();
        if (rem <= 0) return false;
        sleeper.sleep(Math.min(gapMs, rem));
        return now.getAsLong() < deadline;
    }
}
