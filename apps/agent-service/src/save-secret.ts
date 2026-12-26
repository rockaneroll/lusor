
export interface SaveTarget {
  stable_id: string;
  class_name: string;
  resource_id: string;
  bounds: { left: number; top: number; right: number; bottom: number };
}

export interface SaveNode {
  stable_id: string;
  class_name: string;
  resource_id: string | null;
  text: string | null;
  content_desc: string | null;
  bounds: { left: number; top: number; right: number; bottom: number };
}

const SAVE_VALUE_MAX = 4096;
export const SAVE_NAME_MAX = 120;
export const SAVE_FIELD_RE = /^[a-z0-9_-]{1,64}$/;

export type SaveRefusal =
  | "screen_changed"
  | "empty"
  | "masked"
  | "already_protected"
  | "too_long"
  | "cut_off";

export type SaveRead =
  | { ok: true; value: string }
  | { ok: false; code: SaveRefusal; message: string };

const MASK_ONLY = /^[\u2022\u25CF\u00B7\u2217*\u25CB\u2219.\s]+$/u;
const IOS_SECURE = "[secure]";

const MESSAGES: Record<SaveRefusal, string> = {
  screen_changed:
    "save_secret refused: the element at that index is no longer on the screen as you saw it. Call phone_snapshot, pick the element's current 0-based index in elements, and retry.",
  empty: "save_secret refused: that element has no text to save. Pick the element that displays the value.",
  masked:
    "save_secret refused: the app shows that value masked (dots), so there is nothing readable to save. Use the app's show/reveal control, then call phone_snapshot and retry, or ask the user to type it into the Vault.",
  already_protected:
    "save_secret refused: that element shows a value this session already protects as a Vault secret; it is saved.",
  too_long: `save_secret refused: the value is longer than ${SAVE_VALUE_MAX} characters.`,
  cut_off:
    "save_secret refused: the value is not fully visible on the screen (it is cut off), so nothing was saved. Reveal the whole value (the app's show, expand or details view), read the screen again and retry.",
};

function sameBounds(a: SaveTarget["bounds"], b: SaveTarget["bounds"]): boolean {
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

export function readSaveValue(target: SaveTarget, fresh: ReadonlyArray<SaveNode>): SaveRead {
  const node = fresh.find(
    (n) =>
      n.stable_id === target.stable_id &&
      n.class_name === target.class_name &&
      (n.resource_id ?? "") === target.resource_id &&
      sameBounds(n.bounds, target.bounds),
  );
  if (!node) return refusal("screen_changed");
  const raw = (node.text && node.text.trim().length > 0 ? node.text : node.content_desc) ?? "";
  return judgeValue(raw);
}

export function judgeValue(raw: string, exact = false): SaveRead {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return refusal("empty");
  if (trimmed.includes("[REDACTED") || /\[redacted(?: \d+|: egress filter error)\]|⟦\d+⟧|([\uE000-\uF8FF])\1/u.test(trimmed)) return refusal("already_protected");
  if (trimmed === IOS_SECURE || MASK_ONLY.test(trimmed)) return refusal("masked");
  const value = exact ? raw : trimmed;
  if (value.length > SAVE_VALUE_MAX) return refusal("too_long");
  return { ok: true, value };
}


interface IosLine {
  cls: string;
  frame: string;
  identifier: string | null;
  rest: string;
}

const IOS_LINE = /^\s*(?:\[\d+\]\s+)?([A-Za-z][A-Za-z0-9]*),\s*(\{\{[^}]*\},\s*\{[^}]*\}\})(.*)$/;
const IOS_TAIL = "(?=, placeholderValue: '|, value: |, Selected|, Disabled|, Keyboard Focused|, Focused|$)";

function parseIosLine(line: string): IosLine | null {
  const m = IOS_LINE.exec(line);
  if (!m) return null;
  const rest = m[3] ?? "";
  const id = new RegExp(`, identifier: '(.*?)'(?=, label: '|, placeholderValue: '|, value: |, Selected|, Disabled|, Keyboard Focused|, Focused|$)`).exec(rest);
  return { cls: m[1]!, frame: m[2]!.replace(/\s+/g, ""), identifier: id ? id[1]! : null, rest };
}

export function iosIndexedLine(tree: string, index: number): string | null {
  const prefix = `[${index}] `;
  return tree.split("\n").find((l) => l.startsWith(prefix)) ?? null;
}

