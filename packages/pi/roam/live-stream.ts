import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, readdirSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { mergePathStrings, stripCloudCredentialsFromEnv, validateCloudBaseUrl } from "./config.ts";
import { isRecord, sanitizeSecret } from "./format.ts";
import { buildLocalExecEnv } from "./local.ts";
import {
  extractLiveViewToken,
  MAX_LIVE_FRAME_BYTES,
  sameCloudDisplayGeometry,
  type CloudDisplayGeometry,
  type CloudDisplayRotation,
} from "./live-tracker.ts";
import { formatCloudControlError, type CloudWatchStreamTicket } from "./lusor-client.ts";

export { MAX_LIVE_FRAME_BYTES };
export const DEFAULT_FRAME_INTERVAL_MS = 120;
const EMULATOR_WIDTH = 720;
const SHOT_TIMEOUT_MS = 15_000;
const DISCOVERY_TIMEOUT_MS = 5_000;
const WDA_PROBE_TIMEOUT_MS = 800;
const WDA_STATUS_TIMEOUT_MS = 2_000;
const WDA_CONTROL_TIMEOUT_MS = 15_000;
const WDA_REPLY_MAX_BYTES = 1024 * 1024;
const CONNECT_TIMEOUT_MS = 2_000;
const CONNECT_RETRY_MS = 200;
const FIRST_FRAME_TIMEOUT_MS = 5_000;
const DECODER_STALL_MS = 5_000;
const SCREENSHOT_SILENT_MS = 8_000;
const DECODER_KILL_MS = 1_000;
const MAX_H264_PACKET_BYTES = 8 * 1024 * 1024;
const H264_HEADER_BYTES = 12;
const MAX_CONSECUTIVE_MISSES = 5;
const MAX_IMAGE_DIM = 16_384;
const DEFAULT_WDA_URL = "http://127.0.0.1:8100";
const DEFAULT_CLOUD_API_URL = "https://api.lusor.ai";
const CLOUD_LIVE_VIEW_RETRY_ATTEMPTS = 5;
const CLOUD_LIVE_VIEW_RETRY_BASE_MS = 350;
const CLOUD_REQUEST_TIMEOUT_MS = 10_000;
const CLOUD_FALLBACK_DELAY_MS = 1_800;
const CLOUD_FALLBACK_POLL_MS = 2_500;
const CLOUD_FALLBACK_MAX_ATTEMPTS = 24;
const CLOUD_FALLBACK_MAX_DURATION_MS = 60_000;
const CLOUD_FALLBACK_LIVENESS_INTERVAL_MS = 10_000;

const CONFIG_FLAG = 1n << 63n;
const KEY_FRAME_FLAG = 1n << 62n;
const CONTROL_FLAG = 1n << 61n;
const AUDIO_FLAG = 1n << 60n;
const UTF8_DECODER = new TextDecoder("utf-8");
const DATA_IMAGE_RE = /^data:(image\/(?:png|jpeg|jpg));base64,([A-Za-z0-9+/=\s]+)$/i;
const RAW_BASE64_IMAGE_RE = /^(?:iVBORw0KGgo|\/9j\/)[A-Za-z0-9+/=\s]{8,}$/;
const ACCESS_UNIT_DELIMITER = Buffer.from([0, 0, 0, 1, 0x09, 0xf0]);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DECODER_ARGS = [
  "-hide_banner",
  "-loglevel",
  "error",
  "-probesize",
  "32",
  "-analyzeduration",
  "0",
  "-flags",
  "low_delay",
  "-f",
  "h264",
  "-i",
  "pipe:0",
  "-vf",
  "scale='min(720,iw)':-2",
  "-threads",
  "1",
  "-f",
  "image2pipe",
  "-vcodec",
  "png",
  "pipe:1",
] as const;

const SERIAL_RE = /^[\w.:@%-]{1,200}$/;
const EMULATOR_SERIAL_RE = /^emulator-(\d+)$/;
const SIMCTL_UDID_RE = /^[0-9A-Fa-f-]{8,64}$/;
const ADB_KEYCODES = {
  back: 4,
  home: 3,
} as const;
const WDA_KEYS = {
  back: "back",
  home: "home",
} as const;

export type LiveDeviceKind =
  | "cloud"
  | "emulator"
  | "android_usb"
  | "android_wifi"
  | "ios_simulator"
  | "ios_wda";

export type LiveDeviceRoute = "cloud" | "adb" | "simctl" | "wda";
export type LiveImageMime = "image/png" | "image/jpeg";
export type LiveStreamStatus = "idle" | "connecting" | "streaming" | "error";
export type LocalNavKey = "back" | "home";

export interface LocalStreamDevice {
  readonly id: string;
  readonly name: string;
  readonly platform: "android" | "ios";
  readonly mode: "local";
  readonly kind: Exclude<LiveDeviceKind, "cloud">;
  readonly route: Exclude<LiveDeviceRoute, "cloud">;
  readonly connected: boolean;
  readonly state: string;
  readonly detail?: string;
  readonly adbPath?: string;
  readonly serial?: string;
  readonly udid?: string;
  readonly wdaUrl?: string;
}

export interface CapturedFrame {
  readonly seq: number;
  readonly mime: LiveImageMime;
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly updatedAt: number;
}

export interface EmulatorIniEntry {
  readonly portSerial?: string;
  readonly grpcPort?: string;
  readonly grpcToken?: string;
}

export interface EmulatorGrpcTarget {
  readonly port: number;
  readonly token?: string;
}

export interface ImageDimensions {
  readonly mime: LiveImageMime;
  readonly width: number;
  readonly height: number;
}

export interface Size2D {
  readonly width: number;
  readonly height: number;
}

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export type ExecBufferFn = (
  file: string,
  args: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly timeout?: number; readonly signal?: AbortSignal; readonly maxBuffer?: number },
) => Promise<{ readonly stdout: Buffer; readonly stderr: Buffer }>;

export interface LocalDiscoveryOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly signal?: AbortSignal;
  readonly execBuffer?: ExecBufferFn;
  readonly fetchFn?: typeof fetch;
  readonly adbPath?: string | null;
}

export interface LocalStreamOptions {
  readonly signal: AbortSignal;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly minIntervalMs?: number;
  readonly maxBytes?: number;
  readonly onFrame: (frame: CapturedFrame) => void;
  readonly onStatus?: (status: LiveStreamStatus, error: string | null) => void;
}

export interface LocalStreamHandle {
  readonly done: Promise<void>;
  stop(): Promise<void>;
}

export interface DecodedScreenshot {
  readonly mime: LiveImageMime;
  readonly width: number;
  readonly height: number;
  readonly bytes: Uint8Array;
}

export type CloudRelayPacket =
  | { readonly kind: "control"; readonly payload: Uint8Array; readonly text: string }
  | { readonly kind: "audio"; readonly payload: Uint8Array }
  | { readonly kind: "config"; readonly payload: Uint8Array }
  | { readonly kind: "video"; readonly keyframe: boolean; readonly hasConfig: boolean; readonly payload: Uint8Array };

export interface CloudCapturedFrame extends CapturedFrame {
  readonly deviceId: string;
  readonly geometry?: CloudDisplayGeometry | null;
}

export { sameCloudDisplayGeometry, type CloudDisplayGeometry, type CloudDisplayRotation };

export interface CloudStreamMeta {
  readonly sessionId: string;
  readonly deviceId: string;
  readonly workspaceId: string;
}

export interface CloudWatchStreamMeta {
  readonly deviceId: string;
  readonly workspaceId: string;
  readonly watchOnly: true;
}

export interface CloudStreamOptions {
  readonly liveViewUrl: string;
  readonly apiUrl?: string;
  readonly expectedDeviceId?: string | null;
  readonly isTaskActive?: () => boolean;
  readonly signal: AbortSignal;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly minIntervalMs?: number;
  readonly maxBytes?: number;
  readonly requestTimeoutMs?: number;
  readonly fetchFn?: typeof fetch;
  readonly webSocketCtor?: typeof WebSocket;
  readonly validateWsUrl?: (raw: unknown, apiBaseUrl: string) => string | null;
  readonly spawnFn?: typeof spawn;
  readonly fetchFallbackScreenshot?: (signal: AbortSignal, deviceId: string) => Promise<Uint8Array | null>;
  readonly fallbackDelayMs?: number;
  readonly fallbackPollMs?: number;
  readonly fallbackMaxAttempts?: number;
  readonly fallbackMaxDurationMs?: number;
  readonly fallbackLivenessIntervalMs?: number;
  readonly onFrame: (frame: CloudCapturedFrame) => void;
  readonly onStatus?: (status: LiveStreamStatus, error: string | null) => void;
  readonly onMeta?: (meta: CloudStreamMeta) => void;
  readonly onGeometry?: (geometry: CloudDisplayGeometry | null) => void;
}

export interface CloudWatchStreamOptions {
  readonly deviceId: string;
  readonly apiUrl?: string;
  readonly mintTicket: (viewerId: string, signal: AbortSignal) => Promise<CloudWatchStreamTicket>;
  readonly signal: AbortSignal;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  readonly minIntervalMs?: number;
  readonly maxBytes?: number;
  readonly requestTimeoutMs?: number;
  readonly webSocketCtor?: typeof WebSocket;
  readonly validateWsUrl?: (raw: unknown, apiBaseUrl: string) => string | null;
  readonly spawnFn?: typeof spawn;
  readonly onMeta?: (meta: CloudWatchStreamMeta) => void;
  readonly onGeometry?: (geometry: CloudDisplayGeometry | null) => void;
  readonly onFrame: (frame: CloudCapturedFrame) => void;
  readonly onStatus?: (status: LiveStreamStatus, error: string | null) => void;
}

function envPort(env: Readonly<Record<string, string | undefined>>, name: string, fallback: number): number {
  const value = Number(env[name]);
  return Number.isInteger(value) && value >= 1 && value <= 65_535 ? value : fallback;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

function defaultExecBuffer(
  file: string,
  args: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly timeout?: number; readonly signal?: AbortSignal; readonly maxBuffer?: number },
): Promise<{ readonly stdout: Buffer; readonly stderr: Buffer }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        encoding: "buffer",
        env: options.env,
        timeout: options.timeout,
        signal: options.signal,
        maxBuffer: options.maxBuffer ?? MAX_LIVE_FRAME_BYTES + 1024,
      },
      (error, stdout, stderr) => {
        if (error) return reject(error);
        resolve({
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? ""),
          stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? ""),
        });
      },
    );
  });
}

function isRunnableFile(candidate: string): boolean {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function buildAndroidExecEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
  homeDir: string = homedir(),
): Record<string, string | undefined> {
  const base = stripCloudCredentialsFromEnv(buildLocalExecEnv(env, homeDir));
  const sdkDirs = [
    env.ANDROID_HOME ? join(env.ANDROID_HOME, "platform-tools") : undefined,
    env.ANDROID_SDK_ROOT ? join(env.ANDROID_SDK_ROOT, "platform-tools") : undefined,
    homeDir ? join(homeDir, "Library", "Android", "sdk", "platform-tools") : undefined,
    homeDir ? join(homeDir, "Android", "Sdk", "platform-tools") : undefined,
  ].filter((dir): dir is string => typeof dir === "string" && dir.length > 0);
  const merged = mergePathStrings(base.PATH, sdkDirs.join(delimiter));
  return {
    ...base,
    ...(merged !== undefined ? { PATH: merged } : {}),
  };
}

export function resolveExecutableOnPath(
  binary: string,
  pathEnv: string | undefined,
): string | undefined {
  if (!pathEnv || binary.includes("/") || binary.includes("\\")) return undefined;
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, binary);
    if (isRunnableFile(candidate)) return candidate;
  }
  return undefined;
}

export function validateWdaUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || trimmed.includes("?") || parsed.hash !== "" || trimmed.includes("#")) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function parseImageDimensions(bytes: Uint8Array, maxBytes: number = MAX_LIVE_FRAME_BYTES): ImageDimensions | null {
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;

  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    if (width >= 1 && width <= MAX_IMAGE_DIM && height >= 1 && height <= MAX_IMAGE_DIM) {
      return { mime: "image/png", width, height };
    }
    return null;
  }

  if (bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 1 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) return null;
      while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.byteLength) return null;
      const marker = bytes[offset]!;
      offset += 1;
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > bytes.byteLength) return null;
      const segmentLength = (bytes[offset]! << 8) | bytes[offset + 1]!;
      if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) return null;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof) {
        if (segmentLength < 7) return null;
        const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
        const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        if (width >= 1 && width <= MAX_IMAGE_DIM && height >= 1 && height <= MAX_IMAGE_DIM) {
          return { mime: "image/jpeg", width, height };
        }
        return null;
      }
      offset += segmentLength;
    }
  }

  return null;
}

