import type { PluginConnectionContext, ProviderPluginHost } from 'agent-device/plugins';
import { createLusorClient } from './client.ts';
import { LUSOR_PROVIDER, LUSOR_SERVICE } from './constants.ts';
import { requireLusorCredentials, type LusorPlatform } from './credentials.ts';
import { isLusorDeviceReady, selectLusorDevice } from './device.ts';
import { createPluginError, LUSOR_ERROR_REASONS } from './errors.ts';
import { rejectRefusedLusorProfileFields } from './profile-fields.ts';

function requireConnectPlatform(
  platform: string | undefined,
  host: ProviderPluginHost,
): LusorPlatform {
  if (platform === 'android') return 'android';
  if (platform === 'ios' || platform === 'apple') return 'ios';
  throw createPluginError(
    'INVALID_ARGS',
    `connect ${LUSOR_PROVIDER} requires --platform ios|android.`,
    { reason: LUSOR_ERROR_REASONS.unsupportedPlatform },
    { host },
  );
}

function readSelectedDeviceFlag(
  flags: Readonly<{ device?: unknown; udid?: unknown; serial?: unknown }>,
  envDeviceId: string | undefined,
): string | undefined {
  for (const key of ['device', 'udid', 'serial'] as const) {
    const value = flags[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return envDeviceId;
}

export function createLusorConnection(host: ProviderPluginHost) {
  return {
    resolve: ({ flags }: Pick<PluginConnectionContext, 'flags'>) => {
      rejectRefusedLusorProfileFields(flags, host);
      const credentials = requireLusorCredentials(host.env, `connect ${LUSOR_PROVIDER}`, host);
      const platform = requireConnectPlatform(flags.platform, host);
      const device = readSelectedDeviceFlag(flags, credentials.deviceId);
      return {
        profile: {
          leaseProvider: LUSOR_PROVIDER,
          platform,
          ...(device === undefined ? {} : { device }),
        },
      };
    },

    verify: async ({ flags }: Pick<PluginConnectionContext, 'flags'>) => {
      rejectRefusedLusorProfileFields(flags, host);
      const credentials = requireLusorCredentials(host.env, `connect ${LUSOR_PROVIDER}`, host);
      const platform = requireConnectPlatform(flags.platform, host);
      const requestedDevice = readSelectedDeviceFlag(flags, credentials.deviceId);

      const client = createLusorClient({
        apiUrl: credentials.apiUrl,
        token: credentials.apiKey,
        clientVersion: host.clientVersion,
      });

      const devices = await client.listDevices();
      const readyCount = devices.filter(
        (device) => device.platform === platform && isLusorDeviceReady(device),
      ).length;

      if (requestedDevice !== undefined) {
        const selected = selectLusorDevice(devices, { platform, requestedDevice });
        const displayName = selected.name ?? selected.id;
        return {
          provider: LUSOR_PROVIDER,
          service: LUSOR_SERVICE,
          verificationMessage: `Credentials verified; ready ${platform} device "${displayName}" (${selected.id}) matched.`,
          device: {
            status: 'verified' as const,
            name: displayName,
            reference: selected.id,
            platform,
            ...(selected.androidVersion ? { osVersion: selected.androidVersion } : {}),
            availability: selected.activeSessionId === null ? 'ready' : 'busy',
            message:
              selected.activeSessionId === null
                ? `${LUSOR_SERVICE} device "${displayName}" is online and ready.`
                : `${LUSOR_SERVICE} device "${displayName}" is online (another task is currently running).`,
          },
          app: {
            status: 'missing' as const,
            message: 'Open installed apps by package or bundle ID once the session starts.',
          },
        };
      }

      if (readyCount > 0) {
        const preferred = selectLusorDevice(devices, { platform });
        const displayName = preferred.name ?? preferred.id;
        return {
          provider: LUSOR_PROVIDER,
          service: LUSOR_SERVICE,
          verificationMessage: `Credentials verified; ${readyCount} ready ${platform} device(s) available in this ${LUSOR_SERVICE} workspace.`,
          device: {
            status: 'verified' as const,
            name: displayName,
            reference: preferred.id,
            platform,
            ...(preferred.androidVersion ? { osVersion: preferred.androidVersion } : {}),
            availability: `${readyCount} ready`,
            message: `${LUSOR_SERVICE} selects a ready ${platform} device when the session starts.`,
          },
          app: {
            status: 'missing' as const,
            message: 'Open installed apps by package or bundle ID once the session starts.',
          },
        };
      }

      return {
        provider: LUSOR_PROVIDER,
        service: LUSOR_SERVICE,
        verificationMessage: `Credentials verified; no ready ${platform} device is currently online in this ${LUSOR_SERVICE} workspace.`,
        device: {
          status: 'deferred' as const,
          platform,
          availability: 'none ready',
          message: `Connect or start a ${platform} phone in your Lusor workspace before running device commands.`,
        },
        app: {
          status: 'missing' as const,
          message: 'Open installed apps by package or bundle ID once the session starts.',
        },
      };
    },
  };
}
