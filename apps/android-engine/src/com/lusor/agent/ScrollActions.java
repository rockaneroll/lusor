package com.lusor.agent;

final class ScrollActions {
    static final int SCROLL_FORWARD = 4096;
    static final int SCROLL_BACKWARD = 8192;
    static final int SCROLL_DOWN = 16908346;
    static final int SCROLL_UP = 16908344;

    final boolean forward;
    final boolean backward;

    private ScrollActions(boolean forward, boolean backward) {
        this.forward = forward;
        this.backward = backward;
    }

    static ScrollActions of(int[] actionIds) {
        if (actionIds == null) return null;
        boolean fwd = false, back = false;
        for (int id : actionIds) {
            if (id == SCROLL_FORWARD || id == SCROLL_DOWN) fwd = true;
            else if (id == SCROLL_BACKWARD || id == SCROLL_UP) back = true;
        }
        return new ScrollActions(fwd, back);
    }
}
