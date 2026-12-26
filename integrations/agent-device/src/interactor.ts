import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  parseDirectScreenshotResult,
  parseDirectStateResult,
  type LusorClient,
  type LusorDirectAction,
  type LusorPressKey,
} from './client.ts';
import {
  LUSOR_DEFAULT_LONG_PRESS_MS,
  LUSOR_DEFAULT_SWIPE_DURATION_MS,
  LUSOR_MAX_CLIPBOARD_BYTES,
  LUSOR_MAX_SWIPE_DURATION_MS,
  LUSOR_MAX_TYPE_CHARS,
  LUSOR_MAX_WAIT_MS,
  LUSOR_MIN_SWIPE_DURATION_MS,
  LUSOR_MIN_WAIT_MS,
  LUSOR_SERVICE,
} from './constants.ts';
import type { LusorPlatform } from './credentials.ts';
import type { LusorDeviceInfo } from './device.ts';
import { LUSOR_ERROR_REASONS, LusorPluginError } from './errors.ts';
import { planScrollSwipe, type ScrollDirection, type ScrollRect } from './scroll.ts';
import { buildLusorSnapshotResult, type LusorSnapshotResult } from './snapshot.ts';

export type LusorViewport = Readonly<{
  width: number;
  height: number;
}>;

export type LusorDirectSessionState = {
  readonly leaseId: string;
  readonly platform: LusorPlatform;
  readonly lusorDeviceId: string;
  readonly device: LusorDeviceInfo;
  readonly client: LusorClient;
  readonly isAttached: boolean;
  interactId: string | undefined;
  liveViewUrl: string | undefined;
  screen: LusorViewport | undefined;
  lastSeq: number | undefined;
  launchedAppBundleId: string | undefined;
};

export type LusorGesturePlan = Readonly<{
  topology: string;
  intent?: string;
  durationMs: number;
  pointers: readonly Readonly<{
    samples: readonly Readonly<{ point: Readonly<{ x: number; y: number }> }>[];
  }>[];
}>;

export type LusorScrollOptions = Readonly<{
  amount?: number;
  pixels?: number;
  durationMs?: number;
  containerRect?: ScrollRect;
}>;

export type LusorInteractor = {
  open(
    app: string,
    options?: Readonly<{ activity?: string; url?: string; terminateRunningApp?: boolean }>,
  ): Promise<Readonly<{ launchedAppBundleId?: string }> | void>;
  openDevice(): Promise<void>;
  close(app: string): Promise<void>;
  tap(x: number, y: number): Promise<Record<string, unknown> | void>;
  longPress(x: number, y: number, durationMs?: number): Promise<Record<string, unknown> | void>;
  focus(x: number, y: number): Promise<void>;
  type(text: string, delayMs?: number): Promise<void>;
  fill(
    x: number,
    y: number,
    text: string,
    delayMs?: number,
  ): Promise<Record<string, unknown> | void>;
  scroll(direction: ScrollDirection, options?: LusorScrollOptions): Promise<Record<string, unknown>>;
  performGesture(plan: LusorGesturePlan): Promise<Record<string, unknown>>;
  gestureViewport(): Promise<ScrollRect>;
  snapshot(options?: Readonly<{ signal?: AbortSignal }>): Promise<LusorSnapshotResult>;
  screenshot(outPath: string): Promise<Record<string, unknown> | void>;
  back(): Promise<void>;
  home(): Promise<void>;
  appSwitcher?(): Promise<void>;
  keyboardEnter(): Promise<Readonly<{ kind: 'android-acknowledged' }> | Readonly<{ kind: 'visibility-echo' }>>;
  keyboardPress(input: Readonly<{ key: string; modifiers?: readonly string[] }>): Promise<void>;
  writeClipboard(text: string): Promise<void>;
  wait(ms: number): Promise<void>;
  setOrientation(): Promise<never>;
};

const DEEP_LINK_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const KEY_ALIASES: Readonly<Record<string, LusorPressKey>> = {
  enter: 'Enter',
  return: 'Enter',
  backspace: 'Backspace',
  delete: 'Backspace',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  arrowup: 'ArrowUp',
  up: 'ArrowUp',
  arrowdown: 'ArrowDown',
  down: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  left: 'ArrowLeft',
  arrowright: 'ArrowRight',
  right: 'ArrowRight',
  search: 'Search',
};

const IOS_PRESS_KEYS: ReadonlySet<LusorPressKey> = new Set([
  'Enter',
  'Search',
  'Backspace',
  'Tab',
  'Escape',
]);

export function isDeepLinkTarget(target: string): boolean {
  return DEEP_LINK_SCHEME_RE.test(target.trim());
}

