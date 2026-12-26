#!/usr/bin/env node
/**
 * Connected-phone smoke script demonstrating generational refs and `stale_ref` recovery.
 *
 * Flow:
 * 1. Confirm at least one phone is connected via `devices --json`.
 * 2. Read interactive controls with `snapshot -i --json` (returns `seq` and `e0..eN` refs).
 * 3. Select a target element by `--target-text <text>` or pick the first enabled control.
 * 4. Tap with `tap <ref> --seq <seq> --json`.
 * 5. If `phone-cli` returns `code: "stale_ref"`, read the fresh snapshot, reselect the
 *    originally chosen control by exact identifying fields, and retry only that tap once.
 */

import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const DEFAULT_CLI_ARGV = ["npx", "-y", "phone-cli@0.1.0"];
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Splits a PHONE_CLI_CMD override into [command, ...args].
 * @param {string | undefined} raw
 * @returns {string[]}
 */
export function resolveCliArgv(raw = process.env.PHONE_CLI_CMD) {
  if (!raw || !raw.trim()) {
    return [...DEFAULT_CLI_ARGV];
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((part) => typeof part === "string" && part.length > 0)) {
      throw new Error("PHONE_CLI_CMD JSON array must contain non-empty strings.");
    }
    return parsed;
  }
  return trimmed.split(/\s+/);
}

/**
 * Parses CLI flags for this script.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const opts = {
    targetText: null,
    device: null,
    platform: null,
    session: null,
    cloud: false,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else if (arg === "--cloud") {
      opts.cloud = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--target-text") {
      opts.targetText = requireValue(argv, ++i, "--target-text");
    } else if (arg === "--device" || arg === "-d") {
      opts.device = requireValue(argv, ++i, arg);
    } else if (arg === "--platform") {
      opts.platform = requireValue(argv, ++i, "--platform");
    } else if (arg === "--session" || arg === "--id") {
      opts.session = requireValue(argv, ++i, arg);
    } else {
      throw new Error(`Unknown argument: ${arg}. Pass --help for usage.`);
    }
  }

  return opts;
}

function requireValue(argv, index, flag) {
  const value = argv[index];
  if (value === undefined) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

export function formatUsage() {
  return [
    "Usage: node scripts/safe-tap-with-recovery.mjs [options]",
    "",
    "Options:",
    "  --target-text <text>      Match an element whose text, desc, or res contains <text>",
    "  -d, --device <id>         Target a specific device serial, UDID, or cloud device ID",
    "  --platform <ios|android>  Filter local device discovery to ios or android",
    "  --session <name>          Use an explicit phone-cli session name",
    "  --cloud                   Run against Lusor Cloud Phones (requires LUSOR_API_KEY)",
    "  --dry-run                 Read devices and snapshot without sending a tap",
    "  -h, --help                Show this help text",
  ].join("\n");
}

/**
 * Runs a phone-cli command and parses JSON output from stdout.
 * @param {string[]} cliArgv
 * @param {string[]} subArgs
 * @returns {Promise<{ code: number | null, data: any, rawStdout: string, stderr: string }>}
 */
export function runPhoneJson(cliArgv, subArgs) {
  const argv = [...cliArgv, ...subArgs, "--json"];
  const [command, ...args] = argv;
  const timeoutMs = Number(process.env.PHONE_CLI_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`Command timed out after ${timeoutMs}ms: ${argv.join(" ")}`));
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let data = null;
      try {
        data = JSON.parse(stdout);
      } catch {
        data = null;
      }
      resolve({ code, data, rawStdout: stdout, stderr });
    });
  });
}

/**
 * Returns the primary human-readable label for a snapshot element.
 * @param {Record<string, any>} el
 * @returns {string}
 */
export function elementLabel(el) {
  for (const key of ["text", "desc", "res"]) {
    if (typeof el[key] === "string" && el[key].trim().length > 0) {
      return el[key].trim();
    }
  }
  return "";
}

/**
 * Selects a target element from a snapshot `elements` array.
 * When `targetText` is given, matches case-insensitively against `text`, `desc`, or `res`.
 * Otherwise picks the first enabled element with a valid `ref`.
 * @param {Array<Record<string, any>>} elements
 * @param {string | null} targetText
 */
