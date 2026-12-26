import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { jevConfigProblem } from "@lusor/local/jev";
import type { JevImage } from "@lusor/local/checker";
import { CHROME_PACKAGE } from "../../chrome-webview.js";
import { shotCache } from "@lusor/local/interact-core";
import type { InteractEngine } from "@lusor/local/interact-engine";
import {
  createDeviceRuns, DEVICE_SCRIPT_STOPPING, DEVICE_SCRIPT_TIMEOUT_MS, withDeviceScriptPrelude,
  type DeviceElement, type DeviceHooks, type DeviceRead, type NestedOutcome, type NestedProgress,
} from "../device-tools.js";
import { hasScreenReaderProvider, type ScreenView } from "../../screen-reader.js";
import { mapShotImage } from "../../map-shot.js";
import { knownMapRoute } from "../../app-map.js";
import { foregroundId } from "@lusor/local/device-driver";
import type { ProgressFieldInput } from "./arguments.js";
import { PICTURE_ONLY_TOOLS, type MobileSession } from "./session.js";
import { reapplyScreenTypedProjection } from "./typing.js";

type ShotFetchResult =
  | { ok: true; data: string; mimeType: string; px?: { width: number; height: number }; takenAtMs?: number }
  | { ok: false; error: string };

type MapShotPxResult = (JevImage & { px?: { width: number; height: number } }) | { error: string };

const BLOCKED_SHOT = { error: "screenshots are briefly unavailable while a secure entry is being requested" };
const NO_FRESH_FRAME = { error: "the video stream did not supply a fresh frame" };
const DECODE_FAILED = { error: "the screenshot could not be decoded" };

function raceWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
): Promise<{ aborted: true } | { aborted: false; value: T }> {
  if (!signal) return promise.then((value) => ({ aborted: false as const, value }));
  if (signal.aborted) return Promise.resolve({ aborted: true as const });
  return new Promise((resolve) => {
    let done = false;
    const onAbort = () => {
      if (done) return;
      done = true;
      resolve({ aborted: true });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then((value) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", onAbort);
      resolve({ aborted: false, value });
    });
  });
}