function iosText(rest: string): string {
  const value = new RegExp(", value: (.*?)(?:, Selected)?(?:, Disabled)?(?:, Keyboard Focused|, Focused)?$").exec(rest);
  if (value && value[1]!.trim().length > 0) return value[1]!;
  const label = new RegExp(`, label: '(.*?)'${IOS_TAIL}`).exec(rest);
  return label ? label[1]! : "";
}

export function iosVisibleElements(tree: string): Array<{ x: number; y: number; texts: string[] }> {
  const out: Array<{ x: number; y: number; texts: string[] }> = [];
  for (const line of tree.split("\n")) {
    const parsed = parseIosLine(line);
    if (!parsed) continue;
    const nums = parsed.frame.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    const rest = parsed.rest;
    const texts: string[] = [];
    const label = new RegExp(`, label: '(.*?)'${IOS_TAIL}`).exec(rest);
    if (label?.[1]) texts.push(label[1]);
    const placeholder = new RegExp(`, placeholderValue: '(.*?)'(?=, value: |, Selected|, Disabled|, Keyboard Focused|, Focused|$)`).exec(rest);
    if (placeholder?.[1]) texts.push(placeholder[1]);
    const value = new RegExp(", value: (.*?)(?:, Selected)?(?:, Disabled)?(?:, Keyboard Focused|, Focused)?$").exec(rest);
    if (value?.[1]?.trim()) texts.push(value[1]);
    if (texts.length > 0) out.push({ x: nums[0] ?? 0, y: nums[1] ?? 0, texts });
  }
  return out;
}

export function readIosSaveValue(before: string, freshTree: string): SaveRead {
  const target = parseIosLine(before);
  if (!target) return refusal("screen_changed");
  const matches = freshTree
    .split("\n")
    .map(parseIosLine)
    .filter((l): l is IosLine =>
      l !== null && l.cls === target.cls && l.frame === target.frame && l.identifier === target.identifier);
  if (matches.length !== 1) return refusal("screen_changed");
  return judgeValue(iosText(matches[0]!.rest));
}

/** A listed element: its kind, frame `[x, y, w, h]` and texts, in the listing's units. */
export interface ScreenSaveElement { type: string; frame: readonly [number, number, number, number]; label: string; value: string }
export interface ScreenSaveRead {
  els: readonly ScreenSaveElement[];
  reads: ReadonlyArray<{ text: string; frame: readonly [number, number, number, number] }>;
  size: { width: number; height: number };
}

const SCREEN_JITTER = 3, CUT_OFF_MARGIN = 4;
const SCREEN_CHANGED = "save_secret refused: that element is no longer on the screen as you read it. Read the screen again, pick the element again by its position in `elements`, and retry.";

/**
 * The value `target` (an element of the listing the model read) shows in `fresh`, a read of the picture taken for this save: the
 * element of the same kind at the same place, its value text (else its label). A value that ends in an ellipsis, or whose text
 * runs into its field's edge (the screen's edge for a line with no field around it), is cut off and refused.
 */
export function readScreenSaveValue(target: ScreenSaveElement, fresh: ScreenSaveRead): SaveRead {
  const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) <= SCREEN_JITTER);
  const matches = fresh.els.filter((e) => e.type === target.type && near(e.frame, target.frame));
  if (matches.length !== 1) return { ok: false, code: "screen_changed", message: SCREEN_CHANGED };
  const el = matches[0]!;
  const raw = el.value.trim() ? el.value : el.label;
  const read = judgeValue(raw);
  if (!read.ok) return read;
  if (/(?:…|\.\.\.)$/u.test(read.value)) return refusal("cut_off");
  const [x, y, w, h] = el.frame;
  const inside = fresh.reads.filter((l) => {
    const cx = l.frame[0] + l.frame[2] / 2, cy = l.frame[1] + l.frame[3] / 2;
    return cx >= x && cx <= x + w && cy >= y && cy <= y + h && read.value.includes(l.text.trim());
  });
  const textLeft = Math.min(...inside.map((l) => l.frame[0])), textRight = Math.max(...inside.map((l) => l.frame[0] + l.frame[2]));
  const noFieldAround = inside.length > 0 && textLeft - x <= SCREEN_JITTER && x + w - textRight <= SCREEN_JITTER;
  const edge = noFieldAround ? fresh.size.width : Math.min(x + w, fresh.size.width);
  return textRight >= edge - CUT_OFF_MARGIN ? refusal("cut_off") : read;
}

function refusal(code: SaveRefusal): SaveRead {
  return { ok: false, code, message: MESSAGES[code] };
}
