import { spawn } from "node:child_process";
import { accessSync, constants as fsConstants, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  API_KEYS_URL,
  PHONES_URL,
  PRODUCTION_API,
  listCloudDevices,
  resolveEnvOrPersistentCredentials,
  sanitizedChildEnv,
} from "./lusor.mjs";

export const DEFAULT_WDA_URL = "http://127.0.0.1:8100";

const ADB_STATES = {
  device: "Ready",
  unauthorized: "Allow debugging on the phone",
  offline: "Offline",
  authorizing: "Authorizing",
  "no permissions": "Allow USB access on this computer",
};

const LINK_LABELS = {
  usb: "USB",
  wifi: "Wi-Fi",
  emulator: "Emulator",
  tunnel: "Tunnel",
  simulator: "Simulator",
  cloud: "Lusor Cloud Phone",
  paired: "Paired phone",
};

const PLATFORMS = { android: "Android", ios: "iPhone" };

function isExecutable(path) {
  if (!path) return false;
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function findAdb() {
  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = join(dir, "adb");
    if (isExecutable(candidate)) return candidate;
  }
  const sdkRoots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(homedir(), "Library/Android/sdk"),
    join(homedir(), "Android/Sdk"),
  ].filter(Boolean);
  for (const root of sdkRoots) {
    const candidate = join(root, "platform-tools", "adb");
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

export function androidLink(serial) {
  if (/^emulator-\d+$/.test(serial)) return "emulator";
  if (/:\d+$/.test(serial) || serial.includes("._adb-tls-")) return "wifi";
  return "usb";
}

export function parseAndroidDevices(stdout, adb) {
  return stdout.split("\n").flatMap((line) => {
    const [serial, word, ...rest] = line.trim().split(/\s+/);
    // adb writes "no permissions" as a two-word state, followed by a parenthesised hint.
    const state = word === "no" && rest[0] === "permissions" ? "no permissions" : word;
    if (!serial || !state || serial === "List" || serial.startsWith("*") || !/^[\w.:@%-]+$/.test(serial)) {
      return [];
    }
    const model = rest.find((part) => part.startsWith("model:"))?.slice(6).replaceAll("_", " ");
    return [{
      key: `adb:${serial}`,
      route: "adb",
      platform: "android",
      link: androidLink(serial),
      name: model || serial,
      detail: serial,
      ready: state === "device",
      state: ADB_STATES[state] ?? state,
      serial,
      adb,
    }];
  });
}

export function normalizeWdaUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

export function isValidWdaUdid(raw) {
  return typeof raw === "string" && raw.length > 0 && !/[\x00-\x20\x7f?#]/.test(raw);
}

export function parseWdaStatus(url, status) {
  const value = status?.value;
  const ios = value?.ios && typeof value.ios === "object" ? value.ios : null;
  if (!value || value.ready !== true || !ios) return null;
  const parsed = new URL(url);
  const host = parsed.hostname;
  const loopback = host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  const version = typeof value.os?.version === "string" ? value.os.version : null;
  const rawUdid = typeof value.udid === "string" && value.udid.trim()
    ? value.udid.trim()
    : typeof ios.udid === "string" && ios.udid.trim()
      ? ios.udid.trim()
      : null;
  const udid = isValidWdaUdid(rawUdid) ? rawUdid : null;
  const isSim = Boolean(ios.simulatorVersion);
  const link = isSim ? "simulator" : loopback ? "usb" : "tunnel";
  return {
    key: `wda:${url}`,
    route: "wda",
    platform: "ios",
    link,
    name: version ? `iPhone (iOS ${version})` : "iPhone",
    detail: url.replace(/^https?:\/\//, ""),
    ready: true,
    state: "Ready",
    url,
    ...(udid ? { udid } : {}),
  };
}

export function formatPhoneLabel(phone) {
  return `${PLATFORMS[phone.platform] ?? phone.platform} · ${LINK_LABELS[phone.link] ?? phone.link}`;
}

const ADB_DISCOVER_TIMEOUT_MS = 5_000;
const ADB_EXIT_DRAIN_MS = 50;
const ADB_KILL_GRACE_MS = 500;
const MAX_ADB_STDOUT_BYTES = 1024 * 1024;

export function discoverAndroid(adbPath = findAdb()) {
  if (!adbPath) return Promise.resolve({ adb: null, phones: [] });
  return new Promise((resolve) => {
    let settled = false;
    let exited = false;
    let exitCode = null;
    let exitSignal = null;
    let stdoutEnded = false;
    let overflowed = false;
    let totalBytes = 0;
    const chunks = [];
    let drainTimer = null;

    let child;
    try {
      child = spawn(adbPath, ["devices", "-l"], {
        stdio: ["ignore", "pipe", "ignore"],
        env: sanitizedChildEnv(),
      });
    } catch {
      resolve({ adb: adbPath, phones: [] });
      return;
    }

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (drainTimer) {
        clearTimeout(drainTimer);
        drainTimer = null;
      }
      if (child.stdout) {
        child.stdout.removeAllListeners("data");
        child.stdout.removeAllListeners("end");
        child.stdout.removeAllListeners("close");
        child.stdout.destroy();
      }
      child.unref();
    };

    const finish = (phones) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ adb: adbPath, phones });
    };

    const finishFromStdout = () => {
      if (overflowed || exitCode !== 0 || exitSignal !== null) {
        finish([]);
        return;
      }
      const stdout = Buffer.concat(chunks).toString("utf8");
      finish(parseAndroidDevices(stdout, adbPath));
    };

    const timeoutTimer = setTimeout(() => {
      if (settled) return;
      if (!exited) {
        try {
          child.kill("SIGTERM");
        } catch {}
        const killTimer = setTimeout(() => {
          if (exited) return;
          try {
            child.kill("SIGKILL");
          } catch {}
        }, ADB_KILL_GRACE_MS);
        killTimer.unref?.();
        child.once("exit", () => clearTimeout(killTimer));
      }
      finish([]);
    }, ADB_DISCOVER_TIMEOUT_MS);

    child.stdout?.on("error", () => {});
    child.stdout?.on("data", (chunk) => {
      if (settled || overflowed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_ADB_STDOUT_BYTES) {
        overflowed = true;
        chunks.length = 0;
        finish([]);
        return;
      }
      chunks.push(buf);
    });

    const onStdoutDone = () => {
      stdoutEnded = true;
      if (exited && !settled) finishFromStdout();
    };
    child.stdout?.once("end", onStdoutDone);
    child.stdout?.once("close", onStdoutDone);

    child.once("error", () => {
      finish([]);
    });

    child.once("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      if (settled) return;
      if (code !== 0 || signal !== null) {
        finish([]);
        return;
      }
      if (stdoutEnded) {
        finishFromStdout();
        return;
      }
      drainTimer = setTimeout(finishFromStdout, ADB_EXIT_DRAIN_MS);
    });
  });
}

