import { Type } from "typebox";
import type { Verbosity, OnlyFilter } from "@lusor/format";

/** The capture option defaults to a structured UI tree with default verbosity. The `only` filter is applied before assigning indices. */
export interface CaptureOptions {
  ui?: boolean;
  screenshot?: boolean;
  verbosity?: Verbosity;
  only?: OnlyFilter;
  min_size_px?: number;
  include_keyboard?: boolean;
  max_depth?: number;
}

export const CaptureOptionsSchema = Type.Object({
  ui: Type.Optional(Type.Boolean({ description: "Fetch structured UI nodes (default true)." })),
  screenshot: Type.Optional(Type.Boolean({ description: "Request a fresh PNG screenshot (default false)." })),
  verbosity: Type.Optional(Type.Union([
    Type.Literal("compact"),
    Type.Literal("default"),
    Type.Literal("full"),
  ], { description: "LLM-facing rendering tier. 'default' (byte-identical to legacy) is the default." })),
  only: Type.Optional(Type.Union([
    Type.Literal("all"),
    Type.Literal("clickable"),
    Type.Literal("focused"),
    Type.Literal("editable"),
  ], { description: "Subset filter applied before index assignment." })),
  min_size_px: Type.Optional(Type.Number({ description: "APK-layer: drop nodes with width/height < N. Honoured once sync APK calls are wired." })),
  include_keyboard: Type.Optional(Type.Boolean({ description: "APK-layer: include IME windows (default true)." })),
  max_depth: Type.Optional(Type.Number({ description: "APK-layer: tree depth cap (root=0)." })),
});

export const CaptureField = Type.Optional(Type.Union(
  [Type.Boolean(), CaptureOptionsSchema],
  { description: "Optional. When set, fetch a UI capture after this action and bundle it into the same tool response. boolean shorthand: true == { ui: true }." },
));

export function tapGestureParams(p: Record<string, unknown>): { params: Record<string, number>; describe: string; timeoutMs?: number } | { error: string } {
  const read = (key: string, min: number, max: number): number | undefined | { error: string } => {
    const v = p[key];
    if (v === undefined || v === null) return undefined;
    return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max
      ? v
      : { error: `${key} must be an integer ${min}-${max}, got ${JSON.stringify(v)}` };
  };
  const count = read("count", 1, 10);
  const interval = read("interval_ms", 40, 500);
  const hold = read("hold_ms", 300, 3000);
  for (const v of [count, interval, hold]) if (typeof v === "object") return v;
  const c = (count as number | undefined) ?? 1;
  if (hold !== undefined && c > 1) return { error: "hold_ms is a single long press; it cannot be combined with count > 1" };
  if (hold !== undefined) return { params: { hold_ms: hold as number }, describe: ` (long press ${hold}ms)`, timeoutMs: 6_000 + (hold as number) };
  if (c === 1) return { params: {}, describe: "" };
  const params: Record<string, number> = { count: c };
  if (interval !== undefined) params.interval_ms = interval as number;
  return { params, describe: ` (${c} taps, one gesture)`, timeoutMs: 6_000 + c * 16 + (c - 1) * ((interval as number | undefined) ?? 120) };
}

export function normalizeCapture(input: unknown): CaptureOptions | null {
  if (input === false) return null;
  if (input === undefined || input === null) return { ui: true };
  if (input === true) return { ui: true };
  if (typeof input === "object") {
    const opts = input as CaptureOptions;
    return { ui: opts.ui !== false, ...opts };
  }
  return null;
}

/** One list cell, `{row, column, value}`. Cells arrive across actions and out of order; the server pivots them by `row`. */
export interface ProgressCellInput {
  row: string;
  column: string;
  value: string | number | boolean | null;
}

interface ProgressCursorInput {
  aim?: number | null;
  processed?: number | null;
  last?: string | null;
  next?: string;
  step?: number | null;
}

