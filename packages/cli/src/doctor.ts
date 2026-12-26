import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { findEnvKeys, getEnvApiKey } from "@earendil-works/pi-ai/compat";
import { parse as parseToml } from "smol-toml";
import { version as pkgVersion } from "../package.json";
import { adbRecoveryStep, parseAdbDevices, type AdbDevice } from "../../local/src/adb-devices.js";
import {
  CLIENT_METADATA,
  DEFAULT_MCP_URL,
  LUSOR_API_KEY_ENV,
  inspectClientConfigs,
  isExecutableOnPath,
  isPlainObject,
  isSecureOrLoopbackHttpUrl,
  parseHttpUrl,
  resolveMcpUrl,
  type InspectedClientConfig,
  type MalformedClientConfig,
} from "./mcp-clients.js";

export const DOCTOR_USAGE = `lusor doctor: check local device tools, model keys, Lusor Cloud auth, and MCP client setup.

Usage:
  lusor doctor [--wda-url <url>] [--model <provider/model>] [--cloud]

Options:
  --wda-url <url>           Probe a specific iPhone WebDriverAgent URL instead of LUSOR_WDA_URL or http://127.0.0.1:8100
  --model <provider/model>  Check API key readiness for this model instead of the default (deepseek/deepseek-flash)
  --cloud                   Require Lusor Cloud API readiness (LUSOR_API_KEY) for exit code 0
  -h, --help                Show this help text

Exit codes:
  0  Ready (for --cloud: cloud_api is ok; otherwise: local, cloud, or MCP is ready)
  1  Not ready or check failed
  2  Invalid arguments
`;

export type DoctorStatus = "ok" | "warn" | "fail";

export type DoctorCheckId =
  | "runtime"
  | "adb"
  | "ios_wda"
  | "ffmpeg"
  | "model_key"
  | "cloud_api"
  | "mcp_auth";

export interface DoctorCheck {
  readonly id: DoctorCheckId;
  readonly label: string;
  readonly status: DoctorStatus;
  readonly detail: string;
  readonly fix?: string;
  readonly meta?: Record<string, unknown>;
}

export interface DoctorReady {
  readonly local: boolean;
  readonly cloud: boolean;
  readonly mcp: boolean;
  readonly mcpConfigured: boolean;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly version: string;
  readonly platform: NodeJS.Platform;
  readonly ready: DoctorReady;
  readonly summary: string;
  readonly checks: readonly DoctorCheck[];
}

export interface ExecResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number | null;
  readonly notFound?: boolean;
}

export type ExecFn = (file: string, args: readonly string[], timeoutMs: number) => Promise<ExecResult>;

export interface DoctorOptions {
  readonly wdaUrl?: string;
  readonly model?: string;
  readonly cloud?: boolean;
  readonly homeDir?: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly nodeVersion?: string;
  readonly bunVersion?: string;
  readonly configPath?: string;
  readonly fetchImpl?: typeof fetch;
  readonly execImpl?: ExecFn;
  readonly whichImpl?: (binary: string) => string | undefined;
  readonly cliVersion?: string;
}

