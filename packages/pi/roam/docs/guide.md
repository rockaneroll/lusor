# Lusor phone use guide

Control real iPhones and Android phones and extract mobile app data from Pi Roam using the `lusor__phone_use__tools` namespace.

## Choosing a tool

- Start with `devices({ action: "list" })` to see Lusor Cloud phones and local phones on this computer.
- Use `map({ url: "app://<app>" })` on Lusor Cloud to list known `app://` addresses before scraping or crawling.
- Use `scrape` to read one app screen as markdown, structured JSON (cloud only), or a screenshot.
- Use `crawl` to walk multiple pages of an app read-only within `limit` and `max_depth`.
- Use `interact` for turn-by-turn actions on one screen (`direct`, `code`, or `prompt`).
- Use `agent` for multi-step goals that need judgment.
- Use `search` on Lusor Cloud to search TikTok, Instagram, or YouTube and read video results.
- Use `account` on Lusor Cloud for workspace balance, phone pairing instructions, and app catalog installs. Purchasing, removing, and wiping phones happen in the Lusor web app (https://app.lusor.ai/devices).

## Local and cloud modes

For Lusor Cloud, save an API key in Pi Roam under **Settings**, **Lusor**, **Lusor Cloud** (encrypted in Pi's vault), or export `LUSOR_API_KEY` in your login shell. Saved vault keys take precedence over login-shell and process environment variables.

Pass `mode: "local"` to drive a phone attached to this computer through the `lusor` CLI with no Lusor account. Local mode supports:

- Android over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and Android Emulators.
- iPhone through WebDriverAgent over an isolated tunnel (`wda_url` / `--wda-url`), USB `iproxy`, or iOS Simulators.

The plugin merges your login-shell `PATH` with standard macOS and Linux user bin directories so `lusor`, `adb`, `iproxy`, `xcrun`, and `node` work when Pi Roam runs as a desktop app.

When `mode` is omitted, calls run locally if `wda_url`, a `local-` id, or a URL device is passed, or when no cloud API key is configured. Otherwise calls run on Lusor Cloud. `map`, `search`, and `account` run on Lusor Cloud only.

## 0-based interact targeting

`interact` uses one 0-based addressing model across cloud and local runs:

1. Read the current screen with `direct: [{ type: "state" }]`. The response carries a monotonic `seq` and snapshot refs (`e0`, `e1`, ...).
2. Target controls by snapshot ref (`{ type: "tap", ref: "e0", seq: 1 }`, `{ type: "fill", ref: "e2", seq: 1, text: "hello" }`), 0-based declarative selectors (`{ type: "tap", text: "Search", index: 0 }`, `desc`, or `res`), visual descriptions (`{ describe }` where supported, such as `await phone.tap({ describe: "the search icon" })` in `code`), or raw coordinates (`{ type: "tap", x: 200, y: 640 }`).
3. If the screen changed, a ref action stops without tapping or typing and returns `stale_ref` with a fresh screen in `output`. Retry only the refused action against the new `seq` and refs.

## Live View side pane

Open **Live View** from the session side-pane menu to watch phones beside the conversation:

- Active and paused Lusor Cloud runs (`agent`, `interact`, `scrape`, `crawl`, and `search`) stream frames natively from the server into Live View, paint screenshots returned by `interact` and `scrape` calls, and retain the last visible frame when the task finishes. Cloud phones include **Refresh screen**, **Open in Lusor Dashboard**, and **Stop task** (while active).
- Local Android Emulators, USB and Wi-Fi Android phones, booted macOS iOS Simulators, and WebDriverAgent iPhones appear in the phone picker and stream live while the pane is open.
- Click a local Android or WebDriverAgent screen to tap, or use **Back** and **Home**. Booted iOS Simulators without WebDriverAgent show live screenshots in view-only mode.

## Polling and safety rules

- Cloud tasks (`interact`, `agent`, `scrape`, `crawl`, `search`) return an `id`. If `finished` is `false`, call the same tool again with that `id` instead of starting a second job.
- When `agent` stops with `status: "awaiting_human"`, answer normal questions with `action: "reply"`. Password and 2FA prompts (`question.secret: true`) must be entered in the Lusor app.
- Purchasing, removing, and wiping phones (`add_phone`, `remove_phone`, `wipe_phone`) happen in the Lusor web app (https://app.lusor.ai/devices). Calling those actions returns the dashboard link with `applied: false` and makes no Lusor API calls.
