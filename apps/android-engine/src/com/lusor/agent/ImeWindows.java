package com.lusor.agent;

final class ImeWindows {
    static final int TYPE_INPUT_METHOD = 2;

    private ImeWindows() {}

    static int[] select(int[] types, int[][] bounds, boolean enabled) {
        if (!enabled || types == null || bounds == null) return new int[0];
        int[] tmp = new int[types.length];
        int n = 0;
        for (int i = types.length - 1; i >= 0; i--) {
            if (types[i] != TYPE_INPUT_METHOD || i >= bounds.length) continue;
            int[] b = bounds[i];
            if (b == null || b.length < 4 || b[2] <= b[0] || b[3] <= b[1]) continue;
            tmp[n++] = i;
        }
        int[] out = new int[n];
        System.arraycopy(tmp, 0, out, 0, n);
        return out;
    }
}