export function parseEmulatorIni(content: string): EmulatorIniEntry {
  const entries = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    entries.set(key, value);
  }
  return {
    portSerial: entries.get("port.serial"),
    grpcPort: entries.get("grpc.port"),
    grpcToken: entries.get("grpc.token"),
  };
}

export function findEmulatorGrpcTarget(
  serial: string,
  options: {
    readonly dirs?: readonly string[];
    readonly homeDir?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
  } = {},
): EmulatorGrpcTarget | null {
  const consolePort = EMULATOR_SERIAL_RE.exec(serial)?.[1];
  if (!consolePort) return null;
  const home = options.homeDir ?? homedir();
  const env = options.env ?? process.env;
  const dirs =
    options.dirs ??
    [
      home ? join(home, "Library", "Caches", "TemporaryItems", "avd", "running") : undefined,
      env.XDG_RUNTIME_DIR ? join(env.XDG_RUNTIME_DIR, "avd", "running") : undefined,
      env.ANDROID_EMULATOR_HOME ? join(env.ANDROID_EMULATOR_HOME, "avd", "running") : undefined,
      home ? join(home, ".android", "avd", "running") : undefined,
    ].filter((dir): dir is string => typeof dir === "string" && dir.length > 0);

  for (const dir of dirs) {
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".ini"));
    } catch {
      continue;
    }
    for (const name of names) {
      let text: string;
      try {
        text = readFileSync(join(dir, name), "utf8");
      } catch {
        continue;
      }
      const parsed = parseEmulatorIni(text);
      if (parsed.portSerial !== consolePort) continue;
      if (!parsed.grpcPort || !/^\d+$/.test(parsed.grpcPort)) continue;
      const port = Number(parsed.grpcPort);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) continue;
      return {
        port,
        ...(parsed.grpcToken ? { token: parsed.grpcToken } : {}),
      };
    }
  }
  return null;
}

export function encodeVarint(n: number): number[] {
  let value = n >>> 0;
  const out: number[] = [];
  while (value > 127) {
    out.push((value & 127) | 128);
    value >>>= 7;
  }
  out.push(value);
  return out;
}

export function buildEmulatorScreenshotRequest(width: number = EMULATOR_WIDTH): Buffer {
  const clamped = Math.max(64, Math.min(2048, Math.round(width)));
  const format = Buffer.from([0x08, 0x00, 0x18, ...encodeVarint(clamped), 0x20, ...encodeVarint(clamped * 4)]);
  const prefix = Buffer.alloc(5);
  prefix.writeUInt32BE(format.length, 1);
  return Buffer.concat([prefix, format]);
}

export function extractProtobufImageField(message: Uint8Array): Uint8Array | null {
  let i = 0;
  const readVarint = (): number => {
    let value = 0;
    let shift = 0;
    while (i < message.length) {
      if (shift > 49) return -1;
      const byte = message[i++]!;
      value += (byte & 127) * 2 ** shift;
      if ((byte & 128) === 0) return value;
      shift += 7;
    }
    return -1;
  };

  while (i < message.length) {
    const tag = readVarint();
    if (tag < 0) return null;
    const wire = tag & 7;
    const field = Math.floor(tag / 8);
    if (wire === 2) {
      const length = readVarint();
      if (length < 0 || i + length > message.length) return null;
      if (field === 4) return message.subarray(i, i + length);
      i += length;
    } else if (wire === 0) {
      if (readVarint() < 0) return null;
    } else if (wire === 1) {
      if (i + 8 > message.length) return null;
      i += 8;
    } else if (wire === 5) {
      if (i + 4 > message.length) return null;
      i += 4;
    } else {
      return null;
    }
  }
  return null;
}

export function classifyAndroidLink(serial: string): "emulator" | "android_wifi" | "android_usb" {
  if (EMULATOR_SERIAL_RE.test(serial)) return "emulator";
  if (/:\d+$/.test(serial) || serial.includes("._adb-tls-")) return "android_wifi";
  return "android_usb";
}

export function parseAdbDevicesOutput(stdout: string, adbPath: string): LocalStreamDevice[] {
  const out: LocalStreamDevice[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("*") || trimmed.startsWith("List of devices")) continue;
    const parts = trimmed.split(/\s+/);
    const serial = parts[0];
    // adb writes "no permissions" as a two-word state, followed by a parenthesised hint.
    const rawState = parts[1] === "no" && parts[2] === "permissions" ? "no permissions" : parts[1];
    if (!serial || !rawState || !SERIAL_RE.test(serial)) continue;
    const model = parts.find((part) => part.startsWith("model:"))?.slice(6).replaceAll("_", " ");
    const normalizedState = rawState.toLowerCase() === "device" ? "ready" : rawState.toLowerCase();
    const kind = classifyAndroidLink(serial);
    out.push({
      id: serial,
      name: model && model.length > 0 ? model : serial,
      platform: "android",
      mode: "local",
      kind,
      route: "adb",
      connected: normalizedState === "ready",
      state: normalizedState,
      detail: serial,
      adbPath,
      serial,
    });
  }
  return out;
}

/** Why a phone that is attached but not ready can't be streamed, and what to do about it. */
export function localPhoneNotReady(device: LocalStreamDevice): string {
  if (device.state === "no permissions") {
    return `${device.name} can't be opened over USB. Give your user permission to access it and refresh.`;
  }
  return `${device.name} is ${device.state}. Unlock or reconnect it and refresh.`;
}

function formatSimRuntime(runtimeKey: string): string | undefined {
  const match = /SimRuntime\.([A-Za-z]+)-(\d+)(?:-(\d+))?(?:-(\d+))?$/.exec(runtimeKey);
  if (!match) return undefined;
  const family = match[1]!;
  const version = [match[2], match[3], match[4]].filter(Boolean).join(".");
  return `${family} ${version}`;
}

export function parseSimctlBootedDevices(rawJson: string): LocalStreamDevice[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !isRecord(parsed.devices)) return [];
  const out: LocalStreamDevice[] = [];
  const seen = new Set<string>();
  for (const [runtimeKey, list] of Object.entries(parsed.devices)) {
    if (!Array.isArray(list)) continue;
    const osLabel = formatSimRuntime(runtimeKey);
    for (const entry of list) {
      if (!isRecord(entry)) continue;
      const udid = typeof entry.udid === "string" ? entry.udid.trim() : "";
      const state = typeof entry.state === "string" ? entry.state.trim() : "";
      const name = typeof entry.name === "string" && entry.name.trim().length > 0 ? entry.name.trim() : "iOS Simulator";
      if (!SIMCTL_UDID_RE.test(udid) || state.toLowerCase() !== "booted") continue;
      if (entry.isAvailable === false || seen.has(udid)) continue;
      seen.add(udid);
      out.push({
        id: `sim:${udid}`,
        name: osLabel ? `${name} (${osLabel})` : name,
        platform: "ios",
        mode: "local",
        kind: "ios_simulator",
        route: "simctl",
        connected: true,
        state: "ready",
        detail: udid,
        udid,
      });
    }
  }
  return out;
}

