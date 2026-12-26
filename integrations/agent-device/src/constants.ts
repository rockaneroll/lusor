export const LUSOR_PROVIDER = 'lusor' as const;
export const LUSOR_SERVICE = 'Lusor' as const;
export const LUSOR_PACKAGE_VERSION = '0.1.0' as const;

export const LUSOR_API_KEY_VARIABLE = 'LUSOR_API_KEY' as const;
export const LUSOR_API_URL_VARIABLE = 'LUSOR_API_URL' as const;
export const LUSOR_DEVICE_ID_VARIABLE = 'LUSOR_DEVICE_ID' as const;

export const LUSOR_DEFAULT_API_URL = 'https://api.lusor.ai' as const;
export const LUSOR_DEFAULT_APP_URL = 'https://app.lusor.ai' as const;
export const LUSOR_API_KEYS_URL = `${LUSOR_DEFAULT_APP_URL}/settings/api-keys` as const;

export const LUSOR_POLL_INTERVAL_MS = 350;
export const LUSOR_DEFAULT_POLL_TIMEOUT_MS = 60_000;
export const LUSOR_DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const LUSOR_CLEANUP_STOP_TIMEOUT_MS = 5_000;
export const LUSOR_MAX_RETRY_AFTER_MS = 10_000;

export const LUSOR_DEFAULT_LONG_PRESS_MS = 800;
export const LUSOR_DEFAULT_SWIPE_DURATION_MS = 300;
export const LUSOR_MIN_SWIPE_DURATION_MS = 1;
export const LUSOR_MAX_SWIPE_DURATION_MS = 60_000;
export const LUSOR_MIN_WAIT_MS = 1;
export const LUSOR_MAX_WAIT_MS = 30_000;
export const LUSOR_MAX_CLIPBOARD_BYTES = 64 * 1024;
export const LUSOR_MAX_TYPE_CHARS = 8_192;
