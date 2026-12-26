---
name: phone-setup
description: Use when the user has no phone connected to Lusor yet, wants to pair their own iPhone or Android phone, hits an offline, paused, busy, or unavailable phone, or asks how to get started with Lusor MCP.
---

# Phone setup and connection checks

Use this skill to onboard a new workspace, pair a personal iPhone or Android phone, or diagnose an already-paired phone. It works on its own without other Lusor skills.

## Check session tools and diagnose read-only first

1. Confirm `lusor_check_connection`, `lusor_list_phones`, and `lusor_connect_phone` are advertised. Call `lusor_capabilities` only if advertised. Never invent tool names or parameters.
2. **No-tool or denied handoff:** If Lusor MCP tools are missing or denied, tell the user to connect and sign in to the Lusor MCP server in their client settings, or open [app.lusor.ai](https://app.lusor.ai) and [docs.lusor.ai/help](https://docs.lusor.ai/help) to connect or check their phone.
3. Call `lusor_check_connection` (with optional `phone_id` from a device's `id`, or `platform`: `"android"` or `"iphone"`) whenever a phone looks offline, paused, busy, or unreachable, or before deciding to pair. It reads only workspace device state and never mints links, takes screenshots, or starts tasks.
4. **Never re-pair an existing phone.** If `lusor_check_connection` or `lusor_list_phones` shows a phone is already paired (`offline`, `paused`, `busy`, `setting_up`, or `route_unavailable`), do not send the user back through `lusor_connect_phone`. Report `verified_checks` separately from manual `manual_checks` (`check_on_phone`) and share the returned `troubleshoot_url` or `guide`.

## First-time pairing by platform

Call `lusor_connect_phone({ platform: "android" })` or `lusor_connect_phone({ platform: "iphone" })` only when no phone is paired for that platform or the user asks to pair another phone. Ask the platform first if unknown.

- **Own Android phone (Android 12 or later):** Call `lusor_connect_phone({ platform: "android" })` without `wait_seconds` first. Show the returned one-tap `link` (valid 30 minutes) and `steps` (install Lusor Launcher if needed, tap Sign in, then Confirm on this phone). If the phone shows an `XXXX-XXXX` code, instruct the user to enter it at [app.lusor.ai](https://app.lusor.ai), never in chat. Never log or repeat pair-link tokens in summaries or issue reports.
- **Own iPhone on iOS 27 (wireless over Wi-Fi, no Mac needed):** Ask whether the user is connecting wirelessly on iOS 27 over Wi-Fi or through a Mac before giving steps. For wireless iOS 27, do not push Mac installer steps; direct the user to [docs.lusor.ai/help/install-the-iphone-app](https://docs.lusor.ai/help/install-the-iphone-app), then confirm readiness with `lusor_connect_phone({ platform: "iphone", wait_seconds: 50 })` or `lusor_check_connection({ platform: "iphone" })`.
- **Own iPhone on iOS 17 to 26 (through a Mac):** Show the `link` and `steps` returned by `lusor_connect_phone({ platform: "iphone" })` for the Lusor Mac app. Local and paired phone control support Wi-Fi, tunnel, emulator, simulator, and USB paths.
- **Wait for pairing:** Once the user starts pairing on the phone, call `lusor_connect_phone` with `wait_seconds: 50` (polling does not mint a new link) until `status` is `"connected"` and `phone` appears.

## Cloud phone and iPhone boundaries

- **Existing iPhone access only.** Paired personal iPhones and existing Cloud iPhones operate only under existing terms. Never offer, attempt, or fall back to a timed iPhone start, timed iPhone pricing, or a purchase fallback.
- **Entitled Cloud Android start (only if `lusor_start_phone` is advertised):** Check entitlement and limits first (`lusor_account_entitlements` if advertised), inspect `lusor_start_phone`'s schema, show the exact preview and limits, and wait for explicit user confirmation.
- **Blocked or absent cloud start:** If `lusor_start_phone` is absent, denied, or not entitled, explain that personal phone pairing is free on a Lusor account and direct the user to Phones in [app.lusor.ai](https://app.lusor.ai). Never instruct purchases through API-key tools and never substitute an in-app action for a blocked entitlement.

## Keyless OAuth sessions

When keyless OAuth is active on the server, only 7 own-phone Android tools run without signing in (up to 50 changing actions per day per phone). Keyless iPhone `lusor_connect_phone` and the other 12 OAuth tools return a sign-in and claim link; hand off that link so the user can sign in, claim the phone, and reconnect, without logging or echoing raw claim tokens in summaries or reports.

## Confirm readiness

Once ready, report the phone's `name`, `platform`, and `id` (passed as `phone_id` only on tools that accept `phone_id`). Offer a single screen check (`lusor_screenshot` or `lusor_screen_state`) or a simple first task only when the user asks. If the user asks about extra credits, creator credits, or referrals after setup, point them to Billing and Getting Started in [app.lusor.ai](https://app.lusor.ai), [lusor.ai/ambassadors](https://lusor.ai/ambassadors), and [lusor.ai/affiliates](https://lusor.ai/affiliates) (or load `phone-account` if installed) without interrupting setup, initiating purchases, or promising credits. Do not poll screenshots on a busy phone, do not expose bearer live-view ticket URLs, internal widget metadata, tokens, signed or private media URLs, or raw errors, and never ask for passwords, passcodes, or verification codes in chat.
