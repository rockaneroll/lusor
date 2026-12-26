package com.lusor.agent;

import android.os.Looper;
import android.os.Process;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.PrintStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.regex.Pattern;

/**
 * Local-only CLI and newline-JSON stdin runner for the standalone Android engine.
 *
 * Drives {@link UiCapture} (through {@link UiAutomationSource}) and {@link InputInjector}
 * directly over {@code adb} and {@code app_process} with no network sockets, no cloud URLs,
 * no credentials, and no free-form shell execution.
 */
public final class LocalMain {

    private static final int MAX_STDIN_LINE_CHARS = 64 * 1024;
    private static final int MAX_TYPE_CHARS = 4_096;
    private static final int MAX_JSON_DEPTH = 32;
    private static final Object JSON_NULL = new Object();
    private static final Pattern STRICT_DECIMAL = Pattern.compile("^[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?$");
    private static final Pattern STRICT_INT = Pattern.compile("^[+-]?\\d+$");

    static final class JsonNumber {
        final String raw;

        JsonNumber(String raw) {
            this.raw = raw;
        }
    }

    static final class InvalidJsonException extends Exception {
        InvalidJsonException() {
            super("invalid JSON request");
        }
    }

    private static final String USAGE =
            "usage: LocalMain [--help|-h|help] | ping | display | clock | capture | "
            + "tap <x> <y> [hold_ms] | "
            + "swipe <x1> <y1> <x2> <y2> [duration_ms] | "
            + "swipe-catch <x1> <y1> <x2> <y2> [duration_ms [after_ms [hold_ms [back_px]]]] | "
            + "held-drag <x1> <y1> <x2> <y2> [duration_ms [hold_ms]] | "
            + "key <code|back|home|recents|enter|del> | type <text> | clear | serve-stdin";

    private LocalMain() {}

    static final class ParsedCli {
        final String op;
        final Map<String, Object> req;
        final boolean serveStdin;
        final boolean showHelp;

        ParsedCli(String op, Map<String, Object> req, boolean serveStdin, boolean showHelp) {
            this.op = op;
            this.req = req;
            this.serveStdin = serveStdin;
            this.showHelp = showHelp;
        }
    }

    public static void main(String[] args) {
        ParsedCli cli;
        try {
            cli = parseCliArgs(args);
        } catch (IllegalArgumentException e) {
            printError(e.getMessage());
            System.exit(2);
            return;
        }

        if (cli.showHelp) {
            System.out.println(USAGE);
            System.out.flush();
            System.exit(0);
            return;
        }

        try {
            Looper.prepareMainLooper();
        } catch (Throwable ignored) {
        }

        UiAutomationSource source = new UiAutomationSource(true);
        UiCapture ui = new UiCapture(source);
        ui.setBeforeWindowsRead(source::ensureInteractiveWindows);
        int exitCode = 0;
        try {
            if (cli.serveStdin) {
                serveStdin(ui);
            } else {
                JSONObject reply = dispatchJson(ui, cli.op, cli.req);
                System.out.println(reply.toString());
                System.out.flush();
                if (!reply.optBoolean("ok", false)) exitCode = 1;
            }
        } catch (IllegalArgumentException e) {
            printError(e.getMessage());
            exitCode = 2;
        } catch (JSONException e) {
            printError("invalid JSON request");
            exitCode = 2;
        } catch (Throwable t) {
            printError(t.getClass().getSimpleName() + ": " + t.getMessage());
            exitCode = 1;
        } finally {
            ui.disconnect();
        }
        System.exit(exitCode);
    }

    private static final class LineResult {
        final String line;
        final boolean eof;
        final boolean tooLong;

        LineResult(String line, boolean eof, boolean tooLong) {
            this.line = line;
            this.eof = eof;
            this.tooLong = tooLong;
        }
    }

    private static LineResult readBoundedLine(BufferedReader reader, int maxChars) throws IOException {
        StringBuilder sb = new StringBuilder();
        boolean tooLong = false;
        boolean sawAny = false;
        boolean pendingCr = false;
        int ch;
        while ((ch = reader.read()) != -1) {
            sawAny = true;
            if (ch == '\n') {
                pendingCr = false;
                break;
            }
            if (!tooLong) {
                if (pendingCr) {
                    if (sb.length() < maxChars) {
                        sb.append('\r');
                    } else {
                        tooLong = true;
                        sb.setLength(0);
                    }
                    pendingCr = false;
                }
                if (!tooLong) {
                    if (ch == '\r') {
                        pendingCr = true;
                    } else if (sb.length() < maxChars) {
                        sb.append((char) ch);
                    } else {
                        tooLong = true;
                        sb.setLength(0);
                    }
                }
            }
        }
        if (!sawAny) return new LineResult(null, true, false);
        if (!tooLong && pendingCr) {
            if (sb.length() < maxChars) {
                sb.append('\r');
            } else {
                tooLong = true;
                sb.setLength(0);
            }
        }
        if (tooLong) return new LineResult(null, false, true);
        return new LineResult(sb.toString(), false, false);
    }

