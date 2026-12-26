package com.lusor.agent;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

final class SrText {
    static final int TINY_PX = 4;
    static final int MAX_FOLD_CHARS = 300;
    static final int EDGE_SLACK_PX = 8;

    static final String CANDIDATE = "candidate";

    static final class Facts {
        boolean web;
        boolean offscreenFlag;
        boolean passesStandard;
        boolean emitted;
        int left;
        int top;
        int width;
        int height;
        int[] unclipped;
        String text;
        String desc;
    }

    private static final class Frame {
        final Frame parent;
        final boolean target;
        final int[] bounds;
        final int shownFrom;
        List<String> pending;

        Frame(Frame parent, boolean target, int[] bounds, int shownFrom) {
            this.parent = parent;
            this.target = target;
            this.bounds = bounds;
            this.shownFrom = shownFrom;
        }
    }

    private static final Frame PASS = new Frame(null, false, null, -1);

    private final boolean enabled;
    private final ArrayDeque<Frame> stack = new ArrayDeque<>();
    private final List<String> shown = new ArrayList<>();
    private Frame nearest;

    SrText(boolean enabled) { this.enabled = enabled; }

    String enter(Facts f) {
        if (!enabled) {
            stack.push(PASS);
            return f.emitted ? null : "sr_text_off";
        }
        if (f.emitted) {
            int[] b = {f.left, f.top, f.left + f.width, f.top + f.height};
            Frame fr = new Frame(nearest, f.passesStandard && blank(f.desc), b, shown.size());
            if (f.passesStandard) shown.add(norm(f.text) + "\n" + norm(f.desc));
            stack.push(fr);
            nearest = fr;
            return null;
        }
        stack.push(PASS);
        String why = reject(f, nearest);
        if (why != null) return why;
        if (nearest.pending == null) nearest.pending = new ArrayList<>();
        nearest.pending.add(text(f));
        return CANDIDATE;
    }

    String exit() {
        if (stack.isEmpty()) return null;
        Frame fr = stack.pop();
        if (fr == PASS) return null;
        nearest = fr.parent;
        if (fr.pending == null) return null;
        StringBuilder out = new StringBuilder();
        for (String t : fr.pending) {
            String n = norm(t);
            if (alreadyShown(n, fr.shownFrom) || norm(out.toString()).contains(n)) continue;
            int len = out.length() + (out.length() == 0 ? 0 : 2) + t.length();
            if (len > MAX_FOLD_CHARS) continue;
            if (out.length() > 0) out.append(", ");
            out.append(t);
        }
        return out.length() == 0 ? null : out.toString();
    }

    static String candidate(Facts f, int[] ancestor) {
        return reject(f, new Frame(null, true, ancestor, 0)) == null ? text(f) : null;
    }

    private static String reject(Facts f, Frame at) {
        if (f.emitted || f.passesStandard) return "emitted";
        if (!f.web) return "native";
        if (text(f) == null) return "no_text";
        if (f.offscreenFlag) {
            int[] u = f.unclipped;
            if (u == null) return "offscreen_no_unclipped";
            if (!tiny(u[2] - u[0], u[3] - u[1])) return "offscreen_not_tiny";
            if (at == null) return "no_ancestor";
            if (!at.target) return "ancestor_not_target";
            int[] a = at.bounds;
            if (a == null || u[0] < a[0] - EDGE_SLACK_PX || u[1] < a[1] - EDGE_SLACK_PX
                    || u[2] > a[2] + EDGE_SLACK_PX || u[3] > a[3] + EDGE_SLACK_PX) return "offscreen_outside_ancestor";
            return null;
        }
        if (!tiny(f.width, f.height)) return "not_tiny";
        if (at == null) return "no_ancestor";
        if (!at.target) return "ancestor_not_target";
        return null;
    }

    private static boolean tiny(int w, int h) {
        return Math.min(w, h) <= TINY_PX;
    }

    private static String text(Facts f) {
        String t = clean(f.text);
        return t != null ? t : clean(f.desc);
    }

    private boolean alreadyShown(String n, int from) {
        for (int i = from; i < shown.size(); i++) {
            if (shown.get(i).contains(n)) return true;
        }
        return false;
    }

    static String clean(String s) {
        if (s == null) return null;
        String c = s.trim().replaceAll("\\s+", " ");
        return c.isEmpty() ? null : c;
    }

    private static String norm(String s) {
        String c = clean(s);
        return c == null ? "" : c.toLowerCase(Locale.ROOT);
    }

    private static boolean blank(String s) {
        return s == null || s.trim().isEmpty();
    }
}