export class DoctorRefusal extends Error {
  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`);
  }
}

const DEFAULT_WDA_URL = "http://127.0.0.1:8100";
const DEFAULT_CLOUD_API_ORIGIN = "https://api.lusor.ai";
const DEFAULT_MODEL = "deepseek/deepseek-flash";
const REQUIRED_NODE_MIN: readonly [number, number, number] = [22, 19, 0];
const WDA_PROBE_MS = 1_500;
const ADB_TIMEOUT_MS = 3_000;
const FFMPEG_TIMEOUT_MS = 2_000;
const NETWORK_TIMEOUT_MS = 5_000;

const KNOWN_PROVIDER_ENV_VARS = [
  "DEEPSEEK_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
] as const;

const PROVIDER_ENV_HINTS: Readonly<Record<string, readonly string[]>> = {
  deepseek: ["DEEPSEEK_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  anthropic: ["ANTHROPIC_API_KEY", "ANTHROPIC_OAUTH_TOKEN"],
  google: ["GEMINI_API_KEY"],
  gemini: ["GEMINI_API_KEY"],
  groq: ["GROQ_API_KEY"],
  xai: ["XAI_API_KEY"],
  mistral: ["MISTRAL_API_KEY"],
  fireworks: ["FIREWORKS_API_KEY"],
  cerebras: ["CEREBRAS_API_KEY"],
  azure: ["AZURE_OPENAI_API_KEY"],
};

const DOCTOR_FLAGS = {
  "wda-url": { type: "string" },
  model: { type: "string" },
  cloud: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

function defaultExec(file: string, args: readonly string[], timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(file, [...args], { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ ok: true, stdout, stderr, code: 0 });
        return;
      }
      const errCode = "code" in error ? error.code : undefined;
      const notFound = errCode === "ENOENT";
      const exitCode = typeof errCode === "number" ? errCode : null;
      resolve({
        ok: false,
        stdout,
        stderr: stderr || error.message,
        code: exitCode,
        notFound,
      });
    });
  });
}

function parseSemver(raw: string): readonly [number, number, number] | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function semverGte(actual: readonly [number, number, number], minimum: readonly [number, number, number]): boolean {
  if (actual[0] !== minimum[0]) return actual[0] > minimum[0];
  if (actual[1] !== minimum[1]) return actual[1] > minimum[1];
  return actual[2] >= minimum[2];
}

function checkRuntime(platform: NodeJS.Platform, nodeVersion: string, bunVersion?: string): DoctorCheck {
  if (bunVersion) {
    return {
      id: "runtime",
      label: "Runtime",
      status: "ok",
      detail: `Bun ${bunVersion} on ${platform}`,
      meta: { runtime: "bun", version: bunVersion, platform, requiredNode: ">=22.19.0" },
    };
  }
  const parsed = parseSemver(nodeVersion);
  if (parsed && semverGte(parsed, REQUIRED_NODE_MIN)) {
    return {
      id: "runtime",
      label: "Runtime",
      status: "ok",
      detail: `Node v${nodeVersion.replace(/^v/, "")} on ${platform}`,
      meta: { runtime: "node", version: nodeVersion.replace(/^v/, ""), platform, requiredNode: ">=22.19.0" },
    };
  }
  return {
    id: "runtime",
    label: "Runtime",
    status: "fail",
    detail: `Node v${nodeVersion.replace(/^v/, "")} is older than required >=22.19.0`,
    fix: "Upgrade to Node >=22.19.0 or run with bunx --bun lusor-ai.",
    meta: { runtime: "node", version: nodeVersion.replace(/^v/, ""), platform, requiredNode: ">=22.19.0" },
  };
}

function classifyAdbConnection(serial: string): "emulator" | "wifi" | "usb" {
  if (serial.startsWith("emulator-")) return "emulator";
  if (/:\d+$/.test(serial) || serial.includes("_adb-tls-connect._tcp")) return "wifi";
  return "usb";
}

function adbRecoverySteps(devices: readonly AdbDevice[]): string[] {
  return [...new Set(devices.map((device) => adbRecoveryStep(device.state)))];
}

async function checkAdb(execImpl: ExecFn): Promise<DoctorCheck> {
  const result = await execImpl("adb", ["devices", "-l"], ADB_TIMEOUT_MS);
  if (result.notFound) {
    return {
      id: "adb",
      label: "Android (adb)",
      status: "warn",
      detail: "adb not found on PATH",
      fix: "Install Android Platform Tools (adb) to control Android phones over Wi-Fi (adb connect or Wireless Debugging), USB, or Android Emulators.",
      meta: { available: false, authorizedCount: 0, totalCount: 0, devices: [] },
    };
  }
  if (!result.ok) {
    const firstLine = (result.stderr || result.stdout || "unknown error").trim().split(/\r?\n/)[0] ?? "unknown error";
    return {
      id: "adb",
      label: "Android (adb)",
      status: "warn",
      detail: `adb devices -l failed: ${firstLine}`,
      fix: "Start the adb server (adb start-server) and reconnect your Android phone over Wi-Fi, USB, or an Android Emulator.",
      meta: { available: true, authorizedCount: 0, totalCount: 0, devices: [] },
    };
  }

  const devices = parseAdbDevices(result.stdout).map(({ serial, state, model }) => ({
    serial,
    state,
    connection: classifyAdbConnection(serial),
    ...(model ? { model } : {}),
  }));
  const authorized = devices.filter((device) => device.state === "device");
  const other = devices.filter((device) => device.state !== "device");
  const meta = {
    available: true,
    authorizedCount: authorized.length,
    totalCount: devices.length,
    devices,
  };

  if (authorized.length > 0) {
    const summaryList = authorized
      .map((device) => (device.model ? `${device.serial} (${device.model}, ${device.connection})` : `${device.serial} (${device.connection})`))
      .join(", ");
    const extra = other.length > 0 ? `; ${other.length} other (${other.map((d) => `${d.serial}: ${d.state}`).join(", ")})` : "";
    return {
      id: "adb",
      label: "Android (adb)",
      status: "ok",
      detail: `${authorized.length} authorized Android device${authorized.length === 1 ? "" : "s"}: ${summaryList}${extra}`,
      meta,
    };
  }

  if (other.length > 0) {
    const details = other.map((d) => `${d.serial} (${d.state})`).join(", ");
    return {
      id: "adb",
      label: "Android (adb)",
      status: "warn",
      detail: `${other.length} Android device${other.length === 1 ? "" : "s"} found, none authorized: ${details}`,
      fix: `${adbRecoverySteps(other).join(". ")}, then re-run lusor doctor.`,
      meta,
    };
  }

  return {
    id: "adb",
    label: "Android (adb)",
    status: "warn",
    detail: "adb installed, no Android devices connected",
    fix: "Connect an Android phone over Wi-Fi (adb connect / Wireless Debugging) or USB, or launch an Android Emulator.",
    meta,
  };
}

function normalizeUrlBase(url: URL): string {
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function checkIosWda(
  options: DoctorOptions,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
  whichImpl: (binary: string) => string | undefined,
): Promise<DoctorCheck> {
  const iproxyPath = whichImpl("iproxy");
  const explicitFlag = options.wdaUrl?.trim();
  const envRaw = env.LUSOR_WDA_URL?.trim();
  let targetUrl = DEFAULT_WDA_URL;

  if (explicitFlag) {
    const parsed = parseHttpUrl(explicitFlag);
    if (!parsed) {
      throw new DoctorRefusal("bad_request", "--wda-url must be an http:// or https:// address with no user name, password, query or fragment");
    }
    targetUrl = normalizeUrlBase(parsed);
  } else if (envRaw) {
    const parsed = parseHttpUrl(envRaw);
    if (!parsed) {
      return {
        id: "ios_wda",
        label: "iPhone (WebDriverAgent)",
        status: "fail",
        detail: "LUSOR_WDA_URL is not a valid http:// or https:// address",
        fix: "Set LUSOR_WDA_URL to an http:// or https:// runner URL with no credentials, query, or fragment (for example http://127.0.0.1:8100).",
        meta: { url: DEFAULT_WDA_URL, explicit: true, reachable: false, iproxyAvailable: Boolean(iproxyPath) },
      };
    }
    targetUrl = normalizeUrlBase(parsed);
  }

  try {
    const response = await fetchImpl(`${targetUrl}/status`, { signal: AbortSignal.timeout(WDA_PROBE_MS) });
    if (response.ok) {
      const payload: unknown = await response.json();
      const value = isPlainObject(payload) && isPlainObject(payload.value) ? payload.value : undefined;
      const ios = value && isPlainObject(value.ios) ? value.ios : undefined;
      const os = value && isPlainObject(value.os) ? value.os : undefined;
      const hasRunnerShape = Boolean(
        value &&
        value.ready === true &&
        (ios || os || isPlainObject(value.build) || isPlainObject(value.lusor_settings)),
      );
      if (hasRunnerShape && value) {
        const model = nonEmptyText(ios?.model) ?? nonEmptyText(value.device);
        const iosVersion = nonEmptyText(os?.version);
        const udid = nonEmptyText(value.udid) ?? nonEmptyText(ios?.udid);
        const deviceParts = [model, iosVersion ? `iOS ${iosVersion}` : undefined].filter(Boolean);
        const deviceInfo = deviceParts.length > 0 ? ` (${deviceParts.join(", ")})` : "";
        return {
          id: "ios_wda",
          label: "iPhone (WebDriverAgent)",
          status: "ok",
          detail: `WebDriverAgent ready at ${targetUrl}${deviceInfo}; iproxy ${iproxyPath ? "available" : "not found"}`,
          meta: {
            url: targetUrl,
            explicit: Boolean(explicitFlag || envRaw),
            reachable: true,
            iproxyAvailable: Boolean(iproxyPath),
            ...(model ? { model } : {}),
            ...(iosVersion ? { iosVersion } : {}),
            ...(udid ? { udid } : {}),
          },
        };
      }
    }
  } catch {
  }

  const iproxyNote = iproxyPath ? "iproxy available" : "iproxy not found";
  const fixParts = [
    `Start the Lusor WebDriverAgent runner on an iPhone (isolated tunnel WDA or USB via iproxy 8100 8100) or an iOS Simulator, then pass --wda-url or set LUSOR_WDA_URL.`,
  ];
  if (!iproxyPath) {
    fixParts.push("Install libimobiledevice if you need iproxy for USB forwarding.");
  }

  return {
    id: "ios_wda",
    label: "iPhone (WebDriverAgent)",
    status: explicitFlag ? "fail" : "warn",
    detail: `No WebDriverAgent runner answered at ${targetUrl} (${iproxyNote})`,
    fix: fixParts.join(" "),
    meta: {
      url: targetUrl,
      explicit: Boolean(explicitFlag || envRaw),
      reachable: false,
      iproxyAvailable: Boolean(iproxyPath),
    },
  };
}

async function checkFfmpeg(execImpl: ExecFn): Promise<DoctorCheck> {
  const result = await execImpl("ffmpeg", ["-version"], FFMPEG_TIMEOUT_MS);
  if (result.ok) {
    const firstLine = result.stdout.trim().split(/\r?\n/)[0] ?? "";
    const versionMatch = /^ffmpeg version\s+(\S+)/i.exec(firstLine);
    const detectedVersion = versionMatch?.[1];
    return {
      id: "ffmpeg",
      label: "ffmpeg (optional)",
      status: "ok",
      detail: detectedVersion ? `ffmpeg ${detectedVersion} available` : "ffmpeg available",
      meta: { available: true, optional: true, ...(detectedVersion ? { version: detectedVersion } : {}) },
    };
  }
  return {
    id: "ffmpeg",
    label: "ffmpeg (optional)",
    status: "warn",
    detail: "ffmpeg not found on PATH (optional; needed for --formats video and iPhone --record)",
    fix: "Install ffmpeg (for example: brew install ffmpeg or apt install ffmpeg) if you plan to use --formats video or iPhone --record.",
    meta: { available: false, optional: true },
  };
}

function readConfiguredDefaultModel(configPath: string | undefined, env: NodeJS.ProcessEnv): string {
  const candidates = [
    configPath,
    env.MOBILE_USE_CONFIG_PATH?.trim() || undefined,
    fileURLToPath(new URL("./config.toml", import.meta.url)),
    fileURLToPath(new URL("../../../apps/agent-service/config.toml", import.meta.url)),
  ].filter((candidate): candidate is string => Boolean(candidate));

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = parseToml(readFileSync(candidate, "utf8"));
      if (isPlainObject(parsed) && isPlainObject(parsed.agent) && typeof parsed.agent.model === "string" && parsed.agent.model.trim()) {
        return parsed.agent.model.trim();
      }
    } catch {
    }
  }
  return DEFAULT_MODEL;
}

function checkVideoKeys(env: NodeJS.ProcessEnv): {
  readonly videoReaderReady: boolean;
  readonly videoTranscriberReady: boolean;
  readonly videoReaderProblem?: string;
} {
  const has = (name: string) => Boolean(env[name]?.trim());
  const readerBase = has("LUSOR_VIDEO_READER_BASE_URL");
  const readerKey = has("LUSOR_VIDEO_READER_API_KEY");
  const readerModel = has("LUSOR_VIDEO_READER_MODEL");
  const openaiKey = has("OPENAI_API_KEY");
  const judgeAll = has("LUSOR_JUDGE_BASE_URL") && has("LUSOR_JUDGE_API_KEY") && has("LUSOR_JUDGE_MODEL");

  let videoReaderReady = false;
  let videoReaderProblem: string | undefined;
  if (readerBase || readerKey || readerModel) {
    const apiKeyReady = readerKey || openaiKey;
    const modelReady = readerModel || !readerBase;
    if (apiKeyReady && modelReady) {
      videoReaderReady = true;
    } else {
      const missing = [
        ...(apiKeyReady ? [] : ["LUSOR_VIDEO_READER_API_KEY"]),
        ...(modelReady ? [] : ["LUSOR_VIDEO_READER_MODEL"]),
      ];
      videoReaderProblem = `missing ${missing.join(" and ")}`;
    }
  } else if (judgeAll || openaiKey) {
    videoReaderReady = true;
  }

  const videoTranscriberReady = has("LUSOR_VIDEO_TRANSCRIBER_API_KEY") || openaiKey;
  return {
    videoReaderReady,
    videoTranscriberReady,
    ...(videoReaderProblem ? { videoReaderProblem } : {}),
  };
}

function toDefinedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

function checkModelKey(options: DoctorOptions, env: NodeJS.ProcessEnv): DoctorCheck {
  const modelSpec = options.model?.trim() || readConfiguredDefaultModel(options.configPath, env);
  const slashIndex = modelSpec.indexOf("/");
  if (slashIndex <= 0 || slashIndex === modelSpec.length - 1) {
    throw new DoctorRefusal("bad_request", `--model must be <provider>/<model>, for example ${DEFAULT_MODEL}`);
  }
  const provider = modelSpec.slice(0, slashIndex).toLowerCase();

  const knownProviderKeys: Record<string, boolean> = {};
  const setKnownVars: string[] = [];
  for (const envVar of KNOWN_PROVIDER_ENV_VARS) {
    const isSet = Boolean(env[envVar]?.trim());
    knownProviderKeys[envVar] = isSet;
    if (isSet) setKnownVars.push(envVar);
  }

  // INVARIANT: never store or emit resolved API key values.
  const definedEnv = toDefinedEnv(env);
  const piMatchedVars = findEnvKeys(provider, definedEnv) ?? [];
  const hasPiKey = Boolean(getEnvApiKey(provider, definedEnv));
  const hintVars = PROVIDER_ENV_HINTS[provider] ?? [];
  const hintMatchedVars = hintVars.filter((name) => Boolean(env[name]?.trim()));
  const matchedEnvVars = Array.from(new Set([...piMatchedVars, ...hintMatchedVars]));
  const configured = hasPiKey || matchedEnvVars.length > 0;
  const expectedEnvVars = hintVars.length > 0 ? [...hintVars] : (piMatchedVars.length > 0 ? [...piMatchedVars] : []);
  const video = checkVideoKeys(env);

  const meta = {
    model: modelSpec,
    provider,
    configured,
    expectedEnvVars,
    matchedEnvVars,
    knownProviderKeys,
    setKnownProviderVars: setKnownVars,
    videoReaderReady: video.videoReaderReady,
    videoTranscriberReady: video.videoTranscriberReady,
    ...(video.videoReaderProblem ? { videoReaderProblem: video.videoReaderProblem } : {}),
  };

  if (configured) {
    const sourceText = matchedEnvVars.length > 0 ? matchedEnvVars.join(", ") : `${provider} credentials`;
    return {
      id: "model_key",
      label: "Model API key",
      status: "ok",
      detail: `Model ${modelSpec} key is set (${sourceText})`,
      meta,
    };
  }

  const expectedLabel = expectedEnvVars.length > 0 ? expectedEnvVars[0] : `an API key for provider "${provider}"`;
  if (setKnownVars.length > 0) {
    return {
      id: "model_key",
      label: "Model API key",
      status: "warn",
      detail: `No key for ${modelSpec} (${expectedLabel} is unset); other provider keys set: ${setKnownVars.join(", ")}`,
      fix: `Export ${expectedLabel}, or pass --model <provider/model> matching one of your configured keys (${setKnownVars.join(", ")}).`,
      meta,
    };
  }

  return {
    id: "model_key",
    label: "Model API key",
    status: "warn",
    detail: `No model API key found for ${modelSpec} (${expectedLabel} is unset)`,
    fix: `Export ${expectedLabel} (or pass --model with another provider key such as OPENAI_API_KEY, ANTHROPIC_API_KEY, or GEMINI_API_KEY).`,
    meta,
  };
}

function countCloudDevices(payload: unknown): number | undefined {
  if (Array.isArray(payload)) return payload.length;
  if (!isPlainObject(payload)) return undefined;
  if (Array.isArray(payload.devices)) return payload.devices.length;
  if (Array.isArray(payload.data)) return payload.data.length;
  return undefined;
}

async function checkCloudApi(
  options: DoctorOptions,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
): Promise<DoctorCheck> {
  const rawApiUrl = env.LUSOR_API_URL?.trim();
  let apiOrigin = DEFAULT_CLOUD_API_ORIGIN;
  if (rawApiUrl) {
    const parsed = parseHttpUrl(rawApiUrl);
    if (!parsed) {
      return {
        id: "cloud_api",
        label: "Lusor Cloud API",
        status: options.cloud ? "fail" : "warn",
        detail: "LUSOR_API_URL is not a valid http:// or https:// origin",
        fix: `Set LUSOR_API_URL to a valid https:// origin such as ${DEFAULT_CLOUD_API_ORIGIN}.`,
        meta: { configured: Boolean(env.LUSOR_API_KEY?.trim()), authenticated: false, apiOrigin },
      };
    }
    apiOrigin = normalizeUrlBase(parsed);
    if (!isSecureOrLoopbackHttpUrl(parsed)) {
      return {
        id: "cloud_api",
        label: "Lusor Cloud API",
        status: "fail",
        detail: `Refused insecure non-loopback HTTP LUSOR_API_URL (${apiOrigin}); refusing to send LUSOR_API_KEY over plaintext HTTP`,
        fix: `Use an https:// URL for LUSOR_API_URL (for example ${DEFAULT_CLOUD_API_ORIGIN}), or http:// only for loopback addresses (127.0.0.1, localhost, [::1]).`,
        meta: {
          configured: Boolean(env.LUSOR_API_KEY?.trim()),
          authenticated: false,
          apiOrigin,
          insecureHttp: true,
        },
      };
    }
  }

  const apiKey = env.LUSOR_API_KEY?.trim();
  if (!apiKey) {
    return {
      id: "cloud_api",
      label: "Lusor Cloud API",
      status: options.cloud ? "fail" : "warn",
      detail: options.cloud
        ? "LUSOR_API_KEY is not set"
        : "LUSOR_API_KEY is not set (optional for local runs; required for --cloud)",
      fix: "Create an API key at https://app.lusor.ai (API keys in the sidebar) and export LUSOR_API_KEY.",
      meta: { configured: false, authenticated: false, apiOrigin },
    };
  }

  try {
    const response = await fetchImpl(`${apiOrigin}/v1/devices`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
    });

    if (response.ok) {
      let deviceCount: number | undefined;
      try {
        deviceCount = countCloudDevices(await response.json());
      } catch {
        deviceCount = undefined;
      }
      const countText = deviceCount !== undefined
        ? ` (${deviceCount} device${deviceCount === 1 ? "" : "s"})`
        : "";
      return {
        id: "cloud_api",
        label: "Lusor Cloud API",
        status: "ok",
        detail: `Authenticated with Lusor Cloud at ${apiOrigin}${countText}`,
        meta: {
          configured: true,
          authenticated: true,
          apiOrigin,
          httpStatus: response.status,
          ...(deviceCount !== undefined ? { deviceCount } : {}),
        },
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        id: "cloud_api",
        label: "Lusor Cloud API",
        status: "fail",
        detail: `Lusor Cloud rejected LUSOR_API_KEY (HTTP ${response.status})`,
        fix: "Verify or create a new LUSOR_API_KEY at https://app.lusor.ai under API keys.",
        meta: { configured: true, authenticated: false, apiOrigin, httpStatus: response.status },
      };
    }

    return {
      id: "cloud_api",
      label: "Lusor Cloud API",
      status: "warn",
      detail: `Lusor Cloud returned HTTP ${response.status} at ${apiOrigin}/v1/devices`,
      fix: `Check network access or service status for ${apiOrigin} and re-run lusor doctor.`,
      meta: { configured: true, authenticated: null, apiOrigin, httpStatus: response.status },
    };
  } catch (error) {
    const reason = error instanceof Error ? error.name === "TimeoutError" ? "timed out" : error.message : "request failed";
    return {
      id: "cloud_api",
      label: "Lusor Cloud API",
      status: "warn",
      detail: `Could not reach Lusor Cloud at ${apiOrigin} (${reason})`,
      fix: `Check network access to ${apiOrigin} and re-run lusor doctor.`,
      meta: { configured: true, authenticated: null, apiOrigin },
    };
  }
}

