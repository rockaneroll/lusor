import type { JevAnswer, JevImage, JevQuestion } from "./checker.js";
import type { ProfileReadMode } from "./device-profile.js";
import { boxOnFrame, cropFrames, JEV_YES, Q_ROW, Q_TAP_SAFE } from "./frame-box.js";

export { resolveDeviceProfile, observedRoute, DeviceProfileRefusal, type DeviceProfile, type DeviceFacts, type ProfileReadMode } from "./device-profile.js";
export { planPageScroll, type PageScroll } from "./scroll-planner.js";
export {
  BLOCKER_NAME, interruptionIo, interruptionLook, jevInterruption, pastInterruptions, InterruptionStop, POPUP_MAX, POPUP_SETTLE_MS,
  type InterruptionAnswers, type InterruptionFrame, type InterruptionJev, type InterruptionJudge, type InterruptionKind, type InterruptionPress, type InterruptionSeen,
} from "./interruption.js";

type Frame = readonly [number, number, number, number];
type Size = { width: number; height: number };
export type JudgeAsk = (purpose: string, images: Record<string, JevImage>, qs: Record<string, JevQuestion>) => Promise<Record<string, JevAnswer>>;

/** One frame for the screen checker, with its pixel size when that is not the tap-unit size; or why none was taken. */
export type Shot = (JevImage & { px?: Size }) | { error: string };
export const tapSize = (shot: JevImage & { px?: Size }, screen: () => Size): Size => shot.px ?? screen();

/** A frame cache keyed by the session's action count: a frame taken after the last action is reused, never one from before it. */
export function shotCache(take: () => Promise<Shot>, seq: () => number) {
  let c: { seq: number; p: Promise<Shot> } | null = null;
  const fresh = () => (c = { seq: seq(), p: take().catch((e) => ({ error: String(e) })) }).p;
  return {
    prefetch(): void { if (!c || c.seq !== seq()) void fresh(); },
    async get(): Promise<Shot> {
      if (c && c.seq === seq()) { const v = await c.p; if (!("error" in v) && c.seq === seq()) return v; }
      return fresh();
    },
    clear(): void { c = null; },
    prime(shot: Shot): void { c = { seq: seq(), p: Promise.resolve(shot) }; },
  };
}

/** The last answer a lookup gave, returned at once while a new lookup runs behind it; the first call waits for one. An answer
 *  `usable` rejects is returned to its caller but never kept. */
export function revalidating<T>(lookup: () => Promise<T>, usable: (v: T) => boolean): () => Promise<T> {
  let last: { v: T } | null = null, pending: Promise<T> | null = null;
  const refresh = (): Promise<T> => (pending ??= lookup().then((v) => { if (usable(v)) last = { v }; return v; }).finally(() => { pending = null; }));
  return () => {
    if (!last) return refresh();
    refresh().catch(() => undefined);
    return Promise.resolve(last.v);
  };
}

export function kindOf(cls: string): string {
  const c = cls.split(".").pop() ?? cls;
  if (/RadioButton/i.test(c)) return "radio button";
  if (/CheckBox/i.test(c)) return "checkbox";
  if (/^(?:Switch|Toggle|SwitchCompat|SwitchMaterial)$/.test(c)) return "switch";
  if (/^(?:TextField|SecureTextField|SearchField|EditText|AutoCompleteTextView|TextInputEditText)$/.test(c)) return "text field";
  if (/Button/i.test(c)) return "button";
  if (/^Cell$/.test(c)) return "list item";
  if (/^(?:StaticText|TextView)$/.test(c)) return "text";
  if (/^Link$/.test(c)) return "link";
  if (/^Key$/.test(c)) return "key";
  if (/Image/i.test(c)) return "image";
  return "element";
}

/** An element of a read: its visible words (`label`, then `desc`), class, platform id and box in tap units. */
export interface TapElement { label: string; desc?: string; cls: string; identifier: string; frame: Frame }

const TARGET_MAX_SHARE = 0.25;
const area = (f: Frame) => f[2] * f[3];
const holds = (f: Frame, p: { x: number; y: number }) => p.x >= f[0] && p.x <= f[0] + f[2] && p.y >= f[1] && p.y <= f[1] + f[3];

