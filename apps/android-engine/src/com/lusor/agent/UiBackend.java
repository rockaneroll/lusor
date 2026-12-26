package com.lusor.agent;

import org.json.JSONObject;

interface UiBackend {

    JSONObject capture(UiCapture.Opts opts) throws Exception;

    String focusedTextOrNull();

    int[] focusedFieldBounds() throws Exception;

    void noteGesture(long uptimeMs);

    boolean settleArm();

    boolean settle(long quietMs, long maxMs);

    boolean settle(long quietMs, long maxMs, String verb, long[] timing);
}
