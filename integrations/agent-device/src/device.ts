import { LUSOR_PROVIDER, LUSOR_SERVICE } from './constants.ts';
import type { LusorPlatform } from './credentials.ts';
import { LUSOR_ERROR_REASONS, LusorPluginError } from './errors.ts';

export type LusorDeviceInfo = {
  platform: 'apple' | 'android';
  appleOs?: 'ios';
  id: string;
  name: string;
  kind: 'device';
  target: 'mobile';
  booted: boolean;
  osVersion?: string;
};

export type LusorDevice = Readonly<{
  id: string;
  name: string | null;
  platform: LusorPlatform;
  connected: boolean;
  paused: boolean;
  releasing: boolean;
  settingUp: boolean;
  androidVersion: string | null;
  tier: 'cloud_managed' | 'byod' | null;
  timedPowerState: 'booting' | 'running' | 'paused' | null;
  activeSessionId: string | null;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function normalizeLusorPlatform(raw: unknown): LusorPlatform | undefined {
  if (typeof raw !== 'string') return undefined;
  const lower = raw.trim().toLowerCase();
  if (lower === 'android') return 'android';
  if (lower === 'ios' || lower === 'iphone' || lower === 'apple') return 'ios';
  return undefined;
}

function parseActiveSessionId(occupancy: unknown): string | null {
  if (!isRecord(occupancy)) return null;
  const active = occupancy.active;
  if (typeof active === 'string' && active.trim().length > 0) return active.trim();
  if (isRecord(active) && typeof active.id === 'string' && active.id.trim().length > 0) {
    return active.id.trim();
  }
  return null;
}

export function parseLusorDeviceList(payload: unknown): LusorDevice[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new LusorPluginError(
      'COMMAND_FAILED',
      `${LUSOR_SERVICE} returned an unexpected /v1/devices payload.`,
      { reason: LUSOR_ERROR_REASONS.responseInvalid },
    );
  }
  const devices: LusorDevice[] = [];
  for (const item of payload.data) {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.trim().length === 0) continue;
    const platform = normalizeLusorPlatform(item.platform);
    if (platform === undefined) continue;
    const tier =
      item.tier === 'cloud_managed' || item.tier === 'byod' ? item.tier : null;
    const timedPowerState =
      item.timedPowerState === 'booting' ||
      item.timedPowerState === 'running' ||
      item.timedPowerState === 'paused'
        ? item.timedPowerState
        : null;
    devices.push(
      Object.freeze({
        id: item.id.trim(),
        name: readNullableString(item.name),
        platform,
        connected: item.connected === true,
        paused: item.paused === true,
        releasing: item.releasing === true,
        settingUp: item.settingUp === true,
        androidVersion: readNullableString(item.androidVersion),
        tier,
        timedPowerState,
        activeSessionId: parseActiveSessionId(item.occupancy),
      }),
    );
  }
  return devices;
}

export function isLusorDeviceReady(device: LusorDevice): boolean {
  if (!device.connected || device.paused || device.releasing || device.settingUp) {
    return false;
  }
  if (device.timedPowerState !== null && device.timedPowerState !== 'running') {
    return false;
  }
  return true;
}

export function describeDeviceUnavailability(device: LusorDevice): string {
  if (device.releasing) return 'is being released';
  if (device.settingUp) return 'is still being set up';
  if (device.paused || device.timedPowerState === 'paused') return 'is paused';
  if (device.timedPowerState === 'booting') return 'is still booting';
  if (!device.connected) return 'is offline';
  return 'is unavailable';
}

