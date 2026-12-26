package com.lusor.agent;

final class DrawingOrder {
    private DrawingOrder() {}

    static Integer of(int raw, boolean parentEmitted) {
        return parentEmitted && raw > 0 ? raw : null;
    }
}
