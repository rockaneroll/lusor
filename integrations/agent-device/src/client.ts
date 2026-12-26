import { setTimeout as sleep } from 'node:timers/promises';
import {
  LUSOR_DEFAULT_POLL_TIMEOUT_MS,
  LUSOR_DEFAULT_REQUEST_TIMEOUT_MS,
  LUSOR_MAX_RETRY_AFTER_MS,
  LUSOR_PACKAGE_VERSION,
  LUSOR_POLL_INTERVAL_MS,
  LUSOR_SERVICE,
} from './constants.ts';
import { isLoopbackHostname } from './credentials.ts';
import { parseLusorDeviceList, type LusorDevice } from './device.ts';
import {
  errorSummary,
  LUSOR_ERROR_REASONS,
  LusorPluginError,
  redactSecrets,
  type LusorErrorCode,
} from './errors.ts';
import type { LusorDirectStateElement, LusorDirectStateResult } from './snapshot.ts';

export type LusorPressKey =
  | 'Enter'
  | 'Backspace'
  | 'Tab'
  | 'Escape'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'Search';

export type LusorDirectSelector =
  | Readonly<{ text: string; index?: number }>
  | Readonly<{ desc: string; index?: number }>
  | Readonly<{ res: string; index?: number }>;

export type LusorDirectAction =
  | Readonly<{ type: 'tap'; x: number; y: number; stealth?: boolean }>
  | Readonly<{ type: 'tap'; ref: string; seq?: number; stealth?: boolean }>
  | Readonly<{ type: 'tap'; text: string; index?: number; stealth?: boolean }>
  | Readonly<{ type: 'tap'; desc: string; index?: number; stealth?: boolean }>
  | Readonly<{ type: 'tap'; res: string; index?: number; stealth?: boolean }>
  | Readonly<{ type: 'fill'; ref: string; seq?: number; text: string; clear?: boolean; stealth?: boolean }>
  | Readonly<{
      type: 'fill';
      selector: LusorDirectSelector;
      text: string;
      clear?: boolean;
      stealth?: boolean;
    }>
  | Readonly<{
      type: 'swipe';
      startX: number;
      startY: number;
      endX: number;
      endY: number;
      durationMs?: number;
      stealth?: boolean;
    }>
  | Readonly<{ type: 'type'; text: string; clear?: boolean; stealth?: boolean }>
  | Readonly<{ type: 'key'; key: LusorPressKey }>
  | Readonly<{ type: 'key'; keyCode: number }>
  | Readonly<{ type: 'clear' }>
  | Readonly<{ type: 'back' }>
  | Readonly<{ type: 'home' }>
  | Readonly<{ type: 'recent' }>
  | Readonly<{ type: 'openApp'; app: string; activity?: string }>
  | Readonly<{ type: 'stopApp'; app: string }>
  | Readonly<{ type: 'wait'; ms: number }>
  | Readonly<{ type: 'screenshot' }>
  | Readonly<{ type: 'state' }>
  | Readonly<{ type: 'setClipboard'; text: string }>
  | Readonly<{
      type: 'openUrl';
      url?: string;
      app?: string;
      action?: string;
      extras?: Readonly<Record<string, string | number | boolean>>;
    }>;

export type LusorDirectScreenshotResult = Readonly<{
  type: 'screenshot';
  ok: boolean;
  durationMs?: number;
  screenshot: string;
  mimeType?: string;
  width?: number;
  height?: number;
}>;

export type LusorDirectActionResult = Readonly<Record<string, unknown>> & {
  type?: string;
  ok?: boolean;
  durationMs?: number;
};

export type LusorInteractStartResult = Readonly<{
  id: string;
  liveViewUrl?: string;
}>;

export type LusorInteractStatusResult = Readonly<{
  success: boolean;
  status: string;
  output: string | null;
  error: string | null;
  recordingUrl?: string;
  creditsUsed?: number;
}>;

export type LusorInteractStopResult = Readonly<{
  success: boolean;
  id: string;
  status?: string;
  sessionDurationMs?: number;
}>;

export type LusorClientOptions = Readonly<{
  apiUrl: string;
  token: string;
  clientVersion: string;
  isAttached?: boolean;
  assertActive?: () => void;
  fetchFn?: typeof fetch;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  requestTimeoutMs?: number;
}>;

