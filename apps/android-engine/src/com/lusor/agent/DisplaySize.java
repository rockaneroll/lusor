package com.lusor.agent;

final class DisplaySize {

    private DisplaySize() {}

    static final long TTL_MS = 1_000;
    static final int ROTATION_UNKNOWN = -1;
    static final long SHELL_TIMEOUT_MS = 2_000;
    static final long SHELL_BACKOFF_MS = 30_000;
    static final int MAX_SHELL_OUTPUT_BYTES = 256 * 1024;

    private static final long START_NANOS = System.nanoTime();

    private static final class Snapshot {
        final int width;
        final int height;
        final long readAtMs;

        Snapshot(int width, int height, long readAtMs) {
            this.width = width;
            this.height = height;
            this.readAtMs = readAtMs;
        }
    }

    private static volatile Snapshot cached;
    private static volatile long shellBlockedUntilMs = -1L;

    private static long nowMs() {
        return (System.nanoTime() - START_NANOS) / 1_000_000L;
    }

    static int[] current() {
        long now = nowMs();
        Snapshot snap = cached;
        if (snap != null && now - snap.readAtMs < TTL_MS) {
            return new int[] {snap.width, snap.height};
        }
        int[] size = read(now);
        cached = new Snapshot(size[0], size[1], now);
        return new int[] {size[0], size[1]};
    }

    private static int[] read(long now) {
        int[] viaDisplayInfo = fromDisplayManager();
        if (viaDisplayInfo[0] > 0 && viaDisplayInfo[1] > 0) return viaDisplayInfo;
        if (now < shellBlockedUntilMs) return new int[] {0, 0};
        int[] physical = parseWmSize(shell(now, "/system/bin/wm", "size"));
        if (physical[0] <= 0 || physical[1] <= 0) return new int[] {0, 0};
        return orient(physical, readRotation(now));
    }

    /**
     * {@code DisplayManagerGlobal.getDisplayInfo(0).logicalWidth/Height},
     * rotation-aware, and the same accessor scrcpy uses from a shell process.
     */
    private static int[] fromDisplayManager() {
        try {
            Class<?> global = Class.forName("android.hardware.display.DisplayManagerGlobal");
            Object instance = global.getMethod("getInstance").invoke(null);
            Object info = global.getMethod("getDisplayInfo", int.class).invoke(instance, 0);
            if (info == null) return new int[] {0, 0};
            int w = info.getClass().getField("logicalWidth").getInt(info);
            int h = info.getClass().getField("logicalHeight").getInt(info);
            return new int[] {Math.max(w, 0), Math.max(h, 0)};
        } catch (Throwable ignored) {
            return new int[] {0, 0};
        }
    }

    private static int readRotation(long now) {
        int viaInput = parseSurfaceOrientation(shell(now, "/system/bin/dumpsys", "input"));
        if (viaInput != ROTATION_UNKNOWN) return viaInput;
        return parseDisplayRotation(shell(now, "/system/bin/dumpsys", "display"));
    }

    static int[] orient(int[] physical, int rotation) {
        int w = physical[0];
        int h = physical[1];
        if (w <= 0 || h <= 0) return new int[] {0, 0};
        if (rotation == 1 || rotation == 3) return new int[] {h, w};
        if (rotation == 0 || rotation == 2) return new int[] {w, h};
        return new int[] {0, 0};
    }

    static int[] parseWmSize(String out) {
        if (out == null) return new int[] {0, 0};
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(\\d+)x(\\d+)").matcher(out);
        int w = 0;
        int h = 0;
        while (m.find()) {
            try {
                int pw = Integer.parseInt(m.group(1));
                int ph = Integer.parseInt(m.group(2));
                if (pw > 0 && ph > 0) {
                    w = pw;
                    h = ph;
                }
            } catch (NumberFormatException ignored) {
            }
        }
        return new int[] {w, h};
    }

    private static final int DISPLAY_UNSET = Integer.MIN_VALUE;
    private static final int DISPLAY_NONE = -1;