export async function probeWda(rawUrl) {
  const url = normalizeWdaUrl(rawUrl);
  if (!url) return null;
  try {
    const response = await fetch(`${url}/status`, {
      redirect: "error",
      signal: AbortSignal.timeout(2_000),
    });
    if (!response.ok) return null;
    const json = await response.json();
    return parseWdaStatus(url, json);
  } catch {
    return null;
  }
}

export async function discoverWda(extraUrls = []) {
  const candidates = [];
  for (const raw of [process.env.LUSOR_WDA_URL, DEFAULT_WDA_URL, ...extraUrls]) {
    const normalized = normalizeWdaUrl(raw);
    if (normalized && !candidates.includes(normalized)) candidates.push(normalized);
  }
  const found = await Promise.all(candidates.map(probeWda));
  return { checked: candidates, phones: found.filter(Boolean) };
}

export async function discoverAll({ includeCloud = true, wdaUrls = [], apiKey, apiUrl, adbPath } = {}) {
  const [android, wda, cloud] = await Promise.all([
    discoverAndroid(adbPath),
    discoverWda(wdaUrls),
    includeCloud
      ? listCloudDevices({ apiKey, apiUrl })
      : Promise.resolve({ status: "skipped", devices: [], error: null }),
  ]);
  const phones = [...android.phones, ...wda.phones, ...cloud.devices];
  return {
    phones,
    adb: android.adb,
    wdaChecked: wda.checked,
    cloud: { status: cloud.status, error: cloud.error },
    urls: { phones: PHONES_URL, apiKeys: API_KEYS_URL },
  };
}

