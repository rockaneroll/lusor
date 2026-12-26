package com.lusor.agent;

final class HintText {
    private HintText() {}

    static String value(CharSequence text, boolean showingHint) {
        if (text == null) return null;
        return showingHint ? "" : text.toString();
    }

    static String hint(CharSequence text, boolean showingHint) {
        return text != null && showingHint ? text.toString() : null;
    }

    static String hint(CharSequence text, boolean showingHint, CharSequence declaredHint) {
        String shown = hint(text, showingHint);
        if (shown != null) return shown;
        return declaredHint == null || declaredHint.length() == 0 ? null : declaredHint.toString();
    }
}