    private static final java.util.regex.Pattern INPUT_DEVICE_HEADER =
            java.util.regex.Pattern.compile("^\\s*Device\\s+(-?\\d+):");
    private static final java.util.regex.Pattern INPUT_MAPPER_HEADER =
            java.util.regex.Pattern.compile("^\\s*.+Input\\s+Mapper\\b.*:");
    private static final java.util.regex.Pattern INPUT_VIEWPORT_LINE =
            java.util.regex.Pattern.compile("^\\s*Viewport\\b");
    private static final java.util.regex.Pattern INPUT_VIEWPORT_DISPLAY_ID =
            java.util.regex.Pattern.compile("\\bdisplayId\\s*=\\s*(-?\\d+)\\b");
    private static final java.util.regex.Pattern INPUT_VIEWPORT_ORIENTATION =
            java.util.regex.Pattern.compile("\\borientation\\s*=\\s*([0-3])\\b");
    private static final java.util.regex.Pattern INPUT_ASSOC_DISPLAY_LINE =
            java.util.regex.Pattern.compile("^\\s*AssociatedDisplayId\\s*[:=]");
    private static final java.util.regex.Pattern INPUT_ASSOC_DISPLAY_ID =
            java.util.regex.Pattern.compile("\\bAssociatedDisplayId\\s*[:=]\\s*(-?\\d+)\\b");
    private static final java.util.regex.Pattern INPUT_DISPLAY_ID_LINE =
            java.util.regex.Pattern.compile("^\\s*(?:Associated)?[Dd]isplayId\\s*[:=]\\s*(-?\\d+)\\b");
    private static final java.util.regex.Pattern SURFACE_ORIENTATION =
            java.util.regex.Pattern.compile("\\bSurfaceOrientation:\\s*([0-3])\\b");

    static int parseSurfaceOrientation(String out) {
        if (out == null) return ROTATION_UNKNOWN;
        int deviceDisplayId = DISPLAY_UNSET;
        int deviceIndent = -1;
        int mapperDisplayId = DISPLAY_UNSET;
        int mapperIndent = -1;
        int viewportDisplayId = DISPLAY_UNSET;
        int viewportIndent = -1;
        int surfaceOrientation = ROTATION_UNKNOWN;
        int viewportOrientation = ROTATION_UNKNOWN;

        for (String line : out.split("\\r?\\n")) {
            int indent = leadingWhitespace(line);
            if (indent >= line.length()) continue;
            boolean isDisplayOrOrient = INPUT_VIEWPORT_LINE.matcher(line).find()
                    || INPUT_ASSOC_DISPLAY_LINE.matcher(line).find()
                    || INPUT_DISPLAY_ID_LINE.matcher(line).find()
                    || SURFACE_ORIENTATION.matcher(line).find();
            if (indent == 0 && !isDisplayOrOrient) {
                deviceDisplayId = DISPLAY_UNSET;
                deviceIndent = -1;
                mapperDisplayId = DISPLAY_UNSET;
                mapperIndent = -1;
                viewportDisplayId = DISPLAY_UNSET;
                viewportIndent = -1;
            } else {
                if (deviceIndent >= 0 && indent <= deviceIndent) {
                    deviceDisplayId = DISPLAY_UNSET;
                    deviceIndent = -1;
                }
                if (mapperIndent >= 0 && indent <= mapperIndent) {
                    mapperDisplayId = DISPLAY_UNSET;
                    mapperIndent = -1;
                }
                if (viewportIndent >= 0 && indent < viewportIndent) {
                    viewportDisplayId = DISPLAY_UNSET;
                    viewportIndent = -1;
                }
            }

            if (INPUT_DEVICE_HEADER.matcher(line).find()) {
                deviceDisplayId = DISPLAY_UNSET;
                deviceIndent = indent;
                mapperDisplayId = DISPLAY_UNSET;
                mapperIndent = -1;
                viewportDisplayId = DISPLAY_UNSET;
                viewportIndent = -1;
                continue;
            }
            if (INPUT_MAPPER_HEADER.matcher(line).find()) {
                mapperDisplayId = DISPLAY_UNSET;
                mapperIndent = indent;
                viewportDisplayId = DISPLAY_UNSET;
                viewportIndent = -1;
                continue;
            }

            if (INPUT_VIEWPORT_LINE.matcher(line).find()) {
                java.util.regex.Matcher vm = INPUT_VIEWPORT_DISPLAY_ID.matcher(line);
                int id = vm.find() ? parseSignedDisplayId(vm.group(1)) : DISPLAY_NONE;
                viewportDisplayId = id;
                viewportIndent = indent;
                if (mapperIndent >= 0) {
                    mapperDisplayId = id;
                }
                if (id == 0) {
                    java.util.regex.Matcher om = INPUT_VIEWPORT_ORIENTATION.matcher(line);
                    if (om.find()) {
                        int vo = om.group(1).charAt(0) - '0';
                        if (viewportOrientation == ROTATION_UNKNOWN) {
                            viewportOrientation = vo;
                        } else if (viewportOrientation != vo) {
                            return ROTATION_UNKNOWN;
                        }
                        if (surfaceOrientation != ROTATION_UNKNOWN && surfaceOrientation != vo) {
                            return ROTATION_UNKNOWN;
                        }
                    }
                }
            } else {
                java.util.regex.Matcher assoc = INPUT_ASSOC_DISPLAY_ID.matcher(line);
                if (assoc.find()) {
                    int id = parseSignedDisplayId(assoc.group(1));
                    if (mapperIndent >= 0) {
                        mapperDisplayId = id;
                    } else {
                        deviceDisplayId = id;
                    }
                } else if (INPUT_ASSOC_DISPLAY_LINE.matcher(line).find()) {
                    if (mapperIndent >= 0) {
                        mapperDisplayId = DISPLAY_NONE;
                    } else {
                        deviceDisplayId = DISPLAY_NONE;
                    }
                } else {
                    java.util.regex.Matcher did = INPUT_DISPLAY_ID_LINE.matcher(line);
                    if (did.find()) {
                        int id = parseSignedDisplayId(did.group(1));
                        if (mapperIndent >= 0) {
                            mapperDisplayId = id;
                        } else {
                            deviceDisplayId = id;
                        }
                    }
                }
            }

            java.util.regex.Matcher surf = SURFACE_ORIENTATION.matcher(line);
            if (surf.find()) {
                int effectiveId = viewportDisplayId != DISPLAY_UNSET ? viewportDisplayId
                        : mapperDisplayId != DISPLAY_UNSET ? mapperDisplayId
                        : deviceDisplayId;
                if (effectiveId == 0) {
                    int so = surf.group(1).charAt(0) - '0';
                    if (surfaceOrientation == ROTATION_UNKNOWN) {
                        surfaceOrientation = so;
                    } else if (surfaceOrientation != so) {
                        return ROTATION_UNKNOWN;
                    }
                    if (viewportOrientation != ROTATION_UNKNOWN && viewportOrientation != so) {
                        return ROTATION_UNKNOWN;
                    }
                }
            }
        }
        return surfaceOrientation;
    }

