---
name: social-trend-to-mobile-action
description: "Discover trending creators through hosted /v1/search video search, then open the top creator's native profile on a real iPhone or Android phone to inspect channel details without writing."
capabilities: [read, act]
keywords: [read-to-mobile, search, video, social, youtube, tiktok, instagram, creator, trend]
platform: [android, ios]
---

# Social trend to mobile action

Simulators test the apps you build. Lusor runs the real apps people actually live in.

iOS Simulators run apps you compile yourself without App Store installs or signed-in consumer state. This Kit connects hosted video search to native real-phone inspection on Android and iPhone in one workflow: discover trending creators through `POST /v1/search`, pick the highest-engagement handle, and open that creator's channel or profile directly inside the native app on the same phone.

## Capabilities and pause gates

- **Capabilities:** `read`, `act`
- **Pause gate:** Read-only profile inspection. Stops immediately after reading channel details. Never taps Subscribe, Follow, Like, Comment, Share, or DM unless explicitly asked.

## How the two-stage workflow runs

### Stage 1: Hosted read via `POST /v1/search`

1. When `APP` is `youtube` and `PREP_SHORTS` is enabled, the runner opens `app://youtube` via `lusor.interact()`, taps `Dismiss` if shown and taps `Shorts`, then calls `lusor.stopInteraction()` before starting search. An idempotent `noop` or `cancelled` stop response proceeds to search, while stop failures propagate and abort before `/v1/search`. Opening the Shorts tab first improves YouTube Shorts search results when starting from a cold home screen.
2. The runner sends `POST /v1/search` with `format: "video"` and `app` set to `youtube`, `tiktok`, or `instagram` on an enabled workspace.
3. The runner polls `GET /v1/search/{id}` until the task settles. HTTP `503` with `result_unavailable` is treated as a terminal error rather than retried.
4. Returned videos are ranked by engagement (likes first, then comments, parsing compact counts such as `1.2M` and `20K`) to pick the top creator handle.

App session notes:

- YouTube Shorts works best after opening the Shorts tab first when starting from a cold home screen.
- TikTok and Instagram require a signed-in session on devices where guest browsing is gated.

### Stage 2: Real-phone mobile action via `@lusor/sdk`

1. The runner calls `lusor.agent()` targeting `app://<app>` on the same real Android or iPhone device.
2. The agent navigates to the matched creator's native channel or profile page and extracts `channelName`, `handle`, `subscribers`, `videoCount`, `bio`, and `topTitles`. The runner rejects the result if the extracted `handle` does not match `selectedCreator.handle` after trimming, stripping leading `@`, and lowercasing.
3. The Stage 2 prompt instructs the agent to stay read-only, and the runner initiates no write actions. In the JSON output, `writeActionExecuted: false` records that read-only prompt constraint and lack of runner-initiated writes rather than a server-audited trace of UI taps.

## Inputs

| Environment variable | Required | Default | Purpose |
| - | - | - | - |
| `LUSOR_API_KEY` | Yes (Cloud) | | Lusor API key from the workspace sidebar |
| `LUSOR_DEVICE_ID` | No | First connected phone | Target phone id |
| `APP` | No | `youtube` | Target app: `youtube`, `tiktok`, or `instagram` |
| `QUERY` | No | `espresso` | Topic search query (1 to 200 Unicode characters, no control characters or unpaired surrogates) |
| `VIDEO_LIMIT` | No | `2` | Videos to watch during hosted search (integer 1 to 50) |
| `PREP_SHORTS` | No | `true` | Open YouTube Shorts tab via `lusor.interact()` before search when `APP=youtube` |
| `MAX_CREDITS` | No | `120` | Credit cap passed to `lusor.agent()` for Stage 2 |
| `LUSOR_BASE_URL` | No | `https://api.lusor.ai` | Lusor API origin (http or https origin without credentials) |

## Run it on Lusor Cloud

```bash
npm install
LUSOR_API_KEY="lusor_..." APP=youtube QUERY="espresso" VIDEO_LIMIT=2 npm start
```

Typecheck the runner without calling the API:

```bash
npm run typecheck
```

## Run it locally without a Lusor Cloud account

You can run the same two-stage pattern on your own phone with `npx lusor-ai` and your own model key. Local phone control works with Android over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and Android Emulators, and with iPhone through a Mac with Xcode running WebDriverAgent over an isolated tunnel, USB `iproxy`, or iOS Simulators.

```bash
# Stage 1: Crawl YouTube Shorts locally with your own vision and transcription keys
npx lusor-ai crawl app://youtube/shorts --formats video --limit 2

# Stage 2: Open the top creator's native channel on the same phone and read profile details
npx lusor-ai interact app://youtube --prompt "Search for @tannercolsoncoffee, open the channel page, and read channel name, handle, subscriber count, video count, bio, and top visible video titles. Do not subscribe, like, or comment."
```

## Output

The runner validates and prints JSON matching [`output.schema.json`](output.schema.json). See [`sample-output.json`](sample-output.json) for a verified end-to-end real-phone run on YouTube (`espresso` query, 2 videos analyzed, `@tannercolsoncoffee` selected at `1.2M` likes and `8908` comments, channel profile verified as `Tanner Colson` with `1.23M` subscribers, `328 videos`, bio, top titles, and `writeActionExecuted: false`).

## Upcoming Read to Mobile Act Kits

Additional outcome-first Read to Mobile Act Kits are planned once their hosted read endpoints ship:

- **App Store Review to Real-Phone Bug Repro:** Pull recent negative App Store or Google Play reviews, then reproduce the reported crash or flow on a real iPhone or Android phone.
- **In-App Price Check:** Look up public product listings, then verify live logged-in mobile app pricing, shipping, and member discounts on a real phone.

## Do not write or engage unless explicitly asked

- Never tap Subscribe, Follow, Like, Comment, Share, or Message/DM unless the user explicitly asks for that action.
- Always stop the Shorts preparation session with `lusor.stopInteraction()` before starting hosted `/v1/search` so the phone is free.
- Keep `writeActionExecuted` set to `false` for all read-only profile inspection runs. This field documents the read-only prompt constraint and lack of runner-initiated writes rather than a server-audited write trace.
