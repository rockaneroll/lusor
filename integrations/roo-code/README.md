# Lusor Configuration for Roo Code

Manual MCP server and mobile-agent custom mode configuration for existing compatible Roo Code installations.

Upstream `RooCodeInc/Roo-Code` is archived and removed its native Marketplace in `RooCodeInc/Roo-Code#12326`. Lusor does not maintain an active Roo Code Marketplace listing or claim active upstream Roo Code support. Configure Lusor directly through `mcp_settings.json` (or `.roo/mcp.json`) and `.roomodes`.

## Contents

| File | Purpose |
| --- | --- |
| `mcp.json` | Direct MCP server configuration using Streamable HTTP (`"type": "streamable-http"`) for `.roo/mcp.json` or global `mcp_settings.json`. |
| `roomodes.yaml` | Direct `.roomodes` custom mode definition for `lusor-mobile-agent`. |
| `marketplace-mcp.yaml` | Legacy reference MCP manifest matching the historical Roo Code schema (`https://mcp.lusor.ai/mcp`). |
| `marketplace-mode.yaml` | Legacy reference Custom Mode manifest matching `roomodes.yaml`. |

## Authentication

| Mode | Tools | Configuration |
| --- | --- | --- |
| OAuth sign-in (default) | 19 tools (screen reads, direct actions, `scrape`, `search`, `crawl`, `map`, `interact`, `agent`, phone checks) | Use `mcp.json` as written with no static `headers` and sign in through your browser. |
| Lusor API key | 26 tools (all 19 OAuth tools plus cloud phone management, catalog app installs, and `/v1` API tools) | Add an `Authorization: Bearer <your Lusor API key>` header in your global `mcp_settings.json` (never commit keys to `.roo/mcp.json`). |

## Direct import into Roo Code

1. Merge the `lusor` entry from `mcp.json` into your global `mcp_settings.json`, or copy `mcp.json` to `.roo/mcp.json` in your project root for OAuth sign-in.
2. Copy `roomodes.yaml` to `.roomodes` in your project root, or import it through **Modes**, then **Import Mode** in Roo Code.
3. Switch to **Lusor Mobile Agent** and ask: *"List my Lusor phones."*

## Interactive targeting

The `lusor-mobile-agent` mode keeps multi-turn `lusor_interact` distinct from standalone `lusor_phone_action`:

- Multi-turn `lusor_interact`: accepts `direct` actions with current-snapshot refs from `state` (`{"type": "tap", "ref": "e0", "seq": 1}` and `{"type": "fill", "ref": "e0", "seq": 1, "text": "Wi-Fi"}`), 0-based declarative selectors (`{"type": "tap", "text": "Search", "index": 0}` or `{"type": "fill", "selector": {"text": "Search", "index": 0}, "text": "Wi-Fi"}`), visual grounding in `code` turns (`await phone.tap({ describe: "the search icon" })`), or raw coordinates (`{"type": "tap", "x": 540, "y": 240}`). On `stale_ref`, reselect only the refused action against the fresh screen instead of replaying completed steps.
- Standalone `lusor_phone_action`: runs a single direct turn using `action`, 0-based selectors (`text`, `desc`, or `res` with optional `index`) or coordinates (`x`, `y`), and `value` for `fill` (for example `{"phone_id": "<phone_id>", "action": "fill", "text": "Search", "index": 0, "value": "Wi-Fi"}`). It does not accept cross-turn snapshot refs (`ref` or `seq`).

## Local schema validation

```bash
python3 -m unittest discover -s tests -v
```

## License

MIT. See [LICENSE](LICENSE).
