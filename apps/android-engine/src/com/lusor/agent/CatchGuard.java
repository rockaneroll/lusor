package com.lusor.agent;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

final class CatchGuard {

    private CatchGuard() {}

    static final float MARGIN_DP = 24f;

    static final String SKIP_TOGGLE = "end_on_toggle";
    static final String SKIP_CONTROL = "end_on_control";
    static final String SKIP_OVER_LIST = "end_on_overlay";
    static final String SKIP_OUTSIDE_LIST = "end_outside_list";
    static final String SKIP_UNREAD = "end_not_readable";

    private static final Pattern TOGGLE = Pattern.compile(
            "(?:Switch|SwitchCompat|SwitchMaterial|ToggleButton|CompoundButton|CheckBox|CheckedTextView|RadioButton)$");
    private static final Pattern CONTROL = Pattern.compile(
            "(?:EditText|AutoCompleteTextView|SearchView|Spinner|SeekBar|RatingBar|Slider|NumberPicker|DatePicker|TimePicker)$");
    private static final Pattern BUTTON = Pattern.compile("(?:Button|ImageButton|Chip)$");

    private static final int KIND_TOGGLE = 0;
    private static final int KIND_CONTROL = 1;
    private static final int KIND_OVER = 2;

    static final class Node {
        final int depth;
        final String cls;
        final float l, t, r, b;
        final boolean click, check, scroll, keyboard;

        Node(int depth, String cls, float l, float t, float r, float b,
                boolean click, boolean check, boolean scroll, boolean keyboard) {
            this.depth = depth;
            this.cls = cls == null ? "" : cls;
            this.l = l;
            this.t = t;
            this.r = r;
            this.b = b;
            this.click = click;
            this.check = check;
            this.scroll = scroll;
            this.keyboard = keyboard;
        }

        boolean empty() {
            return r <= l || b <= t;
        }

        boolean contains(float x, float y) {
            return x >= l && x <= r && y >= t && y <= b;
        }
    }

    static final class Verdict {
        final String skipReason;
        final float dx, dy;

        private Verdict(String skipReason, float dx, float dy) {
            this.skipReason = skipReason;
            this.dx = dx;
            this.dy = dy;
        }

        static Verdict skip(String reason) {
            return new Verdict(reason, 0, 0);
        }
    }

    static final class Screen {
        private final Node[] nodes;

        private Screen(Node[] nodes) {
            this.nodes = nodes;
        }

        static Screen of(Node[] nodes) {
            return new Screen(nodes.clone());
        }

        static Screen unreadable() {
            return new Screen(null);
        }

        Verdict check(float sx, float sy, float ex, float ey, float cx, float cy, float tx, float ty, float dp) {
            if (nodes == null) return Verdict.skip(SKIP_UNREAD);
            return judge(nodes, sx, sy, ex, ey, cx, cy, tx, ty, dp > 0 ? dp : 1f);
        }
    }

