import type { PluginRuntimeSetup, ProviderPluginHost } from 'agent-device/plugins';

export async function setupLusorPlugin(host: ProviderPluginHost): Promise<PluginRuntimeSetup> {
  const [{ requireLusorCredentials }, { createLusorRuntime }] = await Promise.all([
    import('./credentials.ts'),
    import('./runtime.ts'),
  ]);
  const credentials = requireLusorCredentials(host.env, 'Lusor plugin setup', host);
  return createLusorRuntime({
    mode: 'direct',
    apiKey: credentials.apiKey,
    apiUrl: credentials.apiUrl,
    ...(credentials.deviceId === undefined ? {} : { preferredDeviceId: credentials.deviceId }),
    clientVersion: host.clientVersion,
  });
}