    private static void serveStdin(UiCapture ui) throws Exception {
        BufferedReader reader = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        serveStdin(reader, System.out, ui);
    }

    static void serveStdin(BufferedReader reader, PrintStream out, UiCapture ui) throws Exception {
        while (true) {
            LineResult lr = readBoundedLine(reader, MAX_STDIN_LINE_CHARS);
            if (lr.eof) return;
            if (lr.tooLong) {
                out.println(error("request line exceeds maximum length of "
                        + MAX_STDIN_LINE_CHARS + " characters").toString());
                out.flush();
                continue;
            }
            if (lr.line.indexOf('\r') >= 0) {
                out.println(error("invalid JSON request").toString());
                out.flush();
                continue;
            }
            if (isBlankJsonWhitespace(lr.line)) continue;
            JSONObject reply;
            boolean quit = false;
            try {
                Map<String, Object> req = parseStrictJsonObject(lr.line);
                Object rawOp = req.get("op");
                if (!(rawOp instanceof String)) {
                    throw new IllegalArgumentException("request requires string 'op'");
                }
                String op = ((String) rawOp).trim().toLowerCase(Locale.ROOT);
                if (op.isEmpty()) {
                    throw new IllegalArgumentException("request requires non-empty 'op'");
                }
                if ("quit".equals(op) || "exit".equals(op)) {
                    reply = ok("quit");
                    quit = true;
                } else {
                    reply = dispatchJson(ui, op, req);
                }
            } catch (InvalidJsonException | JSONException e) {
                reply = error("invalid JSON request");
            } catch (IllegalArgumentException e) {
                reply = error(e.getMessage());
            } catch (Throwable t) {
                reply = error(t.getMessage() != null ? t.getMessage() : t.getClass().getSimpleName());
            }
            out.println(reply.toString());
            out.flush();
            if (quit) return;
        }
    }

    private static boolean isBlankJsonWhitespace(String line) {
        for (int i = 0; i < line.length(); i++) {
            if (!isJsonWhitespace(line.charAt(i))) return false;
        }
        return true;
    }

    private static boolean isJsonWhitespace(char c) {
        return c == ' ' || c == '\t';
    }

    static Map<String, Object> parseStrictJsonObject(String input) throws InvalidJsonException {
        return new StrictJsonParser(input).parseRootObject();
    }

    private static final class StrictJsonParser {
        private final String s;
        private final int len;
        private int pos;

        StrictJsonParser(String s) {
            this.s = s;
            this.len = s.length();
        }

        Map<String, Object> parseRootObject() throws InvalidJsonException {
            skipWs();
            if (pos >= len || s.charAt(pos) != '{') {
                throw new InvalidJsonException();
            }
            Map<String, Object> obj = parseObject(0);
            skipWs();
            if (pos != len) {
                throw new InvalidJsonException();
            }
            return obj;
        }

        private void skipWs() {
            while (pos < len && isJsonWhitespace(s.charAt(pos))) {
                pos++;
            }
        }

        private Map<String, Object> parseObject(int depth) throws InvalidJsonException {
            if (depth > MAX_JSON_DEPTH) throw new InvalidJsonException();
            pos++;
            skipWs();
            Map<String, Object> map = new LinkedHashMap<>();
            if (pos < len && s.charAt(pos) == '}') {
                pos++;
                return map;
            }
            while (true) {
                if (pos >= len || s.charAt(pos) != '"') throw new InvalidJsonException();
                String key = parseString();
                if (map.containsKey(key)) throw new InvalidJsonException();
                skipWs();
                if (pos >= len || s.charAt(pos) != ':') throw new InvalidJsonException();
                pos++;
                skipWs();
                Object val = parseValue(depth + 1);
                map.put(key, val);
                skipWs();
                if (pos >= len) throw new InvalidJsonException();
                char next = s.charAt(pos++);
                if (next == '}') return map;
                if (next != ',') throw new InvalidJsonException();
                skipWs();
            }
        }