export function parseWdaStatus(url: string, payload: unknown): LocalStreamDevice | null {
  const safeUrl = validateWdaUrl(url);
  if (!safeUrl || !isRecord(payload) || !isRecord(payload.value)) return null;
  const value = payload.value;
  if (value.ready !== true || !isRecord(value.ios)) return null;
  const isSim = Boolean(value.ios.simulatorVersion);
  const osVersion = isRecord(value.os) && typeof value.os.version === "string" ? value.os.version.trim() : "";
  const udid = typeof value.ios.udid === "string" && value.ios.udid.trim().length > 0 ? value.ios.udid.trim() : undefined;
  const baseName = isSim ? "iOS Simulator (WDA)" : "iPhone (WDA)";
  return {
    id: safeUrl,
    name: osVersion ? `${baseName} · iOS ${osVersion}` : baseName,
    platform: "ios",
    mode: "local",
    kind: isSim ? "ios_simulator" : "ios_wda",
    route: "wda",
    connected: true,
    state: "ready",
    detail: safeUrl.replace(/^https?:\/\//, ""),
    wdaUrl: safeUrl,
    ...(udid ? { udid } : {}),
  };
}

export function orientDeviceSize(deviceSize: Size2D, frameSize: Size2D | null | undefined): Size2D {
  if (!frameSize || frameSize.width <= 0 || frameSize.height <= 0) return deviceSize;
  const sameOrientation = (deviceSize.width > deviceSize.height) === (frameSize.width > frameSize.height);
  return sameOrientation ? deviceSize : { width: deviceSize.height, height: deviceSize.width };
}

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function mapNormalizedPointToDevice(
  normalizedX: number,
  normalizedY: number,
  deviceSize: Size2D,
  frameSize?: Size2D | null,
): Point2D | null {
  if (
    !Number.isFinite(normalizedX) ||
    !Number.isFinite(normalizedY) ||
    !Number.isFinite(deviceSize.width) ||
    !Number.isFinite(deviceSize.height) ||
    deviceSize.width <= 0 ||
    deviceSize.height <= 0
  ) {
    return null;
  }
  const oriented = orientDeviceSize(deviceSize, frameSize);
  const rx = clampUnit(normalizedX);
  const ry = clampUnit(normalizedY);
  return {
    x: Math.round(rx * (oriented.width - 1)),
    y: Math.round(ry * (oriented.height - 1)),
  };
}

export function mapClickToDeviceCoords(args: {
  readonly clickX: number;
  readonly clickY: number;
  readonly renderedWidth: number;
  readonly renderedHeight: number;
  readonly deviceWidth: number;
  readonly deviceHeight: number;
  readonly frameWidth?: number;
  readonly frameHeight?: number;
}): Point2D | null {
  if (
    !Number.isFinite(args.clickX) ||
    !Number.isFinite(args.clickY) ||
    !Number.isFinite(args.renderedWidth) ||
    !Number.isFinite(args.renderedHeight) ||
    args.renderedWidth <= 0 ||
    args.renderedHeight <= 0
  ) {
    return null;
  }
  const nx = clampUnit(args.clickX / args.renderedWidth);
  const ny = clampUnit(args.clickY / args.renderedHeight);
  const frameSize =
    args.frameWidth && args.frameHeight ? { width: args.frameWidth, height: args.frameHeight } : undefined;
  return mapNormalizedPointToDevice(nx, ny, { width: args.deviceWidth, height: args.deviceHeight }, frameSize);
}

function parseCloudDisplayRotation(value: unknown): CloudDisplayRotation | null {
  if (value === undefined || value === null) return 0;
  if (value === 0 || value === 1 || value === 2 || value === 3) return value;
  return null;
}

export function parseCloudDisplayGeometry(parsed: unknown): CloudDisplayGeometry | null {
  if (!isRecord(parsed)) return null;
  const action =
    typeof parsed.action === "string" ? parsed.action : typeof parsed.type === "string" ? parsed.type : "";
  if (action !== "live_start" && action !== "video_format") return null;
  const displayWidth = parsed.display_width;
  const displayHeight = parsed.display_height;
  if (
    typeof displayWidth !== "number" ||
    !Number.isFinite(displayWidth) ||
    displayWidth <= 0 ||
    typeof displayHeight !== "number" ||
    !Number.isFinite(displayHeight) ||
    displayHeight <= 0
  ) {
    return null;
  }
  const rotation = parseCloudDisplayRotation(parsed.rotation);
  if (rotation === null) return null;
  return { displayWidth, displayHeight, rotation };
}

function cloudFrameInDisplaySpace(
  frame: Size2D,
  displayWidth: number,
  displayHeight: number,
  turns: CloudDisplayRotation,
): boolean {
  if (turns % 2 === 0) return true;
  if (frame.width === frame.height || displayWidth === displayHeight) return true;
  return (frame.width > frame.height) === (displayWidth > displayHeight);
}

function rotateCloudQuarterTurns(
  u: number,
  v: number,
  turns: CloudDisplayRotation,
): { readonly u: number; readonly v: number } {
  switch (turns) {
    case 0:
      return { u, v };
    case 1:
      return { u: 1 - v, v: u };
    case 2:
      return { u: 1 - u, v: 1 - v };
    case 3:
      return { u: v, v: 1 - u };
    default: {
      const _exhaustive: never = turns;
      return _exhaustive;
    }
  }
}

export function mapCloudTapPoint(
  normX: number,
  normY: number,
  frameSize: Size2D | null | undefined,
  geometry: CloudDisplayGeometry | null | undefined,
): Point2D | null {
  if (!Number.isFinite(normX) || !Number.isFinite(normY) || normX < 0 || normX > 1 || normY < 0 || normY > 1) {
    return null;
  }
  if (!geometry) return null;
  if (
    !Number.isFinite(geometry.displayWidth) ||
    geometry.displayWidth <= 0 ||
    !Number.isFinite(geometry.displayHeight) ||
    geometry.displayHeight <= 0
  ) {
    return null;
  }
  const turns = parseCloudDisplayRotation(geometry.rotation);
  if (turns === null) return null;
  if (
    !frameSize ||
    !Number.isFinite(frameSize.width) ||
    frameSize.width <= 0 ||
    !Number.isFinite(frameSize.height) ||
    frameSize.height <= 0
  ) {
    return null;
  }
  const point = cloudFrameInDisplaySpace(frameSize, geometry.displayWidth, geometry.displayHeight, turns)
    ? { u: normX, v: normY }
    : rotateCloudQuarterTurns(normX, normY, turns);
  return {
    x: Math.round(point.u * geometry.displayWidth) + 0,
    y: Math.round(point.v * geometry.displayHeight) + 0,
  };
}

export function createPngFrameScanner(
  onPng: (png: Uint8Array) => void,
  onError: () => void,
  maxBytes: number = MAX_LIVE_FRAME_BYTES,
): (chunk: Buffer) => void {
  let buf = Buffer.alloc(64 * 1024);
  let len = 0;
  let scan = PNG_SIGNATURE.length;

  return (chunk: Buffer) => {
    if (len + chunk.length > maxBytes + 64 * 1024) {
      onError();
      return;
    }
    if (len + chunk.length > buf.length) {
      const grown = Buffer.alloc(Math.min(maxBytes + 64 * 1024, Math.max(buf.length * 2, len + chunk.length)));
      buf.copy(grown, 0, 0, len);
      buf = grown;
    }
    chunk.copy(buf, len);
    len += chunk.length;

    for (;;) {
      if (len < PNG_SIGNATURE.length) return;
      if (!buf.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
        onError();
        return;
      }
      if (scan + 8 > len) return;
      const chunkLen = buf.readUInt32BE(scan);
      const end = scan + 12 + chunkLen;
      if (end > maxBytes) {
        onError();
        return;
      }
      if (end > len) return;
      const type = buf.toString("latin1", scan + 4, scan + 8);
      scan = end;
      if (type !== "IEND") continue;
      const frame = new Uint8Array(end);
      frame.set(buf.subarray(0, end));
      onPng(frame);
      buf.copy(buf, 0, end, len);
      len -= end;
      scan = PNG_SIGNATURE.length;
    }
  };
}

export function createH264PacketParser(
  onPayload: (payload: Buffer, isPicture: boolean) => void,
  onError: () => void,
): (chunk: Buffer) => void {
  let pending: Buffer = Buffer.alloc(0);
  let config: Buffer | null = null;
  let started = false;

  return (chunk: Buffer) => {
    pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
    while (pending.length >= H264_HEADER_BYTES) {
      const flags = pending.readBigUInt64BE(0);
      const length = pending.readUInt32BE(8);
      if (length > MAX_H264_PACKET_BYTES) {
        onError();
        return;
      }
      if (pending.length < H264_HEADER_BYTES + length) return;
      const payload = pending.subarray(H264_HEADER_BYTES, H264_HEADER_BYTES + length);
      pending = pending.subarray(H264_HEADER_BYTES + length);
      if (length === 0) continue;
      const hasStartCode =
        length >= 5 &&
        payload[0] === 0 &&
        payload[1] === 0 &&
        (payload[2] === 1 || (payload[2] === 0 && payload[3] === 1));
      if (!hasStartCode) {
        onError();
        return;
      }
      if ((flags & CONFIG_FLAG) !== 0n) {
        config = Buffer.from(payload);
        if (started) onPayload(config, false);
        continue;
      }
      if (!started) {
        if (!config || (flags & KEY_FRAME_FLAG) === 0n) continue;
        started = true;
        onPayload(config, false);
      }
      onPayload(Buffer.concat([payload, ACCESS_UNIT_DELIMITER]), true);
    }
  };
}

function isIpLiteralHostname(hostname: string): boolean {
  if (hostname.includes(":") || hostname.startsWith("[") || hostname.endsWith("]")) return true;
  if (/^\d+(?:\.\d+)*$/.test(hostname)) return true;
  if (/^0x[0-9a-f]+$/i.test(hostname)) return true;
  return false;
}

function isValidDnsHostname(hostname: string): boolean {
  if (
    hostname.length === 0 ||
    hostname.startsWith(".") ||
    hostname.endsWith(".") ||
    hostname.includes("..") ||
    isIpLiteralHostname(hostname)
  ) {
    return false;
  }
  const labels = hostname.split(".");
  return labels.length >= 2 && labels.every((label) => label.length > 0);
}

function isFirstPartyLusorHost(hostname: string): boolean {
  return hostname === "lusor.ai" || hostname.endsWith(".lusor.ai");
}

export function validateCloudStreamWsUrl(
  raw: unknown,
  apiBaseUrl: string = DEFAULT_CLOUD_API_URL,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) return null;
  if (/[\x00-\x1f\x7f\s]/.test(trimmed)) return null;
  let parsed: URL;
  let apiParsed: URL;
  try {
    parsed = new URL(trimmed);
    apiParsed = new URL(apiBaseUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "wss:") return null;
  if (apiParsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || trimmed.includes("?") || parsed.hash !== "" || trimmed.includes("#")) return null;

  const wsHost = parsed.hostname.toLowerCase();
  const apiHost = apiParsed.hostname.toLowerCase();
  if (!isValidDnsHostname(apiHost) || !isValidDnsHostname(wsHost)) return null;
  const hostAllowed = isFirstPartyLusorHost(apiHost) ? isFirstPartyLusorHost(wsHost) : wsHost === apiHost;
  if (!hostAllowed) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function hasAnnexBStartCode(payload: Uint8Array): boolean {
  if (payload.byteLength >= 5 && payload[0] === 0 && payload[1] === 0 && payload[2] === 0 && payload[3] === 1) {
    return true;
  }
  return payload.byteLength >= 4 && payload[0] === 0 && payload[1] === 0 && payload[2] === 1;
}

export function hasAnnexBParameterSet(payload: Uint8Array): boolean {
  let i = 0;
  while (i + 3 < payload.byteLength) {
    if (
      i + 4 < payload.byteLength &&
      payload[i] === 0 &&
      payload[i + 1] === 0 &&
      payload[i + 2] === 0 &&
      payload[i + 3] === 1
    ) {
      const nalType = payload[i + 4]! & 0x1f;
      if (nalType === 7 || nalType === 8) return true;
      i += 4;
      continue;
    }
    if (payload[i] === 0 && payload[i + 1] === 0 && payload[i + 2] === 1) {
      const nalType = payload[i + 3]! & 0x1f;
      if (nalType === 7 || nalType === 8) return true;
      i += 3;
      continue;
    }
    i += 1;
  }
  return false;
}

export function parseCloudRelayPackets(bytes: Uint8Array): readonly CloudRelayPacket[] | null {
  if (bytes.byteLength < H264_HEADER_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: CloudRelayPacket[] = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    if (offset + H264_HEADER_BYTES > bytes.byteLength) return null;
    const flags = view.getBigUint64(offset, false);
    const length = view.getUint32(offset + 8, false);
    if (length > MAX_H264_PACKET_BYTES) return null;
    const payloadStart = offset + H264_HEADER_BYTES;
    const payloadEnd = payloadStart + length;
    if (payloadEnd > bytes.byteLength) return null;
    const payload = bytes.subarray(payloadStart, payloadEnd);
    const isControl = (flags & CONTROL_FLAG) !== 0n;
    const isAudio = !isControl && (flags & AUDIO_FLAG) !== 0n;
    const isConfig = !isControl && !isAudio && (flags & CONFIG_FLAG) !== 0n;
    const isKeyframe = !isControl && !isAudio && (flags & KEY_FRAME_FLAG) !== 0n;
    if (isControl) {
      out.push({ kind: "control", payload, text: UTF8_DECODER.decode(payload) });
    } else if (isAudio) {
      out.push({ kind: "audio", payload });
    } else if (isConfig && !isKeyframe) {
      out.push({ kind: "config", payload });
    } else {
      out.push({ kind: "video", keyframe: isKeyframe, hasConfig: isConfig, payload });
    }
    offset = payloadEnd;
  }
  return out;
}

export interface CloudRelayH264Feeder {
  (bytes: Uint8Array): void;
  reset(): void;
}

export function createCloudRelayH264Feeder(callbacks: {
  readonly onPayload: (payload: Buffer, isPicture: boolean) => void;
  readonly onControl?: (action: string, message: Record<string, unknown>) => void;
  readonly onMalformed?: () => void;
}): CloudRelayH264Feeder {
  let config: Buffer | null = null;
  let started = false;

  const feed = (bytes: Uint8Array): void => {
    const packets = parseCloudRelayPackets(bytes);
    if (packets === null) {
      callbacks.onMalformed?.();
      return;
    }
    for (const packet of packets) {
      switch (packet.kind) {
        case "control": {
          if (packet.text.length === 0) break;
          try {
            const parsed: unknown = JSON.parse(packet.text);
            if (isRecord(parsed)) {
              const action =
                typeof parsed.action === "string"
                  ? parsed.action
                  : typeof parsed.type === "string"
                    ? parsed.type
                    : "";
              if (action === "video_stopped" || action === "live_locked") {
                started = false;
              }
              if (action.length > 0) {
                callbacks.onControl?.(action, parsed);
              }
            }
          } catch {}
          break;
        }
        case "audio":
          break;
        case "config": {
          if (packet.payload.byteLength === 0) break;
          if (!hasAnnexBStartCode(packet.payload)) {
            callbacks.onMalformed?.();
            return;
          }
          config = Buffer.from(packet.payload);
          if (started) callbacks.onPayload(config, false);
          break;
        }
        case "video": {
          if (packet.payload.byteLength === 0) break;
          if (!hasAnnexBStartCode(packet.payload)) {
            callbacks.onMalformed?.();
            return;
          }
          const inlineParamSets = packet.hasConfig || hasAnnexBParameterSet(packet.payload);
          if (!started) {
            if (!packet.keyframe) break;
            if (!config && !inlineParamSets) break;
            started = true;
            if (config && !inlineParamSets) {
              callbacks.onPayload(config, false);
            }
          }
          callbacks.onPayload(Buffer.concat([Buffer.from(packet.payload), ACCESS_UNIT_DELIMITER]), true);
          break;
        }
        default: {
          const _exhaustive: never = packet;
          void _exhaustive;
        }
      }
    }
  };

  return Object.assign(feed, {
    reset() {
      started = false;
    },
  });
}

export function decodeInlineScreenshot(
  raw: string | Uint8Array,
  maxBytes: number = MAX_LIVE_FRAME_BYTES,
): DecodedScreenshot | null {
  const cap = Math.min(MAX_LIVE_FRAME_BYTES, Math.max(1, maxBytes));
  if (raw instanceof Uint8Array) {
    const dims = parseImageDimensions(raw, cap);
    if (!dims) return null;
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return { mime: dims.mime, width: dims.width, height: dims.height, bytes: copy };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  let base64: string | null = null;
  const dataMatch = DATA_IMAGE_RE.exec(trimmed);
  if (dataMatch) {
    base64 = dataMatch[2]!.replace(/\s+/g, "");
  } else if (RAW_BASE64_IMAGE_RE.test(trimmed)) {
    base64 = trimmed.replace(/\s+/g, "");
  }
  if (!base64 || base64.length === 0) return null;
  const estimatedBytes = Math.floor((base64.length * 3) / 4);
  if (estimatedBytes > cap + 4) return null;
  const decoded = Buffer.from(base64, "base64");
  const bytes = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  const dims = parseImageDimensions(bytes, cap);
  if (!dims) return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return { mime: dims.mime, width: dims.width, height: dims.height, bytes: copy };
}

export interface FrameThrottler {
  push(bytes: Uint8Array, options?: { readonly force?: boolean }): CapturedFrame | null;
  readonly seq: number;
}

export function createFrameThrottler(options: {
  readonly minIntervalMs?: number;
  readonly maxBytes?: number;
  readonly now?: () => number;
  readonly initialSeq?: number;
  readonly onFrame?: (frame: CapturedFrame) => void;
}): FrameThrottler {
  const minIntervalMs = Math.max(0, options.minIntervalMs ?? DEFAULT_FRAME_INTERVAL_MS);
  const maxBytes = Math.min(MAX_LIVE_FRAME_BYTES, Math.max(1024, options.maxBytes ?? MAX_LIVE_FRAME_BYTES));
  const now = options.now ?? (() => Date.now());
  let seq = options.initialSeq ?? 0;
  let lastEmittedAt = Number.NEGATIVE_INFINITY;

  return {
    get seq() {
      return seq;
    },
    push(rawBytes, pushOptions) {
      const timestamp = now();
      if (!pushOptions?.force && timestamp - lastEmittedAt < minIntervalMs) return null;
      const dims = parseImageDimensions(rawBytes, maxBytes);
      if (!dims) return null;
      lastEmittedAt = timestamp;
      seq += 1;
      const copy = new Uint8Array(rawBytes.byteLength);
      copy.set(rawBytes);
      const frame: CapturedFrame = {
        seq,
        mime: dims.mime,
        width: dims.width,
        height: dims.height,
        bytes: copy,
        byteLength: copy.byteLength,
        updatedAt: timestamp,
      };
      options.onFrame?.(frame);
      return frame;
    },
  };
}

export async function discoverLocalStreamDevices(
  options: LocalDiscoveryOptions = {},
): Promise<{ readonly devices: LocalStreamDevice[]; readonly error: string | null }> {
  const env = buildAndroidExecEnv(options.env ?? process.env, options.homeDir ?? homedir());
  const execBuffer = options.execBuffer ?? defaultExecBuffer;
  const fetchFn = options.fetchFn ?? fetch;
  const platform = options.platform ?? process.platform;
  const adbPath = options.adbPath !== undefined ? options.adbPath : resolveExecutableOnPath("adb", env.PATH);

  const wdaUrls: string[] = [];
  const envWda = validateWdaUrl(env.LUSOR_WDA_URL);
  if (envWda) wdaUrls.push(envWda);
  if (!wdaUrls.includes(DEFAULT_WDA_URL)) wdaUrls.push(DEFAULT_WDA_URL);

  const errors: string[] = [];

  const adbPromise = adbPath
    ? execBuffer(adbPath, ["devices", "-l"], { env, timeout: DISCOVERY_TIMEOUT_MS, signal: options.signal })
        .then(({ stdout }) => parseAdbDevicesOutput(stdout.toString("utf8"), adbPath))
        .catch((error: unknown) => {
          if (!options.signal?.aborted) {
            errors.push(`adb: ${error instanceof Error ? error.message : String(error)}`);
          }
          return [] as LocalStreamDevice[];
        })
    : Promise.resolve<LocalStreamDevice[]>([]);

  const simctlPromise =
    platform === "darwin"
      ? execBuffer("xcrun", ["simctl", "list", "devices", "booted", "-j"], {
          env,
          timeout: DISCOVERY_TIMEOUT_MS,
          signal: options.signal,
        })
          .then(({ stdout }) => parseSimctlBootedDevices(stdout.toString("utf8")))
          .catch(() => [] as LocalStreamDevice[])
      : Promise.resolve<LocalStreamDevice[]>([]);

  const wdaPromise = Promise.all(
    wdaUrls.map(async (url): Promise<LocalStreamDevice | null> => {
      const timeoutSignal = AbortSignal.timeout(WDA_PROBE_TIMEOUT_MS);
      const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
      try {
        const response = await fetchFn(`${url}/status`, { redirect: "manual", signal });
        if (!response.ok) return null;
        const json: unknown = await response.json();
        return parseWdaStatus(url, json);
      } catch {
        return null;
      }
    }),
  ).then((items) => items.filter((item): item is LocalStreamDevice => item !== null));

  const [adbDevices, simDevices, wdaDevices] = await Promise.all([adbPromise, simctlPromise, wdaPromise]);
  return {
    devices: [...adbDevices, ...simDevices, ...wdaDevices],
    error: errors.length > 0 ? errors.join("; ") : null,
  };
}

function wdaGetJson(
  baseUrl: string,
  path: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ readonly status: number; readonly value: Record<string, unknown> | null }> {
  const safeBase = validateWdaUrl(baseUrl);
  if (!safeBase) return Promise.resolve({ status: 0, value: null });
  const url = new URL(`${safeBase}${path}`);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { readonly status: number; readonly value: Record<string, unknown> | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const request = (url.protocol === "https:" ? https : http).request(
      url,
      { method: "GET", agent: false },
      (response) => {
        const parts: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > WDA_REPLY_MAX_BYTES) {
            request.destroy();
            return;
          }
          parts.push(chunk);
        });
        response.on("end", () => {
          let value: unknown = null;
          try {
            const parsed: unknown = JSON.parse(Buffer.concat(parts).toString("utf8"));
            value = isRecord(parsed) ? parsed.value ?? null : null;
          } catch {
            value = null;
          }
          const status = response.statusCode ?? 0;
          const record = status >= 200 && status < 300 && isRecord(value) && !value.error ? value : null;
          finish({ status, value: record });
        });
        response.on("error", () => finish({ status: 0, value: null }));
        response.on("close", () => finish({ status: 0, value: null }));
      },
    );

    const onAbort = () => {
      request.destroy();
      finish({ status: 0, value: null });
    };
    const timer = setTimeout(onAbort, timeoutMs);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    request.on("error", () => finish({ status: 0, value: null }));
    request.end();
  });
}

