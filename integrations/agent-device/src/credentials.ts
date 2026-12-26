import { scryptSync } from 'node:crypto';
import type { AttachmentInput, ProviderPluginHost } from 'agent-device/plugins';
import {
  LUSOR_API_KEYS_URL,
  LUSOR_API_KEY_VARIABLE,
  LUSOR_API_URL_VARIABLE,
  LUSOR_DEFAULT_API_URL,
  LUSOR_DEFAULT_APP_URL,
  LUSOR_DEVICE_ID_VARIABLE,
  LUSOR_PROVIDER,
} from './constants.ts';
import { createPluginError, LUSOR_ERROR_REASONS, LusorPluginError } from './errors.ts';

export type LusorPlatform = 'android' | 'ios';

export type LusorCredentials = Readonly<{
  apiKey: string;
  apiUrl: string;
  deviceId?: string;
}>;

export type LusorAttachedRoute = Readonly<{
  apiUrl: string;
  deviceId: string;
  platform: LusorPlatform;
  sessionId: string;
  sessionToken: string;
  expiresAt: string;
  expiresAtMs: number;
  interactId?: string;
}>;

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_DEVICE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const TOKEN_UNSAFE_RE = /[\s\u0000-\u001f\u007f]/u;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const RUNTIME_INSTANCE_KEY_LENGTH_BYTES = 32;
const RUNTIME_INSTANCE_SCRYPT_COST = 16_384;
const RUNTIME_INSTANCE_SCRYPT_BLOCK_SIZE = 8;
const RUNTIME_INSTANCE_SCRYPT_PARALLELISM = 1;
const RUNTIME_INSTANCE_SCRYPT_MAX_MEMORY = 64 * 1024 * 1024;

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(lower);
}

export function validateDirectApiUrl(
  raw: string | undefined,
  host?: ProviderPluginHost,
): string {
  const trimmed = raw?.trim();
  if (!trimmed) return LUSOR_DEFAULT_API_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw createPluginError(
      'INVALID_ARGS',
      `${LUSOR_API_URL_VARIABLE} must be a valid https URL.`,
      {
        hint: `Set ${LUSOR_API_URL_VARIABLE} to ${LUSOR_DEFAULT_API_URL} or omit it to use the default.`,
      },
      { host },
    );
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw createPluginError(
      'INVALID_ARGS',
      `${LUSOR_API_URL_VARIABLE} must not contain embedded credentials.`,
      { hint: `Pass credentials through ${LUSOR_API_KEY_VARIABLE} instead of the URL.` },
      { host },
    );
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw createPluginError(
      'INVALID_ARGS',
      `${LUSOR_API_URL_VARIABLE} must not include query parameters or a hash fragment.`,
      undefined,
      { host },
    );
  }
  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp = parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname);
  if (!isHttps && !isLoopbackHttp) {
    throw createPluginError(
      'INVALID_ARGS',
      `${LUSOR_API_URL_VARIABLE} must use https (http is allowed only for loopback addresses).`,
      {
        hint: `Use an https URL such as ${LUSOR_DEFAULT_API_URL}.`,
      },
      { host },
    );
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

export function requireLusorCredentials(
  env: Readonly<Record<string, string | undefined>>,
  command: string,
  host?: ProviderPluginHost,
): LusorCredentials {
  const apiKey = env[LUSOR_API_KEY_VARIABLE]?.trim();
  if (!apiKey) {
    throw createPluginError(
      'INVALID_ARGS',
      `${command} requires a Lusor API key.`,
      {
        reason: LUSOR_ERROR_REASONS.missingCredentials,
        hint: `Set ${LUSOR_API_KEY_VARIABLE} to a Lusor API key from ${LUSOR_API_KEYS_URL}.`,
        variables: [LUSOR_API_KEY_VARIABLE],
      },
      { host },
    );
  }
  if (TOKEN_UNSAFE_RE.test(apiKey)) {
    throw createPluginError(
      'INVALID_ARGS',
      `${LUSOR_API_KEY_VARIABLE} contains whitespace or control characters.`,
      {
        hint: `Copy a clean API key from ${LUSOR_API_KEYS_URL}.`,
      },
      { host },
    );
  }
  const apiUrl = validateDirectApiUrl(env[LUSOR_API_URL_VARIABLE], host);
  const rawDeviceId = env[LUSOR_DEVICE_ID_VARIABLE]?.trim();
  return {
    apiKey,
    apiUrl,
    ...(rawDeviceId ? { deviceId: rawDeviceId } : {}),
  };
}

export function lusorSessionViewerUrl(apiUrl: string, interactId: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(apiUrl);
  } catch {
    return undefined;
  }
  if (parsed.origin !== LUSOR_DEFAULT_API_URL) return undefined;
  return `${LUSOR_DEFAULT_APP_URL}/session/${encodeURIComponent(interactId)}`;
}

