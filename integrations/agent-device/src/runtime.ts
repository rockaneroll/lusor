import { createHash } from 'node:crypto';
import type { PluginRuntimeSetup } from 'agent-device/plugins';
import { createLusorClient, parseDirectStateResult, type LusorClient } from './client.ts';
import {
  LUSOR_CLEANUP_STOP_TIMEOUT_MS,
  LUSOR_PROVIDER,
  LUSOR_SERVICE,
} from './constants.ts';
import {
  lusorAttachmentAssignment,
  lusorSessionViewerUrl,
  resolveLusorRuntimeInstance,
  type LusorAttachedRoute,
  type LusorPlatform,
} from './credentials.ts';
import {
  buildLusorDeviceInfo,
  matchesPlatformSelector,
  parseLusorDeviceId,
  platformForLusorLeaseBackend,
  selectLusorDevice,
  type LusorDeviceInfo,
} from './device.ts';
import { errorSummary, LUSOR_ERROR_REASONS, LusorPluginError } from './errors.ts';
import {
  createLusorInteractor,
  type LusorDirectSessionState,
  type LusorInteractor,
} from './interactor.ts';
import { createLusorPlatformRuntimeOwner } from './platform-runtime.ts';
import { rejectRefusedLusorProfileFields } from './profile-fields.ts';

export type LusorRuntimeOptions = Readonly<
  {
    clientVersion: string;
    fetchFn?: typeof fetch;
    pollIntervalMs?: number;
    pollTimeoutMs?: number;
    requestTimeoutMs?: number;
    cleanupStopTimeoutMs?: number;
    nowMs?: () => number;
  } & (
    | {
        mode: 'direct';
        apiKey: string;
        apiUrl: string;
        preferredDeviceId?: string;
      }
    | {
        mode: 'attached';
        route: LusorAttachedRoute;
      }
  )
>;

export type LusorCloudArtifact = Readonly<{
  provider: typeof LUSOR_PROVIDER;
  kind: 'provider-session';
  name: string;
  url?: string;
  providerSessionId?: string;
  availability: 'ready' | 'unavailable';
}>;

export type LusorCloudArtifactsQuery = Readonly<{
  provider?: string;
  leaseId?: string;
  providerSessionId?: string;
}>;

export type LusorCloudArtifactsResult = Readonly<{
  provider: typeof LUSOR_PROVIDER;
  status: 'ready' | 'unavailable';
  cloudArtifacts: readonly LusorCloudArtifact[];
  providerSessionId?: string;
  message?: string;
}>;

type LeaseRecord = {
  leaseId: string;
  backend: string;
  leaseProvider?: string;
  deviceKey?: string;
};

type PendingAllocation = Readonly<{
  leaseId: string;
  rentalId: string;
  interactId: string;
  lusorDeviceId: string;
}>;

type LeaseAllocationContext = Readonly<{
  rental?: Readonly<{
    beforeCreate: (reconciliationKey: string) => void;
    rented: (instanceId: string) => void;
  }>;
  flags?: Readonly<Record<string, unknown>>;
  signal?: AbortSignal;
}>;

const MAX_REMEMBERED_SESSIONS = 64;

function createRentalId(leaseId: string): string {
  return `rental-${createHash('sha256').update(leaseId).digest('hex')}`;
}

function extractLeaseIdFromDeviceKey(deviceKey: string | undefined): string | undefined {
  if (!deviceKey) return undefined;
  const direct = parseLusorDeviceId(deviceKey);
  if (direct) return direct.leaseId;
  const idx = deviceKey.indexOf(`${LUSOR_PROVIDER}:`);
  if (idx > 0) {
    return parseLusorDeviceId(deviceKey.slice(idx))?.leaseId;
  }
  return undefined;
}