export function createMapShotPx(deps: {
  frameTakenAt: WeakMap<JevImage, number>;
  screenshotsBlocked: () => boolean;
  captureForScreen: MobileSession["captureForScreen"];
  tapSpace: MobileSession["tapSpace"];
  deviceMutationSeq: () => number;
  timeoutMs: number;
  fitImage?: (bytes: Buffer) => Promise<JevImage | null>;
}) {
  const fit = deps.fitImage ?? mapShotImage;
  type InflightShot = {
    seq: number;
    probe: boolean;
    waiters: number;
    settled: boolean;
    controller: AbortController;
    promise: Promise<ShotFetchResult>;
  };
  let inflightNormal: InflightShot | null = null;
  let inflightProbe: InflightShot | null = null;

  const fetchRaw = async (
    fetchSignal: AbortSignal,
    after?: number,
    probe?: true,
    newerThanMs?: number,
  ): Promise<ShotFetchResult> => {
    if (deps.screenshotsBlocked()) return { ok: false, error: BLOCKED_SHOT.error };
    const img = await deps.captureForScreen(fetchSignal, { settle: false, sinceMs: after, newerThanMs, probe }).catch(() => null);
    if (deps.screenshotsBlocked()) return { ok: false, error: BLOCKED_SHOT.error };
    if (!img) return { ok: false, error: NO_FRESH_FRAME.error };
    const bytes = Buffer.from(img.data, "base64"), px = deps.tapSpace(img);
    const small = await fit(bytes).catch(() => null);
    if (!small) return { ok: false, error: DECODE_FAILED.error };
    return {
      ok: true,
      data: small.data,
      mimeType: small.mimeType,
      ...(px ? { px } : {}),
      ...(img.takenAtMs !== undefined ? { takenAtMs: img.takenAtMs } : {}),
    };
  };

  const materialize = (res: ShotFetchResult): MapShotPxResult => {
    if (deps.screenshotsBlocked()) return BLOCKED_SHOT;
    if (!res.ok) return { error: res.error };
    const out: JevImage & { px?: { width: number; height: number } } = {
      data: res.data,
      mimeType: res.mimeType,
      ...(res.px ? { px: { ...res.px } } : {}),
    };
    if (res.takenAtMs !== undefined) deps.frameTakenAt.set(out, res.takenAtMs);
    return out;
  };

  return async function mapShotPx(signal?: AbortSignal, after?: number, probe?: true, newerThanMs?: number): Promise<MapShotPxResult> {
    if (deps.screenshotsBlocked()) return BLOCKED_SHOT;
    if (signal?.aborted) return NO_FRESH_FRAME;
    if (after !== undefined || newerThanMs !== undefined) {
      return materialize(await fetchRaw(signal ?? AbortSignal.timeout(deps.timeoutMs), after, probe, newerThanMs));
    }
    const seq = deps.deviceMutationSeq();
    const isProbe = probe === true;
    let slot: InflightShot | null = isProbe
      ? (inflightProbe !== null && inflightProbe.seq === seq ? inflightProbe : null)
      : (inflightNormal !== null && inflightNormal.seq === seq ? inflightNormal : null)
        ?? (inflightProbe !== null && inflightProbe.seq === seq ? inflightProbe : null);
    if (!slot) {
      const controller = new AbortController();
      const fetchSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(deps.timeoutMs)]);
      const created: InflightShot = {
        seq,
        probe: isProbe,
        waiters: 0,
        settled: false,
        controller,
        promise: Promise.resolve({ ok: false, error: NO_FRESH_FRAME.error }),
      };
      created.promise = fetchRaw(fetchSignal, undefined, probe, undefined).finally(() => {
        created.settled = true;
        if (isProbe) {
          if (inflightProbe === created) inflightProbe = null;
        } else if (inflightNormal === created) {
          inflightNormal = null;
        }
      });
      if (isProbe) inflightProbe = created;
      else inflightNormal = created;
      slot = created;
    }
    slot.waiters++;
    let raced: { aborted: true } | { aborted: false; value: ShotFetchResult };
    try {
      raced = await raceWithSignal(slot.promise, signal);
    } finally {
      slot.waiters--;
      if (!slot.settled && slot.waiters === 0) {
        if (slot.probe) {
          if (inflightProbe === slot) inflightProbe = null;
        } else if (inflightNormal === slot) {
          inflightNormal = null;
        }
        slot.controller.abort();
      }
    }
    if (raced.aborted) return deps.screenshotsBlocked() ? BLOCKED_SHOT : NO_FRESH_FRAME;
    if (deps.screenshotsBlocked()) return BLOCKED_SHOT;
    if (!raced.value.ok && slot.probe && !isProbe && !signal?.aborted && deps.deviceMutationSeq() === seq) {
      return materialize(await fetchRaw(signal ?? AbortSignal.timeout(deps.timeoutMs), undefined, undefined, undefined));
    }
    return materialize(raced.value);
  };
}