function connectTcpWithRetry(host: string, port: number, signal: AbortSignal): Promise<net.Socket | null> {
  return new Promise((resolve) => {
    let socket: net.Socket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    const giveUp = () => {
      if (settled) return;
      settled = true;
      if (retryTimer) clearTimeout(retryTimer);
      clearTimeout(deadline);
      signal.removeEventListener("abort", giveUp);
      socket?.destroy();
      resolve(null);
    };

    const deadline = setTimeout(giveUp, CONNECT_TIMEOUT_MS);
    const attempt = () => {
      if (settled || signal.aborted) return giveUp();
      socket = net.connect({ host, port });
      socket.once("connect", () => {
        if (settled) {
          socket?.destroy();
          return;
        }
        settled = true;
        clearTimeout(deadline);
        signal.removeEventListener("abort", giveUp);
        socket?.removeAllListeners("error");
        resolve(socket);
      });
      socket.once("error", () => {
        socket?.destroy();
        if (!settled && !signal.aborted) {
          retryTimer = setTimeout(attempt, CONNECT_RETRY_MS);
        }
      });
    };

    if (signal.aborted) {
      giveUp();
      return;
    }
    signal.addEventListener("abort", giveUp, { once: true });
    attempt();
  });
}

function killDecoder(child: ChildProcess): void {
  child.stdin?.destroy();
  child.stdout?.destroy();
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const force = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {}
  }, DECODER_KILL_MS);
  force.unref?.();
  child.once("exit", () => clearTimeout(force));
}

function streamEmulatorGrpc(
  grpc: EmulatorGrpcTarget,
  signal: AbortSignal,
  pushFrame: (bytes: Uint8Array) => void,
  maxBytes: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    let streamed = false;
    let settled = false;
    const client = http2.connect(`http://127.0.0.1:${grpc.port}`);
    let call: http2.ClientHttp2Stream | null = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", finish);
      try {
        call?.close();
      } catch {}
      try {
        client.close();
        client.destroy();
      } catch {}
      resolve(streamed);
    };

    signal.addEventListener("abort", finish, { once: true });
    client.on("error", finish);

    const headers: http2.OutgoingHttpHeaders = {
      ":method": "POST",
      ":path": "/android.emulation.control.EmulatorController/streamScreenshot",
      "content-type": "application/grpc",
      te: "trailers",
      ...(grpc.token ? { authorization: `Bearer ${grpc.token}` } : {}),
    };

    call = client.request(headers);
    call.end(buildEmulatorScreenshotRequest(EMULATOR_WIDTH));

    let pending: Buffer = Buffer.alloc(0);
    const maxPending = maxBytes + 64 * 1024;
    call.on("data", (chunk: Buffer) => {
      if (settled || signal.aborted) return;
      if (pending.length + chunk.length > maxPending) {
        finish();
        return;
      }
      pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
      while (pending.length >= 5) {
        const msgLen = pending.readUInt32BE(1);
        if (msgLen > maxPending) {
          finish();
          return;
        }
        if (pending.length < 5 + msgLen) break;
        const imageBytes = extractProtobufImageField(pending.subarray(5, 5 + msgLen));
        pending = pending.subarray(5 + msgLen);
        if (imageBytes && parseImageDimensions(imageBytes, maxBytes)) {
          streamed = true;
          pushFrame(imageBytes);
        }
      }
    });
    call.on("close", finish);
    call.on("error", finish);
  });
}

async function captureWdaScreenshot(baseUrl: string, signal: AbortSignal, maxBytes: number): Promise<Uint8Array | null> {
  const safeBase = validateWdaUrl(baseUrl);
  if (!safeBase || signal.aborted) return null;
  const timeoutSignal = AbortSignal.timeout(SHOT_TIMEOUT_MS);
  const combined = AbortSignal.any([signal, timeoutSignal]);
  try {
    const response = await fetch(`${safeBase}/vision/screenshot`, { redirect: "manual", signal: combined });
    if (!response.ok) return null;
    const lenHeader = Number(response.headers.get("content-length") ?? 0);
    if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    return parseImageDimensions(bytes, maxBytes) ? bytes : null;
  } catch {
    return null;
  }
}

// INVARIANT: WDA H.264 attachment is strictly read-only so Roam never starts or stops another process's capture.
async function streamWdaH264(
  wdaUrl: string,
  env: Readonly<Record<string, string | undefined>>,
  signal: AbortSignal,
  pushFrame: (bytes: Uint8Array) => void,
  maxBytes: number,
): Promise<boolean> {
  const ffmpegPath = resolveExecutableOnPath("ffmpeg", env.PATH);
  if (!ffmpegPath || signal.aborted) return false;

  const broadcastPort = envPort(env, "LUSOR_WDA_VIDEO_PORT", 9300);
  const screenshotPort = envPort(env, "LUSOR_WDA_SCREENSHOT_VIDEO_PORT", 9302);

  const runPreview = async (port: number, silentMs: number): Promise<boolean> => {
    const host = new URL(wdaUrl).hostname.replace(/^\[|\]$/g, "");
    const child = spawn(ffmpegPath, [...DECODER_ARGS], { stdio: ["pipe", "pipe", "ignore"], env });
    const localAbort = new AbortController();
    let streamed = false;
    let settled = false;
    let tcp: net.Socket | null = null;
    let lastData = Date.now();
    let unanswered = 0;
    let unansweredSince = 0;
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const finish = () => {
      if (settled) return;
      settled = true;
      localAbort.abort();
      signal.removeEventListener("abort", finish);
      clearTimeout(firstFrameTimer);
      clearInterval(watchTimer);
      tcp?.destroy();
      killDecoder(child);
      resolveDone();
    };

    signal.addEventListener("abort", finish, { once: true });
    const firstFrameTimer = setTimeout(finish, FIRST_FRAME_TIMEOUT_MS);
    const watchTimer = setInterval(() => {
      const now = Date.now();
      const stalled = unanswered >= 2 && now - unansweredSince > DECODER_STALL_MS;
      const silent = streamed && silentMs > 0 && now - lastData > silentMs;
      if (signal.aborted || stalled || silent) finish();
    }, 500);

    child.on("error", finish);
    child.on("exit", finish);
    child.stdin?.on("error", finish);
    child.stdout?.on(
      "data",
      createPngFrameScanner(
        (png) => {
          if (settled || signal.aborted) return;
          if (!streamed) {
            streamed = true;
            clearTimeout(firstFrameTimer);
          }
          unanswered = 0;
          pushFrame(png);
        },
        finish,
        maxBytes,
      ),
    );

    const feed = (payload: Buffer, isPicture: boolean) => {
      if (settled || signal.aborted || !child.stdin) return;
      if (isPicture && unanswered++ === 0) unansweredSince = Date.now();
      if (!child.stdin.write(payload) && tcp && !tcp.isPaused()) {
        tcp.pause();
        child.stdin.once("drain", () => tcp?.resume());
      }
    };

    tcp = await connectTcpWithRetry(host, port, localAbort.signal);
    if (!tcp || settled || signal.aborted) {
      tcp?.destroy();
      finish();
    } else {
      const parsePackets = createH264PacketParser(feed, finish);
      lastData = Date.now();
      tcp.setNoDelay(true);
      tcp.on("data", (chunk: Buffer) => {
        lastData = Date.now();
        parsePackets(chunk);
      });
      tcp.on("error", finish);
      tcp.on("close", finish);
    }

    await done;
    return streamed;
  };

  const broadcast = await wdaGetJson(wdaUrl, "/stream", WDA_STATUS_TIMEOUT_MS, signal);
  if (broadcast.value?.state === "broadcasting" && !signal.aborted) {
    if (await runPreview(broadcastPort, 0)) return true;
  }
  if (signal.aborted) return false;

  const screenshot = await wdaGetJson(wdaUrl, "/stream/screenshot", WDA_STATUS_TIMEOUT_MS, signal);
  if (screenshot.value?.state === "capturing" && !signal.aborted) {
    return await runPreview(screenshotPort, SCREENSHOT_SILENT_MS);
  }
  return false;
}