/** The smallest element holding the point, no larger than a quarter of the screen; null when none does. */
export function elementAt<E extends { frame: Frame }>(els: readonly E[], p: { x: number; y: number }, screen: Size): E | null {
  const max = screen.width * screen.height * TARGET_MAX_SHARE;
  let best: E | null = null;
  for (const e of els) {
    if (!holds(e.frame, p) || area(e.frame) > max || area(e.frame) <= 0) continue;
    if (!best || area(e.frame) < area(best.frame)) best = e;
  }
  return best;
}

const IOS_HEADING_VALUE_CLS = /^(?:Link|StaticText|Heading)$/;
const IOS_HEADING_LEVEL = /^[1-6]$/;

/** Whether `value` is an iOS WKWebView HTML heading level (`1`..`6`) on a Link, StaticText, or Heading. */
export const isIosHeadingLevelValue = (cls: string | undefined, value: string | undefined): boolean =>
  Boolean(cls && value && IOS_HEADING_VALUE_CLS.test(cls) && IOS_HEADING_LEVEL.test(value.trim()));

/** The words a target shows on the screen: what the screen checker is asked about. A platform id is never one of them. */
export function visibleWords(el: { label: string; desc?: string; cls?: string; value?: string }): string {
  const label = el.label.trim();
  const desc = (el.desc ?? "").trim();
  const val = (el.value ?? "").trim();
  if (label && desc && isIosHeadingLevelValue(el.cls, val) && label === `${desc} ${val}`) {
    return desc;
  }
  return label || desc;
}

/** Where a read comes from: the phone's accessibility tree, or a tree generated from the picture. Both feed the same locate. */
type ScreenSource = "real_tree" | "generated_tree";
export interface ScreenProvider<E> { readonly source: ScreenSource; read(): Promise<E[]> }

interface InteractOptions {
  /** Strict mode: refuses ambiguous matches when more than one element of a read matches a selector. False: the screen checker finds
   *  the target by its words, as for a target the read does not hold. Default false. */
  strictMultiMatch?: boolean;
}
export const strictMultiMatch = (o: InteractOptions | undefined): boolean => o?.strictMultiMatch ?? false;

/** A target to locate: the words it shows ("" when it shows none), the box its read gives it (null: none), and its kind. */
interface LocateTarget { words: string; frame: Frame | null; kind?: string; questions?: { row: string; vis: string } }

/** Where to act. `found` from the screen checker is the centre of its box (`by` "jev"); from the tree, the centre of the
 *  element's box (`by` "tree"). `hidden`: the checker does not see it; `unsure`: its box is too unsure, or there is none. */
export interface Located {
  verdict: "found" | "hidden" | "unsure";
  x: number; y: number; w: number; h: number;
  by: "jev" | "tree";
  confidence: number | null; noul: number | null;
}

export interface LocateIo {
  readMode: ProfileReadMode;
  ask: JudgeAsk;
  shot(): Promise<Shot>;
  size(): Size;
  /** How a target that shows no words is checked before its tree box is used: `tree_box` asks nothing, `crop` asks whether the
   *  centre of a cut of its box is clear to tap. */
  unlabeled: "tree_box" | "crop";
  mayContinue(): boolean;
}

const wordQuestions = (words: string, kind = "element"): { row: string; vis: string } =>
  ({ row: Q_ROW(words, kind), vis: `Is the ${words} ${kind} visible in \`screen\`, fully or partly?` });

const TAP_CROP_PT = 8;
const NONE: Omit<Located, "verdict"> = { x: NaN, y: NaN, w: NaN, h: NaN, by: "tree", confidence: null, noul: null };

const Q_PLACED_WHOLE = (words: string, image: string, kind = "list item") =>
  `Is the ${kind} in the middle of \`${image}\` fully visible and readable as "${words}", with nothing (a bar, a banner, a keyboard or a menu) covering any part of it?`;

/**
 * A target placed by the caller (a tree box, or a measured place) checked on a cut of the current frame: with `words`, whether it
 * shows whole and readable as them; without, whether the centre of the cut is clear to tap. `null`: the cut could not be taken.
 */