export function pickTargetElement(elements, targetText) {
  const candidates = elements.filter((el) => typeof el?.ref === "string" && el.disabled !== true);
  if (targetText) {
    const needle = targetText.toLowerCase();
    const match = candidates.find((el) => {
      const fields = [el.text, el.desc, el.res].filter((v) => typeof v === "string");
      return fields.some((field) => field.toLowerCase().includes(needle));
    });
    if (!match) {
      const available = candidates
        .slice(0, 8)
        .map((el) => `${el.ref}:${elementLabel(el) || el.role || "element"}`)
        .join(", ");
      throw new Error(`No enabled element matched "${targetText}". Sample elements: ${available || "(none)"}`);
    }
    return match;
  }

  if (candidates.length === 0) {
    throw new Error("Snapshot returned no enabled interactive elements.");
  }
  return candidates[0];
}

const SEMANTIC_IDENTITY_FIELDS = ["text", "desc", "res"];
const STRUCTURAL_IDENTITY_FIELDS = ["role", "class"];

function extractIdentityFields(el) {
  const identity = {};
  let hasSemanticField = false;

  for (const key of SEMANTIC_IDENTITY_FIELDS) {
    if (typeof el?.[key] === "string" && el[key].trim().length > 0) {
      identity[key] = el[key];
      hasSemanticField = true;
    }
  }

  if (!hasSemanticField) {
    return null;
  }

  for (const key of STRUCTURAL_IDENTITY_FIELDS) {
    if (typeof el?.[key] === "string" && el[key].trim().length > 0) {
      identity[key] = el[key];
    }
  }

  return identity;
}

/**
 * Reselects an element after `stale_ref` by requiring an exact, unambiguous match
 * on every non-empty identifying field recorded from the originally chosen element.
 * @param {Array<Record<string, any>>} elements
 * @param {Record<string, any>} originalTarget
 */
export function reselectExactElement(elements, originalTarget) {
  const identity = extractIdentityFields(originalTarget);
  if (!identity) {
    throw new Error(
      "stale_ref received, but the initial element had no text, desc, or res label to reselect safely.",
    );
  }

  const entries = Object.entries(identity);
  const descriptor = entries.map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(", ");
  const candidates = elements.filter((el) => typeof el?.ref === "string" && el.disabled !== true);
  const matches = candidates.filter((el) =>
    entries.every(([key, value]) => typeof el[key] === "string" && el[key] === value),
  );

  if (matches.length === 0) {
    throw new Error(`stale_ref recovery failed: control (${descriptor}) is no longer present on the fresh screen.`);
  }

  if (matches.length > 1) {
    const refs = matches.map((el) => el.ref).join(", ");
    throw new Error(
      `stale_ref recovery failed: ambiguous match (${matches.length} controls matched ${descriptor}: ${refs}).`,
    );
  }

  return matches[0];
}

function buildGlobalFlags(opts) {
  const flags = [];
  if (opts.cloud) flags.push("--cloud");
  if (opts.device) flags.push("--device", opts.device);
  if (opts.platform) flags.push("--platform", opts.platform);
  if (opts.session) flags.push("--session", opts.session);
  return flags;
}

/**
 * Executes the connected-phone snapshot, guarded tap, and `stale_ref` recovery flow.
 * @param {ReturnType<typeof parseArgs>} opts
 * @param {string[]} [cliArgv]
 */
