# Lusor Local Android app

Lusor Local (`ai.lusor.local`) is a self-contained open-source Android APK for on-device UI inspection, input control, notification capture, and live MJPEG screen streaming over HTTP and WebSocket. It runs locally on the phone with no account, no analytics, and no remote server dependencies.

## Features

- **Dual-mode on-device engine.** Starts immediately after install with Android Accessibility Service (`Accessibility` mode) and optionally upgrades to the bundled standalone DEX engine (`Full Access DEX` mode) using on-device Wireless Debugging pairing or Shizuku.
- **Shared Android engine.** Compiles directly against `../android-engine/src` and embeds the standalone `lusor-android-engine.dex` asset built by `../android-engine/build.sh` with zero duplicated engine source.
- **Local HTTP, WebSocket, and MJPEG server.** Binds `127.0.0.1:8080` by default. Optional LAN mode (`0.0.0.0`) enforces a locally generated 256-bit Bearer token stored in Android Keystore AES-256-GCM encryption on every endpoint except `GET /health`.
- **Notifications.** Captures notifications via `NotificationListenerService` into a bounded 100-entry ring buffer and streams live notification events over `/ws`.
- **Interactive element overlay.** Optional non-touchable `TYPE_ACCESSIBILITY_OVERLAY` window that draws bounding boxes and indices for clickable, editable, and scrollable controls. Off by default.

## Requirements and engine modes

Lusor Local requires **Android 12 or higher (API 31+)** because on-device Wireless Debugging pairing uses TLS keying material export (`SSLSockets.exportKeyingMaterial`).

| Mode | Setup required | Capabilities |
| --- | --- | --- |
| `accessibility` | Install APK on Android 12+ (API 31+) and enable **Lusor Local Automation** in Android Accessibility Settings (no computer or ADB required) | Structured `/tree` capture (`UiCapture`), tap, long press, multi-tap, swipe, zero-fling `held_drag`, text entry and clear, global Back/Home/Recents/Notifications/Quick Settings, app listing and launch, `/screenshot`, MJPEG `/stream`, interactive element overlay |
| `dex` (Wireless Debugging) | Pair once via on-device Wireless Debugging (`Pair` button) and tap `Connect` | Shell-uid `UiAutomation` `/tree` capture and `InputManager` injection (`tap`, `swipe`, `swipe_catch`, `held_drag`, arbitrary Android key codes, `type`, `clear`), plus ADB `screencap` `/screenshot` and MJPEG `/stream` even without Accessibility. Interactive element overlay and the `notifications` shade / `quick_settings` global actions still require Accessibility Service. |
| `dex` (Shizuku) | Install Shizuku running as shell uid 2000, tap `Grant Shizuku`, and tap `Connect` | Shell-uid `UiAutomation` `/tree` capture and `InputManager` injection (`tap`, `swipe`, `swipe_catch`, `held_drag`, arbitrary Android key codes, `type`, `clear`). Screenshots (`/screenshot`), MJPEG `/stream`, interactive element overlay, and the `notifications` shade / `quick_settings` global actions still require Accessibility Service when connected over Shizuku alone. |

If DEX disconnects during a read-only call (`/tree`), the server falls back automatically to Accessibility when enabled. If DEX disconnects during a mutating action after dispatch may have started, the server marks DEX disconnected and returns `ok: false` with `outcome_unknown: true` instead of replaying the action on Accessibility; subsequent actions then use Accessibility.

## Build

Requirements: JDK 17 and Android SDK platform API 34 (`platforms;android-34`) plus build-tools `34.0.0` (`build-tools;34.0.0`).

```bash
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
./gradlew :app:assembleDebug :app:assembleRelease
```

Gradle compiles `../android-engine/build.sh` in an isolated temporary directory, embeds `lusor-android-engine.dex` uncompressed in APK assets, and writes:

- `app/build/outputs/apk/debug/app-debug.apk`
- `app/build/outputs/apk/release/app-release-unsigned.apk`

## Install and connect

Install the APK directly on the phone, over Wi-Fi ADB (`adb connect` or Wireless Debugging), over USB ADB, or on an Android Emulator:

```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -n ai.lusor.local/.ui.MainActivity
```

### Loopback access over ADB forward (default)