export interface ProgressFieldInput {
  cursor: ProgressCursorInput;
  list?: ProgressCellInput[];
  plan?: string[];
}

const ProgressCellSchema = Type.Object({
  row: Type.String({
    description:
      "Row identifier the cell belongs to (e.g. '@kate.dm'). Any characters are fine; no escaping rules.",
  }),
  column: Type.String({
    description:
      "Column name (e.g. 'followers'). `lusor_status` / `lusor_status_note` are the RESERVED task-status columns; plain `status` stays free for user data.",
  }),
  value: Type.Union([Type.String(), Type.Number(), Type.Boolean(), Type.Null()], {
    description: "Cell value as read from the screen.",
  }),
});

const ProgressCursorSchema = Type.Object({
  aim: Type.Optional(Type.Union([Type.Number(), Type.Null()], {
    description:
      "Total items the task covers, when known (e.g. 500 followers). null until known (unread count, infinite scroll); 1 for single-action tasks.",
  })),
  processed: Type.Optional(Type.Union([Type.Number(), Type.Null()], {
    description: "Items fully processed so far.",
  })),
  last: Type.Optional(Type.Union([Type.String(), Type.Null()], {
    description:
      "Identifier of the last fully completed item (e.g. '@kate.dm'); null when none yet.",
  })),
  next: Type.Optional(Type.String({
    description:
      "REQUIRED. Your exact next step, written so a fresh agent could resume from this line alone. A call with a missing or empty next is rejected.",
  })),
  step: Type.Optional(Type.Union([Type.Number(), Type.Null()], {
    description:
      "0-based index into progress.plan of the step this call works on. Send it on every call once a plan exists; advance it when you move to the next step.",
  })),
}, {
  description:
    "Your position in the task. The cursor survives context compaction, so write it resumably.",
});

export const ProgressField = Type.Object({
  cursor: ProgressCursorSchema,
  plan: Type.Optional(Type.Array(Type.String(), {
    description:
      "The user-facing plan the user watches as a checklist: 2-6 short steps (a few words each, e.g. 'Open Settings', 'Find the iOS version'). Declare it on your first call; send it again only when you revise it. Plain descriptions only: never a typed value, secret, code or personal data.",
  })),
  list: Type.Optional(Type.Array(ProgressCellSchema, {
    description:
      "Cells of the final table, appended as established: values read from the screen that belong to the task's deliverable, and completed side effects that must not be redone. NOT status ('tap succeeded'), NOT transient UI state, NOT element indices, NOT position (that's cursor). Rule: would a fresh agent resuming from only cursor + accumulated cells need this to finish or avoid redoing work? If no, leave it out. Usually empty. Single-action tasks bank NO cells: the done() row already carries the action and its outcome.",
  })),
}, {
  description:
    "Required. cursor tracks your position (it survives context compaction); list cells accumulate into the session ledger and are assembled into done() rows.",
});

function dequoteKey(k: string): string {
  if (k.length >= 2) {
    const a = k[0];
    const b = k[k.length - 1];
    if ((a === '"' && b === '"') || (a === "'" && b === "'")) return k.slice(1, -1);
  }
  return k;
}

function normalizeMemoryEntry(entry: unknown): unknown {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry;
  const out: Record<string, unknown> = {};
  for (const [rawKey, value] of Object.entries(entry as Record<string, unknown>)) {
    out[dequoteKey(rawKey)] = value;
  }
  if (!("key" in out) && !("value" in out) && Object.keys(out).length === 1) {
    const only = Object.keys(out)[0];
    return { key: only, value: out[only] };
  }
  return out;
}