export function selectLusorDevice(
  devices: readonly LusorDevice[],
  criteria: Readonly<{ platform: LusorPlatform; requestedDevice?: string }>,
): LusorDevice {
  const requested = criteria.requestedDevice?.trim();
  if (requested) {
    const exactId = devices.find((device) => device.id === requested);
    const matched =
      exactId ??
      devices.find(
        (device) =>
          device.name !== null && device.name.toLowerCase() === requested.toLowerCase(),
      );
    if (!matched) {
      throw new LusorPluginError(
        'DEVICE_NOT_FOUND',
        `${LUSOR_SERVICE} device "${requested}" was not found in this workspace.`,
        {
          hint: 'Check the device ID or name in your Lusor dashboard, or omit --device to select any ready phone.',
        },
      );
    }
    if (matched.platform !== criteria.platform) {
      throw new LusorPluginError(
        'UNSUPPORTED_PLATFORM',
        `${LUSOR_SERVICE} device "${matched.id}" is ${matched.platform}, not ${criteria.platform}.`,
        {
          reason: LUSOR_ERROR_REASONS.unsupportedPlatform,
          hint: `Reconnect with --platform ${matched.platform} or pick a ${criteria.platform} device.`,
        },
      );
    }
    if (!isLusorDeviceReady(matched)) {
      throw new LusorPluginError(
        'DEVICE_NOT_FOUND',
        `${LUSOR_SERVICE} device "${matched.id}" ${describeDeviceUnavailability(matched)}.`,
        {
          hint: 'Wait until the device is online and unpaused, or select another ready device.',
        },
      );
    }
    return matched;
  }

  const ready = devices.filter(
    (device) => device.platform === criteria.platform && isLusorDeviceReady(device),
  );
  if (ready.length === 0) {
    const platformCount = devices.filter((device) => device.platform === criteria.platform).length;
    throw new LusorPluginError(
      'DEVICE_NOT_FOUND',
      platformCount === 0
        ? `No ${criteria.platform} device is available in this ${LUSOR_SERVICE} workspace.`
        : `No ready ${criteria.platform} device is online in this ${LUSOR_SERVICE} workspace (${platformCount} found, none ready).`,
      {
        hint: `Connect or start a ${criteria.platform} phone in your Lusor workspace, then retry.`,
      },
    );
  }

  const sorted = [...ready].sort((left, right) => {
    const leftIdle = left.activeSessionId === null ? 0 : 1;
    const rightIdle = right.activeSessionId === null ? 0 : 1;
    if (leftIdle !== rightIdle) return leftIdle - rightIdle;
    const leftTier = left.tier === 'cloud_managed' ? 0 : 1;
    const rightTier = right.tier === 'cloud_managed' ? 0 : 1;
    if (leftTier !== rightTier) return leftTier - rightTier;
    return left.id.localeCompare(right.id);
  });
  return sorted[0]!;
}

export function platformForLusorLeaseBackend(backend: string): LusorPlatform | undefined {
  if (backend === 'ios-instance') return 'ios';
  if (backend === 'android-instance') return 'android';
  return undefined;
}

export function lusorDeviceId(platform: LusorPlatform, leaseId: string): string {
  return `${LUSOR_PROVIDER}:${platform}:${leaseId}`;
}

export function parseLusorDeviceId(
  value: string,
): { platform: LusorPlatform; leaseId: string } | undefined {
  const parts = value.split(':');
  if (parts.length !== 3) return undefined;
  const [prefix, platform, leaseId] = parts;
  if (prefix !== LUSOR_PROVIDER) return undefined;
  if (platform !== 'ios' && platform !== 'android') return undefined;
  if (!leaseId) return undefined;
  return { platform, leaseId };
}

export function buildLusorDeviceInfo(params: Readonly<{
  platform: LusorPlatform;
  leaseId: string;
  lusorDeviceId: string;
  name?: string | null;
  osVersion?: string | null;
}>): LusorDeviceInfo {
  const label = params.name?.trim() || `${LUSOR_SERVICE} ${params.platform} ${params.lusorDeviceId}`;
  return {
    platform: params.platform === 'ios' ? 'apple' : 'android',
    ...(params.platform === 'ios' ? { appleOs: 'ios' as const } : {}),
    id: lusorDeviceId(params.platform, params.leaseId),
    name: label,
    kind: 'device',
    target: 'mobile',
    booted: true,
    ...(params.osVersion ? { osVersion: params.osVersion } : {}),
  };
}

export function isSupportedLusorRuntimeDevice(device: {
  id: string;
  platform: string;
  appleOs?: string;
  target?: string;
  kind?: string;
}): boolean {
  const parsed = parseLusorDeviceId(device.id);
  if (!parsed || device.target !== 'mobile') return false;
  return parsed.platform === 'ios'
    ? device.platform === 'apple' && device.appleOs === 'ios'
    : device.platform === 'android' && device.appleOs === undefined;
}

export function matchesPlatformSelector(
  device: Pick<LusorDeviceInfo, 'platform' | 'appleOs'>,
  selector: string | undefined,
): boolean {
  if (selector === undefined) return true;
  if (selector === 'android') return device.platform === 'android';
  if (selector === 'ios' || selector === 'apple') {
    return device.platform === 'apple' && device.appleOs === 'ios';
  }
  return false;
}
