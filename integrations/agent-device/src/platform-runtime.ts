import { setTimeout as sleep } from 'node:timers/promises';
import { LUSOR_PROVIDER, LUSOR_SERVICE } from './constants.ts';
import { isSupportedLusorRuntimeDevice, type LusorDeviceInfo } from './device.ts';
import { LUSOR_ERROR_REASONS, LusorPluginError } from './errors.ts';
import { lusorRuntimeFacts } from './facts.ts';
import {
  isDeepLinkTarget,
  type LusorGesturePlan,
  type LusorInteractor,
  type LusorScrollOptions,
} from './interactor.ts';
import type { ScrollDirection } from './scroll.ts';

export type LusorRuntimeOwnerRef = Readonly<{
  kind: 'provider-runtime';
  provider: typeof LUSOR_PROVIDER;
  instance: string;
}>;

export type LusorPlatformRuntimeOwnerOptions = Readonly<{
  runtimeInstance: string;
  ownsDevice(device: LusorDeviceInfo): boolean;
  hasLiveSession(device: LusorDeviceInfo): boolean;
  getInteractor(device: LusorDeviceInfo, runner?: { signal?: AbortSignal }): LusorInteractor | undefined;
}>;

function sameOwner(
  left: Readonly<{ kind: string; provider?: string; instance?: string }>,
  right: LusorRuntimeOwnerRef,
): boolean {
  return left.kind === right.kind && left.provider === right.provider && left.instance === right.instance;
}

const PRESS_JITTER: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];

function jitterOffset(index: number, amount: number): readonly [number, number] {
  if (amount <= 0) return [0, 0];
  const [dx, dy] = PRESS_JITTER[index % PRESS_JITTER.length]!;
  return [dx * amount, dy * amount];
}

function readFinite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function createLusorPlatformRuntimeOwner(options: LusorPlatformRuntimeOwnerOptions) {
  const owner: LusorRuntimeOwnerRef = Object.freeze({
    kind: 'provider-runtime' as const,
    provider: LUSOR_PROVIDER,
    instance: options.runtimeInstance,
  });

  const ownsDevice = (device: LusorDeviceInfo): boolean =>
    isSupportedLusorRuntimeDevice(device) && options.ownsDevice(device);

  const hasLiveSession = (device: LusorDeviceInfo): boolean =>
    ownsDevice(device) && options.hasLiveSession(device);

  return Object.freeze({
    owner,
    ownsDevice,
    inspectFacts: async (device: LusorDeviceInfo) =>
      lusorRuntimeFacts(device, hasLiveSession(device)),
    bind: async (request: Readonly<{
      device: LusorDeviceInfo;
      intent: Readonly<{ kind: string; owner?: Readonly<{ kind: string; provider?: string; instance?: string }> }>;
      scope: Readonly<{ signal: AbortSignal }>;
    }>) => {
      if (
        request.intent.kind === 'exact-owner' &&
        (!request.intent.owner || !sameOwner(request.intent.owner, owner))
      ) {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          `${LUSOR_SERVICE} runtime owner identity does not match.`,
        );
      }
      if (!isSupportedLusorRuntimeDevice(request.device)) {
        throw new LusorPluginError(
          'UNSUPPORTED_PLATFORM',
          `${LUSOR_SERVICE} requires an Android or iOS mobile device identity.`,
        );
      }
      const live = hasLiveSession(request.device);
      if (request.intent.kind !== 'exact-owner' && !live) {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          `${LUSOR_SERVICE} provider session is no longer live for the selected device.`,
          { reason: LUSOR_ERROR_REASONS.providerSessionUnavailable },
        );
      }
      return bindLusorOperations(options, owner, request.device, request.scope.signal, live);
    },
    shutdown: async () => undefined,
  });
}

