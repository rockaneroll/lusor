import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const USER_AGENT = "lusor-rex/0.1.0";
export const UTM = "utm_source=rex&utm_medium=integration&utm_campaign=lusor-phones";
export const PHONES_URL = `https://app.lusor.ai/phones?${UTM}`;
export const API_KEYS_URL = `https://app.lusor.ai/settings/api-keys?${UTM}`;
export const PRODUCTION_API = "https://api.lusor.ai";

const CALL_MS = 20_000;
const TYPE_CALL_MS = 35_000;
const TURN_MS = 55_000;
const POLL_MS = 800;
const MAX_ENV_FILE_BYTES = 64 * 1024;
const ONE_SHOT_ENV_BASENAME_RE = /^\.env\.[A-Za-z0-9._-]{6,64}$/;
export const PNG_MAX_BYTES = 25 * 1024 * 1024;
const DATA_PNG_PREFIX = "data:image/png;base64,";
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

const DIRECT_FIELDS = {
  tap: { x: "coord", y: "coord" },
  swipe: { startX: "coord", startY: "coord", endX: "coord", endY: "coord", durationMs: "duration" },
  type: { text: "text" },
  key: { key: "key" },
  back: {},
  home: {},
  recent: {},
  wait: { ms: "wait" },
  state: {},
  screenshot: {},
};

const DIRECT_KEYS = new Set([
  "Enter", "Backspace", "Tab", "Escape",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Search",
]);

export const CLOUD_KEY_CODES = Object.freeze({
  Enter: 66,
  Backspace: 67,
  Tab: 61,
  Escape: 111,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
});

export class LusorRefusal extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "LusorRefusal";
  }
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function defaultRexphoneHome(env = process.env) {
  return nonEmpty(env?.REXPHONE_HOME) ?? path.join(os.homedir(), ".rexphone");
}

export function sanitizedChildEnv(env = process.env) {
  const out = { ...env };
  delete out.LUSOR_API_KEY;
  delete out.LUSOR_API_URL;
  delete out.REXPHONE_ENV_FILE;
  return out;
}

function resolveValidatedHomeDir(homeDir, { optional = false, fsImpl = fs } = {}) {
  const target = nonEmpty(homeDir) ?? defaultRexphoneHome();
  let homeLstat;
  try {
    homeLstat = fsImpl.lstatSync(target);
  } catch (error) {
    if (optional && error?.code === "ENOENT") return null;
    throw new LusorRefusal("REXPHONE_HOME directory does not exist");
  }
  if (homeLstat.isSymbolicLink() || !homeLstat.isDirectory()) {
    throw new LusorRefusal("REXPHONE_HOME must be a real directory, not a symlink");
  }
  if (typeof process.getuid === "function" && homeLstat.uid !== process.getuid()) {
    throw new LusorRefusal("REXPHONE_HOME must be owned by the current user");
  }
  return fsImpl.realpathSync(target);
}