export function startLocalFrameStream(
  device: LocalStreamDevice,
  options: LocalStreamOptions,
): LocalStreamHandle {
  const controller = new AbortController();
  const signal = controller.signal;
  const maxBytes = Math.min(MAX_LIVE_FRAME_BYTES, options.maxBytes ?? MAX_LIVE_FRAME_BYTES);
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_FRAME_INTERVAL_MS;
  const env = buildAndroidExecEnv(options.env ?? process.env, options.homeDir ?? homedir());

  const onParentAbort = () => controller.abort();
  if (options.signal.aborted) {
    controller.abort();
  } else {
    options.signal.addEventListener("abort", onParentAbort, { once: true });
  }

  let hasEmitted = false;
  const throttler = createFrameThrottler({
    minIntervalMs,
    maxBytes,
    onFrame: (frame) => {
      if (signal.aborted) return;
      if (!hasEmitted) {
        hasEmitted = true;
        options.onStatus?.("streaming", null);
      }
      options.onFrame(frame);
    },
  });

  const emitRaw = (raw: Uint8Array) => {
    if (signal.aborted) return;
    throttler.push(raw);
  };

  const run = async (): Promise<void> => {
    if (signal.aborted) return;
    options.onStatus?.("connecting", null);

    try {
      if (device.route === "adb") {
        const serial = device.serial ?? device.id;
        if (!SERIAL_RE.test(serial)) {
          options.onStatus?.("error", "Invalid Android device serial.");
          return;
        }
        const adbPath = device.adbPath ?? resolveExecutableOnPath("adb", env.PATH);
        if (!adbPath) {
          options.onStatus?.("error", "Android adb was not found on PATH.");
          return;
        }

        if (EMULATOR_SERIAL_RE.test(serial)) {
          const grpc = findEmulatorGrpcTarget(serial, { homeDir: options.homeDir, env });
          if (grpc && !signal.aborted) {
            await streamEmulatorGrpc(grpc, signal, emitRaw, maxBytes);
            if (signal.aborted) return;
          }
        }

        let misses = 0;
        while (!signal.aborted) {
          const startedAt = Date.now();
          try {
            const { stdout } = await defaultExecBuffer(adbPath, ["-s", serial, "exec-out", "screencap", "-p"], {
              env,
              timeout: SHOT_TIMEOUT_MS,
              signal,
              maxBuffer: maxBytes + 1024,
            });
            if (signal.aborted) return;
            if (parseImageDimensions(stdout, maxBytes)) {
              misses = 0;
              emitRaw(stdout);
            } else {
              misses += 1;
            }
          } catch {
            if (signal.aborted) return;
            misses += 1;
          }
          if (misses >= MAX_CONSECUTIVE_MISSES) {
            options.onStatus?.(
              "error",
              `Could not read screenshots from ${device.name}. Check that it is unlocked and connected.`,
            );
            return;
          }
          const elapsed = Date.now() - startedAt;
          const waitMs = misses > 0 ? 1_000 : Math.max(0, minIntervalMs - elapsed);
          await sleep(waitMs, signal);
        }
        return;
      }

      if (device.route === "simctl") {
        const udid = device.udid ?? device.id.replace(/^sim:/, "");
        if (!SIMCTL_UDID_RE.test(udid)) {
          options.onStatus?.("error", "Invalid iOS Simulator identifier.");
          return;
        }
        const tempDir = await mkdtemp(join(tmpdir(), "lusor-simctl-"));
        const framePath = join(tempDir, "frame.jpg");
        try {
          await chmod(tempDir, 0o700).catch(() => {});
          let misses = 0;
          while (!signal.aborted) {
            const startedAt = Date.now();
            try {
              await defaultExecBuffer(
                "xcrun",
                ["simctl", "io", udid, "screenshot", "--type=jpeg", framePath],
                { env, timeout: SHOT_TIMEOUT_MS, signal, maxBuffer: 64 * 1024 },
              );
              if (signal.aborted) return;
              const info = await stat(framePath);
              if (info.isFile() && info.size > 0 && info.size <= maxBytes) {
                const bytes = await readFile(framePath);
                if (signal.aborted) return;
                if (parseImageDimensions(bytes, maxBytes)) {
                  misses = 0;
                  emitRaw(bytes);
                } else {
                  misses += 1;
                }
              } else {
                misses += 1;
              }
            } catch {
              if (signal.aborted) return;
              misses += 1;
            } finally {
              await rm(framePath, { force: true }).catch(() => {});
            }
            if (misses >= MAX_CONSECUTIVE_MISSES) {
              options.onStatus?.(
                "error",
                `Could not read screenshots from ${device.name}. Check that the iOS Simulator is still booted.`,
              );
              return;
            }
            const elapsed = Date.now() - startedAt;
            const waitMs = misses > 0 ? 1_000 : Math.max(0, minIntervalMs - elapsed);
            await sleep(waitMs, signal);
          }
        } finally {
          await rm(tempDir, { recursive: true, force: true }).catch(() => {});
        }
        return;
      }

      if (device.route === "wda") {
        const safeUrl = validateWdaUrl(device.wdaUrl ?? device.id);
        if (!safeUrl) {
          options.onStatus?.("error", "Invalid WebDriverAgent runner URL.");
          return;
        }
        await streamWdaH264(safeUrl, env, signal, emitRaw, maxBytes);
        if (signal.aborted) return;

        let misses = 0;
        while (!signal.aborted) {
          const startedAt = Date.now();
          const png = await captureWdaScreenshot(safeUrl, signal, maxBytes);
          if (signal.aborted) return;
          if (png) {
            misses = 0;
            emitRaw(png);
          } else {
            misses += 1;
          }
          if (misses >= MAX_CONSECUTIVE_MISSES) {
            options.onStatus?.(
              "error",
              `Could not read screenshots from ${device.name}. Check that the WebDriverAgent runner is reachable.`,
            );
            return;
          }
          const elapsed = Date.now() - startedAt;
          const waitMs = misses > 0 ? 1_000 : Math.max(0, minIntervalMs - elapsed);
          await sleep(waitMs, signal);
        }
      }
    } finally {
      options.signal.removeEventListener("abort", onParentAbort);
    }
  };

  const done = run();

  return {
    done,
    async stop() {
      controller.abort();
      await done.catch(() => {});
    },
  };
}

export async function queryLocalScreenSize(
  device: LocalStreamDevice,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly homeDir?: string;
    readonly signal?: AbortSignal;
  } = {},
): Promise<Size2D | null> {
  const env = buildAndroidExecEnv(options.env ?? process.env, options.homeDir ?? homedir());
  if (device.route === "adb") {
    const serial = device.serial ?? device.id;
    const adbPath = device.adbPath ?? resolveExecutableOnPath("adb", env.PATH);
    if (!adbPath || !SERIAL_RE.test(serial)) return null;
    try {
      const { stdout } = await defaultExecBuffer(adbPath, ["-s", serial, "shell", "wm", "size"], {
        env,
        timeout: 10_000,
        signal: options.signal,
      });
      const text = stdout.toString("utf8");
      const match = /Override size:\s*(\d+)x(\d+)/.exec(text) ?? /Physical size:\s*(\d+)x(\d+)/.exec(text);
      if (!match) return null;
      const width = Number(match[1]);
      const height = Number(match[2]);
      return width > 0 && height > 0 ? { width, height } : null;
    } catch {
      return null;
    }
  }
  if (device.route === "wda") {
    const safeUrl = validateWdaUrl(device.wdaUrl ?? device.id);
    if (!safeUrl) return null;
    const timeoutSignal = AbortSignal.timeout(10_000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    try {
      const response = await fetch(`${safeUrl}/state`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        redirect: "manual",
        signal,
      });
      if (!response.ok) return null;
      const json: unknown = await response.json();
      if (!isRecord(json) || !isRecord(json.device_context) || !isRecord(json.device_context.screen_bounds)) {
        return null;
      }
      const bounds = json.device_context.screen_bounds;
      const width = typeof bounds.width === "number" ? bounds.width : 0;
      const height = typeof bounds.height === "number" ? bounds.height : 0;
      return width > 0 && height > 0 ? { width, height } : null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function sendLocalTap(
  device: LocalStreamDevice,
  normalizedX: number,
  normalizedY: number,
  options: {
    readonly deviceSize: Size2D;
    readonly frameSize?: Size2D | null;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly homeDir?: string;
    readonly signal?: AbortSignal;
  },
): Promise<void> {
  if (device.route === "simctl") {
    throw new Error("Touch input on iOS Simulators requires connecting the Lusor WebDriverAgent runner.");
  }
  const coords = mapNormalizedPointToDevice(normalizedX, normalizedY, options.deviceSize, options.frameSize);
  if (!coords) {
    throw new Error("Tap coordinates are out of range or the phone screen size is not ready yet.");
  }
  const env = buildAndroidExecEnv(options.env ?? process.env, options.homeDir ?? homedir());
  if (device.route === "adb") {
    const serial = device.serial ?? device.id;
    const adbPath = device.adbPath ?? resolveExecutableOnPath("adb", env.PATH);
    if (!adbPath || !SERIAL_RE.test(serial)) {
      throw new Error("Android adb is unavailable for this device.");
    }
    await defaultExecBuffer(
      adbPath,
      ["-s", serial, "shell", "input", "tap", String(coords.x), String(coords.y)],
      { env, timeout: WDA_CONTROL_TIMEOUT_MS, signal: options.signal },
    );
    return;
  }
  if (device.route === "wda") {
    const safeUrl = validateWdaUrl(device.wdaUrl ?? device.id);
    if (!safeUrl) throw new Error("Invalid WebDriverAgent runner URL.");
    const timeoutSignal = AbortSignal.timeout(WDA_CONTROL_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    const response = await fetch(`${safeUrl}/gestures/tap`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rect: `{{${coords.x},${coords.y}},{0,0}}`, count: 1, long_press: false }),
      redirect: "manual",
      signal,
    });
    if (!response.ok) {
      throw new Error(`WebDriverAgent tap failed with HTTP ${response.status}.`);
    }
  }
}

export async function sendLocalKey(
  device: LocalStreamDevice,
  key: LocalNavKey,
  options: {
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly homeDir?: string;
    readonly signal?: AbortSignal;
  } = {},
): Promise<void> {
  if (device.route === "simctl") {
    throw new Error("Navigation buttons on iOS Simulators require connecting the Lusor WebDriverAgent runner.");
  }
  const env = buildAndroidExecEnv(options.env ?? process.env, options.homeDir ?? homedir());
  if (device.route === "adb") {
    const serial = device.serial ?? device.id;
    const adbPath = device.adbPath ?? resolveExecutableOnPath("adb", env.PATH);
    if (!adbPath || !SERIAL_RE.test(serial)) {
      throw new Error("Android adb is unavailable for this device.");
    }
    await defaultExecBuffer(
      adbPath,
      ["-s", serial, "shell", "input", "keyevent", String(ADB_KEYCODES[key])],
      { env, timeout: WDA_CONTROL_TIMEOUT_MS, signal: options.signal },
    );
    return;
  }
  if (device.route === "wda") {
    const safeUrl = validateWdaUrl(device.wdaUrl ?? device.id);
    if (!safeUrl) throw new Error("Invalid WebDriverAgent runner URL.");
    const timeoutSignal = AbortSignal.timeout(WDA_CONTROL_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
    const response = await fetch(`${safeUrl}/inputs/key`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: WDA_KEYS[key] }),
      redirect: "manual",
      signal,
    });
    if (!response.ok) {
      throw new Error(`WebDriverAgent key action failed with HTTP ${response.status}.`);
    }
  }
}

function parseJsonSafe(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isCloudLiveViewEnded(status: number, body: unknown): boolean {
  if (status === 401 || status === 403 || status === 404 || status === 410) return true;
  if (isRecord(body) && typeof body.error === "string") {
    return (
      body.error === "live_view_ended" ||
      body.error === "invalid_token" ||
      body.error === "session_ended" ||
      body.error === "unauthorized" ||
      body.error === "forbidden"
    );
  }
  return false;
}

function retryDelayFromHeaders(headers: Headers, fallbackMs: number): number {
  const raw = headers.get("retry-after");
  if (!raw) return fallbackMs;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1_000, 2_000);
  }
  return fallbackMs;
}

type CloudDecoderFailureReason = "spawn_error" | "exit" | "stdin_error" | "invalid_png";

interface CloudH264Decoder {
  write(payload: Buffer, isPicture: boolean): void;
  setGeometry(nextGeometry: CloudDisplayGeometry | null): void;
  clearGeometry(): void;
  isStalled(now: number): boolean;
  close(): void;
}

