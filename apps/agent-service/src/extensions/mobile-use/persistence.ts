import type { SessionEntry, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { ENTRY_ENVELOPE, EGRESS_FAILED } from "@lusor/local/egress";
import { canonicalDeviceAction, screenFingerprint } from "@lusor/local/repeat-cycle";
import { TYPED_SECRET_ENTRY, TYPED_SECRET_ENTRY_DATA, ENTRY_MODEL_NUMBERS } from "./journal.js";
import { DEVICE_SNAPSHOT_TOOL } from "./prompt.js";
import type { MobileSession } from "./session.js";
import { asPlainRecord } from "./answers.js";

export function registerPersistence(mobile: MobileSession) {
  const {
    typedSecretValues, egress, console, heldPictures, pi, repeatWatch, codemodeCalls, repeatDetector,
    applyRepeatVerdict, repeatCallBefore, config, egressToolResult, egressDeep,
  } = mobile;

  const withheldMessage = <M extends { role: string }>(message: M) =>
    ({ ...message, content: [{ type: "text" as const, text: EGRESS_FAILED }] });
  let persistenceFilter: "ok" | "unavailable" | "none" = "none";
  const filterEntry = (entry: SessionEntry): object => {
    if (typedSecretValues.size === 0 || !entry || typeof entry !== "object") return entry;
    try {
      const keep = entry.type === "custom" && entry.customType === TYPED_SECRET_ENTRY ? TYPED_SECRET_ENTRY_DATA : undefined;
      return egress.scrubDeep(entry, "entry", keep, ENTRY_MODEL_NUMBERS);
    } catch (error) {
      console.error("[mobile-use] egress filter failed, entry withheld:", error instanceof Error ? error.message : String(error));
      const out: Record<string, unknown> = { ...entry };
      for (const key of Object.keys(entry)) {
        if (ENTRY_ENVELOPE.has(key)) continue;
        out[key] = key === "message" && entry.type === "message" ? withheldMessage(entry.message) : EGRESS_FAILED;
      }
      return out;
    }
  };
  const withoutScreenshotPicture = (entry: SessionEntry): SessionEntry => {
    if (entry?.type !== "message") return entry;
    const { message } = entry;
    if (message?.role !== "toolResult" || !(String(message.toolName).startsWith("phone_") || String(message.toolName).startsWith("device_")) || !Array.isArray(message.content)) return entry;
    const pictures = message.content.filter((p) => p?.type === "image");
    if (!pictures.length) return entry;
    heldPictures.set(message.toolCallId, pictures);
    return { ...entry, message: { ...message, content: message.content.filter((p) => p?.type !== "image") } };
  };
  function installPersistenceFilter(manager: unknown): void {
    const sm = asPlainRecord(manager);
    if (!sm || sm.__egressFiltered) return;
    const original = sm._appendEntry;
    if (typeof original !== "function") {
      persistenceFilter = typeof sm.appendMessage === "function" ? "unavailable" : "none";
      if (persistenceFilter === "unavailable") console.error("[mobile-use] cannot wrap the session manager's write path; a typed value could be saved unredacted, and save_secret is refused");
      return;
    }
    sm._appendEntry = function (this: unknown, entry: SessionEntry) {
      return original.call(this, filterEntry(withoutScreenshotPicture(entry)));
    };
    sm.__egressFiltered = true;
    persistenceFilter = "ok";
  }
  const persistenceFilterRefusal = () => persistenceFilter === "unavailable";
  pi.on("before_agent_start", (_event, ctx) => { installPersistenceFilter(ctx?.sessionManager); return undefined; });
  if (repeatWatch) {
    const withNotice = (event: ToolResultEvent, text: string) => ({
      content: [...event.content, { type: "text" as const, text: `\n\n${text}` }],
      structuredContent: event.structuredContent,
    });
    pi.on("tool_result", (event) => {
      const script = event.parentToolCallId === undefined ? undefined : codemodeCalls.get(event.parentToolCallId);
      const fromScript = script !== undefined;
      if (event.parentToolCallId && !fromScript) return undefined;
      if (event.toolName === DEVICE_SNAPSHOT_TOOL || event.toolName === "device_snapshot" || event.toolName === "get_ui_state") {
        if (!script) repeatDetector.noteScreen(mobile.lastRepeatScreenFp ?? screenFingerprint(mobile.lastReadTree));
        else if (script.reads > 0) repeatDetector.noteScreen(script.lastFp);
        return undefined;
      }
      if (event.toolName === "codemode" && !event.parentToolCallId) {
        const ended = codemodeCalls.get(event.toolCallId);
        codemodeCalls.delete(event.toolCallId);
        if (ended && ended.steeredNotice === null) {
          if (ended.pendingActionReads !== null && ended.reads !== ended.pendingActionReads) {
            applyRepeatVerdict(repeatDetector.updateLastAfter(ended.lastFp, event.toolCallId), true);
          } else if (ended.reads > 0) {
            repeatDetector.noteScreen(ended.lastFp);
          }
        }
        const pending = mobile.pendingNoProgressNotice;
        mobile.pendingNoProgressNotice = null;
        const shown = pending !== null && event.content.some((block) => block.type === "text" && block.text.includes(pending));
        return pending && !shown ? withNotice(event, pending) : undefined;
      }
      const call = repeatCallBefore.get(event.toolCallId);
      if (!call) return undefined;
      repeatCallBefore.delete(event.toolCallId);
      const after = call.reads > 0 ? call.after : null;
      const verdict = repeatDetector.observe({ toolName: event.toolName, args: event.input, before: call.before, after,
        owner: fromScript ? event.parentToolCallId : undefined });
      if (script && !canonicalDeviceAction(event.toolName, event.input)?.isWait) script.pendingActionReads = after === null ? script.reads : null;
      const notice = applyRepeatVerdict(verdict, fromScript);
      if (script && verdict.kind === "steer") script.steeredNotice ??= egress.project(verdict.notice);
      return notice ? withNotice(event, notice) : undefined;
    });
  }
  if (config.save_secret_enabled) {
    pi.on("tool_result", (event, ctx) => {
      installPersistenceFilter(ctx?.sessionManager);
      if (typedSecretValues.size === 0) return undefined;
      const filtered = egressToolResult({ content: event.content, details: event.details, structuredContent: event.structuredContent });
      return { content: filtered.content as typeof event.content, details: filtered.details, structuredContent: filtered.structuredContent as typeof event.structuredContent };
    });
    // Pi uses the live assistant message after message_end to run tool calls. A rewrite there can change the tool name or arguments.
    pi.on("context", (event, ctx) => {
      installPersistenceFilter(ctx?.sessionManager);
      if (typedSecretValues.size === 0) return undefined;
      return { messages: egressDeep(event.messages, event.messages.map(withheldMessage), "messages") };
    });
  }

  return {
    installPersistenceFilter, persistenceFilterRefusal,
  };
}
