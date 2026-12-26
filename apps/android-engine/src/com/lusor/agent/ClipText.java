package com.lusor.agent;

import java.nio.charset.StandardCharsets;
import java.util.Base64;

final class ClipText {

    private static final String PREFIX = "text:";
    private static final String CALLING_PACKAGE = "com.android.shell";

    private ClipText() {}

    static String frame(CharSequence text) {
        String s = text == null ? "" : text.toString();
        return PREFIX + Base64.getEncoder().encodeToString(s.getBytes(StandardCharsets.UTF_8));
    }

    static String decode(String base64) {
        return new String(Base64.getDecoder().decode(base64), StandardCharsets.UTF_8);
    }

    /**
     * {@code IClipboard}'s parameter list grows by release: {@code (pkg)}, then a user id, an
     * attribution tag (12) and a device id (14). Filled by type: the package, no tag, user 0,
     * the default device 0, and the clip.
     */
    static Object[] args(Class<?>[] types, Object clip) {
        Object[] values = new Object[types.length];
        int strings = 0;
        for (int i = 0; i < types.length; i++) {
            if (types[i] == String.class) values[i] = strings++ == 0 ? CALLING_PACKAGE : null;
            else if (types[i] == int.class) values[i] = 0;
            else if (types[i].isInstance(clip)) values[i] = clip;
        }
        return values;
    }
}