    private static int leadingWhitespace(String line) {
        int i = 0;
        while (i < line.length() && Character.isWhitespace(line.charAt(i))) {
            i++;
        }
        return i;
    }

    private static int parseSignedDisplayId(String digits) {
        try {
            return Integer.parseInt(digits);
        } catch (NumberFormatException ignored) {
            return DISPLAY_NONE;
        }
    }

    private static final java.util.regex.Pattern DISPLAY_HEADER_ID =
            java.util.regex.Pattern.compile("^\\s*Display\\s+(\\d+):");
    private static final java.util.regex.Pattern M_DISPLAY_ID =
            java.util.regex.Pattern.compile("^\\s*mDisplayId=(\\d+)\\b");
    private static final java.util.regex.Pattern DISPLAY_INFO_ROTATION =
            java.util.regex.Pattern.compile("DisplayInfo\\{[^\\r\\n]*\\brotation\\s+([0-3])\\b");
    private static final java.util.regex.Pattern DISPLAY_INFO_ID =
            java.util.regex.Pattern.compile("DisplayInfo\\{[^\\r\\n]*\\bdisplayId\\s+(\\d+)\\b");
    private static final java.util.regex.Pattern CURRENT_ORIENTATION =
            java.util.regex.Pattern.compile("\\bmCurrentOrientation=([0-3])\\b");

