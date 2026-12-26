# Lusor Custom Components for Langflow

Native Langflow `Component` subclasses (`lusor-langflow`) for controlling real iPhone and Android apps and extracting mobile app data through the Lusor REST API (`https://api.lusor.ai/v1`).

## Components

Every component enables `tool_mode=True` for Langflow agents and requires an explicit API key through `SecretStrInput` (entered directly or selected from a Langflow `LUSOR_API_KEY` Global Variable):

| Component | Endpoint | Description |
| --- | --- | --- |
| `LusorScrapeComponent` | `POST /v1/scrape`, `GET /v1/scrape/{id}` | Open an `app://` screen or HTTPS URL on a real phone and return Markdown, JSON, screenshots, or video data, or recover an existing task with `operation="status"` and `task_id`. |
| `LusorSearchComponent` | `POST /v1/search`, `GET /v1/search/{id}` | Search TikTok, Instagram, or YouTube inside the real mobile app and extract captions, transcripts, and metadata, or recover an existing task with `operation="status"` and `task_id`. |
| `LusorInteractComponent` | `POST /v1/interact`, `POST /v1/interact/{id}`, `GET /v1/interact/{id}`, `POST /v1/interact/{id}/stop` | Run multi-turn interactions with `prompt`, JavaScript `phone.*` `code`, or 0-based `direct` actions. |
| `LusorAgentComponent` | `POST /v1/agent`, `GET /v1/agent/{id}`, `POST /v1/sessions/{id}/stop` | Run an autonomous mobile agent task with optional JSON Schema output, check status, or stop a session. |
| `LusorMapComponent` | `POST /v1/map` | List known `app://` screen addresses from the Lusor app index synchronously without touching a phone. |
| `LusorCrawlComponent` | `POST /v1/crawl`, `GET /v1/crawl/{id}` | Walk multiple screens inside a mobile app from a starting `app://` address. |

## Install

```bash
pip install -e .
```

When the `langflow` runtime is installed, components inherit directly from `langflow.custom.Component` and use `langflow.io` inputs and `langflow.schema.Data`. When running offline unit tests without `langflow` installed, a drop-in compatibility layer keeps the exact same interface runnable.

## Interactive targeting

`LusorInteractComponent` enforces 0-based InteractEngine addressing:

- Generational snapshot refs from `state`: `{"type": "tap", "ref": "e0", "seq": 1}` and `{"type": "fill", "ref": "e0", "seq": 1, "text": "Wi-Fi"}`.
- 0-based declarative selectors: `{"type": "tap", "text": "Search", "index": 0}` and `{"type": "fill", "selector": {"desc": "Search", "index": 0}, "text": "Wi-Fi"}`.
- Raw coordinates: `{"type": "tap", "x": 200, "y": 400}`.

Legacy 1-based bare `index` targeting is rejected locally before any network request is sent.

## Task recovery and polling deadlines

- `LusorScrapeComponent` and `LusorSearchComponent` support `operation="status"` with `task_id` (`GET /v1/scrape/{task_id}` and `GET /v1/search/{task_id}`) for single status reads (`wait=False`) or polling to completion (`wait=True`) without re-submitting work.
- `LusorRestClient` enforces the monotonic polling deadline across request execution and every streaming response-body read chunk while preserving `request_timeout` for non-poll requests.

## Security

- Components connect to `https://api.lusor.ai` by default or the `LUSOR_API_BASE_URL` server environment variable. Components do not expose a user-editable `base_url` input.
- `LusorRestClient` requires an explicit non-empty `api_key` and never reads `LUSOR_API_KEY` directly from process environment variables. Custom base URLs must use `https://`, or `http://` strictly on loopback hosts (`localhost`, `127.0.0.1`, `::1`, `[::1]`).
- Embedded credentials (`@`), query strings (`?`), fragments (`#`), and empty trailing `?` or `#` delimiters are rejected.
- HTTP redirects are disabled (`follow_redirects=False`) and 3xx responses fail immediately so `X-Api-Key` is never forwarded across origins.
- API keys are redacted from errors and omitted from `repr()`, `str()`, and pickling.

## Tests

```bash
pytest
```

## License

MIT. See [LICENSE](LICENSE).
