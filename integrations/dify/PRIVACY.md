# Privacy Policy

This Dify plugin connects your Dify workflows and agents to the Lusor API (`https://api.lusor.ai` or a custom HTTPS or loopback API base URL you configure).

## Data Sent to Lusor

When a workflow or agent runs a Lusor tool, this plugin sends the following data to the configured Lusor API endpoint over HTTPS using your `X-Api-Key` header:

- App addresses (`app://...` or web URLs), search queries, task prompts, JavaScript `phone.*` scripts, direct phone actions, optional JSON Schemas, and optional device IDs supplied as tool inputs.
- Your Lusor API key in the `X-Api-Key` request header to authenticate API requests and validate credentials against `GET /v1/devices`.

## Data Storage and Handling

- This plugin does not store credentials, request payloads, screenshots, or tool outputs on disk.
- HTTP redirects are disabled so your `X-Api-Key` header is never forwarded to another host.
- API keys are never echoed in error messages or logs produced by this plugin.
- Data processed by Lusor Cloud is governed by the [Lusor Privacy Policy](https://lusor.ai/privacy).

## Contact

For privacy questions or data requests, email support@lusor.ai.
