# @activepieces/piece-lusor

Activepieces community piece for [Lusor](https://lusor.ai). Control real iPhone and Android apps and extract mobile app data inside Activepieces workflows.

## Actions

| Action | Endpoint | Description |
| --- | --- | --- |
| `list_phones` | `GET /v1/devices` | List all phones in the workspace, including paired own phones and Lusor Cloud Phones. |
| `scrape` | `POST /v1/scrape`, `GET /v1/scrape/{id}` | Open an `app://` screen or HTTPS URL and extract Markdown, JSON, screenshots, or video data. |
| `search` | `POST /v1/search`, `GET /v1/search/{id}` | Search TikTok, Instagram, or YouTube inside the real mobile app and collect captions, transcripts, and metadata. |
| `crawl` | `POST /v1/crawl`, `GET /v1/crawl/{id}` | Walk multiple screens inside a mobile app from a starting `app://` address. |
| `map` | `POST /v1/map` | List known `app://` screen addresses from the Lusor app index without touching a phone. |
| `interact` | `POST /v1/interact`, `POST /v1/interact/{id}`, `GET /v1/interact/{id}`, `POST /v1/interact/{id}/stop` | Run multi-turn interactions with `prompt`, JavaScript `phone.*` `code`, or 0-based `direct` actions. |
| `agent` | `POST /v1/agent`, `GET /v1/agent/{id}`, `POST /v1/sessions/{id}/stop` | Run an autonomous task on a phone with optional JSON Schema output, check status, or stop a running session. |

## Authentication

Configure the **API Key** connection with a Lusor workspace API key from **Settings > API Keys** in the Lusor dashboard. The piece sends the key in the `X-Api-Key` header and validates connections against `GET /v1/me`.

## Interactive targeting

Direct interact actions enforce 0-based addressing:

- Generational snapshot refs from a `state` action: `{"type": "tap", "ref": "e0", "seq": 1}` and `{"type": "fill", "ref": "e0", "seq": 1, "text": "Wi-Fi"}`.
- 0-based declarative selectors: `{"type": "tap", "text": "Search", "index": 0}` and `{"type": "fill", "selector": {"desc": "Search", "index": 0}, "text": "Wi-Fi"}`.
- Coordinates: `{"type": "tap", "x": 200, "y": 400}`.

Legacy 1-based bare `index` targeting is rejected locally before any network request is sent.

## Security

- Requests default to `https://api.lusor.ai`. Custom base URLs must use `https://`, or `http://` strictly on loopback hosts (`localhost`, `127.0.0.1`, `::1`, `[::1]`).
- Embedded credentials (`@`), query strings (`?`), fragments (`#`), and empty trailing `?` or `#` delimiters are rejected.
- HTTP redirects are disabled (`redirect: "manual"`) so `X-Api-Key` is never forwarded across origins.
- API keys are redacted from errors and omitted from string and JSON serialization.

## Local checks

```bash
tsc --noEmit
bun test test/client.test.ts
```

## License

MIT. See [LICENSE](LICENSE).
