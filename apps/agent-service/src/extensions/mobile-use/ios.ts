import { AsyncLocalStorage } from "node:async_hooks";
import { Type } from "typebox";
import { iosIndexedLine, iosVisibleElements, readIosSaveValue } from "../../save-secret.js";
import { bandAt } from "@lusor/local/list-shift";
import { IOS_BAR_MIN_PT } from "@lusor/local/ios-status-bar-tap";
import { parseTree } from "@lusor/local/element-ids";
import { iosDeviceScreen } from "../../device-screen.js";
import { iosBackButton } from "@lusor/local/rows";
import type { JevImage } from "@lusor/local/checker";
import type {
  InteractDispatchOutcome, InteractDispatchRequest, InteractScreenInput,
  InteractTransport,
} from "@lusor/local/interact-engine";
import { hasValidFrame, shownOn, type DeviceElement } from "../device-tools.js";
import type { Captured, ScreenReader, ScreenView } from "../../screen-reader.js";
import { mapShotImage } from "../../map-shot.js";
import { BYOK_SCREEN_UNREAD, BYOK_SNAPSHOT_SCREEN_DESCRIPTION, BYOK_SNAPSHOT_SCREEN_SNIPPET } from "../../byok-vision.js";
import { iosScreenApp } from "@lusor/local/app-map";
import { parseIosScrollAreas, type IosScrollAreas } from "@lusor/local/ios-scroll-areas";
import { EDITABLE } from "@lusor/local/tap-pick";
import { parseUi } from "@lusor/local/typed-task";
import {
  type IosFullSnapshot, IOS_TAP_COUNT_LIMIT, IOS_SET_VALUE_UNAVAILABLE, IOS_SET_VALUE_UNAVAILABLE_DETAILS,
  type IosTypedField, type IndexedElement,
} from "./elements.js";
import type { ShellCommandResult } from "./dispatch.js";
import {
  normalizeCapture, CaptureOptionsSchema, type CaptureOptions, type ProgressFieldInput, tapGestureParams,
  ProgressField, CaptureField,
} from "./arguments.js";
import { DEVICE_SNAPSHOT_TOOL, TOOL_SNIPPETS, toolSnippet } from "./prompt.js";
import type { ChainRead, MobileSession } from "./session.js";
import { foldTypographicPunctuation, iosShowsTyped, verifyScreenTypedView, type TypeMismatch } from "./typing.js";

export { iosShowsTyped };

export const IOS_AT_READ_MS = 500;
const IOS_HOME_BUTTON_BAR_PT = 20;
const IOS_HID_UNMAPPED_ERROR = /no HID key mapping/i;

export interface IosCapturedFrame {
  frame: Captured;
  shot: JevImage;
}

export interface IosReusedFrame extends IosCapturedFrame {
  seq: number;
}

export interface IosReadTreeFrameContext {
  takeReused: (expectedSeq: number, afterMs?: number) => IosReusedFrame | null;
  seedAtRead: (shot: JevImage | null) => void;
}

export interface IosReadHold {
  hasReusableHold: () => boolean;
  read: (
    signal: AbortSignal | undefined,
    captureFresh: () => Promise<{ ok: true; tree: string; read: ChainRead } | { ok: false; error: string }>,
  ) => Promise<ChainRead | { error: string }>;
  withReadTreeFrame: <T>(
    run: (ctx: IosReadTreeFrameContext) => Promise<T>,
    opts?: { deferAtRead?: boolean; parallelFresh?: boolean },
  ) => Promise<T>;
}

export function withIosReadShot<T>(
  deps: {
    iosReadHold: IosReadHold;
    deviceMutationSeq: () => number;
    readCacheSeq: () => number;
    onTaken?: (hit: IosReusedFrame) => void;
  },
  run: (takeReused: (expectedSeq: number) => JevImage | null) => Promise<T>,
  opts?: { parallelFresh?: boolean },
): Promise<T> {
  const readCacheBefore = deps.readCacheSeq();
  const mutationSeqBefore = deps.deviceMutationSeq();
  return deps.iosReadHold.withReadTreeFrame(
    (ctx) => run((expectedSeq) => {
      if (expectedSeq !== mutationSeqBefore || deps.deviceMutationSeq() !== mutationSeqBefore) return null;
      const hit = ctx.takeReused(readCacheBefore);
      if (!hit) return null;
      deps.onTaken?.(hit);
      return hit.shot;
    }),
    { deferAtRead: false, parallelFresh: opts?.parallelFresh !== false },
  );
}

export async function captureParallelIosFrame(deps: {
  signal: AbortSignal;
  seq: number;
  deviceMutationSeq: () => number;
  screenshotsBlocked: () => boolean;
  captureForScreen: (signal: AbortSignal, opts: { settle: true; probe: true; nonTerminal: true }) => Promise<Captured | null>;
  fitImage?: (bytes: Buffer) => Promise<JevImage | null>;
  afterMs?: number;
  prefetchInterruption?: (shot: JevImage, signal: AbortSignal) => Promise<unknown>;
}): Promise<IosCapturedFrame | null> {
  if (deps.signal.aborted || deps.screenshotsBlocked() || deps.deviceMutationSeq() !== deps.seq) return null;
  const frame = await deps.captureForScreen(deps.signal, { settle: true, probe: true, nonTerminal: true }).catch(() => null);
  if (!frame || frame.settled !== true || deps.signal.aborted || deps.screenshotsBlocked() || deps.deviceMutationSeq() !== deps.seq) {
    return null;
  }
  if (deps.afterMs !== undefined && (frame.takenAtMs === undefined || frame.takenAtMs <= deps.afterMs)) {
    return null;
  }
  const fit = deps.fitImage ?? mapShotImage;
  const shot = await fit(Buffer.from(frame.data, "base64")).catch(() => null);
  if (!shot || deps.signal.aborted || deps.screenshotsBlocked() || deps.deviceMutationSeq() !== deps.seq) {
    return null;
  }
  if (deps.prefetchInterruption && !deps.screenshotsBlocked() && deps.deviceMutationSeq() === deps.seq) {
    void deps.prefetchInterruption(shot, deps.signal).catch(() => null);
  }
  return { frame, shot };
}

function awaitWithAbort<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (signal?.aborted) return Promise.resolve(null);
  if (!signal) return pending;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([pending.catch(() => null), aborted]).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
}