function normalizePreviousOutcome(po: unknown): unknown {
  if (typeof po === "string") {
    const t = po.trim();
    if (t === "" || t === "{}" || t === "[]") return [];
    try {
      return normalizePreviousOutcome(JSON.parse(t));
    } catch {
      return [];
    }
  }
  if (Array.isArray(po)) return po.map(normalizeMemoryEntry);
  if (po && typeof po === "object") {
    const obj = po as Record<string, unknown>;
    const hasKeyProp = Object.keys(obj).some((k) => dequoteKey(k) === "key");
    if (hasKeyProp) return [normalizeMemoryEntry(obj)];
    return Object.entries(obj).map(([k, value]) => ({ key: dequoteKey(k), value }));
  }
  return po;
}

export function coerceScalar(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  try {
    return JSON.stringify(v) ?? null;
  } catch {
    return String(v);
  }
}

function coerceNumberOrNull(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function coerceStringOrNull(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return null;
}

function normalizeProgressCell(entry: unknown): ProgressCellInput | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const out: Record<string, unknown> = {};
  for (const [rawKey, value] of Object.entries(entry as Record<string, unknown>)) {
    out[dequoteKey(rawKey)] = value;
  }
  const row = coerceStringOrNull(out.row);
  const column = coerceStringOrNull(out.column);
  if (row !== null && row.length > 0 && column !== null && column.length > 0) {
    return { row, column, value: coerceScalar(out.value) };
  }
  const legacyKey = coerceStringOrNull(out.key);
  if (legacyKey !== null && legacyKey.length > 0 && !("row" in out) && !("column" in out)) {
    return { row: legacyKey, column: "value", value: coerceScalar(out.value) };
  }
  const keys = Object.keys(out);
  if (keys.length === 1 && keys[0]!.length > 0 && keys[0] !== "row" && keys[0] !== "column") {
    return { row: keys[0]!, column: "value", value: coerceScalar(out[keys[0]!]) };
  }
  return null;
}

function normalizeProgressList(list: unknown): ProgressCellInput[] {
  if (typeof list === "string") {
    const t = list.trim();
    if (t === "" || t === "[]" || t === "{}") return [];
    try {
      return normalizeProgressList(JSON.parse(t));
    } catch {
      return [];
    }
  }
  if (Array.isArray(list)) {
    return list
      .map(normalizeProgressCell)
      .filter((c): c is ProgressCellInput => c !== null);
  }
  if (list && typeof list === "object") {
    return Object.entries(list as Record<string, unknown>)
      .map(([k, v]) => normalizeProgressCell({ key: dequoteKey(k), value: v }))
      .filter((c): c is ProgressCellInput => c !== null);
  }
  return [];
}

function normalizeProgressCursor(
  cursor: unknown,
  fallbackNext?: unknown,
): Record<string, unknown> {
  let c: Record<string, unknown> = {};
  if (typeof cursor === "string") {
    const t = cursor.trim();
    try {
      const parsed = JSON.parse(t);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        c = parsed as Record<string, unknown>;
      } else {
        c = { next: cursor };
      }
    } catch {
      if (t.length > 0) c = { next: cursor };
    }
  } else if (cursor && typeof cursor === "object" && !Array.isArray(cursor)) {
    for (const [k, v] of Object.entries(cursor as Record<string, unknown>)) {
      c[dequoteKey(k)] = v;
    }
  }
  const nextRaw = c.next ?? fallbackNext;
  const next =
    typeof nextRaw === "string"
      ? nextRaw
      : typeof nextRaw === "number" || typeof nextRaw === "boolean"
        ? String(nextRaw)
        : undefined;
  const out: Record<string, unknown> = {
    aim: coerceNumberOrNull(c.aim),
    processed: coerceNumberOrNull(c.processed),
    last: coerceStringOrNull(c.last),
  };
  if (next !== undefined) out.next = next;
  const step = coerceNumberOrNull(c.step);
  if (step !== null && Number.isInteger(step) && step >= 0) out.step = step;
  return out;
}

