import { Type } from "typebox";
import type { StructuredNode } from "@lusor/format";
import {
  normalizeReadProjection,
  type InteractDispatchOutcome, type InteractDispatchRequest, type InteractScreenInput,
  type InteractTransport,
} from "@lusor/local/interact-engine";
import { hasValidFrame, shownOn, type DeviceElement } from "../device-tools.js";
import { BYOK_SCREEN_UNREAD } from "../../byok-vision.js";
import { keyboardGuard } from "@lusor/local/keyboard-rect";
import { CaptureField, ProgressField, type CaptureOptions, type ProgressFieldInput, tapGestureParams } from "./arguments.js";
import type { CaptureBundle, CaptureBundleResult } from "./capture.js";
import type { IndexedElement } from "./elements.js";
import type { CaptureShown } from "./settle.js";
import type { MobileSession } from "./session.js";
import type { ScreenReader, ScreenView } from "../../screen-reader.js";
import { verifyScreenTypedView, type ScreenBox, type ScreenTapOrigin, type TypeMismatch } from "./typing.js";

export function registerAndroid(mobile: MobileSession): void {
  const {
    config, registerToolMU, processProgressField, PACKAGE_RE, dispatchTypedVerb, withMaybeCapture,
    firstScreenAsTheAppReads, elementDisplayLabel, readPolicy, deviceProfile, screenReaderNow,
    a11yEngine, screenshotsBlocked, sleepWithAbort, launching, sessionShotCache,
    sessionCheckerProblem, jevAskEgress, onJudgeUsage, screenReaderFor, postActionWait, chainUiRead,
    readMode, byokVision, byokScreen, readScreenWithApp, commitScreenRead, captureUiViaSidecar, chromeChecked,
    commitCaptureSideEffects, androidScreenJson, nodesPackage, dispatchContext, tapGestureRefusal,
    shellDispatchOutcome, textTargetParams, forgetTransferField, isTypeTimeout, typeTimeoutReadBack,
    typedFieldMismatch, retypeAndReadBack, typedValueConfirmed, noteTransferTyped,
    typeMismatchMessage, typedLiteralNote, ACTIVITY_RE, guessedLaunchRefusal, noteLaunchFailure,
    openAppFailureHint, registerDeviceMode, deviceScriptHooks, interactEngine, readIsCurrent,
    uiStateResult, egress, IOS_TYPED_LINE_PT, logTypeRetry,
  } = mobile;

  const observedForegroundApp = (): string => (
    typeof readPolicy?.observedApp === "function"
      ? readPolicy.observedApp()
      : (readPolicy?.front?.at === mobile.deviceMutationSeq && readPolicy.front.observed === true ? readPolicy.front.app.trim() : "")
  );

  const resolvedCaptureApp = (nodes: readonly StructuredNode[], packageName?: string): string | undefined => {
    if (typeof mobile.captureApp === "function") return mobile.captureApp(nodes, packageName) || undefined;
    return (
      packageName?.trim()
      || observedForegroundApp()
      || nodesPackage(nodes, packageName)
    ) || undefined;
  };

  if (config.platform === "android") {
    registerToolMU({
      name: "kill",
      label: "Kill App",
      description: "Close an app completely by store identifier (Android force-stop). To restart an app, kill it, then " +
        "phone_open. Use this instead of swiping the app away in Recents.",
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
        if (!config.device_shell) {
          return {
            content: [{
              type: "text",
              text: "kill is unavailable on this Android device because privileged app termination is not enabled. Use phone_back or phone_home to leave the app.",
            }],
            details: { error: true, reason: "device_not_privileged", app },
          };
        }
        if (!PACKAGE_RE.test(app)) {
          return {
            content: [{ type: "text", text: `kill: invalid Android package id '${app}'.` }],
            details: { error: true, app },
          };
        }
        const result = await dispatchTypedVerb("stop_app", { package: app }, signal, { deferPostDelay: true });
        if (!result.ok) {
          return {
            content: [{ type: "text", text: `kill(${app}) failed: ${result.error_message}` }],
            details: { error: true, app, status: result.status, error_message: result.error_message },
          };
        }
        return withMaybeCapture(capture, signal, `Killed ${app}.`, { app, ...result }, "kill");
      },
    });

    firstScreenAsTheAppReads();
    type StatefulDeviceElement = DeviceElement & {
      checked?: boolean;
      selected?: boolean;
      disabled?: boolean;
      on?: boolean | null;
    };
    const androidDeviceEls = (): DeviceElement[] => {
      if (mobile.lastAndroidScreenEls !== null) return mobile.lastAndroidScreenEls;
      if (mobile.lastCaptureNodes.length > 0) {
        const interactiveById = new Map(mobile.lastInteractiveElements.map((e) => [e.stable_id, e]));
        const treeEls: StatefulDeviceElement[] = mobile.lastCaptureNodes.map((n): StatefulDeviceElement => {
          const inter = interactiveById.get(n.stable_id);
          return {
            index: inter?.index ?? null,
            label: n.text ?? "",
            desc: n.content_desc ?? "",
            ident: n.resource_id ?? "",
            cls: n.class_name ?? "",
            frame: [
              n.bounds.left,
              n.bounds.top,
              n.bounds.right - n.bounds.left,
              n.bounds.bottom - n.bounds.top,
            ],
            ...(n.flags.checkable && typeof n.flags.checked === "boolean"
              ? { checked: n.flags.checked }
              : n.flags.checked === true
                ? { checked: true }
                : {}),
            ...(n.flags.selected === true ? { selected: true } : {}),
            ...(n.flags.enabled === false ? { disabled: true } : {}),
            ...(n.range ? { range: n.range } : {}),
          };
        });
        return mobile.androidOcrFallbackEls.length > 0 ? [...treeEls, ...mobile.androidOcrFallbackEls] : treeEls;
      }
      const ranges = new Map(mobile.lastCaptureNodes.flatMap((n) => (n.range ? [[n.stable_id, n.range] as const] : [])));
      const treeEls: DeviceElement[] = mobile.lastInteractiveElements.map((e) => ({
        index: e.index, label: elementDisplayLabel(e), desc: e.content_desc ?? "", ident: e.resource_id, cls: e.class_name,
        frame: [e.bounds.left, e.bounds.top, e.bounds.right - e.bounds.left, e.bounds.bottom - e.bounds.top] as [number, number, number, number],
        ...(ranges.has(e.stable_id) ? { range: ranges.get(e.stable_id) } : {}),
      }));
      return mobile.androidOcrFallbackEls.length > 0 ? [...treeEls, ...mobile.androidOcrFallbackEls] : treeEls;
    };
    let pendingAndroidSettle: { seq: number; bundle: CaptureBundle } | null = null;
    let androidLastTap: ScreenTapOrigin | undefined;

    type AndroidScreenReadBack =
      | { kind: "read"; mismatch: TypeMismatch | null; view: ScreenView }
      | { kind: "unavailable"; error: string };

    async function androidScreenTypedMismatch(
      reader: ScreenReader,
      typed: string,
      appended: boolean,
      frame: ScreenBox | undefined,
      signal: AbortSignal | undefined,
    ): Promise<AndroidScreenReadBack> {
      let rawView: ScreenView;
      try {
        rawView = await readScreenWithApp(reader, signal, true);
      } catch (e) {
        if (signal?.aborted) throw e;
        const fallback = mobile.SCREEN_READ_FAILED_TEXT
          || "The screen could not be read from the screenshot just now. Read the screen again before you act on it.";
        return {
          kind: "unavailable",
          error: `could not verify typed text via screen read-back: ${fallback}`,
        };
      }
      const { mismatch, view } = verifyScreenTypedView({
        view: rawView,
        typed,
        appended,
        frame,
        lastTap: androidLastTap,
        fallbackSize: mobile.lastCaptureSize ?? { width: 0, height: 0 },
        lineTolerancePt: IOS_TYPED_LINE_PT,
      });
      await commitScreenRead(view);
      return { kind: "read", mismatch, view };
    }

    const androidTransport: InteractTransport<DeviceElement> = {
      platform: "android",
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
        const s = screenReaderNow()?.size() ?? mobile.lastCaptureSize;
        return s && s.width > 0 && s.height > 0 ? s : null;
      },
      backButton: () => null,
      canStopApp: config.device_shell,
      a11yEngine,
      keyboardGuard: () => keyboardGuard([...mobile.lastCaptureKeyboard, ...mobile.lastCaptureNodes], mobile.lastCaptureSize, mobile.keyboardHint),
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
        pendingAndroidSettle = null;
        if (await screenReaderFor(signal)) return;
        const waited = await postActionWait(verb, { ui: true }, signal);
        if (waited.bundle && !waited.aborted) {
          pendingAndroidSettle = { seq: mobile.readCacheSeq?.() ?? mobile.deviceMutationSeq, bundle: waited.bundle };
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
          const r = await chainUiRead("(scrape read)", signal, 0, false, false);
          if ("error" in r) throw new Error(r.error);
          const scrollsOn = readMode === "tree" || byokVision ? (r.area?.container ? r.area.anyForward : false) : undefined;
          return {
            text: r.tree,
            tree: r.tree,
            ...(r.area ? { area: { ...r.area } } : {}),
            ...(scrollsOn === false ? { cannotScrollDown: true as const } : {}),
            els: [],
            size: r.size ?? { width: 0, height: 0 },
            source: "tree",
            details: { rawElements: r.elements },
          };
        }
        const normProjection = normalizeReadProjection({ only: projection?.only, verbosity: projection?.verbosity });
        const captureOpts: CaptureOptions = {
          ui: true,
          ...(normProjection?.only ? { only: normProjection.only } : {}),
          ...(normProjection?.verbosity ? { verbosity: normProjection.verbosity } : {}),
        };
        const held = !normProjection && pendingAndroidSettle && pendingAndroidSettle.seq === (mobile.readCacheSeq?.() ?? mobile.deviceMutationSeq)
          ? pendingAndroidSettle.bundle
          : null;
        pendingAndroidSettle = null;
        const read: CaptureBundleResult = held ? { ok: true, bundle: held } : await captureUiViaSidecar(captureOpts, signal);
        if (!read.ok) throw new Error(read.error);
        const bundle = observational ? read.bundle : await chromeChecked(read.bundle, signal);
        await commitCaptureSideEffects(bundle);
        const text = raw && !afterAction
          ? androidScreenJson(bundle, captureOpts)
          : (await mobile.androidScreenWithOcr(bundle, captureOpts, signal)).text;
        const app = resolvedCaptureApp(bundle.nodes, bundle.package_name);
        return {
          text,
          tree: bundle.elements,
          els: androidDeviceEls(),
          size: mobile.lastCaptureSize ?? { width: 0, height: 0 },
          source: "tree",
          ...(app ? { app } : {}),
          ...(normProjection ? { projection: normProjection } : {}),
          settled: true,
        };
      },
      dispatch: async (req: InteractDispatchRequest, signal): Promise<InteractDispatchOutcome<DeviceElement>> => {
        const actionSeq = mobile.deviceMutationSeq;
        const dctx = dispatchContext.getStore();
        const gateLabel = dctx?.targetLabel || req.semanticLabel || req.element?.label;
        const gateParams = gateLabel ? { ...req.params, target: gateLabel } : undefined;
        if (req.verb === "tap") {
          const gesture = tapGestureParams(req.params);
          if ("error" in gesture) return { ok: false, error: gesture.error };
          const refusal = await tapGestureRefusal(gesture, signal);
          if (refusal) return { ok: false, error: refusal, details: { reason: "unsupported_tap_gesture" } };
          const drawnBefore = screenReaderNow()?.current()?.reads ?? [];
          const r = await dispatchTypedVerb("tap", req.params, signal, {
            timeoutMs: gesture.timeoutMs, deferPostDelay: true, alreadyBumpedSeq: actionSeq, gateParams,
            reply: req.reply, sendGateSkip: req.sendGateSkip,
          });
          androidLastTap = r.ok && typeof req.params.x === "number" && typeof req.params.y === "number"
            ? { x: req.params.x, y: req.params.y, before: drawnBefore }
            : undefined;
          return shellDispatchOutcome(r);
        }
        if (req.verb === "swipe") {
          androidLastTap = undefined;
          const mechanical = Boolean(req.raw && !req.capture && (req.reply || req.sendGateSkip === "mechanical"));
          const r = await dispatchTypedVerb("swipe", req.params, signal, {
            skipPostDelay: true,
            deferPostDelay: !req.plannedScroll && !mechanical,
            settle: req.capture || (!req.plannedScroll && !req.raw),
            reply: req.reply ?? req.plannedScroll,
            alreadyBumpedSeq: actionSeq,
            sendGateSkip: req.sendGateSkip,
          });
          return shellDispatchOutcome(r, r.ok && r.reply !== undefined ? { swipe: r.reply } : undefined);
        }
        if (req.verb === "type") {
          const text = String(req.params.text ?? "");
          const clearFirst = req.params.clear !== false;
          const fillEl = req.element ?? dctx?.fillElement;
          const fillSize = mobile.lastCaptureSize ?? mobile.interactEngine?.currentRead?.size ?? { width: 0, height: 0 };
          const fillPlaceable = !!fillEl
            && req.located?.by !== "checker"
            && hasValidFrame(fillEl.frame)
            && shownOn(fillEl, fillSize);
          const targetElement = fillPlaceable && fillEl.index != null
            ? mobile.lastInteractiveElements.find((e) => e.index === fillEl.index)
            : undefined;
          const typeBefore = mobile.lastInteractiveElements;
          const wireParams: Record<string, unknown> = {
            ...req.params,
            ...(targetElement ? textTargetParams(targetElement) : {}),
          };
          const r = await dispatchTypedVerb("type", wireParams, signal, {
            deferPostDelay: !targetElement, alreadyBumpedSeq: actionSeq, gateParams, sendGateSkip: req.sendGateSkip,
          });
          forgetTransferField(targetElement);
          if (req.raw && !req.capture) return shellDispatchOutcome(r);
          let timedOutButLanded = false;
          if (!r.ok && isTypeTimeout(r, signal)) {
            const t = await typeTimeoutReadBack(r, targetElement, text, signal, !clearFirst, typeBefore, targetElement?.text);
            if (t.landed) timedOutButLanded = true;
            else return { ok: false, error: t.error, details: { stage: "timeout", ...(t.mismatch ? { actual_length: t.mismatch.actual.length } : {}) } };
          } else if (!r.ok) {
            return { ok: false, error: r.error_message, ...(r.unsupported ? { unsupported: true } : {}) };
          }
          let inlineCapture: InteractScreenInput<DeviceElement> | undefined;
          if (targetElement && !timedOutButLanded) {
            const read: { field?: IndexedElement; cap?: CaptureShown; seq?: number } = {};
            let mismatch = await typedFieldMismatch(targetElement, text, signal, !clearFirst, typeBefore, read);
            if (mismatch !== null && clearFirst) mismatch = await retypeAndReadBack(mismatch, text, signal, {}, read, targetElement);
            if (mismatch === null && typedValueConfirmed(read.field, text, !clearFirst)) {
              noteTransferTyped(targetElement, text, !clearFirst, read.field);
            }
            if (mismatch !== null) {
              return { ok: false, error: typeMismatchMessage(mismatch), details: { stage: "read_back", actual_length: mismatch.actual.length } };
            }
            if (req.capture && read.cap && read.seq === mobile.deviceMutationSeq && mobile.deviceMutationSeq === actionSeq && !screenReaderNow()) {
              const app = resolvedCaptureApp(mobile.lastCaptureNodes);
              inlineCapture = {
                text: read.cap.shown,
                tree: mobile.lastCaptureSnapshot?.elements ?? "",
                els: androidDeviceEls(),
                size: mobile.lastCaptureSize ?? { width: 0, height: 0 },
                source: "tree",
                ...(app ? { app } : {}),
                settled: true,
                mutationSeq: actionSeq,
              };
            }
          } else if (!targetElement && !timedOutButLanded && !req.raw && text.trim().length > 0) {
            const reader = await screenReaderFor(signal);
            if (reader) {
              const frame: ScreenBox | undefined = fillPlaceable && fillEl
                ? { x: fillEl.frame[0], y: fillEl.frame[1], width: fillEl.frame[2], height: fillEl.frame[3] }
                : undefined;
              const first = await androidScreenTypedMismatch(reader, text, !clearFirst, frame, signal);
              let finalRead = first;
              if (first.kind === "read" && first.mismatch !== null && clearFirst) {
                const retry = await dispatchTypedVerb("type", { ...wireParams, clear: true }, signal, { gateParams, sendGateSkip: req.sendGateSkip });
                finalRead = retry.ok ? await androidScreenTypedMismatch(reader, text, false, frame, signal) : first;
                logTypeRetry(
                  "android",
                  first.mismatch,
                  finalRead.kind === "read" ? finalRead.mismatch : first.mismatch,
                  retry.ok ? (finalRead.kind === "unavailable" ? finalRead.error : undefined) : retry.error_message,
                );
              }
              if (finalRead.kind === "unavailable") {
                return {
                  ok: false,
                  error: finalRead.error,
                  details: { stage: "read_back", source: "screenshot", reason: "screen_unread" },
                };
              }
              if (finalRead.mismatch !== null) {
                return {
                  ok: false,
                  error: typeMismatchMessage(finalRead.mismatch),
                  details: { stage: "read_back", actual_length: finalRead.mismatch.actual.length },
                };
              }
              if (mobile.deviceMutationSeq === actionSeq) {
                const inlineApp = finalRead.view.app || observedForegroundApp() || undefined;
                const captured: InteractScreenInput<DeviceElement> = {
                  text: finalRead.view.text,
                  tree: finalRead.view.text,
                  els: finalRead.view.els as DeviceElement[],
                  size: finalRead.view.size,
                  source: "screen",
                  ...(inlineApp ? { app: inlineApp } : {}),
                  settled: true,
                  mutationSeq: actionSeq,
                  details: { source: "screenshot", element_count: finalRead.view.els.length, screenViewAt: finalRead.view.at },
                };
                if (req.capture) {
                  inlineCapture = captured;
                } else if (!req.raw) {
                  mobile.interactEngine?.adoptRead(captured, { settled: true });
                }
              }
            }
          }
          const literalNote = typedLiteralNote(text, targetElement);
          return {
            ok: true,
            ...(literalNote ? { details: { literal_note: literalNote.trim() } } : {}),
            ...(inlineCapture ? { settledCapture: inlineCapture } : {}),
          };
        }
        if (req.verb === "start_app") {
          androidLastTap = undefined;
          if (req.raw && !req.capture) {
            const r = await dispatchTypedVerb("start_app", req.params, signal, {
              deferPostDelay: true, alreadyBumpedSeq: actionSeq, sendGateSkip: req.sendGateSkip,
            });
            return shellDispatchOutcome(r);
          }
          const app = String(req.params.package ?? "");
          const activity = typeof req.params.activity === "string" ? req.params.activity : undefined;
          if (!PACKAGE_RE.test(app)) return { ok: false, error: `open_app: invalid Android package id '${app}'.` };
          if (activity !== undefined && !ACTIVITY_RE.test(activity)) return { ok: false, error: `open_app: invalid Android activity '${activity}'.` };
          const refusal = guessedLaunchRefusal(app);
          if (refusal) return { ok: false, error: refusal, details: { reason: "guessed_id" } };
          const r = await dispatchTypedVerb("start_app", req.params, signal, {
            deferPostDelay: true, alreadyBumpedSeq: actionSeq, sendGateSkip: req.sendGateSkip,
          });
          if (!r.ok) {
            noteLaunchFailure(r.error_message);
            return { ok: false, error: `${r.error_message}${openAppFailureHint}`, ...(r.unsupported ? { unsupported: true } : {}) };
          }
          return { ok: true };
        }
        if (req.verb === "stop_app" || req.verb === "kill") {
          androidLastTap = undefined;
          const r = await dispatchTypedVerb(req.verb, req.params, signal, {
            skipPostDelay: true, settle: false, alreadyBumpedSeq: actionSeq, reply: req.reply, sendGateSkip: req.sendGateSkip,
          });
          return shellDispatchOutcome(r);
        }
        if (req.verb === "home" && req.raw && !req.capture) {
          androidLastTap = undefined;
          const r = await dispatchTypedVerb("home", req.params, signal, {
            skipPostDelay: true, alreadyBumpedSeq: actionSeq, reply: req.reply, sendGateSkip: req.sendGateSkip,
          });
          return shellDispatchOutcome(r);
        }
        if (req.verb === "back" && req.raw && !req.capture) {
          androidLastTap = undefined;
          const r = await dispatchTypedVerb("back", req.params, signal, {
            deferPostDelay: true, settle: false, alreadyBumpedSeq: actionSeq, reply: req.reply, sendGateSkip: req.sendGateSkip,
          });
          return shellDispatchOutcome(r);
        }
        androidLastTap = undefined;
        const keyCode = typeof req.params.keyCode === "number" ? req.params.keyCode : undefined;
        const submits = keyCode === 66 || keyCode === 84;
        const r = await dispatchTypedVerb(req.verb, req.params, signal, {
          deferPostDelay: true, ...(submits ? { settle: false } : {}), alreadyBumpedSeq: actionSeq, gateParams,
          reply: req.reply, sendGateSkip: req.sendGateSkip,
        });
        return shellDispatchOutcome(r);
      },
    };
    mobile.activeTransport = androidTransport;
    registerDeviceMode(
      deviceScriptHooks(
        "android",
        interactEngine,
        () => mobile.lastCaptureSize ?? { width: 0, height: 0 },
        androidDeviceEls,
        () => null,
        () => (readIsCurrent() ? mobile.lastCaptureSnapshot?.elements ?? "" : ""),
        async (signal) => {
          const r = await uiStateResult({ ui: true }, signal);
          const text = (r.content ?? []).flatMap((c) => (c.type === "text" ? [c.text ?? ""] : [])).join("\n");
          if ((r.details as { error?: unknown } | undefined)?.error === true) {
            throw new Error(egress.project(text).slice(0, 200) || "the screen could not be read");
          }
          const app = resolvedCaptureApp(mobile.lastCaptureNodes);
          return { els: androidDeviceEls(), text, ...(app ? { app } : {}) };
        },
      ),
      androidDeviceEls,
    );
  }
}