function createCloudH264Decoder(options: {
  readonly ffmpegPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly spawnFn: typeof spawn;
  readonly maxBytes: number;
  readonly onFrame: (png: Uint8Array, geometry: CloudDisplayGeometry | null, force: boolean) => boolean;
  readonly onFailure: (reason: CloudDecoderFailureReason) => void;
  readonly onRestart?: () => void;
}): CloudH264Decoder {
  let closed = false;
  let generation = 0;
  let child: ChildProcess | null = null;
  let geometry: CloudDisplayGeometry | null = null;
  let hadPictureInput = false;
  let readyForGeometry = false;
  let forceNextFrameEmit = false;
  let unanswered = 0;
  let unansweredSince = 0;

  const spawnCurrent = (): void => {
    if (closed) return;
    const gen = ++generation;
    const prev = child;
    child = null;
    if (prev !== null) {
      killDecoder(prev);
    }
    hadPictureInput = false;
    readyForGeometry = false;
    unanswered = 0;
    unansweredSince = 0;

    let nextChild: ChildProcess;
    try {
      nextChild = options.spawnFn(options.ffmpegPath, [...DECODER_ARGS], {
        stdio: ["pipe", "pipe", "ignore"],
        env: options.env,
      });
    } catch {
      options.onFailure("spawn_error");
      return;
    }
    child = nextChild;

    nextChild.on("error", () => {
      if (closed || gen !== generation) return;
      options.onFailure("spawn_error");
    });
    nextChild.on("exit", () => {
      if (closed || gen !== generation) return;
      options.onFailure("exit");
    });
    nextChild.stdin?.on("error", () => {
      if (closed || gen !== generation) return;
      options.onFailure("stdin_error");
    });
    nextChild.stdout?.on(
      "data",
      createPngFrameScanner(
        (png) => {
          if (closed || gen !== generation) return;
          unanswered = 0;
          const frameGeometry = geometry !== null && readyForGeometry ? geometry : null;
          const emitted = options.onFrame(png, frameGeometry, frameGeometry !== null && forceNextFrameEmit);
          if (emitted && frameGeometry !== null) {
            forceNextFrameEmit = false;
          }
        },
        () => {
          if (closed || gen !== generation) return;
          options.onFailure("invalid_png");
        },
        options.maxBytes,
      ),
    );
  };

  spawnCurrent();

  return {
    write(payload, isPicture) {
      if (closed || child === null || !child.stdin || child.stdin.destroyed) return;
      const gen = generation;
      if (isPicture) {
        hadPictureInput = true;
        readyForGeometry = geometry !== null;
        if (unanswered++ === 0) unansweredSince = Date.now();
      }
      try {
        child.stdin.write(payload);
      } catch {
        if (!closed && gen === generation) {
          options.onFailure("stdin_error");
        }
      }
    },
    setGeometry(nextGeometry) {
      if (closed) return;
      const changed = !sameCloudDisplayGeometry(geometry, nextGeometry);
      geometry = nextGeometry;
      if (!changed) return;
      // INVARIANT: Restart ffmpeg on format/rotation changes after pictures have been fed so queued pre-rotation output can never be stamped with new geometry.
      if (hadPictureInput) {
        options.onRestart?.();
        spawnCurrent();
      } else {
        readyForGeometry = false;
      }
      forceNextFrameEmit = nextGeometry !== null;
    },
    clearGeometry() {
      if (closed) return;
      geometry = null;
      readyForGeometry = false;
      forceNextFrameEmit = false;
      if (hadPictureInput) {
        options.onRestart?.();
        spawnCurrent();
      }
    },
    isStalled(now) {
      return !closed && unanswered >= 2 && now - unansweredSince > DECODER_STALL_MS;
    },
    close() {
      if (closed) return;
      closed = true;
      generation += 1;
      const prev = child;
      child = null;
      if (prev !== null) {
        killDecoder(prev);
      }
    },
  };
}