function readBoundedFd(fd, maxBytes, fsImpl = fs) {
  const chunks = [];
  let total = 0;
  const buf = Buffer.alloc(4096);
  for (;;) {
    const n = fsImpl.readSync(fd, buf, 0, buf.length, null);
    if (n === 0) break;
    total += n;
    if (total > maxBytes) {
      throw new LusorRefusal("environment file exceeds maximum allowed size");
    }
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

function readSecureFileInHome(
  filePath,
  homeDir,
  { optional = false, basenameRe = null, exactBasename = null, fsImpl = fs } = {},
) {
  if (typeof filePath !== "string" || !filePath.trim() || filePath.includes("\0")) {
    throw new LusorRefusal("env_file must be a valid absolute path");
  }
  if (!path.isAbsolute(filePath)) {
    throw new LusorRefusal("env_file must be an absolute path inside REXPHONE_HOME");
  }

  const realHome = resolveValidatedHomeDir(homeDir, { optional, fsImpl });
  if (!realHome) return null;

  const normalized = path.resolve(filePath);
  const parentDir = path.dirname(normalized);
  const baseName = path.basename(normalized);
  if (!baseName || baseName === "." || baseName === "..") {
    throw new LusorRefusal("env_file path is invalid");
  }
  if (exactBasename !== null && baseName !== exactBasename) {
    throw new LusorRefusal("env_file path is invalid");
  }
  if (basenameRe !== null && !basenameRe.test(baseName)) {
    throw new LusorRefusal("env_file must match .env.<token> directly inside REXPHONE_HOME");
  }

  let realParent;
  try {
    realParent = fsImpl.realpathSync(parentDir);
  } catch (error) {
    if (optional && error?.code === "ENOENT") return null;
    throw new LusorRefusal("env_file parent directory does not exist");
  }

  if (realParent !== realHome) {
    throw new LusorRefusal("env_file must reside directly inside REXPHONE_HOME");
  }

  const resolvedPath = path.join(realHome, baseName);
  if (path.dirname(resolvedPath) !== realHome) {
    throw new LusorRefusal("env_file must reside directly inside REXPHONE_HOME");
  }

  let lst;
  try {
    lst = fsImpl.lstatSync(resolvedPath);
  } catch (error) {
    if (optional && error?.code === "ENOENT") return null;
    throw new LusorRefusal("env_file could not be accessed");
  }
  if (lst.isSymbolicLink()) {
    throw new LusorRefusal("env_file must not be a symlink");
  }
  if (!lst.isFile()) {
    throw new LusorRefusal("env_file must be a regular file");
  }
  if (typeof process.getuid === "function" && lst.uid !== process.getuid()) {
    throw new LusorRefusal("env_file must be owned by the current user");
  }
  if ((lst.mode & 0o077) !== 0) {
    throw new LusorRefusal("env_file must not allow group or other permissions (use 0600)");
  }
  if (lst.size > MAX_ENV_FILE_BYTES) {
    throw new LusorRefusal("env_file exceeds maximum allowed size");
  }

  const openFlags = fs.constants.O_RDONLY
    | (fs.constants.O_NOFOLLOW ?? 0)
    | (fs.constants.O_NONBLOCK ?? 0);

  let fd = null;
  try {
    try {
      fd = fsImpl.openSync(resolvedPath, openFlags);
    } catch (error) {
      if (optional && error?.code === "ENOENT") return null;
      if (error?.code === "ELOOP") {
        throw new LusorRefusal("env_file must not be a symlink");
      }
      throw new LusorRefusal("env_file could not be opened");
    }

    const fst = fsImpl.fstatSync(fd);
    if (!fst.isFile()) {
      throw new LusorRefusal("env_file must be a regular file");
    }
    if (typeof process.getuid === "function" && fst.uid !== process.getuid()) {
      throw new LusorRefusal("env_file must be owned by the current user");
    }
    if ((fst.mode & 0o077) !== 0) {
      throw new LusorRefusal("env_file must not allow group or other permissions (use 0600)");
    }
    if (fst.dev !== lst.dev || fst.ino !== lst.ino) {
      throw new LusorRefusal("env_file changed while opening");
    }
    if (fst.size > MAX_ENV_FILE_BYTES) {
      throw new LusorRefusal("env_file exceeds maximum allowed size");
    }
    const raw = readBoundedFd(fd, MAX_ENV_FILE_BYTES, fsImpl);
    return { raw, resolvedPath, dev: fst.dev, ino: fst.ino };
  } finally {
    if (fd !== null) {
      try {
        fsImpl.closeSync(fd);
      } catch {}
    }
  }
}

function sanitizeCredentialValue(value, fieldName) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new LusorRefusal(`${fieldName} must be a string`);
  }
  if (/[\r\n\0]/.test(value)) {
    throw new LusorRefusal(`${fieldName} contains invalid control characters`);
  }
  return nonEmpty(value);
}

export function readSecureEnvJsonFile(
  filePath,
  homeDir = defaultRexphoneHome(),
  { unlink = true, fsImpl = fs } = {},
) {
  const { raw, resolvedPath, dev, ino } = readSecureFileInHome(filePath, homeDir, {
    optional: false,
    basenameRe: ONE_SHOT_ENV_BASENAME_RE,
    fsImpl,
  });
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new LusorRefusal("env_file is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new LusorRefusal("env_file must contain a JSON object");
  }
  const out = {};
  const apiKey = sanitizeCredentialValue(parsed.apiKey, "apiKey");
  const apiUrl = sanitizeCredentialValue(parsed.apiUrl, "apiUrl");
  if (apiKey) out.apiKey = apiKey;
  if (apiUrl) out.apiUrl = resolveApiOrigin(apiUrl);

  if (unlink) {
    let postLst;
    try {
      postLst = fsImpl.lstatSync(resolvedPath);
    } catch (error) {
      if (error?.code === "ENOENT") {
        throw new LusorRefusal("env_file was already consumed before removal");
      }
      throw new LusorRefusal("env_file could not be verified before removal");
    }
    if (postLst.isSymbolicLink() || !postLst.isFile() || postLst.dev !== dev || postLst.ino !== ino) {
      throw new LusorRefusal("env_file changed before removal");
    }
    try {
      fsImpl.unlinkSync(resolvedPath);
    } catch (error) {
      if (error?.code === "ENOENT") {
        throw new LusorRefusal("env_file was already consumed before removal");
      }
      throw new LusorRefusal("env_file could not be removed");
    }
  }
  return out;
}