export function normalizeLusorPressKey(rawKey: string, platform: LusorPlatform): LusorPressKey {
  const normalized = KEY_ALIASES[rawKey.trim().toLowerCase()];
  if (normalized === undefined) {
    throw new LusorPluginError(
      'INVALID_ARGS',
      `Unsupported key "${rawKey}" for ${LUSOR_SERVICE}. Supported keys: Enter, Backspace, Tab, Escape, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Search.`,
    );
  }
  if (platform === 'ios' && !IOS_PRESS_KEYS.has(normalized)) {
    throw new LusorPluginError(
      'UNSUPPORTED_OPERATION',
      `${LUSOR_SERVICE} iOS direct key does not support "${normalized}".`,
      { reason: LUSOR_ERROR_REASONS.unsupportedProviderMode },
    );
  }
  return normalized;
}

function clampDurationMs(value: number | undefined, fallback: number): number {
  const ms = value === undefined ? fallback : Math.round(value);
  if (!Number.isFinite(ms) || ms < LUSOR_MIN_SWIPE_DURATION_MS) {
    throw new LusorPluginError(
      'INVALID_ARGS',
      `${LUSOR_SERVICE} swipe durationMs must be between ${LUSOR_MIN_SWIPE_DURATION_MS} and ${LUSOR_MAX_SWIPE_DURATION_MS}.`,
    );
  }
  return Math.min(ms, LUSOR_MAX_SWIPE_DURATION_MS);
}

function sanitizeCoord(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new LusorPluginError('INVALID_ARGS', `${label} must be a non-negative finite number.`);
  }
  return Math.round(value);
}