export function inspectLusorAttachment(
  input: AttachmentInput,
  options?: { nowMs?: number },
): Readonly<{ target: 'mobile'; assignment: string }> {
  const route = readLusorAttachedRoute(input, options);
  return Object.freeze({
    target: 'mobile' as const,
    assignment: lusorAttachmentAssignment(route),
  });
}

export function lusorAttachmentAssignment(
  route: Pick<LusorAttachedRoute, 'apiUrl' | 'deviceId' | 'platform'>,
): string {
  return `${route.apiUrl}/v1/devices/${encodeURIComponent(route.deviceId)}#${route.platform}`;
}

export function readLusorAttachedRoute(
  input: AttachmentInput,
  options?: { nowMs?: number },
): LusorAttachedRoute {
  if (typeof input !== 'object' || input === null) throw invalidAttachment();
  if (input.platform !== 'ios' && input.platform !== 'android') {
    throw invalidAttachment('Lusor hosted attachments support android and ios platforms only.');
  }
  if (typeof input.sessionId !== 'string' || !SAFE_ID_RE.test(input.sessionId)) {
    throw invalidAttachment('Hosted attachment sessionId is missing or invalid.');
  }
  const expiresAtMs =
    typeof input.expiresAt === 'string'
      ? parseStrictIsoTimestampMs(input.expiresAt)
      : undefined;
  const nowMs = options?.nowMs ?? Date.now();
  if (expiresAtMs === undefined) {
    throw invalidAttachment('Hosted attachment expiresAt must be a valid ISO-8601 timestamp.');
  }
  if (expiresAtMs <= nowMs) {
    throw new LusorPluginError('COMMAND_FAILED', 'The Lusor session token expired.', {
      reason: LUSOR_ERROR_REASONS.tokenRejected,
      hint: 'Reconnect to obtain a fresh Lusor session attachment.',
    });
  }
  if (typeof input.data !== 'object' || input.data === null || Array.isArray(input.data)) {
    throw invalidAttachment('Hosted attachment data must be an object.');
  }
  const sessionToken = readAttachmentToken(input);
  const apiUrl = readPinnedAttachmentApiUrl(input.data.apiUrl);
  const deviceId = readAttachmentDeviceId(input.data.deviceId);
  const interactId = readOptionalAttachmentInteractId(input.data.interactId);

  return Object.freeze({
    apiUrl,
    deviceId,
    platform: input.platform,
    sessionId: input.sessionId,
    sessionToken,
    expiresAt: input.expiresAt,
    expiresAtMs,
    ...(interactId === undefined ? {} : { interactId }),
  });
}

function parseStrictIsoTimestampMs(raw: string): number | undefined {
  const match = ISO_TIMESTAMP_RE.exec(raw);
  if (!match) return undefined;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return undefined;
  }

  const millisecond = match[7] === undefined ? 0 : Number(match[7].slice(0, 3).padEnd(3, '0'));
  const wallUtcDate = new Date(0);
  wallUtcDate.setUTCFullYear(year, month - 1, day);
  wallUtcDate.setUTCHours(hour, minute, second, millisecond);
  const wallUtcMs = wallUtcDate.getTime();
  if (
    !Number.isFinite(wallUtcMs) ||
    wallUtcDate.getUTCFullYear() !== year ||
    wallUtcDate.getUTCMonth() !== month - 1 ||
    wallUtcDate.getUTCDate() !== day ||
    wallUtcDate.getUTCHours() !== hour ||
    wallUtcDate.getUTCMinutes() !== minute ||
    wallUtcDate.getUTCSeconds() !== second ||
    wallUtcDate.getUTCMilliseconds() !== millisecond
  ) {
    return undefined;
  }

  let offsetMs = 0;
  if (match[8] !== 'Z') {
    const offsetSign = match[9] === '+' ? 1 : -1;
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 23 || offsetMinute > 59) return undefined;
    offsetMs = offsetSign * (offsetHour * 60 + offsetMinute) * 60_000;
  }

  const epochMs = wallUtcMs - offsetMs;
  return Number.isFinite(epochMs) ? epochMs : undefined;
}

