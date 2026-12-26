# Lusor iOS runner

This package builds the local iOS XCTest runner used by Lusor's device tools. It supports iPhones and iOS Simulators. The runner exposes a small HTTP API for device actions, accessibility reads, screenshots, screen and app-audio streaming, settings and clipboard access.

The runner binds to `127.0.0.1` by default. `USE_IP` can name another address only when it is a loopback address or belongs to a point-to-point tunnel interface, such as the encrypted CoreDevice tunnel a Mac opens to an iPhone over Wi-Fi. The runner refuses an address on a shared Wi-Fi or LAN interface, a wildcard address such as `0.0.0.0`, and any value that is not an IP address. With a refused `USE_IP`, the runner does not start. The runner has no authentication. To reach it from another machine, forward a port over a tunnel that ends at `127.0.0.1`, such as `iproxy` over USB or an SSH port forward. Requests with an `Origin` header are refused. The server also checks the `Host` header and requires `application/json` for state-changing requests.

## Routes

| Method | Route | Purpose |
|---|---|---|
| `POST` | `/gestures/tap`, `/gestures/swipe`, `/gestures/longPress`, `/gestures/drag` | Send a tap, swipe, long press or drag. |
| `POST` | `/inputs/type`, `/inputs/secret`, `/inputs/launch`, `/inputs/kill`, `/inputs/key`, `/inputs/set_value` | Type text, enter protected text, launch or stop an app, send a key, or set a value. |
| `GET`, `POST` | `/vision/screenshot` | Return a PNG screenshot. |
| `GET`, `POST` | `/vision/a11y`, `/state` | Read the accessibility tree and device state. A tree read that runs past the `tree_read_ax_timeout_ms` setting (4 s by default) answers HTTP 503 `snapshot_timeout`. When the runner cannot set that timeout, the read does not run and the route answers HTTP 503 `snapshot_timeout_unavailable`. With `{"purpose": "passcode_check"}`, `/state` reads SpringBoard and every other active app, and returns the foreground app's bundle id in `phone_state.packageName`. It reads the foreground app's own tree only when that app is SpringBoard, Settings or the system authentication sheet. When the app list is empty, an app or the foreground app cannot be identified, or one of those trees cannot be read, it answers HTTP 503 `passcode_check_unread`. |
| `GET`, `POST` | `/device/clock` | Read the device clock. |
| `POST` | `/list/rows`, `/list/open`, `/list/scroll_to`, `/nav/back` | Inspect and navigate lists. |
| `GET` | `/status` | Return WebDriverAgent status, the runner process's random `ios.runnerInstanceId`, the screen size in points as `ios.screen_bounds` (`width`, `height`, portrait; absent until the runner has read it once) and the active `lusor_settings` values. |
| `POST` | `/wda/getPasteboard`, `/wda/setPasteboard` | Read or write the clipboard using base64 content. |
| `POST` | `/driver/settings` | Replace the runner's tuning settings. |
| `POST` | `/stream/start`, `/stream/stop` | Start or stop the ReplayKit broadcast on an iPhone. |
| `GET` | `/stream` | Report the broadcast state. |
| `GET` | `/stream/clock` | Return the phone's host clock in microseconds, the clock that stamps stream pictures. |
| `POST` | `/stream/screenshot/start`, `/stream/screenshot/stop` | Start or stop a silent H.264 stream built from screenshots, with no ReplayKit prompt. |
| `GET` | `/stream/screenshot` | Report the screenshot stream state. |

Each route above also answers at `/runner/<runnerInstanceId>/<route>`. There the runner runs it only when `<runnerInstanceId>` is its own, and names itself in the `Lusor-Runner-Instance` reply header. A runner with another id answers HTTP 409 `runner_mismatch` and runs nothing. The id tells one runner process from another and is not a credential.

The runner returns HTTP 403 for routes outside this list, including WebDriver session-management routes.

If the runner cannot put the accessibility timeout back after a bounded read, it retries once. Until the timeout is back, the gesture, input, list and `/nav/back` routes answer HTTP 503 `ax_timeout_unrestored` and send nothing. Each of those requests tries the restore again first.

The runner serves its routes one at a time, except `/status` and `/vision/screenshot`, which answer while another route runs, on any connection. A screenshot still waits for an accessibility read already in progress, because XCTest handles both requests in turn.

## Streaming

The `WebDriverAgentBroadcast` ReplayKit extension sends the screen as H.264 on device port 9300 and the app's sound as AAC on port 9301. It never captures the microphone. The screenshot stream sends H.264 on port 9302 by default and carries no audio. The stream listeners bind the same address as the HTTP server and follow the same `USE_IP` rules. A stream does not start when `USE_IP` is refused. `LusorBroadcastPipeline/` encodes and serves both streams and links into the runner through the unified `crates/lusor-ios-runner` static library.

## Build and run

Build on macOS with Xcode and Rust installed. The Xcode build compiles the unified `lusor-ios-runner` Rust static library (`crates/lusor-ios-runner`, combining the command denylist, ReplayKit broadcast pipeline, and runner logic) with `cargo` and embeds the broadcast extension in the runner.

To prebuild both device and Simulator static archives ahead of an Xcode build (or after editing `crates/lusor-ios-runner`, `apps/shared-adb-lib`, or `apps/ios-wda/LusorBroadcastPipeline`), run from the repository root:

```bash
bash apps/ios-wda/Scripts/build-ios-runner-lib.sh
```

### iOS Simulator (unsigned)

Build the runner unsigned for an iOS Simulator, then launch it against a booted simulator UDID (`xcrun simctl list devices booted`):

```bash
xcodebuild build-for-testing \
  -project apps/ios-wda/WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath apps/ios-wda/build/sim \
  CODE_SIGNING_ALLOWED=NO

xcodebuild test-without-building \
  -project apps/ios-wda/WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner \
  -destination "platform=iOS Simulator,id=<SIMULATOR_UDID>" \
  -derivedDataPath apps/ios-wda/build/sim \
  CODE_SIGNING_ALLOWED=NO
```

The Simulator runner answers directly on `http://127.0.0.1:8100`.

### Physical iPhone (signed)

Physical iPhones require code signing with your Apple Development team. Pass your team ID (or configure signing for `WebDriverAgentRunner` and `WebDriverAgentBroadcast` in Xcode), build for your connected iPhone UDID (`xcrun devicectl list devices`), and start the runner:

```bash
xcodebuild build-for-testing \
  -project apps/ios-wda/WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner \
  -destination "id=<DEVICE_UDID>" \
  -derivedDataPath apps/ios-wda/build/device \
  DEVELOPMENT_TEAM="<YOUR_TEAM_ID>" \
  -allowProvisioningUpdates

xcodebuild test-without-building \
  -project apps/ios-wda/WebDriverAgent.xcodeproj \
  -scheme WebDriverAgentRunner \
  -destination "id=<DEVICE_UDID>" \
  -derivedDataPath apps/ios-wda/build/device \
  DEVELOPMENT_TEAM="<YOUR_TEAM_ID>"
```

For an iPhone over USB, forward port `8100` (and `9300`, `9301`, `9302` for video and app-audio streams) with `iproxy 8100 8100` so `lusor` can reach it at `http://127.0.0.1:8100`.

The runner uses WebDriverAgent's BSD license. The separate `LICENSE` file contains its terms.
