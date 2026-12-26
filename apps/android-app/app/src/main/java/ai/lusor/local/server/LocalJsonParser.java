package ai.lusor.local.server;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Strict JSON object parser for local control requests. Rejects raw CR/LF,
 * unescaped control characters, duplicate object keys, trailing tokens,
 * non-finite or negative coordinates, and explicit null for required or numeric
 * parameters.
 */
public final class LocalJsonParser {

    private static final int MAX_DEPTH = 32;
    public static final Object JSON_NULL = new Object();

    public static final class JsonNumber {
        public final String raw;

        JsonNumber(String raw) {
            this.raw = raw;
        }
    }

    public static final class InvalidJsonException extends Exception {
        public InvalidJsonException() {
            super("invalid JSON request");
        }
    }

    private final String s;
    private final int len;
    private int pos;

    private LocalJsonParser(String s) {
        this.s = s;
        this.len = s.length();
    }

    public static Map<String, Object> parseObject(String input) throws InvalidJsonException {
        if (input == null || input.isEmpty()) throw new InvalidJsonException();
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            if (c == '\r' || c == '\n') throw new InvalidJsonException();
        }
        return new LocalJsonParser(input).parseRootObject();
    }

    private Map<String, Object> parseRootObject() throws InvalidJsonException {
        skipWs();
        if (pos >= len || s.charAt(pos) != '{') throw new InvalidJsonException();
        Map<String, Object> obj = parseObjectNode(0);
        skipWs();
        if (pos != len) throw new InvalidJsonException();
        return obj;
    }

    private void skipWs() {
        while (pos < len) {
            char c = s.charAt(pos);
            if (c == ' ' || c == '\t') {
                pos++;
            } else {
                break;
            }
        }
    }

    private Map<String, Object> parseObjectNode(int depth) throws InvalidJsonException {
        if (depth > MAX_DEPTH) throw new InvalidJsonException();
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

    private List<Object> parseArrayNode(int depth) throws InvalidJsonException {
        if (depth > MAX_DEPTH) throw new InvalidJsonException();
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
                return parseObjectNode(depth);
            case '[':
                return parseArrayNode(depth);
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
                    case '"': sb.append('"'); break;
                    case '\\': sb.append('\\'); break;
                    case '/': sb.append('/'); break;
                    case 'b': sb.append('\b'); break;
                    case 'f': sb.append('\f'); break;
                    case 'n': sb.append('\n'); break;
                    case 'r': sb.append('\r'); break;
                    case 't': sb.append('\t'); break;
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

    public static String requireString(Map<String, Object> req, String key) {
        if (!req.containsKey(key)) {
            throw new IllegalArgumentException("missing required string parameter '" + key + "'");
        }
        Object raw = req.get(key);
        if (!(raw instanceof String)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a string");
        }
        return (String) raw;
    }

    public static boolean requireBoolean(Map<String, Object> req, String key) {
        if (!req.containsKey(key)) {
            throw new IllegalArgumentException("missing required boolean parameter '" + key + "'");
        }
        Object raw = req.get(key);
        if (!(raw instanceof Boolean)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a boolean");
        }
        return (Boolean) raw;
    }

    public static boolean optBoolean(Map<String, Object> req, String key, boolean absent) {
        if (!req.containsKey(key)) return absent;
        Object raw = req.get(key);
        if (!(raw instanceof Boolean)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a boolean");
        }
        return (Boolean) raw;
    }

    public static Double optNonNegativeDouble(Map<String, Object> req, String key) {
        if (!req.containsKey(key)) return null;
        Object raw = req.get(key);
        if (!(raw instanceof JsonNumber)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a number");
        }
        String lexeme = ((JsonNumber) raw).raw;
        if (lexeme.startsWith("-")) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a finite non-negative number");
        }
        double v;
        try {
            v = Double.parseDouble(lexeme);
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a number");
        }
        if (!Double.isFinite(v) || v < 0.0 || !Float.isFinite((float) v)) {
            throw new IllegalArgumentException("parameter '" + key + "' must be a finite non-negative number");
        }
        return v == 0.0 ? 0.0 : v;
    }

    public static float requireCoordinate(Map<String, Object> req, String key) {
        if (!req.containsKey(key)) {
            throw new IllegalArgumentException("missing numeric parameter '" + key + "'");
        }
        Double v = optNonNegativeDouble(req, key);
        float f = v.floatValue();
        if (!Float.isFinite(f) || f < 0f) {
            throw new IllegalArgumentException("coordinate '" + key + "' out of range");
        }
        return f == 0f ? 0f : f;
    }

    public static Long optExactLong(Map<String, Object> req, String key, long min, long max) {
        if (!req.containsKey(key)) return null;
        Object raw = req.get(key);
        if (!(raw instanceof JsonNumber)) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        long v = parseExactLong(key, ((JsonNumber) raw).raw, min, max);
        if (v < min || v > max) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        return v;
    }

    private static long parseExactLong(String key, String raw, long min, long max) {
        if (min >= 0 && raw.startsWith("-")) {
            throw new IllegalArgumentException(
                    "parameter '" + key + "' must be an integer in " + min + "-" + max);
        }
        try {
            BigDecimal bd = new BigDecimal(raw);
            if (bd.signum() == 0) return 0L;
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
}
