import { DEVICE_CLOCK_TIMEOUT_MS } from "@lusor/local/device-clock";
import { BLANK_PAGE, WEB_ADDRESS } from "../../chrome-webview.js";
import { keyboardHintAfterVerb } from "@lusor/local/keyboard-rect";
import type { ChannelShellOutcome, VerbFailureKind } from "@lusor/local/device-driver";
import { PHONE_LOCKED, type SendGateSkip } from "../../screen-guard.js";
import { MAX_STEALTH_TEXT_CHARS, splitStealthText } from "./text-entry.js";
import type { MobileSession } from "./session.js";

export type ShellCommandResult =
  | {
      ok: true;
      stdout: string;
      stderr: string;
      exit_code: number;
      tier_used?: string;
      capture?: unknown;
      command_id?: string;
      reply?: Record<string, unknown>;
    }
  | { ok: false; error_message: string; status?: number; stdout?: string; stderr?: string; exit_code?: number; tier_used?: string; capture?: unknown; command_id?: string; unsupported?: true; failure?: VerbFailureKind };

export function createDispatch(mobile: MobileSession) {
  const {
    driver, config, deviceClock, console, injectUserFlag, markDeviceMutation, notePostSettleAction,
    awaitReplayCapturesBeforeMutation, noteDeviceAnswer, sendIntent, knowApp, addTaskApp,
    launchAnswer, egress, INJECTED_VERBS, recoverFromInjectionFailures, screenshotsBlocked,
    screenshotExposureError, PHONE_DROP_STATUSES, waitForPhone, isReadVerb, PHONE_RECONNECTED,
    deviceMutationVerbs, mechanicalRun, foregroundNow,
  } = mobile;

  // A gesture (count > 1 / hold_ms) goes out only when the phone driver
  // itself reports the bound device advertises `tap_gestures`. An older
  // driver drops the unknown params and the device taps once, so an absent
  // field (or any failure to read it) refuses: never downgrade to one tap.
  async function tapGestureRefusal(
    gesture: { params: Record<string, number> },
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (Object.keys(gesture.params).length === 0) return null;
    try {
      if ((await driver.deviceDetails(signal))?.device_info?.tap_gestures === true) return null;
    } catch {
    }
    return "unsupported on this device: count > 1 (double/multi-tap) and hold_ms (long press) need a device " +
      "that advertises single-gesture taps, and this one does not. Nothing was tapped. " +
      "Do not substitute repeated single taps.";
  }

  // The iPhone form of the same preflight. The phone driver reports what
  // the iPhone's registration proved (`tap_gestures_ios`: a double tap from any
  // Mac bridge, a long press only with the bridge's advert); anything absent or
  // unreadable refuses, because an older driver would tap once.
  async function iosTapGestureRefusal(
    gesture: { params: Record<string, number> },
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (Object.keys(gesture.params).length === 0) return null;
    let support: { count_max?: unknown; long_press?: unknown } | undefined;
    try {
      support = (await driver.deviceDetails(signal))?.device_info?.tap_gestures_ios;
    } catch {
    }
    const countMax = typeof support?.count_max === "number" ? support.count_max : 0;
    if (gesture.params.hold_ms !== undefined) {
      if (support?.long_press === true) return null;
      return "unsupported on this iPhone: long press (hold_ms) needs the Lusor Mac app to report an iPhone " +
        "driver with the long-press route, and it has not. Nothing was tapped. Update the Mac app.";
    }
    const count = gesture.params.count ?? 1;
    if (count <= countMax) return null;
    if (countMax >= 2) {
      return `unsupported on this iPhone: count ${count} — its Lusor Mac app runs at most count ${countMax} as one ` +
        "gesture. Nothing was tapped. A newer Mac app runs up to 10.";
    }
    return "unsupported on this iPhone: its registration does not advertise a double tap (count 2). " +
      "Nothing was tapped. Do not substitute repeated single taps.";
  }

  const STEALTH_VERBS = new Set(["tap", "swipe", "type"]);

  const IOS_DRIVER_RETRY_VERBS = new Set(["get_ui_state", "screenshot"]);
  const IOS_DRIVER_RETRY_MS = 15_000;
  const IOS_REREGISTER_RETRY_MS = 3_000;
  /** The iPhone driver types about 53 characters a second, so longer text goes as several types to stay inside the 10 s reply timeout. */
  const IOS_TYPE_CHUNK_CHARS = 200;
  const IOS_FRAMED_APPEND_FIRST_CHUNK_CHARS = 60;
  const IOS_READ_CAP = 512;
  const IOS_TYPED_LINE_PT = 16;

  function stealthAddedMs(verb: string, params: Record<string, unknown>): number {
    if (params.stealth !== true) return 0;
    if (verb === "tap") return 110;
    if (verb === "type") {
      const chars = typeof params.text === "string" ? [...params.text].length : 0;
      return Math.min(6_000, Math.max(0, chars - 1) * 440);
    }
    return 0;
  }

  function startDeviceClockRead(): void {
    if (!config.device_id) return;
    deviceClock.start(async (signal) => {
      const guarded = await driver.guardedScreenAction({
        kind: "dispatch",
        verb: "device_clock",
        params: {},
        sessionId: config.session_id || undefined,
        signal,
        sendGateSkip: "mechanical",
      });
      return guarded.guarded && guarded.outcome.answered && guarded.outcome.reply.ok === true
        ? guarded.outcome.reply.device_clock
        : undefined;
    }, DEVICE_CLOCK_TIMEOUT_MS);
    void deviceClock.ready().then(() => {
      const c = deviceClock.value;
      console.info(`[mobile-use] device_clock: ${c ? `${c.local} ${c.tz}${c.approximate ? " approximate" : ""}` : "none"}`);
    });
  }

  const DEVICE_REPLY_CEILING_MS = 40_000;

  function timeoutForVerb(verb: string): number {
    switch (verb) {
      case "type":
      case "start_app":
        return 11_000;
      case "swipe":
        return 9_000;
      case "screenshot":
      case "capture":
        return 21_000;
      case "list_open":
        return 31_000;
      case "nav_back":
      case "list_rows":
      case "list_scroll_to":
        return 26_000;
      default:
        return 6_000;
    }
  }

  async function channelShellThroughGuard(command: string, signal?: AbortSignal): Promise<ChannelShellOutcome> {
    const guarded = await driver.guardedScreenAction({ kind: "channel_shell", command, signal });
    return guarded.guarded ? guarded.outcome : { answered: false, status: 409, error: guarded.refused };
  }

  async function executeShellCommand(command: string, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; error_message: string; status?: number }> {
    const guarded = await driver.guardedScreenAction({
      kind: "shell",
      command: injectUserFlag(command),
      signal,
      beforeSend: async () => {
        markDeviceMutation();
        mobile.elementIds.noteAction("shell", undefined);
        notePostSettleAction("shell");
        await awaitReplayCapturesBeforeMutation();
      },
    });
    if (!guarded.guarded) return { ok: false, error_message: guarded.refused };
    const outcome = guarded.outcome;
    if (!outcome.answered) return { ok: false, error_message: outcome.error, status: outcome.status };
    noteDeviceAnswer();
    const { status, message } = outcome.reply;
    if (status === "sent") return { ok: true };
    return { ok: false, error_message: `the device did not accept the command (status: ${status ?? "none"})${message ? `: ${message}` : ""}` };
  }

  /**
   * Android's view intent for a web address (or `BLANK_PAGE`), aimed at the package `pkg`. Only "sent" comes back: the caller
   * proves the page opened (Chrome's address bar, `chromePageLoad`) or that `pkg` is in front.
   */
  async function viewIntent(href: string, pkg: string, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; text: string }> {
    if (href !== BLANK_PAGE && (href.length > 2_048 || !WEB_ADDRESS.test(href))) {
      return { ok: false, text: "the url is not a web address (http or https, at most 2,048 characters)" };
    }
    if (!/^[a-z][\w]*(\.[a-z][\w]*)+$/i.test(pkg)) return { ok: false, text: `"${pkg}" is not an Android package name` };
    const sent = driver.hasOpenIntent && config.target_user_id === null
      ? await sendIntent({ url: href.replace(/[^A-Za-z0-9\-._~:/?#[\]@!()*+,=%&]/g, encodeURIComponent), app: pkg,
        extras: { "com.android.browser.application_id": "ai.lusor" } }, signal)
        .then((o) => (o.answered ? { ok: true as const } : { ok: false as const, error_message: o.error }))
      : await executeShellCommand(
        `am start -a android.intent.action.VIEW -d '${href}' -p ${pkg} --es com.android.browser.application_id ai.lusor`, signal);
    if (!sent.ok) return { ok: false, text: sent.error_message };
    knowApp(pkg);
    addTaskApp(pkg);
    mobile.reopenApp = pkg;
    mobile.broughtBy = { before: mobile.lastNamed, launched: pkg };
    await launchAnswer(signal);
    return { ok: true };
  }

  function logIosShot(result: ShellCommandResult, started: number): void {
    const capture = (result as { capture?: Record<string, unknown> }).capture;
    const bytes = typeof capture?.byte_len === "number" ? capture.byte_len : null;
    console.info(`[ios-shot] ${JSON.stringify({
      session_id: config.session_id, command_id: (result as { command_id?: string }).command_id ?? null, ok: result.ok,
      source: capture?.source ?? null, engine_ms: capture?.ms ?? null, wall_ms: Date.now() - started,
      kb: bytes === null ? null : Math.round(bytes / 1024), stream_miss: capture?.stream_miss ?? null,
      error: result.ok ? null : egress.scrub(result.error_message).slice(0, 200),
    })}`);
  }

  function emptiesField(verb: string, params: Record<string, unknown>): boolean {
    return verb === "type" && params.text === "" && params.clear === true && config.platform !== "ios";
  }

  type DispatchTypedVerbOptions = {
    skipPostDelay?: boolean;
    timeoutMs?: number;
    deferPostDelay?: boolean;
    settle?: boolean;
    reply?: boolean;
    sendGateSkip?: SendGateSkip;
    alreadyBumpedSeq?: number;
    gateParams?: Record<string, unknown>;
  };

  function dispatchTypedVerb(
    verb: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    options: DispatchTypedVerbOptions = {},
  ): Promise<ShellCommandResult> {
    const sent = dispatchTypedVerbRouted(verb, params, signal, options);
    return config.platform === "android" && INJECTED_VERBS.has(verb) ? sent.then((r) => recoverFromInjectionFailures(verb, r, signal)) : sent;
  }

  async function dispatchTypedVerbRouted(
    verb: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    options: DispatchTypedVerbOptions = {},
  ): Promise<ShellCommandResult> {
    if (signal?.aborted) {
      return { ok: false, error_message: "aborted" };
    }
    if (verb === "type") mobile.captureSeqAtType = mobile.captureCommitSeq;
    mobile.keyboardHint = keyboardHintAfterVerb(mobile.keyboardHint, verb, params.keyCode);
    if (emptiesField(verb, params)) {
      const { text: _text, clear: _clear, ...target } = params;
      return dispatchTypedVerbRouted("clear", target, signal, options);
    }
    if (verb === "screenshot" && screenshotsBlocked()) {
      return { ok: false, error_message: screenshotExposureError };
    }
    if (
      verb === "type" &&
      config.stealth_input &&
      params.stealth === undefined &&
      typeof params.text === "string" &&
      params.text.length > MAX_STEALTH_TEXT_CHARS
    ) {
      return typeInStealthChunks(params, params.text, signal, options);
    }
    if (
      verb === "type" && config.platform === "ios" && params.secret !== true &&
      typeof params.text === "string" &&
      params.text.length > (iosFramedAppend(params) ? IOS_FRAMED_APPEND_FIRST_CHUNK_CHARS : IOS_TYPE_CHUNK_CHARS)
    ) {
      return typeIosInChunks(params, params.text, signal, options);
    }
    const shotStarted = Date.now();
    let first = await dispatchTypedVerbOnce(verb, params, signal, options);
    if (verb === "screenshot" && config.platform === "ios" && (first.ok || signal?.reason?.name !== "AbortError")) logIosShot(first, shotStarted);
    if (signal?.aborted) return first;
    if (!first.ok && PHONE_DROP_STATUSES.has(first.status ?? 0)) {
      const phone = await waitForPhone(signal);
      const { unsupported: _unsupported, ...dropped } = first;
      if (signal?.aborted) return first;
      if (phone === "reconnected" && !isReadVerb(verb, params)) return { ...dropped, error_message: PHONE_RECONNECTED };
      if (phone === "reconnected") first = await dispatchTypedVerbOnce(verb, params, signal, options);
      else if (phone) return { ...dropped, error_message: phone.message };
    }
    if (signal?.aborted) return first;
    if (first.ok || config.platform !== "ios" || !IOS_DRIVER_RETRY_VERBS.has(verb)) return first;
    const driverStarting = first.failure === "driver_unreachable";
    const reregistering = first.failure === "device_not_found" || first.failure === "device_disconnected";
    if (!(driverStarting || reregistering)) return first;
    if (await mobile.sleepWithAbort(driverStarting ? IOS_DRIVER_RETRY_MS : IOS_REREGISTER_RETRY_MS, signal)) return first;
    if (signal?.aborted) return first;
    return dispatchTypedVerbOnce(verb, params, signal, options);
  }

  async function typeInStealthChunks(
    params: Record<string, unknown>,
    text: string,
    signal?: AbortSignal,
    options: DispatchTypedVerbOptions = {},
  ): Promise<ShellCommandResult> {
    const chunks = splitStealthText(text);
    let typedUnits = 0;
    let last: ShellCommandResult = { ok: true, stdout: "", stderr: "", exit_code: 0 };
    for (let i = 0; i < chunks.length; i++) {
      const chunkParams: Record<string, unknown> =
        i === 0
          ? { ...params, text: chunks[i] }
          : params.secret === true
            ? { text: chunks[i], secret: true }
            : { text: chunks[i] };
      const res = await dispatchTypedVerbOnce("type", chunkParams, signal, {
        ...options,
        skipPostDelay: options.skipPostDelay || i < chunks.length - 1,
        settle: i < chunks.length - 1 ? false : options.settle,
      });
      if (!res.ok) {
        const reason = res.error_message ?? `verb 'type' failed (chunk ${i + 1})`;
        const ambiguous = /timed out|abort/i.test(reason);
        return {
          ...res,
          error_message:
            `type: stealth typing stopped at chunk ${i + 1} of ${chunks.length} — ${reason}. ` +
            `${typedUnits} of ${text.length} characters were typed by the ${i} completed chunk(s)` +
            (ambiguous
              ? `, and chunk ${i + 1}'s delivery is unconfirmed, so up to ` +
                `${typedUnits + chunks[i].length} may be in the field. `
              : `. `) +
            `Read the field back before retrying and type only the remainder — do not retype the whole value.`,
        };
      }
      typedUnits += chunks[i].length;
      last = res;
    }
    return last;
  }

  async function typeIosInChunks(
    params: Record<string, unknown>,
    text: string,
    signal?: AbortSignal,
    options: DispatchTypedVerbOptions = {},
  ): Promise<ShellCommandResult> {
    const chunks = iosFramedAppend(params) ? iosFramedAppendChunks(text) : splitStealthText(text, IOS_TYPE_CHUNK_CHARS);
    let typed = 0;
    let last: ShellCommandResult = { ok: true, stdout: "", stderr: "", exit_code: 0 };
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      const res = await dispatchTypedVerbOnce("type", i === 0 ? { ...params, text: chunk } : { text: chunk, clear: false }, signal, {
        ...options,
        skipPostDelay: options.skipPostDelay || i < chunks.length - 1,
      });
      if (!res.ok) {
        const timedOut = res.failure === "timed_out";
        return {
          ...res,
          error_message:
            `stopped at chunk ${i + 1} of ${chunks.length} (${res.error_message}). ${typed} of ${text.length} characters were ` +
            `typed by the ${i} completed chunk(s); chunk ${i + 1} (${chunk.length} characters) may have typed none, part or all of them` +
            (timedOut ? ", and may still be typing: the phone runs your next action only after it ends" : "") +
            ". Nothing more was sent. Read the field with phone_snapshot and type only what is missing; do not retype the whole value.",
        };
      }
      typed += chunk.length;
      last = res;
    }
    return last;
  }

  function iosFramedAppendChunks(text: string): string[] {
    const rest = (parts: string[]) => (parts.length > 0 ? splitStealthText(parts.join(""), IOS_TYPE_CHUNK_CHARS) : []);
    const segmenter =
      typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter("und", { granularity: "grapheme" })
        : undefined;
    const [first = "", ...others]: string[] = segmenter
      ? [...segmenter.segment(text)].map((g: { segment: string }) => g.segment)
      : [...text];
    if (first.length > IOS_FRAMED_APPEND_FIRST_CHUNK_CHARS) {
      return [...splitStealthText(first, IOS_TYPE_CHUNK_CHARS), ...rest(others)];
    }
    const [head, ...more] = splitStealthText(text, IOS_FRAMED_APPEND_FIRST_CHUNK_CHARS);
    return [head!, ...rest(more)];
  }

  function iosFramedAppend(params: Record<string, unknown>): boolean {
    if (params.clear === true) return false;
    if (typeof params.rect === "string" && params.rect.length > 0) return true;
    return ["x", "y", "w", "h"].some((k) => params[k] !== undefined);
  }

  let lastInputAckAtMs = 0;

  let gestureCancelsAtMs: number[] = [];
  const OWNER_TOUCH_GESTURES = 2;
  const OWNER_TOUCH_WINDOW_MS = 60_000;
  const OWNER_USING_PHONE =
    `a person is using this phone: their touches cancelled ${OWNER_TOUCH_GESTURES} of your gestures within a minute. ` +
    "No tap, swipe, type or key is sent to the phone until they answer. Stop acting and call request_human now, " +
    `e.g. question "You're using the phone. Should I continue when you're done?" with options ["Continue", "Stop"].`;

  async function dispatchTypedVerbOnce(
    verb: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
    options: DispatchTypedVerbOptions = {},
  ): Promise<ShellCommandResult> {
    if (signal?.aborted) {
      return { ok: false, error_message: "aborted" };
    }
    if (verb === "screenshot" && screenshotsBlocked()) {
      return { ok: false, error_message: screenshotExposureError };
    }
    if (gestureCancelsAtMs.length >= OWNER_TOUCH_GESTURES && deviceMutationVerbs.has(verb)) {
      return { ok: false, error_message: OWNER_USING_PHONE };
    }
    const dispatchParams =
      config.stealth_input && STEALTH_VERBS.has(verb) && params.stealth === undefined
        ? { ...params, stealth: true }
        : params;
    const { skipPostDelay = false, timeoutMs, deferPostDelay = false } = options;
    const settleMaxMs = mobile.daemonSettleMaxMs(verb, options.settle ?? !skipPostDelay);
    const isMutation = deviceMutationVerbs.has(verb);
    const fetchTimeout = Math.max(timeoutMs ?? timeoutForVerb(verb), DEVICE_REPLY_CEILING_MS)
      + stealthAddedMs(verb, dispatchParams);
    const settleRef: { action: typeof mobile.postSettleAction } = { action: undefined };
    try {
      const guarded = await driver.guardedScreenAction({
        kind: "dispatch",
        verb,
        params: options.gateParams ?? params,
        dispatchParams,
        settleMaxMs,
        timeoutMs: fetchTimeout,
        sessionId: config.session_id || undefined,
        signal,
        sendGateSkip: options.sendGateSkip,
        isMutation,
        beforeSend: async () => {
          if (verb !== "get_ui_state" && verb !== "screenshot") notePostSettleAction(verb);
          settleRef.action = mobile.postSettleAction;
          if (isMutation) {
            markDeviceMutation(options.alreadyBumpedSeq);
            mobile.readPolicy?.invalidateFront?.();
            mobile.elementIds.noteAction(verb, dispatchParams);
            await awaitReplayCapturesBeforeMutation();
          }
          if (verb === "swipe") {
            const gesture = dispatchParams.catch_after_ms !== undefined ? "caught"
              : dispatchParams.hold_end_ms !== undefined || dispatchParams.hold_ms !== undefined ? "held" : "plain";
            const { startX, startY, endX, endY, durationMs } = dispatchParams;
            console.info(`[swipe] ${JSON.stringify({ session_id: config.session_id, gesture, startX, startY, endX, endY, durationMs })}`);
          }
        },
      });
      if (!guarded.guarded) {
        return { ok: false, error_message: guarded.refused };
      }
      const outcome = guarded.outcome;
      if (isMutation) lastInputAckAtMs = Date.now();
      if (!outcome.answered) {
        if (outcome.failure === "screen_locked") return { ok: false, error_message: PHONE_LOCKED, status: outcome.status };
        return { ok: false, error_message: outcome.error, status: outcome.status, ...(outcome.unsupported ? { unsupported: true as const } : {}), ...(outcome.failure ? { failure: outcome.failure } : {}) };
      }
      noteDeviceAnswer();
      if (!isReadVerb(verb, params)) mobile.deliveredMutations++;
      const json = outcome.reply;
      const exit = typeof json.exit_code === "number" ? json.exit_code : json.ok ? 0 : 1;
      const tierUsed = typeof json.tier_used === "string" && json.tier_used.length > 0 ? json.tier_used : undefined;
      const daemon = settleMaxMs > 0 && json.ok === true ? mobile.daemonSettleOf(json) : undefined;
      if (daemon && settleRef.action && mobile.postSettleAction === settleRef.action) settleRef.action.daemon = daemon;
      const iosSettlesOnRead = config.platform === "ios" && mobile.iosReadSettles === true && verb !== "open_app" && verb !== "kill";
      if (!skipPostDelay && !(deferPostDelay && json.ok === true) && !iosSettlesOnRead && config.adb_post_delay_ms > 0) {
        const left = daemon?.settled ? 0 : config.adb_post_delay_ms - (daemon?.settleMs ?? 0);
        if (left > 0 && (await mobile.sleepWithAbort(left, signal))) {
          return { ok: false, error_message: "aborted" };
        }
      }
      if (signal?.aborted) {
        return { ok: false, error_message: "aborted" };
      }
      if (verb === "screenshot" && screenshotsBlocked()) {
        return { ok: false, error_message: screenshotExposureError };
      }
      if (json.ok === true) {
        if (verb === "start_app" && typeof params.package === "string") {
          addTaskApp(params.package);
          mobile.reopenApp = params.package;
        }
        const bringsForward = verb === "tap" || verb === "swipe";
        if (config.own_android && isMutation) {
          mobile.broughtBy = bringsForward ? { before: mobile.lastNamed }
            : verb === "start_app" ? { before: mobile.lastNamed, launched: String(params.package) } : null;
        }
        if (bringsForward && config.own_android && config.device_shell && !mechanicalRun) {
          const tapped = mobile.broughtBy;
          await foregroundNow(signal).catch(() => "");
          if (mobile.broughtBy === tapped) mobile.broughtBy = null;
          if (signal?.aborted) return { ok: false, error_message: "aborted" };
        }
        if (verb === "start_app") {
          await launchAnswer(signal);
          if (signal?.aborted) return { ok: false, error_message: "aborted" };
        }
        return {
          ok: true,
          stdout: "",
          stderr: "",
          exit_code: exit,
          tier_used: tierUsed,
          capture: json.capture,
          command_id: json.command_id,
          ...(options.reply ? { reply: json as Record<string, unknown> } : {}),
        };
      }
      const apkReason =
        (json.error && json.error.length > 0 && json.error) ||
        (json.stderr && json.stderr.length > 0 && json.stderr) ||
        "";
      if (apkReason.startsWith("gesture cancelled")) {
        const at = Date.now();
        gestureCancelsAtMs = [...gestureCancelsAtMs.filter((t) => at - t <= OWNER_TOUCH_WINDOW_MS), at];
        if (gestureCancelsAtMs.length >= OWNER_TOUCH_GESTURES) {
          return { ok: false, error_message: OWNER_USING_PHONE, stdout: "", stderr: apkReason, exit_code: exit };
        }
      }
      return {
        ok: false,
        error_message:
          apkReason.length > 0
            ? apkReason
            : `verb '${verb}' failed (exit_code=${exit})`,
        stdout: "",
        stderr: apkReason,
        exit_code: exit,
        ...(outcome.unsupported ? { unsupported: true as const } : {}),
        ...(outcome.failure ? { failure: outcome.failure } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error_message: msg, ...(/timed out/i.test(msg) ? { failure: "timed_out" as const } : {}) };
    }
  }

  return {
    startDeviceClockRead, dispatchTypedVerb, viewIntent,
    channelShellThroughGuard, DEVICE_REPLY_CEILING_MS, tapGestureRefusal, iosTapGestureRefusal,
    IOS_READ_CAP, IOS_TYPED_LINE_PT,
    get lastInputAckAtMs() { return lastInputAckAtMs; },
    get gestureCancelsAtMs() { return gestureCancelsAtMs; },
    set gestureCancelsAtMs(value: typeof gestureCancelsAtMs) { gestureCancelsAtMs = value; },
  };
}
