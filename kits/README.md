# Lusor Kits

**English** | [한국어 (Korean)](README.ko.md)

Simulators test the apps you build. Lusor runs the real apps people actually live in. iOS Simulators run apps you compile yourself without App Store installs or signed-in consumer state; Lusor Kits are runnable, outcome-first mobile automation jobs that run on real Android and iPhone apps. Each Kit pairs an installable `SKILL.md` with a typed `@lusor/sdk` runner (`run.ts`), a JSON Schema (`output.schema.json`), and verified real-phone output (`sample-output.json`).

## Kits and skills

This repository splits mobile automation knowledge into two layers:

- [`../skills/`](../skills/): compact per-app navigation manuals that teach an agent where controls live, which steps work, and which traps to avoid in one app.
- `kits/`: runnable outcome-first jobs that combine deterministic `phone.*` scripts, AI agent fallback when screens diverge, declared capabilities and pause gates, a JSON Schema, and verified output.

## Available Kits

| Kit | Capabilities | Pause gate | What it returns |
| --- | --- | --- | --- |
| [`mobile-qa-checkout`](mobile-qa-checkout) | `read`, `act` | Stops on Checkout Overview before tapping Finish unless explicitly asked | Line items, item total, tax, order total, `finishVisible`, and `finishTapped` |
| [`amazon-price-compare`](amazon-price-compare) | `read` | Read-only; never adds to cart or orders unless explicitly asked | Buy Box price, list price, rating, review count, and ranked New/Used offers |
| [`airbnb-stay-finder`](airbnb-stay-finder) | `read` | Read-only; never books or messages hosts unless explicitly asked | Ranked stays under a nightly price cap, with displayed total vs per-night price |
| [`tiktok-video-research`](tiktok-video-research) | `read` | Read-only; never likes, comments, or follows unless explicitly asked | Creator display name, caption, engagement counts, sponsored flag, and structured takeaways |
| [`social-trend-to-mobile-action`](social-trend-to-mobile-action) | `read`, `act` | Read-only profile inspection; never subscribes, follows, likes, comments, or DMs unless explicitly asked | Ranked `/v1/search` video discovery, top creator selection, and native channel/profile details (`writeActionExecuted: false`) |
| [`authenticated-purchase`](authenticated-purchase) | `read`, `act`, `transact` | Mandatory human approval (`awaiting_human`) before placing an order; Vault secrets never reach the model | Receipt summary, item price, tax, total, approval status, and recording reference |

## Install the skills

Install the Kit skills into your coding agent from this repository:

```bash
npx skills add lusor-ai/lusor
```

## Run a Kit on Lusor Cloud

Every Kit is a standalone TypeScript project targeting Node 18.17+ and `@lusor/sdk` 2.1.0.

1. Create an API key in the [Lusor app](https://app.lusor.ai) under **API keys**.
2. Connect a phone under **Phones**: a Lusor Cloud Android, a Lusor Cloud iPhone, or your own paired Android or iPhone.
3. Run any Kit:

```bash
cd mobile-qa-checkout
npm install
LUSOR_API_KEY="lusor_..." npm start
```

Set `LUSOR_DEVICE_ID` when your workspace has more than one phone.

## Local phone usage

You can also run mobile jobs on a phone you own with the local CLI (`npx lusor-ai`) and no Lusor Cloud account. Local phone control works with Android over Wi-Fi (`adb connect` and Wireless Debugging), USB `adb`, and Android Emulators, and with iPhone over an isolated tunnel WebDriverAgent (`--wda-url`), USB `iproxy`, and iOS Simulators.

For example, run TikTok video research locally with your own model key:

```bash
npx lusor-ai crawl app://tiktok --formats video --limit 5 --prompt "Summarize each startup marketing video and return 4 takeaways."
```

Each Kit folder documents its own inputs, capabilities, pause gates, and schema in its `SKILL.md`.