export function startCloudFrameStream(options: CloudStreamOptions): LocalStreamHandle {
  const controller = new AbortController();
  const signal = controller.signal;
  const maxBytes = Math.min(MAX_LIVE_FRAME_BYTES, Math.max(1024, options.maxBytes ?? MAX_LIVE_FRAME_BYTES));
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_FRAME_INTERVAL_MS;
  const requestTimeoutMs = Math.max(10, options.requestTimeoutMs ?? CLOUD_REQUEST_TIMEOUT_MS);
  const fetchFn = options.fetchFn ?? fetch;
  const WebSocketCtor = options.webSocketCtor ?? WebSocket;
  const validateWsUrl = options.validateWsUrl ?? validateCloudStreamWsUrl;
  const spawnFn = options.spawnFn ?? spawn;
  const fallbackDelayMs = Math.max(0, options.fallbackDelayMs ?? CLOUD_FALLBACK_DELAY_MS);
  const fallbackPollMs = Math.max(10, options.fallbackPollMs ?? CLOUD_FALLBACK_POLL_MS);
  const fallbackMaxAttempts = Math.max(1, Math.floor(options.fallbackMaxAttempts ?? CLOUD_FALLBACK_MAX_ATTEMPTS));
  const fallbackMaxDurationMs = Math.max(10, options.fallbackMaxDurationMs ?? CLOUD_FALLBACK_MAX_DURATION_MS);
  const fallbackLivenessIntervalMs = Math.max(
    10,
    options.fallbackLivenessIntervalMs ?? CLOUD_FALLBACK_LIVENESS_INTERVAL_MS,
  );
  const expectedDeviceId =
    typeof options.expectedDeviceId === "string" && options.expectedDeviceId.trim().length > 0
      ? options.expectedDeviceId.trim()
      : null;
  const isTaskActive = options.isTaskActive;
  const env = buildAndroidExecEnv(options.env ?? process.env, options.homeDir ?? homedir());

  const onParentAbort = () => controller.abort();

  let hasEmitted = false;
  let confirmedDeviceId: string | null = null;
  let lastLiveViewConfirmedAt = 0;
  let pendingFrameGeometry: CloudDisplayGeometry | null = null;
  const throttler = createFrameThrottler({
    minIntervalMs,
    maxBytes,
    onFrame: (frame) => {
      if (signal.aborted || confirmedDeviceId === null) return;
      if (!hasEmitted) {
        hasEmitted = true;
        options.onStatus?.("streaming", null);
      }
      options.onFrame({ ...frame, deviceId: confirmedDeviceId, geometry: pendingFrameGeometry });
    },
  });

  const emitRaw = (
    raw: Uint8Array,
    deviceId: string,
    geometry: CloudDisplayGeometry | null = null,
    force = false,
  ): boolean => {
    if (signal.aborted || deviceId.trim().length === 0) return false;
    confirmedDeviceId = deviceId;
    pendingFrameGeometry = geometry;
    try {
      return throttler.push(raw, force ? { force: true } : undefined) !== null;
    } finally {
      pendingFrameGeometry = null;
    }
  };

  const taskStillActive = (): boolean => !signal.aborted && (isTaskActive === undefined || isTaskActive());

  const run = async (): Promise<void> => {
    if (options.signal.aborted) {
      controller.abort();
      return;
    }
    options.signal.addEventListener("abort", onParentAbort, { once: true });
    try {
      if (signal.aborted) return;
      const token = extractLiveViewToken(options.liveViewUrl);
      if (!token) {
        options.onStatus?.("error", "Invalid Lusor Cloud Live View link.");
        return;
      }

      let apiBaseUrl: string;
      try {
        apiBaseUrl = validateCloudBaseUrl(options.apiUrl !== undefined ? options.apiUrl : DEFAULT_CLOUD_API_URL);
      } catch {
        options.onStatus?.("error", "Invalid Lusor Cloud API URL.");
        return;
      }

      let activeTicket: string | undefined;
      const redact = (text: string): string => {
        let clean = sanitizeSecret(text, token);
        if (activeTicket) clean = sanitizeSecret(clean, activeTicket);
        clean = clean.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
        clean = clean.replace(/lus_[A-Za-z0-9_-]+/g, "[REDACTED]");
        return clean;
      };

    const checkLiveViewStillActive = async (
      deviceId: string,
      timeoutMs: number = requestTimeoutMs,
    ): Promise<"active" | "ended" | "error"> => {
      if (signal.aborted || timeoutMs <= 0) return "ended";
      const reqSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.min(requestTimeoutMs, timeoutMs))]);
      try {
        const response = await fetchFn(`${apiBaseUrl}/v1/live-view`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          redirect: "manual",
          signal: reqSignal,
        });
        if (
          response.redirected ||
          response.type === "opaqueredirect" ||
          (response.status >= 300 && response.status < 400)
        ) {
          await response.body?.cancel().catch(() => {});
          return "ended";
        }
        const raw = await response.text();
        const body = parseJsonSafe(raw);
        if (isCloudLiveViewEnded(response.status, body)) {
          return "ended";
        }
        if (!response.ok) {
          return "error";
        }
        const data = isRecord(body) && isRecord(body.data) ? body.data : null;
        const confirmed = typeof data?.deviceId === "string" ? data.deviceId.trim() : "";
        if (!confirmed || confirmed !== deviceId) {
          return "ended";
        }
        return "active";
      } catch {
        return signal.aborted || reqSignal.aborted ? "ended" : "error";
      }
    };

    const runFallbackPoll = async (args: {
      readonly waitFirst: boolean;
      readonly recheckLiveViewFirst: boolean;
      readonly deviceId: string;
      readonly initialAttempts?: number;
      readonly deadlineAt?: number | null;
    }): Promise<void> => {
      const { waitFirst, deviceId } = args;
      if (!options.fetchFallbackScreenshot || signal.aborted || deviceId.trim().length === 0) return;
      if (!taskStillActive()) {
        options.onStatus?.("idle", null);
        return;
      }
      confirmedDeviceId = deviceId;
      const fallbackStartedAt = Date.now();
      const fallbackDeadlineAt = args.deadlineAt ?? fallbackStartedAt + fallbackMaxDurationMs;
      let needsLiveViewCheck = args.recheckLiveViewFirst;
      if (waitFirst) {
        const remainingBeforeWait = Math.max(0, fallbackDeadlineAt - Date.now());
        if (remainingBeforeWait <= 0) {
          options.onStatus?.("idle", null);
          return;
        }
        await sleep(Math.min(fallbackPollMs, remainingBeforeWait), signal);
      }
      let attempts = Math.max(0, Math.floor(args.initialAttempts ?? 0));
      let misses = 0;
      while (!signal.aborted) {
        if (!taskStillActive()) {
          options.onStatus?.("idle", null);
          return;
        }
        const remainingBeforeCheck = fallbackDeadlineAt - Date.now();
        if (attempts >= fallbackMaxAttempts || remainingBeforeCheck <= 0) {
          options.onStatus?.("idle", null);
          return;
        }
        if (needsLiveViewCheck || Date.now() - lastLiveViewConfirmedAt >= fallbackLivenessIntervalMs) {
          const liveness = await checkLiveViewStillActive(deviceId, remainingBeforeCheck);
          if (signal.aborted) return;
          if (liveness !== "active") {
            options.onStatus?.("idle", null);
            return;
          }
          lastLiveViewConfirmedAt = Date.now();
          needsLiveViewCheck = false;
          if (!taskStillActive()) {
            options.onStatus?.("idle", null);
            return;
          }
        }
        const shotBudgetMs = fallbackDeadlineAt - Date.now();
        if (shotBudgetMs <= 0) {
          options.onStatus?.("idle", null);
          return;
        }
        const startedAt = Date.now();
        attempts += 1;
        const shotSignal = AbortSignal.any([signal, AbortSignal.timeout(shotBudgetMs)]);
        let captured: Uint8Array | null = null;
        try {
          captured = await options.fetchFallbackScreenshot(shotSignal, deviceId);
        } catch {
          captured = null;
        }
        if (signal.aborted) return;
        if (!taskStillActive()) {
          options.onStatus?.("idle", null);
          return;
        }
        if (captured && parseImageDimensions(captured, maxBytes)) {
          misses = 0;
          emitRaw(captured, deviceId);
        } else {
          misses += 1;
        }
        if (misses >= MAX_CONSECUTIVE_MISSES) {
          options.onStatus?.("idle", null);
          return;
        }
        const remainingAfterShot = Math.max(0, fallbackDeadlineAt - Date.now());
        if (attempts >= fallbackMaxAttempts || remainingAfterShot <= 0) {
          options.onStatus?.("idle", null);
          return;
        }
        const elapsed = Date.now() - startedAt;
        await sleep(Math.min(Math.max(0, fallbackPollMs - elapsed), remainingAfterShot), signal);
      }
    };

    options.onStatus?.("connecting", null);

    try {
      let meta: CloudStreamMeta | null = null;
      for (let attempt = 1; attempt <= CLOUD_LIVE_VIEW_RETRY_ATTEMPTS; attempt++) {
        if (signal.aborted) return;
        if (!taskStillActive()) {
          options.onStatus?.("idle", null);
          return;
        }
        const reqSignal = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
        let response: Response;
        let rawBodyText: string;
        try {
          response = await fetchFn(`${apiBaseUrl}/v1/live-view`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              accept: "application/json",
            },
            redirect: "manual",
            signal: reqSignal,
          });
          if (
            response.redirected ||
            response.type === "opaqueredirect" ||
            (response.status >= 300 && response.status < 400)
          ) {
            await response.body?.cancel().catch(() => {});
            options.onStatus?.("error", "Refused redirect while opening Lusor Cloud Live View.");
            return;
          }
          rawBodyText = await response.text();
        } catch (error) {
          if (signal.aborted) return;
          if (attempt < CLOUD_LIVE_VIEW_RETRY_ATTEMPTS) {
            await sleep(CLOUD_LIVE_VIEW_RETRY_BASE_MS * attempt, signal);
            continue;
          }
          const detail = error instanceof Error ? error.message : String(error);
          options.onStatus?.("error", redact(`Could not open Lusor Cloud Live View: ${detail}`));
          return;
        }
        const body = parseJsonSafe(rawBodyText);
        if (response.status === 503 && attempt < CLOUD_LIVE_VIEW_RETRY_ATTEMPTS) {
          const waitMs = retryDelayFromHeaders(response.headers, CLOUD_LIVE_VIEW_RETRY_BASE_MS * attempt);
          await sleep(waitMs, signal);
          continue;
        }
        if (isCloudLiveViewEnded(response.status, body)) {
          options.onStatus?.("idle", null);
          return;
        }
        if (!response.ok) {
          options.onStatus?.("error", `Lusor Cloud Live View failed with HTTP ${response.status}.`);
          return;
        }
        const data = isRecord(body) && isRecord(body.data) ? body.data : null;
        const sessionId = typeof data?.sessionId === "string" ? data.sessionId.trim() : "";
        const deviceId = typeof data?.deviceId === "string" ? data.deviceId.trim() : "";
        const workspaceId = typeof data?.workspaceId === "string" ? data.workspaceId.trim() : "";
        if (!sessionId || !deviceId || !workspaceId) {
          options.onStatus?.("error", "Lusor Cloud Live View returned an incomplete session payload.");
          return;
        }
        meta = { sessionId, deviceId, workspaceId };
        lastLiveViewConfirmedAt = Date.now();
        break;
      }

      if (!meta || signal.aborted) return;
      options.onMeta?.(meta);
      if (expectedDeviceId !== null && meta.deviceId !== expectedDeviceId) {
        options.onStatus?.("idle", null);
        return;
      }
      confirmedDeviceId = meta.deviceId;

      const ffmpegPath = options.spawnFn
        ? (resolveExecutableOnPath("ffmpeg", env.PATH) ?? "ffmpeg")
        : resolveExecutableOnPath("ffmpeg", env.PATH);
      if (!ffmpegPath) {
        if (options.fetchFallbackScreenshot) {
          await runFallbackPoll({ waitFirst: false, recheckLiveViewFirst: false, deviceId: meta.deviceId });
          return;
        }
        options.onStatus?.("error", "ffmpeg is required for live Cloud video streaming.");
        return;
      }

      const ticketUrl = `${apiBaseUrl}/v1/workspaces/${encodeURIComponent(meta.workspaceId)}/devices/${encodeURIComponent(meta.deviceId)}/stream/ticket?workspaceId=${encodeURIComponent(meta.workspaceId)}`;
      const ticketSignal = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
      let ticketResponse: Response;
      let ticketRawText: string;
      try {
        ticketResponse = await fetchFn(ticketUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ viewer_id: `pi-roam-${randomUUID()}` }),
          redirect: "manual",
          signal: ticketSignal,
        });
        if (
          ticketResponse.redirected ||
          ticketResponse.type === "opaqueredirect" ||
          (ticketResponse.status >= 300 && ticketResponse.status < 400)
        ) {
          await ticketResponse.body?.cancel().catch(() => {});
          options.onStatus?.("error", "Refused redirect while starting Lusor Cloud video stream.");
          return;
        }
        ticketRawText = await ticketResponse.text();
      } catch (error) {
        if (signal.aborted) return;
        if (options.fetchFallbackScreenshot) {
          await runFallbackPoll({ waitFirst: false, recheckLiveViewFirst: false, deviceId: meta.deviceId });
          return;
        }
        const detail = error instanceof Error ? error.message : String(error);
        options.onStatus?.("error", redact(`Could not start Lusor Cloud video stream: ${detail}`));
        return;
      }
      const ticketBody = parseJsonSafe(ticketRawText);
      if (isCloudLiveViewEnded(ticketResponse.status, ticketBody)) {
        options.onStatus?.("idle", null);
        return;
      }
      if (!ticketResponse.ok) {
        if (options.fetchFallbackScreenshot) {
          await runFallbackPoll({ waitFirst: false, recheckLiveViewFirst: false, deviceId: meta.deviceId });
          return;
        }
        options.onStatus?.("error", `Lusor Cloud stream ticket failed with HTTP ${ticketResponse.status}.`);
        return;
      }
      const ticketData = isRecord(ticketBody) && isRecord(ticketBody.data) ? ticketBody.data : null;
      const ticket = typeof ticketData?.ticket === "string" ? ticketData.ticket.trim() : "";
      activeTicket = ticket || undefined;
      const safeWsBase = validateWsUrl(ticketData?.wsUrl, apiBaseUrl);
      if (!ticket || !safeWsBase) {
        if (options.fetchFallbackScreenshot) {
          await runFallbackPoll({ waitFirst: false, recheckLiveViewFirst: false, deviceId: meta.deviceId });
          return;
        }
        options.onStatus?.("error", "Lusor Cloud stream ticket returned an invalid stream URL.");
        return;
      }

      const wsEndpoint = `${safeWsBase}/v1/workspaces/${encodeURIComponent(meta.workspaceId)}/devices/${encodeURIComponent(meta.deviceId)}/stream`;
      const streamDeviceId = meta.deviceId;
      let receivedVideoFrame = false;
      let fallbackTriggered = false;
      let sharedFallbackDeadlineAt: number | null = null;
      let shouldFallbackAfterClose = false;

      await new Promise<void>((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const childEnv = stripCloudCredentialsFromEnv(env);
        let settled = false;
        let ws: WebSocket | null = null;
        let warmupTimer: ReturnType<typeof setTimeout> | null = null;
        let warmupAbort: AbortController | null = null;
        let decoder!: CloudH264Decoder;

        const finish = (fallback: boolean) => {
          if (settled) return;
          settled = true;
          if (fallback) shouldFallbackAfterClose = true;
          signal.removeEventListener("abort", onAbort);
          if (warmupTimer !== null) {
            clearTimeout(warmupTimer);
            warmupTimer = null;
          }
          if (warmupAbort !== null) {
            warmupAbort.abort();
            warmupAbort = null;
          }
          clearInterval(watchTimer);
          if (ws !== null) {
            try {
              ws.close();
            } catch {}
            ws = null;
          }
          decoder?.close();
          resolve();
        };

        const onAbort = () => finish(false);
        signal.addEventListener("abort", onAbort, { once: true });

        if (options.fetchFallbackScreenshot) {
          warmupTimer = setTimeout(() => {
            warmupTimer = null;
            if (settled || signal.aborted || receivedVideoFrame || !options.fetchFallbackScreenshot || !taskStillActive()) {
              return;
            }
            if (fallbackMaxAttempts < 1 || fallbackMaxDurationMs <= 0) return;
            fallbackTriggered = true;
            sharedFallbackDeadlineAt = Date.now() + fallbackMaxDurationMs;
            warmupAbort = new AbortController();
            const warmupSignal = AbortSignal.any([
              signal,
              warmupAbort.signal,
              AbortSignal.timeout(Math.min(requestTimeoutMs, fallbackMaxDurationMs)),
            ]);
            void options
              .fetchFallbackScreenshot(warmupSignal, streamDeviceId)
              .then((shot) => {
                if (settled || signal.aborted || receivedVideoFrame || !shot || !taskStillActive()) return;
                if (parseImageDimensions(shot, maxBytes)) {
                  emitRaw(shot, streamDeviceId, null);
                }
              })
              .catch(() => {});
          }, fallbackDelayMs);
        }

        const watchTimer = setInterval(() => {
          if (signal.aborted) {
            finish(false);
            return;
          }
          if (decoder.isStalled(Date.now())) {
            finish(true);
          }
        }, 500);

        const applyControlGeometry = (message: Record<string, unknown>) => {
          const msgDeviceId = typeof message.device_id === "string" ? message.device_id.trim() : "";
          if (msgDeviceId.length > 0 && msgDeviceId !== streamDeviceId) {
            finish(true);
            return;
          }
          const nextGeometry = parseCloudDisplayGeometry(message);
          decoder.setGeometry(nextGeometry);
          options.onGeometry?.(nextGeometry);
        };

        const clearControlGeometry = () => {
          decoder.clearGeometry();
          options.onGeometry?.(null);
        };

        const feeder = createCloudRelayH264Feeder({
          onPayload: (payload, isPicture) => {
            if (settled || signal.aborted) return;
            decoder.write(payload, isPicture);
          },
          onControl: (action, message) => {
            if (action === "live_start" || action === "video_format") {
              applyControlGeometry(message);
              return;
            }
            if (action === "video_stopped" || (action === "live_locked" && message.reason !== "secret_hidden")) {
              clearControlGeometry();
              return;
            }
            if (action === "live_unavailable") {
              finish(true);
            }
          },
        });

        decoder = createCloudH264Decoder({
          ffmpegPath,
          env: childEnv,
          spawnFn,
          maxBytes,
          onFrame: (png, frameGeometry, force) => {
            if (settled || signal.aborted) return false;
            receivedVideoFrame = true;
            if (warmupTimer !== null) {
              clearTimeout(warmupTimer);
              warmupTimer = null;
            }
            if (warmupAbort !== null) {
              warmupAbort.abort();
              warmupAbort = null;
            }
            return emitRaw(png, streamDeviceId, frameGeometry, force);
          },
          onFailure: () => finish(true),
          onRestart: () => feeder.reset(),
        });
        if (settled) return;

        try {
          ws = new WebSocketCtor(wsEndpoint);
        } catch {
          finish(true);
          return;
        }
        ws.binaryType = "arraybuffer";

        ws.addEventListener("open", () => {
          if (settled || signal.aborted || ws === null) return;
          try {
            ws.send(JSON.stringify({ type: "auth", ticket }));
          } catch {
            finish(true);
          }
        });

        ws.addEventListener("message", (event) => {
          if (settled || signal.aborted) return;
          const payload = event.data;
          if (typeof payload === "string") {
            const parsed = parseJsonSafe(payload);
            if (isRecord(parsed)) {
              const action =
                typeof parsed.action === "string"
                  ? parsed.action
                  : typeof parsed.type === "string"
                    ? parsed.type
                    : "";
              if (action === "live_start" || action === "video_format") {
                applyControlGeometry(parsed);
                return;
              }
              if (action === "video_stopped" || (action === "live_locked" && parsed.reason !== "secret_hidden")) {
                clearControlGeometry();
                return;
              }
              if (
                action === "live_unavailable" ||
                action === "auth_error" ||
                action === "error" ||
                action === "stream_error"
              ) {
                finish(true);
              }
            }
            return;
          }
          if (payload instanceof ArrayBuffer) {
            feeder(new Uint8Array(payload));
            return;
          }
          if (ArrayBuffer.isView(payload)) {
            feeder(new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength));
            return;
          }
          if (typeof Blob !== "undefined" && payload instanceof Blob) {
            void payload
              .arrayBuffer()
              .then((buf) => {
                if (settled || signal.aborted) return;
                feeder(new Uint8Array(buf));
              })
              .catch(() => {});
          }
        });

        ws.addEventListener("error", () => finish(true));
        ws.addEventListener("close", () => finish(true));
      });

      if (!signal.aborted) {
        options.onGeometry?.(null);
      }

      if (!signal.aborted && shouldFallbackAfterClose && options.fetchFallbackScreenshot) {
        await runFallbackPoll({
          waitFirst: fallbackTriggered || receivedVideoFrame,
          recheckLiveViewFirst: true,
          deviceId: streamDeviceId,
          initialAttempts: fallbackTriggered ? 1 : 0,
          deadlineAt: sharedFallbackDeadlineAt,
        });
      } else if (!signal.aborted) {
        options.onStatus?.("idle", null);
      }
      } catch (error) {
        if (!signal.aborted) {
          const detail = error instanceof Error ? error.message : String(error);
          options.onStatus?.("error", redact(detail || "Lusor Cloud Live View stopped unexpectedly."));
        }
      }
    } finally {
      options.signal.removeEventListener("abort", onParentAbort);
    }
  };

  const done = run();

  return {
    done,
    async stop() {
      controller.abort();
      await done.catch(() => {});
    },
  };
}