export function parseEnvContent(raw) {
  const out = {};
  for (const rawLine of String(raw ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?(LUSOR_API_KEY|LUSOR_API_URL)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1];
    let val = match[2].trim();
    if (
      val.length >= 2
      && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
    ) {
      val = val.slice(1, -1).trim();
    }
    if (!val || /[\r\n\0]/.test(val)) continue;
    if (key === "LUSOR_API_KEY") {
      out.apiKey = val;
    } else if (key === "LUSOR_API_URL") {
      out.apiUrl = resolveApiOrigin(val);
    }
  }
  return out;
}

export function readPersistentEnvFile(homeDir = defaultRexphoneHome()) {
  const targetHome = nonEmpty(homeDir) ?? defaultRexphoneHome();
  try {
    const envPath = path.join(path.resolve(targetHome), "env");
    const result = readSecureFileInHome(envPath, targetHome, {
      optional: true,
      exactBasename: "env",
    });
    if (result === null) return {};
    return parseEnvContent(result.raw);
  } catch {
    return {};
  }
}

export function resolveCredentialBundle(options = {}, env = process.env) {
  const hasExplicitKey = Object.prototype.hasOwnProperty.call(options, "apiKey") && options.apiKey !== undefined;
  const hasExplicitUrl = Object.prototype.hasOwnProperty.call(options, "apiUrl") && options.apiUrl !== undefined;
  if (hasExplicitKey || hasExplicitUrl) {
    const apiKey = nonEmpty(options.apiKey);
    const rawUrl = nonEmpty(options.apiUrl);
    return {
      apiKey,
      apiUrl: rawUrl ? resolveApiOrigin(rawUrl) : PRODUCTION_API,
    };
  }
  const apiKey = nonEmpty(env?.LUSOR_API_KEY);
  if (!apiKey) {
    return { apiKey: null, apiUrl: PRODUCTION_API };
  }
  const rawUrl = nonEmpty(env?.LUSOR_API_URL);
  return {
    apiKey,
    apiUrl: rawUrl ? resolveApiOrigin(rawUrl) : PRODUCTION_API,
  };
}

export function resolveEnvOrPersistentCredentials({
  homeDir = defaultRexphoneHome(),
  env = process.env,
  readPersistent = readPersistentEnvFile,
} = {}) {
  const envKey = nonEmpty(env?.LUSOR_API_KEY);
  if (envKey) {
    return {
      apiKey: envKey,
      apiUrl: nonEmpty(env?.LUSOR_API_URL) ?? PRODUCTION_API,
    };
  }
  const fallback = readPersistent(homeDir);
  const fallbackKey = nonEmpty(fallback?.apiKey);
  if (fallbackKey) {
    return {
      apiKey: fallbackKey,
      apiUrl: nonEmpty(fallback?.apiUrl) ?? PRODUCTION_API,
    };
  }
  return { apiKey: null, apiUrl: PRODUCTION_API };
}

export function tagAppUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.hostname === "app.lusor.ai") {
    url.searchParams.set("utm_source", "rex");
    url.searchParams.set("utm_medium", "integration");
    url.searchParams.set("utm_campaign", "lusor-phones");
  }
  return url.href;
}

export function resolveApiOrigin(raw = process.env.LUSOR_API_URL) {
  const input = nonEmpty(raw) || PRODUCTION_API;
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new LusorRefusal("LUSOR_API_URL is not a valid URL");
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  const bare = !url.username && !url.password && !url.search && !url.hash && url.pathname === "/";
  if (!bare || !(url.protocol === "https:" || (url.protocol === "http:" && loopback))) {
    throw new LusorRefusal("LUSOR_API_URL must be an https:// origin, or http:// on this computer, with no path, credentials, query, or fragment");
  }
  return url.origin;
}