async function checkMcpAuth(
  homeDir: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  fetchImpl: typeof fetch,
): Promise<DoctorCheck> {
  const resolved = resolveMcpUrl(env);
  const mcpUrl = resolved.url;
  const mcpOrigin = new URL(mcpUrl).origin;
  const discoveryUrl = `${mcpOrigin}/.well-known/oauth-protected-resource`;

  if (!resolved.ok) {
    if (resolved.reason === "insecure_http") {
      return {
        id: "mcp_auth",
        label: "MCP server & clients",
        status: "fail",
        detail: `Refused insecure non-loopback HTTP LUSOR_MCP_URL (${mcpUrl})`,
        fix: `Use an https:// URL for LUSOR_MCP_URL (for example ${DEFAULT_MCP_URL}), or http:// only for loopback addresses (127.0.0.1, localhost, [::1]).`,
        meta: {
          mcpUrl,
          discoveryUrl,
          serverReachable: false,
          mcpConfigured: false,
          mcpAuthenticated: false,
          insecureHttp: true,
          configuredClients: [],
          malformedConfigs: [],
        },
      };
    }
    return {
      id: "mcp_auth",
      label: "MCP server & clients",
      status: "fail",
      detail: "LUSOR_MCP_URL is not a valid https:// (or loopback http://) address",
      fix: `Set LUSOR_MCP_URL to an https:// URL such as ${DEFAULT_MCP_URL}, with no credentials, query, or fragment.`,
      meta: {
        mcpUrl,
        discoveryUrl,
        serverReachable: false,
        mcpConfigured: false,
        mcpAuthenticated: false,
        configuredClients: [],
        malformedConfigs: [],
      },
    };
  }

  let serverReachable = false;
  let httpStatus: number | undefined;
  let probeReason: string | undefined;

  try {
    const response = await fetchImpl(discoveryUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS),
    });
    httpStatus = response.status;
    if (response.ok) {
      serverReachable = true;
    } else {
      probeReason = `HTTP ${response.status}`;
    }
  } catch (error) {
    probeReason = error instanceof Error ? (error.name === "TimeoutError" ? "timed out" : error.message) : "request failed";
  }

  const inspection = inspectClientConfigs(homeDir, cwd, mcpUrl, env);
  const uniqueClients = Array.from(new Set(inspection.configured.map((entry) => CLIENT_METADATA[entry.client].label)));
  const authenticatedClients = inspection.configured.filter(
    (entry) => entry.authMode === "api-key" && entry.validEnvRef === true && entry.envVarSet === true,
  );
  const misconfiguredClients = inspection.configured.filter((entry) => entry.authMode === "misconfigured");
  const unsetEnvClients = inspection.configured.filter(
    (entry) => entry.authMode === "api-key" && entry.validEnvRef === true && entry.envVarSet === false,
  );
  const oauthClients = inspection.configured.filter((entry) => entry.authMode === "oauth");
  const mcpConfigured = inspection.configured.length > 0;
  const mcpAuthenticated = authenticatedClients.length > 0;

  const meta: {
    mcpUrl: string;
    discoveryUrl: string;
    serverReachable: boolean;
    mcpConfigured: boolean;
    mcpAuthenticated: boolean;
    httpStatus?: number;
    configuredClients: readonly InspectedClientConfig[];
    malformedConfigs: readonly MalformedClientConfig[];
  } = {
    mcpUrl,
    discoveryUrl,
    serverReachable,
    mcpConfigured,
    mcpAuthenticated,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    configuredClients: inspection.configured,
    malformedConfigs: inspection.malformed,
  };

  if (serverReachable && mcpAuthenticated) {
    const authLabels = Array.from(new Set(authenticatedClients.map((entry) => CLIENT_METADATA[entry.client].label)));
    return {
      id: "mcp_auth",
      label: "MCP server & clients",
      status: "ok",
      detail: `MCP server reachable at ${mcpOrigin}; authenticated via API key env var in ${authLabels.join(", ")}`,
      meta,
    };
  }

  if (serverReachable && mcpConfigured) {
    if (misconfiguredClients.length > 0) {
      return {
        id: "mcp_auth",
        label: "MCP server & clients",
        status: "warn",
        detail: `MCP server reachable at ${mcpOrigin} and configured in ${uniqueClients.join(", ")}, but token environment variable reference is invalid`,
        fix: `Configure an environment variable name (such as ${LUSOR_API_KEY_ENV}, not a literal secret) or re-run npx lusor-ai init.`,
        meta,
      };
    }
    if (unsetEnvClients.length > 0) {
      const missingVars = Array.from(
        new Set(unsetEnvClients.map((entry) => entry.envVar).filter((name): name is string => Boolean(name))),
      );
      const varLabel = missingVars.length > 0 ? missingVars.join(", ") : "the configured API key environment variable";
      const exportHint = missingVars.length > 0 ? missingVars.join(", ") : LUSOR_API_KEY_ENV;
      return {
        id: "mcp_auth",
        label: "MCP server & clients",
        status: "warn",
        detail: `MCP server reachable and configured in ${uniqueClients.join(", ")}, but ${varLabel} is unset`,
        fix: `Export ${exportHint} or re-run npx lusor-ai init --auth oauth to switch to browser sign-in.`,
        meta,
      };
    }
    if (oauthClients.length > 0) {
      return {
        id: "mcp_auth",
        label: "MCP server & clients",
        status: "warn",
        detail: `MCP server reachable at ${mcpOrigin} and configured for OAuth in ${uniqueClients.join(", ")}; sign-in is completed inside the client and cannot be verified from the CLI`,
        fix: `Finish OAuth sign-in inside your AI client, or run npx lusor-ai init --auth api-key and export ${LUSOR_API_KEY_ENV} for CLI-verified credentials.`,
        meta,
      };
    }
    return {
      id: "mcp_auth",
      label: "MCP server & clients",
      status: "warn",
      detail: `MCP server reachable at ${mcpOrigin} and configured in ${uniqueClients.join(", ")}, but credentials could not be verified from the CLI`,
      fix: `Run npx lusor-ai init --auth api-key and export ${LUSOR_API_KEY_ENV} for CLI-verified credentials, or complete sign-in inside your AI client.`,
      meta,
    };
  }

  if (serverReachable) {
    return {
      id: "mcp_auth",
      label: "MCP server & clients",
      status: "warn",
      detail: `MCP server reachable at ${mcpOrigin}; no local AI clients configured for ${mcpUrl}`,
      fix: "Run npx lusor-ai init to configure Claude Code, Cursor, Codex, or Pi.",
      meta,
    };
  }

  if (mcpConfigured) {
    return {
      id: "mcp_auth",
      label: "MCP server & clients",
      status: "warn",
      detail: `Configured in ${uniqueClients.join(", ")}, but MCP discovery probe failed (${probeReason ?? "unreachable"})`,
      fix: `Check network access to ${mcpOrigin} and re-run lusor doctor.`,
      meta,
    };
  }

  return {
    id: "mcp_auth",
    label: "MCP server & clients",
    status: "warn",
    detail: `MCP discovery probe failed (${probeReason ?? "unreachable"}) and no local AI clients configured`,
    fix: `Check network access to ${mcpOrigin} and run npx lusor-ai init to configure your AI client.`,
    meta,
  };
}

