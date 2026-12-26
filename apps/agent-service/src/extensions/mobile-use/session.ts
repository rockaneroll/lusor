import type { ExtensionAPI, ExtensionContext, SessionEntry, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Model, Usage } from "@earendil-works/pi-ai/compat";
import { db, dbConfigured } from "../../db.js";
import { Type, type TSchema } from "typebox";
import { AsyncLocalStorage } from "node:async_hooks";
import { modelProvider, type TokenRate } from "../../model-provider.js";
import type { StructuredNode } from "@lusor/format";
import { loadFileVault, vaultFactory, type CredentialVault } from "../../credential-vault.js";
import type { SaveRead } from "../../save-secret.js";
import {
  createEgress, EGRESS_FAILED, type EgressKeep, type EgressShape, registerSessionEgress,
  unregisterSessionEgress,
} from "@lusor/local/egress";
import { PHONE_MAY_BE_DOWN, phoneServices, RESTART_NOT_AVAILABLE, type PhoneRestartResult } from "../../phone-services.js";
import { sessionChannel } from "../../session-channel.js";
import {
  extract as extractRaw, judge as judgeRaw, judgeMode, type JudgeImage, type JudgeResult, type JudgeUsage,
  type JudgeUsageSink,
} from "@lusor/local/judge";
import { judgeSettings } from "@lusor/local/judge-config";
import { formClosed } from "@lusor/local/transfer-readback";
import type { ScreenshotSink } from "../../analytics.js";
import {
  ASK_HUMAN_WAIT_MS, DONE_CHECK_FRAME_FETCH_MS, newScreenTrail, recordScreen, SCREEN_TRAIL_ENTRY,
} from "@lusor/local/judge-steering";
import type { WebRows } from "@lusor/local/offscreen-rows";
import { cut, ElementIds, headingOf, renderWithIds, RESTART_NOTE, type IdAnnotation } from "@lusor/local/element-ids";
import { DeviceClockRead } from "@lusor/local/device-clock";
import type { RowWatch } from "../../row-control.js";
import { leanIosTree } from "@lusor/local/ios-lean-tree";
import { jevConfigProblem } from "@lusor/local/jev";
import type { JevImage, JevQuestion, JevText } from "@lusor/local/checker";
import { jevAskThrough } from "@lusor/local/jev-egress";
import { meteredSettled } from "@lusor/local/metered";
import { observedRoute, resolveDeviceProfile, revalidating, type DeviceProfile } from "@lusor/local/interact-core";
import { bindInterruptionClear } from "@lusor/local/interruption";
import type { InteractDispatchOutcome, InteractTransport } from "@lusor/local/interact-engine";
import { deviceNamespace, scriptKeyOf, type DeviceElement, type DeviceRuns } from "../device-tools.js";
import type { RunnerReceipt } from "../../interact-code.js";
import { hasScreenReaderProvider } from "../../screen-reader.js";
import type { ByokRead } from "../../byok-vision.js";
import { turnEnding } from "../../scrape.js";
import { artifactStore } from "../../artifact-store.js";
import { FieldCheck, SourceCorpus, type FieldChecker } from "../../field-check.js";
import { randomBytes } from "node:crypto";
import { screenIdentity, type RawScreen, type ScreenIdentity } from "@lusor/local/screen-identity";
import { sendAppMap } from "../../app-map.js";
import { AppMapRecorder } from "@lusor/local/app-map";
import type { KeyboardHint } from "@lusor/local/keyboard-rect";
import type { IosMap } from "@lusor/local/crawl-tool";
import type { ListingView } from "@lusor/local/listing-tree";
import { ReadEvidence } from "@lusor/local/row-grounding";
import type { ListIdentity, ScrollResolver } from "@lusor/local/scroll-signal";
import { EDITABLE, fastScreen } from "@lusor/local/tap-pick";
import { RepeatCycleDetector, screenFingerprint, type RepeatVerdict } from "@lusor/local/repeat-cycle";
import { CHAIN_UI_STATE_PREFIX } from "@lusor/local/chain-target";
import { buildFailedCallJudgeInput, cleanTask, withoutBindingNote, ERROR_TEXT, treeOf, type JudgeStep } from "@lusor/local/failed-call-judge";
import { QuestionGuard } from "@lusor/local/question-guard";
import {
  promptTask as typedTaskOf, refusalText, TypedTaskCheck, type Args as TypedTaskArgs,
  type Fire as TypedTaskFire, type Ui as TypedTaskUi,
} from "@lusor/local/typed-task";
import { TypedProvenance } from "@lusor/local/typed-provenance";
import { foregroundId, type FrameFailureReason } from "@lusor/local/device-driver";
import { TREE_READS_NO_PICTURE, type ReadEvent, type ReadKind } from "@lusor/local/read-gate";
import { createGuardedPhoneDriver } from "../../device-driver-factory.js";
import { mapShotImage } from "../../map-shot.js";
import {
  ANDROID_LOCK_CHECK, isSystemSurface, nodesHaveSystemUi, parseAndroidLockScreenAnswer,
  SCREENSHOT_EXPOSURE_ERROR, SEND_CHECKED_TOOLS, SYSTEM_UI,
  type AndroidLockJudgment, type GuardedPhoneDriver, type ScreenActionRequest,
} from "../../screen-guard.js";
import { createReadPolicy } from "../../read-policy.js";
import { sessionReadMode, frameTrackerOn, readEnvironment } from "./environment.js";
import {
  CALLER_APPS, taskNamesApp, TASK_APP_ENTRY, TASK_START_ENTRY, journalHasSecretExposure,
  TYPED_SECRET_ENTRY, TYPED_SECRET_DATA, journalNumbers, COMPLETION_PROTOCOL, COMPLETION_MODEL_NUMBERS,
  COMPLETION_MODEL_KEYS, typedTaskHash, TYPED_TASK_ONCE_ENTRY, buildMemoryEntries,
} from "./journal.js";
import { type ShellCommandResult, createDispatch } from "./dispatch.js";
import {
  getPendingFailure, notePendingFailure, getAwakeableOutcome, forgetMechanicalRunners, resolveAwakeableRaw,
  rejectAwakeableRaw, appMapFlushes, noteAwakeableOutcome, type PartialOutput, recordingFinalized,
} from "./registry.js";
import {
  DEVICE_SNAPSHOT_TOOL, CODEMODE_SCRIPT_TOOLS, DEVICE_MUTATING_TOOLS, DEVICE_TOOL_SET, namingReadTool,
  DEVICE_SCRIPT_ONLY_TOOLS, TOOL_SNIPPETS, setWatchVideoAvailable, setPicturesBlocked,
} from "./prompt.js";
import { normalizeMobileUseArgs, normalizeCapture, ProgressField, type ProgressFieldInput } from "./arguments.js";
import type {
  RestoredState, ExtractState, MemoryState, DoneState, ProgressLedgerState,
  CompletionResult, MobileUseExtensionOptions,
} from "./contracts.js";
import { type IndexedElement, type ScrollArea, scrollAreaFromNodes } from "./elements.js";
import { type FocusNode, createTyping } from "./typing.js";
import { customerKeyUsage, estimateUsageCost, poolCapMinutes } from "./costs.js";
import { asPlainRecord } from "./answers.js";
import { type ReplayCaptureReservation, registerStartup } from "./startup.js";
import type { ModelUpstreamFailureClass } from "./recovery.js";
import { type CaptureBundle, type CaptureBundleResult, createCapture } from "./capture.js";
import { createRecording } from "./recording.js";
import { createRedaction } from "./redaction.js";
import { createSendGate } from "./send.js";
import { createProgress } from "./progress.js";
import { createActivity } from "./activity.js";
import { registerLifecycle } from "./lifecycle.js";
import { createScreenReads } from "./screen.js";
import { createDeviceHooks } from "./device.js";
import { registerEngine } from "./engine.js";
import { registerRestore } from "./restore.js";
import { registerAgentEnd } from "./agent-end.js";
import { registerToolEvents } from "./tool-events.js";
import { createScrape } from "./scrape.js";
import { createInteract } from "./interact.js";
import { createReplay } from "./replay.js";
import { createSettle } from "./settle.js";
import { registerUtilityTools } from "./utility-tools.js";
import { registerHumanTools } from "./human.js";
import { registerDone } from "./completion.js";
import { registerAndroid } from "./android.js";
import { registerIos, type IosReadHold } from "./ios.js";
import { registerImageCheck } from "./image-check.js";
import { registerVideoWatch } from "./video-watch.js";
import { registerPersistence } from "./persistence.js";

interface ScrollSize { width: number; height: number }

export type PhoneOffline = { code: "phone_offline"; message: string };

export const PICTURE_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "phone_screenshot",
  "screenshot",
  "check_image",
  "watch_video",
]);

export const TREE_DOWNGRADE_NOTICE =
  "Live screen pictures became unavailable on this phone, so this session switched to tree-only reads. " +
  "phone_screenshot and other picture-only tools are unavailable; use phone_snapshot and tree selectors (ref, text, desc, or res) instead.";

export interface ChainRead {
  tree: string;
  elements: IndexedElement[];
  summary: string;
  size?: ScrollSize;
  area?: ScrollArea;
  bundle?: CaptureBundle;
}

export function createMobileUseExtension(
  sessionEnv: Record<string, string | undefined> = {},
  {
    catalogInstaller, stopSignal, onBilledGeneration, screenshotSink, piRetriesModel,
    systemProbeJudge, deviceDriver, transcript, requestAudit, startupUsage, sessionStartedAt,
    sendCheckModel,
  }: MobileUseExtensionOptions = {},
) {
  return async function mobileUseExtension(pi: ExtensionAPI) {
    const environment = readEnvironment(sessionEnv);
    const { env, config, console } = environment;

    let vault: CredentialVault | null = null;
    {
      const credentialsFile = env("MOBILE_USE_CREDENTIALS_FILE") ?? "";
      if (credentialsFile) {
        vault = loadFileVault(credentialsFile);
      } else {
        vault = await vaultFactory()?.({
          apiBaseUrl: config.api_base_url,
          internalApiToken: config.internal_api_token,
          sessionId: config.session_id,
        }) ?? null;
        config.request_secret_enabled = vault !== null;
      }
      config.vault_secret_ids = vault?.list() ?? [];
      config.vault_enabled = vault !== null;
      config.save_secret_enabled = typeof vault?.save === "function"
        && ["1", "true"].includes((env("MOBILE_USE_SAVE_SECRET") ?? "").toLowerCase());
      if (vault) {
        console.info(
          `[mobile-use] credential vault attached ` +
            `(${config.vault_secret_ids.length} secret id(s))`,
        );
      }
    }
    await createSession(pi, environment, vault, {
      catalogInstaller, stopSignal, onBilledGeneration, screenshotSink, piRetriesModel,
      systemProbeJudge, deviceDriver, transcript, requestAudit, startupUsage, sessionStartedAt,
      sendCheckModel,
    });
  };
}

export interface MobileSession extends Awaited<ReturnType<typeof createSession>> {}

