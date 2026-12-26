import type { AgentSession } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import { iosEdgeBack } from "@lusor/local/ios-rows";
import { appMapAction } from "@lusor/local/app-map";
import {
  normalizeReadProjection,
  parseReadProjection,
  parseSnapshotRef,
  sameReadProjection,
  StaleRefError,
  type InteractActionResult,
  type InteractReadProjection,
  type InteractScreen,
  type InteractScreenInput,
  type InteractSelector,
} from "@lusor/local/interact-engine";
import { A11Y_ENGINE_MOVE_HINT, DEVICE_SCRIPT_STOPPING, type DeviceElement } from "../device-tools.js";
import { runInteractCode, type InteractCodeResult, type InteractCodeRun, type RunnerTimeMs } from "../../interact-code.js";
import {
  DirectActionError, pauseDirect, runInteractDirect, type DirectAction, type DirectActionData,
  type DirectActionIo, type DirectSelector, type DirectStateElement,
} from "../../interact-direct.js";
import { openAddress, parseAddress, resolveAppId, type PageAddress, type PageMove } from "../../scrape.js";
import { storeScrapePictures } from "../../scrape-pictures.js";
import { artifactStore } from "../../artifact-store.js";
import { codedFailure, failureCodeOf, toolRefusal } from "../../task-error.js";
import { pngSize } from "../../map-shot.js";
import { randomBytes } from "node:crypto";
import {
  closeSync, constants, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { walkMap } from "../../app-map.js";
import { decodeFileBase64, INTERACT_FILE_MAX_BYTES, validateDeviceFilePath, validateOpenIntent } from "@lusor/local/shortcuts";
import type { OpenIntentOutcome, OpenIntentRequest } from "@lusor/local/device-driver";
import { TREE_READS_NO_PICTURE } from "@lusor/local/read-gate";
import { interactRunners, directRunners, addressOpeners, notePendingFailure } from "./registry.js";
import { APP_ID_RE } from "./capture.js";
import type { MobileSession } from "./session.js";

export function createInteract(mobile: MobileSession) {
  const {
    pi, console, config, egress, extractState, settleMechanical, clipboardText, setClipboardText,
    listNotifications, addressIo, onJudgeUsage, appMap, egressText, interactCodeRun, driver,
    markDeviceMutation, notePostSettleAction, awaitReplayCapturesBeforeMutation, noteDeviceAnswer,
    knowApp, addTaskApp, readMode, screenshotsBlocked, screenshotExposureError, a11yEngine,
    a11yKeyRefusal, byokScreen, interactDirectRun, interactUrlRun,
  } = mobile;

  const SNAPSHOT_FILE = "interact-snapshot.json";
  const SNAPSHOT_FALLBACK_DIR = ".lusor-interact-snapshots";
  const SNAPSHOT_FALLBACK_TTL_MS = 24 * 60 * 60 * 1000;
  const SNAPSHOT_LOCK_WAIT_MS = 500;
  const SNAPSHOT_LOCK_RETRY_MS = 10;
  const SNAPSHOT_LOCK_STALE_MS = 10_000;
  const SAFE_SNAPSHOT_SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
  const SAFE_FALLBACK_SNAPSHOT_JSON = /^[A-Za-z0-9_-]{1,128}\.json$/;
  const SAFE_FALLBACK_SNAPSHOT_TMP = /^[A-Za-z0-9_-]{1,128}\.json\.\d+\.[0-9a-f]{8}\.tmp$/;
  const SAFE_FALLBACK_SNAPSHOT_LOCKS_DIR = /^[A-Za-z0-9_-]{1,128}\.locks$/;
  const SAFE_FALLBACK_CLAIM_FILE = /^\d{16}-(\d+)-[0-9a-f]{16}\.claim$/;
  const SAFE_FALLBACK_CLAIM_INIT_TMP = /^\.\d{16}-(\d+)-[0-9a-f]{16}\.claim\.init\.tmp$/;
  const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
  const sleepSync = (delayMs: number): void => {
    Atomics.wait(sleepBuffer, 0, 0, delayMs);
  };
  type StatefulDeviceElement = DeviceElement & {
    checked?: boolean;
    selected?: boolean;
    disabled?: boolean;
    on?: boolean | null;
  };
  type SnapshotStorageResult = { ok: true } | { ok: false; error: string };
  interface FallbackLockClaim {
    name: string;
    path: string;
    lockDir: string;
    fd: number;
    dev: number;
    ino: number;
    stateOffset: number;
  }
  interface LiveFallbackClaim {
    name: string;
    pid: number | null;
    state: "claiming" | "active";
  }
  const errnoCode = (error: unknown): string | undefined =>
    typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
      ? error.code
      : undefined;
  const errorText = (error: unknown, fallback: string): string => {
    const raw = error instanceof Error ? error.message : String(error);
    return egressText(raw) || fallback;
  };
  const isPidDead = (pid: number): boolean => {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return errnoCode(error) === "ESRCH";
    }
  };
  const snapshotPrimaryPath = (): string | null => {
    const sessionFile = mobile.transcript?.getSessionFile?.();
    return typeof sessionFile === "string" && sessionFile.length > 0
      ? join(dirname(sessionFile), SNAPSHOT_FILE)
      : null;
  };
  const snapshotFallbackPath = (): string | null => {
    const sessionId = config.session_id;
    if (typeof sessionId !== "string" || !SAFE_SNAPSHOT_SESSION_ID.test(sessionId)) return null;
    const baseDir = process.env.HOME?.trim() || tmpdir();
    return join(baseDir, SNAPSHOT_FALLBACK_DIR, `${sessionId}.json`);
  };
  const snapshotCandidatePaths = (): string[] => {
    const primary = snapshotPrimaryPath();
    const fallback = snapshotFallbackPath();
    const paths: string[] = [];
    if (primary) paths.push(primary);
    if (fallback && fallback !== primary) paths.push(fallback);
    return paths;
  };
  const isStoredSliderRange = (raw: unknown): raw is { current: number; min: number; max: number } => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
    const r = raw as Record<string, unknown>;
    return typeof r.current === "number" && Number.isFinite(r.current)
      && typeof r.min === "number" && Number.isFinite(r.min)
      && typeof r.max === "number" && Number.isFinite(r.max);
  };
  const isStoredElement = (raw: unknown): raw is StatefulDeviceElement => {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
    const e = raw as Record<string, unknown>;
    return (e.index === null || (typeof e.index === "number" && Number.isInteger(e.index)))
      && (e.ref === undefined || typeof e.ref === "string")
      && typeof e.label === "string"
      && typeof e.desc === "string"
      && typeof e.ident === "string"
      && typeof e.cls === "string"
      && Array.isArray(e.frame)
      && e.frame.length === 4
      && e.frame.every((n) => typeof n === "number" && Number.isFinite(n))
      && (e.value === undefined || typeof e.value === "string")
      && (e.on === undefined || e.on === null || typeof e.on === "boolean")
      && (e.checked === undefined || typeof e.checked === "boolean")
      && (e.selected === undefined || typeof e.selected === "boolean")
      && (e.disabled === undefined || typeof e.disabled === "boolean")
      && (e.range === undefined || isStoredSliderRange(e.range));
  };
  const sameSliderRange = (
    a: StatefulDeviceElement["range"],
    b: StatefulDeviceElement["range"],
  ): boolean => {
    if (a === undefined && b === undefined) return true;
    if (a === undefined || b === undefined) return false;
    return a.current === b.current && a.min === b.min && a.max === b.max;
  };
  let restoredUnverifiedSeq: number | null = null;
  let inPromptTurn = false;
  let promptFloorPrepared = false;
  const invalidateUnverifiedRestoredSnapshot = (): void => {
    if (restoredUnverifiedSeq !== null) {
      restoredUnverifiedSeq = null;
      mobile.interactEngine.invalidate();
    }
  };
  type StoredSnapshotCandidate =
    | {
        kind: "inactive";
        seq: number;
        mtimeMs: number;
      }
    | {
        kind: "active";
        seq: number;
        mtimeMs: number;
        source: "screen" | "tree";
        app?: string;
        projection?: InteractReadProjection;
        size: { width: number; height: number };
        els: StatefulDeviceElement[];
      };
  type ReadSnapshotResult =
    | { kind: "missing" }
    | { kind: "candidate"; candidate: StoredSnapshotCandidate }
    | { kind: "error"; reason: string };
  const isNewerSnapshotCandidate = (candidate: StoredSnapshotCandidate, current: StoredSnapshotCandidate): boolean => {
    if (candidate.seq !== current.seq) return candidate.seq > current.seq;
    if (candidate.kind !== current.kind) return candidate.kind === "inactive";
    return candidate.mtimeMs > current.mtimeMs;
  };
  const readRegularSnapshotFile = (
    file: string,
    rejectSymlinkDir: boolean,
  ): { kind: "missing" } | { kind: "ok"; text: string; mtimeMs: number } | { kind: "error"; reason: string } => {
    if (rejectSymlinkDir) {
      try {
        const dirStat = lstatSync(dirname(file));
        if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
          return { kind: "error", reason: "snapshot fallback directory must be a regular directory" };
        }
      } catch (error) {
        if (errnoCode(error) === "ENOENT") return { kind: "missing" };
        return { kind: "error", reason: errorText(error, "snapshot fallback directory check failed") };
      }
    }
    let fd: number;
    try {
      fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ENOENT") return { kind: "missing" };
      if (code === "ELOOP") {
        return { kind: "error", reason: "snapshot file must be a regular file" };
      }
      return { kind: "error", reason: errorText(error, "snapshot file could not be opened") };
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) {
        return { kind: "error", reason: "snapshot file must be a regular file" };
      }
      return { kind: "ok", text: readFileSync(fd, "utf8"), mtimeMs: st.mtimeMs };
    } catch (error) {
      return { kind: "error", reason: errorText(error, "snapshot file could not be read") };
    } finally {
      try {
        closeSync(fd);
      } catch {}
    }
  };
  const readSnapshotCandidate = (file: string, rejectSymlinkDir = false): ReadSnapshotResult => {
    const opened = readRegularSnapshotFile(file, rejectSymlinkDir);
    if (opened.kind !== "ok") return opened;
    const { text, mtimeMs } = opened;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { kind: "error", reason: "invalid snapshot JSON" };
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { kind: "error", reason: "invalid snapshot payload" };
    }
    const parsed = raw as Record<string, unknown>;
    const seq = parsed.seq;
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) {
      return { kind: "error", reason: "invalid snapshot seq" };
    }
    if (typeof parsed.active !== "boolean") {
      return { kind: "error", reason: "invalid snapshot active flag" };
    }
    if (!parsed.active) {
      return { kind: "candidate", candidate: { kind: "inactive", seq, mtimeMs } };
    }
    const source = parsed.source === "screen" || parsed.source === "tree" ? parsed.source : null;
    if (!source) {
      return { kind: "error", reason: "invalid snapshot source" };
    }
    if (parsed.app !== undefined && typeof parsed.app !== "string") {
      return { kind: "error", reason: "invalid snapshot app" };
    }
    const sizeRaw = typeof parsed.size === "object" && parsed.size !== null && !Array.isArray(parsed.size)
      ? parsed.size as Record<string, unknown>
      : null;
    if (
      !sizeRaw
      || typeof sizeRaw.width !== "number"
      || !Number.isFinite(sizeRaw.width)
      || sizeRaw.width < 0
      || typeof sizeRaw.height !== "number"
      || !Number.isFinite(sizeRaw.height)
      || sizeRaw.height < 0
    ) {
      return { kind: "error", reason: "invalid snapshot size" };
    }
    if (!Array.isArray(parsed.elements)) {
      return { kind: "error", reason: "invalid snapshot elements" };
    }
    const els = parsed.elements.filter(isStoredElement);
    if (els.length !== parsed.elements.length) {
      return { kind: "error", reason: "invalid snapshot elements" };
    }
    if (source === "screen" && parsed.projection !== undefined) {
      return { kind: "candidate", candidate: { kind: "inactive", seq, mtimeMs } };
    }
    const parsedProjection = parseReadProjection(parsed.projection);
    if (!parsedProjection.ok) {
      return { kind: "candidate", candidate: { kind: "inactive", seq, mtimeMs } };
    }
    if (Date.now() - mtimeMs > SNAPSHOT_FALLBACK_TTL_MS) {
      return { kind: "candidate", candidate: { kind: "inactive", seq, mtimeMs } };
    }
    return {
      kind: "candidate",
      candidate: {
        kind: "active",
        seq,
        mtimeMs,
        source,
        ...(typeof parsed.app === "string" && parsed.app ? { app: parsed.app } : {}),
        ...(parsedProjection.value ? { projection: parsedProjection.value } : {}),
        size: { width: sizeRaw.width, height: sizeRaw.height },
        els,
      },
    };
  };
  const restoreSessionSnapshot = (restoreActive: boolean): SnapshotStorageResult => {
    restoredUnverifiedSeq = null;
    const candidates = snapshotCandidatePaths();
    if (candidates.length === 0) return { ok: true };
    const fallback = snapshotFallbackPath();
    let best: StoredSnapshotCandidate | null = null;
    for (const file of candidates) {
      const isFallback = fallback !== null && file === fallback;
      const read = readSnapshotCandidate(file, isFallback);
      if (read.kind === "error") {
        mobile.interactEngine.invalidate();
        console.warn(`[interact] failed to read session snapshot: ${read.reason}`);
        return { ok: false, error: read.reason };
      }
      if (read.kind === "candidate" && (!best || isNewerSnapshotCandidate(read.candidate, best))) {
        best = read.candidate;
      }
    }
    if (!best) return { ok: true };
    if (restoreActive && best.kind === "active" && mobile.deviceMutationSeq === 0 && mobile.interactEngine.snapshotSeq < best.seq) {
      mobile.interactEngine.seedSnapshotSeq(best.seq - 1);
      const adopted = mobile.interactEngine.adoptRead({
        text: "",
        source: best.source,
        ...(best.app ? { app: best.app } : {}),
        ...(best.projection ? { projection: best.projection } : {}),
        size: best.size,
        els: best.els,
      }, { settled: false });
      restoredUnverifiedSeq = adopted.seq;
      return { ok: true };
    }
    const floorReached = !restoreActive || best.kind === "inactive"
      ? mobile.interactEngine.snapshotSeq <= best.seq
      : mobile.interactEngine.snapshotSeq < best.seq;
    if (best.seq > 0 && floorReached) {
      mobile.interactEngine.seedSnapshotSeq(best.seq);
      mobile.interactEngine.invalidate();
    }
    return { ok: true };
  };
  const isSnapshotContinuous = (
    restored: InteractScreen<DeviceElement>,
    live: InteractScreenInput<DeviceElement>,
  ): boolean => {
    let projected: unknown;
    try {
      projected = egress.scrubDeep({
        source: live.source,
        ...(live.app ? { app: live.app } : {}),
        size: live.size,
        elements: live.els,
      });
    } catch {
      return false;
    }
    if (typeof projected !== "object" || projected === null || Array.isArray(projected)) return false;
    const p = projected as Record<string, unknown>;
    if (p.source !== restored.source) return false;
    if (live.projection !== undefined && !sameReadProjection(restored.projection, live.projection)) return false;
    const liveApp = typeof p.app === "string" ? p.app.trim() : "";
    const restoredApp = typeof restored.app === "string" ? restored.app.trim() : "";
    if (liveApp !== restoredApp) return false;
    if (!liveApp) return false;
    const liveSize = p.size as { width?: unknown; height?: unknown } | undefined;
    if (
      !liveSize
      || typeof liveSize.width !== "number"
      || typeof liveSize.height !== "number"
      || !Number.isFinite(liveSize.width)
      || !Number.isFinite(liveSize.height)
      || liveSize.width !== restored.size.width
      || liveSize.height !== restored.size.height
    ) {
      return false;
    }
    if (!Array.isArray(p.elements) || p.elements.length !== restored.els.length) return false;
    for (let i = 0; i < restored.els.length; i++) {
      const rawA = restored.els[i];
      const rawB = p.elements[i];
      if (!isStoredElement(rawA) || !isStoredElement(rawB)) return false;
      const a = rawA;
      const b = rawB;
      if (
        a.index !== b.index
        || a.label !== b.label
        || a.desc !== b.desc
        || a.ident !== b.ident
        || a.cls !== b.cls
        || (a.value ?? "") !== (b.value ?? "")
        || (a.on ?? null) !== (b.on ?? null)
        || a.checked !== b.checked
        || Boolean(a.selected) !== Boolean(b.selected)
        || Boolean(a.disabled) !== Boolean(b.disabled)
        || !sameSliderRange(a.range, b.range)
      ) {
        return false;
      }
      if (typeof b.ref === "string" && typeof a.ref === "string" && a.ref !== b.ref) return false;
      for (let k = 0; k < 4; k++) {
        const av = a.frame[k]!;
        const bv = b.frame[k]!;
        if (!Number.isFinite(av) || !Number.isFinite(bv) || Math.abs(av - bv) > 1) return false;
      }
    }
    return true;
  };
  const verifyRestoredSnapshotForRef = async (
    rawRef: string,
    explicitSeq: number | undefined,
    signal?: AbortSignal,
  ): Promise<{ ok: true } | { ok: false; staleRef: StaleRefError<DeviceElement> }> => {
    if (restoredUnverifiedSeq === null) return { ok: true };
    const restored = mobile.interactEngine.currentRead;
    if (mobile.deviceMutationSeq !== 0 || !restored || restored.seq !== restoredUnverifiedSeq) {
      restoredUnverifiedSeq = null;
      return { ok: true };
    }
    const parsed = parseSnapshotRef(rawRef, explicitSeq);
    if (!parsed.ok) return { ok: true };

    const readSig = signal ?? AbortSignal.timeout(30_000);
    const readFreshOnStale = async (): Promise<InteractScreen<DeviceElement> | null> => {
      mobile.interactEngine.invalidate();
      try {
        return (await mobile.interactEngine.read({ fresh: true, raw: false, observational: true, signal: readSig })).screen;
      } catch (error) {
        if (signal?.aborted) throw error;
        return null;
      }
    };

    const matchedEntry = mobile.interactEngine.resolveSnapshotRef(parsed.ref, parsed.expectedSeq ?? undefined);
    if ((parsed.expectedSeq !== null && parsed.expectedSeq !== restored.seq) || !matchedEntry) {
      restoredUnverifiedSeq = null;
      const fresh = await readFreshOnStale();
      const currentSeq = fresh ? fresh.seq : mobile.interactEngine.snapshotSeq;
      const reason = parsed.expectedSeq !== null && parsed.expectedSeq !== restored.seq
        ? `snapshot ref "${parsed.ref}" expected snapshot seq ${parsed.expectedSeq}, but restored snapshot seq was ${restored.seq} (fresh snapshot seq is ${currentSeq})`
        : `snapshot ref "${parsed.ref}" was not found on snapshot seq ${restored.seq} (fresh snapshot seq is ${currentSeq})`;
      return {
        ok: false,
        staleRef: new StaleRefError<DeviceElement>({
          ref: parsed.ref,
          expectedSeq: parsed.expectedSeq,
          currentSeq,
          screen: fresh,
          reason,
        }),
      };
    }

    const transport = mobile.activeTransport;
    if (!transport) {
      restoredUnverifiedSeq = null;
      const fresh = await readFreshOnStale();
      const currentSeq = fresh ? fresh.seq : mobile.interactEngine.snapshotSeq;
      return {
        ok: false,
        staleRef: new StaleRefError<DeviceElement>({
          ref: parsed.ref,
          expectedSeq: parsed.expectedSeq,
          currentSeq,
          screen: fresh,
          reason: `snapshot ref "${parsed.ref}" could not verify cross-turn phone continuity (current snapshot seq is ${currentSeq})`,
        }),
      };
    }

    const seqBefore = mobile.interactEngine.mutationSeq;
    const projection = restored.source === "tree" ? normalizeReadProjection(restored.projection) : undefined;
    let live: InteractScreenInput<DeviceElement>;
    try {
      live = await transport.readScreen({ fresh: true, raw: false, observational: true, ...(projection ? { projection } : {}) }, readSig);
    } catch (error) {
      mobile.interactEngine.invalidate();
      restoredUnverifiedSeq = null;
      if (signal?.aborted) throw error;
      throw new Error(egressText(error instanceof Error ? error.message : String(error)) || "the screen could not be read");
    }
    if (signal?.aborted) {
      mobile.interactEngine.invalidate();
      restoredUnverifiedSeq = null;
      throw signal.reason instanceof Error ? signal.reason : new Error("aborted");
    }

    restoredUnverifiedSeq = null;
    if (mobile.interactEngine.mutationSeq !== seqBefore) {
      const fresh = await readFreshOnStale();
      const currentSeq = fresh ? fresh.seq : mobile.interactEngine.snapshotSeq;
      return {
        ok: false,
        staleRef: new StaleRefError<DeviceElement>({
          ref: parsed.ref,
          expectedSeq: parsed.expectedSeq,
          currentSeq,
          screen: fresh,
          reason: `snapshot ref "${parsed.ref}" was superseded during cross-turn continuity verification (current snapshot seq is ${currentSeq})`,
        }),
      };
    }

    if (isSnapshotContinuous(restored, live)) {
      if (!restored.text && live.text) {
        mobile.interactEngine.hydrateReadText(restored.seq, live.text);
      }
      return { ok: true };
    }

    const fresh = mobile.interactEngine.adoptRead(live, { settled: Boolean(live.settled) });
    return {
      ok: false,
      staleRef: new StaleRefError<DeviceElement>({
        ref: parsed.ref,
        expectedSeq: parsed.expectedSeq,
        currentSeq: fresh.seq,
        screen: fresh,
        reason: `snapshot ref "${parsed.ref}" is stale because the phone screen changed between turns (current snapshot seq is ${fresh.seq})`,
      }),
    };
  };
  const extractCodeRefArg = (args: Record<string, unknown>): { ref: string; seq?: number } | null => {
    const sel = args.selector;
    if (typeof sel === "object" && sel !== null && !Array.isArray(sel)) {
      const s = sel as Record<string, unknown>;
      if (typeof s.ref === "string") {
        if (s.seq !== undefined && typeof s.seq !== "number") return null;
        return s.seq !== undefined ? { ref: s.ref, seq: s.seq } : { ref: s.ref };
      }
    }
    if (typeof args.ref === "string") {
      if (args.seq !== undefined && typeof args.seq !== "number") return null;
      return args.seq !== undefined ? { ref: args.ref, seq: args.seq } : { ref: args.ref };
    }
    return null;
  };
  const assertRegularDirectory = (dir: string, mustExist: boolean): void => {
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(dir);
    } catch (error) {
      if (!mustExist && errnoCode(error) === "ENOENT") return;
      throw error;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) {
      throw new Error("snapshot fallback directory must be a regular directory");
    }
  };
  const parseFallbackLockPayload = (raw: string): { pid: number | null; state: "claiming" | "active" } => {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return { pid: null, state: "claiming" };
      }
      const pid = "pid" in parsed ? parsed.pid : undefined;
      const validPid = typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : null;
      const stateField = "state" in parsed ? parsed.state : undefined;
      const rawState = typeof stateField === "string" ? stateField.trim() : "";
      const state = rawState === "active" ? "active" : "claiming";
      return { pid: validPid, state };
    } catch {
      return { pid: null, state: "claiming" };
    }
  };
  const makeFallbackClaimName = (): string =>
    `${String(Date.now()).padStart(16, "0")}-${process.pid}-${randomBytes(8).toString("hex")}.claim`;
  const parseFallbackClaimNamePid = (name: string): number | null => {
    const match = SAFE_FALLBACK_CLAIM_FILE.exec(name);
    if (!match) return null;
    const pid = Number(match[1]);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  };
  const parseFallbackInitTmpPid = (name: string): number | null => {
    const match = SAFE_FALLBACK_CLAIM_INIT_TMP.exec(name);
    if (!match) return null;
    const pid = Number(match[1]);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  };
  const fallbackLockDirFor = (file: string): string => {
    const base = basename(file);
    if (!SAFE_FALLBACK_SNAPSHOT_JSON.test(base)) {
      throw new Error("snapshot fallback file name is invalid");
    }
    return join(dirname(file), `${base.slice(0, -".json".length)}.locks`);
  };
  const ensureFallbackLockDir = (fallbackDir: string, lockDir: string): void => {
    assertRegularDirectory(fallbackDir, true);
    assertRegularDirectory(lockDir, false);
    try {
      mkdirSync(lockDir, { mode: 0o700 });
    } catch (error) {
      if (errnoCode(error) !== "EEXIST") throw error;
    }
    assertRegularDirectory(lockDir, true);
  };
  const fallbackClaimStillOwned = (claim: FallbackLockClaim): boolean => {
    try {
      assertRegularDirectory(dirname(claim.lockDir), true);
      assertRegularDirectory(claim.lockDir, true);
      const fdStat = fstatSync(claim.fd);
      if (fdStat.nlink !== 1) return false;
      const pathStat = lstatSync(claim.path);
      return (
        pathStat.isFile()
        && !pathStat.isSymbolicLink()
        && pathStat.dev === claim.dev
        && pathStat.ino === claim.ino
      );
    } catch {
      return false;
    }
  };
  const createFallbackLockClaim = (fallbackDir: string, lockDir: string): FallbackLockClaim => {
    const payload = `${JSON.stringify({ pid: process.pid, state: "claiming" })}\n`;
    const stateIndex = payload.indexOf("claiming");
    if (stateIndex < 0 || payload.slice(stateIndex, stateIndex + 8) !== "claiming") {
      throw new Error("failed to locate claiming state slot in snapshot fallback lock payload");
    }
    const stateOffset = Buffer.byteLength(payload.slice(0, stateIndex), "utf8");
    const payloadBuf = Buffer.from(payload, "utf8");

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        ensureFallbackLockDir(fallbackDir, lockDir);
      } catch (error) {
        if (errnoCode(error) === "ENOENT" && attempt < 4) continue;
        throw error;
      }
      const name = makeFallbackClaimName();
      const claimPath = join(lockDir, name);
      const initTmpPath = join(lockDir, `.${name}.init.tmp`);
      let fd: number | null = null;
      let createdTmp = false;
      let published = false;
      try {
        fd = openSync(
          initTmpPath,
          constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW,
          0o600,
        );
        createdTmp = true;
        fchmodSync(fd, 0o600);
        let written = 0;
        while (written < payloadBuf.length) {
          const bytes = writeSync(fd, payloadBuf, written, payloadBuf.length - written, written);
          if (bytes <= 0) throw new Error("short write while creating snapshot fallback lock claim");
          written += bytes;
        }
        const st = fstatSync(fd);
        linkSync(initTmpPath, claimPath);
        published = true;
        return { name, path: claimPath, lockDir, fd, dev: st.dev, ino: st.ino, stateOffset };
      } catch (error) {
        if (fd !== null && !published) {
          try {
            closeSync(fd);
          } catch {}
        }
        const code = errnoCode(error);
        if ((code === "EEXIST" || code === "ENOENT") && attempt < 4) continue;
        throw error;
      } finally {
        if (createdTmp) {
          try {
            unlinkSync(initTmpPath);
          } catch {}
        }
      }
    }
    throw new Error("failed to create a unique snapshot fallback lock claim");
  };
  const promoteFallbackClaim = (claim: FallbackLockClaim): boolean => {
    if (!fallbackClaimStillOwned(claim)) return false;
    const activeSlot = Buffer.from("active  ", "ascii");
    let written = 0;
    while (written < activeSlot.length) {
      const bytes = writeSync(
        claim.fd,
        activeSlot,
        written,
        activeSlot.length - written,
        claim.stateOffset + written,
      );
      if (bytes <= 0) {
        throw new Error("short write while promoting snapshot fallback lock claim");
      }
      written += bytes;
    }
    return fallbackClaimStillOwned(claim);
  };
  const releaseFallbackClaim = (claim: FallbackLockClaim): void => {
    try {
      if (fallbackClaimStillOwned(claim)) {
        try {
          unlinkSync(claim.path);
        } catch (error) {
          if (errnoCode(error) !== "ENOENT") throw error;
        }
      }
    } catch {
    } finally {
      try {
        closeSync(claim.fd);
      } catch {}
    }
    try {
      assertRegularDirectory(dirname(claim.lockDir), true);
      assertRegularDirectory(claim.lockDir, true);
      rmdirSync(claim.lockDir);
    } catch {}
  };
  const readRegularFallbackLockFile = (
    path: string,
  ): { kind: "ok"; raw: string; mtimeMs: number } | { kind: "missing" } | { kind: "non_regular" } | { kind: "error" } => {
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(path);
    } catch (error) {
      if (errnoCode(error) === "ENOENT") return { kind: "missing" };
      return { kind: "error" };
    }
    if (st.isSymbolicLink() || !st.isFile()) return { kind: "non_regular" };
    let fd: number;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    } catch (error) {
      const code = errnoCode(error);
      if (code === "ENOENT") return { kind: "missing" };
      if (code === "ELOOP") return { kind: "non_regular" };
      return { kind: "error" };
    }
    try {
      const fstat = fstatSync(fd);
      if (!fstat.isFile()) return { kind: "non_regular" };
      return { kind: "ok", raw: readFileSync(fd, "utf8"), mtimeMs: fstat.mtimeMs };
    } catch {
      return { kind: "error" };
    } finally {
      try {
        closeSync(fd);
      } catch {}
    }
  };
  const scanOtherFallbackClaims = (lockDir: string, myName: string | null): LiveFallbackClaim[] => {
    assertRegularDirectory(dirname(lockDir), true);
    assertRegularDirectory(lockDir, true);
    const entries = readdirSync(lockDir);
    const liveOthers: LiveFallbackClaim[] = [];
    for (const otherName of entries) {
      if (myName !== null && otherName === myName) continue;
      if (SAFE_FALLBACK_CLAIM_INIT_TMP.test(otherName)) {
        const otherPath = join(lockDir, otherName);
        const entry = readRegularFallbackLockFile(otherPath);
        if (entry.kind !== "ok") continue;
        if (Date.now() - entry.mtimeMs <= SNAPSHOT_LOCK_STALE_MS) continue;
        const namePid = parseFallbackInitTmpPid(otherName);
        const parsed = parseFallbackLockPayload(entry.raw);
        const bodyAlive = parsed.pid !== null && !isPidDead(parsed.pid);
        const nameAlive = namePid !== null && !isPidDead(namePid);
        if (!bodyAlive && !nameAlive) {
          try {
            unlinkSync(otherPath);
          } catch {}
        }
        continue;
      }
      if (!SAFE_FALLBACK_CLAIM_FILE.test(otherName)) continue;
      const otherPath = join(lockDir, otherName);
      const entry = readRegularFallbackLockFile(otherPath);
      if (entry.kind === "missing") continue;
      const namePid = parseFallbackClaimNamePid(otherName);
      if (entry.kind === "non_regular" || entry.kind === "error") {
        liveOthers.push({ name: otherName, pid: namePid, state: "active" });
        continue;
      }
      const parsed = parseFallbackLockPayload(entry.raw);
      const bodyAlive = parsed.pid !== null && !isPidDead(parsed.pid);
      const nameAlive = namePid !== null && !isPidDead(namePid);
      if (bodyAlive || nameAlive) {
        liveOthers.push({
          name: otherName,
          pid: bodyAlive ? parsed.pid : namePid,
          state: parsed.state,
        });
        continue;
      }
      const knownDead = parsed.pid !== null || namePid !== null;
      if (knownDead || Date.now() - entry.mtimeMs > SNAPSHOT_LOCK_STALE_MS) {
        try {
          unlinkSync(otherPath);
        } catch (error) {
          if (errnoCode(error) !== "ENOENT") {
            liveOthers.push({ name: otherName, pid: parsed.pid ?? namePid, state: "active" });
          }
        }
        continue;
      }
      liveOthers.push({ name: otherName, pid: null, state: parsed.state });
    }
    return liveOthers;
  };
  const tryAcquireFallbackLockNonBlocking = (fallbackDir: string, file: string): FallbackLockClaim | null => {
    const lockDir = fallbackLockDirFor(file);
    const claim = createFallbackLockClaim(fallbackDir, lockDir);
    let keepClaim = false;
    try {
      const liveOthers = scanOtherFallbackClaims(lockDir, claim.name);
      if (liveOthers.length > 0) return null;
      if (!promoteFallbackClaim(claim)) return null;
      keepClaim = true;
      return claim;
    } finally {
      if (!keepClaim) releaseFallbackClaim(claim);
    }
  };
  const acquireFallbackLock = (fallbackDir: string, file: string): FallbackLockClaim => {
    const lockDir = fallbackLockDirFor(file);
    const deadline = Date.now() + SNAPSHOT_LOCK_WAIT_MS;
    for (;;) {
      const claim = createFallbackLockClaim(fallbackDir, lockDir);
      let keepClaim = false;
      try {
        for (;;) {
          const liveOthers = scanOtherFallbackClaims(lockDir, claim.name);
          if (liveOthers.length === 0) {
            if (promoteFallbackClaim(claim)) {
              keepClaim = true;
              return claim;
            }
            break;
          }
          const mustYield = liveOthers.some(
            (other) => other.state === "active" || other.name < claim.name,
          );
          if (mustYield) break;
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            throw new Error("timed out acquiring snapshot fallback lock");
          }
          sleepSync(Math.min(SNAPSHOT_LOCK_RETRY_MS, remaining));
        }
      } finally {
        if (!keepClaim) releaseFallbackClaim(claim);
      }
      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error("timed out acquiring snapshot fallback lock");
        }
        sleepSync(Math.min(SNAPSHOT_LOCK_RETRY_MS, remaining));
        try {
          if (scanOtherFallbackClaims(lockDir, null).length === 0) break;
        } catch (error) {
          if (errnoCode(error) === "ENOENT") break;
          throw error;
        }
      }
    }
  };
  const writeSnapshotAtomicallyUnlocked = (
    file: string,
    serialized: string,
    rejectSymlinkDir: boolean,
    claim?: FallbackLockClaim,
  ): void => {
    const dir = dirname(file);
    if (rejectSymlinkDir) assertRegularDirectory(dir, false);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (rejectSymlinkDir) assertRegularDirectory(dir, true);
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      writeFileSync(tmp, serialized, { mode: 0o600, flag: "wx" });
      if (claim && !fallbackClaimStillOwned(claim)) {
        throw new Error("lost ownership of snapshot fallback lock claim before rename");
      }
      renameSync(tmp, file);
    } catch (error) {
      try {
        unlinkSync(tmp);
      } catch {}
      throw error;
    }
  };
  const writeSnapshotAtomically = (file: string, serialized: string, rejectSymlinkDir = false): void => {
    if (!rejectSymlinkDir) {
      writeSnapshotAtomicallyUnlocked(file, serialized, false);
      return;
    }
    const dir = dirname(file);
    assertRegularDirectory(dir, false);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    assertRegularDirectory(dir, true);
    const claim = acquireFallbackLock(dir, file);
    try {
      writeSnapshotAtomicallyUnlocked(file, serialized, true, claim);
    } finally {
      releaseFallbackClaim(claim);
    }
  };
  const pruneStaleFallbackSnapshots = (fallbackDir: string, keepFile: string): void => {
    try {
      const dirStat = lstatSync(fallbackDir);
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return;
      const keepLockDir = fallbackLockDirFor(keepFile);
      for (const name of readdirSync(fallbackDir)) {
        const isJson = SAFE_FALLBACK_SNAPSHOT_JSON.test(name);
        const isTmp = !isJson && SAFE_FALLBACK_SNAPSHOT_TMP.test(name);
        const isLockDir = !isJson && !isTmp && SAFE_FALLBACK_SNAPSHOT_LOCKS_DIR.test(name);
        if (!isJson && !isTmp && !isLockDir) continue;
        const fullPath = join(fallbackDir, name);
        if (fullPath === keepFile || fullPath === keepLockDir) continue;
        try {
          const st = lstatSync(fullPath);
          if (st.isSymbolicLink()) continue;
          if (isLockDir) {
            if (!st.isDirectory()) continue;
            const liveOthers = scanOtherFallbackClaims(fullPath, null);
            if (liveOthers.length === 0) {
              try {
                assertRegularDirectory(fallbackDir, true);
                assertRegularDirectory(fullPath, true);
                rmdirSync(fullPath);
              } catch {}
            }
            continue;
          }
          if (!st.isFile()) continue;
          const now = Date.now();
          if (isTmp) {
            if (now - st.mtimeMs > SNAPSHOT_FALLBACK_TTL_MS) unlinkSync(fullPath);
            continue;
          }
          if (now - st.mtimeMs <= SNAPSHOT_FALLBACK_TTL_MS) continue;
          const claim = tryAcquireFallbackLockNonBlocking(fallbackDir, fullPath);
          if (!claim) continue;
          try {
            const opened = readRegularSnapshotFile(fullPath, true);
            if (opened.kind !== "ok") continue;
            if (Date.now() - opened.mtimeMs <= SNAPSHOT_FALLBACK_TTL_MS) continue;
            const raw: unknown = JSON.parse(opened.text);
            if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
            const parsed = raw as Record<string, unknown>;
            const seq = parsed.seq;
            if (parsed.active === true && typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 1) {
              writeSnapshotAtomicallyUnlocked(fullPath, `${JSON.stringify({ seq, active: false })}\n`, true, claim);
            }
          } finally {
            releaseFallbackClaim(claim);
          }
        } catch {}
      }
    } catch {}
  };
  const persistSessionSnapshot = (allowActive: boolean): SnapshotStorageResult => {
    const candidates = snapshotCandidatePaths();
    if (candidates.length === 0) return { ok: true };
    const snap = allowActive ? mobile.interactEngine.disclosedRead : null;
    const seq = Math.max(snap?.seq ?? 0, mobile.interactEngine.snapshotSeq);
    if (seq < 1) return { ok: true };
    let payload: Record<string, unknown> = { seq, active: false };
    if (snap && snap.seq === seq) {
      const projection = snap.source === "tree" ? normalizeReadProjection(snap.projection) : undefined;
      const candidate = {
        seq: snap.seq,
        active: true,
        source: snap.source,
        ...(snap.app ? { app: snap.app } : {}),
        ...(projection ? { projection } : {}),
        size: snap.size,
        elements: snap.els,
      };
      try {
        payload = egress.scrubDeep(candidate) as Record<string, unknown>;
      } catch {
        payload = { seq, active: false };
      }
    }
    const fallback = snapshotFallbackPath();
    const serialized = `${JSON.stringify(payload)}\n`;
    let lastError: unknown = null;
    let persisted = false;
    let usedFallback = false;
    for (const file of candidates) {
      const isFallback = fallback !== null && file === fallback;
      try {
        writeSnapshotAtomically(file, serialized, isFallback);
        persisted = true;
        usedFallback = isFallback;
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (usedFallback && fallback) pruneStaleFallbackSnapshots(dirname(fallback), fallback);
    if (persisted) return { ok: true };
    mobile.interactEngine.invalidate();
    restoredUnverifiedSeq = null;
    const error = errorText(lastError, "write error");
    console.warn(`[interact] failed to persist session snapshot: ${error}`);
    return { ok: false, error };
  };
  const failPromptSnapshot = (message: string, abort?: () => void): never => {
    promptFloorPrepared = false;
    restoredUnverifiedSeq = null;
    mobile.interactEngine.invalidate();
    extractState.outputMode = "unofficial";
    extractState.answer = undefined;
    if (config.completion_awakeable_id) {
      notePendingFailure(config.completion_awakeable_id, { message, failureClass: "action_failed" });
    }
    try {
      (abort ?? mobile.abortRun)?.();
    } catch {}
    throw new Error(message);
  };
  const preparePromptSnapshotFloor = (abort?: () => void): void => {
    if (promptFloorPrepared) return;
    inPromptTurn = true;
    const restored = restoreSessionSnapshot(false);
    if (!restored.ok) {
      failPromptSnapshot(
        codedFailure("action_failed", `session snapshot could not be restored (${restored.error}); refusing to reset snapshot generation`),
        abort,
      );
    }
    const persisted = persistSessionSnapshot(false);
    if (!persisted.ok) {
      failPromptSnapshot(
        codedFailure("action_failed", `session snapshot could not be persisted (${persisted.error}); refusing to expose unpersisted snapshot refs`),
        abort,
      );
    }
    promptFloorPrepared = true;
  };
  const preparePromptSnapshotFloorPublic = (): void => {
    preparePromptSnapshotFloor();
  };
  mobile.preparePromptSnapshotFloor = preparePromptSnapshotFloorPublic;
  const flushPromptSnapshotFloor = (): SnapshotStorageResult => {
    if (!inPromptTurn) return { ok: true };
    const persisted = persistSessionSnapshot(false);
    if (!persisted.ok) {
      promptFloorPrepared = false;
    }
    return persisted;
  };
  mobile.flushPromptSnapshotFloor = flushPromptSnapshotFloor;
  pi.on("before_agent_start", (_event, ctx) => {
    preparePromptSnapshotFloor(() => ctx?.abort?.());
    return undefined;
  });
  pi.on("turn_end", (_event, ctx) => {
    if (!inPromptTurn) return undefined;
    const persisted = persistSessionSnapshot(false);
    if (!persisted.ok) {
      failPromptSnapshot(
        codedFailure("action_failed", `session snapshot could not be persisted (${persisted.error}); refusing to expose unpersisted snapshot refs`),
        () => ctx?.abort?.(),
      );
    }
    return undefined;
  });
  pi.on("agent_end", (_event, ctx) => {
    promptFloorPrepared = false;
    if (!inPromptTurn) return;
    const persisted = persistSessionSnapshot(false);
    if (!persisted.ok) {
      failPromptSnapshot(
        codedFailure("action_failed", `session snapshot could not be persisted (${persisted.error}); refusing to expose unpersisted snapshot refs`),
        () => ctx?.abort?.(),
      );
    }
  });
  pi.on("session_shutdown", () => {
    promptFloorPrepared = false;
    if (inPromptTurn) persistSessionSnapshot(false);
  });

  async function runInteract(code: string, session: AgentSession, signal?: AbortSignal, phases: Record<string, number> = {}): Promise<RunnerTimeMs> {
    inPromptTurn = false;
    promptFloorPrepared = false;
    const startedAt = Date.now();
    const finish = async (ran: InteractCodeResult, runtimeMs: RunnerTimeMs = null): Promise<RunnerTimeMs> => {
      const result: InteractCodeResult = ran.ok && mobile.streamStop ? { ok: false, kind: "stopped", message: mobile.streamStop.message } : ran;
      console.info(`[interact] ${JSON.stringify({ session_id: config.session_id, ok: result.ok, ms: Date.now() - startedAt,
        ...(result.ok ? {} : { kind: result.kind, error: egress.project(result.message).slice(0, 300) }) })}`);
      if (result.ok) {
        extractState.outputMode = "official";
        extractState.answer = { type: "code", output: result.value, durationMs: Date.now() - startedAt };
      } else {
        extractState.outputMode = "unofficial";
      }
      const endingAt = Date.now();
      try {
        await settleMechanical(result.ok ? "completed" : "failed", result.ok ? "ran the script"
          : mobile.streamStop ? codedFailure(mobile.streamStop.code, mobile.streamStop.message)
          : result.kind === "refused" ? result.message : `${result.kind}: ${result.message}`, { runtime_ms: runtimeMs },
          result.ok ? undefined : mobile.streamStop?.code);
      } finally {
        phases.script_ms = endingAt - startedAt;
        phases.ending_ms = Date.now() - endingAt;
      }
      return runtimeMs;
    };
    const runs = mobile.interactDeviceRuns;
    if (!runs) return finish({ ok: false, kind: "sandbox", message: "this phone has no device tools to run a script with" });
    const restored = restoreSessionSnapshot(true);
    if (!restored.ok) {
      return finish({
        ok: false,
        kind: "sandbox",
        message: `session snapshot could not be restored (${restored.error}); refusing to reset snapshot generation`,
      });
    }
    const callId = `interact-${randomBytes(8).toString("hex")}`;
    // Pi attributes nested calls to the latest assistant message; a run with no model turn has none.
    const standIn: AssistantMessage = {
      role: "assistant",
      content: [{ type: "toolCall", id: callId, name: "codemode", arguments: { chars: code.length } }],
      api: "lusor-interact", provider: "lusor", model: "interact",
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: "toolUse",
      timestamp: startedAt,
    };
    session.agent.state.messages = [...session.agent.state.messages, standIn];
    if (!runs.begin(callId)) return finish({ ok: false, kind: "sandbox", message: DEVICE_SCRIPT_STOPPING });
    const ctx = session.extensionRunner.createToolContext(callId, signal);
    let result: InteractCodeRun | undefined;
    const staleRecovery: { current: { seq: number; message: string } | null } = { current: null };
    let persistedWritten = false;
    let persisted: SnapshotStorageResult = { ok: true };
    let scrubbedValue: unknown;
    let scrubFailed = false;
    try {
      try {
        result = await runInteractCode(code, async (name, args, sig) => {
          staleRecovery.current = null;
          runs.clearStaleRecovery?.(callId);
          if (name === "phone_open" && args.intent !== undefined) {
            try {
              await openIntentTyped(args.intent as OpenIntentRequest, sig);
            } finally {
              mobile.interactEngine.concealRefs();
              runs.invalidateRead?.(callId);
            }
            return null;
          }
          if (name === "phone_clipboard_get") return { text: await clipboardText(sig) };
          if (name === "phone_clipboard_set") {
            await setClipboardText(args.text, sig);
            return { ok: true };
          }
          if (name === "phone_notifications_list") {
            const list = await listNotifications({ app: args.app, replyableOnly: args.replyableOnly }, sig);
            return { notifications: list.notifications, ...(list.truncated ? { truncated: true } : {}) };
          }
          if (name === "phone_files_push" || name === "phone_files_pull") return phoneFiles(name, args, sig);
          if (name === "phone_open") {
            if (!mobile.pictureReader && !mobile.opensOnTree) throw new Error(`phone.open: ${mobile.NO_SCREEN_READER}`);
            const address: PageAddress = typeof args.web === "string"
              ? { web: args.web, app: String(args.app) }
              : { app: String(args.app), path: args.path as string[] };
            const untimed = <T>(_key: string, work: () => Promise<T>) => work();
            try {
              const appId = resolveAppId(address.app, config.platform);
              const io = addressIo(mobile.pictureReader, untimed, sig, onJudgeUsage, appId, [], { noSettle: true });
              await openAddress(address, { ...io, reached: walkMap(appMap, appId, io.platform, (t) => egress.project(t)).reached }, [], sig, undefined,
                { freshLaunch: args.freshLaunch === true, fastTop: true });
            } catch (error) {
              const text = egressText(error instanceof Error ? error.message : String(error)) ?? "the address was not reached";
              throw new Error(toolRefusal(error, text) ?? `phone.open: ${text}`);
            } finally {
              mobile.interactEngine.concealRefs();
              runs.invalidateRead?.(callId);
            }
            return null;
          }
          if (name === "phone_screenshot") {
            if (readMode === "tree" || mobile.picturesDisabled()) {
              throw new Error(`screenshot: ${TREE_READS_NO_PICTURE}`);
            }
            if (screenshotsBlocked()) {
              throw new Error(screenshotExposureError);
            }
          }
          if (name !== "phone_snapshot" && name !== "phone_screenshot") {
            const refArg = extractCodeRefArg(args);
            if (refArg) {
              const continuity = await verifyRestoredSnapshotForRef(refArg.ref, refArg.seq, sig);
              if (!continuity.ok) {
                const fresh = continuity.staleRef.screen ?? mobile.interactEngine.disclosedRead ?? null;
                const base = continuity.staleRef.message.replace(/^StaleRefError:\s*/u, "");
                const scrubbedScreen = fresh?.text ? egressText(fresh.text) : null;
                const withScreen = scrubbedScreen ? `${base}\n\nFresh screen:\n${scrubbedScreen}` : base;
                const errMessage = `StaleRefError: ${egressText(withScreen) ?? base}`;
                if (fresh !== null && scrubbedScreen !== null && mobile.interactEngine.disclosedRead?.seq === fresh.seq) {
                  staleRecovery.current = { seq: fresh.seq, message: errMessage };
                }
                throw new Error(errMessage);
              }
            } else if (name.startsWith("phone_")) {
              invalidateUnverifiedRestoredSnapshot();
            }
          }
          const toolArgs = name === "phone_snapshot"
            ? {
                ...(args.options !== undefined ? { options: args.options } : {}),
                ...(args.full !== undefined ? { full: args.full } : {}),
              }
            : args;
          let r: Awaited<ReturnType<typeof ctx.executeTool>>;
          try {
            r = await ctx.executeTool(name, toolArgs, { signal: sig });
          } catch (error) {
            const errMessage = egressText(error instanceof Error ? error.message : String(error)) || `${name} failed`;
            const runRecovery = runs.consumeStaleRecovery?.(callId) ?? null;
            if (
              runRecovery !== null
              && mobile.interactEngine.disclosedRead?.seq === runRecovery.seq
              && errMessage === (egressText(runRecovery.message) || `${name} failed`)
            ) {
              staleRecovery.current = { seq: runRecovery.seq, message: errMessage };
            } else if (
              error instanceof StaleRefError
              && error.screen != null
              && Boolean(error.screen.text)
              && mobile.interactEngine.disclosedRead?.seq === error.screen.seq
            ) {
              staleRecovery.current = { seq: error.screen.seq, message: errMessage };
            }
            throw error instanceof Error && error.message === errMessage ? error : new Error(errMessage);
          }
          const text = (r.result.content ?? []).flatMap((c: { type: string; text?: string }) => (c.type === "text" ? [c.text ?? ""] : [])).join("\n");
          const details = (r.result.details && typeof r.result.details === "object" ? r.result.details : {}) as Record<string, unknown>;
          if (r.isError || details.error === true) {
            const errMessage = egressText(text) || `${name} failed`;
            const runRecovery = runs.consumeStaleRecovery?.(callId) ?? null;
            if (
              runRecovery !== null
              && mobile.interactEngine.disclosedRead?.seq === runRecovery.seq
              && errMessage === (egressText(runRecovery.message) || `${name} failed`)
            ) {
              staleRecovery.current = { seq: runRecovery.seq, message: errMessage };
            } else if (
              details.code === "stale_ref"
              && typeof details.recovery_seq === "number"
              && mobile.interactEngine.disclosedRead?.seq === details.recovery_seq
            ) {
              staleRecovery.current = { seq: details.recovery_seq, message: errMessage };
            }
            throw new Error(errMessage);
          }
          if (name === "phone_snapshot" && restoredUnverifiedSeq !== null && mobile.interactEngine.currentRead?.seq !== restoredUnverifiedSeq) {
            restoredUnverifiedSeq = null;
          }
          if (r.result.structuredContent !== undefined) return r.result.structuredContent;
          if (name === "phone_snapshot") {
            try {
              const parsed = JSON.parse(text);
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
            } catch {}
          }
          return { text };
        }, { signal });
      } finally {
        const { calls } = await runs.end(callId, false);
        phases.device_ms = calls.reduce((sum, call) => sum + call.ms, 0);
        phases.find_ms = calls.reduce((sum, call) => sum + call.find_ms, 0);
      }
      if (signal?.aborted) {
        persisted = persistSessionSnapshot(false);
        persistedWritten = true;
      } else if (!result.ok) {
        const recovery = staleRecovery.current;
        const staleCodeRecovery = Boolean(
          !signal?.aborted
          && !mobile.streamStop
          && result.fromTool === true
          && recovery !== null
          && result.message === recovery.message
          && mobile.interactEngine.disclosedRead?.seq === recovery.seq,
        );
        persisted = persistSessionSnapshot(staleCodeRecovery);
        persistedWritten = true;
      } else {
        try {
          scrubbedValue = egress.scrubDeep(result.value);
        } catch {
          scrubFailed = true;
          persisted = persistSessionSnapshot(false);
          persistedWritten = true;
        }
        if (!scrubFailed) {
          persisted = persistSessionSnapshot(!signal?.aborted && !mobile.streamStop);
          persistedWritten = true;
        }
      }
    } finally {
      if (!persistedWritten) {
        persistSessionSnapshot(false);
        persistedWritten = true;
      }
    }
    const { runtimeMs } = result;
    if (!persisted.ok) {
      return finish({
        ok: false,
        kind: "sandbox",
        message: `session snapshot could not be persisted (${persisted.error}); refusing to expose unpersisted snapshot refs`,
      }, runtimeMs);
    }
    if (scrubFailed) {
      return finish({ ok: false, kind: "sandbox", message: "the script's result could not be checked for secrets" }, runtimeMs);
    }
    if (!result.ok) return finish(result, runtimeMs);
    if (signal?.aborted) {
      return finish({ ok: false, kind: "stopped", message: mobile.streamStop?.message ?? "the script was stopped" }, runtimeMs);
    }
    return finish({ ok: true, value: scrubbedValue }, runtimeMs);
  }
  if (interactCodeRun && config.session_id) interactRunners.set(config.session_id, runInteract);

  async function phoneFiles(name: "phone_files_push" | "phone_files_pull", args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    const call = name === "phone_files_push" ? "phone.files.push" : "phone.files.pull";
    if (config.platform !== "android") throw new Error(`not_supported: ${call} is Android only`);
    const path = validateDeviceFilePath(args.path);
    if (!path.ok) throw new Error(`${call}: ${path.error}`);
    const larger = "; a larger file goes through lusor.device(id).files";
    if (name === "phone_files_push") {
      const content = decodeFileBase64(args.contentBase64, INTERACT_FILE_MAX_BYTES);
      if (!content.ok) throw new Error(`${call}: ${content.error}${"tooLarge" in content ? larger : ""}`);
      if (!driver.hasPushFile) throw new Error(`not_supported: ${call}: this phone's driver cannot write files`);
      const pushed = await driver.pushFile({ path: path.value, contentBase64: args.contentBase64 as string }, signal);
      if (!pushed.answered) throw new Error(`${pushed.unsupported ? "not_supported: " : ""}${call}: ${pushed.error}`);
      return pushed.reply;
    }
    if (!driver.hasPullFile) throw new Error(`not_supported: ${call}: this phone's driver cannot read files`);
    const pulled = await driver.pullFile({ path: path.value, maxBytes: INTERACT_FILE_MAX_BYTES }, signal);
    if (!pulled.answered) throw new Error(`${pulled.unsupported ? "not_supported: " : ""}${call}: ${pulled.error}${pulled.status === 413 ? larger : ""}`);
    if (pulled.reply.bytes > INTERACT_FILE_MAX_BYTES) {
      throw new Error(`${call}: the file is ${pulled.reply.bytes} bytes; at most ${INTERACT_FILE_MAX_BYTES} fit in interact code${larger}`);
    }
    return pulled.reply;
  }

  async function sendIntent(request: OpenIntentRequest, signal?: AbortSignal): Promise<OpenIntentOutcome> {
    if (!driver.hasOpenIntent) return { answered: false, status: 501, error: "this phone's driver cannot open an intent", unsupported: true };
    const guarded = await driver.guardedScreenAction({
      kind: "open_intent",
      request,
      signal,
      beforeSend: async () => {
        markDeviceMutation();
        mobile.readPolicy?.invalidateFront?.();
        mobile.elementIds.noteAction("shell", undefined);
        notePostSettleAction("shell");
        await awaitReplayCapturesBeforeMutation();
      },
    });
    if (!guarded.guarded) return { answered: false, status: guarded.status ?? 409, error: guarded.refused };
    if (guarded.outcome.answered) noteDeviceAnswer();
    return guarded.outcome;
  }

  async function openIntentTyped(request: OpenIntentRequest, signal?: AbortSignal): Promise<{ activity?: string }> {
    const checked = validateOpenIntent(request);
    if (!checked.ok) throw new Error(`invalid_address: ${checked.error}. Nothing was sent`);
    if (config.platform === "ios" && (checked.value.action !== undefined || checked.value.extras !== undefined)) {
      throw new Error("unsupported_platform: action and extras open an Android intent; this phone is an iPhone. Nothing was sent");
    }
    const outcome = await sendIntent(checked.value, signal);
    if (!outcome.answered) throw new Error(`${outcome.unsupported ? "not_supported" : "open_failed"}: ${egressText(outcome.error) ?? "the phone did not open it"}`);
    const rawActivity = outcome.reply.activity?.trim() ?? "";
    const slash = rawActivity.indexOf("/");
    const candidatePkg = slash > 0 ? rawActivity.slice(0, slash).trim() : "";
    const launchedPkg = candidatePkg.length <= 255 && APP_ID_RE.test(candidatePkg) ? candidatePkg : "";
    const hint = launchedPkg || checked.value.app;
    if (hint) knowApp(hint);
    if (checked.value.app) addTaskApp(checked.value.app);
    return outcome.reply.activity ? { activity: outcome.reply.activity } : {};
  }

  const DIRECT_INLINE_PICTURE_CHARS = 4 * 1024 * 1024;
  function directSelectorOf(sel: DirectSelector): InteractSelector {
    const index = sel.index !== undefined ? { index: sel.index } : {};
    if ("text" in sel && typeof sel.text === "string") return { kind: "text", value: sel.text.trim(), ...index };
    if ("desc" in sel && typeof sel.desc === "string") return { kind: "desc", value: sel.desc.trim(), ...index };
    return { kind: "res", value: sel.res.trim(), ...index };
  }
  function directActionIo(startedAt: number): DirectActionIo {
    let inlineChars = 0;
    let shots = 0;
    const stealthOf = (a: { stealth?: boolean }) => (a.stealth !== undefined ? { stealth: a.stealth } : {});
    const noteDirectStep = (toolName: string, args: Record<string, unknown>, label = ""): void => {
      const clean = label.trim() ? egress.project(label.trim()) : "";
      appMap.noteStep(appMapAction(toolName, args, clean));
    };
    const checked = (r: InteractActionResult<DeviceElement>): DirectActionData => {
      if (!r.ok) throw new Error(egressText(r.error ?? "") || "the phone refused it");
      return {};
    };
    const readDirectScreen = async (signal?: AbortSignal) => {
      restoredUnverifiedSeq = null;
      try {
        const { screen, mutationSeq } = await mobile.interactEngine.read({ fresh: true, raw: false, signal: signal ?? AbortSignal.timeout(30_000) });
        if (mutationSeq !== mobile.interactEngine.mutationSeq) {
          throw new Error("another action superseded the screen read");
        }
        return screen;
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new Error(egressText(error instanceof Error ? error.message : String(error)) || "the screen could not be read");
      }
    };
    const stateElement = (e: DeviceElement, refOverride?: string): DirectStateElement => {
      const ref = refOverride ?? e.ref;
      return {
        ...(ref ? { ref } : {}),
        frame: e.frame,
        ...(e.label ? { text: e.label } : {}), ...(e.desc ? { desc: e.desc } : {}),
        ...(e.ident ? { id: e.ident } : {}), ...(e.cls ? { class: e.cls } : {}), ...(e.value ? { value: e.value } : {}),
      };
    };
    const formatDirectState = (screen: InteractScreen<DeviceElement>): DirectActionData => {
      const elements = screen.els.map((e, i) => stateElement(e, screen.refs?.[i]?.ref));
      const size = screen.size.width > 0 && screen.size.height > 0 ? screen.size : null;
      return {
        seq: screen.seq,
        elements,
        elementCount: elements.length,
        ...(size ? { screenWidth: Math.round(size.width), screenHeight: Math.round(size.height) } : {}),
      };
    };
    const staleRefActionError = (r: InteractActionResult<DeviceElement>): DirectActionError => {
      const stale = r.staleRef!;
      const fresh = stale.screen ?? r.screen ?? null;
      const message = egressText(stale.message) || "StaleRefError: snapshot ref is stale; read the fresh snapshot and retry";
      return new DirectActionError(message, {
        code: "stale_ref",
        ref: stale.ref,
        expectedSeq: stale.expectedSeq,
        currentSeq: stale.currentSeq,
        ...(fresh ? { screen: formatDirectState(fresh) } : {}),
      });
    };
    const picture = async (signal?: AbortSignal): Promise<DirectActionData> => {
      if (readMode === "tree") throw new Error(`screenshot: ${TREE_READS_NO_PICTURE}`);
      if (screenshotsBlocked()) throw new Error(screenshotExposureError);
      const image = await mobile.interactEngine.screenshot({ settle: true, signal });
      if (screenshotsBlocked()) throw new Error(screenshotExposureError);
      const size = image.width !== undefined && image.height !== undefined
        ? { width: image.width, height: image.height }
        : pngSize(Buffer.from(image.data.slice(0, 32), "base64"));
      const described = { mimeType: image.mimeType, ...(size ? { width: size.width, height: size.height } : {}) };
      const dataUrl = `data:${image.mimeType};base64,${image.data}`;
      const stored = image.mimeType === "image/png"
        ? await storeScrapePictures(config.session_id, { screenshot: dataUrl }, artifactStore(),
          undefined, startedAt * 1000 + shots++)
        : { screenshot: dataUrl };
      if ("screenshotKey" in stored && stored.screenshotKey) return { ...described, screenshotKey: stored.screenshotKey };
      if (inlineChars + dataUrl.length > DIRECT_INLINE_PICTURE_CHARS) {
        throw new Error("screenshot: the picture could not be stored, and this run's inline pictures are at their size limit");
      }
      inlineChars += dataUrl.length;
      return { ...described, screenshot: dataUrl };
    };
    return async (a, signal) => {
      switch (a.type) {
        case "tap": {
          if ("ref" in a) {
            const continuity = await verifyRestoredSnapshotForRef(a.ref, a.seq, signal);
            if (!continuity.ok) {
              throw staleRefActionError({
                ok: false,
                verb: "tap",
                error: continuity.staleRef.message,
                staleRef: continuity.staleRef,
                ...(continuity.staleRef.screen ? { screen: continuity.staleRef.screen } : {}),
              });
            }
            const r = await mobile.interactEngine.tap({
              ref: a.ref,
              ...(a.seq !== undefined ? { seq: a.seq } : {}),
              ...stealthOf(a),
              raw: false,
              capture: false,
              signal,
            });
            if (!r.ok && r.staleRef) throw staleRefActionError(r);
            checked(r);
            noteDirectStep("tap", {}, r.semanticLabel ?? "");
            return {
              ...(r.point ? { x: r.point.x, y: r.point.y } : {}),
              ...(r.ref ? { ref: r.ref } : {}),
            };
          }
          if ("text" in a || "desc" in a || "res" in a) {
            invalidateUnverifiedRestoredSnapshot();
            const selector = directSelectorOf(a);
            const r = await mobile.interactEngine.tap({
              selector,
              ...stealthOf(a),
              raw: false,
              capture: false,
              signal,
            });
            checked(r);
            const fallbackLabel = selector.kind === "text" || selector.kind === "desc" ? selector.value : "";
            noteDirectStep("tap", {}, r.semanticLabel ?? fallbackLabel);
            return {
              ...(r.point ? { x: r.point.x, y: r.point.y } : {}),
              ...(r.ref ? { ref: r.ref } : {}),
            };
          }
          const at = { x: a.x, y: a.y };
          const out = checked(await mobile.interactEngine.tap({ ...at, ...stealthOf(a), raw: true, capture: false, signal }));
          noteDirectStep("tap", {}, "");
          return { ...out, ...at };
        }
        case "fill": {
          if ("ref" in a) {
            const continuity = await verifyRestoredSnapshotForRef(a.ref, a.seq, signal);
            if (!continuity.ok) {
              throw staleRefActionError({
                ok: false,
                verb: "fill",
                error: continuity.staleRef.message,
                staleRef: continuity.staleRef,
                ...(continuity.staleRef.screen ? { screen: continuity.staleRef.screen } : {}),
              });
            }
          } else {
            invalidateUnverifiedRestoredSnapshot();
          }
          const selector = "ref" in a ? null : directSelectorOf(a.selector);
          const target = "ref" in a
            ? { ref: a.ref, ...(a.seq !== undefined ? { seq: a.seq } : {}) }
            : { selector: selector! };
          const r = await mobile.interactEngine.fill({
            ...target,
            text: a.text,
            ...(a.clear !== undefined ? { clear: a.clear } : {}),
            ...stealthOf(a),
            raw: false,
            capture: false,
            signal,
          });
          if (!r.ok && r.staleRef) throw staleRefActionError(r);
          mobile.interactEngine.invalidate();
          checked(r);
          const fallbackLabel = selector && (selector.kind === "text" || selector.kind === "desc")
            ? selector.value
            : "";
          noteDirectStep("type", {}, r.semanticLabel ?? fallbackLabel);
          return {
            ...(r.point ? { x: r.point.x, y: r.point.y } : {}),
            ...(r.ref ? { ref: r.ref } : {}),
          };
        }
        case "swipe": {
          const out = checked(await mobile.interactEngine.swipe({
            startX: a.startX, startY: a.startY, endX: a.endX, endY: a.endY, durationMs: a.durationMs ?? 300,
            ...stealthOf(a), raw: true, capture: false, signal,
          }));
          noteDirectStep("swipe", {});
          return out;
        }
        case "type": {
          const out = checked(await mobile.interactEngine.fill({
            text: a.text, clear: a.clear === true, ...stealthOf(a), raw: true, capture: false, signal,
          }));
          noteDirectStep("type", {});
          return out;
        }
        case "key": {
          const r = await mobile.interactEngine.press({
            ...("keyCode" in a ? { keyCode: a.keyCode } : { key: a.key }),
            raw: true, capture: false, signal,
          });
          if (!r.ok && r.unsupported && a11yEngine) {
            if ("keyCode" in a) {
              const refused = a11yKeyRefusal(a.keyCode);
              if (refused) throw new Error(refused);
            } else {
              throw new Error(`key: this phone has no ${a.key} key; only Enter, Search and Backspace work on it; nothing was sent. ${A11Y_ENGINE_MOVE_HINT}`);
            }
          }
          const out = checked(r);
          noteDirectStep("key", {});
          return out;
        }
        case "clear": {
          const r = await mobile.interactEngine.clear({ raw: true, capture: false, signal });
          if (!r.ok && r.unsupported && config.platform === "ios") {
            throw new Error("unsupported_platform: clear is not available on iPhone; use type with clear: true");
          }
          const out = checked(r);
          noteDirectStep("clear", {});
          return out;
        }
        case "back": {
          if (config.platform !== "ios") {
            const out = checked(await mobile.interactEngine.back({ raw: true, capture: false, signal }));
            noteDirectStep("back", {});
            return out;
          }
          let size = mobile.screenReaderNow()?.size() ?? mobile.iosReadPoints?.() ?? null;
          if ((!size || !(size.width > 0 && size.height > 0)) && !byokScreen) {
            const screen = await readDirectScreen(signal);
            if (screen.size.width > 0 && screen.size.height > 0) size = screen.size;
          }
          if (!size || !(size.width > 0 && size.height > 0)) {
            throw new Error("back: the screen's size is unknown; nothing was swiped");
          }
          const out = checked(await mobile.interactEngine.swipe({ ...iosEdgeBack(size), raw: true, capture: false, signal }));
          noteDirectStep("back", {});
          return out;
        }
        case "home": {
          const out = checked(await mobile.interactEngine.home({ raw: true, capture: false, signal }));
          noteDirectStep("home", {});
          return out;
        }
        case "recent": {
          const out = checked(await mobile.interactEngine.recent({ raw: true, capture: false, signal }));
          noteDirectStep("recent", {});
          return out;
        }
        case "openApp": {
          const out = checked(await mobile.interactEngine.open({
            app: a.app, ...(a.activity !== undefined ? { activity: a.activity } : {}), raw: true, capture: false, signal,
          }));
          noteDirectStep("open_app", { app: a.app });
          return out;
        }
        case "stopApp": {
          const out = checked(await mobile.interactEngine.stop({ app: a.app, raw: true, capture: false, signal }));
          noteDirectStep("stop_app", { app: a.app });
          return out;
        }
        case "wait":
          restoredUnverifiedSeq = null;
          mobile.interactEngine.invalidate();
          mobile.invalidateReadCaches?.();
          mobile.readPolicy?.invalidateFront?.();
          try {
            return await pauseDirect(a.ms, signal);
          } finally {
            mobile.interactEngine.invalidate();
            mobile.invalidateReadCaches?.();
            mobile.readPolicy?.invalidateFront?.();
          }
        case "screenshot":
          return picture(signal);
        case "setClipboard":
          return { bytes: await setClipboardText(a.text, signal) };
        case "openUrl": {
          const { type: _type, ...request } = a;
          const opened = await openIntentTyped(request, signal);
          noteDirectStep("open_app", request.app ? { app: request.app } : {});
          return { ok: true, ...opened };
        }
        case "state": {
          const screen = await readDirectScreen(signal);
          if (screen.source === "screen" && mobile.currentScreen) {
            appMap.noteScreen(mobile.currentScreen, screen.text, (t) => egress.project(t));
          }
          appMap.endSteps();
          return formatDirectState(screen);
        }
      }
    };
  }

  async function runDirect(
    actions: DirectAction[], single: boolean, signal?: AbortSignal, phases: Record<string, number> = {},
  ): Promise<void> {
    inPromptTurn = false;
    promptFloorPrepared = false;
    const startedAt = Date.now();
    const restored = restoreSessionSnapshot(true);
    if (!restored.ok) {
      phases.actions_ms = Date.now() - startedAt;
      const message = codedFailure(
        "action_failed",
        `session snapshot could not be restored (${restored.error}); refusing to reset snapshot generation`,
      );
      console.info(`[interact] ${JSON.stringify({ session_id: config.session_id, mode: "direct", ok: false, actions: actions.length,
        ms: phases.actions_ms, error: egress.project(message).slice(0, 300) })}`);
      if (signal?.aborted) return;
      extractState.answer = undefined;
      extractState.outputMode = "unofficial";
      const endingAt = Date.now();
      try {
        await settleMechanical("failed", message, undefined, mobile.streamStop?.code);
      } finally {
        phases.ending_ms = Date.now() - endingAt;
      }
      return;
    }
    appMap.startSteps();
    let run;
    let persisted: SnapshotStorageResult = { ok: true };
    let persistedWritten = false;
    let scrubbedOutput: unknown;
    let scrubOk = true;
    try {
      run = await runInteractDirect(actions, directActionIo(startedAt), signal);
      if (!signal?.aborted) {
        try {
          scrubbedOutput = egress.scrubDeep(single ? run.results[0] : run.results);
        } catch {
          scrubOk = false;
        }
        const failedResult = run.ok ? undefined : run.results[run.failedIndex];
        const allowActive = Boolean(
          scrubOk
          && !mobile.streamStop
          && (run.ok || (failedResult?.code === "stale_ref" && failedResult.screen !== undefined)),
        );
        persisted = persistSessionSnapshot(allowActive);
        persistedWritten = true;
      }
    } finally {
      appMap.endSteps();
      if (!persistedWritten) {
        persistSessionSnapshot(false);
        persistedWritten = true;
      }
    }
    phases.actions_ms = Date.now() - startedAt;
    const persistError = persisted.ok
      ? null
      : `session snapshot could not be persisted (${persisted.error}); refusing to expose unpersisted snapshot refs`;
    const scrubError = scrubOk
      ? null
      : "the actions' results could not be checked for secrets";
    const effectiveOk = run.ok && persisted.ok && scrubOk;
    console.info(`[interact] ${JSON.stringify({ session_id: config.session_id, mode: "direct", ok: effectiveOk, actions: actions.length,
      ms: run.durationMs,
      ...(effectiveOk
        ? {}
        : {
            ...(!run.ok ? { failed_index: run.failedIndex } : {}),
            error: egress.project(persistError ?? scrubError ?? (run.ok ? "" : run.error)).slice(0, 300),
          }) })}`);
    if (signal?.aborted) return;
    const failedResult = run.ok ? undefined : run.results[run.failedIndex];
    const message = persistError !== null
      ? codedFailure("action_failed", persistError)
      : scrubError !== null
      ? codedFailure("action_failed", scrubError)
      : run.ok ? `ran ${actions.length} action${actions.length === 1 ? "" : "s"}`
      : mobile.streamStop ? codedFailure(mobile.streamStop.code, mobile.streamStop.message)
      : failedResult?.code === "stale_ref" ? codedFailure("stale_ref", run.error)
      : toolRefusal(undefined, run.error) ?? codedFailure("action_failed", `action ${run.failedIndex + 1} (${actions[run.failedIndex]!.type}) failed: ${run.error}`);
    if (!persisted.ok || !scrubOk) {
      extractState.answer = undefined;
      extractState.outputMode = "unofficial";
    } else {
      extractState.answer = { type: "direct", output: scrubbedOutput, durationMs: run.durationMs,
        ...(run.ok ? {} : { failedIndex: run.failedIndex }) };
      extractState.outputMode = "official";
    }
    const ok = effectiveOk && extractState.outputMode === "official";
    const endingAt = Date.now();
    try {
      await settleMechanical(ok ? "completed" : "failed", message, undefined, ok ? undefined : mobile.streamStop?.code);
    } finally {
      phases.ending_ms = Date.now() - endingAt;
    }
  }
  if (interactDirectRun && config.session_id) directRunners.set(config.session_id, runDirect);

  async function openInteractAddress(url: string, signal?: AbortSignal): Promise<boolean> {
    inPromptTurn = false;
    promptFloorPrepared = false;
    const startedAt = Date.now();
    const spent: Record<string, number> = {};
    const calls: Record<string, number> = {};
    const moves: PageMove[] = [];
    const timed = async <T>(key: string, work: () => Promise<T>): Promise<T> => {
      const at = Date.now();
      try {
        return await work();
      } finally {
        spent[key] = (spent[key] ?? 0) + Date.now() - at;
        calls[key] = (calls[key] ?? 0) + 1;
      }
    };
    const logOpen = (ok: boolean) => console.info(`[interact-open] ${JSON.stringify({ session_id: config.session_id, ok, ms: Date.now() - startedAt,
      ...spent, calls, moves: moves.map((m) => `${m.dir === "up" ? "-" : ""}${m.travel ?? "step"}>${m.measured ?? "none"}`),
      ...(config.fresh_launch ? { fresh_launch: true } : {}) })}`);
    const fail = async (failure: string, code = "open_failed"): Promise<false> => {
      const message = mobile.streamStop ? codedFailure(mobile.streamStop.code, mobile.streamStop.message) : codedFailure(code, failure);
      logOpen(false);
      console.error(`[interact] ${JSON.stringify({ session_id: config.session_id, ok: false, open: true, error: egress.project(message).slice(0, 300) })}`);
      extractState.outputMode = "unofficial";
      await settleMechanical("failed", message, interactCodeRun ? { runtime_ms: null } : undefined, mobile.streamStop?.code);
      return false;
    };
    const restored = restoreSessionSnapshot(false);
    if (!restored.ok) {
      return fail(`session snapshot could not be restored (${restored.error}); refusing to reset snapshot generation`);
    }
    const persisted = persistSessionSnapshot(false);
    if (!persisted.ok) {
      return fail(`session snapshot could not be persisted (${persisted.error}); refusing to expose unpersisted snapshot refs`);
    }
    if (readMode === "tree" && !mobile.opensOnTree) return fail(`opening ${url} reads the screen's picture: ${TREE_READS_NO_PICTURE}`);
    const reader = mobile.opensOnTree ? null : mobile.newScreenReader(null);
    if (!reader && !mobile.opensOnTree) return fail(mobile.NO_SCREEN_READER);
    try {
      const address = parseAddress(url);
      const closed: string[] = [];
      const appId = resolveAppId(address.app, config.platform);
      const io = addressIo(reader, timed, signal, null, appId, closed, { noSettle: true });
      await openAddress(address, { ...io, reached: walkMap(appMap, appId, io.platform, (t) => egress.project(t)).reached }, moves, signal, undefined,
        { freshLaunch: config.fresh_launch, fastTop: true });
      if (closed.length) console.info(`[interact-open] ${JSON.stringify({ session_id: config.session_id, closed })}`);
      logOpen(true);
      return true;
    } catch (error) {
      if (signal?.aborted) return false;
      return fail(error instanceof Error ? error.message : String(error), failureCodeOf(error, "open_failed"));
    }
  }
  if (interactUrlRun && config.session_id) addressOpeners.set(config.session_id, openInteractAddress);

  return {
    sendIntent,
    preparePromptSnapshotFloor: preparePromptSnapshotFloorPublic,
    flushPromptSnapshotFloor,
  };
}
