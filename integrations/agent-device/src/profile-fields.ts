import type { ProviderPluginHost } from 'agent-device/plugins';
import { LUSOR_PROVIDER, LUSOR_SERVICE } from './constants.ts';
import { createPluginError } from './errors.ts';

const REFUSED_PROVIDER_PROFILE_FLAGS = {
  providerApp: '--provider-app',
  providerOsVersion: '--provider-os-version',
  providerDeviceType: '--provider-device-type',
  providerProject: '--provider-project',
  providerBuild: '--provider-build',
  providerSessionName: '--provider-session-name',
  providerDeviceOrientation: '--provider-device-orientation',
  providerGeoLocation: '--provider-geo-location',
  providerTimezone: '--provider-timezone',
  providerAppiumVersion: '--provider-appium-version',
  providerLanguage: '--provider-language',
  providerLocale: '--provider-locale',
  providerNetworkProfile: '--provider-network-profile',
  providerCustomNetwork: '--provider-custom-network',
  providerNoResignApp: '--provider-no-resign-app',
  providerNetworkLogs: '--provider-network-logs',
  providerNetworkHosts: '--provider-network-hosts',
  providerEgressHosts: '--provider-egress-hosts',
  awsProjectArn: '--aws-project-arn',
  awsDeviceArn: '--aws-device-arn',
  awsAppArn: '--aws-app-arn',
  awsRegion: '--aws-region',
  awsInteractionMode: '--aws-interaction-mode',
} as const;

type RefusedProfileField = keyof typeof REFUSED_PROVIDER_PROFILE_FLAGS;

function isFlagSet(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false && value !== '';
}

export function rejectRefusedLusorProfileFields(
  flags: object | undefined,
  host?: ProviderPluginHost,
): void {
  if (!flags) return;
  const flagMap = flags as Readonly<Record<string, unknown>>;
  const refused = (Object.keys(REFUSED_PROVIDER_PROFILE_FLAGS) as RefusedProfileField[]).filter(
    (field) => isFlagSet(flagMap[field]),
  );
  if (refused.length === 0) return;
  const flagNames = refused.map((field) => REFUSED_PROVIDER_PROFILE_FLAGS[field]);
  const plural = flagNames.length !== 1;
  throw createPluginError(
    'INVALID_ARGS',
    `${flagNames.join(', ')} ${plural ? 'are' : 'is'} not supported by ${LUSOR_SERVICE}.`,
    {
      hint: `Drop ${plural ? 'those flags' : 'that flag'}. Select a device with --platform android|ios and optional --device <id-or-name> or LUSOR_DEVICE_ID.`,
      provider: LUSOR_PROVIDER,
      flags: flagNames,
    },
    { host },
  );
}