export function sanitizeCloudText(text, secrets = []) {
  let clean = String(text ?? "");
  for (const secret of secrets) {
    if (typeof secret !== "string") continue;
    const trimmed = secret.trim();
    if (trimmed.length < 4) continue;
    clean = clean.split(trimmed).join("[REDACTED]");
    try {
      const encoded = encodeURIComponent(trimmed);
      if (encoded !== trimmed) {
        clean = clean.split(encoded).join("[REDACTED]");
      }
    } catch {}
  }
  clean = clean.replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]");
  clean = clean.replace(/lus_[A-Za-z0-9_-]+/g, "[REDACTED]");
  clean = clean.replace(/eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{16,}/g, "[REDACTED]");
  return clean;
}

export function credentialIdentityKey(credentials) {
  const apiKey = nonEmpty(credentials?.apiKey) ?? "";
  let apiUrl = PRODUCTION_API;
  try {
    apiUrl = credentials?.apiUrl ? resolveApiOrigin(credentials.apiUrl) : PRODUCTION_API;
  } catch {
    apiUrl = String(credentials?.apiUrl ?? "");
  }
  return createHash("sha256").update(`${apiUrl}\0${apiKey}`).digest("hex");
}

function isLoopbackHost(hostname) {
  const host = String(hostname ?? "").toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1";
}

function isIpLiteralHost(hostname) {
  if (hostname.includes(":") || hostname.startsWith("[") || hostname.endsWith("]")) return true;
  if (/^\d+(?:\.\d+)*$/.test(hostname)) return true;
  if (/^0x[0-9a-f]+$/i.test(hostname)) return true;
  return false;
}

function isValidDnsHost(hostname) {
  if (!hostname || hostname.startsWith(".") || hostname.endsWith(".") || hostname.includes("..") || isIpLiteralHost(hostname)) {
    return false;
  }
  const labels = hostname.split(".");
  return labels.length >= 2 && labels.every((label) => label.length > 0);
}

function isFirstPartyLusorHost(hostname) {
  return hostname === "lusor.ai" || hostname.endsWith(".lusor.ai");
}

export function validateCloudStreamWsUrl(raw, apiBaseUrl = PRODUCTION_API) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f\s]/.test(trimmed)) return null;
  let parsed;
  let apiParsed;
  try {
    parsed = new URL(trimmed);
    apiParsed = new URL(String(apiBaseUrl ?? PRODUCTION_API).trim());
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || trimmed.includes("?") || parsed.hash || trimmed.includes("#")) {
    return null;
  }
  const wsHost = parsed.hostname.toLowerCase();
  const apiHost = apiParsed.hostname.toLowerCase();
  if (apiParsed.protocol === "http:") {
    if (!isLoopbackHost(apiHost)) return null;
    if ((parsed.protocol !== "ws:" && parsed.protocol !== "wss:") || !isLoopbackHost(wsHost)) return null;
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  }
  if (apiParsed.protocol !== "https:" || parsed.protocol !== "wss:") return null;
  if (!isValidDnsHost(apiHost) || !isValidDnsHost(wsHost)) return null;
  const hostAllowed = isFirstPartyLusorHost(apiHost) ? isFirstPartyLusorHost(wsHost) : wsHost === apiHost;
  if (!hostAllowed) return null;
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function requireAtomicCredentials(options) {
  if (!options || typeof options !== "object") {
    throw new LusorRefusal("Set LUSOR_API_KEY in your shell to reach Lusor Cloud");
  }
  const apiKey = sanitizeCredentialValue(options.apiKey, "apiKey");
  if (!apiKey) {
    throw new LusorRefusal("Set LUSOR_API_KEY in your shell to reach Lusor Cloud");
  }
  const rawUrl = sanitizeCredentialValue(options.apiUrl, "apiUrl");
  const apiUrl = rawUrl ? resolveApiOrigin(rawUrl) : PRODUCTION_API;
  return { apiKey, apiUrl };
}