        private List<Object> parseArray(int depth) throws InvalidJsonException {
            if (depth > MAX_JSON_DEPTH) throw new InvalidJsonException();
            pos++;
            skipWs();
            List<Object> list = new ArrayList<>();
            if (pos < len && s.charAt(pos) == ']') {
                pos++;
                return list;
            }
            while (true) {
                list.add(parseValue(depth + 1));
                skipWs();
                if (pos >= len) throw new InvalidJsonException();
                char next = s.charAt(pos++);
                if (next == ']') return list;
                if (next != ',') throw new InvalidJsonException();
                skipWs();
            }
        }

        private Object parseValue(int depth) throws InvalidJsonException {
            if (pos >= len) throw new InvalidJsonException();
            char c = s.charAt(pos);
            switch (c) {
                case '{':
                    return parseObject(depth);
                case '[':
                    return parseArray(depth);
                case '"':
                    return parseString();
                case 't':
                    expectLiteral("true");
                    return Boolean.TRUE;
                case 'f':
                    expectLiteral("false");
                    return Boolean.FALSE;
                case 'n':
                    expectLiteral("null");
                    return JSON_NULL;
                default:
                    if (c == '-' || (c >= '0' && c <= '9')) {
                        return parseNumber();
                    }
                    throw new InvalidJsonException();
            }
        }

        private void expectLiteral(String lit) throws InvalidJsonException {
            if (pos + lit.length() > len || !s.regionMatches(pos, lit, 0, lit.length())) {
                throw new InvalidJsonException();
            }
            pos += lit.length();
        }

        private String parseString() throws InvalidJsonException {
            pos++;
            StringBuilder sb = new StringBuilder();
            while (pos < len) {
                char c = s.charAt(pos++);
                if (c == '"') return sb.toString();
                if (c < 0x20) throw new InvalidJsonException();
                if (c == '\\') {
                    if (pos >= len) throw new InvalidJsonException();
                    char esc = s.charAt(pos++);
                    switch (esc) {
                        case '"':
                            sb.append('"');
                            break;
                        case '\\':
                            sb.append('\\');
                            break;
                        case '/':
                            sb.append('/');
                            break;
                        case 'b':
                            sb.append('\b');
                            break;
                        case 'f':
                            sb.append('\f');
                            break;
                        case 'n':
                            sb.append('\n');
                            break;
                        case 'r':
                            sb.append('\r');
                            break;
                        case 't':
                            sb.append('\t');
                            break;
                        case 'u':
                            if (pos + 4 > len) throw new InvalidJsonException();
                            int code = 0;
                            for (int i = 0; i < 4; i++) {
                                int d = hexDigit(s.charAt(pos++));
                                if (d < 0) throw new InvalidJsonException();
                                code = (code << 4) | d;
                            }
                            sb.append((char) code);
                            break;
                        default:
                            throw new InvalidJsonException();
                    }
                } else {
                    sb.append(c);
                }
            }
            throw new InvalidJsonException();
        }

        private JsonNumber parseNumber() throws InvalidJsonException {
            int start = pos;
            if (s.charAt(pos) == '-') {
                pos++;
                if (pos >= len) throw new InvalidJsonException();
            }
            char first = s.charAt(pos);
            if (first == '0') {
                pos++;
                if (pos < len && isDigit(s.charAt(pos))) throw new InvalidJsonException();
            } else if (first >= '1' && first <= '9') {
                pos++;
                while (pos < len && isDigit(s.charAt(pos))) pos++;
            } else {
                throw new InvalidJsonException();
            }
            if (pos < len && s.charAt(pos) == '.') {
                pos++;
                if (pos >= len || !isDigit(s.charAt(pos))) throw new InvalidJsonException();
                while (pos < len && isDigit(s.charAt(pos))) pos++;
            }
            if (pos < len && (s.charAt(pos) == 'e' || s.charAt(pos) == 'E')) {
                pos++;
                if (pos < len && (s.charAt(pos) == '+' || s.charAt(pos) == '-')) pos++;
                if (pos >= len || !isDigit(s.charAt(pos))) throw new InvalidJsonException();
                while (pos < len && isDigit(s.charAt(pos))) pos++;
            }
            return new JsonNumber(s.substring(start, pos));
        }

        private static boolean isDigit(char c) {
            return c >= '0' && c <= '9';
        }