By default, the server binds `127.0.0.1:8080`. Forward the port over Wi-Fi ADB, USB ADB, or an Android Emulator:

```bash
adb forward tcp:8080 tcp:8080
curl -s http://127.0.0.1:8080/health
curl -s http://127.0.0.1:8080/info
curl -s http://127.0.0.1:8080/tree
curl -s http://127.0.0.1:8080/screenshot -o screen.png
```

### LAN access with Bearer token

Toggle **Allow Wi-Fi / LAN** in the app to bind `0.0.0.0:8080` and copy the generated 256-bit Bearer token. Every endpoint except `GET /health` requires the `Authorization: Bearer` header (query-string tokens are not accepted):

```bash
PHONE_IP="192.168.1.50"
TOKEN="your-64-hex-char-token"
curl -s "http://${PHONE_IP}:8080/health"
curl -s -H "Authorization: Bearer ${TOKEN}" "http://${PHONE_IP}:8080/info"
curl -s -H "Authorization: Bearer ${TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"op":"tap","x":540,"y":1200}' \
  "http://${PHONE_IP}:8080/action"
```

## HTTP, WebSocket, and MJPEG API

All JSON endpoints enforce strict JSON parsing (rejecting raw CR/LF, duplicate keys, trailing tokens, explicit `null` for required or numeric fields, negative coordinates, durations above `5000` ms, and text above `4096` characters) and execute fixed-argument device verbs only.

| Endpoint | Method | Description |
| --- | --- | --- |
| `/health` | `GET` | Health check (`{"ok":true,"app":"lusor-local","version":"0.1.0"}`); exempt from Bearer auth |
| `/info` | `GET` | Device metadata, display dimensions, active engine mode (`dex`, `accessibility`, `none`), permission states, and server bind config |
| `/tree` | `GET` | Structured UI tree JSON (`?ime_window=true\|false&max_depth=1..200&min_size_px=0..4096`) |
| `/screenshot` | `GET` | Raw `image/png` by default, or `image/jpeg` with `?format=jpeg&quality=30..90` |
| `/stream` | `GET` | Live `multipart/x-mixed-replace; boundary=lusorframe` MJPEG stream (`?fps=1..5&quality=30..90`, max 2 concurrent clients) |
| `/apps` | `GET` | List launchable apps (`package` and `label`) |
| `/apps/open` | `POST` | Launch an app by package name (`{"package":"com.android.settings"}`) |
| `/notifications` | `GET` | List stored notifications (newest first, up to 100 entries) and listener connection status |
| `/notifications/clear` | `POST` | Clear the local notification ring buffer |
| `/action` | `POST` | Run one device action: `tap`, `swipe`, `swipe_catch`, `held_drag`, `key`, `type`, `clear`, `back`, `home`, `recents`, `notifications` (opens the notification shade; requires Accessibility), `quick_settings` (requires Accessibility), `overlay` (requires Accessibility), or `open_app` |
| `/ws` | `GET` | RFC 6455 WebSocket accepting the same JSON commands as `/action` plus `ping`, `info`, `tree`, `apps`, `notifications` (reads stored notification history), and `notifications_clear`, and pushing live `{"event":"notification","notification":{...}}` frames. To open the notification shade over WebSocket, send `{"op":"notifications","action":true}` or `{"op":"key","key":"notifications"}`. |

### Example `/action` payloads

```json
{"op":"tap","x":540,"y":1200}
{"op":"tap","x":540,"y":1200,"hold_ms":600}
{"op":"tap","x":540,"y":1200,"count":2,"interval_ms":120}
{"op":"swipe","x1":540,"y1":1800,"x2":540,"y2":600,"duration_ms":300}
{"op":"held_drag","x1":540,"y1":1800,"x2":540,"y2":600,"duration_ms":300,"hold_ms":200}
{"op":"swipe_catch","x1":540,"y1":1800,"x2":540,"y2":600,"duration_ms":300}
{"op":"type","text":"hello","clear":true,"secret":false}
{"op":"clear"}
{"op":"key","key":"back"}
{"op":"overlay","enabled":true}
{"op":"open_app","package":"com.android.settings"}
```

## License

GNU Affero General Public License v3.0 only (`AGPL-3.0-only`). See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt) (also packaged inside built APKs at `assets/THIRD_PARTY_NOTICES.txt`).
