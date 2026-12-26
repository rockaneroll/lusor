# phone-cli starter kit

Zero-account, zero-dependency starter kit for driving real iPhones, Android phones, emulators, and optional Lusor Cloud Phones with `phone-cli`.

No `npm install` is required. Clone or fork this folder and run the verification script directly with Node 18 or later.

## Copy this prompt into Claude Code, Cursor, or Codex

```text
Run `node scripts/verify-no-phone.mjs` in this repo to confirm `phone-cli@0.1.0` works locally with no phone, account, or model key. Then install the agent skill with `npx -y phone-cli@0.1.0 skill install --agent <claude|codex|cursor> --scope project`, run `npx -y phone-cli@0.1.0 doctor`, and walk me through connecting my iPhone (built-in zero-Xcode iOS 27+ over USB, Wi-Fi, or Tailscale, or `--wda-url`) or Android phone (Wi-Fi `adb connect`, USB, or emulator). Once connected, read the screen with `snapshot -i --json` and use `tap <ref> --seq <seq>` with fresh snapshot reselection on `stale_ref`.
```

## 15-second zero-hardware verification

Run this command with no phone, no Lusor account, and no model API key:

```bash
node scripts/verify-no-phone.mjs
```

You can also run `npm run verify`. The script runs three checks against `npx -y phone-cli@0.1.0`:

1. `skill show` prints the built-in `phone` skill markdown.
2. `mcp` completes the JSON-RPC 2.0 `initialize` and `tools/list` handshake over stdio and asserts all 11 tools are present (`phone_devices`, `phone_doctor`, `phone_snapshot`, `phone_tap`, `phone_type`, `phone_swipe`, `phone_scroll`, `phone_press`, `phone_open`, `phone_screenshot`, `phone_cdp`).
3. `doctor --json` returns valid readiness JSON even when no phone is connected.

Prebuilt `phone-cli@0.1.0` binaries cover macOS arm64, macOS x64, and Linux x64 GNU (not Windows or Linux arm64). Set `PHONE_CLI_CMD="phone"` if you already installed `phone-cli` globally.

## Global install versus npx

Install globally when you want the short `phone` command on your `PATH`:

```bash
npm install -g phone-cli
phone devices
```

Without a global install, `phone` is not on your `PATH`. Prefix each command with `npx -y phone-cli@0.1.0`:

```bash
npx -y phone-cli@0.1.0 devices
```

## Install the agent skill

Register the built-in skill for your coding agent:

```bash
phone skill install --agent claude --scope user
phone skill install --agent codex --scope user
phone skill install --agent cursor --scope user
phone skill install --agent openclaw --scope user
phone skill install --agent hermes --scope user
phone skill install --agent pi --scope user
```

Pass `--scope project` to install inside the current repository instead of your home directory. Without a global install, replace `phone` with `npx -y phone-cli@0.1.0`.

On `phone-cli@0.1.0`, `skill install` writes `SKILL.md` only and does not copy sibling files.

## Local MCP server setup

Add `phone mcp` to any stdio MCP client for 11 local phone tools with no account:

```json
{
  "mcpServers": {
    "phone": {
      "command": "npx",
      "args": ["-y", "phone-cli@0.1.0", "mcp"]
    }
  }
}
```

Local stdio MCP (`npx -y phone-cli@0.1.0 mcp`) runs on your machine and stays separate from hosted remote MCP at `https://mcp.lusor.ai/mcp`.

## Connected-phone workflow

Connect an iPhone over USB, Wi-Fi, Tailscale, or an isolated `--wda-url` tunnel (no Xcode required on iOS 27+), or connect an Android phone over Wi-Fi (`adb connect` or Wireless Debugging), USB `adb`, or an Android Emulator.

Read interactive elements, act with a `--seq` guard, scroll, and capture a screenshot:

```bash
phone devices
phone snapshot -i
phone tap e0 --seq 1
phone scroll down --amount 0.6
phone screenshot --base64
```

Always read refs from your own `phone snapshot -i` output before tapping. After any action or screen transition, take a fresh snapshot so `seq` and `e0..eN` match the current screen.

## Safe tap with stale_ref recovery

Run the included recovery example on a connected phone:

```bash
# Read devices and snapshot without tapping
node scripts/safe-tap-with-recovery.mjs --dry-run

# Tap a specific visible control by label
node scripts/safe-tap-with-recovery.mjs --target-text "Settings"
```

When the screen changes between `snapshot -i --json` and `tap <ref> --seq <seq> --json`, `phone-cli` refuses the tap with `code: "stale_ref"` and returns a fresh screen. `scripts/safe-tap-with-recovery.mjs` reads that fresh screen, reselects the intended control by its text, description, or resource label, and retries only the refused tap instead of replaying an outdated ref.

## Optional Lusor Cloud Phone CI template

Local mode needs no account. When you want unattended or scheduled checks on hosted Lusor Cloud iPhones or Cloud Androids, pass `--cloud` with `LUSOR_API_KEY`:

```bash
LUSOR_API_KEY="lusor_..." node scripts/safe-tap-with-recovery.mjs --cloud --dry-run
```

This starter includes `.github/workflows/phone-smoke.yml`, a manual `workflow_dispatch` template. In a forked standalone repository, keep that file at `.github/workflows/phone-smoke.yml` in the repo root, add `LUSOR_API_KEY` under repository secrets, and trigger the workflow with `run_cloud_smoke` enabled.

## Contribute an App Skill

Share reusable navigation guides for real mobile apps in the main repository. New App Skills go in `skills-unverified/<app>/SKILL.md` for review and real-phone verification before promotion to `skills/`. See [CONTRIBUTING.md](https://github.com/lusor-ai/lusor/blob/main/CONTRIBUTING.md#app-skills) for format requirements, pull request steps, and review rules.

## License

MIT. See [LICENSE](LICENSE).