function readRequestedDevice(
  flags: Readonly<Record<string, unknown>> | undefined,
  fallback: string | undefined,
): string | undefined {
  for (const key of ['device', 'udid', 'serial'] as const) {
    const value = flags?.[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return fallback;
}

export function createLusorRuntime(options: LusorRuntimeOptions): PluginRuntimeSetup {
  const now = options.nowMs ?? Date.now;
  const runtime = new LusorRuntimeImplementation(options, now);
  const owner = Object.freeze({
    kind: 'provider-runtime' as const,
    provider: LUSOR_PROVIDER,
    instance: runtime.rentalRecoveryPrincipal,
  });

  return Object.freeze({
    runtime: runtime as unknown as PluginRuntimeSetup['runtime'],
    platformModule: Object.freeze({
      owner,
      loadRuntime: async () =>
        createLusorPlatformRuntimeOwner({
          runtimeInstance: owner.instance,
          ownsDevice: (device) => runtime.ownsDevice(device),
          hasLiveSession: (device) => runtime.hasLiveSession(device),
          getInteractor: (device, runner) => runtime.getInteractor(device, runner),
        }),
    }),
  });
}

class LusorRuntimeImplementation {
  readonly provider = LUSOR_PROVIDER;
  readonly rentalRecoveryPrincipal: string;

  private readonly mode: 'direct' | 'attached';
  private readonly preferredDeviceId: string | undefined;
  private readonly attachedRoute: LusorAttachedRoute | undefined;
  private readonly cleanupStopTimeoutMs: number;
  private readonly client: LusorClient;
  private readonly sessions = new Map<string, LusorDirectSessionState>();
  private readonly pendingAllocations = new Map<string, PendingAllocation>();
  private readonly rememberedSessions = new Map<string, string>();
  private readonly releasingLeases = new Set<string>();
  private shuttingDown = false;

  constructor(options: LusorRuntimeOptions, now: () => number) {
    this.mode = options.mode;
    this.cleanupStopTimeoutMs = options.cleanupStopTimeoutMs ?? LUSOR_CLEANUP_STOP_TIMEOUT_MS;
    if (options.mode === 'attached') {
      const { route } = options;
      this.attachedRoute = route;
      this.preferredDeviceId = route.deviceId;
      const assignment = lusorAttachmentAssignment(route);
      this.rentalRecoveryPrincipal = resolveLusorRuntimeInstance({
        kind: 'attached',
        assignment,
      });
      this.client = createLusorClient({
        apiUrl: route.apiUrl,
        token: route.sessionToken,
        clientVersion: options.clientVersion,
        isAttached: true,
        assertActive: () => {
          if (now() >= route.expiresAtMs) {
            throw new LusorPluginError('COMMAND_FAILED', `The ${LUSOR_SERVICE} session token expired.`, {
              reason: LUSOR_ERROR_REASONS.tokenRejected,
              hint: 'Run agent-device connect again to renew the session token.',
            });
          }
        },
        fetchFn: options.fetchFn,
        pollIntervalMs: options.pollIntervalMs,
        pollTimeoutMs: options.pollTimeoutMs,
        requestTimeoutMs: options.requestTimeoutMs,
      });
      return;
    }

    this.attachedRoute = undefined;
    this.preferredDeviceId = options.preferredDeviceId;
    this.rentalRecoveryPrincipal = resolveLusorRuntimeInstance({
      kind: 'direct',
      apiUrl: options.apiUrl,
      apiKey: options.apiKey,
    });
    this.client = createLusorClient({
      apiUrl: options.apiUrl,
      token: options.apiKey,
      clientVersion: options.clientVersion,
      isAttached: false,
      fetchFn: options.fetchFn,
      pollIntervalMs: options.pollIntervalMs,
      pollTimeoutMs: options.pollTimeoutMs,
      requestTimeoutMs: options.requestTimeoutMs,
    });
  }

  readonly leaseLifecycle = {
    allocate: async (
      lease: LeaseRecord,
      context?: LeaseAllocationContext,
    ): Promise<Record<string, unknown> | undefined> => {
      if (lease.leaseProvider !== this.provider) return undefined;
      const platform = platformForLusorLeaseBackend(lease.backend);
      if (platform === undefined) return undefined;
      if (this.shuttingDown) {
        throw new LusorPluginError('COMMAND_FAILED', `The ${LUSOR_SERVICE} runtime is shutting down.`, {
          reason: LUSOR_ERROR_REASONS.runtimeShuttingDown,
          leaseId: lease.leaseId,
        });
      }
      if (this.releasingLeases.has(lease.leaseId) || this.pendingAllocations.has(lease.leaseId)) {
        throw new LusorPluginError(
          'COMMAND_FAILED',
          `${LUSOR_SERVICE} lease ${lease.leaseId} is being released.`,
          { reason: LUSOR_ERROR_REASONS.leaseReleasing, leaseId: lease.leaseId },
        );
      }

      const existing = this.sessions.get(lease.leaseId);
      if (existing) {
        if (existing.platform !== platform) {
          throw new LusorPluginError(
            'UNSUPPORTED_PLATFORM',
            `${LUSOR_SERVICE} lease ${lease.leaseId} is bound to ${existing.platform}, not ${platform}.`,
          );
        }
        return this.allocationResult(existing);
      }

      if (this.mode === 'attached') {
        return this.allocateAttached(lease, platform);
      }
      return await this.allocateDirect(lease, platform, context);
    },

    recoverRental: async (
      lease: LeaseRecord,
      identity: Readonly<{ reconciliationKey?: string; instanceId?: string }>,
    ): Promise<boolean> => {
      this.requireLusorLease(lease, 'recover');
      // INVARIANT: hosted attachment never stops a session owned by the cloud booking service.
      if (this.mode === 'attached') return true;
      const interactId = identity.instanceId ?? identity.reconciliationKey;
      if (!interactId) return false;
      await this.client.stopInteract(interactId);
      this.clearRecoveredInteractId(lease, interactId);
      return true;
    },

    release: async (
      lease: LeaseRecord,
      context?: LeaseAllocationContext,
    ): Promise<
      | Readonly<{ release: 'confirmed'; provider?: Record<string, unknown> }>
      | Readonly<{ release: 'unknown'; provider?: Record<string, unknown>; error: unknown }>
      | undefined
    > => {
      if (lease.leaseProvider !== this.provider) return undefined;
      if (platformForLusorLeaseBackend(lease.backend) === undefined) return undefined;
      try {
        const provider = await this.releaseLease(lease, context?.signal);
        return { release: 'confirmed', ...(provider === undefined ? {} : { provider }) };
      } catch (error) {
        const provider = this.unconfirmedReleaseProvider(lease);
        return {
          release: 'unknown',
          ...(provider === undefined ? {} : { provider }),
          error,
        };
      }
    },
  };

  readonly cloudArtifacts = {
    listCloudArtifacts: async (
      query: LusorCloudArtifactsQuery,
    ): Promise<LusorCloudArtifactsResult | undefined> => this.listCloudArtifacts(query),
  };

  readonly recoverExpiredLease = async (lease: LeaseRecord): Promise<void> => {
    this.requireLusorLease(lease, 'recover');
    await this.releaseLease(lease);
  };

  readonly deviceInventoryProvider = async (
    request: Readonly<{ leaseProvider?: string; leaseId?: string; platform?: string }>,
  ): Promise<LusorDeviceInfo[] | null> => {
    if (request.leaseProvider !== this.provider || !request.leaseId) return null;
    const session = this.sessions.get(request.leaseId);
    if (!session) return null;
    return matchesPlatformSelector(session.device, request.platform) ? [session.device] : [];
  };

  ownsDevice(device: { id: string }): boolean {
    return parseLusorDeviceId(device.id) !== undefined;
  }

  hasLiveSession(device: { id: string }): boolean {
    return this.sessionForDevice(device) !== undefined;
  }

  getInteractor(
    device: { id: string },
    runner?: { signal?: AbortSignal },
  ): LusorInteractor | undefined {
    const session = this.sessionForDevice(device);
    return session ? createLusorInteractor(session, runner?.signal) : undefined;
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.mode === 'attached') {
      this.sessions.clear();
      this.pendingAllocations.clear();
      return;
    }
    for (const [leaseId, session] of [...this.sessions.entries()]) {
      this.sessions.delete(leaseId);
      if (session.interactId && !this.pendingAllocations.has(leaseId)) {
        this.pendingAllocations.set(leaseId, {
          leaseId,
          rentalId: createRentalId(leaseId),
          interactId: session.interactId,
          lusorDeviceId: session.lusorDeviceId,
        });
      }
    }
    const toStop: PendingAllocation[] = [];
    const seenInteractIds = new Set<string>();
    for (const pending of this.pendingAllocations.values()) {
      if (!seenInteractIds.has(pending.interactId)) {
        seenInteractIds.add(pending.interactId);
        toStop.push(pending);
      }
    }
    const failures: string[] = [];
    await Promise.all(
      toStop.map(async (pending) => {
        try {
          await this.client.stopInteract(pending.interactId);
          if (this.pendingAllocations.get(pending.leaseId)?.interactId === pending.interactId) {
            this.pendingAllocations.delete(pending.leaseId);
          }
          this.rememberSession(pending.leaseId, pending.interactId);
        } catch (error) {
          failures.push(`${pending.interactId}: ${errorSummary(error)}`);
        }
      }),
    );
    if (failures.length > 0) {
      throw new LusorPluginError(
        'COMMAND_FAILED',
        `Failed to stop ${failures.length} ${LUSOR_SERVICE} interact session(s) during shutdown: ${failures.join('; ')}`,
      );
    }
  }

  private allocateAttached(
    lease: LeaseRecord,
    platform: LusorPlatform,
  ): Record<string, unknown> {
    const route = this.attachedRoute!;
    if (route.platform !== platform) {
      throw new LusorPluginError(
        'UNSUPPORTED_PLATFORM',
        `Attached ${LUSOR_SERVICE} session is ${route.platform}, not ${platform}.`,
      );
    }
    if (this.sessions.size > 0 && !this.sessions.has(lease.leaseId)) {
      throw new LusorPluginError(
        'DEVICE_IN_USE',
        `Another lease holds this attached ${LUSOR_SERVICE} session.`,
        { leaseId: lease.leaseId },
      );
    }
    const device = buildLusorDeviceInfo({
      platform,
      leaseId: lease.leaseId,
      lusorDeviceId: route.deviceId,
    });
    const session: LusorDirectSessionState = {
      leaseId: lease.leaseId,
      platform,
      lusorDeviceId: route.deviceId,
      device,
      client: this.client,
      isAttached: true,
      interactId: route.interactId,
      liveViewUrl: undefined,
      screen: undefined,
      lastSeq: undefined,
      launchedAppBundleId: undefined,
    };
    this.sessions.set(lease.leaseId, session);
    return this.allocationResult(session);
  }

  private async allocateDirect(
    lease: LeaseRecord,
    platform: LusorPlatform,
    context?: LeaseAllocationContext,
  ): Promise<Record<string, unknown>> {
    rejectRefusedLusorProfileFields(context?.flags);
    const requestedDevice = readRequestedDevice(context?.flags, this.preferredDeviceId);
    const devices = await this.client.listDevices(context?.signal);
    const selected = selectLusorDevice(devices, { platform, requestedDevice });

    let createdInteractId: string | undefined;
    try {
      const started = await this.client.runDirectActions({
        deviceId: selected.id,
        direct: { type: 'state' },
        signal: context?.signal,
        onCreated: (created) => {
          createdInteractId = created.id;
          this.pendingAllocations.set(lease.leaseId, {
            leaseId: lease.leaseId,
            rentalId: createRentalId(lease.leaseId),
            interactId: created.id,
            lusorDeviceId: selected.id,
          });
          context?.rental?.rented(created.id);
          if (this.shuttingDown) {
            throw new LusorPluginError('COMMAND_FAILED', `The ${LUSOR_SERVICE} runtime is shutting down.`, {
              reason: LUSOR_ERROR_REASONS.runtimeShuttingDown,
              leaseId: lease.leaseId,
            });
          }
        },
      });

      if (this.shuttingDown) {
        throw new LusorPluginError('COMMAND_FAILED', `The ${LUSOR_SERVICE} runtime is shutting down.`, {
          reason: LUSOR_ERROR_REASONS.runtimeShuttingDown,
          leaseId: lease.leaseId,
        });
      }

      const parsedState = parseDirectStateResult(started.output);
      const screen =
        parsedState.screenWidth !== undefined &&
        parsedState.screenHeight !== undefined &&
        parsedState.screenWidth > 0 &&
        parsedState.screenHeight > 0
          ? {
              width: Math.round(parsedState.screenWidth),
              height: Math.round(parsedState.screenHeight),
            }
          : undefined;

      const device = buildLusorDeviceInfo({
        platform,
        leaseId: lease.leaseId,
        lusorDeviceId: selected.id,
        name: selected.name,
        osVersion: selected.androidVersion,
      });

      const session: LusorDirectSessionState = {
        leaseId: lease.leaseId,
        platform,
        lusorDeviceId: selected.id,
        device,
        client: this.client,
        isAttached: false,
        interactId: started.interactId,
        liveViewUrl: started.liveViewUrl,
        screen,
        lastSeq: parsedState.seq,
        launchedAppBundleId: undefined,
      };
      this.pendingAllocations.delete(lease.leaseId);
      this.sessions.set(lease.leaseId, session);
      return this.allocationResult(session);
    } catch (error) {
      if (
        createdInteractId !== undefined &&
        this.pendingAllocations.get(lease.leaseId)?.interactId === createdInteractId
      ) {
        await this.stopCreatedSessionBestEffort(lease.leaseId, createdInteractId);
      }
      throw error;
    }
  }

  private async stopCreatedSessionBestEffort(
    leaseId: string,
    interactId: string,
  ): Promise<void> {
    try {
      await this.client.stopInteract(
        interactId,
        AbortSignal.timeout(this.cleanupStopTimeoutMs),
      );
      if (this.pendingAllocations.get(leaseId)?.interactId === interactId) {
        this.pendingAllocations.delete(leaseId);
      }
      this.rememberSession(leaseId, interactId);
    } catch {
      // INVARIANT: retain the pending allocation ID for release/shutdown retry without masking the allocation error.
    }
  }

  private async releaseLease(
    lease: LeaseRecord,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | undefined> {
    const session = this.findSession(lease);
    if (session) {
      this.releasingLeases.add(session.leaseId);
      try {
        if (this.mode === 'direct' && session.interactId) {
          await this.client.stopInteract(session.interactId, signal);
          this.rememberSession(session.leaseId, session.interactId);
        }
        if (this.sessions.get(session.leaseId) === session) {
          this.sessions.delete(session.leaseId);
        }
        return this.allocationResult(session);
      } finally {
        this.releasingLeases.delete(session.leaseId);
      }
    }

    const pending = this.findPendingAllocation(lease);
    if (!pending) return undefined;
    this.releasingLeases.add(pending.leaseId);
    try {
      if (this.mode === 'direct') {
        await this.client.stopInteract(pending.interactId, signal);
        this.rememberSession(pending.leaseId, pending.interactId);
      }
      if (this.pendingAllocations.get(pending.leaseId)?.interactId === pending.interactId) {
        this.pendingAllocations.delete(pending.leaseId);
      }
      return this.pendingReleaseProvider(pending);
    } finally {
      this.releasingLeases.delete(pending.leaseId);
    }
  }

  private findSession(lease: LeaseRecord): LusorDirectSessionState | undefined {
    const direct = this.sessions.get(lease.leaseId);
    if (direct) return direct;
    if (this.pendingAllocations.has(lease.leaseId)) return undefined;
    const byDeviceKeyLeaseId = extractLeaseIdFromDeviceKey(lease.deviceKey);
    if (byDeviceKeyLeaseId !== undefined && createRentalId(byDeviceKeyLeaseId) === lease.leaseId) {
      const byDeviceKey = this.sessions.get(byDeviceKeyLeaseId);
      if (byDeviceKey) return byDeviceKey;
    }
    for (const session of this.sessions.values()) {
      if (createRentalId(session.leaseId) === lease.leaseId) return session;
    }
    return undefined;
  }

  private findPendingAllocation(lease: LeaseRecord): PendingAllocation | undefined {
    const direct = this.pendingAllocations.get(lease.leaseId);
    if (direct) return direct;
    const byDeviceKeyLeaseId = extractLeaseIdFromDeviceKey(lease.deviceKey);
    if (byDeviceKeyLeaseId !== undefined && createRentalId(byDeviceKeyLeaseId) === lease.leaseId) {
      const byDeviceKey = this.pendingAllocations.get(byDeviceKeyLeaseId);
      if (byDeviceKey) return byDeviceKey;
    }
    for (const pending of this.pendingAllocations.values()) {
      if (pending.rentalId === lease.leaseId) return pending;
    }
    return undefined;
  }

  private clearRecoveredInteractId(lease: LeaseRecord, interactId: string): void {
    let rememberedLeaseId: string | undefined;
    for (const [leaseId, pending] of [...this.pendingAllocations.entries()]) {
      if (pending.interactId === interactId) {
        this.pendingAllocations.delete(leaseId);
        rememberedLeaseId ??= leaseId;
      }
    }
    for (const [leaseId, session] of [...this.sessions.entries()]) {
      if (session.interactId === interactId) {
        this.sessions.delete(leaseId);
        rememberedLeaseId ??= leaseId;
      }
    }
    this.rememberSession(rememberedLeaseId ?? lease.leaseId, interactId);
  }

  private unconfirmedReleaseProvider(lease: LeaseRecord): Record<string, unknown> | undefined {
    const session = this.findSession(lease);
    if (session) return this.allocationResult(session);
    const pending = this.findPendingAllocation(lease);
    return pending === undefined ? undefined : this.pendingReleaseProvider(pending);
  }

  private pendingReleaseProvider(pending: PendingAllocation): Record<string, unknown> {
    const viewerUrl =
      this.mode === 'direct'
        ? lusorSessionViewerUrl(this.client.apiUrl, pending.interactId)
        : undefined;
    return {
      providerSessionId: pending.interactId,
      lusorDeviceId: pending.lusorDeviceId,
      ...(viewerUrl === undefined ? {} : { viewerUrl }),
    };
  }

  private allocationResult(session: LusorDirectSessionState): Record<string, unknown> {
    const sessionId = session.interactId ?? this.attachedRoute?.sessionId;
    const viewerUrl =
      this.mode === 'direct' && session.interactId
        ? lusorSessionViewerUrl(this.client.apiUrl, session.interactId)
        : undefined;
    return {
      ...(sessionId === undefined ? {} : { providerSessionId: sessionId }),
      lusorDeviceId: session.lusorDeviceId,
      ...(viewerUrl === undefined ? {} : { viewerUrl }),
      device: session.device,
    };
  }

  private rememberSession(leaseId: string, interactId: string): void {
    this.rememberedSessions.delete(leaseId);
    this.rememberedSessions.set(leaseId, interactId);
    if (this.rememberedSessions.size > MAX_REMEMBERED_SESSIONS) {
      const oldest = this.rememberedSessions.keys().next().value;
      if (oldest !== undefined) this.rememberedSessions.delete(oldest);
    }
  }

  private listCloudArtifacts(query: LusorCloudArtifactsQuery): LusorCloudArtifactsResult | undefined {
    if (this.mode === 'attached') return undefined;
    if (query.provider !== undefined && query.provider !== this.provider) return undefined;

    const interactId =
      query.providerSessionId ??
      (query.leaseId === undefined
        ? undefined
        : (this.sessions.get(query.leaseId)?.interactId ??
          this.pendingAllocations.get(query.leaseId)?.interactId ??
          this.rememberedSessions.get(query.leaseId)));
    if (!interactId) return undefined;

    const url = lusorSessionViewerUrl(this.client.apiUrl, interactId);
    if (url === undefined) {
      return Object.freeze({
        provider: LUSOR_PROVIDER,
        status: 'unavailable',
        cloudArtifacts: [],
        providerSessionId: interactId,
        message: 'Lusor Live View links are available only on https://api.lusor.ai.',
      });
    }

    return Object.freeze({
      provider: LUSOR_PROVIDER,
      status: 'ready',
      providerSessionId: interactId,
      cloudArtifacts: [
        Object.freeze({
          provider: LUSOR_PROVIDER,
          kind: 'provider-session' as const,
          name: 'Lusor Live View',
          url,
          providerSessionId: interactId,
          availability: 'ready' as const,
        }),
      ],
      message:
        'Open the Lusor Live View page to watch the active session or inspect its replay after close.',
    });
  }

  private sessionForDevice(device: { id: string }): LusorDirectSessionState | undefined {
    const parsed = parseLusorDeviceId(device.id);
    if (!parsed) return undefined;
    const session = this.sessions.get(parsed.leaseId);
    return session?.platform === parsed.platform ? session : undefined;
  }

  private requireLusorLease(lease: LeaseRecord, operation: 'recover' | 'release'): void {
    if (
      lease.leaseProvider === this.provider &&
      platformForLusorLeaseBackend(lease.backend) !== undefined
    ) {
      return;
    }
    throw new LusorPluginError(
      'UNSUPPORTED_OPERATION',
      `${LUSOR_SERVICE} cannot ${operation} this lease.`,
      {
        leaseId: lease.leaseId,
        leaseProvider: lease.leaseProvider,
        leaseBackend: lease.backend,
      },
    );
  }
}
