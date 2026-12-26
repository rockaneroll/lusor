
import {
  BACK_QUESTIONS, GOTO_BACK_MAX, IOS_BOTTOM_BAR_SHARE, IOS_NAV_BAR_BOTTOM, isBackButton, oneTarget, PAGE_MOVE_CONTENT_SAME, sameListingTexts,
  type ListedWords,
} from "./extensions/device-tools.js";
import { isScreenNavBackText, screenNavBack } from "./screen-reader.js";
import { ReadEvidence, numbersRead, schemaEnumValues } from "@lusor/local/row-grounding";
import { locate, type JudgeAsk, type Located } from "@lusor/local/interact-core";
import { TAB_BAR_SHARE, tabLabels } from "@lusor/local/tab-bar";
import { appIdFor } from "@lusor/format";
import type { ListingRead } from "@lusor/local/listing-tree";
import type { JevImage } from "@lusor/local/checker";
import { bandSame } from "@lusor/local/list-shift";
import { IOS_BAR_MIN_PT, iosStatusBarTapPoint } from "@lusor/local/ios-status-bar-tap";
import { CHROME_PACKAGE, webAddress } from "./chrome-webview.js";
import type { VideoQuery, VideoReference, WatchedVideo } from "./video-types.js";

/** One format this step can answer. Firecrawl's list is larger; anything else is refused, never silently dropped. */
export type ScrapeFormat = "markdown" | "screenshot" | "video" | ScrapeFullPage | ScrapeJson | ScrapeVideo;

export interface ScrapeVideo extends VideoQuery {
  type: "video";
  includeTranscript?: boolean;
  includeFrames?: boolean;
  includeComments?: boolean;
}

export const isVideoFormat = (format: unknown): format is "video" | ScrapeVideo =>
  format === "video" || (format !== null && typeof format === "object" && "type" in format && format.type === "video");

/** `{type: "screenshot", fullPage: true}`: a picture of every screen the read went through, not only the first. */
export interface ScrapeFullPage {
  type: "screenshot";
  fullPage: true;
}

/** How many screens a scrape reads when the caller does not say, the first one included. */
export const SCRAPE_MAX_SCREENS = 10;
/** The most screens one scrape may be asked to read (a screen is a page move and a read, seconds on a phone). */
export const SCRAPE_MAX_SCREENS_LIMIT = 50;

/** `{type: "json", schema}`: the fields the caller wants read off the screen. */
export interface ScrapeJson {
  type: "json";
  schema: Record<string, unknown>;
}

export interface ScrapeSpec {
  /** The address as written: `app://<app>/<path>`, host a Lusor name or a raw id. */
  url: string;
  formats: ScrapeFormat[];
  /** The most screens the page is read over, its first included (SCRAPE_MAX_SCREENS when unset); 1 reads only the first. */
  maxScreens?: number;
  /** The app that opens a web address, a Lusor name or a raw id (Chrome when unset). */
  app?: string;
  /** With `video`, the most videos watched (`scrape-video.ts` clamps it). */
  maxVideos?: number;
  /** With `video`, the seconds a video that has not looped is watched. */
  maxSecondsPerVideo?: number;
  /** With `video`, tap "more" to read each whole caption; on unless false. */
  captureCaptions?: boolean;
  /** The address's app stopped and launched cold, so the open starts on its first screen with no back-out and no move to its top. */
  freshLaunch?: boolean;
}

/** Firecrawl's document metadata, as this API fills it. */
export interface ScrapeMetadata {
  /** The task id, which is its session id. */
  scrapeId: string;
  /** The address of the screen the read ended on. A walk that does not reach the address fails, so today it is
   * the address followed. */
  url: string;
  /** The address as the caller wrote it (Firecrawl's `sourceURL`). */
  sourceURL: string;
  /** The screen's navigation-bar title or page heading, when the read found one. */
  title?: string;
  /** The foreground app's id, when the read named one. */
  app?: string;
  /** The phone the task ran on. */
  device?: string;
  /** The json values the screen did not hold, so the value is `null`, each by its JSON path (`rows[1].value`). */
  unverified?: string[];
  /** How many screens of the page were read: 1 for a page that does not scroll, at most `maxScreens`. */
  screensRead: number;
  /** Whether the read saw the page stop moving; false when `maxScreens` ended it or its stop is unproven, with rows possibly left below. */
  reachedEnd: boolean;
  /** With `video`, how many videos were watched. */
  videosRead?: number;
  /** With `video`, the whole seconds watched, Σ endMs - startMs. */
  videoSecondsWatched?: number;
  durationMs: number;
}

/** Firecrawl's document shape: the Markdown, the asked-for fields, the picture, and how it was read. */
export interface ScrapeDocument {
  markdown?: string;
  json?: unknown;
  /** The first screen's own picture, as a PNG data URL. */
  screenshot?: string;
  /** With `{type: "screenshot", fullPage: true}`, every screen read, top to bottom, one PNG data URL each. */
  screenshots?: string[];
  /** Where `screenshot` was stored instead (`scrape-pictures.ts`); the API answers it as a signed link. */
  screenshotKey?: string;
  /** Where `screenshots` were stored instead, in the same order. */
  screenshotKeys?: string[];
  /** With `video`, one entry per video watched. */
  videos?: WatchedVideo[];
  /** Why a video scrape stopped before `maxVideos`, keeping the videos it watched. */
  warning?: string;
  metadata: ScrapeMetadata;
}

/** The document of the screen an interact turn ended on: a scrape's, without an address it was reached by. */
export type TurnDocument = Omit<ScrapeDocument, "metadata"> & { metadata: Omit<ScrapeMetadata, "url" | "sourceURL"> };

/**
 * How a completed turn sent with formats ends: the document of its screen, or why there is none. The read comes
 * after the turn's phone actions, so a read that fails leaves the turn completed with its answer; failing it would have the
 * caller retry, and repeat those actions, to get a document.
 */