export type LusorClient = Readonly<{
  readonly apiUrl: string;
  readonly isAttached: boolean;
  listDevices(signal?: AbortSignal): Promise<LusorDevice[]>;
  startDirectInteract(params: Readonly<{
    deviceId: string;
    direct: LusorDirectAction | readonly LusorDirectAction[];
    read?: 'hybrid' | 'screen' | 'tree';
    idempotencyKey?: string;
    signal?: AbortSignal;
  }>): Promise<LusorInteractStartResult>;
  continueDirectInteract(params: Readonly<{
    interactId: string;
    direct: LusorDirectAction | readonly LusorDirectAction[];
    read?: 'hybrid' | 'screen' | 'tree';
    idempotencyKey?: string;
    signal?: AbortSignal;
  }>): Promise<Readonly<{ id: string }>>;
  getInteractStatus(interactId: string, signal?: AbortSignal): Promise<LusorInteractStatusResult>;
  runDirectActions(params: Readonly<{
    interactId?: string;
    deviceId: string;
    direct: LusorDirectAction | readonly LusorDirectAction[];
    read?: 'hybrid' | 'screen' | 'tree';
    signal?: AbortSignal;
    onCreated?: (created: LusorInteractStartResult) => void;
  }>): Promise<
    Readonly<{
      interactId: string;
      liveViewUrl?: string;
      output: unknown;
      status: LusorInteractStatusResult;
    }>
  >;
  stopInteract(interactId: string, signal?: AbortSignal): Promise<LusorInteractStopResult | null>;
  downloadScreenshotBytes(screenshotRef: string, signal?: AbortSignal): Promise<Buffer>;
}>;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DATA_URL_PNG_PREFIX_RE = /^data:image\/(?:png|webp|jpeg);base64,([A-Za-z0-9+/=\s]+)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function readOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function extractApiError(payload: unknown): { code?: string; message?: string } {
  if (!isRecord(payload)) return {};
  const code = readOptionalString(payload.error) ?? readOptionalString(payload.code);
  const message = readOptionalString(payload.message);
  return { ...(code ? { code } : {}), ...(message ? { message } : {}) };
}

function mapInteractFailureCode(rawError: string | null): LusorErrorCode {
  if (!rawError) return 'COMMAND_FAILED';
  const prefix = rawError.split(':')[0]?.trim().toLowerCase() ?? '';
  switch (prefix) {
    case 'app_not_installed':
    case 'unknown_app':
      return 'APP_NOT_INSTALLED';
    case 'device_busy':
      return 'DEVICE_IN_USE';
    case 'phone_not_ready':
    case 'device_paused':
    case 'phone_offline':
    case 'device_route_unavailable':
      return 'DEVICE_NOT_FOUND';
    case 'unsupported_address':
    case 'not_supported':
    case 'unsupported_platform':
      return 'UNSUPPORTED_OPERATION';
    case 'invalid_address':
    case 'bad_request':
      return 'INVALID_ARGS';
    default:
      return 'COMMAND_FAILED';
  }
}

function composeSignal(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return signal === undefined ? timeoutSignal : AbortSignal.any([signal, timeoutSignal]);
}

function isAbortError(error: unknown, signal: AbortSignal | undefined): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === 'AbortError';
}