    static int parseDisplayRotation(String out) {
        if (out == null) return ROTATION_UNKNOWN;
        int currentDisplayId = -1;
        int baseRotation = ROTATION_UNKNOWN;
        int overrideRotation = ROTATION_UNKNOWN;
        int unscopedBase = ROTATION_UNKNOWN;
        int unscopedOverride = ROTATION_UNKNOWN;
        int display0Orientation = ROTATION_UNKNOWN;
        int unscopedOrientation = ROTATION_UNKNOWN;

        for (String line : out.split("\\r?\\n")) {
            if (!line.isEmpty() && !Character.isWhitespace(line.charAt(0))) {
                currentDisplayId = -1;
            }
            java.util.regex.Matcher header = DISPLAY_HEADER_ID.matcher(line);
            if (header.find()) {
                currentDisplayId = parseDisplayId(header.group(1));
                continue;
            }
            java.util.regex.Matcher mid = M_DISPLAY_ID.matcher(line);
            if (mid.find()) {
                currentDisplayId = parseDisplayId(mid.group(1));
                continue;
            }
            java.util.regex.Matcher info = DISPLAY_INFO_ROTATION.matcher(line);
            if (info.find()) {
                int rot = info.group(1).charAt(0) - '0';
                int id = currentDisplayId;
                java.util.regex.Matcher idMatcher = DISPLAY_INFO_ID.matcher(line);
                if (idMatcher.find()) {
                    id = parseDisplayId(idMatcher.group(1));
                }
                boolean isOverride = line.contains("mOverrideDisplayInfo");
                boolean isBase = line.contains("mBaseDisplayInfo");
                if (id == 0) {
                    if (isOverride) {
                        overrideRotation = rot;
                    } else if (isBase) {
                        baseRotation = rot;
                    } else if (overrideRotation == ROTATION_UNKNOWN && baseRotation == ROTATION_UNKNOWN) {
                        baseRotation = rot;
                    }
                } else if (id < 0) {
                    if (isOverride) {
                        unscopedOverride = rot;
                    } else if (isBase) {
                        unscopedBase = rot;
                    } else if (unscopedOverride == ROTATION_UNKNOWN && unscopedBase == ROTATION_UNKNOWN) {
                        unscopedBase = rot;
                    }
                }
                continue;
            }
            java.util.regex.Matcher cur = CURRENT_ORIENTATION.matcher(line);
            if (cur.find()) {
                int rot = cur.group(1).charAt(0) - '0';
                if (currentDisplayId == 0 && display0Orientation == ROTATION_UNKNOWN) {
                    display0Orientation = rot;
                } else if (currentDisplayId < 0 && unscopedOrientation == ROTATION_UNKNOWN) {
                    unscopedOrientation = rot;
                }
            }
        }
        if (overrideRotation != ROTATION_UNKNOWN) return overrideRotation;
        if (baseRotation != ROTATION_UNKNOWN) return baseRotation;
        if (unscopedOverride != ROTATION_UNKNOWN) return unscopedOverride;
        if (unscopedBase != ROTATION_UNKNOWN) return unscopedBase;
        if (display0Orientation != ROTATION_UNKNOWN) return display0Orientation;
        return unscopedOrientation;
    }

    private static int parseDisplayId(String digits) {
        try {
            return Integer.parseInt(digits);
        } catch (NumberFormatException ignored) {
            return -1;
        }
    }

    private static String shell(long now, String... argv) {
        try {
            Process p = new ProcessBuilder(argv).redirectErrorStream(true).start();
            String out = readBounded(p, SHELL_TIMEOUT_MS);
            if (out == null) shellBlockedUntilMs = now + SHELL_BACKOFF_MS;
            return out;
        } catch (Throwable ignored) {
            return null;
        }
    }

    static String readBounded(Process p, long timeoutMs) {
        final String[] slot = new String[1];
        Thread reader = new Thread(() -> {
            try (java.io.InputStream in = p.getInputStream()) {
                java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) != -1) {
                    int remaining = MAX_SHELL_OUTPUT_BYTES - out.size();
                    if (remaining > 0) {
                        out.write(buf, 0, Math.min(n, remaining));
                    }
                }
                slot[0] = new String(out.toByteArray(), java.nio.charset.StandardCharsets.UTF_8);
            } catch (Throwable ignored) {
            }
        }, "display-size-shell");
        reader.setDaemon(true);
        reader.start();
        long deadline = nowMs() + timeoutMs;
        try {
            reader.join(Math.max(1, timeoutMs));
            long left = deadline - nowMs();
            if (reader.isAlive() || !p.waitFor(Math.max(1, left), java.util.concurrent.TimeUnit.MILLISECONDS)) {
                p.destroyForcibly();
                return null;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            p.destroyForcibly();
            return null;
        } catch (Throwable ignored) {
            p.destroyForcibly();
            return null;
        }
        return slot[0];
    }
}