async function createSession(
  pi: ExtensionAPI,
  environment: ReturnType<typeof readEnvironment>,
  vault: CredentialVault | null,
  {
    catalogInstaller, stopSignal, onBilledGeneration, screenshotSink, piRetriesModel, systemProbeJudge,
    deviceDriver, transcript, requestAudit, startupUsage, sessionStartedAt: openedAt,
    sendCheckModel,
  }: MobileUseExtensionOptions,
) {
  const {
    env, config, console, scrapeSpec, modelFreeTurn, logging, envFlagSession, crawlSpec, videoCrawl,
    systemScrape, interactTurn, interactCodeRun, a11yEngine, a11yKeyRefusal, interactDirectRun,
    interactUrlRun, interactFormats, aiBilled, popupAnswers,
  } = environment;

  bindInterruptionClear(popupAnswers, {
    seq: () => deviceMutationSeq,
    blocked: () => screenshotsBlocked(),
  });

  const mechanicalRun = scrapeSpec !== null || modelFreeTurn;
  const readMode = sessionReadMode(config.platform, env("MOBILE_USE_READ_MODE"), mechanicalRun);
  const readPolicy = createReadPolicy(readMode, config.platform, true,
    { actions: () => deviceMutationSeq, foregroundApp: (signal) => foregroundAnswer(signal) });
  const byokVision = !hasScreenReaderProvider() && jevConfigProblem() !== null && readMode !== "tree";
  const byokScreen = byokVision && readMode === "screen";
  const byokRead: ByokRead | null = byokScreen ? "screen" : byokVision ? "hybrid" : null;
  const knownApp = () => readPolicy.front.app;
  const knowApp = (id: string, observed = false): void => readPolicy.know(id, observed);
  const reads: Record<ReadKind, number> = { tree: 0, picture: 0 };
  const noteRead = (read: ReadEvent) => {
    reads[read.kind]++;
    console.info(`[read] ${JSON.stringify({ session_id: config.session_id, ...read })}`);
  };
  const SHELL_NAV_COMMAND_RE =
    /(?:^|\s)(?:am\s+(?:start|force-stop)|input\s+keyevent\s+(?:3|4|187|KEYCODE_HOME|KEYCODE_BACK|KEYCODE_APP_SWITCH))\b/i;
  const rawDriver: GuardedPhoneDriver = createGuardedPhoneDriver(
    {
      deviceDriver,
      deviceApiUrl: config.device_api_url,
      deviceId: config.device_id,
      platform: config.platform,
      internalApiToken: config.internal_api_token,
    },
    {
      platform: config.platform,
      sessionId: config.session_id,
      ownAndroid: Boolean(config.own_android),
      deviceShell: Boolean(config.device_shell),
      mechanicalRun,
      byokVision,
      byokScreen,
      readModeFor: (read, signal) => (read.kind === "tree" ? readPolicy.treeMode(signal) : readPolicy.modeNow()),
      baseReadMode: () => readPolicy.base,
      onRead: noteRead,
      screenshotsBlocked: () => screenshotsBlocked(),
      isCurrentScreenSystemUi: () => currentTreeSystemUi || readPolicy.observedApp() === SYSTEM_UI,
      canJudgeLockScreen: () =>
        sessionCheckerProblem() === null && readPolicy.modeNow() !== "tree" && !screenshotsBlocked(),
      judgeLockScreen: async (shot, signal): Promise<AndroidLockJudgment> => {
        if (sessionCheckerProblem() !== null || readPolicy.modeNow() === "tree" || screenshotsBlocked()) {
          return "uncertain";
        }
        const resized = await mapShotImage(Buffer.from(shot.data, "base64"));
        if (!resized || screenshotsBlocked()) return "uncertain";
        const answers = await jevAskEgress(
          "lock-check: android lock screen",
          { screen: resized },
          { screen: ANDROID_LOCK_CHECK },
          {
            signal,
            onUsage: onJudgeUsage,
            logFields: { session_id: config.session_id },
            mayDispatch: () => !screenshotsBlocked(),
          },
        );
        return parseAndroidLockScreenAnswer(answers);
      },
      foregroundNow: (signal) => foregroundNow(signal),
      askForeground: (signal) => readPolicy.ask(signal),
      knownApp,
      hasTaskApp: (app) => taskApps.has(app),
      maybeAcceptTaskStartApp: (app) => {
        if (taskStart?.seq === deviceMutationSeq && !CALLER_APPS.has(app) && taskNamesApp(taskStart.task, app)) {
          addTaskApp(app);
          console.info(`[foreign-app] ${JSON.stringify({ session_id: config.session_id, named_at_start: app })}`);
        }
      },
      reopenApp: () => reopenApp,
      sendGateActive: () => !mechanicalRun && Boolean(judgeTask) && judgeMode("SEND_CHECK") !== "off",
      currentToolCallId: () => toolCallContext.getStore(),
      sendLike: (verb, params, tree) => sendLike(verb, params, tree),
      refuseByokSend: () => refuseSend("error"),
      hostedSendGate: (verb, params, signal) => hostedSendGate(verb, params, signal),
      noteDeviceAnswer: () => noteDeviceAnswer(),
    },
  );
  function wrapNavActionRequest<T extends ScreenActionRequest>(req: T): T {
    if (!hasArmedSendOverride()) return req;
    if (req.kind === "dispatch") {
      const origBeforeSend = req.beforeSend;
      return {
        ...req,
        beforeSend: async () => {
          revokeSendOverrideIfNavigated({ verb: req.verb, params: req.dispatchParams ?? req.params });
          if (origBeforeSend) await origBeforeSend();
        },
      };
    }
    if (req.kind === "open_intent") {
      const origBeforeSend = req.beforeSend;
      return {
        ...req,
        beforeSend: async () => {
          revokeSendOverrideIfNavigated({ verb: "open_app" });
          if (origBeforeSend) await origBeforeSend();
        },
      };
    }
    if (req.kind === "shell" && SHELL_NAV_COMMAND_RE.test(req.command)) {
      const origBeforeSend = req.beforeSend;
      return {
        ...req,
        beforeSend: async () => {
          revokeSendOverrideIfNavigated({ verb: "open_app" });
          if (origBeforeSend) await origBeforeSend();
        },
      };
    }
    return req;
  }
  const driver: GuardedPhoneDriver = {
    ...rawDriver,
    guardedScreenAction: ((req: ScreenActionRequest) =>
      rawDriver.guardedScreenAction(wrapNavActionRequest(req) as never)) as GuardedPhoneDriver["guardedScreenAction"],
  };
  async function launching<R>(app: string, launch: () => Promise<R>, launched: (r: R) => boolean): Promise<R> {
    const before = readPolicy.front;
    knowApp(app);
    const r = await launch();
    if (launched(r)) knowApp(app);
    else readPolicy.front = before;
    return r;
  }

  const taskApps = new Set<string>();
  let reopenApp = "";
  const addTaskApp = (app: string): void => {
    if (taskApps.has(app)) return;
    taskApps.add(app);
    if (config.own_android && config.session_id) {
      journal(TASK_APP_ENTRY, { session_id: config.session_id, device_id: config.device_id, app });
    }
  };
  const seedTaskApps = (entries: readonly SessionEntry[]): void => {
    if (!config.own_android || !config.session_id) return;
    for (const e of entries) {
      if (e.type !== "custom" || (e.customType !== TASK_APP_ENTRY && e.customType !== TASK_START_ENTRY)) continue;
      const d = (e as { data?: { session_id?: unknown; device_id?: unknown; app?: unknown } }).data;
      if (d?.session_id !== config.session_id || d.device_id !== config.device_id) continue;
      taskStarted = true;
      if (e.customType === TASK_APP_ENTRY && typeof d.app === "string" && d.app) {
        taskApps.add(d.app);
        reopenApp = d.app;
      }
    }
  };
  let taskStarted = false;
  let taskStart: { task: string; seq: number } | null = null;
  const startTask = (task: string): void => {
    taskStart = null;
    if (taskStarted || !config.own_android || !config.session_id) return;
    taskStarted = true;
    taskStart = { task, seq: deviceMutationSeq };
    journal(TASK_START_ENTRY, { session_id: config.session_id, device_id: config.device_id });
  };
  let lastNamed = "";
  let broughtBy: { before: string; launched?: string } | null = null;
  function named(id: string, armed: typeof broughtBy): void {
    const early = armed?.launched !== undefined && id === armed.before && id !== armed.launched;
    if (armed && armed === broughtBy && !early) {
      broughtBy = null;
      if (id !== armed.before && !isSystemSurface(id) && !taskApps.has(id)) {
        addTaskApp(id);
        console.info(`[foreign-app] ${JSON.stringify({ session_id: config.session_id, brought_forward: id, before: armed.before })}`);
      }
    }
    lastNamed = id;
  }
  async function foregroundAnswer(signal?: AbortSignal): Promise<Awaited<ReturnType<typeof driver.foregroundApp>>> {
    const at = deviceMutationSeq, armed = broughtBy;
    const answer = await driver.foregroundApp(signal);
    const id = foregroundId(answer);
    if (config.own_android && id && at === deviceMutationSeq) named(id, armed);
    return answer;
  }
  const FOREGROUND_READ_MS = 2_000;
  async function foregroundAnswerNow(signal?: AbortSignal): Promise<Awaited<ReturnType<typeof driver.foregroundApp>>> {
    const deadline = AbortSignal.timeout(FOREGROUND_READ_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FOREGROUND_READ_MS); });
    try {
      return await Promise.race([readPolicy.ask(signal ? AbortSignal.any([signal, deadline]) : deadline), late]);
    } catch (e) {
      if (signal?.aborted) throw e;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  async function foregroundNow(signal?: AbortSignal): Promise<string> {
    return foregroundId(await foregroundAnswerNow(signal));
  }
  const LAUNCH_FRONT_READS = 4;
  async function launchAnswer(signal?: AbortSignal): Promise<void> {
    const launch = broughtBy;
    if (!launch?.launched || !config.own_android || !config.device_shell || mechanicalRun) return;
    const deadline = AbortSignal.timeout(FOREGROUND_READ_MS);
    const bound = signal ? AbortSignal.any([signal, deadline]) : deadline;
    for (let i = 0; i < LAUNCH_FRONT_READS && broughtBy === launch && !bound.aborted; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, FOREGROUND_READ_MS / LAUNCH_FRONT_READS));
      await foregroundNow(bound).catch(() => "");
    }
  }
  const midRunGraceSecs = 120;
  const phonePollMs = 3_000;
  const PHONE_RECONNECTED = "The phone disconnected and has reconnected, so this action may not have run. Read the screen before acting again.";
  const PHONE_DROP_STATUSES = new Set([404, 503, 504]);
  let phoneOffline: PhoneOffline | undefined;
  const sessionAbort = new AbortController();
  const runStopSignal: AbortSignal = stopSignal
    ? AbortSignal.any([stopSignal, sessionAbort.signal])
    : sessionAbort.signal;

  const INJECTION_EXCEPTION = "injectInputEvent failed";
  const INJECTION_FAILURES_BEFORE_RESTART = 3;
  const INJECTED_VERBS = new Set(["tap", "swipe", "type", "key", "clear", "back", "home", "recent", "recents"]);
  let injectionFailures = 0;
  let injectionRestartUsed = false;
  async function recoverFromInjectionFailures(verb: string, result: ShellCommandResult, signal?: AbortSignal): Promise<ShellCommandResult> {
    if (config.platform !== "android" || !INJECTED_VERBS.has(verb)) return result;
    if (result.ok || result.stderr !== INJECTION_EXCEPTION) {
      injectionFailures = 0;
      return result;
    }
    if (++injectionFailures < INJECTION_FAILURES_BEFORE_RESTART || injectionRestartUsed || config.own_android) return result;
    injectionRestartUsed = true;
    const failures = injectionFailures;
    injectionFailures = 0;
    const stop = signal && stopSignal ? AbortSignal.any([signal, stopSignal]) : signal ?? stopSignal;
    const restart = await restartThisPhone(stop);
    console.warn(`[input-recovery] ${JSON.stringify({ session_id: config.session_id, device_id: config.device_id, verb, failures,
      restarted: restart.ok, ...(restart.ok ? { seconds: restart.seconds } : { reason: restart.code }) })}`);
    const lead = `${result.error_message}: the phone stopped taking input (${failures} inputs in a row failed)`;
    if (restart.ok) {
      return { ...result, error_message: `${lead}, so Lusor restarted it once and it is back after ${restart.seconds} s. This ` +
        "action was not done, and apps that were open are closed. Read the screen, then carry on with the task from there." };
    }
    return { ...result, error_message: `${lead}, and Lusor's automatic restart did not bring it back: ${restart.message}` };
  }
  async function waitForPhone(signal?: AbortSignal): Promise<PhoneOffline | "reconnected" | undefined> {
    if (config.deviceless || !driver.hasPresence) return;
    if (phoneOffline) return phoneOffline;
    const stop = signal && stopSignal ? AbortSignal.any([signal, stopSignal]) : signal ?? stopSignal;
    const deadline = Date.now() + midRunGraceSecs * 1_000;
    let seen = await driver.presence(stop);
    if (stop?.aborted || typeof seen !== "number") return;
    for (;;) {
      if (seen === "connected") return "reconnected";
      const left = deadline - Date.now();
      if ((seen !== null && seen >= midRunGraceSecs) || left <= 0) break;
      if (await sleepWithAbort(Math.min(phonePollMs, left), stop)) return;
      const budget = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
      seen = await driver.presence(stop ? AbortSignal.any([stop, budget]) : budget);
      if (stop?.aborted) return;
    }
    phoneOffline = { code: "phone_offline", message: "Your phone went offline during the task. Reconnect it and try again." };
    sessionAbort.abort(phoneOffline);
    const id = config.completion_awakeable_id;
    if (id && !awakeableResolved && !getPendingFailure(id)) {
      notePendingFailure(id, { message: phoneOffline.message, failureClass: phoneOffline.code });
    }
    return phoneOffline;
  }

  type StreamStop = { readonly code: "stream_unavailable"; readonly message: string };
  const STREAM_STOP: StreamStop = { code: "stream_unavailable", message: "The task stopped because the phone's screen stream isn't reaching us right now (a problem on our side). Nothing on your phone needs to change. Please try again later." };
  const IOS_NO_STREAM_STOP: StreamStop = { code: "stream_unavailable", message: "The task stopped because your iPhone's screen stream isn't reaching Lusor right now. Reconnect your iPhone or restart the Lusor app and try again." };
  let streamStop: StreamStop | undefined;
  const streamDown = { misses: 0, sinceMs: 0 };
  const STREAM_MISS_BACKOFF_MS = [250, 500];
  const STREAM_DOWN_MS = 30_000;
  let streamFloorTimer: ReturnType<typeof setTimeout> | undefined;
  function noteStreamMiss(): number | undefined {
    if (config.deviceless) return undefined;
    if (streamDown.misses++ === 0) streamDown.sinceMs = Date.now();
    const backoffMs = STREAM_MISS_BACKOFF_MS[streamDown.misses - 1];
    if (backoffMs === undefined && !streamFloorTimer && !doneState.completed) {
      const leftMs = streamDown.sinceMs + STREAM_DOWN_MS - Date.now();
      if (leftMs <= 0) stopForStream();
      else {
        streamFloorTimer = setTimeout(() => stopForStream(), leftMs);
        streamFloorTimer.unref();
      }
    }
    return backoffMs;
  }
  function noteStreamFrame(): void {
    streamDown.misses = 0;
    clearTimeout(streamFloorTimer);
    streamFloorTimer = undefined;
  }
  let pictureMissed = false;
  const treeAnswers = (signal: AbortSignal): Promise<boolean> => doneState.completed
    ? Promise.resolve(false)
    : config.platform === "ios"
    ? (iosMap ? iosMap.read(AbortSignal.any([signal, AbortSignal.timeout(10_000)])).then((r) => !("error" in r) && Boolean(r.tree?.trim()), () => false) : Promise.resolve(false))
    : driver.guardedScreenRead({ kind: "capture", request: { captureType: "sidecar_get_ui_state", sessionId: config.session_id }, signal })
      .then((r) => r.answered && !r.reply.error && Boolean(r.reply.nodes?.length || r.reply.elements), () => false);
  let picturesGone = false;
  const picturesDisabled = (): boolean => readMode === "tree" || picturesGone;
  if (readMode === "tree") setPicturesBlocked(config, true);
  let pendingTreeDowngradeNotice: string | null = null;
  function streamPicturesGone(reason: string): void {
    if (mechanicalRun || !readPolicy.pictureGone()) return;
    picturesGone = true;
    pictureMissed = false;
    pendingTreeDowngradeNotice = TREE_DOWNGRADE_NOTICE;
    setWatchVideoAvailable(config, false);
    setPicturesBlocked(config, true);
    noteStreamFrame();
    const active = typeof pi.getActiveTools === "function" ? pi.getActiveTools() : [];
    if (active.length > 0 && typeof pi.setActiveTools === "function") {
      const next = active.filter((name) => !PICTURE_ONLY_TOOLS.has(name));
      if (next.length !== active.length) pi.setActiveTools(next);
    }
    console.info(`[stream-frame] ${JSON.stringify({ session_id: config.session_id, switched: "tree", reason })}`);
  }
  const servedFromTreeFor = new Set<string>();
  function servedFromTree(miss: string, reason?: FrameFailureReason): boolean {
    if (!config.own_android || mechanicalRun || readPolicy.base !== "hybrid" || reason === "never_started") return false;
    readPolicy.pictureMissed();
    pictureMissed = true;
    noteStreamFrame();
    if (!servedFromTreeFor.has(miss)) {
      servedFromTreeFor.add(miss);
      console.info(`[stream-frame] ${JSON.stringify({ session_id: config.session_id, served: "tree", reason: miss })}`);
    }
    return true;
  }
  let abortRun: (() => void) | undefined;
  const scrapeStreamStop = new AbortController();
  function stopForStream(stop: StreamStop = STREAM_STOP): void {
    const id = config.completion_awakeable_id;
    if (config.deviceless || streamStop || (modelFreeTurn && stop === STREAM_STOP) || stopSignal?.aborted || doneState.completed || awakeableResolved || (id && getAwakeableOutcome(id))) return;
    streamStop = stop;
    sessionAbort.abort(stop);
    console.warn(`[stream-frame] ${JSON.stringify({ session_id: config.session_id, stopped: streamStop.code, ...(stop === IOS_NO_STREAM_STOP ? { reason: "ios_never_started" } : {}) })}`);
    if (modelFreeTurn) return;
    if (scrapeSpec) return scrapeStreamStop.abort();
    if (id && !getPendingFailure(id)) {
      notePendingFailure(id, { message: streamStop.message, failureClass: streamStop.code });
    }
    void deliverPendingFailure().then(() => {
      if (stopSignal?.aborted) return;
      try { abortRun?.(); } catch (e) { console.warn("[stream-frame] the run had already ended:", e); }
    });
  }

  const mobile = sessionBindings();

  const {
    recordingControlTimeoutMs, requestTerminalVideoStop, writeRecordingMarker, stopVideoRecording,
    parkedReservationState, stopVideoRecordingAtTerminal, recordingStartedAt, sessionStartedAt, recordingBudgetDeadlineMs,
    readRecordingStopReason, resumeVideoRecordingAfterRestart,
  } = createRecording(mobile);

  let sessionHasSecrets = false;
  let replayCaptureClosing = false;
  const screenshotsBlocked = () => replayCaptureClosing;
  const screenshotExposureError = SCREENSHOT_EXPOSURE_ERROR;
  const screenshotExposureResult = () => ({
    content: [{ type: "text" as const, text: screenshotExposureError }],
    details: { error: true, reason: "screenshot_secret_exposure" },
  });
  const replayCaptureEnabled = () => config.replay_capture && !screenshotsBlocked();
  try {
    screenshotSink?.gate(() => !screenshotsBlocked());
  } catch {}
  const offerScreenshot = (shot: Parameters<ScreenshotSink["capture"]>[0]) => {
    if (!screenshotSink || screenshotsBlocked()) return;
    try {
      screenshotSink.capture(shot);
    } catch {}
  };
  const suppressReplayForSessionSecret = (reason: string) => {
    if (sessionHasSecrets) return;
    sessionHasSecrets = true;
    if (config.replay_capture) {
      console.warn(
        `[mobile-use] replay auto-capture suppressed; ${reason}`,
      );
    }
  };
  const restoreReplayGateFromJournal = (entries: ReadonlyArray<SessionEntry>): boolean => {
    const exposed = journalHasSecretExposure(entries);
    if (exposed) {
      suppressReplayForSessionSecret("journaled secret exposure restored on resume");
    }
    return exposed;
  };

  const typedSecretValues = new Map<string, string>();
  const egress = createEgress(() => typedSecretValues);
  const jevAskEgress: ReturnType<typeof jevAskThrough> = readMode === "tree"
    ? () => Promise.reject(new Error(TREE_READS_NO_PICTURE))
    : jevAskThrough(egress, () => noteRead({ mode: readPolicy.modeNow(), kind: "picture", op: "jev" }));
  const jevAskTextRaw = jevAskThrough(egress);
  const jevAskTextEgress = (
    purpose: string,
    state: JevText,
    questions: Record<string, JevQuestion>,
    opts: Parameters<ReturnType<typeof jevAskThrough>>[3],
  ) => jevAskTextRaw(purpose, state, questions, opts);
  const sessionCheckerProblem = (): string | null => readPolicy.base === "tree" ? TREE_READS_NO_PICTURE : jevConfigProblem();
  const sessionLocates = (): boolean => sessionCheckerProblem() === null && readPolicy.modeNow() !== "tree";
  /** scrubDeep with a caller-chosen fail-closed value: pi swallows a hook error and would ship the original. */
  const egressDeep = <T,>(value: T, failClosed: T, shape?: EgressShape, keep?: EgressKeep, numbers?: EgressKeep, keys?: EgressKeep): T => {
    try { return egress.scrubDeep(value, shape, keep, numbers, keys); } catch (error) {
      console.error("[mobile-use] egress filter failed, value withheld:", error instanceof Error ? error.message : String(error));
      return failClosed;
    }
  };
  const journal = (type: string, data?: unknown) => pi.appendEntry(type, egressDeep(data, { egress_error: true }, undefined, type === TYPED_SECRET_ENTRY ? TYPED_SECRET_DATA : undefined, journalNumbers(type, data)));
  logging.scrubLog = (value) => egress.scrubDeep(value);
  screenshotSink?.redactWith?.((value) => egress.scrubDeep(value));
  registerSessionEgress(config.session_id, egress);
  pi.on("session_shutdown", () => { unregisterSessionEgress(config.session_id); forgetMechanicalRunners(config.session_id); });
  const egressText = (text: string): string | null => {
    try { return egress.scrub(text); } catch { return null; }
  };
  const judge = ((purpose, questions, state, opts) => {
    try { return judgeRaw(purpose, egress.scrubDeep(questions), egress.scrubDeep(state), opts); } catch { return Promise.resolve(null); }
  }) as typeof judgeRaw;
  const extract = ((purpose, fields, state, opts) => {
    try { return extractRaw(purpose, egress.scrubDeep(fields), egress.scrubDeep(state), opts); } catch { return Promise.resolve(null); }
  }) as typeof extractRaw;
  const filterCompletion = (payload: unknown): unknown => {
    try { return egress.scrubDeep(payload, undefined, COMPLETION_PROTOCOL, COMPLETION_MODEL_NUMBERS, COMPLETION_MODEL_KEYS); } catch { return { status: "failed", message: EGRESS_FAILED }; }
  };
  const resolveAwakeable: typeof resolveAwakeableRaw = (ingressUrl, awakeableId, payload, opts) =>
    resolveAwakeableRaw(ingressUrl, awakeableId, filterCompletion(payload), opts);
  const rejectAwakeable: typeof rejectAwakeableRaw = (ingressUrl, awakeableId, reason) =>
    rejectAwakeableRaw(ingressUrl, awakeableId, egressText(reason) ?? EGRESS_FAILED);

  const {
    rebuildScrubRegistryFromJournal, redactSecretsFromString, ensureScrubRegistryComplete,
    redactSecretsFromNodes, ambiguousSaveMarkers, UNCONFIRMED_SAVE_ID,
  } = createRedaction(mobile);

  const toolCallContext = new AsyncLocalStorage<string>();
  const deviceMutationCalls = new Set<string>();
  let screenChangingActions = 0;
  let lastReadScreen: string | null = null;
  let screenBeforeActions: string | null | undefined;
  let taskActedOnDevice = false;
  let taskDelegated = false;
  const beforeAgentStartResets: Array<() => void> = [];
  let sendTreeFresh = true;
  let deviceMutationSeq = 0;
  let readCacheEpoch = 0;
  const readCacheSeq = () => deviceMutationSeq + readCacheEpoch;
  function invalidateReadCaches(): void {
    committedReadSeq = -1;
    latestReadIsTree = false;
    currentTreeSystemUi = false;
    sendTreeFresh = false;
    readCacheEpoch++;
    readPolicy.invalidateFront();
    pictureReader?.cancel?.();
    sessionShotCache?.clear?.();
  }
  let deliveredMutations = 0;
  const isReadVerb = (verb: string, params: Record<string, unknown>) =>
    verb === "get_ui_state" || verb === "screenshot" || (verb === "notification" && params.op === "list");
  let committedReadSeq = 0;
  let treeRevision = 0;
  const elementRevisions = new WeakMap<DeviceElement, number>();
  let activeTransport: InteractTransport<DeviceElement> | null = null;
  const dispatchContext = new AsyncLocalStorage<{ targetLabel?: string; fillElement?: DeviceElement }>();
  let deviceMutationAtMs = 0;
  const readIsCurrent = () => committedReadSeq === deviceMutationSeq;
  let latestReadIsTree = false;
  let currentTreeSystemUi = false;
  const SEND_CACHE_MAX_AGE_MS = 1500;
  const STREAM_CAPTURE_TIMEOUT_MS = 25_000;
  let lastReadAtMs = 0;
  const sendScreens: string[] = [];
  const sendScreenPkgs: string[] = [];
  let lastReadTree: string | null = null;
  const committedTrees: string[] = [];
  function treeInContent(content: unknown): { tree: string; suffix: ReadonlyMap<number, string> | undefined } | null {
    if (!Array.isArray(content)) return null;
    const text = content.map((b) => (typeof (b as { text?: unknown })?.text === "string" ? (b as { text: string }).text : "")).join("\n");
    for (let i = committedTrees.length - 1; i >= 0 && text; i--) {
      const tree = committedTrees[i]!;
      if (!tree.trim()) continue;
      const shown = shownTrees.get(tree);
      if (shown && (text.includes(shown.text) || text.includes(JSON.stringify(shown.text).slice(1, -1)))) return { tree, suffix: shown.suffix };
      if (text.includes(tree) || text.includes(JSON.stringify(tree).slice(1, -1))) return { tree, suffix: undefined };
    }
    return null;
  }

  const send = createSendGate(mobile);
  const {
    sendLike, refuseSend, hostedSendGate, transferPositions, transferOrder, runTransferReadback,
    sendApproved, refusedSendTargets, extractSession, SCREEN_READ_FAILED_TEXT, forgetTransferField,
    noteTransferTyped, noteUserSendReply, hasPendingSendRefusal, hasArmedSendOverride, revokeSendOverrideIfNavigated,
  } = send;
  function noteDeviceAction(): void {
    taskActedOnDevice = true;
    if (screenBeforeActions === undefined) screenBeforeActions = lastReadScreen;
  }
  function noteScreenRead(tree: string, pkg = ""): void {
    treeRevision++;
    lastReadTree = tree;
    revokeSendOverrideIfNavigated({ tree });
    noteRepeatScreenRead(tree);
    if (committedTrees.at(-1) !== tree) { committedTrees.push(tree); if (committedTrees.length > 6) committedTrees.shift(); }
    lastReadAtMs = performance.now();
    sendTreeFresh = true;
    committedReadSeq = deviceMutationSeq;
    latestReadIsTree = true;
    if (sendScreens.at(-1) !== tree) {
      if (sendScreens.length && fastScreen(sendScreens.at(-1)!) === fastScreen(tree)) { sendScreens[sendScreens.length - 1] = tree; sendScreenPkgs[sendScreenPkgs.length - 1] = pkg; }
      else { sendScreens.push(tree); sendScreenPkgs.push(pkg); }
      if (sendScreens.length > 8) { sendScreens.shift(); sendScreenPkgs.shift(); }
    }
    if (send.transferForm && formClosed(send.transferForm, tree)) {
      const form = send.transferForm;
      send.transferForm = null;
      transferPositions.clear();
      transferOrder.length = 0;
      void runTransferReadback(form, tree);
    }
    const screen = fastScreen(tree);
    if (screenBeforeActions !== undefined && screenBeforeActions !== screen) screenChangingActions++;
    screenBeforeActions = undefined;
    lastReadScreen = screen;
  }
  const deviceMutationVerbs = new Set([
    "tap", "swipe", "type", "key", "clear", "back", "home", "recent",
    "start_app", "stop_app", "open_app", "kill", "set_value",
    "list_open", "nav_back",
  ]);
  function markDeviceMutation(alreadyBumpedSeq?: number): number {
    noteDeviceAction();
    currentTreeSystemUi = false;
    tapRowWatch = null;
    tapRowNote = undefined;
    sendTreeFresh = false;
    readPolicy.invalidateFront();
    if (alreadyBumpedSeq === undefined || deviceMutationSeq !== alreadyBumpedSeq) {
      deviceMutationSeq++;
      if (alreadyBumpedSeq === undefined && activeTransport) interactEngine.invalidate();
    }
    deviceMutationAtMs = Date.now();
    const callId = toolCallContext.getStore();
    if (callId) deviceMutationCalls.add(callId);
    return deviceMutationSeq;
  }
  const POST_SETTLE_NEUTRAL_TOOLS = new Set(["get_ui_state", DEVICE_SNAPSHOT_TOOL, "screenshot", "check_image", "codemode"]);
  let postSettleSeq = 0;
  const postSettleCalls = new Map<string, number>();
  let postSettleBaseline: { sig: string; seq: number; call: string | undefined } | undefined;
  function notePostSettleRead(sig: string): void {
    const call = toolCallContext.getStore();
    const alone = [...postSettleCalls.keys()].every((id) => id === call);
    postSettleBaseline = alone ? { sig, seq: postSettleSeq, call } : undefined;
    postSettleAction = undefined;
  }
  let postSettleAction: {
    verb: string;
    before: string | undefined;
    daemon?: { settleMs: number; settled: boolean };
  } | undefined;
  let uiReadMsEstimate: number | undefined;
  function notePostSettleAction(verb: string): void {
    const call = toolCallContext.getStore();
    const b = postSettleBaseline;
    const known = b !== undefined && call !== undefined && (b.call === call
      ? postSettleSeq === b.seq
      : postSettleSeq === b.seq + 1 && postSettleCalls.get(call) === postSettleSeq);
    postSettleAction = { verb, before: known ? b.sig : undefined };
    postSettleBaseline = undefined;
  }
  let deviceTicketTail: Promise<void> = Promise.resolve();
  const deviceTickets = new Map<string, { prev: Promise<void>; release: () => void }>();
  function takeDeviceTicket(toolCallId: string): { prev: Promise<void>; release: () => void } {
    const existing = deviceTickets.get(toolCallId);
    if (existing) return existing;
    const prev = deviceTicketTail;
    let release!: () => void;
    const own = new Promise<void>((resolve) => { release = resolve; });
    deviceTicketTail = prev.then(() => own);
    const ticket = { prev, release };
    deviceTickets.set(toolCallId, ticket);
    return ticket;
  }
  function untilAborted(wait: Promise<void>, signal?: AbortSignal): Promise<void> {
    if (!signal) return wait;
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => { signal.removeEventListener("abort", done); resolve(); };
      signal.addEventListener("abort", done, { once: true });
      void wait.then(done);
    });
  }
  function releaseDeviceTicket(toolCallId: string): void {
    deviceTickets.get(toolCallId)?.release();
    deviceTickets.delete(toolCallId);
  }
  const codemodeScheduled = (name: string) => CODEMODE_SCRIPT_TOOLS.has(name);
  let activeDeviceExecutions = 0;
  async function runRecorded<R>(name: string, run: () => Promise<R>): Promise<R> {
    const deviceAction = DEVICE_MUTATING_TOOLS.has(name);
    if (deviceAction) activeDeviceExecutions++;
    try {
      return await run();
    } finally {
      if (deviceAction) activeDeviceExecutions--;
    }
  }
  function registerToolMU<TParams extends TSchema = TSchema, TDetails = Record<string, unknown>>(
    def: Omit<ToolDefinition<TParams, NoInfer<TDetails>, unknown>, "prepareArguments"> & {
      prepareArguments?: (args: unknown) => unknown;
    },
  ): void {
    if (picturesDisabled() && PICTURE_ONLY_TOOLS.has(def.name)) return;
    const userPrepare = def.prepareArguments;
    const officialMode = config.output_schema !== null;
    const prepareArguments = ((args: unknown) => {
      const normalized = normalizeMobileUseArgs(args, def.name, officialMode);
      return userPrepare ? userPrepare(normalized) : normalized;
    }) as ToolDefinition<TParams, unknown, unknown>["prepareArguments"];
    const execute = ((...args: Parameters<typeof def.execute>) => {
      const callId = String(args[0]);
      if (
        (parkState.asking || parkState.pending || parkState.parked) &&
        def.name !== "request_human" &&
        def.name !== "request_secret"
      ) {
        return Promise.resolve({
          content: [{
            type: "text" as const,
            text: `The run is parking on a pending human request — '${def.name}' was not executed. Do not call more tools; this turn ends here.`,
          }],
          details: { skipped: true, reason: "parking" },
        });
      }
      const sendGated = SEND_CHECKED_TOOLS.has(def.name) && judgeTask && judgeMode("SEND_CHECK") !== "off";
      if (sendGated && !codemodeScheduled(def.name) && !sendApproved.delete(callId)) {
        return (async () => {
          const refusal = await driver.guardedScreenAction({
            kind: "tool_send_check",
            verb: def.name,
            params: (args[1] ?? {}) as Record<string, unknown>,
            callId,
            signal: args[2],
          });
          if (refusal) return refusal;
          sendApproved.add(callId);
          try {
            return await execute(...args);
          } finally {
            driver.clearToolSendApproval(callId);
          }
        })();
      }
      if (DEVICE_MUTATING_TOOLS.has(def.name) && !DEVICE_TOOL_SET.has(def.name)) noteDeviceAction();
      if (DEVICE_MUTATING_TOOLS.has(def.name) && !DEVICE_TOOL_SET.has(def.name) && !codemodeScheduled(def.name)) sendTreeFresh = false;
      const humanHandOff = def.name === "request_human" || def.name === "request_secret";
      if (humanHandOff) sendTreeFresh = false;
      if (codemodeScheduled(def.name)) {
        return (async () => {
          const ticket = takeDeviceTicket(args[0]);
          try {
            await untilAborted(ticket.prev, args[2]);
            args[2]?.throwIfAborted();
            if (sendGated) {
              const refusal = await driver.guardedScreenAction({
                kind: "tool_send_check",
                verb: def.name,
                params: (args[1] ?? {}) as Record<string, unknown>,
                callId,
                signal: args[2],
              });
              if (refusal) return refusal;
            }
            if (DEVICE_MUTATING_TOOLS.has(def.name)) sendTreeFresh = false;
            const result = await runRecorded(def.name, () => toolCallContext.run(args[0], () => def.execute(...args)));
            return (result.details as { error?: unknown } | undefined)?.error === true
              ? { ...result, isError: true }
              : result;
          } finally {
            driver.clearToolSendApproval(callId);
            releaseDeviceTicket(args[0]);
          }
        })();
      }
      const running = runRecorded(def.name, () => toolCallContext.run(args[0], () => def.execute(...args)));
      return humanHandOff ? running.finally(() => { sendTreeFresh = false; }) : running;
    }) as typeof def.execute;
    const executeFiltered = ((...args: Parameters<typeof def.execute>) =>
      execute(...args).then(
        (result) => egressToolResult(result),
        (error) => { throw egressDeep(error, new Error(EGRESS_FAILED)); },
      )) as typeof def.execute;
    const executeBase = config.save_secret_enabled ? executeFiltered : execute;
    const executeNamed = ((...args: Parameters<typeof def.execute>) => {
      return executeBase(...args)
        .then((result) => namingReadTool(result), (error: unknown) => {
          if (error instanceof Error) error.message = error.message.replace(/\bget_ui_state\b/g, DEVICE_SNAPSHOT_TOOL);
          throw error;
        });
    }) as typeof def.execute;
    pi.registerTool<TParams, TDetails, unknown>({
      ...def,
      ...(picturesDisabled() && def.namespace?.name === "phone"
        ? { namespace: deviceNamespace(false, a11yEngine, true) }
        : {}),
      ...(DEVICE_MUTATING_TOOLS.has(def.name) && !codemodeScheduled(def.name)
        ? { executionMode: "sequential" as const }
        : {}),
      ...(DEVICE_SCRIPT_ONLY_TOOLS.has(def.name)
        ? { exposure: "deferred" as const }
        : {}),
      prepareArguments,
      execute: executeNamed,
    });
  }
  function egressToolResult<R extends { content?: unknown; details?: unknown; structuredContent?: unknown }>(result: R): R {
    if (!config.save_secret_enabled || typedSecretValues.size === 0 || !result || typeof result !== "object") return result;
    try {
      const out = { ...result, content: egress.scrubDeep(result.content, "content"), details: egress.scrubDeep(result.details) } as R;
      if (result.structuredContent !== undefined) out.structuredContent = egress.scrubDeep(result.structuredContent);
      return out;
    } catch (error) {
      console.error("[mobile-use] egress filter failed, tool result withheld:", error instanceof Error ? error.message : String(error));
      return { ...result, content: [{ type: "text", text: EGRESS_FAILED }], details: { egress_error: true }, structuredContent: undefined } as R;
    }
  }

  const USER_FLAG_BINARIES = new Set([
    "am",
    "pm",
    "appops",
    "monkey",
  ]);
  function injectUserFlag(command: string): string {
    if (config.target_user_id === null) return command;
    const trimmed = command.trimStart();
    if (/(^|\s)--user(\s+|=)/.test(trimmed)) return command;
    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 2) return command;
    const [bin, sub, ...rest] = tokens;
    if (!USER_FLAG_BINARIES.has(bin)) return command;
    return `${bin} ${sub} --user ${config.target_user_id} ${rest.join(" ")}`.trimEnd();
  }

  let restoredState: RestoredState | undefined;
  try {
    let raw: string | undefined;
    const stateFile = env("MOBILE_USE_RESTORED_STATE_FILE");
    if (stateFile) {
      try {
        raw = require("node:fs").readFileSync(stateFile, "utf-8");
      } catch (e) {
        console.warn("[mobile-use] Failed to read restored state file:", e);
      }
    } else {
      raw = env("MOBILE_USE_RESTORED_STATE");
    }
    if (raw) {
      restoredState = JSON.parse(raw) as RestoredState;
    }
  } catch (e) {
    console.warn("[mobile-use] Failed to parse MOBILE_USE_RESTORED_STATE:", e);
  }

  const inputFocusByCapture = new WeakMap<readonly IndexedElement[], FocusNode[]>();
  let lastCaptureSnapshot: {
    snapshot_id: string;
    elements: string;
    element_count: number;
    screen_dimensions: string;
  } | null = null;
  let nextUiStateIndex = 0;
  let nextReplayStepIndex = 0;

  const extractState: ExtractState = {
    extractions: restoredState?.extractions ? [...restoredState.extractions] : [],
    schema: restoredState?.extraction_schema ? [...restoredState.extraction_schema] : undefined,
    summary: undefined,
    tableTitle: undefined,
    answer: undefined,
    outputMode: "unofficial",
  };

  const memoryState: MemoryState = {
    store: new Map<string, unknown>(),
    localWrites: new Set(),
    lastSnapshotId: null,
    writeCount: 0,
    durableMirror: new Map<string, unknown>(),
  };
  if (restoredState?.memory_snapshot) {
    for (const [k, v] of Object.entries(restoredState.memory_snapshot)) {
      memoryState.store.set(k, v);
      memoryState.durableMirror.set(k, v);
    }
    memoryState.writeCount = memoryState.store.size;
  }

  const doneState: DoneState = {
    completed: false,
    summary: undefined,
    falseCompleteCount: 0,
  };

  const ledgerState: ProgressLedgerState = {
    cells: [],
    cursor: null,
    path: null,
    writeChain: Promise.resolve(),
  };

  let lastInteractiveElements: IndexedElement[] = [];
  let androidOcrFallbackEls: DeviceElement[] = [];
  let lastAndroidScreenEls: DeviceElement[] | null = null;
  let lastCaptureNodes: readonly StructuredNode[] = [];
  let captureCommitSeq = 0;
  let captureSeqAtType = Number.POSITIVE_INFINITY;
  let tapRowWatch: RowWatch | null = null;
  let tapRowNote: string | undefined;
  let lastCaptureKeyboard: readonly StructuredNode[] = [];
  let lastCaptureSize: ScrollSize | undefined;
  let keyboardHint: KeyboardHint = "none";

  let iosSaveRead: ((index: number, signal?: AbortSignal) => Promise<SaveRead>) | null = null;
  let saveFrameHold = false;
  let saveHoldUnverifiable = false;
  function elementsShowRegisteredValue(els: ReadonlyArray<{ x: number; y: number; texts: ReadonlyArray<string | null | undefined> }>, extra: ReadonlyArray<string | null | undefined> = []): boolean {
    if (typedSecretValues.size === 0) return false;
    const flat = (list: typeof els) => list.flatMap((e) => e.texts).filter((t): t is string => typeof t === "string" && t.length > 0);
    const reading = [...els].sort((a, b) => a.y - b.y || a.x - b.x);
    const candidates: string[] = [];
    for (const list of [els, reading]) { const t = flat(list); candidates.push(t.join(""), t.join(" ")); }
    for (const e of els) candidates.push(flat([e]).join(""));
    for (const t of extra) if (typeof t === "string" && t.length > 0) candidates.push(t);
    return candidates.some((c) => egress.hasSecret(c));
  }
  let saveHoldInFlight = false;
  /** Pi runs a reply's read tools beside save_secret: no capture may end the hold before the value it reads is registered. */
  let saveSecretsPending = 0;
  async function setSavedFrameHold(open: boolean): Promise<void> {
    if (!config.device_id || !config.session_id) throw new Error("saved-frame hold needs a device and a session");
    const response = await driver.holdSavedFrames({ sessionId: config.session_id, open }, AbortSignal.timeout(recordingControlTimeoutMs));
    const body = response.reply;
    if (!response.ok) throw new Error(`saved-frame hold ${open ? "open" : "close"} failed: HTTP ${response.status}`);
    if (open && body?.status !== "opened") throw new Error(`saved-frame hold open was not confirmed: ${body?.status ?? "no body"}`);
  }
  async function noteCaptureForSaveHold(stillVisible: boolean): Promise<void> {
    if (!saveFrameHold || saveHoldUnverifiable || stillVisible || saveHoldInFlight || saveSecretsPending > 0) return;
    saveHoldInFlight = true;
    try {
      await setSavedFrameHold(false);
      saveFrameHold = false;
    } catch (error) {
      console.error("[mobile-use] saved-frame hold could not be closed:", error);
    } finally {
      saveHoldInFlight = false;
    }
  }

  const {
    resolveLedgerPath, loadLedgerFromDisk, buildProgressInjection, restoredMeta, restoredValueKeys,
    processProgressField, markLedgerRunBoundary, assembleLedgerRows, dropRepeatedLedgerRows,
    mergeLedgerAndModelRows, appendLedgerLine,
  } = createProgress(mobile);

  const startTime = Date.now();
  let smsSessionStartedAtMs = startTime;
  const restoreSmsSessionStart = (ctx: ExtensionContext): void => {
    const timestamp = ctx.sessionManager.getHeader()?.timestamp;
    if (typeof timestamp !== "string") return;
    const parsed = Date.parse(timestamp);
    if (Number.isFinite(parsed)) smsSessionStartedAtMs = parsed;
  };
  let iterations = 0;
  let toolCallsCount = 0;
  let promptTokens = 0;
  let completionTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let estimatedCostUsd = 0;
  let frontierCostUsd = 0;
  let customerKeyCostUsd = 0;
  const toolCallCounts: Record<string, number> = {};

  let judgeTask = config.task ? cleanTask(config.task) : "";
  let noTaskAskRefused = false;
  let taskReminder = withoutBindingNote(config.task);
  let judgeSteps: JudgeStep[] = [];
  let judgeSessionClosed = false;
  const JUDGE_MAX_IN_FLIGHT = 2;
  const JUDGE_MAX_RESULT_CHARS = 64_000;
  let judgeInFlight = 0;

  const boolProbability = (verdict: JudgeResult | null, id: string): number | null => {
    const answer = verdict?.answers[id];
    return answer?.type === "bool" ? answer.probability : null;
  };

  function beforeDeadline<T>(p: Promise<T>, deadline: number): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
    });
    return Promise.race([p, expired]).finally(() => clearTimeout(timer));
  }

  function journalJudgeVerdict(type: "lusor-judge-shadow" | "lusor-judge-done-check", fields: Record<string, unknown>): void {
    if (judgeSessionClosed) return;
    try {
      journal(type, fields);
    } catch (error) {
      console.warn(`[mobile-use] ${type}: verdict not journaled:`, String(error).slice(0, 200));
    }
  }

  const JUDGE_USAGE_ENTRY = "lusor-judge-usage";
  const JUDGE_USAGE_LATE_ENTRY = "lusor-judge-usage-late";
  const USAGE_SETTLED_ENTRY = "lusor-usage-settled";
  let judgeUsageAfterCompletion = false;
  let judgeUsageLost = false;
  const judgeUsageSeen = new Set<string>();
  const billJudgeUsage = (record: JudgeUsage, carried = false): void => {
    const { requestId, purpose, model, usage } = record;
    if (judgeUsageSeen.has(requestId)) return;
    judgeUsageSeen.add(requestId);
    const unbilled = (reason: string) => {
      judgeUsageLost = true;
      console.warn(`[judge] ${JSON.stringify({ judge: purpose, session_id: config.session_id, request_id: requestId, cost_usd: usage.cost.total, unbilled: reason })}`);
    };
    if (judgeSessionClosed) return unbilled("session_closed");
    const late = judgeUsageAfterCompletion;
    try {
      journal(late ? JUDGE_USAGE_LATE_ENTRY : JUDGE_USAGE_ENTRY, { request_id: requestId, purpose, model, usage,
        session_id: config.session_id, execution_id: config.execution_id, ...(carried ? { carried: true } : {}) });
    } catch {
      return unbilled("not_journaled");
    }
    if (!late) {
      recordUsage(usage);
      onBilledGeneration?.({ role: "clef", provider: String((usage as { provider?: unknown }).provider ?? "unknown"),
        model, usage, latencyMs: record.latencyMs, isError: record.isError === true });
    }
  };
  const onJudgeUsage: JudgeUsageSink = (record) => billJudgeUsage(record);

  const TOKEN_RATE_ENTRY = "lusor-token-rate";
  let tokenRateJournaled = false;
  function journalTokenRate(): void {
    if (tokenRateJournaled) return;
    tokenRateJournaled = true;
    try {
      journal(TOKEN_RATE_ENTRY, { token_rate: config.token_rate, session_id: config.session_id, execution_id: config.execution_id });
    } catch (error) {
      console.warn(`[mobile-use] token rate not journaled (a transcript debit charges this run at the standard rate):`, String(error).slice(0, 200));
    }
  }

  let judgeCarryDone = false;
  function billCarriedJudgeUsage(entries: readonly SessionEntry[]): void {
    if (judgeCarryDone) return;
    judgeCarryDone = true;
    const custom = entries.filter((entry) => entry.type === "custom");
    const billed = new Set(custom.filter((entry) => entry.customType === JUDGE_USAGE_ENTRY)
      .map((entry) => asPlainRecord(entry.data)?.request_id));
    for (const entry of custom) {
      if (entry.customType !== JUDGE_USAGE_LATE_ENTRY) continue;
      const data = asPlainRecord(entry.data);
      if (typeof data?.request_id !== "string" || billed.has(data.request_id)) continue;
      if (!config.session_id || data.session_id !== config.session_id) continue;
      if (!Number.isFinite(asPlainRecord(asPlainRecord(data.usage)?.cost)?.total)) continue;
      const { purpose, model, usage } = entry.data as Pick<JudgeUsage, "purpose" | "model" | "usage">;
      billJudgeUsage({ requestId: data.request_id, purpose, model, usage }, true);
    }
  }

  function startFailedCallJudge(failed: JudgeStep, mode: "shadow" | "on") {
    if (spendCapStopped) return null;
    if (judgeInFlight >= JUDGE_MAX_IN_FLIGHT) {
      console.info(`[judge] ${JSON.stringify({ judge: "failed_call_shadow", session_id: config.session_id, call_id: failed.callId, step: failed.stepIdx, ok: false, error: "skipped_in_flight_cap" })}`);
      return null;
    }
    const { state, questions } = buildFailedCallJudgeInput(egress.project(judgeTask), egress.project(judgeSteps));
    judgeInFlight++;
    const logFields = { session_id: config.session_id, call_id: failed.callId, step: failed.stepIdx, tool: failed.tool, mode };
    const verdict = judge("failed_call_shadow", questions, state, { logFields, onUsage: onJudgeUsage }).finally(() => {
      judgeInFlight--;
    });
    const journal = (v: JudgeResult | null, extra: Record<string, unknown>) => {
      if (!v) return;
      journalJudgeVerdict("lusor-judge-shadow", {
        judge: "failed_call_shadow",
        mode,
        call_id: failed.callId,
        step: failed.stepIdx,
        tool: failed.tool,
        p_ask_human: boolProbability(v, "combined"),
        model: v.model,
        latency_ms: v.latencyMs,
        input_tokens: v.inputTokens,
        window_steps: state.recent_steps.length,
        ...extra,
      });
    };
    return { verdict, journal };
  }

  function runFailedCallShadowJudge(failed: JudgeStep): void {
    const started = startFailedCallJudge(failed, "shadow");
    void started?.verdict.then((v) => started.journal(v, {}));
  }

  const askHumanSteering = new Map<string, () => Promise<boolean>>();

  function startAskHumanSteering(failed: JudgeStep): void {
    const started = startFailedCallJudge(failed, "on");
    if (!started) return;
    askHumanSteering.set(failed.callId, async () => {
      const verdict = await beforeDeadline(started.verdict, Date.now() + ASK_HUMAN_WAIT_MS);
      if (!verdict) {
        void started.verdict.then((late) => started.journal(late, { hinted: false, late: true }));
        return false;
      }
      const p = boolProbability(verdict, "combined");
      const hinted = p !== null && p >= judgeSettings().checks.failedCall.askHumanAt;
      started.journal(verdict, { hinted });
      return hinted;
    });
  }

  let elementIds = new ElementIds();
  const screenIdKey = randomBytes(32);
  let currentScreen: RawScreen | null = null;
  let screenReadSeq = 0;
  const appMap = new AppMapRecorder(`${config.session_id}:${randomBytes(6).toString("hex")}`, config.platform === "ios" ? "ios" : "android");
  appMapFlushes.set(config.session_id, async () => {
    await sendAppMap({ workspaceId: config.workspace_id, ingressUrl: config.control_url, payload: appMap.payload() });
  });
  function eventScreen(s: RawScreen | null | undefined): ScreenIdentity | undefined {
    return s ? screenIdentity(s, (t) => egress.project(t), screenIdKey) : undefined;
  }
  const chainScreens = new Map<string, Map<number, { before?: RawScreen; after?: RawScreen }>>();
  const shownTrees = new Map<string, { text: string; suffix: ReadonlyMap<number, string> }>();
  function readElementIds(tree: string, pkg: string, size?: { width: number; height: number }, scroll?: ScrollResolver, scope?: (list: ListIdentity) => string | undefined, app = pkg, placeholders?: ReadonlySet<string>, knowFront = true): IdAnnotation | undefined {
    try {
      const projected = egress.project(tree);
      const ann = elementIds.read(projected, { pkg, size, ...(scroll ? { scroll } : {}), ...(scope ? { scope } : {}), ...(placeholders?.size ? { placeholders } : {}) });
      const layout = elementIds.lastLayout();
      if (layout) {
        currentScreen = { app, platform: config.platform === "ios" ? "ios" : "android", heading: headingOf(tree), layout };
        screenReadSeq++;
        if (app && knowFront) knowApp(app, true);
        if (app && config.own_android && !config.device_shell) named(app, broughtBy);
        appMap.noteScreen(currentScreen, projected, (t) => egress.project(t));
      }
      if (projected.split("\n").length !== tree.split("\n").length) ann.suffix.clear();
      return ann;
    } catch (error) {
      console.warn("[mobile-use] element IDs skipped for this read:", String(error).slice(0, 200));
      return undefined;
    }
  }
  function withWebRows(ann: IdAnnotation | undefined, web: WebRows | undefined): IdAnnotation | undefined {
    if (!web?.lines.length) return ann;
    const base = ann ?? { suffix: new Map<number, string>(), above: [], below: [] };
    return { ...base, below: [...base.below, ...web.lines] };
  }
  let idsRestartNote = false;
  const deviceClock = new DeviceClockRead();
  const clockHeadedCalls = new Map<string, string>();
  function shownTree(tree: string, ids: IdAnnotation | undefined, lean = false): string {
    let shown = renderWithIds(tree, ids);
    if (lean) shown = leanIosTree(shown);
    if (idsRestartNote && tree.trim()) {
      idsRestartNote = false;
      shown = `${RESTART_NOTE}\n${shown}`;
    }
    if (shown !== tree) {
      shownTrees.set(tree, { text: shown, suffix: new Map(ids?.suffix) });
      for (const k of shownTrees.keys()) if (shownTrees.size > 6 && k !== tree && !committedTrees.includes(k)) {
        shownTrees.delete(k);
      }
    } else {
      shownTrees.delete(tree);
    }
    return shown;
  }
  let runStartedAtMs = Date.now();
  let screenTrail = newScreenTrail();
  function noteScreen(tree: string): void {
    for (const change of recordScreen(screenTrail, tree, judgeTask)) journal(SCREEN_TRAIL_ENTRY, change);
  }
  const readEvidence = new ReadEvidence();
  if (config.task) readEvidence.note(config.task);
  const SEEN_IMAGES_KEPT = 4;
  const seenImages: Array<{ data: string; mimeType: string }> = [];
  const readSeenImages = async (signal?: AbortSignal): Promise<boolean> => {
    const images = seenImages.splice(0);
    let added = false;
    for (const img of images) {
      try {
        const bytes = Buffer.from(img.data, "base64");
        const width = bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 ? bytes.readUInt32BE(16) : 1080;
        const timeout = AbortSignal.timeout(10_000);
        const r = await driver.guardedScreenRead({
          kind: "read_screen",
          request: {
            image: new Uint8Array(bytes), mimeType: img.mimeType, top: 0, bottom: 0,
            scale: Math.max(1.5, width / 411),
          },
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        if (!r.answered) continue;
        const text = r.reply.lines.map((l) => l.text).join("\n");
        if (text) { readEvidence.note(text); added = true; }
      } catch {}
    }
    return added;
  };
  const provenance = new TypedProvenance();
  if (config.task) provenance.noteGiven(config.task);
  const checkedTask = modelFreeTurn ? undefined : config.task;
  let typedTask: TypedTaskCheck | null = checkedTask ? new TypedTaskCheck(typedTaskOf(checkedTask)) : null;
  const fieldChecker: FieldChecker | null = sessionCheckerProblem() ? null : (purpose, req, questions, signal) =>
    jevAskEgress(purpose, req, questions, { signal, onUsage: onJudgeUsage, logFields: { session_id: config.session_id } });
  const sourceCorpus = new SourceCorpus();
  if (config.task) sourceCorpus.note(config.task);
  let fieldCheck: FieldCheck | null = checkedTask ? new FieldCheck(typedTaskOf(checkedTask), fieldChecker, undefined, sourceCorpus) : null;
  let typedTaskPrompted = false;
  let typedTaskKey: string | null = typedTask ? typedTaskHash(typedTask.task) : null;
  let typedTaskUi: TypedTaskUi = new Map();
  const typedTaskCalls = new Map<string, { name: string; args: TypedTaskArgs; ui: TypedTaskUi }>();
  function typedTaskRefusal(fires: TypedTaskFire[], point: "tap" | "enter" | "done", label = ""): string | null {
    if (fires.length === 0) return null;
    const fields = { judge: "typed_task", point, checks: fires.map((f) => f.check), keys: fires.map((f) => f.key ?? null), refused: true };
    console.info(`[judge] ${JSON.stringify({ ...fields, session_id: config.session_id })}`);
    journalJudgeVerdict("lusor-judge-done-check", fields);
    if (typedTask) {
      const key = typedTaskKey ?? typedTaskHash(typedTask.task);
      journal(TYPED_TASK_ONCE_ENTRY, { task_hash: key, marks: typedTask.onceMarks() });
    }
    return egress.project(refusalText(fires, point, label));
  }
  let questionGuard: QuestionGuard | null = checkedTask ? new QuestionGuard(typedTaskOf(checkedTask)) : null;
  const questionCalls = new Map<string, { name: string; args: TypedTaskArgs; before: QuestionGuard["screen"] }>();
  let groundingRefusals = 0;
  let softGroundingRefused = false;
  let missingAnswerRefused = false;
  let factRefusals = 0;
  let noAttemptRefusals = 0;
  let evidenceSeeded = false;
  let lastDeviceMutationAtMs = 0;

  async function postActionFrame(signal: AbortSignal): Promise<JudgeImage | null> {
    if (readMode === "tree") return null;
    return captureForScreen(AbortSignal.any([signal, AbortSignal.timeout(DONE_CHECK_FRAME_FETCH_MS)]), {
      settle: false, sinceMs: Math.max(runStartedAtMs, lastDeviceMutationAtMs), probe: true,
    }).catch(() => null);
  }

  function matchTypedField(els: readonly IndexedElement[], pre: IndexedElement): IndexedElement | undefined {
    if (!EDITABLE.test(pre.class_name)) return undefined;
    const hits = pre.resource_id
      ? els.filter((e) => e.resource_id === pre.resource_id && e.class_name === pre.class_name)
      : pre.content_desc
        ? els.filter((e) => !e.resource_id && e.class_name === pre.class_name && e.content_desc === pre.content_desc)
        : [];
    return hits.length === 1 ? hits[0] : undefined;
  }

  function recordJudgeStep(
    event: { toolCallId: string; toolName: string; result: unknown; parentToolCallId?: string },
    rawArgs: unknown,
    structuredError: boolean,
  ): void {
    if (event.parentToolCallId) return;
    try {
      recordJudgeStepUnsafe(event, rawArgs, structuredError);
    } catch (error) {
      console.warn("[mobile-use] shadow judge step skipped:", String(error).slice(0, 200));
    }
  }

  function recordJudgeStepUnsafe(
    event: { toolCallId: string; toolName: string; result: unknown },
    rawArgs: unknown,
    structuredError: boolean,
  ): void {
    const content = (event.result as { content?: unknown } | null)?.content;
    const text = Array.isArray(content)
      ? content
        .filter((b): b is { type: "text"; text: string } => Boolean(b) && (b as { type?: unknown }).type === "text" && typeof (b as { text?: unknown }).text === "string")
        .map((b) => b.text)
        .join("")
      : typeof event.result === "string" ? event.result : "";
    const tree = treeOf(event.toolName, text);
    const { progress, ...args } = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown> & {
      progress?: { cursor?: { next?: unknown } };
    };
    const next = progress?.cursor?.next;
    const step: JudgeStep = {
      stepIdx: judgeSteps.length,
      callId: event.toolCallId,
      tool: event.toolName,
      args,
      next: typeof next === "string" ? next : null,
      result: text.slice(0, JUDGE_MAX_RESULT_CHARS),
      isError: structuredError || ERROR_TEXT.test(text),
      postTree: tree ? tree.slice(0, JUDGE_MAX_RESULT_CHARS) : null,
    };
    judgeSteps.push(step);
    if (step.isError) {
      const mode = judgeMode("ASK_HUMAN");
      if (mode === "shadow") runFailedCallShadowJudge(step);
      else if (mode === "on") startAskHumanSteering(step);
    }
  }

  function recordUsage(usage: Usage, model?: Model<string>, rate: TokenRate = "standard"): void {
    promptTokens += usage.input ?? 0;
    completionTokens += usage.output ?? 0;
    cacheReadTokens += usage.cacheRead ?? 0;
    cacheWriteTokens += usage.cacheWrite ?? 0;
    const customer = customerKeyUsage(usage, model, config.customer_key_provider);
    if (customer === null) {
      const cost = estimateUsageCost(usage, model);
      estimatedCostUsd += cost;
      if (rate === "frontier") frontierCostUsd += cost;
    } else customerKeyCostUsd += customer;
  }
  if (startupUsage) {
    for (const entry of startupUsage) recordUsage(entry.usage, entry.model, config.token_rate);
  }
  let midCompactionActive = false;
  let compactionModelRegistry: ExtensionContext["modelRegistry"] | undefined;
  let compactionFallbackModel: Model<string> | undefined;
  let pendingCompactionUsage: Array<{ usage: Usage; model?: Model<string> }> = [];
  let pendingCompactionStandardUsd = 0;
  let pendingCompactionFrontierUsd = 0;
  let pendingCompactionCustomerKeyUsd = 0;
  const resetPendingCompaction = (): void => {
    pendingCompactionUsage = [];
    pendingCompactionStandardUsd = 0;
    pendingCompactionFrontierUsd = 0;
    pendingCompactionCustomerKeyUsd = 0;
  };
  const beginMidCompaction = (ctx: Pick<ExtensionContext, "modelRegistry" | "model">): void => {
    resetPendingCompaction();
    midCompactionActive = true;
    compactionModelRegistry = ctx.modelRegistry;
    compactionFallbackModel = ctx.model;
  };
  const finishMidCompaction = (): Array<{ usage: Usage; model?: Model<string> }> => {
    midCompactionActive = false;
    compactionModelRegistry = undefined;
    compactionFallbackModel = undefined;
    const usage = pendingCompactionUsage;
    resetPendingCompaction();
    return usage;
  };
  if (requestAudit) {
    const previousOnRequestEnd = requestAudit.onRequestEnd;
    requestAudit.onRequestEnd = (message) => {
      previousOnRequestEnd?.(message);
      if (!midCompactionActive || !message.usage) return;
      const served = compactionModelRegistry?.find(message.provider, message.model) ?? compactionFallbackModel;
      pendingCompactionUsage.push({ usage: message.usage, model: served });
      const customer = customerKeyUsage(message.usage, served, config.customer_key_provider);
      if (customer === null) {
        const cost = estimateUsageCost(message.usage, served);
        if (config.token_rate === "frontier") pendingCompactionFrontierUsd += cost;
        else pendingCompactionStandardUsd += cost;
      } else {
        pendingCompactionCustomerKeyUsd += customer;
      }
    };
  }
  let awakeableResolved = false;
  let spendCapStopped = false;
  const markSpendCapStopped = (): void => {
    spendCapStopped = true;
    if (requestAudit) requestAudit.spendStopped = true;
  };
  const stopForSpendCap = (ctx: { abort(): void }): void => {
    markSpendCapStopped();
    ctx.abort();
  };
  const balanceCapReached = (extraUsd = 0): boolean => {
    if (config.balance_cap_usd === null) return false;
    const frontierExtra = config.token_rate === "frontier" ? extraUsd : 0;
    return modelProvider().balanceCapReached({
      standardUsd: estimatedCostUsd + pendingCompactionStandardUsd + extraUsd - frontierCostUsd - frontierExtra,
      frontierUsd: frontierCostUsd + pendingCompactionFrontierUsd + frontierExtra,
      standardCapUsd: config.balance_cap_usd,
      frontierCapUsd: config.frontier_balance_cap_usd ?? config.balance_cap_usd,
      customerKeyUsd: customerKeyCostUsd + pendingCompactionCustomerKeyUsd,
      byokFeeCapUsd: config.byok_fee_balance_cap_usd,
      minutes: poolCapMinutes(sessionStartedAt, config),
      capCredits: config.balance_cap_credits,
    });
  };
  if (requestAudit && config.balance_cap_usd !== null) {
    requestAudit.capReachedBy = (usd) => balanceCapReached(usd);
    requestAudit.compactionExhausted = () =>
      midCompactionActive && pendingCompactionUsage.length > 0 && balanceCapReached(0);
  }
  const promptCapReached = (): boolean => Boolean(requestAudit?.capRefused) || balanceCapReached(0);
  // INVARIANT: registered before registerStartup so an already-exhausted run stops before lock checks, initial screen reads, or probe gates.
  pi.on("input", async (_event, ctx) => {
    if (!promptCapReached()) return { action: "continue" };
    if (!spendCapStopped && !awakeableResolved) await lifecycle.stopAtCap(ctx, Boolean(requestAudit?.capRefused));
    return { action: "handled" };
  });
  const parkState: {
    asking: boolean;
    pending: { correlationId: string; secure: boolean; question: string } | null;
    parked: boolean;
  } = { asking: false, pending: null, parked: false };

  let credentialRefusal: { kind: string; name: string } | null = null;

  async function recordHitlAsk(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ correlationId: string } | "cancelled" | null> {
    const askCorrelationId = crypto.randomUUID();
    postSettleBaseline = undefined;
    const RELAY_RETRY_DELAYS_MS = [0, 2_000, 5_000];
    const abortableSleep = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    let sawAmbiguousOutcome = false;
    for (const delayMs of RELAY_RETRY_DELAYS_MS) {
      if (delayMs > 0) await abortableSleep(delayMs);
      if (signal?.aborted) return "cancelled";
      try {
        const timeoutSignal = AbortSignal.timeout(15_000);
        const resp = await sessionChannel().requestHuman(
          { sessionId: config.session_id, controlUrl: config.control_url },
          egressDeep({ ...body, correlation_id: askCorrelationId }, { correlation_id: askCorrelationId, egress_error: true }),
          signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
        );
        if (resp.ok) {
          const result = (await resp.json()) as {
            ok?: boolean; correlation_id?: string; code?: string; kind?: string; secret_name?: string;
          };
          if (result.ok === false && result.code === "credential_required" && typeof result.secret_name === "string") {
            credentialRefusal = { kind: String(result.kind ?? "credential"), name: result.secret_name };
            return null;
          }
          if (result.ok === true && result.correlation_id === askCorrelationId) {
            return { correlationId: askCorrelationId };
          }
          console.error("[mobile-use] HITL relay returned a malformed correlation response");
          sawAmbiguousOutcome = true;
          continue;
        }
        console.error(`[mobile-use] HITL relay returned ${resp.status}`);
        if (resp.status < 500) return null;
        sawAmbiguousOutcome = true;
      } catch (e) {
        if (signal?.aborted) return "cancelled";
        sawAmbiguousOutcome = true;
        const errorName = e instanceof Error ? e.name : "Error";
        console.warn(`[mobile-use] HITL relay attempt failed (${errorName}); ${delayMs === RELAY_RETRY_DELAYS_MS[RELAY_RETRY_DELAYS_MS.length - 1] ? "giving up" : "will retry idempotently"}`);
      }
    }
    if (signal?.aborted) return "cancelled";
    if (sawAmbiguousOutcome) {
      console.warn(
        `[mobile-use] relay exhausted with ambiguous outcomes for session ${config.session_id}; parking defensively under ${askCorrelationId}`,
      );
      return { correlationId: askCorrelationId };
    }
    return null;
  }
  let lastSteeringTimestamp = "1970-01-01T00:00:00Z";

  const activity = createActivity(mobile);
  const {
    noteDeviceAnswer, releasePendingRecordingReservation, writeEvent, modelSpec, eventParentTool,
    publicModelLabel, toolFailed, chainReportedFailure, deviceEventCalls, enqueueEventWrite,
    EVENT_INSERT_TIMEOUT_MS, persistUiState, insertEvent, heldPictures,
  } = activity;

  let routedTurn: "reply" | "connector" | undefined = config.deviceless ? "reply" : undefined;

  const repeatWatch = !modelFreeTurn && !config.deviceless;
  const repeatDetector = new RepeatCycleDetector();
  let noProgressStop: { summary: string; notice: string } | null = null;
  let noProgressBlockedCalls = 0;
  let pendingNoProgressNotice: string | null = null;
  let lastRepeatScreenFp: string | null = null;
  const codemodeCalls = new Map<string, { reads: number; lastFp: string | null; pendingActionReads: number | null; steeredNotice: string | null }>();
  const repeatCallBefore = new Map<string, { before: string | null; reads: number; after: string | null }>();
  function noteRepeatScreenRead(tree: string): void {
    if (!repeatWatch) return;
    const fp = screenFingerprint(tree);
    lastRepeatScreenFp = fp;
    const activeCall = toolCallContext.getStore();
    if (!activeCall) return;
    const owns = (id: string) => activeCall === id || activeCall.startsWith(`${id}/`);
    const script = codemodeCalls.get(scriptKeyOf(activeCall) || activeCall);
    const calls = [...repeatCallBefore].filter(([id]) => owns(id));
    if (!script && calls.length === 0) return;
    if (script) { script.reads++; script.lastFp = fp; }
    for (const [, call] of calls) { call.reads++; call.after = fp; }
  }
  function applyRepeatVerdict(verdict: RepeatVerdict, deferred: boolean): string | null {
    if (verdict.kind === "none") return null;
    const summary = egress.project(verdict.summary);
    console.info(`[mobile-use] no_progress_cycle ${JSON.stringify({ session_id: config.session_id, action: verdict.kind, rule: verdict.rule, cycle: summary })}`);
    const text = egress.project(verdict.notice);
    if (verdict.kind === "stop") noProgressStop = { summary, notice: text };
    if (!deferred) return text;
    if (verdict.kind === "stop" || pendingNoProgressNotice === null) pendingNoProgressNotice = text;
    return null;
  }
  async function endForNoProgress(abort: () => void): Promise<void> {
    if (!awakeableResolved && config.completion_awakeable_id && noProgressStop) {
      const message = `Stopped after repeating ${noProgressStop.summary} with no screen progress.`;
      writeEvent("session.failed", { reason: "no_progress_loop", iteration: iterations, summary: message }, { stepIndex: iterations });
      requestTerminalVideoStop();
      const failResult = await buildCompletionResult("failed", message, "no_progress_loop");
      if (!awakeableResolved) {
        try {
          await resolveAwakeable(config.control_url, config.completion_awakeable_id, failResult);
          awakeableResolved = true;
        } catch (e) {
          console.error("[mobile-use] no_progress_loop: failed to resolve the completion awakeable:", e);
        }
      }
    }
    abort();
  }

  registerRestore(mobile);

  let consecutiveEmptyResponses = 0;

  async function parkForHuman(abort: () => void): Promise<void> {
    parkState.parked = true;
    if (typedTask?.applies) {
      const key = typedTaskKey ?? typedTaskHash(typedTask.task);
      journal(TYPED_TASK_ONCE_ENTRY, { parked: true, task: typedTask.task, task_hash: key, marks: typedTask.onceMarks() });
    }
    const ask = parkState.pending!;
    console.info(
      `[mobile-use] parking run for session ${config.session_id} (correlation=${ask.correlationId})`,
    );
    let parkResult: CompletionResult | undefined;
    try {
      let endedReason: string | undefined;
      try {
        await stopVideoRecording("park");
      } catch (error) {
        const parkedState = await parkedReservationState(error);
        if (!parkedState) throw error;
        if (parkedState.ended) endedReason = parkedState.reason;
        console.warn(
          `[mobile-use] park pause not acknowledged, but no recording interval is writing media (reservation ${parkedState.reason}); parking:`,
          error,
        );
      }
      if (endedReason !== undefined) {
        writeRecordingMarker("recording_ended", endedReason);
      } else if (config.recording_enabled) {
        writeRecordingMarker("recording_paused", "park");
      }
    } catch (error) {
      console.error("[mobile-use] could not pause recording before park:", error);
      const failure = {
        message: "The run stopped because its screen recording could not be paused while it waited for your answer.",
        failureClass: "recording_pause_failed",
      } as const;
      if (config.completion_awakeable_id) {
        notePendingFailure(config.completion_awakeable_id, failure);
      }
      parkResult = await buildCompletionResult("failed", failure.message, failure.failureClass);
    }
    if (!awakeableResolved && config.completion_awakeable_id) {
      parkResult ??= await buildCompletionResult(
        "awaiting_human",
        "Waiting for human input — run parked",
      );
      const PARK_RESOLVE_DELAYS_MS = [0, 2_000, 5_000, 10_000, 20_000];
      for (const delayMs of PARK_RESOLVE_DELAYS_MS) {
        if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
        try {
          await resolveAwakeable(
            config.control_url,
            config.completion_awakeable_id,
            parkResult,
          );
          awakeableResolved = true;
          break;
        } catch (e) {
          console.error("[mobile-use] Failed to resolve awakeable on park (will retry):", e);
        }
      }
      if (!awakeableResolved) {
        console.error(
          `[mobile-use] park notification failed after ${PARK_RESOLVE_DELAYS_MS.length} attempts for session ${config.session_id}; session_shutdown will make a final attempt`,
        );
      }
    }
    abort();
  }

  pi.on("turn_end", async (event, ctx) => {
    iterations++;

    if (parkState.pending && !parkState.parked && !streamStop) {
      await parkForHuman(() => ctx.abort());
      return;
    }

    const content = asPlainRecord(event.message)?.content;
    const hasContent = Array.isArray(content) && content.some((item: unknown) => {
      const block = asPlainRecord(item);
      return block?.type === "tool_use" || (block?.type === "text" && typeof block.text === "string" && block.text.trim());
    });
    const hasToolResults = event.toolResults && event.toolResults.length > 0;

    if (!hasContent && !hasToolResults && !awakeableResolved) {
      consecutiveEmptyResponses++;
      console.warn(`[mobile-use] Empty LLM response (${consecutiveEmptyResponses} consecutive)`);
    } else {
      consecutiveEmptyResponses = 0;
    }
  });

  let modelResumed = false;
  let proseContinuations = 0;
  let secretAskRefused = false;
  const secretAskBounce = (asks: string[]): string =>
    `Your reply asks the user to send a password or code in this chat: "${asks[0]}" Rewrite it without that request: ` +
    "ask only for what is not secret (for example the email), and " +
    (config.request_secret_enabled && !config.deviceless
      ? "call request_secret() for the secret instead."
      : "say the phone will ask for the password securely when the task runs again.");
  let internalContinuationPending = 0;
  function consumeInternalContinuation(): boolean {
    if (internalContinuationPending <= 0) return false;
    internalContinuationPending--;
    return true;
  }
  async function continueTask(message: (screen: string | null | false) => string): Promise<void> {
    if (config.deviceless) {
      internalContinuationPending++;
      pi.sendUserMessage(message(false), { deliverAs: "followUp" });
      return;
    }
    let screen: string | null = null;
    if (config.platform !== "ios") {
      const read = await chainUiRead("(read to continue the task)", AbortSignal.timeout(10_000), 0, false).catch(() => null);
      if (read && !("error" in read)) screen = read.summary;
    }
    internalContinuationPending++;
    pi.sendUserMessage(message(screen), { deliverAs: "followUp" });
  }

  registerAgentEnd(mobile);

  const startup = registerStartup(mobile);
  const {
    takeEarlyScreenIo,
  } = startup;

  pi.on("before_agent_start", () => {
    if (pendingTreeDowngradeNotice === null) return undefined;
    const notice = pendingTreeDowngradeNotice;
    pendingTreeDowngradeNotice = null;
    return { message: { customType: "lusor-tree-downgrade", content: notice, display: false } };
  });

  // The screenshot endpoint acknowledges only after the device finishes transferring the PNG. Drain in-flight transfers before writing plaintext to the device.
  const pendingReplayCaptures = new Set<Promise<boolean>>();
  async function drainPendingReplayCapturesBeforeExposure(): Promise<void> {
    try {
      screenshotSink?.gateClosed();
    } catch {}
    while (pendingReplayCaptures.size > 0) {
      const pending = [...pendingReplayCaptures];
      console.info(
        `[mobile-use] waiting for ${pending.length} pre-exposure replay capture(s) before secret exposure`,
      );
      await Promise.allSettled(pending);
    }
  }
  const REPLAY_CAPTURE_BARRIER_MS = 20_000;
  async function awaitReplayCapturesBeforeMutation(): Promise<void> {
    if (pendingReplayCaptures.size === 0) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const bound = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        console.warn("[mobile-use] replay capture barrier timed out; dispatching");
        resolve();
      }, REPLAY_CAPTURE_BARRIER_MS);
    });
    await Promise.race([Promise.allSettled([...pendingReplayCaptures]), bound]);
    clearTimeout(timer);
  }

  let lastAssistantInferenceModel: string | null = null;
  const activeToolCalls = new Map<string, {
    toolName: string;
    args: unknown;
    iteration: number;
    toolCallsCount: number;
    expectedUiStateIndex: number | null;
    capturedUiStateIndices: number[];
    model: string | null;
    replayStepIndex: number | null;
    screenBefore: RawScreen | null;
    screenSeq: number;
    appMapTarget: string;
    startedStepIndex: number;
    replayCapture?: ReplayCaptureReservation;
  }>();
  let startedToolCallsCount = 0;

  const UI_CAPTURE_TOOLS = new Set([
    "phone_tap", "phone_longTap", "phone_type", "phone_scroll", "phone_swipe",
    "phone_open", "phone_back", "phone_home", "phone_press", "phone_goto",
    "swipe", "type", "key", "clear", "back", "home", "recent",
    "start_app", "stop_app", "screenshot", "get_ui_state", DEVICE_SNAPSHOT_TOOL,
  ]);
  const REPLAY_ACTION_TOOLS = new Set([
    "phone_tap", "phone_longTap", "phone_type", "phone_scroll", "phone_swipe",
    "phone_open", "phone_back", "phone_home", "phone_press", "phone_goto",
    "swipe", "type", "key", "clear", "back",
    "home", "recent", "start_app", "stop_app",
    "tap", "open_app", "kill",
    "set_value",
  ]);
  function toolMayCaptureUi(toolName: string, args: unknown): boolean {
    const record = args && typeof args === "object" && !Array.isArray(args)
      ? args as Record<string, unknown>
      : {};
    if (toolName === "get_ui_state" || toolName === DEVICE_SNAPSHOT_TOOL) return true;
    if (!UI_CAPTURE_TOOLS.has(toolName)) return false;
    const normalized = normalizeCapture(record.capture);
    return normalized !== null && normalized.ui !== false;
  }

  registerToolEvents(mobile);

  const lifecycle = registerLifecycle(mobile);
  const {
    deliverPendingFailure,
  } = lifecycle;

  async function settleMechanical(status: "completed" | "failed", message: string, interactCode?: RunnerReceipt,
    failureClass?: ModelUpstreamFailureClass): Promise<void> {
    const result = await buildCompletionResult(status, message, failureClass);
    if (interactCode) result.interact_code = interactCode;
    if (!config.completion_awakeable_id) return;
    try {
      await resolveAwakeable(config.control_url, config.completion_awakeable_id, result);
      noteAwakeableOutcome(config.completion_awakeable_id, "resolved");
    } catch (error) {
      console.error("[mechanical-run] resolving the completion awakeable failed:", error);
    }
  }

  const scrape = createScrape(mobile);
  const {
    clipboardText, setClipboardText, listNotifications, addressIo, readTurnDocument, openedPage,
    judgedIo, videoIo,
  } = scrape;

  const isNonRetryableCaptureStatus = (status: number | undefined): boolean =>
    status !== undefined && status >= 400 && status < 500 && status !== 404 && status !== 408 && status !== 429;
  let interactDeviceRuns: DeviceRuns | null = null;
  let directScreen: { els: () => DeviceElement[]; size: () => { width: number; height: number } } | null = null;
  let preparePromptSnapshotFloor: (() => void) | undefined;
  let flushPromptSnapshotFloor: (() => { ok: true } | { ok: false; error: string }) | undefined;

  const {
    sendIntent,
  } = createInteract(mobile);

  function withPartialOutput(result: CompletionResult, partial: PartialOutput | null): CompletionResult {
    if (!partial) return result;
    return { ...result, extractions: partial.rows, extraction_schema: partial.columns, extraction_labels: partial.labels,
      extraction_kind: partial.kind, extraction_table_title: partial.title ?? undefined, extraction_summary: partial.summary };
  }

  async function buildCompletionResult(
    status: "completed" | "failed" | "awaiting_human",
    message: string,
    failureClass?: ModelUpstreamFailureClass,
    naming: "settle" | "cancel" = "settle",
  ): Promise<CompletionResult> {
    const turnEnd = status === "completed" && interactFormats
      ? await (scrape.turnRead ??= turnEnding(() => readTurnDocument(interactFormats)))
      : undefined;
    if (pictureReader && naming === "settle" && !stopSignal?.aborted) await pictureReader.settle();
    pictureReader?.cancel();
    if (aiBilled) {
      await meteredSettled(onJudgeUsage);
      if (!judgeUsageAfterCompletion && !judgeUsageLost) {
        try { journal(USAGE_SETTLED_ENTRY, { session_id: config.session_id }); } catch (error) {
          console.warn(`[mobile-use] ${USAGE_SETTLED_ENTRY}: not journaled:`, String(error).slice(0, 200));
        }
      }
    }
    judgeUsageAfterCompletion = true;
    const totalTimeMs = Date.now() - startTime;
    const memoryStateObj = buildMemoryEntries(
      memoryState.store,
      restoredMeta,
      restoredValueKeys,
      iterations,
      memoryState.lastSnapshotId,
    );
    return {
      status,
      message,
      failure_class: failureClass,
      iterations,
      tool_calls_count: toolCallsCount,
      extractions: extractState.extractions,
      extraction_schema: extractState.schema,
      extraction_summary: extractState.summary,
      extraction_table_title: extractState.tableTitle,
      extraction_kind: extractState.kind,
      extraction_labels: extractState.labels,
      output_mode: extractState.outputMode,
      answer: extractState.outputMode === "official" ? extractState.answer : undefined,
      memory_state: memoryStateObj,
      telemetry: {
        total_prompt_tokens: promptTokens + cacheReadTokens + cacheWriteTokens,
        total_completion_tokens: completionTokens,
        estimated_cost_usd: estimatedCostUsd,
        frontier_cost_usd: frontierCostUsd,
        customer_key_cost_usd: customerKeyCostUsd,
        total_time_ms: totalTimeMs,
        false_complete_count: doneState.falseCompleteCount,
        tool_call_counts: toolCallCounts,
      },
      ...turnEnd,
    };
  }

  async function deviceVaultCapability(
    signal?: AbortSignal,
  ): Promise<{ capable: boolean; message: string }> {
    const fallback =
      "could not confirm the device redacts secrets at the source (device API unreachable). " +
      "The secret was NOT typed.";
    try {
      const body = await driver.vaultCapability(signal);
      if (!body) return { capable: false, message: fallback };
      if (body.redaction_capable === true) return { capable: true, message: "" };
      return { capable: false, message: body.message ?? fallback };
    } catch {
      return { capable: false, message: fallback };
    }
  }

  const dispatch = createDispatch(mobile);
  const {
    startDeviceClockRead, dispatchTypedVerb, viewIntent,
    channelShellThroughGuard, DEVICE_REPLY_CEILING_MS, tapGestureRefusal, iosTapGestureRefusal,
    IOS_READ_CAP, IOS_TYPED_LINE_PT,
  } = dispatch;

  const {
    captureUiViaSidecar, commitCaptureSideEffects, toFormatOptions, captureApp, nodesPackage, probeForegroundApp,
    probeForegroundPackage, PACKAGE_RE, ACTIVITY_RE,
  } = createCapture(mobile);

  const {
    allocateReplayStepIndex, reserveReplayCapture, writeEventWithReplayFrame, requestScreenshot,
    screenshotKey,
  } = createReplay(mobile);

  const {
    daemonSettleMaxMs, daemonSettleOf, postSettleSig, maybeCapture, withMaybeCapture,
    androidScreenJson, postActionWait,
  } = createSettle(mobile);

  const {
    appMapTargetLabel, secretNode, inputFocusNodes, indexedElementOrError, tapIndexedElementForText,
    textTargetParams, elementDisplayLabel, isTypeTimeout, typeTimeoutReadBack, typedFieldMismatch,
    retypeAndReadBack, typedValueConfirmed, typeMismatchMessage, typedLiteralNote, typedValueMatches,
    logTypeRetry,
  } = createTyping(mobile);

  const {
    guessedLaunchRefusal, noteLaunchFailure, openAppFailureHint, typeVaultSecret,
  } = registerUtilityTools(mobile);

  config.catalog_install_enabled = config.platform === "android" && !!catalogInstaller && await catalogInstaller.eligible();
  if (config.catalog_install_enabled && catalogInstaller) registerToolMU({
    name: "install_app",
    label: "Install App",
    promptSnippet: TOOL_SNIPPETS.install_app,
    description: "Install and launch an Android package from the available catalog on the current bound device. " +
      "No file path or download URL is accepted. Returns the journal status and safe error_class. " +
      "Only installed with launch_status=launched confirms both actions. Pending, uncertain or recovery_required " +
      "is not success; do not start a new installation to retry it. Repeated calls in this turn reuse the same pinned request.",
    parameters: Type.Object({ package: Type.String({ maxLength: 255 }), progress: ProgressField }),
    async execute(_toolCallId, params, signal) {
      await processProgressField(params.progress as ProgressFieldInput);
      deviceMutationSeq++;
      const result = await catalogInstaller.install(typeof params.package === "string" ? params.package : "", signal).finally(() => { deviceMutationSeq++; });
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: { ...result, ok: result.status === "installed" && result.launch_status === "launched" },
      };
    },
  });

  const screen = createScreenReads(mobile);
  const {
    turnReader, screenReaderFor, captureForScreen, chromeRecovery, uiStateResult, screenReaderNow,
    pictureReader, NO_SCREEN_READER, newScreenReader, interruptionLookFor, frameTakenAt, frameAfter,
    opensOnTree, readScreenWithApp, commitScreenRead, chromeChecked, tapSpace, screenSession, iosMeasuredPoints,
    firstScreenAsTheAppReads, deviceReadFields, deviceProgressField, screenSnapshotResult,
    byokScreenSnapshot, noteDeviceRead, imageCheckCrops, enrichChromeOnlyTree, androidScreenWithOcr,
  } = screen;

  async function pauseRecordingForRestart(signal?: AbortSignal): Promise<"paused" | "not_paused" | "unconfirmed"> {
    if (!config.recording_enabled || config.recording_reserved_seconds < 1 || !config.device_id || !config.session_id) {
      return "not_paused";
    }
    const read = AbortSignal.any([AbortSignal.timeout(5_000), ...(signal ? [signal] : [])]);
    const details = await driver.deviceDetails(read).catch((error: unknown) => {
      console.error("[mobile-use] phone details unreadable before a restart, so the recording may be running; not restarting:", error);
      return undefined;
    });
    if (details === undefined) return "unconfirmed";
    if (details?.pause_recording_on_restart !== true) return "not_paused";
    if (dbConfigured() && recordingFinalized(await readRecordingStopReason().catch(() => null))) return "not_paused";
    try {
      await stopVideoRecording("park");
    } catch (error) {
      const parked = await parkedReservationState(error);
      if (!parked) {
        console.error("[mobile-use] recording pause before a restart was not confirmed; not restarting:", error);
        return "unconfirmed";
      }
      if (parked.ended) return "not_paused";
    }
    writeRecordingMarker("recording_paused", "device_restart");
    return "paused";
  }

  const RECORDING_PAUSE_UNCONFIRMED = "Lusor could not confirm the screen recording was saved before the restart, so nothing was restarted.";

  async function restartThisPhone(stop?: AbortSignal): Promise<PhoneRestartResult | { ok: false; code: "recording_pause_failed"; message: string }> {
    const services = phoneServices();
    if (!services) return RESTART_NOT_AVAILABLE;
    const paused = await pauseRecordingForRestart(stop);
    if (paused === "unconfirmed") return { ok: false, code: "recording_pause_failed", message: RECORDING_PAUSE_UNCONFIRMED };
    const result = await services.restartPhone({
      apiBaseUrl: config.api_base_url, internalApiToken: config.internal_api_token, sessionId: config.session_id,
      registration: async (sig) => {
        const info = (await driver.deviceDetails(sig))?.device_info;
        if (!info) return null;
        return { bootId: typeof info.boot_id === "string" ? info.boot_id : null,
          connectedAt: typeof info.connected_at === "number" ? info.connected_at : 0 };
      },
      signal: stop,
    });
    markDeviceMutation();
    if (paused === "paused" && (result.ok || !PHONE_MAY_BE_DOWN.has(result.code))) {
      await resumeVideoRecordingAfterRestart(stop);
    }
    return result;
  }

  registerToolMU({
    name: "phone_restart",
    label: "Restart phone",
    promptSnippet: TOOL_SNIPPETS.phone_restart,
    description:
      "Restart this phone. Use it whenever the task or the user asks to restart or reboot the phone, instead of the phone's " +
      "power menu. A cloud phone or an Android phone with full access restarts, and this call waits once (up to 2 minutes) " +
      "for it to come back, then returns the screen so you carry on with the task; apps that were open are closed. " +
      "An iPhone or an Android phone in limited access is not restarted: the result says so, and you ask the owner to " +
      "restart the phone (and unlock an iPhone), then stop. Never call it twice in a task.",
    namespace: deviceNamespace(screenSession, a11yEngine, picturesDisabled()),
    outputSchema: Type.Object({ ok: Type.Literal(true) }),
    parameters: Type.Object({ progress: Type.Optional(ProgressField) }),
    async execute(_toolCallId, params, signal) {
      await processProgressField((params as { progress: ProgressFieldInput }).progress);
      const stop = signal && stopSignal ? AbortSignal.any([signal, stopSignal]) : signal ?? stopSignal;
      const result = await restartThisPhone(stop);
      if (!result.ok && result.code === "recording_pause_failed") {
        return { content: [{ type: "text" as const, text: `${result.message} Carry on with the task without restarting the phone.` }],
        details: { error: true, reason: "recording_pause_failed" }, isError: true };
      }
      if (!result.ok) {
        return { content: [{ type: "text" as const, text: result.message }], details: { error: true, reason: result.code }, isError: true };
      }
      const screen = await startup.readScreenForModel(AbortSignal.any([AbortSignal.timeout(30_000), ...(stop ? [stop] : [])])).catch(() => null);
      const shown = screen?.ok ? screen.content.map((c) => c.text).join("\n") : null;
      const text = `The phone restarted and is back after ${result.seconds} s; apps that were open are closed. ` +
        (shown ? `Carry on with the task from this screen.\n\nScreen after the restart:\n${shown}` : "Read the screen, then carry on with the task.");
      return { content: [{ type: "text" as const, text }], details: { ok: true, seconds: result.seconds }, structuredContent: { ok: true } };
    },
  });

  async function streamAskRefusal(signal?: AbortSignal, allowPictureMiss = false) {
    let text: string;
    if (await streamStillDown(signal)) {
      text = streamStop?.message ?? "This question was not sent: the phone's screen stream isn't reaching us right now, a problem on our side " +
        "that the person can't fix. Don't ask them about it. Wait a moment and read the screen again; if the stream stays down, the run stops by itself.";
    } else if (!allowPictureMiss && await pictureStillMissed(signal)) {
      text = "This question was not sent: the phone's screen picture isn't available right now, a problem on our side that the person can't " +
        "fix. Keep working from the screen layout (phone_snapshot), and don't ask them about the screen or a recording permission.";
    } else return null;
    return { content: [{ type: "text" as const, text }], details: { ok: false, reason: "stream_unavailable" } };
  }

  async function streamStillDown(signal?: AbortSignal): Promise<boolean> {
    if (streamDown.misses > 0 && !streamStop) await captureForScreen(signal ?? AbortSignal.timeout(DEVICE_REPLY_CEILING_MS), { settle: false });
    return streamDown.misses > 0 || streamStop !== undefined;
  }

  async function pictureStillMissed(signal?: AbortSignal): Promise<boolean> {
    if (pictureMissed) await captureForScreen(signal ?? AbortSignal.timeout(DEVICE_REPLY_CEILING_MS), { settle: false });
    return pictureMissed;
  }

  registerHumanTools(mobile);

  registerDone(mobile);

  function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve(true);
      const onAbort = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve(false);
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  async function chainUiRead(label: string, signal?: AbortSignal, extraSettleMs = 0, postDelay = true, chromeRecovery = true): Promise<ChainRead | { error: string }> {
    const early = postDelay && extraSettleMs === 0 ? await postActionWait(label, { ui: true }, signal) : undefined;
    if (early?.aborted) return { error: "aborted" };
    const settle = early ? 0 : (postDelay ? config.adb_post_delay_ms : 0) + extraSettleMs;
    if (settle > 0 && (await sleepWithAbort(settle, signal))) return { error: "aborted" };
    const read: CaptureBundleResult = early?.bundle ? { ok: true, bundle: early.bundle } : await captureUiViaSidecar({ ui: true }, signal);
    if (!read.ok) return { error: `UI read failed: ${read.error}` };
    const cap = { ok: true as const, bundle: chromeRecovery ? await chromeChecked(read.bundle, signal) : read.bundle };
    await commitCaptureSideEffects(cap.bundle);
    const size = androidScreenSize(cap.bundle.screen_dimensions, cap.bundle.interactive);
    return {
      tree: cap.bundle.elements,
      elements: cap.bundle.interactive,
      summary: `${CHAIN_UI_STATE_PREFIX}${label} (${cap.bundle.element_count} interactive @ ${cap.bundle.screen_dimensions}):\n${shownTree(cap.bundle.elements, cap.bundle.ids)}`,
      size,
      area: size ? scrollAreaFromNodes(cap.bundle.nodes, size) : undefined,
      bundle: cap.bundle,
    };
  }

  function androidScreenSize(dimensions: string, elements: readonly IndexedElement[]): ScrollSize | undefined {
    const m = /^(\d+)\s*x\s*(\d+)/i.exec(dimensions);
    if (m && Number(m[1]) > 0 && Number(m[2]) > 0) return { width: Number(m[1]), height: Number(m[2]) };
    const width = Math.max(0, ...elements.map((e) => e.bounds.right));
    const height = Math.max(0, ...elements.map((e) => e.bounds.bottom));
    return width > 0 && height > 0 ? { width, height } : undefined;
  }

  let iosMap: IosMap | null = null;
  let iosReadHold: IosReadHold | null = null;

  const {
    mapShot, sessionShotCache, registerDeviceMode, deviceScriptHooks,
  } = createDeviceHooks(mobile);

  type GestureSchemas = { swipeCatch: number | null; heldDrag: number | null; slowDrag: number | null };
  const gestureSchemaLookup = revalidating(async (): Promise<GestureSchemas | null> => {
    const num = (v: unknown) => (typeof v === "number" ? v : null);
    try {
      const info = (await driver.deviceDetails(AbortSignal.timeout(5_000)))?.device_info;
      if (!info) return null;
      return { swipeCatch: num(info.swipe_catch_schema), heldDrag: num(info.held_drag_schema), slowDrag: num(info.slow_drag_ms) };
    } catch { return null; }
  }, (v) => v !== null);
  const gestureSchemas = async (stop?: AbortSignal): Promise<GestureSchemas> => {
    const none = { swipeCatch: null, heldDrag: null, slowDrag: null };
    if (!stop) return (await gestureSchemaLookup()) ?? none;
    if (stop.aborted) return none;
    let onAbort = () => {};
    const stopped = new Promise<null>((resolve) => { onAbort = () => resolve(null); stop.addEventListener("abort", onAbort, { once: true }); });
    try { return (await Promise.race([gestureSchemaLookup(), stopped])) ?? none; } finally { stop.removeEventListener("abort", onAbort); }
  };
  let iosNativeRoute: boolean | undefined;
  let iosReadSettles = false;
  const iosTakesHidKeys = async (signal?: AbortSignal): Promise<boolean> => {
    if (config.platform !== "ios") return false;
    if (iosNativeRoute === undefined) await send.readScreenNow?.(signal);
    return iosNativeRoute === true;
  };
  const deviceProfile = async (signal?: AbortSignal): Promise<DeviceProfile> => {
    const g = await gestureSchemas(signal);
    const schemas = { swipeCatchSchema: g.swipeCatch, heldDragSchema: g.heldDrag };
    return resolveDeviceProfile({ platform: config.platform, route: observedRoute({ platform: config.platform, nativeTunnel: iosNativeRoute, ...schemas }),
      ...schemas, slowDragMs: g.slowDrag, readMode: readPolicy.base, frameTracker: frameTrackerOn(), checkerConfigured: sessionCheckerProblem() === null });
  };
  function storeMapShot(image: JevImage, label: string, step: number | null): { id: string; uploaded: Promise<boolean> } | null {
    const store = artifactStore();
    if (screenshotsBlocked() || !store || !config.session_id || !dbConfigured() || step === null) return null;
    const id = crypto.randomUUID(), at = new Date().toISOString();
    const key = screenshotKey(id);
    const drop = (why: string) => { console.warn(`[crawl] screenshot ${id} (${label}) not kept: ${why}`); return false; };
    const uploaded = (async () => {
      const receipt = await store.register("screenshot", config.session_id, key, at);
      if (receipt === null) return drop("its history copy was not registered");
      if (screenshotsBlocked()) { await store.complete(receipt, false).catch(() => {}); return drop("screenshots were blocked before its upload"); }
      const put = await store.put(key, Buffer.from(image.data, "base64"), image.mimeType, { signal: AbortSignal.timeout(20_000) });
      if (!put.ok) return drop(`store HTTP ${put.status}`);
      await store.complete(receipt, true).catch(() => console.warn(`[crawl] screenshot ${id}: its history copy receipt is unresolved`));
      await db().insertScreenshot({ id, session_id: config.session_id, command_id: id, object_key: key, timestamp: at, step_index: step });
      console.info(`[crawl] screenshot kept ${id} step=${step} (${label})`);
      return true;
    })().catch((e) => drop(cut(e instanceof Error ? e.message : String(e), 200, "")));
    return { id, uploaded };
  }
  function keepMapShot(image: JevImage, label: string, step: number | null): string | null {
    return storeMapShot(image, label, step)?.id ?? null;
  }
  async function keepMapShotUploaded(image: JevImage, label: string, step: number | null): Promise<string | null> {
    const shot = storeMapShot(image, label, step);
    if (!shot) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), 30_000); });
    try { return (await Promise.race([shot.uploaded, late])) ? shot.id : null; } finally { clearTimeout(timer); }
  }
  async function keepStreamShot(signal?: AbortSignal): Promise<{ ok: true } | { ok: false; error: string }> {
    const image = screenshotsBlocked() ? null : await captureForScreen(signal ?? AbortSignal.timeout(4_000), { settle: false, probe: true }).catch(() => null);
    if (screenshotsBlocked()) return { ok: false, error: screenshotExposureError };
    if (!image) return { ok: false, error: "the video stream did not supply a fresh frame" };
    keepMapShot(image, "screenshot", allocateReplayStepIndex());
    return { ok: true };
  }
  async function mapListing(signal?: AbortSignal, fresh: boolean | "verified" = false): Promise<ListingView | { error: string }> {
    try {
      return await pictureReader!.crawlListing(signal ?? AbortSignal.timeout(30_000), fresh, commitScreenRead);
    } catch (e) {
      if (signal?.aborted) throw e;
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  const {
    interactEngine, crawlHandle,
  } = registerEngine(mobile);

  const shellDispatchOutcome = (r: ShellCommandResult, extraDetails?: Record<string, unknown>): InteractDispatchOutcome<DeviceElement> =>
    r.ok
      ? {
          ok: true,
          ...(r.reply !== undefined ? { reply: r.reply } : {}),
          ...(r.capture !== undefined || extraDetails
            ? { details: { ...(r.capture !== undefined ? { capture: r.capture } : {}), ...extraDetails } }
            : {}),
        }
      : {
          ok: false,
          error: r.error_message,
          ...(r.unsupported ? { unsupported: true as const } : {}),
        };

  registerAndroid(mobile);

  registerIos(mobile);

  if (!picturesDisabled()) registerImageCheck(mobile);

  if (!picturesDisabled()) registerVideoWatch(mobile);
  else setWatchVideoAvailable(config, false);

  pi.on("tool_result", (event) => {
    if (event.parentToolCallId || event.toolName === "done" || pendingTreeDowngradeNotice === null) return undefined;
    const notice = pendingTreeDowngradeNotice;
    pendingTreeDowngradeNotice = null;
    return { content: [...(event.content ?? []), { type: "text" as const, text: notice }] };
  });

  const {
    installPersistenceFilter, persistenceFilterRefusal,
  } = registerPersistence(mobile);

  return mobile;

  function sessionBindings() {
    return {
      transcript, stopSignal, runStopSignal, systemProbeJudge, requestAudit, openedAt, deviceDriver, piRetriesModel,
      screenshotSink, sendCheckModel, pi, popupAnswers, console, env, envFlagSession, interactCodeRun,
      interactDirectRun, modelFreeTurn, interactUrlRun, systemScrape, scrapeSpec, interactTurn,
      interactFormats, videoCrawl, crawlSpec, aiBilled, config, a11yEngine, a11yKeyRefusal,
      mechanicalRun, readMode, readPolicy, byokVision, byokScreen, byokRead, knownApp, knowApp, reads,
      driver, launching, addTaskApp, seedTaskApps, startTask, foregroundAnswerNow, foregroundNow,
      launchAnswer, PHONE_RECONNECTED, PHONE_DROP_STATUSES, INJECTED_VERBS,
      recoverFromInjectionFailures, waitForPhone, STREAM_STOP, IOS_NO_STREAM_STOP, noteStreamMiss,
      noteStreamFrame, treeAnswers, streamPicturesGone, servedFromTree, scrapeStreamStop, stopForStream,
      treeInContent, noteScreenRead, markDeviceMutation, notePostSettleRead,
      notePostSettleAction, takeDeviceTicket, releaseDeviceTicket, registerToolMU, egressToolResult,
      injectUserFlag, elementsShowRegisteredValue, setSavedFrameHold, noteCaptureForSaveHold,
      journalJudgeVerdict, journalTokenRate, billCarriedJudgeUsage, eventScreen, readElementIds,
      withWebRows, noteScreen, typedTaskRefusal, postActionFrame, matchTypedField, recordJudgeStep,
      recordUsage, recordHitlAsk, noteRepeatScreenRead, applyRepeatVerdict, endForNoProgress,
      parkForHuman, continueTask, consumeInternalContinuation, drainPendingReplayCapturesBeforeExposure,
      awaitReplayCapturesBeforeMutation, toolMayCaptureUi, settleMechanical, withPartialOutput,
      buildCompletionResult, deviceVaultCapability, streamAskRefusal, streamStillDown, sleepWithAbort,
      chainUiRead, androidScreenSize, keepMapShot, keepMapShotUploaded, keepStreamShot, mapListing,
      get vault() { return vault; },
      get reopenApp() { return reopenApp; },
      set reopenApp(value: typeof reopenApp) { reopenApp = value; },
      get lastNamed() { return lastNamed; },
      get broughtBy() { return broughtBy; },
      set broughtBy(value: typeof broughtBy) { broughtBy = value; },
      get phoneOffline() { return phoneOffline; },
      get streamStop() { return streamStop; },
      get pictureMissed() { return pictureMissed; },
      set pictureMissed(value: typeof pictureMissed) { pictureMissed = value; },
      get picturesGone() { return picturesGone; },
      picturesDisabled,
      get abortRun() { return abortRun; },
      set abortRun(value: typeof abortRun) { abortRun = value; },
      get recordingStartedAt() { return recordingStartedAt; },
      get sessionStartedAt() { return sessionStartedAt; },
      get recordingBudgetDeadlineMs() { return recordingBudgetDeadlineMs; },
      get stopVideoRecording() { return stopVideoRecording; },
      get writeRecordingMarker() { return writeRecordingMarker; },
      get stopVideoRecordingAtTerminal() { return stopVideoRecordingAtTerminal; },
      get requestTerminalVideoStop() { return requestTerminalVideoStop; },
      get sessionHasSecrets() { return sessionHasSecrets; },
      get replayCaptureClosing() { return replayCaptureClosing; },
      set replayCaptureClosing(value: typeof replayCaptureClosing) { replayCaptureClosing = value; },
      get screenshotsBlocked() { return screenshotsBlocked; },
      get screenshotExposureError() { return screenshotExposureError; },
      get screenshotExposureResult() { return screenshotExposureResult; },
      get replayCaptureEnabled() { return replayCaptureEnabled; },
      get offerScreenshot() { return offerScreenshot; },
      get suppressReplayForSessionSecret() { return suppressReplayForSessionSecret; },
      get restoreReplayGateFromJournal() { return restoreReplayGateFromJournal; },
      get typedSecretValues() { return typedSecretValues; },
      get egress() { return egress; },
      get jevAskEgress() { return jevAskEgress; },
      get jevAskTextEgress() { return jevAskTextEgress; },
      get jevConfigProblem() { return jevConfigProblem; },
      get sessionCheckerProblem() { return sessionCheckerProblem; },
      get sessionLocates() { return sessionLocates; },
      get egressDeep() { return egressDeep; },
      get journal() { return journal; },
      get egressText() { return egressText; },
      get judge() { return judge; },
      get extract() { return extract; },
      get filterCompletion() { return filterCompletion; },
      get resolveAwakeable() { return resolveAwakeable; },
      get rejectAwakeable() { return rejectAwakeable; },
      get UNCONFIRMED_SAVE_ID() { return UNCONFIRMED_SAVE_ID; },
      get ambiguousSaveMarkers() { return ambiguousSaveMarkers; },
      get ensureScrubRegistryComplete() { return ensureScrubRegistryComplete; },
      get rebuildScrubRegistryFromJournal() { return rebuildScrubRegistryFromJournal; },
      get redactSecretsFromString() { return redactSecretsFromString; },
      get redactSecretsFromNodes() { return redactSecretsFromNodes; },
      get toolCallContext() { return toolCallContext; },
      get deviceMutationCalls() { return deviceMutationCalls; },
      get taskActedOnDevice() { return taskActedOnDevice; },
      set taskActedOnDevice(value: typeof taskActedOnDevice) { taskActedOnDevice = value; },
      get taskDelegated() { return taskDelegated; },
      set taskDelegated(value: typeof taskDelegated) { taskDelegated = value; },
      get beforeAgentStartResets() { return beforeAgentStartResets; },
      get sendTreeFresh() { return sendTreeFresh; },
      set sendTreeFresh(value: typeof sendTreeFresh) { sendTreeFresh = value; },
      get deviceMutationSeq() { return deviceMutationSeq; },
      set deviceMutationSeq(value: typeof deviceMutationSeq) { deviceMutationSeq = value; },
      get readCacheSeq() { return readCacheSeq; },
      get invalidateReadCaches() { return invalidateReadCaches; },
      get deliveredMutations() { return deliveredMutations; },
      set deliveredMutations(value: typeof deliveredMutations) { deliveredMutations = value; },
      get isReadVerb() { return isReadVerb; },
      get committedReadSeq() { return committedReadSeq; },
      set committedReadSeq(value: typeof committedReadSeq) { committedReadSeq = value; },
      get treeRevision() { return treeRevision; },
      get elementRevisions() { return elementRevisions; },
      get activeTransport() { return activeTransport; },
      set activeTransport(value: typeof activeTransport) { activeTransport = value; },
      get dispatchContext() { return dispatchContext; },
      get deviceMutationAtMs() { return deviceMutationAtMs; },
      set deviceMutationAtMs(value: typeof deviceMutationAtMs) { deviceMutationAtMs = value; },
      get readIsCurrent() { return readIsCurrent; },
      get latestReadIsTree() { return latestReadIsTree; },
      set latestReadIsTree(value: typeof latestReadIsTree) {
        latestReadIsTree = value;
        if (!value) currentTreeSystemUi = false;
      },
      get SEND_CACHE_MAX_AGE_MS() { return SEND_CACHE_MAX_AGE_MS; },
      get STREAM_CAPTURE_TIMEOUT_MS() { return STREAM_CAPTURE_TIMEOUT_MS; },
      get lastReadAtMs() { return lastReadAtMs; },
      set lastReadAtMs(value: typeof lastReadAtMs) { lastReadAtMs = value; },
      get sendScreens() { return sendScreens; },
      get sendScreenPkgs() { return sendScreenPkgs; },
      get lastReadTree() { return lastReadTree; },
      set lastReadTree(value: typeof lastReadTree) {
        lastReadTree = value;
        if (value !== null) revokeSendOverrideIfNavigated({ tree: value });
      },
      get sendRefusals() { return send.sendRefusals; },
      set sendRefusals(value: typeof send.sendRefusals) { send.sendRefusals = value; },
      get refusedSendTargets() { return refusedSendTargets; },
      get noteUserSendReply() { return noteUserSendReply; },
      get hasPendingSendRefusal() { return hasPendingSendRefusal; },
      get revokeSendOverrideIfNavigated() { return revokeSendOverrideIfNavigated; },
      get SCREEN_READ_FAILED_TEXT() { return SCREEN_READ_FAILED_TEXT; },
      get readScreenNow() { return send.readScreenNow; },
      set readScreenNow(value: typeof send.readScreenNow) { send.readScreenNow = value; },
      get freshScreenRead() { return send.freshScreenRead; },
      set freshScreenRead(value: typeof send.freshScreenRead) { send.freshScreenRead = value; },
      get readTreeNow() { return send.readTreeNow; },
      set readTreeNow(value: typeof send.readTreeNow) { send.readTreeNow = value; },
      get extractSession() { return extractSession; },
      get transferForm() { return send.transferForm; },
      set transferForm(value: typeof send.transferForm) { send.transferForm = value; },
      get transferImage() { return send.transferImage; },
      set transferImage(value: typeof send.transferImage) { send.transferImage = value; },
      get noteTransferTyped() { return noteTransferTyped; },
      get forgetTransferField() { return forgetTransferField; },
      get transferPositions() { return transferPositions; },
      get transferOrder() { return transferOrder; },
      get deviceMutationVerbs() { return deviceMutationVerbs; },
      get POST_SETTLE_NEUTRAL_TOOLS() { return POST_SETTLE_NEUTRAL_TOOLS; },
      get postSettleSeq() { return postSettleSeq; },
      set postSettleSeq(value: typeof postSettleSeq) { postSettleSeq = value; },
      get postSettleCalls() { return postSettleCalls; },
      get postSettleAction() { return postSettleAction; },
      get uiReadMsEstimate() { return uiReadMsEstimate; },
      set uiReadMsEstimate(value: typeof uiReadMsEstimate) { uiReadMsEstimate = value; },
      get deviceTickets() { return deviceTickets; },
      get codemodeScheduled() { return codemodeScheduled; },
      get activeDeviceExecutions() { return activeDeviceExecutions; },
      get restoredState() { return restoredState; },
      get inputFocusByCapture() { return inputFocusByCapture; },
      get lastCaptureSnapshot() { return lastCaptureSnapshot; },
      set lastCaptureSnapshot(value: typeof lastCaptureSnapshot) { lastCaptureSnapshot = value; },
      get nextUiStateIndex() { return nextUiStateIndex; },
      set nextUiStateIndex(value: typeof nextUiStateIndex) { nextUiStateIndex = value; },
      get nextReplayStepIndex() { return nextReplayStepIndex; },
      set nextReplayStepIndex(value: typeof nextReplayStepIndex) { nextReplayStepIndex = value; },
      get extractState() { return extractState; },
      get memoryState() { return memoryState; },
      get doneState() { return doneState; },
      get ledgerState() { return ledgerState; },
      get lastInteractiveElements() { return lastInteractiveElements; },
      set lastInteractiveElements(value: typeof lastInteractiveElements) { lastInteractiveElements = value; },
      get androidOcrFallbackEls() { return androidOcrFallbackEls; },
      set androidOcrFallbackEls(value: typeof androidOcrFallbackEls) { androidOcrFallbackEls = value; },
      get lastAndroidScreenEls() { return lastAndroidScreenEls; },
      set lastAndroidScreenEls(value: typeof lastAndroidScreenEls) { lastAndroidScreenEls = value; },
      get lastCaptureNodes() { return lastCaptureNodes; },
      set lastCaptureNodes(value: typeof lastCaptureNodes) {
        lastCaptureNodes = value;
        currentTreeSystemUi = nodesHaveSystemUi(value);
      },
      get captureCommitSeq() { return captureCommitSeq; },
      set captureCommitSeq(value: typeof captureCommitSeq) { captureCommitSeq = value; },
      get captureSeqAtType() { return captureSeqAtType; },
      set captureSeqAtType(value: typeof captureSeqAtType) { captureSeqAtType = value; },
      get tapRowWatch() { return tapRowWatch; },
      set tapRowWatch(value: typeof tapRowWatch) { tapRowWatch = value; },
      get tapRowNote() { return tapRowNote; },
      set tapRowNote(value: typeof tapRowNote) { tapRowNote = value; },
      get lastCaptureKeyboard() { return lastCaptureKeyboard; },
      set lastCaptureKeyboard(value: typeof lastCaptureKeyboard) { lastCaptureKeyboard = value; },
      get lastCaptureSize() { return lastCaptureSize; },
      set lastCaptureSize(value: typeof lastCaptureSize) { lastCaptureSize = value; },
      get keyboardHint() { return keyboardHint; },
      set keyboardHint(value: typeof keyboardHint) { keyboardHint = value; },
      get iosSaveRead() { return iosSaveRead; },
      set iosSaveRead(value: typeof iosSaveRead) { iosSaveRead = value; },
      get saveFrameHold() { return saveFrameHold; },
      set saveFrameHold(value: typeof saveFrameHold) { saveFrameHold = value; },
      get saveHoldUnverifiable() { return saveHoldUnverifiable; },
      set saveHoldUnverifiable(value: typeof saveHoldUnverifiable) { saveHoldUnverifiable = value; },
      get saveSecretsPending() { return saveSecretsPending; },
      set saveSecretsPending(value: typeof saveSecretsPending) { saveSecretsPending = value; },
      get appendLedgerLine() { return appendLedgerLine; },
      get markLedgerRunBoundary() { return markLedgerRunBoundary; },
      get loadLedgerFromDisk() { return loadLedgerFromDisk; },
      get assembleLedgerRows() { return assembleLedgerRows; },
      get resolveLedgerPath() { return resolveLedgerPath; },
      get mergeLedgerAndModelRows() { return mergeLedgerAndModelRows; },
      get dropRepeatedLedgerRows() { return dropRepeatedLedgerRows; },
      get buildProgressInjection() { return buildProgressInjection; },
      get processProgressField() { return processProgressField; },
      get smsSessionStartedAtMs() { return smsSessionStartedAtMs; },
      get restoreSmsSessionStart() { return restoreSmsSessionStart; },
      get iterations() { return iterations; },
      get toolCallsCount() { return toolCallsCount; },
      set toolCallsCount(value: typeof toolCallsCount) { toolCallsCount = value; },
      get estimatedCostUsd() { return estimatedCostUsd; },
      get frontierCostUsd() { return frontierCostUsd; },
      get customerKeyCostUsd() { return customerKeyCostUsd; },
      get toolCallCounts() { return toolCallCounts; },
      get judgeTask() { return judgeTask; },
      set judgeTask(value: typeof judgeTask) { judgeTask = value; },
      get noTaskAskRefused() { return noTaskAskRefused; },
      set noTaskAskRefused(value: typeof noTaskAskRefused) { noTaskAskRefused = value; },
      get taskReminder() { return taskReminder; },
      set taskReminder(value: typeof taskReminder) { taskReminder = value; },
      get judgeSteps() { return judgeSteps; },
      set judgeSteps(value: typeof judgeSteps) { judgeSteps = value; },
      get judgeSessionClosed() { return judgeSessionClosed; },
      set judgeSessionClosed(value: typeof judgeSessionClosed) { judgeSessionClosed = value; },
      get onJudgeUsage() { return onJudgeUsage; },
      get askHumanSteering() { return askHumanSteering; },
      get elementIds() { return elementIds; },
      set elementIds(value: typeof elementIds) { elementIds = value; },
      get currentScreen() { return currentScreen; },
      set currentScreen(value: typeof currentScreen) { currentScreen = value; },
      get screenReadSeq() { return screenReadSeq; },
      set screenReadSeq(value: typeof screenReadSeq) { screenReadSeq = value; },
      get appMap() { return appMap; },
      get chainScreens() { return chainScreens; },
      get idsRestartNote() { return idsRestartNote; },
      set idsRestartNote(value: typeof idsRestartNote) { idsRestartNote = value; },
      get deviceClock() { return deviceClock; },
      get clockHeadedCalls() { return clockHeadedCalls; },
      get runStartedAtMs() { return runStartedAtMs; },
      set runStartedAtMs(value: typeof runStartedAtMs) { runStartedAtMs = value; },
      get screenTrail() { return screenTrail; },
      set screenTrail(value: typeof screenTrail) { screenTrail = value; },
      get readEvidence() { return readEvidence; },
      get SEEN_IMAGES_KEPT() { return SEEN_IMAGES_KEPT; },
      get seenImages() { return seenImages; },
      get readSeenImages() { return readSeenImages; },
      get provenance() { return provenance; },
      get typedTask() { return typedTask; },
      set typedTask(value: typeof typedTask) { typedTask = value; },
      get fieldChecker() { return fieldChecker; },
      get sourceCorpus() { return sourceCorpus; },
      get fieldCheck() { return fieldCheck; },
      set fieldCheck(value: typeof fieldCheck) { fieldCheck = value; },
      get typedTaskPrompted() { return typedTaskPrompted; },
      set typedTaskPrompted(value: typeof typedTaskPrompted) { typedTaskPrompted = value; },
      get typedTaskKey() { return typedTaskKey; },
      set typedTaskKey(value: typeof typedTaskKey) { typedTaskKey = value; },
      get typedTaskUi() { return typedTaskUi; },
      set typedTaskUi(value: typeof typedTaskUi) { typedTaskUi = value; },
      get typedTaskCalls() { return typedTaskCalls; },
      get questionGuard() { return questionGuard; },
      set questionGuard(value: typeof questionGuard) { questionGuard = value; },
      get questionCalls() { return questionCalls; },
      get groundingRefusals() { return groundingRefusals; },
      set groundingRefusals(value: typeof groundingRefusals) { groundingRefusals = value; },
      get softGroundingRefused() { return softGroundingRefused; },
      set softGroundingRefused(value: typeof softGroundingRefused) { softGroundingRefused = value; },
      get missingAnswerRefused() { return missingAnswerRefused; },
      set missingAnswerRefused(value: typeof missingAnswerRefused) { missingAnswerRefused = value; },
      get factRefusals() { return factRefusals; },
      set factRefusals(value: typeof factRefusals) { factRefusals = value; },
      get noAttemptRefusals() { return noAttemptRefusals; },
      set noAttemptRefusals(value: typeof noAttemptRefusals) { noAttemptRefusals = value; },
      get evidenceSeeded() { return evidenceSeeded; },
      set evidenceSeeded(value: typeof evidenceSeeded) { evidenceSeeded = value; },
      get lastDeviceMutationAtMs() { return lastDeviceMutationAtMs; },
      set lastDeviceMutationAtMs(value: typeof lastDeviceMutationAtMs) { lastDeviceMutationAtMs = value; },
      get awakeableResolved() { return awakeableResolved; },
      set awakeableResolved(value: typeof awakeableResolved) { awakeableResolved = value; },
      get spendCapStopped() { return spendCapStopped; },
      get markSpendCapStopped() { return markSpendCapStopped; },
      get stopForSpendCap() { return stopForSpendCap; },
      get balanceCapReached() { return balanceCapReached; },
      get promptCapReached() { return promptCapReached; },
      get beginMidCompaction() { return beginMidCompaction; },
      get finishMidCompaction() { return finishMidCompaction; },
      get parkState() { return parkState; },
      get credentialRefusal() { return credentialRefusal; },
      get lastSteeringTimestamp() { return lastSteeringTimestamp; },
      set lastSteeringTimestamp(value: typeof lastSteeringTimestamp) { lastSteeringTimestamp = value; },
      get releasePendingRecordingReservation() { return releasePendingRecordingReservation; },
      get deviceEventCalls() { return deviceEventCalls; },
      get eventParentTool() { return eventParentTool; },
      get writeEvent() { return writeEvent; },
      get lastEventEmittedMs() { return activity.lastEventEmittedMs; },
      set lastEventEmittedMs(value: typeof activity.lastEventEmittedMs) { activity.lastEventEmittedMs = value; },
      get noteDeviceAnswer() { return noteDeviceAnswer; },
      get skillsAppliedEmitted() { return activity.skillsAppliedEmitted; },
      set skillsAppliedEmitted(value: typeof activity.skillsAppliedEmitted) { activity.skillsAppliedEmitted = value; },
      get EVENT_INSERT_TIMEOUT_MS() { return EVENT_INSERT_TIMEOUT_MS; },
      get enqueueEventWrite() { return enqueueEventWrite; },
      get insertEvent() { return insertEvent; },
      get modelSpec() { return modelSpec; },
      get publicModelLabel() { return publicModelLabel; },
      get heldPictures() { return heldPictures; },
      get chainReportedFailure() { return chainReportedFailure; },
      get toolFailed() { return toolFailed; },
      get persistUiState() { return persistUiState; },
      get routedTurn() { return routedTurn; },
      set routedTurn(value: typeof routedTurn) { routedTurn = value; },
      get repeatWatch() { return repeatWatch; },
      get repeatDetector() { return repeatDetector; },
      get noProgressStop() { return noProgressStop; },
      set noProgressStop(value: typeof noProgressStop) { noProgressStop = value; },
      get noProgressBlockedCalls() { return noProgressBlockedCalls; },
      set noProgressBlockedCalls(value: typeof noProgressBlockedCalls) { noProgressBlockedCalls = value; },
      get pendingNoProgressNotice() { return pendingNoProgressNotice; },
      set pendingNoProgressNotice(value: typeof pendingNoProgressNotice) { pendingNoProgressNotice = value; },
      get lastRepeatScreenFp() { return lastRepeatScreenFp; },
      get codemodeCalls() { return codemodeCalls; },
      get repeatCallBefore() { return repeatCallBefore; },
      get modelResumed() { return modelResumed; },
      set modelResumed(value: typeof modelResumed) { modelResumed = value; },
      get proseContinuations() { return proseContinuations; },
      set proseContinuations(value: typeof proseContinuations) { proseContinuations = value; },
      get secretAskRefused() { return secretAskRefused; },
      set secretAskRefused(value: typeof secretAskRefused) { secretAskRefused = value; },
      get secretAskBounce() { return secretAskBounce; },
      get startScreenIo() { return startup.startScreenIo; },
      set startScreenIo(value: typeof startup.startScreenIo) { startup.startScreenIo = value; },
      get readScreenForModel() { return startup.readScreenForModel; },
      set readScreenForModel(value: typeof startup.readScreenForModel) { startup.readScreenForModel = value; },
      get takeEarlyScreenIo() { return takeEarlyScreenIo; },
      get runEntriesFrom() { return startup.runEntriesFrom; },
      get pendingReplayCaptures() { return pendingReplayCaptures; },
      get lastAssistantInferenceModel() { return lastAssistantInferenceModel; },
      set lastAssistantInferenceModel(value: typeof lastAssistantInferenceModel) { lastAssistantInferenceModel = value; },
      get activeToolCalls() { return activeToolCalls; },
      get startedToolCallsCount() { return startedToolCallsCount; },
      set startedToolCallsCount(value: typeof startedToolCallsCount) { startedToolCallsCount = value; },
      get REPLAY_ACTION_TOOLS() { return REPLAY_ACTION_TOOLS; },
      get pendingFailureDelivery() { return lifecycle.pendingFailureDelivery; },
      get deliverPendingFailure() { return deliverPendingFailure; },
      get clipboardText() { return clipboardText; },
      get setClipboardText() { return setClipboardText; },
      get listNotifications() { return listNotifications; },
      get addressIo() { return addressIo; },
      get judgedIo() { return judgedIo; },
      get videoIo() { return videoIo; },
      get openedPage() { return openedPage; },
      get isNonRetryableCaptureStatus() { return isNonRetryableCaptureStatus; },
      get interactDeviceRuns() { return interactDeviceRuns; },
      set interactDeviceRuns(value: typeof interactDeviceRuns) { interactDeviceRuns = value; },
      get directScreen() { return directScreen; },
      set directScreen(value: typeof directScreen) { directScreen = value; },
      get sendIntent() { return sendIntent; },
      get preparePromptSnapshotFloor() { return preparePromptSnapshotFloor; },
      set preparePromptSnapshotFloor(value: typeof preparePromptSnapshotFloor) { preparePromptSnapshotFloor = value; },
      get flushPromptSnapshotFloor() { return flushPromptSnapshotFloor; },
      set flushPromptSnapshotFloor(value: typeof flushPromptSnapshotFloor) { flushPromptSnapshotFloor = value; },
      get tapGestureRefusal() { return tapGestureRefusal; },
      get iosTapGestureRefusal() { return iosTapGestureRefusal; },
      get IOS_READ_CAP() { return IOS_READ_CAP; },
      get IOS_TYPED_LINE_PT() { return IOS_TYPED_LINE_PT; },
      get startDeviceClockRead() { return startDeviceClockRead; },
      get DEVICE_REPLY_CEILING_MS() { return DEVICE_REPLY_CEILING_MS; },
      get channelShellThroughGuard() { return channelShellThroughGuard; },
      get viewIntent() { return viewIntent; },
      get dispatchTypedVerb() { return dispatchTypedVerb; },
      get lastInputAckAtMs() { return dispatch.lastInputAckAtMs; },
      get gestureCancelsAtMs() { return dispatch.gestureCancelsAtMs; },
      set gestureCancelsAtMs(value: typeof dispatch.gestureCancelsAtMs) { dispatch.gestureCancelsAtMs = value; },
      get PACKAGE_RE() { return PACKAGE_RE; },
      get ACTIVITY_RE() { return ACTIVITY_RE; },
      get captureApp() { return captureApp; },
      get nodesPackage() { return nodesPackage; },
      get toFormatOptions() { return toFormatOptions; },
      get captureUiViaSidecar() { return captureUiViaSidecar; },
      get probeForegroundPackage() { return probeForegroundPackage; },
      get probeForegroundApp() { return probeForegroundApp; },
      get commitCaptureSideEffects() { return commitCaptureSideEffects; },
      get requestScreenshot() { return requestScreenshot; },
      get allocateReplayStepIndex() { return allocateReplayStepIndex; },
      get reserveReplayCapture() { return reserveReplayCapture; },
      get writeEventWithReplayFrame() { return writeEventWithReplayFrame; },
      get daemonSettleMaxMs() { return daemonSettleMaxMs; },
      get daemonSettleOf() { return daemonSettleOf; },
      get postSettleSig() { return postSettleSig; },
      get postActionWait() { return postActionWait; },
      get maybeCapture() { return maybeCapture; },
      get androidScreenJson() { return androidScreenJson; },
      get withMaybeCapture() { return withMaybeCapture; },
      get textTargetParams() { return textTargetParams; },
      get elementDisplayLabel() { return elementDisplayLabel; },
      get appMapTargetLabel() { return appMapTargetLabel; },
      get indexedElementOrError() { return indexedElementOrError; },
      get tapIndexedElementForText() { return tapIndexedElementForText; },
      get typedValueConfirmed() { return typedValueConfirmed; },
      get typedValueMatches() { return typedValueMatches; },
      get typedFieldMismatch() { return typedFieldMismatch; },
      get retypeAndReadBack() { return retypeAndReadBack; },
      get inputFocusNodes() { return inputFocusNodes; },
      get logTypeRetry() { return logTypeRetry; },
      get isTypeTimeout() { return isTypeTimeout; },
      get typeTimeoutReadBack() { return typeTimeoutReadBack; },
      get typedLiteralNote() { return typedLiteralNote; },
      get secretNode() { return secretNode; },
      get typeMismatchMessage() { return typeMismatchMessage; },
      get typeVaultSecret() { return typeVaultSecret; },
      get openAppFailureHint() { return openAppFailureHint; },
      get noteLaunchFailure() { return noteLaunchFailure; },
      get guessedLaunchRefusal() { return guessedLaunchRefusal; },
      get iosMeasuredPoints() { return iosMeasuredPoints; },
      get tapSpace() { return tapSpace; },
      get imageCheckElement() { return screen.imageCheckElement; },
      set imageCheckElement(value: typeof screen.imageCheckElement) { screen.imageCheckElement = value; },
      get imageCheckCrops() { return imageCheckCrops; },
      get iosPointSize() { return screen.iosPointSize; },
      set iosPointSize(value: typeof screen.iosPointSize) { screen.iosPointSize = value; },
      get iosReadPoints() { return screen.iosReadPoints; },
      set iosReadPoints(value: typeof screen.iosReadPoints) { screen.iosReadPoints = value; },
      get captureForScreen() { return captureForScreen; },
      get frameTakenAt() { return frameTakenAt; },
      get frameAfter() { return frameAfter; },
      get NO_SCREEN_READER() { return NO_SCREEN_READER; },
      get newScreenReader() { return newScreenReader; },
      get pictureReader() { return pictureReader; },
      get opensOnTree() { return opensOnTree; },
      get screenReaderNow() { return screenReaderNow; },
      get screenReaderFor() { return screenReaderFor; },
      get screenSession() { return screenSession; },
      get interruptionLookFor() { return interruptionLookFor; },
      get turnReader() { return turnReader; },
      get readScreenWithApp() { return readScreenWithApp; },
      get commitScreenRead() { return commitScreenRead; },
      get byokScreenSnapshot() { return byokScreenSnapshot; },
      get screenSnapshotResult() { return screenSnapshotResult; },
      get firstScreenAsTheAppReads() { return firstScreenAsTheAppReads; },
      get deviceReadNote() { return screen.deviceReadNote; },
      set deviceReadNote(value: typeof screen.deviceReadNote) { screen.deviceReadNote = value; },
      get deviceReadFields() { return deviceReadFields; },
      get deviceProgressField() { return deviceProgressField; },
      get noteDeviceRead() { return noteDeviceRead; },
      get chromeRecovery() { return chromeRecovery; },
      get chromeChecked() { return chromeChecked; },
      get enrichChromeOnlyTree() { return enrichChromeOnlyTree; },
      get androidScreenWithOcr() { return androidScreenWithOcr; },
      get uiStateResult() { return uiStateResult; },
      get iosMap() { return iosMap; },
      set iosMap(value: typeof iosMap) { iosMap = value; },
      get iosReadHold() { return iosReadHold; },
      set iosReadHold(value: typeof iosReadHold) { iosReadHold = value; },
      get mapShot() { return mapShot; },
      get sessionShotCache() { return sessionShotCache; },
      get deviceScriptHooks() { return deviceScriptHooks; },
      get registerDeviceMode() { return registerDeviceMode; },
      get iosNativeRoute() { return iosNativeRoute; },
      set iosNativeRoute(value: typeof iosNativeRoute) { iosNativeRoute = value; },
      get iosReadSettles() { return iosReadSettles; },
      set iosReadSettles(value: boolean) { iosReadSettles = value; },
      get iosTakesHidKeys() { return iosTakesHidKeys; },
      get deviceProfile() { return deviceProfile; },
      get interactEngine() { return interactEngine; },
      get crawlHandle() { return crawlHandle; },
      get shellDispatchOutcome() { return shellDispatchOutcome; },
      get installPersistenceFilter() { return installPersistenceFilter; },
      get persistenceFilterRefusal() { return persistenceFilterRefusal; },
    };
  }
}
