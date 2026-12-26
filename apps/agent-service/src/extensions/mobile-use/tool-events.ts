import { sessionChannel } from "../../session-channel.js";
import { ASK_HUMAN_HINT } from "@lusor/local/judge-steering";
import { mapEventDetails } from "@lusor/local/map-event";
import { appMapAction } from "@lusor/local/app-map";
import { canonicalDeviceAction, screenFingerprint } from "@lusor/local/repeat-cycle";
import { pageScriptRefusal } from "@lusor/local/page-script";
import { questionRefusalText } from "@lusor/local/question-guard";
import {
  isEnterPress, isIrreversible, parseUi, tapLabel, type Args as TypedTaskArgs, type Fire as TypedTaskFire,
} from "@lusor/local/typed-task";
import { splitToolResultText, toolResultData } from "../../tool-event-result.js";
import { typedTexts } from "@lusor/local/typed-provenance";
import { DEVICE_SCRIPT_TOOLS, DEVICE_MUTATING_TOOLS } from "./prompt.js";
import { capEventStringFields, eventItemsBudget } from "./events.js";
import { allToolResultText, firstToolResultText } from "./elements.js";
import type { MobileSession } from "./session.js";

const CODEMODE_RESULT_MAX_BYTES = 12_000;
const CODEMODE_RESULT_TRUNCATED = "…[truncated]";
const CODEMODE_TEXT_ENCODER = new TextEncoder();
const CODEMODE_TEXT_DECODER = new TextDecoder();

function utf8ByteLength(text: string): number {
  return CODEMODE_TEXT_ENCODER.encode(text).byteLength;
}

function sliceUtf8Prefix(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const encoded = CODEMODE_TEXT_ENCODER.encode(text);
  if (encoded.byteLength <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (encoded[end]! & 0xc0) === 0x80) end--;
  return CODEMODE_TEXT_DECODER.decode(encoded.subarray(0, end));
}

export function boundCodemodeResult(text: string, maxBytes = CODEMODE_RESULT_MAX_BYTES): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  const markerBytes = utf8ByteLength(CODEMODE_RESULT_TRUNCATED);
  if (maxBytes <= markerBytes) return sliceUtf8Prefix(CODEMODE_RESULT_TRUNCATED, maxBytes);
  const errIdx = text.indexOf("Script error:");
  if (errIdx >= 0) {
    const errText = text.slice(errIdx);
    const tailMax = Math.floor(maxBytes / 2);
    const tail = utf8ByteLength(errText) > tailMax
      ? `${sliceUtf8Prefix(errText, Math.max(0, tailMax - markerBytes))}${CODEMODE_RESULT_TRUNCATED}`
      : errText;
    const sep = `\n${CODEMODE_RESULT_TRUNCATED}\n`;
    const headText = text.slice(0, errIdx);
    const headBudget = Math.max(0, maxBytes - utf8ByteLength(tail) - utf8ByteLength(sep));
    if (headBudget > 0 && utf8ByteLength(headText) > headBudget) {
      return `${sliceUtf8Prefix(headText, headBudget)}${sep}${tail}`;
    }
  }
  return `${sliceUtf8Prefix(text, Math.max(0, maxBytes - markerBytes))}${CODEMODE_RESULT_TRUNCATED}`;
}

