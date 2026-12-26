package com.lusor.agent;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

final class DebugFlags {

    static final int NO_OVERLAY = 1;
    static final int NO_SETTLE_CONFIRM = 2;
    static final int NO_ARM_SNAPSHOT = 4;
    static final int OVERLAY_ON_WINDOW_EVENT = 8;
    static final int CONFIRM_UNKNOWN_QUIET = 16;
    static final int CONFIRM_CAP_150 = 32;
    static final int INTERACTIVE_WINDOWS = 64;
    static final int NO_INTERACTIVE_WINDOWS = 128;
    static final int SR_DEBUG = 256;
    static final int A11Y_TOOL = 512;
    static final int A11Y_TOUCH_EXPLORE = 1024;
    static final long RECHECK_MS = 1_000;

    private static final String[] NAMES = {"no_overlay", "no_settle_confirm", "no_arm_snapshot", "overlay_on_window_event",
        "confirm_unknown_quiet", "confirm_cap_150", "interactive_windows", "no_interactive_windows", "sr_debug", "a11y_tool",
        "a11y_touch_explore"};

    static int parse(String text) {
        if (text == null) return 0;
        int flags = 0;
        for (String line : text.split("\\r?\\n")) {
            String t = line.trim();
            for (int i = 0; i < NAMES.length; i++) {
                if (t.equals(NAMES[i])) flags |= 1 << i;
            }
        }
        return flags;
    }

    static boolean interactiveWindows(int flags) {
        return (flags & NO_INTERACTIVE_WINDOWS) == 0;
    }

    static int serviceFlags(int flags) {
        int f = interactiveWindows(flags) ? 0x40  : 0;
        if ((flags & A11Y_TOOL) != 0) {
            f |= 0x2  | 0x8 ;
        }
        if ((flags & A11Y_TOUCH_EXPLORE) != 0) f |= 0x4 ;
        return f;
    }

    static int feedbackTypes(int flags) {
        return (flags & (A11Y_TOOL | A11Y_TOUCH_EXPLORE)) != 0 ? 0x1  : 0;
    }

    static boolean accessibilityTool(int flags) {
        return (flags & (A11Y_TOOL | A11Y_TOUCH_EXPLORE)) != 0;
    }

    static String describe(int flags) {
        if (flags == 0) return "none";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < NAMES.length; i++) {
            if ((flags & (1 << i)) != 0) sb.append(sb.length() == 0 ? "" : ",").append(NAMES[i]);
        }
        return sb.toString();
    }

    private final Supplier<String> reader;
    private final LongSupplier clock;
    private final Consumer<String> logger;
    private long checkedAt = Long.MIN_VALUE;
    private int flags;
    private boolean logged;

    DebugFlags(Supplier<String> reader, LongSupplier clock, Consumer<String> logger) {
        this.reader = reader;
        this.clock = clock;
        this.logger = logger;
    }

    synchronized int get() {
        long now = clock.getAsLong();
        if (checkedAt != Long.MIN_VALUE && now - checkedAt < RECHECK_MS) return flags;
        checkedAt = now;
        int next;
        try {
            next = parse(reader.get());
        } catch (Throwable t) {
            next = 0;
        }
        if (next != flags || (!logged && next != 0)) {
            logger.accept("debug flags: " + describe(next));
            logged = true;
        }
        flags = next;
        return next;
    }

    private static volatile DebugFlags shared;

    static void enableFileReader(String path) {
        if (path == null || path.isEmpty()) {
            shared = null;
            return;
        }
        final String target = path;
        shared = new DebugFlags(
                () -> readFile(target),
                () -> System.nanoTime() / 1_000_000,
                EngineLog::ui);
    }

    static int current() {
        DebugFlags active = shared;
        return active == null ? 0 : active.get();
    }

    private static String readFile(String path) {
        File f = new File(path);
        if (!f.isFile() || f.length() > 1024) return null;
        try (InputStream in = new FileInputStream(f)) {
            java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
            byte[] chunk = new byte[256];
            int n;
            while ((n = in.read(chunk)) > 0) buf.write(chunk, 0, n);
            return new String(buf.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        }
    }
}