export function parseDirectStateResult(raw: unknown): LusorDirectStateResult {
  const item = Array.isArray(raw) ? raw.at(-1) : raw;
  if (!isRecord(item) || !Array.isArray(item.elements)) {
    throw new LusorPluginError(
      'COMMAND_FAILED',
      `${LUSOR_SERVICE} returned an invalid state snapshot payload.`,
      { reason: LUSOR_ERROR_REASONS.responseInvalid },
    );
  }
  const elements: LusorDirectStateElement[] = [];
  for (const rawEl of item.elements) {
    if (!isRecord(rawEl)) continue;
    let frame: readonly [number, number, number, number] | undefined;
    if (
      Array.isArray(rawEl.frame) &&
      rawEl.frame.length === 4 &&
      rawEl.frame.every((v): v is number => typeof v === 'number' && Number.isFinite(v))
    ) {
      frame = [rawEl.frame[0]!, rawEl.frame[1]!, rawEl.frame[2]!, rawEl.frame[3]!];
    }
    const ref = readOptionalString(rawEl.ref);
    const text = readOptionalString(rawEl.text);
    const desc = readOptionalString(rawEl.desc);
    const id = readOptionalString(rawEl.id);
    const cls = readOptionalString(rawEl.class);
    const value = readOptionalString(rawEl.value);
    elements.push(
      Object.freeze({
        ...(ref ? { ref } : {}),
        ...(frame ? { frame } : {}),
        ...(text ? { text } : {}),
        ...(desc ? { desc } : {}),
        ...(id ? { id } : {}),
        ...(cls ? { class: cls } : {}),
        ...(value ? { value } : {}),
      }),
    );
  }
  const seq = readOptionalNumber(item.seq) ?? 0;
  const screenWidth = readOptionalNumber(item.screenWidth);
  const screenHeight = readOptionalNumber(item.screenHeight);
  const durationMs = readOptionalNumber(item.durationMs);
  return Object.freeze({
    type: 'state',
    ok: item.ok !== false,
    ...(durationMs === undefined ? {} : { durationMs }),
    seq,
    elements,
    elementCount: readOptionalNumber(item.elementCount) ?? elements.length,
    ...(screenWidth === undefined ? {} : { screenWidth }),
    ...(screenHeight === undefined ? {} : { screenHeight }),
  });
}

export function parseDirectScreenshotResult(raw: unknown): LusorDirectScreenshotResult {
  const item = Array.isArray(raw) ? raw.at(-1) : raw;
  if (!isRecord(item) || typeof item.screenshot !== 'string' || item.screenshot.trim().length === 0) {
    throw new LusorPluginError(
      'COMMAND_FAILED',
      `${LUSOR_SERVICE} returned an invalid screenshot payload.`,
      { reason: LUSOR_ERROR_REASONS.responseInvalid },
    );
  }
  const durationMs = readOptionalNumber(item.durationMs);
  const width = readOptionalNumber(item.width);
  const height = readOptionalNumber(item.height);
  const mimeType = readOptionalString(item.mimeType);
  return Object.freeze({
    type: 'screenshot',
    ok: item.ok !== false,
    ...(durationMs === undefined ? {} : { durationMs }),
    screenshot: item.screenshot.trim(),
    ...(mimeType === undefined ? {} : { mimeType }),
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  });
}