export function registerToolEvents(mobile: MobileSession): void {
  const {
    pi, readEvidence, provenance, sourceCorpus, repeatWatch, endForNoProgress, codemodeCalls,
    repeatCallBefore, typedTaskRefusal, console, config, journalJudgeVerdict, egress, typedTaskCalls,
    questionCalls, codemodeScheduled, takeDeviceTicket, POST_SETTLE_NEUTRAL_TOOLS, postSettleCalls,
    egressDeep, toolMayCaptureUi, replayCaptureEnabled, REPLAY_ACTION_TOOLS, modelSpec, appMap,
    activeToolCalls, journal, writeEvent, eventParentTool, eventScreen, publicModelLabel, deviceClock,
    treeInContent, clockHeadedCalls, seenImages, SEEN_IMAGES_KEPT, releaseDeviceTicket,
    deviceMutationCalls, toolFailed, chainReportedFailure, toolCallCounts, chainScreens,
    deviceEventCalls, recordJudgeStep, askHumanSteering,
  } = mobile;

  pi.on("tool_call", (event, ctx) => {
    if (mobile.spendCapStopped) return { block: true, reason: "The run stopped: its spend limit was reached." };
    mobile.abortRun = () => ctx.abort();
    const deviceStop = mobile.phoneOffline ?? mobile.streamStop;
    if (deviceStop) return { block: true, reason: deviceStop.message };
    const pageScript = pageScriptRefusal(event.toolName, event.input);
    if (pageScript) return { block: true, reason: pageScript };
    if (event.toolName === "type" || event.toolName === "type_text" || event.toolName === "set_value" || event.toolName === "phone_type") {
      try {
        const inp = event.input as { text?: unknown; value?: unknown } | null;
        readEvidence.noteTyped(event.toolName === "phone_type"
          ? { text: inp?.text ?? inp?.value }
          : event.input);
      } catch {}
    }
    try {
      const inp = event.input as { text?: unknown; value?: unknown } | null;
      const texts = event.toolName === "phone_type"
        ? typedTexts("type", { text: inp?.text ?? inp?.value })
        : typedTexts(event.toolName, event.input);
      for (const t of texts) { provenance.noteTyped(t); sourceCorpus.typed(t); }
    } catch {}
    if (!event.parentToolCallId) return undefined;
    if (!DEVICE_SCRIPT_TOOLS.has(event.toolName)) {
      return {
        block: true,
        reason:
          `'${event.toolName}' cannot be called inside codemode; call '${event.toolName}' directly as a top-level tool outside codemode. ` +
          `Inside codemode, use phone.* or script tools: ${[...DEVICE_SCRIPT_TOOLS].join(", ")}.`,
      };
    }
    return undefined;
  });

  if (repeatWatch) {
    pi.on("tool_call", async (event, ctx) => {
      if (mobile.noProgressStop) {
        if (event.toolName === "done" || event.toolName === "request_human") return undefined;
        if (event.parentToolCallId) return { block: true, reason: mobile.noProgressStop.notice };
        mobile.noProgressBlockedCalls++;
        if (mobile.noProgressBlockedCalls >= 2) await endForNoProgress(() => ctx.abort());
        return { block: true, reason: mobile.noProgressStop.notice };
      }
      if (event.toolName === "codemode" && !event.parentToolCallId) {
        codemodeCalls.set(event.toolCallId, { reads: 0, lastFp: null, pendingActionReads: null, steeredNotice: null });
        return undefined;
      }
      const steered = event.parentToolCallId ? codemodeCalls.get(event.parentToolCallId)?.steeredNotice : null;
      if (steered) return { block: true, reason: steered };
      const tracked = !event.parentToolCallId || codemodeCalls.has(event.parentToolCallId);
      if (tracked && canonicalDeviceAction(event.toolName, event.input)) {
        const script = event.parentToolCallId ? codemodeCalls.get(event.parentToolCallId) : undefined;
        const before = script && script.reads > 0 ? script.lastFp : (mobile.lastRepeatScreenFp ?? screenFingerprint(mobile.lastReadTree));
        repeatCallBefore.set(event.toolCallId, { before, reads: 0, after: null });
      }
      return undefined;
    });
    pi.on("tool_execution_end", (event) => {
      codemodeCalls.delete(event.toolCallId);
      repeatCallBefore.delete(event.toolCallId);
    });
  }

  pi.on("tool_call", async (event) => {
    const check = mobile.typedTask;
    if (!check) return undefined;
    try {
      const args = (event.input && typeof event.input === "object" && !Array.isArray(event.input) ? event.input : {}) as TypedTaskArgs;
      const ui = mobile.typedTaskUi;
      let fires: TypedTaskFire[] = [];
      let label = "";
      let enter = false;
      if (check.applies) {
        label = tapLabel("", args, ui);
        enter = isEnterPress(event.toolName, args);
        if (isIrreversible(event.toolName, args, label)) fires = check.gate("tap");
      }
      const refusal = typedTaskRefusal(fires, enter ? "enter" : "tap", label);
      if (refusal) return { block: true, reason: refusal };
      if (!fires.length && mobile.fieldCheck) {
        const r = await mobile.fieldCheck.check(check, event.toolName, args, ui, mobile.sessionHasSecrets);
        for (const log of [r.log, r.sourceLog]) {
          if (!log) continue;
          console.info(`[judge] ${JSON.stringify({ ...log, session_id: config.session_id })}`);
          journalJudgeVerdict("lusor-judge-done-check", log);
        }
        if (r.refusal) return { block: true, reason: egress.project(r.refusal) };
      }
      if (typedTaskCalls.size < 256) typedTaskCalls.set(event.toolCallId, { name: event.toolName, args, ui });
    } catch {}
    return undefined;
  });
  pi.on("tool_result", (event) => {
    if (event.toolName !== "done") {
      try {
        for (const p of event.content ?? []) {
          if (p.type === "text") sourceCorpus.note(p.text);
          else if (p.type === "image") sourceCorpus.image();
        }
      } catch {}
    }
    if (!mobile.typedTask) return undefined;
    const call = typedTaskCalls.get(event.toolCallId);
    typedTaskCalls.delete(event.toolCallId);
    const text = (event.content ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
    try {
      if (call) {
        mobile.typedTask.apply({ name: call.name, args: call.args }, text, call.ui);
      }
      mobile.typedTaskUi = parseUi(text) ?? mobile.typedTaskUi;
    } catch {}
    return undefined;
  });

  pi.on("tool_call", (event) => {
    const guard = mobile.questionGuard;
    if (!guard?.applies) return undefined;
    try {
      const args = (event.input && typeof event.input === "object" && !Array.isArray(event.input) ? event.input : {}) as TypedTaskArgs;
      const call = { name: event.toolName, args };
      const r = guard.check(call);
      if (r) {
        const fields = { judge: "question_task", kind: r.kind, refused: true };
        console.info(`[judge] ${JSON.stringify({ ...fields, session_id: config.session_id })}`);
        journalJudgeVerdict("lusor-judge-done-check", fields);
        return { block: true, reason: egress.project(questionRefusalText(r)) };
      }
      if (questionCalls.size < 256) questionCalls.set(event.toolCallId, { ...call, before: guard.screen });
    } catch {}
    return undefined;
  });
  pi.on("tool_result", (event) => {
    const call = questionCalls.get(event.toolCallId);
    questionCalls.delete(event.toolCallId);
    if (!call || !mobile.questionGuard?.applies) return undefined;
    try {
      const text = (event.content ?? []).flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n");
      mobile.questionGuard.observe(call, text, call.before);
    } catch {}
    return undefined;
  });

  pi.on("tool_execution_start", async (event, ctx) => {
    if (codemodeScheduled(event.toolName)) takeDeviceTicket(event.toolCallId);
    if (!POST_SETTLE_NEUTRAL_TOOLS.has(event.toolName)) postSettleCalls.set(event.toolCallId, ++mobile.postSettleSeq);
    mobile.startedToolCallsCount++;
    const eventArgs = capEventStringFields(egressDeep(event.args, { egress_error: true }));
    const expectedUiStateIndex = toolMayCaptureUi(event.toolName, event.args)
      ? mobile.nextUiStateIndex++
      : null;
    const replayStepIndex = replayCaptureEnabled() && REPLAY_ACTION_TOOLS.has(event.toolName)
      ? mobile.allocateReplayStepIndex()
      : null;
    const startedStepIndex = replayStepIndex ?? expectedUiStateIndex ?? mobile.iterations;
    const metadata = {
      toolName: event.toolName,
      args: eventArgs,
      iteration: mobile.iterations,
      toolCallsCount: mobile.startedToolCallsCount,
      expectedUiStateIndex,
      capturedUiStateIndices: [],
      model: mobile.lastAssistantInferenceModel ?? modelSpec(ctx.model),
      replayStepIndex,
      screenBefore: mobile.currentScreen,
      screenSeq: mobile.screenReadSeq,
      appMapTarget: mobile.appMapTargetLabel(event.args),
      startedStepIndex,
    };
    appMap.startSteps();
    activeToolCalls.set(event.toolCallId, metadata);
    if (expectedUiStateIndex !== null) {
      journal("mobile-use-ui-state-reservation", { ui_state_index: expectedUiStateIndex });
    }
    writeEvent(
      "action_started",
      {
        call_id: event.toolCallId,
        ...(event.parentToolCallId ? { parent_call_id: event.parentToolCallId } : {}),
        tool: event.toolName,
        ...eventParentTool(event.toolCallId, event.toolName, event.parentToolCallId),
        args: eventArgs,
        iteration: metadata.iteration,
        tool_calls_count: metadata.toolCallsCount,
        ui_state_index: metadata.expectedUiStateIndex,
        ...(metadata.screenBefore ? { screen_before: eventScreen(metadata.screenBefore) } : {}),
        model: publicModelLabel(metadata.model),
      },
      { stepIndex: metadata.startedStepIndex },
    );
  });

  pi.on("tool_result", (event) => {
    if (event.parentToolCallId || !deviceClock.value || treeInContent(event.content) === null) return undefined;
    const line = deviceClock.takeLine(mobile.judgeTask);
    if (!line) return undefined;
    clockHeadedCalls.set(event.toolCallId, line);
    return { content: [{ type: "text" as const, text: line }, ...event.content] };
  });

  pi.on("tool_result", (event) => {
    if (event.parentToolCallId || mobile.tapRowNote === undefined || treeInContent(event.content) === null) return undefined;
    const line = mobile.tapRowNote;
    mobile.tapRowNote = undefined;
    return { content: [...event.content, { type: "text" as const, text: line }] };
  });

  pi.on("tool_result", (event) => {
    if (event.toolName === "done" || event.toolName === "read") return undefined;
    for (const part of event.content ?? []) {
      if (part.type === "text") readEvidence.note(part.text);
      else if (part.type === "image") {
        readEvidence.noteImage();
        seenImages.push({ data: part.data, mimeType: part.mimeType });
        if (seenImages.length > SEEN_IMAGES_KEPT) seenImages.shift();
      }
    }
    return undefined;
  });

  pi.on("tool_execution_end", async (event, ctx) => {
    releaseDeviceTicket(event.toolCallId);
    postSettleCalls.delete(event.toolCallId);
    mobile.toolCallsCount++;
    const metadata = activeToolCalls.get(event.toolCallId);
    activeToolCalls.delete(event.toolCallId);
    const toolName = event.toolName;
    if (deviceMutationCalls.delete(event.toolCallId)) {
      mobile.lastDeviceMutationAtMs = Date.now();
    }
    if (DEVICE_MUTATING_TOOLS.has(toolName) && !toolFailed(event.result, event.isError) && !chainReportedFailure(event.result)) {
      mobile.proseContinuations = 0;
    }
    toolCallCounts[toolName] = (toolCallCounts[toolName] ?? 0) + 1;

    const uiStateIndex = metadata?.capturedUiStateIndices.at(-1) ?? null;

    const clockLine = clockHeadedCalls.get(event.toolCallId);
    clockHeadedCalls.delete(event.toolCallId);
    const rawResultText = toolName === "codemode"
      ? allToolResultText(event.result, clockLine)
      : firstToolResultText(event.result, clockLine);
    const split = splitToolResultText(rawResultText);
    const resultText = toolName === "codemode"
      ? boundCodemodeResult(egress.project(split.prose))
      : split.prose;
    const resultData = toolName === "crawl" || toolName === "scrape"
      ? undefined
      : toolResultData((event.result as { details?: unknown } | null | undefined)?.details, split.json);
    const completionBase = {
      call_id: event.toolCallId,
      ...(event.parentToolCallId ? { parent_call_id: event.parentToolCallId } : {}),
      tool: toolName,
      ...eventParentTool(event.toolCallId, toolName, event.parentToolCallId),
      args: metadata?.args ?? null,
      result: resultText,
      ...(resultData !== undefined ? { result_data: egress.project(resultData) } : {}),
      is_error: toolFailed(event.result, event.isError) || chainReportedFailure(event.result),
      iteration: metadata?.iteration ?? mobile.iterations,
      tool_calls_count: mobile.toolCallsCount,
      ui_state_index: uiStateIndex,
      ...(metadata?.screenBefore ? { screen_before: eventScreen(metadata.screenBefore) } : {}),
      ...(metadata && mobile.screenReadSeq !== metadata.screenSeq && mobile.currentScreen ? { screen_after: eventScreen(mobile.currentScreen) } : {}),
      model: publicModelLabel(metadata?.model ?? modelSpec(ctx.model)),
    };
    appMap.endSteps();
    const appMapVerbName: Record<string, string> = {
      phone_tap: "tap", phone_longTap: "tap", phone_type: "type", phone_scroll: "swipe",
      phone_swipe: "swipe", phone_open: "open_app", phone_back: "back",
      phone_home: "home", phone_press: "key",
    };
    appMap.noteAction(metadata?.screenBefore, appMapAction(appMapVerbName[toolName] ?? toolName, (metadata?.args ?? {}) as Record<string, unknown>, metadata?.appMapTarget ?? ""),
      metadata && mobile.screenReadSeq !== metadata.screenSeq ? mobile.currentScreen : null);
    const completionData = toolName === "crawl"
      ? { ...completionBase, ...mapEventDetails((event.result as { details?: unknown } | null | undefined)?.details, egress.project, eventItemsBudget(completionBase)) }
      : completionBase;
    chainScreens.delete(event.toolCallId);
    deviceEventCalls.delete(event.toolCallId);
    const stepIndex = metadata?.startedStepIndex ?? uiStateIndex ?? mobile.iterations;
    const replayCapture = metadata?.replayCapture ?? (
      replayCaptureEnabled() && REPLAY_ACTION_TOOLS.has(toolName)
        ? mobile.reserveReplayCapture(metadata?.replayStepIndex ?? undefined, toolName, event.toolCallId)
        : undefined
    );
    if (replayCapture) {
      void mobile.writeEventWithReplayFrame("action_completed", completionData, replayCapture, stepIndex);
    } else {
      writeEvent("action_completed", completionData, { stepIndex });
    }

    recordJudgeStep(event, metadata?.args, completionData.is_error);

    if (config.session_id && config.control_url) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3000);
      try {
        const resp = await sessionChannel().consumeSteering(
          { sessionId: config.session_id, controlUrl: config.control_url },
          { since: mobile.lastSteeringTimestamp },
          controller.signal,
        );
        if (resp.ok) {
          const result = (await resp.json()) as {
            messages?: string[];
            latest_timestamp?: string;
          };
          if (result.messages && result.messages.length > 0) {
            const steeringText = result.messages.join("\n");
            console.info(
              `[mobile-use] Steering received (${result.messages.length} msg): ${steeringText.slice(0, 120)}`,
            );
            pi.sendUserMessage(
              `[STEERING FROM USER] The user has sent you new guidance. Follow these instructions:\n${steeringText}`,
              { deliverAs: "followUp" },
            );
            if (result.latest_timestamp) {
              mobile.lastSteeringTimestamp = result.latest_timestamp;
            }
          }
        }
      } catch (e) {
        console.warn("[mobile-use] Steering check failed:", e);
      } finally {
        clearTimeout(timeout);
      }
    }
  });

  pi.on("message_end", async (event) => {
    const message = event.message;
    if (message.role !== "toolResult") return undefined;
    const steering = askHumanSteering.get(message.toolCallId);
    if (!steering) return undefined;
    askHumanSteering.delete(message.toolCallId);
    if (!(await steering())) return undefined;
    return { message: { ...message, content: [...message.content, { type: "text" as const, text: ASK_HUMAN_HINT }] } };
  });
}
