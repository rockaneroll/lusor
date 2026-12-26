import type { StructuredNode } from "@lusor/format";
import { parseSnapshotRef } from "@lusor/local/interact-engine";
import { EDITABLE } from "@lusor/local/tap-pick";
import { describeElements } from "@lusor/local/tap-elements";
import { codeNearMissNote, literalNearMissNote } from "@lusor/local/typed-literal";
import type { SendGateSkip } from "../../screen-guard.js";
import type { ScreenView } from "../../screen-reader.js";
import {
  type IndexedElement, visibleTapPoint, RECENT_INBOX_MESSAGES, RECENT_INBOX_CHARS, FILE_EXTENSION_VALUE,
  buildIndexedElements,
} from "./elements.js";
import type { CaptureShown } from "./settle.js";
import { MAX_STEALTH_TEXT_CHARS, CODE_WORD, CODE_CAPS_TOKEN } from "./text-entry.js";
import type { ShellCommandResult } from "./dispatch.js";
import type { MobileSession } from "./session.js";

export interface FocusNode { stable_id: string; class_name: string; resource_id: string; text: string; content_desc: string; bounds: IndexedElement["bounds"]; password?: boolean }

export interface TypeMismatch { actual: string; moved: boolean; untargeted?: boolean; gone?: boolean; field?: IndexedElement; uncleared?: boolean }

export interface ScreenTapOrigin {
  x: number;
  y: number;
  before: ScreenView["reads"];
}

export interface ScreenBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const RIGHT_ACTION_LABEL = /^(?:search|cancel|clear|done|go|send|submit|close|dismiss)$/i;
const TRAILING_BAR_CARET = /\s*[|lI¦│]$/u;
const TRAILING_CHAR_CARET = /\s*[^\s]$/u;
const LEADING_NUMERIC_SIGN = /^-(?=\s*(?:\p{Sc}\s*)?\d)/u;
const TYPOGRAPHIC_PUNCTUATION = /[\u2018\u2019\u201B\u2032\u201C\u201D\u201F\u2033\u2010\u2011\u2013\u2014\u2212\u00A0\u202F\u2009]/g;

const TYPOGRAPHIC_PUNCTUATION_MAP: Record<string, string> = {
  "\u2018": "'",
  "\u2019": "'",
  "\u201B": "'",
  "\u2032": "'",
  "\u201C": '"',
  "\u201D": '"',
  "\u201F": '"',
  "\u2033": '"',
  "\u2010": "-",
  "\u2011": "-",
  "\u2013": "-",
  "\u2014": "-",
  "\u2212": "-",
  "\u00A0": " ",
  "\u202F": " ",
  "\u2009": " ",
};

export function foldTypographicPunctuation(text: string): string {
  return text.replace(TYPOGRAPHIC_PUNCTUATION, (ch) => TYPOGRAPHIC_PUNCTUATION_MAP[ch] ?? ch);
}

type CaretStripMode = "bar" | "char";

interface CaretStripMatch {
  mode: CaretStripMode;
  rawShown: string;
  cleanShown: string;
}

interface ScreenTypedProjection {
  at: number;
  lastReadText: string;
  lastReadFrame: readonly [number, number, number, number];
  stripped: CaretStripMatch;
}

const rawScreenViews = new WeakMap<ScreenView, ScreenView>();
const frameTypedProjections = new WeakMap<readonly [number, number, number, number], ScreenTypedProjection>();

export function rawScreenViewOf(view: ScreenView): ScreenView | undefined {
  return rawScreenViews.get(view);
}

type IosTypedMatch =
  | { matched: false }
  | { matched: true; stripped?: CaretStripMatch };

