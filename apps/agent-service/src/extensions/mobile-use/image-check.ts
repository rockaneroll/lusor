import { Type } from "typebox";
import type { JevQuestion } from "@lusor/local/checker";
import {
  IMAGE_CHECK_MAX_CHECKS, IMAGE_CHECK_MAX_CRITERIA, IMAGE_CHECK_MAX_IMAGES, parseImageCheck,
  refuseChecksUsing, type Rect as ImageCheckRect,
} from "@lusor/local/image-regions";
import { toolSnippet } from "./prompt.js";
import { ProgressField, type ProgressFieldInput } from "./arguments.js";
import type { MobileSession } from "./session.js";

export function registerImageCheck(mobile: MobileSession): void {
  const {
    registerToolMU, processProgressField, screenshotsBlocked, screenshotExposureResult,
    sessionCheckerProblem, captureForScreen, DEVICE_REPLY_CEILING_MS, imageCheckCrops, jevAskEgress,
    onJudgeUsage, config,
  } = mobile;

  registerToolMU({
    name: "check_image",
    label: "Check Image",
    promptSnippet: toolSnippet("check_image"),
    description: toolSnippet("check_image") + " The check does not act on the device. Act on the most probable answer rather than asking the same question again in other words. " +
      `images: up to ${IMAGE_CHECK_MAX_IMAGES}, name → \"screen\" (the whole screen), ` +
      "{ref: \"e2\"} (or {ref: \"e2\", seq: 3} from the latest phone_snapshot), or {box: [x1, y1, x2, y2]} (in tap coordinates). All are cut from one new capture. Each is fitted to the checker: larger than 540×1200 is shrunk, " +
      `a shorter side under 280 pixels is enlarged pixel-for-pixel or padded with grey. checks: up to ${IMAGE_CHECK_MAX_CHECKS}, id → {instructions, criteria?}; name the images ` +
      `in the instructions in backticks (\`ref\`). Without criteria (or with {}) a check returns the probability of yes; with 2–${IMAGE_CHECK_MAX_CRITERIA} criteria (id → description) it returns ` +
      "the chosen id and every criterion's probability. A check that uses an unusable image is refused with the fix; the other checks still run. " +
      "To find which of several look-alike options matches a reference, give the reference and each " +
      "candidate its own image (by {ref} from the current snapshot, then act on the winner with phone_tap({selector: {ref}})) and ask which candidate matches the reference; never ask about a position inside one full-screen image. " +
      "Screenshots are refused after credential entry or while secure entry is pending.",
    parameters: Type.Object({
      images: Type.Record(Type.String(), Type.Union([
        Type.Literal("screen"),
        Type.Object({
          ref: Type.String({ description: 'A snapshot ref from the latest phone_snapshot (e.g. "e2", "@e2", or "s3:e2").' }),
          seq: Type.Optional(Type.Number({ description: "Optional snapshot seq to guard against stale refs." })),
        }),
        Type.Object({ element: Type.Number({ description: "Legacy 1-based element index (prefer {ref} from phone_snapshot)." }) }),
        Type.Object({ box: Type.Array(Type.Number(), { minItems: 4, maxItems: 4, description: "[x1, y1, x2, y2] in tap coordinates." }) }),
      ]), { description: "Image name (letters, digits, _) → region of the one fresh capture." }),
      checks: Type.Record(Type.String(), Type.Object({
        instructions: Type.String({ minLength: 1, maxLength: 1000, description: "One visual question naming the images in backticks. Not OCR or a request to write text." }),
        criteria: Type.Optional(Type.Record(Type.String(), Type.String({ minLength: 1, maxLength: 120 }), { description: `2–${IMAGE_CHECK_MAX_CRITERIA} criterion id → description; omit (or {}) for yes/no.` })),
      }), { description: "Check id (letters, digits, _) → question." }),
      progress: ProgressField,
    }),
    async execute(_toolCallId, params, signal) {
      const { images, checks, progress } = params as { images: unknown; checks: unknown; progress: ProgressFieldInput };
      const fail = (reason: string) => ({ content: [{ type: "text" as const, text: `check_image failed: ${reason}; no classification is available.` }], details: { error: true } });
      const parsed = parseImageCheck(images, checks);
      if ("error" in parsed) return fail(parsed.error);
      const refusedText = () => Object.entries(parsed.refused).map(([id, why]) => `${id}: not checked — ${why}`);
      const noneLeft = () => fail(`no check could run: ${refusedText().join("; ")}`);
      refuseChecksUsing(parsed);
      if (!Object.keys(parsed.checks).length) return noneLeft();
      await processProgressField(progress);
      if (screenshotsBlocked()) return screenshotExposureResult();
      const problem = sessionCheckerProblem();
      if (problem) return fail(problem);
      const rects: Record<string, ImageCheckRect | null> = {};
      for (const [name, region] of Object.entries(parsed.images)) {
        if (region === "screen") rects[name] = null;
        else if ("box" in region) rects[name] = { left: region.box[0], top: region.box[1], right: region.box[2], bottom: region.box[3] };
        else if ("ref" in region) {
          const entry = mobile.interactEngine?.resolveSnapshotRef(region.ref, region.seq) ?? null;
          if (entry && entry.box[2] > 0 && entry.box[3] > 0) {
            rects[name] = {
              left: entry.box[0],
              top: entry.box[1],
              right: entry.box[0] + entry.box[2],
              bottom: entry.box[1] + entry.box[3],
            };
          } else if (entry) {
            parsed.badImages[name] = `snapshot ref "${region.ref}" has no valid on-screen box; use a visible element ref or {box}`;
          } else {
            const curSeq = mobile.interactEngine?.currentRead?.seq;
            const detail = region.seq !== undefined && curSeq !== undefined && region.seq !== curSeq
              ? `snapshot ref "${region.ref}" belongs to snapshot seq ${region.seq}, but current snapshot seq is ${curSeq}`
              : `snapshot ref "${region.ref}" is not valid on the active snapshot${curSeq !== undefined ? ` (seq ${curSeq})` : ""}`;
            parsed.badImages[name] = `StaleRefError: ${detail}; call phone_snapshot and use a current ref`;
          }
        } else {
          const frame = mobile.imageCheckElement(region.element);
          if (frame) rects[name] = frame;
          else parsed.badImages[name] = `element ${region.element} is not in the latest phone_snapshot; call phone_snapshot and pass a current {ref}`;
        }
      }
      refuseChecksUsing(parsed);
      if (!Object.keys(parsed.checks).length) return noneLeft();
      try {
        const image = await captureForScreen(signal ?? AbortSignal.timeout(DEVICE_REPLY_CEILING_MS), { settle: true });
        if (screenshotsBlocked()) return screenshotExposureResult();
        if (!image) return fail("fresh device capture unavailable");
        const cut = await imageCheckCrops(image, rects);
        if (cut === "blocked" || screenshotsBlocked()) return screenshotExposureResult();
        if ("error" in cut) return fail(cut.error);
        Object.assign(parsed.badImages, cut.errors);
        refuseChecksUsing(parsed);
        if (!Object.keys(parsed.checks).length) return noneLeft();
        const sent = Object.entries(cut.regions);
        const questions: Record<string, JevQuestion> = Object.fromEntries(Object.entries(parsed.checks).map(([id, c]) => [id,
          c.criteria ? { type: "choice", instructions: c.instructions, criteria: c.criteria } : { type: "noul", instructions: c.instructions }]));
        signal?.throwIfAborted();
        if (screenshotsBlocked()) return screenshotExposureResult();
        const answers = await jevAskEgress("check_image", Object.fromEntries(sent.map(([n, r]) => [n, r.image])), questions,
          { signal, onUsage: onJudgeUsage, logFields: { session_id: config.session_id }, mayDispatch: () => !screenshotsBlocked(), partial: true });
        if (screenshotsBlocked()) return screenshotExposureResult();
        const results: Record<string, { probability: number } | { choice: string; probabilities: Record<string, number> }> = {};
        const p01 = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
        for (const [id, c] of Object.entries(parsed.checks)) {
          const a = answers[id];
          if (!c.criteria && p01(a?.noul)) results[id] = { probability: a.noul };
          else if (c.criteria && typeof a?.choice === "string" && Object.hasOwn(c.criteria, a.choice) && Object.keys(c.criteria).every((k) => p01(a.probabilities?.[k]))) {
            results[id] = { choice: a.choice, probabilities: Object.fromEntries(Object.keys(c.criteria).map((k) => [k, a.probabilities![k]!])) };
          } else parsed.refused[id] = "the checker returned an invalid answer; ask again";
        }
        if (!Object.keys(results).length) return noneLeft();
        const shown = sent.map(([n, r]) =>
          `${n} ${r.width}×${r.height}${r.scale > 1 ? ` (enlarged ×${r.scale})` : r.scale < 1 ? " (shrunk)" : ""}${r.padded ? " (padded)" : ""}`).join(", ");
        const lines = Object.entries(results).map(([id, r]) => "probability" in r ? `${id}: p=${r.probability.toFixed(2)} yes`
          : `${id}: ${JSON.stringify(r.choice)} (p=${r.probabilities[r.choice]!.toFixed(2)}) ${JSON.stringify(r.probabilities)}`);
        const refused = Object.keys(parsed.refused).length ? { refused: parsed.refused } : {};
        return {
          content: [{ type: "text", text: `Checked ${shown}, cut from one fresh capture:\n${[...lines, ...refusedText()].join("\n")}` }],
          details: { fresh: true, images: Object.fromEntries(sent.map(([n, r]) =>
            [n, { width: r.width, height: r.height, source: r.source, scale: r.scale, padded: r.padded }])), checks: results, ...refused },
        };
      } catch {
        return screenshotsBlocked() ? screenshotExposureResult() : fail("capture or classification unavailable, timed out or cancelled");
      }
    },
  });
}
