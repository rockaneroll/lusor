// Device mode: the `phone_*` verbs, registered as codemode tools in one `phone` namespace, so a script drives either platform
// with calls like `await phone.tap({text: "General"})`. A selector resolves inside the tool, and every action goes
// through the session's own tool path, so a script meets the same gates, events and metering as a direct call.

import type { JsonObject } from "@earendil-works/pi-ai";
import type { ExtensionToolContext, ToolDefinition, ToolNamespace } from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import type { Egress } from "@lusor/local/egress";
import { annotateRegions, cutRegions } from "@lusor/local/image-regions";
import { mapShotImage, pngSize } from "../map-shot.js";
import { BOX_TH, boxOnFrame, JEV_YES } from "@lusor/local/frame-box";
import { parseTree } from "@lusor/local/element-ids";
import { jevConfigProblem } from "@lusor/local/jev";
import { TREE_READS_NO_PICTURE, type ReadMode } from "@lusor/local/read-gate";
import type { JevAnswer, JevImage, JevQuestion } from "@lusor/local/checker";
import { kindOf, locate, strictMultiMatch, tapSize, visibleWords, type Located, type LocateIo, type ScreenProvider, type Shot } from "@lusor/local/interact-core";
import {
  isPickerWheel,
  matchElements,
  parseSnapshotRef,
  type InteractEngine,
  type InteractLocateRecord,
  type InteractScreen,
  type StaleRefError,
} from "@lusor/local/interact-engine";
import { CHROME_PACKAGE, chromePageLoad, webAddress } from "../chrome-webview.js";
import { createWorkerAdmission, type WorkerAdmission } from "@lusor/local/worker-admission";
import { feedHeader, feedStart, listingLines } from "@lusor/local/scroll-planner";
export { clearOfBottomBar, IOS_BOTTOM_BAR_SHARE, IOS_NAV_BAR_BOTTOM } from "@lusor/local/scroll-planner";
import { appIdFor, PRESS_KEYS, type PressKey } from "@lusor/format";
import { A11Y_ENGINE_PRESS_KEYS } from "../interact-direct.js";
import { createPictureChromePage, createScreenTargeter, type ScreenTargeter, type ScreenTargetHost } from "../screen-reader.js";
export { A11Y_ENGINE_PRESS_KEYS };

/** A `wait` with no timeout given waits at most this long. */
const DEVICE_WAIT_DEFAULT_MS = 10_000;
/** The code-side ceiling on `wait`'s timeout (the schema cannot enforce it: plain JSON-Schema numbers only). */
export const DEVICE_WAIT_MAX_MS = 30_000;
/** How long a tap or fill waits for its target. `{timeout}` overrides it, clamped like `wait`'s. */
const DEVICE_ACTION_WAIT_MS = 5_000;
/** Polling between attempts, for a wait and for a tap's or fill's auto-wait (each attempt is a screenshot and one ask). */
const DEVICE_WAIT_POLL_MS = 700;
/** How long a target may be missing before one request asks the checker what to tap next. */
const DEVICE_HINT_MS = 2_000;
const DEVICE_HINT_MIN = JEV_YES;
/** A scored candidate is tapped only as a clear winner: at least DEVICE_SCORE_MIN, and every other at most a third of it. */
const DEVICE_SCORE_MIN = 0.4;
const DEVICE_SCORE_RATIO = 3;
/** Candidates scored in one request: one marked full-screen image each, inside the checker's per-question image budget. */
const DEVICE_SCORE_MAX = 6;
/** The whole script's deadline (each step waits on a real read, the checker and a dispatch); pi's own default, not shorter. */
export const DEVICE_SCRIPT_TIMEOUT_MS = 300_000;
/** Scripts one session may run at once (pi's codemode pool is process-wide). A direct device call takes a slot too. */
const DEVICE_SCRIPT_WORKER_BOUND = 2;
export const DEVICE_SCRIPT_STOPPING = "codemode: a previous script is still stopping; nothing was sent. Try again shortly.";
/** The cap on a script's own output. The screen it ends on is appended after the cap. */
const DEVICE_MAX_CHARS = 4_000;
/** A candidate/target element bigger than this share of the screen is a container, never the item a selector means. */
export const DEVICE_CONTAINER_SHARE = 0.25;
/** How far apart a row's drawn label and the icon named the same may sit and still be one target. */
const DEVICE_ROW_GAP = 60;

/** One tree element as the ladder reads it: `frame` is [x, y, w, h] in the session's tap units. */
export interface DeviceElement {
  /** Snapshot ref assigned by InteractEngine (`e0`, `e1`, ...), when present. */
  ref?: string;
  /** The [N] of the read this element came from (null: the platform's tree names no index), for fill's indexed type. */
  index: number | null;
  /** The element's displayed text. */
  label: string;
  /** Its accessibility label/description, when the tree carries one apart from the text. */
  desc: string;
  /** Android resource id / iOS accessibility identifier. */
  ident: string;
  cls: string;
  frame: [number, number, number, number];
  /** "screen" for an element of the screenshot-built screen (confirmed by the two yes/no questions); absent: the tree. */
  src?: "screen";
  value?: string;
  /** An Android slider's RangeInfo (the daemon's `range`), so device_fill can set it to a level; absent on any other node. */
  range?: SliderRange;
}

/** A slider's level and the bounds it runs between, in the slider's own units (Samsung's media volume: 0-1000). */
export interface SliderRange { current: number; min: number; max: number }

/** How near a slider must land to its asked level, as a share of its range (≈ one fine volume step on a Samsung). */
const SLIDER_TOLERANCE = 0.02;

const sliderSlack = (r: SliderRange): number =>
  Math.max(SLIDER_TOLERANCE * (r.max - r.min), [r.min, r.max, r.current].every(Number.isInteger) ? 0.5 : 0);

const withinSlack = (slack: string) => ` — within ${slack} of the asked level, so the slider is set; don't fill it again.`;

const LEVEL = /^\s*(-?\d+(?:\.\d+)?)\s*(%?)\s*$/;

/** fill's value as a slider level: "30%" of the range, or a number in its own units; null when it is neither. */
function sliderLevel(value: string, r: SliderRange): number | null {
  const m = LEVEL.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] ? r.min + (n / 100) * (r.max - r.min) : n;
}

const hasSliderRange = <T extends Pick<DeviceElement, "range">>(e: T | null | undefined): e is T & { range: SliderRange } =>
  !!e?.range && e.range.max > e.range.min;

const isSlider = (e: DeviceElement | null | undefined): e is DeviceElement & { range: SliderRange } =>
  hasSliderRange(e) && area(e.frame) > 0;

const SLIDER_CLASS = /Slider|SeekBar/i;
const isSliderElement = (e: Pick<DeviceElement, "cls" | "range"> | null | undefined): boolean =>
  hasSliderRange(e) || (!!e && (SLIDER_CLASS.test(e.cls) || kindOf(e.cls) === "slider"));
export const sliderLike = (e: DeviceElement | null | undefined): boolean =>
  isSlider(e) || (!!e && SLIDER_CLASS.test(e.cls) && area(e.frame) > 0);
const isField = (e: DeviceElement, platform?: "android" | "ios") =>
  kindOf(e.cls) === "text field"
  || /EditText|TextField|SearchField|TextInput|AutoCompleteTextView|SearchAutoComplete/i.test(e.cls)
  || (platform === "ios" && /^(?:XCUIElementType)?TextView$/.test(e.cls));
const FIELD_PHRASE = /\b(?:input\s*field|text\s*field|text\s*box|edit\s*box|input\s*box)\b/i;
const SLIDER_WORD = /\b(?:slider|knob|thumb|handle|seek\s*bar|range)\b/i;
const namesField = (sel: Selector): boolean =>
  FIELD_PHRASE.test(sel.value) || (/\b(?:field|input)\b/i.test(sel.value) && !SLIDER_WORD.test(sel.value));
const namesSlider = (sel: Selector): boolean =>
  !FIELD_PHRASE.test(sel.value) && SLIDER_WORD.test(sel.value);
const keyboardUp = (els: readonly DeviceElement[]): boolean =>
  els.some((e) => /Keyboard/i.test(e.cls)) || els.filter((e) => /^Key$/i.test(e.cls)).length >= 5;
const FIELD_CONTROL = /Button|Image|CheckBox|Switch|Radio|Toggle/i;

function fieldIndex(els: readonly DeviceElement[], at: DeviceTarget, platform?: "android" | "ios"): number | null {
  const el = at.element;
  if (el && (isField(el, platform) || FIELD_CONTROL.test(el.cls))) return el.index;
  const holders = els.filter((e) => isField(e, platform) && e.index !== null && holds(e.frame, at));
  const inner = holders.filter((h) => !holders.some((o) => o !== h && within(o.frame, h.frame)));
  return inner.length === 1 ? inner[0]!.index : el?.index ?? null;
}

function labelledControlLookup(els: readonly DeviceElement[], at: { x: number; y: number }, el: DeviceElement | null,
  is: (e: DeviceElement | null | undefined) => boolean, inferred = false, platform?: "android" | "ios"): { match: DeviceElement | null; rejectedSlider: DeviceElement | null; columnExcludedSlider: DeviceElement | null } {
  if (el && isSliderElement(el)) return is(el) ? { match: el, rejectedSlider: null, columnExcludedSlider: null } : { match: null, rejectedSlider: el, columnExcludedSlider: null };
  if (el && is(el)) return { match: el, rejectedSlider: null, columnExcludedSlider: null };
  const own = el ?? els.filter((e) => hasValidFrame(e.frame) && holds(e.frame, at)).sort((a, b) => area(a.frame) - area(b.frame))[0];
  if (own && isSliderElement(own)) return is(own) ? { match: own, rejectedSlider: null, columnExcludedSlider: null } : { match: null, rejectedSlider: own, columnExcludedSlider: null };
  if (own && isField(own, platform)) return { match: own, rejectedSlider: null, columnExcludedSlider: null };
  const candidate = (s: DeviceElement) => hasValidFrame(s.frame) && (is(s) || sliderLike(s) || isField(s, platform));
  const explicitEl = !inferred && el && hasValidFrame(el.frame) ? el : null;
  const inside = explicitEl ? els.filter((s) => candidate(s) && within(s.frame, explicitEl.frame)) : [];
  const pool = inside.length ? inside : els;
  const on = pool
    .filter((s) => (is(s) || sliderLike(s)) && hasValidFrame(s.frame) && holds(s.frame, at))
    .sort((a, b) => area(a.frame) - area(b.frame))[0];
  if (on) return is(on) ? { match: on, rejectedSlider: null, columnExcludedSlider: null } : { match: null, rejectedSlider: on, columnExcludedSlider: null };
  const span = explicitEl
    ? explicitEl.frame
    : own && hasValidFrame(own.frame) && !els.some((c) => candidate(c) && within(c.frame, own.frame))
      ? own.frame
      : null;
  const sameColumn = (frame: DeviceElement["frame"]): boolean =>
    span ? span[0] < frame[0] + frame[2] && frame[0] < span[0] + span[2] : at.x >= frame[0] && at.x <= frame[0] + frame[2];
  let best: DeviceElement | null = null, bestGap = Infinity;
  let excludedSlider: DeviceElement | null = null, excludedGap = Infinity;
  for (const s of pool) {
    if (!candidate(s)) continue;
    const h = s.frame[3], cy = s.frame[1] + h / 2, d = cy - at.y;
    if (!inside.length && !sameColumn(s.frame)) {
      if (sliderLike(s) && d >= -h / 2 && Math.abs(d) <= 3 * h && Math.abs(d) < excludedGap) {
        excludedSlider = s;
        excludedGap = Math.abs(d);
      }
      continue;
    }
    if (!inside.length && d < -h / 2) continue;
    const gap = Math.abs(d);
    if (gap < bestGap) { best = s; bestGap = gap; }
  }
  if (!best) return { match: null, rejectedSlider: null, columnExcludedSlider: excludedSlider };
  if (inside.length || bestGap <= 3 * best.frame[3]) return { match: best, rejectedSlider: null, columnExcludedSlider: null };
  return {
    match: null,
    rejectedSlider: sliderLike(best) ? best : null,
    columnExcludedSlider: sliderLike(best) ? null : excludedSlider,
  };
}

function labelledControl(els: readonly DeviceElement[], at: { x: number; y: number }, el: DeviceElement | null,
  is: (e: DeviceElement | null | undefined) => boolean, inferred = false, platform?: "android" | "ios"): DeviceElement | null {
  return labelledControlLookup(els, at, el, is, inferred, platform).match;
}

/** The slider with a RangeInfo a fill target means; never a field's: a number filled into a text field is typed there. */
function labelledSlider(els: readonly DeviceElement[], at: { x: number; y: number }, el: DeviceElement | null, inferred = false, platform?: "android" | "ios") {
  const c = labelledControl(els, at, el, isSlider, inferred, platform);
  return isSlider(c) ? c : null;
}

const LEVEL_PAIR = /^\s*(-?\d+(?:\.\d+)?)\s*(%?)\s*(?:-|–|—|to)\s*(-?\d+(?:\.\d+)?)\s*(%?)\s*$/i;
const SHOWN_LEVEL = /^\s*(-?\d+(?:\.\d+)?)\s*(?:(%)|(?:of|\/)\s*(\d+(?:\.\d+)?))?\s*$/i;
interface ShownLevel { n: number; max: number | null }
const shownLevel = (t: string | undefined): ShownLevel | null => {
  const m = t === undefined ? null : SHOWN_LEVEL.exec(t);
  if (!m) return null;
  const max = m[2] ? 100 : m[3] && Number(m[3]) > 0 ? Number(m[3]) : null;
  return { n: Number(m[1]), max };
};
const shareOf = (v: ShownLevel | null | undefined): number | null => (v?.max ? v.n / v.max : null);

/** How near its point a knob on a range-less slider must land, as a share of the bar (the checker's box is a few px off). */
const SCREEN_SLIDER_SLACK = 0.04;
/** The most knob drags one fill makes per knob on a slider the tree gives no range for. */
const SCREEN_SLIDER_MOVES = 3;
const UNKNOWN_SCALE_PAIR_MOVES = 3;
const SLIDER_DRAG_MS = 500, SLIDER_HOLD_MS = { android: 150, ios: 300 } as const;

interface SliderBar { L: number; R: number; y: number; h: number }
type KnobKey = "knob" | "lo" | "hi";
type Side = "lo" | "hi";
type LabelKey = "label" | "loLabel" | "hiLabel";
type SliderQ = "start" | "end" | "is" | "count" | KnobKey | LabelKey;
interface Knob { x: number; y: number; w: number }
interface SliderSeen {
  is: number | null; count: string | null; bar: SliderBar | null; ends: string;
  knobs: Partial<Record<KnobKey, Knob>>; labels: Partial<Record<LabelKey, string>>;
}

function knobPairIssues(lo: Knob, hi: Knob): Partial<Record<Side, string>> {
  if (hi.x <= lo.x) return { lo: "not apart and in order", hi: "not apart and in order" };
  const loCovers = lo.x + lo.w / 2 >= hi.x;
  const hiCovers = hi.x - hi.w / 2 <= lo.x;
  if (loCovers && hiCovers) return { lo: "overlaps the other knob", hi: "overlaps the other knob" };
  if (loCovers) return { lo: "covers the other knob" };
  if (hiCovers) return { hi: "covers the other knob" };
  if (hi.x - lo.x < Math.max(4, Math.min(lo.w, hi.w) / 2)) {
    return { lo: "not apart and in order", hi: "not apart and in order" };
  }
  return {};
}