function readAttachmentToken(input: AttachmentInput): string {
  const token = input.token;
  if (typeof token !== 'string' || token.length === 0 || TOKEN_UNSAFE_RE.test(token)) {
    throw invalidAttachment('Hosted attachment session token is missing or invalid.');
  }
  const dataToken = input.data.sessionToken;
  if (dataToken !== undefined) {
    if (
      typeof dataToken !== 'string' ||
      dataToken.length === 0 ||
      TOKEN_UNSAFE_RE.test(dataToken) ||
      dataToken !== token
    ) {
      throw invalidAttachment('Hosted attachment sessionToken does not match the attachment token.');
    }
  }
  return token;
}

function readPinnedAttachmentApiUrl(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw invalidAttachment('Hosted attachment data.apiUrl is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw invalidAttachment('Hosted attachment data.apiUrl is not a valid URL.');
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw invalidAttachment('Hosted attachment data.apiUrl must not contain credentials.');
  }
  if (parsed.origin !== LUSOR_DEFAULT_API_URL) {
    throw new LusorPluginError(
      'COMMAND_FAILED',
      `The Lusor attachment names an API URL outside ${LUSOR_DEFAULT_API_URL}.`,
      {
        reason: LUSOR_ERROR_REASONS.attachmentOriginRefused,
        hint: 'Run agent-device disconnect in this session, then connect again.',
      },
    );
  }
  if (parsed.search !== '' || parsed.hash !== '' || parsed.pathname !== '/') {
    throw invalidAttachment('Hosted attachment data.apiUrl must be the pinned Lusor API origin.');
  }
  if (raw !== LUSOR_DEFAULT_API_URL && raw !== `${LUSOR_DEFAULT_API_URL}/`) {
    throw invalidAttachment('Hosted attachment data.apiUrl must be in canonical origin form.');
  }
  return LUSOR_DEFAULT_API_URL;
}

function readAttachmentDeviceId(raw: unknown): string {
  if (typeof raw !== 'string' || !SAFE_DEVICE_ID_RE.test(raw)) {
    throw invalidAttachment('Hosted attachment data.deviceId must be a non-empty device identifier.');
  }
  return raw;
}

function readOptionalAttachmentInteractId(raw: unknown): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !SAFE_ID_RE.test(raw)) {
    throw invalidAttachment('Hosted attachment data.interactId is invalid.');
  }
  return raw;
}

function invalidAttachment(message = 'Invalid Lusor attachment.'): LusorPluginError {
  return new LusorPluginError('COMMAND_FAILED', message, {
    reason: LUSOR_ERROR_REASONS.attachmentInvalid,
    hint: 'Run agent-device disconnect in this session, then connect again.',
  });
}

export function resolveLusorRuntimeInstance(
  principal:
    | Readonly<{ kind: 'direct'; apiUrl: string; apiKey: string }>
    | Readonly<{ kind: 'attached'; assignment: string }>,
): string {
  const facts: Record<string, string> = Object.create(null) as Record<string, string>;
  facts.provider = LUSOR_PROVIDER;
  if (principal.kind === 'attached') {
    facts.attachedAssignment = principal.assignment;
  } else {
    facts.apiUrl = principal.apiUrl;
    facts.apiKey = principal.apiKey;
  }
  const digest = scryptSync(
    JSON.stringify(facts),
    `agent-device:${LUSOR_PROVIDER}-runtime-owner:v1`,
    RUNTIME_INSTANCE_KEY_LENGTH_BYTES,
    {
      N: RUNTIME_INSTANCE_SCRYPT_COST,
      r: RUNTIME_INSTANCE_SCRYPT_BLOCK_SIZE,
      p: RUNTIME_INSTANCE_SCRYPT_PARALLELISM,
      maxmem: RUNTIME_INSTANCE_SCRYPT_MAX_MEMORY,
    },
  );
  return `principal-${digest.toString('hex')}`;
}
