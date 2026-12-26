# Changelog

Full release notes are on [GitHub Releases](https://github.com/lusor-ai/lusor/releases).
The SDK keeps its own changelog in [`packages/sdk/CHANGELOG.md`](packages/sdk/CHANGELOG.md),
with the same versions as [`@lusor/sdk`](https://www.npmjs.com/package/@lusor/sdk) on npm.

## 0.7.10 (2026-12-26)

### Breaking Changes

- **Flat `phone.*` code mode and `phone_*` agent tools (`packages/local`, `packages/cli`, `apps/agent-service`, `lusor-ai@0.2.10`).** Replaced `page.*` with flat `phone.*` methods in `lusor interact --code` and renamed internal mobile-agent tools from `device_*` to `phone_*`. Update `lusor interact --code` scripts from `page.*` to `phone.*` and rename custom `device_*` tool calls to `phone_*`.

### Added

- **Local app skill testing via `lusor run --skill <path>` (`packages/cli`, `apps/agent-service`, `lusor-ai@0.2.10`).** Added `--skill <path>` on `lusor run` to load and test a local app skill directly on a connected device. [#108](https://github.com/lusor-ai/lusor/pull/108) by [@chiragdhunna](https://github.com/chiragdhunna).
- **Open-source mobile agent runtime guidelines (`apps/agent-service/skills/`).** Published the mobile agent runtime guidelines and platform addenda (`agent-guidelines.md`, `platform/android.md`, and `platform/ios.md`).
- **Unified `lusor-ios-runner` Rust static library and experimental Blood C-ABI target (`crates/lusor-ios-runner`, `apps/ios-wda`, `experimental/lusor-blood/`).** Linked `liblusor_ios_runner.a` into `apps/ios-wda` for native screen-tree formatting, denylist checks, ReplayKit broadcast pipeline, and secret masking, and added an experimental C-ABI static library target in `experimental/lusor-blood/`.
- **Documentation and pairing guides (`docs/`).** Added standalone `phone-cli` documentation, reorganized `docs.lusor.ai` navigation, added the `@lusor/agent-device` provider guide, and updated iOS Wi-Fi pairing guides in English and Korean.
- **RexPhone and Raycast updates (`integrations/rex/`, `integrations/raycast/`).** Added real-time Cloud video streaming and target-bound pane reuse in RexPhone, plus Raycast AI Chat `view-screen` screenshot and task-link responses.
- **Verified Google Maps wheelchair-access guide (`skills/google-maps/`).** Added a verified wheelchair-access guide for Google Maps. [#118](https://github.com/lusor-ai/lusor/pull/118) by [@AsadullahMansoor](https://github.com/AsadullahMansoor).
- **Community app skills (`skills-unverified/`).** Added community-contributed skills for Google Play Store ([#81](https://github.com/lusor-ai/lusor/pull/81) by [@MichaelTeele](https://github.com/MichaelTeele)), Grab ([#91](https://github.com/lusor-ai/lusor/pull/91) by [@saurabh](https://github.com/saurabh)), Google Messages ([#98](https://github.com/lusor-ai/lusor/pull/98) by [@dprolificanthropos](https://github.com/dprolificanthropos)), Pinterest ([#104](https://github.com/lusor-ai/lusor/pull/104) by [@Vivekagent47](https://github.com/Vivekagent47)), talabat ([#106](https://github.com/lusor-ai/lusor/pull/106) by [@ahmednfwela](https://github.com/ahmednfwela)), IMDb ([#110](https://github.com/lusor-ai/lusor/pull/110) by [@StarGaze870](https://github.com/StarGaze870)), Todoist ([#111](https://github.com/lusor-ai/lusor/pull/111) by [@Nodenovax](https://github.com/Nodenovax)), Zillow ([#113](https://github.com/lusor-ai/lusor/pull/113) by [@Rakesh9818](https://github.com/Rakesh9818)), Shazam ([#114](https://github.com/lusor-ai/lusor/pull/114) by [@AsadullahMansoor](https://github.com/AsadullahMansoor)), Termux ([#115](https://github.com/lusor-ai/lusor/pull/115) by [@juanjosezap](https://github.com/juanjosezap)), and Android Files ([#117](https://github.com/lusor-ai/lusor/pull/117) by [@syedmustafan](https://github.com/syedmustafan)).

### Security

- **Hardened iOS secret masking (`apps/ios-wda`, `crates/lusor-ios-runner`).** Added canonical Unicode (NFC/NFD) secret matching, combining-mark boundary preservation, and NUL-safe byte-length FFI across `ios-wda` and `lusor-ios-runner`.

### Fixed

- **Android Unicode paste in Flutter apps (`packages/local`, `crates/lusor-drivers`, `lusor-ai@0.2.10`).** Pasted non-ASCII text on Android using Ctrl+V with `KEYCODE_PASTE` fallback so Unicode input lands reliably in Flutter apps across both `@lusor/local` ([#105](https://github.com/lusor-ai/lusor/pull/105) by [@ahmednfwela](https://github.com/ahmednfwela)) and the Rust `adb` driver ([#107](https://github.com/lusor-ai/lusor/pull/107) by [@ahmednfwela](https://github.com/ahmednfwela)).
- **Shared Android `no permissions` parsing (`packages/local`, `packages/cli`, `lusor-ai@0.2.10`).** Shared `adb` `no permissions` state parsing across `lusor devices`, `lusor run`, `lusor doctor`, and `lusor browser`. [#102](https://github.com/lusor-ai/lusor/pull/102) by [@rockaneroll](https://github.com/rockaneroll).
- **Local agent runtime reliability (`apps/agent-service`, `lusor-ai@0.2.10`).** Hardened local `stale_ref` retry matching, top-level `phone_type` text payloads, Android prefilled placeholder clearing, and trailing iOS stream-miss handling.

## 0.7.9 (2026-12-25)

### Added

- **Native Rust crates and CLI (`crates/lusor-format`, `crates/lusor-drivers`, `crates/lusor-cli`, MIT).** Added a zero-`unsafe` MIT Cargo workspace with `@lusor/format` parity (`wasm32` clean), Android `adb`/`uiautomator` and iPhone WDA drivers, and a `3.75 MiB` static `lusor` CLI binary (`1.17 ms` median cold `--version` startup).
- **Experimental Blood port and 3-way benchmarks (`experimental/lusor-blood/`, MIT).** Added a pure Blood (`0.0.22`) pre-alpha port of the deterministic Lusor Local core (`1.25 MiB` stripped binary, `1.04 ms` cold start) with reproducible TypeScript vs Rust vs Blood benchmarks and byte-exact SHA-256 parity.
- **Raycast extension (`integrations/raycast/`, MIT).** Added the open-source macOS Raycast extension on `@lusor/sdk@2.3.0` with live task steps, inline screenshots, and recent tasks.
- **Korean docs, onboarding, and examples (`docs/ko/`, `onboarding.ko.md`, `examples/**/README.ko.md`).** Added 129 Korean documentation pages with Mintlify's language switcher, Korean onboarding and 14 example guides, and the tightened 7-tool Claude Directory MCP guide (`docs/connect/claude-directory.mdx`).
- **iPhone picker-wheel `fill` (`packages/local`, `lusor-ai@0.2.9`).** Let iPhone `fill` set `XCUIElementTypePickerWheel` values via WebDriverAgent `set_value`. [#94](https://github.com/lusor-ai/lusor/pull/94) by [@pavel-zolotov](https://github.com/pavel-zolotov).

### Security

- **Hybrid send guard and user-confirmed override (`packages/local`, `apps/agent-service`, `lusor-ai@0.2.9`).** Added explicit `irreversible` marking, an 8-language backstop, local BYOK confirmation checking, and closed-vocabulary single-use screen-scoped send overrides.

### Fixed

- **RexPhone discovery and public CI stability (`integrations/rex/`).** Prevented host `adb` daemon hangs in RexPhone device discovery and tests.

## 0.7.8 (2026-12-25)

### Added

- **Korean skills catalog and CLI language flags (`skills/`, `kits/`, `plugins/lusor/`, `packages/cli`, `apps/agent-service`, `lusor-ai@0.2.8`).** Added Korean translations (`SKILL.ko.md`, 12 translated reference guides, and `README.ko.md`) across all 38 verified app skills, public Kits, and core plugin skills, plus `lusor skills list|install --lang en|ko` and `--lang en|ko` runtime selection.
- **Full Korean README (`README.ko.md`, `README.md`).** Completed the 1:1 Korean `README.ko.md` with the top `English | 한국어 (Korean)` language switcher.
- **Read-to-Mobile Data API, SDK 2.3.0, and Cloud API docs (`packages/sdk`, `packages/sdk-python`, `docs/`).** Shipped `@lusor/sdk@2.3.0`, documented the Read-to-Mobile `/v1/data/*` and dual-platform Tier 2 launch in `docs/changelog.mdx`, added the standalone read-only Claude Search MCP guide (`docs/connect/claude-search.mdx`), and synced OpenAPI and SDK types for multi-region Cloud Android locations and prepaid device routes.
- **Community app skills (`skills-unverified/`).** Added community-contributed skills for Fossify Notes, Duolingo, and Obsidian.

### Security

- **Local destination check hardening (`packages/local`, `lusor-ai@0.2.8`).** Updated local destination checks (`send-guard`) to inspect enclosing clickable controls, sibling chip labels, and multi-word labelled icon buttons so suggested-reply chips trigger destination verification. Reported by [@dprolificanthropos](https://github.com/dprolificanthropos).

### Fixed

- **macOS and Linux Bash test stability (`packages/local`, `lusor-ai@0.2.8`).** Fixed concurrent test flakes in the local Android `adb` test suite on macOS and Linux Bash.

## 0.7.7 (2026-12-24)

- **Local Android Hangul/Unicode typing and foldable display sizing (`packages/local`, `packages/cli`, `lusor-ai@0.2.7`).** Local Android `adb` runs now type Korean Hangul and full Unicode via an embedded MIT clipboard helper and `KEYCODE_PASTE` (with `EXTRA_IS_SENSITIVE` marking and clipboard cleanup for Unicode secrets, while pure ASCII stays on `input text`), and refresh `wm size` on every capture so foldables update bounds mid-run without clipping.
- **Korean app recognition and Korean README (`packages/format`, `README.ko.md`, `README.md`).** Added 9 Korean app names (Baemin, CatchTable, Coupang, KakaoMap, KakaoTalk, KORAIL, Naver, Naver Map, Olive Young) to `@lusor/format`, added `README.ko.md`, and linked it from the top of `README.md`.
- Updated lusor doctor to show different recovery steps for offline Android devices, missing USB permissions and pending authorization. [#87](https://github.com/lusor-ai/lusor/pull/87) by [@leonhelfinger](https://github.com/leonhelfinger).

## 0.7.6 (2026-12-23)

- **MIT License for root, CLI, local driver, and agent runner (`LICENSE`, `NOTICE`, `packages/cli`, `packages/local`, `apps/agent-service`).** Switched the repository root, `lusor-ai` CLI, `@lusor/local`, and `apps/agent-service` to the MIT License while keeping `BSD-3-Clause` on `apps/ios-wda`.
- **CLI `--code-file` and snapshot field docs (`packages/cli`, `lusor-ai@0.2.6`).** Added `--code-file` (and `-` for stdin) for multi-line `lusor interact` scripts and clarified direct-action vs snapshot field names.
- Fixed Android screen reads that skipped elements with single-quoted XML attributes. [#71](https://github.com/lusor-ai/lusor/pull/71) by [@kaustumbh7](https://github.com/kaustumbh7).
- Added Android 16 drawing order to local screen reads so Lusor can compare overlapping controls. [#77](https://github.com/lusor-ai/lusor/pull/77) by [@kaustumbh7](https://github.com/kaustumbh7).
- **Mobile README preview and integrations (`README.md`, `integrations/n8n/`, `skills-unverified/`).** Replaced the bare hero video URL in `README.md` with a clickable animated GIF preview for mobile web, added `n8n-nodes-lusor@0.2.0` webhook triggers, and merged new community app skills.

## 0.7.5 (2026-12-22)

- **First-run CLI GitHub star nudge (`packages/cli`, `lusor-ai@0.2.5`).** Local `run`, `scrape`, `crawl`, and `interact` runs now print a once-per-user GitHub star nudge to `stderr` after the first successful run. It is suppressed on non-TTY `stderr` and when `CI`, `--json`, `LUSOR_NO_STAR_NUDGE`, or `DO_NOT_TRACK` is set, and persists state at `~/.lusor/star-nudge-shown` (or under `$LUSOR_STATE_DIR` or `$XDG_STATE_HOME`).
- **Post-first-run GitHub star onboarding updates (`onboarding.md`, `docs/llms.txt`, `challenges/README.md`, `skills-unverified/README.md`).** Updated onboarding, challenge, and skill guides with a post-first-run GitHub star prompt.
- **Workflow, IDE, and framework integrations (`integrations/`, `examples/`, `docs/connect/`).** Added integration packages for `n8n`, `dify`, `crewai`, `activepieces`, `langflow`, `flowise`, `zed`, `continue`, `roo-code`, and `vscode`, runnable examples under `examples/`, and 31 new `docs/connect/` guides.

## 0.7.4 (2026-12-21)

- **1-prompt agent onboarding (`README.md`, `onboarding.md`).** Added a copyable 1-prompt setup box to the top of `README.md` and a standalone `onboarding.md` guide covering local Android and iPhone setup (`npx lusor-ai`) and Remote MCP (`https://mcp.lusor.ai/mcp`) for Claude Code, Codex, Cursor, ChatGPT, Hermes, OpenCode, and Pi.
- **Local CLI Windows and Android launch fixes (`packages/local`, `packages/cli`, `lusor-ai@0.2.4`).** Avoided unsupported directory and file `fchmod` calls on Windows while keeping symlink refusal and POSIX permission enforcement intact, and updated Android package-only `open_app` to resolve the launcher activity via `cmd package resolve-activity --brief` and launch with `am start -W` (`MAIN`/`LAUNCHER`) before falling back to `monkey`.

## 0.7.3 (2026-12-21)

- **Pi extension phone discovery (`packages/pi`, `@lusor/pi-phone-use@0.3.4`).** `lusor_devices` validates local CLI JSON output, keeps local phones visible with `cloudError` when Lusor Cloud fails to load, reports distinct recovery guidance for missing `lusor`, missing `adb`, unauthorized, or offline local Android phones, and preserves `device_route_unavailable` when `adb` cannot run.
- **Offline engineering challenges (`challenges/`, MIT).** Added both offline challenge tracks that run locally with Node.js 18+ or Python 3.9+ and no phone, emulator, or account: Track 1 (`mobile-agent-debug`, four UI-tree debugging tasks) and Track 2 (`custom-app-eval`, build and validate a custom offline mobile-agent eval scenario) with fork-and-PR submission rules under `challenges/submissions/`.
- **Documentation and OpenAPI updates (`docs/`, `skills/README.md`).** Documented pay-as-you-go Cloud Android pricing and API controls (`docs/api-reference/openapi.yaml`, `docs/billing/credits-and-minutes.mdx`, `docs/phones/personal-vs-cloud.mdx`), added BrowseApps directory links (`browseapps.sh`), shortened `docs/llms.txt`, aligned local video-scraping loop-detection wording (`docs/core/video-scraping.mdx`), and updated `docs/changelog.mdx`.

## 0.7.2 (2026-12-20)

- **iPhone `recent` action (`packages/local`, `apps/agent-service`).** `InteractEngine` now supports the `recent` (App Switcher) action on iPhone as well as Android.
- **Gemini CLI and Skillshare manifests (`gemini-extension.json`, `skillshare-hub.json`).** Added `gemini-extension.json` for Gemini CLI Extensions and `skillshare-hub.json` for Skillshare skill installs.
- **Documentation and client guides (`docs/`, `README.md`, `context7.json`).** Added the Playwright on real phones hub (`docs/playwright.mdx`) and root `context7.json`, upgraded AI client guides (Claude, Cursor, Codex, ChatGPT, Hermes, and Grok Build Cloud Agents MCP), and updated overview and comparison pages.
- **SDK docstrings and public CI (`packages/sdk`, `packages/sdk-python`, `.github/workflows/ci.yml`).** Updated OpenAPI-generated SDK docstrings for iPhone `recent` and single-phone Cloud iPhone removal preview, and upgraded public CI actions to `actions/checkout` v7.0.1 and `actions/setup-node` v7.2.0.

## 0.7.1 (2026-12-18)

- **Local Android lock-state detection (`packages/local`, `lusor-ai@0.2.3`).** `AdbDriver.deviceDetails()` reads Android lock state (`isKeyguardShowing`, `mDreamingLockscreen`, and `mAwake`) over `adb` and reports it to the screen guard. Unlocked local Android phones and emulators no longer fail app launches with a false locked-phone error, while locked phones stay refused.

## 0.7.0 (2026-12-18)

- **CLI diagnostics and client setup (`packages/cli`, `lusor-ai@0.2.2`).** Added `npx lusor-ai doctor` to check the Node runtime, attached ADB devices, iPhone WebDriverAgent and `iproxy`, `ffmpeg`, local model keys, Lusor Cloud auth, and MCP client configs in one command. Added `npx lusor-ai init` (`--all`, `--client`, `--auth oauth|api-key`, `--scope user|project`, `--dry-run`) to configure Claude Code, Cursor, Codex, and Pi idempotently without writing raw secrets to disk.
- **Strict JSON checkout approval gate (`kits/authenticated-purchase`).** Replaced freeform checkout total parsing with a strict JSON-only approval payload that validates totals and rejects duplicate JSON keys before human confirmation.
- **Pi package update (`@lusor/pi-phone-use@0.3.2`).** Published `0.3.2` on npm with an updated preview banner and versioned asset URLs.
- **Thirteen new documentation guides (`docs/`).** Added five Lusor Local guides (Local CLI, Kits and App Skills, Built on Pi, Video Scraping, and Safety and Human Approvals) and eight AI client connection guides (OpenClaw, Gemini CLI, Copilot CLI, Cline, Windsurf, Kiro, LangChain, and Vercel AI SDK).

## 0.6.0 (2026-12-18)

- **Loop-aware local video watching (`--formats video`).** `apps/agent-service` and `packages/local` stop early when a loop is detected (playbar resets or repeated audio) during local short-video scrapes and crawls, and otherwise honor `--max-seconds`.
- **Official agent plugins (`plugins/lusor/`, MIT).** Added the MIT-licensed Lusor plugin (v1.3.0) with Claude Code (`.claude-plugin/`), Cursor (`.cursor-plugin/`), Factory (`.factory-plugin/`), and Hermes Marketplace manifests, updated skills and commands, and the Hermes Marketplace banner.
- **README demos and comparison (`README.md`).** Replaced the top hero video with Demo Video v4, added real-phone TikTok and Airbnb demo clips with sanitized `sample-steps.json` traces under `kits/`, and added the framework comparison table.
- **Android screenshot fallback and session budget fixes (`apps/agent-service`).** `InteractEngine.takeScreenshot` falls back to `take_screenshot` on Android stream misses, and sessions enforce pre-send request caps alongside credit-cap compaction fixes.
- **Pi package update and docs changelog.** Published `@lusor/pi-phone-use@0.3.1` on npm alongside `@lusor/sdk@2.1.0` and `lusor-ai@0.1.0`, and updated `docs/changelog.mdx` through December 17.

## 0.5.1 (2026-12-17)

- **Five runnable Kits (`kits/`, MIT).** Added `mobile-qa-checkout`, `amazon-price-compare`, `airbnb-stay-finder`, `tiktok-video-research`, and `authenticated-purchase` with `SKILL.md` guides, runnable `run.ts` scripts built on `@lusor/sdk` 2.1.0, JSON schemas, and sample outputs. Install them alongside app skills with `npx skills add lusor-ai/lusor`.
- **Modernized examples (`examples/`, MIT).** Updated `run-agent`, `structured-output`, and `direct-control` onto `@lusor/sdk` 2.1.0 (`lusor.agent()` and `lusor.interact()` with `page.*` and generational snapshot refs).
- **Updated README (`README.md`).** Added the Built on Pi architecture section, zero-signup `npx lusor-ai` quickstart with real outputs, the Kits index, Lusor Cloud capabilities, and the v3 demo video.
- **Public npm releases.** Published `@lusor/sdk@2.1.0` and `@lusor/pi-phone-use@0.3.0` on npm alongside `lusor-ai@0.1.0`.
- **Docs and CI updates.** Replaced static SVG architecture graphs in `docs/` with native Mermaid diagrams and isolated the screen-reader provider fixture in `apps/agent-service` tests.

## 0.5.0 — 2026-12-17

Open-source release of Lusor's local mobile agent runtime, CLI, Android and iPhone drivers, and terminal integrations. The CLI publishes on npm as [`lusor-ai@0.1.0`](https://www.npmjs.com/package/lusor-ai) while this repository release is `v0.5.0`.

- [`packages/cli`](packages/cli) (`lusor-ai@0.1.0`, AGPL-3.0-only): run `npx lusor-ai` (`devices`, `run`, `scrape`, `crawl`, `interact`, `browser`, `rex`) on your own Android phone over USB `adb`, Wi-Fi `adb connect`, or an emulator, on your own iPhone over USB `iproxy`, an isolated tunnel (`--wda-url`), or an iOS Simulator, or on Lusor Cloud with `--cloud`. Installing globally with `npm install -g lusor-ai` provides both `lusor` and `lusor-ai`.
- [`packages/local`](packages/local) and [`apps/agent-service`](apps/agent-service) (AGPL-3.0-only): local Android and iPhone drivers, multi-page crawl walker, generational snapshot-ref `interact` engine (`--direct`, `--code`, `--prompt`), opt-in `--record` local recording (`recording.mp4` and `steps.json`), and local BYOK video and audio scraping (`scrape`, `crawl`, and `interact` with `--formats video`).
- [`apps/ios-wda`](apps/ios-wda) (BSD-3-Clause) and [`apps/shared-adb-lib`](apps/shared-adb-lib) (MIT): standalone iPhone WebDriverAgent runner with ReplayKit Broadcast H.264 video and app-audio streaming (`LusorBroadcastPipeline`) and the Rust command denylist library.
- [`packages/sdk-python`](packages/sdk-python) (MIT), [`packages/format`](packages/format) (MIT), and [`packages/pi`](packages/pi) (MIT): Python SDK for the Lusor API, UI tree formatter (`@lusor/format`), and standalone Pi extension (`@lusor/pi-phone-use`).
- [`integrations/herdr`](integrations/herdr) and [`integrations/rex`](integrations/rex) (MIT): live phone panes and quick-launch commands for Herdr and Superlogical Rex.
- [`docs`](docs) (MIT): Mintlify documentation source for [docs.lusor.ai](https://docs.lusor.ai).

## 0.4.1 — 2026-12-06

- Crawl is live for every workspace: start at an `app://` address to read that page and the pages its rows and tabs open, filter with `includePaths` and `excludePaths`, and resume stopped crawls with `continueFrom` and `resume`.
- Structured error codes (`<code>: <detail>`) on failed `scrape`, `crawl`, `agent`, and `interact` tasks, documented under `x-lusor-error-codes` in `https://api.lusor.ai/openapi.yaml`.
- Every MCP tool now uses the `lusor_` prefix, and the server adds `lusor_scrape`, `lusor_map`, `lusor_crawl`, and `lusor_interact`.

## 0.4.0 — 2026-12-05

- [`@lusor/sdk`](packages/sdk) 2.0.0: read data from phone apps with `agent`, `scrape`, `map`, `crawl` and `interact`, the calls Firecrawl uses for the web, drive each phone through one handle, `lusor.device(id)`, and follow each run through another, `lusor.session(id)`. Calls on one phone or one run moved onto those handles, some errors now arrive as other error classes, and two error classes are deprecated. Read the [SDK changelog](packages/sdk/CHANGELOG.md) before you upgrade.
- A [web browser skill](skills/web-browser) opens a site on another domain in a new tab, and leaves a tab that shows Lusor alone.
- The [Amazon shopping](skills/amazon-shopping) and [Instagram](skills/instagram) skills open their app with `open_app`.

## 0.3.0 — 2026-11-15

- [`@lusor/sdk`](packages/sdk) 1.3.0: read your plan and remaining credits, see where each run came from and list runs started from other AI apps, read a phone's activity, and preview a deploy with your own proxy. See the [SDK changelog](packages/sdk/CHANGELOG.md).
- The [Amazon shopping skill](skills/amazon-shopping) uses "Buy Now" when you ask to buy now, and otherwise adds to cart.

## 0.2.0 — 2026-11-13

- [`@lusor/sdk`](packages/sdk) 1.2.0: routines can be given a name. See the [SDK changelog](packages/sdk/CHANGELOG.md).

## 0.1.0 — 2026-11-12

The first open-source release.

- [`@lusor/sdk`](packages/sdk) 1.1.0, the TypeScript client for the Lusor API.
- Three app skills in [`skills`](skills): Instagram, Amazon shopping and Google account sign-in.
- Runnable TypeScript [`examples`](examples): run an agent, get structured output, and drive a phone directly.
- The six skills from the 9 November 2026 AndroidWorld run, in [`benchmarks/androidworld/skills`](benchmarks/androidworld/skills).