export function createLusorClient(options: LusorClientOptions): LusorClient {
  const apiUrl = options.apiUrl.replace(/\/+$/, '');
  const apiOrigin = new URL(apiUrl).origin;
  const allowLoopbackHttp = isLoopbackHostname(new URL(apiUrl).hostname);
  const isAttached = options.isAttached === true;
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const pollIntervalMs = options.pollIntervalMs ?? LUSOR_POLL_INTERVAL_MS;
  const pollTimeoutMs = options.pollTimeoutMs ?? LUSOR_DEFAULT_POLL_TIMEOUT_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? LUSOR_DEFAULT_REQUEST_TIMEOUT_MS;
  const userAgent = `@lusor/agent-device/${LUSOR_PACKAGE_VERSION} agent-device/${options.clientVersion}`;
  const secrets = [options.token];

  const assertActive = (): void => {
    options.assertActive?.();
  };

  const requestJson = async (params: Readonly<{
    method: 'GET' | 'POST';
    path: string;
    body?: unknown;
    idempotencyKey?: string;
    signal?: AbortSignal;
    allowNotFound?: boolean;
  }>): Promise<{ status: number; payload: unknown }> => {
    assertActive();
    if (params.signal?.aborted) {
      throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE} request was canceled.`, {
        reason: LUSOR_ERROR_REASONS.requestCanceled,
        dispatched: 'no',
      });
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${options.token}`,
      'User-Agent': userAgent,
    };
    if (params.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (params.idempotencyKey !== undefined) {
      headers['Idempotency-Key'] = params.idempotencyKey;
    }

    let response: Response;
    try {
      response = await fetchImpl(`${apiUrl}${params.path}`, {
        method: params.method,
        headers,
        ...(params.body === undefined ? {} : { body: JSON.stringify(params.body) }),
        redirect: 'error',
        signal: composeSignal(params.signal, requestTimeoutMs),
      });
    } catch (error) {
      if (isAbortError(error, params.signal) && params.signal?.aborted) {
        throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE} request was canceled.`, {
          reason: LUSOR_ERROR_REASONS.requestCanceled,
        });
      }
      throw new LusorPluginError(
        'COMMAND_FAILED',
        `${LUSOR_SERVICE} API request failed: ${errorSummary(error, secrets)}`,
        { retriable: true },
      );
    }

    const rawText = await response.text().catch(() => '');
    let payload: unknown = null;
    if (rawText.trim().length > 0) {
      try {
        payload = JSON.parse(rawText);
      } catch {
        payload = null;
      }
    }

    if (response.ok || (params.allowNotFound && response.status === 404)) {
      return { status: response.status, payload };
    }

    const apiError = extractApiError(payload);
    const safeMessage = redactSecrets(
      apiError.message ?? apiError.code ?? `HTTP ${response.status}`,
      secrets,
    );

    if (response.status === 401 || response.status === 403) {
      if (isAttached) {
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `The ${LUSOR_SERVICE} session token was rejected (${response.status}).`,
          {
            reason: LUSOR_ERROR_REASONS.tokenRejected,
            hint: 'Run agent-device connect again to renew the session token.',
          },
        );
      }
      throw new LusorPluginError(
        'UNAUTHORIZED',
        `${LUSOR_SERVICE} rejected the API key (${response.status}): ${safeMessage}`,
        {
          hint: 'Verify LUSOR_API_KEY and retry.',
        },
      );
    }

    if (response.status === 404) {
      const code = apiError.code?.toLowerCase();
      throw new LusorPluginError(
        code?.includes('device') ? 'DEVICE_NOT_FOUND' : 'SESSION_NOT_FOUND',
        `${LUSOR_SERVICE} resource not found: ${safeMessage}`,
      );
    }

    if (response.status === 409) {
      const code = apiError.code?.toLowerCase() ?? '';
      if (code === 'device_paused' || code === 'device_route_unavailable') {
        throw new LusorPluginError('DEVICE_NOT_FOUND', `${LUSOR_SERVICE}: ${safeMessage}`);
      }
      if (code === 'task_running') {
        throw new LusorPluginError('DEVICE_IN_USE', `${LUSOR_SERVICE}: ${safeMessage}`, {
          retriable: true,
        });
      }
      throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE}: ${safeMessage}`);
    }

    if (response.status === 429) {
      const retryAfterRaw = response.headers.get('retry-after');
      const retryAfterSec = retryAfterRaw !== null ? Number(retryAfterRaw) : Number.NaN;
      const retryAfterMs =
        Number.isFinite(retryAfterSec) && retryAfterSec > 0
          ? Math.min(Math.round(retryAfterSec * 1_000), LUSOR_MAX_RETRY_AFTER_MS)
          : undefined;
      if (apiError.code === 'device_busy') {
        throw new LusorPluginError('DEVICE_IN_USE', `${LUSOR_SERVICE}: ${safeMessage}`, {
          retriable: true,
          ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
        });
      }
      throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE} rate limit exceeded: ${safeMessage}`, {
        retriable: true,
        ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
      });
    }

    if (response.status === 400) {
      throw new LusorPluginError(
        apiError.code === 'direct_not_supported' ? 'UNSUPPORTED_OPERATION' : 'INVALID_ARGS',
        `${LUSOR_SERVICE} rejected the request: ${safeMessage}`,
      );
    }

    throw new LusorPluginError(
      'COMMAND_FAILED',
      `${LUSOR_SERVICE} API error (${response.status}): ${safeMessage}`,
      { retriable: response.status >= 500 },
    );
  };

  const getInteractStatus = async (
    interactId: string,
    signal?: AbortSignal,
  ): Promise<LusorInteractStatusResult> => {
    const { payload } = await requestJson({
      method: 'GET',
      path: `/v1/interact/${encodeURIComponent(interactId)}`,
      signal,
    });
    if (!isRecord(payload) || typeof payload.status !== 'string') {
      throw new LusorPluginError(
        'COMMAND_FAILED',
        `${LUSOR_SERVICE} returned an invalid /v1/interact status payload.`,
        { reason: LUSOR_ERROR_REASONS.responseInvalid },
      );
    }
    const output = typeof payload.output === 'string' ? payload.output : null;
    const error = typeof payload.error === 'string' ? redactSecrets(payload.error, secrets) : null;
    const recordingUrl = readOptionalString(payload.recordingUrl);
    const creditsUsed = readOptionalNumber(payload.creditsUsed);
    return Object.freeze({
      success: payload.success === true,
      status: payload.status,
      output,
      error,
      ...(recordingUrl === undefined ? {} : { recordingUrl }),
      ...(creditsUsed === undefined ? {} : { creditsUsed }),
    });
  };

  const waitForInteractTurn = async (
    interactId: string,
    signal?: AbortSignal,
  ): Promise<{ output: unknown; status: LusorInteractStatusResult }> => {
    const deadline = Date.now() + pollTimeoutMs;
    while (true) {
      assertActive();
      const status = await getInteractStatus(interactId, signal);
      if (status.status === 'completed') {
        let parsed: unknown = null;
        if (status.output !== null && status.output.trim().length > 0) {
          try {
            parsed = JSON.parse(status.output);
          } catch {
            parsed = status.output;
          }
        }
        return { output: parsed, status };
      }
      if (status.status === 'failed' || status.status === 'cancelled' || status.status === 'canceled') {
        const message =
          status.error ?? `${LUSOR_SERVICE} interact turn ended with status "${status.status}".`;
        throw new LusorPluginError(mapInteractFailureCode(status.error), message);
      }
      if (status.status === 'awaiting_human') {
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `${LUSOR_SERVICE} interact turn requires human input.`,
        );
      }
      if (Date.now() >= deadline) {
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `Timed out waiting for ${LUSOR_SERVICE} interact turn ${interactId} to complete.`,
          { retriable: true },
        );
      }
      try {
        await sleep(pollIntervalMs, undefined, signal === undefined ? {} : { signal });
      } catch (error) {
        if (isAbortError(error, signal)) {
          throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE} action was canceled.`, {
            reason: LUSOR_ERROR_REASONS.requestCanceled,
          });
        }
        throw error;
      }
    }
  };

  const startDirectInteract: LusorClient['startDirectInteract'] = async (params) => {
    const { payload } = await requestJson({
      method: 'POST',
      path: '/v1/interact',
      body: {
        device: params.deviceId,
        direct: params.direct,
        ...(params.read === undefined ? {} : { read: params.read }),
      },
      idempotencyKey: params.idempotencyKey,
      signal: params.signal,
    });
    if (!isRecord(payload) || typeof payload.id !== 'string' || payload.id.trim().length === 0) {
      throw new LusorPluginError(
        'COMMAND_FAILED',
        `${LUSOR_SERVICE} did not return a session id from POST /v1/interact.`,
        { reason: LUSOR_ERROR_REASONS.responseInvalid },
      );
    }
    const liveViewUrl = readOptionalString(payload.liveViewUrl);
    return Object.freeze({
      id: payload.id.trim(),
      ...(liveViewUrl === undefined ? {} : { liveViewUrl }),
    });
  };

  const continueDirectInteract: LusorClient['continueDirectInteract'] = async (params) => {
    const { payload } = await requestJson({
      method: 'POST',
      path: `/v1/interact/${encodeURIComponent(params.interactId)}`,
      body: {
        direct: params.direct,
        ...(params.read === undefined ? {} : { read: params.read }),
      },
      idempotencyKey: params.idempotencyKey,
      signal: params.signal,
    });
    const id =
      isRecord(payload) && typeof payload.id === 'string' && payload.id.trim().length > 0
        ? payload.id.trim()
        : params.interactId;
    return Object.freeze({ id });
  };

  return Object.freeze({
    apiUrl,
    isAttached,
    listDevices: async (signal) => {
      const { payload } = await requestJson({
        method: 'GET',
        path: '/v1/devices',
        signal,
      });
      return parseLusorDeviceList(payload);
    },
    startDirectInteract,
    continueDirectInteract,
    getInteractStatus,
    runDirectActions: async (params) => {
      let interactId = params.interactId;
      let liveViewUrl: string | undefined;
      if (interactId === undefined) {
        const started = await startDirectInteract({
          deviceId: params.deviceId,
          direct: params.direct,
          read: params.read,
          signal: params.signal,
        });
        interactId = started.id;
        liveViewUrl = started.liveViewUrl;
        params.onCreated?.(started);
      } else {
        await continueDirectInteract({
          interactId,
          direct: params.direct,
          read: params.read,
          signal: params.signal,
        });
      }
      const settled = await waitForInteractTurn(interactId, params.signal);
      return Object.freeze({
        interactId,
        ...(liveViewUrl === undefined ? {} : { liveViewUrl }),
        output: settled.output,
        status: settled.status,
      });
    },
    stopInteract: async (interactId, signal) => {
      const { status, payload } = await requestJson({
        method: 'POST',
        path: `/v1/interact/${encodeURIComponent(interactId)}/stop`,
        signal,
        allowNotFound: true,
      });
      if (status === 404) return null;
      const resultStatus = isRecord(payload) ? readOptionalString(payload.status) : undefined;
      const sessionDurationMs = isRecord(payload)
        ? readOptionalNumber(payload.sessionDurationMs)
        : undefined;
      return Object.freeze({
        success: true,
        id: interactId,
        ...(resultStatus === undefined ? {} : { status: resultStatus }),
        ...(sessionDurationMs === undefined ? {} : { sessionDurationMs }),
      });
    },
    downloadScreenshotBytes: async (screenshotRef, signal) => {
      assertActive();
      const dataMatch = DATA_URL_PNG_PREFIX_RE.exec(screenshotRef);
      if (dataMatch) {
        const bytes = Buffer.from(dataMatch[1]!.replace(/\s+/g, ''), 'base64');
        if (bytes.length === 0) {
          throw new LusorPluginError(
            'COMMAND_FAILED',
            `${LUSOR_SERVICE} returned an empty inline screenshot.`,
            { reason: LUSOR_ERROR_REASONS.responseInvalid },
          );
        }
        return bytes;
      }
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(screenshotRef);
      } catch {
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `${LUSOR_SERVICE} returned an invalid screenshot URL.`,
          { reason: LUSOR_ERROR_REASONS.responseInvalid },
        );
      }
      const isHttps = parsedUrl.protocol === 'https:';
      const isAllowedLoopback =
        allowLoopbackHttp && parsedUrl.protocol === 'http:' && isLoopbackHostname(parsedUrl.hostname);
      if ((!isHttps && !isAllowedLoopback) || parsedUrl.username || parsedUrl.password) {
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `${LUSOR_SERVICE} returned an unsafe screenshot URL.`,
          { reason: LUSOR_ERROR_REASONS.responseInvalid },
        );
      }
      const headers: Record<string, string> = {
        Accept: 'image/png, image/*;q=0.8',
        'User-Agent': userAgent,
      };
      // INVARIANT: never forward Bearer credentials to cross-origin or presigned artifact hosts.
      if (
        parsedUrl.origin === apiOrigin &&
        !parsedUrl.searchParams.has('sig') &&
        !parsedUrl.searchParams.has('X-Amz-Signature')
      ) {
        headers.Authorization = `Bearer ${options.token}`;
      }
      let response: Response;
      try {
        response = await fetchImpl(parsedUrl.href, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal: composeSignal(signal, requestTimeoutMs),
        });
      } catch (error) {
        if (isAbortError(error, signal) && signal?.aborted) {
          throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE} screenshot download was canceled.`, {
            reason: LUSOR_ERROR_REASONS.requestCanceled,
          });
        }
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `${LUSOR_SERVICE} screenshot download failed: ${errorSummary(error, secrets)}`,
          { retriable: true },
        );
      }
      if (!response.ok) {
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `${LUSOR_SERVICE} screenshot download failed (HTTP ${response.status}).`,
          { retriable: response.status >= 500 },
        );
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length < PNG_MAGIC.length || !buffer.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)) {
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `${LUSOR_SERVICE} screenshot response did not contain valid PNG data.`,
          { reason: LUSOR_ERROR_REASONS.responseInvalid },
        );
      }
      return buffer;
    },
  });
}
