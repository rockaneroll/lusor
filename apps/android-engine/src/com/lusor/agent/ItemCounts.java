package com.lusor.agent;

import java.util.LinkedHashMap;
import java.util.Map;

final class ItemCounts {
    static final int MAX = 8;

    static final ItemCounts SHARED = new ItemCounts();

    private final Map<String, long[]> byClass = new LinkedHashMap<>();

    private static String key(int windowId, String cls) { return windowId + "|" + cls; }

    synchronized void put(int windowId, String cls, int count, long atMs) { put(windowId, cls, count, -1, -1, atMs); }

    synchronized void put(int windowId, String cls, int count, int from, int to, long atMs) {
        if (windowId < 0 || cls == null || cls.isEmpty() || count <= 0) return;
        boolean range = from >= 0 && to >= from && to < count;
        String k = key(windowId, cls);
        byClass.remove(k);
        byClass.put(k, new long[] {count, atMs, range ? from : -1, range ? to : -1});
        while (byClass.size() > MAX) {
            String eldest = byClass.keySet().iterator().next();
            byClass.remove(eldest);
        }
    }

    synchronized void clear() { byClass.clear(); }

    synchronized int[] match(int[] windowIds, String[] classNames, boolean[] scrollable, long gestureAtMs) {
        int[][] e = entries(windowIds, classNames, scrollable, gestureAtMs);
        int[] out = new int[e.length];
        for (int i = 0; i < e.length; i++) out[i] = e[i][0];
        return out;
    }

    synchronized int[][] entries(int[] windowIds, String[] classNames, boolean[] scrollable, long gestureAtMs) {
        if (gestureAtMs > 0) byClass.values().removeIf((v) -> v[1] <= gestureAtMs);
        int[][] out = new int[classNames.length][];
        for (int i = 0; i < out.length; i++) out[i] = new int[] {0, -1, -1};
        Map<String, Integer> seen = new LinkedHashMap<>();
        for (int i = 0; i < classNames.length; i++) {
            if (scrollable[i] && classNames[i] != null) seen.merge(classNames[i], 1, Integer::sum);
        }
        for (int i = 0; i < classNames.length; i++) {
            if (!scrollable[i] || classNames[i] == null || windowIds[i] < 0 || seen.get(classNames[i]) != 1) continue;
            long[] v = byClass.get(key(windowIds[i], classNames[i]));
            if (v != null) out[i] = new int[] {(int) v[0], (int) v[2], (int) v[3]};
        }
        return out;
    }
}