export function matchPhone(phones, selector) {
  if (!selector) {
    return phones.find((p) => p.route !== "cloud" && p.ready)
      ?? phones.find((p) => p.ready)
      ?? phones[0]
      ?? null;
  }
  const exact = phones.find((p) =>
    p.key === selector || p.serial === selector || p.udid === selector || p.id === selector || p.url === selector);
  if (exact) return exact;
  const lower = selector.toLowerCase();
  const matches = phones.filter((p) =>
    p.name.toLowerCase().includes(lower) || p.detail.toLowerCase().includes(lower));
  return matches.length === 1 ? matches[0] : null;
}

const MAX_CREDENTIALS_STDIN_BYTES = 64 * 1024;

export function parseDiscoveryCredentialsStdin(raw) {
  if (typeof raw !== "string") {
    throw new Error("invalid credentials payload on stdin");
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_CREDENTIALS_STDIN_BYTES) {
    throw new Error("credentials payload on stdin exceeds size limit");
  }
  if (raw.includes("\0")) {
    const parts = raw.split("\0");
    if (parts.length !== 2) {
      throw new Error("invalid NUL-delimited credentials payload on stdin");
    }
    const [rawKey, rawUrl] = parts;
    const apiKey = rawKey.trim();
    const apiUrl = rawUrl.trim();
    if (/[\r\n]/.test(apiKey) || /[\r\n]/.test(apiUrl)) {
      throw new Error("credentials payload on stdin contains invalid control characters");
    }
    return {
      apiKey: apiKey || null,
      apiUrl: apiUrl || PRODUCTION_API,
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { apiKey: null, apiUrl: PRODUCTION_API };
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("invalid credentials JSON on stdin");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("credentials JSON on stdin must be an object");
  }
  const checkField = (val, name) => {
    if (val === undefined || val === null) return null;
    if (typeof val !== "string" || /[\r\n\0]/.test(val)) {
      throw new Error(`invalid ${name} in credentials stdin`);
    }
    return val.trim() || null;
  };
  return {
    apiKey: checkField(parsed.apiKey, "apiKey"),
    apiUrl: checkField(parsed.apiUrl, "apiUrl") ?? PRODUCTION_API,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const wdaUrls = [];
  let includeCloud = true;
  let credentialsStdin = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--wda-url" && args[i + 1]) {
      wdaUrls.push(args[++i]);
    } else if (args[i].startsWith("--wda-url=")) {
      wdaUrls.push(args[i].slice(10));
    } else if (args[i] === "--local-only") {
      includeCloud = false;
    } else if (args[i] === "--credentials-stdin") {
      credentialsStdin = true;
    }
  }
  let creds;
  if (!includeCloud) {
    creds = { apiKey: null, apiUrl: PRODUCTION_API };
  } else if (credentialsStdin) {
    delete process.env.LUSOR_API_KEY;
    delete process.env.LUSOR_API_URL;
    delete process.env.REXPHONE_ENV_FILE;
    creds = parseDiscoveryCredentialsStdin(readFileSync(0, "utf8"));
  } else {
    creds = resolveEnvOrPersistentCredentials();
  }
  const result = await discoverAll({
    includeCloud,
    wdaUrls,
    apiKey: creds.apiKey,
    apiUrl: creds.apiUrl,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
