# Microsoft Agent Framework (AutoGen) + Lusor

Connects a Microsoft Agent Framework / AutoGen `AssistantAgent` to Lusor via `McpWorkbench` with `StreamableHttpServerParams` (`https://mcp.lusor.ai/mcp`) alongside `FunctionTool` wrappers calling `https://api.lusor.ai/v1/*`.

## Prerequisites

- Python 3.10 or later
- A Lusor API key from [app.lusor.ai](https://app.lusor.ai) under **API keys**
- A connected phone under **Phones**: your own paired iPhone or Android phone, or a Lusor Cloud Phone
- An OpenAI API key (`OPENAI_API_KEY`)

## Install and run

```bash
pip install -e .
OPENAI_API_KEY="sk-..." LUSOR_API_KEY="lusor_..." python main.py
```

Pass a custom task as the first argument, or set `LUSOR_DEVICE_ID` to target a specific phone:

```bash
OPENAI_API_KEY="sk-..." LUSOR_API_KEY="lusor_..." python main.py "Read app://settings/general/about and report the device model."
```

## Included tools

| Tool | Endpoint | Description |
| --- | --- | --- |
| `lusor_list_devices` | `GET /v1/devices` | List connected phones in the workspace. |
| `lusor_scrape` | `POST /v1/scrape`, `GET /v1/scrape/{id}` | Read one `app://` screen or web URL as Markdown, JSON, or screenshot. |
| `lusor_search` | `POST /v1/search`, `GET /v1/search/{id}` | Search TikTok, Instagram, or YouTube videos on a phone. |
| `lusor_crawl` | `POST /v1/crawl`, `GET /v1/crawl/{id}` | Walk multiple pages inside a mobile app from an `app://` address. |
| `lusor_map` | `POST /v1/map` | List known `app://` screen addresses from the Lusor app index. |
| `lusor_agent` | `POST /v1/agent`, `GET /v1/agent/{id}` | Run an autonomous natural-language task on a phone. |
| `lusor_interact` | `POST /v1/interact`, `POST /v1/interact/{id}`, `GET /v1/interact/{id}`, `POST /v1/interact/{id}/stop` | Run multi-turn interactions with `prompt`, JavaScript `phone.*` `code`, or 0-based `direct` actions. |

## Security

- Base URL defaults to `https://api.lusor.ai`. Custom URLs must use `https://`, or `http://` on loopback hosts (`localhost`, `127.0.0.1`, `::1`), with no credentials, query strings, or fragments.
- Redirects are disabled (`follow_redirects=False`) so `X-Api-Key` is never forwarded across origins.
- API keys are redacted from errors and omitted from `repr()` and `str()`.
- Direct interact actions enforce 0-based targeting (`ref` + `seq`, 0-based `text`/`desc`/`res` selectors, or `x`/`y` coordinates) and reject legacy 1-based bare `index` taps before making any HTTP call.

## Tests

```bash
pip install -e ".[dev]"
pytest
```

## License

MIT. See [../LICENSE](../LICENSE).