export async function apiRequest(method, reqPath, body, options = {}) {
  const { apiKey, apiUrl } = options.strictCredentials
    ? requireAtomicCredentials(options)
    : resolveCredentialBundle(options);
  if (!apiKey) {
    throw new LusorRefusal("Set LUSOR_API_KEY in your shell to reach Lusor Cloud");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = {
    "X-Api-Key": apiKey,
    "User-Agent": USER_AGENT,
    Accept: "application/json",
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    if (options.idempotencyKey !== false) {
      headers["Idempotency-Key"] = typeof options.idempotencyKey === "string"
        ? options.idempotencyKey
        : randomUUID();
    }
  }
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? CALL_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  let response;
  let raw;
  try {
    response = await fetchImpl(`${apiUrl}${reqPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal,
    });
    raw = await response.text();
  } catch (error) {
    if (error?.name === "TimeoutError" || timeoutSignal.aborted) {
      throw Object.assign(new Error("Lusor API timed out."), { name: "TimeoutError" });
    }
    if (options.signal?.aborted) {
      throw Object.assign(new Error("Lusor API request was canceled."), { name: "AbortError" });
    }
    const detail = sanitizeCloudText(error?.message ?? String(error), [apiKey]);
    const cause = error?.cause?.code ?? error?.cause?.message;
    const cleanCause = cause ? sanitizeCloudText(String(cause), [apiKey]) : null;
    throw Object.assign(new Error(detail), cleanCause ? { cause: { message: cleanCause } } : {});
  }
  let json;
  try {
    json = raw ? JSON.parse(raw) : {};
  } catch {
    json = undefined;
  }
  if (!response.ok) {
    const code = nonEmpty(json?.error) ?? `http_${response.status}`;
    const detail = nonEmpty(json?.message);
    const msg = sanitizeCloudText(detail ? `${code}: ${detail.slice(0, 300)}` : code, [apiKey]);
    throw Object.assign(new Error(msg), { status: response.status, code });
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) {
    throw new Error(`unexpected_response: ${method} ${reqPath} did not return a JSON object`);
  }
  return json;
}

export async function mintCloudStreamTicket({
  deviceId,
  viewerId,
  apiKey,
  apiUrl,
  signal,
  timeoutMs,
  fetchImpl,
} = {}) {
  if (!ID_RE.test(deviceId ?? "")) throw new LusorRefusal("invalid Lusor device id");
  const creds = requireAtomicCredentials({ apiKey, apiUrl });
  const rawViewerId = nonEmpty(viewerId) ?? `rexphone-${randomUUID()}`;
  if (/[\r\n\0]/.test(rawViewerId) || /^\s*$/.test(rawViewerId)) {
    throw new LusorRefusal("invalid stream viewer id");
  }
  let ticket = "";
  try {
    const response = await apiRequest(
      "POST",
      `/v1/devices/${encodeURIComponent(deviceId)}/stream/ticket`,
      { viewer_id: rawViewerId, mode: "watch" },
      {
        apiKey: creds.apiKey,
        apiUrl: creds.apiUrl,
        strictCredentials: true,
        idempotencyKey: false,
        signal,
        timeoutMs,
        fetchImpl,
      },
    );
    const data = response.data && typeof response.data === "object" && !Array.isArray(response.data)
      ? response.data
      : null;
    ticket = nonEmpty(data?.ticket) ?? "";
    if (!ticket || /[\x00-\x1f\x7f\s]/.test(ticket)) {
      throw new Error("stream ticket response was missing a valid ticket");
    }
    const wsUrl = validateCloudStreamWsUrl(data?.wsUrl, creds.apiUrl);
    if (!wsUrl) {
      throw new Error("stream ticket returned an invalid WebSocket URL");
    }
    let workspaceId = nonEmpty(data?.workspaceId);
    if (!workspaceId) {
      const me = await apiRequest("GET", "/v1/me", undefined, {
        apiKey: creds.apiKey,
        apiUrl: creds.apiUrl,
        strictCredentials: true,
        signal,
        timeoutMs,
        fetchImpl,
      });
      workspaceId = nonEmpty(me?.data?.workspaceId);
    }
    if (!workspaceId || !ID_RE.test(workspaceId)) {
      throw new Error("stream ticket response was missing a workspace id");
    }
    return {
      ticket,
      wsUrl,
      workspaceId,
      watchOnly: data?.watchOnly === true,
      viewerId: rawViewerId,
    };
  } catch (error) {
    if (error instanceof LusorRefusal) throw error;
    const clean = sanitizeCloudText(error?.message ?? String(error), [creds.apiKey, ticket]);
    throw Object.assign(new Error(clean), {
      ...(error?.status !== undefined ? { status: error.status } : {}),
      ...(error?.code !== undefined ? { code: error.code } : {}),
      ...(error?.name === "TimeoutError" || error?.name === "AbortError" ? { name: error.name } : {}),
    });
  }
}

export async function postCloudControlVerb({
  workspaceId,
  deviceId,
  verbPath,
  body = {},
  apiKey,
  apiUrl,
  signal,
  timeoutMs,
  fetchImpl,
} = {}) {
  if (!ID_RE.test(workspaceId ?? "")) throw new LusorRefusal("invalid Lusor workspace id");
  if (!ID_RE.test(deviceId ?? "")) throw new LusorRefusal("invalid Lusor device id");
  const creds = requireAtomicCredentials({ apiKey, apiUrl });
  const json = await apiRequest(
    "POST",
    `/v1/workspaces/${encodeURIComponent(workspaceId)}/devices/${encodeURIComponent(deviceId)}/${verbPath}`,
    body,
    {
      apiKey: creds.apiKey,
      apiUrl: creds.apiUrl,
      strictCredentials: true,
      signal,
      timeoutMs,
      fetchImpl,
    },
  );
  const bodyError = nonEmpty(json.error);
  if (json.ok !== true || bodyError) {
    const detail = nonEmpty(json.message) ?? bodyError ?? `Cloud phone ${verbPath} action failed.`;
    throw Object.assign(new Error(sanitizeCloudText(detail.slice(0, 300), [creds.apiKey])), {
      status: 200,
      code: bodyError ?? "action_failed",
    });
  }
  return { ok: true, result: json };
}

export function tapCloudDevice({
  workspaceId,
  deviceId,
  x,
  y,
  longPress = false,
  apiKey,
  apiUrl,
  signal,
  timeoutMs,
  fetchImpl,
} = {}) {
  if (!Number.isFinite(x) || x < 0 || !Number.isFinite(y) || y < 0) {
    throw new LusorRefusal("tap coordinates must be non-negative finite numbers");
  }
  const px = Math.round(x);
  const py = Math.round(y);
  if (longPress) {
    return postCloudControlVerb({
      workspaceId,
      deviceId,
      verbPath: "swipe",
      body: { startX: px, startY: py, endX: px, endY: py, durationMs: 600 },
      apiKey,
      apiUrl,
      signal,
      timeoutMs,
      fetchImpl,
    });
  }
  return postCloudControlVerb({
    workspaceId,
    deviceId,
    verbPath: "tap",
    body: { x: px, y: py },
    apiKey,
    apiUrl,
    signal,
    timeoutMs,
    fetchImpl,
  });
}

export function swipeCloudDevice({
  workspaceId,
  deviceId,
  startX,
  startY,
  endX,
  endY,
  durationMs = 300,
  apiKey,
  apiUrl,
  signal,
  timeoutMs,
  fetchImpl,
} = {}) {
  const coords = [startX, startY, endX, endY];
  if (coords.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new LusorRefusal("swipe coordinates must be non-negative finite numbers");
  }
  const ms = Math.max(120, Math.min(60_000, Math.round(Number(durationMs) || 300)));
  return postCloudControlVerb({
    workspaceId,
    deviceId,
    verbPath: "swipe",
    body: {
      startX: Math.round(startX),
      startY: Math.round(startY),
      endX: Math.round(endX),
      endY: Math.round(endY),
      durationMs: ms,
    },
    apiKey,
    apiUrl,
    signal,
    timeoutMs: timeoutMs ?? Math.max(CALL_MS, ms + 10_000),
    fetchImpl,
  });
}

export function typeCloudDevice({
  workspaceId,
  deviceId,
  text,
  apiKey,
  apiUrl,
  signal,
  timeoutMs,
  fetchImpl,
} = {}) {
  if (typeof text !== "string" || text.length < 1 || text.length > 8192) {
    throw new LusorRefusal("type text must be between 1 and 8192 characters");
  }
  return postCloudControlVerb({
    workspaceId,
    deviceId,
    verbPath: "type",
    body: { text },
    apiKey,
    apiUrl,
    signal,
    timeoutMs: timeoutMs ?? TYPE_CALL_MS,
    fetchImpl,
  });
}

export function pressCloudDeviceKey({
  workspaceId,
  deviceId,
  key,
  apiKey,
  apiUrl,
  signal,
  timeoutMs,
  fetchImpl,
} = {}) {
  if (key === "back" || key === "home" || key === "recent") {
    return postCloudControlVerb({
      workspaceId,
      deviceId,
      verbPath: key,
      body: {},
      apiKey,
      apiUrl,
      signal,
      timeoutMs,
      fetchImpl,
    });
  }
  const keyCode = CLOUD_KEY_CODES[key];
  if (!Number.isInteger(keyCode)) {
    throw new LusorRefusal(`unsupported Cloud key ${JSON.stringify(key)}`);
  }
  return postCloudControlVerb({
    workspaceId,
    deviceId,
    verbPath: "key",
    body: { keyCode },
    apiKey,
    apiUrl,
    signal,
    timeoutMs,
    fetchImpl,
  });
}

export function normalizeCloudDevice(d) {
  if (!d || typeof d !== "object" || !ID_RE.test(String(d.id ?? ""))) return null;
  const tier = d.tier === "cloud_managed" ? "cloud" : "paired";
  const connected = d.connected === true;
  return {
    key: `cloud:${d.id}`,
    route: "cloud",
    platform: nonEmpty(d.platform)?.toLowerCase() === "ios" ? "ios" : "android",
    tier,
    link: tier,
    name: nonEmpty(d.name) ?? d.id,
    detail: d.id,
    ready: connected,
    connected,
    state: connected ? "Online" : "Offline",
    id: d.id,
  };
}

export async function listCloudDevices(options = {}) {
  try {
    const { apiKey, apiUrl } = resolveCredentialBundle(options);
    if (!apiKey) {
      return { status: "no_key", devices: [], error: null };
    }
    const listed = await apiRequest("GET", "/v1/devices", undefined, {
      ...options,
      apiKey,
      apiUrl,
    });
    const devices = (Array.isArray(listed.data) ? listed.data : [])
      .map(normalizeCloudDevice)
      .filter(Boolean);
    return { status: "ok", devices, error: null };
  } catch (error) {
    return { status: "error", devices: [], error: formatLusorError(error) };
  }
}

function pngDimensions(bytes) {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

export async function readBoundedBytes(response, maxBytes = PNG_MAX_BYTES, onLimit = null) {
  const clHeader = response.headers.get("content-length");
  if (clHeader !== null && clHeader !== "") {
    const contentLength = Number(clHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      if (onLimit) onLimit();
      await response.body?.cancel?.().catch(() => {});
      throw new Error("screenshot exceeds size limit");
    }
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        if (onLimit) onLimit();
        await reader.cancel().catch(() => {});
        throw new Error("screenshot exceeds size limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  return Buffer.concat(chunks, total);
}

export async function fetchPngBuffer(link, { maxBytes = PNG_MAX_BYTES, fetchImpl = fetch } = {}) {
  let bytes;
  if (typeof link === "string" && link.startsWith(DATA_PNG_PREFIX)) {
    const b64 = link.slice(DATA_PNG_PREFIX.length);
    const maxBase64Len = Math.ceil((maxBytes * 4) / 3) + 16;
    if (b64.length > maxBase64Len) {
      throw new Error("screenshot exceeds size limit");
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
      throw new Error("screenshot payload is not a valid PNG");
    }
    bytes = Buffer.from(b64, "base64");
    if (bytes.length > maxBytes) {
      throw new Error("screenshot exceeds size limit");
    }
  } else {
    const url = new URL(link);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error("screenshot link must be a plain https:// URL");
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(CALL_MS)]);
    const response = await fetchImpl(url, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "error",
      signal,
    });
    if (!response.ok) {
      await response.body?.cancel?.().catch(() => {});
      throw new Error(`screenshot download returned ${response.status}`);
    }
    bytes = await readBoundedBytes(response, maxBytes, () => controller.abort());
  }
  const size = bytes.length <= maxBytes ? pngDimensions(bytes) : null;
  if (!size) throw new Error("screenshot payload is not a valid PNG");
  return { png: bytes, image: size };
}

export function validateDirectActions(list) {
  if (!Array.isArray(list) || list.length < 1 || list.length > 20) {
    throw new LusorRefusal("send between 1 and 20 actions");
  }
  return list.map((action) => {
    const fields = DIRECT_FIELDS[action?.type];
    if (!fields) throw new LusorRefusal(`unknown action ${JSON.stringify(action?.type)}`);
    const out = { type: action.type };
    for (const [name, kind] of Object.entries(fields)) {
      const v = action[name];
      if (v === undefined && kind === "duration") continue;
      const valid = kind === "text" ? typeof v === "string" && v.length >= 1 && v.length <= 8192
        : kind === "key" ? DIRECT_KEYS.has(v)
        : kind === "coord" ? Number.isFinite(v) && v >= 0
        : kind === "wait" ? Number.isInteger(v) && v >= 1 && v <= 30_000
        : Number.isInteger(v) && v >= 1 && v <= 60_000;
      if (!valid) throw new LusorRefusal(`${action.type}.${name} is out of range`);
      out[name] = kind === "coord" ? Math.round(v) : v;
    }
    return out;
  });
}

function parseOutput(output) {
  try {
    const parsed = JSON.parse(output ?? "null");
    return Array.isArray(parsed) ? parsed : parsed && typeof parsed === "object" ? [parsed] : [];
  } catch {
    return [];
  }
}

function validDims(width, height) {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? { width, height } : null;
}

function sleepAbortable(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener("abort", done, { once: true });
  });
}

async function waitForTurn(id, options) {
  const deadline = Date.now() + TURN_MS;
  for (;;) {
    const status = await apiRequest("GET", `/v1/interact/${encodeURIComponent(id)}`, undefined, options);
    if (status.status !== "processing" || Date.now() > deadline || options.signal?.aborted) return status;
    await sleepAbortable(POLL_MS, options.signal);
    if (options.signal?.aborted) {
      throw Object.assign(new Error("Lusor API request was canceled."), { name: "AbortError" });
    }
  }
}

export async function runCloudTurn({ deviceId, taskId = null, actions, apiKey, apiUrl, signal, fetchImpl } = {}) {
  if (!ID_RE.test(deviceId ?? "")) throw new LusorRefusal("invalid Lusor device id");
  if (taskId !== null && !ID_RE.test(taskId)) throw new LusorRefusal("invalid Lusor task id");
  const direct = validateDirectActions(actions);
  const creds = apiKey !== undefined || apiUrl !== undefined
    ? requireAtomicCredentials({ apiKey, apiUrl })
    : resolveCredentialBundle({});
  const options = {
    apiKey: creds.apiKey,
    apiUrl: creds.apiUrl,
    strictCredentials: true,
    ...(signal ? { signal } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  };

  let id = taskId;
  let liveViewUrl = null;
  if (id) {
    try {
      await apiRequest("POST", `/v1/interact/${encodeURIComponent(id)}`, { direct }, options);
    } catch (error) {
      if (error.status !== 404 && error.status !== 410) throw error;
      id = null;
    }
  }
  if (!id) {
    const started = await apiRequest("POST", "/v1/interact", { device: deviceId, direct }, options);
    id = nonEmpty(started.id);
    if (!id || !ID_RE.test(id)) throw new Error("unexpected_response: interact started without a task id");
    liveViewUrl = tagAppUrl(nonEmpty(started.liveViewUrl));
  }

  const status = await waitForTurn(id, options);
  if (status.status === "processing") {
    return { ok: false, taskId: id, liveViewUrl, screen: null, png: null, image: null, error: "Phone is still busy. Refresh in a moment." };
  }
  if (status.status !== "completed") {
    return {
      ok: false,
      taskId: id,
      liveViewUrl,
      screen: null,
      png: null,
      image: null,
      error: sanitizeCloudText(nonEmpty(status.error) ?? `Turn ended as ${status.status}.`, [creds.apiKey]),
    };
  }

  const results = parseOutput(status.output);
  const state = results.findLast((r) => r?.type === "state");
  const shot = results.findLast((r) => r?.type === "screenshot");
  const captured = nonEmpty(shot?.screenshot)
    ? await fetchPngBuffer(shot.screenshot, fetchImpl ? { fetchImpl } : {})
    : null;
  return {
    ok: true,
    taskId: id,
    liveViewUrl: liveViewUrl ?? tagAppUrl(nonEmpty(status.liveViewUrl)),
    screen: validDims(state?.screenWidth, state?.screenHeight),
    png: captured?.png ?? null,
    image: captured?.image ?? null,
    error: null,
  };
}

export function formatLusorError(error, secrets = []) {
  if (error instanceof LusorRefusal) return sanitizeCloudText(error.message, secrets);
  if (error?.name === "TimeoutError") return "Lusor API timed out.";
  if (error?.status === 401) return "Lusor rejected LUSOR_API_KEY. Create a new key in the Lusor app and export it in your shell.";
  if (error?.status === 402 || error?.code === "credits_exhausted") {
    const raw = nonEmpty(error?.message);
    if (raw && !/^(?:credits_exhausted|http_402)$/i.test(raw)) {
      const stripped = raw.replace(/^credits_exhausted:\s*/i, "").trim();
      if (stripped) return sanitizeCloudText(stripped, secrets);
    }
    return "Lusor Cloud credits exhausted. Add credits or enable overages in the Lusor app.";
  }
  if (error?.status === 409) {
    const raw = nonEmpty(error?.message);
    if (raw && !/^http_409$/i.test(raw)) {
      const stripped = raw.replace(/^[a-z0-9_]+:\s*/i, "").trim();
      if (stripped) return sanitizeCloudText(stripped, secrets);
    }
    return "Cloud phone is busy or paused.";
  }
  const cause = error?.cause?.code ?? error?.cause?.message;
  return sanitizeCloudText(`${error?.message ?? error}${cause ? ` (${cause})` : ""}`, secrets);
}