export function createDeviceHooks(mobile: MobileSession) {
  const {
    frameTakenAt, screenshotsBlocked, captureForScreen, DEVICE_REPLY_CEILING_MS, tapSpace, config, pi,
    sessionLocates, readIsCurrent, elementRevisions, a11yEngine, readPolicy, sessionCheckerProblem,
    byokScreen, egress, dispatchContext, screenReaderNow, iosMeasuredPoints, jevAskEgress,
    onJudgeUsage, pictureReader, screenReaderFor, readScreenWithApp, commitScreenRead, viewIntent, processProgressField,
    knownApp, foregroundAnswerNow, appMap, registerToolMU, toolCallContext, picturesDisabled,
  } = mobile;

  /** A fresh screenshot for Android crawl's screen checker, sized as the iPhone's shot() (at most 590x1280: the
   *  checker refuses 886x1920 and up), or why none; refused while screenshots are blocked. `after` (epoch ms): a picture that first
   *  appeared after then (captureForScreen's sinceMs). */
  const mapShot = async (signal?: AbortSignal, after?: number, probe?: true, newerThanMs?: number): Promise<JevImage | { error: string }> => {
    const r = await mapShotPx(signal, after, probe, newerThanMs);
    if ("error" in r) return r;
    const out = { data: r.data, mimeType: r.mimeType }, t = frameTakenAt.get(r);
    if (t !== undefined) frameTakenAt.set(out, t);
    return out;
  };
  const mapShotPx = createMapShotPx({
    frameTakenAt,
    screenshotsBlocked,
    captureForScreen,
    tapSpace,
    deviceMutationSeq: () => mobile.readCacheSeq?.() ?? mobile.deviceMutationSeq,
    timeoutMs: DEVICE_REPLY_CEILING_MS,
  });
  const sessionShotCache = shotCache(async () => {
    const r = await mapShotPx(mobile.runStopSignal ?? mobile.stopSignal);
    return "error" in r || config.platform === "android" ? r : { data: r.data, mimeType: r.mimeType };
  }, () => mobile.readCacheSeq?.() ?? mobile.deviceMutationSeq);
  pi.on("tool_result", (event) => {
    if (
      !config.deviceless && !event.parentToolCallId && sessionLocates() && readIsCurrent() && !screenshotsBlocked()
      && !(mobile.runStopSignal ?? mobile.stopSignal)?.aborted && !mobile.streamStop && !mobile.phoneOffline
    ) {
      sessionShotCache.prefetch();
    }
    return undefined;
  });
  const invokeRegisteredSubTool = async (
    ctx: ExtensionToolContext,
    name: "crawl" | "scrape",
    args: Record<string, unknown>,
    progress: NestedProgress,
    signal?: AbortSignal,
  ): Promise<NestedOutcome> => {
    const r = await ctx.executeTool(name, { ...args, progress }, signal ? { signal } : undefined);
    const text = (r.result.content ?? []).flatMap((c: { type: string; text?: string }) => (c.type === "text" ? [c.text ?? ""] : [])).join("\n");
    const details = (r.result.details && typeof r.result.details === "object" ? r.result.details : {}) as Record<string, unknown>;
    const ok = !r.isError && details.error !== true;
    return { ok, text, details };
  };
  function indexedElements(els: DeviceElement[]): DeviceElement[] {
    if (mobile.latestReadIsTree && readIsCurrent()) for (const el of els) elementRevisions.set(el, mobile.treeRevision);
    return els;
  }
  const deviceScriptHooks = (
    platform: "android" | "ios",
    engine: InteractEngine<DeviceElement>,
    size: () => { width: number; height: number },
    els: () => DeviceElement[],
    backButton: () => { x: number; y: number } | null | undefined,
    currentTree: () => string,
    readTreeFresh: (signal?: AbortSignal) => Promise<DeviceRead & { app?: string }>,
  ): DeviceHooks => ({
    platform,
    sessionId: config.session_id,
    a11yEngine,
    get readMode() { return readPolicy.base; },
    get omitPictures() { return picturesDisabled(); },
    get checkerConfigured() { return sessionCheckerProblem() === null; },
    requireChecker: hasScreenReaderProvider() || jevConfigProblem() === null,
    byokScreen,
    egress,
    engine,
    withDispatchContext: (ctx, run) => dispatchContext.run(ctx, run),
    size: () => screenReaderNow()?.size() ?? size(),
    ...(platform === "ios" ? { knownSize: iosMeasuredPoints, iosHidKeys: (signal?: AbortSignal) => mobile.iosTakesHidKeys(signal) } : {}),
    shot: (fresh) => { if (fresh) sessionShotCache.clear(); return sessionShotCache.get(); },
    ask: (purpose, images, qs, signal) => jevAskEgress(purpose, images, qs, { signal, onUsage: onJudgeUsage,
      logFields: { session_id: config.session_id, tool: "codemode" }, mayDispatch: () => !screenshotsBlocked() }),
    readTree: async (_ctx, _progress, signal) => {
      const read = await readTreeFresh(signal);
      const cur = engine.currentRead;
      if (cur && cur.source === "tree" && cur.text === read.text) {
        return { els: indexedElements([...cur.els]), text: cur.text };
      }
      const adopted = engine.adoptRead({
        text: read.text,
        tree: currentTree() || read.text,
        els: read.els,
        size: size(),
        source: "tree",
        ...(read.app ? { app: read.app } : {}),
        settled: false,
      }, { settled: false });
      return { els: indexedElements([...adopted.els]), text: adopted.text };
    },
    ...(pictureReader ? {
      readsScreen: async (signal?: AbortSignal) => (await screenReaderFor(signal)) !== null,
      screen: (() => {
        const elementOn = (el: DeviceElement): boolean | null | undefined =>
          "on" in el && (typeof el.on === "boolean" || el.on === null) ? el.on : undefined;
        const adoptScreenView = (v: ScreenView): DeviceRead => {
          const adopted = engine.adoptRead({
            text: v.text,
            tree: v.text,
            els: v.els as DeviceElement[],
            size: v.size,
            source: "screen",
            ...(v.app ? { app: v.app } : {}),
            settled: false,
            details: { source: "screenshot", screenViewAt: v.at },
          }, { settled: false });
          return { els: [...adopted.els], text: adopted.text };
        };
        const matchesAdopted = (v: ScreenView, cur: NonNullable<InteractEngine<DeviceElement>["currentRead"]>): boolean =>
          cur.source === "screen"
          && cur.details?.screenViewAt === undefined
          && (cur.app ?? "") === (v.app ?? "")
          && cur.size.width === v.size.width
          && cur.size.height === v.size.height
          && cur.els.length === v.els.length
          && cur.els.every((e, i) => {
            const o = v.els[i]!;
            return e.cls === o.cls && e.label === o.label && e.desc === o.desc
              && (e.value ?? "") === o.value
              && (elementOn(e) ?? null) === o.on
              && e.frame[0] === o.frame[0] && e.frame[1] === o.frame[1]
              && e.frame[2] === o.frame[2] && e.frame[3] === o.frame[3];
          })
          && v.text.includes('"icons_pending":true') === cur.text.includes('"icons_pending":true');
        const withKnownScreenApp = (v: ScreenView): ScreenView => {
          if (v.app) return v;
          const app = typeof readPolicy?.observedApp === "function"
            ? readPolicy.observedApp()
            : (readPolicy?.front?.at === mobile.deviceMutationSeq && readPolicy.front.observed === true
              ? readPolicy.front.app.trim()
              : "");
          return app ? { ...v, app } : v;
        };
        return {
          read: async (_ctx: ExtensionToolContext, _progress: NestedProgress, signal?: AbortSignal) => {
            const v = await readScreenWithApp(pictureReader, signal);
            await commitScreenRead(v);
            return adoptScreenView(v);
          },
          names: async (signal: AbortSignal) => {
            const raw = await pictureReader.names(signal);
            if (!raw) return null;
            const v = withKnownScreenApp(raw);
            const cur = engine.currentRead;
            const projected = cur && cur.source === "screen"
              ? reapplyScreenTypedProjection(v, cur.els, cur.details?.screenViewAt)
              : v;
            return adoptScreenView(projected);
          },
          fresh: async (signal: AbortSignal) => {
            const v = await readScreenWithApp(pictureReader, signal, true);
            await commitScreenRead(v);
            return adoptScreenView(v);
          },
          current: () => {
            const raw = pictureReader.current();
            if (!raw) return null;
            const v = withKnownScreenApp(raw);
            const cur = engine.currentRead;
            if (cur && cur.source === "screen") {
              const sameFrame = cur.details?.screenViewAt === v.at
                && v.text.includes('"icons_pending":true') === cur.text.includes('"icons_pending":true');
              if (sameFrame || matchesAdopted(v, cur)) {
                return { els: [...cur.els], text: cur.text };
              }
              return adoptScreenView(reapplyScreenTypedProjection(v, cur.els, cur.details?.screenViewAt));
            }
            return adoptScreenView(v);
          },
        };
      })(),
    } : {}),
    currentEls: () => mobile.latestReadIsTree && readIsCurrent() && currentTree() ? indexedElements(els()) : undefined,
    crawl: (ctx, args, progress, signal) => invokeRegisteredSubTool(ctx, "crawl", args, progress, signal),
    scrape: (ctx, args, progress, signal) => invokeRegisteredSubTool(ctx, "scrape", args, progress, signal),
    openUrl: async (href, signal) => {
      const sent = await viewIntent(href, CHROME_PACKAGE, signal);
      return sent.ok ? { ok: true, text: "", details: { url: href } } : { ok: false, text: sent.text, details: { error: true } };
    },
    progress: (p) => processProgressField(p as ProgressFieldInput),
    mayContinue: () => !screenshotsBlocked(),
    mutationSeq: () => mobile.deviceMutationSeq,
    foregroundApp: knownApp,
    foregroundNow: async (signal) => {
      const answer = await foregroundAnswerNow(signal);
      return answer && "unsupported" in answer ? null : foregroundId(answer);
    },
    currentTree: () => (mobile.latestReadIsTree ? currentTree() : ""),
    knownRoute: (target, here) => knownMapRoute({ workspaceId: config.workspace_id, platform, recorder: appMap, target, app: here.app,
      title: here.title, project: (t) => egress.project(t) }),
    stopSignal: mobile.runStopSignal ?? mobile.stopSignal,
    readScreen: async (signal) => {
      const stop = mobile.runStopSignal ?? mobile.stopSignal;
      if (signal?.aborted || stop?.aborted || mobile.streamStop || mobile.phoneOffline) return null;
      const timeout = AbortSignal.timeout(30_000);
      const sig = signal && stop && stop !== signal
        ? AbortSignal.any([signal, stop, timeout])
        : signal
          ? AbortSignal.any([signal, timeout])
          : stop
            ? AbortSignal.any([stop, timeout])
            : timeout;
      try {
        const r = await mobile.readScreenForModel(sig);
        if (sig.aborted || mobile.streamStop || mobile.phoneOffline || !r.ok) return null;
        const text = (r.content as Array<{ type: string; text?: string }>).flatMap((c) => (c.type === "text" ? [c.text ?? ""] : [])).join("\n");
        return text || null;
      } catch {
        return null;
      }
    },
    backButton,
    onWait: () => {
      mobile.invalidateReadCaches?.();
      readPolicy.invalidateFront();
      sessionShotCache.clear();
      pictureReader?.cancel?.();
    },
  });
  const registerDeviceMode = (hooks: DeviceHooks, els: () => DeviceElement[]): void => {
    const runs = createDeviceRuns(hooks);
    mobile.interactDeviceRuns = runs;
    mobile.directScreen = { els, size: hooks.size };
    const omitPictureTools = picturesDisabled();
    for (const tool of runs.tools) {
      if (omitPictureTools && PICTURE_ONLY_TOOLS.has(tool.name)) continue;
      registerToolMU(tool as ToolDefinition<TSchema, Record<string, unknown>, unknown>);
    }
    mobile.deviceReadNote = (toolCallId, text, source) => {
      const cur = hooks.engine.currentRead;
      const listed = source === "screen" ? pictureReader?.current() : null;
      const readEls = cur && cur.source === source ? [...cur.els] : listed ? (listed.els as DeviceElement[]) : indexedElements(els());
      runs.noteRead(toolCallId, { els: readEls, text }, source);
    };
    pi.on("tool_call", (event) => {
      if (event.toolName !== "codemode" || event.parentToolCallId) return undefined;
      if (!runs.begin(event.toolCallId)) return { block: true, reason: DEVICE_SCRIPT_STOPPING };
      const input = event.input as { code?: unknown };
      if (typeof input.code === "string") input.code = withDeviceScriptPrelude(input.code, DEVICE_SCRIPT_TIMEOUT_MS);
      return undefined;
    });
    const DEVICE_FOR_MISSING: Readonly<Record<string, string>> = {
      page: "the phone is `phone`, e.g. phone.tap(\"e0\") or phone.tap({text: \"Settings\"})",
      device: "the phone is `phone`, e.g. phone.tap(\"e0\") or phone.tap({text: \"Settings\"})",
      locator: "pass targets directly to phone.*, e.g. phone.tap(\"e0\"), phone.tap({text: \"Settings\"}), phone.tap({desc: \"Search\"}), phone.tap({id: \"com.example:id/btn\"}) or phone.tap({describe: \"...\"})",
      getByRef: "phone.tap(\"e0\") or phone.tap({ref: \"e0\"})",
      getByText: "phone.tap({text: \"...\"}) or phone.text({text: \"...\"})",
      getByRole: "phone.tap({desc: \"...\"}) or phone.tap({text: \"...\"})",
      getByLabel: "phone.tap({desc: \"...\"})",
      getByTestId: "phone.tap({id: \"...\"})",
      getByDescription: "phone.tap({describe: \"...\"})",
      open: "phone.open(appOrRoute)",
      openApp: "phone.open(app)",
      tap: "phone.tap(\"e0\") or phone.tap({text: \"...\"})",
      click: "phone.tap(\"e0\") or phone.tap({text: \"...\"})",
      type: "phone.type(\"e0\", value) or phone.type({desc: \"...\"}, value)",
      fill: "phone.type(\"e0\", value) or phone.type({desc: \"...\"}, value)",
      wait: "phone.wait({text: \"...\"}) or phone.wait(ms)",
      goto: "phone.open([...]) or phone.open(\"app://settings/general\")",
      back: "phone.back()",
      goBack: "phone.back()",
      swipe: "phone.scroll(direction) or phone.swipe({from, to})",
      scroll: "phone.scroll(direction)",
      home: "phone.home()",
      pressHome: "phone.home()",
      press: "phone.press(key)",
      keyboard: "phone.press(key)",
      text: "phone.text({text: \"...\"})",
      textContent: "phone.text({text: \"...\"})",
      visible: "phone.visible({text: \"...\"})",
      isVisible: "phone.visible({text: \"...\"})",
      count: "phone.count({text: \"...\"})",
      snapshot: "phone.snapshot()",
      screenshot: "phone.screenshot()",
      longTap: "phone.longTap({text: \"...\"})",
    };
    const missingHint = (text: string): string | null => {
      const name = /ReferenceError: (\w+) is not defined/u.exec(text)?.[1];
      const call = name === undefined || (name === "screenshot" && picturesDisabled())
        ? undefined
        : DEVICE_FOR_MISSING[name];
      return call ? `\n\n\`${name}\` is not defined here: ${call}.` : null;
    };
    pi.on("tool_execution_end", (event) => {
      if (event.toolName === "codemode" && !event.parentToolCallId) void runs.end(event.toolCallId, false);
    });
    pi.on("tool_result", async (event, ctx) => {
      if (event.toolName !== "codemode" || event.parentToolCallId) return undefined;
      const text = event.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n");
      const stop = mobile.runStopSignal ?? mobile.stopSignal;
      const ctxSignal = ctx?.signal;
      const endSig = ctxSignal && stop && stop !== ctxSignal
        ? AbortSignal.any([ctxSignal, stop])
        : ctxSignal ?? stop;
      const stopped = (event.isError === true && /\bScript (timed out|aborted)\b/u.test(text))
        || Boolean(endSig?.aborted || mobile.streamStop || mobile.phoneOffline);
      const { screen, calls } = await toolCallContext.run(event.toolCallId, () => runs.end(event.toolCallId, !stopped, endSig));
      const hint = event.isError === true ? missingHint(text) : null;
      return {
        content: [
          ...(screen === null ? event.content : [...event.content, { type: "text" as const, text: `\n\nScreen after the script:\n${screen}` }]),
          ...(hint ? [{ type: "text" as const, text: hint }] : []),
        ],
        details: { ...((event.details && typeof event.details === "object") ? event.details as Record<string, unknown> : {}), device_calls: calls },
      };
    });
  };

  return {
    mapShot, sessionShotCache, registerDeviceMode, deviceScriptHooks,
  };
}
