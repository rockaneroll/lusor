package com.lusor.agent;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

final class SrDebug {
    static final int MAX_PRIMARY = 40;
    static final int MAX_OTHER = 10;
    static final int MAX_TEXT = 80;

    private final Consumer<String> log;
    private final List<String> primary = new ArrayList<>();
    private final List<String> other = new ArrayList<>();
    private int dropped;
    private int outside;
    private int overflow;

    SrDebug(Consumer<String> log) { this.log = log; }

    void node(SrText.Facts f, String why, String stableId, String cls, boolean visible, int depth, int screenW, int screenH) {
        String text = SrText.clean(f.text);
        if (text == null) text = SrText.clean(f.desc);
        if (text == null || !f.web) return;
        boolean tiny = Math.min(f.width, f.height) <= SrText.TINY_PX;
        if (why == null) {
            if (!f.passesStandard || !(tiny || f.offscreenFlag)) return;
            add(primary, MAX_PRIMARY, line(f.offscreenFlag ? "emitted_offscreen" : "emitted_tiny", f, stableId, cls, visible, depth, text));
            return;
        }
        dropped++;
        int[] u = f.unclipped;
        if (u != null && (u[2] <= 0 || u[3] <= 0 || u[0] >= screenW || u[1] >= screenH)) {
            outside++;
            return;
        }
        String l = line(why, f, stableId, cls, visible, depth, text);
        if (tiny || f.offscreenFlag) add(primary, MAX_PRIMARY, l);
        else add(other, MAX_OTHER, l);
    }

    void fold(String stableId, String desc) {
        add(primary, MAX_PRIMARY, "sr_debug fold id=" + stableId + " desc=\"" + cut(desc) + "\"");
    }

    void flush(int screenW, int screenH) {
        log.accept("sr_debug capture screen=" + screenW + "x" + screenH + " dropped_text=" + dropped
                + " outside_screen=" + outside + " lines=" + (primary.size() + other.size()) + " overflow=" + overflow);
        for (String l : primary) log.accept(l);
        for (String l : other) log.accept(l);
    }

    private void add(List<String> to, int max, String l) {
        if (to.size() < max) to.add(l);
        else overflow++;
    }

    private static String line(String why, SrText.Facts f, String stableId, String cls, boolean visible, int depth, String text) {
        int[] u = f.unclipped;
        return "sr_debug " + why + " id=" + (stableId == null ? "-" : stableId) + " d=" + depth
                + " cls=" + shortName(cls)
                + " b=[" + f.left + "," + f.top + "," + (f.left + f.width) + "," + (f.top + f.height) + "]"
                + " uc=" + (u == null ? "-" : "[" + u[0] + "," + u[1] + "," + u[2] + "," + u[3] + "]")
                + " off=" + (f.offscreenFlag ? 1 : 0) + " vis=" + (visible ? 1 : 0)
                + " text=\"" + cut(text) + "\"";
    }

    private static String shortName(String cls) {
        if (cls == null || cls.isEmpty()) return "-";
        return cls.substring(cls.lastIndexOf('.') + 1);
    }

    static String cut(String s) {
        String c = s.replace('\n', ' ').replace('\r', ' ').replace('"', '\'');
        return c.length() <= MAX_TEXT ? c : c.substring(0, MAX_TEXT) + "...";
    }
}
