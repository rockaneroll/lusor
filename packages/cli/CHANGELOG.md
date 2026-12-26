# Changelog

## [0.2.10] (2026-12-26)

### Breaking Changes

- Replaced `page.*` with flat `phone.*` methods in `lusor interact --code` and renamed internal mobile-agent tools from `device_*` to `phone_*`. Update `lusor interact --code` scripts from `page.*` to `phone.*` and rename custom `device_*` tool calls to `phone_*`.

### Added

- Added `lusor run --skill <path>` to load and test a local app skill directly on a connected device. [#108](https://github.com/lusor-ai/lusor/pull/108) by [@chiragdhunna](https://github.com/chiragdhunna).

### Fixed

- Pasted non-ASCII text on Android using Ctrl+V with `KEYCODE_PASTE` fallback so Unicode input lands reliably in Flutter apps across both `@lusor/local` ([#105](https://github.com/lusor-ai/lusor/pull/105) by [@ahmednfwela](https://github.com/ahmednfwela)) and the Rust `adb` driver ([#107](https://github.com/lusor-ai/lusor/pull/107) by [@ahmednfwela](https://github.com/ahmednfwela)).
- Shared `adb` `no permissions` state parsing across `lusor devices`, `lusor run`, `lusor doctor`, and `lusor browser`. [#102](https://github.com/lusor-ai/lusor/pull/102) by [@rockaneroll](https://github.com/rockaneroll).
- Hardened local `stale_ref` retry matching, top-level `phone_type` text payloads, Android prefilled placeholder clearing, and trailing iOS stream-miss handling.

## [0.2.9] (2026-12-25)

### Added

- Added iPhone `fill` support for native `XCUIElementTypePickerWheel` controls via WebDriverAgent `set_value`. [#94](https://github.com/lusor-ai/lusor/pull/94) by [@pavel-zolotov](https://github.com/pavel-zolotov).

### Security

- Added a hybrid send guard with an explicit `irreversible` flag, an 8-language backstop, a local BYOK confirmation checker, and a user-confirmed single-use screen-scoped send override.

## [0.2.8] (2026-12-25)

### Added

- Added `lusor skills list` and `lusor skills install` with `--lang en|ko` (defaulting to `en`, normalizing `en-*` and `ko-*` tags) for single-language skill installs (`SKILL.ko.md` installed as `SKILL.md`, translated `references/*.ko.md` replacing English counterparts, per-skill English fallback, clean `en` and `ko` switching, bounded downloads, and target confinement checks).
- Added `--lang en|ko` on local `lusor run` and `lusor interact` commands (forwarded through `LUSOR_SKILL_LANG`, normalized cleanly, and refused with exit code 2 on invalid values or with `--cloud`).

### Security

- Updated local destination checks (`send-guard`) to inspect enclosing clickable controls, sibling chip labels, and multi-word labelled icon buttons so suggested-reply chips trigger destination verification. Reported by [@dprolificanthropos](https://github.com/dprolificanthropos).

### Fixed

- Fixed concurrent test flakes in the local Android `adb` test suite on macOS and Linux Bash.

## [0.2.7]

- Added local Android Korean Hangul and full Unicode typing over `adb` via an embedded MIT clipboard helper and `KEYCODE_PASTE`, keeping pure ASCII on the fast `input text` path. Unicode `type_secret` inputs are marked `EXTRA_IS_SENSITIVE` on Android 13+ so system UI hides clipboard previews, then cleared after pasting.
- Refreshed Android `wm size` dynamically on every screen capture so foldable phones (such as Galaxy Z Fold and Flip) update display bounds mid-run without clipping elements.
- Added 9 Korean app names (Baemin, CatchTable, Coupang, KakaoMap, KakaoTalk, KORAIL, Naver, Naver Map, Olive Young) to `@lusor/format`.
- Updated lusor doctor to show different recovery steps for offline Android devices, missing USB permissions and pending authorization. [#87](https://github.com/lusor-ai/lusor/pull/87) by [@leonhelfinger](https://github.com/leonhelfinger).

## [0.2.6]

- Switched `lusor-ai`, `@lusor/local`, and `@lusor/agent-service` from `AGPL-3.0-only` to the MIT License.
- Added `--code-file <path>` (including `-` for stdin) to `lusor interact` so multi-line `page.*` scripts run reliably on Windows and POSIX shells without quoting issues, and documented direct-action vs snapshot field names.
- Fixed Android screen reads that skipped elements with single-quoted XML attributes. [#71](https://github.com/lusor-ai/lusor/pull/71) by [@kaustumbh7](https://github.com/kaustumbh7).
- Added Android 16 drawing order to local screen reads so Lusor can compare overlapping controls. [#77](https://github.com/lusor-ai/lusor/pull/77) by [@kaustumbh7](https://github.com/kaustumbh7).

## [0.2.5]

- Added a once-per-user GitHub star nudge written to `stderr` after the first successful local `run`, `scrape`, `crawl`, or `interact` run. The nudge is suppressed when `stderr` is not a TTY or when `CI`, `--json`, `LUSOR_NO_STAR_NUDGE`, or `DO_NOT_TRACK` is set, and completion is persisted at `~/.lusor/star-nudge-shown` (or under `$LUSOR_STATE_DIR` or `$XDG_STATE_HOME`).

## [0.2.4]

- Local Windows runs no longer fail with `EPERM` from directory or file `fchmod` during artifact and session directory setup, while still refusing symlink and non-directory targets on Windows and enforcing `0o700`/`0o600` permissions on POSIX.
- Local Android `open_app` and `start_app` now resolve the app launcher activity via `cmd package resolve-activity --brief` and launch with `am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n` before falling back to `monkey`, avoiding long `monkey` hangs on devices that stall on package-only launches.

## [0.2.3]

- Local Android `adb` runs now read the device's real lock and screen-on state from `dumpsys window`, so unlocked local Android phones and emulators are no longer refused as locked during `lusor scrape`, `lusor crawl`, `lusor interact`, and `lusor run`.

## [0.2.2]

- `lusor init` now strips pre-existing `Authorization` headers from Codex `[mcp_servers.lusor.http_headers]` and `[mcp_servers.lusor.env_http_headers]` subtables while keeping unrelated headers and TOML comments, and refuses non-patchable inline or dotted header forms instead of carrying static credentials across auth modes or MCP origins.

## [0.2.1]

- `lusor doctor` now refuses non-loopback plaintext `http://` values for `LUSOR_API_URL` and `LUSOR_MCP_URL` before sending requests, and `lusor init` refuses non-loopback `http://` `LUSOR_MCP_URL` values with exit code 2.
- `lusor doctor` now matches AI client MCP entries against the exact target Lusor MCP endpoint, reports `ready.mcpConfigured` alongside `ready.mcp`, and marks OAuth-only configs as `warn` until sign-in completes in the client.
- `lusor doctor` validates Codex token environment variable references without echoing untrusted config values, and `lusor init` omits parser excerpts when reporting malformed JSON or TOML configs.
- `lusor init` now preserves unrelated per-server settings, custom JSON headers, and TOML comments when updating existing Lusor entries, refuses non-patchable inline or dotted TOML forms, and refuses to replace symbolic links.

## [0.2.0]

- Added `lusor doctor` to inspect local runtime, Android `adb` devices (Wi-Fi, USB, and emulators), iPhone WebDriverAgent and `iproxy`, `ffmpeg`, model provider keys, Lusor Cloud `LUSOR_API_KEY` auth, and MCP client configuration in one JSON report with fix hints and readiness exit codes.
- Added `lusor init` to configure Lusor's remote MCP server in Claude Code, Cursor, Codex, and Pi with auto-detection, `--all`, `--client`, `--auth oauth|api-key`, `--scope user|project`, and `--dry-run`. Existing config entries and TOML comments are preserved, unchanged files are skipped, and raw API keys are never written to disk.

## [0.1.0]

First release of `lusor-ai` (installs the `lusor` and `lusor-ai` commands).

- `lusor devices`, `lusor run`, `lusor scrape` and `lusor crawl` drive your own phone with your own model key, with no Lusor account. An Android phone connects over `adb`. An iPhone or iOS Simulator connects through the Lusor WebDriverAgent runner: pass `--wda-url <url>` or set `LUSOR_WDA_URL`.
- `--read tree` reads the phone's UI tree and is the default. `--read hybrid` also shows your model screenshots, and `--read screen` shows it screenshots only. `lusor scrape --read hybrid --formats markdown,screenshot` returns a page's text and a screenshot of its first screen.
- `lusor crawl` on an Android phone opens the rows of its start page and reads the pages they open. `--limit` sets the most pages to read, 10 by default, with no maximum, and `--max-depth` caps the depth at 0 to 2.
- `--record` saves a video of the run as `recording.mp4` and its steps as `steps.json` on your computer. On an iPhone the video carries the app's audio when ReplayKit Broadcast sends it; the screenshot stream and saved screenshots are video only. Nothing is uploaded.
- `lusor scrape <app://tiktok|instagram/reels|youtube/shorts> --formats video` watches one video of a feed app on your own phone, and `lusor crawl <address> --formats video` watches up to `--limit` videos, one document each. Your own vision model reads each video's frames and your own Whisper-compatible transcriber its speech. `--max-seconds` sets how long each video is watched and `--prompt` what to ask it. Set `LUSOR_VIDEO_READER_*` and `LUSOR_VIDEO_TRANSCRIBER_*`, or `OPENAI_API_KEY`.
- `lusor interact` works on a screen turn by turn. `--direct` runs phone actions and `--code` runs a `page` script, both with no Lusor account and no model key, and `--prompt` has the agent do the steps. `--id` continues the interact, and a tap or fill by snapshot ref reuses the last screen read. `--formats markdown,screenshot` reads the screen a turn ends on, `--formats video` watches the video on it, and `--stop` ends the interact. Add `--cloud` to run it on Lusor Cloud.
- `lusor browser` prints the Chrome DevTools Protocol address of Chrome on an Android phone for Playwright. Over `adb` it forwards a local port until Ctrl-C, and with `--cloud` it prints the phone's Lusor Cloud address.
- Add `--cloud` to run `devices`, `run`, `scrape` and `crawl` on Lusor Cloud with `LUSOR_API_KEY`, along with `lusor map` and `lusor search`.

Every command prints JSON and exits 0 when it completed, 1 when the run failed and 2 when the request was refused.