export async function turnEnding(
  read: () => Promise<TurnDocument>,
): Promise<{ turn_document: TurnDocument } | { turn_document_error: string }> {
  try {
    return { turn_document: await read() };
  } catch (error) {
    return { turn_document_error: `document_unread: the screen the turn ended on could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export class ScrapeAddressError extends Error {}

/** A step the screen did not match, or did not move on from: the run's own failure, naming that step. */
export class ScrapeStepError extends Error {
  constructor(
    message: string,
    readonly step: number,
    /** The path part that did not match, kept here so a caller can name it without parsing the message. */
    readonly segment: string,
  ) {
    super(message);
    this.name = "ScrapeStepError";
  }
}

/** On iOS, a gesture through the floating bottom search bar or a pull-down at the top can open search instead of moving the list. */
class ScrapeSearchError extends ScrapeStepError {
  constructor(message: string, step: number, segment: string) {
    super(message, step, segment);
    this.name = "ScrapeSearchError";
  }
}

export interface ScrapeAddress {
  /** The host: a Lusor app name (`settings`) or a raw package / bundle id (`com.apple.Preferences`). */
  app: string;
  /** The path's parts, decoded, in order. Empty for the app's opening screen. */
  path: string[];
}

export interface WebAddress {
  web: string;
  /** The app the view intent is aimed at, named as an `app://` host is (Chrome's package by default); every read
   *  of the page is checked against it. */
  app: string;
}

export type PageAddress = ScrapeAddress | WebAddress;

export interface ScrapeElement {
  label: string;
  desc: string;
  /** The accessibility identifier, where the listing names one: a navigation bar's back is the platform's own id. */
  ident?: string;
  value: string;
  type: "row" | "switch" | "button" | "icon" | "back" | "key" | "text";
  frame: [number, number, number, number];
  /** A switch's state from the pixels, null when it is not a switch. */
  on?: boolean | null;
  /** The read was built from the screen's pixels, so `device.goto`'s row rule applies (`sameRow`); absent: from the tree. */
  src?: "screen";
  /** The label's lines, when it is drawn on more than one (Android's title over its summary). */
  lines?: string[];
  /** The tree names it a text or search field, not static text. */
  field?: true;
}

export interface ScrapeScreen {
  app: string;
  title: string;
  els: ScrapeElement[];
  reads?: readonly ListingRead[];
  /** The frame it was read from, sized for the screen checker (absent: not known, so no popup is looked for on it). */
  shot?: JevImage;
  /** The screen's own tap units, the units the frames are in: where the navigation bar's back sits. */
  size: { width: number; height: number };
  statusBarEnd?: number;
  /** Android's activity in front when it was read (`package/activity`), as the app check reads it (absent: not known). */
  activity?: string;
  still?: true;
  cannotScrollDown?: true;
}

/** Android Settings' own first screen, by its activity; its pages run as other activities (`.SubSettings`,
 *  `.spa.SpaActivity`). */
const ANDROID_SETTINGS_ROOT = "com.android.settings/.Settings";

/**
 * `app://settings/general/about` → `{app: "settings", path: ["general", "about"]}`.
 *
 * An http(s) address is a web page, opened in Chrome, or in `app`. Any other scheme is a real deep link the
 * phone opens itself, which this step does not do yet. An `app://` address names its own app, so an `app` naming
 * another is refused. A malformed address or `app` is refused here, before any phone is held.
 */
export function parseAddress(url: string, appOption?: unknown): PageAddress {
  const app = appOption === undefined ? undefined : appName(appOption);
  const at = url.trim();
  if (/^https?:\/\//iu.test(at)) {
    const web = webAddress(at);
    if ("refused" in web) throw new ScrapeAddressError(`"${at}" ${web.refused}, so it is not a web address this call opens`);
    return { web: web.href, app: app ?? CHROME_PACKAGE };
  }
  const m = /^app:\/\/([^/?#\s]+)(\/[^?#\s]*)?$/iu.exec(at);
  if (!m) {
    throw new ScrapeAddressError(
      `"${at}" is not an address this call follows: write app://<app>/<path>, for example app://settings/general/about, or an http(s) web address`,
    );
  }
  const host = decodePart(m[1] ?? "");
  if (!host) throw new ScrapeAddressError(`"${at}" names no app`);
  if (app && !sameApp(host, app)) {
    throw new ScrapeAddressError(`"${at}" already names its app, ${host}, and app "${app}" names another: drop app, or address that app`);
  }
  const path = (m[2] ?? "")
    .split("/")
    .filter((part) => part.length > 0)
    .map(decodePart);
  return { app: host, path };
}

function appName(app: unknown): string {
  if (typeof app !== "string") throw new ScrapeAddressError("app must be a string");
  const name = app.trim();
  if (!/^[A-Za-z0-9._-]{1,256}$/u.test(name)) throw new ScrapeAddressError("app is a Lusor app name or a package / bundle id");
  return name;
}

function sameApp(a: string, b: string): boolean {
  if (a.trim().toLowerCase() === b.trim().toLowerCase()) return true;
  return (["android", "ios"] as const).some((platform) => {
    const id = appIdFor(a, platform);
    return id !== null && id === appIdFor(b, platform);
  });
}

function decodePart(part: string): string {
  try {
    return decodeURIComponent(part).trim();
  } catch {
    return part.trim();
  }
}

/**
 * A path part as the screen's name: `software-update` → `software update`. Both sides go through one comparison, so `Wi-Fi`,
 * `wi-fi`, `wi_fi` and `Wi Fi` are the same name.
 */
function segmentName(segment: string): string {
  return normalizeName(segment);
}

export function normalizeName(value: string): string {
  return value.normalize("NFKC").replace(/[-_\s]+/gu, " ").trim().toLowerCase();
}

const centreOf = (frame: readonly [number, number, number, number]) => ({
  x: Math.round(frame[0] + frame[2] / 2),
  y: Math.round(frame[1] + frame[3] / 2),
});

const areaOf = (f: readonly [number, number, number, number]) => Math.max(0, f[2]) * Math.max(0, f[3]);
const holds = (f: readonly [number, number, number, number], p: { x: number; y: number }) =>
  p.x >= f[0] && p.x <= f[0] + f[2] && p.y >= f[1] && p.y <= f[1] + f[3];

const TAPPABLE: readonly ScrapeElement["type"][] = ["row", "button", "switch", "text"];

function navBarBottom(screen: { size: ScrapeScreen["size"] }, platform: ScrapeIo["platform"]): number {
  const density = screen.size.width / 411;
  return platform === "ios" ? IOS_NAV_BAR_BOTTOM : Math.round(40 * density) + 60 * Math.max(1.5, density);
}

function navBackOf(screen: ScrapeScreen, platform: ScrapeIo["platform"]): ScrapeElement | null {
  const maxY = navBarBottom(screen, platform);
  if (screen.els.some((e) => e.src === "screen")) return screenNavBack(screen.els, screen.size, maxY);
  const back = screen.els.find((e) => isBackButton(e) && e.frame[2] * e.frame[3] > 0);
  return back && back.frame[1] + back.frame[3] / 2 <= maxY ? back : null;
}

/** Android Settings draws search in the top bar; iOS can float it over the bottom of the list. OCR may report the search magnifier as a Q. */
function searchField(
  e: ScrapeElement,
  screen: { els: readonly ScrapeElement[]; size: ScrapeScreen["size"] },
  platform: ScrapeIo["platform"],
): boolean {
  const { y } = centreOf(e.frame);
  const floor = platform === "ios" ? screen.size.height * (1 - IOS_BOTTOM_BAR_SHARE) : screen.size.height;
  if (y >= navBarBottom(screen, platform) && y < floor) return false;
  const words = normalizeName(e.label);
  if (/^q ?search\b/u.test(words)) return true;
  if (e.type === "row" || !/^search\b/u.test(words)) return false;
  return screen.els.some((o) => fieldMagnifier(e, o)) || (y >= floor ? e.frame[2] >= screen.size.width / 2 : words !== "search");
}

function fieldMagnifier(field: ScrapeElement, o: ScrapeElement): boolean {
  return o !== field && ["q", "search"].includes(elementWords(o)) && (holds(field.frame, centreOf(o.frame)) ||
    (sameBand(o, field) && Math.abs(field.frame[0] - (o.frame[0] + o.frame[2])) <= field.frame[3]));
}

function searchedApp(screen: ScrapeScreen, platform: ScrapeIo["platform"]): string {
  for (const e of screen.els) {
    const words = e.label.trim().replace(/^(?:q ?)?search\s+/iu, "");
    if (searchField(e, screen, platform) && appIdFor(normalizeName(words).replace(/ /gu, "-"), platform) === screen.app) return words;
  }
  return "";
}

/**
 * iOS 27 draws a page's heading in its content (General's large "General" over a description card), so the first
 * content line names the page — and only when that line is no control's: a row's label is the row's.
 */
export function pageHeading(screen: ScrapeScreen, platform: ScrapeIo["platform"]): ScrapeElement | undefined {
  if (screen.title.trim()) return;
  const barBottom = navBarBottom(screen, platform);
  const lines = readingOrder(screen.els.filter((e) => !searchField(e, screen, platform)));
  const own = (e: ScrapeElement) =>
    !screen.els.some((o) => o !== e && o.type !== "text" && holds(o.frame, centreOf(e.frame)));
  const title = lines.find((e) =>
    e.type === "text" && e.frame[1] < barBottom && e.frame[0] < screen.size.width * 0.25 && e.label.trim() && own(e),
  );
  if (title) return title;
  const first = lines.find((e) =>
    TAPPABLE.includes(e.type) && e.frame[1] >= barBottom && e.label.trim(),
  );
  if (first?.type !== "text" || (first.lines?.length ?? 0) > 1 || !own(first)) return;
  return first;
}

function listRow(e: ScrapeElement, screen: ScrapeScreen, platform: ScrapeIo["platform"]): boolean {
  if (platform !== "android" || e.type !== "text" || e.frame[1] < navBarBottom(screen, platform)) return false;
  const lines = screen.els.filter((o) => o.type === "text");
  const gap = (a: ScrapeElement, b: ScrapeElement) => b.frame[1] - a.frame[1] - a.frame[3];
  const atEdge = (a: ScrapeElement, b: ScrapeElement) => Math.abs(a.frame[0] - b.frame[0]) <= a.frame[3] / 2;
  const summarised = (t: ScrapeElement) =>
    lines.some((s) => s !== t && atEdge(t, s) && s.frame[1] > t.frame[1] && gap(t, s) < s.frame[3] / 2);
  return lines.some((o) => o !== e && atEdge(e, o) && gap(e, o) >= o.frame[3] / 2 &&
    Math.abs(o.frame[3] - e.frame[3]) <= e.frame[3] / 5 && (summarised(e) || summarised(o)));
}

function sameTarget(a: ScrapeElement, b: ScrapeElement): boolean {
  const [ax, ay, aw, ah] = a.frame;
  const [bx, by, bw, bh] = b.frame;
  const overlaps =
    Math.max(ax, bx) < Math.min(ax + aw, bx + bw) &&
    Math.max(ay, by) < Math.min(ay + ah, by + bh);
  return overlaps || (holds(a.frame, centreOf(b.frame)) && areaOf(a.frame) >= areaOf(b.frame));
}

function iconWords(desc: string): string {
  return desc.replace(/\s*\([^)]*\)\s*$/u, "");
}

function labelNames(e: ScrapeElement, name: string): boolean {
  if (!e.label.trim()) return false;
  const lines = e.lines ?? [];
  return normalizeName(e.label) === name || lines.some((_, k) => k > 0 && normalizeName(lines.slice(0, k).join(" ")) === name);
}

function stepWords(e: ScrapeElement, name: string): string | undefined {
  const lines = e.label.trim() ? e.lines ?? [] : [];
  return [e.label, ...lines.slice(1).map((_, k) => lines.slice(0, k + 1).join(" ")), iconWords(e.desc), e.desc]
    .map((w) => w.trim()).find((w) => w !== "" && normalizeName(w) === name);
}

interface StepTarget {
  el: ScrapeElement;
  row: string;
  name: string;
}

function rowWords(els: readonly ScrapeElement[], target: ScrapeElement): string {
  const name = target.label.trim() || target.desc.trim();
  const band = els.filter((e) => e === target || (e.type !== "back" && sameBand(e, target)));
  const rest: string[] = [];
  const said = new Set([normalizeName(name)]);
  for (const e of readingOrder(band)) {
    for (const word of [e.label.trim() || e.desc.trim(), e.value.trim()]) {
      const key = normalizeName(word);
      if (!key || said.has(key)) continue;
      said.add(key);
      rest.push(word);
    }
  }
  return [name, ...rest].join(" · ");
}

/**
 * The distinct targets a step names on one screen: its label or its icon's name is the step's name, exactly. A row's drawn label
 * and the icon named the same are one target (`oneTarget`); two separate rows of one name stay two, which a step refuses.
 */
function stepTargets(screen: ScrapeScreen, segment: string, platform: ScrapeIo["platform"]): StepTarget[] {
  const { els } = screen;
  const name = segmentName(segment);
  const heading = pageHeading(screen, platform);
  const bar = navBarBottom(screen, platform), middle = screen.size.width / 2;
  const barTitle = (e: ScrapeElement) => e.frame[1] + e.frame[3] <= bar && e.frame[2] < middle &&
    Math.abs(centreOf(e.frame).x - middle) <= e.frame[3];
  const named = oneTarget(els.filter((e) => e !== heading && !barTitle(e) && stepWords(e, name) !== undefined));
  const targets: { el: ScrapeElement; name: string }[] = [];
  for (const hit of named) {
    const better = named.find(
      (other) => other !== hit && sameTarget(other, hit) && TAPPABLE.indexOf(other.type) < TAPPABLE.indexOf(hit.type),
    );
    if (better) continue;
    const holder = els
      .filter((e) => TAPPABLE.includes(e.type) && e !== hit && holds(e.frame, centreOf(hit.frame)))
      .sort((l, r) => areaOf(l.frame) - areaOf(r.frame))[0];
    targets.push({ el: holder && holder.type !== "text" ? holder : hit, name: stepWords(hit, name)! });
  }
  const distinct = targets.filter((t, i) => targets.findIndex((o) => sameTarget(o.el, t.el)) === i);
  return distinct.map((t) => ({ ...t, row: rowWords(els, t.el) }));
}

function ordinal(n: number): string {
  const suffix = n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th";
  return `${n}${suffix}`;
}

const AMBIGUOUS_SHOWN = 5;

function ambiguousStep(step: number, segment: string, matches: readonly StepTarget[]): ScrapeStepError {
  const shown = matches.slice(0, AMBIGUOUS_SHOWN).map((m, i) => `${ordinal(i + 1)}: ${m.row}`);
  if (matches.length > AMBIGUOUS_SHOWN) shown.push(`and ${matches.length - AMBIGUOUS_SHOWN} more`);
  return new ScrapeStepError(
    `step ${step} ("${segment}") is ambiguous: ${matches.length} targets carry the name "${segmentName(segment)}" ` +
      `(${shown.join("; ")})`,
    step,
    segment,
  );
}

function noSuchStep(step: number, segment: string, scrolls = 0): ScrapeStepError {
  const moves = scrolls === 1 ? "1 page move" : `${scrolls} page moves`;
  return new ScrapeStepError(
    `step ${step} ("${segment}") is not on this screen` +
      `${scrolls ? ` or in ${moves} up and down the list` : ""}: nothing is named "${segmentName(segment)}"`,
    step,
    segment,
  );
}

/**
 * The element a route step names, by the fixed rules.
 *
 * A name the screen shows on two different targets is refused rather than picked — the rule `device.goto` follows for
 * look-alikes, and a step's: the error lists each match's position and the words its row draws. The error carries the step's
 * index and name, so the run says which step it was.
 */
function matchStep(
  screen: ScrapeScreen,
  step: number,
  segment: string,
  platform: ScrapeIo["platform"],
): ScrapeElement {
  const targets = stepTargets(screen, segment, platform);
  if (targets.length === 0) throw noSuchStep(step, segment);
  if (targets.length > 1) throw ambiguousStep(step, segment, targets);
  const [target] = targets;
  if (!(target.el.frame[2] > 0 && target.el.frame[3] > 0)) {
    throw new ScrapeStepError(
      `step ${step} ("${segment}") is on this screen but has no size to tap`,
      step,
      segment,
    );
  }
  return target.el;
}

function screenChanged(
  before: { title: string },
  after: ScrapeScreen,
  matched: ScrapeElement,
  segment: string,
): boolean {
  if (normalizeName(before.title) !== normalizeName(after.title)) return true;
  const at = centreOf(matched.frame);
  const now = after.els.find((e) => holds(e.frame, at));
  if (!now) return true;
  const name = segmentName(segment);
  const sameName =
    labelNames(now, name) ||
    (!!now.desc && normalizeName(iconWords(now.desc)) === name);
  const sameFrame =
    Math.abs(now.frame[1] - matched.frame[1]) <= 2 && Math.abs(now.frame[3] - matched.frame[3]) <= 2;
  return !(sameName && sameFrame);
}

const ROW_LABEL_SHARE = 0.55;

function sameBand(a: ScrapeElement, b: ScrapeElement): boolean {
  const height = Math.min(a.frame[3], b.frame[3]);
  const overlap = Math.min(a.frame[1] + a.frame[3], b.frame[1] + b.frame[3]) - Math.max(a.frame[1], b.frame[1]);
  return height > 0 && overlap >= 0.5 * height;
}

function elementValue(e: ScrapeElement): string {
  const state = e.type === "switch" ? (e.on === true ? "on" : e.on === false ? "off" : "") : "";
  return [e.value.trim(), state].filter(Boolean).join(", ");
}

function elementLine(e: ScrapeElement): string {
  const right = elementValue(e);
  return `- **${e.label.trim()}**${right ? `: ${right}` : ""}`;
}

const ROW_NAME: readonly ScrapeElement["type"][] = ["text", "row", "switch"];

const iconGlyph = (e: ScrapeElement, name: ScrapeElement): boolean =>
  e.type === "text" && e.label.trim().length <= 4 && !/\p{L}/u.test(e.label) && e.frame[0] + e.frame[2] <= name.frame[0];

function bandLines(band: readonly ScrapeElement[], width: number): string[] {
  const row = [...band].sort((l, r) => l.frame[0] - r.frame[0]);
  const lead = row.filter((e) => e.frame[0] < width * ROW_LABEL_SHARE);
  const name = lead.at(-1);
  if (!name || !ROW_NAME.includes(name.type) || lead.some((e) => e !== name && !iconGlyph(e, name))) {
    return band.map(elementLine);
  }
  const value = [elementValue(name), ...row.filter((e) => !lead.includes(e)).map((e) => [e.label.trim(), elementValue(e)]
    .filter(Boolean).join(" "))].filter(Boolean).join(" ");
  return [`- **${name.label.trim()}**${value ? `: ${value}` : ""}`];
}

function androidRows(els: readonly ScrapeElement[]): ScrapeElement[] {
  const plain = (e: ScrapeElement) => e.type === "text" && !e.value && !e.lines;
  const under = (a: ScrapeElement, b: ScrapeElement) => {
    const height = Math.min(a.frame[3], b.frame[3]);
    const gap = b.frame[1] - (a.frame[1] + a.frame[3]);
    return a !== b && plain(a) && plain(b) && Math.abs(a.frame[0] - b.frame[0]) <= 0.25 * height &&
      gap > -0.25 * height && gap <= 0.5 * height;
  };
  const below = (a: ScrapeElement) => els.filter((b) => under(a, b));
  const paired = new Set<ScrapeElement>();
  return els.flatMap((e): ScrapeElement[] => {
    if (paired.has(e)) return [];
    if (e.lines && e.lines.length > 1) {
      const [title = "", ...summary] = e.lines;
      return [{ ...e, label: title, value: [...summary, e.value.trim()].filter(Boolean).join(" ") }];
    }
    const [summary, ...more] = els.some((a) => under(a, e)) ? [] : below(e);
    if (!summary || more.length || below(summary).length) return [e];
    paired.add(summary);
    const left = Math.min(e.frame[0], summary.frame[0]);
    const right = Math.max(e.frame[0] + e.frame[2], summary.frame[0] + summary.frame[2]);
    const frame: ScrapeElement["frame"] = [left, e.frame[1], right - left, summary.frame[1] + summary.frame[3] - e.frame[1]];
    return [{ ...e, value: summary.label.trim(), frame }];
  });
}

interface MarkdownBand {
  top: number;
  bottom: number;
  lines: string[];
}

function screenBands(
  screen: { title: string; els: readonly ScrapeElement[]; size: { width: number; height: number } },
  platform: ScrapeIo["platform"],
): MarkdownBand[] {
  const title = screen.title.trim();
  const words = (e: ScrapeElement) => e.label.trim();
  const listed = screen.els.find((e) => isBackButton(e) && e.frame[2] * e.frame[3] > 0);
  const pictured = screen.els.some((e) => e.src === "screen");
  const named = readingOrder(screen.els).filter((e) => !!words(e));
  const fields = named.filter((e) => searchField(e, screen, platform));
  const kept = named
    .filter(
      (e, i) =>
        !named.some(
          (other, j) =>
            j < i &&
            other.type === "row" &&
            holds(other.frame, centreOf(e.frame)) &&
            normalizeName(other.label) !== normalizeName(e.label),
        ),
    )
    .filter(
      (e) =>
        e.type !== "back" &&
        e !== listed &&
        !(pictured && isScreenNavBackText(e, screen.size)) &&
        !(title && normalizeName(words(e)) === normalizeName(title)) &&
        !fields.some((field) => field === e || fieldMagnifier(field, e)),
    );
  const rowIcon = (e: ScrapeElement) => e.type === "text" && e.label.trim().length <= 2 && kept.some((row) => {
    const gap = row.frame[0] - (e.frame[0] + e.frame[2]);
    return row !== e && row.label.trim().length > 2 &&
      (holds(row.frame, centreOf(e.frame)) || (sameBand(row, e) && gap >= 0 && gap <= 2 * row.frame[3]));
  });
  const content = kept.filter((e) => !rowIcon(e));
  const width = screen.size.width > 0 ? screen.size.width : Math.max(1, ...content.map((e) => e.frame[0] + e.frame[2]));
  const bands: ScrapeElement[][] = [];
  for (const e of platform === "android" ? androidRows(content) : content) {
    const band = bands.find((b) => b.some((o) => sameBand(o, e)));
    if (band) band.push(e);
    else bands.push([e]);
  }
  return bands.map((band) => {
    const top = Math.min(...band.map((e) => e.frame[1]));
    const bottom = Math.max(...band.map((e) => e.frame[1] + e.frame[3]));
    return { top, bottom, lines: bandLines(band, width) };
  });
}

function readingOrder(els: readonly ScrapeElement[]): ScrapeElement[] {
  return [...els].sort((a, b) =>
    Math.abs(a.frame[1] - b.frame[1]) <= 4 ? a.frame[0] - b.frame[0] : a.frame[1] - b.frame[1],
  );
}

/**
 * The app id the address's host names on the phone's platform: a raw package / bundle id as written, a Lusor app name by
 * `APP_NAMES`. A name Lusor does not know throws before anything is sent to the phone.
 */
export function resolveAppId(host: string, platform: "android" | "ios"): string {
  const id = appIdFor(host, platform);
  if (id) return id;
  const example = platform === "ios" ? "com.apple.Preferences" : "com.android.settings";
  throw new Error(`unknown_app: "${host.trim()}" is not a Lusor app name. Address the app by its ` +
    `${platform === "ios" ? "bundle id" : "package"} instead, for example app://${example}`);
}

/**
 * The run's message for a launch the phone refused, in one short line. An app the phone does not have is
 * `app_not_installed`: CoreDevice's error 10002 ("The requested application <id> is not installed.") on an iPhone, monkey's
 * "No activities found to run" on Android. Any other refusal keeps only its reason: CoreDevice's localized text, or the
 * phone's answer without the userInfo bytes and monkey's echo of its own arguments.
 */
export function launchRefused(app: string, appId: string, text: string): string {
  if (/Integer\(10002\)|application \S+ is not installed|No activities found to run/.test(text)) return notInstalled(app, appId);
  const field = (key: string) => new RegExp(`${key}\\\\?": String\\(\\\\?"(.*?)\\\\?"\\)`).exec(text)?.[1];
  const reason = (field("NSLocalizedFailureReason") ?? field("NSLocalizedDescription") ?? text
    .replace(/Data\(\[[\d,\s]*\]\)/g, "Data(…)")
    .split("\n").filter((line) => !/^\s*(bash arg|arg|data)[:=]/.test(line)).join(" "))
    .replace(/\s+/g, " ").trim();
  return `app_open_failed: the app "${app}" could not be opened: ${reason.length > 200 ? `${reason.slice(0, 199)}…` : reason}`;
}

function notInstalled(app: string, appId: string): string {
  return `app_not_installed: ${app === appId ? app : `${app} (${appId})`} is not on this phone`;
}

export interface ScrapeMoveStart {
  avoid?: number;
  span: readonly [number, number];
}

export interface ScrapeIo {
  platform: "android" | "ios";
  openApp(appId: string): Promise<{ ok: boolean; text: string }>;
  /** Stops `appId`, so the next `openApp` launches it cold. Absent where the phone cannot stop an app: a fresh launch backs out instead. */
  stopApp?(appId: string): Promise<{ ok: boolean; text: string }>;
  /**
   * `url` opened by the view intent aimed at `appId`, the package then in front. Chrome's load is waited for and `url`
   * is its address bar's value after any redirect. `missing` when the phone does not have `appId`. Absent where the
   * phone opens no web address (an iPhone).
   */
  openUrl?(url: string, appId: string): Promise<{ ok: true; url?: string } | { ok: false; text: string; missing?: true }>;
  read(fresh: boolean | "verified" | { after: number }): Promise<ScrapeScreen>;
  /** A new read with the app check and no interruption judged: what a target's freshness check reads. Absent: `read(true)`. */
  freshRead?(): Promise<ScrapeScreen>;
  /** A frame of the live stream taken after `screen` was read, sized as its `shot` and with nothing read from it; null when the
   *  stream gives none that new. Absent: a crawl's navigation tap reads the screen again first. */
  frameAfter?(screen: ScrapeScreen): Promise<JevImage | null>;
  ask?: JudgeAsk;
  tap(x: number, y: number): Promise<{ ok: boolean; text: string }>;
  /** Top-right status-bar tap point that scrolls the front iOS list to its top, or null when no clear point is known. */
  topTap?(screen: ScrapeScreen): { x: number; y: number } | null;
  /** Waits `ms` milliseconds; returns true when aborted. */
  sleep?(ms: number): Promise<boolean>;
  /** The press on an interruption's close control: sent only while the phone names the address's app in front. Absent: `tap`. */
  closeTap?(x: number, y: number): Promise<{ ok: boolean; text: string }>;
  /** `from` asks for a start inside its span other than `avoid`; `startY` is where the finger started, when the phone's plan says.
   *  `slowDrag`: true when the move used a phone's slow drag (`slow_drag_ms`). */
  move(dir: "up" | "down", travel?: number, from?: ScrapeMoveStart): Promise<{ moved: boolean; text: string; startY?: number; slowDrag?: true }>;
  /**
   * The phone's Back key, where it has one (Android). `reopened`: the Back left the app, which its first screen's Back
   * does, and the app was opened again on that first screen.
   */
  back?(): Promise<{ ok: boolean; text: string; reopened: boolean }>;
  /**
   * The walk reached `screen`, the app's first screen (`step` null) or the page the named step's tap opened. A walk that
   * starts past the first screen (the app reopened on a page of the path) reports nothing: no step it saw reached its start.
   */
  reached?(screen: ScrapeScreen, step: string | null): void;
  names(): Promise<ScrapeScreen | null>;
  screenshot(): Promise<string | null>;
  searchRuns?(screen: ScrapeScreen): Promise<boolean>;
  pageStill?(before: ScrapeScreen, after: ScrapeScreen): Promise<boolean>;
  json(
    schema: Record<string, unknown>,
    screen: { text: string; app: string; title: string; screens: number },
  ): Promise<{ json: Record<string, unknown>; unverified: string[] }>;
}

/**
 * A tap the address's navigation is about to send, shown to a caller's guard first: `step` a path step's target, `back`
 * the navigation bar's back while backing out to the first screen, `dismiss` the control that closes a running search. `band` is
 * the target and everything drawn on its row band (its words, a switch beside it); `screen` is the read the tap was chosen on.
 */
export interface ScrapeTapTarget {
  kind: "step" | "back" | "dismiss";
  el: ScrapeElement;
  band: ScrapeElement[];
  screen: ScrapeScreen;
}

/** Why a navigation tap must not be sent, or null to send it. A plain scrape passes none and taps as before. */
export type ScrapeTapGuard = (target: ScrapeTapTarget) => string | null;

function refuseTap(
  guard: ScrapeTapGuard | undefined,
  kind: ScrapeTapTarget["kind"],
  screen: ScrapeScreen,
  el: ScrapeElement,
  step: number,
  segment: string,
): void {
  if (!guard) return;
  const band = screen.els.filter((e) => e === el || (e.type !== "back" && sameBand(e, el)));
  const why = guard({ kind, el, band, screen });
  if (!why) return;
  const what = kind === "step" ? `step ${step} ("${segment}")`
    : kind === "back" ? "backing out to the app's first screen" : "closing the app's search";
  throw new ScrapeStepError(`${what} was not tapped: ${why}`, step, segment);
}

const tapKind = (e: ScrapeElement): string =>
  e.type === "row" || e.type === "text" ? "list item" : e.type === "back" || e.type === "icon" ? "button" : e.type;

const noAsk: JudgeAsk = () => Promise.reject(new Error("no screen checker"));

async function tapPoint(
  io: Pick<ScrapeIo, "ask">,
  screen: ScrapeScreen,
  el: ScrapeElement,
  words: string,
  kind: string,
  questions?: { row: string; vis: string },
): Promise<{ x: number; y: number } | string> {
  const shot = screen.shot;
  const name = normalizeName(words);
  const twin = !questions && screen.els.some((e) => !sameTarget(e, el) && elementWords(e) === name);
  let r: Located | { error: string };
  try {
    r = await locate({
      readMode: io.ask && shot ? "hybrid" : "tree", ask: io.ask ?? noAsk, shot: async () => shot!, size: () => screen.size,
      unlabeled: "crop", mayContinue: () => true,
    }, { words: twin ? "" : `"${words}"`, frame: el.frame, kind, ...(questions ? { questions } : {}) }, `scrape: ${kind}`);
  } catch (error) {
    return `the screen checker did not answer (${error instanceof Error ? error.message : String(error)})`;
  }
  if ("error" in r) return r.error;
  if (r.verdict === "found" && Number.isFinite(r.x) && Number.isFinite(r.y)) return { x: Math.round(r.x), y: Math.round(r.y) };
  const what = `the ${JSON.stringify(words)} ${kind}`;
  return r.verdict === "hidden" ? `the screen checker does not see ${what} on the screen` : `the screen checker could not place ${what} on the screen`;
}

async function tapPlaced(
  io: Pick<ScrapeIo, "ask" | "tap">,
  screen: ScrapeScreen,
  el: ScrapeElement,
  words: string,
  kind: string,
  questions?: { row: string; vis: string },
): Promise<{ ok: boolean; text: string }> {
  const at = await tapPoint(io, screen, el, words, kind, questions);
  return typeof at === "string" ? { ok: false, text: at } : io.tap(at.x, at.y);
}

async function tapChecked(
  io: ScrapeIo,
  placed: { screen: ScrapeScreen; el: ScrapeElement },
  words: string,
  kind: string,
  refuse: (screen: ScrapeScreen, el: ScrapeElement) => void,
): Promise<{ ok: boolean; text: string }> {
  const at = await tapPoint(io, placed.screen, placed.el, words, kind);
  if (typeof at === "string") return { ok: false, text: at };
  const now = await stillThere(io, placed.screen, placed.el);
  if (typeof now === "string") return { ok: false, text: now };
  const moved = now.screen !== placed.screen && !holds(now.el.frame, at) && now.el.frame.some((v, i) => v !== placed.el.frame[i]);
  if (moved) return { ok: false, text: "the screen moved after it was found (the read right before the tap no longer shows it under the checker's point)" };
  refuse(now.screen, now.el);
  return io.tap(at.x, at.y);
}

const elementKey = (e: ScrapeElement) => JSON.stringify([e.ident ?? "", e.label, e.desc, e.value, e.lines ?? [], e.type]);

async function stillThere(io: ScrapeIo, screen: ScrapeScreen, el: ScrapeElement): Promise<{ screen: ScrapeScreen; el: ScrapeElement } | string> {
  const [, y, , h] = el.frame, placed = screen.shot;
  const frame = placed && io.frameAfter ? await io.frameAfter(screen) : null;
  if (placed && frame && (await bandSame(placed, frame, screen.size, y - h, y + 2 * h))) return { screen, el };
  const now = await (io.freshRead ? io.freshRead() : io.read(true)), c = centreOf(el.frame);
  const key = elementKey(el);
  const same = now.els.find((e) => elementKey(e) === key && holds(e.frame, c) && Math.abs(centreOf(e.frame).y - c.y) <= h / 2);
  if (same) return { screen: now, el: same };
  const under = now.els.find((e) => e.label && holds(e.frame, c));
  const what = !under ? "nothing" : under.label === el.label ? `another ${JSON.stringify(under.label)}` : JSON.stringify(under.label);
  return `the screen moved after it was found (the read right before the tap shows ${what} there)`;
}

export type WatchEndReason = "loop" | "cap" | "still" | "match" | "cut" | "time";

export interface ScrapeRead {
  markdown?: string;
  json?: unknown;
  screenshot?: string;
  screenshots?: string[];
  title: string;
  app: string;
  unverified?: string[];
  screensRead: number;
  reachedEnd: boolean;
  tabs: Array<{ name: string }>;
  moves: PageMove[];
  url?: string;
  videos?: WatchedVideo[];
  videoSecondsWatched?: number;
  watchEnd?: WatchEndReason;
  warning?: string;
  /** Why a video run ended before its last video, when it did. */
  stopped?: string;
}

async function backOutToStart(
  path: readonly string[],
  screen: ScrapeScreen,
  io: Pick<ScrapeIo, "platform" | "tap" | "read" | "names" | "back" | "searchRuns" | "ask">,
  signal?: AbortSignal,
  guard?: ScrapeTapGuard,
): Promise<{ screen: ScrapeScreen; start: number }> {
  const step0 = path[0];
  const titledStep = (s: ScrapeScreen, heading: ScrapeElement | undefined) => {
    const title = normalizeName(s.title.trim() || heading?.label || "");
    return title ? path.findIndex((segment) => segmentName(segment) === title) : -1;
  };
  const step0On = (s: ScrapeScreen) => {
    if (step0 === undefined) return false;
    try {
      matchStep(s, 0, step0, io.platform);
      return true;
    } catch (error) {
      if (error instanceof ScrapeStepError) return false;
      throw error;
    }
  };
  let reopened = false;
  for (let backs = 0; ; backs++) {
    const searching = await searchRunning(io, screen);
    if (searching && backs === 0) throw searchRefusal(screen, 0, step0 ?? screen.app, io.platform);
    if (searching && !io.back) {
      // iOS raises the search's keyboard just after a back lands on its results, and the dismiss moves up with it, so
      // the dismiss is found on a fresh read of the settled screen, and its icon name is waited for when that frame has none yet.
      let settled = await io.read(true), dismiss = searchDismiss(settled, io.platform);
      if (!dismiss) {
        settled = (await io.names()) ?? settled;
        dismiss = searchDismiss(settled, io.platform);
      }
      if (!dismiss || !(await searchRunning(io, settled))) return { screen: settled, start: 0 };
      signal?.throwIfAborted();
      refuseTap(guard, "dismiss", settled, dismiss, 0, step0 ?? "");
      const closed = await tapPlaced(io, settled, dismiss, dismiss.label.trim() || iconWords(dismiss.desc.trim()), "button");
      if (!closed.ok) {
        throw new ScrapeStepError(`closing the app's search was not tapped: ${closed.text}`, 0, step0 ?? "");
      }
      screen = await io.read(true);
      if (await searchRunning(io, screen)) {
        throw new ScrapeSearchError("closing the app's search did not leave it: the phone is still on the app's search screen", 0,
          step0 ?? "");
      }
      continue;
    }
    const heading = pageHeading(screen, io.platform);
    if (!searching) {
      const at = titledStep(screen, heading);
      if (at >= 0) return { screen, start: at + 1 };
      if (step0On(screen)) return { screen, start: 0 };
    }
    if (backs >= GOTO_BACK_MAX || reopened) return { screen, start: 0 };
    if (io.back) {
      if (backs === 0 && screen.activity === ANDROID_SETTINGS_ROOT) return { screen, start: 0 };
      signal?.throwIfAborted();
      const pressed = await io.back();
      if (!pressed.ok) throw new ScrapeStepError(`backing out to the app's first screen failed: ${pressed.text}`, 0, step0 ?? "");
      const after = await io.read(true);
      if (pressed.reopened || !sameListingTexts(listedWords(screen), listedWords(after))) {
        reopened = pressed.reopened;
        screen = after;
        continue;
      }
      screen = after;
    }
    const back = navBackOf(screen, io.platform);
    if (!back) return { screen, start: 0 };
    signal?.throwIfAborted();
    refuseTap(guard, "back", screen, back, 0, step0 ?? "");
    const tapped = await tapPlaced(io, screen, back, "back", "button", BACK_QUESTIONS);
    if (!tapped.ok) {
      throw new ScrapeStepError(
        `backing out to the app's first screen was not tapped: ${tapped.text}`,
        0,
        step0 ?? "",
      );
    }
    const after = await io.read(true);
    if (
      !screenChanged(screen, after, back, back.desc.trim() || back.label.trim() || "back") &&
      sameListingTexts(listedWords(screen), listedWords(after))
    ) {
      throw new ScrapeStepError(
        `backing out to the app's first screen did not change the screen: the app is still on "${
          screen.title || pageHeading(screen, io.platform)?.label || screen.app
        }"`,
        0,
        step0 ?? "",
      );
    }
    screen = after;
  }
}

interface FoundStep {
  screen: ScrapeScreen;
  el: ScrapeElement;
  name: string;
}

/**
 * Whether a read already shows the list's top. iOS draws the page's title as a large heading at the head of the list and
 * fades the bar's own title in once the list is scrolled, so a real page heading with no bar title is the top (the heading
 * rule, read the other way); a screen whose bar carries its title (a scrolled iOS page) never claims it and the walk keeps its way up.
 */
const listAtTop = (screen: ScrapeScreen, platform: ScrapeIo["platform"]): boolean =>
  platform === "ios" && pageHeading(screen, platform) !== undefined;

/**
 * The fewest keys a read must list for a keyboard to be drawn. One key-sized glyph is not one: iOS 26+'s floating search bar
 * draws its magnifier as a key-sized shape that OCR reads as "Q".
 */
const KEYBOARD_KEYS = 5;

export const SEARCH_RUNS_QUESTION = "Is this the app's active search screen? Answer yes only when a search field has focus " +
  "(its text cursor or the keyboard is shown, or a Cancel or Clear button sits beside it), the field holds a typed query, " +
  "or a search results or recent searches list has replaced the app's home or feed. " +
  "Answer no for an app's home or feed screen that shows a search bar at rest, even with placeholder text such as " +
  "\"Search or ask a question\", and for a suggested-search pill or bar on a video or post, such as \"Search · <topic>\".";
export const SEARCH_RUNS_MIN = 0.5;

export const PAGE_STILL_QUESTION = "`before` and `after` are screenshots of one app page, taken before and after a swipe up on it. " +
  "Did the page stay at the same scroll position: each row's title at the same height in both, the same first and last row, nothing scrolled in or out? " +
  "Compare the gap between the top bar and the first row in both: a different gap is a move. " +
  "Only row positions count; changed digits in the status bar or in a row's value (a clock, an uptime, a timer) and a scroll bar fading in at the edge do not.";
export const PAGE_STILL_MIN = 0.5;

const keyboardDrawn = (screen: ScrapeScreen) => screen.els.filter((e) => e.type === "key").length >= KEYBOARD_KEYS;

async function searchScreen(io: Pick<ScrapeIo, "searchRuns">, screen: ScrapeScreen, ask = true): Promise<boolean> {
  if (keyboardDrawn(screen)) return true;
  return ask && ((await io.searchRuns?.(screen)) ?? false);
}

async function searchRunning(io: Pick<ScrapeIo, "platform" | "searchRuns">, screen: ScrapeScreen): Promise<boolean> {
  if (searchDismiss(screen, io.platform)) return true;
  if (keyboardDrawn(screen) && screen.els.some((e) => e.type !== "key" && searchField(e, screen, io.platform))) return true;
  return (await io.searchRuns?.(screen)) ?? false;
}

const SEARCH_DISMISS = /^(?:cancel|close|x ?mark|dismiss)$/u;

const elementWords = (e: ScrapeElement): string => normalizeName(e.label.trim() || iconWords(e.desc.trim()));

/**
 * A running search field's own mark on the band of the control that dismisses it: its clear button, drawn only while the
 * field holds a query (iOS 27's tree names it "Clear text"), its query after the magnifier OCR reads as "Q", or the field.
 */
const SEARCH_CLEAR = /^clear(?: text)?$/u;
const SEARCH_QUERY = /^q .+$/u;
const SEARCH_STATUS = /^(?:search results|searching)$/u;

function searchFieldMark(o: ScrapeElement, screen: ScrapeScreen, platform: ScrapeIo["platform"]): boolean {
  const words = elementWords(o);
  if (o.type === "row" || o.type === "key" || SEARCH_STATUS.test(words)) return false;
  if ((o.type === "button" || o.type === "icon") && SEARCH_CLEAR.test(words)) return true;
  return SEARCH_QUERY.test(words) || searchField(o, screen, platform);
}

const searchFieldLeftOf = (x: ScrapeElement, screen: ScrapeScreen, platform: ScrapeIo["platform"]) =>
  screen.els.some((o) => o !== x && o.frame[0] < x.frame[0] && sameBand(o, x) && searchFieldMark(o, screen, platform));

const FIELD_ABOVE_KEYS_MAX_SHARE = 0.12;
const SEARCH_EMPTY_FIELD = /^search$/u;

/**
 * iOS 26+ floats the running search field just above the keyboard, or at the screen's bottom while the keyboard is down,
 * with the X that closes the search on its right. Focused and empty above the keyboard, the field is named only "Search" and
 * draws no clear button. The bar at rest draws its magnifier, "Search" and a microphone, never this X. Android's search
 * leaves by its toolbar's Up or the Back key.
 */
function floatingDismisses(screen: ScrapeScreen, platform: ScrapeIo["platform"]): ScrapeElement[] {
  if (platform !== "ios") return [];
  const keys = screen.els.filter((e) => e.type === "key");
  const keyTop = keys.length >= KEYBOARD_KEYS ? Math.min(...keys.map((k) => k.frame[1])) : undefined;
  const floating = (x: ScrapeElement) => {
    if (keyTop === undefined) return centreOf(x.frame).y >= screen.size.height * (1 - IOS_BOTTOM_BAR_SHARE);
    const bottom = x.frame[1] + x.frame[3];
    return bottom <= keyTop && keyTop - bottom <= screen.size.height * FIELD_ABOVE_KEYS_MAX_SHARE;
  };
  const emptyFieldLeftOf = (x: ScrapeElement) => keyTop !== undefined && screen.els.some((o) =>
    o.field && SEARCH_EMPTY_FIELD.test(elementWords(o)) && o.frame[0] < x.frame[0] && sameBand(o, x) && floating(o));
  return screen.els.filter((x) =>
    (x.type === "icon" || x.type === "button") && SEARCH_DISMISS.test(elementWords(x)) && floating(x) &&
    (searchFieldLeftOf(x, screen, platform) || emptyFieldLeftOf(x)),
  );
}

function searchDismiss(screen: ScrapeScreen, platform: ScrapeIo["platform"]): ScrapeElement | undefined {
  const bar = navBarBottom(screen, platform);
  const found = [
    ...screen.els.filter((e) => e.frame[1] < bar && elementWords(e) === "cancel" && searchFieldLeftOf(e, screen, platform)),
    ...floatingDismisses(screen, platform),
  ];
  return found.length === 1 ? found[0] : undefined;
}

async function refuseSearch(io: ScrapeIo, screen: ScrapeScreen, step: number, segment: string, ask = true): Promise<void> {
  if (await searchScreen(io, screen, ask)) throw searchRefusal(screen, step, segment, io.platform);
}

function searchRefusal(screen: ScrapeScreen, step: number, segment: string, platform: ScrapeIo["platform"]): ScrapeSearchError {
  const named = screen.title.trim() || pageHeading(screen, platform)?.label.trim() || "";
  return new ScrapeSearchError(
    `step ${step} ("${segment}") was not walked: the phone is on the app's search screen${named ? ` ("${named}")` : ""} — ` +
      "the keyboard is drawn or a search field has focus",
    step,
    segment,
  );
}

const CENSUS_ROW_SAME_PT = 20;
const CENSUS_SHIFT_AGREE_PT = 4;

interface RowPlace {
  top: number;
  height: number;
  content: string;
}

const rowName = (e: ScrapeElement): string => normalizeName(e.label.trim() || e.desc.trim());

function rowPlaces(els: readonly ScrapeElement[]): Map<string, RowPlace> {
  const once = new Map<string, RowPlace>();
  const twice = new Set<string>();
  for (const e of els) {
    const words = rowName(e);
    if (!words) continue;
    if (once.has(words)) twice.add(words);
    else once.set(words, { top: e.frame[1], height: e.frame[3], content: rowContent(e) });
  }
  for (const words of twice) once.delete(words);
  return once;
}

const sameSlot = (a: RowPlace, b: RowPlace): boolean =>
  Math.abs(a.top - b.top) <= CENSUS_SHIFT_AGREE_PT && Math.abs(a.height - b.height) <= CENSUS_SHIFT_AGREE_PT;

const outOfSlot = (places: readonly RowPlace[], others: readonly RowPlace[]): RowPlace[] =>
  places.filter((p) => !others.some((o) => sameSlot(p, o)));

interface RowVotes {
  shifts: Array<{ shift: number; same: boolean }>;
  gone: RowPlace[];
  shown: RowPlace[];
}

function rowVotes(rowsBefore: readonly ScrapeElement[], rowsAfter: readonly ScrapeElement[]): RowVotes {
  const from = rowPlaces(rowsBefore), to = rowPlaces(rowsAfter);
  const shifts: RowVotes["shifts"] = [];
  for (const [words, was] of from) {
    const now = to.get(words);
    if (now && Math.abs(was.height - now.height) <= CENSUS_SHIFT_AGREE_PT) {
      shifts.push({ shift: was.top - now.top, same: was.content === now.content });
    }
  }
  return {
    shifts,
    gone: [...from].flatMap(([words, was]) => (to.has(words) ? [] : [was])),
    shown: [...to].flatMap(([words, now]) => (from.has(words) ? [] : [now])),
  };
}

function rowsMove(rowsBefore: readonly ScrapeElement[], rowsAfter: readonly ScrapeElement[]): number | null {
  const before = byHeight(rowsBefore), after = byHeight(rowsAfter);
  const noMove = before.length === after.length && before.every((e, i) =>
    rowContent(e) === rowContent(after[i]!) && Math.abs(e.frame[1] - after[i]!.frame[1]) <= CENSUS_SHIFT_AGREE_PT);
  if (noMove) return 0;
  const { shifts, gone, shown } = rowVotes(before, after);
  if (shifts.length === 0) return null;
  shifts.sort((l, r) => l.shift - r.shift);
  const groups = shifts.map(({ shift: low }) => shifts.filter(({ shift }) => shift >= low && shift <= low + CENSUS_SHIFT_AGREE_PT));
  const most = Math.max(...groups.map((group) => group.length));
  const largest = groups.filter((group) => group.length === most);
  if (largest.at(-1)![0]!.shift - largest[0]![0]!.shift > CENSUS_SHIFT_AGREE_PT) return null;
  const agreeing = largest[0]!;
  const shift = agreeing[Math.floor(agreeing.length / 2)]!.shift;
  if (Math.abs(shift) >= CENSUS_SHIFT_AGREE_PT / 2) return shift;
  const stayed = agreeing.filter(({ same }) => same).length;
  const changed = agreeing.length - stayed + shown.length + outOfSlot(gone, shown).length;
  return stayed > changed ? 0 : null;
}

function listMoved(rowsBefore: readonly ScrapeElement[], rowsAfter: readonly ScrapeElement[]): boolean {
  const shift = rowsMove(rowsBefore, rowsAfter);
  if (shift !== null) return Math.abs(shift) > PAGE_STILL_PT;
  const { shifts, gone, shown } = rowVotes(rowsBefore, rowsAfter);
  const turnedOver = outOfSlot(gone, shown).length > 0 && outOfSlot(shown, gone).length > 0;
  return shifts.every(({ shift: s }) => Math.abs(s) > PAGE_STILL_PT) && (shifts.length > 0 || turnedOver);
}

function fixedControls(rowsBefore: readonly ScrapeElement[], rowsAfter: readonly ScrapeElement[]): Array<[ScrapeElement, ScrapeElement]> {
  const pairs: Array<[ScrapeElement, ScrapeElement]> = [];
  for (const e of rowsBefore) {
    const words = rowName(e);
    if (e.type !== "button" || !words || rowsBefore.filter((o) => rowName(o) === words).length > 1) continue;
    const there = rowsAfter.filter((o) => rowName(o) === words);
    const now = there.length === 1 ? there[0]! : undefined;
    if (now?.type === "button" && e.frame.every((v, i) => Math.abs(v - now.frame[i]!) < CENSUS_SHIFT_AGREE_PT / 2)) pairs.push([e, now]);
  }
  return pairs;
}

function movingRows(before: ScrapeScreen, after: ScrapeScreen, platform: ScrapeIo["platform"]): [ScrapeElement[], ScrapeElement[]] {
  const rowsBefore = listRows(before, platform), rowsAfter = listRows(after, platform);
  const fixed = new Set(fixedControls(rowsBefore, rowsAfter).flat());
  if (fixed.size === 0) return [rowsBefore, rowsAfter];
  const restBefore = rowsBefore.filter((e) => !fixed.has(e)), restAfter = rowsAfter.filter((e) => !fixed.has(e));
  return listMoved(restBefore, restAfter) ? [restBefore, restAfter] : [rowsBefore, rowsAfter];
}

function listMove(before: ScrapeScreen, after: ScrapeScreen, platform: ScrapeIo["platform"]): number | null {
  const [rowsBefore, rowsAfter] = movingRows(before, after, platform);
  return rowsMove(rowsBefore, rowsAfter) ?? rowsMove(rowBands(rowsBefore), rowBands(rowsAfter));
}

function listsAt(screen: ScrapeScreen, platform: ScrapeIo["platform"], top: number): boolean {
  const bottom = platform === "ios" ? screen.size.height * (1 - IOS_BOTTOM_BAR_SHARE) : screen.size.height;
  return top >= navBarBottom(screen, platform) && top < bottom;
}

function listRows(screen: ScrapeScreen, platform: ScrapeIo["platform"]): ScrapeElement[] {
  return screen.els.filter((e) =>
    (e.type === "row" || e.type === "switch" || e.type === "text" || e.type === "button") && listsAt(screen, platform, e.frame[1]));
}

function rowBands(rows: readonly ScrapeElement[]): ScrapeElement[] {
  const bands: ScrapeElement[][] = [];
  for (const e of readingOrder(rows)) {
    const band = bands.find((b) => b.some((o) => sameBand(o, e)));
    if (band) band.push(e);
    else bands.push([e]);
  }
  return bands.map((band) => {
    const left = Math.min(...band.map((e) => e.frame[0])), top = Math.min(...band.map((e) => e.frame[1]));
    const right = Math.max(...band.map((e) => e.frame[0] + e.frame[2]));
    const bottom = Math.max(...band.map((e) => e.frame[1] + e.frame[3]));
    const label = [...band].sort((l, r) => l.frame[0] - r.frame[0])
      .flatMap((e) => [e.label.trim() || e.desc.trim(), e.value.trim()]).filter(Boolean).join(" ");
    return { label, desc: "", value: "", type: "text", src: "screen", frame: [left, top, right - left, bottom - top] };
  });
}

const rowContent = (e: ScrapeElement): string =>
  `${normalizeName(e.label.trim() || e.desc.trim())}\u0000${normalizeName(e.value)}\u0000${e.on ?? ""}`;

const byHeight = (els: readonly ScrapeElement[]): ScrapeElement[] =>
  [...els].sort((l, r) => l.frame[1] - r.frame[1] || rowContent(l).localeCompare(rowContent(r)));

interface CensusStop {
  screen: ScrapeScreen;
  run: number;
  pos: number;
}

interface CensusMatch {
  target: StepTarget;
  run: number;
  placed: ScrapeElement;
}

const listedWords = (screen: ScrapeScreen): ListedWords => ({
  title: screen.title,
  words: screen.els.map((e) => e.label.trim() || e.desc.trim()).filter(Boolean),
});

const placedAt = (el: ScrapeElement, pos: number): ScrapeElement =>
  ({ ...el, frame: [el.frame[0], pos + el.frame[1], el.frame[2], el.frame[3]] });

const samePlace = (a: ScrapeElement, b: ScrapeElement): boolean =>
  sameBand(a, b) || Math.abs(a.frame[1] - b.frame[1]) <= CENSUS_ROW_SAME_PT;

const listFloor = (screen: ScrapeScreen, platform: ScrapeIo["platform"]): number =>
  platform === "ios" ? screen.size.height * (1 - IOS_BOTTOM_BAR_SHARE) : screen.size.height;

async function findStep(
  screen: ScrapeScreen,
  step: number,
  segment: string,
  io: ScrapeIo,
  moves: PageMove[],
  signal?: AbortSignal,
): Promise<FoundStep> {
  const targetsOn = (on: ScrapeScreen) => stepTargets(on, segment, io.platform);
  await refuseSearch(io, screen, step, segment);
  const here = targetsOn(screen);
  if (here.length === 1) return { screen, el: here[0]!.el, name: here[0]!.name };
  if (here.length > 1) throw ambiguousStep(step, segment, here);
  const named = await io.names();
  if (named) {
    const after = targetsOn(named);
    if (after.length === 1) return { screen: named, el: after[0]!.el, name: after[0]!.name };
    if (after.length > 1) throw ambiguousStep(step, segment, after);
  }
  const start = named ?? screen;
  const before = moves.length;
  const top = await toListTop(start, io, moves, segment, signal, step);
  const census = await readPage(top, io, SCRAPE_MAX_SCREENS, { step, segment, picture: null, ...(signal ? { signal } : {}) });
  moves.push(...census.moves);
  const rows: CensusMatch[] = [];
  for (const at of census.stops) {
    for (const target of targetsOn(at.screen)) {
      const placed = placedAt(target.el, at.pos);
      if (!rows.some((m) => m.run === at.run && samePlace(m.placed, placed))) rows.push({ target, run: at.run, placed });
    }
  }
  if (rows.length > 1) throw ambiguousStep(step, segment, rows.map((m) => m.target));
  const gap = census.stops.findIndex((at, i) => i > 0 && at.run !== census.stops[i - 1]!.run);
  if (gap > 0) {
    throw new ScrapeStepError(
      `step ${step} ("${segment}") was not tapped: the walk lost its place in the list between screens ${gap} and ${gap + 1} ` +
        `(a move it could not measure), so ${rows.length ? "a second row" : "a row"} named "${segmentName(segment)}" in the part it skipped cannot be ruled out`,
      step,
      segment,
    );
  }
  if (!census.reachedEnd) {
    throw new ScrapeStepError(
      `step ${step} ("${segment}") was not tapped: the list's end was not reached in ${census.stops.length} screens` +
        (rows.length ? `, so a second row named "${segmentName(segment)}" further down cannot be ruled out` : ` and none of them shows "${segmentName(segment)}"`),
      step,
      segment,
    );
  }
  if (rows.length === 0) throw noSuchStep(step, segment, moves.length - before);
  return backToRow(rows[0]!, census.stops, step, segment, io, moves, signal);
}

async function backToRow(
  row: CensusMatch,
  stops: readonly CensusStop[],
  step: number,
  segment: string,
  io: ScrapeIo,
  moves: PageMove[],
  signal?: AbortSignal,
): Promise<FoundStep> {
  const name = segmentName(segment);
  const refused = (why: string) => new ScrapeStepError(`step ${step} ("${segment}") was not tapped: ${why}`, step, segment);
  const byRun = [...stops].reverse().sort((a, b) => Number(b.run === row.run) - Number(a.run === row.run));
  const placeOf = (on: ScrapeScreen, prev: CensusStop | null): CensusStop | null => {
    for (const at of prev ? [...byRun.filter((s) => s.run === row.run), prev, ...byRun.filter((s) => s.run !== row.run)] : byRun) {
      const shift = listMove(at.screen, on, io.platform);
      if (shift !== null) return { screen: on, run: at.run, pos: at.pos + shift };
    }
    return null;
  };
  const look = async (fresh: boolean, prev: CensusStop | null): Promise<CensusStop | null> => {
    const on = await io.read(fresh);
    await refuseSearch(io, on, step, segment, false);
    return placeOf(on, prev);
  };
  let at = await look(true, null), atEnd = false;
  for (let n = 0; ; n++) {
    if (!at) throw refused(`the walk back to the row named "${name}" lost its place in the list (a move it could not measure)`);
    const [, rowTop, , h] = row.placed.frame, pos = at.pos;
    const y = rowTop - pos, top = navBarBottom(at.screen, io.platform);
    const floor: number = atEnd ? at.screen.size.height : listFloor(at.screen, io.platform);
    const dir: "up" | "down" | null = at.run !== row.run ? (row.run < at.run ? "up" : "down") : y < top ? "up" : y + h > floor ? "down" : null;
    if (dir === null) {
      const shown = stepTargets(at.screen, segment, io.platform);
      const hit = shown.find((t) => samePlace(placedAt(t.el, pos), row.placed));
      if (!hit || shown.length > 1) {
        throw refused(`the row named "${name}" is not at the place the walk found it in the list (the list changed after it was walked)`);
      }
      if (elementKey(hit.el) !== elementKey(row.target.el)) {
        throw refused(`the row named "${name}" at the place the walk found it is another row now: its id or details differ ("${row.target.row}" then, "${hit.row}" now)`);
      }
      return { screen: at.screen, el: hit.el, name: hit.name };
    }
    if (n > stops.length + 1) throw refused(`${n} moves did not bring the row named "${name}" back on the screen`);
    signal?.throwIfAborted();
    const page = pageTravel(at.screen, io.platform);
    const need = Math.round(dir === "up" ? top - y + h : y + 2 * h - floor);
    const travel = at.run === row.run && need > 0 ? Math.min(page ?? need, need) : page;
    const start = dir === "down" ? dragStart(at.screen, io.platform) : undefined;
    if (start === null) throw refused(`no drag down can start clear of the bar over the list's bottom on the way back to the row named "${name}"`);
    const move = await io.move(dir, travel, start);
    if (!move.moved || PAGE_MOVE_CONTENT_SAME.test(move.text)) {
      if (dir === "up" || atEnd) throw refused(`the list did not move on the way back to the row named "${name}"`);
      atEnd = true;
      continue;
    }
    const next = (await look(false, at)) ?? (await look(true, at));
    const measured = next && next.run === at.run ? next.pos - at.pos : null;
    moves.push({ dir, travel: travel ?? null, measured });
    atEnd ||= dir === "down" && measured !== null && measured <= PAGE_STILL_PT;
    at = next;
  }
}

/**
 * Nothing here decides where to go. A step the screen does not carry, or a tap that leaves the screen as it was, throws a
 * `ScrapeStepError` naming that step — the caller fails the run with that message.
 *
 * `guard`, when given, sees every navigation tap (path steps, backs, a search's dismiss) before it is sent and can refuse
 * it, which fails the run with that tap unsent. A plain scrape passes none.
 */
export async function runScrapeTask(
  spec: ScrapeSpec,
  io: ScrapeIo,
  signal?: AbortSignal,
  guard?: ScrapeTapGuard,
): Promise<ScrapeRead> {
  const address = parseAddress(spec.url, spec.app);
  const moves: PageMove[] = [];
  const { screen, url } = await openAddress(address, io, moves, signal, guard, { freshLaunch: spec.freshLaunch === true });
  const at = "web" in address ? { step: 0, segment: address.web }
    : { step: Math.max(0, address.path.length - 1), segment: address.path.at(-1) ?? address.app };
  const read = await readDocument(screen, spec, io, at, signal);
  read.moves.unshift(...moves);
  return url ? { ...read, url } : read;
}

const COLD_START_REREADS = 2;

/**
 * The screen an address names (a scrape's start, and an interact script's `phone.open`): an app opened and its path walked, or
 * A web page opened in the browser, with the address the browser shows.
 */
export async function openAddress(
  address: PageAddress,
  io: ScrapeIo,
  moves: PageMove[],
  signal?: AbortSignal,
  guard?: ScrapeTapGuard,
  opts?: { freshLaunch?: boolean; fastTop?: boolean },
): Promise<{ screen: ScrapeScreen; url?: string }> {
  if ("web" in address) {
    if (!io.openUrl) {
      throw new ScrapeAddressError(
        `unsupported_address: web addresses open only on Android phones for now, not on ${io.platform === "ios" ? "an iPhone" : "this phone"}; nothing was sent`,
      );
    }
    const appId = resolveAppId(address.app, io.platform);
    const opened = await io.openUrl(address.web, appId);
    if (!opened.ok) {
      throw new Error(opened.missing ? notInstalled(address.app, appId)
        : opened.text.startsWith("page_load_failed:") ? opened.text
        : `app_open_failed: the web page ${address.web} could not be opened: ${opened.text}`);
    }
    const screen = await io.read(true);
    io.reached?.(screen, null);
    return { screen, ...(opened.url ? { url: opened.url } : {}) };
  }
  const appId = resolveAppId(address.app, io.platform);
  const fresh = opts?.freshLaunch === true && !!io.stopApp && (await io.stopApp(appId)).ok;
  const opened = await io.openApp(appId);
  if (!opened.ok) throw new Error(launchRefused(address.app, appId, opened.text));
  let initial = await io.read(true);
  for (let retry = 0; fresh && initial.els.length === 0 && retry < COLD_START_REREADS; retry++) initial = await io.read(true);
  return { screen: await followPath(address, initial, io, moves, signal, guard, fresh, opts?.fastTop === true) };
}

/**
 * The page `screen` begins, read into the asked-for formats: at most `maxScreens` screens down from it. `at` names the address
 * step it was reached by, for a step error the page read raises.
 *
 * Also how an interact turn reads the screen it ended on, with `maxScreens` 1: that screen alone, no page move.
 */
export async function readDocument(
  screen: ScrapeScreen,
  spec: Pick<ScrapeSpec, "formats" | "maxScreens">,
  io: ScrapeIo,
  at: { step: number; segment: string },
  signal?: AbortSignal,
): Promise<ScrapeRead> {
  if (spec.formats.some(isVideoFormat)) throw new ScrapeAddressError("video is read by a scrape of a feed app, not from one screen");
  const found = pageHeading(screen, io.platform);
  const app = found && listRow(found, screen, io.platform) ? searchedApp(screen, io.platform) : "";
  const heading = app ? undefined : found;
  const title = app || screen.title.trim() || heading?.label.trim() || "";
  const json = spec.formats.find((f): f is ScrapeJson => typeof f === "object" && f.type === "json");
  const fullPage = spec.formats.some((f) => typeof f === "object" && f.type === "screenshot" && f.fullPage);
  const shot = fullPage || spec.formats.includes("screenshot");
  const picture = async (): Promise<string> => {
    const taken = await io.screenshot();
    if (!taken) throw new Error("the screen's picture could not be taken (a secure entry is being requested)");
    return taken;
  };
  const first = shot ? await picture() : undefined;
  const readsPage = spec.formats.includes("markdown") || !!json || fullPage;
  const page = await readPage(screen, io, readsPage ? clampScreens(spec.maxScreens) : 1, {
    ...at,
    picture: fullPage ? picture : null,
    ...(signal ? { signal } : {}),
  });
  const markdown = pageMarkdown(title, page.stops, io.platform, heading);
  const document: ScrapeRead = {
    title, app: screen.app, screensRead: page.stops.length, reachedEnd: page.reachedEnd, moves: page.moves,
    tabs: tabLabels(screen.els, screen.size.height).map((e) => ({ name: e.label.trim() })),
  };
  if (spec.formats.includes("markdown")) document.markdown = markdown;
  if (json) {
    const checked = await io.json(json.schema, { text: markdown, app: screen.app, title, screens: page.stops.length });
    document.json = checked.json;
    if (checked.unverified.length > 0) document.unverified = checked.unverified;
  }
  if (first !== undefined) document.screenshot = first;
  if (fullPage) document.screenshots = page.stops.map((stop, i) => (i === 0 ? first! : stop.picture!));
  return document;
}

const LIST_TOP_MOVES = SCRAPE_MAX_SCREENS;
const TOP_TAP_SETTLE_MS = 600;
const IOS_STATUS_BAR_HAS_BAR = /^\s*(?:\[\d+\] ?)?\s*(?:StatusBar|NavigationBar),/mu;
const IOS_TOP_TAP_MARGIN_PT = 8;
const IOS_TOP_TAP_MAX_BAR_PT = 64;

/** Top-right status-bar tap point that scrolls the front iOS list to its top, or null when no clear point is known. */
export function iosTopTapPoint(screen: ScrapeScreen, fullTree?: string): { x: number; y: number } | null {
  if (fullTree) {
    const exact = iosStatusBarTapPoint(fullTree, screen.size);
    if (exact) return exact;
    if (IOS_STATUS_BAR_HAS_BAR.test(fullTree)) return null;
  }
  const { width, height } = screen.size;
  if (!(width > 0 && height > width)) return null;
  const barBottom = screen.statusBarEnd !== undefined && screen.statusBarEnd > 0 && screen.statusBarEnd < 0.15
    ? Math.max(20, Math.min(IOS_TOP_TAP_MAX_BAR_PT, Math.round(screen.statusBarEnd * height)))
    : IOS_BAR_MIN_PT;
  const sized = screen.els.filter((e) => e.frame[2] > 0 && e.frame[3] > 0);
  if (sized.length === 0 || !sized.some((e) => e.frame[1] >= barBottom)) return null;
  const cap = Math.min(barBottom, IOS_TOP_TAP_MAX_BAR_PT - 5) - 4;
  const rx = 0.76 * width;
  const rw = 0.18 * width;
  const ry = Math.min(0.25 * barBottom, cap - 8);
  const rh = Math.min(0.45 * barBottom, cap - ry);
  const x = Math.round(rx + rw / 2);
  const y = Math.round(ry + rh / 2);
  const blocked = sized.some((e) => {
    const [ex, ey, ew, eh] = e.frame;
    return x >= ex - IOS_TOP_TAP_MARGIN_PT && x <= ex + ew + IOS_TOP_TAP_MARGIN_PT
      && y >= ey - IOS_TOP_TAP_MARGIN_PT && y <= ey + eh + IOS_TOP_TAP_MARGIN_PT;
  });
  return blocked ? null : { x, y };
}

function topBannerOnly(before: ScrapeScreen, after: ScrapeScreen, platform: ScrapeIo["platform"]): boolean {
  const [rowsBefore, rowsAfter] = movingRows(before, after, platform);
  const from = rowBands(rowsBefore), to = rowBands(rowsAfter);
  if (from.length === 0 || to.length === 0) return false;
  const { shifts, gone, shown } = rowVotes(from, to);
  if (shifts.length === 0 || shifts.some((s) => Math.abs(s.shift) > PAGE_STILL_PT)) return false;
  const stationary = from.filter((b) => to.some((a) =>
    normalizeName(a.label) === normalizeName(b.label) && Math.abs(a.frame[1] - b.frame[1]) <= PAGE_STILL_PT));
  if (stationary.length === 0) return false;
  if (stationary.length < 2 && (gone.length > 1 || shown.length > 1)) return false;
  const lowestStationary = Math.max(...stationary.map((e) => e.frame[1]));
  const upperBand = before.size.height * 0.55;
  const changed = [...gone, ...shown];
  return changed.length > 0 && changed.every((c) => c.top < lowestStationary && c.top < upperBand);
}

export async function toListTop(
  screen: ScrapeScreen,
  io: ScrapeIo,
  moves: PageMove[],
  segment: string,
  signal?: AbortSignal,
  step = 0,
  proveTop = true,
  fast = false,
): Promise<ScrapeScreen> {
  if (listAtTop(screen, io.platform)) return screen;
  const look = async (fresh: boolean) => {
    const on = await io.read(fresh);
    await refuseSearch(io, on, step, segment);
    return on;
  };
  const still = (before: ScrapeScreen, after: ScrapeScreen) => stoodStill(before, after, io.platform) ||
    (listRows(before, io.platform).length === 0 && listRows(after, io.platform).length === 0 &&
      sameListingTexts(listedWords(before), listedWords(after)));
  const seen: ScrapeScreen[] = [screen];
  let topTapped = false;
  if (io.platform === "ios") {
    const tp = io.topTap ? io.topTap(screen) : iosTopTapPoint(screen);
    if (tp) {
      signal?.throwIfAborted();
      const tapped = await io.tap(tp.x, tp.y);
      if (tapped.ok) {
        topTapped = true;
        if (io.sleep && (await io.sleep(TOP_TAP_SETTLE_MS))) {
          signal?.throwIfAborted();
          return screen;
        }
        screen = await look(true);
        seen.push(screen);
        if ((!proveTop && fast) || listAtTop(screen, io.platform)) return screen;
      }
    }
  }
  let noUpProgress = 0;
  let emptyRowsStreak = 0;
  for (let i = 0; i < LIST_TOP_MOVES; i++) {
    if (listAtTop(screen, io.platform)) return screen;
    signal?.throwIfAborted();
    const travel = pageTravel(screen, io.platform);
    const move = await io.move("up", travel);
    if (!move.moved || PAGE_MOVE_CONTENT_SAME.test(move.text)) {
      moves.push({ dir: "up", travel: travel ?? null, measured: 0 });
      return screen;
    }
    let after = await look(false);
    if (still(screen, after)) after = await look(true);
    const stayed = still(screen, after) || (!proveTop && (topBannerOnly(screen, after, io.platform) || seen.some((prev) => still(prev, after))));
    const measured = stayed ? 0 : listMove(screen, after, io.platform);
    moves.push({ dir: "up", travel: travel ?? null, measured });
    if (!stayed) {
      if (!proveTop) {
        const emptyRows = listRows(screen, io.platform).length === 0 && listRows(after, io.platform).length === 0;
        emptyRowsStreak = emptyRows ? emptyRowsStreak + 1 : 0;
        noUpProgress = measured !== null && measured < -PAGE_STILL_PT ? 0 : noUpProgress + 1;
        seen.push(after);
        if (fast && (emptyRows || noUpProgress >= 2)) return after;
        if (!fast && ((topTapped && emptyRows) || emptyRowsStreak >= 2)) return after;
      }
      screen = after;
      continue;
    }
    return after;
  }
  return screen;
}

async function followPath(
  address: ScrapeAddress,
  from: ScrapeScreen,
  io: ScrapeIo,
  moves: PageMove[],
  signal?: AbortSignal,
  guard?: ScrapeTapGuard,
  fresh = false,
  fastTop = false,
): Promise<ScrapeScreen> {
  let { screen, start } = fresh ? { screen: from, start: 0 } : await backOutToStart(address.path, from, io, signal, guard);
  if (start > 0 && start === address.path.length && !listAtTop(screen, io.platform)) {
    const parent = await backOutToStart(address.path.slice(0, -1), screen, io, signal, guard);
    if (parent.screen !== screen) ({ screen, start } = parent);
  }
  if (!fresh || address.path.length > 0) await refuseSearch(io, screen, start, address.path[start] ?? address.app);
  const fast = fastTop && io.platform === "ios";
  if (address.path.length === 0 && !fresh) screen = await toListTop(screen, io, moves, address.app, signal, 0, !fast, fast);
  const reached = start === 0 ? io.reached : undefined;
  reached?.(screen, null);
  for (let step = start; step < address.path.length; step++) {
    const segment = address.path[step]!;
    signal?.throwIfAborted();
    const found = await findStep(screen, step, segment, io, moves, signal);
    const still = guard ? await stillThere(io, found.screen, found.el) : found;
    if (typeof still === "string") throw new ScrapeStepError(`step ${step} ("${segment}") was not tapped: ${still}`, step, segment);
    const refuse = (on: ScrapeScreen, el: ScrapeElement) => refuseTap(guard, "step", on, el, step, segment);
    refuse(still.screen, still.el);
    const tapped = guard ? await tapChecked(io, still, found.name, tapKind(still.el), refuse)
      : await tapPlaced(io, still.screen, still.el, found.name, tapKind(still.el));
    if (!tapped.ok) {
      throw new ScrapeStepError(
        `step ${step} ("${segment}") was not tapped: ${tapped.text}`,
        step,
        segment,
      );
    }
    const after = await io.read(true);
    await refuseSearch(io, after, step, segment);
    if (!screenChanged(found.screen, after, found.el, segment)) {
      throw new ScrapeStepError(
        `step ${step} ("${segment}") did not change the screen: the app is still on "${
          found.screen.title || found.screen.app
        }"`,
        step,
        segment,
      );
    }
    screen = after;
    reached?.(screen, found.name);
  }
  return screen;
}

/** Tap a tab by its exact name; a missing tab fails. Return true when the page changed, false when it did not. The guard sees the named tab alone. */
export async function tapTab(name: string, io: ScrapeIo, signal?: AbortSignal, guard?: ScrapeTapGuard): Promise<boolean> {
  const screen = await io.read(true);
  const tab = tabLabels(screen.els, screen.size.height).find((e) => normalizeName(e.label) === normalizeName(name));
  if (!tab) throw new ScrapeStepError(`the tab bar does not show the "${name}" tab`, 0, name);
  signal?.throwIfAborted();
  const still = guard ? await stillThere(io, screen, tab) : { screen, el: tab };
  if (typeof still === "string") throw new ScrapeStepError(`the "${name}" tab was not tapped: ${still}`, 0, name);
  const refuse = (on: ScrapeScreen, el: ScrapeElement) => {
    const why = guard?.({ kind: "step", el, band: [el], screen: on });
    if (why) throw new ScrapeStepError(`the "${name}" tab was not tapped: ${why}`, 0, name);
  };
  refuse(still.screen, still.el);
  const tapped = guard ? await tapChecked(io, still, still.el.label.trim(), "tab", refuse)
    : await tapPlaced(io, still.screen, still.el, still.el.label.trim(), "tab");
  if (!tapped.ok) throw new ScrapeStepError(`the "${name}" tab was not tapped: ${tapped.text}`, 0, name);
  let after = await io.read(true);
  await refuseSearch(io, after, 0, name);
  const barGone = (s: ScrapeScreen) => tabLabels(s.els, s.size.height).length === 0;
  if (barGone(after) && barGone((after = await io.read(true)))) {
    signal?.throwIfAborted();
    const navBack = navBackOf(after, io.platform);
    let backed = false;
    if (io.back) backed = (await io.back()).ok;
    else if (navBack) {
      refuseTap(guard, "back", after, navBack, 0, name);
      backed = (await tapPlaced(io, after, navBack, "back", "button", BACK_QUESTIONS)).ok;
    }
    const shown = backed && !barGone(await io.read(true));
    throw new ScrapeStepError(`the "${name}" tab's screen hides the tab bar, so it was not read; ${shown ? "one Back showed the tab bar again" : "no Back showed the tab bar again"}`, 0, name);
  }
  const page = (s: ScrapeScreen) =>
    listedWords({ ...s, els: s.els.filter((e) => e.frame[1] + e.frame[3] / 2 < s.size.height * TAB_BAR_SHARE) });
  return !sameListingTexts(page(screen), page(after));
}

function clampScreens(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return SCRAPE_MAX_SCREENS;
  return Math.min(SCRAPE_MAX_SCREENS_LIMIT, Math.max(1, Math.floor(raw)));
}

interface PageStop extends CensusStop {
  picture?: string;
}

const IOS_PAGE_OVERSHOOT = 1.15;

function pageTravel(screen: ScrapeScreen, platform: ScrapeIo["platform"]): number | undefined {
  const floor = platform === "ios" ? screen.size.height * (1 - IOS_BOTTOM_BAR_SHARE) : screen.size.height;
  const rows = listRows(screen, platform);
  const whole = rows.filter((e) => e.frame[1] + e.frame[3] <= floor);
  if (whole.length === 0) return undefined;
  const last = Math.max(...whole.map((e) => e.frame[1]));
  const top = Math.min(...rows.filter((e) => e.frame[1] <= last && e.frame[1] + e.frame[3] > last).map((e) => e.frame[1]), last);
  const travel = (top - navBarBottom(screen, platform)) / (platform === "ios" ? IOS_PAGE_OVERSHOOT : 1);
  return travel > 0 ? Math.round(travel) : undefined;
}

const PAGE_STILL_PT = 11;

function stoodStill(before: ScrapeScreen, after: ScrapeScreen, platform: ScrapeIo["platform"]): boolean {
  const [rowsBefore, rowsAfter] = movingRows(before, after, platform);
  const from = rowBands(rowsBefore), to = rowBands(rowsAfter);
  const stayed = to.filter((e) => from.some((o) =>
    normalizeName(o.label) === normalizeName(e.label) && Math.abs(o.frame[1] - e.frame[1]) <= PAGE_STILL_PT)).length;
  return stayed > 0 && stayed * 2 > Math.max(from.length, to.length);
}

const BAR_CLEAR_PT = 24;

function barReach(screen: ScrapeScreen, platform: ScrapeIo["platform"]): number {
  if (platform !== "ios") return Infinity;
  const floor = listFloor(screen, platform), dragX = Math.round(screen.size.width / 2);
  const tallBesideDrag = (e: ScrapeElement) => e.frame[3] > screen.size.height - floor &&
    (e.frame[0] > dragX + BAR_CLEAR_PT || e.frame[0] + e.frame[2] < dragX - BAR_CLEAR_PT);
  return Math.min(Infinity, ...screen.els.filter((e) => e.frame[1] < floor && e.frame[1] + e.frame[3] > floor && !tallBesideDrag(e))
    .map((e) => e.frame[1]));
}

function wholeRows(screen: ScrapeScreen, platform: ScrapeIo["platform"]): ScrapeElement[] {
  const floor = listFloor(screen, platform);
  return listRows(screen, platform).filter((e) => e.frame[1] + e.frame[3] <= floor);
}

function dragStart(screen: ScrapeScreen, platform: ScrapeIo["platform"]): ScrapeMoveStart | undefined | null {
  const reach = barReach(screen, platform);
  if (reach === Infinity) return undefined;
  const y = Math.min(Math.floor(listFloor(screen, platform)) - 1, Math.round(reach - BAR_CLEAR_PT));
  return y < navBarBottom(screen, platform) + 2 * BAR_CLEAR_PT ? null : { span: [y, y] };
}

function otherScreen(before: ScrapeScreen, after: ScrapeScreen, shift: number | null, platform: ScrapeIo["platform"]): string | null {
  const was = before.title.trim(), now = after.title.trim();
  if (platform === "ios" && was && now && normalizeName(was) !== normalizeName(now)) return `its title changed from "${was}" to "${now}"`;
  if (shift === null || Math.abs(shift) <= PAGE_STILL_PT) return null;
  const named = (e: ScrapeElement) => normalizeName(e.label.trim() || e.desc.trim());
  const bar = navBarBottom(after, platform), floor = listFloor(after, platform);
  const kept = wholeRows(before, platform).filter((e) => named(e) && e.frame[1] - shift >= bar && e.frame[1] + e.frame[3] - shift <= floor);
  const found = kept.some((e) => after.els.some((o) => named(o) === named(e) && Math.abs(o.frame[1] - (e.frame[1] - shift)) <= CENSUS_ROW_SAME_PT));
  return kept.length > 0 && !found ? `none of the ${kept.length} rows a ${Math.round(shift)} pt move keeps on the screen is there` : null;
}

function revealsNothing(before: ScrapeScreen, after: ScrapeScreen, platform: ScrapeIo["platform"]): boolean {
  const had = new Set(listRows(before, platform).map((e) => normalizeName(e.label.trim() || e.desc.trim())));
  return listRows(after, platform).every((e) => had.has(normalizeName(e.label.trim() || e.desc.trim())));
}

/**
 * The page from the screen the address reached down to its end, at most `maxScreens` screens. A hybrid read's end needs both the
 * tree and the screen checker (`pageStill`) to say the page did not move; one confirmed still move ends the page.
 * After a drag loses the overlap between two reads, no still drag proves the end until a read lands past every screen already read.
 * A page with a stretch no move placed never has `reachedEnd`.
 */
export async function readPage(
  screen: ScrapeScreen,
  io: ScrapeIo,
  maxScreens: number,
  opts: { step: number; segment: string; picture: (() => Promise<string>) | null; signal?: AbortSignal; skipSearchCheck?: boolean },
): Promise<{ stops: PageStop[]; reachedEnd: boolean; moves: PageMove[] }> {
  const stops: PageStop[] = [{ screen, run: 0, pos: 0 }];
  const moves: PageMove[] = [];
  const look = async (fresh: boolean): Promise<{ on: ScrapeScreen; picture?: string }> => {
    const on = await io.read(fresh);
    await refuseSearch(io, on, opts.step, opts.segment, false);
    return opts.picture ? { on, picture: await opts.picture() } : { on };
  };
  if (maxScreens > 1) await refuseSearch(io, screen, opts.step, opts.segment, !opts.skipSearchCheck);
  const measureDown = (from: ScrapeScreen, to: ScrapeScreen): number | null =>
    stoodStill(from, to, io.platform) ? 0 : listMove(from, to, io.platform);
  const furthest = (run: number) => Math.max(...stops.filter((s) => s.run === run).map((s) => s.pos));
  let here: PageStop = stops[0]!;
  let retry = null as { cap?: number } | null;
  let lostOverlap = false, gap = false;
  const drag = dragStart(screen, io.platform);
  while (stops.length < maxScreens) {
    opts.signal?.throwIfAborted();
    if (drag === null) return { stops, reachedEnd: false, moves };
    const planned = pageTravel(here.screen, io.platform);
    const cap = retry?.cap;
    const travel = cap === undefined ? planned : Math.min(planned ?? cap, cap);
    const retrying = retry !== null;
    retry = null;
    const move = await io.move("down", travel, drag);
    const still = !move.moved || PAGE_MOVE_CONTENT_SAME.test(move.text);
    let read = still ? null : await look(false);
    let shift = read ? measureDown(here.screen, read.on) : 0;
    const unsure = read === null || (!read.on.still && (shift === null
      ? sameListingTexts(listedWords(here.screen), listedWords(read.on))
      : shift <= PAGE_STILL_PT || revealsNothing(here.screen, read.on, io.platform)));
    if (unsure) {
      read = await look(true);
      shift = measureDown(here.screen, read.on);
    }
    moves.push({ dir: "down", travel: travel ?? null, measured: shift });
    const start = move.startY;
    const swapped = otherScreen(here.screen, read!.on, shift, io.platform);
    if (swapped) {
      throw new ScrapeStepError(`step ${opts.step} ("${opts.segment}") was not read: a drag down${start === undefined ? "" : ` from y=${start}`} ` +
        `showed another screen instead of moving the page (${swapped})`, opts.step, opts.segment);
    }
    if (lostOverlap && shift !== null && shift <= PAGE_STILL_PT) return { stops, reachedEnd: false, moves };
    if (shift !== null && shift <= PAGE_STILL_PT && (!io.pageStill || (await io.pageStill(here.screen, read!.on)))) {
      return { stops, reachedEnd: !gap, moves };
    }
    if (shift === null && !retrying) {
      await io.move("up", travel);
      read = await look(false);
      const back = listMove(here.screen, read.on, io.platform);
      moves.push({ dir: "up", travel: travel ?? null, measured: back });
      if (back !== null) {
        const at: PageStop = { screen: read.on, run: here.run, pos: here.pos + back,
          ...(read.picture !== undefined ? { picture: read.picture } : {}) };
        const extended = at.pos > furthest(at.run) + CENSUS_SHIFT_AGREE_PT;
        if (extended) stops.push(at);
        here = at;
        lostOverlap = !extended;
        retry = travel === undefined ? {} : { cap: Math.round(travel / 2) };
        continue;
      }
    }
    const stop: PageStop = {
      screen: read!.on,
      ...(shift === null ? { run: here.run + 1, pos: 0 } : { run: here.run, pos: here.pos + shift }),
      ...(read!.picture !== undefined ? { picture: read!.picture } : {}),
    };
    if (lostOverlap && shift !== null && stop.pos <= furthest(stop.run) + CENSUS_SHIFT_AGREE_PT) {
      here = stop;
      retry = travel === undefined ? {} : { cap: travel };
      continue;
    }
    gap ||= shift === null;
    lostOverlap = false;
    stops.push(stop);
    here = stop;
  }
  return { stops, reachedEnd: false, moves };
}

export interface PageMove {
  dir: "down" | "up";
  travel: number | null;
  measured: number | null;
}

/**
 * Return the title and each observed row once in list order. Row identity is positional: separate rows with identical text stay
 * separate. A button that keeps its place on the screen while the list moves under it is one control, said once, when one of the
 * two screens lists the place a copy moving with the list would have reached; else each stop's button stays its own row.
 */
export function pageMarkdown(
  title: string,
  stops: readonly PageStop[],
  platform: ScrapeIo["platform"],
  heading: ScrapeElement | undefined,
): string {
  const lines: string[] = [];
  const said: Array<{ run: number; band: ScrapeElement; at: number }> = [];
  const pinned = stops.map(() => new Set<ScrapeElement>());
  const carried = new Set<ScrapeElement>();
  stops.forEach((stop, i) => {
    for (const [was, now] of i > 0 ? pinnedAcross(stops[i - 1]!, stop, platform) : []) {
      pinned[i - 1]!.add(was);
      pinned[i]!.add(now);
      carried.add(now);
    }
  });
  let before: string[] = [];
  stops.forEach((stop, i) => {
    const first = i === 0, last = i === stops.length - 1;
    const bar = navBarBottom(stop.screen, platform);
    const floor = platform === "ios" ? stop.screen.size.height * (1 - IOS_BOTTOM_BAR_SHARE) : stop.screen.size.height;
    const els = (first ? stop.screen.els.filter((e) => e !== heading) : stop.screen.els).filter((e) => !pinned[i]!.has(e));
    const bands = screenBands({ ...stop.screen, els, title }, platform).filter((band) =>
      (first || (band.top + band.bottom) / 2 >= bar) && (last || band.top < floor));
    const fixed = screenBands({ ...stop.screen, els: [...pinned[i]!].filter((e) => !carried.has(e)), title }, platform);
    const texts = bands.map((band) => band.lines.join("\n"));
    const overlap = i > 0 && stops[i - 1]!.run !== stop.run ? breakOverlap(before, texts) : 0;
    bands.forEach((band, b) => {
      while (fixed[0] && fixed[0].top < band.top) lines.push(...fixed.shift()!.lines);
      const placed = placedBand(band, stop.pos);
      if (b < overlap) return;
      const same = said.find((s) => s.run === stop.run && sameBand(s.band, placed));
      const [line] = band.lines;
      if (same && platform === "android" && band.lines.length === 1 && line?.startsWith(`${lines[same.at]}: `)) {
        lines[same.at] = line;
      }
      if (same) return;
      said.push({ run: stop.run, band: placed, at: lines.length });
      lines.push(...band.lines);
    });
    for (const band of fixed) lines.push(...band.lines);
    before = texts;
  });
  return [title ? `# ${title}` : null, ...lines].filter((line) => line !== null).join("\n");
}

function pinnedAcross(before: PageStop, after: PageStop, platform: ScrapeIo["platform"]): Array<[ScrapeElement, ScrapeElement]> {
  const moved = after.pos - before.pos;
  if (after.run !== before.run || moved <= PAGE_STILL_PT) return [];
  return fixedControls(listRows(before.screen, platform), listRows(after.screen, platform)).filter(([was, now]) =>
    listsAt(after.screen, platform, was.frame[1] - moved) || listsAt(before.screen, platform, now.frame[1] + moved));
}

function breakOverlap(before: readonly string[], after: readonly string[]): number {
  for (let k = Math.min(before.length, after.length); k > 0; k--) {
    for (const end of [before.length, before.length - 1]) {
      const from = end - k;
      if (from >= 0 && after.slice(0, k).every((text, i) => text === before[from + i])) return k;
    }
  }
  return 0;
}

const placedBand = (band: MarkdownBand, pos: number): ScrapeElement => ({
  label: "", desc: "", value: "", type: "text", src: "screen",
  frame: [0, pos + band.top, 1, band.bottom - band.top],
});

export type ScrapeFieldKind = "text" | "number" | "boolean";

export interface ScrapeField {
  type: ScrapeFieldKind;
  instructions: string;
}

export interface ScrapeJsonCall {
  state: string;
  fields: Record<string, ScrapeField>;
}

/** How deep objects and arrays nest below the schema's top-level properties (`{rows: [{name}]}` is 2). */
const SCRAPE_JSON_MAX_DEPTH = 4;
/** The most values one schema asks for, counting every scalar field in an array's item schema once; so also the most one extraction call asks. */
const SCRAPE_JSON_MAX_VALUES = 100;
const SCRAPE_JSON_ROWS_PER_CALL = 10;

type JsonShape =
  | { kind: "value"; type: ScrapeFieldKind; about: string | null }
  | { kind: "object"; about: string | null; fields: Array<[string, JsonShape]> }
  | { kind: "array"; about: string | null; items: JsonShape; max: number | null };

const VALUE_KINDS: Record<string, ScrapeFieldKind> = { string: "text", number: "number", integer: "number", boolean: "boolean" };

const words = (name: string) => name.replace(/[_-]+/gu, " ");

function jsonShape(schema: Record<string, unknown>): Extract<JsonShape, { kind: "object" }> {
  if (!isRecord(schema.properties)) {
    throw new Error('the json format needs a schema with "properties" (an object of named fields)');
  }
  let values = 0;
  const read = (raw: unknown, path: string, depth: number, inItem: boolean): JsonShape => {
    const node = isRecord(raw) ? raw : {};
    const about = typeof node.description === "string" && node.description.trim() ? node.description.trim() : null;
    const type = node.type;
    if (typeof type === "string" && Object.hasOwn(VALUE_KINDS, type)) {
      values += 1;
      return { kind: "value", type: VALUE_KINDS[type]!, about };
    }
    if (type !== "object" && type !== "array") {
      throw new Error(
        `the schema's "${path}" is ${typeof type === "string" ? type : "not a typed value"}; this step reads text, number and boolean values, in objects and arrays`,
      );
    }
    if (depth >= SCRAPE_JSON_MAX_DEPTH) {
      throw new Error(`the schema's "${path}" nests deeper than ${SCRAPE_JSON_MAX_DEPTH} objects and arrays`);
    }
    if (type === "array") {
      if (inItem) throw new Error(`the schema's "${path}" is a list inside a list's item; a list's items are the page's rows, and a row holds no list`);
      const max = node.maxItems;
      return { kind: "array", about, items: read(node.items, `${path}[]`, depth + 1, true), max: typeof max === "number" && Number.isInteger(max) && max >= 1 ? max : null };
    }
    const properties = node.properties;
    if (!isRecord(properties) || Object.keys(properties).length === 0) {
      throw new Error(`the schema's "${path}" is an object with no "properties"`);
    }
    const fields = Object.entries(properties).map(([name, child]): [string, JsonShape] => [name, read(child, `${path}.${name}`, depth + 1, inItem)]);
    return { kind: "object", about, fields };
  };
  const fields = Object.entries(schema.properties).map(([name, child]): [string, JsonShape] => [name, read(child, name, 0, false)]);
  if (fields.length === 0) throw new Error('the json schema names no fields (its "properties" is empty)');
  if (values > SCRAPE_JSON_MAX_VALUES) {
    throw new Error(`the json schema asks for ${values} values (counting every scalar field in an array's item schema once); the most is ${SCRAPE_JSON_MAX_VALUES}`);
  }
  return { kind: "object", about: null, fields };
}

const pageRows = (markdown: string) => markdown.split("\n").filter((line) => line.startsWith("- "));

const lastName = (path: string) => words(path.replace(/^.*[.\]]/u, ""));

interface JsonSlot {
  path: string;
  field: ScrapeField;
  row: number | null;
}

function shapeSlots(shape: JsonShape, path: string, scope: string[], rows: number, row: number | null, out: JsonSlot[]): void {
  const name = lastName(path);
  if (shape.kind === "value") {
    const what = shape.about ?? (name ? `the ${name}` : null);
    const instructions = scope.length === 0
      ? shape.about ?? `the ${name} shown on this screen`
      : `${[...(what ? [what] : []), ...scope].join(", in ")}, shown on this screen`;
    out.push({ path, field: { type: shape.type, instructions }, row });
    return;
  }
  if (shape.kind === "object") {
    const inner = name ? [shape.about ?? `the ${name}`, ...scope] : scope;
    for (const [field, child] of shape.fields) shapeSlots(child, path ? `${path}.${field}` : field, inner, rows, row, out);
    return;
  }
  const list = shape.about ?? (name ? `the ${name} list` : "the list");
  for (let i = 0; i < rows; i++) shapeSlots(shape.items, `${path}[${i}]`, [`row ${i + 1}, an item of ${list}`, ...scope], rows, i, out);
}

/**
 * `{type: "json", schema}` on a read page → the extraction calls that read it.
 *
 * The schema's leaves are plain typed values: text, number (or integer) and boolean, at the top level or inside objects and
 * arrays, within SCRAPE_JSON_MAX_DEPTH and SCRAPE_JSON_MAX_VALUES. A leaf of any other type is refused with its path,
 * because a value the model cannot point at on the screen is not one this step can check.
 */
export function jsonCalls(schema: Record<string, unknown>, markdown: string): ScrapeJsonCall[] {
  const rows = pageRows(markdown);
  const slots: JsonSlot[] = [];
  shapeSlots(jsonShape(schema), "", [], rows.length, null, slots);
  const fields = (of: JsonSlot[]) => Object.fromEntries(of.map((slot) => [slot.path, slot.field]));
  const page = slots.filter((slot) => slot.row === null);
  const calls: ScrapeJsonCall[] = page.length > 0 ? [{ state: markdown, fields: fields(page) }] : [];
  const perRow = slots.filter((slot) => slot.row === 0).length;
  if (perRow === 0) return calls;
  const perCall = Math.max(1, Math.min(SCRAPE_JSON_ROWS_PER_CALL, Math.floor(SCRAPE_JSON_MAX_VALUES / perRow)));
  const title = markdown.startsWith("# ") ? [markdown.split("\n")[0]!] : [];
  for (let from = 0; from < rows.length; from += perCall) {
    const to = Math.min(rows.length, from + perCall);
    calls.push({
      state: [...title, ...rows.slice(from, to).map((line, i) => `${from + i + 1}. ${line.replace(/^- /u, "")}`)].join("\n"),
      fields: fields(slots.filter((slot) => slot.row !== null && slot.row >= from && slot.row < to)),
    });
  }
  return calls;
}

const NUMBER_ALONE = /^[+(]?\d[\d,._\s()/+-]*$/u;

/** Verify JSON values against the screen, checking each array item's values against its own row. Unverified paths index the returned document, not the original page rows. */
export function verifiedJson(
  schema: Record<string, unknown>,
  json: Record<string, unknown>,
  readText: string,
): { json: Record<string, unknown>; unverified: string[] } {
  const declared = schemaEnumValues(schema);
  const evidence = (text: string) => {
    const ev = new ReadEvidence();
    ev.note(text);
    if (declared.length > 0) ev.note(declared.join(" "));
    return ev;
  };
  const rows = pageRows(readText).map(evidence);
  const checked = (value: unknown, ev: ReadEvidence): { value: unknown; read: boolean } => {
    if (value === null || value === undefined || typeof value === "boolean") return { value: value ?? null, read: true };
    const written =
      typeof value === "string" ? value : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
    const read =
      written.trim() !== "" &&
      (ev.hasText(written) ||
        ev.hasFact(written) ||
        (NUMBER_ALONE.test(written.trim()) && numbersRead(written, ev) === true));
    return read ? { value, read } : { value: null, read };
  };
  const unverified: string[] = [];
  const build = (shape: JsonShape, slot: string, at: string, ev: ReadEvidence): { value: unknown; found: boolean; any: boolean; asks: boolean } => {
    if (shape.kind === "value") {
      const answer = json[slot] ?? null;
      const result = checked(answer, ev);
      if (!result.read) unverified.push(at);
      const isText = shape.type !== "boolean";
      return { value: result.value, found: isText && answer !== null, any: answer !== null, asks: isText };
    }
    if (shape.kind === "object") {
      const parts = shape.fields.map(([name, child]) => [name, build(child, slot ? `${slot}.${name}` : name, at ? `${at}.${name}` : name, ev)] as const);
      return {
        value: Object.fromEntries(parts.map(([name, part]) => [name, part.value])),
        found: parts.some(([, part]) => part.found),
        any: parts.some(([, part]) => part.any),
        asks: parts.some(([, part]) => part.asks),
      };
    }
    const items: unknown[] = [];
    let found = false;
    let any = false;
    let asks = false;
    for (let i = 0; i < rows.length && items.length < (shape.max ?? Infinity); i++) {
      const item = build(shape.items, `${slot}[${i}]`, `${at}[${items.length}]`, rows[i]!);
      asks ||= item.asks;
      if (item.asks ? !item.found : !item.any) continue;
      items.push(item.value);
      found ||= item.found;
      any = true;
    }
    return { value: items, found, any, asks };
  };
  const out = build(jsonShape(schema), "", "", evidence(readText)).value as Record<string, unknown>;
  return { json: out, unverified };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function asScrapeSpec(value: unknown): ScrapeSpec {
  const spec = isRecord(value) ? value : {};
  const url = typeof spec.url === "string" ? spec.url : "";
  if (!url) throw new ScrapeAddressError("the scrape spec names no address");
  return { url, formats: asScrapeFormats(Array.isArray(spec.formats) ? spec.formats : ["markdown"]), maxScreens: clampScreens(spec.maxScreens),
    ...(typeof spec.app === "string" ? { app: spec.app } : {}),
    ...(typeof spec.maxVideos === "number" ? { maxVideos: spec.maxVideos } : {}),
    ...(typeof spec.maxSecondsPerVideo === "number" ? { maxSecondsPerVideo: spec.maxSecondsPerVideo } : {}),
    ...(typeof spec.captureCaptions === "boolean" ? { captureCaptions: spec.captureCaptions } : {}),
    ...(typeof spec.freshLaunch === "boolean" ? { freshLaunch: spec.freshLaunch } : {}) };
}

/** Formats the API checked, as the run reads them; one this step does not read throws rather than being dropped. */
export function asScrapeFormats(raw: readonly unknown[]): ScrapeFormat[] {
  return raw.map((format): ScrapeFormat => {
    if (format === "markdown" || format === "screenshot" || format === "video") return format;
    if (isRecord(format)) {
      if (format.type === "screenshot") return format.fullPage === true ? { type: "screenshot", fullPage: true } : "screenshot";
      if (format.type === "json" && isRecord(format.schema)) return { type: "json", schema: format.schema };
      if (format.type === "video") return asScrapeVideo(format);
    }
    throw new ScrapeAddressError(`format ${JSON.stringify(format)} is not one this step reads`);
  });
}

/** An interact turn's video options, which ride on its video format. */
export function turnVideoOptions(raw: readonly unknown[]): Pick<ScrapeSpec, "maxSecondsPerVideo" | "captureCaptions"> {
  const video = raw.find((format): format is Record<string, unknown> => isVideoFormat(format) && typeof format === "object");
  return {
    ...(typeof video?.maxSecondsPerVideo === "number" ? { maxSecondsPerVideo: video.maxSecondsPerVideo } : {}),
    ...(typeof video?.captureCaptions === "boolean" ? { captureCaptions: video.captureCaptions } : {}),
  };
}

function asScrapeVideo(raw: Record<string, unknown>): ScrapeVideo {
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const prompt = text(raw.prompt), stopWhen = text(raw.stopWhen);
  const schema = isRecord(raw.schema) ? raw.schema : undefined;
  const references = (Array.isArray(raw.references) ? raw.references : []).flatMap((ref: unknown): VideoReference[] => {
    if (!isRecord(ref)) return [];
    const said = text(ref.type === "text" ? ref.text : ref.url);
    return !said ? [] : ref.type === "text" ? [{ type: "text", text: said }] : ref.type === "image" ? [{ type: "image", url: said }] : [];
  });
  return {
    type: "video",
    ...(prompt ? { prompt } : {}),
    ...(schema ? { schema } : {}),
    ...(references.length ? { references } : {}),
    ...(stopWhen ? { stopWhen } : {}),
    ...(typeof raw.includeTranscript === "boolean" ? { includeTranscript: raw.includeTranscript } : {}),
    ...(typeof raw.includeFrames === "boolean" ? { includeFrames: raw.includeFrames } : {}),
    ...(typeof raw.includeComments === "boolean" ? { includeComments: raw.includeComments } : {}),
  };
}