function buildSummary(ready: DoctorReady, cloudRequired: boolean, checks: readonly DoctorCheck[]): string {
  const runtimeCheck = checks.find((check) => check.id === "runtime");
  if (runtimeCheck?.status === "fail") {
    return `Not ready: ${runtimeCheck.detail}.`;
  }
  if (cloudRequired) {
    if (ready.cloud) return "Ready for Lusor Cloud.";
    const cloudCheck = checks.find((check) => check.id === "cloud_api");
    return `Not ready for Lusor Cloud: ${cloudCheck?.detail ?? "LUSOR_API_KEY check failed"}.`;
  }
  const modes = [
    ...(ready.local ? ["local phone control"] : []),
    ...(ready.cloud ? ["Lusor Cloud"] : []),
    ...(ready.mcp ? ["MCP"] : []),
  ];
  if (modes.length > 0) {
    return `Ready for ${modes.join(", ")}.`;
  }
  if (ready.mcpConfigured) {
    return "Not ready: MCP is configured, but sign-in is completed inside your AI client (or export LUSOR_API_KEY for API-key auth); for local runs connect a phone and set a model key.";
  }
  return "Not ready: connect an Android or iPhone device and set a model key for local runs, set LUSOR_API_KEY for --cloud, or run lusor init for MCP.";
}