        private static int hexDigit(char c) {
            if (c >= '0' && c <= '9') return c - '0';
            if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
            if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
            return -1;
        }
    }

    static ParsedCli parseCliArgs(String[] args) {
        if (args == null || args.length == 0) {
            throw new IllegalArgumentException(USAGE);
        }
        String rawCmd = args[0];
        if ("--help".equals(rawCmd) || "-h".equals(rawCmd) || "help".equalsIgnoreCase(rawCmd)) {
            if (args.length != 1) {
                throw new IllegalArgumentException(USAGE);
            }
            return new ParsedCli("help", null, false, true);
        }

        String cmd = rawCmd.toLowerCase(Locale.ROOT);
        Map<String, Object> req = new LinkedHashMap<>();
        switch (cmd) {
            case "serve-stdin":
                if (args.length != 1) {
                    throw new IllegalArgumentException("usage: serve-stdin");
                }
                return new ParsedCli("serve-stdin", null, true, false);
            case "ping":
            case "display":
            case "clock":
            case "capture":
            case "clear":
                if (args.length != 1) {
                    throw new IllegalArgumentException("usage: " + cmd);
                }
                return new ParsedCli(cmd, req, false, false);
            case "tap":
                if (args.length < 3 || args.length > 4) {
                    throw new IllegalArgumentException("usage: tap <x> <y> [hold_ms]");
                }
                req.put("x", parseCliNonNegativeDouble("x", args[1]));
                req.put("y", parseCliNonNegativeDouble("y", args[2]));
                if (args.length == 4) {
                    req.put("hold_ms", parseCliExactLong("hold_ms", args[3],
                            TapGesture.MIN_HOLD_MS, TapGesture.MAX_HOLD_MS));
                }
                return new ParsedCli("tap", req, false, false);
            case "swipe":
                if (args.length < 5 || args.length > 6) {
                    throw new IllegalArgumentException("usage: swipe <x1> <y1> <x2> <y2> [duration_ms]");
                }
                req.put("x1", parseCliNonNegativeDouble("x1", args[1]));
                req.put("y1", parseCliNonNegativeDouble("y1", args[2]));
                req.put("x2", parseCliNonNegativeDouble("x2", args[3]));
                req.put("y2", parseCliNonNegativeDouble("y2", args[4]));
                if (args.length == 6) {
                    req.put("duration_ms", parseCliExactLong("duration_ms", args[5],
                            1, Gesture.MAX_SWIPE_DURATION_MS));
                }
                return new ParsedCli("swipe", req, false, false);
            case "swipe-catch":
            case "swipe_catch":
                if (args.length < 5 || args.length > 9) {
                    throw new IllegalArgumentException(
                            "usage: swipe-catch <x1> <y1> <x2> <y2> [duration_ms [after_ms [hold_ms [back_px]]]]");
                }
                req.put("x1", parseCliNonNegativeDouble("x1", args[1]));
                req.put("y1", parseCliNonNegativeDouble("y1", args[2]));
                req.put("x2", parseCliNonNegativeDouble("x2", args[3]));
                req.put("y2", parseCliNonNegativeDouble("y2", args[4]));
                if (args.length >= 6) {
                    req.put("duration_ms", parseCliExactLong("duration_ms", args[5],
                            1, SwipeCatch.MAX_DURATION_MS));
                }
                if (args.length >= 7) {
                    req.put("catch_after_ms", parseCliNonNegativeDouble("catch_after_ms", args[6]));
                }
                if (args.length >= 8) {
                    req.put("catch_hold_ms", parseCliNonNegativeDouble("catch_hold_ms", args[7]));
                }
                if (args.length >= 9) {
                    req.put("catch_back_px", parseCliNonNegativeDouble("catch_back_px", args[8]));
                }
                return new ParsedCli("swipe_catch", req, false, false);
            case "held-drag":
            case "held_drag":
                if (args.length < 5 || args.length > 7) {
                    throw new IllegalArgumentException(
                            "usage: held-drag <x1> <y1> <x2> <y2> [duration_ms [hold_ms]]");
                }
                req.put("x1", parseCliNonNegativeDouble("x1", args[1]));
                req.put("y1", parseCliNonNegativeDouble("y1", args[2]));
                req.put("x2", parseCliNonNegativeDouble("x2", args[3]));
                req.put("y2", parseCliNonNegativeDouble("y2", args[4]));
                if (args.length >= 6) {
                    req.put("duration_ms", parseCliExactLong("duration_ms", args[5],
                            1, HeldDrag.MAX_DURATION_MS));
                }
                if (args.length >= 7) {
                    req.put("hold_ms", parseCliNonNegativeDouble("hold_ms", args[6]));
                }
                return new ParsedCli("held_drag", req, false, false);
            case "key":
                if (args.length != 2) {
                    throw new IllegalArgumentException("usage: key <code|back|home|recents|enter|del>");
                }
                req.put("key", args[1]);
                parseKeyCode(req);
                return new ParsedCli("key", req, false, false);
            case "type":
                if (args.length != 2) {
                    throw new IllegalArgumentException("usage: type <text>");
                }
                if (args[1].length() > MAX_TYPE_CHARS) {
                    throw new IllegalArgumentException(
                            "type text exceeds maximum length of " + MAX_TYPE_CHARS + " characters");
                }
                req.put("text", args[1]);
                return new ParsedCli("type", req, false, false);
            default:
                throw new IllegalArgumentException("unknown command: " + shortToken(cmd) + " (" + USAGE + ")");
        }
    }