export async function runSafeTap(opts, cliArgv = resolveCliArgv()) {
  if (opts.cloud && !process.env.LUSOR_API_KEY) {
    throw new Error("--cloud requires LUSOR_API_KEY in the environment.");
  }

  const globalFlags = buildGlobalFlags(opts);

  const devicesRes = await runPhoneJson(cliArgv, [...globalFlags, "devices"]);
  if (devicesRes.code !== 0 || !devicesRes.data?.ok) {
    throw new Error(`devices failed: ${devicesRes.data?.error || devicesRes.stderr || devicesRes.rawStdout}`);
  }
  const devices = Array.isArray(devicesRes.data.devices) ? devicesRes.data.devices : [];
  if (devices.length === 0) {
    const hint = opts.cloud
      ? "No Lusor Cloud phones found in this workspace."
      : "No local phone found. Connect an iPhone (USB, Wi-Fi, Tailscale, or WDA tunnel) or Android phone (Wi-Fi, USB, or emulator).";
    throw new Error(hint);
  }
  console.log(`Connected devices: ${devices.length} (${opts.cloud ? "cloud" : "local"})`);

  const snapRes = await runPhoneJson(cliArgv, [...globalFlags, "snapshot", "-i"]);
  if (snapRes.code !== 0 || !snapRes.data?.ok || !Array.isArray(snapRes.data.elements)) {
    throw new Error(`snapshot failed: ${snapRes.data?.error || snapRes.stderr || snapRes.rawStdout}`);
  }

  const initialSeq = snapRes.data.seq;
  const target = pickTargetElement(snapRes.data.elements, opts.targetText);
  const originalIdentity = extractIdentityFields(target);
  const targetLabel = elementLabel(target);
  console.log(
    `Snapshot seq=${initialSeq} (${snapRes.data.elements.length} interactive elements): selected ${target.ref}${targetLabel ? ` "${targetLabel}"` : ""}`,
  );

  if (opts.dryRun) {
    console.log(`Dry run: would execute tap ${target.ref} --seq ${initialSeq}`);
    return {
      dryRun: true,
      seq: initialSeq,
      ref: target.ref,
      label: targetLabel,
      recoveredFromStaleRef: false,
    };
  }

  const firstTap = await runPhoneJson(cliArgv, [
    ...globalFlags,
    "tap",
    target.ref,
    "--seq",
    String(initialSeq),
  ]);

  if (firstTap.code === 0 && firstTap.data?.ok) {
    const coords =
      typeof firstTap.data.x === "number" && typeof firstTap.data.y === "number"
        ? ` at (${firstTap.data.x}, ${firstTap.data.y})`
        : "";
    console.log(`Tapped ${target.ref}${coords} on seq=${initialSeq}`);
    return {
      dryRun: false,
      seq: initialSeq,
      ref: target.ref,
      label: firstTap.data.label ?? targetLabel,
      x: firstTap.data.x,
      y: firstTap.data.y,
      recoveredFromStaleRef: false,
    };
  }

  if (firstTap.data?.code !== "stale_ref") {
    throw new Error(
      `tap failed (${firstTap.data?.code ?? "error"}): ${firstTap.data?.error || firstTap.stderr || firstTap.rawStdout}`,
    );
  }

  console.log(`Received stale_ref on ${target.ref} (seq=${initialSeq}); reselecting from fresh snapshot.`);

  if (!originalIdentity) {
    throw new Error(
      "stale_ref received, but the initial element had no text, desc, or res label to reselect safely.",
    );
  }

  let freshScreen = firstTap.data.screen;
  if (!freshScreen || !Array.isArray(freshScreen.elements) || typeof freshScreen.seq !== "number") {
    const refreshRes = await runPhoneJson(cliArgv, [...globalFlags, "snapshot", "-i"]);
    if (refreshRes.code !== 0 || !refreshRes.data?.ok || !Array.isArray(refreshRes.data.elements)) {
      throw new Error(`fresh snapshot failed after stale_ref: ${refreshRes.data?.error || refreshRes.stderr}`);
    }
    freshScreen = refreshRes.data;
  }

  const freshTarget = reselectExactElement(freshScreen.elements, originalIdentity);
  const freshLabel = elementLabel(freshTarget);
  console.log(
    `Fresh snapshot seq=${freshScreen.seq}: reselected ${freshTarget.ref}${freshLabel ? ` "${freshLabel}"` : ""}`,
  );

  const retryTap = await runPhoneJson(cliArgv, [
    ...globalFlags,
    "tap",
    freshTarget.ref,
    "--seq",
    String(freshScreen.seq),
  ]);
  if (retryTap.code !== 0 || !retryTap.data?.ok) {
    throw new Error(
      `retry tap failed (${retryTap.data?.code ?? "error"}): ${retryTap.data?.error || retryTap.stderr || retryTap.rawStdout}`,
    );
  }

  const retryCoords =
    typeof retryTap.data.x === "number" && typeof retryTap.data.y === "number"
      ? ` at (${retryTap.data.x}, ${retryTap.data.y})`
      : "";
  console.log(`Recovered and tapped ${freshTarget.ref}${retryCoords} on seq=${freshScreen.seq}`);
  return {
    dryRun: false,
    seq: freshScreen.seq,
    ref: freshTarget.ref,
    label: retryTap.data.label ?? freshLabel,
    x: retryTap.data.x,
    y: retryTap.data.y,
    recoveredFromStaleRef: true,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      console.log(formatUsage());
      process.exit(0);
    }
    await runSafeTap(opts);
  } catch (err) {
    console.error(`FAIL: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