function localeNumber(s: string): number | null {
  const m = /^(-?)(\d+)((?:[.,'\u00a0\u202f ]\d+)*)$/u.exec(s);
  if (!m) return null;
  const seps = [...m[3]!.matchAll(/([.,'\u00a0\u202f ])(\d+)/gu)].map((g) => ({ sep: g[1]!, digits: g[2]! }));
  if (!seps.length) return Number(m[1]! + m[2]!);
  const last = seps[seps.length - 1]!;
  const point = (seps.some((g) => g.sep !== seps[0]!.sep) || last.digits.length !== 3) && (last.sep === "." || last.sep === ",") ? last : null;
  const groups = seps.filter((g) => g !== point);
  if (groups.length && (m[2]!.length > 3 || groups.some((g) => g.sep !== groups[0]!.sep || g.digits.length !== 3 || g.sep === point?.sep))) return null;
  return Number(`${m[1]}${m[2]}${groups.map((g) => g.digits).join("")}${point ? `.${point.digits}` : ""}`);
}

function labelLevel(t: string): number | null {
  const m = /^\s*\p{Sc}?\s*(-?\d(?:[\d.,'\u00a0\u202f ]*\d)?)\s*(?:\p{Sc}|%)?\s*\+?\s*$/u.exec(t);
  return m ? localeNumber(m[1]!) : null;
}

interface ShownEnds { n: [number, number]; text: [string, string] }

function labelEnds(t: string): ShownEnds | null {
  const m = /^\s*(.+?)\s*(?:–|—|-|\bto\b)\s*(.+?)\s*$/iu.exec(t);
  if (!m) return null;
  const [a, b] = [labelLevel(m[1]!), labelLevel(m[2]!)];
  return a !== null && b !== null && a <= b ? { n: [a, b], text: [m[1]!.trim(), m[2]!.trim()] } : null;
}

function labelsEnds(labels: Partial<Record<LabelKey, string>>): ShownEnds | null {
  const [a, b] = [labels.loLabel, labels.hiLabel];
  if (a === undefined || b === undefined) return null;
  const both = a === b ? labelEnds(a) : null;
  if (both) return both;
  const [x, y] = [labelLevel(a), labelLevel(b)];
  return x !== null && y !== null ? { n: [x, y], text: [a.trim(), b.trim()] } : null;
}

const isLevelText = (text: string): boolean =>
  shownLevel(text) !== null || labelLevel(text) !== null || labelEnds(text) !== null;

function labelForBox(
  b: { left: number; right: number; top: number; bottom: number },
  els: readonly DeviceElement[],
  role?: LabelKey,
): string | undefined {
  const c = { x: (b.left + b.right) / 2, y: (b.top + b.bottom) / 2 };
  const textEls = els.filter((e) => !sliderLike(e) && area(e.frame) > 0 && !!elementText(e));
  const levelEls = textEls.filter((e) => isLevelText(elementText(e)));
  const levelHit = levelEls.filter((e) => holds(e.frame, c)).sort((p, q) => area(p.frame) - area(q.frame))[0];
  if (levelHit) return elementText(levelHit);
  const overlaps: Array<{ e: DeviceElement; frac: number; area: number }> = [];
  for (const e of levelEls) {
    const [x, y, w, h] = e.frame;
    const interW = Math.min(b.right, x + w) - Math.max(b.left, x);
    const interH = Math.min(b.bottom, y + h) - Math.max(b.top, y);
    if (interW <= 0 || interH <= 0) continue;
    const eArea = w * h;
    overlaps.push({ e, frac: (interW * interH) / eArea, area: eArea });
  }
  if (overlaps.length > 0) {
    const maxFrac = Math.max(...overlaps.map((o) => o.frac));
    const top = overlaps.filter((o) => (maxFrac >= 0.5 && o.frac >= 0.5) || maxFrac - o.frac <= 0.15);
    top.sort((p, q) => {
      if (role === "loLabel" && p.e.frame[0] !== q.e.frame[0]) return p.e.frame[0] - q.e.frame[0];
      if (role === "hiLabel" && p.e.frame[0] !== q.e.frame[0]) return q.e.frame[0] - p.e.frame[0];
      if (p.area !== q.area) return p.area - q.area;
      return q.frac - p.frac;
    });
    return elementText(top[0]!.e);
  }
  const hit = textEls.filter((e) => holds(e.frame, c)).sort((p, q) => area(p.frame) - area(q.frame))[0];
  return hit ? elementText(hit) : undefined;
}

const SIDE_WORDS: Record<Side, readonly string[]> = { lo: ["lower", "low", "min", "minimum"], hi: ["upper", "high", "max", "maximum"] };

function handleSide(texts: ReadonlyArray<string | undefined>): Side | null {
  const words = new Set(texts.flatMap((t) => (t ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/)));
  const lo = SIDE_WORDS.lo.some((w) => words.has(w)), hi = SIDE_WORDS.hi.some((w) => words.has(w));
  return lo === hi ? null : lo ? "lo" : "hi";
}

function sliderNoun(el: DeviceElement | null, sel: Selector, labelEl?: DeviceElement | null): string {
  const words = [el?.desc, el?.label, labelEl?.desc, labelEl?.label, sel.kind === "text" || sel.kind === "desc" ? sel.value : ""]
    .map((w) => (w ?? "").trim()).find((w) => w && !LEVEL.test(w) && !SHOWN_LEVEL.test(w)) ?? "";
  if (words) return `the ${words} slider`;
  if (sel.kind === "describe") return `the slider (${sel.value})`;
  return "the slider";
}

function ownLevel(els: readonly DeviceElement[], el: DeviceElement | null): ShownLevel | null {
  if (!el) return null;
  const mine = (e: DeviceElement) => sliderLike(e) && e.ident === el.ident;
  const own = hasValidFrame(el.frame)
    ? els.find((e) => mine(e) && e.frame.every((v, i) => v === el.frame[i])) ?? els.find((e) => mine(e) && holds(e.frame, centre(el.frame)))
    : els.find((e) => e === el);
  return own ? shownLevel(own.value) ?? shownLevel(elementText(own)) : null;
}

/**
 * What a fill to a level asks the checker about when its target is a slider. A slider whose only words are its level (never
 * drawn) is asked about by the label labelledSlider finds for it, else by its own frame with no words.
 */
function sliderShown(els: readonly DeviceElement[], el: DeviceElement, size?: { width: number; height: number }, platform?: "android" | "ios"): DeviceElement {
  const levelOnly = (e: DeviceElement) => LEVEL.test(elementText(e));
  if (!isSlider(el) || !hasValidFrame(el.frame) || (size && !shownOn(el, size)) || !levelOnly(el)) return el;
  const cy = el.frame[1] + el.frame[3] / 2;
  let label: DeviceElement | null = null, gap = Infinity;
  for (const e of els) {
    if (isSlider(e) || area(e.frame) <= 0 || !elementText(e) || levelOnly(e) || within(el.frame, e.frame)) continue;
    const d = Math.abs(e.frame[1] + e.frame[3] / 2 - cy);
    if (d < gap && labelledSlider(els, centre(e.frame), e, false, platform) === el) { label = e; gap = d; }
  }
  return label ?? { ...el, label: "", desc: "" };
}

export function sliderFirst<T extends DeviceElement>(sel: Selector, matches: T[], platform?: "android" | "ios"): T[] {
  if (!sel.level || sel.index !== undefined || matches.length < 2) return matches;
  if (matches.some((m) => isField(m, platform))) return matches;
  const sliders = matches.filter(isSliderElement);
  return sliders.length === 1 && isSlider(sliders[0]) ? sliders : matches;
}

export type SelectorKind = "text" | "desc" | "res" | "describe";
/** Which way a page move goes, in content terms: "down" reveals what is below (the finger moves up). */
export type ScrollDir = "down" | "up" | "left" | "right";
/** `index` picks one of several matches, in reading order from 0. */
export interface Selector { kind: SelectorKind; value: string; index?: number; /** fill's value is a level (sliderFirst). */ level?: true }

/** One tree read: its elements in tap units, and the text the model would have received from device_snapshot (already redacted). */
export interface DeviceRead { els: DeviceElement[]; text: string }

/** The progress every nested tool call carries: the run's cursor, without its cells (banked once, by the call that carries them). */
export interface NestedProgress { cursor: { aim: number | null; processed: number | null; last: string | null; next: string } }

/** One device action's outcome, as the session's tool path reported it. */
export interface NestedOutcome {
  ok: boolean; text: string; details: Record<string, unknown>;
  settledCapture?: { screen: string; seq: number };
}

/** What the mobile-use extension hands the device tools: its own screenshot cache, checker client and tool path. */
export interface DeviceHooks {
  platform: "android" | "ios";
  sessionId: string;
  /** How the session reads the phone. `screen` comes with the `screen` source; `tree` takes no screenshot and asks no
   *  checker, so a target is its one tree element, tapped at its centre; `hybrid` confirms each tree target on a screenshot, and
   *  turns `tree` for the rest of the run once the stream stops giving pictures. */
  readonly readMode: ReadMode;
  readonly omitPictures?: boolean;
  readonly checkerConfigured?: boolean;
  readonly requireChecker?: boolean;
  readonly byokScreen?: boolean;
  /** interact-core's `strictMultiMatch`; absent: false. */
  strictMultiMatch?: boolean;
  a11yEngine?: boolean;
  /** The session's egress filter: text that can quote the screen (labels, errors, the script's result) is redacted before a cut. */
  egress: Pick<Egress, "project">;
  /** The session's tap-unit screen size (iOS points; Android's read size), used when the shot carries no pixel size. */
  size(): { width: number; height: number };
  /** The iPhone's measured point size for a frame of `frame` pixels; null before a read, or when the frame is turned the other way. */
  knownSize?(frame: { width: number; height: number } | null): { width: number; height: number } | null;
  /** The session's shot cache (interact-core's): fresh unless a device action came after it; `fresh` skips the cache (wait polls). */
  shot(fresh?: boolean): Promise<Shot>;
  /**
   * One checker request. The questions can quote the screen (tree labels) and the script (selectors, describe), so the hook
   * passes them through the session's egress filter before anything is sent, and `signal` stops the request.
   */
  ask(purpose: string, images: Record<string, JevImage>, qs: Record<string, JevQuestion>, signal?: AbortSignal): Promise<Record<string, JevAnswer>>;
  /** A fresh read through the session's tool path: the tree in tap units, and the read's own text as the model receives it. */
  readTree(ctx: ExtensionToolContext, progress: NestedProgress, signal?: AbortSignal): Promise<DeviceRead>;
  /** Single shared device interaction engine for all direct actions and single screen cache. */
  engine: InteractEngine<DeviceElement>;
  /** Scope call-specific gate metadata (`targetLabel`, `fillElement`) around an engine action. */
  withDispatchContext?<T>(ctx: { targetLabel?: string; fillElement?: DeviceElement }, run: () => Promise<T>): Promise<T>;
  /**
   * The session's latest tree read (any tool's, the model's own device_snapshot included) while no device action came
   * after it; undefined when there is none or it is stale. Absent: only the script's own reads count.
   */
  currentEls?(): DeviceElement[] | undefined;
  /** Run the session's crawl tool (for `device_crawl`). */
  crawl?(ctx: ExtensionToolContext, args: Record<string, unknown>, progress: NestedProgress, signal?: AbortSignal): Promise<NestedOutcome>;
  /** Run the session's scrape tool (for `device_scrape`). */
  scrape?(ctx: ExtensionToolContext, args: Record<string, unknown>, progress: NestedProgress, signal?: AbortSignal): Promise<NestedOutcome>;
  /**
   * Android's view intent for a web address, to Chrome. Only `openApp({url})` sends it, since only it reads the address bar back:
   * the intent is "sent" even on a phone with no shell or no Chrome, so no model-facing tool may report it as opened. `href` is a
   * `webAddress` or `BLANK_PAGE`.
   */
  openUrl(href: string, signal?: AbortSignal): Promise<NestedOutcome>;
  /**
   * The screen's own back button, from the latest tree (no read): its centre in tap units, or null when the screen
   * shows none. iPhone only; null on Android, whose Back is the key. Undefined when that tree may not be the screen
   * now (no read yet, or a device action since it), so the caller reads first.
   */
  backButton(): { x: number; y: number } | null | undefined;
  /**
   * The screen built from the screenshot. Present: a read is the screenshot-built listing, and a target from it is located as a
   * tree target is. A call reads it only while `readsScreen` says so when it starts.
   */
  screen?: {
    /** One screen read through the session's tool path (device_snapshot); its elements and the text the model receives. */
    read(ctx: ExtensionToolContext, progress: NestedProgress, signal?: AbortSignal): Promise<DeviceRead>;
    /**
     * The current frame's listing while no device action came after it. Its age is no reason to refuse it:
     * it is where the target is, and a locate on a frame captured now is what decides on pixels.
     */
    current(): DeviceRead | null;
    /** The current frame's listing once its icon names arrive (waited for at most a few seconds), or null when none are coming. */
    names(signal: AbortSignal): Promise<DeviceRead | null>;
    /**
     * One more listing, of a NEW frame. A caller a reused frame has already answered (goto's look for a back button, a
     * query's wait poll) needs the screen rather than the same pixels; this is a read, not a tree read.
     */
    fresh(signal: AbortSignal): Promise<DeviceRead>;
  };
  /** Whether a call starting now reads the screen from `screen` (the app in front reads screen-only); absent: whenever
   *  `screen` is given. */
  readsScreen?(signal?: AbortSignal): Promise<boolean>;
  /** Bank a call's own progress (its `progress.cursor` and cells) exactly as a direct tool call does. */
  progress(progress: unknown): Promise<void>;
  /** False while screenshots are unavailable (a secure entry is being requested): nothing reaches the device then. */
  mayContinue(): boolean;
  now?: () => number;
  /** The session's live-script count; by default one admission per session, bound DEVICE_SCRIPT_WORKER_BOUND. */
  admission?: WorkerAdmission;
  /** The screen a result ends with, read as device_snapshot reads it but outside a tool call. Null when the read fails. */
  readScreen?(signal?: AbortSignal): Promise<string | null>;
  /** Run-level abort signal (external stop, stream stop, or phone offline) that cancels trailing post-action reads immediately. */
  stopSignal?: AbortSignal;
  /** The session's count of actions dispatched to the phone, from any tool; absent: no action's capture is reused. */
  mutationSeq?(): number;
  foregroundApp(): string;
  /** The app the phone names in front now: "" when the ask failed, null when this route cannot name the app in front. */
  foregroundNow(signal: AbortSignal): Promise<string | null>;
  currentTree(): string;
  /** The named steps the app map knows that end on a step named `target`, from the live screen or the app's first screen; null when it knows none. */
  knownRoute?(target: string, here: { app: string; title: string }): Promise<string[] | null>;
  /** Whether the iPhone presses Backspace, Tab and Escape (an iOS 27 iPhone on the native connection); absent: it does not. */
  iosHidKeys?(signal?: AbortSignal): Promise<boolean>;
  /** Called across explicit waits and inter-poll sleeps so stale foreground observations are invalidated. */
  onWait?: () => void;
}

const hasChecker = (hooks: DeviceHooks): boolean => hooks.checkerConfigured ?? jevConfigProblem() === null;
const treeOnlyFor = (hooks: DeviceHooks): boolean => hooks.readMode === "tree" || !hasChecker(hooks);
const byokTools = (hooks: DeviceHooks): boolean => hooks.requireChecker === false && hooks.readMode !== "tree";
const DESCRIBE_NEEDS_CHECKER = "describe needs a screen checker, which this session does not have; use ref, text, desc or res, " +
  "or call phone_screenshot and tap by its {x, y} tap coordinates";

/** One device call, as the `[device]` log line and the tool result's result_data carry it. */
export interface DeviceCall {
  verb: "tap" | "longTap" | "fill" | "wait" | "openApp" | "back" | "pressHome" | "press" | "swipe" | "map" | "scrape" | "snapshot" | "goto";
  key?: PressKey;
  /** The selector kind, "ref" for a snapshot ref, or "point" for a coordinate tap. */
  sel: SelectorKind | "point" | "ref" | null;
  /** The selector's length only: its text never reaches a log. */
  len: number | null;
  state?: "visible" | "gone";
  noul: number | null;
  scores: number[] | null;
  by: "tree" | "jev" | "ref" | "none";
  /** What to tap next, when the target was missing for DEVICE_HINT_MS and the checker named a way there. */
  next?: NextHint;
  /** The half-screen list moves this call's wait made (the auto-scroll); absent when it made none. */
  scrolls?: number;
  /** The route steps a goto walked. */
  steps?: number;
  /** The Back taps a goto made to reach its first name (each is also its own `back` call); absent when none. */
  backs?: number;
  /** The route step the page's own title said the run was already on, so the walk started after it; absent when 0. */
  resumed?: number;
  /** Where the target came from: the screenshot-built screen, or the tree (by request, or as its fallback). */
  source?: "screen" | "tree";
  /** The route steps a goto took from the app map before the caller's own route; absent when none. */
  mapped?: number;
  /** A goto whose app-map steps the live screen did not show, so it walked the caller's route alone. */
  mapStale?: true;
  /** The resolution alone (screenshot + read + checker requests). */
  find_ms: number;
  /** The call from entry to dispatch (or to the failure). */
  ms: number;
  ok: boolean;
  error?: string;
}

/** A tap the checker named for the next step, when a call's own target was not on the screen. */
export interface NextHint {
  label: string;
  x: number; y: number;
  p: number;
}

class DeviceCallError extends Error {
  constructor(message: string, readonly device: Partial<Pick<DeviceCall, "noul" | "scores" | "by" | "next" | "scrolls" | "source">> = {}) { super(message); }
}

/** A tree match or a scored candidate as an error carries it: the element's label and its centre in tap units. */
interface DeviceCandidate { label: string; x: number; y: number }

/** The failure kinds a script branches on. */
export type DeviceErrorName = "TimeoutError" | "NotFoundError" | "AmbiguousError" | "StaleRefError";

/** Candidates a script gets to choose from (the same 8 the ambiguity message lists). */
export const DEVICE_ERROR_CANDIDATES = 8;

/** A device call's failure. Only the message crosses the codemode bridge, so a script branches on its prefix (`TimeoutError: `). */
export class DeviceScriptError extends DeviceCallError {
  constructor(readonly kind: DeviceErrorName, message: string,
    device: Partial<Pick<DeviceCall, "noul" | "scores" | "by" | "next" | "scrolls">> = {}) {
    super(`${kind}: ${message}`, device);
    this.name = kind;
  }
}

/** Where a selector landed: the point to act on, and whether the tree or the screenshot decided it. */
export interface DeviceTarget { x: number; y: number; by: "tree" | "jev"; element: DeviceElement | null }
export interface Resolution {
  target: DeviceTarget | null;
  error: string | null;
  why: "found" | "absent" | "ambiguous" | "error" | "hint";
  noul: number | null;
  scores: number[] | null;
  by: "tree" | "jev" | "none";
  next?: NextHint;
  candidates?: DeviceCandidate[];
  final?: true;
}

const norm = (s: string) => s.replace(/\s+/gu, " ").trim().toLowerCase();
export const area = (f: DeviceElement["frame"]) => f[2] * f[3];
export const centre = (f: readonly [number, number, number, number]) => ({ x: Math.round(f[0] + f[2] / 2), y: Math.round(f[1] + f[3] / 2) });
export const holds = (f: DeviceElement["frame"], p: { x: number; y: number }) =>
  p.x >= f[0] && p.x <= f[0] + f[2] && p.y >= f[1] && p.y <= f[1] + f[3];
export const within = (a: DeviceElement["frame"], b: DeviceElement["frame"]) =>
  a[0] >= b[0] && a[1] >= b[1] && a[0] + a[2] <= b[0] + b[2] && a[1] + a[3] <= b[1] + b[3];

const candidatesOf = (io: Pick<ResolveIo, "egress">, els: readonly DeviceElement[]): DeviceCandidate[] =>
  els.slice(0, DEVICE_ERROR_CANDIDATES).map((e) => {
    const { x, y } = centre(e.frame);
    return { label: io.egress.project(e.label.trim() || e.desc.trim() || e.ident), x, y };
  });

const namedAt = (els: readonly DeviceElement[], p: { x: number; y: number }): DeviceElement | null =>
  els.filter((e) => holds(e.frame, p) && area(e.frame) > 0 && !!(e.label.trim() || e.desc.trim() || e.ident))
    .sort((l, r) => area(l.frame) - area(r.frame))[0] ?? null;

interface RefTarget {
  kind: "ref";
  ref: string;
  seq?: number;
  raw: string;
}

function isValidSnapshotSeq(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function formatSeqValue(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean" || value === null || typeof value === "bigint") {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

interface ValidateExplicitSeqOptions {
  readonly allowTopLevelText?: boolean;
}

const COMPETING_TOP_LEVEL_TARGET_KEYS = ["text", "desc", "res", "describe", "x", "y"] as const;
const COMPETING_TOP_LEVEL_TARGET_KEYS_WITHOUT_TEXT = ["desc", "res", "describe", "x", "y"] as const;
const POINT_CONFLICT_KEYS = ["ref", "seq", "text", "desc", "res", "describe", "index"] as const;
const POINT_CONFLICT_KEYS_WITHOUT_TEXT = ["ref", "seq", "desc", "res", "describe", "index"] as const;

// INVARIANT: Runs before schema validation so Pi schema coercion cannot drop explicit seq: null or coerce string/boolean seq into numbers.
function validateExplicitSeqArgs(args: unknown, opts?: ValidateExplicitSeqOptions): string | null {
  if (!isRecord(args)) return null;
  const allowTopLevelText = opts?.allowTopLevelText === true;
  const competingTopLevelKeys = allowTopLevelText
    ? COMPETING_TOP_LEVEL_TARGET_KEYS_WITHOUT_TEXT
    : COMPETING_TOP_LEVEL_TARGET_KEYS;
  const topLevelPointConflictKeys = allowTopLevelText
    ? POINT_CONFLICT_KEYS_WITHOUT_TEXT
    : POINT_CONFLICT_KEYS;
  if (args.selector !== undefined && args.ref !== undefined) {
    return "cannot pass both selector and ref";
  }
  if (args.selector !== undefined) {
    const topConflicts = competingTopLevelKeys.filter((k) => args[k] !== undefined);
    if (topConflicts.length > 0) {
      return `cannot pass both selector and top-level target fields (${topConflicts.join(", ")})`;
    }
  }
  if (args.ref !== undefined) {
    const refConflicts = competingTopLevelKeys.filter((k) => args[k] !== undefined);
    if (refConflicts.length > 0) {
      return `a target needs exactly one of ref, text, desc, res, describe or coordinates (got ref, ${refConflicts.join(", ")})`;
    }
  }
  if (args.selector === undefined && (args.x !== undefined || args.y !== undefined)) {
    const topPointConflicts = topLevelPointConflictKeys.filter((k) => args[k] !== undefined);
    if (topPointConflicts.length > 0) {
      return `point targets cannot be combined with ${topPointConflicts.join(", ")}`;
    }
  }
  let topSeq: number | undefined;
  if ("seq" in args && args.seq !== undefined) {
    if (!isValidSnapshotSeq(args.seq)) {
      return `invalid snapshot seq ${formatSeqValue(args.seq)}: expected a non-negative integer`;
    }
    topSeq = args.seq;
  }
  const sel = isRecord(args.selector) ? args.selector : null;
  let selSeq: number | undefined;
  if (sel !== null && "seq" in sel && sel.seq !== undefined) {
    if (!isValidSnapshotSeq(sel.seq)) {
      return `invalid snapshot seq ${formatSeqValue(sel.seq)}: expected a non-negative integer`;
    }
    selSeq = sel.seq;
  }
  if (sel !== null && (sel.x !== undefined || sel.y !== undefined)) {
    const pointConflicts = POINT_CONFLICT_KEYS.filter(
      (k) => sel[k] !== undefined || (k === "index" && args.index !== undefined),
    );
    if (pointConflicts.length > 0) {
      return `point targets cannot be combined with ${pointConflicts.join(", ")}`;
    }
  }
  if (topSeq !== undefined && selSeq !== undefined && topSeq !== selSeq) {
    return `conflicting snapshot seq: selector specifies ${selSeq} but seq is ${topSeq}`;
  }
  const explicitSeq = selSeq ?? topSeq;
  if (explicitSeq !== undefined) {
    const hasRef = typeof args.selector === "string"
      || (sel !== null && sel.ref !== undefined)
      || args.ref !== undefined;
    if (!hasRef) {
      return "snapshot seq requires a ref target";
    }
    const rawRef = sel !== null && typeof sel.ref === "string"
      ? sel.ref
      : typeof args.selector === "string"
        ? args.selector
        : typeof args.ref === "string"
          ? args.ref
          : undefined;
    if (rawRef !== undefined) {
      const parsed = parseSnapshotRef(rawRef, explicitSeq);
      if (!parsed.ok) return parsed.error;
    }
  }
  return null;
}

function prepareRefTargetArguments(args: unknown): unknown {
  const error = validateExplicitSeqArgs(args);
  if (error !== null) throw new Error(error);
  return args;
}

function preparePhoneTypeArguments(args: unknown): unknown {
  const error = validateExplicitSeqArgs(args, { allowTopLevelText: true });
  if (error !== null) throw new Error(error);
  if (isRecord(args) && args.text === undefined && args.value !== undefined) {
    const { value, ...rest } = args;
    return { ...rest, text: value };
  }
  return args;
}

const targetFromArgs = (
  args: { selector?: unknown; ref?: unknown; seq?: unknown; index?: unknown },
  opts?: ValidateExplicitSeqOptions,
): unknown => {
  const conflictErr = validateExplicitSeqArgs(args, opts);
  if (conflictErr !== null) return { _targetError: conflictErr };
  const withIndex = (target: unknown): unknown => {
    if (args.index === undefined) return target;
    if (typeof target === "string") return { ref: target, index: args.index };
    if (isRecord(target) && !("index" in target && target.index !== undefined)) {
      return { ...target, index: args.index };
    }
    return target;
  };
  if (args.selector !== undefined) {
    if (args.seq !== undefined) {
      if (typeof args.selector === "string") return withIndex({ ref: args.selector, seq: args.seq });
      if (isRecord(args.selector) && "ref" in args.selector && args.selector.ref !== undefined) {
        if (args.selector.seq === undefined) return withIndex({ ...args.selector, seq: args.seq });
        if (args.selector.seq !== args.seq) return withIndex({ ...args.selector, _conflictingSeq: args.seq });
      }
    }
    return withIndex(args.selector);
  }
  return args.ref !== undefined
    ? {
        ref: args.ref,
        ...(args.seq !== undefined ? { seq: args.seq } : {}),
        ...(args.index !== undefined ? { index: args.index } : {}),
      }
    : undefined;
};

function parseRefTarget(input: unknown): RefTarget | { error: string } | null {
  if (typeof input === "string") {
    const trimmed = input.trim();
    const parsed = parseSnapshotRef(trimmed);
    if (!parsed.ok) return { error: parsed.error };
    return {
      kind: "ref",
      ref: parsed.ref,
      ...(parsed.expectedSeq !== null ? { seq: parsed.expectedSeq } : {}),
      raw: trimmed,
    };
  }
  if (isRecord(input) && typeof input._targetError === "string") {
    return { error: input._targetError };
  }
  if (!isRecord(input) || !("ref" in input) || input.ref === undefined) return null;
  if ("index" in input && input.index !== undefined) {
    return { error: "snapshot ref targets do not support index; pass a single ref" };
  }
  const conflicts = (["text", "desc", "res", "describe", "x", "y"] as const).filter((k) => input[k] !== undefined);
  if (conflicts.length > 0) {
    return { error: `a target needs exactly one of ref, text, desc, res or describe (got ref, ${conflicts.join(", ")})` };
  }
  if ("_conflictingSeq" in input) {
    return { error: `conflicting snapshot seq: selector specifies ${String(input.seq)} but seq is ${String(input._conflictingSeq)}` };
  }
  if (input.seq !== undefined && typeof input.seq !== "number") {
    return { error: `invalid snapshot seq ${String(input.seq)}: expected a non-negative integer` };
  }
  if (typeof input.ref !== "string") {
    return { error: 'snapshot ref must be a string such as "e0", "@e0", or "s1:e0"' };
  }
  const parsed = parseSnapshotRef(input.ref, input.seq);
  if (!parsed.ok) return { error: parsed.error };
  return {
    kind: "ref",
    ref: parsed.ref,
    ...(parsed.expectedSeq !== null ? { seq: parsed.expectedSeq } : {}),
    raw: input.ref.trim(),
  };
}

/** The selector's four keys: exactly one, non-empty (the schema cannot say "exactly one" in plain JSON Schema). */
function parseSelector(input: unknown): Selector | { error: string } {
  const o = isRecord(input) ? input : {};
  if (typeof o._targetError === "string") return { error: o._targetError };
  if (o.x !== undefined || o.y !== undefined) {
    const pointConflicts = POINT_CONFLICT_KEYS.filter((k) => o[k] !== undefined);
    if (pointConflicts.length > 0) {
      return { error: `point targets cannot be combined with ${pointConflicts.join(", ")}` };
    }
  }
  const given = (["text", "desc", "res", "describe"] as const).flatMap((kind) => {
    const value = o[kind];
    return typeof value === "string" ? [{ kind, value: value.trim() }] : [];
  });
  if (given.length !== 1) {
    const keys = given.map(({ kind }) => kind).join(", ");
    return { error: `a target needs exactly one of text, desc, res or describe${keys ? ` (got ${keys})` : ""}` };
  }
  const [{ kind, value }] = given;
  if (kind === "describe" && o.index !== undefined) {
    return { error: "describe selectors do not support index; name the specific occurrence in describe instead" };
  }
  if (o.index !== undefined && (typeof o.index !== "number" || !Number.isInteger(o.index) || o.index < 0)) {
    return { error: `index must be a non-negative integer (got ${String(o.index)})` };
  }
  const index = typeof o.index === "number" ? o.index : undefined;
  return value ? { kind, value, ...(index === undefined ? {} : { index }) } : { error: `${kind} must not be empty` };
}

const querySelector = (args: { selector?: unknown; [key: string]: unknown }): Selector | { error: string } =>
  parseSelector(args.selector !== undefined ? targetFromArgs(args) : args);

export function selectorName(sel: Selector): string {
  return sel.value.length <= 60 ? `"${sel.value}"` : `the ${sel.kind} selector`;
}

/** The exact-match kinds against the tree. `text` is the element's displayed text, `desc` its accessibility label/description. */
export function matchesSelector(el: DeviceElement, sel: Selector): boolean {
  const v = norm(sel.value);
  if (sel.kind === "text") return norm(el.label) === v;
  if (sel.kind === "desc") return (!!el.desc && norm(el.desc) === v) || norm(el.label) === v;
  if (el.ident === sel.value) return true;
  const short = el.ident.split("/").pop() ?? "";
  return short !== "" && norm(short) === v;
}

/** The words a target is named by, the frame it is drawn in, and whether it came from the screenshot (the row rule). */
export interface NamedFrame {
  label: string;
  desc: string;
  frame: readonly [number, number, number, number];
  src?: "screen";
}

const drawsText = (e: NamedFrame) => !!e.label.trim() && !e.desc.trim();
const isIconOnly = (e: NamedFrame) => !e.label.trim() && !!e.desc.trim();

/**
 * Two matches that name the same thing are one target: a drawn label and the icon beside it, in the same row (overlapping
 * vertical spans, within DEVICE_ROW_GAP), with at least one of them from the screenshot-built listing.
 */
function sameRow(a: NamedFrame, b: NamedFrame): boolean {
  if (a.src !== "screen" && b.src !== "screen") return false;
  if (!((drawsText(a) && isIconOnly(b)) || (drawsText(b) && isIconOnly(a)))) return false;
  const [ax, ay, aw, ah] = a.frame, [bx, by, bw, bh] = b.frame;
  if (!(aw > 0 && ah > 0 && bw > 0 && bh > 0)) return false;
  const overlap = Math.min(ay + ah, by + bh) - Math.max(ay, by);
  if (overlap < 0.5 * Math.min(ah, bh)) return false;
  return Math.max(ax, bx) - Math.min(ax + aw, bx + bw) <= DEVICE_ROW_GAP;
}

/** The matches with each drawn-label/icon pair of one row collapsed to the label, which is what a person names. */
export function oneTarget<T extends NamedFrame>(matches: readonly T[]): T[] {
  const out: T[] = [];
  for (const m of matches) {
    const i = out.findIndex((o) => sameRow(o, m));
    if (i === -1) out.push(m);
    else if (!out[i]!.label.trim() && m.label.trim()) out[i] = m;
  }
  return out;
}

const elementText = (el: DeviceElement): string => visibleWords(el);

type Confirmation = Pick<Located, "verdict" | "noul">;

function tapGateTarget(sel: Selector, el: DeviceElement | null): string {
  const own = el ? elementText(el) : "";
  if (sel.kind === "describe") return own || sel.value;
  if (sel.kind !== "text" && sel.kind !== "desc") return own;
  const v = norm(sel.value);
  return el && [el.label, el.desc].some((t) => norm(t).includes(v)) ? own : sel.value;
}

function tapGateFallback(sel: Selector, el: DeviceElement | null): string {
  if (sel.kind !== "describe" || !el) return "";
  const own = elementText(el);
  return own && norm(own) !== norm(sel.value) ? sel.value : "";
}

export function elementName(el: DeviceElement): string {
  const rawKind = kindOf(el.cls);
  const kind = el.src === "screen" && rawKind === "list item" ? "element" : rawKind;
  const label = elementText(el);
  if (label) return `"${label}" ${kind}`;
  return el.ident ? `the ${kind} (${el.ident})` : `the ${kind}`;
}

/** An iOS back button draws only a '<' chevron, never the label it carries, so it is asked about by these words. */
export const BACK_QUESTIONS: Readonly<{ row: string; vis: string }> = {
  row: "Select where I should tap to go back.", vis: "Is there a back button in `screen`?",
};
/** The iPhone navigation bar's own back button (the identifier the session's Back taps). */
export const BACK_ID = "BackButton";
/** Android's equivalent, the toolbar's Up button, by its platform content description. */
const ANDROID_UP_DESC = "navigate up";
/**
 * Whether an element is a listing's back button — either platform's, and shared with scrape's walk, which
 * backs out to an app's first screen by the same rule. Never the Back key, which at an app's root leaves the app.
 */
export const isBackButton = (el: { desc?: string; ident?: string }): boolean =>
  el.ident === BACK_ID || norm(el.desc ?? "") === ANDROID_UP_DESC;

const SEEN = "visible in `screen`, fully or partly";

function goalKind(el: Pick<DeviceElement, "cls" | "src" | "range">, verb?: DeviceCall["verb"]): string {
  const kind = kindOf(el.cls);
  if (verb === "fill" && !SLIDER_CLASS.test(el.cls) && !el.range) return "text field";
  if (kind === "list item") return el.src === "screen" ? "element" : "row";
  return kind;
}

function goalQuestions(el: DeviceElement, verb?: DeviceCall["verb"]): { row: string; vis: string } | null {
  if (isBackButton(el)) return BACK_QUESTIONS;
  const name = goalName(el, verb);
  return name ? goalPair(name) : null;
}

const checkKey = (el: DeviceElement) => isBackButton(el) ? "back" : [visibleWords(el), kindOf(el.cls), el.ident].join("\u0000");

function sameCheck(a: DeviceElement, b: DeviceElement): boolean {
  return checkKey(a) === checkKey(b) && a.frame.every((v, i) => v === b.frame[i]);
}

function goalName(el: DeviceElement, verb?: DeviceCall["verb"]): string | null {
  const label = visibleWords(el);
  return label ? `the '${label}' ${goalKind(el, verb)}` : null;
}

const goalPair = (name: string): { row: string; vis: string } =>
  ({ row: `Select where I should tap to use ${name} in \`screen\`.`, vis: `Is ${name} ${SEEN}?` });

function selectorQuestions(sel: Selector, kind = "element"): { row: string; vis: string } {
  const what = `${kind} showing "${sel.value}"`;
  return { row: `The ${what} in \`screen\`. Select the area of it.`, vis: `Is the ${what} ${SEEN}?` };
}

/** describe's question: the caller's words verbatim, as the one thing the checker is asked about. */
function describeQuestions(describe: string, kind = "element"): { row: string; vis: string } {
  return { row: `Select the area of this ${kind} in \`screen\`: ${describe}.`, vis: `Is this ${kind} ${SEEN}: ${describe}?` };
}

export function pollQuestions(sel: Selector, verb?: DeviceCall["verb"]): { row: string; vis: string } | null {
  const fillField = verb === "fill" && !namesSlider(sel) && (!sel.level || namesField(sel));
  if (sel.kind === "describe") return describeQuestions(sel.value, fillField ? "text field" : "element");
  if (sel.kind === "text") return selectorQuestions(sel, fillField ? "text field" : "element");
  if (sel.kind === "res") return sel.value === BACK_ID ? BACK_QUESTIONS : null;
  return goalPair(`the '${sel.value}' ${fillField ? "text field" : "control"}`);
}

const pollWords = (sel: Selector, el: DeviceElement | null, verb?: DeviceCall["verb"], platform?: "android" | "ios"): { row: string; vis: string } | null => {
  const effectiveVerb = verb === "fill" && sel.level && !(el && isField(el, platform)) && !namesField(sel) ? undefined : verb;
  return (el && goalQuestions(el, effectiveVerb)) || pollQuestions(sel, effectiveVerb);
};

export function hasValidFrame<F extends readonly [number, number, number, number]>(
  frame: F | null | undefined,
): frame is F {
  return Array.isArray(frame)
    && frame.length === 4
    && Number.isFinite(frame[0])
    && Number.isFinite(frame[1])
    && Number.isFinite(frame[2])
    && Number.isFinite(frame[3])
    && frame[2] > 0
    && frame[3] > 0;
}

export function shownOn(el: { frame: readonly [number, number, number, number] }, size: { width: number; height: number }): boolean {
  const { x, y } = centre(el.frame);
  return !(size.width > 0 && size.height > 0) || (x >= 0 && y >= 0 && x <= size.width && y <= size.height);
}

type LocateBase = Pick<ResolveIo, "ask" | "size" | "mayContinue" | "treeBox" | "treeOnly">;

function overlaps(a: DeviceElement["frame"], b: DeviceElement["frame"]): boolean {
  return Math.max(a[0], b[0]) < Math.min(a[0] + a[2], b[0] + b[2])
    && Math.max(a[1], b[1]) < Math.min(a[1] + a[3], b[1] + b[3]);
}

function sameTarget(a: DeviceElement, b: DeviceElement): boolean {
  if (a === b) return true;
  if (!hasValidFrame(a.frame) || !hasValidFrame(b.frame)) return false;
  return overlaps(a.frame, b.frame) || within(a.frame, b.frame) || within(b.frame, a.frame) || sameRow(a, b);
}

function sliderFallbackWords(el: Pick<DeviceElement, "label" | "desc">): string {
  return [el.desc, el.label].map((w) => w.trim()).find((w) => w && !LEVEL.test(w) && !SHOWN_LEVEL.test(w)) ?? "";
}

function deviceElementKind(el: Pick<DeviceElement, "cls" | "src" | "range">, purpose: string): string {
  const rawKind = kindOf(el.cls);
  if (/\bfill\b/i.test(purpose) && !isSliderElement(el)) return "text field";
  return el.src === "screen" && rawKind === "list item" ? "element" : rawKind;
}

function hasDeviceFallbackCollision(
  els: readonly DeviceElement[],
  target: DeviceElement,
  words: string,
  purpose: string,
): boolean {
  const needle = norm(words);
  if (!needle) return false;
  const kind = deviceElementKind(target, purpose);
  const targetIsSlider = isSliderElement(target);
  return els.some((other) => {
    if (other === target || (other.ref && target.ref && other.ref === target.ref)) return false;
    const otherWords = norm(visibleWords(other));
    const matchesWords = otherWords === needle
      || (targetIsSlider && isSliderElement(other) && norm(sliderFallbackWords(other)) === needle);
    if (!matchesWords) return false;
    const otherKind = deviceElementKind(other, purpose);
    return otherKind === kind || kind === "element" || otherKind === "element";
  });
}

function hasWordTwin(
  els: readonly DeviceElement[] | undefined,
  el: DeviceElement,
  size?: { width: number; height: number },
): boolean {
  const words = norm(visibleWords(el));
  if (!words || !els?.length) return false;
  const on = !!size && size.width > 0 && size.height > 0;
  return els.some((e) =>
    area(e.frame) > 0
    && (!on || (e.frame[0] + e.frame[2] > 0 && e.frame[1] + e.frame[3] > 0 && e.frame[0] < size.width && e.frame[1] < size.height))
    && !sameTarget(el, e)
    && norm(visibleWords(e)) === words
  );
}

function locateElement(
  io: LocateBase,
  el: DeviceElement,
  purpose: string,
  shot: () => Promise<Shot>,
  els?: readonly DeviceElement[],
): Promise<Located | { error: string }> {
  const back = isBackButton(el);
  const words = visibleWords(el);
  const frame = hasValidFrame(el.frame) && shownOn(el, io.size()) ? el.frame : null;
  const twin = !back && !!words && (frame
    ? hasWordTwin(els, el, io.size())
    : !!els && hasDeviceFallbackCollision(els, el, words, purpose));
  const lio: LocateIo = {
    readMode: io.treeOnly ? "tree" : "hybrid",
    ask: io.ask,
    shot,
    size: io.size,
    unlabeled: twin || !io.treeBox ? "crop" : "tree_box",
    mayContinue: io.mayContinue,
  };
  const kind = back ? kindOf(el.cls) : deviceElementKind(el, purpose);
  return locate(
    lio,
    back
      ? { words: "back", frame, questions: BACK_QUESTIONS }
      : { words: words && !twin ? `"${words}"` : "", frame, kind },
    purpose,
  );
}

async function checkPlaced(
  io: ResolveIo,
  el: DeviceElement,
  purpose: string,
  shot: () => Promise<Shot>,
  els?: readonly DeviceElement[],
): Promise<Resolution> {
  let fb: Located | { error: string };
  try {
    fb = await locateElement(io, el, purpose, shot, els);
    io.signal?.throwIfAborted();
  } catch (e) {
    io.signal?.throwIfAborted();
    return none("error", `the screen checker did not answer (${e instanceof Error ? e.message : String(e)}); nothing was tapped`);
  }
  if ("error" in fb) {
    if (io.treeOnly && io.mayContinue() && hasValidFrame(el.frame)) return found({ ...centre(el.frame), by: "tree", element: el }, null);
    return none("error", `${fb.error}; nothing was tapped`);
  }
  if (fb.verdict === "found") return found({ x: fb.x, y: fb.y, by: fb.by, element: el }, fb.noul);
  const once = { noul: fb.noul, final: true as const };
  if (fb.verdict === "hidden") return none("absent", `${elementName(el)} is in the read but the screenshot does not show it now`, once);
  return none("absent", `the screen checker could not place ${elementName(el)} on the screen`, once);
}

/** half-screen list moves the auto-scroll tries in ONE direction before giving that way up. */
const DEVICE_SCROLL_MAX = 6;

const targetWords = (sel: Selector) => sel.kind === "describe" ? sel.value : `"${sel.value}"`;

/**
 * The marked-candidate question: one image per candidate, each with that candidate boxed in red, in ONE request. The question
 * names its own image by its `state` key: all the images share the request, so an unnamed "the red box" says
 * nothing about which candidate is scored.
 */
function scoreQuestion(describe: string, image: string): string {
  return `Is the element in the red box in \`${image}\` the one to tap for ${describe}?`;
}

interface ResolveIo {
  /** The current screenshot: from the cache unless a device action came after it; `fresh` always takes a new one. */
  shot(fresh?: boolean): Promise<Shot>;
  size(): { width: number; height: number };
  ask: (purpose: string, images: Record<string, JevImage>, qs: Record<string, JevQuestion>) => Promise<Record<string, JevAnswer>>;
  /** The read the target is named in: the phone's tree, or the listing built from the screenshot. Each read is FRESH. */
  screen: ScreenProvider<DeviceElement>;
  platform?: "android" | "ios";
  strictMultiMatch?: boolean;
  /** The session reads the tree alone: a target is its one tree element, tapped at its centre, and no screenshot is
   *  taken or checker asked. It can turn true during a call, once a hybrid session's stream stops giving pictures for the rest of
   *  the run. */
  treeOnly?: true;
  noChecker?: true;
  treeBox?: true;
  mayContinue(): boolean;
  /** The session's egress filter: a tree label is redacted before an error cuts it. */
  egress: Pick<Egress, "project">;
  /**
   * Aborted when the script ends or is stopped, or (a wait) at its deadline: checked after every await, so a
   * resolution that outlives it throws instead of handing back a target.
   */
  signal?: AbortSignal;
}

const EMPTY: Resolution = { target: null, error: null, why: "error", noul: null, scores: null, by: "none" };
export const none = (why: Resolution["why"], error: string, extra: Partial<Resolution> = {}): Resolution =>
  ({ ...EMPTY, why, error, ...extra });
export const found = (t: DeviceTarget, noul: number | null, extra: Partial<Resolution> = {}): Resolution =>
  ({ ...EMPTY, target: t, why: "found", by: t.by, noul, ...extra });

interface ResolveOpts {
  freshShot?: boolean;
  shot?: () => Promise<Shot>;
  checked?: { el: DeviceElement; res: Resolution; twin?: boolean };
  at?: { x: number; y: number };
  atNoul?: number | null;
  currentEls?: DeviceElement[];
  verb?: DeviceCall["verb"];
}

function describeHolders(els: readonly DeviceElement[], point: { x: number; y: number }, screen: { width: number; height: number }): DeviceElement[] {
  const max = screen.width > 0 && screen.height > 0 ? screen.width * screen.height * DEVICE_CONTAINER_SHARE : Infinity;
  return els.filter((e) => holds(e.frame, point) && area(e.frame) > 0 && area(e.frame) <= max);
}

/**
 * One selector, resolved on the current screen. Never sends anything: the caller taps.
 * io.screen.read() must be a FRESH read (the session's own tool path); io.shot() its cache.
 */
async function resolveSelector(io: ResolveIo, sel: Selector, opts: ResolveOpts = {}): Promise<Resolution> {
  const live = () => io.signal?.throwIfAborted();
  live();
  if (sel.kind === "describe" && sel.index !== undefined) {
    return none("error", "describe selectors do not support index; name the specific occurrence in describe instead");
  }
  if (!io.mayContinue()) return none("error", "screenshots are briefly unavailable while a secure entry is being requested; nothing was tapped");
  const reused = sel.kind === "describe" && opts.at && !opts.freshShot ? opts.at : null;
  let els: DeviceElement[];
  if (opts.currentEls && !opts.freshShot) els = opts.currentEls;
  else {
    try {
      els = await io.screen.read();
    } catch (e) {
      live();
      return none("error", `the screen could not be read (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  live();
  if (io.treeOnly) return treeResolution(io, sel, els);
  let taken: Promise<Shot> | null = null;
  const shotOnce = opts.shot ?? (() => (taken ??= io.shot(opts.freshShot)));
  const matches = sel.kind === "describe" ? [] : sliderFirst(sel, oneTarget(matchElements(els, sel)), io.platform);
  let one: DeviceElement | null;
  if (sel.index !== undefined && sel.kind !== "describe") {
    if (!Number.isInteger(sel.index) || sel.index < 0) {
      return none("error", `invalid selector index ${String(sel.index)}: expected a non-negative integer`);
    }
    const picked = matches[sel.index] ?? null;
    if (!picked) {
      return none("absent", matches.length === 0
        ? `${selectorName(sel)} is not on this screen`
        : `index ${sel.index} asks for match ${sel.index + 1}, and ${matches.length} element${matches.length === 1 ? "" : "s"} match ${selectorName(sel)}`);
    }
    one = sel.level ? sliderShown(els, picked, io.size(), io.platform) : picked;
  } else {
    const sliderMatches = (opts.verb === "fill" || sel.level) ? matches.filter(isSliderElement) : [];
    const ambiguousSliderFill = sliderMatches.length > 0 && (matches.some((m) => isField(m, io.platform)) || sliderMatches.length > 1 || !sel.level);
    if (matches.length > 1 && (strictMultiMatch(io) || sel.kind === "res" || ambiguousSliderFill)) return ambiguousMatches(io, sel, matches);
    one = matches.length === 1 ? (sel.level ? sliderShown(els, matches[0]!, io.size(), io.platform) : matches[0]!) : null;
  }
  if (one) {
    const validFrame = hasValidFrame(one.frame);
    const onScreen = validFrame && shownOn(one, io.size());
    if (sel.index !== undefined && !onScreen) {
      return none("absent", `${elementName(one)} at index ${sel.index} has no usable bounds on this screen`, { final: true });
    }
    if (validFrame && !onScreen) {
      return none("absent", `${elementName(one)} is in the read but not on the screen now`);
    }
    if (!isSliderElement(one) && validFrame) {
      return found({ ...centre(one.frame), by: "tree", element: one }, null);
    }
    const fillTarget = opts.verb === "fill" && (!sel.level || isField(one, io.platform) || namesField(sel));
    const purpose = fillTarget ? `device: fill (${sel.kind})` : `device: ${sel.kind}`;
    if (!validFrame) {
      const words = visibleWords(one).trim();
      if (!words) {
        return none("absent", `${elementName(one)} has no valid on-screen frame and no visible words for visual fallback`, { final: true });
      }
      if (
        isBackButton(one)
        && els.some((other) => other !== one && !(other.ref && one.ref && other.ref === one.ref) && isBackButton(other))
      ) {
        return none(
          "absent",
          `${elementName(one)} has no valid on-screen frame and its back-button fallback is not unique on this screen`,
          { final: true },
        );
      }
      const sliderWords = isSliderElement(one) ? sliderFallbackWords(one) : "";
      if (
        hasDeviceFallbackCollision(els, one, words, purpose)
        || (sliderWords !== "" && norm(sliderWords) !== norm(words) && hasDeviceFallbackCollision(els, one, sliderWords, purpose))
      ) {
        return none(
          "absent",
          `${elementName(one)} has no valid on-screen frame and its fallback words ${JSON.stringify(words)} are not unique on this screen`,
          { final: true },
        );
      }
    }
    const prior = opts.checked;
    const twin = !isBackButton(one) && (validFrame
      ? hasWordTwin(els, one, io.size())
      : hasDeviceFallbackCollision(els, one, visibleWords(one).trim(), purpose));
    if (prior && sameCheck(prior.el, one) && (prior.twin === undefined || prior.twin === twin)) {
      return prior.res.why === "found" && prior.res.target ? found({ ...prior.res.target, element: one }, prior.res.noul) : prior.res;
    }
    if (!twin && opts.at && validFrame && holds(one.frame, opts.at)) return found({ ...opts.at, by: "jev", element: one }, null);
    return checkPlaced(io, one, purpose, shotOnce, els);
  }
  if (sel.kind === "res") return none("absent", `no element in the accessibility tree carries the id ${selectorName(sel)}`);
  if (reused) return describeAt(io, sel, els, reused, opts.atNoul ?? null, io.size(), shotOnce);
  const shot = await shotOnce();
  live();
  if ("error" in shot) return io.treeOnly ? treeResolution(io, sel, els) : none("error", `the screenshot could not be taken (${shot.error}); nothing was tapped`);
  const screen = tapSize(shot, () => io.size());
  const ask = async (purpose: string, q: { row: string; vis: string }) => {
    try {
      const r = await boxOnFrame(io.ask, purpose, shot, screen.width, screen.height, q);
      live();
      return r;
    } catch (e) {
      live();
      return { error: `the screen checker did not answer (${e instanceof Error ? e.message : String(e)})` } as const;
    }
  };

  if (sel.kind === "describe") {
    const fillField = opts.verb === "fill" && !namesSlider(sel) && (!sel.level || namesField(sel));
    const fb = await ask(
      `device: ${fillField ? "fill " : ""}describe`,
      describeQuestions(sel.value, fillField ? "text field" : "element"),
    );
    if ("error" in fb) return none("error", `${fb.error}; nothing was tapped`);
    if (fb.verdict === "hidden") return none("absent", `the screen checker does not see the element on the screen: ${sel.value}`, { noul: fb.noul });
    if (!Number.isFinite(fb.x) || fb.verdict === "unsure") {
      return none("absent", `the screen checker could not tell where this element is: ${sel.value}`, { noul: fb.noul });
    }
    return describeAt(io, sel, els, { x: fb.x, y: fb.y }, fb.noul, screen, async () => shot);
  }

  const fillField = opts.verb === "fill" && !sel.level && !matches.some(sliderLike);
  const fb = await ask(
    `device: ${fillField ? "fill " : ""}${sel.kind}${matches.length > 1 ? " multi" : " not in tree"}`,
    selectorQuestions(sel, fillField ? "text field" : "element"),
  );
  if ("error" in fb) return none("error", `${fb.error}; nothing was tapped`);
  if (fb.verdict === "hidden") return none("absent", `the screen checker does not see ${selectorName(sel)} on the screen`, { noul: fb.noul });
  if (!Number.isFinite(fb.x) || fb.verdict !== "found") {
    return none("absent", `the screen checker could not tell where ${selectorName(sel)} is`, { noul: fb.noul });
  }
  return found({ x: fb.x, y: fb.y, by: "jev", element: null }, fb.noul);
}

async function describeAt(io: ResolveIo, sel: Selector, els: DeviceElement[], point: { x: number; y: number }, noul: number | null,
  screen: { width: number; height: number }, shotOnce: () => Promise<Shot>): Promise<Resolution> {
  const live = () => io.signal?.throwIfAborted();
  const holders = describeHolders(els, point, screen);
  const inner = holders.filter((h) => !holders.some((o) => o !== h && within(o.frame, h.frame)));
  if (inner.length === 1) return found({ ...point, by: "jev", element: inner[0]! }, noul);
  if (!inner.length) return found({ ...point, by: "jev", element: null }, noul);
  if (inner.length > DEVICE_SCORE_MAX) {
    if (!strictMultiMatch(io)) {
      const named = inner.filter((e) => elementText(e));
      const smallest = (named.length ? named : inner).reduce((a, b) => (area(b.frame) < area(a.frame) ? b : a));
      return found({ ...point, by: "jev", element: smallest }, noul);
    }
    return none("ambiguous", `${inner.length} elements sit around the point the checker found; nothing was tapped: pass a ` +
      `describe that names the item more precisely`, { noul, candidates: candidatesOf(io, inner) });
  }
  const shot = await shotOnce();
  live();
  if ("error" in shot) return none("error", `the screenshot could not be taken (${shot.error}); nothing was tapped`, { noul });
  const marked = await annotateRegions(
    { data: shot.data, mimeType: shot.mimeType },
    Object.fromEntries(inner.map((e, i) => [`c${i}`, { left: e.frame[0], top: e.frame[1], right: e.frame[0] + e.frame[2], bottom: e.frame[1] + e.frame[3] }])),
    tapSize(shot, () => io.size()), io.mayContinue);
  live();
  if (marked === "blocked") return none("error", "screenshots are briefly unavailable while a secure entry is being requested; nothing was tapped");
  if (!marked) return none("error", "the candidates could not be marked on the screenshot; nothing was tapped");
  const scored = Object.keys(marked).map((k) => ({ el: inner[Number(k.slice(1))]!, key: k }));
  if (!scored.length) return none("error", "the candidates could not be marked on the screenshot; nothing was tapped");
  let answers: Record<string, JevAnswer>;
  try {
    answers = await io.ask("device: describe candidates", marked,
      Object.fromEntries(scored.map(({ key }) => [key, { type: "noul", instructions: scoreQuestion(sel.value, key) } satisfies JevQuestion])));
    live();
  } catch (e) {
    live();
    return none("error", `the screen checker did not answer (${e instanceof Error ? e.message : String(e)})`, { noul });
  }
  const scores = scored.map(({ key }) => (typeof answers[key]?.noul === "number" ? answers[key]!.noul! : 0));
  const top = Math.max(...scores), at = scores.indexOf(top);
  const clear = top >= DEVICE_SCORE_MIN && scores.every((s, i) => i === at || s <= top / DEVICE_SCORE_RATIO);
  if (!clear) {
    if (!strictMultiMatch(io)) return found({ ...point, by: "jev", element: scored[at]!.el }, noul, { scores });
    return none("ambiguous", `${scored.length} candidates could not be told apart (scores ${scores.map((s) => s.toFixed(2)).join(", ")}); ` +
      `nothing was tapped: pass a describe that names which one, e.g. "the …more link in Devi Anand's post"`,
      { noul, scores, candidates: candidatesOf(io, scored.map(({ el }) => el)) });
  }
  return found({ ...point, by: "jev", element: scored[at]!.el }, noul, { scores });
}

function ambiguousMatches(io: ResolveIo, sel: Selector, matches: DeviceElement[]): Resolution {
  const list = matches.slice(0, DEVICE_ERROR_CANDIDATES).map((e) => `"${io.egress.project(e.label || e.desc || e.ident).slice(0, 40)}" at (${Math.round(e.frame[0] + e.frame[2] / 2)}, ${Math.round(e.frame[1] + e.frame[3] / 2)})`);
  const which = io.treeOnly ? "Pass a selector only one of them matches" : `Pass describe naming which one, e.g. {describe: "the ${matches[0]!.label.trim() || "…"} in <where it is>"}`;
  return none("ambiguous", `${matches.length} elements match ${selectorName(sel)}: ${list.join("; ")}${matches.length > DEVICE_ERROR_CANDIDATES ? "; …" : ""}. ${which}`,
    { candidates: candidatesOf(io, matches) });
}

function treeResolution(io: ResolveIo, sel: Selector, els: DeviceElement[]): Resolution {
  if (sel.kind === "describe") {
    if (sel.index !== undefined) {
      return none("error", "describe selectors do not support index; name the specific occurrence in describe instead");
    }
    return none("error", io.noChecker ? DESCRIBE_NEEDS_CHECKER : `describe needs the screen checker on a screenshot, and ${TREE_READS_NO_PICTURE}; use ref, text, desc or res`);
  }
  const matches = sliderFirst(sel, oneTarget(matchElements(els, sel)), io.platform);
  if (sel.index !== undefined) {
    if (!Number.isInteger(sel.index) || sel.index < 0) {
      return none("error", `invalid selector index ${String(sel.index)}: expected a non-negative integer`);
    }
    const picked = matches[sel.index];
    if (picked) {
      if (!hasValidFrame(picked.frame) || !shownOn(picked, io.size())) {
        return none("absent", `${elementName(picked)} at index ${sel.index} has no usable bounds on this screen`, { final: true });
      }
      return found({ ...centre(picked.frame), by: "tree", element: picked }, null);
    }
    return none("absent", matches.length === 0
      ? `${selectorName(sel)} is not in the accessibility tree`
      : `index ${sel.index} asks for match ${sel.index + 1}, and ${matches.length} element${matches.length === 1 ? "" : "s"} in the accessibility tree match ${selectorName(sel)}`);
  }
  if (matches.length > 1) return ambiguousMatches(io, sel, matches);
  if (matches.length === 1) {
    const picked = matches[0]!;
    if (!hasValidFrame(picked.frame) || !shownOn(picked, io.size())) {
      return none("absent", `${elementName(picked)} has no usable bounds on this screen`, { final: true });
    }
    return found({ ...centre(picked.frame), by: "tree", element: picked }, null);
  }
  return none("absent", `${selectorName(sel)} is not in the accessibility tree`);
}

async function visibleOn(io: ResolveIo, sel: Selector, shot: Shot, el: DeviceElement | null = null, verb?: DeviceCall["verb"]): Promise<Resolution> {
  const live = () => io.signal?.throwIfAborted();
  live();
  if ("error" in shot) return none("error", `the screenshot could not be taken (${shot.error})`);
  const q = pollWords(sel, el, verb, io.platform);
  if (!q) return none("absent", `no picture draws the id ${selectorName(sel)}, and no element on this screen carries it`);
  let a: Record<string, JevAnswer>;
  try {
    a = await io.ask(`device: ${sel.kind} poll`, { screen: { data: shot.data, mimeType: shot.mimeType } },
      { row: { type: "box", instructions: q.row }, vis: { type: "noul", instructions: q.vis } });
    live();
  } catch (e) {
    live();
    return none("error", `the screen checker did not answer (${e instanceof Error ? e.message : String(e)})`);
  }
  const noul = typeof a.vis?.noul === "number" ? a.vis.noul : null;
  if (noul === null || noul < JEV_YES) return none("absent", `the screen checker does not see ${selectorName(sel)} on the screen`, { noul });
  const b = a.row?.box ?? {};
  const okBox = [b.left, b.right, b.top, b.bottom].every((v) => typeof v === "number" && Number.isFinite(v));
  const screen = tapSize(shot, () => io.size());
  const x = okBox ? Math.round(((b.left! + b.right!) / 2) * screen.width * 10) / 10 : NaN;
  const y = okBox ? Math.round(((b.top! + b.bottom!) / 2) * screen.height * 10) / 10 : NaN;
  return found({ x, y, by: "jev", element: null }, noul);
}

async function pollVisible(io: ResolveIo, sel: Selector, el: DeviceElement | null = null, verb?: DeviceCall["verb"]): Promise<Resolution> {
  const live = () => io.signal?.throwIfAborted();
  live();
  if (!io.mayContinue()) return none("error", "screenshots are briefly unavailable while a secure entry is being requested");
  if (io.treeOnly || sel.index !== undefined || !pollWords(sel, el, verb, io.platform)) return resolveSelector(io, sel, { freshShot: true, ...(verb ? { verb } : {}) });
  const shot = await io.shot(true);
  live();
  if ("error" in shot && io.treeOnly) return resolveSelector(io, sel, verb ? { verb } : {});
  return visibleOn(io, sel, shot, el, verb);
}

async function pollGone(io: ResolveIo, sel: Selector, el: DeviceElement | null = null): Promise<Resolution> {
  const live = () => io.signal?.throwIfAborted();
  live();
  if (!io.mayContinue()) return none("error", "screenshots are briefly unavailable while a secure entry is being requested");
  if (io.treeOnly || sel.index !== undefined || !pollWords(sel, el, undefined, io.platform)) {
    const r = await resolveSelector(io, sel, { freshShot: true });
    if (r.why === "absent") return { ...EMPTY, why: "absent", by: "none" };
    return r.why === "error" ? r : none("found", `${selectorName(sel)} is still on the screen`);
  }
  const shot = await io.shot(true);
  live();
  if ("error" in shot) {
    if (!io.treeOnly) return none("error", `the screenshot could not be taken (${shot.error})`);
    const r = await resolveSelector(io, sel, { freshShot: true });
    if (r.why === "absent") return { ...EMPTY, why: "absent", by: "none" };
    return r.why === "error" ? r : none("found", `${selectorName(sel)} is still on the screen`);
  }
  const q = pollWords(sel, el, undefined, io.platform)!;
  let a: Record<string, JevAnswer>;
  try {
    a = await io.ask("device: wait gone", { screen: { data: shot.data, mimeType: shot.mimeType } },
      { vis: { type: "noul", instructions: q.vis } });
    live();
  } catch (e) {
    live();
    return none("error", `the screen checker did not answer (${e instanceof Error ? e.message : String(e)})`);
  }
  const noul = typeof a.vis?.noul === "number" ? a.vis.noul : null;
  if (noul !== null && noul < JEV_YES) return { ...EMPTY, why: "absent", noul, by: "none" };
  return none("found", `${selectorName(sel)} is still on the screen`, { noul });
}

function hintName(el: DeviceElement | null): string {
  if (!el) return "an unlabelled control";
  const kind = goalKind(el), label = el.label.trim() || el.desc.trim();
  if (label) return `the "${label}" ${kind}`;
  return el.ident ? `the ${kind} (${el.ident})` : "an unlabelled control";
}

/**
 * The one request sent after DEVICE_HINT_MS without the target: where to tap next to make it appear, and whether this screen
 * leads there. At DEVICE_HINT_MIN the call ends with that hint and taps nothing. A point inside the target's own element is the
 * target, found. Null: nothing to say.
 */
async function hintNext(io: ResolveIo, sel: Selector, el: DeviceElement | null = null): Promise<HintResult | null> {
  const live = () => io.signal?.throwIfAborted();
  live();
  const words = (el && goalName(el)) || (sel.kind === "res" ? null : targetWords(sel));
  if (!io.mayContinue() || io.treeOnly || !words) return null;
  const shot = await io.shot(true);
  live();
  if ("error" in shot) return null;
  let a: Record<string, JevAnswer>;
  try {
    a = await io.ask("device: next step", { screen: { data: shot.data, mimeType: shot.mimeType } }, {
      row: { type: "box", instructions: `Select where I should tap next to make ${words} appear.` },
      vis: { type: "noul", instructions: `Is there something on this screen that leads to ${words}?` },
    });
    live();
  } catch (e) {
    live();
    return null;
  }
  const p = typeof a.vis?.noul === "number" ? a.vis.noul : null;
  const b = a.row?.box ?? {};
  const okBox = [b.left, b.right, b.top, b.bottom].every((v) => typeof v === "number" && Number.isFinite(v));
  if (p === null || p < DEVICE_HINT_MIN || !okBox) return null;
  let els: DeviceElement[] | null = null;
  try {
    els = await io.screen.read();
    live();
  } catch { live(); }
  const screen = tapSize(shot, () => io.size());
  const x = Math.round(((b.left! + b.right!) / 2) * screen.width), y = Math.round(((b.top! + b.bottom!) / 2) * screen.height);
  let label = "an unlabelled control";
  if (els) {
    const own = sel.kind === "describe" ? [] : sliderFirst(sel, oneTarget(matchElements(els, sel)), io.platform);
    const picked = sel.index !== undefined
      ? (Number.isInteger(sel.index) && sel.index >= 0 ? own[sel.index] : undefined)
      : (own.length === 1 ? own[0] : undefined);
    if (picked && area(picked.frame) > 0 && holds(picked.frame, { x, y })) {
      return { found: found({ x, y, by: "jev", element: picked }, p) };
    }
    if (sel.index !== undefined && own.some((e) => area(e.frame) > 0 && holds(e.frame, { x, y }))) {
      return null;
    }
    label = hintName(namedAt(els, { x, y }));
  }
  return { error: `${selectorName(sel)} is not on this screen; to reach it, tap ${label} at (${x}, ${y}) (p ${p.toFixed(2)})`,
    next: { label, x, y, p } };
}

/** What the next-step request says — the tap that leads to the target, or the target itself, found. */
type HintResult = { error: string; next: NextHint } | { found: Resolution };

const GOTO_NEVER: ReadonlySet<string> = new Set(["switch", "checkbox", "radio button", "text field"]);

const DEEP_LINK = /^[a-z][a-z0-9+.-]*:/iu;

/** The route `goto` walks: an array of screen names, one name, or a JSON array written as a string. A deep link is not a route. */
function parseRoute(input: unknown): string[] | { error: string } {
  const shape = `the route must be screen names: an array, or a string holding one screen name or a JSON array of them, ` +
    `e.g. device.goto(["General", "About"])`;
  let route: unknown = input;
  if (typeof input === "string") {
    const s = input.trim();
    if (s.startsWith("[")) {
      try { route = JSON.parse(s); } catch { return { error: `${shape}; that string is not a JSON array` }; }
    } else if (DEEP_LINK.test(s)) {
      return { error: `${shape} (a deep link is not supported)` };
    } else {
      route = [s];
    }
  }
  if (!Array.isArray(route)) return { error: shape };
  if (!route.length) return { error: "the route is empty" };
  const names = route.map((n) => (typeof n === "string" ? n.trim() : ""));
  const bad = names.findIndex((n) => !n);
  return bad >= 0 ? { error: `step ${bad} of the route must be a non-empty string` } : names;
}

/**
 * The tree elements one route name means, by text or desc exactly. A match nested inside another is the same item (a
 * row and its own label), so the outer one stands for both; containers are never the item a name means.
 */
export function routeMatches(els: readonly DeviceElement[], name: string, screen: { width: number; height: number }, title = ""): DeviceElement[] {
  const max = screen.width * screen.height * DEVICE_CONTAINER_SHARE;
  const own = norm(title);
  const m = els.filter((e) => matchesSelector(e, { kind: "desc", value: name }) && area(e.frame) > 0 && (max <= 0 || area(e.frame) <= max) &&
    !isBackButton(e) && !(own && (norm(e.label) === own || norm(e.desc) === own)));
  const u = oneTarget(m);
  return u.filter((e, i) => !u.some((o, j) => j !== i && within(e.frame, o.frame) && (!within(o.frame, e.frame) || j < i)));
}

/**
 * Why goto will not tap a step's element, or null. Navigation only: never a switch, checkbox, radio
 * button or field, nor a row holding one (tapping such a row toggles it on Android).
 */
export function gotoRefusal(_name: string, el: DeviceElement | null, els: readonly DeviceElement[], _tree: string): string | null {
  if (!el) return null;
  if (GOTO_NEVER.has(kindOf(el.cls))) return `it is a ${kindOf(el.cls)}, and goto never types or toggles`;
  const [, top, , h] = el.frame;
  const control = els.find((o) => o !== el && kindOf(o.cls) !== "text field" && GOTO_NEVER.has(kindOf(o.cls)) &&
    o.frame[1] + o.frame[3] / 2 >= top && o.frame[1] + o.frame[3] / 2 <= top + h);
  return control ? `its row holds a ${kindOf(control.cls)}, and goto never toggles` : null;
}

/** A read's page title (its JSON `title`), "" when it names none or is not JSON. */
export function readTitle(read: DeviceRead): string {
  try {
    const parsed: unknown = JSON.parse(read.text);
    return isRecord(parsed) && typeof parsed.title === "string" ? parsed.title : "";
  } catch {
    return "";
  }
}

/** A read's identity for "did the tap change the screen": its title and every element's words and frame. */
function screenKey(read: DeviceRead): string {
  return [readTitle(read), ...read.els.map((e) => `${e.label}|${e.desc}|${e.ident}|${e.frame.join(",")}`)].join("\n");
}

/**
 * Whether two listings are the same picture for a list walk: the same title, and 90% of their words shared. OCR never draws a page
 * identically twice and nudges its boxes on every frame, so only the words are compared.
 */
export function sameListingTexts(a: ListedWords, b: ListedWords): boolean {
  if (a.title !== b.title) return false;
  const counts = (l: ListedWords) => {
    const m = new Map<string, number>();
    for (const w of l.words) {
      const t = norm(w);
      if (t) m.set(t, (m.get(t) ?? 0) + 1);
    }
    return m;
  };
  const x = counts(a), y = counts(b);
  const shownBy = (m: Map<string, number>) => [...m.values()].reduce((s, n) => s + n, 0);
  const total = Math.max(shownBy(x), shownBy(y));
  let shared = 0;
  for (const [t, n] of x) shared += Math.min(n, y.get(t) ?? 0);
  return total === 0 || shared / total >= SAME_PICTURE_OVERLAP;
}

/** A listing as two of them are compared: the page's title, and the words it draws. */
export interface ListedWords { title: string; words: readonly string[] }

export const listedWords = (read: DeviceRead): ListedWords =>
  ({ title: readTitle(read), words: read.els.map((e) => e.label.trim() || e.desc.trim()).filter(Boolean) });

/** What a list walk is given: the read it starts from, the page move, and the reads either side of one. */
interface PictureWalk<T> {
  /** The listing the walk starts from (the caller has already looked at it). */
  from: T;
  /** Whether this listing ends the walk here: goto's step name, a tap's selector. */
  hit(read: T): boolean;
  /** One half-screen move, and its own reply: a gesture the device made, and the text it answered with. */
  move(dir: ScrollDir): Promise<{ moved: boolean; text: string }>;
  /** The current frame's listing while no device action came after it, or null when there is none to take. */
  current(): T | null;
  /** One listing, of the screen a move left (a new frame when no `current` was there to take). */
  read(): Promise<T>;
  /** One more listing of the screen the walk stopped on, from a new frame: its last stop was inferred, not seen. */
  settle(): Promise<T>;
  /** Whether two listings are the same picture of one list (the same title, the words shared). */
  same(a: T, b: T): boolean;
  feed?(read: T): string | undefined;
  signal: AbortSignal;
}

/**
 * One list walk on the pictures: up to DEVICE_SCROLL_MAX half-screen moves toward the top first, since a reopened menu is often not
 * at its top, then as many down. A direction ends when a move changes nothing or the next listing is the same picture; such a stop
 * is listed once more from a new frame. Going down, a recommendations feed title ends the walk.
 */
async function scrollPictures<T>(walk: PictureWalk<T>): Promise<{ read: T | null; scrolls: number; feed?: string }> {
  let scrolls = 0;
  let prev = walk.from;
  let settled = true;
  for (const dir of ["up", "down"] as const) {
    for (let i = 0; i < DEVICE_SCROLL_MAX; i++) {
      walk.signal.throwIfAborted();
      const move = await walk.move(dir);
      if (!move.moved || PAGE_MOVE_CONTENT_SAME.test(move.text)) { settled = false; break; }
      scrolls += 1;
      const read = walk.current() ?? await walk.read();
      settled = true;
      if (walk.hit(read)) return { read, scrolls };
      const feed = dir === "down" ? walk.feed?.(read) : undefined;
      if (feed) return { read: null, scrolls, feed };
      if (walk.same(prev, read)) { settled = false; break; }
      prev = read;
    }
  }
  if (!settled) {
    const read = await walk.settle();
    if (walk.hit(read)) return { read, scrolls };
  }
  return { read: null, scrolls };
}

export const walkedNote = (scrolls: number, feed?: string) => scrolls
  ? `, nor in ${scrolls} page move${scrolls === 1 ? "" : "s"} up and down the list${feed ? ` (${feedStart(feed)})` : ""}` : "";

/** `timeout` from the script, clamped in code (a schema cannot cap it without richer TypeBox than pi-schema takes). */
function waitTimeout(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return DEVICE_WAIT_DEFAULT_MS;
  return Math.min(n, DEVICE_WAIT_MAX_MS);
}

/** A tap's or fill's `timeout`: DEVICE_ACTION_WAIT_MS by default, the same clamp as `wait`'s. */
function actionTimeout(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : NaN;
  if (!Number.isFinite(n) || n <= 0) return DEVICE_ACTION_WAIT_MS;
  return Math.min(n, DEVICE_WAIT_MAX_MS);
}

/** The longest `device.wait(ms)` pause, so a script cannot park the phone. */
const DEVICE_PAUSE_MAX_MS = 5_000;
/** How many times a walk goes back looking for its first screen before it walks from where it is. */
export const GOTO_BACK_MAX = 5;
const SAME_PICTURE_OVERLAP = 0.9;
/** The swipe tool's verdict that a page move left the list's content where it was. */
export const PAGE_MOVE_CONTENT_SAME = /movement unverified \(the list's content did not change/u;

/** A long press's own duration, and the range the tap tool's `hold_ms` accepts (it refuses anything outside it). */
const DEVICE_HOLD_MS = 1_000;
const DEVICE_HOLD_MIN_MS = 300;
const DEVICE_HOLD_MAX_MS = 3_000;
/** `duration` from the script, clamped to the tap tool's `hold_ms` range so a long press is never refused for its length. */
function holdDuration(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? Math.round(raw) : NaN;
  if (!Number.isFinite(n)) return DEVICE_HOLD_MS;
  return Math.min(DEVICE_HOLD_MAX_MS, Math.max(DEVICE_HOLD_MIN_MS, n));
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const done = () => { signal.removeEventListener("abort", stop); resolve(); };
  const timer = setTimeout(done, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener("abort", stop, { once: true });
});

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    work.then((v) => { signal.removeEventListener("abort", stop); resolve(v); },
      (e) => { signal.removeEventListener("abort", stop); reject(e); });
  });
}

async function pollResolution(signal: AbortSignal | undefined, opts: { timeout: number; now: () => number;
  hint?: (poll: AbortSignal) => Promise<HintResult | null>;
  scroll?: (poll: AbortSignal) => Promise<{ res: Resolution; scrolls: number } | null>;
  onSleep?: () => void;
  once?: true },
  attempt: (poll: AbortSignal) => Promise<Resolution>, hit: (r: Resolution) => boolean):
  Promise<{ res: Resolution; find_ms: number; hit: boolean; scrolls: number; readAfterShot?: true }> {
  const live = () => signal?.throwIfAborted();
  const start = opts.now();
  const deadline = start + opts.timeout;
  const twoSeconds = () => opts.timeout > DEVICE_HINT_MS && !!(opts.hint || opts.scroll);
  let last: Resolution | null = null, find_ms = 0, marked = false, scrolls = 0;
  const late = () => ({ res: { ...(last ?? EMPTY), why: "absent" as const }, find_ms, hit: false, scrolls });
  const bounded = () => {
    const left = Math.max(0, deadline - opts.now());
    return signal ? AbortSignal.any([signal, AbortSignal.timeout(left)]) : AbortSignal.timeout(left);
  };
  for (;;) {
    live();
    if (deadline - opts.now() <= 0) return late();
    if (twoSeconds() && !marked && opts.now() - start >= DEVICE_HINT_MS) {
      marked = true;
      if (opts.hint) {
        const tHint = opts.now();
        let hint: HintResult | null = null;
        try { hint = await opts.hint!(bounded()); } catch { hint = null; }
        find_ms += opts.now() - tHint;
        live();
        if (hint && "found" in hint) {
          return opts.now() >= deadline ? late() : { res: hint.found, find_ms, hit: hit(hint.found), scrolls, readAfterShot: true };
        }
        if (hint) return { res: { ...(last ?? EMPTY), why: "hint", error: hint.error, next: hint.next }, find_ms, hit: false, scrolls };
        if (opts.now() >= deadline && !opts.scroll) return late();
      }
      if (opts.scroll) {
        const tScroll = opts.now();
        const span = bounded();
        try {
          const sc = await opts.scroll(span);
          live();
          if (sc) {
            scrolls = sc.scrolls;
            last = sc.res;
            find_ms += opts.now() - tScroll;
            if (sc.res.why === "found") return { res: sc.res, find_ms, hit: true, scrolls };
            if (sc.res.why === "ambiguous" || (opts.once && sc.res.final)) return { res: sc.res, find_ms, hit: false, scrolls };
          }
        } catch (e) {
          live();
          if (!span.aborted) throw e;
        }
        if (opts.now() >= deadline) return late();
      }
    }
    const tFind = opts.now();
    const poll = bounded();
    try {
      last = await attempt(poll);
    } catch (e) {
      live();
      if (!poll.aborted) throw e;
      return late();
    }
    find_ms += opts.now() - tFind;
    live();
    if (poll.aborted || opts.now() >= deadline) return late();
    if (hit(last)) return { res: last, find_ms, hit: true, scrolls };
    if (last.why === "error" || last.why === "ambiguous" || (opts.once && last.final)) return { res: last, find_ms, hit: false, scrolls };
    if (deadline - opts.now() <= DEVICE_WAIT_POLL_MS) return late();
    const pause = twoSeconds() && !marked ? Math.min(DEVICE_WAIT_POLL_MS, Math.max(0, start + DEVICE_HINT_MS - opts.now())) : DEVICE_WAIT_POLL_MS;
    if (signal) await sleep(pause, signal);
    else await new Promise<void>((resolve) => setTimeout(resolve, pause));
    opts.onSleep?.();
  }
}

class ScriptStopped extends Error {}

class StaleMapStep extends Error {
  constructor(cause: unknown) { super(cause instanceof Error ? cause.message : String(cause), { cause }); }
}

interface RouteWalk {
  names: readonly string[];
  start: number;
  backs: number;
  find_ms: number;
  scrolls: number;
  noul: number | null;
  source: "screen" | "tree";
}

/**
 * The `phone` namespace. `description` is its one line in the codemode description; `instructions` is the usage guide, read on
 * demand with `describeNamespace("phone")`. A session that reads the screen from a screenshot is not offered the tree.
 */
export const A11Y_ENGINE_KEY_CODES: ReadonlySet<number> = new Set([3, 4, 66, 67, 187]);
export const A11Y_ENGINE_MOVE_HINT = "To move a list or the focus, scroll or swipe instead (phone_scroll, phone_swipe).";

export const deviceNamespace = (fromShot: boolean, a11yEngine: boolean, omitPictures = false): ToolNamespace => ({
  name: "phone",
  description: "Phone verbs. In a codemode script, `phone` drives the phone with flat verbs: phone.tap, phone.longTap, phone.type, phone.press, " +
    "phone.open, phone.back, phone.home, phone.scroll, phone.swipe, phone.wait, phone.text, phone.visible, phone.count, phone.snapshot" +
    (omitPictures ? "" : ", phone.screenshot") +
    ", phone.scrape and phone.crawl. Drive the phone through `phone.*` inside codemode " +
    "(do not mix `phone.*` and `tools.phone_*`), or call a `phone_*` tool directly outside codemode.",
  instructions:
    "In a script `phone` is the phone: `await phone.open([\"General\", \"About\"])`, then " +
    "`await phone.tap({text: \"Software Update\"})`, then `return await phone.text({desc: \"Version\"})`. " +
    "On the current screen from `phone_snapshot` / `phone.snapshot()`, you can act directly on any element's `ref` (`e0`, `e1`, ...) " +
    "with `await phone.tap(\"e4\")`, `await phone.tap({ref: \"e4\", seq: 3})`, `await phone.longTap(\"e4\")`, or `await phone.type(\"e2\", \"cats\")`. " +
    "Drive the phone through `phone.*` inside codemode; do not mix `phone.*` and `tools.phone_*`. " +
    "`await tools.kill({app})` and, on Android, `await tools.key({keyCode})` run only inside a script. " +
    "Call a `phone_*` tool directly, one per turn, outside codemode when its result decides the next step.\n" +
    "`phone.open(target, opts?)`: an app name or package/bundle id string, `{app, activity?, url?, timeout?}`, an http(s) address (opens in a new Chrome tab on Android), " +
    "\"app://settings/general/about\" (opens the app and walks each visible step; URL-encode spaces), or a screen-path array `[\"General\", \"About\"]` (optional `{app}`). " +
    "Also `phone.back()`, `phone.home()`, `phone.scroll(\"down\")` (phone_scroll), " +
    "`phone.swipe(from, to)` or `phone.swipe({from: {x, y}, to: {x, y}})` or `phone.swipe({startX, startY, endX, endY})` or `phone.swipe(\"down\")`, " +
    "`phone.wait(ms)` or `phone.wait(target, {state?: \"visible\" | \"gone\", scroll?: true, timeout?})`, " +
    "`phone.press(\"Enter\")` or `phone.press(\"Search\", \"e2\", {timeout})`, `phone.snapshot()`, " +
    (omitPictures ? "" : "`phone.screenshot()`, ") +
    "`phone.scrape(url, {maxScreens?})` and `phone.crawl({levels?})`; each returns what its phone_* tool returns.\n" +
    "A target for `tap`, `longTap`, `type`, `press`, `wait`, `text`, `visible` and `count` is a current-screen snapshot ref (`\"e4\"` or `{ref: \"e4\", seq: 3}`) for 0-check direct actions on the active snapshot, " +
    "a declarative selector for future screens or cross-step scripts: `{text, index?}` (exact visible text, case-insensitive), `{desc, index?}` (accessibility label or description, which an icon-only control still has), " +
    "`{id, index?}` (Android resource id or iOS accessibility identifier; `{res, index?}` is also accepted, never both), or `{describe}` (the goal the way a person would ask, naming which " +
    "item, e.g. \"the …more link in Devi Anand's post\"; a mechanism such as \"the reaction picker\" misleads), or `{x, y}` coordinates on `tap` and `longTap`. " +
    "Pass `{irreversible: true}` to `phone.tap(target, {irreversible: true})` or `phone.press(key, {irreversible: true})` when an action sends a message, publishes a post, shares, or confirms a payment in any language. " +
    "`phone.text(target)`, `phone.visible(target)` and `phone.count(target)` answer now with no waiting. " +
    "The same target as a `phone_*` tool selector is exactly one of `{ref, seq?}`, `{text}`, `{desc}`, `{res}` or `{describe}`. `text`, `desc`, `id` and `res` must match exactly one element; " +
    "`index` (0 is the first, in reading order) picks one of several (neither snapshot refs nor `describe` take `index`). Name targets by `ref` or selector from the snapshot; do not tap " +
    "coordinates you computed from `box` (coordinates are only for a point with no element).\n" +
    "tap, longTap and type with declarative selectors find their target on the current screen and wait for it (5 s, or `timeout`); a target still missing " +
    "after about 2 s is scrolled into view (up to six half-screens down, then up) and may come back as what to tap next — a hint, " +
    "never a tap made for you (in screenshot mode a name the listing does not show is scrolled to at once, up then down). " +
    "So chain every step you can predict in one script, with no read or wait between them. " +
    "`phone_wait({selector, state: \"visible\" | \"gone\", timeout})` (10 s by default, 30 s at most) only checks that a screen " +
    "arrived; `phone_wait({ms})` pauses (5 s at most).\n" +
    "`phone_goto({route, timeout})`: each name is the text or desc of exactly one element, scrolled to, confirmed and tapped, and " +
    "each tap must change the screen; it first goes Back (up to 4 times) while its first name is nowhere. Navigation only: it never " +
    "types or toggles; `timeout` is per step.\n" +
    "`phone_crawl({levels?, rows?, max_items?, pagination?, continueFrom?, resume?, haltOnInterruption?})` maps the list on the screen, as crawl does: it " +
    "scrolls the list to its top itself, so never scroll before calling it. It " +
    "resolves with {count, top_proven?, end_proven, next, pages: [{page, items: [{pos, text, id, handle, details?}]}]} (top_proven " +
    "false: rows above the first may be missing); levels 2+ also opens each " +
    "row; resume a partial map with continueFrom = next (resume \"continue\" by default, or \"startOver\" or \"goto\"). A popup, sheet, passcode or Face ID prompt over the list is backed " +
    "out of once by the close control the screen checker boxes and noted; with haltOnInterruption true, or when it does not close, " +
    "it stops with needs_help: ask the user.\n" +
    "`phone_scrape({url, maxScreens?, app?, haltOnInterruption?, freshLaunch?})` opens a page by its address, as the scrape call does " +
    "(app://settings/general/about: the app on its first screen, then each step tapped by its visible name and checked on the " +
    "screen), and reads it to its end: it resolves with {url, title, markdown, screensRead, reachedEnd}. A step the screen does " +
    "not show, or another app's screen, rejects it; interruptions are handled as in phone_crawl. freshLaunch true stops the app " +
    "and launches it cold first, so nothing is backed out of.\n" +
    "To open a website on Android, `phone_open({url})`: one call opens it in a new Chrome tab, waits for the page and " +
    "resolves with {ok, url}, the address bar's text; if it fails, open the browser and type the address.\n" +
    "Also: `phone_longTap({selector, duration})` (1000 ms by default, 300-3000), " +
    "`phone_scroll({direction})` (`direction` is the content to show: \"down\" for lower rows, the finger moving up), " +
    "`phone_swipe({startX, startY, endX, endY})` (the finger's own path, for a drag that is not a scroll), `phone_back({})`, `phone_home({})` (home, from any app), " +
    `\`phone_press({key, selector?})\` (${(a11yEngine ? A11Y_ENGINE_PRESS_KEYS : PRESS_KEYS).join(", ")}; Enter or Search submits a search or form, and a selector is ` +
    (a11yEngine
      ? "tapped first; this phone has no Tab, Escape or arrow keys, so scroll with phone_scroll), and "
      : "tapped first; an iPhone has only Enter and Search, plus Backspace, Tab and Escape on an iOS 27 iPhone on the native connection), and ") +
    "the queries " +
    "`phone_text({selector})`, `phone_visible({selector})` (no waiting)" +
    (omitPictures
      ? " and `phone_count({selector})`; "
      : ", `phone_count({selector})` and `phone_screenshot({})` ({width, height}); ") +
    "a query also takes the selector at the top level (`phone_text({ref: \"e2\"})` or `phone_text({describe: \"…\"})`). " +
    "The screen read is `phone_snapshot`: in a script `await phone.snapshot()` " +
    "resolves with the screen as JSON ({seq, app, title, elements: [{ref, type, text, desc, res, box}]}) for picking refs or values in code; a " +
    "script's result already ends with the screen it left, so do not read the screen after it" +
    (fromShot ? ".\n" : ", and `phone.snapshot({tree: true})` reads the accessibility tree instead (slower).\n") +
    "A failed call rejects, and it may have acted first: a search for a target can scroll the list, and a call of several " +
    "steps can tap before it fails (type taps the field before its text is refused). So read the screen before retrying a " +
    "failed step, and never redo the steps before it. The failure's message starts with `StaleRefError: `, `TimeoutError: `, `NotFoundError: ` or " +
    "`AmbiguousError: `, and its sentence carries the rest: StaleRefError taps nothing and carries the fresh snapshot (`seq` and `e0..eN`) so you can retry with a current ref; NotFoundError names the tap that leads there; AmbiguousError lists the " +
    "candidates; goto's add the step index and its name. A script reads that off the caught error's `message`.\n" +
    "Every call is a real device action through the normal tool path (events, recording, metering, every gate), one at a time in " +
    "call order. In a script, `return` a short summary; `text()` and `console.log()` add lines. Limits: a script runs at most " +
    `${DEVICE_SCRIPT_TIMEOUT_MS / 1000} s; its own output is pi's, 10,000 tokens unless the script's first line lowers it with ` +
    `// @options: {"max_output_tokens": 1000}.`,
});

/**
 * A script's deadline. pi's codemode sets none unless the script's first line asks (`// @options: {...}`), so a
 * device script gets `timeout_ms` added there: kept when the script set its own, added to its options line, or a new first line.
 * An options line that is not JSON is left alone: pi fails that script before it runs.
 */
function withScriptDeadline(code: string, timeoutMs: number): string {
  const m = /^\s*\/\/\s*@options:\s*(.*)$/mu.exec(code.split("\n", 1)[0] ?? "");
  if (!m) return `// @options: ${JSON.stringify({ timeout_ms: timeoutMs })}\n${code}`;
  let opts: unknown;
  try { opts = JSON.parse(m[1]!); } catch { return code; }
  if (!isRecord(opts) || "timeout_ms" in opts) return code;
  const rest = code.slice(code.indexOf("\n") === -1 ? code.length : code.indexOf("\n"));
  return `// @options: ${JSON.stringify({ ...opts, timeout_ms: timeoutMs })}${rest}`;
}

const AGENT_PHONE_PRELUDE = `const { setTimeout, clearTimeout } = (() => {
  let seq = 0;
  const active = new Set();
  const setTimeout = (fn, ms, ...args) => {
    if (typeof fn !== "function") throw new TypeError("setTimeout callback must be a function");
    const id = ++seq;
    active.add(id);
    const raw = Number(ms);
    const total = Number.isFinite(raw) && raw > 0 ? Math.min(${DEVICE_WAIT_MAX_MS}, Math.round(raw)) : 0;
    if (total <= 0) {
      Promise.resolve().then(() => {
        if (!active.delete(id)) return;
        fn(...args);
      });
      return id;
    }
    void (async () => {
      await Promise.resolve();
      let left = total;
      while (left > 0) {
        if (!active.has(id)) return;
        const step = Math.min(${DEVICE_PAUSE_MAX_MS}, left);
        left -= step;
        try {
          await tools.phone_wait({ ms: step });
        } catch {
          active.delete(id);
          return;
        }
      }
      if (!active.delete(id)) return;
      fn(...args);
    })();
    return id;
  };
  const clearTimeout = (h) => { active.delete(h); };
  return { setTimeout, clearTimeout };
})();
const phone = (() => {
  const missing = (name) => new Error(name + " is not part of phone; describeNamespace(\\"phone\\") lists what is");
  const guard = (owner, target) => new Proxy(target, { get(t, p) {
    if (typeof p === "symbol" || p in t || p === "then" || p === "toJSON") return t[p];
    throw missing(owner + "." + String(p));
  } });
  const timeout = (o) => (o && o.timeout !== undefined ? { timeout: o.timeout } : {});
  const irreversible = (o) => (o && o.irreversible === true ? { irreversible: true } : {});
  const done = async (p) => { await p; };
  const asTarget = (t) => {
    if (typeof t === "string") return { ref: t };
    if (t && typeof t === "object" && !Array.isArray(t)) {
      if ("id" in t && t.id !== undefined && "res" in t && t.res !== undefined) {
        throw new Error("a target cannot specify both id and res; use id");
      }
      if ("index" in t && t.index !== undefined) {
        if ("ref" in t && t.ref !== undefined) {
          throw new Error("snapshot ref targets do not support index; pass a single ref");
        }
        if ("describe" in t && t.describe !== undefined) {
          throw new Error("describe selectors do not support index; name the specific occurrence in describe instead");
        }
      }
      if ("id" in t && t.id !== undefined) {
        const { id, ...rest } = t;
        return { ...rest, res: id };
      }
    }
    return t;
  };
  const isPressOpts = (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return false;
    return Object.keys(v).every((k) => k === "timeout" || k === "irreversible");
  };
  const openApp = (app, o) => {
    if (app && typeof app === "object" && !Array.isArray(app)) {
      return done(tools.phone_open({
        ...(app.app !== undefined ? { app: String(app.app) } : {}),
        ...(app.url !== undefined ? { url: String(app.url) } : {}),
        ...(app.activity !== undefined ? { activity: String(app.activity) } : {}),
        ...(app.timeout !== undefined ? { timeout: app.timeout } : timeout(o)),
      }));
    }
    if (typeof app === "string" && /^https?:\\/\\//i.test(app.trim())) {
      return done(tools.phone_open({ url: app.trim(), ...timeout(o) }));
    }
    return done(tools.phone_open({ app: String(app), ...timeout(o) }));
  };
  const walk = async (route, app, o) => {
    if (app !== undefined) await openApp(app, o);
    await tools.phone_goto({ route, ...timeout(o) });
  };
  const open = (target, o) => {
    if (target === undefined || target === null) throw new Error("phone.open: pass an app name/id, URL, app:// address, or screen path");
    const app = o && o.app !== undefined ? String(o.app) : undefined;
    if (Array.isArray(target)) return walk(target.map(String), app, o);
    if (target && typeof target === "object") return openApp(target, o);
    const at = String(target).trim();
    if (/^https?:\\/\\//i.test(at)) return done(tools.phone_open({ url: at, ...(app !== undefined ? { app } : {}), ...timeout(o) }));
    const m = /^app:\\/\\/([^/?#\\s]+)(\\/[^?#\\s]*)?$/i.exec(at);
    if (m) {
      const steps = (m[2] || "").split("/").filter((s) => s.length > 0).map(decodeURIComponent);
      return steps.length === 0 ? openApp(decodeURIComponent(m[1]), o) : walk(steps, decodeURIComponent(m[1]), o);
    }
    return openApp(at, o);
  };
  const swipe = async (fromOrOpts, to) => {
    if (
      fromOrOpts && typeof fromOrOpts === "object" && !Array.isArray(fromOrOpts) &&
      to && typeof to === "object" && !Array.isArray(to) &&
      fromOrOpts.x !== undefined && fromOrOpts.y !== undefined &&
      to.x !== undefined && to.y !== undefined
    ) {
      await tools.phone_swipe({ startX: fromOrOpts.x, startY: fromOrOpts.y, endX: to.x, endY: to.y });
      return;
    }
    if (typeof fromOrOpts === "string") {
      await tools.phone_scroll({ direction: fromOrOpts });
      return;
    }
    if (fromOrOpts && typeof fromOrOpts === "object" && !Array.isArray(fromOrOpts)) {
      if (fromOrOpts.duration !== undefined) throw missing("phone.swipe's duration option");
      if (fromOrOpts.direction !== undefined) {
        await tools.phone_scroll({ direction: fromOrOpts.direction });
        return;
      }
      if (fromOrOpts.startX !== undefined || fromOrOpts.startY !== undefined || fromOrOpts.endX !== undefined || fromOrOpts.endY !== undefined) {
        await tools.phone_swipe({ startX: fromOrOpts.startX, startY: fromOrOpts.startY, endX: fromOrOpts.endX, endY: fromOrOpts.endY });
        return;
      }
      if (fromOrOpts.from && fromOrOpts.to) {
        await tools.phone_swipe({ startX: fromOrOpts.from.x, startY: fromOrOpts.from.y, endX: fromOrOpts.to.x, endY: fromOrOpts.to.y });
        return;
      }
    }
    throw new Error("phone.swipe: pass (from, to), {from: {x, y}, to: {x, y}}, {startX, startY, endX, endY}, or a direction");
  };
  return guard("phone", {
    snapshot: (o) => tools.phone_snapshot(o || {}),
    screenshot: () => {
      if (typeof tools.phone_screenshot !== "function") throw missing("phone.screenshot");
      return tools.phone_screenshot({});
    },
    tap: (target, o) => done(tools.phone_tap({ selector: asTarget(target), ...timeout(o), ...irreversible(o) })),
    longTap: (target, o) => done(tools.phone_longTap({ selector: asTarget(target), ...(o && o.duration !== undefined ? { duration: o.duration } : {}), ...timeout(o) })),
    type: (target, text, o) => done(tools.phone_type({ selector: asTarget(target), text: String(text), ...timeout(o) })),
    press: (key, targetOrOpts, o) => {
      if (targetOrOpts === undefined) {
        return done(tools.phone_press({ key: String(key), ...timeout(o), ...irreversible(o) }));
      }
      if (o === undefined && isPressOpts(targetOrOpts)) {
        return done(tools.phone_press({ key: String(key), ...timeout(targetOrOpts), ...irreversible(targetOrOpts) }));
      }
      return done(tools.phone_press({ key: String(key), selector: asTarget(targetOrOpts), ...timeout(o), ...irreversible(o) }));
    },
    back: () => done(tools.phone_back({})),
    home: () => done(tools.phone_home({})),
    scroll: (direction, o) => {
      if (o !== undefined && (!o || typeof o !== "object" || Object.keys(o).length > 0)) {
        throw missing("phone.scroll options");
      }
      return done(tools.phone_scroll({ direction }));
    },
    swipe,
    open,
    wait: async (msOrTarget, o) => {
      if (typeof msOrTarget === "number") {
        await tools.phone_wait({ ms: msOrTarget });
        return;
      }
      const selector = asTarget(msOrTarget);
      const wantGone = Boolean(o && (o.state === "gone" || o.state === "hidden" || o.state === "detached"));
      if (selector && typeof selector === "object" && typeof selector.ref === "string") {
        const { visible } = await tools.phone_visible({ selector });
        if (visible === wantGone) {
          throw new Error("TimeoutError: wait: " + selector.ref + " is " + (visible ? "visible" : "not visible") + " (wanted " + (wantGone ? "gone" : "visible") + ")");
        }
        return;
      }
      await tools.phone_wait({
        selector,
        state: wantGone ? "gone" : "visible",
        ...(o && o.scroll === true ? { scroll: true } : {}),
        ...timeout(o),
      });
    },
    text: async (target) => (await tools.phone_text({ selector: asTarget(target) })).text,
    visible: async (target) => (await tools.phone_visible({ selector: asTarget(target) })).visible,
    count: async (target) => (await tools.phone_count({ selector: asTarget(target) })).count,
    scrape: (url, o) => tools.phone_scrape({ ...(o || {}), url: String(url) }),
    crawl: (o) => tools.phone_crawl(o || {}),
  });
})();`.replace(/\n\s*/g, " ");

export function withDeviceScriptPrelude(code: string, timeoutMs: number): string {
  const timed = withScriptDeadline(code, timeoutMs);
  const nl = timed.indexOf("\n");
  const body = nl === -1 ? "" : timed.slice(nl + 1);
  return `${nl === -1 ? timed : timed.slice(0, nl)}\n${AGENT_PHONE_PRELUDE} {\n${body}\n}`;
}

const DEVICE_PROGRESS = Type.Object({}, { additionalProperties: true });

const SelectorSchema = Type.Object({
  ref: Type.Optional(Type.String()),
  seq: Type.Optional(Type.Number()),
  text: Type.Optional(Type.String()),
  desc: Type.Optional(Type.String()),
  res: Type.Optional(Type.String()),
  describe: Type.Optional(Type.String()),
}, { description: "Exactly one of ref (with optional seq), text, desc, res or describe." });
const QUERY_SELECTOR_FIELDS: Record<string, TSchema> = {
  selector: Type.Optional(SelectorSchema),
  ref: Type.Optional(Type.String()),
  seq: Type.Optional(Type.Number()),
  text: Type.Optional(Type.String()),
  desc: Type.Optional(Type.String()),
  res: Type.Optional(Type.String()),
  describe: Type.Optional(Type.String()),
};
const PointSchema = Type.Object({ x: Type.Number(), y: Type.Number() });
const TargetSchema = Type.Union([SelectorSchema, PointSchema]);
const IRREVERSIBLE_FIELD = Type.Optional(Type.Boolean({
  description: "Set true when this action sends a message, publishes a post, shares, or confirms a payment in any language.",
}));
const OkSchema = Type.Object({ ok: Type.Literal(true) });
const MAP_OPTION_FIELDS: Record<string, TSchema> = {
  levels: Type.Optional(Type.Number()),
  rows: Type.Optional(Type.Object({
    contains: Type.Optional(Type.Union([Type.String(), Type.Array(Type.String())])),
    checked: Type.Optional(Type.Boolean()),
    repeated: Type.Optional(Type.Boolean()),
  })),
  max_items: Type.Optional(Type.Number()),
  pagination: Type.Optional(Type.Boolean()),
  continueFrom: Type.Optional(Type.String()),
  resume: Type.Optional(Type.Union([Type.Literal("continue"), Type.Literal("startOver"), Type.Literal("goto")])),
  haltOnInterruption: Type.Optional(Type.Boolean()),
};
const MapSchema = Type.Object({
  count: Type.Optional(Type.Number()),
  end_proven: Type.Optional(Type.Boolean()),
  next: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  pages: Type.Array(Type.Object({
    page: Type.Number(),
    items: Type.Array(Type.Object({
      id: Type.Optional(Type.String()),
      pos: Type.Number(),
      text: Type.String(),
      handle: Type.Optional(Type.String()),
      details: Type.Optional(Type.String()),
    })),
  })),
}, { additionalProperties: true });

const SCRAPE_FIELDS: Record<string, TSchema> = {
  url: Type.String({ description: "app://<app>/<step>/<step>, or an http(s) address (Android)." }),
  maxScreens: Type.Optional(Type.Number()),
  app: Type.Optional(Type.String()),
  haltOnInterruption: Type.Optional(Type.Boolean()),
  freshLaunch: Type.Optional(Type.Boolean()),
};
const ScrapeSchema = Type.Object({
  url: Type.String(),
  title: Type.String(),
  markdown: Type.String(),
  screensRead: Type.Number(),
  reachedEnd: Type.Boolean(),
});

/** Every phone verb a script calls. The screen read is the session's own `phone_snapshot` tool, registered once. */
export const DEVICE_TOOL_NAMES = [
  "phone_tap", "phone_longTap", "phone_type", "phone_wait", "phone_goto", "phone_crawl", "phone_scrape",
  "phone_open", "phone_scroll", "phone_swipe", "phone_back", "phone_home", "phone_press", "phone_text", "phone_visible", "phone_count",
  "phone_screenshot",
] as const;

/** A result's own text, redacted and capped, then the screen the call left. */
function formatDeviceText(
  text: string, egress: Pick<Egress, "project">, screen: string | null, heading: string, cap = DEVICE_MAX_CHARS,
): string {
  let own = text;
  if (own.length > cap) {
    const mark = `\n(result cut at ${cap} characters)`;
    own = `${egress.project(own).slice(0, cap - mark.length)}${mark}`;
  }
  return screen === null ? own : `${own}\n\n${heading}\n${screen}`;
}

/** The keys map_app keeps for the run view and no script needs. */
const MAP_DIAGNOSTIC_KEYS: ReadonlySet<string> = new Set(["checker_log", "debug", "walk_trace", "visit_order", "item_at", "new_pages"]);

/** What `device_crawl` resolves to: map_app's details less the run view's diagnostics. */
function mapData(details: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(details).filter(([k]) => !MAP_DIAGNOSTIC_KEYS.has(k)));
}

/** The one line a map call logs and counts as (the script gets the map itself). */
function mapLine(map: Record<string, unknown>): string {
  const count = typeof map.count === "number" ? ` ${map.count} row${map.count === 1 ? "" : "s"}` : "";
  const end = map.end_proven === true ? "end proven" : "end not proven";
  const top = map.top_proven === false ? "top not proven, " : "";
  const next = map.next ?? null;
  return `mapped${count} (${top}${end})${next === null ? "" : `, resume at ${String(next)}`}`;
}

const MAP_ROWS_CHARS = DEVICE_MAX_CHARS - 500;

export function mapRowsText(map: Record<string, unknown>): string {
  const pages: unknown[] = Array.isArray(map.pages) ? map.pages : [];
  const rows = pages.flatMap((page) => isRecord(page) && Array.isArray(page.items) ? page.items.filter(isRecord) : []);
  const lines: string[] = [];
  let used = 0;
  for (const row of rows) {
    const did = row.skipped ?? (row.details === undefined ? "" : `opened${row.opened_page ? ` "${row.opened_page}"` : ""}`);
    const base = row.title ?? row.text;
    const label = base !== undefined && base !== null
      ? String(base)
      : typeof row.header === "string"
        ? `[header] ${row.header}`
        : "(unnamed)";
    const line = `${row.pos}. ${label}${did ? `: ${did}` : ""}`;
    if (used + line.length > MAP_ROWS_CHARS) break;
    lines.push(line);
    used += line.length + 1;
  }
  const left = rows.length - lines.length;
  if (left > 0) lines.push(`${left} more row${left === 1 ? " is" : "s are"} left out here; phone_crawl in a script gets every row`);
  const stop = map.end_proven !== true && map.stopped_at !== undefined ? [`stopped at row ${String(map.stopped_at)}: ${String(map.reason)}`] : [];
  return [...lines, ...stop, mapLine(map)].join("\n");
}

/** One device call's outcome: the model-facing line, the value a script receives, and the record it made (actions only). */
export interface DeviceResult<T = Record<string, unknown>> {
  text: string;
  structured?: T;
  call?: DeviceCall;
  screen?: boolean;
  image?: JevImage;
}

const RUN_CURSOR_FALLBACK = "run the next step of the script";

/** Where a tool call sits: its script's run key, or "" for a call the model made directly. */
export const scriptKeyOf = (toolCallId: string): string => {
  const at = toolCallId.indexOf("/");
  return at === -1 ? "" : toolCallId.slice(0, at);
};

/**
 * One run's state: a script's, or the session's default run for a direct device call. Every device action inside it is a nested
 * tool call, so events, recording, metering and every gate are a direct call's.
 */
export class DeviceRun {
  readonly calls: DeviceCall[] = [];
  readonly abort = new AbortController();
  readonly signal = this.abort.signal;
  private tail: Promise<unknown> = Promise.resolve();
  private lastRead: string | null = null;
  private lastReadMutationSeq: number | null = null;
  private actedSinceRead = false;
  private lastEls: DeviceElement[] = [];
  private lastSource: "screen" | "tree";
  private actions = 0;
  private source: "screen" | "tree";
  lastStaleRecovery: DeviceStaleRecovery | null = null;
  private readonly guardedScreen: DeviceHooks["screen"];
  private screen: DeviceHooks["screen"];
  private readonly targeter: ScreenTargeter | null;
  private cursor: NestedProgress["cursor"] = { aim: null, processed: null, last: null, next: RUN_CURSOR_FALLBACK };
  private readonly now: () => number;

  constructor(private readonly hooks: DeviceHooks, readonly key: string, readonly direct: boolean) {
    this.now = hooks.now ?? Date.now;
    this.guardedScreen = hooks.screen
      ? {
          read: (ctx, progress, sig) => this.runConcealed(() => hooks.screen!.read(ctx, progress, sig)),
          names: (sig) => this.runConcealed(() => hooks.screen!.names(sig)),
          fresh: (sig) => this.runConcealed(() => hooks.screen!.fresh(sig)),
          current: () => this.runConcealedSync(() => hooks.screen!.current()),
        }
      : undefined;
    this.screen = hooks.readsScreen ? undefined : this.guardedScreen;
    this.targeter = this.guardedScreen ? createScreenTargeter(this.targetHost(this.guardedScreen)) : null;
    this.lastSource = this.screen ? "screen" : "tree";
    this.source = this.lastSource;
  }

  private get listing(): ScreenTargeter | null {
    return this.screen ? this.targeter : null;
  }

  private targetHost(screen: NonNullable<DeviceHooks["screen"]>): ScreenTargetHost {
    return {
      hooks: this.hooks,
      screen,
      now: () => this.now(),
      read: (ctx, signal) => this.readScreen(ctx, signal, false),
      shot: (signal) => untilAborted(this.hooks.shot(), signal),
      adopt: (read) => this.adopt(read),
      walk: (hit, signal, ctx, from, verb) => this.pictureWalk(hit, signal, ctx, from, verb),
      confirm: (verb, el, signal, taken) => this.confirmElement(verb, el, signal, taken),
      current: () => {
        const cur = this.currentOf("screen");
        return cur && this.lastRead !== null ? { els: cur, text: this.lastRead } : null;
      },
      pageMove: async (dir, signal, ctx) => {
        const move = await this.pageMove(dir, signal, ctx);
        return { moved: move.moved, text: move.outcome.text };
      },
      tap: async (verb, at, signal, ctx) => { await this.tapAt(verb, at, signal, ctx); },
      hint: async (sel, ctx, signal) => {
        const h = await hintNext(this.ioFor(ctx, signal), sel);
        return h && "next" in h ? h : null;
      },
      visible: (sel, shot, ctx, signal) => visibleOn(this.ioFor(ctx, signal), sel, shot),
      stopped: (verb) => this.stopped(verb),
    };
  }

  get progress(): NestedProgress {
    return { cursor: this.cursor };
  }

  note(progress: unknown): void {
    const cursor = progressCursor(progress);
    const next = typeof cursor?.next === "string" ? cursor.next.trim() : "";
    if (!next) return;
    this.cursor = {
      aim: typeof cursor?.aim === "number" ? cursor.aim : null,
      processed: typeof cursor?.processed === "number" ? cursor.processed : null,
      last: typeof cursor?.last === "string" ? cursor.last : null,
      next,
    };
  }

  freshRead(): void {
    this.lastRead = null;
    this.lastEls = [];
    this.lastReadMutationSeq = null;
  }

  private retireActiveReads(): void {
    this.hooks.engine.invalidate();
    this.freshRead();
    this.hooks.onWait?.();
  }

  signalFor(signal?: AbortSignal): AbortSignal {
    const stop = this.hooks.stopSignal;
    if (signal && stop && stop !== signal) return AbortSignal.any([signal, stop, this.signal]);
    if (signal) return AbortSignal.any([signal, this.signal]);
    if (stop) return AbortSignal.any([stop, this.signal]);
    return this.signal;
  }

  private serial<T>(verb: string, sig: AbortSignal, work: () => Promise<T>): Promise<T> {
    const start = async () => {
      if (sig.aborted) throw this.stopped(verb);
      if (this.hooks.readsScreen) this.screen = (await this.hooks.readsScreen(sig)) ? this.guardedScreen : undefined;
      return work();
    };
    const next = this.tail.then(start, start);
    this.tail = next.catch(() => undefined);
    return next;
  }

  async settle(): Promise<void> {
    this.abort.abort();
    await this.tail;
  }

  private stopped(verb: string): Error {
    return new ScriptStopped(`${verb}: the script has ended or was stopped; nothing more was sent`);
  }

  private runConcealedSync<T>(work: () => T): T {
    const prevDisclosed = this.hooks.engine.disclosedRead;
    try {
      return work();
    } finally {
      if (this.hooks.engine.disclosedRead !== prevDisclosed) this.hooks.engine.concealRefs();
    }
  }

  private async runConcealed<T>(work: () => Promise<T>): Promise<T> {
    const prevDisclosed = this.hooks.engine.disclosedRead;
    try {
      return await work();
    } finally {
      if (this.hooks.engine.disclosedRead !== prevDisclosed) this.hooks.engine.concealRefs();
    }
  }

  private async readScreen(ctx: ExtensionToolContext, sig: AbortSignal, tree = !this.screen): Promise<DeviceRead> {
    this.lastRead = null;
    this.lastReadMutationSeq = null;
    const read = await this.runConcealed(() =>
      tree ? this.hooks.readTree(ctx, this.progress, sig) : this.screen!.read(ctx, this.progress, sig),
    );
    this.lastRead = read.text;
    this.actedSinceRead = false;
    this.lastEls = read.els;
    this.lastSource = tree ? "tree" : "screen";
    this.lastReadMutationSeq = this.hooks.engine.mutationSeq;
    return read;
  }

  noteRead(read: DeviceRead, source: "screen" | "tree"): void {
    const call: DeviceCall = { verb: "snapshot", sel: null, len: null, noul: null, scores: null, by: "none", find_ms: 0, ms: 0, ok: true, source };
    this.calls.push(call);
    this.log(call);
    this.lastRead = read.text;
    this.actedSinceRead = false;
    this.lastEls = read.els;
    this.lastSource = source;
    this.lastReadMutationSeq = this.hooks.engine.mutationSeq;
  }

  private currentOf(source: "screen" | "tree"): DeviceElement[] | undefined {
    return this.lastRead !== null && !this.actedSinceRead && this.lastSource === source && this.lastReadMutationSeq === this.hooks.engine.mutationSeq
      ? this.lastEls
      : undefined;
  }

  private wantsCapture(): boolean {
    return this.direct && !this.screen && !this.hooks.byokScreen;
  }

  private acting(verb: DeviceCall["verb"], sig: AbortSignal): void {
    if (sig.aborted) throw this.stopped(verb);
    if (!this.hooks.mayContinue()) throw new Error(`${verb}: screenshots are briefly unavailable while a secure entry is being requested; nothing was sent`);
    this.actedSinceRead = true;
    this.actions += 1;
  }

  private async pageMove(dir: ScrollDir, sig: AbortSignal, _ctx: ExtensionToolContext, capture = false): Promise<{ moved: boolean; outcome: NestedOutcome }> {
    this.acting("swipe", sig);
    const r = await this.hooks.engine.scroll({ direction: dir, by: "device", capture, raw: true, signal: sig });
    const details = r.details ?? {};
    if (r.ok) {
      return { moved: true, outcome: { ok: true, text: r.screen?.text ?? "", details } };
    }
    if (details.reason === "did_not_move") return { moved: false, outcome: { ok: false, text: r.error ?? "", details } };
    throw new Error(`swipe: the device refused it: ${r.error ?? "swipe failed"}`);
  }

  private ioFor(ctx: ExtensionToolContext, sig: AbortSignal, source: "screen" | "tree" = this.screen ? "screen" : "tree"): ResolveIo {
    const hooks = this.hooks;
    return {
      shot: (fresh) => untilAborted(this.hooks.shot(fresh), sig),
      size: this.hooks.size,
      ask: (purpose, images, qs) => this.hooks.ask(purpose, images, qs, sig),
      screen: { source: this.screen && source === "screen" ? "generated_tree" : "real_tree",
        read: async () => (await this.readScreen(ctx, sig, source === "tree")).els },
      platform: hooks.platform,
      ...(hooks.strictMultiMatch !== undefined ? { strictMultiMatch: hooks.strictMultiMatch } : {}),
      get treeOnly() { return treeOnlyFor(hooks) ? true as const : undefined; },
      get noChecker() { return hooks.readMode !== "tree" && !hasChecker(hooks) ? true as const : undefined; },
      ...(hooks.platform === "android" ? { treeBox: true as const } : {}),
      mayContinue: this.hooks.mayContinue,
      egress: this.hooks.egress,
      signal: sig,
    };
  }

  private pictureWalk(hit: (read: DeviceRead) => boolean, sig: AbortSignal, ctx: ExtensionToolContext,
    from: DeviceRead, verb: DeviceCall["verb"] = "goto"): Promise<{ read: DeviceRead | null; scrolls: number; feed?: string }> {
    return scrollPictures<DeviceRead>({
      from,
      hit,
      move: async (dir) => {
        const move = await this.pageMove(dir, sig, ctx);
        return { moved: move.moved, text: move.outcome.text };
      },
      current: () => {
        const held = this.screen!.current();
        return held ? this.adopt(held) : null;
      },
      read: () => this.readScreen(ctx, sig, false),
      settle: () => this.resolveOrStop(verb, sig, () => this.screen!.fresh(sig)).then((held) => this.adopt(held)),
      same: (a, b) => sameListingTexts(listedWords(a), listedWords(b)),
      feed: (r) => feedHeader(listingLines(r.text), this.hooks.size().height / 2),
      signal: sig,
    });
  }

  private onScreen(el: DeviceElement): boolean {
    const { width, height } = this.hooks.size(), [x, y, w, h] = el.frame;
    return width > 0 && height > 0 && w > 0 && h > 0 && x >= 0 && y >= 0 && x + w <= width && y + h <= height;
  }

  private adopt({ els, text }: { els: DeviceElement[]; text: string }): DeviceRead {
    this.lastRead = text;
    this.lastEls = els;
    this.lastSource = "screen";
    this.actedSinceRead = false;
    this.lastReadMutationSeq = this.hooks.engine.mutationSeq;
    return { els, text };
  }

  private async scrollFor(parsed: Selector, sig: AbortSignal, ctx: ExtensionToolContext,
    el: DeviceElement | null = null, until = Infinity, probe: { failed?: string } = {}, verb?: DeviceCall["verb"]): Promise<{ res: Resolution; scrolls: number }> {
    const io = this.ioFor(ctx, sig);
    let scrolls = 0;
    let res: Resolution = { ...EMPTY, why: "absent" };
    const done = () => ({ res, scrolls });
    const resolveOpts: ResolveOpts = { freshShot: true, ...(verb ? { verb } : {}) };
    const treeScroll = async (dirs: readonly ScrollDir[]) => {
      let prev = JSON.stringify(this.currentOf("tree")?.map((e) => [e.label, e.desc, e.frame]) ?? null);
      for (const dir of dirs) {
        for (let i = 0; i < DEVICE_SCROLL_MAX; i++) {
          sig.throwIfAborted();
          if (this.now() >= until) return done();
          if (!(await this.pageMove(dir, sig, ctx)).moved) break;
          scrolls += 1;
          res = await resolveSelector(io, parsed, resolveOpts);
          sig.throwIfAborted();
          if (res.why === "found" || res.why === "ambiguous" || res.final) return done();
          if (res.why === "error") probe.failed ??= res.error ?? "the screen could not be read";
          const now = JSON.stringify(this.lastEls.map((e) => [e.label, e.desc, e.frame]));
          if (now === prev) break;
          prev = now;
        }
      }
      return done();
    };
    if (io.treeOnly || parsed.index !== undefined || !pollWords(parsed, el, verb, io.platform)) return treeScroll(["down", "up"]);
    const base = await io.shot(true);
    sig.throwIfAborted();
    if ("error" in base) {
      if (io.treeOnly) return treeScroll(["down", "up"]);
      probe.failed = `the screenshot could not be taken (${base.error})`;
      return done();
    }
    let prev = base.data;
    for (const dir of ["down", "up"] as const) {
      for (let i = 0; i < DEVICE_SCROLL_MAX; i++) {
        sig.throwIfAborted();
        if (this.now() >= until) return done();
        if (!(await this.pageMove(dir, sig, ctx)).moved) break;
        scrolls += 1;
        const shot = await io.shot(true);
        sig.throwIfAborted();
        if ("error" in shot) {
          if (!io.treeOnly) {
            probe.failed = `the screenshot could not be taken (${shot.error})`;
            return done();
          }
          res = await resolveSelector(io, parsed, resolveOpts);
          sig.throwIfAborted();
          if (res.why === "found" || res.why === "ambiguous" || res.final) return done();
          return treeScroll(dir === "down" ? ["down", "up"] : ["up"]);
        }
        if (shot.data === prev) break;
        prev = shot.data;
        res = await visibleOn(io, parsed, shot, el, verb);
        sig.throwIfAborted();
        if (res.why === "found") return done();
        if (res.why === "error") probe.failed ??= res.error ?? "the screen checker did not answer";
      }
    }
    return done();
  }

  private priorMatch(sel: Selector, ctx: ExtensionToolContext, sig: AbortSignal): () => Promise<DeviceElement | null> {
    let failedAt = -1;
    return async () => {
      if (sel.kind === "describe" || sel.kind === "text") return null;
      const tree = !this.screen || sel.kind === "res";
      let els = tree ? (this.hooks.currentEls ? this.hooks.currentEls() : this.currentOf("tree")) : this.currentOf("screen");
      if (!els) {
        if (failedAt === this.actions) return null;
        try {
          els = (await this.readScreen(ctx, sig, tree)).els;
        } catch {
          sig.throwIfAborted();
          failedAt = this.actions;
          return null;
        }
      }
      const m = sliderFirst(sel, oneTarget(matchElements(els, sel)), this.hooks.platform);
      if (sel.index !== undefined) {
        const picked = Number.isInteger(sel.index) && sel.index >= 0 ? m[sel.index] : undefined;
        return picked ? (sel.level ? sliderShown(els, picked, this.hooks.size(), this.hooks.platform) : picked) : null;
      }
      if (m.length !== 1) return null;
      return sel.level ? sliderShown(els, m[0]!, this.hooks.size(), this.hooks.platform) : m[0]!;
    };
  }

  private async resolveOrStop<T>(verb: string, sig: AbortSignal, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      if (sig.aborted) throw this.stopped(verb);
      throw e;
    }
  }

  private async resolveAny(sel: Selector, sig: AbortSignal, ctx: ExtensionToolContext, pictures = false, seen?: Resolution, verb?: DeviceCall["verb"]): Promise<Resolution> {
    this.source = "tree";
    const t = seen?.target;
    const seenHints: ResolveOpts = t?.element && t.element.src !== "screen" ? { checked: { el: t.element, res: seen! } }
      : t && t.by === "jev" && Number.isFinite(t.x) && Number.isFinite(t.y) ? { at: { x: t.x, y: t.y }, atNoul: seen!.noul } : {};
    const currentEls = !this.screen && !seen ? this.currentEls() : undefined;
    const hints: ResolveOpts = { ...seenHints, currentEls, ...(verb ? { verb } : {}) };
    if (!this.screen || (sel.kind === "res" && !pictures)) return resolveSelector(this.ioFor(ctx, sig, "tree"), sel, hints);
    const screen = this.screen;
    const io = this.ioFor(ctx, sig, "screen");
    const listed = (r: Resolution) => r.why === "found" && !!r.target?.element;
    const screenOpts: ResolveOpts = verb ? { verb } : {};
    let r = await resolveSelector(io, sel, screenOpts);
    if (!listed(r) && sel.kind !== "text" && (await screen.names(sig))) r = await resolveSelector(io, sel, screenOpts);
    if (listed(r) || pictures) { this.source = "screen"; return r; }
    return resolveSelector(this.ioFor(ctx, sig, "tree"), sel, hints);
  }

  private async waitForTarget(verb: DeviceCall["verb"], parsed: Selector, timeout: number, sig: AbortSignal, ctx: ExtensionToolContext) {
    const t0 = this.now();
    const io = this.ioFor(ctx, sig);
    const placed = await this.resolveOrStop(verb, sig, () => resolveSelector(io, parsed, {
      currentEls: this.currentEls(), shot: () => io.shot(true), verb,
    }));
    if (placed && (placed.why !== "absent" || placed.final)) {
      if (placed.why === "found") this.source = this.screen ? "screen" : "tree";
      return { res: placed, find_ms: this.now() - t0, hit: placed.why === "found", scrolls: 0 };
    }
    const placedMs = this.now() - t0;
    const prior = this.priorMatch(parsed, ctx, sig);
    const polled = await this.resolveOrStop(verb, sig, () => pollResolution(sig,
      { timeout: Math.max(0, timeout - (this.now() - t0)), now: this.now, once: true,
        onSleep: () => { this.retireActiveReads(); },
        hint: async (poll) => hintNext(this.ioFor(ctx, poll), parsed, await prior()),
        scroll: async () => {
          const el = await prior();
          return verb === "fill" && el && this.onScreen(el) ? null : this.scrollFor(parsed, sig, ctx, el, this.now() + timeout, undefined, verb);
        } },
      async (poll) => pollVisible(this.ioFor(ctx, poll), parsed, await prior(), verb), (r) => r.why === "found"));
    polled.find_ms += placedMs;
    if (!polled.hit) return polled;
    const stands = polled.res.target?.by === "tree" || polled.readAfterShot === true;
    if (stands && (polled.res.target?.by === "tree" || polled.res.target?.element?.src !== "screen")) {
      this.source = polled.res.target?.element?.src === "screen" ? "screen" : "tree";
      return polled;
    }
    const t = this.now();
    const res = await this.resolveOrStop(verb, sig, () => this.resolveAny(parsed, sig, ctx, !!this.screen, polled.res, verb));
    return { res, find_ms: polled.find_ms + (this.now() - t), hit: res.why === "found", scrolls: polled.scrolls };
  }

  private textOf(target: DeviceTarget): string {
    const el = target.element ?? namedAt(this.lastEls, target);
    return el ? elementText(el) : "";
  }

  private unresolvedError(res: Resolution, timeout: number | null, message: string, extra: Partial<Pick<DeviceCall, "scrolls">> = {}): Error {
    const device = { noul: res.noul, scores: res.scores, by: res.by, next: res.next, ...extra };
    if (res.why === "ambiguous") return new DeviceScriptError("AmbiguousError", message, device);
    if (res.why === "hint" || (res.why === "absent" && timeout === null)) return new DeviceScriptError("NotFoundError", message, device);
    if (res.why === "absent" && timeout !== null) return new DeviceScriptError("TimeoutError", message, device);
    return new DeviceCallError(message, device);
  }

  private async tapAt(verb: DeviceCall["verb"], target: { x: number; y: number }, sig: AbortSignal, _ctx: ExtensionToolContext,
    extra: Record<string, unknown> = {}, label = "", fallbackLabel = "", indexedElement?: DeviceElement | null): Promise<InteractLocateRecord | undefined> {
    this.acting(verb, sig);
    const holdMs = typeof extra.hold_ms === "number" ? extra.hold_ms : undefined;
    const capture = extra.capture === true;
    const irreversible = extra.irreversible === true ? { irreversible: true } : {};
    const targetLabel = label || fallbackLabel || undefined;
    const run = () => indexedElement?.index != null
      ? holdMs !== undefined
        ? this.hooks.engine.longTap({ element: indexedElement, durationMs: holdMs, raw: false, capture, signal: sig })
        : this.hooks.engine.tap({ element: indexedElement, ...irreversible, raw: false, capture, signal: sig })
      : holdMs !== undefined
        ? this.hooks.engine.longTap({ x: Math.round(target.x), y: Math.round(target.y), durationMs: holdMs, raw: true, capture, signal: sig })
        : this.hooks.engine.tap({ x: Math.round(target.x), y: Math.round(target.y), ...irreversible, raw: true, capture, signal: sig });
    const r = this.hooks.withDispatchContext && targetLabel
      ? await this.hooks.withDispatchContext({ targetLabel }, run)
      : await run();
    if (!r.ok) {
      if (r.staleRef) {
        throw this.staleRefError(r);
      }
      throw new Error(`${verb}: the device refused the tap: ${r.error ?? "tap failed"}`);
    }
    return r.located;
  }

  private currentEls(): DeviceElement[] | undefined {
    return this.screen ? this.currentOf("screen") : this.hooks.currentEls ? this.hooks.currentEls() : this.currentOf("tree");
  }

  private elementAt(p: { x: number; y: number }, els = this.currentEls()): DeviceElement | null {
    if (!els) return null;
    const { width, height } = this.hooks.size();
    const max = width * height * DEVICE_CONTAINER_SHARE;
    return namedAt(max > 0 ? els.filter((e) => area(e.frame) <= max) : els, p);
  }

  private async confirmStep(
    el: DeviceElement,
    sig: AbortSignal,
    els?: readonly DeviceElement[],
  ): Promise<{ agree: boolean; named: number | null; at: { x: number; y: number } }> {
    const f = await this.confirmElement("goto", el, sig, undefined, els);
    return { agree: f.verdict === "found", named: f.noul, at: { x: f.x, y: f.y } };
  }

  private async confirmElement(
    verb: DeviceCall["verb"],
    el: DeviceElement,
    sig: AbortSignal,
    taken?: Promise<Shot>,
    els: readonly DeviceElement[] | undefined = this.currentEls(),
  ): Promise<Located> {
    const fb = await locateElement(
      {
        ask: (purpose, images, qs) => this.hooks.ask(purpose, images, qs, sig),
        size: this.hooks.size,
        mayContinue: this.hooks.mayContinue,
        ...(treeOnlyFor(this.hooks) ? { treeOnly: true as const } : {}),
        ...(this.hooks.platform === "android" ? { treeBox: true as const } : {}),
      },
      el,
      `device: ${verb}`,
      () => taken ?? untilAborted(this.hooks.shot(true), sig),
      els,
    );
    if ("error" in fb) {
      if (treeOnlyFor(this.hooks) && this.hooks.mayContinue()) {
        return { verdict: "found", ...centre(el.frame), w: el.frame[2], h: el.frame[3], by: "tree", noul: null, confidence: null };
      }
      throw new Error(`${verb}: ${fb.error}; nothing was tapped`);
    }
    return fb;
  }

  private async pointElement(verb: DeviceCall["verb"], p: { x: number; y: number }, sig: AbortSignal, ctx: ExtensionToolContext):
    Promise<{ el: DeviceElement | null; fb: Confirmation | Located | null }> {
    if (this.hooks.byokScreen) return { el: null, fb: null };
    const priorEls = this.currentEls();
    const prior = this.elementAt(p, priorEls);
    if (this.screen) {
      return {
        el: prior,
        fb: prior && sliderLike(prior)
          ? await this.confirmElement(verb, prior, sig, undefined, priorEls)
          : prior && { verdict: "found", noul: null },
      };
    }
    if (this.direct || priorEls) return { el: prior, fb: prior && { verdict: "found", noul: null } };
    const els = (await this.readScreen(ctx, sig)).els;
    const el = this.elementAt(p, els);
    return { el, fb: el && { verdict: "found", noul: null } };
  }

  private async resolveAndTap(verb: "tap" | "longTap" | "fill", parsed: Selector, timeout: number, hold: number | null,
    sig: AbortSignal, ctx: ExtensionToolContext, capture?: boolean, irreversible?: boolean) {
    const hit = await this.resolveTarget(verb, parsed, timeout, sig, ctx);
    const located = await this.tapAt(verb, hit.target, sig, ctx, {
      ...(hold === null ? {} : { hold_ms: hold }),
      ...(capture ? { capture } : {}),
      ...(irreversible ? { irreversible: true } : {}),
    }, tapGateTarget(parsed, hit.target.element),
      tapGateFallback(parsed, hit.target.element), hit.target.by === "tree" && hit.noul === null ? hit.target.element : undefined);
    if (located?.by === "checker") {
      hit.target = { ...hit.target, x: located.x, y: located.y, by: "jev" };
      hit.noul = located.noul;
    }
    return hit;
  }

  private async resolveTarget(verb: "tap" | "longTap" | "fill", parsed: Selector, timeout: number, sig: AbortSignal, ctx: ExtensionToolContext) {
    const listing = this.listing;
    if (listing && parsed.kind !== "describe") {
      const hit = await listing.target(verb, parsed, timeout, sig, ctx);
      if (hit) {
        this.source = hit.target.element?.src === "screen" ? "screen" : "tree";
        return { target: hit.target, find_ms: hit.find_ms, noul: hit.noul, scores: null, scrolls: hit.scrolls, source: this.source };
      }
    }
    const polled = await this.waitForTarget(verb, parsed, timeout, sig, ctx);
    const target = polled.res.target;
    if (!polled.hit || !target) {
      const waited = polled.res.final ? null : timeout;
      throw this.unresolvedError(polled.res, waited, unresolvedMessage(verb, polled.res, waited, treeOnlyFor(this.hooks)),
        { scrolls: polled.scrolls || undefined });
    }
    return { target, find_ms: polled.find_ms, noul: polled.res.noul, scores: polled.res.scores, scrolls: polled.scrolls, source: this.source };
  }

  private async setSlider(slider: DeviceElement & { range: SliderRange }, level: number, asked: string, sig: AbortSignal,
    ctx: ExtensionToolContext): Promise<string> {
    if (!hasValidFrame(slider.frame) || !shownOn(slider, this.hooks.size())) {
      throw new Error(`fill: ${elementName(slider)} has no usable bounds on this screen; nothing was moved`);
    }
    const { min, max } = slider.range, span = max - min;
    const fmt = (n: number) => String(Number(n.toFixed(2)));
    const range = `${fmt(min)}–${fmt(max)}`;
    if (level < min || level > max) throw new Error(`fill: ${asked} is outside the slider's range ${range}; nothing was moved`);
    const [left, top, w, h] = slider.frame, y = Math.round(top + h / 2);
    const xAt = (share: number) => Math.round(Math.min(left + w - 1, Math.max(left + 1, left + share * w)));
    const readBack = async () => {
      const els = (await this.readScreen(ctx, sig, true)).els;
      const same = els.find((e) => e.range && e.frame.every((v, i) => v === slider.frame[i]))
        ?? els.find((e) => e.range && holds(e.frame, { x: left + w / 2, y }));
      if (!same?.range) throw new Error(`fill: the slider was tapped at (${xAt((level - min) / span)}, ${y}) but is no longer on the screen`);
      return same.range.current;
    };
    let x = xAt((level - min) / span);
    await this.tapAt("fill", { x, y }, sig, ctx);
    let now = await readBack(), moves = 1;
    const slack = sliderSlack(slider.range);
    if (Math.abs(now - level) > slack) {
      if (now === slider.range.current) {
        this.acting("fill", sig);
        const r = await this.hooks.engine.swipe({ startX: xAt((now - min) / span), startY: y, endX: x, endY: y, raw: true, capture: false, signal: sig });
        if (!r.ok) throw new Error(`fill: the slider did not move on a tap, and the device refused the drag: ${r.error ?? "swipe failed"}`);
      } else {
        x = xAt((x - left) / w + (level - now) / span);
        await this.tapAt("fill", { x, y }, sig, ctx);
      }
      now = await readBack();
      moves = 2;
    }
    const where = `${fmt(now)} (range ${range}; asked ${asked})`;
    return Math.abs(now - level) <= slack
      ? `set the slider to ${where} in ${moves} move${moves === 1 ? "" : "s"}${withinSlack(fmt(slack))}`
      : `the slider reads ${where} after ${moves} moves; it did not reach ${fmt(level)}`;
  }

  private async sliderLook(noun: string, keys: readonly SliderQ[], el: DeviceElement | null, els: readonly DeviceElement[],
    track: SliderBar | null, sig: AbortSignal, ctx: ExtensionToolContext): Promise<SliderSeen> {
    const io = this.ioFor(ctx, sig);
    const after = track ? "the slider stays where the last drag put it" : "nothing was moved";
    const shot = await this.resolveOrStop("fill", sig, () => io.shot(true));
    if ("error" in shot) throw new Error(`fill: the screenshot could not be taken (${shot.error}); ${after}`);
    const { width: W, height: H } = tapSize(shot, () => io.size());
    const end = (side: string, where: string) =>
      `the very ${side} end of ${noun}'s track: a small box on the point where the track ${where} (a knob may sit on it), not the whole track`;
    const labelPrompt = (k: LabelKey) =>
      k === "label" ? `the printed number or value text showing ${noun}'s current level`
        : k === "loLabel" ? `the printed minimum number or price text (the lower bound) near ${noun}`
        : `the printed maximum number or price text (the upper bound) near ${noun}`;
    const said: Record<SliderQ, JevQuestion> = {
      start: { type: "box", instructions: end("left", "begins") },
      end: { type: "box", instructions: end("right", "ends") },
      is: { type: "noul", instructions: `Is ${noun}, with a knob to drag, on this screen?` },
      count: { type: "choice", instructions: `How many knobs (thumbs) to drag does ${noun} have?`,
        criteria: { one: "one knob", two: "two knobs: one sets its low end, the other its high end" } },
      knob: { type: "box", instructions: `the round knob (thumb) on ${noun}` },
      lo: { type: "box", instructions: `the left knob (thumb) on ${noun}, the one that sets its low end` },
      hi: { type: "box", instructions: `the right knob (thumb) on ${noun}, the one that sets its high end` },
      label: { type: "box", instructions: labelPrompt("label") },
      loLabel: { type: "box", instructions: labelPrompt("loLabel") },
      hiLabel: { type: "box", instructions: labelPrompt("hiLabel") },
    };
    let a: Record<string, JevAnswer>;
    try {
      a = await io.ask("device: slider", { screen: { data: shot.data, mimeType: shot.mimeType } }, Object.fromEntries(keys.map((k) => [k, said[k]])));
    } catch (e) {
      if (sig.aborted) throw this.stopped("fill");
      throw new Error(`fill: the screen checker did not answer (${e instanceof Error ? e.message : String(e)}); ${after}`);
    }
    const seenBox = (k: SliderQ) => {
      const r = a[k], b = r?.box, p = typeof r?.confidence === "number" ? r.confidence : null;
      return b && [b.left, b.right, b.top, b.bottom].every((v) => typeof v === "number" && Number.isFinite(v))
        ? { left: b.left! * W, right: b.right! * W, top: b.top! * H, bottom: b.bottom! * H, p } : null;
    };
    const box = (k: SliderQ, floor: number) => {
      const b = seenBox(k);
      return b && (b.p ?? 0) >= floor ? b : null;
    };
    let bar = track, ends = "";
    if (!track) {
      const s = box("start", 0), e = box("end", 0);
      const tell = (n: string, b: typeof s) => (b ? `${n} box x ${Math.round(b.left)}–${Math.round(b.right)}${b.p === null ? "" : ` (p ${b.p.toFixed(2)})`}` : `no ${n} box`);
      ends = `${tell("start", s)}, ${tell("end", e)}`;
      const sx = s ? (s.left + s.right) / 2 : NaN, ex = e ? (e.left + e.right) / 2 : NaN;
      const f = el && hasValidFrame(el.frame) && shownOn(el, { width: W, height: H }) ? el.frame : null;
      if (s && e && sx < e.left && ex > s.right) {
        const L = f ? Math.max(sx, f[0]) : sx, R = f ? Math.min(ex, f[0] + f[2]) : ex;
        if (R - L >= 16) {
          bar = { L, R, y: f ? f[1] + f[3] / 2 : (s.top + s.bottom + e.top + e.bottom) / 4, h: f ? f[3] : (s.bottom - s.top + e.bottom - e.top) / 2 };
        }
      }
    }
    type SeenBox = NonNullable<ReturnType<typeof seenBox>>;
    const px = (b: SeenBox | null) =>
      b && { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom), p: b.p };
    const knobs: Partial<Record<KnobKey, Knob>> = {};
    const verdicts: Partial<Record<KnobKey, string>> = {};
    const place = (k: KnobKey, b: SeenBox | null): string | null => {
      const w = b ? b.right - b.left : 0, x = b ? (b.left + b.right) / 2 : 0;
      const miss = !b ? "no box" : (b.p ?? 0) < BOX_TH ? `score under ${BOX_TH}` : !bar ? "no bar"
        : b.top > bar.y || b.bottom < bar.y ? "off the bar's line" : x < bar.L - w || x > bar.R + w ? "past a bar end by more than its width"
        : w > (bar.R - bar.L) / 2 ? "wider than half the bar" : null;
      if (!miss && bar) knobs[k] = { x, y: bar.y, w };
      return miss;
    };
    const knobKeys = (["knob", "lo", "hi"] as const).filter((k) => keys.includes(k));
    for (const k of knobKeys) verdicts[k] = place(k, seenBox(k)) ?? "on the bar";
    const is = typeof a.is?.noul === "number" ? a.is.noul : null, count = typeof a.count?.choice === "string" ? a.count.choice : null;
    if (count !== "one" && knobs.lo && knobs.hi) {
      const issues = knobPairIssues(knobs.lo, knobs.hi);
      for (const k of (["lo", "hi"] as const)) {
        const why = issues[k];
        if (!why) continue;
        delete knobs[k];
        verdicts[k] = why;
      }
    }
    const settled = (!keys.includes("is") || (is !== null && is >= JEV_YES)) && (!keys.includes("count") || count !== null);
    const redo = settled ? knobKeys.filter((k) => !knobs[k] && (k === "knob" ? count !== "two" : count !== "one")) : [];
    const unmapCrop = (r: { width: number; height: number; mapPoint(x: number, y: number): readonly [number, number] }) => {
      const [x0, y0] = r.mapPoint(0, 0), [x1, y1] = r.mapPoint(1, 1);
      const sx = (v: number) => (v * r.width - x0) / (x1 - x0), sy = (v: number) => (v * r.height - y0) / (y1 - y0);
      return (q: JevAnswer | undefined): SeenBox | null => {
        const b = q?.box, p = typeof q?.confidence === "number" ? q.confidence : null;
        return b && [b.left, b.right, b.top, b.bottom].every((v) => typeof v === "number" && Number.isFinite(v))
          ? { left: sx(b.left!), right: sx(b.right!), top: sy(b.top!), bottom: sy(b.bottom!), p } : null;
      };
    };
    const crops: Array<Record<string, unknown>> = [];
    const askCrop = async (targets: readonly KnobKey[]) => {
      if (!bar) return;
      const twinWidths = targets.includes("knob") ? [] : [knobs.lo, knobs.hi].flatMap((n) => (n ? [n.w] : []));
      const kw = Math.max(0, ...twinWidths) || Math.max(bar.h, (bar.R - bar.L) / 8);
      const padY = Math.max(2 * bar.h, 2 * kw);
      const fullL = Math.max(0, bar.L - kw), fullR = Math.min(W, bar.R + kw);
      let left = fullL, right = fullR;
      if (targets.length === 1 && targets[0] === "hi" && knobs.lo) {
        const l = Math.max(0, knobs.lo.x + knobs.lo.w / 2);
        if (fullR - l >= Math.max(16, kw)) left = l;
      } else if (targets.length === 1 && targets[0] === "lo" && knobs.hi) {
        const r = Math.min(W, knobs.hi.x - knobs.hi.w / 2);
        if (r - fullL >= Math.max(16, kw)) right = r;
      }
      const sideExcluded = left > fullL || right < fullR;
      const rect = { left, top: Math.max(0, bar.y - padY), right, bottom: Math.min(H, bar.y + padY) };
      const handle = (k: KnobKey) =>
        k === "knob" || sideExcluded ? `the round handle on ${noun}` : `the ${k === "hi" ? "right (high)" : "left (low)"} round handle on ${noun}`;
      const qs: Record<string, JevQuestion> = Object.fromEntries(targets.flatMap((k): Array<[string, JevQuestion]> => [
        [`has_${k}`, { type: "noul", instructions: `Does this image show ${handle(k)}?` }],
        [k, { type: "box", instructions: handle(k) }],
      ]));
      const entry: Record<string, unknown> = {
        rect: { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom) },
        asked: Object.fromEntries(Object.entries(qs).map(([k, q]) => [k, q.instructions])),
      };
      crops.push(entry);
      const cut = await cutRegions({ data: shot.data, mimeType: shot.mimeType }, { crop: rect }, { width: W, height: H }, () => !sig.aborted);
      if (cut === "blocked" && sig.aborted) throw this.stopped("fill");
      const r = cut !== "blocked" && !("error" in cut) ? cut.regions.crop : undefined;
      let ca: Record<string, JevAnswer> | null = null;
      if (!r) entry.error = "the bar's row could not be cut from the screenshot";
      else {
        try {
          ca = await io.ask("device: slider knob crop", { crop: r.image }, qs);
        } catch (e) {
          if (sig.aborted) throw this.stopped("fill");
          entry.error = `the screen checker did not answer (${e instanceof Error ? e.message : String(e)})`;
        }
      }
      if (!r || !ca) return;
      const toScreen = unmapCrop(r);
      const has: Partial<Record<KnobKey, number | null>> = {};
      const boxes: Record<string, ReturnType<typeof px>> = {}, found: Record<string, string> = {};
      for (const k of targets) {
        const hk = ca[`has_${k}`]?.noul;
        const h = typeof hk === "number" && Number.isFinite(hk) ? hk : null;
        has[k] = h;
        const cb = toScreen(ca[k]);
        boxes[k] = px(cb);
        const miss = h === null || h < JEV_YES
          ? `no handle visible on crop${h === null ? "" : ` (p ${h.toFixed(2)})`}`
          : place(k, cb);
        found[k] = miss ?? "on the bar";
      }
      if (!targets.includes("knob") && knobs.lo && knobs.hi) {
        const issues = knobPairIssues(knobs.lo, knobs.hi);
        if (targets.includes("lo") && targets.includes("hi")) {
          for (const k of (["lo", "hi"] as const)) {
            const why = issues[k];
            if (!why) continue;
            delete knobs[k];
            found[k] = why;
          }
        } else if (issues.lo || issues.hi) {
          for (const k of targets) {
            if (k === "knob") continue;
            delete knobs[k];
            found[k] = issues[k] ?? "overlaps the other knob";
          }
        }
      }
      for (const k of targets) verdicts[k] = `${verdicts[k]}; on the crop: ${found[k]}`;
      entry.has = has;
      entry.boxes = boxes;
      entry.knobs = found;
    };
    if (bar && redo.length) {
      await askCrop(redo);
      if (redo.includes("lo") && redo.includes("hi")) {
        const rest = (["lo", "hi"] as const).filter((k) => !knobs[k]);
        if (rest.length === 1) await askCrop(rest);
      }
    }
    const labels: Partial<Record<LabelKey, string>> = {};
    const labelKeys = (["label", "loLabel", "hiLabel"] as const).filter((k) => keys.includes(k));
    const buildLabelEls = (base: readonly DeviceElement[]): readonly DeviceElement[] => {
      const rawTree = this.hooks.currentTree();
      if (!rawTree) return base;
      const extra: DeviceElement[] = [];
      for (const n of parseTree(rawTree).nodes) {
        if (n.index !== null || !n.b) continue;
        const [x1, y1, x2, y2] = n.b;
        if (x2 <= x1 || y2 <= y1) continue;
        const text = n.text || n.label || "";
        if (!text.trim()) continue;
        extra.push({
          index: -1,
          label: text,
          desc: n.label ?? "",
          ident: n.rid,
          cls: n.cls,
          frame: [x1, y1, x2 - x1, y2 - y1],
        });
      }
      return extra.length > 0 ? [...base, ...extra] : base;
    };
    const resolveFullLabels = () => {
      for (const k of labelKeys) {
        const b = box(k, BOX_TH);
        const t = b ? labelForBox(b, labelEls, k) : undefined;
        if (t !== undefined) labels[k] = t;
        else delete labels[k];
      }
    };
    let labelEls: readonly DeviceElement[] = labelKeys.length > 0 ? buildLabelEls(els) : els;
    resolveFullLabels();
    const pairLabels = count !== "one" && labelKeys.includes("loLabel") && labelKeys.includes("hiLabel");
    const computeRedoLabels = () => {
      if (!bar || !settled) return [];
      const pairEnds = pairLabels ? labelsEnds(labels) : null;
      const pairBad = pairLabels && (!pairEnds || pairEnds.n[0] >= pairEnds.n[1]);
      return labelKeys.filter((k) => {
        if (k === "label" ? count === "two" : count === "one") return false;
        const text = labels[k];
        if (text === undefined || !isLevelText(text)) return true;
        if (pairBad && (k === "loLabel" || k === "hiLabel")) return true;
        return false;
      });
    };
    let redoLabels = computeRedoLabels();
    if (bar && settled && labelKeys.length > 0 && redoLabels.length > 0) {
      let fresh: DeviceRead | null = null;
      try {
        fresh = await this.readScreen(ctx, sig);
      } catch {
        if (sig.aborted) throw this.stopped("fill");
      }
      if (sig.aborted) throw this.stopped("fill");
      if (fresh) {
        labelEls = buildLabelEls(fresh.els);
        resolveFullLabels();
        redoLabels = computeRedoLabels();
      }
    }
    let labelCrop: Record<string, unknown> | undefined;
    if (bar && redoLabels.length && labelEls.length > 0) {
      const knobWidths = [knobs.knob, knobs.lo, knobs.hi].flatMap((n) => (n ? [n.w] : []));
      const kw = Math.max(0, ...knobWidths) || Math.max(bar.h, (bar.R - bar.L) / 8);
      const rect = {
        left: Math.max(0, bar.L - kw),
        top: Math.max(0, bar.y - Math.max(3 * kw, 220)),
        right: Math.min(W, bar.R + kw),
        bottom: Math.min(H, bar.y + kw),
      };
      const qs: Record<string, JevQuestion> = Object.fromEntries(redoLabels.flatMap((k): Array<[string, JevQuestion]> => [
        [`has_${k}`, { type: "noul", instructions: `Does this image show ${labelPrompt(k)}?` }],
        [k, { type: "box", instructions: labelPrompt(k) }],
      ]));
      labelCrop = {
        rect: { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom) },
        asked: Object.fromEntries(Object.entries(qs).map(([k, q]) => [k, q.instructions])),
      };
      const cut = await cutRegions({ data: shot.data, mimeType: shot.mimeType }, { crop: rect }, { width: W, height: H }, () => !sig.aborted);
      if (cut === "blocked" && sig.aborted) throw this.stopped("fill");
      const r = cut !== "blocked" && !("error" in cut) ? cut.regions.crop : undefined;
      let ca: Record<string, JevAnswer> | null = null;
      if (!r) labelCrop.error = "the slider label strip could not be cut from the screenshot";
      else {
        try {
          ca = await io.ask("device: slider label crop", { crop: r.image }, qs);
        } catch (e) {
          if (sig.aborted) throw this.stopped("fill");
          labelCrop.error = `the screen checker did not answer (${e instanceof Error ? e.message : String(e)})`;
        }
      }
      if (r && ca) {
        const toScreen = unmapCrop(r);
        const has: Partial<Record<LabelKey, number | null>> = {};
        const boxes: Record<string, ReturnType<typeof px>> = {};
        const resolved: Partial<Record<LabelKey, string>> = {};
        for (const k of redoLabels) {
          const hk = ca[`has_${k}`]?.noul;
          const h = typeof hk === "number" && Number.isFinite(hk) ? hk : null;
          has[k] = h;
          const cb = toScreen(ca[k]);
          boxes[k] = px(cb);
          if (h !== null && h >= JEV_YES && cb && (cb.p ?? 0) >= BOX_TH) {
            const t = labelForBox(cb, labelEls, k);
            if (t !== undefined) {
              resolved[k] = t;
              if (isLevelText(t) || labels[k] === undefined || !isLevelText(labels[k]!)) labels[k] = t;
            }
          }
        }
        labelCrop.has = has;
        labelCrop.boxes = boxes;
        labelCrop.labels = resolved;
      }
    }
    console.error(`[slider] ${JSON.stringify({
      session_id: this.hooks.sessionId,
      boxes: Object.fromEntries(keys.filter((k) => k !== "is" && k !== "count").map((k) => [k, px(seenBox(k))])),
      bar: bar && { L: Math.round(bar.L), R: Math.round(bar.R), y: Math.round(bar.y) },
      knobs: verdicts,
      ...(crops.length === 1 ? { crop: crops[0] } : crops.length > 1 ? { crops } : {}),
      ...(labelCrop ? { labelCrop } : {}),
      labels,
    })}`);
    return { is, count, bar, ends, knobs, labels };
  }

  private async setScreenSlider(el: DeviceElement | null, sel: Selector, asked: string, els: readonly DeviceElement[], sig: AbortSignal,
    ctx: ExtensionToolContext, at: { x: number; y: number }, labelEl: DeviceElement | null = null, inferred = false): Promise<string | null> {
    const pair = LEVEL_PAIR.exec(asked), one = pair ? null : LEVEL.exec(asked);
    const noun = sliderNoun(el, sel, labelEl);
    if (treeOnlyFor(this.hooks)) {
      if (!el) return null;
      throw new Error(`fill: ${noun} has no range in the tree, and the screen cannot be seen now to find its bar; nothing was moved`);
    }
    const twins = !!el && hasValidFrame(el.frame) && els.filter((e) => sliderLike(e) && e.frame.every((v, i) => Math.abs(v - el.frame[i]) <= 2)).length >= 2;
    const side = pair ? null : handleSide([el?.ident, el?.desc, el?.label, sel.value]);
    if (twins && !pair && !side) {
      throw new Error(`fill: ${noun} is one of two knobs on one bar, and its id and label don't say which (lower/upper, min/max); ` +
        `give both ends (e.g. "20%-80%"); nothing was moved`);
    }
    const byLevel = pair ? !pair[2] && !pair[4] : !one![2];
    const own0 = ownLevel(els, el);
    const sideLabel: LabelKey | null = side === "lo" ? "loLabel" : side === "hi" ? "hiLabel" : null;
    const labelKeys: LabelKey[] = !byLevel || (!pair && own0) ? [] : pair ? ["loLabel", "hiLabel"] : sideLabel ? ["label", "loLabel", "hiLabel"] : ["label"];
    const knobKeys: KnobKey[] = pair ? ["lo", "hi"] : side ? ["knob", "lo", "hi"] : ["knob"];
    const ask = () => this.sliderLook(noun, ["start", "end", "is", "count", ...knobKeys, ...labelKeys], el, els, null, sig, ctx);
    const first = el ? await ask() : await ask().catch((e) => { if (sig.aborted) throw e; return null; });
    const p = first?.is ?? null;
    if (!el && !(p !== null && p >= JEV_YES)) return null;
    if (!first || !(p !== null && p >= JEV_YES)) {
      throw new Error(`fill: the screen checker does not see ${noun} with a knob to drag on the screen${p === null ? "" : ` (p ${p.toFixed(2)})`}; ` +
        "nothing was moved");
    }
    const bar = first.bar;
    if (!el) {
      if (!bar || Math.abs(at.y - bar.y) > Math.max(bar.h * 2, 48)) return null;
      const candidate = (s: DeviceElement) => hasValidFrame(s.frame) && (sliderLike(s) || isField(s, this.hooks.platform));
      const own = labelEl ?? els.filter((e) => hasValidFrame(e.frame) && holds(e.frame, at)).sort((a, b) => area(a.frame) - area(b.frame))[0];
      const span = !inferred && labelEl && hasValidFrame(labelEl.frame)
        ? labelEl.frame
        : own && hasValidFrame(own.frame) && !els.some((c) => candidate(c) && within(c.frame, own.frame))
          ? own.frame
          : null;
      const barInColumn = span ? span[0] < bar.R && bar.L < span[0] + span[2] : at.x >= bar.L && at.x <= bar.R;
      if (!barInColumn) {
        throw new Error(`fill: ${noun}'s bar is outside this target's column; nothing was moved`);
      }
    }
    if (!bar) {
      throw new Error(`fill: couldn't find ${noun}'s bar: the screen checker's boxes for its start and its end are not two separate ends ` +
        `(${first.ends}); nothing was moved`);
    }
    const count = first.count === "two" ? 2 : first.count === "one" ? 1 : null;
    if (count === null) throw new Error(`fill: the screen checker did not say how many knobs ${noun} has; nothing was moved`);
    if (pair && count === 1) throw new Error(`fill: ${asked} sets two ends, but the screen checker sees one knob on ${noun}; nothing was moved`);
    if (!pair && count === 2 && !side) {
      throw new Error(`fill: the screen checker sees two knobs on ${noun}, and nothing says which one ${asked} sets (lower/upper, min/max); ` +
        `give both ends (e.g. "20%-80%"); nothing was moved`);
    }
    if (!pair && count === 1 && twins) throw new Error(`fill: the tree draws two knobs on ${noun}'s bar, but the screen checker sees one; nothing was moved`);
    const len = bar.R - bar.L, tol = SCREEN_SLIDER_SLACK * len;
    const fmt = (n: number) => String(Number(n.toFixed(2)));
    const pct = (s: number) => `${Math.round(s * 100)}%`;
    const clampX = (x: number) => Math.min(bar.R, Math.max(bar.L, x));
    const times = (n: number) => `${n} move${n === 1 ? "" : "s"}`;
    const barAt = `bar x ${Math.round(bar.L)}–${Math.round(bar.R)}`;
    let moves = 0;
    const drag = async (from: Knob, toX: number): Promise<boolean> => {
      const endX = Math.round(clampX(toX));
      if (endX === Math.round(from.x)) return false;
      this.acting("fill", sig);
      const hold = this.hooks.platform === "android" ? { hold_end_ms: SLIDER_HOLD_MS.android, stealth: false } : { hold_ms: SLIDER_HOLD_MS.ios };
      const r = await this.hooks.engine.swipe({ startX: Math.round(from.x), startY: Math.round(from.y), endX,
        endY: Math.round(from.y), durationMs: SLIDER_DRAG_MS, raw: true, capture: false, extraParams: hold, signal: sig });
      if (!r.ok && r.details?.reason !== "did_not_move" && r.details?.reason !== "movement_unverified") {
        throw new Error(`fill: the device refused the drag on ${noun}'s knob: ${r.error ?? "swipe failed"}`);
      }
      moves += 1;
      return true;
    };
    const gainOf = (from: number, finger: number, seen: number, g: number) =>
      Math.abs(finger - from) < 4 ? g : Math.min(4, Math.max(0.25, (seen - from) / (finger - from))) || g;
    const apart = (s: Partial<Record<KnobKey, Knob>>) =>
      (s.lo && s.hi && s.hi.x - s.lo.x >= Math.max(4, Math.min(s.lo.w, s.hi.w) / 2) ? { lo: s.lo, hi: s.hi } : null);

    if (!pair) {
      const me: KnobKey = count === 2 ? side! : "knob";
      const keys: SliderQ[] = me === "knob" ? ["knob"] : ["lo", "hi"];
      const labelKey: LabelKey | null = !byLevel || own0 ? null : me === "knob" ? "label" : sideLabel;
      const readLabels: LabelKey[] = !labelKey ? [] : me === "knob" ? ["label"] : ["loLabel", "hiLabel"];
      const what = me === "knob" ? "the slider" : `the slider's ${me === "lo" ? "low" : "high"} end`;
      const name = me === "knob" ? `${noun}'s knob` : `${noun}'s ${me === "lo" ? "low (left)" : "high (right)"} knob`;
      const mine = (l: SliderSeen) => (me === "knob" ? l.knobs.knob : apart(l.knobs)?.[me]) ?? null;
      const twin = (l: SliderSeen) => (me === "knob" ? null : apart(l.knobs)?.[me === "lo" ? "hi" : "lo"] ?? null);
      const levelOf = (l: SliderSeen, tree: readonly DeviceElement[]): ShownLevel | null => {
        const own = ownLevel(tree, el);
        if (own || !labelKey) return own;
        if (me !== "knob") {
          const ends = labelsEnds(l.labels);
          return ends && ends.n[0] < ends.n[1] ? { n: ends.n[me === "lo" ? 0 : 1], max: null } : null;
        }
        const t = l.labels.label;
        if (t === undefined) return null;
        const n = labelLevel(t);
        return shownLevel(t) ?? (n === null ? null : { n, max: null });
      };
      const k0 = mine(first);
      if (!k0) throw new Error(`fill: couldn't find ${name} on its bar on screen${me === "knob" ? "" : " (both knobs apart and in order)"}; nothing was moved`);
      let k: Knob = k0, o = twin(first), lv = levelOf(first, els);
      const clampMe = (x: number) => (!o ? x : me === "hi" ? Math.max(o.x, x) : Math.min(o.x, x));
      const at = () => `${name} at x ${Math.round(k.x)}${o ? `, the other knob at x ${Math.round(o.x)}` : ""}, ${barAt}`;
      const reread = async () => {
        let lastSeen: { k: Knob; o: Knob | null; lv: ShownLevel | null } | null = null;
        for (let i = 0; i < 3; i++) {
          const tree = labelKey || own0 ? (await this.readScreen(ctx, sig)).els : [];
          const l = await this.sliderLook(noun, [...keys, ...readLabels], el, tree, bar, sig, ctx);
          const seen = mine(l);
          if (!seen) continue;
          lastSeen = { k: seen, o: twin(l), lv: levelOf(l, tree) };
          if (!byLevel || lastSeen.lv !== null) break;
        }
        if (!lastSeen) {
          throw new Error(`fill: after ${times(moves)} the screen checker could not see ${name} on its bar; nothing more was moved, so its ` +
            `level is not verified (last seen at x ${Math.round(k.x)}, ${barAt})`);
        }
        ({ k, o, lv } = lastSeen);
      };
      const n = Number(one![1]);
      const share = one![2] ? n / 100 : lv?.max ? n / lv.max : null;
      if (share !== null) {
        if (share < 0 || share > 1) throw new Error(`fill: ${asked} is outside the slider's range; nothing was moved`);
        const s0 = shareOf(lv), raw = (k.x - bar.L) / len;
        const dir = s0 !== null && Math.abs(s0 - (1 - raw)) + 0.15 < Math.abs(s0 - raw) ? -1 : 1;
        const xAt = (s: number) => (dir > 0 ? bar.L + s * len : bar.R - s * len);
        const shareAt = (x: number) => (dir > 0 ? (x - bar.L) / len : (bar.R - x) / len);
        if (o && (me === "hi" ? xAt(share) < o.x - tol : xAt(share) > o.x + tol)) {
          throw new Error(`fill: ${asked} for ${what} lies past its other knob (${at()}); nothing was moved`);
        }
        let cur = s0 ?? shareAt(k.x), byTree = s0 !== null, gain = 1;
        const near = () => Math.abs(share - cur) <= SCREEN_SLIDER_SLACK;
        while (!near() && moves < SCREEN_SLIDER_MOVES) {
          const from = k, finger = clampMe(clampX(moves === 0 ? xAt(share) : from.x + ((share - cur) * len * dir) / gain));
          if (!(await drag(from, finger))) break;
          await reread();
          gain = gainOf(from.x, finger, k.x, gain);
          const s = shareOf(lv);
          byTree = s !== null;
          cur = s ?? shareAt(k.x);
        }
        const where = `${pct(cur)} ${byTree ? "by its own level" : "of its bar on the screen"} (asked ${asked})`;
        if (!near()) throw new Error(`fill: ${what} reads ${where} after ${times(moves)} (${at()}); it did not reach ${asked}`);
        return `set ${what} to ${where} in ${times(moves)}, its knob seen there after the last move (${at()})${withinSlack(pct(SCREEN_SLIDER_SLACK))}`;
      }
      const v0 = lv?.n;
      if (v0 === undefined) {
        throw new Error(`fill: ${noun} shows no range and no level to set ${asked} against${labelKey ? " (the screen checker found no label showing its level)" : ""}; ` +
          `give a percent (e.g. "30%"); nothing was moved`);
      }
      let v = v0, slope = 0, gain = 1;
      const step = async (finger: number) => {
        const from = k;
        if (!(await drag(from, finger))) return false;
        await reread();
        const nv = lv?.n;
        if (nv === undefined) throw new Error(`fill: ${noun}'s level is no longer on the screen after ${times(moves)} (${at()}); it is not verified`);
        if (Math.abs(k.x - from.x) >= 2 && nv !== v) slope = (nv - v) / (k.x - from.x);
        gain = gainOf(from.x, finger, k.x, gain);
        v = nv;
        return true;
      };
      const mid = (bar.L + bar.R) / 2;
      if (!(await step(clampMe(Math.abs(k.x - mid) >= 0.15 * len ? mid : k.x <= mid ? mid + 0.25 * len : mid - 0.25 * len)))) {
        throw new Error(`fill: ${name} has no room to move toward its bar's centre (${at()}); nothing was moved`);
      }
      if (v === v0) throw new Error(`fill: a held drag from ${name} left its level at ${fmt(v0)} (${at()}); nothing more was tried`);
      const slack = () => Math.max(Number.isInteger(v0) && Number.isInteger(n) ? 0.5 : 0, SCREEN_SLIDER_SLACK * Math.abs(slope) * len);
      while (Math.abs(n - v) > slack() && moves < SCREEN_SLIDER_MOVES && slope !== 0) {
        if (!(await step(clampMe(clampX(k.x + (n - v) / slope / gain))))) break;
      }
      const where = `${fmt(v)} (asked ${asked}; its range not shown, so measured by a first drag)`;
      if (Math.abs(n - v) > slack()) throw new Error(`fill: ${what} reads ${where} after ${times(moves)} (${at()}); it did not reach ${asked}`);
      return `set ${what} to ${where} in ${times(moves)}, its knob seen there after the last move (${at()})${withinSlack(fmt(slack()))}`;
    }

    const keys: SliderQ[] = ["lo", "hi", ...labelKeys];
    const start = apart(first.knobs);
    if (!start) throw new Error(`fill: couldn't find both knobs of ${noun} on its bar on screen, apart and in order; nothing was moved`);
    let pos = start, lv = byLevel ? labelsEnds(first.labels) : null;
    const verify = async () => {
      let lastSeen: { lo: Knob; hi: Knob } | null = null;
      for (let i = 0; i < 3; i++) {
        const tree = byLevel ? (await this.readScreen(ctx, sig)).els : [];
        const l = await this.sliderLook(noun, keys, el, tree, bar, sig, ctx);
        const seen = apart(l.knobs);
        if (seen) {
          lastSeen = seen;
          const ends = byLevel ? labelsEnds(l.labels) : null;
          if (!byLevel || (ends !== null && ends.n[0] < ends.n[1])) {
            pos = seen;
            lv = ends;
            return;
          }
        }
      }
      if (lastSeen) {
        pos = lastSeen;
        lv = null;
        return;
      }
      throw new Error(`fill: after ${times(moves)} the screen checker could not see both knobs of ${noun} on its bar, apart and in ` +
        `order; nothing more was moved, so where its ends are is not verified`);
    };
    const coords = () => `low knob at x ${Math.round(pos.lo.x)}, high knob at x ${Math.round(pos.hi.x)}, ${barAt}`;
    const moved = { lo: 0, hi: 0 };
    const next = (goal: { lo: number; hi: number }, off: (k: Side) => boolean): Side | undefined => {
      const lead = goal.lo > pos.hi.x ? "hi" : goal.hi < pos.lo.x ? "lo" : null;
      if (lead && off(lead)) return lead;
      const order: readonly Side[] =
        moved.hi < moved.lo ? ["hi", "lo"]
          : moved.lo < moved.hi ? ["lo", "hi"]
          : Math.abs(pos.hi.x - goal.hi) > Math.abs(pos.lo.x - goal.lo) ? ["hi", "lo"]
          : ["lo", "hi"];
      return order.find(off);
    };
    let [a, b] = [Number(pair[1]), Number(pair[3])].sort((x, y) => x - y);

    if (!byLevel) {
      [a, b] = [a / 100, b / 100];
      if (a < 0 || b > 1) throw new Error(`fill: ${asked} is outside the slider's range; nothing was moved`);
      const goal = { lo: bar.L + a * len, hi: bar.L + b * len };
      const off = (k: Side) => Math.abs(pos[k].x - goal[k]) > tol;
      for (let key = next(goal, off); key && moves < SCREEN_SLIDER_MOVES; key = next(goal, off)) {
        if (!(await drag(pos[key], goal[key]))) break;
        moved[key] += 1;
        await verify();
      }
      const ends = `about ${pct((pos.lo.x - bar.L) / len)}–${pct((pos.hi.x - bar.L) / len)} of its bar`;
      if (off("lo") || off("hi")) throw new Error(`fill: ${noun}'s two ends read ${ends} after ${times(moves)} (${coords()}); they did not reach ${asked}`);
      return `set the slider's two ends to ${ends} (asked ${asked}) in ${times(moves)}, both knobs seen there after the last move (${coords()})` +
        withinSlack(pct(SCREEN_SLIDER_SLACK));
    }

    if (!lv) {
      throw new Error(`fill: the screen checker found no label showing the level of each end of ${noun}; give them as percents ` +
        `(e.g. "20%-80%"); nothing was moved`);
    }
    type Seen = { x: number; v: number };
    const seen: Seen[] = [];
    const note = (l: ShownEnds) => seen.push({ x: pos.lo.x, v: l.n[0] }, { x: pos.hi.x, v: l.n[1] });
    note(lv);
    const lines = (): Array<[Seen, Seen]> | null => {
      const s = [...seen].sort((p, q) => p.v - q.v || p.x - q.x);
      if (s.some((p, i) => s.some((q, j) => j > i && q.v > p.v && q.x < p.x - tol))) return null;
      const out: Array<[Seen, Seen]> = [];
      for (let i = 1; i < s.length; i++) if (s[i]!.v > s[i - 1]!.v && s[i]!.x - s[i - 1]!.x >= 2) out.push([s[i - 1]!, s[i]!]);
      return out.length ? out : null;
    };
    const gap = ([p, q]: [Seen, Seen], v: number) => (v < p.v ? p.v - v : v > q.v ? v - q.v : 0);
    const lineFor = (ls: Array<[Seen, Seen]>, v: number) => ls.reduce((best, l) => (gap(l, v) < gap(best, v) ? l : best));
    const xFor = (ls: Array<[Seen, Seen]>, v: number) => {
      const [p, q] = lineFor(ls, v);
      return clampX(p.x + ((v - p.v) * (q.x - p.x)) / (q.v - p.v));
    };
    const whole = [a, b, ...lv.n].every(Number.isInteger);
    const levelAt = (k: Side) => lv!.n[k === "lo" ? 0 : 1];
    const slackOf = (k: Side) => {
      const x = pos[k].x, v = levelAt(k);
      const below = seen.filter((p) => p.v < v && x - p.x >= 2).sort((p, q) => q.v - p.v)[0];
      const above = seen.filter((p) => p.v > v && p.x - x >= 2).sort((p, q) => p.v - q.v)[0];
      const slope = (p: Seen) => Math.abs(p.v - v) / Math.abs(p.x - x);
      const one = below ?? above;
      const flat = below && above ? Math.min(slope(below), slope(above)) : one && Math.abs(one.x - x) <= 4 * tol ? slope(one) : 0;
      return Math.max(whole ? 0.5 : 0, tol * flat);
    };
    const drawn = (l: ShownEnds) => `${l.text[0]}–${l.text[1]}`;
    let ls = lines();
    if (!ls) throw new Error(`fill: ${noun}'s labels (${drawn(lv)}) do not rise from its low knob to its high one; nothing was moved`);
    const want = { lo: a, hi: b };
    const off = (k: Side) => Math.abs(levelAt(k) - want[k]) > slackOf(k);
    const landed = async (key: Side) => {
      moved[key] += 1;
      await verify();
      if (!lv) {
        throw new Error(`fill: after ${times(moves)} the screen checker found no label showing the level of each end of ${noun}; nothing ` +
          `more was moved, so where its ends are is not verified (${coords()})`);
      }
      note(lv);
      ls = lines();
      if (!ls) throw new Error(`fill: after ${times(moves)} ${noun}'s labels (${drawn(lv)}) no longer rise with its knobs; nothing more was moved`);
    };
    const atEnd = (k: Side) => Math.abs(pos[k].x - (k === "lo" ? bar.L : bar.R)) <= Math.max(tol, pos[k].w);
    const openEnd = (t: string) => /\+\s*$/.test(t);
    if (atEnd("lo") && atEnd("hi") && !openEnd(lv.text[0]) && !openEnd(lv.text[1])) {
      const aim = () => ({ lo: xFor(ls!, a), hi: xFor(ls!, b) });
      for (let key = next(aim(), off); key && moves < SCREEN_SLIDER_MOVES; key = next(aim(), off)) {
        if (!(await drag(pos[key], aim()[key]))) break;
        await landed(key);
      }
    } else {
      let last: Side = atEnd("lo") ? "lo" : atEnd("hi") ? "hi" : want.lo < levelAt("lo") ? "lo" : want.hi > levelAt("hi") ? "hi" : "lo";
      if (!atEnd(last) && (await drag(pos[last], last === "lo" ? bar.L : bar.R))) await landed(last);
      const bracketed = (v: number) => seen.some((p) => p.v <= v) && seen.some((p) => p.v >= v);
      while (moves < UNKNOWN_SCALE_PAIR_MOVES && (off("lo") || off("hi"))) {
        const key: Side = off(last === "lo" ? "hi" : "lo") ? (last === "lo" ? "hi" : "lo") : last;
        const est = bracketed(want[key]) ? xFor(ls!, want[key]) : null;
        const reach = est !== null && Math.abs(est - pos[key].x) < len / 4 ? est : pos[key].x + (want[key] > levelAt(key) ? 1 : -1) * (len / 4);
        if (!(await drag(pos[key], key === "lo" ? Math.min(pos.hi.x, reach) : Math.max(pos.lo.x, reach)))) break;
        await landed(key);
        last = key;
      }
    }
    if (off("lo") || off("hi")) throw new Error(`fill: ${noun}'s two ends read ${drawn(lv!)} after ${times(moves)} (${coords()}); they did not reach ${asked}`);
    return `set the slider's two ends to ${drawn(lv!)} (asked ${asked}) in ${times(moves)}, both knobs seen there after the last move (${coords()})` +
      withinSlack(fmt(Math.max(slackOf("lo"), slackOf("hi"))));
  }

  /**
   * One route step: find the one element the name means, confirm it on the screenshot, and tap it as device_tap does. Missing
   * after DEVICE_HINT_MS, the auto-scroll runs once; still missing, it fails with the next-step hint. The tap must change the
   * screen; unchanged, the element is confirmed and tapped once more, then the step fails. `timeout` bounds the finding, never a
   * tap already sent.
   */
  private async gotoStep(step: number, name: string, timeout: number, sig: AbortSignal, ctx: ExtensionToolContext,
    seen?: { tapped: boolean; missing: boolean }): Promise<{ find_ms: number; noul: number | null; scrolls: number; source: "screen" | "tree" }> {
    const listing = this.listing;
    if (listing) return listing.gotoStep(step, name, timeout, sig, ctx, seen);
    const t0 = this.now();
    const sel: Selector = { kind: "text", value: name };
    const fail = (kind: DeviceErrorName, message: string, device: Partial<DeviceCall> = {}) =>
      new DeviceScriptError(kind, `goto: step ${step} (${selectorName(sel)}): ${message}`, device);
    const refuse = (why: string) => new Error(`goto: step ${step} (${selectorName(sel)}) not tapped: ${why}; nothing was tapped`);
    if (!this.hooks.mayContinue()) throw new Error("goto: screenshots are briefly unavailable while a secure entry is being requested; nothing was tapped");
    const deadline = AbortSignal.timeout(timeout);
    const find = AbortSignal.any([sig, deadline]);
    let scrolls = 0, noul: number | null = null, found: { el: DeviceElement; read: DeviceRead; at: { x: number; y: number } } | null = null;
    let matched = false, polling = false;
    const probe: { failed?: string } = {};
    try {
      let scrolled = false, fresh = false;
      while (!found) {
        const cur = this.currentOf("tree");
        const read = !fresh && cur && this.lastRead !== null ? { els: cur, text: this.lastRead } : await this.readScreen(ctx, find, true);
        fresh = true;
        const matches = routeMatches(read.els, name, this.hooks.size(), readTitle(read));
        if (matches.length > 0) matched = true;
        if (matches.length > 1) {
          throw fail("AmbiguousError", `${matches.length} elements are named ${selectorName(sel)}; nothing was tapped: name the screen ` +
            "by a text only one element shows, or use phone_tap with a describe");
        }
        const el = matches[0] ?? null;
        const why = gotoRefusal(name, el, read.els, read.text);
        if (why) throw refuse(why);
        if (el) {
          const c = await this.confirmStep(el, find, read.els);
          noul = c.named ?? noul;
          if (c.agree) { found = { el, read, at: c.at }; break; }
        }
        const H = this.hooks.size().height;
        const offScreen = !!el && H > 0 && (el.frame[1] + el.frame[3] / 2 < 0 || el.frame[1] + el.frame[3] / 2 > H);
        if (!scrolled && (offScreen || this.now() - t0 >= DEVICE_HINT_MS)) {
          scrolled = true;
          const sc = await this.scrollFor(sel, find, ctx, el, Infinity, probe);
          scrolls = sc.scrolls;
          if (sc.res.why === "found") {
            delete probe.failed;
            continue;
          }
          if (probe.failed !== undefined) break;
        }
        if (scrolled) break;
        polling = true;
        await sleep(DEVICE_WAIT_POLL_MS, find);
        polling = false;
      }
    } catch (e) {
      if (sig.aborted) throw this.stopped("goto");
      if (deadline.aborted) {
        if (probe.failed === undefined) {
          if (seen && !matched && polling) seen.missing = true;
          throw fail("TimeoutError", `not found within ${timeout} ms; nothing was tapped`, { noul, scrolls });
        }
      } else throw e;
    }
    const find_ms = this.now() - t0;
    if (probe.failed !== undefined) {
      throw new Error(`goto: step ${step} (${selectorName(sel)}): ${probe.failed.replace(/; nothing was tapped$/u, "")}; nothing was tapped`);
    }
    if (!found) {
      let hint: { error: string; next: NextHint } | null = null;
      try {
        const h = await hintNext(this.ioFor(ctx, find), sel);
        hint = h && "next" in h ? h : null;
      } catch { if (sig.aborted) throw this.stopped("goto"); }
      if (seen && !matched) seen.missing = true;
      throw fail("NotFoundError", hint ? `${hint.error}. Tap that first, then go on from there.` : `not on this screen${walkedNote(scrolls)}; nothing was tapped`,
        { noul, scrolls, next: hint?.next });
    }
    const before = screenKey(found.read);
    let at = found.at;
    const outOfTime = () => {
      if (sig.aborted) return this.stopped("goto");
      return fail("TimeoutError", `tapped once and the screen did not change; the step's ${timeout} ms ran out before a second ` +
        "tap; nothing more was tapped", { noul, scrolls });
    };
    for (let taps = 1; ; taps++) {
      if (taps > 1 && find.aborted) throw outOfTime();
      if (seen) seen.tapped = true;
      await this.tapAt("goto", at, sig, ctx);
      const after = await this.readScreen(ctx, sig, true);
      if (screenKey(after) !== before) return { find_ms, noul, scrolls, source: "tree" };
      const again = taps === 1 ? routeMatches(after.els, name, this.hooks.size(), readTitle(after)) : [];
      if (again.length === 1 && find.aborted) throw outOfTime();
      let fb: { agree: boolean; named: number | null; at: { x: number; y: number } } | null = null;
      try {
        fb = again.length === 1 ? await this.confirmStep(again[0]!, find, after.els) : null;
      } catch (e) {
        if (find.aborted) throw outOfTime();
        throw e;
      }
      if (!fb?.agree) {
        throw fail("NotFoundError", `tapped ${taps === 1 ? "once" : "twice"} and the screen did not change`, { noul, scrolls });
      }
      at = fb.at;
    }
  }

  /**
   * Goto starts from wherever the run already is. A page title that is a route step means the walk is already past it. Otherwise,
   * while the first name has no row on the screen and the page shows its own back button, that button is tapped (at most
   * GOTO_BACK_MAX times). A page with no back button is the root. `timeout` bounds each read, never a tap already sent.
   */
  private async gotoRoot(route: readonly string[], timeout: number, sig: AbortSignal, ctx: ExtensionToolContext): Promise<{ backs: number; start: number }> {
    const name = route[0]!;
    const sel: Selector = { kind: "text", value: name };
    const titled = (read: DeviceRead) => {
      const t = norm(readTitle(read));
      return t ? route.findIndex((n) => norm(n) === t) : -1;
    };
    const stopAt = (read: DeviceRead, backs: number) => {
      const at = titled(read);
      if (at >= 0) return { backs, start: at + 1 };
      if (routeMatches(read.els, name, this.hooks.size(), readTitle(read)).length) return { backs, start: 0 };
      return null;
    };
    const upOf = (els: DeviceElement[]) => {
      const up = this.hooks.platform === "android" ? els.filter((e) => isBackButton(e) && area(e.frame) > 0) : [];
      return up.length === 1 ? centre(up[0]!.frame) : null;
    };
    const byListing = !!this.screen;
    for (let backs = 0; ; backs++) {
      const look = AbortSignal.any([sig, AbortSignal.timeout(timeout)]);
      let bb: { x: number; y: number } | null;
      try {
        let read = this.lastRead !== null && !this.actedSinceRead && this.lastReadMutationSeq === this.hooks.engine.mutationSeq
          ? { els: this.lastEls, text: this.lastRead }
          : await this.readScreen(ctx, look);
        const stop = stopAt(read, backs);
        if (stop) return stop;
        if (backs >= GOTO_BACK_MAX) return { backs, start: 0 };
        const listing = this.listing;
        let b = listing ? await listing.backPointFrom(read.els, look) : null;
        if (listing && !b!.listed) {
          read = await this.resolveOrStop("goto", look, () => this.screen!.fresh(look));
          this.lastRead = read.text;
          this.lastEls = read.els;
          this.actedSinceRead = false;
          this.lastReadMutationSeq = this.hooks.engine.mutationSeq;
          const again = stopAt(read, backs);
          if (again) return again;
          b = await listing.backPointFrom(read.els, look);
        }
        bb = b?.point ?? null;
        if (!bb) {
          if (this.hooks.platform === "ios") {
            const current = this.hooks.backButton();
            if (current !== undefined) bb = current;
          } else {
            bb = upOf(byListing ? this.currentOf("tree") ?? [] : read.els);
          }
        }
        if (!bb) return { backs, start: 0 };
        if (!byListing) {
          const below = read.els.some((e) => isBackButton(e) && matchesSelector(e, { kind: "desc", value: name }));
          if (!below && (await pollVisible(this.ioFor(ctx, look), sel)).why !== "absent") return { backs, start: 0 };
        }
      } catch (e) {
        if (sig.aborted) throw this.stopped("goto");
        if (look.aborted) throw new DeviceScriptError("TimeoutError", `goto: step 0 (${selectorName(sel)}): not found within ${timeout} ms; nothing was tapped`);
        throw e;
      }
      const at = bb;
      await this.record("back", null, null, async () => {
        await this.tapAt("back", at, sig, ctx);
        return { text: "pressed Back", extra: { by: "tree" } };
      });
    }
  }

  private async record<T>(verb: DeviceCall["verb"], sel: SelectorKind | "point" | "ref" | null, len: number | null,
    work: () => Promise<{ text: string; structured?: T; extra: Partial<DeviceCall> }>): Promise<DeviceResult<T>> {
    const t0 = this.now();
    try {
      const r = await work();
      const call: DeviceCall = { verb, sel, len, noul: null, scores: null, by: "none", find_ms: 0, ms: this.now() - t0, ok: true, ...r.extra };
      this.calls.push(call);
      this.log(call);
      return { text: r.text, structured: r.structured, call, screen: true };
    } catch (e) {
      const call: DeviceCall = { verb, sel, len, noul: null, scores: null, by: "none", find_ms: this.now() - t0, ms: this.now() - t0, ok: false,
        error: this.hooks.egress.project(e instanceof Error ? e.message : String(e)).slice(0, 200), ...(e instanceof DeviceCallError ? e.device : {}) };
      this.calls.push(call);
      this.log(call);
      throw e;
    }
  }

  private log({ error: _reason, next: _hint, ...call }: DeviceCall): void {
    console.error(`[device] ${JSON.stringify({ session_id: this.hooks.sessionId, ...call })}`);
  }

  async screenForResult(signal?: AbortSignal): Promise<string | null> {
    const stop = this.hooks.stopSignal;
    if (signal?.aborted || stop?.aborted) return null;
    if (this.lastRead !== null && !this.actedSinceRead) {
      const cur = this.hooks.engine.currentRead;
      if (cur && cur.text === this.lastRead) {
        this.hooks.engine.discloseCurrentRead();
        return cur.text;
      }
      if (!cur && !this.hooks.readScreen) return this.lastRead;
    }
    const settled = this.hooks.engine.settledCapture;
    if (settled) {
      const cur = this.hooks.engine.currentRead;
      if (cur && cur.seq === settled.seq && cur.text === settled.screen) {
        this.hooks.engine.discloseCurrentRead();
        return settled.screen;
      }
    }
    if (!this.hooks.readScreen) return null;
    const readSig = signal && stop && stop !== signal
      ? AbortSignal.any([signal, stop])
      : signal ?? stop;
    try {
      const text = await this.hooks.readScreen(readSig);
      if (readSig?.aborted) return null;
      if (text !== null && this.hooks.engine.currentRead?.text === text) {
        this.hooks.engine.discloseCurrentRead();
      }
      return text;
    } catch {
      return null;
    }
  }


  private adoptEngineScreen(screen: InteractScreen<DeviceElement> | undefined | null): void {
    if (!screen) return;
    this.lastRead = screen.text;
    this.lastEls = [...screen.els];
    this.lastSource = screen.source;
    this.actedSinceRead = false;
    this.lastReadMutationSeq = this.hooks.engine.mutationSeq;
  }

  private staleRefError(result: {
    error?: string;
    staleRef?: StaleRefError<DeviceElement>;
    screen?: InteractScreen<DeviceElement>;
  }): DeviceScriptError {
    const fresh = result.screen ?? result.staleRef?.screen ?? this.hooks.engine.disclosedRead ?? null;
    this.adoptEngineScreen(fresh);
    const base = (result.error ?? result.staleRef?.message ?? "snapshot ref is stale; read the fresh snapshot and retry")
      .replace(/^StaleRefError:\s*/u, "");
    const withScreen = fresh?.text
      ? `${base}\n\nFresh screen:\n${this.hooks.egress.project(fresh.text)}`
      : base;
    const err = new DeviceScriptError("StaleRefError", withScreen, { by: "none" });
    this.lastStaleRecovery = fresh && fresh.text && this.hooks.engine.disclosedRead?.seq === fresh.seq
      ? { seq: fresh.seq, message: err.message }
      : null;
    return err;
  }

  private guardBeforeRefAction(verb: DeviceCall["verb"], sig: AbortSignal): void {
    if (sig.aborted) throw this.stopped(verb);
    if (!this.hooks.mayContinue()) {
      throw new Error(`${verb}: screenshots are briefly unavailable while a secure entry is being requested; nothing was sent`);
    }
  }

  async tap(args: { selector?: unknown; ref?: unknown; seq?: unknown; timeout?: number; irreversible?: boolean }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    const argErr = validateExplicitSeqArgs(args);
    if (argErr !== null) throw new Error(`tap: ${argErr}; nothing was tapped`);
    const target = targetFromArgs(args);
    const irreversible = args.irreversible === true;
    return this.serial("tap", sig, () => this.record("tap", targetKind(target), targetLen(target), async () => {
      const capture = this.direct && !this.screen && !this.hooks.byokScreen;
      const refTarget = parseRefTarget(target);
      if (refTarget) {
        if ("error" in refTarget) throw new Error(`tap: ${refTarget.error}; nothing was tapped`);
        this.guardBeforeRefAction("tap", sig);
        const resolved = this.hooks.engine.resolveSnapshotRef(refTarget.ref, refTarget.seq);
        const targetLabel = resolved?.semanticLabel || undefined;
        const run = () => this.hooks.engine.tap({
          ref: refTarget.ref,
          ...(refTarget.seq !== undefined ? { refSeq: refTarget.seq } : {}),
          ...(irreversible ? { irreversible: true } : {}),
          raw: false,
          capture,
          signal: sig,
        });
        const r = this.hooks.withDispatchContext && targetLabel
          ? await this.hooks.withDispatchContext({ targetLabel }, run)
          : await run();
        if (!r.ok) {
          if (r.staleRef) throw this.staleRefError(r);
          throw new Error(`tap: the device refused the tap: ${r.error ?? "tap failed"}`);
        }
        this.actedSinceRead = true;
        this.actions += 1;
        if (r.screen) this.adoptEngineScreen(r.screen);
        const label = r.semanticLabel || targetLabel || "";
        const by = r.located?.by === "checker" ? "jev" : "ref";
        const source = r.element?.src === "screen" ? "screen" : this.screen ? "screen" : "tree";
        return {
          text: label ? `tapped "${label}" (${refTarget.ref})` : `tapped ${refTarget.ref}`,
          extra: { by, noul: r.located?.noul ?? null, find_ms: 0, source },
        };
      }
      if (isPoint(target)) {
        const at = `(${Math.round(target.x)}, ${Math.round(target.y)})`;
        const t = this.now();
        const { el, fb } = await this.resolveOrStop("tap", sig, () => this.pointElement("tap", target, sig, ctx));
        if (el && fb) {
          if (fb.verdict !== "found") {
            throw new DeviceScriptError("NotFoundError", `tap: not tapped: ${at} is inside ${elementName(el)}, and the screen ` +
              `checker does not confirm it there now${fb.noul === null ? "" : ` (p ${fb.noul.toFixed(2)})`}; nothing was tapped. ` +
              (el.range ? "It is a slider: set it with phone_type({selector: {text: \"<its label>\"}, text: \"30%\"})."
                : "Name it by its text/desc/res instead of a coordinate."), { noul: fb.noul, by: "none" });
          }
          const point = !el.range && "by" in fb && fb.by === "jev" && "w" in fb && [fb.x, fb.y, fb.w, fb.h].every(Number.isFinite) ? { x: fb.x, y: fb.y } : target;
          const by = point === target ? "tree" : "jev";
          const pointAt = `(${Math.round(point.x)}, ${Math.round(point.y)})`;
          await this.tapAt("tap", point, sig, ctx, { capture, ...(irreversible ? { irreversible: true } : {}) }, elementText(el));
          return { text: `tapped ${elementName(el)} at ${pointAt}`, extra: { by, noul: fb.noul, find_ms: this.now() - t } };
        }
        await this.tapAt("tap", target, sig, ctx, { capture, ...(irreversible ? { irreversible: true } : {}) });
        return { text: `tapped ${at}`, extra: { by: "none" } };
      }
      const parsed = parseSelector(target);
      if ("error" in parsed) throw new Error(`tap: ${parsed.error}; nothing was tapped`);
      const hit = await this.resolveAndTap("tap", parsed, actionTimeout(args.timeout), null, sig, ctx, capture, irreversible);
      return { text: `tapped ${selectorName(parsed)}`,
        extra: { noul: hit.noul, scores: hit.scores, by: hit.target.by, find_ms: hit.find_ms, scrolls: hit.scrolls || undefined, source: hit.source } };
    })).then(ok);
  }

  async longTap(args: { selector?: unknown; ref?: unknown; seq?: unknown; duration?: number; timeout?: number }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    const argErr = validateExplicitSeqArgs(args);
    if (argErr !== null) throw new Error(`longTap: ${argErr}; nothing was pressed`);
    const target = targetFromArgs(args);
    const hold = holdDuration(args.duration);
    return this.serial("longTap", sig, () => this.record("longTap", targetKind(target), targetLen(target), async () => {
      const capture = this.direct && !this.screen && !this.hooks.byokScreen;
      const refTarget = parseRefTarget(target);
      if (refTarget) {
        if ("error" in refTarget) throw new Error(`longTap: ${refTarget.error}; nothing was pressed`);
        this.guardBeforeRefAction("longTap", sig);
        const resolved = this.hooks.engine.resolveSnapshotRef(refTarget.ref, refTarget.seq);
        const targetLabel = resolved?.semanticLabel || undefined;
        const run = () => this.hooks.engine.longTap({
          ref: refTarget.ref,
          ...(refTarget.seq !== undefined ? { refSeq: refTarget.seq } : {}),
          durationMs: hold,
          raw: false,
          capture,
          signal: sig,
        });
        const r = this.hooks.withDispatchContext && targetLabel
          ? await this.hooks.withDispatchContext({ targetLabel }, run)
          : await run();
        if (!r.ok) {
          if (r.staleRef) throw this.staleRefError(r);
          throw new Error(`longTap: the device refused the tap: ${r.error ?? "tap failed"}`);
        }
        this.actedSinceRead = true;
        this.actions += 1;
        if (r.screen) this.adoptEngineScreen(r.screen);
        const label = r.semanticLabel || targetLabel || "";
        const by = r.located?.by === "checker" ? "jev" : "ref";
        const source = r.element?.src === "screen" ? "screen" : this.screen ? "screen" : "tree";
        return {
          text: label ? `long-pressed "${label}" (${refTarget.ref}) for ${hold} ms` : `long-pressed ${refTarget.ref} for ${hold} ms`,
          extra: { by, noul: r.located?.noul ?? null, find_ms: 0, source },
        };
      }
      if (isPoint(target)) {
        const at = `(${Math.round(target.x)}, ${Math.round(target.y)})`;
        const t = this.now();
        const { el, fb } = await this.resolveOrStop("longTap", sig, () => this.pointElement("longTap", target, sig, ctx));
        if (el && fb) {
          if (fb.verdict !== "found") {
            throw new DeviceScriptError("NotFoundError", `longTap: not pressed: ${at} is inside ${elementName(el)}, and the screen ` +
              `checker does not confirm it there now${fb.noul === null ? "" : ` (p ${fb.noul.toFixed(2)})`}; nothing was tapped. ` +
              "Name it by its text/desc/res instead of a coordinate.", { noul: fb.noul, by: "none" });
          }
          const point = !el.range && "by" in fb && fb.by === "jev" && "w" in fb && [fb.x, fb.y, fb.w, fb.h].every(Number.isFinite) ? { x: fb.x, y: fb.y } : target;
          const by = point === target ? "tree" : "jev";
          const pointAt = `(${Math.round(point.x)}, ${Math.round(point.y)})`;
          await this.tapAt("longTap", point, sig, ctx, { hold_ms: hold, capture }, elementText(el));
          return { text: `long-pressed ${elementName(el)} at ${pointAt} for ${hold} ms`, extra: { by, noul: fb.noul, find_ms: this.now() - t } };
        }
        await this.tapAt("longTap", target, sig, ctx, { hold_ms: hold, capture });
        return { text: `long-pressed ${at} for ${hold} ms`, extra: { by: "none" } };
      }
      const parsed = parseSelector(target);
      if ("error" in parsed) throw new Error(`longTap: ${parsed.error}; nothing was pressed`);
      const hit = await this.resolveAndTap("longTap", parsed, actionTimeout(args.timeout), hold, sig, ctx, capture);
      return { text: `long-pressed ${selectorName(parsed)} at (${Math.round(hit.target.x)}, ${Math.round(hit.target.y)}) for ${hold} ms`,
        extra: { noul: hit.noul, scores: hit.scores, by: hit.target.by, find_ms: hit.find_ms, scrolls: hit.scrolls || undefined, source: hit.source } };
    })).then(ok);
  }

  async fill(args: { selector?: unknown; ref?: unknown; seq?: unknown; text?: unknown; value?: unknown; timeout?: number }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    const argErr = validateExplicitSeqArgs(args, { allowTopLevelText: true });
    if (argErr !== null) throw new Error(`fill: ${argErr}; nothing was typed`);
    const target = targetFromArgs(args, { allowTopLevelText: true });
    return this.serial("fill", sig, () => this.record("fill", targetKind(target), targetLen(target), async () => {
      const value = args.text !== undefined ? args.text : args.value;
      const toLevel = typeof value === "string" && (LEVEL.test(value) || LEVEL_PAIR.test(value));
      const refTarget = parseRefTarget(target);
      if (refTarget) {
        if ("error" in refTarget) throw new Error(`fill: ${refTarget.error}; nothing was typed`);
        if (typeof value !== "string") throw new Error("fill: `text` must be the text to type; nothing was typed");
        this.guardBeforeRefAction("fill", sig);
        const resolved = this.hooks.engine.resolveSnapshotRef(refTarget.ref, refTarget.seq);
        const wheel = this.hooks.platform === "ios" && isPickerWheel(resolved?.element);
        if (resolved && !wheel) {
          const el = resolved.element;
          const els = this.hooks.engine.currentEls ?? this.hooks.currentEls?.() ?? this.currentOf("tree") ?? [];
          const source = el.src === "screen" ? "screen" : this.screen ? "screen" : "tree";
          const placeable = hasValidFrame(el.frame) && shownOn(el, this.hooks.size());
          if (!placeable) {
            if (isSliderElement(el)) {
              const words = visibleWords(el).trim();
              if (!words) {
                throw new Error(
                  `fill: snapshot ref "${refTarget.ref}" has no valid on-screen frame and no visible words for visual fallback; nothing was moved`,
                );
              }
              const sliderWords = sliderFallbackWords(el);
              if (
                hasDeviceFallbackCollision(els, el, words, "fill")
                || (sliderWords !== "" && norm(sliderWords) !== norm(words) && hasDeviceFallbackCollision(els, el, sliderWords, "fill"))
              ) {
                throw new Error(
                  `fill: snapshot ref "${refTarget.ref}" has no valid on-screen frame and its fallback words ${JSON.stringify(words)} are not unique on this screen; nothing was moved`,
                );
              }
              if (toLevel) {
                if (!sliderWords) {
                  throw new Error(
                    `fill: snapshot ref "${refTarget.ref}" has no valid on-screen frame and no visible words for visual fallback; nothing was moved`,
                  );
                }
                const refSel: Selector = { kind: "text", value: sliderWords, level: true };
                const text = await this.setScreenSlider(el, refSel, value, els, sig, ctx, centre(el.frame));
                if (text !== null) return { text, extra: { by: "ref", noul: null, find_ms: 0, source } };
              }
            }
          } else {
            const center = centre(el.frame);
            const slider = labelledSlider(els, center, el, false, this.hooks.platform);
            const level = slider ? sliderLevel(value, slider.range) : null;
            if (slider && hasValidFrame(slider.frame) && shownOn(slider, this.hooks.size()) && level !== null) {
              return { text: await this.setSlider(slider, level, value, sig, ctx), extra: { by: "ref", noul: null, find_ms: 0, source } };
            }
            if (toLevel) {
              const refSel: Selector = { kind: "text", value: resolved.semanticLabel || el.label || el.desc || refTarget.ref, level: true };
              const ctlRes = labelledControlLookup(els, center, el, sliderLike, false, this.hooks.platform);
              const ctl = ctlRes.match;
              const typed = !sliderLike(ctl) && !ctlRes.rejectedSlider
                && (namesField(refSel) || (!namesSlider(refSel) && LEVEL.exec(value)?.[2] === "" && keyboardUp(els)));
              const maybeSlider = sliderLike(el) || sliderLike(ctl) || !!ctlRes.rejectedSlider
                || (!isField(el, this.hooks.platform) && (LEVEL_PAIR.test(value) || Boolean(LEVEL.exec(value)?.[2]) || namesSlider(refSel)));
              if (!typed && maybeSlider) {
                const text = await this.setScreenSlider(
                  sliderLike(ctl) ? ctl : sliderLike(el) ? el : null,
                  refSel,
                  value,
                  els,
                  sig,
                  ctx,
                  center,
                  el,
                  false,
                );
                if (text !== null) return { text, extra: { by: "ref", noul: null, find_ms: 0, source } };
                if (ctlRes.rejectedSlider || ctlRes.columnExcludedSlider) {
                  throw new Error(
                    `fill: ${sliderNoun(ctlRes.rejectedSlider, refSel, el)} could not be placed for snapshot ref "${refTarget.ref}"; nothing was moved`,
                  );
                }
              } else if (!typed && ctlRes.columnExcludedSlider) {
                throw new Error(
                  `fill: ${sliderNoun(null, refSel, el)} could not be placed for snapshot ref "${refTarget.ref}"; nothing was moved`,
                );
              }
            }
          }
        }
        const capture = this.wantsCapture();
        const targetLabel = resolved?.semanticLabel || undefined;
        const fillEl = resolved?.element;
        const prevDisclosed = this.hooks.engine.disclosedRead;
        const run = () => this.hooks.engine.fill({
          ref: refTarget.ref,
          ...(refTarget.seq !== undefined ? { refSeq: refTarget.seq } : {}),
          text: value,
          clear: true,
          raw: false,
          capture,
          signal: sig,
        });
        const r = this.hooks.withDispatchContext && (targetLabel || fillEl)
          ? await this.hooks.withDispatchContext({ ...(targetLabel ? { targetLabel } : {}), ...(fillEl ? { fillElement: fillEl } : {}) }, run)
          : await run();
        if (!r.ok && r.staleRef) throw this.staleRefError(r);
        if (!this.direct && (r.ok || this.hooks.engine.disclosedRead !== prevDisclosed)) {
          this.hooks.engine.concealRefs();
        }
        if (!r.ok) {
          throw new Error(`fill: ${r.error ?? "fill failed"}`);
        }
        this.actedSinceRead = true;
        this.actions += 1;
        if (r.screen) this.adoptEngineScreen(r.screen);
        const note = typeof r.details?.literal_note === "string" ? `. ${r.details.literal_note}` : "";
        const label = r.semanticLabel || targetLabel || "";
        const by = r.located?.by === "checker" ? "jev" : "ref";
        const source = r.element?.src === "screen" ? "screen" : this.screen ? "screen" : "tree";
        return {
          text: wheel
            ? `set picker wheel ${refTarget.ref} to ${JSON.stringify(value)}`
            : `filled ${label ? `"${label}" (${refTarget.ref})` : refTarget.ref} with ${value.length} characters${note}`,
          extra: { by, noul: r.located?.noul ?? null, find_ms: 0, source },
        };
      }
      if (isPoint(target)) {
        if (typeof value !== "string") throw new Error("fill: `text` must be the text to type; nothing was typed");
        this.guardBeforeRefAction("fill", sig);
        const r = await this.hooks.engine.fill({
          x: target.x,
          y: target.y,
          text: value,
          clear: true,
          raw: false,
          capture: this.wantsCapture(),
          signal: sig,
        });
        if (!this.direct) this.hooks.engine.concealRefs();
        if (!r.ok) throw new Error(`fill: ${r.error ?? "fill failed"}`);
        this.actedSinceRead = true;
        this.actions += 1;
        if (r.screen) this.adoptEngineScreen(r.screen);
        const note = typeof r.details?.literal_note === "string" ? `. ${r.details.literal_note}` : "";
        const source = this.screen ? "screen" : "tree";
        return {
          text: `filled (${Math.round(target.x)}, ${Math.round(target.y)}) with ${value.length} characters${note}`,
          extra: { by: "none", noul: null, find_ms: 0, source },
        };
      }
      const one = parseSelector(target);
      if ("error" in one) throw new Error(`fill: ${one.error}; nothing was typed${toLevel ? " (a slider takes one key, e.g. {desc: \"Media volume\"})" : ""}`);
      if (typeof value !== "string") throw new Error("fill: `text` must be the text to type; nothing was typed");
      const parsed: Selector = toLevel ? { ...one, level: true } : one;
      const hit = await this.resolveTarget("fill", parsed, actionTimeout(args.timeout), sig, ctx);
      const done = { noul: hit.noul, scores: hit.scores, by: hit.target.by, find_ms: hit.find_ms, scrolls: hit.scrolls || undefined, source: hit.source };
      if (this.hooks.platform === "ios" && hit.target.element && isPickerWheel(hit.target.element)) {
        this.acting("fill", sig);
        const r = await this.hooks.engine.fill({ element: hit.target.element, text: value, raw: false, capture: this.wantsCapture(), signal: sig });
        if (!this.direct) this.hooks.engine.concealRefs();
        if (!r.ok) throw new Error(`fill: ${r.error ?? "fill failed"}`);
        this.actedSinceRead = true;
        this.actions += 1;
        if (r.screen) this.adoptEngineScreen(r.screen);
        return { text: `set picker wheel ${selectorName(parsed)} to ${JSON.stringify(value)}`, extra: done };
      }
      const els = this.hooks.currentEls?.() ?? this.currentOf("tree") ?? this.hooks.engine.currentRead?.els ?? [];
      const inferred = parsed.kind === "describe";
      const slider = labelledSlider(els, hit.target, hit.target.element, inferred, this.hooks.platform);
      const level = slider ? sliderLevel(value, slider.range) : null;
      if (slider && hasValidFrame(slider.frame) && shownOn(slider, this.hooks.size()) && level !== null) {
        return { text: await this.setSlider(slider, level, value, sig, ctx), extra: done };
      }
      if (toLevel) {
        const ctlRes = labelledControlLookup(els, hit.target, hit.target.element, sliderLike, inferred, this.hooks.platform);
        const ctl = ctlRes.match;
        const typed = !sliderLike(ctl) && !ctlRes.rejectedSlider
          && (namesField(parsed) || (!namesSlider(parsed) && LEVEL.exec(value)?.[2] === "" && keyboardUp(els)));
        if (!typed && (!ctl || !isField(ctl, this.hooks.platform))) {
          const text = await this.setScreenSlider(
            sliderLike(ctl) ? ctl : null,
            parsed,
            value,
            els,
            sig,
            ctx,
            hit.target,
            hit.target.element,
            inferred,
          );
          if (text !== null) return { text, extra: done };
          if (ctlRes.rejectedSlider || ctlRes.columnExcludedSlider) {
            throw new Error(
              `fill: ${sliderNoun(ctlRes.rejectedSlider, parsed, hit.target.element)} could not be placed for ${selectorName(parsed)}; nothing was moved`,
            );
          }
        }
      }
      const index = fieldIndex(els, hit.target, this.hooks.platform);
      const fieldEl = index !== null ? els.find((e) => e.index === index) : undefined;
      const indexedField = hit.target.by === "tree" && hit.noul === null && index !== null && hit.target.element && isField(hit.target.element, this.hooks.platform)
        ? hit.target.element
        : undefined;
      if (!indexedField) await this.tapAt("fill", hit.target, sig, ctx, {}, tapGateTarget(parsed, hit.target.element),
        tapGateFallback(parsed, hit.target.element), hit.target.by === "tree" && hit.noul === null ? hit.target.element : undefined);
      this.acting("fill", sig);
      const capture = this.wantsCapture();
      const fillAction = () => this.hooks.engine.fill({ text: value, clear: true, raw: false, capture, signal: sig });
      const r = indexedField
        ? await this.hooks.engine.fill({ element: indexedField, text: value, clear: true, raw: false, capture, signal: sig })
        : fieldEl && this.hooks.withDispatchContext
          ? await this.hooks.withDispatchContext({ fillElement: fieldEl }, fillAction)
          : await fillAction();
      if (!this.direct) this.hooks.engine.concealRefs();
      if (!r.ok) throw new Error(`fill: the field was tapped but the device refused the text: ${r.error ?? "fill failed"}`);
      const note = typeof r.details?.literal_note === "string" ? `. ${r.details.literal_note}` : "";
      return { text: `filled ${selectorName(parsed)} with ${value.length} characters${note}`, extra: done };
    })).then(ok);
  }

  async wait(args: { selector?: unknown; ref?: unknown; seq?: unknown; ms?: number; state?: string; timeout?: number; scroll?: boolean }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    const argErr = validateExplicitSeqArgs(args);
    if (argErr !== null) throw new Error(`wait: ${argErr}`);
    if (typeof args.ms === "number") {
      const ms = Number.isFinite(args.ms) ? Math.min(DEVICE_PAUSE_MAX_MS, Math.max(0, Math.round(args.ms))) : NaN;
      return this.serial("wait", sig, () => this.record("wait", null, null, async () => {
        if (!Number.isFinite(ms)) throw new Error("wait: `ms` must be a number of milliseconds");
        this.retireActiveReads();
        try {
          await sleep(ms, sig).catch(() => { throw this.stopped("wait"); });
        } finally {
          this.retireActiveReads();
        }
        return { text: `waited ${ms} ms`, extra: {} };
      })).then(ok);
    }
    const target = targetFromArgs(args);
    return this.serial("wait", sig, () => this.record("wait", targetKind(target), targetLen(target), async () => {
      const refTarget = parseRefTarget(target);
      if (refTarget) {
        if ("error" in refTarget) throw new Error(`wait: ${refTarget.error}`);
        if (args.scroll === true) {
          throw new Error("wait: scroll is not supported for snapshot refs; use a declarative selector to scroll into view");
        }
        const state = args.state === "gone" ? "gone" : "visible";
        const resolved = await this.resolveRefQuery("wait", refTarget, sig);
        const visible = hasValidFrame(resolved.element.frame) && shownOn(resolved.element, this.hooks.size());
        const wantGone = state === "gone";
        if (visible === wantGone) {
          throw new DeviceScriptError(
            "TimeoutError",
            `wait: ${refTarget.ref} is ${visible ? "visible" : "not visible"} (wanted ${wantGone ? "gone" : "visible"})`,
            { by: "ref" },
          );
        }
        return { text: `${refTarget.ref} is ${state}`, extra: { state, by: "ref", find_ms: 0 } };
      }
      const parsed = parseSelector(target);
      if ("error" in parsed) throw new Error(`wait: ${parsed.error}`);
      const state = args.state === "gone" ? "gone" : "visible";
      const timeout = waitTimeout(args.timeout);
      const until = this.now() + timeout;
      const settled = (r: Resolution) => (state === "visible" ? r.why === "found" : r.why === "absent");
      let polled: Awaited<ReturnType<typeof pollResolution>>;
      let walked = 0;
      const listing = this.listing;
      if (listing) {
        if (state === "visible" && args.scroll === true && parsed.kind !== "describe") {
          const span = AbortSignal.any([sig, AbortSignal.timeout(timeout)]);
          try {
            walked = await listing.reveal(parsed, span, ctx);
          } catch (e) {
            if (sig.aborted || !span.aborted) throw e;
          }
        }
        polled = await this.resolveOrStop("wait", sig, () => pollResolution(sig, {
          timeout: Math.max(0, until - this.now()),
          now: this.now,
          onSleep: () => { this.retireActiveReads(); },
        },
          async (poll) => (parsed.kind === "describe"
            ? (state === "visible" ? pollVisible(this.ioFor(ctx, poll), parsed) : pollGone(this.ioFor(ctx, poll), parsed))
            : listing.here(parsed, poll, ctx, true, "wait")), settled));
      } else {
        const element = this.priorMatch(parsed, ctx, sig);
        polled = state === "visible"
          ? await this.resolveOrStop("wait", sig, () => pollResolution(sig,
              { timeout, now: this.now, hint: async (poll) => hintNext(this.ioFor(ctx, poll), parsed, await element()),
                scroll: async (poll) => this.scrollFor(parsed, poll, ctx, await element()),
                onSleep: () => { this.retireActiveReads(); } },
              async (poll) => pollVisible(this.ioFor(ctx, poll), parsed, await element()), settled))
          : await this.resolveOrStop("wait", sig, () => pollResolution(sig, {
              timeout,
              now: this.now,
              onSleep: () => { this.retireActiveReads(); },
            },
              async (poll) => pollGone(this.ioFor(ctx, poll), parsed, await element()), settled));
      }
      const { res } = polled;
      const scrolls = { scrolls: polled.scrolls + walked || undefined };
      if (polled.hit) {
        return { text: `${selectorName(parsed)} is ${state}`, extra: { state, noul: res.noul, scores: res.scores, by: res.by,
          find_ms: polled.find_ms, ...scrolls } };
      }
      if (res.why === "hint") throw this.unresolvedError(res, timeout, `wait: ${res.error}`, scrolls);
      if (res.why === "error" || res.why === "ambiguous") throw this.unresolvedError(res, timeout, `wait: ${res.error}`, scrolls);
      throw this.unresolvedError(res, timeout,
        `wait: ${selectorName(parsed)} was not ${state} within ${timeout} ms${res.error ? ` (${res.error})` : ""}`, scrolls);
    })).then(ok);
  }

  async openApp(args: { app?: unknown; url?: unknown; timeout?: number }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    if (args.url !== undefined) return this.openUrl(args, sig, ctx);
    return this.serial("openApp", sig, () => this.record("openApp", null, null, async () => {
      if (typeof args.app !== "string" || !args.app.trim()) throw new Error("openApp: give the app's package id or bundle identifier");
      const app = appIdFor(args.app, this.hooks.platform) ?? args.app.trim();
      this.acting("openApp", sig);
      const r = await this.hooks.engine.open({ app, raw: true, capture: this.wantsCapture(), signal: sig });
      if (!r.ok) throw new Error(`openApp: the device refused it: ${r.error ?? "open failed"}`);
      return { text: `opened ${app}`, extra: {} };
    })).then(ok);
  }

  private openUrl(args: { app?: unknown; url?: unknown; timeout?: number }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    return this.serial("openApp", sig, () => this.record<{ ok: true; url?: string }>("openApp", null, null, async () => {
      if (this.hooks.platform !== "android") {
        throw new Error("openApp: a url opens only on Android; on an iPhone open the browser and type the address; nothing was sent");
      }
      if (typeof args.url !== "string" || !args.url.trim()) throw new Error("openApp: give the web address as `url`; nothing was sent");
      // Only Chrome's address bar is known by its id, so only Chrome's load can be read back.
      if (args.app !== undefined && args.app !== CHROME_PACKAGE) {
        throw new Error("openApp: a url opens only in Chrome; to use another browser open it with phone_open({app}) and type the address; nothing was sent");
      }
      const raw = args.url.trim();
      const web = webAddress(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
      if ("refused" in web) throw new Error(`openApp: "${raw}" ${web.refused}; nothing was sent`);
      const screen = this.screen, chrome = screen ? createPictureChromePage() : null;
      if (screen && !chrome) throw new Error("openApp: this phone's screen is read from screenshots and no screen reader is available; nothing was sent");
      this.acting("openApp", sig);
      const ms = waitTimeout(args.timeout);
      const load = await chromePageLoad(web.href, ms, {
        read: async () => (screen ? chrome!.map((await screen.fresh(sig)).els, this.hooks.size().height) : (await this.readScreen(ctx, sig, true)).els),
        ...(chrome ? { errorCode: chrome.errorCode } : {}),
        send: (address) => this.hooks.openUrl(address, sig),
        now: () => this.now(),
        sleep: (wait) => sleep(wait, sig).catch(() => { throw this.stopped("openApp"); }),
      });
      if (load.refused !== undefined) throw new Error(`openApp: the device refused it: ${load.refused}`);
      if (load.failed) throw new Error(`openApp: ${load.failed}`);
      if (load.loaded) {
        return { text: `opened ${load.shown} in Lusor's Chrome tab; the page has loaded`, structured: { ok: true as const, url: load.shown }, extra: {} };
      }
      throw new Error(`openApp: ${new URL(web.href).host} did not load within ${ms} ms; the address bar shows "${load.bar}". This phone may have no shell or no Chrome: ` +
        "open the browser with phone_open({app}) and type the address");
    }));
  }

  async goto(args: { route?: unknown; timeout?: number }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    return this.serial("goto", sig, () => this.record("goto", null, null, async () => {
      const route = parseRoute(args.route);
      if ("error" in route) throw new Error(`goto: ${route.error}; nothing was tapped`);
      const timeout = actionTimeout(args.timeout);
      const known = await this.mapRoute(route, timeout, sig, ctx);
      let w: RouteWalk | null = null;
      let mapStale = false;
      if (known.length > 0) {
        try {
          w = await this.walkRoute([...known, ...route], known.length, timeout, sig, ctx);
        } catch (e) {
          if (sig.aborted || !(e instanceof StaleMapStep)) throw e;
          mapStale = true;
        }
      }
      const mapped = w ? Math.max(0, known.length - w.start) : 0;
      w ??= await this.walkRoute(route, 0, timeout, sig, ctx);
      const { names, start, find_ms, scrolls, noul, source } = w;
      const walked = names.length - start;
      const was = start > 0 ? `"${names[start - 1]}"` : "";
      const viaMap = mapped > 0 ? ` (${mapped} on a route the app map recorded)` : "";
      const text = (walked === 0 ? `already on ${was}: nothing was tapped`
        : `went through ${walked} screen${walked === 1 ? "" : "s"}${start > 0 ? ` from ${was}` : ""}${viaMap}`) +
        (mapStale ? "; the app map's route was not on the screen, so the route was walked as given" : "");
      return { text,
        extra: { noul, by: "tree", find_ms, scrolls: scrolls || undefined, steps: walked, ...(start > 0 ? { resumed: start } : {}),
          backs: w.backs || undefined, source, ...(mapped > 0 ? { mapped } : {}), ...(mapStale ? { mapStale: true as const } : {}) } };
    })).then(ok);
  }

  private async mapRoute(route: readonly string[], timeout: number, sig: AbortSignal, ctx: ExtensionToolContext): Promise<string[]> {
    if (!this.hooks.knownRoute) return [];
    let read: DeviceRead;
    try {
      read = this.lastRead !== null && !this.actedSinceRead && this.lastReadMutationSeq === this.hooks.engine.mutationSeq
        ? { els: this.lastEls, text: this.lastRead }
        : await this.readScreen(ctx, AbortSignal.any([sig, AbortSignal.timeout(timeout)]));
    } catch (e) {
      if (sig.aborted) throw this.stopped("goto");
      return [];
    }
    const title = readTitle(read);
    if (norm(title) && route.some((n) => norm(n) === norm(title))) return [];
    if (routeMatches(read.els, route[0]!, this.hooks.size(), title).length > 0) return [];
    const app = this.hooks.foregroundApp();
    let known: string[] | null;
    try {
      known = await this.hooks.knownRoute(route[0]!, { app, title });
    } catch {
      known = null;
    }
    if (sig.aborted) throw this.stopped("goto");
    this.freshRead();
    const prefix = known?.slice(0, -1) ?? [];
    const named = new Set(route.map(norm));
    if (!prefix.length || prefix.some((n) => !n.trim() || named.has(norm(n)) || gotoRefusal(n, null, [], "") !== null)) return [];
    let live: DeviceRead;
    try {
      live = await this.readScreen(ctx, AbortSignal.any([sig, AbortSignal.timeout(timeout)]));
    } catch {
      if (sig.aborted) throw this.stopped("goto");
      return [];
    }
    const now = readTitle(live);
    if (norm(now) && route.some((n) => norm(n) === norm(now))) return [];
    if (routeMatches(live.els, route[0]!, this.hooks.size(), now).length > 0) return [];
    let front: string | null;
    try {
      front = await this.hooks.foregroundNow(sig);
    } catch {
      if (sig.aborted) throw this.stopped("goto");
      return [];
    }
    return front === null || (Boolean(norm(front)) && norm(front) === norm(app)) ? prefix : [];
  }

  private async walkRoute(names: readonly string[], mapped: number, timeout: number, sig: AbortSignal, ctx: ExtensionToolContext): Promise<RouteWalk> {
    const backs = await this.gotoRoot(names, timeout, sig, ctx);
    const start = Math.min(backs.start, names.length);
    let find_ms = 0, scrolls = 0, noul: number | null = null;
    let source: "screen" | "tree" = this.screen ? "screen" : "tree";
    for (const [step, name] of names.entries()) {
      if (step < start) continue;
      const seen = { tapped: false, missing: false };
      const s = await this.gotoStep(step, name, timeout, sig, ctx, seen).catch((e: unknown) => {
        const stale = !sig.aborted && mapped > 0 && step <= mapped && !seen.tapped && seen.missing && e instanceof DeviceScriptError;
        throw stale ? new StaleMapStep(e) : e;
      });
      find_ms += s.find_ms; scrolls += s.scrolls; noul = s.noul;
      if (s.source === "tree") source = "tree";
    }
    return { names, start, backs: backs.backs, find_ms, scrolls, noul, source };
  }

  async map(args: Record<string, unknown>, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    return this.serial("map", sig, () => this.record("map", null, null, async () => {
      if (!this.hooks.crawl) throw new Error("map: crawl is unavailable in this session");
      this.acting("map", sig);
      const r = await this.hooks.crawl(ctx, args, this.progress, sig);
      if (!r.ok) throw new Error(`map: ${this.hooks.egress.project(r.text)}`);
      const map = mapData(r.details);
      return { text: this.direct ? this.hooks.egress.project(mapRowsText(map)) : mapLine(map), structured: map, extra: {} };
    }));
  }

  async scrape(args: Record<string, unknown>, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    return this.serial("scrape", sig, () => this.record("scrape", null, null, async () => {
      if (!this.hooks.scrape) throw new Error("scrape: scrape is unavailable in this session");
      this.acting("scrape", sig);
      const r = await this.hooks.scrape(ctx, args, this.progress, sig);
      if (!r.ok) throw new Error(`scrape: ${this.hooks.egress.project(r.text.replace(/^scrape: /u, ""))}`);
      const d = r.details;
      const page = { url: String(d.url ?? ""), title: String(d.title ?? ""), markdown: String(d.markdown ?? ""),
        screensRead: Number(d.screensRead ?? 0), reachedEnd: d.reachedEnd === true };
      const head = `read ${page.screensRead} screen${page.screensRead === 1 ? "" : "s"} of ${page.url}${page.reachedEnd ? " to its end" : ", end not reached"}`;
      return { text: this.direct ? this.hooks.egress.project(`${head}\n${page.markdown}`) : head, structured: page, extra: {} };
    }));
  }

  async swipe(args: { direction?: unknown; startX?: unknown; startY?: unknown; endX?: unknown; endY?: unknown },
    sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    return this.serial("swipe", sig, () => this.record("swipe", null, null, async () => {
      const dir = args.direction;
      if (dir === "down" || dir === "up" || dir === "left" || dir === "right") {
        const r = await this.pageMove(dir, sig, ctx, this.wantsCapture());
        const feed = typeof r.outcome.details.feed === "string" ? `: ${feedStart(r.outcome.details.feed)}` : "";
        return { text: r.moved ? `swiped ${dir}${feed}` : r.outcome.text, extra: {} };
      }
      const four = [args.startX, args.startY, args.endX, args.endY];
      if (four.every((k) => typeof k === "number" && Number.isFinite(k))) {
        this.acting("swipe", sig);
        const r = await this.hooks.engine.swipe({ startX: Number(args.startX), startY: Number(args.startY),
          endX: Number(args.endX), endY: Number(args.endY), raw: true, capture: this.wantsCapture(), signal: sig });
        if (!r.ok) throw new Error(`swipe: the device refused it: ${r.error ?? "swipe failed"}`);
        return { text: `swiped (${Math.round(Number(args.startX))}, ${Math.round(Number(args.startY))}) → ` +
          `(${Math.round(Number(args.endX))}, ${Math.round(Number(args.endY))})`, extra: {} };
      }
      throw new Error('swipe: pass {direction: "up" | "down" | "left" | "right"}, or startX, startY, endX and endY');
    })).then(ok);
  }

  async scroll(args: { direction?: unknown }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    const dir = args.direction;
    if (dir !== "down" && dir !== "up" && dir !== "left" && dir !== "right") {
      throw new Error('scroll: pass {direction: "up" | "down" | "left" | "right"}');
    }
    return this.swipe({ direction: dir }, sig, ctx);
  }

  async back(sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    return this.serial("back", sig, () => this.record("back", null, null, async () => {
      // On the iPhone the screen's own back button is one tap; the edge swipe is for a screen that shows none. Android's Back is its key.
      const treeBack = () => this.readScreen(ctx, sig, true).then(() => this.hooks.backButton() ?? null, () => null);
      let bb: { x: number; y: number } | null | undefined;
      const listing = this.listing;
      if (listing) {
        bb = await listing.backPoint(sig);
      } else {
        bb = this.hooks.platform === "ios" ? this.hooks.backButton() : null;
        if (bb === undefined) bb = await treeBack();
      }
      const capture = this.wantsCapture();
      if (bb) {
        await this.tapAt("back", bb, sig, ctx, capture ? { capture } : {});
        return { text: "pressed Back", extra: { by: "tree" } };
      }
      this.acting("back", sig);
      const r = await this.hooks.engine.back({ raw: true, capture, signal: sig });
      if (!r.ok) throw new Error(`back: the device refused it: ${r.error ?? "back failed"}`);
      return { text: "pressed Back", extra: {} };
    })).then(ok);
  }

  async pressHome(sig: AbortSignal, _ctx: ExtensionToolContext): Promise<DeviceResult> {
    return this.serial("pressHome", sig, () => this.record("pressHome", null, null, async () => {
      this.acting("pressHome", sig);
      const r = await this.hooks.engine.home({ raw: true, capture: this.wantsCapture(), signal: sig });
      if (!r.ok) throw new Error(`pressHome: the device refused it: ${r.error ?? "home failed"}`);
      return { text: "pressed Home", extra: {} };
    })).then(ok);
  }

  async press(args: { key?: unknown; selector?: unknown; ref?: unknown; seq?: unknown; timeout?: number; irreversible?: boolean }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult> {
    const argErr = validateExplicitSeqArgs(args);
    if (argErr !== null) throw new Error(`press: ${argErr}; nothing was pressed`);
    const target = targetFromArgs(args);
    const irreversible = args.irreversible === true;
    return this.serial("press", sig, () => this.record("press", targetKind(target), targetLen(target), async () => {
      const key = args.key;
      if (!isPressKey(key)) {
        throw new Error(this.hooks.a11yEngine
          ? `press: unknown key ${JSON.stringify(key)}; the keys are ${A11Y_ENGINE_PRESS_KEYS.join(", ")}; nothing was pressed. ${A11Y_ENGINE_MOVE_HINT}`
          : `press: unknown key ${JSON.stringify(key)}; the keys are ${PRESS_KEYS.join(", ")}; nothing was pressed`);
      }
      const ios = this.hooks.platform === "ios";
      const hidKey = ios ? IOS_HID_KEYS[key] : undefined;
      if (ios && key !== "Enter" && key !== "Search" && !(hidKey && await this.hooks.iosHidKeys?.(sig))) throw new Error(`press: the iPhone has no ${key} key; only Enter and Search work there; nothing was pressed`);
      if (this.hooks.a11yEngine && !A11Y_ENGINE_PRESS_KEYS.includes(key)) {
        throw new Error(`press: this phone has no ${key} key; only Enter, Search and Backspace work on it; nothing was pressed. ${A11Y_ENGINE_MOVE_HINT}`);
      }
      let on = "";
      let extra: Partial<DeviceCall> = { key };
      if (target !== undefined) {
        const refTarget = parseRefTarget(target);
        if (refTarget) {
          if ("error" in refTarget) throw new Error(`press: ${refTarget.error}; nothing was pressed`);
          this.guardBeforeRefAction("press", sig);
          const resolved = this.hooks.engine.resolveSnapshotRef(refTarget.ref, refTarget.seq);
          const targetLabel = resolved?.semanticLabel || undefined;
          const run = () => this.hooks.engine.press({
            key,
            ref: refTarget.ref,
            ...(refTarget.seq !== undefined ? { refSeq: refTarget.seq } : {}),
            ...(irreversible ? { irreversible: true } : {}),
            raw: false,
            capture: this.wantsCapture(),
            signal: sig,
          });
          const r = this.hooks.withDispatchContext && targetLabel
            ? await this.hooks.withDispatchContext({ targetLabel }, run)
            : await run();
          if (!r.ok) {
            if (r.staleRef) throw this.staleRefError(r);
            throw new Error(`press: the device refused ${key}: ${r.error ?? "press failed"}`);
          }
          this.actedSinceRead = true;
          this.actions += 1;
          if (r.screen) this.adoptEngineScreen(r.screen);
          const label = r.semanticLabel || targetLabel || "";
          const by = r.located?.by === "checker" ? "jev" : "ref";
          const source = r.element?.src === "screen" ? "screen" : this.screen ? "screen" : "tree";
          return {
            text: `pressed ${key} on ${label ? `"${label}" (${refTarget.ref})` : refTarget.ref}`,
            extra: { key, by, noul: r.located?.noul ?? null, find_ms: 0, source },
          };
        }
        const parsed = parseSelector(target);
        if ("error" in parsed) throw new Error(`press: ${parsed.error}; nothing was pressed`);
        const hit = await this.resolveAndTap("tap", parsed, actionTimeout(args.timeout), null, sig, ctx);
        on = ` on ${selectorName(parsed)}`;
        extra = { ...extra, noul: hit.noul, scores: hit.scores, by: hit.target.by, find_ms: hit.find_ms, scrolls: hit.scrolls || undefined, source: hit.source };
      }
      this.acting("press", sig);
      const r = await this.hooks.engine.press({ key, ...(irreversible ? { irreversible: true } : {}), raw: true, capture: this.wantsCapture(), signal: sig });
      if (!r.ok) throw new Error(`press: the device refused ${key}: ${r.error ?? "press failed"}`);
      return { text: `pressed ${key}${on}`, extra };
    })).then(ok);
  }

  private async resolveRefQuery(verb: "textContent" | "isVisible" | "count" | "wait", refTarget: RefTarget, sig: AbortSignal) {
    const resolved = this.hooks.engine.resolveSnapshotRef(refTarget.ref, refTarget.seq);
    if (resolved) return resolved;
    const loc = await this.hooks.engine.locate(
      { ref: refTarget.ref, ...(refTarget.seq !== undefined ? { seq: refTarget.seq } : {}) },
      { raw: true, purpose: verb, signal: sig },
    );
    if (!loc.ok) {
      if (loc.staleRef) throw this.staleRefError(loc);
      throw new Error(`${verb}: ${loc.error}`);
    }
    const retry = this.hooks.engine.resolveSnapshotRef(refTarget.ref, refTarget.seq);
    if (retry) return retry;
    throw new Error(`${verb}: snapshot ref ${JSON.stringify(refTarget.ref)} could not be resolved`);
  }

  async textContent(args: { selector?: unknown; ref?: unknown; seq?: unknown }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult<{ text: string }>> {
    const argErr = validateExplicitSeqArgs(args);
    if (argErr !== null) throw new Error(`textContent: ${argErr}`);
    return this.serial("textContent", sig, () => this.resolveOrStop("textContent", sig, async () => {
      const refTarget = parseRefTarget(targetFromArgs(args));
      if (refTarget) {
        if ("error" in refTarget) throw new Error(`textContent: ${refTarget.error}`);
        const resolved = await this.resolveRefQuery("textContent", refTarget, sig);
        const text = elementText(resolved.element) || resolved.semanticLabel;
        return { text, structured: { text } };
      }
      const parsed = querySelector(args);
      if ("error" in parsed) throw new Error(`textContent: ${parsed.error}`);
      const listing = this.listing;
      if (listing) {
        if (parsed.kind === "describe") {
          const res = await this.resolveAny(parsed, sig, ctx, true);
          if (res.why !== "found" || !res.target) {
            throw this.unresolvedError(res, null, `textContent: ${res.error ?? `${selectorName(parsed)} was not found`}.`);
          }
          const text = this.textOf(res.target);
          return { text, structured: { text } };
        }
        const text = await listing.textContent(parsed, sig);
        return { text, structured: { text } };
      }
      const res = await this.resolveAny(parsed, sig, ctx);
      if (res.why !== "found" || !res.target) {
        throw this.unresolvedError(res, null, `textContent: ${res.error ?? `${selectorName(parsed)} was not found`}.`);
      }
      const text = this.textOf(res.target);
      return { text, structured: { text } };
    }));
  }

  async isVisible(args: { selector?: unknown; ref?: unknown; seq?: unknown }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult<{ visible: boolean }>> {
    const argErr = validateExplicitSeqArgs(args);
    if (argErr !== null) throw new Error(`isVisible: ${argErr}`);
    return this.serial("isVisible", sig, () => this.resolveOrStop("isVisible", sig, async () => {
      const refTarget = parseRefTarget(targetFromArgs(args));
      if (refTarget) {
        if ("error" in refTarget) throw new Error(`isVisible: ${refTarget.error}`);
        const resolved = await this.resolveRefQuery("isVisible", refTarget, sig);
        const visible = hasValidFrame(resolved.element.frame) && shownOn(resolved.element, this.hooks.size());
        return { text: String(visible), structured: { visible } };
      }
      const parsed = querySelector(args);
      if ("error" in parsed) throw new Error(`isVisible: ${parsed.error}`);
      const listing = this.listing;
      const res = listing && parsed.kind !== "describe"
        ? await listing.here(parsed, sig, ctx, false, "isVisible")
        : !this.screen && treeOnlyFor(this.hooks) ? await resolveSelector(this.ioFor(ctx, sig), parsed, { currentEls: this.currentEls() })
        : await pollVisible(this.ioFor(ctx, sig), parsed,
            this.screen ? null : await this.priorMatch(parsed, ctx, sig)());
      if (res.why === "found") return { text: "true", structured: { visible: true } };
      if (res.why === "absent") return { text: "false", structured: { visible: false } };
      throw new Error(`isVisible: ${res.error}`);
    }));
  }

  async count(args: { selector?: unknown; ref?: unknown; seq?: unknown }, sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult<{ count: number }>> {
    const argErr = validateExplicitSeqArgs(args);
    if (argErr !== null) throw new Error(`count: ${argErr}`);
    return this.serial("count", sig, () => this.resolveOrStop("count", sig, async () => {
      const refTarget = parseRefTarget(targetFromArgs(args));
      if (refTarget) {
        if ("error" in refTarget) throw new Error(`count: ${refTarget.error}`);
        await this.resolveRefQuery("count", refTarget, sig);
        return { text: "1", structured: { count: 1 } };
      }
      const parsed = querySelector(args);
      if ("error" in parsed) throw new Error(`count: ${parsed.error}`);
      if (parsed.kind === "describe") {
        throw new Error("count: describe is resolved on the screen, so it has no count; count needs text, desc or res");
      }
      const listing = this.listing;
      if (listing) {
        const n = await listing.count(parsed, sig);
        return { text: String(n), structured: { count: n } };
      }
      const els = this.currentEls() ?? (await this.readScreen(ctx, sig)).els;
      const matches = oneTarget(matchElements(els, parsed));
      const n = parsed.index !== undefined ? (parsed.index >= 0 && parsed.index < matches.length ? 1 : 0) : matches.length;
      return { text: String(n), structured: { count: n } };
    }));
  }

  async screenshot(sig: AbortSignal, ctx: ExtensionToolContext): Promise<DeviceResult<{ width: number; height: number }>> {
    return this.serial("screenshot", sig, () => this.resolveOrStop("screenshot", sig, async () => {
      const blocked = "screenshot: screenshots are briefly unavailable while a secure entry is being requested; nothing was taken";
      if (!this.hooks.mayContinue()) throw new Error(blocked);
      const taken = await this.hooks.engine.screenshot({ fresh: true, settle: true, signal: sig });
      if (!this.hooks.mayContinue()) throw new Error(blocked);
      const rawBytes = Buffer.from(taken.data, "base64");
      const takenSize = taken.width !== undefined && taken.height !== undefined
        ? { width: taken.width, height: taken.height }
        : undefined;
      const rounded = (s: { width: number; height: number }) => ({ width: Math.round(s.width), height: Math.round(s.height) });
      if (!this.direct) {
        const px = rounded(imageSize(rawBytes) ?? takenSize ?? this.hooks.size());
        return { text: `${px.width}x${px.height}`, structured: px };
      }
      const size = this.hooks.platform === "ios"
        ? this.hooks.knownSize?.(imageSize(rawBytes) ?? takenSize ?? null) ?? null
        : tapSize({ data: taken.data, mimeType: taken.mimeType, ...(takenSize ? { px: takenSize } : {}) }, () => this.hooks.size());
      const px = size ? rounded(size) : undefined;
      const text = px ? `${px.width}x${px.height}` : "Its size in tap coordinates is not known until phone_snapshot reads the screen";
      if (ctx.model?.input.includes("image") !== true) {
        return { text: `${text}. This session's model does not read images, so no picture is returned: read the screen with phone_snapshot, or ask check_image about it.`, structured: px };
      }
      const fitted = (await mapShotImage(rawBytes).catch(() => null)) ?? { data: taken.data, mimeType: taken.mimeType };
      if (!this.hooks.mayContinue()) throw new Error(blocked);
      return { text, structured: px, image: fitted };
    }));
  }
}

function imageSize(b: Buffer): { width: number; height: number } | null {
  const png = pngSize(b);
  if (png || b[0] !== 0xff || b[1] !== 0xd8) return png;
  for (let i = 2; i + 9 <= b.length && b[i] === 0xff;) {
    const marker = b[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

const isPressKey = (v: unknown): v is PressKey => PRESS_KEYS.some((key) => key === v);
export const IOS_HID_KEYS: Partial<Record<PressKey, "backspace" | "tab" | "escape">> = { Backspace: "backspace", Tab: "tab", Escape: "escape" };

const ok = <T>(r: DeviceResult<T>): DeviceResult => ({ ...r, structured: { ok: true as const }, screen: true });

function unresolvedMessage(verb: "tap" | "longTap" | "fill", res: Resolution, timeout: number | null, treeOnly: boolean): string {
  const done = verb === "fill" ? "filled" : "tapped";
  const again = verb === "longTap" ? "phone_longTap" : verb === "fill" ? "phone_type" : "phone_tap";
  const retry = treeOnly
    ? `Call ${again} again with text, desc or res from phone_snapshot, or read the screen.`
    : `Call ${again} again with a describe that names the ${verb === "fill" ? "field" : "item"}, or read the screen.`;
  return res.why === "hint"
    ? `${verb}: not ${done}: ${res.error}. Tap that first, then try again.`
    : `${verb}: not ${done}: ${res.error}${res.why === "absent" && timeout !== null ? ` (waited ${timeout} ms)` : ""}. ${retry}`;
}

async function screenshotAfter(run: DeviceRun, r: DeviceResult, sig: AbortSignal, ctx: ExtensionToolContext):
  Promise<{ screen: string | null; image?: JevImage }> {
  if (r.image) return { screen: null };
  try {
    const shot = await run.screenshot(sig, ctx);
    const seen = shot.image ? (shot.structured ? `a fresh screenshot, ${shot.text} in tap coordinates` : `a fresh screenshot. ${shot.text}`) : shot.text;
    return { screen: seen, ...(shot.image ? { image: shot.image } : {}) };
  } catch (e) {
    if (sig.aborted) throw e;
    return { screen: `no screenshot was taken (${e instanceof Error ? e.message : String(e)}); call phone_snapshot to look` };
  }
}

type ExecuteDeviceTool = (...args: Parameters<DeviceRuns["execute"]>) => ReturnType<ToolDefinition["execute"]>;

function createDeviceToolList(runs: { execute: ExecuteDeviceTool }, fromShot: boolean, a11yEngine: boolean, byok: boolean, omitPictures: boolean): ToolDefinition[] {
  const base = (name: string, description: string, parameters: TSchema, outputSchema?: TSchema) => ({
    name, label: name, description, parameters,
    exposure: "direct" as const,
    namespace: deviceNamespace(fromShot, a11yEngine, omitPictures),
    ...(outputSchema ? { outputSchema } : {}),
  });
  const schema = (extra: Record<string, TSchema>) => Type.Object({ ...extra, progress: Type.Optional(DEVICE_PROGRESS) });
  const withRun = <P,>(fn: (p: P, sig: AbortSignal, ctx: ExtensionToolContext, run: DeviceRun) => Promise<DeviceResult>) =>
    async (toolCallId: string, params: P & { progress?: unknown }, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: ExtensionToolContext) =>
      runs.execute(toolCallId, params?.progress, signal, ctx, (sig, run) => fn(params, sig, ctx, run));
  const withRefRun = <P,>(
    fn: (p: P, sig: AbortSignal, ctx: ExtensionToolContext, run: DeviceRun) => Promise<DeviceResult>,
    opts?: ValidateExplicitSeqOptions,
  ) => {
    const runTool = withRun(fn);
    return async (toolCallId: string, params: P & { progress?: unknown }, signal: AbortSignal | undefined, onUpdate: unknown, ctx: ExtensionToolContext) => {
      const seqErr = validateExplicitSeqArgs(params, opts);
      if (seqErr !== null) throw new Error(seqErr);
      return runTool(toolCallId, params, signal, onUpdate, ctx);
    };
  };
  return [
    { ...base("phone_tap", byok
      ? "Tap an element by current snapshot {ref: \"e4\"} (0 extra checks; StaleRefError carries the fresh screen), or " +
        "one element named by {text}, {desc} or {res} copied from phone_snapshot. A point {x, y} is only for a spot no element covers. " +
        "Set irreversible: true when the tap sends a message, publishes a post, shares, or confirms a payment in any language. " +
        "A declarative selector is waited for (5 s, or timeout) and scrolled into view; when missing or ambiguous it taps nothing and fails with NotFoundError or " +
        "AmbiguousError. No {describe} selector: this session has no screen checker."
      : "Tap one element: pass {ref: \"e4\"} (or {ref: \"e4\", seq}) from the current snapshot for a direct tap with no extra screen check " +
        "(on a stale ref it taps nothing and returns StaleRefError with the fresh snapshot), or a declarative selector {text}, {desc}, {res}, or " +
        "{describe: \"the share icon in the first post\"} when no element names it. A point {x, y} is only for a spot no element covers. " +
        "Set irreversible: true when the tap sends a message, publishes a post, shares, or confirms a payment in any language. " +
        "Declarative selectors wait (5 s, or timeout) and scroll into view; when missing or ambiguous it taps " +
        "nothing and fails with NotFoundError or AmbiguousError.",
        schema({ selector: TargetSchema, timeout: Type.Optional(Type.Number()), irreversible: IRREVERSIBLE_FIELD }), OkSchema),
      prepareArguments: prepareRefTargetArguments,
      execute: withRefRun((p: { selector?: unknown; ref?: unknown; seq?: unknown; timeout?: number; irreversible?: boolean }, sig, ctx, run) => run.tap(p, sig, ctx)) },
    { ...base("phone_longTap", "Press and hold an element by snapshot {ref: \"e4\"} or selector ({text}, {desc}, {res}, {describe}), e.g. to open its context menu; duration in ms, 1000 by default, 300 to 3000.",
        schema({ selector: TargetSchema, duration: Type.Optional(Type.Number()), timeout: Type.Optional(Type.Number()) }), OkSchema),
      prepareArguments: prepareRefTargetArguments,
      execute: withRefRun((p: { selector?: unknown; ref?: unknown; seq?: unknown; duration?: number; timeout?: number }, sig, ctx, run) => run.longTap(p, sig, ctx)) },
    { ...base("phone_type", "Tap a field by snapshot {ref: \"e4\"} or declarative selector ({text}, {desc}, {res}, {describe}), then replace its text; text \"\" empties it. A point {x, y} is only for a spot no element covers. Never for a vault secret: use type_secret. A slider " +
        "(by ref or its label, e.g. {text: \"Media\"}) is set to the value instead, a percent (\"30%\") or a number in its own range, and read " +
        "back; a two-knob range slider takes its two ends (\"20%-80%\"). An iPhone picker wheel is set to a row it has (\"5\", \"30 minutes\", \"PM\").",
        schema({ selector: TargetSchema, text: Type.String(), timeout: Type.Optional(Type.Number()) }), OkSchema),
      prepareArguments: preparePhoneTypeArguments,
      execute: withRefRun(
        (p: { selector?: unknown; ref?: unknown; seq?: unknown; text?: unknown; value?: unknown; timeout?: number }, sig, ctx, run) => run.fill(p, sig, ctx),
        { allowTopLevelText: true },
      ) },
    { ...base("phone_wait", "Wait until a declarative selector's element is visible or gone (state; 10 s by default, 30 s at most), check a current snapshot {ref} visibility without polling, or pause ms " +
        "(5 s at most). Use it to confirm a slow screen arrived; tap, type and goto already wait for their targets.",
        schema({ selector: Type.Optional(SelectorSchema), ms: Type.Optional(Type.Number()),
          state: Type.Optional(Type.Union([Type.Literal("visible"), Type.Literal("gone")])), timeout: Type.Optional(Type.Number()),
          scroll: Type.Optional(Type.Boolean({ description: "With state visible on a declarative selector, scroll the list until the element shows; nothing is tapped (not supported for snapshot refs)." })) }), OkSchema),
      prepareArguments: prepareRefTargetArguments,
      execute: withRefRun((p: { selector?: unknown; ref?: unknown; seq?: unknown; ms?: number; state?: string; timeout?: number; scroll?: boolean }, sig, ctx, run) => run.wait(p, sig, ctx)) },
    { ...base("phone_goto", "Walk to a known screen: route is the names to tap in order, e.g. [\"General\", \"About\"]. Each name is " +
        "the text or desc of exactly one element, scrolled to, confirmed and tapped, and each tap must change the screen; when the first " +
        "name is nowhere it goes Back up to 4 times, and it may follow a route recorded earlier. Navigation only: it never types or " +
        "toggles. timeout is per step.",
        schema({ route: Type.Union([Type.Array(Type.String()), Type.String()]), timeout: Type.Optional(Type.Number()) }), OkSchema),
      execute: withRun((p: { route?: unknown; timeout?: number }, sig, ctx, run) => run.goto(p, sig, ctx)) },
    { ...base("phone_crawl", "Map the list on the screen: every row (pos, text, id, handle), the count, and whether the end is " +
        "proven. It scrolls the list to its top itself, so never scroll first. levels 2 also opens each row; rows filters them; " +
        "a partial map resumes with continueFrom set to the returned next. Use it to inventory or count a list instead of swiping and " +
        "reading by hand.", schema(MAP_OPTION_FIELDS), MapSchema),
      execute: withRun((p: Record<string, unknown>, sig, ctx, run) => run.map(p, sig, ctx)) },
    { ...base("phone_scrape", "Open an app page by its address and read it to its end as Markdown, in one call that changes nothing: " +
        "app://settings/general/about opens the app, then taps each step by its visible name; on Android an http(s) address opens in " +
        "Chrome. A step the screen does not show, or another app's screen, fails it. freshLaunch true starts the app cold first.",
        schema(SCRAPE_FIELDS), ScrapeSchema),
      execute: withRun((p: Record<string, unknown>, sig, ctx, run) => run.scrape(p, sig, ctx)) },
    { ...base("phone_open", "Bring an app to the front by its package id (Android) or bundle id (iPhone), e.g. {app: " +
        "\"com.android.settings\"}; list_apps gives the ids. On Android {url} opens a website in a new Chrome tab.",
        schema({ app: Type.Optional(Type.String()), url: Type.Optional(Type.String()), timeout: Type.Optional(Type.Number()) }),
        Type.Object({ ok: Type.Literal(true), url: Type.Optional(Type.String()) })),
      execute: withRun((p: { app?: unknown; url?: unknown; timeout?: number }, sig, ctx, run) => run.openApp(p, sig, ctx)) },
    { ...base("phone_scroll", "Scroll the page; vertical moves (`up`/`down`) target about 70-80% of the list with a small row overlap, while `left`/`right` swipe horizontally. `direction` names the content to show, not the finger: " +
        "\"down\" shows lower rows (the finger moves up), \"up\" shows higher rows (the finger moves down), \"right\" what is to the " +
        "right (the finger moves left), \"left\" what is to the left. Never run a blind loop of \"up\" scrolls without reading the screen " +
        "between moves, because scrolling up at the top of a mobile browser or feed triggers pull-to-refresh and can reload or clear the page.",
        schema({ direction: Type.Union([Type.Literal("up"), Type.Literal("down"), Type.Literal("left"), Type.Literal("right")],
          { description: "The content to show, not the finger's direction: \"down\" for lower rows." }) }), OkSchema),
      execute: withRun((p: { direction?: unknown }, sig, ctx, run) => run.scroll(p, sig, ctx)) },
    { ...base("phone_swipe", "Drag the finger along its own path from (startX, startY) to (endX, endY), for a drag that is not a " +
        "scroll (dismissing a card, pull-to-refresh). To scroll, use phone_scroll; a `direction` here scrolls the same way.",
        schema({ direction: Type.Optional(Type.Union([Type.Literal("up"), Type.Literal("down"), Type.Literal("left"), Type.Literal("right")],
          { description: "The content to show, not the finger's direction: \"down\" for lower rows." })),
          startX: Type.Optional(Type.Number()), startY: Type.Optional(Type.Number()),
          endX: Type.Optional(Type.Number()), endY: Type.Optional(Type.Number()) }), OkSchema),
      execute: withRun((p: { direction?: unknown; startX?: unknown; startY?: unknown; endX?: unknown; endY?: unknown }, sig, ctx, run) =>
        run.swipe(p, sig, ctx)) },
    { ...base("phone_back", "Go back one step: the screen's own Back button, else the Back key or gesture. It may close only an " +
        "overlay, so read the screen after each.", schema({}), OkSchema),
      execute: withRun((_p: Record<string, never>, sig, ctx, run) => run.back(sig, ctx)) },
    { ...base("phone_home", "Home: leave the app or return to its root.", schema({}), OkSchema),
      execute: withRun((_p: Record<string, never>, sig, ctx, run) => run.pressHome(sig, ctx)) },
    { ...base("phone_press", a11yEngine
        ? "Press a key: Enter or Search submits a search or form, Backspace deletes a character. This phone has no Tab, Escape or " +
          "arrow keys: to move a list use phone_scroll. With a selector, that element is tapped first. Set irreversible: true when the key press sends a message, publishes a post, shares, or confirms a payment in any language."
        : "Press a key: Enter or Search submits a search or form; Android also has Backspace, Tab, Escape and the " +
          "arrows. With a selector, that element is tapped first. Set irreversible: true when the key press sends a message, publishes a post, shares, or confirms a payment in any language.",
        schema({ key: Type.String({ description: (a11yEngine ? A11Y_ENGINE_PRESS_KEYS : PRESS_KEYS).join(", ") }), selector: Type.Optional(SelectorSchema),
          timeout: Type.Optional(Type.Number()), irreversible: IRREVERSIBLE_FIELD }), OkSchema),
      prepareArguments: prepareRefTargetArguments,
      execute: withRefRun((p: { key?: unknown; selector?: unknown; ref?: unknown; seq?: unknown; timeout?: number; irreversible?: boolean }, sig, ctx, run) => run.press(p, sig, ctx)) },
    { ...base("phone_text", "Read one element's text now by snapshot {ref} or selector, with no waiting; returns {text}.",
        schema(QUERY_SELECTOR_FIELDS), Type.Object({ text: Type.String() })),
      prepareArguments: prepareRefTargetArguments,
      execute: withRefRun((p: { selector?: unknown; ref?: unknown; seq?: unknown }, sig, ctx, run) => run.textContent(p, sig, ctx)) },
    { ...base("phone_visible", "Whether a snapshot {ref} or selector's element is on the screen now, with no waiting; returns {visible}.",
        schema(QUERY_SELECTOR_FIELDS), Type.Object({ visible: Type.Boolean() })),
      prepareArguments: prepareRefTargetArguments,
      execute: withRefRun((p: { selector?: unknown; ref?: unknown; seq?: unknown }, sig, ctx, run) => run.isVisible(p, sig, ctx)) },
    { ...base("phone_count", "How many elements on the current screen a snapshot {ref} or selector matches; returns {count}. For a whole list use phone_crawl.",
        schema(QUERY_SELECTOR_FIELDS), Type.Object({ count: Type.Number() })),
      prepareArguments: prepareRefTargetArguments,
      execute: withRefRun((p: { selector?: unknown; ref?: unknown; seq?: unknown }, sig, ctx, run) => run.count(p, sig, ctx)) },
    { ...base("phone_screenshot", byok
      ? "One fresh screenshot to look at yourself, with its size in tap coordinates, the units of phone_tap({selector: {x, y}}) " +
        "and swipes: tap what you see there by its point. A script gets the picture's pixel size only."
      : "One fresh screenshot to look at yourself, with its size in tap coordinates, the units of points, swipes and every box; " +
        "a script gets the picture's pixel size only.", schema({}),
        Type.Object({ width: Type.Number(), height: Type.Number() })),
      execute: withRun((_p: Record<string, never>, sig, ctx, run) => run.screenshot(sig, ctx)) },
  ];
}

function progressCursor(progress: unknown) {
  return isRecord(progress) && isRecord(progress.cursor) ? progress.cursor : undefined;
}

const hasNext = (progress: unknown): boolean => {
  const next = progressCursor(progress)?.next;
  return typeof next === "string" && next.trim() !== "";
};

const refusal = (text: string) => ({ content: [{ type: "text" as const, text }], details: { error: true } });

export interface DeviceStaleRecovery {
  seq: number;
  message: string;
}

/**
 * A session's runs: one per script and one default run for direct device calls. It owns the per-session admission
 * (DEVICE_SCRIPT_WORKER_BOUND), and is what `tool_call` and `tool_result` ask about a codemode call.
 */
export interface DeviceRuns {
  tools: ToolDefinition[];
  begin(key: string): boolean;
  end(key: string, readScreen: boolean, signal?: AbortSignal): Promise<{ screen: string | null; calls: DeviceCall[] }>;
  noteRead(toolCallId: string, read: DeviceRead, source: "screen" | "tree"): void;
  invalidateRead?(key: string): void;
  clearStaleRecovery?(key: string): void;
  consumeStaleRecovery?(key: string): DeviceStaleRecovery | null;
  live(): number;
  execute(toolCallId: string, progress: unknown, signal: AbortSignal | undefined, ctx: ExtensionToolContext,
    work: (sig: AbortSignal, run: DeviceRun) => Promise<DeviceResult>): Promise<Record<string, unknown>>;
}

export function createDeviceRuns(hooks: DeviceHooks): DeviceRuns {
  const admit = hooks.admission ?? createWorkerAdmission(DEVICE_SCRIPT_WORKER_BOUND);
  const scripts = new Map<string, { run: DeviceRun; release: () => void }>();
  let direct: DeviceRun | null = null;
  const tools: ToolDefinition[] = [];
  const runs = {
    tools,
    begin(key) {
      if (scripts.has(key) || !admit.hasRoom(1)) return false;
      scripts.set(key, { run: new DeviceRun(hooks, key, false), release: admit.acquireWorker() });
      return true;
    },
    async end(key, readScreen, signal) {
      const entry = scripts.get(key);
      if (!entry) return { screen: null, calls: [] };
      scripts.delete(key);
      await entry.run.settle();
      const screen = readScreen ? await entry.run.screenForResult(signal) : null;
      entry.release();
      return { screen, calls: entry.run.calls };
    },
    noteRead(toolCallId, read, source) {
      scripts.get(scriptKeyOf(toolCallId))?.run.noteRead(read, source);
    },
    invalidateRead(key) {
      scripts.get(key)?.run.freshRead();
    },
    clearStaleRecovery(key) {
      const entry = scripts.get(key);
      if (entry) entry.run.lastStaleRecovery = null;
    },
    consumeStaleRecovery(key) {
      const entry = scripts.get(key);
      if (!entry) return null;
      const recovery = entry.run.lastStaleRecovery;
      entry.run.lastStaleRecovery = null;
      return recovery;
    },
    live: () => admit.live(),
    async execute(toolCallId, progress, signal, ctx, work) {
      const key = scriptKeyOf(toolCallId);
      const problem = hooks.readMode === "tree" || hooks.requireChecker === false ? null : jevConfigProblem();
      if (problem) throw new Error(`the screen checker is not configured (${problem}), so no target can be found; nothing was sent.`);
      if (!hooks.mayContinue()) {
        throw new Error("screenshots are briefly unavailable while a secure entry is being requested; nothing was sent. Retry when it clears.");
      }
      let run: DeviceRun;
      let release: (() => void) | null = null;
      if (key !== "") {
        const entry = scripts.get(key);
        if (!entry) return refusal(`this device call belongs to a script that already ended; nothing was sent. Call it again directly.`);
        run = entry.run;
        run.lastStaleRecovery = null;
        if (hasNext(progress)) await hooks.progress(progress);
      } else {
        if (!admit.hasRoom(1)) return refusal(DEVICE_SCRIPT_STOPPING);
        release = admit.acquireWorker();
        try { await hooks.progress(progress); } catch (e) { release(); throw e; }
        run = (direct ??= new DeviceRun(hooks, "", true));
        run.freshRead();
      }
      run.note(progress);
      const sig = run.signalFor(signal);
      try {
        const r = await work(sig, run);
        const after = key !== "" || r.screen !== true ? null
          : hooks.byokScreen ? await screenshotAfter(run, r, sig, ctx) : { screen: await run.screenForResult(sig) };
        const image = r.image ?? after?.image;
        const text = formatDeviceText(r.text, hooks.egress, after?.screen ?? null, key === "" ? "Screen after the call:" : "Screen after the script:");
        return {
          content: [{ type: "text" as const, text }, ...(image ? [{ type: "image" as const, ...image }] : [])],
          details: { device_calls: r.call ? [r.call] : [] },
          ...(r.structured !== undefined ? { structuredContent: r.structured as JsonObject } : {}),
        };
      } finally {
        release?.();
      }
    },
  } satisfies DeviceRuns;
  runs.tools = createDeviceToolList(
    runs,
    hooks.readMode === "screen",
    hooks.a11yEngine === true,
    byokTools(hooks),
    hooks.readMode === "tree" || hooks.omitPictures === true,
  );
  return runs;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const isPoint = (v: unknown): v is { x: number; y: number } =>
  isRecord(v)
  && Number.isFinite(v.x)
  && Number.isFinite(v.y)
  && POINT_CONFLICT_KEYS.every((k) => v[k] === undefined);

const selectorKind = (v: unknown): SelectorKind | null => {
  const p = parseSelector(v);
  return "error" in p ? null : p.kind;
};
const selectorLen = (v: unknown): number | null => {
  const p = parseSelector(v);
  return "error" in p ? null : p.value.length;
};
const targetKind = (v: unknown): SelectorKind | "point" | "ref" | null => {
  if (isPoint(v)) return "point";
  const r = parseRefTarget(v);
  if (r) return "error" in r ? null : "ref";
  return selectorKind(v);
};
const targetLen = (v: unknown): number | null => {
  const r = parseRefTarget(v);
  if (r) return "error" in r ? null : r.ref.length;
  return selectorLen(v);
};
