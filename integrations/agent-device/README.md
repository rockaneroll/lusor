# @lusor/agent-device

Lusor provider plugin for Callstack `agent-device` (`apiVersion: 3`). Drive Lusor Cloud Android and iOS devices, and paired phones in your Lusor workspace, through `agent-device` using Lusor's public `/v1/devices` and `/v1/interact` direct API.

## Requirements

- Node.js 22.12 or later
- `agent-device` 0.22.15 or later
- A Lusor API key from [app.lusor.ai/settings/api-keys](https://app.lusor.ai/settings/api-keys)

## Install

Install the plugin into `agent-device`:

```bash
agent-device plugins add @lusor/agent-device
agent-device plugins list
```

To test a local package build before publishing:

```bash
npm pack
agent-device plugins add ./lusor-agent-device-0.1.0.tgz
```

## Quick start

Export your Lusor API key and connect `agent-device` to a Lusor Android or iOS phone:

```bash
export LUSOR_API_KEY="your-lusor-api-key"
agent-device connect lusor --platform android --session my-phone
```

To target iOS or pin a specific phone from your Lusor workspace:

```bash
agent-device connect lusor --platform ios --session my-iphone --device "$LUSOR_DEVICE_ID"
```

Once connected, run normal `agent-device` commands against that session:

```bash
agent-device open com.android.settings --session my-phone
agent-device snapshot --session my-phone
agent-device click @e1 --session my-phone
agent-device screenshot ./screen.png --session my-phone
agent-device artifacts --session my-phone
agent-device close --session my-phone
```

You can also export `AGENT_DEVICE_SESSION=my-phone` instead of repeating `--session`.

`agent-device connect lusor` verifies your key against `GET /v1/devices` without starting a phone session. The plugin starts a Lusor `/v1/interact` direct session when the first device command allocates a lease and calls `POST /v1/interact/<id>/stop` when the lease releases or shuts down.

## Configuration

### Environment variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `LUSOR_API_KEY` | Yes in direct mode | None | Lusor workspace API key sent as a Bearer token. |
| `LUSOR_API_URL` | No | `https://api.lusor.ai` | Lusor API base URL. Must use HTTPS, except loopback HTTP URLs for local tests. |
| `LUSOR_DEVICE_ID` | No | None | Optional default device ID or name when `--device` is omitted. |

### Programmatic options

When embedding the plugin directly in JavaScript or TypeScript, pass options to the default factory:

```ts
import lusor from "@lusor/agent-device";

const plugin = lusor({
  apiKey: process.env.LUSOR_API_KEY,
  apiUrl: "https://api.lusor.ai",
  deviceId: "optional-device-id",
});
```

Any credential supplied in factory options overrides the matching environment variable and is excluded from the daemon credential fingerprint.

## Supported Android and iOS actions

The plugin executes device commands over Lusor `/v1/interact` direct turns with zero model calls:

| Action | Android | iOS | Lusor direct action |
| --- | --- | --- | --- |
| Snapshot tree | Yes | Yes | `state` |
| Screenshot PNG | Yes | Yes | `screenshot` |
| Tap and focus | Yes | Yes | `tap` |
| Long press | Yes | Yes | Stationary `swipe` with `durationMs` |
| Type into focused field | Yes | Yes | `type` |
| Fill point | Yes | Yes | `tap` then `type` with `clear: true` |
| Clear point with empty fill | Yes | No | `tap` then `clear` |
| Scroll and single-finger swipe | Yes | Yes | `swipe` |
| Back navigation | Yes | Yes | `back` |
| Home screen | Yes | Yes | `home` |
| Recent apps switcher | Yes | No | `recent` |
| Keyboard enter and key press | Yes | Yes (supported iOS keys) | `key` |
| Write clipboard | Yes | Yes | `setClipboard` |
| Open app | Yes | Yes | `openApp` |
| Stop app | Yes | Yes | `stopApp` |
| Open URL or deep link | Yes | Yes | `openUrl` |
| Wait | Yes | Yes | `wait` |

## Live View and replay artifacts

On the public Lusor API (`https://api.lusor.ai`), the plugin exposes the session's Live View and replay link through `agent-device`'s cloud artifacts provider (`supportsArtifacts: true`):

```text
https://app.lusor.ai/session/<interactId>
```

The link stays available both while the session runs and after the lease closes.

## Hosted attachment mode

`@lusor/agent-device` implements `agent-device` hosted attachment support (`attachMode: "direct"`, platforms `android` and `ios`) for pre-booked cloud sessions:

- `hostedAttachment.inspect(input)` validates the attachment synchronously with no network I/O. It enforces the pinned `https://api.lusor.ai` origin, a non-empty `deviceId`, a valid scoped session token, and a future `expiresAt` timestamp, then returns a stable nonsecret assignment identity.
- `hostedAttachment.bind(host, input)` builds a runtime using only the attachment's scoped token and pre-booked device. It ignores ambient environment credentials, skips device allocation and session teardown, and fails closed as soon as `expiresAt` passes.

## License

MIT. See [LICENSE](./LICENSE).