    static JSONObject dispatchJson(UiCapture ui, String op, Map<String, Object> req) throws Exception {
        switch (op) {
            case "ping": {
                int[] size = DisplaySize.current();
                JSONObject resp = ok("ping");
                resp.put("mode", "local");
                resp.put("pid", Process.myPid());
                resp.put("uid", Process.myUid());
                if (size[0] > 0 && size[1] > 0) {
                    JSONObject display = new JSONObject();
                    display.put("width", size[0]);
                    display.put("height", size[1]);
                    resp.put("display", display);
                } else {
                    resp.put("display", JSONObject.NULL);
                }
                return resp;
            }
            case "display": {
                int[] size = DisplaySize.current();
                if (size[0] <= 0 || size[1] <= 0) {
                    return error("display", "display dimensions unavailable");
                }
                JSONObject resp = ok("display");
                resp.put("width", size[0]);
                resp.put("height", size[1]);
                return resp;
            }
            case "clock": {
                DeviceClock c = DeviceClock.of(System.currentTimeMillis(), TimeZone.getDefault());
                JSONObject resp = ok("clock");
                resp.put("epoch_ms", c.epochMs);
                resp.put("local", c.local);
                resp.put("tz", c.tz);
                resp.put("utc_offset_minutes", c.utcOffsetMinutes);
                return resp;
            }
            case "capture": {
                UiCapture.Opts opts = parseCaptureOpts(req);
                JSONObject capture = ui.capture(opts);
                JSONObject resp = ok("capture");
                resp.put("capture", capture);
                return resp;
            }
            case "tap": {
                float x = requireCoordinate(req, "x");
                float y = requireCoordinate(req, "y");
                Long count = optExactLong(req, "count", 1, TapGesture.MAX_COUNT);
                Long intervalMs = optExactLong(req, "interval_ms",
                        TapGesture.MIN_INTERVAL_MS, TapGesture.MAX_INTERVAL_MS);
                Long holdMs = optExactLong(req, "hold_ms",
                        TapGesture.MIN_HOLD_MS, TapGesture.MAX_HOLD_MS);
                if (count != null || intervalMs != null || holdMs != null) {
                    TapGesture gesture = TapGesture.of(
                            count == null ? null : count.doubleValue(),
                            intervalMs == null ? null : intervalMs.doubleValue(),
                            holdMs == null ? null : holdMs.doubleValue());
                    int tapped = InputInjector.tap(x, y, gesture, () -> true);
                    JSONObject resp = ok("tap");
                    resp.put("x", x);
                    resp.put("y", y);
                    resp.put("count", tapped);
                    if (gesture.holdMs > 0) resp.put("hold_ms", gesture.holdMs);
                    return resp;
                }
                InputInjector.tap(x, y);
                JSONObject resp = ok("tap");
                resp.put("x", x);
                resp.put("y", y);
                return resp;
            }
            case "swipe": {
                float x1 = requireCoordinate(req, "x1");
                float y1 = requireCoordinate(req, "y1");
                float x2 = requireCoordinate(req, "x2");
                float y2 = requireCoordinate(req, "y2");
                Long suppliedDuration = optExactLong(req, "duration_ms", 1, Gesture.MAX_SWIPE_DURATION_MS);
                long durationMs = suppliedDuration != null ? suppliedDuration : Gesture.DEFAULT_SWIPE_DURATION_MS;
                InputInjector.swipe(x1, y1, x2, y2, durationMs);
                JSONObject resp = ok("swipe");
                resp.put("duration_ms", durationMs);
                return resp;
            }
            case "swipe-catch":
            case "swipe_catch": {
                float x1 = requireCoordinate(req, "x1");
                float y1 = requireCoordinate(req, "y1");
                float x2 = requireCoordinate(req, "x2");
                float y2 = requireCoordinate(req, "y2");
                Long suppliedDuration = optExactLong(req, "duration_ms", 1, SwipeCatch.MAX_DURATION_MS);
                long durationMs = suppliedDuration != null ? suppliedDuration : SwipeCatch.DEFAULT_DURATION_MS;
                Double afterOpt = optNonNegativeFiniteDouble(req, "catch_after_ms");
                Double holdOpt = optNonNegativeFiniteDouble(req, "catch_hold_ms");
                Double backOpt = optNonNegativeFiniteDouble(req, "catch_back_px");
                double afterMs = afterOpt != null ? afterOpt : Double.NaN;
                double holdMs = holdOpt != null ? holdOpt : Double.NaN;
                double backPx = backOpt != null ? backOpt : Double.NaN;
                CatchGuard.Screen screen = catchScreen(ui);
                SwipeCatch.Result r = InputInjector.swipeCatch(
                        x1, y1, x2, y2, durationMs, afterMs, holdMs, backPx, screen);
                JSONObject resp = ok("swipe_catch");
                resp.put("lift_ms", r.plan.liftMs);
                resp.put("catch_gap_ms", r.catchGapMs);
                resp.put("late_ms", r.lateMs);
                resp.put("catch_moved_px", r.plan.catchMovedPx);
                resp.put("skip_reason", r.plan.skipReason == null ? JSONObject.NULL : r.plan.skipReason);
                return resp;
            }
            case "held-drag":
            case "held_drag": {
                float x1 = requireCoordinate(req, "x1");
                float y1 = requireCoordinate(req, "y1");
                float x2 = requireCoordinate(req, "x2");
                float y2 = requireCoordinate(req, "y2");
                Long suppliedDuration = optExactLong(req, "duration_ms", 1, HeldDrag.MAX_DURATION_MS);
                long durationMs = suppliedDuration != null ? suppliedDuration : HeldDrag.DEFAULT_DURATION_MS;
                Double holdOpt = optNonNegativeFiniteDouble(req, "hold_ms");
                double holdMs = holdOpt != null ? holdOpt : HeldDrag.HOLD_MIN_MS;
                HeldDrag.Result r = InputInjector.heldDrag(x1, y1, x2, y2, durationMs, holdMs);
                JSONObject resp = ok("held_drag");
                resp.put("lift_ms", r.plan.liftMs);
                resp.put("hold_ms", r.plan.holdMs);
                resp.put("late_ms", r.lateMs);
                return resp;
            }
            case "key": {
                int code = parseKeyCode(req);
                InputInjector.key(code);
                JSONObject resp = ok("key");
                resp.put("key_code", code);
                return resp;
            }
            case "type": {
                if (!req.containsKey("text")) {
                    throw new IllegalArgumentException("type requires string 'text'");
                }
                Object rawText = req.get("text");
                if (!(rawText instanceof String)) {
                    throw new IllegalArgumentException("parameter 'text' must be a string");
                }
                String text = (String) rawText;
                if (text.length() > MAX_TYPE_CHARS) {
                    throw new IllegalArgumentException(
                            "type text exceeds maximum length of " + MAX_TYPE_CHARS + " characters");
                }
                boolean secret = optStrictBoolean(req, "secret", false);
                InputInjector.TypeResult result = InputInjector.typeStrict(text, secret);
                if (!result.ok()) {
                    JSONObject resp = error("type", result.injected > 0
                            ? "partial text delivery"
                            : "input injection failed");
                    resp.put("injected", result.injected);
                    resp.put("expected", result.expected);
                    return resp;
                }
                JSONObject resp = ok("type");
                resp.put("injected", result.injected);
                resp.put("expected", result.expected);
                return resp;
            }
            case "clear": {
                InputInjector.clearFocused();
                return ok("clear");
            }
            default:
                throw new IllegalArgumentException("unknown op: " + shortToken(op));
        }
    }