export function createIosReadHold(deps: {
  readMode: () => string;
  screenshotsBlocked: () => boolean;
  deviceMutationSeq: () => number;
  currentTree: () => string;
  screenBounds: () => { width: number; height: number };
  probeAtRead: (signal?: AbortSignal) => Promise<JevImage | null>;
  probeUnchangedFrame: (signal: AbortSignal | undefined, newerThanMs: number) => Promise<IosCapturedFrame | null>;
  captureParallelFresh?: (signal: AbortSignal, seq: number) => Promise<IosCapturedFrame | null>;
  compareBand?: (before: JevImage, after: JevImage, size: { width: number; height: number }, top: number, bottom: number) => boolean | Promise<boolean>;
  onReused?: (ageMs: number) => void;
  now?: () => number;
  atReadMs?: number;
}): IosReadHold {
  type HeldRead = { seq: number; doneAt: number; tree: string; read: ChainRead; atRead: Promise<JevImage | null> };
  type DeferredAtRead = { seed: (shot: JevImage | null) => void; fallback: () => void };
  type ReadTreeCtx = { reused: IosReusedFrame | null; freshHeld: DeferredAtRead | null; deferAtRead: boolean; parallelFresh: boolean };

  const ctxStorage = new AsyncLocalStorage<ReadTreeCtx>();
  const now = deps.now ?? Date.now;
  const atReadMs = deps.atReadMs ?? IOS_AT_READ_MS;
  const compare = deps.compareBand ?? bandAt;
  let heldRead: HeldRead | null = null;
  const hasReusableHold = (): boolean =>
    heldRead !== null && heldRead.seq === deps.deviceMutationSeq() && heldRead.tree === deps.currentTree();

  const unchangedSince = async (held: HeldRead, signal?: AbortSignal): Promise<IosCapturedFrame | null> => {
    if (signal?.aborted) return null;
    const atRead = await awaitWithAbort(held.atRead, signal);
    if (signal?.aborted || !atRead) return null;
    const captured = await deps.probeUnchangedFrame(signal, held.doneAt);
    if (signal?.aborted || !captured) return null;
    const bounds = deps.screenBounds();
    const below = bounds.height > 2 * bounds.width ? IOS_BAR_MIN_PT : IOS_HOME_BUTTON_BAR_PT;
    const same = await compare(atRead, captured.shot, bounds, below, bounds.height);
    if (signal?.aborted) return null;
    return same ? captured : null;
  };

  return {
    hasReusableHold,
    read: async (signal, captureFresh) => {
      if (signal?.aborted) return { error: "aborted" };
      const activeCtx = ctxStorage.getStore();
      if (activeCtx) {
        activeCtx.reused = null;
        if (activeCtx.freshHeld) {
          activeCtx.freshHeld.seed(null);
          activeCtx.freshHeld = null;
        }
      }
      const last = heldRead;
      const current = () => last !== null && last === heldRead && last.seq === deps.deviceMutationSeq() && last.tree === deps.currentTree();
      if (current()) {
        const verified = await unchangedSince(last!, signal);
        if (verified && current()) {
          if (signal?.aborted) return { error: "aborted" };
          if (activeCtx && !deps.screenshotsBlocked()) {
            activeCtx.reused = {
              seq: last!.seq,
              frame: { ...verified.frame, settled: true as const },
              shot: verified.shot,
            };
          }
          deps.onReused?.(now() - last!.doneAt);
          return last!.read;
        }
      }
      if (signal?.aborted) return { error: "aborted" };
      const seq = deps.deviceMutationSeq();
      heldRead = null;
      const runParallel = Boolean(
        activeCtx
          && !activeCtx.deferAtRead
          && activeCtx.parallelFresh
          && deps.captureParallelFresh
          && deps.readMode() !== "tree"
          && !deps.screenshotsBlocked(),
      );
      const parallelController = runParallel ? new AbortController() : null;
      const parallelSignal = parallelController
        ? (signal ? AbortSignal.any([signal, parallelController.signal]) : parallelController.signal)
        : undefined;
      const parallelWork = runParallel && parallelSignal
        ? deps.captureParallelFresh!(parallelSignal, seq).catch(() => null)
        : null;
      let st: { ok: true; tree: string; read: ChainRead } | { ok: false; error: string };
      try {
        st = await captureFresh();
      } catch (err) {
        parallelController?.abort();
        void parallelWork?.catch(() => null);
        throw err;
      }
      if (!st.ok || signal?.aborted) {
        parallelController?.abort();
        void parallelWork?.catch(() => null);
        return !st.ok ? { error: st.error } : { error: "aborted" };
      }
      const doneAt = now();
      if (parallelWork) {
        const parallel = await awaitWithAbort(parallelWork, signal);
        if (signal?.aborted) {
          parallelController?.abort();
          return { error: "aborted" };
        }
        if (parallel && parallel.frame.settled === true && seq === deps.deviceMutationSeq() && !deps.screenshotsBlocked()) {
          const atRead = Promise.resolve<JevImage | null>({ data: parallel.shot.data, mimeType: parallel.shot.mimeType });
          heldRead = { seq, doneAt, tree: st.tree, read: st.read, atRead };
          if (activeCtx) {
            activeCtx.reused = {
              seq,
              frame: { ...parallel.frame, settled: true as const },
              shot: parallel.shot,
            };
          }
          return st.read;
        }
        parallelController?.abort();
      }
      if (seq === deps.deviceMutationSeq()) {
        if (activeCtx && activeCtx.deferAtRead && deps.readMode() !== "tree") {
          let resolveAtRead!: (s: JevImage | null) => void;
          let settled = false;
          const atRead = new Promise<JevImage | null>((resolve) => { resolveAtRead = resolve; });
          const seed = (s: JevImage | null) => {
            if (settled) return;
            settled = true;
            if (!s || seq !== deps.deviceMutationSeq() || deps.screenshotsBlocked() || now() - doneAt > atReadMs) {
              resolveAtRead(null);
              return;
            }
            resolveAtRead({ data: s.data, mimeType: s.mimeType });
          };
          const fallback = () => {
            if (settled) return;
            settled = true;
            if (seq !== deps.deviceMutationSeq() || deps.screenshotsBlocked() || now() - doneAt > atReadMs) {
              resolveAtRead(null);
              return;
            }
            void deps.probeAtRead().then(
              (s) => resolveAtRead(s && seq === deps.deviceMutationSeq() && !deps.screenshotsBlocked() && now() - doneAt <= atReadMs ? s : null),
              () => resolveAtRead(null),
            );
          };
          heldRead = { seq, doneAt, tree: st.tree, read: st.read, atRead };
          activeCtx.freshHeld = { seed, fallback };
        } else {
          const atRead = deps.probeAtRead().then(
            (s) => (s && seq === deps.deviceMutationSeq() && !deps.screenshotsBlocked() && now() - doneAt <= atReadMs ? s : null),
            () => null,
          );
          heldRead = { seq, doneAt, tree: st.tree, read: st.read, atRead };
        }
      }
      return st.read;
    },
    withReadTreeFrame: (run, opts) => {
      const ctx: ReadTreeCtx = {
        reused: null,
        freshHeld: null,
        deferAtRead: opts?.deferAtRead !== false,
        parallelFresh: opts?.parallelFresh === true,
      };
      return ctxStorage.run(ctx, async () => {
        try {
          return await run({
            takeReused: (expectedSeq, afterMs) => {
              const hit = ctx.reused;
              ctx.reused = null;
              if (!hit || deps.screenshotsBlocked()) return null;
              if (hit.seq !== expectedSeq || hit.seq !== deps.deviceMutationSeq()) return null;
              if (afterMs !== undefined && (hit.frame.takenAtMs === undefined || hit.frame.takenAtMs <= afterMs)) return null;
              return {
                seq: hit.seq,
                frame: hit.frame,
                shot: { data: hit.shot.data, mimeType: hit.shot.mimeType },
              };
            },
            seedAtRead: (shot) => {
              const pending = ctx.freshHeld;
              ctx.freshHeld = null;
              pending?.seed(shot);
            },
          });
        } finally {
          const pending = ctx.freshHeld;
          ctx.freshHeld = null;
          pending?.fallback();
        }
      });
    },
  };
}

