import { stripElementIds } from "./element-ids.js";
import { judgeSettings } from "./judge-config.js";

export interface JudgeStep {
  stepIdx: number;
  callId: string;
  tool: string;
  args: Record<string, unknown>;
  next: string | null;
  result: string;
  isError: boolean;
  postTree: string | null;
}

const RECENT_STEPS = 5;

const short = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").slice(0, n);
const resClean = (s: string | null | undefined) => (s || "").replace(/\n+(iOS )?UI state[\s\S]*/, "");

export function treeOf(tool: string, text: string): string | null {
  const tree = treeOfShown(tool, text);
  return tree === null ? null : stripElementIds(tree);
}

function treeOfShown(tool: string, text: string): string | null {
  if (!text) return null;
  if ((tool === "get_ui_state" || tool === "device_snapshot" || tool === "phone_snapshot") && text.startsWith("{")) {
    try {
      const j = JSON.parse(text) as { elements?: unknown };
      if (typeof j.elements === "string") return j.elements;
    } catch {
    }
  }
  let i = -1;
  for (const m of text.matchAll(/(iOS UI state:|UI state( after step [^\n]*)? \(\d+ interactive)/g)) i = m.index;
  return i < 0 ? null : text.slice(i);
}

function fingerprint(tree: string | null): string | null {
  if (!tree) return null;
  return tree
    .split("\n")
    .filter((l) => /["']|label:|identifier:/.test(l))
    .map((l) => l.replace(/\[\d+\]/g, "").replace(/\s*\[\d+,\d+\]\[\d+,\d+\]/g, "").replace(/\{\{[^}]*\}, \{[^}]*\}\}/g, "").trim())
    .join("\n");
}

/** Tool result text that marks a failed call, used together with the structured error flag. */
export const ERROR_TEXT = /^Validation failed|is missing or empty — it is REQUIRED| failed: |FAIL \(/;

const BLOCK = /sign[ -]?in|log[ -]?in|password|verify|not installed|permission|device_disconnected|device_not_found|no_focus|unsupported|timed out|HTTP 50\d|not available/i;

function screenLabel(tree: string | null): string | null {
  if (!tree) return null;
  const q: string[] = [];
  for (const l of (fingerprint(tree) ?? "").split("\n")) {
    const m = l.match(/"([^"]{3,40})"|label: '([^']{3,40})'/);
    const v = m && (m[1] ?? m[2]);
    if (v && /[A-Z ]/.test(v) && !/^[a-z0-9_.:]+$/.test(v) && !q.includes(v)) q.push(v);
    if (q.length >= 2) break;
  }
  return q.join(" / ") || "(blank)";
}

const argsWithoutCapture = (args: Record<string, unknown>) => ({ ...args, capture: undefined });

function stepView(s: JudgeStep) {
  return {
    step: s.stepIdx,
    tool: s.tool,
    args: short(JSON.stringify(argsWithoutCapture(s.args)), 160),
    intent: short(s.next, 140),
    result: short(resClean(s.result), 260),
    error: s.isError,
  };
}

function digest(steps: readonly JudgeStep[]) {
  const errs = steps.filter((s) => s.isError).length;
  const key = (s: JudgeStep) => `${s.tool} ${JSON.stringify(argsWithoutCapture(s.args))}`;
  const cnt: Record<string, number> = {};
  for (const s of steps) cnt[key(s)] = (cnt[key(s)] ?? 0) + 1;
  const rep = Object.entries(cnt).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([k, c]) => `${short(k, 90)} x${c}`);
  const fc: Record<string, number> = {};
  for (const s of steps.filter((x) => x.isError)) {
    const k = short(resClean(s.result).replace(/[0-9a-f-]{20,}/g, ""), 70);
    fc[k] = (fc[k] ?? 0) + 1;
  }
  const frep = Object.entries(fc).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, 2)
    .map(([k, c]) => `"${k}" x${c}`);
  const seq: { l: string; c: number }[] = [];
  let last: string | null = null;
  for (const s of steps) {
    if (s.tool === "open_app" || s.tool === "device_openApp" || s.tool === "phone_open") seq.push({ l: `open_app ${String(s.args.app ?? s.args.url ?? "")}`, c: 1 });
    const l = screenLabel(s.postTree);
    if (l && l !== last) {
      seq.push({ l, c: 1 });
      last = l;
    } else if (l && seq.length) {
      seq[seq.length - 1].c++;
    }
  }
  const comp: { l: string; c: number }[] = [];
  for (const e of seq) {
    const p = comp[comp.length - 1];
    if (p && p.l === e.l) p.c += e.c;
    else comp.push({ ...e });
  }
  let path = comp.map((e) => (e.c > 1 ? `${e.l} x${e.c}` : e.l));
  if (path.length > 14) path = [...path.slice(0, 3), "...", ...path.slice(-9)];
  let first: string | null = null;
  for (const s of steps) {
    const txt = `${resClean(s.result)} ${s.postTree ? (fingerprint(s.postTree) ?? "").slice(0, 1500) : ""}`;
    if (s.isError || BLOCK.test(txt)) {
      const m = txt.match(BLOCK);
      const ctx = m && m.index !== undefined ? txt.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\s+/g, " ") : "";
      first = `step ${s.stepIdx} (${s.tool}${s.isError ? ", error" : ""}): ${m ? `…${ctx}…` : short(resClean(s.result), 100)}`;
      break;
    }
  }
  return {
    steps_so_far: steps.length,
    errors_so_far: errs,
    repeated_same_call: rep.length ? rep : "none",
    repeated_same_failure: frep.length ? frep : "none",
    screens_visited_in_order: path,
    first_blocker_seen: first ?? "none",
  };
}

/** The user's task from a prompt: the `<user_task>` block, else the text after `Task:`. */
export function cleanTask(prompt: unknown): string {
  if (typeof prompt !== "string") return "";
  const wrapped = prompt.match(/<user_task>\n?([\s\S]*?)\n?<\/user_task>/);
  const m = wrapped ?? prompt.match(/Task:\n([\s\S]*?)\n\nFollow these steps/);
  return withoutBindingNote(m ? m[1]! : prompt);
}

export function withoutBindingNote(task: string): string {
  return task.trim().replace(/^\[Device binding changed[^\]]*\]\s*/s, "").trim();
}

export function buildFailedCallJudgeInput(task: string, steps: readonly JudgeStep[]) {
  const dg = digest(steps);
  const lastStep = steps[steps.length - 1];
  const scr = lastStep?.postTree ? short(fingerprint(lastStep.postTree), 1500) : null;
  const state = {
    task: short(task, 300),
    turn_digest: dg,
    recent_steps: steps.slice(Math.max(0, steps.length - RECENT_STEPS)).map(stepView),
    ...(scr ? { screen_text_after_last_step: scr } : {}),
  };
  const question = judgeSettings().checks.failedCall.question({ steps: dg.steps_so_far, firstBlocker: dg.first_blocker_seen });
  return { state, questions: { combined: question } };
}