    private static Verdict judge(Node[] n, float sx, float sy, float ex, float ey,
            float cx, float cy, float tx, float ty, float dp) {
        int[] parent = parents(n);
        int li = -1;
        for (int i = 0; i < n.length; i++) {
            if (n[i].scroll && !n[i].empty() && n[i].contains(sx, sy) && (li < 0 || n[i].depth >= n[li].depth)) li = i;
        }
        if (li < 0) return Verdict.skip(SKIP_OUTSIDE_LIST);
        Node list = n[li];
        if (!list.contains(cx, cy) || !list.contains(tx, ty)) return Verdict.skip(SKIP_OUTSIDE_LIST);
        int end = li + 1;
        while (end < n.length && n[end].depth > list.depth) end++;

        boolean vertical = Math.abs(ey - sy) >= Math.abs(ex - sx);
        float m = MARGIN_DP * dp;
        float listLo = vertical ? list.l : list.t;
        float listHi = vertical ? list.r : list.b;
        float half = 0.5f * (listHi - listLo);
        List<float[]> cols = new ArrayList<>();
        List<float[]> fixed = new ArrayList<>();
        for (int i = li + 1; i < end; i++) {
            Node x = n[i];
            if (x.empty()) continue;
            float lo = vertical ? x.l : x.t;
            float hi = vertical ? x.r : x.b;
            boolean narrow = hi - lo < half;
            if (x.check || TOGGLE.matcher(x.cls).find()) {
                cols.add(new float[] {lo, hi, KIND_TOGGLE});
                if (!x.click) {
                    int row = toggledBy(n, parent, i, li);
                    if (row >= 0) {
                        Node r = n[row];
                        cols.add(new float[] {vertical ? r.l : r.t, vertical ? r.r : r.b, KIND_TOGGLE});
                    }
                }
            } else if (CONTROL.matcher(x.cls).find() || ((x.click || BUTTON.matcher(x.cls).find()) && narrow)) {
                cols.add(new float[] {lo, hi, KIND_CONTROL});
            }
        }
        for (int i = end; i < n.length; i++) {
            Node x = n[i];
            if (x.empty() || x.r < list.l || x.l > list.r || x.b < list.t || x.t > list.b) continue;
            if (x.keyboard || x.click || x.check || TOGGLE.matcher(x.cls).find() || CONTROL.matcher(x.cls).find()) {
                fixed.add(new float[] {x.l, x.t, x.r, x.b, KIND_OVER});
            }
        }

        float c0 = vertical ? cx : cy;
        int blocker = blocker(c0, cols, fixed, cx, cy, tx, ty, m);
        if (blocker < 0) return new Verdict(null, 0, 0);
        List<Float> cands = new ArrayList<>();
        for (float[] c : cols) {
            cands.add(c[0] - m - 1);
            cands.add(c[1] + m + 1);
        }
        for (float[] f : fixed) {
            cands.add((vertical ? f[0] : f[1]) - m - 1);
            cands.add((vertical ? f[2] : f[3]) + m + 1);
        }
        cands.sort((a, b) -> Float.compare(Math.abs(a - c0), Math.abs(b - c0)));
        for (float c : cands) {
            if (c < listLo || c > listHi) continue;
            float d = c - c0;
            if (blocker(c, cols, fixed, vertical ? cx + d : cx, vertical ? cy : cy + d,
                    vertical ? tx + d : tx, vertical ? ty : ty + d, m) < 0) {
                return new Verdict(null, vertical ? d : 0, vertical ? 0 : d);
            }
        }
        return Verdict.skip(blocker == KIND_TOGGLE ? SKIP_TOGGLE : blocker == KIND_CONTROL ? SKIP_CONTROL : SKIP_OVER_LIST);
    }

    private static int blocker(float c, List<float[]> cols, List<float[]> fixed,
            float cx, float cy, float tx, float ty, float m) {
        int worst = Integer.MAX_VALUE;
        for (float[] k : cols) {
            if (c >= k[0] - m && c <= k[1] + m) worst = Math.min(worst, (int) k[2]);
        }
        float l = Math.min(cx, tx) - m, r = Math.max(cx, tx) + m;
        float t = Math.min(cy, ty) - m, b = Math.max(cy, ty) + m;
        for (float[] f : fixed) {
            if (l <= f[2] && r >= f[0] && t <= f[3] && b >= f[1]) worst = Math.min(worst, (int) f[4]);
        }
        return worst == Integer.MAX_VALUE ? -1 : worst;
    }

    private static int toggledBy(Node[] n, int[] parent, int i, int li) {
        int item = -1;
        for (int a = parent[i]; a >= 0 && a != li; a = parent[a]) {
            if (n[a].click) return a;
            item = a;
        }
        return item;
    }

    private static int[] parents(Node[] n) {
        int[] p = new int[n.length];
        int[] stack = new int[n.length];
        int top = 0;
        for (int i = 0; i < n.length; i++) {
            while (top > 0 && n[stack[top - 1]].depth >= n[i].depth) top--;
            p[i] = top > 0 ? stack[top - 1] : -1;
            stack[top++] = i;
        }
        return p;
    }
}
