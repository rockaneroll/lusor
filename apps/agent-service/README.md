# `@lusor/agent-service`

The Lusor phone agent harness. It runs one job at a time on a phone: an agent turn, a scrape, a crawl or an `interact` script. It wraps the pi coding agent (`@earendil-works/pi-coding-agent`) with the mobile-use extension in `src/extensions/`, which gives the model its phone tools. For an agent turn, the model picks each tool call and the harness carries it out on the phone. For a scrape or a crawl, the harness follows fixed steps and asks the screen checker narrow questions about the screen.

The harness talks to the phone through a `DeviceDriver` from `@lusor/local`: `AdbDriver` for an Android phone over adb, or `WdaDriver` for an iPhone or iOS Simulator through the Lusor WebDriverAgent runner in [`apps/ios-wda`](../ios-wda).

The standalone runner, `runLocal`, reads the UI tree by default, and with `read: "hybrid"` or `read: "screen"` it sends screenshots to the run's own model. It runs agent turns, scrapes, crawls and direct `interact` actions, and with `record: true` it saves the run as `recording.mp4` and `steps.json`. Crawls that open rows on an iPhone and `interact` scripts need a host that plugs in those services. [Extension points](#extension-points) lists the calls a host uses.

Licensed under the MIT License.

## Run a task on your own phone

You need Bun, an API key for your model provider, and one of these phones:

- an Android phone with USB debugging turned on, with `adb` on your `PATH`;
- an iPhone or iOS Simulator running the runner in [`apps/ios-wda`](../ios-wda), built with Xcode on a Mac. For an iPhone on USB, `iproxy 8100 8100` forwards the runner's port to `http://127.0.0.1:8100`.

The harness depends on `@lusor/local` and `@lusor/format` by path into this repository. From `apps/agent-service`, install `packages/local` first, then the harness:

```sh
(cd ../../packages/local && bun install) && bun install
export DEEPSEEK_API_KEY="sk-..."
```

The default model in [`config.toml`](./config.toml) is `deepseek/deepseek-flash`, which reads `DEEPSEEK_API_KEY`. A run that names another model reads that provider's key, such as `ANTHROPIC_API_KEY` for `anthropic/claude-sonnet-4-6`. [Models and keys](#models-and-keys) lists the rest.

```ts
import { AdbDriver } from "@lusor/local/drivers/adb";
import { runLocal } from "./src/run-local.ts";

const serial = "R58M12345AB";
await runLocal({
  task: "Open Settings and turn on dark mode",
  serial,
  driver: new AdbDriver(serial, "./lusor-artifacts"),
});
```

For an iPhone, pass a `WdaDriver` with the runner's address and `platform: "ios"`:

```ts
import { WdaDriver } from "@lusor/local/drivers/wda";
import { runLocal } from "./src/run-local.ts";

const wdaUrl = "http://127.0.0.1:8100";
await runLocal({
  task: "Open Settings and turn on dark mode",
  platform: "ios",
  serial: wdaUrl,
  driver: new WdaDriver(wdaUrl, "./lusor-artifacts"),
  record: true,
});
```

`runLocal` runs the task in this process and prints the result as JSON. Each field can also come from the command line (`--task`, `--platform`, `--serial`, `--artifacts`) or the environment (`LUSOR_TASK`, `LUSOR_PLATFORM`, `LUSOR_SERIAL`, `LUSOR_ARTIFACT_DIR`). Screen trees go under `./lusor-artifacts/sessions/<session id>/` unless you name another directory.

With `record: true`, `runLocal` saves a video of the run as `recording.mp4` and the list of its steps as `steps.json` in that session directory, and adds `recording` and `stepsPath` to the result. An Android phone records with `adb screenrecord`. An iPhone run given `wdaUrl` records the runner's H.264 stream, and `ffmpeg` on your `PATH` writes the video. Only ReplayKit Broadcast sends the app's audio, and only while the app plays sound, so a Broadcast recording can still be video only. When Broadcast does not start, the iPhone records the runner's screenshot stream. Any other phone, or an iPhone whose stream does not start, saves screenshots, which `ffmpeg` joins into the video. The screenshot stream and saved screenshots are video only. Nothing is uploaded.

