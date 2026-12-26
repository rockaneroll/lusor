# Lusor Plugin for Dify

Control real iPhone and Android apps and extract mobile app data inside Dify workflows, chatflows, and agents.

## Tools

| Tool | Endpoint | Description |
| --- | --- | --- |
| `scrape` | `POST /v1/scrape`, `GET /v1/scrape/{id}` | Read one app screen (`app://settings/general/about`) or web URL as Markdown, structured JSON, screenshot, or video data. |
| `search` | `POST /v1/search`, `GET /v1/search/{id}` | Search videos inside TikTok, Instagram, or YouTube and extract captions, transcripts, or answers. |
| `crawl` | `POST /v1/crawl`, `GET /v1/crawl/{id}` | Walk multiple pages inside a mobile app from a starting `app://` address. |
| `map` | `POST /v1/map` | List known `app://` screen addresses from the Lusor app index without touching a phone. |
| `interact` | `POST /v1/interact`, `POST /v1/interact/{id}`, `GET /v1/interact/{id}`, `POST /v1/interact/{id}/stop` | Run multi-turn interactions with natural-language `prompt`, JavaScript `phone.*` `code`, or 0-based `direct` actions (`ref` + `seq`, 0-based `text`/`desc`/`res` selectors, or `x`/`y` coordinates). |
| `agent` | `POST /v1/agent`, `GET /v1/agent/{id}` | Run an autonomous mobile agent task with optional JSON Schema output. |

## Setup

1. Create an API key in the [Lusor dashboard](https://app.lusor.ai) under **API keys**.
2. Connect a phone in the Lusor dashboard under **Phones**: a paired own iPhone or Android phone, or a Lusor Cloud Phone.
3. Install the Lusor plugin in Dify and enter your API key in the provider credentials. Credential validation checks `GET /v1/devices` with the `X-Api-Key` header.

## Interactive targeting

The `interact` tool uses 0-based addressing across every targeting mode:

- Snapshot refs from a `state` action: `{"type": "tap", "ref": "e0", "seq": 1}` or `{"type": "fill", "ref": "e0", "seq": 1, "text": "Wi-Fi"}`.
- 0-based declarative selectors: `{"type": "tap", "text": "Search", "index": 0}` or `{"type": "fill", "selector": {"desc": "Search", "index": 0}, "text": "Wi-Fi"}`.
- Visual grounding in `code` turns: `await phone.tap({ describe: "the search icon" })`.
- Raw coordinates: `{"type": "tap", "x": 540, "y": 240}`.

Legacy 1-based bare `index` targeting is rejected before sending a request.

## Security

- Requests default to `https://api.lusor.ai` using the `X-Api-Key` header.
- Custom base URLs must use `https://`, or `http://` on loopback hosts (`localhost`, `127.0.0.1`, `::1`) for local development.
- HTTP redirects are disabled so API keys are never forwarded across origins.
- API keys are redacted from errors and omitted from object representations.

## Local testing

```bash
python3 -m pip install -r requirements.txt pytest pyyaml
pytest
```

## Source

Source code lives at [https://github.com/lusor-ai/lusor/tree/main/integrations/dify](https://github.com/lusor-ai/lusor/tree/main/integrations/dify).

## License

MIT. See [LICENSE](LICENSE).
