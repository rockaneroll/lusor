import type { ProviderPluginHost } from 'agent-device/plugins';

// INVARIANT: matches agent-device kernel's Symbol.for('agent-device.AppError') realm marker.
const APP_ERROR_MARKER = Symbol.for('agent-device.AppError');

export type LusorErrorCode =
  | 'INVALID_ARGS'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_IN_USE'
  | 'APP_NOT_INSTALLED'
  | 'UNSUPPORTED_PLATFORM'
  | 'UNSUPPORTED_OPERATION'
  | 'COMMAND_FAILED'
  | 'SESSION_NOT_FOUND'
  | 'UNAUTHORIZED';

export type LusorErrorDetails = Record<string, unknown> & {
  reason?: string;
  hint?: string;
  retriable?: boolean;
  dispatched?: 'no' | 'unknown';
};

export const LUSOR_ERROR_REASONS = {
  missingCredentials: 'missing_provider_credentials',
  tokenRejected: 'cloud_attachment_token_rejected',
  attachmentInvalid: 'provider-attachment-invalid',
  attachmentOriginRefused: 'provider-attachment-origin-refused',
  requestCanceled: 'request_canceled',
  unsupportedProviderMode: 'unsupported-provider-mode',
  unsupportedDeviceKind: 'unsupported-device-kind',
  ownerCapabilityMissing: 'owner-capability-missing',
  providerSessionUnavailable: 'provider-session-unavailable',
  providerInteractorMissing: 'provider-interactor-missing',
  leaseReleasing: 'provider-lease-releasing',
  runtimeShuttingDown: 'runtime-shutting-down',
  unsupportedPlatform: 'unsupported_platform',
  responseInvalid: 'provider-invalid-response',
  viewportUnavailable: 'provider-viewport-unavailable',
} as const;

export class LusorPluginError extends Error {
  readonly code: LusorErrorCode;
  readonly details?: LusorErrorDetails;
  override readonly cause?: unknown;

  constructor(
    code: LusorErrorCode,
    message: string,
    details?: LusorErrorDetails,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
    Object.defineProperty(this, APP_ERROR_MARKER, { value: true });
    this.code = code;
    if (details !== undefined) this.details = details;
    if (cause !== undefined) this.cause = cause;
  }
}

export function createPluginError(
  code: LusorErrorCode,
  message: string,
  details?: LusorErrorDetails,
  options?: { cause?: unknown; host?: ProviderPluginHost },
): Error {
  if (options?.host !== undefined) {
    const error = options.host.createError(code, message, details);
    if (options.cause !== undefined && 'cause' in error) {
      (error as { cause?: unknown }).cause = options.cause;
    }
    return error;
  }
  return new LusorPluginError(code, message, details, options?.cause);
}

export function isLusorPluginError(value: unknown): value is LusorPluginError {
  return (
    typeof value === 'object' &&
    value !== null &&
    APP_ERROR_MARKER in value &&
    (value as Record<symbol, unknown>)[APP_ERROR_MARKER] === true
  );
}

const BEARER_HEADER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const API_KEY_PATTERN_RE = /\b(?:lsk|lusor|sk)_[A-Za-z0-9_-]{8,}\b/g;

export function redactSecrets(
  text: string,
  secrets: readonly (string | undefined)[] = [],
): string {
  let sanitized = text;
  for (const raw of secrets) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      sanitized = sanitized.split(trimmed).join('[REDACTED]');
    }
    if (raw !== trimmed && raw.length > 0) {
      sanitized = sanitized.split(raw).join('[REDACTED]');
    }
  }
  sanitized = sanitized.replace(BEARER_HEADER_RE, 'Bearer [REDACTED]');
  sanitized = sanitized.replace(API_KEY_PATTERN_RE, '[REDACTED]');
  return sanitized;
}

export function errorSummary(
  error: unknown,
  secrets: readonly (string | undefined)[] = [],
): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redactSecrets(raw, secrets);
}
