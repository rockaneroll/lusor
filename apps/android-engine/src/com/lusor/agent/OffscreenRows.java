package com.lusor.agent;

import java.util.ArrayDeque;
import java.util.HashSet;

final class OffscreenRows {
    static final int MAX_ROWS = 300;
    static final int MAX_NODES = 900;
    static final int NO_COLL = Integer.MIN_VALUE;

    static final class Facts {
        boolean web;
        boolean offscreenFlag;
        Integer unclippedBottom;
        int top;
        boolean hasText;
        int itemRow = -1;
        int collRows = NO_COLL;
        boolean passesStandard;
    }

    static final class Decision {
        boolean keepOffscreen;
        boolean container;
        boolean hasRow;
        int rowIndex;
        int rowCount;
        String list;
    }

    private static final class Frame {
        final int count;
        String list;
        final int row;
        Frame(int count, String list, int row) { this.count = count; this.list = list; this.row = row; }
    }

    private static final Frame NONE = new Frame(0, null, -1);

    private final boolean enabled;
    private final ArrayDeque<Frame> stack = new ArrayDeque<>();
    private final HashSet<String> rows = new HashSet<>();
    private int nodes = 0;

    OffscreenRows(boolean enabled) { this.enabled = enabled; }

    static boolean usableRect(int top, Integer unclippedBottom) {
        return unclippedBottom != null && unclippedBottom > top;
    }

    Decision enter(Facts f) {
        Frame cur = stack.isEmpty() ? NONE : stack.peek();
        Decision d = new Decision();
        if (!enabled) {
            stack.push(cur);
            return d;
        }
        Frame next = cur;
        if (f.collRows != NO_COLL) {
            next = new Frame(Math.max(0, f.collRows), null, -1);
            d.container = true;
        } else if (f.itemRow >= 0) {
            next = cur.list != null && (cur.count <= 0 || f.itemRow < cur.count) ? new Frame(cur.count, cur.list, f.itemRow) : new Frame(cur.count, cur.list, -1);
        }
        stack.push(next);
        if (!d.container && next.row >= 0 && next.list != null) {
            d.hasRow = true;
            d.rowIndex = next.row;
            d.rowCount = next.count;
            d.list = next.list;
        }
        if (f.web && !f.passesStandard && f.offscreenFlag && usableRect(f.top, f.unclippedBottom)) {
            boolean wanted = d.container || (d.hasRow && (f.hasText || f.itemRow >= 0));
            if (wanted && nodes < MAX_NODES) {
                if (d.container) {
                    d.keepOffscreen = true;
                } else {
                    String key = d.list + "#" + d.rowIndex;
                    if (rows.contains(key) || rows.size() < MAX_ROWS) {
                        rows.add(key);
                        d.keepOffscreen = true;
                    }
                }
                if (d.keepOffscreen) nodes++;
            }
        }
        return d;
    }

    void listEmitted(String stableId) {
        Frame top = stack.peek();
        if (top != null && top != NONE && top.row < 0 && top.list == null) top.list = stableId;
    }

    void exit() {
        if (!stack.isEmpty()) stack.pop();
    }

    int offscreenNodes() { return nodes; }

    int offscreenRows() { return rows.size(); }
}
