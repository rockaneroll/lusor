package com.lusor.agent;

final class ScrollAxis {
    static final String HORIZONTAL = "horizontal";
    static final String VERTICAL = "vertical";
    static final int SCROLL_UP = 16908344, SCROLL_LEFT = 16908345, SCROLL_DOWN = 16908346, SCROLL_RIGHT = 16908347;
    static final int PAGE_UP = 16908358, PAGE_DOWN = 16908359, PAGE_LEFT = 16908360, PAGE_RIGHT = 16908361;

    private boolean horizontal;
    private boolean vertical;

    ScrollAxis actions(int[] ids) {
        if (ids == null) return this;
        for (int id : ids) {
            if (id == SCROLL_LEFT || id == SCROLL_RIGHT || id == PAGE_LEFT || id == PAGE_RIGHT) horizontal = true;
            else if (id == SCROLL_UP || id == SCROLL_DOWN || id == PAGE_UP || id == PAGE_DOWN) vertical = true;
        }
        return this;
    }

    ScrollAxis child(int l, int t, int r, int b, int cl, int ct, int cr, int cb, boolean visible) {
        if (visible || r <= l || b <= t) return this;
        if ((cl >= r || cr <= l) && Math.min(cb, b) - Math.max(ct, t) >= (b - t) / 2) horizontal = true;
        if ((ct >= b || cb <= t) && Math.min(cr, r) - Math.max(cl, l) >= (r - l) / 2) vertical = true;
        return this;
    }

    String axis() {
        return horizontal == vertical ? null : horizontal ? HORIZONTAL : VERTICAL;
    }
}
