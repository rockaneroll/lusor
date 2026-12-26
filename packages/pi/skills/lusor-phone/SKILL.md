---
name: lusor-phone
description: Drive and read iPhones and Android phones through Lusor with the lusor_* tools, in Lusor Cloud or attached to this computer, iOS Simulators and Android emulators included. Use when the user asks to do something on a phone, read an app screen, crawl or map an app, search TikTok, Instagram or YouTube, take a phone screenshot, run a task on their iPhone or Android, check their Lusor credits, connect a phone, install a catalog app, or add, remove or wipe a Lusor Phone.
---

# Lusor phone

The `lusor_*` tools work on real iPhones and Android phones in the user's Lusor workspace, through the Lusor API with the user's key. With `mode: "local"` they also drive a phone attached to this computer. See *Phones on this computer*.

## Setup

Lusor Cloud needs a Lusor account and an API key. If a call fails because `LUSOR_API_KEY` is missing or rejected, tell the user to:

1. Create a Lusor account at <https://app.lusor.ai/?utm_source=pi&utm_medium=package&utm_campaign=pi-phone-use>.
2. Create an API key there: open the workspace and choose **API keys** in the sidebar.
3. Run `export LUSOR_API_KEY="your_api_key"` in the shell that starts Pi, then restart Pi.
4. Pair their own iPhone or Android phone in <https://app.lusor.ai/?utm_source=pi&utm_medium=package&utm_campaign=pi-phone-use>, or add a Lusor Phone there.

Never ask the user to paste the key into the chat.

## Before you act

1. Call `lusor_devices` to list the phones. Each has an id, a platform, a connection flag and a `state` (`ready`, `connected`, `unauthorized` or `offline`).
2. If a local Android phone reports `unauthorized`, tell the user to unlock the phone and accept the debugging authorization prompt on screen, then run `lusor_devices` again. If it reports `offline`, tell the user to reconnect over USB or re-establish Wireless Debugging / `adb connect` (or restart the emulator), then run `lusor_devices` again. Do not run phone actions against an unauthorized or offline device.
3. If `lusor_devices` returns local phones alongside `cloudError`, Lusor Cloud discovery failed while local phones are still usable with `mode: "local"`. Share the cloud error if the user asked for a cloud phone.
4. When the workspace has more than one phone, pass the phone's id as `device` on every task.
5. A phone runs one task at a time. Call `lusor_devices` with `action: "occupancy"` and `device_id` to see what is running on it before you start something new.

## Pick the tool

| The user wants | Use |
| --- | --- |
| The screens an app has, as addresses | `lusor_map`. It answers at once and does not touch a phone. |
| One screen's text, fields or screenshot | `lusor_scrape` with an `app://` address. Pass `schema` for JSON fields. |
| Many pages under one screen | `lusor_crawl` with a start address, `limit` and `max_depth`. |
| Videos found by a search in TikTok, Instagram or YouTube | `lusor_search` with `query` and `app`. |
| Exact steps on one screen: reading refs, tapping, filling, swiping, typing or taking a screenshot | `lusor_interact` with `direct`. |
| A short script against the screen | `lusor_interact` with `code`, a JavaScript script that uses `phone`, such as `await phone.tap({ text: "Search" })` or `const snap = await phone.snapshot(); await phone.tap({ ref: "e0", seq: snap.seq });`. |
| A few steps on one screen, described in words | `lusor_interact` with `prompt`. |
| A job with many steps or judgment calls, across apps | `lusor_agent` with a self-contained `prompt`. |
| The plan and the credits left | `lusor_account` with `action: "balance"`. |
| To connect their own iPhone or Android | `lusor_account` with `action: "connect_phone"` and `platform`. Show the link and steps. |
| An app installed on a Lusor Phone | `lusor_account` with `action: "catalog"` to find it, then `"install_app"` with `app_id` and `device_id`, then `"installs"` to follow it. |
| A Lusor Phone added, removed or wiped | `lusor_account` with `action: "add_phone"`, `"remove_phone"` or `"wipe_phone"`. See *Ask first*. |

Prefer the reads (`map`, `scrape`, `crawl`, `search`) when the user only wants data. Use `interact` when you know the steps. Use `agent` when you do not.

`lusor_interact` keeps one task open across turns. Continue it with `id` and the next `prompt`, `code` or `direct`. End it with `id` and `stop: true` so the phone is free again.

## Interact turn by turn

Both Lusor Cloud and local mode expose the same snapshot-ref and selector surface in `lusor_interact`:

