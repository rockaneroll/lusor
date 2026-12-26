# Changelog

## [0.1.0] - 2026-12-26

### Added

- Add the `@lusor/agent-device` MIT plugin targeting Callstack `agent-device` `apiVersion: 3` (`provider: "lusor"`, `leaseKind: "direct-device-provider"`).
- Support `agent-device connect lusor` credential verification against `GET /v1/devices` without allocating a session.
- Drive ready Lusor Cloud and paired Android and iOS devices over `/v1/interact` direct sessions covering `state`, `screenshot`, `tap`, long press, `type`, `fill`, `swipe`, `back`, `home`, `recent`, `key`, `setClipboard`, `openApp`, `stopApp`, `openUrl`, and `wait`, with automatic session stop on lease release and shutdown.
- Expose Lusor Live View and replay URLs (`https://app.lusor.ai/session/<interactId>`) through `CloudArtifactProvider` (`supportsArtifacts: true`).
- Support `agent-device` hosted attachment mode (`attachMode: "direct"`) with zero-I/O `inspect` validation pinned to `https://api.lusor.ai` and fail-closed token expiry in `bind`.