export async function checkPlaced(io: Pick<LocateIo, "ask" | "size" | "mayContinue">, shot: JevImage & { px?: Size }, cut: Frame,
  t: { words?: string; kind?: string }, purpose: string): Promise<{ ok: boolean; noul: number | null } | null> {
  const size = tapSize(shot, io.size);
  const l = Math.max(0, cut[0]), top = Math.max(0, cut[1]), r = Math.min(size.width, cut[0] + cut[2]), b = Math.min(size.height, cut[1] + cut[3]);
  const image = { data: shot.data, mimeType: shot.mimeType };
  const target = r > l && b > top ? (await cropFrames(image, { target: [l, top, r - l, b - top] }, size, io.mayContinue))?.target : undefined;
  if (!target) return null;
  const words = t.words?.trim();
  const q = words ? Q_PLACED_WHOLE(words, "target", t.kind) : Q_TAP_SAFE("target", t.kind);
  const p = (await io.ask(purpose, { target }, { v: { type: "noul", instructions: q } })).v?.noul;
  const noul = typeof p === "number" ? p : null;
  return { ok: noul !== null && noul >= JEV_YES, noul };
}

/**
 * One target located on the current screen. Read mode tree, and a target with no words under `tree_box`, use the centre of its
 * tree box and ask nothing. A target with words is one request to the screen checker, a box and whether it shows, and the point
 * is the centre of the checker's box: the tree's box is never required to agree with it. A target with no words under `crop` is
 * one question on a cut of its tree box, and the point the centre of that box.
 */
export async function locate(io: LocateIo, t: LocateTarget, purpose: string): Promise<Located | { error: string }> {
  const tree = (verdict: Located["verdict"], noul: number | null = null): Located => !t.frame ? { verdict: "unsure", ...NONE, noul }
    : { verdict, x: t.frame[0] + t.frame[2] / 2, y: t.frame[1] + t.frame[3] / 2, w: t.frame[2], h: t.frame[3], by: "tree", confidence: null, noul };
  const words = t.words.trim();
  if (io.readMode === "tree" || (!words && io.unlabeled === "tree_box")) return tree("found");
  if (!words && !t.frame) return { verdict: "unsure", ...NONE };
  const s = await io.shot();
  if ("error" in s) return { error: `the screenshot could not be taken (${s.error})` };
  const { width: W, height: H } = tapSize(s, io.size);
  const image = { data: s.data, mimeType: s.mimeType };
  if (words) {
    const fb = await boxOnFrame(io.ask, purpose, image, W, H, t.questions ?? wordQuestions(words, t.kind));
    return { ...fb, by: "jev" };
  }
  const [fx, fy, fw, fh] = t.frame!;
  const m = TAP_CROP_PT * (W >= 600 ? W / 400 : 1);
  const c = await checkPlaced(io, s, [fx - m, fy - m, fw + 2 * m, fh + 2 * m], { kind: t.kind }, purpose);
  return !c ? tree("unsure") : tree(c.ok ? "found" : "hidden", c.noul);
}

type TapPoint = { x: number; y: number };

/** A tap step's caller: its check of the target right before the tap, what it never presses, and the gesture's send. */
interface TapStepIo<T> {
  /** Right before the tap: the target still under the placed point and the point to send now, or why it gets no tap. */
  fresh(placed: TapPoint): Promise<{ target: T; at: TapPoint } | { refused: string }>;
  /** Why the target must not be pressed at the placed point (a switch, a header), or null. */
  refuse(target: T, placed: TapPoint): string | null;
  dispatch(at: TapPoint, label: string): Promise<{ ok: true } | { ok: false; error: string }>;
}

/** Where a tap step's target is: a point the caller placed (a measured place), or a target `locate` places and `point` turns
 *  into its tap point (a string: why that point gets no tap). */
export type TapPlace = TapPoint | { locate: LocateIo; target: LocateTarget; purpose: string; point(l: Located): TapPoint | string };

type TapStepPlaced<T> = { sent: true; target: T; at: TapPoint } | { sent: false; refused: string; target?: T } | { sent: false; failed: string };
type TapStepResult<T> = TapStepPlaced<T> | { sent: false; located: Located | { error: string } };

/**
 * One tap on a target: placed (`locate` on its words, or the caller's point), checked right before the tap by the caller's
 * `fresh`, refused where `refuse` says so, then sent through `dispatch`. Nothing is sent unless every stage passes; `located` is a
 * target `locate` did not find, `refused` one a stage turned down, `failed` a send the phone refused.
 */