const PLAN_MAX_STEPS = 8;
const PLAN_MAX_CHARS = 80;
function normalizeProgressPlan(plan: unknown): string[] | undefined {
  let value = plan;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!Array.isArray(value)) return undefined;
  const steps = value
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter((entry) => entry.length > 0)
    .slice(0, PLAN_MAX_STEPS)
    .map((entry) => entry.slice(0, PLAN_MAX_CHARS));
  return steps.length > 0 ? steps : undefined;
}

const CURSOR_FIELDS = ["aim", "processed", "last", "next", "step"] as const;
function mergeFlatCursor(
  cursor: Record<string, unknown>,
  progress: Record<string, unknown>,
): Record<string, unknown> {
  if (!CURSOR_FIELDS.some((k) => k in progress)) return cursor;
  const flat = normalizeProgressCursor(Object.fromEntries(CURSOR_FIELDS.map((k) => [k, progress[k]])));
  const out = { ...cursor };
  for (const k of CURSOR_FIELDS) {
    const own = out[k];
    const usable = k === "next" ? typeof own === "string" && own.trim() !== "" : own !== null && own !== undefined;
    if (!usable && flat[k] !== undefined && flat[k] !== null) out[k] = flat[k];
  }
  return out;
}

function mergeNestedCursor(cursor: Record<string, unknown>, raw: unknown): Record<string, unknown> {
  if (typeof cursor.next === "string" && cursor.next.trim() !== "") return cursor;
  let outer = raw;
  if (typeof outer === "string") { try { outer = JSON.parse(outer); } catch { return cursor; } }
  if (!outer || typeof outer !== "object" || Array.isArray(outer)) return cursor;
  const key = Object.keys(outer).find((k) => dequoteKey(k) === "cursor");
  const inner = key === undefined ? undefined : (outer as Record<string, unknown>)[key];
  if (!inner || typeof inner !== "object" || Array.isArray(inner)) return cursor;
  const nested = normalizeProgressCursor(inner);
  const out = { ...cursor };
  for (const k of CURSOR_FIELDS) {
    const own = out[k];
    const usable = k === "next" ? typeof own === "string" && own.trim() !== "" : own !== null && own !== undefined;
    if (!usable && nested[k] !== undefined && nested[k] !== null) out[k] = nested[k];
  }
  return out;
}

function normalizeProgressField(progress: unknown): Record<string, unknown> {
  if (typeof progress === "string") {
    try {
      return normalizeProgressField(JSON.parse(progress));
    } catch {
      return { cursor: normalizeProgressCursor(progress), list: [] };
    }
  }
  if (!progress || typeof progress !== "object" || Array.isArray(progress)) {
    return { cursor: normalizeProgressCursor(undefined), list: [] };
  }
  const obj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(progress as Record<string, unknown>)) {
    obj[dequoteKey(k)] = v;
  }
  if (("previous_outcome" in obj || "pending_action" in obj) && !("cursor" in obj)) {
    return {
      cursor: normalizeProgressCursor(undefined, obj.pending_action),
      list: normalizeProgressList(normalizePreviousOutcome(obj.previous_outcome)),
    };
  }
  const out: Record<string, unknown> = {
    cursor: mergeNestedCursor(mergeFlatCursor(normalizeProgressCursor(obj.cursor, obj.pending_action), obj), obj.cursor),
    list: normalizeProgressList(obj.list),
  };
  const plan = normalizeProgressPlan(obj.plan);
  if (plan) out.plan = plan;
  return out;
}

function backfillSummary(obj: Record<string, unknown>): void {
  if (typeof obj.summary === "string" && obj.summary.trim() !== "") return;
  const evidence = obj.evidence;
  if (evidence && typeof evidence === "object" && !Array.isArray(evidence)) {
    const oe = (evidence as Record<string, unknown>).objective_evidence;
    if (typeof oe === "string" && oe.trim() !== "") {
      obj.summary = oe.trim();
      return;
    }
  }
  if (typeof obj.reasoning === "string" && obj.reasoning.trim() !== "") {
    obj.summary = obj.reasoning.trim();
    return;
  }
  obj.summary = "Task completed.";
}

