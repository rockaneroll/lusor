# Lusor

Put AI agents to work on real phones. This plugin connects your agent to [Lusor](https://lusor.ai) and your own iPhone or Android phone.

Ask in plain language, for example "List my Lusor phones" or "On my phone, open Settings and turn on dark mode, then tell me what changed."

## What your agent can do

Every tool name starts with `lusor_`.

| Tool | What it does |
| --- | --- |
| `lusor_agent`, `lusor_agent_status` | Start an AI agent on a phone with a prompt, follow it, list recent runs, and read the result. To install a free app from the App Store or Google Play, ask for it in a task. |
| `lusor_agent_reply`, `lusor_stop` | Answer the agent's question, or stop a running agent, crawl, search, or scrape. |
| `lusor_scrape` | Read one `app://` screen as Markdown, structured JSON, or a screenshot, or watch one video. |
| `lusor_search` | Search TikTok, Instagram, or YouTube on a phone and watch the video results. |
| `lusor_map` | List the `app://` screens Lusor already knows for an app without opening it. |
| `lusor_crawl`, `lusor_check_crawl_status` | Walk an app's tabs and rows, return every page as Markdown, and poll progress or skipped rows. |
| `lusor_interact`, `lusor_interact_stop` | Open an `app://` screen or continue an open session with a prompt, JavaScript (`phone.snapshot()`, `phone.tap()`, `phone.type()`, `phone.scroll()`), or direct actions (`{ ref, seq }`, `fill`, `setClipboard`, `openUrl`), then close it. |
| `lusor_list_phones`, `lusor_get_phone` | See your phones, whether each is online, and whether it is busy. |
| `lusor_check_connection` | Check read-only connection status (ready, busy, offline, paused, setting up) and separate API-verified checks from manual on-phone checks without starting pairing or tasks. |
| `lusor_connect_phone` | Show the steps to pair your own iPhone or Android for the first time and report when it is connected. |
| `lusor_screenshot`, `lusor_screen_state` | See the screen and its UI elements. |
| `lusor_phone_action` | Tap, fill, type, swipe, press a button, or open an app. |
| `lusor_report_issue` | Report a bug or suggest a feature as a public issue in [lusor-ai/lusor](https://github.com/lusor-ai/lusor), or report an account problem as a private support ticket. Emails, phone numbers, and codes are removed, and you see the exact text before anything is sent. |

That is the full 19-tool set when you sign in with OAuth. With an API key instead, the server also advertises tools for Lusor Phones in the cloud (`lusor_add_phone`, `lusor_remove_phone`, `lusor_wipe_phone`, and catalog installs with `lusor_install_app` and `lusor_list_app_installs`), plus two advanced tools, `lusor_api_ref` and `lusor_api_call`, that inspect and call documented Lusor API operations (26 tools total). Optional preview tools referenced in the workflow skills are not live by default; skills call them only when advertised by the connected server and hand off cleanly otherwise.

## Commands and skills

The plugin ships six slash commands and eight portable workflow skills (usable together or individually). Slash commands are client-dependent and appear only in clients that support plugin slash commands; plain-language requests work in every client with the shared skills:

- Commands: `/lusor:setup`, `/lusor:agent`, `/lusor:scrape`, `/lusor:map`, `/lusor:crawl`, `/lusor:interact`.
- Skills: `lusor` (core tool router and capability discovery), `phone-setup` (connection diagnosis and iPhone or Android pairing), `phone-account` (entitlements, plan limits, and billing boundaries), `phone-fleet` (multi-phone selection, queues, lifecycle, and free app installs), `phone-app-data` (scrape, search, map, filtered crawl, interact, and grounded extraction), `phone-tasks` (autonomous phone agent runs, recovery, and human approval), `phone-controls` (screen inspection, direct actions, and watch-only live view handoffs), and `phone-secure-references` (scoped saved-login references and workspace resource handoffs).

## Install

| App | How |
| --- | --- |
| Claude (web, Desktop, Cowork) | Open Customize, Plugins, Add, then Upload plugin with the release ZIP, or install Lusor from the directory once published. Sign in from the plugin's Connectors tab. |
| Claude Code | Run `/plugin marketplace add lusor-ai/lusor`, then `/plugin install lusor@lusor`, then `/lusor:setup`. |
| Cursor | Install Lusor from the Cursor Marketplace, or follow [Cursor setup](https://docs.lusor.ai/connect/cursor). |
| Grok Build | Run `/plugin`, search for Lusor, and install. |
| Factory Droid | Run `droid plugin marketplace add lusor-ai/lusor`, then `droid plugin install lusor@lusor`. |
| Hermes Agent | Run `hermes plugins install lusor`, then sign in below. |
| Perplexity | Open Plugins, Add custom, then Upload plugin or skill, and import `https://github.com/lusor-ai/lusor/tree/main/plugins/lusor`. |

[lusor-ai/plugins](https://github.com/lusor-ai/plugins) stays mirrored from this repository and remains supported for existing marketplace installs.

Every other app that supports remote MCP servers can add `https://mcp.lusor.ai/mcp` directly. See [Connect an AI app](https://docs.lusor.ai/connect).

## Sign in

The first time the app connects, it opens the Lusor sign-in in your browser. Sign in and choose your organization. The app never sees a password or key.

In Hermes, start the sign-in once with:

```bash
hermes mcp add lusor --url https://mcp.lusor.ai/mcp --auth oauth
```

That adds a `config.yaml` entry, which replaces the plugin's entry. Add `trust: untrusted` to it to keep Hermes asking before each tool that changes something.

No account yet? Sign up at [app.lusor.ai](https://app.lusor.ai).

### API key instead

Apps that let you set request headers can send `Authorization: Bearer lusor_...` with a key from your workspace's API keys page in the Lusor app. See [Authentication](https://docs.lusor.ai/authentication).

## Network and data

- The plugin contains configuration, command prompts, and skill instructions only, with no executable code or hooks.
- It connects to one endpoint, `https://mcp.lusor.ai/mcp` (Streamable HTTP, OAuth 2.1 with dynamic client registration and PKCE). Sign-in runs on `https://mcp.lusor.ai`.
- Every tool call runs as the signed-in user in their workspace. Tool results, including screenshots and screen text, enter your session and reach your model provider.
- Costs and changes. `lusor_agent`, `lusor_scrape`, `lusor_search`, `lusor_map`, `lusor_crawl`, and `lusor_interact` use credits. App store installs via `lusor_agent` are free apps only, and the agent stops and asks if a store wants a password, payment, or verification. Hermes is set to ask before every tool that changes something.

## Links

- [Lusor website](https://lusor.ai)
- [Documentation](https://docs.lusor.ai/connect)
- [App data API](https://docs.lusor.ai/app-data/crawl)
- [GitHub repository](https://github.com/lusor-ai/lusor)
