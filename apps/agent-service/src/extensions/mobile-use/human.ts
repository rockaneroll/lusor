import { Type } from "typebox";
import { isContentlessAsk, contentlessAskReply } from "../../contentless-ask.js";
import { isNoTaskAsk, noTaskAskReply } from "@lusor/local/no-task-ask";
import { sendCheckTaskFits } from "@lusor/local/judge-steering";
import { combineSendCheckTask, isBareUserSendConfirmation } from "@lusor/local/send-guard";
import { TOOL_SNIPPETS } from "./prompt.js";
import {
  HITL_OPTIONS_MIN, HITL_OPTIONS_MAX, HITL_OPTION_MAX_CHARS, ProgressField, type ProgressFieldInput,
  normalizeHitlOptions,
} from "./arguments.js";
import { notePendingFailure } from "./registry.js";
import type { MobileSession } from "./session.js";

export function registerHumanTools(mobile: MobileSession): void {
  const {
    registerToolMU, console, parkState, config, processProgressField, streamAskRefusal, driver,
    recordHitlAsk, drainPendingReplayCapturesBeforeExposure, journal, suppressReplayForSessionSecret,
    stopVideoRecordingAtTerminal, writeEvent, deliverPendingFailure,
  } = mobile;

  registerToolMU({
    name: "request_human",
    label: "Request Human",
    executionMode: "sequential",
    promptSnippet: TOOL_SNIPPETS.request_human,
    description:
      "Ask the human a question and pause the run until they reply. Use it when you are stuck, " +
      "uncertain, or need clarification before acting, instead of guessing, giving up, or repeating " +
      "failed actions. When the plausible answers are few and distinct, pass options: 2-4 short, " +
      "distinct answer labels the human can click (the reply is the clicked label, verbatim). " +
      "The human can always type a different answer instead, so omit options for open-ended questions. " +
      "Never use request_human, with or without options, to ask for a password, code, card number, " +
      "or other secret; those go through request_secret.",
    parameters: Type.Object({
      reason: Type.String({
        description: "Why you need human help (e.g. 'element not found', 'unexpected screen', 'ambiguous request')",
      }),
      question: Type.String({
        description: "Specific question for the human (e.g. 'Which issues should I count?')",
      }),
      // No count or length constraints here. pi validates the
      // schema before execute, so a bound in the schema would reject the
      // whole ask; normalizeHitlOptions enforces the bounds and drops a bad
      // list instead, and the question still parks as free text.
      options: Type.Optional(Type.Array(
        Type.String(),
        {
          description:
            `Optional: ${HITL_OPTIONS_MIN}-${HITL_OPTIONS_MAX} short, distinct answer labels ` +
            `(at most ${HITL_OPTION_MAX_CHARS} characters each), shown as buttons. Use only when the ` +
            "plausible answers are few and distinct (e.g. ['Open issues only', " +
            "'All, incl. closed']). Never for secrets.",
        },
      )),
      progress: ProgressField,
    }, {
      additionalProperties: false,
    }),
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const { reason, question, options: rawOptions, progress } = params as {
        reason: string; question: string; options?: unknown; progress: ProgressFieldInput;
      };
      const options = normalizeHitlOptions(rawOptions);
      if (rawOptions !== undefined && !options) {
        console.warn("[mobile-use] request_human options invalid after normalization; asking as free text");
      }
      if (!mobile.noTaskAskRefused && mobile.judgeTask && !(parkState.asking || parkState.pending || parkState.parked) &&
        isNoTaskAsk(reason, question, options)) {
        mobile.noTaskAskRefused = true;
        console.info(`[mobile-use] request_human claimed no task in ${config.session_id}; task repeated, not parked: ${reason}`);
        return {
          content: [{ type: "text" as const, text: noTaskAskReply(mobile.taskReminder || mobile.judgeTask) }],
          details: { ok: false, reason: "task_repeated" },
        };
      }
      if (!(parkState.asking || parkState.pending || parkState.parked) && isContentlessAsk(reason, question, options)) {
        console.info(`[mobile-use] request_human carried no question in ${config.session_id}; not parked: reason="${reason}" question="${question}"`);
        return {
          content: [{ type: "text" as const, text: contentlessAskReply() }],
          details: { ok: false, reason: "contentless_ask" },
        };
      }
      await processProgressField(progress);
      const streamDownRefusal = await streamAskRefusal(signal, mobile.noProgressStop !== null);
      if (streamDownRefusal) return streamDownRefusal;
      mobile.deviceMutationSeq++;
      console.info(`[mobile-use] HITL requested: ${reason} — ${question}${options ? ` [${options.length} options]` : ""}`);

      if (ctx.hasUI) {
        const response = await ctx.ui.input(
          "🙋 Agent needs help",
          `${reason}\n\n${question}${options ? `\n\nOptions: ${options.join(" / ")}` : ""}`,
        );
        const trimmedResponse = typeof response === "string" ? response.trim() : "";
        if (trimmedResponse) {
          const entries = ctx.sessionManager?.getEntries?.();
          const hadSendRefusal =
            mobile.sendRefusals > 0 ||
            mobile.refusedSendTargets.length > 0 ||
            mobile.hasPendingSendRefusal(entries);
          mobile.noteUserSendReply(trimmedResponse, entries);
          if (hadSendRefusal) {
            mobile.refusedSendTargets.length = 0;
            mobile.sendRefusals = 0;
            if (!isBareUserSendConfirmation(trimmedResponse) && mobile.judgeTask) {
              mobile.judgeTask = combineSendCheckTask(mobile.judgeTask, trimmedResponse, sendCheckTaskFits);
            }
          }
        }
        mobile.gestureCancelsAtMs = [];
        driver.resetForeignRefusals();
        return {
          content: [
            {
              type: "text" as const,
              text: response
                ? `Human response: ${response}`
                : "Human dismissed the prompt without responding. Try a different approach or call done() to end the task.",
            },
          ],
          details: { reason: reason, question: question, response },
        };
      } else {
        console.info(`[mobile-use] HITL: recording ask via session channel`);

        if (parkState.asking || parkState.pending || parkState.parked) {
          return {
            content: [{
              type: "text" as const,
              text: "A human request from this turn is already pending — the run is parking. This additional question was NOT recorded; ask it after the run resumes if it still matters. Do not call more tools; this turn ends here.",
            }],
            details: { ok: false, reason: "already_parking" },
          };
        }
        parkState.asking = true;

        let relayed: { correlationId: string } | "cancelled" | null = null;
        try {
          relayed = await recordHitlAsk({ reason, question, ...(options ? { options } : {}) }, signal);
          if (relayed && relayed !== "cancelled") {
            parkState.pending = {
              correlationId: relayed.correlationId,
              secure: false,
              question,
            };
            mobile.gestureCancelsAtMs = [];
            driver.resetForeignRefusals();
          }
        } finally {
          parkState.asking = false;
        }
        if (relayed === "cancelled") {
          return {
            content: [{
              type: "text" as const,
              text: "The request was cancelled because the session stopped.",
            }],
            details: { reason, question, response: null },
          };
        }
        if (relayed) {
          return {
            content: [
              {
                type: "text" as const,
                text:
                  "Your question has been recorded and this run now pauses — it will resume " +
                  "automatically when the human replies, which may be much later. Do not call any " +
                  "more tools; this turn ends here. When the run resumes, the next message will " +
                  "contain the human's reply (or a new instruction that supersedes this question). " +
                  "Re-observe the screen with phone_snapshot before acting on it.",
              },
            ],
            details: {
              reason,
              question,
              ...(options ? { options } : {}),
              waiting: true,
              correlation_id: relayed.correlationId,
            },
          };
        }

        return {
          content: [
            {
              type: "text" as const,
              text:
                "The request could not be recorded due to a transient service error (the human was " +
                "never asked). You may retry request_human once; if it fails again, continue any work " +
                "that does not need the answer, or end the task honestly explaining that human input " +
                "was unavailable.",
            },
          ],
          details: { reason: reason, question: question, response: null },
        };
      }
    },
  });

  if (config.request_secret_enabled) {
    registerToolMU({
      name: "request_secret",
      label: "Request Secret",
      executionMode: "sequential",
      promptSnippet: TOOL_SNIPPETS.request_secret,
      description:
        "Securely request a sensitive value from the human, such as a password, verification code, " +
        "or card number. The human answers in a masked composer and the value is stored outside your " +
        "context. This run pauses until the human answers; when it resumes, the value is available " +
        "to type_secret as secret_id 'session.<name>'. Never use request_human for a value you must " +
        "not see.",
      parameters: Type.Object({
        kind: Type.Union([Type.Literal("credential"), Type.Literal("2fa")], {
          description: "credential for freeform secrets; 2fa for short numeric verification codes.",
        }),
        name: Type.String({
          pattern: "^[a-z0-9_-]{1,64}$",
          description: "Short slug for the value, e.g. 'gmail_password' or '2fa_code'.",
        }),
        reason: Type.String({ description: "Why the sensitive value is needed." }),
        question: Type.String({ description: "Question shown to the human in the secure composer." }),
        progress: ProgressField,
      }, {
        additionalProperties: false,
      }),
      async execute(_toolCallId, params, signal, _onUpdate, ctx) {
        const { kind, name, reason, question, progress } = params as {
          kind: "credential" | "2fa";
          name: string;
          reason: string;
          question: string;
          progress: ProgressFieldInput;
        };
        await processProgressField(progress);
        const streamDownRefusal = await streamAskRefusal(signal, true);
        if (streamDownRefusal) return streamDownRefusal;
        console.info(`[mobile-use] secure HITL requested (kind=${kind}, name=${name})`);

        if (parkState.asking || parkState.pending || parkState.parked) {
          return {
            content: [{
              type: "text" as const,
              text: "A human request from this turn is already pending — the run is parking. This additional request was NOT recorded; make it after the run resumes if it still matters. Do not call more tools; this turn ends here.",
            }],
            details: { ok: false, secret_id: null, reason: "already_parking" },
          };
        }
        parkState.asking = true;
        let relayed: { correlationId: string } | "cancelled" | null = null;
        try {
          mobile.replayCaptureClosing = true;
          await drainPendingReplayCapturesBeforeExposure();
          relayed = await recordHitlAsk({ kind, secret_name: name, reason, question }, signal);
          if (relayed && relayed !== "cancelled") {
            journal("mobile-use-secret-minted", {
              secret_id: `session.${name}`,
            });
            suppressReplayForSessionSecret(
              `request_secret accepted for session.${name}`,
            );
            parkState.pending = {
              correlationId: relayed.correlationId,
              secure: true,
              question,
            };
            mobile.gestureCancelsAtMs = [];
            driver.resetForeignRefusals();
          }
        } finally {
          parkState.asking = false;
          mobile.replayCaptureClosing = false;
        }
        if (mobile.credentialRefusal) {
          const code = `secret_required:${mobile.credentialRefusal.name}`;
          const message =
            `The run needs the ${mobile.credentialRefusal.kind === "2fa" ? "2FA code" : "secret"} ` +
            `'${mobile.credentialRefusal.name}' and was created through the API, so it cannot ask a human. ` +
            "Save it in the workspace's Vault, then retry the run naming it in `secrets` (`<item>.<field>`).";
          await stopVideoRecordingAtTerminal();
          writeEvent(
            "session.failed",
            { reason: code, iteration: mobile.iterations, summary: message },
            { stepIndex: mobile.iterations },
          );
          if (config.completion_awakeable_id) {
            notePendingFailure(config.completion_awakeable_id, { message, failureClass: code });
          }
          await deliverPendingFailure(signal);
          ctx.abort();
          return {
            content: [{ type: "text" as const, text: message }],
            details: { ok: false, secret_id: null, reason: "secret_required" },
          };
        }
        if (relayed === "cancelled") {
          return {
            content: [{
              type: "text" as const,
              text: "The secure request was cancelled because the session stopped.",
            }],
            details: { ok: false, secret_id: null, reason: "cancelled" },
          };
        }
        if (relayed) {
          return {
            content: [{
              type: "text" as const,
              text:
                "The secure request has been recorded and this run now pauses — it will resume " +
                "automatically when the human provides the value, which may be much later. Do not " +
                "call any more tools; this turn ends here. When the run resumes with a message that " +
                `the secret was provided, it will be available to type_secret as secret_id ` +
                `'session.${name}'. Re-observe the screen with phone_snapshot before typing it.`,
            }],
            details: {
              ok: true,
              waiting: true,
              secret_id: null,
              correlation_id: relayed.correlationId,
            },
          };
        }

        return {
          content: [{
            type: "text" as const,
            text: "The secure request failed due to a transient service error (the human was never asked). You may retry request_secret once; if it fails again, end the task honestly explaining that secure input is unavailable.",
          }],
          details: { ok: false, secret_id: null, reason: "transport_error" },
        };
      },
    });
  }
}