export async function runDoctor(options: DoctorOptions = {}): Promise<DoctorReport> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? homedir();
  const cwd = options.cwd ?? process.cwd();
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const bunVersion = options.bunVersion !== undefined
    ? options.bunVersion
    : (options.nodeVersion !== undefined ? undefined : process.versions.bun);
  const fetchImpl = options.fetchImpl ?? fetch;
  const execImpl = options.execImpl ?? defaultExec;
  const whichImpl = options.whichImpl ?? ((binary: string) => isExecutableOnPath(binary, env, platform));

  const explicitWdaFlag = options.wdaUrl?.trim();
  if (explicitWdaFlag && !parseHttpUrl(explicitWdaFlag)) {
    throw new DoctorRefusal("bad_request", "--wda-url must be an http:// or https:// address with no user name, password, query or fragment");
  }

  const runtimeCheck = checkRuntime(platform, nodeVersion, bunVersion);
  const modelKeyCheck = checkModelKey(options, env);

  const [adbCheck, iosWdaCheck, ffmpegCheck, cloudApiCheck, mcpAuthCheck] = await Promise.all([
    checkAdb(execImpl),
    checkIosWda(options, env, fetchImpl, whichImpl),
    checkFfmpeg(execImpl),
    checkCloudApi(options, env, fetchImpl),
    checkMcpAuth(homeDir, cwd, env, fetchImpl),
  ]);

  const checks: readonly DoctorCheck[] = [
    runtimeCheck,
    adbCheck,
    iosWdaCheck,
    ffmpegCheck,
    modelKeyCheck,
    cloudApiCheck,
    mcpAuthCheck,
  ];

  const runtimeOk = runtimeCheck.status === "ok";
  const hasLocalPhone = adbCheck.status === "ok" || iosWdaCheck.status === "ok";
  const ready: DoctorReady = {
    local: runtimeOk && hasLocalPhone && modelKeyCheck.status === "ok",
    cloud: runtimeOk && cloudApiCheck.status === "ok",
    mcp: runtimeOk && mcpAuthCheck.status === "ok",
    mcpConfigured: mcpAuthCheck.meta?.mcpConfigured === true,
  };
  const ok = options.cloud ? ready.cloud : (ready.local || ready.cloud || ready.mcp);

  return {
    ok,
    version: options.cliVersion ?? pkgVersion,
    platform,
    ready,
    summary: buildSummary(ready, Boolean(options.cloud), checks),
    checks,
  };
}