export function tapStep<T>(io: TapStepIo<T>, place: TapPoint, label: string): Promise<TapStepPlaced<T>>;
export function tapStep<T>(io: TapStepIo<T>, place: TapPlace, label: string): Promise<TapStepResult<T>>;
export async function tapStep<T>(io: TapStepIo<T>, place: TapPlace, label: string): Promise<TapStepResult<T>> {
  let placed: TapPoint;
  if ("locate" in place) {
    const l = await locate(place.locate, place.target, place.purpose);
    if ("error" in l || l.verdict !== "found") return { sent: false, located: l };
    const p = place.point(l);
    if (typeof p === "string") return { sent: false, refused: p };
    placed = p;
  } else placed = place;
  const f = await io.fresh(placed);
  if ("refused" in f) return { sent: false, refused: f.refused };
  const no = io.refuse(f.target, placed);
  if (no) return { sent: false, refused: no, target: f.target };
  const r = await io.dispatch(f.at, label);
  return r.ok ? { sent: true, target: f.target, at: f.at } : { sent: false, failed: r.error };
}

const Q_SAME = "Are these two screenshots taken from the same iPhone page?";
const Q_SAME_LIST = "Is the second screenshot the same iPhone page as the first, perhaps scrolled to a different place (to its top, say), so that other rows show? Answer no only when it is a different page.";
const Q_WHICH = "The first screenshot is a list. The second screenshot is the page shown after tapping one row item of that list. Which row item was tapped?";

type OpenAsk = (purpose: string, images: JevImage[], qs: Record<string, JevQuestion>) => Promise<Record<string, JevAnswer>>;

/** The screen checker's word on a tap that should open a row: `picked` the row it says was tapped ("none": none of `rows`; null:
 *  not asked), `sure` when that answer reaches `th`, `same` its probability that the two frames show one page. `byTitle`: it is
 *  not sure, and the caller's unique-title witness stands in for it. */
interface OpenJudgement { picked: string | null; choice: string | null; whichP: number | null; same: number; sure: boolean; byTitle: boolean }

/** The screen checker's probability that `after` is the page `before` shows (`list`: the same list, maybe scrolled elsewhere). */
export async function judgeSame(ask: OpenAsk, purpose: string, before: JevImage, after: JevImage, list = false): Promise<number> {
  const a = await ask(purpose, [before, after], { same: { type: "noul", instructions: list ? Q_SAME_LIST : Q_SAME } });
  return typeof a.same?.noul === "number" ? a.same.noul : NaN;
}

/**
 * The open check of a row tap, crawl's: which of `rows` was tapped and whether the two frames are one page, in one request on the
 * frame before the tap and the frame after it. Plain interact never runs it. `verifyRow` false asks only whether the page
 * changed: a changed page is `tapped`'s, an unchanged one "none".
 */
export async function judgeOpen(ask: OpenAsk, purpose: string, before: JevImage, after: JevImage,
  o: { rows?: readonly string[]; same?: boolean; th?: number; uniqueTitle?: boolean; verifyRow?: boolean; tapped?: string }): Promise<OpenJudgement> {
  if (o.verifyRow === false) {
    const same = await judgeSame(ask, purpose, before, after);
    const picked = !o.rows?.length ? null : same >= (o.th ?? JEV_YES) ? "none" : o.tapped ?? null;
    return { picked, choice: null, whichP: null, same, sure: Number.isFinite(same) && picked !== null, byTitle: false };
  }
  const rows = o.rows ?? [];
  const qs: Record<string, JevQuestion> = {};
  if (rows.length) {
    const criteria: Record<string, string> = Object.fromEntries(rows.map((n, i) => [`r${i}`, `The ${n} row item.`]));
    criteria.none = "None of these rows.";
    qs.which = { type: "choice", instructions: Q_WHICH, criteria };
  }
  if (o.same !== false) qs.same = { type: "noul", instructions: Q_SAME };
  const a = await ask(purpose, [before, after], qs);
  const choice = a.which?.choice ?? null, c = a.which?.confidence;
  const picked = !rows.length ? null : choice && /^r\d+$/.test(choice) ? rows[Number(choice.slice(1))] ?? "none" : "none";
  const whichP = typeof c === "number" && Number.isFinite(c) ? c : null;
  const sure = whichP !== null && whichP >= (o.th ?? JEV_YES);
  const same = typeof a.same?.noul === "number" ? a.same.noul : NaN;
  return { picked, choice, whichP, same, sure, byTitle: !!o.uniqueTitle && !sure };
}