const REF_TARGET_TOOLS = new Set([
  "phone_tap",
  "phone_longTap",
  "phone_type",
  "phone_press",
  "phone_wait",
  "phone_text",
  "phone_visible",
  "phone_count",
]);

function isValidSnapshotSeq(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function normalizeMobileUseArgs(
  args: unknown,
  toolName?: string,
  officialMode = false,
): unknown {
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const obj = args as Record<string, unknown>;
    const strayCursor = !("progress" in obj) && !("memory" in obj) && obj.cursor !== null &&
      typeof obj.cursor === "object" && !Array.isArray(obj.cursor);
    obj.progress = normalizeProgressField(
      "progress" in obj ? obj.progress : strayCursor ? { cursor: obj.cursor } : obj.memory,
    );
    if ("memory" in obj) delete obj.memory;
    if (strayCursor) delete obj.cursor;
    if (toolName && REF_TARGET_TOOLS.has(toolName)) {
      const hasSeq = "seq" in obj && obj.seq !== undefined;
      if (obj.selector === undefined && "ref" in obj && obj.ref !== undefined) {
        obj.selector = {
          ref: obj.ref,
          ...(hasSeq ? { seq: obj.seq } : {}),
        };
        delete obj.ref;
        if ("seq" in obj) delete obj.seq;
      } else if (typeof obj.selector === "string") {
        obj.selector = {
          ref: obj.selector,
          ...(hasSeq ? { seq: obj.seq } : {}),
        };
        if ("seq" in obj) delete obj.seq;
      } else if (
        hasSeq &&
        obj.selector !== null &&
        typeof obj.selector === "object" &&
        !Array.isArray(obj.selector)
      ) {
        const sel = obj.selector as Record<string, unknown>;
        if ("ref" in sel && sel.ref !== undefined && (!("seq" in sel) || sel.seq === undefined)) {
          obj.selector = { ...sel, seq: obj.seq };
          delete obj.seq;
        } else if (
          "ref" in sel &&
          sel.ref !== undefined &&
          isValidSnapshotSeq(obj.seq) &&
          isValidSnapshotSeq(sel.seq) &&
          sel.seq === obj.seq
        ) {
          delete obj.seq;
        }
      }
    }
    if (toolName === "done" && !officialMode) {
      backfillSummary(obj);
    }
  }
  return args;
}

/**
 * Bounds for request_human `options` — answer labels the chat
 * renders as buttons. A click sends the label verbatim as an ordinary plain
 * reply, so resume needs no new path. The session channel enforces the same
 * bounds and drops any list that breaks them.
 */
export const HITL_OPTIONS_MIN = 2;
export const HITL_OPTIONS_MAX = 4;
export const HITL_OPTION_MAX_CHARS = 40;

const HITL_OPTION_FORBIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const HITL_OPTION_EDGE_SPACE = /^\p{Zs}+|\p{Zs}+$/gu;

/**
 * The ONLY enforcement of the option bounds (the tool schema is
 * deliberately loose so a bad list never rejects the whole ask).
 * Enforced rules:
 * - any label containing a Unicode Cc/Cf/Zl/Zp character drops the list;
 * - labels are then trimmed of Unicode Zs space only, and empty ones skipped;
 * - a label over 40 code points drops the list;
 * - case-insensitive duplicates are skipped;
 * - the list survives only when 2-4 labels remain.
 * `undefined` means the options are dropped and the ask stays free text.
 */
export function normalizeHitlOptions(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || HITL_OPTION_FORBIDDEN.test(item)) return undefined;
    const label = item.replace(HITL_OPTION_EDGE_SPACE, "");
    if (!label) continue;
    if ([...label].length > HITL_OPTION_MAX_CHARS) return undefined;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push(label);
  }
  return labels.length >= HITL_OPTIONS_MIN && labels.length <= HITL_OPTIONS_MAX
    ? labels
    : undefined;
}