function formatCloudWatchWsError(action: string, parsed: Record<string, unknown>): string {
  if (action === "live_unavailable") {
    const reason = typeof parsed.reason === "string" ? parsed.reason.trim().toLowerCase() : "";
    if (reason === "device_offline" || reason === "offline") {
      return "This Cloud phone is offline. Reconnect or resume it in Lusor Dashboard.";
    }
    if (reason === "device_paused" || reason === "paused") {
      return "This Cloud phone is paused. Resume it in Lusor Dashboard before opening live view.";
    }
    return "Live video is currently unavailable for this Cloud phone. Click Refresh screen to capture a frame.";
  }
  if (action === "auth_error") {
    return "Cloud live video authentication failed.";
  }
  const code = typeof parsed.error === "string" ? parsed.error.trim().toLowerCase() : "";
  if (code === "device_resetting") {
    return "This Cloud phone is being wiped. Wait for the reset to finish.";
  }
  if (code === "live_view_refused") {
    return "Live video is currently unavailable for this Cloud phone.";
  }
  return "Cloud live video stream stopped due to a server error.";
}

function formatCloudWatchCloseError(code: number, reason: string, receivedVideoFrame: boolean): string | null {
  if (code === 4401) {
    if (reason === "ticket_unsupported_version") {
      return "Watch-only live video is not supported by this server yet. Click Refresh screen instead.";
    }
    if (reason === "device_resetting") {
      return "This Cloud phone is being wiped. Wait for the reset to finish.";
    }
    return "Cloud live video authentication failed.";
  }
  if (code === 1000 && receivedVideoFrame) {
    return null;
  }
  if (!receivedVideoFrame) {
    return "Cloud live video stream closed before sending video. Click Refresh screen to capture a frame.";
  }
  return "Cloud live video stream disconnected.";
}

export function startCloudWatchFrameStream(options: CloudWatchStreamOptions): LocalStreamHandle {
  const controller = new AbortController();
  const signal = controller.signal;
  const maxBytes = Math.min(MAX_LIVE_FRAME_BYTES, Math.max(1024, options.maxBytes ?? MAX_LIVE_FRAME_BYTES));
  const minIntervalMs = options.minIntervalMs ?? DEFAULT_FRAME_INTERVAL_MS;
  const requestTimeoutMs = Math.max(10, options.requestTimeoutMs ?? CLOUD_REQUEST_TIMEOUT_MS);
  const WebSocketCtor = options.webSocketCtor ?? WebSocket;
  const validateWsUrl = options.validateWsUrl ?? validateCloudStreamWsUrl;
  const spawnFn = options.spawnFn ?? spawn;
  const env = buildAndroidExecEnv(options.env ?? process.env, options.homeDir ?? homedir());

  const onParentAbort = () => controller.abort();

  let hasEmitted = false;
  const deviceId = options.deviceId.trim();
  let pendingFrameGeometry: CloudDisplayGeometry | null = null;
  const throttler = createFrameThrottler({
    minIntervalMs,
    maxBytes,
    onFrame: (frame) => {
      if (signal.aborted || deviceId.length === 0) return;
      if (!hasEmitted) {
        hasEmitted = true;
        options.onStatus?.("streaming", null);
      }
      options.onFrame({ ...frame, deviceId, geometry: pendingFrameGeometry });
    },
  });

  const emitRaw = (raw: Uint8Array, geometry: CloudDisplayGeometry | null, force = false): boolean => {
    if (signal.aborted || deviceId.length === 0) return false;
    pendingFrameGeometry = geometry;
    try {
      return throttler.push(raw, force ? { force: true } : undefined) !== null;
    } finally {
      pendingFrameGeometry = null;
    }
  };

  const run = async (): Promise<void> => {
    if (options.signal.aborted) {
      controller.abort();
      return;
    }
    options.signal.addEventListener("abort", onParentAbort, { once: true });
    try {
      if (signal.aborted) return;
      if (deviceId.length === 0) {
        options.onStatus?.("error", "Invalid Lusor Cloud phone identifier.");
        return;
      }

      let apiBaseUrl: string;
      try {
        apiBaseUrl = validateCloudBaseUrl(options.apiUrl !== undefined ? options.apiUrl : DEFAULT_CLOUD_API_URL);
      } catch {
        options.onStatus?.("error", "Invalid Lusor Cloud API URL.");
        return;
      }

      const ffmpegPath = options.spawnFn
        ? (resolveExecutableOnPath("ffmpeg", env.PATH) ?? "ffmpeg")
        : resolveExecutableOnPath("ffmpeg", env.PATH);
      if (!ffmpegPath) {
        options.onStatus?.(
          "error",
          "ffmpeg is required for live Cloud video streaming. Install ffmpeg or click Refresh screen.",
        );
        return;
      }

      let activeTicket: string | undefined;
      const redact = (text: string): string => {
        let clean = text;
        if (activeTicket) clean = sanitizeSecret(clean, activeTicket);
        clean = clean.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
        clean = clean.replace(/lus_[A-Za-z0-9_-]+/g, "[REDACTED]");
        return clean;
      };

      options.onStatus?.("connecting", null);

      try {
        const viewerId = `pi-roam-${randomUUID()}`;
        const ticketSignal = AbortSignal.any([signal, AbortSignal.timeout(requestTimeoutMs)]);
        let minted: CloudWatchStreamTicket;
        try {
          minted = await options.mintTicket(viewerId, ticketSignal);
        } catch (error) {
          if (signal.aborted) return;
          options.onStatus?.("error", formatCloudControlError(error, [activeTicket]));
          return;
        }
        if (signal.aborted) return;

        const ticket = typeof minted.ticket === "string" ? minted.ticket.trim() : "";
        activeTicket = ticket || undefined;
        const workspaceId = typeof minted.workspaceId === "string" ? minted.workspaceId.trim() : "";
        const safeWsBase = validateWsUrl(minted.wsUrl, apiBaseUrl);
        if (!ticket || !workspaceId || minted.watchOnly !== true || !safeWsBase) {
          options.onStatus?.("error", "Lusor Cloud stream ticket returned an invalid stream URL or payload.");
          return;
        }

        options.onMeta?.({ deviceId, workspaceId, watchOnly: true });

        // INVARIANT: Never pass the HMAC stream ticket in the WebSocket URL query string; send it only in the auth frame.
        const wsEndpoint = `${safeWsBase}/v1/workspaces/${encodeURIComponent(workspaceId)}/devices/${encodeURIComponent(deviceId)}/stream`;
        let receivedVideoFrame = false;
        let terminalError: string | null = null;

        await new Promise<void>((resolve) => {
          if (signal.aborted) {
            resolve();
            return;
          }
          const childEnv = stripCloudCredentialsFromEnv(env);
          let settled = false;
          let ws: WebSocket | null = null;
          let decoder!: CloudH264Decoder;

          const finish = (errorMessage: string | null) => {
            if (settled) return;
            settled = true;
            terminalError = errorMessage;
            signal.removeEventListener("abort", onAbort);
            clearInterval(watchTimer);
            if (ws !== null) {
              try {
                ws.close();
              } catch {}
              ws = null;
            }
            decoder?.close();
            resolve();
          };

          const onAbort = () => finish(null);
          signal.addEventListener("abort", onAbort, { once: true });

          const watchTimer = setInterval(() => {
            if (signal.aborted) {
              finish(null);
              return;
            }
            if (decoder.isStalled(Date.now())) {
              finish("Cloud video decoder stalled. Click Refresh screen or reselect the phone.");
            }
          }, 500);

          const handleControlMessage = (action: string, message: Record<string, unknown>) => {
            if (action === "live_start" || action === "video_format") {
              const msgDeviceId = typeof message.device_id === "string" ? message.device_id.trim() : "";
              if (msgDeviceId.length > 0 && msgDeviceId !== deviceId) {
                finish("Cloud live video stream returned a mismatched device.");
                return;
              }
              const nextGeometry = parseCloudDisplayGeometry(message);
              decoder.setGeometry(nextGeometry);
              options.onGeometry?.(nextGeometry);
              return;
            }
            if (action === "video_stopped" || (action === "live_locked" && message.reason !== "secret_hidden")) {
              decoder.clearGeometry();
              options.onGeometry?.(null);
              return;
            }
            if (
              action === "live_unavailable" ||
              action === "auth_error" ||
              action === "error" ||
              action === "stream_error"
            ) {
              finish(formatCloudWatchWsError(action, message));
            }
          };

          const feeder = createCloudRelayH264Feeder({
            onPayload: (payload, isPicture) => {
              if (settled || signal.aborted) return;
              decoder.write(payload, isPicture);
            },
            onControl: handleControlMessage,
            onMalformed: () => finish("Cloud live video stream received malformed packet data."),
          });

          decoder = createCloudH264Decoder({
            ffmpegPath,
            env: childEnv,
            spawnFn,
            maxBytes,
            onFrame: (png, frameGeometry, force) => {
              if (settled || signal.aborted) return false;
              receivedVideoFrame = true;
              return emitRaw(png, frameGeometry, force);
            },
            onFailure: (reason) => {
              switch (reason) {
                case "spawn_error":
                  finish("Cloud video decoder failed to start.");
                  return;
                case "exit":
                  finish(
                    receivedVideoFrame
                      ? "Cloud video decoder stopped."
                      : "Cloud video decoder exited before decoding video.",
                  );
                  return;
                case "stdin_error":
                  finish("Cloud video decoder pipe closed.");
                  return;
                case "invalid_png":
                  finish("Cloud video decoder produced invalid PNG output.");
                  return;
                default: {
                  const _exhaustive: never = reason;
                  void _exhaustive;
                }
              }
            },
            onRestart: () => feeder.reset(),
          });
          if (settled) return;

          try {
            ws = new WebSocketCtor(wsEndpoint);
          } catch {
            finish("Could not open Lusor Cloud live video WebSocket.");
            return;
          }
          ws.binaryType = "arraybuffer";

          ws.addEventListener("open", () => {
            if (settled || signal.aborted || ws === null) return;
            try {
              ws.send(JSON.stringify({ type: "auth", ticket }));
            } catch {
              finish("Could not authenticate Lusor Cloud live video stream.");
            }
          });

          ws.addEventListener("message", (event) => {
            if (settled || signal.aborted) return;
            const payload = event.data;
            if (typeof payload === "string") {
              const parsed = parseJsonSafe(payload);
              if (isRecord(parsed)) {
                const action =
                  typeof parsed.action === "string"
                    ? parsed.action
                    : typeof parsed.type === "string"
                      ? parsed.type
                      : "";
                if (action.length > 0) {
                  handleControlMessage(action, parsed);
                }
              }
              return;
            }
            if (payload instanceof ArrayBuffer) {
              feeder(new Uint8Array(payload));
              return;
            }
            if (ArrayBuffer.isView(payload)) {
              feeder(new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength));
              return;
            }
            if (typeof Blob !== "undefined" && payload instanceof Blob) {
              void payload
                .arrayBuffer()
                .then((buf) => {
                  if (settled || signal.aborted) return;
                  feeder(new Uint8Array(buf));
                })
                .catch(() => {});
            }
          });

          ws.addEventListener("error", () => {
            finish(
              receivedVideoFrame
                ? "Cloud live video connection was interrupted."
                : "Could not connect to Lusor Cloud live video stream.",
            );
          });
          ws.addEventListener("close", (event) => {
            const closeCode = isRecord(event) && typeof event.code === "number" ? event.code : 0;
            const closeReason = isRecord(event) && typeof event.reason === "string" ? event.reason.trim() : "";
            finish(formatCloudWatchCloseError(closeCode, closeReason, receivedVideoFrame));
          });
        });

        if (!signal.aborted) {
          options.onGeometry?.(null);
          // INVARIANT: Idle watch-only streams never fall back to automatic metered screenshot polling.
          if (terminalError !== null) {
            options.onStatus?.("error", redact(terminalError));
          } else {
            options.onStatus?.("idle", null);
          }
        }
      } catch (error) {
        if (!signal.aborted) {
          options.onGeometry?.(null);
          options.onStatus?.("error", formatCloudControlError(error, [activeTicket]));
        }
      }
    } finally {
      options.signal.removeEventListener("abort", onParentAbort);
    }
  };

  const done = run();

  return {
    done,
    async stop() {
      controller.abort();
      await done.catch(() => {});
    },
  };
}