export async function runDoctorCommand(argv: string[], overrides: Partial<DoctorOptions> = {}): Promise<number> {
  try {
    const { values, positionals, tokens } = parseArgs({
      args: argv,
      options: DOCTOR_FLAGS,
      allowPositionals: true,
      strict: false,
      tokens: true,
    });

    if (values.help === true) {
      process.stdout.write(DOCTOR_USAGE);
      return 0;
    }

    if (positionals.length > 0) {
      throw new DoctorRefusal("bad_request", `doctor takes no positional arguments (got "${positionals[0]}")`);
    }

    const seen = new Set<string>();
    for (const token of tokens) {
      if (token.kind !== "option") continue;
      if (!(token.name in DOCTOR_FLAGS)) {
        throw new DoctorRefusal("unsupported_option", `--${token.name} is not an option of lusor doctor`);
      }
      if (token.name === "cloud") {
        if (token.value !== undefined) throw new DoctorRefusal("bad_request", "--cloud takes no value");
        continue;
      }
      if (token.name === "wda-url" || token.name === "model") {
        if (typeof token.value !== "string" || !token.value.trim()) {
          throw new DoctorRefusal("bad_request", `--${token.name} needs a value`);
        }
        if (seen.has(token.name)) {
          throw new DoctorRefusal("bad_request", `--${token.name} is given more than once`);
        }
        seen.add(token.name);
      }
    }

    const report = await runDoctor({
      ...overrides,
      wdaUrl: typeof values["wda-url"] === "string" ? values["wda-url"] : overrides.wdaUrl,
      model: typeof values.model === "string" ? values.model : overrides.model,
      cloud: values.cloud === true || overrides.cloud === true,
    });

    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof DoctorRefusal) {
      process.stdout.write(`${JSON.stringify({ success: false, error: error.message }, null, 2)}\n`);
      return 2;
    }
    throw error;
  }
}