export function registerIos(mobile: MobileSession): void {
  const {
    config, typedSecretValues, redactSecretsFromString, deviceClock, ensureScrubRegistryComplete,
    takeEarlyScreenIo, dispatchTypedVerb, console, noteCaptureForSaveHold,
    elementsShowRegisteredValue, noteScreen, noteScreenRead, readElementIds, keepStreamShot,
    screenReaderFor, readScreenWithApp, commitScreenRead, SCREEN_READ_FAILED_TEXT, registerToolMU, byokScreen,
    screenSession, deviceReadFields, deviceProgressField, processProgressField, screenSnapshotResult,
    byokScreenSnapshot, noteDeviceRead, firstScreenAsTheAppReads, readPolicy, deviceProfile,
    screenReaderNow, readIsCurrent, iosTakesHidKeys, screenshotsBlocked, sleepWithAbort, launching,
    sessionShotCache, sessionCheckerProblem, jevAskEgress, onJudgeUsage, dispatchContext,
    iosTapGestureRefusal, shellDispatchOutcome, IOS_READ_CAP, typeMismatchMessage, pictureReader,
    typedLiteralNote, registerDeviceMode, deviceScriptHooks, interactEngine, egress, typeVaultSecret,
    probeForegroundApp, mapShot, captureForScreen, frameTakenAt, markDeviceMutation, awaitReplayCapturesBeforeMutation,
    typedValueMatches, IOS_TYPED_LINE_PT, logTypeRetry,
  } = mobile;

  if (config.platform === "ios") {
    interface IosTreeTarget {
      x: number;
      y: number;
      width: number;
      height: number;
    }
    interface IosStatePayload {
      a11y_tree?: string;
      phone_state?: unknown;
      device_context?: {
        screen_bounds?: { width?: number; height?: number };
      };
      [key: string]: unknown;
    }

    let iosIndexedTargets = new Map<number, IosTreeTarget>();
    let iosOcrFallbackEls: DeviceElement[] = [];
    let iosLastTree = "";
    let iosLastAreas: IosScrollAreas | undefined;
    let iosLastTap: { x: number; y: number; before: ScreenView["reads"] } | undefined;
    let iosScreenBounds = { width: 430, height: 932 };
    let iosBoundsRead = false;
    const iosKnownBounds = (): { width: number; height: number } => (iosBoundsRead ? iosScreenBounds : { width: 0, height: 0 });

    function parseJsonString(value: unknown): unknown {
      if (typeof value !== "string") return value;
      const trimmed = value.trim();
      if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
      try {
        return JSON.parse(trimmed);
      } catch {
        return value;
      }
    }

    function findIosState(value: unknown, depth = 0): IosStatePayload | null {
      if (depth > 5) return null;
      const parsed = parseJsonString(value);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const record = parsed as Record<string, unknown>;
      if (typeof record.a11y_tree === "string") return record as IosStatePayload;
      for (const key of ["capture", "body", "data", "result", "payload", "response"]) {
        if (!(key in record)) continue;
        const found = findIosState(record[key], depth + 1);
        if (found) return found;
      }
      return null;
    }

    interface IosStateMetrics {
      settle?: { settled?: unknown };
      timing?: unknown;
      retries?: unknown;
      rounds_seen?: unknown;
      wire?: unknown;
      source?: unknown;
    }

    function noteIosReadMetrics(rawMetrics: unknown): IosStateMetrics | undefined {
      const metrics = rawMetrics && typeof rawMetrics === "object" && !Array.isArray(rawMetrics)
        ? (rawMetrics as IosStateMetrics)
        : undefined;
      mobile.iosNativeRoute = typeof metrics?.source === "string" && metrics.source.endsWith("(native usbmuxd tunnel)");
      mobile.iosReadSettles = typeof metrics?.settle?.settled === "boolean" || mobile.iosNativeRoute === true;
      return metrics;
    }

    function indexIosTree(tree: string): string {
      const next = new Map<number, IosTreeTarget>();
      let index = 0;
      const frame = /\{\{\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\}\s*,\s*\{\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\}\}/;
      const lines = tree.split("\n").map((line) => {
        const match = frame.exec(line);
        if (!match) return line;
        index += 1;
        next.set(index, {
          x: Number(match[1]),
          y: Number(match[2]),
          width: Number(match[3]),
          height: Number(match[4]),
        });
        return `[${index}] ${line}`;
      });
      iosIndexedTargets = next;
      iosLastTree = lines.join("\n");
      return iosLastTree;
    }

    type IosStateResult =
      | {
          ok: true; text: string; details: Record<string, unknown>; tree: string; phoneState: unknown; full?: string | null; complete?: IosFullSnapshot | null;
          requestedAt: number; native: boolean;
        }
      | { ok: false; text: string; details: Record<string, unknown> };

    function scrubIosValue(value: unknown, depth = 0): unknown {
      if (typedSecretValues.size === 0) return value;
      if (typeof value === "string") return redactSecretsFromString(value);
      if (depth > 12 || value === null || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map((item) => scrubIosValue(item, depth + 1));
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, scrubIosValue(item, depth + 1)]),
      );
    }

    async function captureIosUiState(signal?: AbortSignal, full = false, requireTree = false, trees = false, ocrFallback = true): Promise<IosStateResult> {
      if (signal?.aborted) {
        return { ok: false, text: "phone_snapshot failed: aborted", details: { error: true, error_message: "aborted" } };
      }
      mobile.iosNativeRoute = undefined;
      iosOcrFallbackEls = [];
      await awaitWithAbort(deviceClock.ready(), signal);
      if (signal?.aborted) {
        return { ok: false, text: "phone_snapshot failed: aborted", details: { error: true, error_message: "aborted" } };
      }
      const scrubHoldError = await ensureScrubRegistryComplete();
      if (signal?.aborted) {
        return { ok: false, text: "phone_snapshot failed: aborted", details: { error: true, error_message: "aborted" } };
      }
      if (scrubHoldError) {
        iosIndexedTargets = new Map();
        iosOcrFallbackEls = [];
        iosLastTree = "";
        iosLastAreas = undefined;
        return { ok: false, text: scrubHoldError, details: { error: true, error_message: scrubHoldError } };
      }
      // `full:true` reaches the driver's /state as {"full":true}; the
      // default call sends no param (the driver filters the tree).
      const askBoth = !full && trees;
      const requestedAt = Date.now();
      const early = full || askBoth ? undefined : takeEarlyScreenIo<ShellCommandResult>();
      const dispatched = early
        ? (await awaitWithAbort(early, signal)) ?? { ok: false as const, error_message: "aborted" }
        : await dispatchTypedVerb("get_ui_state", full ? { full: true } : askBoth ? { both: true } : {}, signal, {
            skipPostDelay: true,
            timeoutMs: 21_000,
          });
      if (signal?.aborted) {
        return { ok: false, text: "phone_snapshot failed: aborted", details: { error: true, error_message: "aborted" } };
      }
      const rawTree = dispatched.ok ? (findIosState(dispatched.capture)?.a11y_tree ?? "") : "";
      const result: ShellCommandResult = dispatched.ok
        ? { ...dispatched, capture: scrubIosValue(dispatched.capture) }
        : { ...dispatched, error_message: redactSecretsFromString(dispatched.error_message) };
      if (!result.ok) {
        iosIndexedTargets = new Map();
        iosLastTree = "";
        iosLastAreas = undefined;
        const disconnect = result.status === 404 ? mobile.phoneOffline : undefined;
        const message = disconnect?.message ?? result.error_message;
        return {
          ok: false,
          text: `phone_snapshot failed: ${message}`,
          details: { error: true, error_message: message, status: result.status, ...(disconnect ? { code: disconnect.code } : {}) },
        };
      }
      const state = findIosState(result.capture);
      if (!state) {
        iosIndexedTargets = new Map();
        iosLastTree = "";
        iosLastAreas = undefined;
        const raw = result.capture === undefined
          ? "(bridge reply carried no capture payload)"
          : JSON.stringify(result.capture, null, 2);
        return {
          ok: false,
          text: `iOS /state reply did not contain a11y_tree. Raw bridge capture:\n${raw}`,
          details: { error: true, command_id: result.command_id, capture: result.capture },
        };
      }
      const metrics = noteIosReadMetrics(state.metrics);
      if (metrics?.settle !== undefined || metrics?.timing !== undefined) {
        console.info(`[ios-read] ${JSON.stringify({ session_id: config.session_id, command_id: result.command_id ?? null, settle: metrics.settle ?? null, timing: metrics.timing ?? null, retries: metrics.retries ?? null, rounds_seen: metrics.rounds_seen ?? null, wire: metrics.wire ?? null })}`);
      }
      const bounds = state.device_context?.screen_bounds;
      if (
        typeof bounds?.width === "number" && bounds.width > 0 &&
        typeof bounds?.height === "number" && bounds.height > 0
      ) {
        iosScreenBounds = { width: bounds.width, height: bounds.height };
        iosBoundsRead = true;
      }
      await noteCaptureForSaveHold(elementsShowRegisteredValue(iosVisibleElements(rawTree), [rawTree]));
      iosLastAreas = parseIosScrollAreas(state);
      let fullTree: string | null | undefined;
      let complete: IosFullSnapshot | null | undefined;
      const both = askBoth && (state.metrics as { both?: unknown } | undefined)?.both === true && typeof state.a11y_tree_full === "string";
      if (both) {
        fullTree = redactSecretsFromString(state.a11y_tree_full as string);
        complete = null;
        const b = state.device_context?.screen_bounds;
        if (fullTree.trim() && b && b.width === iosScreenBounds.width && b.height === iosScreenBounds.height) {
          const pkg = (state.phone_state as { packageName?: unknown } | undefined)?.packageName;
          complete = { tree: fullTree, snapshot_id: result.command_id ?? "full read", size: { width: b.width, height: b.height }, filter: "full",
            application: typeof pkg === "string" ? pkg : undefined };
        }
      }
      const driverTree = redactSecretsFromString(state.a11y_tree ?? "");
      const indexedTree = indexIosTree(driverTree);
      const context = {
        phone_state: state.phone_state ?? null,
        screen_bounds: iosScreenBounds,
        indexed_elements: iosIndexedTargets.size,
      };
      if (requireTree && !indexedTree.trim()) {
        return { ok: false, text: "iOS /state returned a blank tree", details: { error: true, error_message: "blank tree" } };
      }
      const frame = (body: string) => `iOS UI state:\n${JSON.stringify(context, null, 2)}\n\n<accessibility_tree>\n${body}\n</accessibility_tree>`;
      noteScreen(frame(indexedTree));
      noteScreenRead(indexedTree);
      mobile.typedTaskUi = parseUi(indexedTree) ?? mobile.typedTaskUi;
      readElementIds(indexedTree, "", iosScreenBounds, undefined, undefined, iosScreenApp(state.phone_state));
      const deviceScreen = iosDeviceScreen(driverTree);
      let text = JSON.stringify(deviceScreen);
      let ocrFallbackCount = 0;
      if (ocrFallback && !requireTree && !trees) {
        const fallback = await mobile.enrichChromeOnlyTree({
          screen: deviceScreen,
          els: iosDeviceEls(),
          size: iosKnownBounds(),
          tree: indexedTree,
          signal,
        });
        if (fallback) {
          iosOcrFallbackEls = fallback.addedEls;
          for (const el of fallback.addedEls) {
            if (el.index !== null && el.index !== undefined) {
              iosIndexedTargets.set(el.index, {
                x: el.frame[0],
                y: el.frame[1],
                width: el.frame[2],
                height: el.frame[3],
              });
            }
          }
          if (!iosBoundsRead && fallback.size.width > 0 && fallback.size.height > 0) {
            iosScreenBounds = fallback.size;
            iosBoundsRead = true;
          }
          text = fallback.text;
          ocrFallbackCount = fallback.addedEls.length;
        }
      }
      return {
        ok: true,
        text,
        details: {
          ...context,
          screen_bounds: iosScreenBounds,
          indexed_elements: iosIndexedTargets.size,
          ...(ocrFallbackCount > 0 ? { ocr_fallback_count: ocrFallbackCount } : {}),
          command_id: result.command_id,
        },
        tree: indexedTree,
        phoneState: state.phone_state ?? null,
        ...(fullTree !== undefined ? { full: fullTree } : {}),
        ...(complete !== undefined ? { complete } : {}),
        requestedAt,
        native: mobile.iosNativeRoute === true,
      };
    }

    mobile.iosSaveRead = async (index, signal) => {
      const line = iosIndexedLine(iosLastTree, index);
      if (!line) {
        return {
          ok: false,
          code: "screen_changed",
          message: `save_secret refused: index ${index} is not in the latest iOS tree. Copy the value and pass from_clipboard: true, or pass from_secret_id from request_secret instead.`,
        };
      }
      const fresh = await captureIosUiState(signal, false, false, false, false);
      if (!fresh.ok) {
        return { ok: false, code: "screen_changed", message: `save_secret could not read the screen: ${fresh.text.slice(0, 200)}` };
      }
      return readIosSaveValue(line, fresh.tree);
    };

    type ToolReply = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown> };
    const iosBundleRe = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
    let iosSetValueUnavailable = false;
    const iosSetValueRefused = (verb: string, result: ShellCommandResult): boolean => {
      if (verb !== "set_value" || result.ok || result.unsupported !== true) return false;
      iosSetValueUnavailable = true;
      return true;
    };
    const iosRefusal = (text: string, details: Record<string, unknown>): { error: ToolReply } => ({
      error: { content: [{ type: "text", text }], details },
    });
    const iosStaleIndex = (name: string, index: number): { error: ToolReply } => {
      const valid = [...iosIndexedTargets.keys()];
      return iosRefusal(
        valid.length > 0
          ? `${name}: index ${index} is not in the latest phone_snapshot. Call phone_snapshot and target the element by its snapshot ref.`
          : `${name}: no iOS state is cached. Call phone_snapshot first and target the element by its snapshot ref.`,
        { error: true, index, valid_indices: valid },
      );
    };
    async function iosActionCapture(
      text: string,
      details: Record<string, unknown>,
      captureField: unknown,
      signal?: AbortSignal,
    ): Promise<ToolReply> {
      let outText = text;
      let outDetails = details;
      const captureOptions = normalizeCapture(captureField);
      if (captureOptions?.screenshot) {
        const shot = await keepStreamShot(signal);
        if (!shot.ok) {
          outDetails = { ...outDetails, screenshot_error: shot.error };
          outText += ` Screenshot capture failed: ${shot.error}.`;
        }
      }
      if (captureOptions && captureOptions.ui !== false) {
        const reader = await screenReaderFor(signal);
        if (reader) {
          try {
            const v = await readScreenWithApp(reader, signal, false);
            await commitScreenRead(v);
            const adopted = interactEngine?.adoptRead({
              text: v.text,
              tree: v.text,
              els: v.els as DeviceElement[],
              size: v.size,
              source: "screen",
              ...(v.app ? { app: v.app } : {}),
              settled: true,
            }, { settled: true });
            const screenText = adopted?.text ?? v.text;
            iosOcrFallbackEls = [];
            iosLastTree = screenText;
            iosLastAreas = undefined;
            outText += `\n\n${screenText}`;
            outDetails = { ...outDetails, capture: { source: "screenshot", element_count: v.els.length, ...(adopted ? { seq: adopted.seq } : {}), ms: v.ms } };
          } catch (e) {
            if (signal?.aborted) throw e;
            outText += `\n\n(action succeeded; post-action capture failed: ${SCREEN_READ_FAILED_TEXT})`;
            outDetails = { ...outDetails, capture_error: SCREEN_READ_FAILED_TEXT };
          }
        } else {
          const state = await captureIosUiState(signal);
          if (state.ok) {
            const adopted = interactEngine?.adoptRead({
              text: state.text,
              tree: state.tree,
              els: iosDeviceEls(),
              size: iosKnownBounds(),
              source: "tree",
              app: iosScreenApp(state.phoneState) || undefined,
              settled: true,
            }, { settled: true });
            outText += `\n\n${adopted?.text ?? state.text}`;
            outDetails = {
              ...outDetails,
              capture: { ...state.details, ...(adopted ? { seq: adopted.seq } : {}) },
            };
          } else {
            outText += `\n\n(action succeeded; post-action capture failed: ${state.text})`;
            outDetails = { ...outDetails, capture_error: state.text };
          }
        }
      }
      return { content: [{ type: "text", text: outText }], details: outDetails };
    }

    registerToolMU({
      name: DEVICE_SNAPSHOT_TOOL,
      label: "Get iOS UI State",
      promptSnippet: byokScreen ? BYOK_SNAPSHOT_SCREEN_SNIPPET : screenSession ? TOOL_SNIPPETS.phone_snapshot_screen : TOOL_SNIPPETS.phone_snapshot,
      description: byokScreen ? BYOK_SNAPSHOT_SCREEN_DESCRIPTION : screenSession
        ? "Read the current iPhone screen from a screenshot: returns it as JSON {source, seq, app, title, elements: [{ref, type, text, desc, res, box}], icons_pending}, one element per thing it reads, box [left, top, right, bottom] in points. Use {ref: \"e0\"} on current-screen phone_* calls or {describe: \"the copy icon\"} for unlisted icons. No action is performed."
        : "Read the current iPhone screen from its accessibility tree: returns it as JSON {seq, app, title, elements: [{ref, type, text, desc, res, box}]}, box [left, top, right, bottom] in points. Pass {ref: \"e0\"} from this snapshot into current-screen phone_* actions, or copy text, desc or res for declarative selectors. No action is performed.",
      ...deviceReadFields(),
      parameters: Type.Object({
        options: Type.Optional(CaptureOptionsSchema),
        ...(screenSession ? {} : { full: Type.Optional(Type.Boolean({
          description: "iOS: return the complete accessibility tree; use only when an element you need is missing from the default (filtered) tree; slower.",
        })) }),
        progress: deviceProgressField(),
      }),
      async execute(toolCallId, params, signal, _onUpdate, ctx) {
        const { full, progress } = params as {
          options?: CaptureOptions; full?: boolean; progress?: ProgressFieldInput;
        };
        await processProgressField(progress as ProgressFieldInput);
        const treeRead = async () => {
          const isFull = full === true;
          const state = await captureIosUiState(signal, isFull);
          if (!state.ok) {
            return { content: [{ type: "text" as const, text: state.text }], details: state.details as Record<string, unknown> };
          }
          const app = iosScreenApp(state.phoneState) || undefined;
          const projection = isFull ? ({ full: true } as const) : undefined;
          const adopted = interactEngine?.adoptRead({
            text: state.text,
            tree: state.tree,
            els: iosDeviceEls(),
            size: iosKnownBounds(),
            source: "tree",
            ...(app ? { app } : {}),
            ...(projection ? { projection } : {}),
            settled: false,
          }, { settled: false });
          return {
            content: [{ type: "text" as const, text: adopted?.text ?? state.text }],
            details: {
              ...state.details,
              ...(adopted ? { seq: adopted.seq } : {}),
            } as Record<string, unknown>,
          };
        };
        const internalTreeRead = (params as { internalTreeRead?: boolean }).internalTreeRead === true;
        const result = (await screenReaderFor(signal)) && !internalTreeRead
          ? await screenSnapshotResult(signal)
          : byokScreen && !internalTreeRead ? await byokScreenSnapshot(signal, ctx)
          : await treeRead();
        return noteDeviceRead(toolCallId, result);
      },
    });
    mobile.startScreenIo = (signal) => dispatchTypedVerb("get_ui_state", {}, signal, { skipPostDelay: true, timeoutMs: 21_000 });
    mobile.readScreenForModel = async (signal) => {
      const state = await captureIosUiState(signal, false);
      if (!state.ok) return { ok: false, content: [{ type: "text" as const, text: state.text }] };
      const adopted = interactEngine?.adoptRead({
        text: state.text,
        tree: state.tree,
        els: iosDeviceEls(),
        size: iosKnownBounds(),
        source: "tree",
        app: iosScreenApp(state.phoneState) || undefined,
        settled: false,
      }, { settled: false });
      return { ok: true, content: [{ type: "text" as const, text: adopted?.text ?? state.text }] };
    };
    mobile.iosPointSize = () => iosScreenBounds;
    mobile.iosReadPoints = () => (iosBoundsRead ? iosScreenBounds : null);

    firstScreenAsTheAppReads();
    type StatefulDeviceElement = DeviceElement & { selected?: boolean; disabled?: boolean };
    const IOS_STATE_MARKER_TAIL = /(?:, (?:Selected|Disabled|Keyboard Focused|Focused))+$/;
    function iosDeviceEls(): DeviceElement[] {
      const lines = iosLastTree.split("\n");
      const treeEls: StatefulDeviceElement[] = parseTree(iosLastTree).nodes.flatMap((n) => {
        if (n.index === null || !n.b) return [];
        const tail = IOS_STATE_MARKER_TAIL.exec((lines[n.line] ?? "").trim())?.[0] ?? "";
        return [{ index: n.index, label: n.text ?? "", desc: n.label ?? "", ident: n.rid, cls: n.cls,
          frame: [n.b[0]!, n.b[1]!, n.b[2]! - n.b[0]!, n.b[3]! - n.b[1]!] as [number, number, number, number],
          ...(n.val ? { value: n.val } : {}),
          ...(tail.includes("Selected") ? { selected: true } : {}),
          ...(tail.includes("Disabled") ? { disabled: true } : {}) }];
      });
      return iosOcrFallbackEls.length > 0 ? [...treeEls, ...iosOcrFallbackEls] : treeEls;
    }
    const iosTransport: InteractTransport<DeviceElement> = {
      platform: "ios",
      readMode: () => readPolicy.base,
      profile: (signal) => deviceProfile(signal),
      externalSeq: {
        get: () => mobile.deviceMutationSeq,
        bump: () => {
          mobile.deviceMutationSeq++;
          mobile.deviceMutationAtMs = Date.now();
          return mobile.deviceMutationSeq;
        },
      },
      size: () => {
        const s = screenReaderNow()?.size() ?? iosKnownBounds();
        return s.width > 0 && s.height > 0 ? s : null;
      },
      backButton: () => {
        if (!readIsCurrent() || !iosLastTree) return null;
        const b = iosBackButton(iosLastTree);
        return b ? { x: b.x, y: b.y } : null;
      },
      iosHidKeys: (signal) => iosTakesHidKeys(signal),
      canStopApp: true,
      a11yEngine: false,
      mayContinue: () => !screenshotsBlocked(),
      haltOnInterruption: () => config.halt_on_interruption,
      unlabeledLocate: "crop",
      sleep: (ms, signal) => sleepWithAbort(ms, signal),
      onOpen: (app, run) => launching(app, run, (r) => r.ok),
      shot: ({ fresh }) => {
        if (fresh) sessionShotCache.clear();
        return sessionShotCache.get();
      },
      ...(sessionCheckerProblem() === null ? {
        ask: (purpose, images, qs) => jevAskEgress(purpose, images, qs, {
          onUsage: onJudgeUsage, logFields: { session_id: config.session_id, tool: "interact" },
          mayDispatch: () => !screenshotsBlocked(),
        }),
      } : {}),
      settle: async (verb, signal) => {
        if (await screenReaderFor(signal)) return;
        if (mobile.iosReadSettles && verb !== "open_app" && verb !== "kill") return;
        if (config.adb_post_delay_ms > 0) {
          const left = config.adb_post_delay_ms - (Date.now() - mobile.lastInputAckAtMs);
          if (left > 0) await sleepWithAbort(left, signal);
        }
      },
      readScreen: async ({ fresh, afterAction, raw, observational, projection }, signal): Promise<InteractScreenInput<DeviceElement>> => {
        if (byokScreen) throw new Error(BYOK_SCREEN_UNREAD);
        const reader = await screenReaderFor(signal);
        if (reader) {
          const v = await readScreenWithApp(
            reader,
            signal,
            fresh ?? false,
            ...(observational ? [{ noBanner: true as const }] : []),
          );
          await commitScreenRead(v);
          iosOcrFallbackEls = [];
          iosLastTree = v.text;
          iosLastAreas = undefined;
          return {
            text: v.text,
            tree: v.text,
            els: v.els as DeviceElement[],
            size: v.size,
            source: "screen",
            ...(v.app ? { app: v.app } : {}),
            settled: true,
          };
        }
        if (raw && !afterAction) {
          const r = mobile.iosMap ? await mobile.iosMap.read(signal) : { error: "this phone has no tree read" };
          if ("error" in r) throw new Error(r.error);
          const pair = mobile.iosMap!.pairSnapshot();
          const areas = pair ? mobile.iosMap!.areas() : undefined;
          return {
            text: r.tree,
            tree: r.tree,
            ...(pair ? { full: pair.tree, pairSnapshot: { ...pair } } : {}),
            els: iosDeviceEls(),
            size: r.size ?? { width: 0, height: 0 },
            source: "tree",
            app: pair?.application ?? "",
            details: { areas },
          };
        }
        const isFull = projection?.full === true;
        const st = await captureIosUiState(signal, isFull, false, false, !raw || afterAction === true);
        if (!st.ok) throw new Error(st.text);
        const app = iosScreenApp(st.phoneState) || undefined;
        return {
          text: st.text,
          tree: st.tree,
          els: iosDeviceEls(),
          size: iosKnownBounds(),
          source: "tree",
          ...(app ? { app } : {}),
          ...(isFull ? { projection: { full: true } } : {}),
          settled: true,
          details: st.details,
        };
      },
      dispatch: async (req: InteractDispatchRequest, signal): Promise<InteractDispatchOutcome<DeviceElement>> => {
        if (req.reply && req.raw && mobile.iosMap) {
          const r = await mobile.iosMap.walk(req.verb, req.params, signal, req.sendGateSkip);
          return r.ok ? { ok: true, reply: r.body } : { ok: false, error: r.error, ...(r.unsupported ? { unsupported: true as const } : {}) };
        }
        const actionSeq = mobile.deviceMutationSeq;
        const dctx = dispatchContext.getStore();
        const gateLabel = dctx?.targetLabel || req.semanticLabel || req.element?.label;
        const gateParams = gateLabel
          ? { ...req.params, target: gateLabel }
          : req.params.irreversible === true
            ? { ...req.params }
            : undefined;
        if (req.verb === "tap") {
          const g = tapGestureParams(req.params);
          if ("error" in g) return { ok: false, error: g.error };
          const count = g.params.count ?? 1;
          if (count > IOS_TAP_COUNT_LIMIT) {
            return {
              ok: false,
              error: `unsupported on iPhone: count ${count} — the iPhone driver runs at most ${IOS_TAP_COUNT_LIMIT} taps as one gesture. Nothing was tapped.`,
              details: { reason: "unsupported_tap_gesture", count },
            };
          }
          if (g.params.hold_ms !== undefined || count >= 2) {
            const gestureParams: Record<string, number> = g.params.hold_ms !== undefined ? { hold_ms: g.params.hold_ms } : { count };
            const refusal = await iosTapGestureRefusal({ params: gestureParams }, signal);
            if (refusal) return { ok: false, error: refusal, details: { reason: "unsupported_tap_gesture" } };
          }
          const drawnBefore = screenReaderNow()?.current()?.reads ?? [];
          const r = await dispatchTypedVerb("tap", req.params, signal, {
            timeoutMs: g.timeoutMs, deferPostDelay: true, alreadyBumpedSeq: actionSeq, gateParams,
            reply: req.reply, sendGateSkip: req.sendGateSkip,
          });
          iosLastTap = r.ok && typeof req.params.x === "number" && typeof req.params.y === "number"
            ? { x: req.params.x, y: req.params.y, before: drawnBefore }
            : undefined;
          return shellDispatchOutcome(r);
        }
        if (req.verb === "swipe") {
          iosLastTap = undefined;
          const mechanical = Boolean(req.raw && !req.capture && (req.reply || req.sendGateSkip === "mechanical"));
          const r = await dispatchTypedVerb("swipe", req.params, signal, {
            skipPostDelay: true,
            deferPostDelay: !req.plannedScroll && !mechanical,
            settle: !req.plannedScroll && !req.raw,
            reply: req.reply ?? req.plannedScroll,
            alreadyBumpedSeq: actionSeq,
            sendGateSkip: req.sendGateSkip,
          });
          return shellDispatchOutcome(r, r.ok && r.reply !== undefined ? { swipe: r.reply } : undefined);
        }
        if (req.verb === "type") {
          const text = String(req.params.text ?? "");
          const clearFirst = req.params.clear !== false;
          const wireParams: Record<string, unknown> = {
            text,
            clear: clearFirst,
            ...(req.params.stealth !== undefined ? { stealth: req.params.stealth } : {}),
          };
          const fillEl = req.element ?? dctx?.fillElement;
          const fillSize = screenReaderNow()?.size()
            ?? (iosBoundsRead ? iosScreenBounds : mobile.interactEngine?.currentRead?.size ?? iosKnownBounds());
          const fillPlaceable = !!fillEl
            && req.located?.by !== "checker"
            && hasValidFrame(fillEl.frame)
            && shownOn(fillEl, fillSize);
          if (fillPlaceable && fillEl) {
            const line = !clearFirst && fillEl.index != null && readIsCurrent() ? iosTreeLine(iosLastTree, fillEl.index) : undefined;
            const kbFocused = line && /(?:, (?:Selected|Disabled|Keyboard Focused|Focused))*$/.exec(line)![0].includes("Keyboard Focused");
            if (!kbFocused) {
              const [fx, fy, fw, fh] = fillEl.frame;
              wireParams.x = fx; wireParams.y = fy; wireParams.w = fw; wireParams.h = fh;
            }
          }
          const dispatchOpts = {
            deferPostDelay: mobile.iosReadSettles || !clearFirst,
            alreadyBumpedSeq: actionSeq,
            gateParams,
            sendGateSkip: req.sendGateSkip,
          };
          let r = await dispatchTypedVerb("type", wireParams, signal, dispatchOpts);
          if (!r.ok && IOS_HID_UNMAPPED_ERROR.test(r.error_message)) {
            const folded = foldTypographicPunctuation(text);
            if (folded !== text) {
              const retryParams = { ...wireParams, text: folded };
              r = await dispatchTypedVerb("type", retryParams, signal, {
                ...dispatchOpts,
                ...(gateParams ? { gateParams: { ...gateParams, text: folded } } : {}),
              });
              if (r.ok) wireParams.text = folded;
            }
          }
          if (!r.ok) return { ok: false, error: r.error_message, ...(r.unsupported ? { unsupported: true } : {}) };
          if (req.raw && !req.capture) return shellDispatchOutcome(r);
          let inlineCapture: InteractScreenInput<DeviceElement> | undefined;
          let readNote = "";
          if (clearFirst) {
            const { mismatch, capped, state, view } = await iosTypeReadBack(wireParams, signal);
            if (capped) {
              readNote = ` The iPhone reads back only the first ${IOS_READ_CAP} characters of a field; they match. A read that stops ` +
                `there is not missing text: do not type the rest again.`;
            }
            if (mismatch !== null) {
              return { ok: false, error: typeMismatchMessage(mismatch), details: { stage: "read_back", actual_length: mismatch.actual.length } };
            }
            if (state.ok && mobile.deviceMutationSeq === actionSeq) {
              const settledFor = state.requestedAt - mobile.lastInputAckAtMs >= config.adb_post_delay_ms;
              if (state.details.source === "screenshot" || mobile.iosReadSettles || settledFor) {
                const observedApp = typeof readPolicy?.observedApp === "function"
                  ? readPolicy.observedApp()
                  : (readPolicy?.front?.at === mobile.deviceMutationSeq && readPolicy.front.observed === true
                    ? readPolicy.front.app.trim()
                    : "");
                const screenApp = typeof state.details.app === "string" && state.details.app
                  ? state.details.app
                  : view?.app || pictureReader?.current()?.app || observedApp || undefined;
                const captured: InteractScreenInput<DeviceElement> = {
                  text: state.text,
                  tree: state.tree,
                  els: state.details.source === "screenshot"
                    ? ((view?.els as DeviceElement[] | undefined) ?? (pictureReader?.current()?.els as DeviceElement[]) ?? [])
                    : iosDeviceEls(),
                  size: state.details.source === "screenshot"
                    ? (view?.size ?? pictureReader?.current()?.size ?? iosKnownBounds())
                    : iosKnownBounds(),
                  source: state.details.source === "screenshot" ? "screen" : "tree",
                  app: state.details.source === "screenshot" ? screenApp : (iosScreenApp(state.phoneState) || undefined),
                  settled: true,
                  mutationSeq: actionSeq,
                  details: state.details.source === "screenshot" && view
                    ? { ...state.details, screenViewAt: view.at }
                    : state.details,
                };
                if (req.capture) {
                  inlineCapture = captured;
                } else if (!req.raw && state.details.source === "screenshot") {
                  mobile.interactEngine?.adoptRead(captured, { settled: true });
                }
              }
            }
          }
          const literalNote = typedLiteralNote(text);
          const note = `${readNote}${literalNote}`.trim();
          return {
            ok: true,
            ...(note ? { details: { literal_note: note } } : {}),
            ...(inlineCapture ? { settledCapture: inlineCapture } : {}),
          };
        }
        if (req.verb === "open_app" || req.verb === "kill") {
          iosLastTap = undefined;
          const app = String(req.params.bundle_identifier ?? "");
          if (!(req.raw && !req.capture) && !iosBundleRe.test(app)) {
            return { ok: false, error: `${req.verb}: invalid iOS bundle identifier '${app}'.` };
          }
          const r = await dispatchTypedVerb(req.verb, { bundle_identifier: app }, signal, {
            ...(req.verb === "kill" && req.raw && !req.capture ? { skipPostDelay: true, settle: false } : { deferPostDelay: true }),
            alreadyBumpedSeq: actionSeq, sendGateSkip: req.sendGateSkip,
          });
          return shellDispatchOutcome(r);
        }
        iosLastTap = undefined;
        const isRawHome = req.raw && !req.capture && req.verb === "key" && req.params.key === "home";
        const r = await dispatchTypedVerb(req.verb, req.params, signal, {
          ...(isRawHome ? { skipPostDelay: true } : { deferPostDelay: true }),
          alreadyBumpedSeq: actionSeq, gateParams, reply: req.reply, sendGateSkip: req.sendGateSkip,
        });
        return shellDispatchOutcome(r);
      },
    };
    mobile.activeTransport = iosTransport;
    registerDeviceMode(
      deviceScriptHooks(
        "ios",
        interactEngine,
        iosKnownBounds,
        iosDeviceEls,
        () => {
          if (!readIsCurrent() || !iosLastTree) return undefined;
          const b = iosBackButton(iosLastTree);
          return b ? { x: b.x, y: b.y } : null;
        },
        () => (readIsCurrent() ? iosLastTree : ""),
        async (signal) => {
          const state = await captureIosUiState(signal);
          if (!state.ok) throw new Error(egress.project(state.text).slice(0, 200) || "the screen could not be read");
          const app = iosScreenApp(state.phoneState) || undefined;
          return { els: iosDeviceEls(), text: state.text, ...(app ? { app } : {}) };
        },
      ),
      iosDeviceEls,
    );

    const iosApplicationPrefixRe =
      /^(?:\[\d+\]\s+)?Application\b(?:,?\s*\{\{\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\}\s*,\s*\{\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\}\})?/;

    function parseIosBundleId(tree: string): string | null {
      for (const rawLine of tree.split("\n")) {
        const line = rawLine.trim();
        const prefix = iosApplicationPrefixRe.exec(line);
        if (!prefix) continue;
        const rest = line.slice(prefix[0].length);
        for (const match of rest.matchAll(/([A-Za-z_][\w]*)\s*[:=]\s*(?:'([^']*)'|"([^"]*)"|([^,\s]+))/g)) {
          const key = match[1]!.toLowerCase();
          if (key === "value") break;
          if (key !== "identifier") continue;
          const id = match[2] ?? match[3] ?? match[4];
          if (id && iosBundleRe.test(id)) return id;
        }
      }
      return null;
    }

    function resolveIosForegroundApp(phoneState: unknown, tree: string): string | null {
      if (phoneState !== null && typeof phoneState === "object" && !Array.isArray(phoneState)) {
        const rec = phoneState as { packageName?: unknown };
        if ("packageName" in rec) {
          const stateBundle = typeof rec.packageName === "string" && iosBundleRe.test(rec.packageName)
            ? rec.packageName
            : null;
          if (!stateBundle) return null;
          const treeBundle = parseIosBundleId(tree);
          if (treeBundle !== null && treeBundle !== stateBundle) return null;
          return stateBundle;
        }
      }
      return parseIosBundleId(tree);
    }

    async function probeIosForegroundApp(signal?: AbortSignal): Promise<string | null> {
      const result = await dispatchTypedVerb("get_ui_state", {}, signal, { skipPostDelay: true, timeoutMs: 21_000 });
      if (!result.ok) {
        console.warn(
          `[mobile-use] iPhone foreground probe failed (${redactSecretsFromString(result.error_message).slice(0, 200)}) — resolving without an app identifier (bound items will be refused)`,
        );
        return null;
      }
      const state = findIosState(result.capture);
      if (state?.metrics !== undefined) noteIosReadMetrics(state.metrics);
      const bounds = state?.device_context?.screen_bounds;
      if (
        typeof bounds?.width === "number" && bounds.width > 0 &&
        typeof bounds?.height === "number" && bounds.height > 0
      ) {
        iosScreenBounds = { width: bounds.width, height: bounds.height };
        iosBoundsRead = true;
      }
      const rawTree = typeof state?.a11y_tree === "string" ? redactSecretsFromString(state.a11y_tree) : "";
      return resolveIosForegroundApp(state?.phone_state, rawTree);
    }

    if (mobile.vault) {
      const sessionVault = mobile.vault;
      registerToolMU({
        name: "type_secret",
        label: "Type Secret on iOS",
        promptSnippet: toolSnippet("type_secret"),
        description:
          "Type a credential from the session's vault into an iPhone input field WITHOUT seeing its value. " +
          "Provide the secret_id (stored ids are listed in the CREDENTIALS section of your system prompt; a 'session.*' " +
          "id comes from request_secret, a '1p:…' id from a 1Password tool's get_item); the harness resolves the real value outside your context and types it " +
          "on-device. Only pass a secret_id that belongs to the current app, site, or account; never fall back to an unrelated vault item (call request_secret instead if none matches). " +
          "Focus the field with phone_tap first, then call this without index. " +
          "Pass clear=true to clear the field before typing. The result " +
          "never contains the secret value, and the field reads [secure] in later UI states. Some credentials are " +
          "restricted to specific apps: if the call returns package_mismatch you are in the wrong app: open the app " +
          "the credential belongs to and retry.",
        parameters: Type.Object({
          secret_id: Type.String({
            description: "Vault secret id in slug.field form (e.g. 'instagram.password'), or a '1p:…' id from 1Password get_item. See CREDENTIALS in the system prompt.",
          }),
          index: Type.Optional(Type.Number({
            description: "Legacy optional element index. Omit after focusing the field with phone_tap to type into the currently focused field.",
          })),
          clear: Type.Optional(Type.Boolean({ description: "Clear the field before typing (default false)." })),
          progress: ProgressField,
        }),
        async execute(_toolCallId, params, signal) {
          const { secret_id, index, clear: clearFirst, progress } = params as {
            secret_id: string; index?: number; clear?: boolean; progress: ProgressFieldInput;
          };
          await processProgressField(progress);
          let targetParams: Record<string, unknown> = {};
          if (index !== undefined) {
            const target = iosIndexedTargets.get(Number(index));
            if (!target) return iosStaleIndex("type_secret", Number(index)).error;
            targetParams = { x: target.x, y: target.y, w: target.width, h: target.height };
          }
          const usingScreenReader = Boolean(await screenReaderFor(signal));
          return typeVaultSecret({
            sessionVault,
            secret_id,
            index,
            clearFirst: !!clearFirst,
            signal,
            probeForeground: usingScreenReader ? probeForegroundApp : probeIosForegroundApp,
            targetParams,
            bindForegroundApp: true,
            noForegroundReason: "the iPhone did not report the frontmost app",
          });
        },
      });
    }

    registerToolMU({
      name: "set_value",
      label: "Set iOS Picker Wheel",
      promptSnippet: toolSnippet("set_value"),
      description:
        "Set a picker wheel (a PickerWheel node in the screen read: alarm and timer times, dates, quantities) to an exact row. " +
        "Pass x and y inside the wheel's box from phone_snapshot and value in the wheel's own format as the snapshot shows it, " +
        "e.g. \"5 o'clock\", \"30 minutes\", \"PM\"; a bare number such as \"5\" also works. Set each wheel with its own call. Fails when no wheel is there " +
        "or the wheel has no such row; the error names the value the wheel shows, so read the format from it and retry. " +
        "While set_value works, never swipe or drag a PickerWheel to change it. If it reports it isn't available on this iPhone, " +
        "tap the wheel at its centre x and centre y ± one ninth of its height instead (+ moves one row down the list, the value increases; " +
        "− one row up), reading the value after each tap.",
      parameters: Type.Object({
        index: Type.Optional(Type.Number({ description: "Legacy optional picker-wheel index. Prefer passing x and y inside the wheel's box from phone_snapshot." })),
        x: Type.Optional(Type.Number({ description: "Screen x inside the wheel's box from phone_snapshot, in iOS points." })),
        y: Type.Optional(Type.Number({ description: "Screen y inside the wheel's box from phone_snapshot, in iOS points." })),
        value: Type.String({ description: "The row to select, in the wheel's own format, e.g. \"5 o'clock\", \"30 minutes\", \"PM\"." }),
        capture: CaptureField,
        progress: ProgressField,
      }),
      async execute(_toolCallId, params, signal) {
        const { index, x, y, value, capture, progress } = params as {
          index?: number; x?: number; y?: number; value: string; capture?: unknown; progress: ProgressFieldInput;
        };
        await processProgressField(progress);
        if (iosSetValueUnavailable) return iosRefusal(IOS_SET_VALUE_UNAVAILABLE, IOS_SET_VALUE_UNAVAILABLE_DETAILS).error;
        if (typeof value !== "string" || value.length === 0) {
          return iosRefusal("set_value: value is required (the wheel row's text, e.g. \"5 o'clock\").", {
            error: true, reason: "invalid_arguments", platform: "ios",
          }).error;
        }
        let wireParams: Record<string, unknown>;
        if (index !== undefined) {
          const target = iosIndexedTargets.get(Number(index));
          if (!target) return iosStaleIndex("set_value", Number(index)).error;
          wireParams = { x: target.x, y: target.y, w: target.width, h: target.height, value };
        } else if (typeof x === "number" && typeof y === "number") {
          wireParams = { x, y, value };
        } else {
          return iosRefusal("set_value: pass the wheel's index, or x and y inside the wheel.", {
            error: true, reason: "invalid_arguments", platform: "ios",
          }).error;
        }
        const follows = normalizeCapture(capture);
        const readSettles = mobile.iosReadSettles && follows !== null && follows.ui !== false && !follows.screenshot;
        const result = await dispatchTypedVerb("set_value", wireParams, signal, { deferPostDelay: readSettles });
        iosLastTap = undefined;
        if (!result.ok && iosSetValueRefused("set_value", result)) {
          return { content: [{ type: "text" as const, text: IOS_SET_VALUE_UNAVAILABLE }], details: IOS_SET_VALUE_UNAVAILABLE_DETAILS };
        }
        if (!result.ok) {
          return {
            content: [{ type: "text" as const, text: `set_value failed: ${result.error_message}` }],
            details: { error: true, error_message: result.error_message, status: result.status, exit_code: result.exit_code },
          };
        }
        const wheelValue = (parseJsonString(result.capture) as { value?: unknown } | undefined)?.value;
        const text = `set_value succeeded.${typeof wheelValue === "string" ? ` The wheel now shows "${wheelValue}".` : ""}`;
        return iosActionCapture(text, { success: true, command_id: result.command_id, ...wireParams }, capture, signal);
      },
    });

    let iosPairFull: { tree: string; snapshot: IosFullSnapshot } | null = null;
    const IOS_FRAME_PROBE_MS = 2_000;
    const probeAtRead = async (signal?: AbortSignal): Promise<JevImage | null> => {
      if (readPolicy.base === "tree" || screenshotsBlocked() || signal?.aborted) return null;
      const bound = AbortSignal.timeout(IOS_FRAME_PROBE_MS);
      const s = await mapShot(signal ? AbortSignal.any([signal, bound]) : bound, undefined, true).catch(() => null);
      return s && !("error" in s) ? s : null;
    };
    const probeUnchangedFrame = async (signal: AbortSignal | undefined, newerThanMs: number): Promise<IosCapturedFrame | null> => {
      if (readPolicy.base === "tree" || screenshotsBlocked() || signal?.aborted) return null;
      const bound = AbortSignal.timeout(IOS_FRAME_PROBE_MS);
      const eff = signal ? AbortSignal.any([signal, bound]) : bound;
      const frame = await captureForScreen(eff, { settle: false, newerThanMs, probe: true }).catch(() => null);
      if (!frame || screenshotsBlocked() || eff.aborted) return null;
      const shot = await mapShotImage(Buffer.from(frame.data, "base64")).catch(() => null);
      if (!shot || screenshotsBlocked()) return null;
      if (frame.takenAtMs !== undefined) frameTakenAt.set(shot, frame.takenAtMs);
      return { frame, shot };
    };
    const captureParallelFresh = async (signal: AbortSignal, seq: number): Promise<IosCapturedFrame | null> => {
      if (readPolicy.base === "tree") return null;
      const captured = await captureParallelIosFrame({
        signal,
        seq,
        deviceMutationSeq: () => mobile.readCacheSeq?.() ?? mobile.deviceMutationSeq,
        screenshotsBlocked,
        captureForScreen,
        prefetchInterruption: !sessionCheckerProblem()
          ? (shot, prefetchSig) => {
              const bounds = iosKnownBounds();
              if (bounds.width <= 0 || bounds.height <= 0) return Promise.resolve(null);
              return mobile.interruptionLookFor(prefetchSig)({ shot, size: bounds, prefetch: true });
            }
          : undefined,
      });
      if (captured && captured.frame.takenAtMs !== undefined) {
        frameTakenAt.set(captured.shot, captured.frame.takenAtMs);
      }
      return captured;
    };
    const iosReadHold = createIosReadHold({
      readMode: () => readPolicy.base,
      screenshotsBlocked,
      deviceMutationSeq: () => mobile.readCacheSeq?.() ?? mobile.deviceMutationSeq,
      currentTree: () => iosLastTree,
      screenBounds: () => iosScreenBounds,
      probeAtRead,
      probeUnchangedFrame,
      captureParallelFresh,
      onReused: (ageMs) => {
        console.info(`[ios-read-reused] ${JSON.stringify({ session_id: config.session_id, age_ms: ageMs })}`);
      },
    });
    mobile.iosReadHold = iosReadHold;
    mobile.iosMap = {
      read: (signal) => iosReadHold.read(signal, async () => {
        const st = await captureIosUiState(signal, false, false, true, false);
        iosPairFull = st.ok && st.complete ? { tree: iosLastTree, snapshot: st.complete } : null;
        if (!st.ok) return { ok: false, error: st.text };
        const read: ChainRead = { tree: st.tree ?? "", elements: [], summary: st.text, ...(iosBoundsRead ? { size: iosScreenBounds } : {}) };
        return { ok: true, tree: iosLastTree, read };
      }),
      tree: () => iosLastTree,
      snapshot: async (signal) => {
        if (signal?.aborted) return null;
        if (await ensureScrubRegistryComplete()) return null;
        if (signal?.aborted) return null;
        const whole = await dispatchTypedVerb("get_ui_state", { full: true }, signal, { skipPostDelay: true, timeoutMs: 21_000 });
        if (signal?.aborted) return null;
        const state = whole.ok ? findIosState(scrubIosValue(whole.capture)) : null;
        if (state?.metrics !== undefined) noteIosReadMetrics(state.metrics);
        if ((state?.metrics as { filter?: unknown } | undefined)?.filter !== "full" || !state?.a11y_tree?.trim()) return null;
        const bounds = state.device_context?.screen_bounds;
        if (!bounds || !Number.isFinite(bounds.width) || !Number.isFinite(bounds.height) || bounds.width !== iosScreenBounds.width || bounds.height !== iosScreenBounds.height) return null;
        const tree = redactSecretsFromString(state.a11y_tree);
        return { tree, snapshot_id: whole.command_id ?? "full read", size: { width: bounds.width, height: bounds.height }, filter: "full",
          application: typeof (state.phone_state as { packageName?: unknown } | undefined)?.packageName === "string" ? (state.phone_state as { packageName: string }).packageName : undefined };
      },
      size: () => iosKnownBounds(),
      shot: mapShot,
      hasReusableHold: () => iosReadHold.hasReusableHold(),
      withReadShot: (run, opts) => withIosReadShot(
        {
          iosReadHold,
          deviceMutationSeq: () => mobile.deviceMutationSeq,
          readCacheSeq: () => mobile.readCacheSeq?.() ?? mobile.deviceMutationSeq,
          onTaken: (hit) => {
            if (hit.frame.takenAtMs !== undefined) frameTakenAt.set(hit.shot, hit.frame.takenAtMs);
          },
        },
        run,
        opts,
      ),
      pairSnapshot: () => {
        if (!iosPairFull || iosPairFull.tree !== iosLastTree) return null;
        return iosPairFull.snapshot;
      },
      areas: () => iosLastAreas,
      walk: async (verb, params, signal, sendGateSkip) => {
        const hold = await ensureScrubRegistryComplete();
        if (hold) return { ok: false, error: hold };
        if ((verb === "list_rows" && params.scroll !== undefined) || verb === "list_scroll_to") { markDeviceMutation(); await awaitReplayCapturesBeforeMutation(); }
        const r = await dispatchTypedVerb(verb, params, signal, { skipPostDelay: true, settle: false, reply: true, ...(sendGateSkip ? { sendGateSkip } : {}) });
        if (!r.ok) return { ok: false, error: redactSecretsFromString(r.error_message), ...(r.unsupported ? { unsupported: true as const } : {}) };
        const raw = parseJsonString(r.capture);
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: true, body: r.reply ? scrubIosValue(r.reply) as Record<string, unknown> : {} };
        const rawTree = ((raw as { state?: { a11y_tree?: unknown } }).state)?.a11y_tree;
        if (typeof rawTree === "string") await noteCaptureForSaveHold(elementsShowRegisteredValue(iosVisibleElements(rawTree), [rawTree]));
        const body = scrubIosValue(raw) as Record<string, unknown>;
        const state = body.state as Record<string, unknown> | undefined;
        if (state && typeof state === "object") for (const k of ["a11y_tree", "a11y_tree_full"]) if (typeof state[k] === "string") state[k] = redactSecretsFromString(state[k] as string);
        return { ok: true, body };
      },
    };

    registerToolMU({
      name: "kill",
      label: "Kill iOS App",
      description: "Terminate an iOS app by bundle identifier.",
      parameters: Type.Object({
        app: Type.String({ description: "Android package id or iOS bundle identifier." }),
        capture: CaptureField,
        progress: ProgressField,
      }),
      async execute(_toolCallId, params, signal) {
        const { app, capture, progress } = params as {
          app: string; capture?: unknown; progress: ProgressFieldInput;
        };
        await processProgressField(progress);
        if (typeof app !== "string" || !iosBundleRe.test(app)) {
          return iosRefusal(`kill: invalid iOS bundle identifier '${app}'.`, { error: true, app }).error;
        }
        const wireParams = { bundle_identifier: app };
        const result = await dispatchTypedVerb("kill", wireParams, signal);
        iosLastTap = undefined;
        if (!result.ok) {
          return {
            content: [{ type: "text" as const, text: `kill failed: ${result.error_message}` }],
            details: { error: true, error_message: result.error_message, status: result.status, exit_code: result.exit_code },
          };
        }
        return iosActionCapture("kill succeeded.", { success: true, command_id: result.command_id, ...wireParams }, capture, signal);
      },
    });

    function iosLineIdentity(line: string): string {
      return line.replace(/^\s*\[\d+\]\s*/, "").replace(/, value: .*$/, "")
        .replace(/(, (?:Selected|Disabled|Keyboard Focused|Focused))+$/, "").trim();
    }

    function iosLineValue(line: string): string {
      const m = /, value: (.*?)(?:, (?:Selected|Disabled|Keyboard Focused|Focused))*$/.exec(line);
      return m ? m[1]! : "";
    }

    const iosTreeLine = (tree: string, index: number) => tree.split("\n").find((l) => l.startsWith(`[${index}] `));

    const iosLineKind = (line: string) => iosLineIdentity(line).split(",")[0]!.trim();

    function iosLineFrame(line: string): IosTreeTarget | undefined {
      const m = /\{\{\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\}\s*,\s*\{\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\}\}/.exec(line);
      return m ? { x: Number(m[1]), y: Number(m[2]), width: Number(m[3]), height: Number(m[4]) } : undefined;
    }

    function iosTreeField(lines: string[], frame: IosTreeTarget | undefined): IosTypedField | undefined {
      const fieldOf = (line: string): IosTypedField => ({ text: iosLineValue(line), class_name: iosLineKind(line), resource_id: "" });
      if (frame) {
        const exact = lines.find((l) => {
          const f = iosLineFrame(l);
          return !!f && f.x === frame.x && f.y === frame.y && f.width === frame.width && f.height === frame.height;
        });
        if (exact && EDITABLE.test(iosLineKind(exact))) return fieldOf(exact);
      }
      const fields = lines.filter((l) => EDITABLE.test(iosLineKind(l)));
      const focused = fields.filter((l) => /(?:, (?:Selected|Disabled|Keyboard Focused|Focused))*$/.exec(l)![0].includes("Focused"));
      if (focused.length === 1) return fieldOf(focused[0]!);
      const at = frame ? { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 } : iosLastTap;
      if (!at) return undefined;
      const holding = fields.filter((l) => {
        const f = iosLineFrame(l);
        return !!f && at.x >= f.x && at.x <= f.x + f.width && at.y >= f.y && at.y <= f.y + f.height;
      });
      return holding.length === 1 ? fieldOf(holding[0]!) : undefined;
    }

    const iosFrameOf = (params: Record<string, unknown>): IosTreeTarget | undefined =>
      typeof params.x === "number" && typeof params.y === "number" && typeof params.w === "number" && typeof params.h === "number"
        ? { x: params.x, y: params.y, width: params.w, height: params.h }
        : undefined;

    async function iosTypedMismatch(
      typed: string,
      appended: boolean,
      frame: IosTreeTarget | undefined,
      signal?: AbortSignal,
    ): Promise<{ mismatch: TypeMismatch | null; state: IosStateResult; capped?: boolean; view?: ScreenView }> {
      const screenReader = await screenReaderFor(signal);
      if (screenReader) return iosScreenTypedMismatch(screenReader, typed, appended, frame, signal);
      const state = await captureIosUiState(signal, false, false, false, false);
      if (!state.ok) return { mismatch: null, state };
      const ps = (state.phoneState && typeof state.phoneState === "object" ? state.phoneState : {}) as Record<string, unknown>;
      const focused = ps.focusedElement && typeof ps.focusedElement === "object" ? ps.focusedElement as Record<string, unknown> : undefined;
      const field: IosTypedField | undefined = focused && ps.isEditable === true
        ? { text: String(focused.text ?? ""), class_name: String(focused.className ?? ""), resource_id: String(focused.resourceId ?? "") }
        : iosTreeField(state.tree.split("\n"), frame);
      if (!field) return { mismatch: null, state };
      const el: IndexedElement = { index: 0, bounds: { left: 0, top: 0, right: 0, bottom: 0 }, stable_id: "", ...field };
      const capped = !appended && typed.length > IOS_READ_CAP
        && foldTypographicPunctuation(typed).startsWith(foldTypographicPunctuation(field.text))
        && (field.text.length === IOS_READ_CAP || [...field.text].length === IOS_READ_CAP);
      return {
        mismatch: capped || typedValueMatches(el, typed, appended) ? null : { actual: field.text, moved: false, untargeted: !frame },
        state,
        ...(capped ? { capped } : {}),
      };
    }

    async function iosScreenTypedMismatch(
      screenReader: ScreenReader,
      typed: string,
      appended: boolean,
      frame: IosTreeTarget | undefined,
      signal?: AbortSignal,
    ): Promise<{ mismatch: TypeMismatch | null; state: IosStateResult; view?: ScreenView }> {
      const requestedAt = Date.now();
      let rawView: ScreenView;
      try {
        rawView = await readScreenWithApp(screenReader, signal, true);
      } catch (e) {
        if (signal?.aborted) throw e;
        return { mismatch: null, state: { ok: false, text: SCREEN_READ_FAILED_TEXT, details: { error: true, source: "screenshot", reason: "screen_unread" } } };
      }
      const { mismatch, view } = verifyScreenTypedView({
        view: rawView,
        typed,
        appended,
        frame,
        lastTap: iosLastTap,
        fallbackSize: iosScreenBounds,
        lineTolerancePt: IOS_TYPED_LINE_PT,
      });
      await commitScreenRead(view);
      iosOcrFallbackEls = [];
      iosLastTree = view.text;
      iosLastAreas = undefined;
      const state: IosStateResult = {
        ok: true,
        text: view.text,
        tree: view.text,
        phoneState: null,
        requestedAt,
        native: false,
        details: { source: "screenshot", element_count: view.els.length, ...(view.app ? { app: view.app } : {}), ms: view.ms },
      };
      return { mismatch, state, view };
    }

    async function iosTypeReadBack(
      params: Record<string, unknown>,
      signal: AbortSignal | undefined,
      options: { skipPostDelay?: boolean } = {},
    ): Promise<{ mismatch: TypeMismatch | null; state: IosStateResult; capped?: boolean; view?: ScreenView }> {
      const text = String(params.text ?? "");
      const appended = params.clear === false;
      const first = await iosTypedMismatch(text, appended, iosFrameOf(params), signal);
      if (first.mismatch === null || appended) return first;
      const r = await dispatchTypedVerb("type", { ...params, clear: true }, signal, options);
      const after = r.ok ? await iosTypedMismatch(text, false, iosFrameOf(params), signal) : first;
      logTypeRetry("ios", first.mismatch, after.mismatch, r.ok ? undefined : r.error_message);
      return after;
    }

    mobile.readScreenNow = async (signal) => (await captureIosUiState(signal)).ok;
    mobile.readTreeNow = async (signal) => {
      const state = await captureIosUiState(signal, false, true, false, false);
      return state.ok ? state.tree : null;
    };
    mobile.imageCheckElement = (index) => {
      const t = iosIndexedTargets.get(index);
      return t ? { left: t.x, top: t.y, right: t.x + t.width, bottom: t.y + t.height } : null;
    };

  }
}
