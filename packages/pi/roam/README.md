# Lusor Phone Use

Control real iPhones and Android phones and extract mobile app data inside Pi Roam, using either phones on your computer or Lusor Cloud.

This folder contains the native Pi Roam 1.10.0 plugin (`plugin.json` and `AgentTools` switches, plugin name `lusor.phone-use`) shipped inside `@lusor/pi-phone-use`. The plugin code in `roam/` has zero runtime dependencies outside Pi Roam, React, and Node built-ins.

## Install in Pi Roam Desktop

1. Open **Plugins** in Pi Roam Desktop and click **Add plugin**.
2. Paste `https://github.com/lusor-ai/lusor@pi-roam` into the **Source** box.
3. Click **Look up**, then click **Install** and apply plugin changes.

The `pi-roam` branch on `lusor-ai/lusor` mirrors the zero-dependency `packages/pi/roam/` files at branch root with no `package.json`, so Pi Roam Desktop installs it from the UI using `git` alone without needing `npm`. After you apply plugin changes, the **Lusor** switches and **Lusor Cloud** settings appear under workspace settings so you can toggle individual tools and store your encrypted API key per place.

### Other install options

- **Pi Roam on a Node server (where `npm` is available):** install `npm:@lusor/pi-phone-use`.
- **Pi CLI (terminal):** run `pi install npm:@lusor/pi-phone-use`.
- **Local folder:** clone `https://github.com/lusor-ai/lusor.git`, open **Plugins**, click **Add plugin**, and point **Source** at `packages/pi/roam` (or run `pi-roam plugin install ./lusor/packages/pi/roam`).

## Configure cloud or local phones

### Lusor Cloud

1. Create an API key in [app.lusor.ai](https://app.lusor.ai/?utm_source=pi-roam&utm_medium=plugin&utm_campaign=pi-phone-use) under workspace **API keys**.
2. Open **Settings**, choose **Lusor**, and paste your API key into **New API key** (plus an optional custom API URL if needed), then choose **Save Lusor Cloud settings**. Pi Roam encrypts the key in its vault; plaintext keys never leave the server.
3. Alternatively, export `LUSOR_API_KEY` (and optional `LUSOR_API_URL`) in your login shell profile (`~/.zshrc` or `~/.bashrc`). Pi Roam reads login-shell variables automatically through `pi.shell-env` when no saved vault key is set.
4. Pair your own iPhone or Android phone in the Lusor web app ([app.lusor.ai/devices](https://app.lusor.ai/devices)), or provision a Cloud Phone there.

Credential precedence per call: saved encrypted key in Pi vault, then login-shell `LUSOR_API_KEY`, then `process.env.LUSOR_API_KEY`.

### Local phones (no Lusor account required)

Local mode drives phones attached to the computer running Pi Roam through the open-source `lusor-ai` CLI:

- Android over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and Android Emulators.
- iPhone through a Mac running WebDriverAgent over an isolated tunnel (`--wda-url` / `wda_url`), USB `iproxy`, or iOS Simulators.

Install the CLI or set `LUSOR_CLI_BIN` in your login shell or environment to point to an executable or `dist/cli.js`:

```sh
npm install -g lusor-ai
```

When launched as a macOS or Linux desktop app, the plugin merges your login-shell `PATH` with standard user bin directories (`/opt/homebrew/bin`, `/opt/homebrew/sbin`, `/usr/local/bin`, `~/.npm-global/bin`, `~/.bun/bin`, `~/.local/bin`, `~/.volta/bin`, `~/.asdf/shims`, and `~/.nvm/versions/node/*/bin`) so `lusor`, `adb`, `iproxy`, `xcrun`, and `node` are found automatically.

Deterministic `direct` and `code` turns need no model API key. Natural-language `prompt` turns and local `agent` tasks use your own model key.

## Live View side pane

Open **Live View** from the session side-pane menu to watch a phone beside your Pi Roam conversation:

- **Lusor Cloud runs:** When an agent starts `agent`, `interact`, `scrape`, `crawl`, or `search` on Lusor Cloud, the pane tracks the active or paused task, streams frames natively from the server into Live View, paints screenshots returned by `interact` and `scrape` calls, and retains the last visible frame when a task finishes. It also provides **Refresh screen**, **Open in Lusor Dashboard**, and **Stop task** actions.
- **Local phones, emulators, and simulators:** Pick a local device from the phone dropdown to stream frames directly over Pi Roam without opening localhost ports:
  - Android Emulators via direct gRPC (`EmulatorController/streamScreenshot`) with `adb exec-out screencap` fallback.
  - Local Android phones over Wi-Fi (`adb connect` and Wireless Debugging) or USB `adb`.
  - Booted iOS Simulators on macOS via `xcrun simctl io <udid> screenshot`.
  - Local iPhones and iOS Simulators running WebDriverAgent over read-only H.264 video when an active stream is running (with `ffmpeg`) or `/vision/screenshot` polling when idle.
- **Local touch and navigation:** Click anywhere on a local Android or WebDriverAgent screen to tap, or use the **Back** and **Home** buttons. Booted iOS Simulators without WebDriverAgent display live screenshots in view-only mode; connect WebDriverAgent for touch and navigation input.
- **Resource and access safety:** Local capture starts only while the Live View pane is open and stops as soon as the pane closes or you switch phones. Only signed-in people with read access to Lusor tools in the session can open Live View, and only people with edit or use access can stream, tap, send navigation keys, or stop tasks.

## Tools

All 8 tools register under the `lusor__phone_use__tools` namespace and can be toggled individually in Pi Roam Settings:

| Tool | What it does | Mode |
| --- | --- | --- |
| `devices` | Lists cloud and local phones, inspects one phone, or checks cloud occupancy. | Local and cloud |
| `interact` | Drives one screen turn by turn with `direct` actions, `code` scripts, or `prompt`. | Local and cloud |
| `agent` | Runs the Lusor phone agent on a multi-step task, checks status, replies, or stops it. | Local and cloud |
| `scrape` | Reads one app screen as markdown, JSON (cloud only), or screenshot. | Local and cloud |
| `crawl` | Walks multiple pages of an app read-only within `limit` and `max_depth`. | Local and cloud |
| `map` | Lists known `app://` addresses for an app without touching a phone. | Cloud only |
| `search` | Searches TikTok, Instagram, or YouTube and reads video results. | Cloud only |
| `account` | Checks balance, shows pairing steps, lists or installs catalog apps, and points phone purchases, removals, and wipes to the Lusor web app. | Cloud only |

## Targeting in interact

`interact` uses one 0-based addressing model:

- Generational snapshot refs from `{ type: "state" }`: `{ type: "tap", ref: "e0", seq: 1 }` and `{ type: "fill", ref: "e2", seq: 1, text: "query" }`.
- 0-based declarative selectors: `{ type: "tap", text: "Settings", index: 0 }`, `desc`, or `res`.
- Visual descriptions (`{ describe }`, such as `await phone.tap({ describe: "the search icon" })` in `code`) where visual grounding is available.
- Raw coordinates: `{ type: "tap", x: 200, y: 640 }`.

When a snapshot ref is outdated, the turn stops without tapping or typing and returns `stale_ref` with a fresh screen in `output`.

## Account safety

Purchasing, removing, and wiping phones happen in the Lusor web app ([app.lusor.ai/devices](https://app.lusor.ai/devices)). Calling `account` with `add_phone`, `remove_phone`, or `wipe_phone` makes no Lusor API calls and returns the dashboard link with `applied: false`.

## License

MIT