function bindLusorOperations(
  options: LusorPlatformRuntimeOwnerOptions,
  owner: LusorRuntimeOwnerRef,
  device: LusorDeviceInfo,
  signal: AbortSignal,
  live: boolean,
) {
  const facts = lusorRuntimeFacts(device, live);

  const resolveInteractor = (
    operation: string,
    callSignal?: AbortSignal,
  ): LusorInteractor => {
    const activeSignal =
      callSignal === undefined ? signal : AbortSignal.any([signal, callSignal]);
    activeSignal.throwIfAborted();
    const interactor = options.getInteractor(device, { signal: activeSignal });
    if (!interactor) {
      throw new LusorPluginError(
        'UNSUPPORTED_OPERATION',
        `Provider-owned ${operation} operation has no bound ${LUSOR_SERVICE} interactor.`,
        {
          reason: LUSOR_ERROR_REASONS.providerInteractorMissing,
          deviceId: device.id,
        },
      );
    }
    return interactor;
  };

  const captureSnapshot = async (
    input: Readonly<{ signal?: AbortSignal }>,
  ) => {
    const combinedSignal =
      input.signal === undefined ? signal : AbortSignal.any([signal, input.signal]);
    const interactor = resolveInteractor('snapshot', combinedSignal);
    return await interactor.snapshot({ signal: combinedSignal });
  };

  const performGesture = async (input: Readonly<{ plan: LusorGesturePlan }>) => {
    const interactor = resolveInteractor('gesture');
    return await interactor.performGesture(input.plan);
  };

  const candidateOperations: Record<string, (...args: never[]) => unknown> = {
    ensureReady: async () => ({ ...device, booted: true }),
    bootTarget: async () => ({ ...device, booted: true }),

    resolveOpenTarget: async (
      input: Readonly<{ target?: string; currentAppBundleId?: string }>,
    ) => {
      const requested = input.target?.trim();
      const isUrl = requested !== undefined && isDeepLinkTarget(requested);
      const appBundleId =
        requested !== undefined && requested.includes('.') && !isUrl
          ? requested
          : input.currentAppBundleId;
      return Object.freeze({
        ...(isUrl ? { urlHandlerUnknown: true as const } : {}),
        ...(appBundleId === undefined ? {} : { appBundleId }),
        ...(requested === undefined ? {} : { appName: requested }),
      });
    },

    prepareApplicationOpen: async () => undefined,

    openApplication: async (
      input: Readonly<{
        positionals: readonly string[];
        target?: string;
        appBundleId?: string;
        relaunch?: boolean;
        urlHandlerUnknown?: boolean;
        runtimeLaunchUrl?: string;
        execution?: Readonly<{ activity?: string; launchArgs?: readonly string[] }>;
      }>,
    ) => {
      if (input.execution?.launchArgs && input.execution.launchArgs.length > 0) {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          `${LUSOR_SERVICE} launches apps without process arguments; open a deep link instead.`,
          { reason: LUSOR_ERROR_REASONS.unsupportedProviderMode },
        );
      }
      const interactor = resolveInteractor('open');
      const [first, second] = input.positionals;
      if (!first) {
        await interactor.openDevice();
        return { timing: {} };
      }
      const launch = await interactor.open(first, {
        ...(second !== undefined ? { url: second } : {}),
        ...(input.execution?.activity ? { activity: input.execution.activity } : {}),
        ...(input.relaunch ? { terminateRunningApp: true } : {}),
      });
      const followUpUrl = input.runtimeLaunchUrl?.trim();
      if (followUpUrl && second === undefined && !isDeepLinkTarget(first)) {
        await interactor.open(followUpUrl);
      }
      if (input.urlHandlerUnknown) return { timing: {}, urlHandlerUnknown: true };
      return {
        appBundleId: launch?.launchedAppBundleId ?? input.appBundleId,
        timing: {},
      };
    },

    closeApplication: async (input: Readonly<{ positionals: readonly string[] }>) => {
      const interactor = resolveInteractor('close');
      await interactor.close(input.positionals[0] ?? '');
    },

    finalizeApplicationClose: async () => ({}),

    captureSnapshot,
    captureSnapshotWithoutActiveApp: captureSnapshot,

    captureScreenshot: async (input: Readonly<{ outPath: string }>) => {
      const interactor = resolveInteractor('screenshot');
      return (await interactor.screenshot(input.outPath)) ?? {};
    },

    focusPoint: async (input: Readonly<{ point: Readonly<{ x: number; y: number }> }>) => {
      const interactor = resolveInteractor('focus');
      await interactor.focus(input.point.x, input.point.y);
    },

    typeText: async (input: Readonly<{ text: string; delayMs?: number }>) => {
      const interactor = resolveInteractor('type');
      await interactor.type(input.text, input.delayMs);
    },

    tapPoint: async (
      input: Readonly<{
        point: Readonly<{ x: number; y: number }>;
        options: Readonly<{
          button: string;
          count: number;
          intervalMs: number;
          holdMs: number;
          jitterPx: number;
          doubleTap: boolean;
        }>;
      }>,
    ) => {
      if (input.options.button !== 'primary') {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          `${LUSOR_SERVICE} supports primary touch presses only.`,
        );
      }
      if (input.options.doubleTap) {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          'double-tap is not supported by this runtime.',
          {
            reason: LUSOR_ERROR_REASONS.ownerCapabilityMissing,
            hint: 'Use --count 2 to send two presses.',
          },
        );
      }
      const interactor = resolveInteractor('tap');
      const count = Math.max(1, input.options.count);
      let first: Record<string, unknown> | void = undefined;
      for (let index = 0; index < count; index += 1) {
        const [dx, dy] = jitterOffset(index, input.options.jitterPx);
        const x = input.point.x + dx;
        const y = input.point.y + dy;
        const result =
          input.options.holdMs > 0
            ? await interactor.longPress(x, y, input.options.holdMs)
            : await interactor.tap(x, y);
        if (first === undefined) first = result;
        if (index < count - 1 && input.options.intervalMs > 0) {
          await sleep(input.options.intervalMs, undefined, { signal });
        }
      }
      return first;
    },

    longPressPoint: async (
      input: Readonly<{ point: Readonly<{ x: number; y: number }>; durationMs?: number }>,
    ) => {
      const interactor = resolveInteractor('longpress');
      return await interactor.longPress(input.point.x, input.point.y, input.durationMs);
    },

    fillPoint: async (
      input: Readonly<{
        point: Readonly<{ x: number; y: number }>;
        text: string;
        delayMs?: number;
      }>,
    ) => {
      const interactor = resolveInteractor('fill');
      return await interactor.fill(input.point.x, input.point.y, input.text, input.delayMs);
    },

    scrollDirection: async (
      input: Readonly<{ direction: ScrollDirection; options?: LusorScrollOptions }>,
    ) => {
      const interactor = resolveInteractor('scroll');
      const report = await interactor.scroll(input.direction, input.options);
      const pixels = readFinite(report.pixels);
      const x1 = readFinite(report.x1);
      const y1 = readFinite(report.y1);
      const x2 = readFinite(report.x2);
      const y2 = readFinite(report.y2);
      const midpoint =
        x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined
          ? undefined
          : { x: x1 / 2 + x2 / 2, y: y1 / 2 + y2 / 2 };
      const start = x1 === undefined || y1 === undefined ? undefined : { x: x1, y: y1 };
      return {
        report,
        ...(pixels === undefined ? {} : { pixels }),
        ...(midpoint === undefined ? {} : { midpoint }),
        ...(start === undefined ? {} : { start }),
      };
    },

    performGesturePlan: performGesture,
    performDirectionalFlingPlan: performGesture,

    gestureViewport: async () => {
      const interactor = resolveInteractor('gestureViewport');
      return await interactor.gestureViewport();
    },

    back: async () => {
      const interactor = resolveInteractor('back');
      await interactor.back();
    },

    home: async () => {
      const interactor = resolveInteractor('home');
      await interactor.home();
    },

    appSwitcher: async () => {
      const interactor = resolveInteractor('app-switcher');
      if (!interactor.appSwitcher) {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          `${LUSOR_SERVICE} app-switcher is supported on Android devices only.`,
          { reason: LUSOR_ERROR_REASONS.unsupportedProviderMode },
        );
      }
      await interactor.appSwitcher();
    },

    keyboardEnter: async () => {
      const interactor = resolveInteractor('keyboard enter');
      return await interactor.keyboardEnter();
    },

    keyboardPress: async (input: Readonly<{ key: string; modifiers?: readonly string[] }>) => {
      const interactor = resolveInteractor('keyboard press');
      await interactor.keyboardPress(input);
    },

    writeClipboard: async (input: Readonly<{ text: string }>) => {
      const interactor = resolveInteractor('clipboard write');
      await interactor.writeClipboard(input.text);
    },
  };

  const admitted: Record<string, (...args: never[]) => unknown> = {};
  for (const [key, fn] of Object.entries(candidateOperations)) {
    if (facts.operations[key]?.available === true) {
      admitted[key] = fn;
    }
  }

  return Object.freeze({
    device,
    owner,
    facts,
    operations: Object.freeze(admitted),
    [Symbol.asyncDispose]: async () => undefined,
  });
}
