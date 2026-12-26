import type { ProviderAgentDevicePlugin, ProviderPluginHost } from 'agent-device/plugins';
import {
  LUSOR_API_KEY_VARIABLE,
  LUSOR_API_URL_VARIABLE,
  LUSOR_DEVICE_ID_VARIABLE,
  LUSOR_PROVIDER,
} from './constants.ts';
import { inspectLusorAttachment } from './credentials.ts';

export type LusorPluginOptions = {
  /** Overrides `LUSOR_API_KEY` when set. */
  apiKey?: string;
  /** Overrides `LUSOR_API_URL` when set; defaults to `https://api.lusor.ai`. */
  apiUrl?: string;
  /** Overrides `LUSOR_DEVICE_ID` when set to pin a specific Lusor device. */
  deviceId?: string;
};

/**
 * Lusor cloud Android and iOS direct-device-provider plugin for Callstack agent-device.
 *
 * Credentials default to `LUSOR_API_KEY`, optional `LUSOR_API_URL`, and optional `LUSOR_DEVICE_ID`.
 * Any value supplied through `options` replaces its environment variable and is excluded from the
 * daemon credential fingerprint.
 */
function lusor(options: LusorPluginOptions = {}): ProviderAgentDevicePlugin {
  const overridden: Record<string, string> = {};
  if (options.apiKey !== undefined) overridden[LUSOR_API_KEY_VARIABLE] = options.apiKey;
  if (options.apiUrl !== undefined) overridden[LUSOR_API_URL_VARIABLE] = options.apiUrl;
  if (options.deviceId !== undefined) overridden[LUSOR_DEVICE_ID_VARIABLE] = options.deviceId;

  const withCredentials = (host: ProviderPluginHost): ProviderPluginHost =>
    Object.keys(overridden).length === 0 ? host : { ...host, env: { ...host.env, ...overridden } };

  const environmentVariables = [
    ...(options.apiKey === undefined ? [LUSOR_API_KEY_VARIABLE] : []),
    ...(options.apiUrl === undefined ? [LUSOR_API_URL_VARIABLE] : []),
    ...(options.deviceId === undefined ? [LUSOR_DEVICE_ID_VARIABLE] : []),
  ];

  return {
    apiVersion: 3,
    contributes: [
      {
        kind: 'provider',
        provider: LUSOR_PROVIDER,
        credentials: { variables: environmentVariables },
        connection: {
          capabilities: {
            leaseKind: 'direct-device-provider',
            requiresAppAttachment: false,
            requiresRemoteDaemon: false,
            supportsArtifacts: true,
            supportsDeferredAppSelection: false,
            supportsDirectPortReverse: false,
            usesCloudWebDriverLease: false,
            holdsCloudDevice: true,
          },
          profileFacts: async (platform) => {
            if (platform !== 'ios' && platform !== 'android') return {};
            const { lusorOperationFacts } = await import('./facts.ts');
            return lusorOperationFacts(platform, true);
          },
          resolve: (context) =>
            import('./connection.ts').then(({ createLusorConnection }) =>
              createLusorConnection(withCredentials(context.host)).resolve(context),
            ),
          verify: async (context) => {
            const { createLusorConnection } = await import('./connection.ts');
            return await createLusorConnection(withCredentials(context.host)).verify(context);
          },
        },
        hostedAttachment: {
          attachMode: 'direct',
          platforms: ['android', 'ios'],
          inspect: (input) => inspectLusorAttachment(input),
          bind: async (host, input) => {
            const { bindLusorAttachment } = await import('./hosted-attachment.ts');
            return await bindLusorAttachment(host, input);
          },
        },
        setup: async (host) => {
          const { setupLusorPlugin } = await import('./plugin-setup.ts');
          return await setupLusorPlugin(withCredentials(host));
        },
      },
    ],
  };
}

export { lusor as default };
