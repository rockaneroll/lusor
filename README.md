[![Lusor demo: turn mobile apps into agent-ready data and act on a real iPhone](.github/assets/lusor-demo.gif)](https://github.com/user-attachments/assets/de5c5705-5ec2-48ab-b1e8-5ccf006c7cf6) <!-- gif-preview -->

<p align="center">
  <a href="https://docs.lusor.ai"><img src="https://img.shields.io/badge/docs-docs.lusor.ai-111111" alt="Docs"></a>
  <a href="https://www.npmjs.com/package/@lusor/sdk"><img src="https://img.shields.io/npm/v/@lusor/sdk?color=111111&label=%40lusor%2Fsdk" alt="@lusor/sdk on npm"></a>
  <a href="https://www.npmjs.com/package/lusor-ai"><img src="https://img.shields.io/npm/v/lusor-ai?color=111111&label=lusor-ai" alt="lusor-ai on npm"></a>
  <a href="NOTICE"><img src="https://img.shields.io/badge/license-MIT-111111" alt="MIT license"></a>
  <a href="https://github.com/lusor-ai/lusor"><img src="https://img.shields.io/github/stars/lusor-ai/lusor?style=flat&color=111111" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="https://x.com/lusor_ai"><img src="https://img.shields.io/badge/Follow%20on%20X-000000?style=for-the-badge&logo=x&logoColor=white" alt="Follow on X"></a>
  <a href="https://discord.gg/9tET4gQPV4"><img src="https://img.shields.io/badge/Join%20the%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Join the Discord"></a>
</p>

<!-- Keep these links. Translations will automatically update with the README. -->
[Deutsch](https://zdoc.app/de/lusor-ai/lusor) | 
[English](https://zdoc.app/en/lusor-ai/lusor) | 
[Español](https://zdoc.app/es/lusor-ai/lusor) | 
[Français](https://zdoc.app/fr/lusor-ai/lusor) | 
[日本語](https://zdoc.app/ja/lusor-ai/lusor) | 
[한국어](README.ko.md) | 
[Português](https://zdoc.app/pt/lusor-ai/lusor) | 
[Русский](https://zdoc.app/ru/lusor-ai/lusor) | 
[中文](https://zdoc.app/zh/lusor-ai/lusor)

**Drive real iPhone and Android apps from Claude, ChatGPT, Cursor, Codex, Grok, Hermes, or Pi, or from code with `@lusor/sdk` and `npx lusor-ai`.** Simulators test the apps you build. Lusor runs the real apps people actually live in. iOS Simulators run apps you compile yourself without App Store installs or signed-in consumer state; Lusor scrapes, crawls, and interacts with real iOS and Android apps on your own phone or on a Lusor Phone in the cloud. Run deterministic `phone.*` scripts when a flow is known, fall back to an AI agent when screens change, or connect Playwright to Chrome on Android over CDP.

| Start with | Command or URL |
| --- | --- |
| Local CLI | `npx lusor-ai` |
| Remote MCP | `https://mcp.lusor.ai/mcp` |
| Kits and App Skills | `npx skills add lusor-ai/lusor` |

- **Local Android CLI.** Run `npx lusor-ai` over Wi-Fi (`adb connect` or Wireless Debugging), USB `adb`, or an Android Emulator with no Mac and no Lusor account.
- **Local iPhone CLI.** Running `npx lusor-ai` locally on iPhone requires a Mac with Xcode to run the Lusor WebDriverAgent runner over an isolated tunnel (`--wda-url`), USB `iproxy`, or an iOS Simulator.
- **Personal iPhone pairing on iOS 27.** The TestFlight beta app pairs an iPhone over Wi-Fi without a computer and requires a Lusor account. On iOS 17 to 26, pair through Lusor for Mac.
- **Lusor Cloud Phones.** Hosted Cloud Android phones ($40/month per phone) need no local hardware and require a Lusor account and plan.
- **Opt-in local recordings.** Local CLI runs record video only when you pass `--record` and save `recording.mp4` and `steps.json` on your machine.
- **AndroidWorld benchmark.** The 9 November 2026 production Lusor build scored 116/116 on AndroidWorld on Mobilerun's grader and 114/116 on Google's original grader, with a 48.2 s median per task and $2.95 total model cost. See [AndroidWorld results](https://lusor.ai/benchmarks/androidworld). The open-source CLI and local runner in this repository have not been benchmarked.

[Docs](https://docs.lusor.ai) · [llms.txt](https://docs.lusor.ai/llms.txt) · [How Lusor compares](#how-lusor-compares)

Star this repository to follow new releases.

## Set up with your AI agent (1 prompt)

Paste this prompt into Claude Code, Codex, Cursor, ChatGPT, Grok, Hermes, OpenCode, or Pi:

```text
Set up Lusor for my iPhone or Android. Read https://lusor.ai/agent-onboarding/SKILL.md, help me connect my phone locally or through Lusor MCP, then verify the connection by reading one screen in Settings. Ask before changing configuration or spending credits.
```

Full walkthrough: [onboarding.md](onboarding.md) · [lusor.ai/agent-onboarding/SKILL.md](https://lusor.ai/agent-onboarding/SKILL.md)

## Built on Pi

Lusor runs on the [Pi](https://pi.dev) coding agent runtime (`@earendil-works/pi-coding-agent`). One shared `InteractEngine` narrow waist connects coding agents, `@lusor/sdk`, and `npx lusor-ai` to deterministic `phone.*` scripts, generational `{ ref, seq }` snapshot refs, and real Android and iPhone drivers. Read the architecture post at [lusor.ai/blog/built-on-pi](https://lusor.ai/blog/built-on-pi).

```text
Coding agent / @lusor/sdk / npx lusor-ai
  -> Pi agent loop + InteractEngine narrow waist
  -> phone.* code + generational { ref, seq } snapshot refs
  -> Android driver (Wi-Fi, USB, Emulator) | iPhone driver (tunnel WDA, USB, Simulator)
  -> Or Lusor Cloud (hosted Android/iPhone, Vault, SMS/Mail, Lusor Internet)
```

## Quickstart on your own phone (no signup)

Run Lusor locally against a real phone with no Lusor account. Local control works with Android over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and Android Emulators, and with iPhone over an isolated tunnel WebDriverAgent (`--wda-url`, such as an encrypted CoreDevice tunnel or SSH loopback forward), USB `iproxy`, and iOS Simulators.

```bash
# 1. List connected Android phones and iPhone WDA runners
npx lusor-ai devices

# 2. Read an app screen as Markdown (no model key required)
npx lusor-ai scrape app://settings --formats markdown

# 3. Inspect a screen with generational { ref, seq } snapshot refs, then tap a ref
ID=$(npx lusor-ai interact app://settings --direct '[{"type":"state"}]' | jq -r .id)
npx lusor-ai interact --id "$ID" --direct '{"type":"tap","ref":"e2","seq":1}' --formats markdown
npx lusor-ai interact --id "$ID" --stop
```

Sample output from `npx lusor-ai devices`:

```json
[
  {
    "serial": "emulator-5554",
    "state": "device",
    "model": "sdk_gphone64_arm64",
    "product": "sdk_gphone64_arm64",
    "device": "emu64a"
  }
]
```

Sample output from `npx lusor-ai scrape app://settings --formats markdown`:

```json
{
  "status": "completed",
  "markdown": "# Settings\n- **Network & internet**: Mobile, Wi-Fi, hotspot\n- **Connected devices**: Bluetooth, pairing\n- **Apps**: Assistant, recent apps, default apps\n- **Battery**: 100%\n- **Display & touch**: Dark theme, font size, brightness",
  "metadata": {
    "url": "app://settings",
    "sourceURL": "app://settings",
    "title": "Settings",
    "app": "com.android.settings",
    "screensRead": 2,
    "reachedEnd": true,
    "durationMs": 4120
  },
  "error": null
}
```

### Add Lusor to your coding agent

Install all Lusor Kits and App Skills into your coding agent in one command:

```bash
npx skills add lusor-ai/lusor
```

Connect your phones to AI apps over the Lusor MCP server at `https://mcp.lusor.ai/mcp` (you sign in with your Lusor account, so the AI app never sees a key), or install the MIT Pi extension `@lusor/pi-phone-use` from [`packages/pi`](packages/pi).

| App | Add Lusor |
| --- | --- |
| [Claude Code](https://docs.lusor.ai/connect/claude) | `claude mcp add --transport http lusor https://mcp.lusor.ai/mcp` |
| [Codex](https://docs.lusor.ai/connect/codex) | `codex mcp add lusor --url https://mcp.lusor.ai/mcp`, then `codex mcp login lusor` |
| [Pi](https://docs.lusor.ai/connect/pi) | `pi mcp add lusor --url https://mcp.lusor.ai/mcp`, then `pi mcp login lusor` (or `@lusor/pi-phone-use`) |
| [Hermes](https://docs.lusor.ai/connect/hermes) | `hermes mcp add --url https://mcp.lusor.ai/mcp --auth oauth lusor` |
| [Cursor](https://docs.lusor.ai/connect/cursor) | [Add Lusor to Cursor](cursor://anysphere.cursor-deeplink/mcp/install?name=lusor&config=eyJ1cmwiOiJodHRwczovL21jcC5sdXNvci5haS9tY3AifQ==) |
| [Claude](https://docs.lusor.ai/connect/claude), [ChatGPT](https://docs.lusor.ai/connect/chatgpt), [Grok](https://docs.lusor.ai/connect/grok) | Add a custom connector with `https://mcp.lusor.ai/mcp` |

For coding agents reading the docs directly, point them at [docs.lusor.ai/llms.txt](https://docs.lusor.ai/llms.txt) and [Docs for AI agents](https://docs.lusor.ai/connect/for-agents).

---

## Lusor Kits and App Skills

This repository separates mobile automation knowledge into two MIT-licensed layers:

- **App Skills ([`skills/`](skills)).** Compact per-app navigation manuals that teach an agent where controls live, which steps work, and which traps to avoid in one app.
- **Lusor Kits ([`kits/`](kits)).** Runnable outcome-first jobs that combine deterministic `phone.*` scripts, Pi agent fallback when screens diverge, declared capabilities and pause gates, a JSON Schema (`output.schema.json`), and verified real-phone output (`sample-output.json`).

### Available Kits

| Kit | Capabilities | Pause gate | What it returns |
| --- | --- | --- | --- |
| [`mobile-qa-checkout`](kits/mobile-qa-checkout) | `read`, `act` | Stops on Checkout Overview before tapping Finish unless explicitly asked | Line items, item total, tax, order total, `finishVisible`, and `finishTapped` |
| [`amazon-price-compare`](kits/amazon-price-compare) | `read` | Read-only; never adds to cart or orders unless explicitly asked | Buy Box price, list price, rating, review count, and ranked New/Used offers |
| [`airbnb-stay-finder`](kits/airbnb-stay-finder) | `read` | Read-only; never books or messages hosts unless explicitly asked | Ranked stays under a nightly price cap, with displayed total vs per-night price |
| [`tiktok-video-research`](kits/tiktok-video-research) | `read` | Read-only; never likes, comments, or follows unless explicitly asked | Creator display name, caption, engagement counts, sponsored flag, and structured takeaways |
| [`social-trend-to-mobile-action`](kits/social-trend-to-mobile-action) | `read`, `act` | Read-only profile inspection; never subscribes, follows, likes, comments, or DMs unless explicitly asked | Ranked `/v1/search` video discovery, top creator selection, and native channel/profile details (`writeActionExecuted: false`) |
| [`authenticated-purchase`](kits/authenticated-purchase) | `read`, `act`, `transact` | Prompt-guided human approval checkpoint (`awaiting_human`) before placing an order, with runner `MAX_TOTAL_USD` verification before sending `approve`; Vault secrets never reach the model | Receipt summary, item price, tax, total, approval status, and recording reference |

### Graduated execution with `@lusor/sdk` 2.1.0

Start fast with deterministic `phone.*` code and generational `{ ref, seq }` snapshot refs. When a screen changes mid-step, `StaleRefError` stops the stale tap so your script can re-read `phone.snapshot()`. If the layout changes beyond what the script handles, hand the live session straight to the Pi agent on the same task id.

```ts
import Lusor from "@lusor/sdk";

const lusor = new Lusor({ apiKey: process.env.LUSOR_API_KEY! });

const checkoutSchema = {
  type: "object",
  properties: {
    status: { type: "string" },
    itemTotalUsd: { type: "number" },
    taxUsd: { type: "number" },
    totalUsd: { type: "number" },
    finishVisible: { type: "boolean" },
    finishTapped: { type: "boolean" },
  },
  required: ["status", "itemTotalUsd", "taxUsd", "totalUsd", "finishVisible", "finishTapped"],
};

const code = `
  const labelOf = (el) => String(el.text || el.desc || "");
  async function tapRef(pattern) {
    const snap = await phone.snapshot();
    const target = snap.elements.find((el) => pattern.test(labelOf(el)));
    if (!target?.ref) throw new Error("Missing element: " + pattern);
    try {
      await phone.tap({ ref: target.ref, seq: snap.seq });
    } catch (err) {
      if (!String(err?.message ?? "").startsWith("StaleRefError:")) throw err;
      const fresh = await phone.snapshot();
      const updated = fresh.elements.find((el) => pattern.test(labelOf(el)));
      if (!updated?.ref) throw err;
      await phone.tap({ ref: updated.ref, seq: fresh.seq });
    }
  }
  await tapRef(/add to cart/i);
  await tapRef(/cart/i);
  await tapRef(/checkout/i);
  const overview = await phone.snapshot();
  const finishVisible = overview.elements.some((el) => /finish/i.test(labelOf(el)));
  return JSON.stringify({ status: finishVisible ? "passed_to_overview" : "failed", finishVisible, finishTapped: false });
`;

const turn = await lusor.interact("app://com.swaglabsmobileapp", {
  freshLaunch: true,
  code,
  formats: ["markdown"],
});

try {
  let scriptResult: { status?: string } | null = null;
  if (typeof turn.output === "string") {
    try {
      scriptResult = JSON.parse(turn.output) as { status?: string };
    } catch {
      scriptResult = null;
    }
  }

  if (!turn.success || turn.status !== "completed" || scriptResult?.status !== "passed_to_overview") {
    const fallback = await lusor.interact(turn.id, {
      prompt: "Continue to Checkout Overview, read item totals and tax, and stop before tapping Finish.",
      formats: [{ type: "json", schema: checkoutSchema }],
    });
    console.log(fallback.data?.json);
  } else {
    console.log(scriptResult);
  }
} finally {
  await lusor.stopInteraction(turn.id).catch(() => undefined);
}
```

Verified output from the full [`mobile-qa-checkout`](kits/mobile-qa-checkout) Kit runner, which fills Swag Labs checkout details before reaching Overview, in [`kits/mobile-qa-checkout/sample-output.json`](kits/mobile-qa-checkout/sample-output.json):

```json
{
  "status": "passed_to_overview",
  "app": "com.swaglabsmobileapp",
  "items": [
    {
      "name": "Sauce Labs Backpack",
      "unitPriceUsd": 29.99,
      "quantity": 1
    },
    {
      "name": "Sauce Labs Bike Light",
      "unitPriceUsd": 9.99,
      "quantity": 1
    }
  ],
  "itemTotalUsd": 39.98,
  "taxUsd": 3.2,
  "totalUsd": 43.18,
  "finishVisible": true,
  "finishTapped": false,
  "fallbackUsed": false
}
```

---

## More real-phone demos

These edited iPhone clips pair sanitized step excerpts from the original runs with separate example Kit outputs. Running locally with `--record` saves the action trace as `steps.json` beside `recording.mp4`.

### TikTok startup marketing search

Lusor searches TikTok for startup marketing tips and watches a video.

https://github.com/user-attachments/assets/9ab62e8a-730e-4e4d-b339-a67a0677f424

[Kit runner](kits/tiktok-video-research/run.ts) · [Example Kit output](kits/tiktok-video-research/sample-output.json) · [Sanitized run steps](kits/tiktok-video-research/sample-steps.json)

### Airbnb Alfama, Lisbon stay search

Lusor searches Airbnb stays in Alfama, Lisbon with a $180 nightly limit at 4x speed. The separate Kit example uses a $120 limit.

https://github.com/user-attachments/assets/d912aba7-9e8c-4021-989f-c1b9d491700b

[Kit runner](kits/airbnb-stay-finder/run.ts) · [Example Kit output](kits/airbnb-stay-finder/sample-output.json) · [Sanitized run steps](kits/airbnb-stay-finder/sample-steps.json)

---

## Why Lusor

- **116/116 on AndroidWorld.** Google Research's benchmark of 116 tasks across 20 Android apps, graded on Mobilerun's fork of its grader. That result was measured on the production Lusor build on 9 November 2026; the open-source CLI and local runner in this repository have not been benchmarked. [Results](https://lusor.ai/benchmarks/androidworld)
- **48.2 s median per task, $2.95 total model cost for all 116 tasks.** Measured model cost across the full 9 November 2026 production run, helper checks included.
- **Your phone or a cloud phone.** Run on your own Android or iPhone, or provision hosted Lusor Phones in the cloud.
- **Deterministic scripts plus agent fallback.** Use `phone.*` code turns with generational `{ ref, seq }` refs when screens are predictable, and escalate to a Pi agent turn when an app diverges.
- **Seven AI apps, one setup.** Connect Claude, ChatGPT, Cursor, Codex, Grok, Hermes, or Pi over MCP, or install Kits and App Skills with `npx skills add lusor-ai/lusor`.

---

## How Lusor compares

| Framework | Agent harness & deterministic SDK | Flat `phone.*` scripts & refs (Android + iOS) | App-data & video retrieval | Primary focus |
| --- | --- | --- | --- | --- |
| **Lusor** | Yes. Pi runtime (`ExtensionFactory` + `codemode` tool) and `@lusor/pi-phone-use`; deterministic `--code` / `--direct` and `@lusor/sdk` over the same `InteractEngine`. | Yes. Flat `phone.snapshot()`, `phone.tap()`, `phone.type()`, `phone.press()`, `phone.back()`, and `phone.open()` with `{ text | desc | id }` selectors and generational `{ ref, seq }` refs (`StaleRefError`) across Android and iOS. | Yes. Local `scrape`, `crawl`, and `--formats video` (iPhone ReplayKit H.264 with app audio; Android video clips). `--cloud` (Lusor Cloud) adds `map` and hosted video-app `search()` on enabled workspaces. | Mobile app data and closed-loop agent automation |
| **Callstack `agent-device`** | No. Device-driver CLI, MCP server, and Node client without an agent runtime or codemode; exports `.ad` and Maestro YAML replays. | Partial. Ships `@e2` accessibility refs and `--settle` diffs; uses a custom Node API (`client.apps.open`, `interactions.press`) without generational `seq` checks. | No. No `scrape`, `crawl`, `map`, or video/audio retrieval. | Coding-agent QA, React Native debugging, and CI verification |
| **Mobilerun (`droidrun/mobilerun`)** | Partial. Custom Python agent extensions (`@function` tools and `mobilerun-agents`), with raw-coordinate JSONL macro replay; no coding-agent runtime or live codemode REPL. | No. Custom Python calls (`phone.tap_text()`, `agent.do()`, `agent.expect()`); macros replay raw coordinates. | Partial. Supports prompt-based Pydantic `output=` extraction; no `scrape`, `crawl`, `map`, or video retrieval. | General mobile agent and cloud phone fleet |
| **Mobile Next `mobile-mcp`** | No. Focused MCP server with a `/mobile-mirror` terminal pane; no agent runtime or deterministic SDK. | No. Coordinate clicks (`mobile_click_on_screen_at_coordinates`) and element refs without a deterministic script API or generational `seq` checks. | Partial. Supports saved screen recordings (`mobile_start_screen_recording` / `mobile_stop_screen_recording`), device control, logs, and crash reports; no `scrape`, `crawl`, `map`, or structured app-data extraction. | Minimal MCP bridge for real and simulated phones |
| **Midscene.js** | No. Vision-driven E2E test runner in YAML and JavaScript; skips accessibility trees and selectors by design. | No on mobile. Uses screenshot `act`, `tap`, and `query` on Android and iOS without accessibility trees or generational refs. | Partial. `query()` reads one visible screen; no `scrape`, `crawl`, `map`, or video retrieval. | Vision-driven E2E UI testing |
| **Minitap `mobile-use`** | No. Python LangGraph agent loop with Docker-based local setup; no deterministic SDK. | No. Natural-language CLI prompt interface. | Partial. Prompt-based `--output-description` JSON output; no `scrape`, `crawl`, `map`, or video retrieval. | Natural-language mobile task agent |

Use `agent-device` or Midscene.js when you mainly want QA and E2E testing for apps you own, or `mobile-mcp` when you want a minimal MCP device bridge; use Lusor when you want a closed-loop Pi agent, deterministic `phone.*` scripts with generational refs, and app-data retrieval in one stack.

---

## Lusor Cloud capabilities

Lusor Cloud ([app.lusor.ai](https://app.lusor.ai)) runs hosted Android and iPhone fleets, paired personal phones, and the full Lusor API.

| Capability | What is shipped |
| --- | --- |
| [**Vault and 1Password `secrets`**](https://docs.lusor.ai/agents/answer-the-agent#use-saved-secrets) | Save workspace credentials in Lusor Vault or connect a 1Password service account. Pass secret names in `secrets` (for example `["amazon.email", "amazon.password"]`), and Lusor types passwords and one-time codes directly into the phone field so values never enter the model context. |
| [**SMS phone numbers and Agent Mail**](https://docs.lusor.ai/phones/phone-numbers-and-email) | Real non-VoIP US inbound phone numbers (`real_sim`), `voip` numbers, and Agent Mail inboxes. Read incoming SMS and email through the workspace API. |
| [**Lusor Internet and GPS**](https://docs.lusor.ai/phones/internet-and-static-ip) | Per-phone exit IP by country, state, city, home or mobile network, and ASN. Supports rotating IPs (on demand or on a schedule), persistent static IPs, bring-your-own SOCKS5 proxies configured in the Lusor app, and [GPS location and timezone](https://docs.lusor.ai/phones/location-and-timezone) control. |
| [**Live View, recordings, and `awaiting_human`**](https://docs.lusor.ai/phones/live-view) | Open watch-only `liveViewUrl` links on runs when available for your plan and device. The linked WebRTC stream API applies to user-paired phones, and hosted phones with API keys return `403` on the raw WebRTC stream endpoint. Play back video recordings and action timelines, and pause runs in `awaiting_human` (`hitl_requested`) until a human responds via `session.answer()` or the Lusor app. |
| [**Spend caps and passcode refusal**](https://docs.lusor.ai/billing/credits-and-minutes) | Set `maxCredits` on `agent()` runs to cap total spend across AI, cloud phone minutes, and recordings (`stopReason: "credit_limit_reached"`). Passcode and Face ID prompts are automatically refused and never entered (`passcode_prompt` and `haltOnInterruption`). |
| [**App-data API and Agents**](https://docs.lusor.ai/core/overview) | Single-call `agent()`, `scrape()`, `map()`, `crawl()`, `interact()` (code, direct, or prompt turns), structured JSON Schema output, and persistent named agents. Video-app `search()` is available on enabled workspaces; workspaces without access receive `unsupported_format`. |
| [**Lusor Phones and personal pairing**](https://docs.lusor.ai/help/lusor-phones) | Hosted Cloud Android and Cloud iPhone instances, plus personal iPhone pairing via the TestFlight beta app (iOS 17+, no computer on iOS 27, or Lusor for Mac on iOS 17 to 26) and personal Android pairing via Lusor Launcher. |

### Cloud SDK quickstart

Create an API key in [app.lusor.ai](https://app.lusor.ai) under **API keys**, connect a phone under **Phones**, and install `@lusor/sdk`:

```bash
npm install @lusor/sdk
export LUSOR_API_KEY="lusor_..."
```

```ts
import Lusor from "@lusor/sdk";

const lusor = new Lusor({ apiKey: process.env.LUSOR_API_KEY! });

const task = await lusor.agent({
  prompt: "Open Settings, open About, and read the OS version and model.",
  maxCredits: 100,
  schema: {
    type: "object",
    properties: {
      version: { type: "string" },
      model: { type: "string" },
    },
    required: ["version", "model"],
  },
});

console.log(task.status, task.data, task.recordingUrl);
```

<details>
<summary>The same with curl</summary>

```bash
# 1. Start a task on your workspace phone
TASK_ID=$(curl -sS https://api.lusor.ai/v1/agent \
  -H "X-Api-Key: $LUSOR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "prompt": "Open Settings, open About, and read the OS version and model.",
    "maxCredits": 100
  }' | jq -r .id)

# 2. Read the task status and output
curl -sS "https://api.lusor.ai/v1/agent/$TASK_ID" \
  -H "X-Api-Key: $LUSOR_API_KEY"
```

</details>

See [`packages/sdk/README.md`](packages/sdk/README.md) for `scrape()`, `map()`, `crawl()`, `interact()`, `lusor.device(id)`, named persistent agents (`agents.create` and `agents.turns.create`), and Vault `secrets` in `phone.sessions.create()`. Runnable npm projects live in [`examples`](examples) and [`kits`](kits).

---

## Which Lusor do I need?

| You want to | Use | Start here |
| --- | --- | --- |
| Run locally on your own Android or iPhone with your own model key and no Lusor account | `npx lusor-ai` and Lusor Local in this repository | [Quickstart on your own phone](#quickstart-on-your-own-phone-no-signup) |
| Run repeatable jobs with deterministic `phone.*` code and Pi agent fallback | Lusor Kits and `@lusor/sdk` 2.1.0 | [Lusor Kits and App Skills](#lusor-kits-and-app-skills) |
| Hand tasks to an agent on your own iPhone | The Lusor iPhone app on TestFlight (iOS 17+, no computer on iOS 27, Lusor for Mac on iOS 17 to 26) | [Join the TestFlight beta](https://testflight.apple.com/join/uk1zgamU) · [Install the iPhone app](https://docs.lusor.ai/help/install-the-iphone-app) · [Connect your iPhone](https://docs.lusor.ai/help/connect-your-iphone) |
| Hand tasks to an agent on your own Android phone | Lusor Launcher on the phone | [Connect your Android phone](https://docs.lusor.ai/help/connect-your-android) |
| Provision hosted cloud phones with Vault, SMS/Mail, and Lusor Internet | Lusor Cloud at [app.lusor.ai](https://app.lusor.ai) | [Lusor Cloud capabilities](#lusor-cloud-capabilities) |
| Use your phones from Claude, ChatGPT, Cursor, Codex, Grok, Hermes, or Pi | The Lusor MCP server or `@lusor/pi-phone-use` | [Add Lusor to your coding agent](#add-lusor-to-your-coding-agent) |

## Open source and Lusor Cloud

| Area | Open in this repository (MIT, AGPL-3.0, BSD-3-Clause) | Lusor Cloud ([app.lusor.ai](https://app.lusor.ai)) |
| --- | --- | --- |
| CLI, SDKs, and Kits | `npx lusor-ai` CLI (MIT), `@lusor/sdk` (MIT), Python `lusor` SDK (MIT), `@lusor/pi-phone-use` (MIT), `kits/` (MIT), `skills/` (MIT), `examples/` (MIT) | The hosted Lusor API and MCP server |
| Phone connections | Local Android over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and Android Emulators; local iPhone over isolated tunnel WDA (`--wda-url`), USB `iproxy`, and iOS Simulators; `--cloud` client | Hosted Cloud Android and Cloud iPhone fleets, plus no-Xcode pairing via TestFlight iPhone app, Lusor for Mac, and Lusor Launcher |
| Screen reading and crawl | Local UI tree reads (`--read tree`), BYOK `--read hybrid` and `--read screen`, multi-page Android crawl (`packages/local`), and neutral public screen-check defaults | Tuned hybrid screen reading, `map` app index, and `search` across video apps |
| Video and recordings | Local `recording.mp4` and `steps.json` (`--record`), iPhone ReplayKit H.264 and app-audio streams, and single-phone BYOK `scrape`, `crawl`, and `interact --formats video` | Hosted WebRTC Live View, hosted video replays, and real-time multi-phone video scraping at scale |
| Secrets, messaging, and networking | Local Chrome Playwright CDP (`lusor browser`), Herdr Mod and Layout, and Rex phone panes (`lusor rex`) | Lusor Vault and 1Password `secrets`, real non-VoIP US SMS phone numbers, Agent Mail inboxes, Lusor Internet (geo, rotating, persistent IPs, BYOP SOCKS5), GPS control, `maxCredits`, and workspace billing |

---

## Run locally on your phone (Android or iPhone)

Lusor Local runs the agent, scrapes, crawls, and runs `interact` turns on your own phone from your own computer. It calls your configured model provider with your own API key and needs no Lusor account.

Requirements:

- **Runtime.** Node 22.19 or later, or [Bun](https://bun.sh). With Bun, run `bunx --bun lusor-ai`. To add the `lusor` command globally, run `npm install -g lusor-ai`.
- **Android.** `adb` on your `PATH` and an Android phone over Wi-Fi (`adb connect` or Wireless Debugging), USB `adb`, or an Android Emulator.
- **iPhone.** A Mac with Xcode running the Lusor WebDriverAgent runner in [`apps/ios-wda`](apps/ios-wda) over an isolated tunnel (`--wda-url`, such as an encrypted CoreDevice tunnel or SSH loopback forward), USB `iproxy`, or an iOS Simulator.
- **Model key for agent runs.** Needed for `run` and `interact --prompt`. The default model is `deepseek/deepseek-flash` (`DEEPSEEK_API_KEY`). Pass `--model` for another provider, such as `anthropic/claude-sonnet-4-6` with `ANTHROPIC_API_KEY`.

```bash
export DEEPSEEK_API_KEY="sk-..."

# Run an agent task and record recording.mp4 and steps.json locally
npx lusor-ai run "Open Settings and tell me which Android version this phone runs." --record

# Send screenshots and the UI tree to your own vision model
export ANTHROPIC_API_KEY="sk-ant-..."
npx lusor-ai run "Which colour is the Settings icon?" --read hybrid --model anthropic/claude-sonnet-4-6

# Read an app page as Markdown with a saved screenshot
npx lusor-ai scrape app://settings --read hybrid --formats markdown,screenshot

# Crawl Settings and the pages its first two rows open
npx lusor-ai crawl app://settings --limit 3

# Watch five TikTok videos with your own vision model and Whisper-compatible transcriber
export OPENAI_API_KEY="sk-..."
npx lusor-ai crawl app://tiktok --formats video --limit 5

# Forward Chrome DevTools Protocol on an Android phone for Playwright
npx lusor-ai browser
```

`devices` prints a JSON array of connected phones, and `[]` when none are connected. When `adb` is missing and no iPhone runner responds, it prints a structured error and exits 2. `run`, `scrape`, `crawl`, and `interact` each print one JSON object and exit 0 on completion, 1 on failure, and 2 on refusal before running. Leave out `--device` when one phone is connected. See [`packages/cli/README.md`](packages/cli/README.md) for every flag, video scraping options, local `interact --code` and `--direct` turns, and `lusor rex` live panes on macOS.

Local runs record video only when you pass `--record`, saving `recording.mp4` and `steps.json` under `./lusor-artifacts/sessions/<session id>/` (or `--artifacts <dir>`). Recording files stay on your machine and are never uploaded to Lusor, while your configured model, vision, and transcription providers receive the screen content, video frames, and app audio you choose to send.

### iPhone and iOS Simulator

Lusor Local drives an iPhone or iOS Simulator through the Lusor WebDriverAgent runner in [`apps/ios-wda`](apps/ios-wda).

1. On a Mac with Xcode, build the runner using the commands in [`apps/ios-wda/README.md`](apps/ios-wda/README.md) and start it with `xcodebuild test-without-building`.
2. Reach the runner over an isolated tunnel (an encrypted CoreDevice tunnel or SSH loopback forward), over USB with `iproxy 8100 8100` (from libimobiledevice), or directly on `http://127.0.0.1:8100` for an iOS Simulator. Shared Wi-Fi LAN binds are refused.
3. Pass `--wda-url` or export `LUSOR_WDA_URL`:

```bash
export LUSOR_WDA_URL=http://127.0.0.1:8100
npx lusor-ai devices --wda-url "$LUSOR_WDA_URL"
npx lusor-ai run "Open Settings and turn on dark mode" --wda-url "$LUSOR_WDA_URL" --record
npx lusor-ai scrape app://settings
```

When neither flag nor env var is set, local commands probe `http://127.0.0.1:8100`. For iPhone recordings and `--formats video` over `iproxy`, forward ports 9300, 9301, and 9302 alongside 8100 and keep `ffmpeg` on your `PATH`. ReplayKit Broadcast carries app audio while the app plays sound; Android video clips are video only.

### Run from a clone

Install with [Bun](https://bun.sh) and run `src/lusor-local.ts` from `apps/agent-service`:

```bash
git clone https://github.com/lusor-ai/lusor.git
cd lusor
(cd packages/local && bun install) && (cd apps/agent-service && bun install)
cd apps/agent-service

bun run src/lusor-local.ts devices
bun run src/lusor-local.ts run "Open Settings and tell me which Android version this phone runs."
bun run src/lusor-local.ts crawl app://settings --limit 3
```

See [`apps/agent-service/README.md`](apps/agent-service/README.md) for embedding `runLocal` and configuring custom models in [`config.toml`](apps/agent-service/config.toml).

### Native Rust CLI and crates

The Rust workspace under `crates/` ships three MIT packages: [`crates/lusor-format`](crates/lusor-format) (screen formatter with `wasm32-unknown-unknown` support), [`crates/lusor-drivers`](crates/lusor-drivers) (deterministic local Android `adb` and loopback iPhone WebDriverAgent drivers plus the generational snapshot interaction engine), and [`crates/lusor-cli`](crates/lusor-cli) (a standalone `lusor` binary, 3.75 MiB stripped in release builds with 1.17 ms cold startup). Android control works over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and Android Emulators. iPhone control connects to Lusor WebDriverAgent over loopback (`http://127.0.0.1:8100`) through an isolated tunnel (`--wda-url`), USB `iproxy`, or an iOS Simulator.

```bash
git clone https://github.com/lusor-ai/lusor.git
cd lusor/crates
cargo build --release -p lusor-cli
cargo install --path lusor-cli

lusor --version
lusor devices
lusor doctor
lusor interact --direct '[{"type":"state"}]'
```

See [`crates/lusor-cli/README.md`](crates/lusor-cli/README.md) for every subcommand, exit code, and environment variable.

### Experimental Blood port

[`experimental/lusor-blood`](experimental/lusor-blood) is an MIT experimental port of the deterministic Lusor Local core in [Blood](https://github.com/anomalyco/blood) (`0.0.22`). Blood `0.0.22` is experimental pre-alpha software. Use the TypeScript `lusor-ai` CLI or the Rust `lusor-cli` binary for production work. This port covers the deterministic local core only, omits Blood TLS and cryptography libraries, and uses zero `std.Unsafe`.

Install the official Blood toolchain:

```bash
curl -fsSLO https://github.com/anomalyco/blood/raw/HEAD/tools/install/install.sh && sh install.sh
export PATH="$HOME/.blood/bin:$PATH"
```

Check, test, build, and benchmark inside `experimental/lusor-blood`:

```bash
cd experimental/lusor-blood
blood --all-errors check
blood test
blood build --release -o ./lusor-blood
./lusor-blood devices
bash bench/run.sh
```

3-way parity and performance results from [`experimental/lusor-blood/BENCHMARKS.md`](experimental/lusor-blood/BENCHMARKS.md):

| Metric | TypeScript (Bun) | Rust (`lusor-cli` / bench) | Blood (`lusor-blood`) |
| --- | ---: | ---: | ---: |
| Binary size (stripped) | 102.34 MiB (Bun runtime) | 5.85 MiB CLI / 0.52 MiB bench | 1.25 MiB |
| Cold `--version` startup (median) | 22.16 ms | 1.41 ms CLI / 1.06 ms bench | 1.04 ms |
| 440-node `compact` format (`large_catalog.xml`) | 2.84 ms | 1.16 ms | 1.07 ms |
| Output SHA-256 parity (269 golden cases + 3 XML fixtures) | Baseline | Exact match | Exact match |

See [`experimental/lusor-blood/README.md`](experimental/lusor-blood/README.md) and [`experimental/lusor-blood/BENCHMARKS.md`](experimental/lusor-blood/BENCHMARKS.md) for full methodology and caveats.

---

## What is in this repository

| Path | What it is |
| --- | --- |
| [`packages/sdk`](packages/sdk) | `@lusor/sdk`, the TypeScript client for the Lusor API typed from the OpenAPI spec. MIT. |
| [`packages/sdk-python`](packages/sdk-python) | `lusor`, the Python client for the Lusor API in snake case. MIT. |
| [`packages/cli`](packages/cli) | `lusor-ai`, the command-line tool for local phones and `--cloud` runs (`npx lusor-ai`, `bunx --bun lusor-ai`, or global `lusor`). MIT. |
| [`packages/local`](packages/local) | `@lusor/local`, the local Android `adb` driver, iPhone WDA driver, UI tree reader, `InteractEngine`, crawl walker, screen checks, and local recorder. MIT. |
| [`apps/agent-service`](apps/agent-service) | The Pi-based Lusor phone agent runner, phone tools, scrape and crawl runners, and `lusor-local`. MIT. |
| [`packages/format`](packages/format) | `@lusor/format`, which serializes screen elements as compact text for models. MIT. |
| [`packages/pi`](packages/pi) | `@lusor/pi-phone-use`, the [Pi](https://pi.dev) extension that reads screens, crawls apps, searches video apps, and runs phone agents through Lusor Cloud. MIT. |
| [`apps/ios-wda`](apps/ios-wda) | The Lusor WebDriverAgent runner, forked from Appium WebDriverAgent v16.5.0. BSD-3-Clause. |
| [`apps/shared-adb-lib`](apps/shared-adb-lib) | A Rust library that checks command fields and text against a denylist before `apps/ios-wda` executes them. MIT. |
| [`crates/lusor-format`](crates/lusor-format) | Rust screen formatter matching `@lusor/format` byte for byte, with native and `wasm32` targets. MIT. |
| [`crates/lusor-drivers`](crates/lusor-drivers) | Rust local Android `adb` and loopback iPhone WDA drivers plus the deterministic `InteractEngine`. MIT. |
| [`crates/lusor-cli`](crates/lusor-cli) | Standalone Rust `lusor` CLI binary for local device control, diagnostics, skills install, and direct interaction. MIT. |
| [`experimental/lusor-blood`](experimental/lusor-blood) | Experimental pre-alpha Blood `0.0.22` port of the deterministic Lusor Local core and 3-way benchmarks. MIT. |
| [`kits`](kits) | Runnable outcome-first mobile automation jobs with `SKILL.md`, typed `@lusor/sdk` runners, JSON Schemas, and verified sample output. MIT. |
| [`skills`](skills) | Compact Markdown guides that teach an agent to navigate a specific app, one folder per app. MIT. |
| [`skills-unverified`](skills-unverified) | Community and draft app skills before verification on a real phone. MIT. |
| [`examples`](examples) | Runnable TypeScript examples using `@lusor/sdk` 2.1.0 for agents, structured output, and direct control. MIT. |
| [`integrations/herdr`](integrations/herdr) | Herdr Mod and Layout for listing phones, launching `lusor-ai` tasks, and viewing live screens beside terminals. MIT. |
| [`integrations/rex`](integrations/rex) | Rex phone panes (`rexphone`) for viewing and driving local Android, iPhone, and Lusor Cloud screens inside Superlogical Rex on macOS. MIT. |
| [`integrations/raycast`](integrations/raycast) | Raycast extension for macOS to start tasks on connected Lusor phones and view task status, watch-only live view, and replays. MIT. |
| [`benchmarks/androidworld`](benchmarks/androidworld) | Evidence from Lusor's 9 November 2026 AndroidWorld run, including the six app skills for AndroidWorld test apps (published as benchmark evidence; Lusor's agent does not load them). MIT. |

## Benchmark data

Every task from the 9 November 2026 AndroidWorld run is published so anyone can verify the score:

- [Results](https://lusor.ai/benchmarks/androidworld) shows the score on both graders, timing, and cost.
- [All 116 tasks](https://lusor.ai/benchmarks/androidworld/tasks) lists each task's result, steps, and video.
- [Raw data](https://data.lusor.ai/benchmarks/androidworld/2026-11-09/index.json) provides `task.json`, `steps.json`, and video for every task, with [SHA256SUMS](https://data.lusor.ai/benchmarks/androidworld/2026-11-09/SHA256SUMS).
- [lusor-ai/androidworld](https://github.com/lusor-ai/androidworld) publishes the method, per-task results, and step data in one repository.

That 116/116 score came from the production Lusor build on 9 November 2026 with DeepSeek V4.1 Flash (low effort). The open-source CLI and local runner in this repository are a separate release and have not been benchmarked.

## Resources

- [Documentation](https://docs.lusor.ai)
- [Built on Pi architecture post](https://lusor.ai/blog/built-on-pi)
- [API reference](https://docs.lusor.ai/api-reference/introduction)
- [SDK changelog](packages/sdk/CHANGELOG.md)
- [Help Center](https://docs.lusor.ai/help)

## Contributing

Issues and pull requests are welcome, especially new Kits and App Skills. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Responsible use

Use Lusor only with accounts and apps you are allowed to use, and follow each app's terms. App skills and Kits cover navigation and legitimate app use; submissions that bypass an app's security, rate limits, or terms are not accepted.

## License

The repository root, `packages/cli`, `packages/local`, `apps/agent-service`, `packages/sdk`, `packages/sdk-python`, `packages/pi`, `packages/format`, `apps/shared-adb-lib`, `crates/*`, `experimental/lusor-blood`, `integrations/*`, `plugins`, `examples`, `challenges`, `skills`, `kits`, `skills-unverified`, `benchmarks`, and `docs` are licensed under the MIT License (see [LICENSE](LICENSE)). `apps/android-engine` and `apps/android-app` are licensed under GNU AGPL-3.0-only. `apps/ios-wda` is a fork of WebDriverAgent under the BSD 3-Clause License in [`apps/ios-wda/LICENSE`](apps/ios-wda/LICENSE). [NOTICE](NOTICE) lists every license in the repository, including third-party code.

---

[Website](https://lusor.ai) · [Docs](https://docs.lusor.ai) · [Discord](https://discord.gg/9tET4gQPV4) · [X](https://x.com/lusor_ai) · [Privacy](https://lusor.ai/privacy) · [Terms](https://lusor.ai/terms)