Pass `request` to start a scrape, a crawl or an `interact` run instead of an agent turn. `runLocal` reads `"tree"` unless `request.read` is `"hybrid"` or `"screen"`, and throws before it touches the device on any other value. In a `runLocal` run:

- a scrape reads the UI tree; in `hybrid` it can also return the first screen's `screenshot`, and in `screen` it opens the app's first screen and returns its `screenshot` only;
- a crawl on an Android phone driven over adb opens the rows of its start page and reads the pages they open, up to `limit` pages and `maxDiscoveryDepth` levels deep. It judges each open and each Back on the UI tree, or with the screen checker in `hybrid`. With any other driver it reads its start page and opens no rows;
- `direct` interact actions run on the phone through the shared `InteractEngine`;
- an `interact_code` script does not run, because scripts need a runner that a host provides;
- a scrape with the `video` format, alone, watches one video of a feed app, and a crawl with it watches up to `crawl.limit` videos, both with `src/local-video-scrape.ts` (see [Video scraping](#video-scraping)), unless the host registered its own video reader with `registerVideoReader`. `video` beside another format, a scrape's `maxVideos` above 1 and a video crawl's `crawl` settings other than `limit` throw before the run starts;
- an interact turn with `interact_formats: ["video"]` runs its steps, then watches the video on the screen it ended on for `maxSecondsPerVideo` seconds, with no launch and no swipe, and returns it in `turn_document`;
- the agent's `check_image` tool returns an error unless the screen checker is configured.

### Hybrid and screen reads

Both modes need a model that accepts images. In `hybrid`, `phone_snapshot` returns the UI tree and `phone_screenshot` returns a PNG for the model to look at, with its size in tap coordinates. The model taps what it sees with `phone_tap({selector: {x, y}})`. In `screen`, `phone_snapshot` returns the screenshot too, the harness reads no UI tree, and each direct action returns a fresh screenshot of the screen it left. A `{describe}` selector needs the screen checker, so a `runLocal` run without it refuses one. In `screen`, the check that holds a send until its destination is confirmed reads the UI tree, so it does not run.

### The `lusor-local` command

`src/lusor-local.ts` wraps `runLocal` as a command. The `lusor` CLI in [`packages/cli`](../../packages/cli) bundles it as its local mode.

```sh
bun run src/lusor-local.ts devices
bun run src/lusor-local.ts run "Open Settings and turn on dark mode" --read hybrid --record
bun run src/lusor-local.ts scrape app://settings --read hybrid --formats markdown,screenshot
bun run src/lusor-local.ts crawl app://settings --limit 3 --max-depth 1
bun run src/lusor-local.ts scrape app://tiktok --formats video --max-seconds 10
bun run src/lusor-local.ts crawl app://tiktok --formats video --limit 3 --max-seconds 10
bun run src/lusor-local.ts interact app://tiktok --direct '{"type":"state"}' --formats video --video-prompt "Which product is shown?"
```

- `devices` lists the Android phones adb finds, and an iPhone whose runner answers at `LUSOR_WDA_URL`, or at `http://127.0.0.1:8100` when that is unset.
- `--device <serial>` picks the phone. `--wda-url <url>` drives the iPhone whose runner answers at that address, and `LUSOR_WDA_URL` does the same for every command unless `--device` names another phone.
- `--read tree|hybrid|screen` sets the read mode of `run` and `scrape`. `crawl` reads the UI tree only.
- `run --skill <path>` loads a local skill folder, or its `SKILL.md`, ahead of the built-in skills, so it replaces a built-in skill of the same name. It can be repeated. A path that is wrong, broken or has no skill for the phone is refused with exit code 2.
- `crawl` takes `--limit` of 1 or more pages, 10 by default, and `--max-depth` from 0 to 2, 2 by default.
- `--record` saves `recording.mp4` and `steps.json` under `<artifacts>/sessions/<session id>/`. `--artifacts <dir>` sets the directory, `./lusor-artifacts` by default.
- `scrape --formats video` watches one video and takes `--max-seconds` from 4 to 60, 15 by default, and `--prompt <text>`.
- `crawl --formats video` takes `--limit` of 1 or more videos, 10 by default, `--max-seconds` and `--prompt <text>`, and returns one document per video in `data` with `videoSecondsWatched` for the whole crawl.
- `interact --formats video` takes `--max-seconds` and `--video-prompt <text>`, because `--prompt` is the turn's task, and returns the video in `data.videos`.

`bun run src/lusor-local.ts --help` lists every option.

### Video scraping

A scrape or crawl of a feed app with `formats: ["video"]`, or `[{ type: "video", prompt, schema, stopWhen }]`, runs `runLocalVideoScrape` from `src/local-video-scrape.ts` on one phone. It opens the app where it was left, or cold with `freshLaunch: true`. For each video it records a clip of `maxSecondsPerVideo` seconds (4 to 60, default 15) with `LocalVideoClipCapture` from `@lusor/local/local-video-clip`. Your vision model reads still frames of the clip and your transcriber its audio, both at once, and the frames are saved under `sessions/<session id>/video-frames/`. A scrape watches one video. A crawl swipes to the next video until it has watched `crawl.limit` (1 or more, default 10), and a `stopWhen` match ends it before the next swipe. An interact turn's `video` format watches the screen the turn ended on and opens nothing. Every launch and swipe passes the same screen guards as a model's tool call, and on Android each swipe goes only while the watched app is in front.

On an iPhone given `wdaUrl`, the clips come from the runner's ReplayKit Broadcast: H.264 video on port 9300 and the app's AAC audio on 9301. The Broadcast starts once, so its system picker shows once, and every clip connects to it and takes its own keyframe. When Broadcast does not start, the clips come from the runner's screenshot stream on 9302, which is video only. An Android phone records each clip with `adb screenrecord`, which is video only. A phone with neither records each clip from screenshots. `ffmpeg` cuts each clip into an MP4, up to 8 PNG frames and, when the clip has audio, a 16 kHz mono M4A for the transcriber.

A crawl returns one document per video in `crawlPages`, each with `videosRead: 1` and that video's `videoSecondsWatched`, and its answer gives the total in `metadata.videoSecondsWatched` and `crawl.videoSecondsWatched`. Each entry of `videos` carries `handle` (the `@handle` or account username when actually shown on screen, or `null`), `displayName` (when shown instead of or alongside an `@handle`, such as on TikTok feeds), `caption`, `likes`, `comments`, `scenes`, `onScreenText`, `audioTitle`, `frames` with each frame's artifact key, `hasAudio`, `startMs` and `endMs` from the start of the run, `transcript` and `transcriptChunks`, and `answer`, `extracted` and `match` for what the format asked. With `record: true` it also carries `clipKey`, and `steps.json` lists the launch, each clip and each swipe.

| Variable | |
|---|---|
| `LUSOR_VIDEO_READER_BASE_URL` | The vision model's OpenAI-compatible API base, which must accept images on `/chat/completions`. Default `https://api.openai.com/v1` |
| `LUSOR_VIDEO_READER_API_KEY` | Sent as a bearer token. Default `OPENAI_API_KEY` |
| `LUSOR_VIDEO_READER_MODEL` | Required with another base URL. Default `gpt-4o-mini` on the default base |
| `LUSOR_VIDEO_TRANSCRIBER_BASE_URL` | The transcriber's OpenAI-compatible API base for `/audio/transcriptions`. Default `https://api.openai.com/v1` |
| `LUSOR_VIDEO_TRANSCRIBER_API_KEY` | Sent as a bearer token. Default `OPENAI_API_KEY`. Without either, each `transcript` is `null` and `warning` says so |
| `LUSOR_VIDEO_TRANSCRIBER_MODEL` | Default `whisper-1` |
| `LUSOR_VIDEO_TRANSCRIBER_LANGUAGE` | Optional. The speech's language, sent as `language` |

When no `LUSOR_VIDEO_READER_*` variable is set, the reader uses `LUSOR_JUDGE_BASE_URL`, `LUSOR_JUDGE_API_KEY` and `LUSOR_JUDGE_MODEL` when all three are set, then `OPENAI_API_KEY`. With none of them, the scrape fails with `video_reader_unconfigured` before it opens the app.

## Config

The models live in [`config.toml`](./config.toml). The harness reads it again at the start of every session, so a change needs no restart.

```toml
[agent]
model    = "deepseek/deepseek-flash"  # provider/model in pi's model registry
thinking = "low"                       # the levels a model supports differ

[verifier]
model    = "deepseek/deepseek-flash"
thinking = "low"
```

| Section | Field | Purpose |
|---|---|---|
| `[agent]` | `model` | The model of the main agent loop |
| `[agent]` | `thinking` | The agent's thinking level. `gemini-3.5-flash` turns `off` into `minimal`, and `openai/gpt-5.4-mini` refuses `off`, so use `low` or higher there |
| `[verifier]` | `model` | The model of the verifier turn, which checks the agent's work before it ends |
| `[verifier]` | `thinking` | The verifier's thinking level |

`MOBILE_USE_CONFIG_PATH` points the harness at another config file.

To handle one hard task, write the constraint into the task's prompt. Raising `thinking` for every run costs more on all of them.

### Models and keys

A run takes its model from pi's model registry: the `provider/model` the run names, else the one in `config.toml`. It sends requests with the key pi finds for that provider. That key is the provider's variable in the environment, such as `DEEPSEEK_API_KEY` for the default model, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, or an entry in `auth.json` and `models.json` in pi's agent directory (`PI_CODING_AGENT_DIR`). Requests use pi's own retries.

A host that serves models its own way registers a `ModelProvider` with `registerModelProvider` (`src/model-provider.ts`) before it starts a run. The provider decides which models a run may use, which model serves each one, how its usage is priced and which runtime its requests go through.

### Event links

`LUSOR_PUBLIC_API_BASE` optionally sets an absolute API origin, such as `https://api.example.com`. When it is set, UI-capture events carry an absolute `ui_state_url`. When it is unset, they carry the relative path `/v1/sessions/<session id>/ui-states/<index>.json`. Events without `ui_state_url` still carry `ui_state_index`, and a reader can build the path from it.

## The screen checker

Crawls that open rows in a picture read mode and the `check_image` tool ask a screen checker yes-or-no questions about screenshots, through the client in `@lusor/local/jev`. Only a run in a picture read mode uses the checker, and a `runLocal` run asks it only when the variables below are set. The checker is configured from the environment:

| Variable | |
|---|---|
| `LUSOR_JEV_BASE_URL` | Required. The checker's API base; the client appends `/systemone` |
| `LUSOR_JEV_API_KEY` | Required. Sent as a bearer token |
| `LUSOR_JEV_MODEL` | Optional. Default `jev-latest` |
| `LUSOR_JEV_PRICE_INPUT` | Optional. USD per million input tokens, used to price the checker's usage. Default 0 |
| `LUSOR_JEV_HEADER` | Optional. One extra request header, written `Name: value` |

On Android, a crawl's list walk asks the checker on every open and every Back whenever the checker is configured. After an open, it names the row whose page opened and says whether the screen is still the list. After a Back, it says whether the screen is the list page the walk left. In a tree read, taps stay on the UI tree's bounds. Without `LUSOR_JEV_BASE_URL` and `LUSOR_JEV_API_KEY`, a crawl on a phone whose list walk needs the checker fails with `crawl_unavailable` before it reads the start page, and the agent's `crawl` tool answers that the screen checker is not configured. The variable names go to the log only.

A `tree` session never asks the checker. On a phone whose driver advertises `slow_drag_ms` in its `deviceDetails`, as the adb driver does, a crawl's list walk opens rows and judges them on the UI tree. A tap opened a page when the next read is no longer the list. A page titled with another row's name is not read, and the walk goes Back from it. After each Back the read must show the list again, with its title and half its rows within half a row of their places, or the crawl stops. The walk moves lists with plain swipes of that duration. Where the tree gives no scroll state, two such swipes that move nothing prove the list's top or its end. On any other phone the list walk lists the rows and opens none, so a crawl there that asks to open rows is refused with that reason. The agent's own `crawl` tool lists rows only in a `tree` session.

## Looking at the screen

`screenshot` works in any run that reads pictures, a `runLocal` run in `hybrid` or `screen` included. `check_image` also needs the screen checker. In a `tree` session both return an error, and the agent reads the screen with `get_ui_state`.

- `screenshot({progress})` returns a fresh image for the agent's own model to look at when the UI tree cannot show what the task needs. It makes no separate vision call.
- `check_image({images, checks, progress})` compares named images cut from one fresh capture. An image is `"screen"`, `{element: N}` for the frame of `[N]` in the latest `get_ui_state`, or `{box: [x1, y1, x2, y2]}` in tap coordinates. A check is `{instructions, criteria?}` and names the images in backticks. Without `criteria`, it returns the probability of yes, such as `p=0.92 yes`. With 2 to 8 criteria, it returns the chosen id and every criterion's probability. One request takes up to 8 images and 8 checks. It reads no text from the image and does not act on the answer.

`@lusor/local/image-regions` cuts and fits the regions. A region larger than 540×1200, or 1200×540 in landscape, is shrunk. A region whose short side is under 280 px is enlarged by a whole nearest-neighbour factor, so colours and edges stay exact, or padded with grey when the long side leaves no room. To compare look-alike options, send the reference and each candidate as separate images. One full screenshot with position labels picked the wrong one of two similar oranges 5 times out of 5, while a reference crop and one crop per candidate picked the right one 8 times out of 8 in every order.

A failed capture, a region outside the capture, an unknown element, a cancellation, a timeout or an invalid checker answer returns a tool error, never a guess. Both tools keep the screenshot gates: after a credential is typed, or while secure entry is pending, no image or crop is released.

## Extension points

A host plugs its own services in with these calls before it starts a run. `runLocal` registers the completion transport and the artifact store itself.

| Seam | File | What it plugs in |
|---|---|---|
| `registerDeviceDriverFactory` | `src/device-driver-factory.ts` | The driver for a run that brings none |
| `registerModelProvider` | `src/model-provider.ts` | Model choice, routing and pricing |
| `registerCompletionTransport` | `src/completion.ts` | Where a run's result goes |
| `registerArtifactStore` | `src/artifact-store.ts` | Where screenshots and screen trees are kept |
| `registerSessionChannel` | `src/session-channel.ts` | Memory writes, questions to a person and steering |
| `registerAppMapStore` | `src/app-map.ts` | The stored map of each app's screens |
| `registerDb` | `src/db.ts` | The database for session events |
| `registerAnalytics` | `src/analytics.ts` | Model-call and replay analytics |
| `registerVaultFactory` | `src/credential-vault.ts` | The credential vault |
| `registerConnectorsLoader` | `src/session-connectors.ts` | Connectors a session can use |
| `registerPhoneServices` | `src/phone-services.ts` | File pulls and phone restarts |
| `registerSessionControl` | `src/session-control.ts` | Run recordings and the phone's capability check; without it, a run records nothing and its phone reports no extra capabilities |
| `registerIconNamer` | `src/icon-naming.ts` | Names for unlabelled icons in a screen read |
| `registerScreenReaderProvider` | `src/screen-reader.ts` | A reader that lists a screen's elements from its screenshot and picks targets on that list; without it, a screen's elements come from the UI tree |
| `registerInteractCodeRunner` | `src/interact-code.ts` | The runner for `interact_code` scripts; without it, or an `open` option passed to `runInteractCode`, a script fails with `runner_unavailable` and nothing is sent to the phone |
| `registerVideoReader` | `src/video.ts` | The `video` scrape format and the screen video clips it reads; without it, a scrape asking for `video` is refused |
| `registerWorkspaceToolsPlugin` | `src/workspace-tools.ts` | Extra tools for the agent |
| `registerCatalogInstallProviderFactory` | `src/catalog-install.ts` | App installs from a catalog |

## Develop

```sh
bun run typecheck   # tsc --noEmit
bun run check       # no internal references and no imports from outside the package
```