export interface ScreenTypedVerifyOptions {
  view: ScreenView;
  typed: string;
  appended: boolean;
  frame?: ScreenBox;
  lastTap?: ScreenTapOrigin;
  fallbackSize: { width: number; height: number };
  lineTolerancePt: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function framesOverlap(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): boolean {
  const [ax, ay, aw, ah] = a;
  const [bx, by, bw, bh] = b;
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

function matchIosTyped(
  reads: ReadonlyArray<{ text: string; frame: readonly [number, number, number, number] }>,
  typed: string,
  appended: boolean,
  [lo, hi]: readonly [number, number],
): IosTypedMatch {
  const first = reads[0];
  const last = reads[reads.length - 1];
  if (!first || !last) return { matched: false };
  const bare = (t: string): string => {
    const folded = foldTypographicPunctuation(t).trim().toLowerCase();
    return LEADING_NUMERIC_SIGN.test(folded)
      ? `-${folded.slice(1).replace(/[\s\-().,:/_]/g, "")}`
      : folded.replace(/[\s\-().,:/_]/g, "");
  };
  const want = bare(typed);
  const left = first.frame[0], right = last.frame[0] + last.frame[2];
  const matchesClipped = (candidate: string): boolean => {
    const [, cutHead, drawn = "", cutTail] = /^(…|\.\.\.)?(.*?)(…|\.\.\.)?$/su.exec(candidate)!;
    const part = bare(drawn);
    const at = want.indexOf(part);
    if (!part || at < 0) return false;
    const perChar = (right - left) / Math.max(1, drawn.length);
    const before = at, after = want.length - at - part.length;
    const rightMargin = Math.max(24, 2.5 * perChar);
    const leftMargin = Math.max(12, 1.5 * perChar);
    const fillsBox = right >= hi - rightMargin
      || (left - lo <= leftMargin && right + before * perChar >= hi - rightMargin);
    const leftOk = before === 0 || !!cutHead || (left - before * perChar < lo && fillsBox);
    const rightOk = after === 0 || !!cutTail || right + after * perChar > hi;
    return leftOk && rightOk;
  };
  const shown = reads.map((r) => r.text).join(" ");
  if (typedDisplayMatches(shown, typed, appended) || matchesClipped(shown)) {
    return { matched: true };
  }

  const barStripped = shown.replace(TRAILING_BAR_CARET, "");
  if (
    barStripped !== shown
    && barStripped.length > 0
    && (typedDisplayMatches(barStripped, typed, appended) || matchesClipped(barStripped))
  ) {
    return { matched: true, stripped: { mode: "bar", rawShown: shown, cleanShown: barStripped } };
  }

  if (want.length >= 4) {
    const charStripped = shown.replace(TRAILING_CHAR_CARET, "");
    if (
      charStripped !== shown
      && charStripped.length > 0
      && (typedDisplayMatches(charStripped, typed, appended) || matchesClipped(charStripped))
    ) {
      return { matched: true, stripped: { mode: "char", rawShown: shown, cleanShown: charStripped } };
    }
  }

  return { matched: false };
}

export function iosShowsTyped(
  reads: ReadonlyArray<{ text: string; frame: readonly [number, number, number, number] }>,
  typed: string,
  appended: boolean,
  edges: readonly [number, number],
): boolean {
  return matchIosTyped(reads, typed, appended, edges).matched;
}

function sameFrame(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

function barTitleElementIndex(view: ScreenView): number {
  if (!view.title || !(view.size.width > 0 && view.size.height > 0)) return -1;
  const barScale = Math.max(1, view.size.width / 411);
  const hasStatusBar = typeof view.statusBarEnd === "number" && Number.isFinite(view.statusBarEnd);
  const barTop = hasStatusBar ? view.statusBarEnd! * view.size.height : 0;
  const barBottom = (hasStatusBar ? barTop : 50 * barScale) + 60 * barScale;
  const centerX = view.size.width / 2;
  const maxDx = view.size.width * 0.12;
  const idx = view.els.findIndex((el) => {
    if (el.type !== "text") return false;
    const [x, y, w, h] = el.frame;
    if (!(w > 0 && h > 0)) return false;
    return y >= barTop - 1
      && y + h <= barBottom + 1
      && Math.abs(x + w / 2 - centerX) < maxDx + 1;
  });
  return idx >= 0 && view.els[idx]!.label === view.title ? idx : -1;
}

function stripTrailingCaretFromView(
  view: ScreenView,
  matchedLine: readonly ScreenView["reads"][number][],
  stripped: CaretStripMatch,
): ScreenView {
  const lastRead = matchedLine[matchedLine.length - 1];
  if (!lastRead) return view;
  const stripPattern = stripped.mode === "bar" ? TRAILING_BAR_CARET : TRAILING_CHAR_CARET;
  const cleanLastRead = lastRead.text.replace(stripPattern, "").trim();
  const projection: ScreenTypedProjection = {
    at: view.at,
    lastReadText: lastRead.text,
    lastReadFrame: [lastRead.frame[0], lastRead.frame[1], lastRead.frame[2], lastRead.frame[3]],
    stripped,
  };

  const reads: ScreenView["reads"] = [];
  for (const r of view.reads) {
    if (r !== lastRead) {
      reads.push(r);
    } else if (cleanLastRead.length > 0) {
      reads.push({ ...r, text: cleanLastRead });
    }
  }

  const labelChanges = new Map<number, { oldLabel: string; newLabel: string }>();
  const els = view.els.map((el, i) => {
    if (!framesOverlap(el.frame, lastRead.frame)) return el;

    let nextLines: string[] | undefined;
    let linesChanged = false;
    if (el.lines) {
      const updated: string[] = [];
      for (const entry of el.lines) {
        if (entry === stripped.rawShown) {
          updated.push(stripped.cleanShown);
          linesChanged = true;
        } else if (entry === lastRead.text) {
          if (cleanLastRead.length > 0) updated.push(cleanLastRead);
          linesChanged = true;
        } else {
          updated.push(entry);
        }
      }
      if (linesChanged) nextLines = updated;
    }

    let nextLabel = el.label;
    if (el.label === stripped.rawShown) {
      nextLabel = stripped.cleanShown;
    } else if (el.label === lastRead.text) {
      nextLabel = cleanLastRead;
    } else if (linesChanged && el.lines && nextLines) {
      if (el.label === el.lines.join(" ")) {
        nextLabel = nextLines.join(" ");
      } else if (el.label.endsWith(stripped.rawShown)) {
        nextLabel = `${el.label.slice(0, -stripped.rawShown.length)}${stripped.cleanShown}`;
      } else if (el.label.endsWith(lastRead.text)) {
        const prefix = el.label.slice(0, -lastRead.text.length);
        nextLabel = cleanLastRead.length > 0 ? `${prefix}${cleanLastRead}` : prefix.trimEnd();
      }
    }

    if (nextLabel === el.label && !linesChanged) return el;
    if (nextLabel !== el.label) {
      labelChanges.set(i, { oldLabel: el.label, newLabel: nextLabel });
    }
    const nextFrame: [number, number, number, number] = [el.frame[0], el.frame[1], el.frame[2], el.frame[3]];
    frameTypedProjections.set(nextFrame, projection);
    return {
      ...el,
      frame: nextFrame,
      label: nextLabel,
      ...(nextLines !== undefined ? { lines: nextLines } : {}),
    };
  });

  let nextTitle = view.title;
  const titleIdx = barTitleElementIndex(view);
  const titleChange = titleIdx >= 0 ? labelChanges.get(titleIdx) : undefined;
  if (titleChange && view.title === titleChange.oldLabel) {
    nextTitle = titleChange.newLabel;
  }

  let nextText = view.text;
  if (labelChanges.size > 0 || nextTitle !== view.title) {
    try {
      const parsed: unknown = JSON.parse(view.text);
      if (isRecord(parsed) && Array.isArray(parsed.elements)) {
        const nextParsed: Record<string, unknown> = { ...parsed };
        const nextElements = [...parsed.elements];
        let textChanged = false;
        for (const [i, { oldLabel, newLabel }] of labelChanges) {
          if (i >= nextElements.length) continue;
          const entry = nextElements[i];
          if (isRecord(entry) && entry.text === oldLabel) {
            if (newLabel.length > 0) {
              nextElements[i] = { ...entry, text: newLabel };
            } else {
              const { text: _removed, ...rest } = entry;
              nextElements[i] = rest;
            }
            textChanged = true;
          }
        }
        if (nextTitle !== view.title && nextParsed.title === view.title) {
          if (nextTitle.length > 0) {
            nextParsed.title = nextTitle;
          } else {
            delete nextParsed.title;
          }
          textChanged = true;
        }
        if (textChanged) {
          nextParsed.elements = nextElements;
          nextText = JSON.stringify(nextParsed);
        }
      }
    } catch {}
  }

  const normalized: ScreenView = { ...view, reads, els, title: nextTitle, text: nextText };
  rawScreenViews.set(normalized, rawScreenViews.get(view) ?? view);
  return normalized;
}

export function reapplyScreenTypedProjection(
  view: ScreenView,
  adoptedEls: readonly { frame: readonly [number, number, number, number] }[],
  adoptedAt: unknown,
): ScreenView {
  if (typeof adoptedAt !== "number" || view.at !== adoptedAt) return view;
  let projection: ScreenTypedProjection | undefined;
  for (const el of adoptedEls) {
    const found = frameTypedProjections.get(el.frame);
    if (found && found.at === view.at) {
      projection = found;
      break;
    }
  }
  if (!projection) return view;
  const matchingRead = view.reads.find(
    (r) => r.text === projection.lastReadText && sameFrame(r.frame, projection.lastReadFrame),
  );
  if (!matchingRead) return view;
  return stripTrailingCaretFromView(view, [matchingRead], projection.stripped);
}

function tappedFieldBox(
  els: readonly ScreenView["els"][number][],
  tap: { x: number; y: number },
  size: { width: number; height: number },
  maxContainerH: number,
  minBandTextH: number,
): ScreenBox | undefined {
  const screenArea = size.width > 0 && size.height > 0 ? size.width * size.height : Infinity;
  let best: { target: ScreenBox; area: number; priority: number } | undefined;
  for (const el of els) {
    const container = el.type === "row" || el.type === "button";
    const bandText = el.type === "text" && el.frame[3] >= minBandTextH;
    if (!container && !bandText) continue;
    const [x, y, width, height] = el.frame;
    if (!(width > 0 && height > 0) || height > maxContainerH) continue;
    const elArea = width * height;
    if (elArea > 0.25 * screenArea) continue;
    if (tap.x < x || tap.x > x + width || tap.y < y || tap.y > y + height) continue;
    const priority = container ? 0 : 1;
    if (!best || priority < best.priority || (priority === best.priority && elArea < best.area)) {
      best = { target: { x, y, width, height }, area: elArea, priority };
    }
  }
  return best?.target;
}

export function verifyScreenTypedView(
  opts: ScreenTypedVerifyOptions,
): { mismatch: TypeMismatch | null; view: ScreenView } {
  const { view, typed, appended, frame, lastTap, fallbackSize, lineTolerancePt } = opts;
  const tap = frame ? undefined : lastTap;
  const screenSize = view.size.width > 0 && view.size.height > 0 ? view.size : fallbackSize;
  const scale = screenSize.width > 0 ? Math.max(1, screenSize.width / 393) : 1;
  const maxContainerH = 120 * scale;
  const minBandTextH = 28 * scale;
  const shortActionMaxW = 100 * scale;
  const lineTol = lineTolerancePt * scale;
  const box = frame ?? (tap ? tappedFieldBox(view.els, tap, screenSize, maxContainerH, minBandTextH) : undefined);
  const y = box ? box.y + box.height / 2 : tap?.y;
  if (y === undefined) return { mismatch: null, view };
  const screenArea = screenSize.width > 0 && screenSize.height > 0 ? screenSize.width * screenSize.height : Infinity;
  const preTapPad = 8 * scale;
  const preTapActionAt = (ex: number, ey: number, ew: number, eh: number, elText: string): boolean => {
    if (!tap) return false;
    const lower = elText.toLowerCase();
    return tap.before.some((r) => {
      if (r.junk || r.text.trim().toLowerCase() !== lower) return false;
      const rcx = r.frame[0] + r.frame[2] / 2;
      const rcy = r.frame[1] + r.frame[3] / 2;
      return rcx >= ex - preTapPad && rcx <= ex + ew + preTapPad
        && rcy >= ey - preTapPad && rcy <= ey + eh + preTapPad;
    });
  };
  const rightSideEls = !box && tap
    ? view.els.filter((el) => {
        const [ex, ey, ew, eh] = el.frame;
        if (!(ew > 0 && eh > 0) || eh > maxContainerH || ew * eh > 0.25 * screenArea) return false;
        const containsTap = tap.x >= ex && tap.x <= ex + ew && tap.y >= ey && tap.y <= ey + eh;
        if (containsTap || ex < tap.x) return false;
        const nonTextControl = el.type === "button" || el.type === "icon" || el.type === "back";
        const elText = (el.label || el.desc).trim();
        const shortActionLabel = ew <= shortActionMaxW && RIGHT_ACTION_LABEL.test(elText);
        if (el.type === "text" && shortActionLabel && typedDisplayMatches(elText, typed, appended) && !preTapActionAt(ex, ey, ew, eh, elText)) {
          return false;
        }
        return nonTextControl || shortActionLabel;
      })
    : [];
  const inRightSideEl = (r: ScreenView["reads"][number]) => {
    if (rightSideEls.length === 0) return false;
    const rcx = r.frame[0] + r.frame[2] / 2;
    const rcy = r.frame[1] + r.frame[3] / 2;
    return rightSideEls.some((el) => {
      const [ex, ey, ew, eh] = el.frame;
      return rcx >= ex && rcx <= ex + ew && rcy >= ey && rcy <= ey + eh;
    });
  };
  const yTol = box ? Math.max(lineTol, box.height / 2) : lineTol;
  const onLine = (r: ScreenView["reads"][number]) => !r.junk && Math.abs(r.frame[1] + r.frame[3] / 2 - y) <= yTol
    && (box ? (r.frame[0] + r.frame[2] / 2 >= box.x && r.frame[0] + r.frame[2] / 2 <= box.x + box.width) : !inRightSideEl(r));
  const label = new Set(tap ? tap.before.filter((r) => onLine(r) && r.frame[0] + r.frame[2] <= tap.x).map((r) => r.text) : []);
  const rawLine = view.reads.filter(onLine).sort((a, b) => a.frame[0] - b.frame[0]);
  const stripped = rawLine.filter((r) => !label.has(r.text));
  const line = stripped.length > 0 ? stripped : (box ? rawLine : []);
  if (line.length === 0) {
    return { mismatch: typed.trim() === "" ? null : { actual: "", moved: false, untargeted: !frame }, view };
  }
  if (line.some((r) => /^[•*●·.\s]+$/u.test(r.text))) return { mismatch: null, view };
  const edges = box ? [box.x, box.x + box.width] as const : [0, screenSize.width] as const;
  let matchedLine = line;
  let match = matchIosTyped(line, typed, appended, edges);
  if (!match.matched && !box && tap && line.length > 1) {
    for (let k = line.length - 1; k >= 1; k--) {
      const next = line[k]!;
      if (next.frame[0] < tap.x) break;
      const prefix = line.slice(0, k);
      const prefixMatch = matchIosTyped(prefix, typed, appended, [0, next.frame[0]]);
      if (prefixMatch.matched) {
        match = prefixMatch;
        matchedLine = prefix;
        break;
      }
    }
  }
  if (!match.matched) {
    return {
      mismatch: { actual: line.map((r) => r.text).join(" "), moved: false, untargeted: !frame },
      view,
    };
  }
  if (!match.stripped) return { mismatch: null, view };
  return {
    mismatch: null,
    view: stripTrailingCaretFromView(view, matchedLine, match.stripped),
  };
}

export function screenTypedMismatchFromView(opts: ScreenTypedVerifyOptions): TypeMismatch | null {
  return verifyScreenTypedView(opts).mismatch;
}

const PLAIN_NUMERIC_INPUT = /^\d+(?:[.,]\d+)*$/u;
const EDGE_ZERO_WIDTH_OR_SPACE = /^[\s\u200B-\u200D\u2060\uFEFF]+|[\s\u200B-\u200D\u2060\uFEFF]+$/gu;
const LEADING_HINT_SEPARATOR = /^[\s,:;\-|/·•]+/u;
const TRAILING_HINT_SEPARATOR = /[\s,:;\-|/·•]+$/u;

export function normalizeFieldText(text: string): string {
  return text.replace(EDGE_ZERO_WIDTH_OR_SPACE, "");
}

export type ClearedFieldStatus = "empty" | "placeholder" | "not_empty";
export type ClearedPlaceholderEdge = "prefix" | "suffix" | "either";

export interface ClassifyClearedFieldOptions {
  afterField: IndexedElement;
  first: TypeMismatch;
  typed: string;
  preTypeField?: IndexedElement;
}

function normalizeFoldedFieldText(text: string): string {
  return normalizeFieldText(foldTypographicPunctuation(text));
}

function isSecretField(e: IndexedElement): boolean {
  const norm = normalizeFieldText(e.field_text ?? e.text);
  return e.password === true
    || /password|secure/i.test(`${e.class_name} ${e.resource_id}`)
    || (norm.length > 0 && /^[•*●·\u2022\u25CF\s]+$/.test(norm))
    || (e.text.length > 0 && /^[•*●·\u2022\u25CF]+$/.test(e.text));
}

function isHintOnly(display: string, hint: string | undefined): boolean {
  const h = hint === undefined ? "" : normalizeFoldedFieldText(hint);
  return h.length > 0 && normalizeFoldedFieldText(display) === h;
}

function withoutHint(display: string, hint: string | undefined): string | undefined {
  const h = hint === undefined ? "" : normalizeFieldText(hint);
  if (!h) return undefined;
  const rawDisplay = display.trim();
  if (rawDisplay === h) return "";
  if (rawDisplay.startsWith(h)) {
    const rest = rawDisplay.slice(h.length);
    if (LEADING_HINT_SEPARATOR.test(rest)) {
      return rest.replace(LEADING_HINT_SEPARATOR, "").trim();
    }
  }
  if (rawDisplay.endsWith(h)) {
    const rest = rawDisplay.slice(0, -h.length);
    if (TRAILING_HINT_SEPARATOR.test(rest)) {
      return rest.replace(TRAILING_HINT_SEPARATOR, "").trim();
    }
  }
  return undefined;
}

function matchesStrippedTypedPrefix(beforeNorm: string, typedNorm: string, afterNorm: string): boolean {
  return typedNorm.length > 0
    && beforeNorm.endsWith(typedNorm)
    && normalizeFieldText(beforeNorm.slice(0, -typedNorm.length)) === afterNorm;
}

function matchesStrippedTypedSuffix(beforeNorm: string, typedNorm: string, afterNorm: string): boolean {
  return typedNorm.length > 0
    && beforeNorm.startsWith(typedNorm)
    && normalizeFieldText(beforeNorm.slice(typedNorm.length)) === afterNorm;
}

function inferClearedPlaceholderEdge(
  beforeRaw: string,
  placeholderRaw: string,
  typed: string,
  preTypeRaw?: string,
): ClearedPlaceholderEdge {
  const beforeNorm = normalizeFoldedFieldText(beforeRaw);
  const phNorm = normalizeFoldedFieldText(placeholderRaw);
  if (phNorm.length === 0) return "either";

  const typedNorm = normalizeFoldedFieldText(typed);
  const prefixTyped = matchesStrippedTypedPrefix(beforeNorm, typedNorm, phNorm);
  const suffixTyped = matchesStrippedTypedSuffix(beforeNorm, typedNorm, phNorm);
  if (prefixTyped !== suffixTyped) return prefixTyped ? "prefix" : "suffix";

  if (prefixTyped && suffixTyped && preTypeRaw !== undefined) {
    const preNorm = normalizeFoldedFieldText(preTypeRaw);
    if (preNorm !== phNorm) {
      const preStarts = preNorm.startsWith(phNorm);
      const preEnds = preNorm.endsWith(phNorm);
      if (preStarts !== preEnds) return preStarts ? "prefix" : "suffix";
    }
  }

  const starts = beforeNorm.startsWith(phNorm);
  const ends = beforeNorm.endsWith(phNorm);
  if (starts !== ends) return starts ? "prefix" : "suffix";
  return "either";
}

export function matchesWithClearedPlaceholder(
  afterText: string,
  placeholder: string,
  typed: string,
  edge: ClearedPlaceholderEdge,
): boolean {
  const afterNorm = normalizeFoldedFieldText(afterText);
  const placeholderNorm = normalizeFoldedFieldText(placeholder);
  const typedNorm = normalizeFoldedFieldText(typed);
  if (placeholderNorm.length === 0 || typedNorm.length === 0 || afterNorm.length <= placeholderNorm.length) {
    return false;
  }

  if ((edge === "prefix" || edge === "either") && afterNorm.startsWith(placeholderNorm)) {
    const gluedRest = normalizeFieldText(afterNorm.slice(placeholderNorm.length));
    if (gluedRest.length > 0 && typedDisplayMatches(gluedRest, typed, false)) return true;
    if (LEADING_HINT_SEPARATOR.test(gluedRest)) {
      const sepRest = normalizeFieldText(gluedRest.replace(LEADING_HINT_SEPARATOR, ""));
      if (sepRest.length > 0 && typedDisplayMatches(sepRest, typed, false)) return true;
    }
  }

  if ((edge === "suffix" || edge === "either") && afterNorm.endsWith(placeholderNorm)) {
    const gluedRest = normalizeFieldText(afterNorm.slice(0, -placeholderNorm.length));
    if (gluedRest.length > 0 && typedDisplayMatches(gluedRest, typed, false)) return true;
    if (TRAILING_HINT_SEPARATOR.test(gluedRest)) {
      const sepRest = normalizeFieldText(gluedRest.replace(TRAILING_HINT_SEPARATOR, ""));
      if (sepRest.length > 0 && typedDisplayMatches(sepRest, typed, false)) return true;
    }
  }

  return false;
}

export function classifyClearedField(opts: ClassifyClearedFieldOptions): ClearedFieldStatus {
  const { afterField, first, typed, preTypeField } = opts;
  const afterRaw = afterField.field_text ?? afterField.text;
  const afterNorm = normalizeFoldedFieldText(afterRaw);
  if (afterNorm === "") return "empty";

  const secret = isSecretField(afterField)
    || (first.field !== undefined && isSecretField(first.field))
    || (preTypeField !== undefined && isSecretField(preTypeField));
  if (secret) return "not_empty";

  if (
    isHintOnly(afterRaw, afterField.hint)
    || isHintOnly(afterRaw, preTypeField?.hint)
    || isHintOnly(afterRaw, first.field?.hint)
  ) {
    return "placeholder";
  }

  const beforeNorm = normalizeFoldedFieldText(first.field?.field_text ?? first.actual);
  if (afterNorm === beforeNorm) return "not_empty";

  const preNorm = preTypeField ? normalizeFoldedFieldText(preTypeField.field_text ?? preTypeField.text) : "";
  if (preNorm.length === 0) return "not_empty";

  const typedNorm = normalizeFoldedFieldText(typed);
  const strippedPrefix = matchesStrippedTypedPrefix(beforeNorm, typedNorm, afterNorm);
  const strippedSuffix = matchesStrippedTypedSuffix(beforeNorm, typedNorm, afterNorm);

  if (afterNorm === preNorm) {
    if (
      strippedPrefix
      || strippedSuffix
      || beforeNorm.startsWith(afterNorm)
      || beforeNorm.endsWith(afterNorm)
    ) {
      return "placeholder";
    }
    return "not_empty";
  }

  if (
    afterNorm.length < preNorm.length
    && afterNorm.length >= 2
    && /\p{L}/u.test(afterNorm)
    && (
      (strippedPrefix && preNorm.startsWith(afterNorm))
      || (strippedSuffix && preNorm.endsWith(afterNorm))
    )
  ) {
    return "placeholder";
  }

  return "not_empty";
}

function stripNumericAffix(display: string): string {
  if (/^\p{Sc}\s*(?=\d)/u.test(display)) return display.replace(/^\p{Sc}\s*/u, "");
  if (/(?<=\d)\s*\p{Sc}$/u.test(display)) return display.replace(/\s*\p{Sc}$/u, "");
  if (/(?<=\d)\s*%$/.test(display)) return display.replace(/\s*%$/, "");
  return display;
}

export function typedDisplayMatches(
  display: string,
  typed: string,
  appended: boolean,
  hint?: string,
): boolean {
  const foldedDisplay = foldTypographicPunctuation(display);
  const foldedHint = hint === undefined ? undefined : foldTypographicPunctuation(hint);
  const t = foldTypographicPunctuation(typed).trim();
  const isPlainNumeric = PLAIN_NUMERIC_INPUT.test(t);
  const shows = (raw: string): boolean => {
    const trimmed = raw.trim();
    const candidate = isPlainNumeric ? stripNumericAffix(trimmed) : trimmed;
    const separators = candidate !== trimmed ? /[\s,]/g : /[\s\-().,:/_]/g;
    const stripSeps = (s: string) => s.replace(separators, (c) => (t.includes(c) ? c : ""));
    const d = LEADING_NUMERIC_SIGN.test(candidate)
      ? `-${stripSeps(candidate.slice(1))}`
      : stripSeps(candidate);
    return appended ? d.endsWith(t) || candidate.endsWith(t) : d === t;
  };
  const own = withoutHint(foldedDisplay, foldedHint);
  return shows(foldedDisplay) || (own !== undefined && own !== "" && shows(own));
}

export function createTyping(mobile: MobileSession) {
  const {
    egress, dispatchTypedVerb, matchTypedField, maybeCapture, config, console, pi, screenshotsBlocked,
    provenance,
  } = mobile;

  /** The target envelope. The display index is diagnostic; the device resolves the captured node fingerprint before it commits text. */
  function textTargetParams(element: IndexedElement): Record<string, unknown> {
    return {
      index: element.index,
      target: {
        bounds: { ...element.bounds },
        resource_id: element.resource_id,
        class_name: element.class_name,
      },
    };
  }

  function elementDisplayLabel(element: IndexedElement): string {
    if (element.text) return element.text;
    const tree = mobile.lastCaptureSnapshot?.elements;
    return (tree && describeElements(tree).find((e) => e.index === element.index)?.texts[0]) || "";
  }

  function appMapTargetLabel(args: unknown): string {
    try {
      const asObject = (value: unknown): Record<string, unknown> | null =>
        value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
      const a = asObject(args) ?? {};
      const sel = asObject(a.selector);
      const tgt = asObject(a.target);
      const container = sel ?? tgt;
      const refSource = typeof a.ref === "string"
        ? a
        : typeof sel?.ref === "string"
          ? sel
          : typeof tgt?.ref === "string"
            ? tgt
            : null;
      const rawRef = refSource && typeof refSource.ref === "string"
        ? refSource.ref
        : typeof a.selector === "string"
          ? a.selector
          : undefined;
      const rawSeq = refSource
        ? (typeof refSource.refSeq === "number" ? refSource.refSeq : typeof refSource.seq === "number" ? refSource.seq : undefined)
        : (typeof a.seq === "number" ? a.seq : undefined);
      const elements = mobile.lastInteractiveElements;
      if (rawRef !== undefined && rawRef.trim()) {
        const parsed = parseSnapshotRef(rawRef, rawSeq);
        if (!parsed.ok) return "";
        if (mobile.interactEngine) {
          const resolved = mobile.interactEngine.resolveSnapshotRef(parsed.ref, parsed.expectedSeq ?? undefined);
          if (resolved) return resolved.semanticLabel ? egress.project(resolved.semanticLabel) : "";
          if (mobile.interactEngine.snapshotSeq > 0) return "";
        }
        if (parsed.expectedSeq === null) {
          const byRef = elements.find((e) => e.ref === parsed.ref);
          if (byRef) return appMapElementLabel(byRef);
        }
        return "";
      }
      if (container) {
        if (typeof container.text === "string" && container.text.trim()) return egress.project(container.text);
        if (typeof container.desc === "string" && container.desc.trim()) return egress.project(container.desc);
        if (typeof container.describe === "string" && container.describe.trim()) return egress.project(container.describe);
      }
      const x = container && typeof container.x === "number" ? container.x : a.x;
      const y = container && typeof container.y === "number" ? container.y : a.y;
      let hit: IndexedElement | undefined;
      if (typeof a.index === "number") {
        hit = elements.find((e) => e.index === a.index);
      } else if (typeof x === "number" && typeof y === "number") {
        hit = elements.filter((e) => x >= e.bounds.left && x <= e.bounds.right && y >= e.bounds.top && y <= e.bounds.bottom)
          .sort((p, q) => (p.bounds.right - p.bounds.left) * (p.bounds.bottom - p.bounds.top) - (q.bounds.right - q.bounds.left) * (q.bounds.bottom - q.bounds.top))[0];
      }
      return hit ? appMapElementLabel(hit) : "";
    } catch {
      return "";
    }
  }

  function appMapElementLabel(hit: IndexedElement): string {
    try {
      return egress.project(hit.text || elementDisplayLabel(hit) || hit.content_desc || "");
    } catch {
      return "";
    }
  }

  function elementTapPoint(element: IndexedElement): { point: [number, number] } | { covered: string } {
    const label = (e: IndexedElement) => (e.text ? JSON.stringify(e.text) : "another element");
    const higher = mobile.lastInteractiveElements.filter((e) => e.index > element.index).map((e) => ({ b: e.bounds, by: label(e) }));
    const hit = visibleTapPoint(element.bounds, mobile.lastCaptureNodes, element.stable_id, mobile.lastCaptureSize, higher);
    if (!("covered" in hit)) return { point: hit.point };
    const by = mobile.lastInteractiveElements.find((e) => hit.byId !== undefined && e.stable_id === hit.byId);
    return { covered: by ? label(by) : hit.by };
  }

  function coveredMessage(verb: string, element: IndexedElement, by: string): string {
    const label = element.text ? `"${element.text}"` : "the target element";
    return `${verb}: ${label} is covered by ${by}, so no part of it can be tapped (nothing was tapped). ` +
      "Scroll it into view or dismiss what covers it, then call phone_snapshot.";
  }

  function indexedElementOrError(index: number): { element: IndexedElement } | { error: string; maxIndex: number } {
    const maxIndex = mobile.lastInteractiveElements.length > 0
      ? Math.max(...mobile.lastInteractiveElements.map((e) => e.index))
      : 0;
    if (!Number.isInteger(index) || index < 1) {
      return { error: `Invalid element index: expected positive integer, got ${index}`, maxIndex };
    }
    const element = mobile.lastInteractiveElements.find((e) => e.index === index);
    if (!element) {
      return {
        error: maxIndex > 0
          ? `Invalid element index ${index}. Call phone_snapshot and target the element by its snapshot ref.`
          : "No interactive elements cached. Call phone_snapshot first and target the element by its snapshot ref.",
        maxIndex,
      };
    }
    return { element };
  }

  async function tapIndexedElementForText(
    element: IndexedElement,
    signal?: AbortSignal,
    sendGateSkip?: SendGateSkip,
  ): Promise<{ ok: true } | { ok: false; error: string; status?: number; exit_code?: number }> {
    const hit = elementTapPoint(element);
    if ("covered" in hit) return { ok: false, error: coveredMessage("type", element, hit.covered) };
    const [x, y] = hit.point;
    const tap = await dispatchTypedVerb("tap", { x, y }, signal, { skipPostDelay: true, ...(sendGateSkip ? { sendGateSkip } : {}) });
    return tap.ok
      ? { ok: true }
      : { ok: false, error: tap.error_message, status: tap.status, exit_code: tap.exit_code };
  }

  function typedValueUnjudged(now: IndexedElement, typed: string): boolean {
    return now.password === true || /password|secure/i.test(`${now.class_name} ${now.resource_id}`) || /^[•*●·\u2022\u25CF\s]+$/.test(now.text) || typed.trim() === "";
  }

  function typedValueConfirmed(now: IndexedElement | undefined, typed: string, appended: boolean): boolean {
    return now !== undefined && !typedValueUnjudged(now, typed) && typedValueMatches(now, typed, appended);
  }

  function typedValueMatches(now: IndexedElement, typed: string, appended: boolean): boolean {
    if (typedValueUnjudged(now, typed)) return true;
    return typedDisplayMatches(now.text, typed, appended, now.hint);
  }

  /**
   * The field input moved to when the typed target is gone from the
   * capture (Chrome's New Tab "Search Google or type URL" box opens the real
   * url_bar and disappears): the one focused editable, else the one url_bar.
   */
  function fieldAfterTargetGone(
    els: readonly IndexedElement[], pre: IndexedElement, before?: readonly IndexedElement[],
  ): IndexedElement | undefined {
    if (EDITABLE.test(pre.class_name) && targetOnScreen(els, pre)) return undefined;
    if (!before) return inputField(els);
    const focused = els.filter((e) => e.focused === true && EDITABLE.test(e.class_name));
    const field = focused.length === 1 ? focused[0]! : undefined;
    if (!field || isSecretField(field)) return undefined;
    return before.some((b) => b.focused === true && sameField(b, field)) ? undefined : field;
  }

  function targetOnScreen(els: readonly IndexedElement[], pre: IndexedElement): boolean {
    return pre.resource_id
      ? els.some((e) => e.resource_id === pre.resource_id)
      : pre.content_desc
        ? els.some((e) => e.class_name === pre.class_name && e.content_desc === pre.content_desc)
        : true;
  }

  function centreInside(inner: IndexedElement["bounds"], outer: IndexedElement["bounds"]): boolean {
    const cx = (inner.left + inner.right) / 2;
    const cy = (inner.top + inner.bottom) / 2;
    return cx >= outer.left && cx <= outer.right && cy >= outer.top && cy <= outer.bottom;
  }

  function typedFieldNow(els: readonly IndexedElement[], target: IndexedElement): IndexedElement | undefined {
    const matched = matchTypedField(els, target);
    if (matched && isSecretField(matched) !== isSecretField(target)) return undefined;
    if (matched || !EDITABLE.test(target.class_name) || target.resource_id || target.content_desc) return matched;
    const same = els.find((e) => sameField(e, target));
    if (same) return same;
    const shifted = els.filter((e) => shiftedSameField(e, target));
    return shifted.length === 1 ? shifted[0] : undefined;
  }

  function shiftedSameField(e: IndexedElement, target: IndexedElement): boolean {
    return e.class_name === target.class_name && !e.resource_id && !e.content_desc && !isSecretField(e) &&
      (!target.hint || !e.hint || e.hint === target.hint) && sameBoxShape(e.bounds, target.bounds) &&
      centreInside(e.bounds, target.bounds) && centreInside(target.bounds, e.bounds);
  }

  function sameBoxShape(a: IndexedElement["bounds"], b: IndexedElement["bounds"]): boolean {
    const aw = a.right - a.left, ah = a.bottom - a.top, bw = b.right - b.left, bh = b.bottom - b.top;
    return aw > 0 && ah > 0 && bw > 0 && bh > 0 &&
      Math.abs(aw - bw) <= Math.max(aw, bw) * 0.5 && Math.abs(ah - bh) <= Math.max(ah, bh) * 0.5;
  }

  function sameField(a: IndexedElement, b: IndexedElement): boolean {
    if (a.class_name !== b.class_name) return false;
    if (isSecretField(a) !== isSecretField(b)) return false;
    if (a.resource_id || b.resource_id) return a.resource_id === b.resource_id;
    if (a.content_desc || b.content_desc) return a.content_desc === b.content_desc;
    return a.bounds.left === b.bounds.left && a.bounds.top === b.bounds.top &&
      a.bounds.right === b.bounds.right && a.bounds.bottom === b.bounds.bottom;
  }

  function inputField(els: readonly IndexedElement[]): IndexedElement | undefined {
    const focused = els.filter((e) => e.focused === true && EDITABLE.test(e.class_name));
    if (focused.length === 1) return focused[0];
    const urlBars = els.filter((e) => URL_BAR_ID.test(e.resource_id));
    return urlBars.length === 1 ? urlBars[0] : undefined;
  }
  const URL_BAR_ID = /(^|[:/])url_bar$/;

  function typedTextNowhere(els: readonly IndexedElement[], typed: string, appended: boolean): TypeMismatch | null {
    if (typed.includes("\n")) return null;
    const fields = els.filter((e) => EDITABLE.test(e.class_name) || URL_BAR_ID.test(e.resource_id));
    if (fields.some((e) => typedValueMatches(e, typed, appended))) return null;
    return { actual: fields.length === 1 ? fields[0]!.text : "", moved: true, gone: true };
  }

  async function typedFieldMismatch(
    target: IndexedElement | undefined,
    typed: string,
    signal: AbortSignal | undefined,
    appended = false,
    before?: readonly IndexedElement[],
    read?: { field?: IndexedElement; cap?: CaptureShown; seq?: number },
  ): Promise<TypeMismatch | null> {
    if (read) {
      read.field = undefined;
      read.cap = undefined;
      read.seq = undefined;
    }
    try {
      const cap = await maybeCapture(true, signal, undefined, true, false);
      if (cap === null || "error" in cap) return null;
      if (read) {
        read.cap = cap;
        read.seq = mobile.deviceMutationSeq;
      }
      if (!target) {
        const field = inputField(mobile.lastInteractiveElements);
        if (read) read.field = field;
        return field && !typedValueMatches(field, typed, appended) ? { actual: field.text, moved: false, untargeted: true, field } : null;
      }
      const same = typedFieldNow(mobile.lastInteractiveElements, target);
      const now = same ?? fieldAfterTargetGone(mobile.lastInteractiveElements, target, before);
      if (read) read.field = now;
      if (!now) return typedTextNowhere(mobile.lastInteractiveElements, typed, appended);
      return typedValueMatches(now, typed, appended) ? null : { actual: now.text, moved: !same, field: now };
    } catch {
      return null;
    }
  }

  type ClearForRetypeResult =
    | { kind: "empty" }
    | { kind: "unread" }
    | { kind: "placeholder"; placeholder: string; edge: ClearedPlaceholderEdge }
    | { kind: "aborted"; mismatch: TypeMismatch; error: string; clear: "failed" | "not_empty" };

  let stealthTypeUnsupported = false;

  async function retypeAndReadBack(
    first: TypeMismatch, text: string, signal: AbortSignal | undefined, options: { skipPostDelay?: boolean } = {},
    read?: { field?: IndexedElement; cap?: CaptureShown; seq?: number },
    preTypeField?: IndexedElement,
  ): Promise<TypeMismatch | null> {
    if (first.gone) return first;
    const target = first.field ? textTargetParams(first.field) : {};
    const cleared = await clearForRetype(first, text, target, signal, options, preTypeField);
    if (cleared.kind === "aborted") {
      logTypeRetry("android", first, cleared.mismatch, cleared.error, { clear: cleared.clear });
      return { ...cleared.mismatch, moved: first.moved, untargeted: first.untargeted };
    }
    const baseParams = { text, clear: cleared.kind !== "empty", ...target };
    const paced = !stealthTypeUnsupported && !config.stealth_input && text.length > 0 && text.length <= MAX_STEALTH_TEXT_CHARS;
    let usedPaced = paced;
    let r = await dispatchTypedVerb("type", paced ? { ...baseParams, stealth: true } : baseParams, signal, options);
    if (paced && !r.ok && r.status === 412) {
      stealthTypeUnsupported = true;
      usedPaced = false;
      r = await dispatchTypedVerb("type", baseParams, signal, options);
    }
    let after = r.ok ? await typedFieldMismatch(first.field, text, signal, false, undefined, read) : first;
    if (
      r.ok
      && after !== null
      && !after.gone
      && !after.moved
      && after.field !== undefined
      && !isSecretField(after.field)
      && cleared.kind === "placeholder"
      && cleared.placeholder.length > 0
      && matchesWithClearedPlaceholder(
        after.field.field_text ?? after.actual,
        cleared.placeholder,
        text,
        cleared.edge,
      )
    ) {
      after = null;
    }
    logTypeRetry("android", first, after, r.ok ? undefined : r.error_message, { clear: cleared.kind, ...(usedPaced ? { paced: true } : {}) });
    return after === null ? null : { ...after, moved: first.moved, untargeted: first.untargeted };
  }

  async function clearForRetype(
    first: TypeMismatch,
    typed: string,
    target: Record<string, unknown>,
    signal: AbortSignal | undefined,
    options: { skipPostDelay?: boolean },
    preTypeField?: IndexedElement,
  ): Promise<ClearForRetypeResult> {
    const c = await dispatchTypedVerb("clear", target, signal, { ...options, skipPostDelay: true });
    if (!c.ok) return { kind: "aborted", mismatch: first, error: c.error_message, clear: "failed" };
    let field: IndexedElement | undefined;
    try {
      const cap = await maybeCapture(true, signal, undefined, false, false);
      if (cap === null || "error" in cap) return { kind: "unread" };
      field = first.field ? typedFieldNow(mobile.lastInteractiveElements, first.field) : inputField(mobile.lastInteractiveElements);
    } catch {
      return { kind: "unread" };
    }
    if (!field) return { kind: "unread" };
    const status = classifyClearedField({ afterField: field, first, typed, preTypeField });
    switch (status) {
      case "empty":
        return { kind: "empty" };
      case "placeholder": {
        const placeholder = normalizeFieldText(field.field_text ?? field.text);
        const edge = inferClearedPlaceholderEdge(
          first.field?.field_text ?? first.actual,
          placeholder,
          typed,
          preTypeField ? (preTypeField.field_text ?? preTypeField.text) : undefined,
        );
        return { kind: "placeholder", placeholder, edge };
      }
      case "not_empty":
        return {
          kind: "aborted",
          mismatch: { ...first, actual: field.text, field, uncleared: true },
          error: "the field still reads text after clear",
          clear: "not_empty",
        };
      default: {
        const _exhaustive: never = status;
        return _exhaustive;
      }
    }
  }

  function inputFocusNodes(bundle: { nodes: readonly StructuredNode[]; has_raw_tree: boolean }): FocusNode[] | undefined {
    if (!bundle.has_raw_tree) return undefined;
    return bundle.nodes.filter((n) => n.flags?.focused === true).map((n) => ({
      stable_id: n.stable_id, class_name: n.class_name, resource_id: n.resource_id ?? "", text: n.text ?? "",
      content_desc: n.content_desc ?? "", bounds: { ...n.bounds },
      ...(n.flags?.password === true ? { password: true } : {}),
    }));
  }

  function logTypeRetry(platform: string, before: TypeMismatch, after: TypeMismatch | null, error?: string, extra: { clear?: string; paced?: boolean } = {}): void {
    console.info(`[type-retry] ${JSON.stringify({
      session_id: config.session_id, platform, before: egress.scrub(before.actual).slice(0, 200),
      after: after === null ? "match" : egress.scrub(after.actual).slice(0, 200), ok: after === null, ...(error ? { error } : {}), ...extra,
    })}`);
  }

  /**
   * A long type can time out though the text often lands, and a model told it failed retypes and doubles it. A
   * timeout (not the run's own abort) is read back: the field shows the whole text (confirmed, the step goes on),
   * shows something else (a partial value, never retyped blind), or cannot be read (the timeout stands, unconfirmed).
   */
  function isTypeTimeout(r: ShellCommandResult, signal?: AbortSignal): boolean {
    return !r.ok && signal?.aborted !== true && r.failure === "timed_out";
  }

  async function typeTimeoutReadBack(
    r: Extract<ShellCommandResult, { ok: false }>, target: IndexedElement | undefined, text: string, signal: AbortSignal | undefined,
    appended: boolean, before?: readonly IndexedElement[], beforeText?: string,
  ): Promise<{ landed: true } | { landed: false; error: string; mismatch?: TypeMismatch }> {
    const read: { field?: IndexedElement } = {};
    const mismatch = await typedFieldMismatch(target, text, signal, false, before, read);
    const field = read.field;
    let landed: boolean;
    let actual: string;
    if (!appended) {
      landed = mismatch === null && typedValueConfirmed(field, text, false);
      actual = mismatch?.actual ?? field?.text ?? "";
    } else {
      actual = field?.text ?? "";
      landed = field !== undefined && beforeText !== undefined && !typedValueUnjudged(field, text)
        && foldTypographicPunctuation(actual).trim() === foldTypographicPunctuation(beforeText + text).trim();
    }
    if (landed) return { landed: true };
    if (field !== undefined && !typedValueUnjudged(field, text) && (appended ? beforeText !== undefined : mismatch !== null)) {
      const unchanged = appended && actual === beforeText;
      return {
        landed: false, mismatch: mismatch ?? undefined,
        error: `type: the device timed out (${r.error_message}) and the field reads ${JSON.stringify(egress.scrub(actual).slice(0, 200))}, ` +
          (unchanged ? "unchanged: the text was not typed. " : "not the expected result: it was typed only in part. ") +
          "Do not retype the whole value blindly; read the field with phone_snapshot and type only what is missing.",
      };
    }
    return { landed: false, error: `type: the device timed out and the field could not be read back, so whether the text landed is unconfirmed: ${r.error_message}. Call phone_snapshot to read the field before retyping.` };
  }

  const recentInboxTexts: string[] = [];
  pi.on("tool_result", (event) => {
    if (event.toolName !== "get_mail" && event.toolName !== "get_sms") return undefined;
    const messages = (event.details as { messages?: unknown } | undefined)?.messages;
    if (!Array.isArray(messages)) return undefined;
    for (const m of messages.slice(0, RECENT_INBOX_MESSAGES).reverse()) {
      const { subject, body } = (m && typeof m === "object" ? m : {}) as { subject?: unknown; body?: unknown };
      const text = [subject, body].filter((s): s is string => typeof s === "string").join("\n");
      if (text) recentInboxTexts.push(text.slice(0, RECENT_INBOX_CHARS));
    }
    recentInboxTexts.splice(0, Math.max(0, recentInboxTexts.length - RECENT_INBOX_MESSAGES));
    return undefined;
  });

  function typedLiteralNote(typed: string, field?: IndexedElement): string {
    const note = [literalNearMissNote(typed, mobile.judgeTask), codeNearMissNote(typed, recentInboxTexts),
      typedProvenanceNote(typed, field), savedFileNameNote(typed, field)]
      .filter(Boolean).join(" ");
    return note ? ` ${note}` : "";
  }

  function savedFileNameNote(typed: string, target: IndexedElement | undefined): string {
    if (!(mobile.captureCommitSeq > mobile.captureSeqAtType) || screenshotsBlocked()) return "";
    const chosen = target ?? soleFocusedEditable();
    if (!hintFieldSafe(chosen, typed) || !chosen.resource_id) return "";
    const same = mobile.lastInteractiveElements.filter((e) => e.resource_id === chosen.resource_id && e.class_name === chosen.class_name);
    const field = same.length === 1 ? same[0] : undefined;
    if (!hintFieldSafe(field, typed)) return "";
    const name = field.field_text ?? "";
    const parent = parentStableId(field.stable_id);
    if (name.trim() === "" || egress.hasSecret(name) || parent === undefined) return "";
    const row = (e: IndexedElement) => {
      const mid = (e.bounds.top + e.bounds.bottom) / 2;
      return mid >= field.bounds.top && mid <= field.bounds.bottom;
    };
    const boxes = mobile.lastInteractiveElements.filter((e) => e !== field && EDITABLE.test(e.class_name)
      && parentStableId(e.stable_id) === parent && e.bounds.left >= field.bounds.right - 8 && row(e)
      && typeof e.field_text === "string" && FILE_EXTENSION_VALUE.test(e.field_text) && hintFieldSafe(e, e.field_text));
    const selected = selectedExtensionOptions(field);
    const ext = selected.certain && boxes.length + selected.extensions.length === 1
      ? boxes[0]?.field_text ?? selected.extensions[0] : undefined;
    const source = boxes.length ? "The box beside this field" : "The selected option";
    return ext ? `${source} holds the extension "${ext}", so the saved file name will end in "${ext}".` : "";
  }

  function selectedExtensionOptions(field: IndexedElement): { extensions: string[]; certain: boolean } {
    const subtree = (id: string | undefined): StructuredNode[] => {
      const i = mobile.lastCaptureNodes.findIndex((n) => n.stable_id === id);
      if (i < 0) return [];
      const root = mobile.lastCaptureNodes[i]!;
      let end = i + 1;
      while (end < mobile.lastCaptureNodes.length && mobile.lastCaptureNodes[end]!.depth > root.depth) end++;
      return mobile.lastCaptureNodes.slice(i, end);
    };
    let scope = subtree(parentStableId(field.stable_id));
    for (let hops = 0; hops < 2; hops++) {
      const root = scope[0];
      if (!root || !/^android\.widget\.(?:FrameLayout|LinearLayout)$/.test(root.class_name)
        || root.text || root.content_desc || root.flags.scrollable || root.flags.checkable
        || scope.filter((n) => n.depth === root.depth + 1).length !== 1) break;
      const outer = subtree(parentStableId(root.stable_id));
      if (!outer.length) break;
      scope = outer;
    }
    const controls = scope.filter((n) => !EDITABLE.test(n.class_name) && (n.flags.checkable || /\.Spinner$/.test(n.class_name)));
    const safe = (n: StructuredNode, value: string): boolean => {
      const e = buildIndexedElements([{ index: 0, stable_id: n.stable_id, bounds: n.bounds }], [n])[0];
      return n.flags.enabled === true && n.visibility_pct > 0 && hintFieldSafe(e, value);
    };
    const extension = (n: StructuredNode): string | undefined =>
      typeof n.text === "string" && FILE_EXTENSION_VALUE.test(n.text) && safe(n, n.text) ? n.text : undefined;
    const extensions: string[] = [];
    let certain = true, selectedCount = 0;
    for (const n of controls) {
      const spinner = /\.Spinner$/.test(n.class_name);
      const items = spinner ? subtree(n.stable_id).filter((v) => !!v.text) : [n];
      const selected = items.filter((v) => (spinner ? v.flags.selected : v.flags.checked) === true);
      if (items.some((v) => typeof (spinner ? v.flags.selected : v.flags.checked) !== "boolean")) certain = false;
      selectedCount += selected.length;
      for (const item of selected) {
        const value = extension(item);
        if (value && safe(n, value)) extensions.push(value);
      }
    }
    return {
      extensions,
      certain: certain && selectedCount <= 1 && (extensions.length === 0
        || !scope.some((n) => EDITABLE.test(n.class_name) && n.stable_id !== field.stable_id)),
    };
  }

  function parentStableId(stableId: string): string | undefined {
    const i = mobile.lastCaptureNodes.findIndex((n) => n.stable_id === stableId);
    if (i < 0) return undefined;
    const depth = mobile.lastCaptureNodes[i]!.depth;
    for (let k = i - 1; k >= 0; k--) if (mobile.lastCaptureNodes[k]!.depth < depth) return mobile.lastCaptureNodes[k]!.stable_id;
    return undefined;
  }

  function hintFieldSafe(field: IndexedElement | undefined, typed: string): field is IndexedElement {
    return field !== undefined && !typedValueUnjudged(field, typed) && !codeField(field) && !egress.hasSecret(typed);
  }

  function typedProvenanceNote(typed: string, target: IndexedElement | undefined): string {
    const field = target ?? soleFocusedEditable();
    if (!hintFieldSafe(field, typed)) return "";
    return provenance.note(typed, "this field");
  }

  function soleFocusedEditable(): IndexedElement | undefined {
    const focused = mobile.lastInteractiveElements.filter((e) => e.focused === true && EDITABLE.test(e.class_name));
    return focused.length === 1 ? focused[0] : undefined;
  }

  function secretNode(
    n: Pick<StructuredNode, "class_name" | "resource_id" | "text" | "content_desc"> & { flags?: { password?: boolean } },
  ): boolean {
    return n.flags?.password === true || /password|secure/i.test(`${n.class_name} ${n.resource_id ?? ""}`) || /^[•*●·\u2022\u25CF\s]+$/.test(n.text ?? "")
      || codeField({ resource_id: n.resource_id ?? "", content_desc: n.content_desc ?? undefined } as IndexedElement);
  }

  function codeField(field: IndexedElement): boolean {
    const source = `${field.resource_id} ${field.content_desc ?? ""}`;
    const words = source.replace(/([a-z\d])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").toLowerCase()
      .replace(/[^a-z\d]+/g, "_");
    if (CODE_WORD.test(words)) return true;
    return source.split(/[^A-Za-z\d]+/).some((t) => /[A-Z]/.test(t) && !/[a-z]/.test(t) && CODE_CAPS_TOKEN.test(t.toLowerCase()));
  }

  function typeMismatchMessage({ actual, moved, untargeted, gone, uncleared }: TypeMismatch): string {
    const value = JSON.stringify(egress.scrub(actual).slice(0, 200));
    if (uncleared) {
      return `type: the text did not land, and the field still reads ${value} after it was cleared for a retry, ` +
        "so it was not retyped (typing would add to that text). Do not proceed on that value: call phone_snapshot, " +
        "then clear the field and fill it again.";
    }
    if (gone) {
      return "type: the field you typed into is gone after typing and no text field on screen shows the text you passed " +
        `(the screen may have changed${actual ? `; the input field there reads ${value}` : ""}). ` +
        "Do not proceed on it (do not press Enter): call phone_snapshot, find the field again and fill it by its ref.";
    }
    if (untargeted) {
      return `type: the input field that has focus reads ${value} after typing, not the text you passed. ` +
        "Do not proceed on that value (do not press Enter): call phone_snapshot, then fill the field by its ref.";
    }
    return moved
      ? `type: the field you typed into is gone after typing, and the input field that now has focus reads ${value}, not the text you passed. ` +
        "Do not proceed on that value (do not press Enter): call phone_snapshot, then fill the field that is there now by its ref."
      : `type: the field reads ${value} after typing, not the text you passed. ` +
        "Do not proceed on that value: call phone_snapshot, then clear the field and fill it again.";
  }

  return {
    appMapTargetLabel, secretNode, inputFocusNodes, indexedElementOrError, tapIndexedElementForText,
    coveredMessage, textTargetParams, elementDisplayLabel, isTypeTimeout, typeTimeoutReadBack, typedFieldMismatch,
    retypeAndReadBack, typedValueConfirmed, typeMismatchMessage, typedLiteralNote, typedValueMatches,
    logTypeRetry,
  };
}