    @SuppressWarnings("unchecked")
    private static UiCapture.Opts parseCaptureOpts(Map<String, Object> req) {
        if (!req.containsKey("opts")) {
            return new UiCapture.Opts();
        }
        Object raw = req.get("opts");
        if (!(raw instanceof Map<?, ?>)) {
            throw new IllegalArgumentException("parameter 'opts' must be an object");
        }
        Map<String, Object> json = (Map<String, Object>) raw;
        UiCapture.Opts o = new UiCapture.Opts();
        Long minSize = optExactLong(json, "min_size_px", 0, Integer.MAX_VALUE);
        if (minSize != null) o.minSizePx = minSize.intValue();
        o.includeInvisible = optStrictBoolean(json, "include_invisible", false);
        o.includeOffscreen = optStrictBoolean(json, "include_offscreen", false);
        o.offscreenRows = optStrictBoolean(json, "offscreen_rows", true);
        o.imeWindow = optStrictBoolean(json, "ime_window", true);
        o.srText = optStrictBoolean(json, "sr_text", false);
        o.includeKeyboard = optStrictBoolean(json, "include_keyboard", true);
        Long maxDepth = optExactLong(json, "max_depth", 0, Integer.MAX_VALUE);
        if (maxDepth != null) o.maxDepth = maxDepth.intValue();
        return o;
    }