- **Direct `state` and generational refs.** `{type:"state"}` returns a monotonic `seq` and an `elements` array where each element carries a generational `ref` (`e0`, `e1`, ...). Pass `{type:"tap",ref:"e0",seq:1}` or `{type:"fill",ref:"e1",seq:1,text:"Wi-Fi",clear:true}` to act directly on an element from the current snapshot.
- **Direct selectors and coordinates.** `tap` also accepts declarative `{type:"tap",text:"General"}` (or `desc` or `res`, with optional 0-based `index`) and raw coordinates `{type:"tap",x,y}`. `fill` also accepts `{type:"fill",selector:{text|desc|res,index?},text,clear?}`.
- **Code scripts.** Inside `code`, call `const snap = await phone.snapshot()` to read `{ seq, elements }`, then pass target objects directly to `phone.tap(target)`, `phone.longTap(target)`, `phone.type(target, text)`, `phone.wait(target)`, `phone.text(target)`, `phone.visible(target)`, or `phone.count(target)` using `{ ref, seq? }` for current-screen controls and `{ text, index? }`, `{ desc, index? }`, `{ res, index? }`, or `{ describe }` for later screens (`{ x, y }` coordinates apply to `phone.tap` and `phone.longTap` only), plus `phone.press(key)`, `phone.back()`, `phone.home()`, `phone.scroll(direction)`, `phone.swipe(...)`, `phone.open(appOrUrl)`, and `phone.screenshot()`.
- **Recovering from `stale_ref`.** If the screen changes between turns or a ref names an older `seq`, a `direct` `tap` or `fill` by `ref` taps and types nothing, fails with `stale_ref`, and returns the failed action JSON in `output` (`code: "stale_ref"`, `expectedSeq`, `currentSeq`, and the fresh `screen` with updated refs). Pick the updated `ref` and `seq` from `output` and retry in the next turn without calling `state` again.

## Phones on this computer

Use `mode: "local"` when the user means a phone attached to this computer: an Android phone or emulator over `adb`, or an iPhone or iOS Simulator through its WebDriverAgent runner.

- `lusor_devices` with `mode: "local"` lists them. For an iPhone or iOS Simulator the list does not show, pass the runner's address as `wda_url`, such as `http://127.0.0.1:8100`.
- Pass the local phone's id as `device`, or its runner as `wda_url`, on every call.
- `lusor_interact`, `lusor_scrape`, `lusor_crawl` and `lusor_agent` run to their end within the call and use no credits. Continue a local interact with its `local-` id, and end it with `stop: true`.
- `direct` and `code` turns need no key. `prompt` turns and `lusor_agent` use the user's own model key, such as `DEEPSEEK_API_KEY`.
- A local scrape returns markdown and screenshots: it takes no `schema`. A local crawl works on Android. `lusor_map`, `lusor_search` and `lusor_account` work on Lusor Cloud only.
- If a call says the default `lusor` CLI was not found on `PATH`, tell the user to install it with `npm install -g lusor-ai` or add `lusor` to `PATH`. If it reports that `LUSOR_CLI_BIN` was not found, tell the user to check or unset `LUSOR_CLI_BIN` instead of reinstalling. If it reports permission denied, tell the user to grant execute permissions (for example with `chmod +x`) rather than running installers or changing permissions automatically.

## App addresses

An address is `app://<app>/<path>`: the app's name, then each screen's name in lowercase with dashes, for example `app://settings/general/about`. Call `lusor_map` with `url: "app://<app>"` to list the known addresses before you scrape or crawl, and pass `search` to narrow the list. On Android, `lusor_scrape` and `lusor_interact` also take an https web page.

## Waiting on a task

`lusor_scrape`, `lusor_crawl`, `lusor_search`, `lusor_agent` and `lusor_interact` start a task and wait up to `wait_seconds` (60 by default, 600 at most).

- If the wait ends first, the result has the task's `id` and the task keeps running.
- Call the same tool again with that `id` to keep waiting.
- Never start the same job again. It would run twice and spend credits twice.

A long crawl result comes in parts. Call `lusor_crawl` with its `id` and `offset` to read the next pages.

## Account and phones

Catalog installs work on Lusor Phones only. On the user's own phone, ask `lusor_agent` to install the app from the App Store or Play Store.

`add_phone`, `remove_phone` and `wipe_phone` spend money or erase a phone, so they take two calls:

1. Call without `confirm`. The result is a preview and nothing changes: the price, the credit, the phones on the plan and any change in paid Lusor Inbox addresses, or what a wipe erases.
2. Show the preview to the user in their words and ask.
3. Only after the user agrees, call again with `confirm: true` and the preview's `preview_id`, with the same `device_id` for `remove_phone` and `wipe_phone`. A preview expires after 10 minutes and applies once.

Never pass `confirm: true` on the first call. If a confirmed call says its outcome is unknown, check `lusor_devices` before anything else and do not request a new quote.

## Questions from the agent

When `lusor_agent` returns a question (status `awaiting_human`), ask the user and send the answer with `action: "reply"`, the task's `id` and `reply`. A question that asks for a password or a one-time code is answered by the user in the Lusor app, never through you. Stop a task with `action: "stop"`.

## Ask first

Get the user's explicit approval in the chat before any step that taps Buy, Pay, Subscribe, Delete, Remove, Send, Post or Sign out, or that changes an account or a payment setting. This holds for `direct`, `code`, `prompt` and `agent` alike, and for `lusor_account` `confirm: true`. When you hand such a job to `lusor_agent`, say in the prompt that it must stop before that step.

## Live phone panes in Rex

In Superlogical Rex on macOS, run `/lusor-rex on` (or set `LUSOR_REX_AUTO=1`) to open or reuse a side phone pane for local Android, local iPhone and Lusor Cloud runs automatically.
When using remote Lusor MCP or any tool that returns a `liveViewUrl` inside Rex, run `rexphone open --url <liveViewUrl> --focus=false` to watch the phone beside the terminal.

## Cost

Tasks spend credits from the user's workspace, and each result shows the credits used. Pass `max_credits` to `lusor_agent` to cap a task. Keep crawls small with `limit` and `max_depth` unless the user asks for more.
