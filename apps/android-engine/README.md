# Lusor Android engine

Lusor Android engine is a headless on-device Android UI capture and input engine compiled into a single DEX file (`out/classes.dex`). Push it to a phone or emulator and invoke it with `app_process` over ADB, with no APK install, no accessibility service enrollment, and no IME setup.

It works over Wi-Fi ADB (`adb connect` or Wireless Debugging), USB ADB, or an Android Emulator.

## Requirements

- JDK 17 (`javac`) to compile
- Android SDK platform API 34 (`platforms/android-34/android.jar`) to compile
- Android SDK build-tools 34.0.0 (`build-tools/34.0.0/d8`) to build the DEX
- Zero third-party JAR dependencies
- `adb` and `python3` on the host to run `run-local-smoke.sh`

## Build

```bash
bash build.sh
```

`build.sh` compiles `src/` and `local/` (including `local/com/lusor/agent/LocalMain.java`) with `javac -source 11 -target 11` and packages them with `d8 --min-api 26` into `out/classes.dex`. Override tool paths with `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `JAVA_HOME`, `ANDROID_JAR`, `D8`, or `JAVAC`.

## Run on a device

Push `out/classes.dex` to any device connected over Wi-Fi ADB, USB ADB, or an Android Emulator, then invoke `com.lusor.agent.LocalMain`:

```bash
DEVICE=emulator-5554
adb -s "$DEVICE" push out/classes.dex /data/local/tmp/lusor-android-engine.dex
adb -s "$DEVICE" shell "CLASSPATH=/data/local/tmp/lusor-android-engine.dex /system/bin/app_process /system/bin com.lusor.agent.LocalMain --help"
adb -s "$DEVICE" shell "CLASSPATH=/data/local/tmp/lusor-android-engine.dex /system/bin/app_process /system/bin com.lusor.agent.LocalMain ping"
adb -s "$DEVICE" shell "CLASSPATH=/data/local/tmp/lusor-android-engine.dex /system/bin/app_process /system/bin com.lusor.agent.LocalMain capture"
```

Remove the temporary file when finished:

```bash
adb -s "$DEVICE" shell rm -f /data/local/tmp/lusor-android-engine.dex
```

## Smoke check

Run the local Settings read, tap, and back smoke script against an unlocked device or emulator by passing its explicit ADB serial:

```bash
DEVICE=emulator-5554 bash run-local-smoke.sh
```

The smoke script requires `adb`, `python3`, and English Settings homepage labels (such as `Network & internet`, `Connections`, `Battery`, `Display`, `Storage`, `Apps`, or `System`). Each run pushes `out/classes.dex` to a unique temporary file at `/data/local/tmp/lusor-android-engine-smoke-<pid>-<rand>.dex` and writes device stderr to a matching `.err` file. It then opens Android Settings, confirms the Settings homepage and an exact visible navigation row, taps that row, checks destination-specific evidence on the opened screen, presses Back, and confirms return to Settings home. Finally, it removes only its own temporary `.dex` and `.err` files, verifies their removal, and prints JSON evidence.

The JSON smoke report includes the device serial, model, and visible screen labels. Redact sensitive values before sharing it.

## Supported commands

`com.lusor.agent.LocalMain` accepts one-shot CLI arguments or newline-delimited JSON on stdin (`serve-stdin`). CLI commands enforce strict argument counts; passing unexpected extra or missing arguments exits with status 2 without running any input or capture action.

| Command | Arguments | What it does |
| --- | --- | --- |
| `--help`, `-h`, `help` | none | Prints CLI usage and exits 0 |
| `ping` | none | Prints local mode, PID, UID, and logical display dimensions (`null` if unavailable) |
| `display` | none | Prints logical display width and height, or returns `"ok": false` if unavailable |
| `clock` | none | Prints device epoch time, local timestamp, timezone, and UTC offset |
| `capture` | none | Captures the current structured accessibility UI tree as JSON, including interactive overlay and IME windows |
| `tap` | `x y [hold_ms]` | Injects a tap or long press at non-negative coordinates (`hold_ms` integer `300` to `3000`) |
| `swipe` | `x1 y1 x2 y2 [duration_ms]` | Injects a plain swipe (`duration_ms` integer `1` to `5000`, default `300`) |
| `swipe-catch` | `x1 y1 x2 y2 [duration_ms [after_ms [hold_ms [back_px]]]]` | Injects a guarded flick followed by a catch that stops list glide (`duration_ms` integer `1` to `5000`, default `300`) |
| `held-drag` | `x1 y1 x2 y2 [duration_ms [hold_ms]]` | Injects a drag that holds stationary before lift (`duration_ms` integer `1` to `5000`, default `300`; `hold_ms` clamped to `150` to `500`) |
| `key` | `code\|back\|home\|recents\|enter\|del` | Injects an Android key event (`code` integer `0` to `1000`) |
| `type` | `text` | Types text into the focused field (max `4096` characters) |
| `clear` | none | Clears text in the focused field |
| `serve-stdin` | none | Reads one JSON request per line (`{"op": "..."}`, max `65536` characters per line) and writes one JSON reply per line until EOF or `{"op": "quit"}` |

### `serve-stdin` JSON protocol

Each request line must be a single strict JSON object with a string `op` field and no trailing tokens. Explicit `null` values are rejected rather than replaced with defaults, and integer parameters require exact whole-number JSON values. Malformed lines return a fixed `"invalid JSON request"` error without echoing the input line, and oversized lines are drained safely without buffering the full line.

```json
{"op": "ping"}
{"op": "capture", "opts": {"ime_window": true, "max_depth": 40}}
{"op": "tap", "x": 540, "y": 1200, "count": 2, "interval_ms": 120}
{"op": "tap", "x": 540, "y": 1200, "hold_ms": 600}
{"op": "swipe", "x1": 540, "y1": 1800, "x2": 540, "y2": 500, "duration_ms": 300}
{"op": "swipe_catch", "x1": 540, "y1": 1800, "x2": 540, "y2": 500, "duration_ms": 300, "catch_after_ms": 150, "catch_hold_ms": 150, "catch_back_px": 40}
{"op": "held_drag", "x1": 540, "y1": 1800, "x2": 540, "y2": 500, "duration_ms": 300, "hold_ms": 200}
{"op": "key", "key_code": 4}
{"op": "type", "text": "hello", "secret": false}
{"op": "quit"}
```

Parameter bounds and reply details:

- **Tap gestures.** `count` accepts integers `1` to `10`, `interval_ms` accepts integers `40` to `500` (default `120`), and `hold_ms` accepts integers `300` to `3000`. `hold_ms` cannot be combined with `count > 1`.
- **Guarded flick-catch (`swipe_catch`).** Optional `catch_after_ms` clamps to `0` to `300` (default `150`), `catch_hold_ms` clamps to `100` to `300` (default `150`), and `catch_back_px` defaults to `0`. Replies include `skip_reason` (`null` when the catch ran, or a reason such as `end_on_toggle`, `end_on_control`, `end_on_overlay`, `end_outside_list`, `end_not_readable`, or `no_room` when the catch was skipped to avoid pressing a control or open keyboard).
- **Text entry (`type`).** `text` must be a JSON string (at most `4096` characters). Android's virtual keyboard key map only injects characters that map directly to key events; supplementary characters (such as emoji) and unmappable characters are rejected before any key event is sent. If the input system rejects or fails an event mid-string, `type` stops injecting, releases any pressed keys, returns `"ok": false` with `injected` and `expected` counts, and never echoes the text.

## License

GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See [LICENSE](LICENSE).
