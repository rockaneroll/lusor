package com.lusor.agent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Set;

final class SecretRedactor {

    private static final String MASK = "[REDACTED]";
    private static final int MAX_VALUES = 1024;

    private final ArrayDeque<String> ordered = new ArrayDeque<>();
    private final Set<String> values = new HashSet<>();

    synchronized boolean remember(String value) {
        if (value == null || value.isEmpty()) return false;
        if (values.contains(value)) return true;
        if (ordered.size() >= MAX_VALUES) return false;
        ordered.addLast(value);
        values.add(value);
        return true;
    }

    synchronized String redact(String value) {
        if (value == null || value.isEmpty()) return value;
        String redacted = value;
        List<String> longestFirst = new ArrayList<>(ordered);
        longestFirst.sort((left, right) -> Integer.compare(right.length(), left.length()));
        for (String secret : longestFirst) {
            if (redacted.contains(secret)) redacted = redacted.replace(secret, MASK);
        }
        return redacted;
    }

    void redact(JSONObject object) {
        if (object == null) return;
        Iterator<String> keys = object.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            try {
                object.put(key, redactValue(object.opt(key)));
            } catch (Exception ignored) {
                try { object.put(key, MASK); } catch (Exception ignoredAgain) {}
            }
        }
    }

    private Object redactValue(Object value) {
        if (value instanceof String) return redact((String) value);
        if (value instanceof JSONObject) {
            redact((JSONObject) value);
            return value;
        }
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            for (int i = 0; i < array.length(); i++) {
                try { array.put(i, redactValue(array.opt(i))); }
                catch (Exception ignored) {
                    try { array.put(i, MASK); } catch (Exception ignoredAgain) {}
                }
            }
        }
        return value;
    }
}
