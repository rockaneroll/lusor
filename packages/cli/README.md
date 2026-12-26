# lusor-ai

Turn mobile apps into agent-ready data from the command line. Scrape, crawl and interact with mobile app data on iOS and Android devices, locally or on Lusor Cloud.

Without `--cloud`, a command runs on your computer. It drives your own Android phone over `adb`, or your own iPhone over WebDriverAgent, with your own model key, and needs no Lusor account. With `--cloud`, the same command runs on [Lusor Cloud](https://app.lusor.ai/?utm_source=cli&utm_medium=package&utm_campaign=lusor-cli), on the phones in your Lusor workspace.

## Install

Run it without installing:

```bash
npx lusor-ai --help
bunx --bun lusor-ai --help
```

Or install it once:

```bash
npm install -g lusor-ai
```

Installing `lusor-ai` globally adds the `lusor` command (and `lusor-ai`) to your `PATH`.

`lusor-ai` needs Node 22.19 or later, or Bun. With Bun, run it as `bunx --bun lusor-ai`: `--bun` makes Bun run the command itself, so it works without Node and when an older Node is on your `PATH`.

## Run on your own phone

You need:

- For an Android phone: `adb` on your `PATH`, and the phone with USB debugging turned on. An Android emulator works too.
- For an iPhone: a Mac with Xcode, and the Lusor WebDriverAgent runner running on the iPhone or an iOS Simulator. See [Run on your own iPhone](#run-on-your-own-iphone).
- An API key for your model provider. The default model is `deepseek/deepseek-flash`, which reads `DEEPSEEK_API_KEY`. Pass `--model` to use another one, such as `--model anthropic/claude-sonnet-4-6` with `ANTHROPIC_API_KEY` set.

```bash
export DEEPSEEK_API_KEY="sk-..."

npx lusor-ai devices
npx lusor-ai run "Open Settings and turn on dark mode"
npx lusor-ai scrape app://settings --max-screens 2
npx lusor-ai crawl app://settings

export OPENAI_API_KEY="sk-..."
npx lusor-ai scrape app://tiktok --formats video --prompt "Which product is shown?"
npx lusor-ai crawl app://tiktok --formats video --limit 3 --prompt "Which product is shown?"
```

- `devices` prints the phones it finds as a JSON array: the Android phones attached over `adb`, and an iPhone whose runner answers at `LUSOR_WDA_URL` or `http://127.0.0.1:8100`. It prints `[]` when no phones are connected, or prints a structured error and exits 2 when `adb` is missing and no iPhone runner responds.
- `--device <serial>` picks the phone when more than one is found.
- A local run reads the phone's UI tree (`--read tree`, the default), sends that screen text to your configured model provider, and returns markdown. `--read hybrid` also shows the model screenshots, and `--read screen` shows it screenshots only. Both send the screenshots to your model provider, so the model has to accept images. A scrape returns screenshots with `--formats screenshot` and `--read hybrid` or `--read screen`.
- A local crawl opens each row of its start page's list and reads the pages they open, from the UI tree. `--limit` caps the pages (1 or more, default 10) and `--max-depth` the depth (0 to 2, default 2).
- Screen trees are saved under `./lusor-artifacts/sessions/<session id>/`. `--artifacts <dir>` names another directory.
- Local runs record video only when `--record` is passed. `--record` saves a video of the run as `recording.mp4` and the list of its steps as `steps.json` in the same session directory, and adds `recording` and `stepsPath` to the output. An Android phone records with `adb screenrecord`. An iPhone records the runner's own H.264 stream, and `ffmpeg` on your `PATH` writes the video. Only ReplayKit Broadcast sends the app's audio, and only while the app plays sound, so a Broadcast recording can still be video only. When Broadcast does not start, the iPhone records the runner's screenshot stream, which is video only. The streams come from the runner's host on ports 9300 (video), 9301 (audio) and 9302 (screenshot stream); when you reach the runner through `iproxy`, forward these ports as well as 8100. `LUSOR_WDA_VIDEO_PORT`, `LUSOR_WDA_AUDIO_PORT` and `LUSOR_WDA_SCREENSHOT_VIDEO_PORT` name other local ports. When no stream starts, the iPhone saves screenshots, which `ffmpeg` joins into a silent video; without `ffmpeg` the screenshots stay in a folder. Recording files stay on your machine and are never uploaded to Lusor, while your configured model, vision and transcription providers receive the screen content, video frames and app audio you choose to send.
- `scrape --formats video` watches one video of a feed app: `app://tiktok`, `app://instagram/reels`, `app://youtube/shorts` or another `app://` address. It opens the app where it was left and records a clip of the video on screen for `--max-seconds` (4 to 60, default 15). The video in `videos` carries the handle, caption, like and comment counts, scenes, text on screen and sound title your vision model read from still frames of the clip, the paths of those frames, `hasAudio`, and the `transcript` and `transcriptChunks` your transcriber made from the clip's audio. `--prompt <text>` asks the video a question and adds `answer` and `match`. `--record` also keeps the clip and adds its `clipPath`. `video` is read alone, with no other format, and `ffmpeg` must be on your `PATH`.
- `crawl --formats video` watches up to `--limit` videos (1 or more, default 10) the same way, swiping up to the next video after each. It returns one document per video in `data`, and `videoSecondsWatched` for the whole crawl. It takes `--max-seconds` and `--prompt`, and not `--max-depth` or `--read`.
- `interact --formats video` runs the turn, then watches the video on the screen the turn ended on, with no swipe, and returns it in `data.videos`. `--max-seconds` sets how long, and `--video-prompt <text>` asks it a question, since `--prompt` is the turn's task.
- The video scrape's vision model is any OpenAI-compatible `/chat/completions` endpoint that accepts images. Set `LUSOR_VIDEO_READER_BASE_URL`, `LUSOR_VIDEO_READER_API_KEY` and `LUSOR_VIDEO_READER_MODEL`, or `OPENAI_API_KEY` alone for `gpt-4o-mini`. `--model` does not apply to it. The transcriber reads `LUSOR_VIDEO_TRANSCRIBER_API_KEY` or `OPENAI_API_KEY`, at `LUSOR_VIDEO_TRANSCRIBER_BASE_URL` with `LUSOR_VIDEO_TRANSCRIBER_MODEL` (default `whisper-1`), and may be any OpenAI-compatible `/audio/transcriptions` endpoint. Without a key, each `transcript` is `null` and `warning` says how to add one. An iPhone clip carries the app's audio when ReplayKit Broadcast sends it; Broadcast starts once per scrape. An Android clip is video only.
- `run --skill <path>` loads a local app skill, such as one you are writing, next to the built-in ones: `npx lusor-ai run "Text Anna I'm on my way" --skill ./google-messages`. The path is a skill folder or its `SKILL.md`, and `--skill` can be repeated. A local skill replaces a built-in skill of the same name. A wrong path, a `SKILL.md` that cannot be loaded, or a skill for another platform stops the command with exit code 2 before the run starts.
- The model and its thinking level come from the `config.toml` in this package. Set `MOBILE_USE_CONFIG_PATH` to use your own file.

## Run on your own iPhone

A local command drives an iPhone through the Lusor WebDriverAgent runner, which is in `apps/ios-wda` of the [Lusor repository](https://github.com/lusor-ai/lusor). Its README shows how to build it on a Mac.

1. Build the runner and start it on the iPhone, or on an iOS Simulator, with `xcodebuild test-without-building`.
2. For an iPhone on USB, forward the runner's port to your Mac with `iproxy 8100 8100`, from libimobiledevice. A Simulator's runner already answers on `127.0.0.1:8100`.
3. Point `lusor` at the runner with `--wda-url`, or set `LUSOR_WDA_URL` once:

```bash
npx lusor-ai devices --wda-url http://127.0.0.1:8100
npx lusor-ai run "Open Settings and turn on dark mode" --wda-url http://127.0.0.1:8100

export LUSOR_WDA_URL=http://127.0.0.1:8100
npx lusor-ai scrape app://settings --record
```

- When `LUSOR_WDA_URL` is set, `run`, `scrape`, `crawl` and `interact` drive that iPhone unless `--device` names another phone.
- When neither is set, a local command also looks for a runner at `http://127.0.0.1:8100`, and uses it when it is the only phone found.
- `--device` also takes the runner's address. `--wda-url` and `--device` cannot be used together.

## Run on Lusor Cloud

1. Create a Lusor account at [app.lusor.ai](https://app.lusor.ai/?utm_source=cli&utm_medium=package&utm_campaign=lusor-cli).
2. Create an API key. In [app.lusor.ai](https://app.lusor.ai/?utm_source=cli&utm_medium=package&utm_campaign=lusor-cli), open your workspace and choose **API keys** in the sidebar.
3. Pair your own iPhone or Android phone there, or add a Lusor Phone.

```bash
export LUSOR_API_KEY="your_api_key"

npx lusor-ai devices --cloud
npx lusor-ai run "Open Settings and tell me which Android version this phone runs" --cloud
npx lusor-ai scrape app://settings/general/about --cloud --formats markdown,screenshot
npx lusor-ai crawl app://settings/general --cloud --limit 30 --max-depth 1
npx lusor-ai map app://settings --cloud --search about
npx lusor-ai search "fluffy slippers" --cloud --app tiktok
```

- `map` lists the screens of an app that Lusor already knows, as addresses `scrape` can follow. It never opens the app.
- `search` types a query into the search of TikTok, Instagram or YouTube on your phone and watches the videos it finds. Not every workspace has search yet; where it is missing, the call answers `unsupported_format`. When the search started but reading its progress failed, the error names the search's id and `lusor` exits 1; read it with `GET /v1/search/<id>` instead of starting it again.
- `--device <id>` picks the phone when your workspace has more than one.
- Cloud commands use credits as the [Lusor API](https://docs.lusor.ai) prices them.
- `LUSOR_API_URL` sends the requests to another API origin.
- `LUSOR_USER_AGENT` sets the `User-Agent` of those requests, so a tool that launches `lusor` can name itself.

## Work on a screen turn by turn

`lusor interact` opens an address, then works on the screen the phone shows, one turn per call. Each turn is one of these:

- `--direct <json>` runs phone actions in order, with no model. Pass one action or a list, such as `[{"type":"state"}]` (returns `seq` and generational `ref`s `e0`, `e1`, ... with elements shaped as `{ ref, frame, text, desc, id, class, value }`), `{"type":"tap","ref":"e0","seq":1}`, `{"type":"tap","text":"General"}`, `{"type":"fill","ref":"e1","seq":1,"text":"Wi-Fi"}`, `{"type":"fill","selector":{"text":"Search"},"text":"Wi-Fi"}`, or raw coordinates `{"type":"tap","x":200,"y":400}`.
- `--code <js>` runs a script that drives the phone through `phone`, with no model. Scripts can call `phone.snapshot(opts?)`, `phone.screenshot()`, `phone.tap(target, opts?)`, `phone.longTap(target, opts?)`, `phone.type(target, text, opts?)`, `phone.press(key, target?, opts?)`, `phone.back()`, `phone.home()`, `phone.scroll(direction)`, `phone.swipe(from, to)`, `phone.open(target, opts?)`, `phone.wait(msOrTarget, opts?)`, `phone.text(target)`, `phone.visible(target)`, and `phone.count(target)`. A `target` is `"e4"`, `{ ref, seq? }`, `{ text, index? }`, `{ desc, index? }`, `{ id, index? }` (or `{ res, index? }`), `{ describe }`, or `{ x, y }` (on `tap`/`longTap`). `phone.snapshot()` returns `{ seq, app, title, elements }` where each element uses `{ ref, type, text, desc, res, box }` (note `type`, `box`, and `res` here versus `class`, `frame`, and `id` in `direct` `state`). The value the script returns is the turn's `output`.
- On an iPhone, `phone.type` (or `fill` in `--direct`) on a `PickerWheel` element (a time, date or quantity wheel) moves the wheel to that row instead of typing: `await phone.type({ ref: "e56" }, "35")`, or `{"type":"fill","ref":"e56","text":"35"}` in `--direct`. The text is a row as the wheel shows it (`"35 minutes"`, `"2 min"`). A bare number (`"35"`) works on clock time wheels, but not on every wheel: the Timer needs `"2 min"`. A row it does not have fails, and the error names the row the wheel shows.
- `--code-file <path>` reads a `--code` script from a UTF-8 file, or from stdin when `<path>` is `-`. Use it for multi-line scripts to avoid shell quoting issues and Windows `.cmd` shim newline truncation.
- `--prompt <text>` has the agent do the steps and answer.

```bash
export LUSOR_WDA_URL=http://127.0.0.1:8100

ID=$(npx lusor-ai interact app://settings --direct '[{"type":"state"},{"type":"screenshot"}]' | jq -r .id)
npx lusor-ai interact --id "$ID" --direct '{"type":"tap","ref":"e0","seq":1}' --formats markdown
npx lusor-ai interact --id "$ID" --code 'await phone.back(); const snap = await phone.snapshot(); return snap.elements.length;'
npx lusor-ai interact --id "$ID" --code-file ./steps.js
printf 'const snap = await phone.snapshot();\nreturn snap.elements.map((e) => e.text);\n' | npx lusor-ai interact --id "$ID" --code-file -
npx lusor-ai interact --id "$ID" --prompt "Which row is below General?"
npx lusor-ai interact --id "$ID" --stop
```

- The output carries the interact's `id`. Pass it with `--id` for the next turn, and with `--stop` to end the interact.
- A local interact needs no Lusor account, and its `--direct`, `--code` and `--code-file` turns need no model key. A `--prompt` turn uses your model key, as `lusor run` does.
- A local id starts with `local-`. The interact is kept in `<artifacts>/interact/<id>.json`, and its persisted snapshot state stays under `<artifacts>/sessions/<id>/interact-snapshot.json`, so each later turn takes the same `--artifacts` as the first.
- A turn by `--id` runs only on the phone of the first turn: the same adb serial, or the same iPhone runner, known by the id it reports. Every request of an iPhone turn names that id, and a runner runs it only when the id is its own. A runner that reports no id, has restarted, or does not check the id cannot continue the interact; start a new one.
- Snapshot `ref`s verify live screen continuity before acting across turns. If the phone screen changed between turns or `seq` is outdated, that action does not tap or type, though earlier actions in a direct list may already have run. The turn returns an `error` starting with `stale_ref:`, and `output` carries the failed result JSON (`code: "stale_ref"`, `expectedSeq`, `currentSeq`, and the fresh `screen` with updated refs) so you can retry without calling `state` again.
- A `--direct` turn with no address and no `--id` acts on the screen the phone shows now. A `--code`, `--code-file` or `--prompt` turn needs one of them.
- `--formats markdown,screenshot` reads the screen the turn ends on and returns it as `data`. A local turn that asks for a screenshot reads `hybrid` unless `--read` names a mode. A local screenshot is saved as a file, and the output gives its path.
- `--fresh-launch` stops the app before its address opens. `--record` records the first turn only.
- With `--cloud`, the same turns run on a phone in your workspace and use credits.

## Drive Chrome on the phone with Playwright

`lusor browser` prints the address of Chrome's DevTools Protocol on an Android phone. Connect Playwright to it with `chromium.connectOverCDP`. Chrome has to be running on the phone.

On your own phone over `adb`:

```bash
npx lusor-ai browser
npx lusor-ai browser --device "$ANDROID_SERIAL"
```

It forwards a local port to Chrome on the phone and prints `{ "mode": "local", "device", "endpointUrl", "wsUrl", "port" }`. The forward stays open until you press Ctrl-C, then it is removed. `--device` takes the phone's adb serial, the same value `adb` reads from `ANDROID_SERIAL`. Leave it out when one phone is attached.

```ts
import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP(wsUrl);
const page = await browser.contexts()[0].newPage();
await page.goto("https://example.com");
console.log(await page.title());
```

On Lusor Cloud:

```bash
DEVICE_ID="your-device-id"
npx lusor-ai browser --cloud --device "$DEVICE_ID"
```

`DEVICE_ID` is the phone's `id` from `lusor devices --cloud`. It prints `{ "mode": "cloud", "device", "url", "authHeader" }`. Connect to `url` with your API key in the `Authorization` header. The output never contains the key itself.

```ts
const browser = await chromium.connectOverCDP(url, {
  headers: { Authorization: `Bearer ${process.env.LUSOR_API_KEY}` },
});
```

## Live phone panes in Rex

On macOS inside Superlogical Rex, `lusor rex` delegates to `rexphone` (from `integrations/rex/` in the [Lusor repository](https://github.com/lusor-ai/lusor)) to open and control live phone panes beside your terminal. It works with Android over Wi-Fi, USB, or Emulator, iPhone over isolated-tunnel WebDriverAgent, USB `iproxy`, or Simulator, and Lusor Cloud live views.

```bash
npx lusor-ai rex devices
npx lusor-ai rex open
npx lusor-ai run "Open Settings and turn on dark mode" --watch
npx lusor-ai scrape app://settings/general/about --cloud --watch
```

- `lusor rex <setup|devices|open|ls|focus|close|screenshot|doctor|skill>` forwards arguments to `rexphone`.
- `--watch` on `run`, `scrape`, `crawl` and `interact` opens or reuses a Rex phone pane without stealing focus.
- Inside Rex, `run`, `scrape`, `crawl` and `interact` report tab status with OSC 7501 without affecting JSON stdout.

## Diagnostics and AI client setup

Run `lusor doctor` to inspect your local setup, cloud key, and MCP configuration in one command:

```bash
npx lusor-ai doctor
npx lusor-ai doctor --cloud
npx lusor-ai doctor --wda-url http://127.0.0.1:8100 --model openai/gpt-4o-mini
```

`doctor` prints a JSON report with `ready` flags (`local`, `cloud`, `mcp`, `mcpConfigured`) and per-check fix hints covering:

- Node or Bun runtime version
- Android `adb` availability and connected devices (Wi-Fi, USB, or Android Emulators)
- iPhone WebDriverAgent reachability and `iproxy` availability
- `ffmpeg` availability for `--formats video` and iPhone `--record`
- Model provider API key presence for the configured model (and local video reader and transcriber keys) without printing key values
- Read-only Lusor Cloud `LUSOR_API_KEY` check against `GET /v1/devices`
- Lusor MCP server reachability and configured AI clients

Run `lusor init` to configure Lusor's remote MCP server (`https://mcp.lusor.ai/mcp`) in Claude Code, Cursor, Codex, and Pi:

```bash
npx lusor-ai init
npx lusor-ai init --all
npx lusor-ai init --client claude-code,cursor --scope project
npx lusor-ai init --all --auth api-key --dry-run
```

- Without `--all` or `--client`, `init` detects installed clients from `PATH` and your home directory.
- `--auth oauth` (the default) configures browser sign-in with no keys on disk. `--auth api-key` writes environment variable references for `LUSOR_API_KEY` (`${LUSOR_API_KEY}` for Claude Code and Pi, `${env:LUSOR_API_KEY}` for Cursor, `bearer_token_env_var = "LUSOR_API_KEY"` for Codex) and never writes raw secrets to files.
- `--scope user` (the default) updates `~/.claude.json`, `~/.cursor/mcp.json`, `~/.codex/config.toml`, and `~/.pi/agent/mcp.json`. `--scope project` updates `.mcp.json`, `.cursor/mcp.json`, `.codex/config.toml`, and `.pi/mcp.json` in the current directory.
- `init` preserves existing entries, unrelated per-server settings, and TOML comments, skips rewriting unchanged files, and refuses to overwrite malformed JSON or TOML or symbolic links. For native Pi tools alongside MCP, run `pi install npm:@lusor/pi-phone-use`.

## Commands

| Command | On your own phone | With `--cloud` |
| --- | --- | --- |
| `lusor devices` | The phones attached over `adb`, and an iPhone's runner (`--wda-url`) | The phones in your workspace |
| `lusor run "<task>"` | Runs the agent on the task (`--skill`, `--watch`) | Runs the agent on the task (`--watch`) |
| `lusor scrape <address>` | Reads one page as markdown or a screenshot (`--formats`, `--read`, `--max-screens`, `--watch`) | Reads one page as markdown or a screenshot (`--formats`, `--read`, `--max-screens`, `--watch`) |
| `lusor crawl <address>` | Reads the start page and the pages its rows open (`--limit`, `--max-depth`, `--watch`) | Reads the start page and the pages its rows and tabs open (`--limit`, `--max-depth`, `--watch`) |
| `lusor interact [<address>]` | Works on a screen turn by turn with `--direct`, `--code`, `--code-file` or `--prompt` (`--id`, `--formats`, `--stop`, `--watch`) | Works on a screen turn by turn with `--direct`, `--code`, `--code-file` or `--prompt` (`--id`, `--formats`, `--stop`, `--watch`) |
| `lusor map <address>` | Not available | Lists the app's known screens (`--search`, `--limit`) |
| `lusor search "<query>"` | Not available | Watches the videos a video app's search finds (`--app`, `--limit`) |
| `lusor browser` | Forwards a local port to Chrome on an Android phone until Ctrl-C | Prints the phone's Chrome DevTools address (`--device`) |
| `lusor doctor` | Checks runtime, `adb`, WebDriverAgent, `iproxy`, `ffmpeg`, model keys, Cloud auth, and MCP clients | Requires Cloud API readiness (`LUSOR_API_KEY`) for exit code 0 |
| `lusor init` | Configures Lusor MCP in Claude Code, Cursor, Codex, and Pi (`--all`, `--client`, `--auth`, `--scope`, `--dry-run`) | Same command |
| `lusor rex <subcommand>` | Delegates to `rexphone` on macOS for live phone panes in Superlogical Rex | Delegates to `rexphone` on macOS for Lusor Cloud live view panes |

An address is `app://<app>/<path>`. The host is the app's name, and the path is each screen's name in lowercase with dashes, such as `app://settings/general/about`.

## Output and exit codes

Each command prints one JSON document on stdout, in the shapes of the [Lusor API](https://docs.lusor.ai). Progress logs go to stderr. A failure's `error` reads `<code>: <detail>`, such as `device_required: 2 devices are attached (...); pass --device <serial>`.

| Exit code | Meaning |
| --- | --- |
| 0 | The command completed |
| 1 | The run failed |
| 2 | The request was refused before anything ran |

## License

MIT. See [LICENSE](./LICENSE).
