import type {
  AttachmentInput,
  PluginRuntimeSetup,
  ProviderPluginHost,
} from 'agent-device/plugins';
import { readLusorAttachedRoute } from './credentials.ts';

export async function bindLusorAttachment(
  host: ProviderPluginHost,
  input: AttachmentInput,
): Promise<PluginRuntimeSetup> {
  // INVARIANT: validate against pinned origin and fail-closed future expiresAt without reading host.env.
  const route = readLusorAttachedRoute(input);
  const { createLusorRuntime } = await import('./runtime.ts');
  return createLusorRuntime({
    mode: 'attached',
    route,
    clientVersion: host.clientVersion,
  });
}