export function createLusorInteractor(
  session: LusorDirectSessionState,
  signal?: AbortSignal,
): LusorInteractor {
  const runActions = async (
    direct: LusorDirectAction | readonly LusorDirectAction[],
    callSignal?: AbortSignal,
  ): Promise<unknown> => {
    const effectiveSignal =
      callSignal === undefined
        ? signal
        : signal === undefined
          ? callSignal
          : AbortSignal.any([signal, callSignal]);
    const result = await session.client.runDirectActions({
      interactId: session.interactId,
      deviceId: session.lusorDeviceId,
      direct,
      signal: effectiveSignal,
    });
    session.interactId = result.interactId;
    if (result.liveViewUrl && !session.liveViewUrl) {
      session.liveViewUrl = result.liveViewUrl;
    }
    return result.output;
  };

  const readDeviceState = async (callSignal?: AbortSignal) => {
    const output = await runActions({ type: 'state' }, callSignal);
    const parsed = parseDirectStateResult(output);
    session.lastSeq = parsed.seq;
    if (
      parsed.screenWidth !== undefined &&
      parsed.screenHeight !== undefined &&
      parsed.screenWidth > 0 &&
      parsed.screenHeight > 0
    ) {
      session.screen = {
        width: Math.round(parsed.screenWidth),
        height: Math.round(parsed.screenHeight),
      };
    }
    return parsed;
  };

  const requireViewport = async (): Promise<LusorViewport> => {
    if (session.screen !== undefined) return session.screen;
    await readDeviceState();
    if (session.screen === undefined) {
      throw new LusorPluginError(
        'COMMAND_FAILED',
        `${LUSOR_SERVICE} did not report a screen size for this device.`,
        { reason: LUSOR_ERROR_REASONS.viewportUnavailable },
      );
    }
    return session.screen;
  };

  const interactor: LusorInteractor = {
    open: async (app, options) => {
      const target = app.trim();
      const url = options?.url?.trim();
      const actions: LusorDirectAction[] = [];

      if (options?.terminateRunningApp && target && !isDeepLinkTarget(target)) {
        actions.push({ type: 'stopApp', app: target });
      }

      if (url) {
        if (target && session.platform === 'ios') {
          actions.push({ type: 'openApp', app: target });
          actions.push({ type: 'openUrl', url });
        } else {
          actions.push({
            type: 'openUrl',
            url,
            ...(target ? { app: target } : {}),
          });
        }
        await runActions(actions.length === 1 ? actions[0]! : actions);
        if (target) {
          session.launchedAppBundleId = target;
          return { launchedAppBundleId: target };
        }
        return;
      }

      if (!target) return;

      if (isDeepLinkTarget(target)) {
        actions.push({ type: 'openUrl', url: target });
        await runActions(actions.length === 1 ? actions[0]! : actions);
        return;
      }

      actions.push({
        type: 'openApp',
        app: target,
        ...(options?.activity ? { activity: options.activity } : {}),
      });
      await runActions(actions.length === 1 ? actions[0]! : actions);
      session.launchedAppBundleId = target;
      return { launchedAppBundleId: target };
    },

    openDevice: async () => {},

    close: async (app) => {
      const target = app.trim() || session.launchedAppBundleId;
      if (!target) return;
      await runActions({ type: 'stopApp', app: target });
      if (session.launchedAppBundleId === target) {
        session.launchedAppBundleId = undefined;
      }
    },

    tap: async (x, y) => {
      const px = sanitizeCoord(x, 'x');
      const py = sanitizeCoord(y, 'y');
      await runActions({ type: 'tap', x: px, y: py });
      return { x: px, y: py };
    },

    longPress: async (x, y, durationMs = LUSOR_DEFAULT_LONG_PRESS_MS) => {
      const px = sanitizeCoord(x, 'x');
      const py = sanitizeCoord(y, 'y');
      const heldMs = clampDurationMs(durationMs, LUSOR_DEFAULT_LONG_PRESS_MS);
      await runActions({
        type: 'swipe',
        startX: px,
        startY: py,
        endX: px,
        endY: py,
        durationMs: heldMs,
      });
      return { x: px, y: py, durationMs: heldMs };
    },

    focus: async (x, y) => {
      const px = sanitizeCoord(x, 'x');
      const py = sanitizeCoord(y, 'y');
      await runActions({ type: 'tap', x: px, y: py });
    },

    type: async (text, delayMs) => {
      if (text.length === 0) return;
      if (text.length > LUSOR_MAX_TYPE_CHARS) {
        throw new LusorPluginError(
          'INVALID_ARGS',
          `${LUSOR_SERVICE} type accepts at most ${LUSOR_MAX_TYPE_CHARS} characters.`,
        );
      }
      if (!delayMs || delayMs <= 0) {
        await runActions({ type: 'type', text });
        return;
      }
      const chars = Array.from(text);
      for (const [index, char] of chars.entries()) {
        if (signal?.aborted) {
          throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE} type was canceled.`, {
            reason: LUSOR_ERROR_REASONS.requestCanceled,
            dispatched: index === 0 ? 'no' : 'unknown',
          });
        }
        await runActions({ type: 'type', text: char });
        if (index < chars.length - 1) {
          await sleep(delayMs, undefined, signal === undefined ? {} : { signal });
        }
      }
    },

    fill: async (x, y, text, delayMs) => {
      const px = sanitizeCoord(x, 'x');
      const py = sanitizeCoord(y, 'y');
      if (text.length > LUSOR_MAX_TYPE_CHARS) {
        throw new LusorPluginError(
          'INVALID_ARGS',
          `${LUSOR_SERVICE} fill accepts at most ${LUSOR_MAX_TYPE_CHARS} characters.`,
        );
      }
      if (text.length === 0) {
        if (session.platform === 'ios') {
          throw new LusorPluginError(
            'UNSUPPORTED_OPERATION',
            `${LUSOR_SERVICE} direct clear is Android-only; pass replacement text to fill on iOS.`,
            { reason: LUSOR_ERROR_REASONS.unsupportedProviderMode },
          );
        }
        await runActions([
          { type: 'tap', x: px, y: py },
          { type: 'clear' },
        ]);
        return { x: px, y: py };
      }

      if (!delayMs || delayMs <= 0) {
        await runActions([
          { type: 'tap', x: px, y: py },
          { type: 'type', text, clear: true },
        ]);
        return { x: px, y: py };
      }

      await runActions({ type: 'tap', x: px, y: py });
      const chars = Array.from(text);
      for (const [index, char] of chars.entries()) {
        if (signal?.aborted) {
          throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE} fill was canceled.`, {
            reason: LUSOR_ERROR_REASONS.requestCanceled,
            dispatched: 'unknown',
          });
        }
        await runActions({ type: 'type', text: char, clear: index === 0 });
        if (index < chars.length - 1) {
          await sleep(delayMs, undefined, signal === undefined ? {} : { signal });
        }
      }
      return { x: px, y: py };
    },

    scroll: async (direction, options) => {
      const viewport = await requireViewport();
      const durationMs = clampDurationMs(options?.durationMs, LUSOR_DEFAULT_SWIPE_DURATION_MS);
      const plan = planScrollSwipe({
        direction,
        referenceWidth: viewport.width,
        referenceHeight: viewport.height,
        ...(options?.amount === undefined ? {} : { amount: options.amount }),
        ...(options?.pixels === undefined ? {} : { pixels: options.pixels }),
        ...(options?.containerRect === undefined ? {} : { container: options.containerRect }),
      });
      await runActions({
        type: 'swipe',
        startX: plan.x1,
        startY: plan.y1,
        endX: plan.x2,
        endY: plan.y2,
        durationMs,
      });
      return {
        ...plan,
        durationMs,
        backend: 'lusor-direct-interact',
      };
    },

    performGesture: async (plan) => {
      if (plan.topology !== 'single' || plan.pointers.length !== 1) {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          `${LUSOR_SERVICE} direct mode supports single-finger swipes only.`,
          { reason: LUSOR_ERROR_REASONS.unsupportedProviderMode },
        );
      }
      const samples = plan.pointers[0]!.samples;
      if (samples.length < 2 || samples.length > 2) {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          `${LUSOR_SERVICE} direct mode supports straight two-point swipes only.`,
          { reason: LUSOR_ERROR_REASONS.unsupportedProviderMode },
        );
      }
      const start = samples[0]!.point;
      const end = samples[samples.length - 1]!.point;
      const x1 = sanitizeCoord(start.x, 'startX');
      const y1 = sanitizeCoord(start.y, 'startY');
      const x2 = sanitizeCoord(end.x, 'endX');
      const y2 = sanitizeCoord(end.y, 'endY');
      const durationMs = clampDurationMs(plan.durationMs, LUSOR_DEFAULT_SWIPE_DURATION_MS);
      await runActions({
        type: 'swipe',
        startX: x1,
        startY: y1,
        endX: x2,
        endY: y2,
        durationMs,
      });
      return {
        backend: 'lusor-direct-interact',
        x1,
        y1,
        x2,
        y2,
        durationMs,
      };
    },

    gestureViewport: async () => {
      const viewport = await requireViewport();
      return { x: 0, y: 0, width: viewport.width, height: viewport.height };
    },

    snapshot: async (options) => {
      const state = await readDeviceState(options?.signal);
      return buildLusorSnapshotResult(session.platform, state);
    },

    screenshot: async (outPath) => {
      const output = await runActions({ type: 'screenshot' });
      const shot = parseDirectScreenshotResult(output);
      const pngBytes = await session.client.downloadScreenshotBytes(shot.screenshot, signal);

      const dir = path.dirname(outPath);
      fs.mkdirSync(dir, { recursive: true });
      const tempPath = path.join(dir, `.${path.basename(outPath)}.${process.pid}.${randomUUID()}.tmp`);
      try {
        await fs.promises.writeFile(
          tempPath,
          pngBytes,
          signal === undefined ? {} : { signal },
        );
        if (signal?.aborted) {
          throw new LusorPluginError('COMMAND_FAILED', `${LUSOR_SERVICE} screenshot was canceled.`, {
            reason: LUSOR_ERROR_REASONS.requestCanceled,
          });
        }
        await fs.promises.rename(tempPath, outPath);
      } catch (error) {
        await fs.promises.rm(tempPath, { force: true }).catch(() => undefined);
        throw error;
      }
      return {};
    },

    back: async () => {
      await runActions({ type: 'back' });
    },

    home: async () => {
      await runActions({ type: 'home' });
    },

    ...(session.platform === 'android'
      ? {
          appSwitcher: async () => {
            await runActions({ type: 'recent' });
          },
        }
      : {}),

    keyboardEnter: async () => {
      await runActions({ type: 'key', key: 'Enter' });
      return session.platform === 'ios'
        ? { kind: 'visibility-echo' as const }
        : { kind: 'android-acknowledged' as const };
    },

    keyboardPress: async (input) => {
      if (input.modifiers !== undefined && input.modifiers.length > 0) {
        throw new LusorPluginError(
          'UNSUPPORTED_OPERATION',
          `${LUSOR_SERVICE} direct key does not support modifier keys.`,
          { reason: LUSOR_ERROR_REASONS.unsupportedProviderMode },
        );
      }
      const key = normalizeLusorPressKey(input.key, session.platform);
      await runActions({ type: 'key', key });
    },

    writeClipboard: async (text) => {
      if (text.includes('\0') || Buffer.byteLength(text, 'utf8') > LUSOR_MAX_CLIPBOARD_BYTES) {
        throw new LusorPluginError(
          'INVALID_ARGS',
          `${LUSOR_SERVICE} clipboard text must be valid UTF-8 up to ${LUSOR_MAX_CLIPBOARD_BYTES} bytes with no NUL character.`,
        );
      }
      await runActions({ type: 'setClipboard', text });
    },

    wait: async (ms) => {
      const total = Math.round(ms);
      if (!Number.isFinite(total) || total < LUSOR_MIN_WAIT_MS) {
        throw new LusorPluginError(
          'INVALID_ARGS',
          `${LUSOR_SERVICE} wait duration must be at least ${LUSOR_MIN_WAIT_MS} ms.`,
        );
      }
      let remaining = total;
      const actions: LusorDirectAction[] = [];
      while (remaining > 0) {
        const chunk = Math.min(remaining, LUSOR_MAX_WAIT_MS);
        actions.push({ type: 'wait', ms: chunk });
        remaining -= chunk;
      }
      await runActions(actions.length === 1 ? actions[0]! : actions);
    },

    setOrientation: async () => {
      throw new LusorPluginError(
        'UNSUPPORTED_OPERATION',
        `${LUSOR_SERVICE} direct mode does not change device orientation.`,
        { reason: LUSOR_ERROR_REASONS.unsupportedProviderMode },
      );
    },
  };

  return interactor;
}
