package com.lusor.agent;

final class EngineLog {

    private static volatile String tag = "[android-engine]";
    private static volatile String uiTag = "[android-engine-ui]";

    private EngineLog() {}

    static void setTags(String engineTag, String uiEngineTag) {
        if (engineTag != null && !engineTag.isEmpty()) tag = engineTag;
        if (uiEngineTag != null && !uiEngineTag.isEmpty()) uiTag = uiEngineTag;
    }

    static void log(String message) {
        System.err.println(tag + " " + message);
    }

    static void ui(String message) {
        System.err.println(uiTag + " " + message);
    }
}