    private static CatchGuard.Screen catchScreen(UiCapture ui) {
        try {
            JSONArray nodes = ui.capture(new UiCapture.Opts()).getJSONArray("nodes");
            CatchGuard.Node[] out = new CatchGuard.Node[nodes.length()];
            for (int i = 0; i < nodes.length(); i++) {
                JSONObject o = nodes.getJSONObject(i);
                JSONObject b = o.optJSONObject("bounds");
                JSONObject f = o.optJSONObject("flags");
                boolean on = b != null && !o.optBoolean("offscreen", false);
                out[i] = new CatchGuard.Node(
                        o.optInt("depth", 0),
                        o.optString("class_name", ""),
                        on ? (float) b.optDouble("left", 0) : 0,
                        on ? (float) b.optDouble("top", 0) : 0,
                        on ? (float) b.optDouble("right", 0) : 0,
                        on ? (float) b.optDouble("bottom", 0) : 0,
                        f != null && f.optBoolean("clickable", false),
                        f != null && f.optBoolean("checkable", false),
                        f != null && f.optBoolean("scrollable", false),
                        o.optBoolean("input_method", false));
            }
            return CatchGuard.Screen.of(out);
        } catch (Throwable t) {
            return CatchGuard.Screen.unreadable();
        }
    }

    private static double parseCliNonNegativeDouble(String key, String raw) {
        if (raw == null || !STRICT_DECIMAL.matcher(raw).matches()) {
            throw new IllegalArgumentException("invalid numeric parameter '" + key + "'");
        }
        if (raw.startsWith("-")) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a finite non-negative number");
        }
        double v;
        try {
            v = Double.parseDouble(raw);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("invalid numeric parameter '" + key + "'");
        }
        if (!Double.isFinite(v) || v < 0.0 || !Float.isFinite((float) v)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a finite non-negative number");
        }
        return v == 0.0 ? 0.0 : v;
    }

    private static long parseCliExactLong(String key, String raw, long min, long max) {
        if (raw == null || !STRICT_INT.matcher(raw).matches()) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        if (min >= 0 && raw.startsWith("-")) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        long v;
        try {
            v = Long.parseLong(raw);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        if (v < min || v > max) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        return v;
    }

    private static boolean optStrictBoolean(Map<String, Object> req, String key, boolean absent) {
        if (!req.containsKey(key)) return absent;
        Object raw = req.get(key);
        if (!(raw instanceof Boolean)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a boolean");
        }
        return (Boolean) raw;
    }

    private static Double optNonNegativeFiniteDouble(Map<String, Object> req, String key) {
        if (!req.containsKey(key)) return null;
        Object raw = req.get(key);
        double v;
        if (raw instanceof Double || raw instanceof Float || raw instanceof Long || raw instanceof Integer) {
            v = ((Number) raw).doubleValue();
            if (Double.doubleToRawLongBits(v) == Double.doubleToRawLongBits(-0.0)) {
                throw new IllegalArgumentException(
                        "parameter '" + key + "' must be a finite non-negative number");
            }
        } else if (raw instanceof JsonNumber) {
            String lexeme = ((JsonNumber) raw).raw;
            if (lexeme.startsWith("-")) {
                throw new IllegalArgumentException(
                        "parameter '" + key + "' must be a finite non-negative number");
            }
            try {
                v = Double.parseDouble(lexeme);
            } catch (NumberFormatException e) {
                throw new IllegalArgumentException("parameter '" + key + "' must be a number");
            }
        } else {
            throw new IllegalArgumentException("parameter '" + key + "' must be a number");
        }
        if (!Double.isFinite(v) || v < 0.0 || !Float.isFinite((float) v)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a finite non-negative number");
        }
        return v == 0.0 ? 0.0 : v;
    }

    private static float requireCoordinate(Map<String, Object> req, String key) {
        if (!req.containsKey(key)) {
            throw new IllegalArgumentException("missing numeric parameter '" + key + "'");
        }
        Double v = optNonNegativeFiniteDouble(req, key);
        float f = v.floatValue();
        if (!Float.isFinite(f) || f < 0f) {
            throw new IllegalArgumentException("coordinate '" + key + "' out of range");
        }
        return f == 0f ? 0f : f;
    }

    private static Long optExactLong(Map<String, Object> req, String key, long min, long max) {
        if (!req.containsKey(key)) return null;
        Object raw = req.get(key);
        long v;
        if (raw instanceof Long || raw instanceof Integer) {
            v = ((Number) raw).longValue();
        } else if (raw instanceof JsonNumber) {
            v = parseExactJsonLong(key, ((JsonNumber) raw).raw, min, max);
        } else {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        if (v < min || v > max) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        return v;
    }

    private static long parseExactJsonLong(String key, String raw, long min, long max) {
        if (min >= 0 && raw.startsWith("-")) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        try {
            BigDecimal bd = new BigDecimal(raw);
            if (bd.signum() == 0) {
                return 0L;
            }
            long mag = (long) bd.precision() - (long) bd.scale() - 1L;
            if (mag < 0L || mag > 18L) {
                throw new IllegalArgumentException(
                        "parameter '" + key + "' must be an integer in " + min + "-" + max);
            }
            return bd.longValueExact();
        } catch (NumberFormatException | ArithmeticException e) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
    }

    private static int parseKeyCode(Map<String, Object> req) {
        boolean hasCode = req.containsKey("key_code");
        boolean hasKey = req.containsKey("key");
        if (hasCode && hasKey) {
            throw new IllegalArgumentException("specify either 'key' or 'key_code', not both");
        }
        if (hasCode) {
            Long code = optExactLong(req, "key_code", 0, 1000);
            return code.intValue();
        }
        if (!hasKey) {
            throw new IllegalArgumentException("key requires 'key' or 'key_code'");
        }
        Object rawObj = req.get("key");
        if (!(rawObj instanceof String)) {
            throw new IllegalArgumentException("parameter 'key' must be a string");
        }
        String raw = ((String) rawObj).trim().toLowerCase(Locale.ROOT);
        if (raw.isEmpty()) throw new IllegalArgumentException("key requires 'key' or 'key_code'");
        switch (raw) {
            case "back":
                return InputInjector.KEYCODE_BACK;
            case "home":
                return InputInjector.KEYCODE_HOME;
            case "recent":
            case "recents":
            case "app_switch":
                return InputInjector.KEYCODE_APP_SWITCH;
            case "enter":
            case "return":
                return 66;
            case "del":
            case "delete":
            case "backspace":
                return InputInjector.KEYCODE_DEL;
            default:
                if (!STRICT_INT.matcher(raw).matches()) {
                    throw new IllegalArgumentException("unknown key: " + shortToken(raw));
                }
                return (int) parseCliExactLong("key_code", raw, 0, 1000);
        }
    }

    private static String shortToken(String raw) {
        if (raw == null) return "";
        return raw.length() <= 32 ? raw : raw.substring(0, 32) + "...";
    }

    private static JSONObject ok(String op) throws Exception {
        JSONObject o = new JSONObject();
        o.put("ok", true);
        o.put("op", op);
        return o;
    }

    private static JSONObject error(String message) {
        return error(null, message);
    }

    private static JSONObject error(String op, String message) {
        JSONObject o = new JSONObject();
        try {
            o.put("ok", false);
            if (op != null) o.put("op", op);
            o.put("error", message == null ? "unknown error" : message);
        } catch (Exception ignored) {
        }
        return o;
    }

    private static void printError(String message) {
        System.out.println(error(message).toString());
        System.out.flush();
    }
}
