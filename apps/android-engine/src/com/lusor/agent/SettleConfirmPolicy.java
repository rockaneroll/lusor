package com.lusor.agent;

import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

final class SettleConfirmPolicy {

    /** {@code AccessibilityWindowInfo.TYPE_APPLICATION}; popup menus and dialogs share it with activities. */
    static final int TYPE_APPLICATION = 1;
    /** A window at least this share (percent) of the largest extent in both axes is "full screen". */
    static final int FULL_SCREEN_PERCENT = 90;

    static final class Win {
        final int id;
        final int type;
        /** Bounds in screen. */
        final int left;
        final int top;
        final int right;
        final int bottom;
        final int width;
        final int height;

        Win(int id, int type, int left, int top, int right, int bottom) {
            this.id = id;
            this.type = type;
            this.left = left;
            this.top = top;
            this.right = right;
            this.bottom = bottom;
            this.width = right - left;
            this.height = bottom - top;
        }
    }

    private SettleConfirmPolicy() {}

    enum Outcome {
        CONFIRM,
        SETTLED,
        RETRY
    }

    enum Reason {
        TREE_UNREADABLE, NO_BEFORE, NO_AFTER, NEW_SMALL_WINDOW, NONE;

        boolean unknown() {
            return this == TREE_UNREADABLE || this == NO_BEFORE || this == NO_AFTER;
        }

        String tag() {
            return name().toLowerCase(java.util.Locale.ROOT);
        }
    }

    static boolean needsConfirm(boolean treeReadable, List<Win> before, List<Win> after) {
        return confirmReason(treeReadable, before, after) != Reason.NONE;
    }

    static Reason confirmReason(boolean treeReadable, List<Win> before, List<Win> after) {
        if (!treeReadable) return Reason.TREE_UNREADABLE;
        if (before == null || before.isEmpty()) return Reason.NO_BEFORE;
        if (after == null || after.isEmpty()) return Reason.NO_AFTER;
        int[] max = maxExtent(before, after);
        Set<Integer> known = new HashSet<>();
        for (Win w : before) known.add(w.id);
        for (Win w : after) {
            if (w.type != TYPE_APPLICATION || known.contains(w.id)) continue;
            boolean fullScreen = w.width * 100L >= (long) max[0] * FULL_SCREEN_PERCENT
                    && w.height * 100L >= (long) max[1] * FULL_SCREEN_PERCENT;
            if (!fullScreen) return Reason.NEW_SMALL_WINDOW;
        }
        return Reason.NONE;
    }

    private static int[] maxExtent(List<Win> before, List<Win> after) {
        int maxW = 0;
        int maxH = 0;
        for (List<Win> l : Arrays.asList(before, after)) {
            if (l == null) continue;
            for (Win w : l) {
                maxW = Math.max(maxW, w.width);
                maxH = Math.max(maxH, w.height);
            }
        }
        return new int[] {maxW, maxH};
    }

    static String describe(boolean treeReadable, List<Win> before, List<Win> after) {
        StringBuilder sb = new StringBuilder();
        int[] max = maxExtent(before, after);
        sb.append("reason=").append(confirmReason(treeReadable, before, after).tag())
                .append(" before=").append(before == null ? -1 : before.size())
                .append(" after=").append(after == null ? -1 : after.size())
                .append(" max=").append(max[0]).append('x').append(max[1]).append(" new=");
        Set<Integer> known = new HashSet<>();
        if (before != null) for (Win w : before) known.add(w.id);
        int n = 0;
        if (after != null) {
            for (Win w : after) {
                if (w.type != TYPE_APPLICATION || known.contains(w.id)) continue;
                if (n++ == 3) break;
                if (n > 1) sb.append(',');
                sb.append(w.id).append(':').append(w.type).append(':').append(w.width).append('x').append(w.height);
            }
        }
        if (n == 0) sb.append('-');
        return sb.toString();
    }

    static final long CONFIRM_CAP_MS = 150;
    static final long CONFIRM_READ_BUDGET_MS = 100;

    static long confirmDeadline(boolean capped, long deadline, long quietAt) {
        return capped ? Math.min(deadline, quietAt + CONFIRM_CAP_MS + CONFIRM_READ_BUDGET_MS) : deadline;
    }

    static Outcome resolve(boolean treeReadable, List<Win> before, List<Win> after,
            boolean loading, long lastEventAt, long classifiedAt, long now, long deadline) {
        return resolve(treeReadable, before, after, false, loading, lastEventAt, classifiedAt, now, deadline);
    }

    static Outcome resolve(boolean treeReadable, List<Win> before, List<Win> after, boolean unknownQuiet,
            boolean loading, long lastEventAt, long classifiedAt, long now, long deadline) {
        return resolve(treeReadable, before, after, unknownQuiet, loading, lastEventAt, Long.MIN_VALUE, classifiedAt, now, deadline);
    }

    static Outcome resolve(boolean treeReadable, List<Win> before, List<Win> after, boolean unknownQuiet,
            boolean loading, long lastEventAt, long lastWindowsChangedAt, long classifiedAt, long now, long deadline) {
        return resolve(treeReadable, before, after, unknownQuiet, loading, lastEventAt, lastWindowsChangedAt, 0,
                classifiedAt, now, deadline);
    }

    static final int MAX_WINDOW_RETRIES = 2;

    static boolean windowOnlyRetry(boolean loading, long lastEventAt, long lastWindowsChangedAt, long classifiedAt,
            long now, long deadline) {
        return !loading && lastEventAt < classifiedAt && now <= deadline && lastWindowsChangedAt >= classifiedAt;
    }

    static Outcome resolve(boolean treeReadable, List<Win> before, List<Win> after, boolean unknownQuiet,
            boolean loading, long lastEventAt, long lastWindowsChangedAt, int windowRetries, long classifiedAt,
            long now, long deadline) {
        Reason reason = confirmReason(treeReadable, before, after);
        if (reason != Reason.NONE && !(unknownQuiet && reason.unknown())) return Outcome.CONFIRM;
        if (windowOnlyRetry(loading, lastEventAt, lastWindowsChangedAt, classifiedAt, now, deadline)) {
            return windowRetries >= MAX_WINDOW_RETRIES || now >= deadline ? Outcome.CONFIRM : Outcome.RETRY;
        }
        if (!loading && lastEventAt < classifiedAt && now <= deadline) return Outcome.SETTLED;
        return now >= deadline ? Outcome.CONFIRM : Outcome.RETRY;
    }
}
