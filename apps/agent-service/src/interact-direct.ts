import { PRESS_KEYS, type PressKey } from "@lusor/format";
import { parseSnapshotRef } from "@lusor/local/interact-engine";
import { CLIPBOARD_MAX_BYTES, validateOpenIntent, type IntentExtras } from "@lusor/local/shortcuts";

type Stealth = { stealth?: boolean };

export type DirectSelector =
  | { text: string; desc?: never; res?: never; index?: number }
  | { desc: string; text?: never; res?: never; index?: number }
  | { res: string; text?: never; desc?: never; index?: number };

export type DirectAction =
  | ({ type: "tap"; x: number; y: number } & Stealth)
  | ({ type: "tap"; ref: string; seq?: number } & Stealth)
  | ({ type: "tap" } & DirectSelector & Stealth)
  | ({ type: "fill"; ref: string; seq?: number; text: string; clear?: boolean } & Stealth)
  | ({ type: "fill"; selector: DirectSelector; text: string; clear?: boolean } & Stealth)
  | ({ type: "swipe"; startX: number; startY: number; endX: number; endY: number; durationMs?: number } & Stealth)
  | ({ type: "type"; text: string; clear?: boolean } & Stealth)
  | { type: "key"; key: PressKey }
  | { type: "key"; keyCode: number }
  | { type: "clear" }
  | { type: "back" }
  | { type: "home" }
  | { type: "recent" }
  | { type: "openApp"; app: string; activity?: string }
  | { type: "stopApp"; app: string }
  | { type: "wait"; ms: number }
  | { type: "screenshot" }
  | { type: "state" }
  | { type: "setClipboard"; text: string }
  | { type: "openUrl"; url?: string; app?: string; action?: string; extras?: IntentExtras };

export type DirectActionType = DirectAction["type"];
export type InteractDirectInput = DirectAction | DirectAction[];

export interface DirectStateElement {
  ref?: string;
  frame: [number, number, number, number];
  text?: string;
  desc?: string;
  id?: string;
  class?: string;
  value?: string;
}

export type DirectActionData = Record<string, unknown>;
export type DirectActionIo = (action: DirectAction, signal?: AbortSignal) => Promise<DirectActionData>;

export class DirectActionError extends Error {
  readonly data: DirectActionData;
  constructor(message: string, data: DirectActionData) {
    super(message);
    this.name = "DirectActionError";
    this.data = data;
  }
}

export type DirectActionResult = { type: DirectActionType; ok: boolean; durationMs: number; error?: string } & DirectActionData;
export type DirectRunResult =
  | { ok: true; results: DirectActionResult[]; durationMs: number }
  | { ok: false; results: DirectActionResult[]; failedIndex: number; error: string; durationMs: number };

const INTERACT_DIRECT_MAX_ACTIONS = 100;
const DIRECT_TEXT_MAX_CHARS = 8192;
const DIRECT_SELECTOR_MAX_CHARS = 2048;
const DIRECT_WAIT_MAX_MS = 30_000;
const DIRECT_SWIPE_MAX_MS = 60_000;
const DIRECT_KEY_CODE_MAX = 2000;
const DIRECT_STOPPED = "stopped: the run was stopped before this action finished";

export const A11Y_ENGINE_PRESS_KEYS: readonly PressKey[] = ["Enter", "Backspace", "Search"];

const APP_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*(\.[a-zA-Z0-9][a-zA-Z0-9_-]*)+$/;
const ACTIVITY_RE = /^\.?[A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)*$/;
const ID_MAX_CHARS = 255;
const DIRECT_SELECTOR_KEYS = ["text", "desc", "res"] as const;
const DIRECT_SELECTOR_FIELDS: readonly string[] = ["text", "desc", "res", "index"];

const FIELDS: Readonly<Record<DirectActionType, readonly string[]>> = {
  tap: ["x", "y", "index", "ref", "seq", "text", "desc", "res", "stealth"],
  fill: ["ref", "seq", "selector", "text", "clear", "stealth"],
  swipe: ["startX", "startY", "endX", "endY", "durationMs", "stealth"],
  type: ["text", "clear", "stealth"],
  key: ["key", "keyCode"],
  clear: [],
  back: [],
  home: [],
  recent: [],
  openApp: ["app", "activity"],
  stopApp: ["app"],
  wait: ["ms"],
  screenshot: [],
  state: [],
  setClipboard: ["text"],
  openUrl: ["url", "app", "action", "extras"],
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isType = (v: unknown): v is DirectActionType => typeof v === "string" && Object.hasOwn(FIELDS, v);
const point = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0;
const intIn = (v: unknown, min: number, max: number): boolean => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const named = (v: unknown): string => {
  const s = JSON.stringify(v) ?? String(v);
  return s.length > 40 ? `${s.slice(0, 40)}…` : s;
};
const appId = (v: unknown): boolean => typeof v === "string" && v.length <= ID_MAX_CHARS && APP_RE.test(v);
const nonEmptySelector = (v: unknown): boolean => typeof v === "string" && v.trim().length > 0 && v.length <= DIRECT_SELECTOR_MAX_CHARS;

function refProblem(raw: Record<string, unknown>, verb: string): string | null {
  if (raw.ref === undefined) return raw.seq !== undefined ? `(${verb}) seq requires ref` : null;
  if (typeof raw.ref !== "string") return `(${verb}) snapshot ref must be a string such as "e0", "@e0", or "s1:e0"`;
  if (raw.seq !== undefined && !intIn(raw.seq, 0, Number.MAX_SAFE_INTEGER)) {
    return `(${verb}) seq must be a non-negative integer`;
  }
  const parsed = parseSnapshotRef(raw.ref, raw.seq as number | undefined);
  return parsed.ok ? null : `(${verb}) ${parsed.error}`;
}

function selectorProblem(raw: unknown, label: string): string | null {
  if (!isRecord(raw)) return `${label} must be an object with one of text, desc, or res`;
  const extra = Object.keys(raw).find((k) => !DIRECT_SELECTOR_FIELDS.includes(k));
  if (extra !== undefined) return `${label} does not take ${named(extra)}`;
  const keys = DIRECT_SELECTOR_KEYS.filter((k) => raw[k] !== undefined);
  if (keys.length !== 1) return `${label} takes exactly one of text, desc, or res`;
  const key = keys[0]!;
  if (!nonEmptySelector(raw[key])) {
    return `${label} ${key} must be a non-empty string of at most ${DIRECT_SELECTOR_MAX_CHARS} characters`;
  }
  if (raw.index !== undefined && !intIn(raw.index, 0, Number.MAX_SAFE_INTEGER)) {
    return `${label} index must be a non-negative integer`;
  }
  return null;
}

function actionProblem(raw: unknown, opts?: { a11yEngine?: boolean }): string | null {
  if (!isRecord(raw)) return "must be an object with a type";
  const type = raw.type;
  if (!isType(type)) return `has an unknown type ${named(type)}`;
  const extra = Object.keys(raw).find((k) => k !== "type" && !FIELDS[type].includes(k));
  if (extra !== undefined) return `(${type}) does not take ${named(extra)}`;
  if (raw.stealth !== undefined && typeof raw.stealth !== "boolean") return `(${type}) stealth must be true or false`;
  switch (type) {
    case "tap": {
      const hasCoords = raw.x !== undefined || raw.y !== undefined;
      const hasRef = raw.ref !== undefined;
      const hasSeq = raw.seq !== undefined;
      const selectorKeys = DIRECT_SELECTOR_KEYS.filter((k) => raw[k] !== undefined);
      const hasSelector = selectorKeys.length > 0;
      const hasIndex = raw.index !== undefined;
      if (hasSeq && !hasRef) return "(tap) seq requires ref";
      if (hasIndex && !hasSelector) return "(tap) index requires text, desc, or res (or use ref from state, or x and y)";
      const modes = (hasCoords ? 1 : 0) + (hasRef ? 1 : 0) + (hasSelector ? 1 : 0);
      if (modes === 0) return "(tap) needs x and y, ref, or one of text, desc, or res";
      if (modes > 1) {
        return "(tap) takes exactly one target: x and y, ref, or one of text, desc, or res";
      }
      if (hasRef) return refProblem(raw, "tap");
      if (hasSelector) {
        if (selectorKeys.length > 1) return "(tap) takes at most one of text, desc, or res";
        const key = selectorKeys[0]!;
        if (!nonEmptySelector(raw[key])) {
          return `(tap) ${key} must be a non-empty string of at most ${DIRECT_SELECTOR_MAX_CHARS} characters`;
        }
        if (hasIndex && !intIn(raw.index, 0, Number.MAX_SAFE_INTEGER)) {
          return "(tap) index must be a non-negative integer when combined with text, desc, or res";
        }
        return null;
      }
      return point(raw.x) && point(raw.y) ? null : "(tap) needs x and y as finite numbers of 0 or more";
    }
    case "fill": {
      if (typeof raw.text !== "string" || raw.text.length < 1 || raw.text.length > DIRECT_TEXT_MAX_CHARS) {
        return `(fill) text must be a string of 1 to ${DIRECT_TEXT_MAX_CHARS} characters`;
      }
      if (raw.clear !== undefined && typeof raw.clear !== "boolean") return "(fill) clear must be true or false";
      const hasRef = raw.ref !== undefined;
      const hasSeq = raw.seq !== undefined;
      const hasSelector = raw.selector !== undefined;
      if (hasSeq && !hasRef) return "(fill) seq requires ref";
      if (hasRef === hasSelector) return "(fill) takes exactly one of ref or selector";
      if (hasRef) return refProblem(raw, "fill");
      return selectorProblem(raw.selector, "(fill) selector");
    }
    case "swipe":
      if (![raw.startX, raw.startY, raw.endX, raw.endY].every(point)) {
        return "(swipe) needs startX, startY, endX and endY as finite numbers of 0 or more";
      }
      if (raw.durationMs !== undefined && !intIn(raw.durationMs, 1, DIRECT_SWIPE_MAX_MS)) {
        return `(swipe) durationMs must be an integer from 1 to ${DIRECT_SWIPE_MAX_MS}`;
      }
      return null;
    case "type":
      if (typeof raw.text !== "string" || raw.text.length < 1 || raw.text.length > DIRECT_TEXT_MAX_CHARS) {
        return `(type) text must be a string of 1 to ${DIRECT_TEXT_MAX_CHARS} characters`;
      }
      return raw.clear === undefined || typeof raw.clear === "boolean" ? null : "(type) clear must be true or false";
    case "key":
      if ((raw.key === undefined) === (raw.keyCode === undefined)) return "(key) takes exactly one of key or keyCode";
      if (raw.key !== undefined) {
        const keys: readonly string[] = opts?.a11yEngine ? A11Y_ENGINE_PRESS_KEYS : PRESS_KEYS;
        if (typeof raw.key === "string" && keys.includes(raw.key)) return null;
        return opts?.a11yEngine
          ? `(key) key must be one of ${A11Y_ENGINE_PRESS_KEYS.join(", ")}; to move a list or the focus, swipe instead`
          : `(key) key must be one of ${PRESS_KEYS.join(", ")}`;
      }
      return intIn(raw.keyCode, 0, DIRECT_KEY_CODE_MAX) ? null : `(key) keyCode must be an integer from 0 to ${DIRECT_KEY_CODE_MAX}`;
    case "openApp":
      if (!appId(raw.app)) return "(openApp) app must be a package or bundle id such as com.example.app";
      if (raw.activity !== undefined && !(typeof raw.activity === "string" && raw.activity.length <= ID_MAX_CHARS && ACTIVITY_RE.test(raw.activity))) {
        return "(openApp) activity must be an Android activity name such as .MainActivity";
      }
      return null;
    case "stopApp":
      return appId(raw.app) ? null : "(stopApp) app must be a package or bundle id such as com.example.app";
    case "wait":
      return intIn(raw.ms, 1, DIRECT_WAIT_MAX_MS) ? null : `(wait) ms must be an integer from 1 to ${DIRECT_WAIT_MAX_MS}`;
    case "setClipboard":
      if (typeof raw.text !== "string" || raw.text.includes("\0") || Buffer.byteLength(raw.text, "utf8") > CLIPBOARD_MAX_BYTES) {
        return `(setClipboard) text must be a string of at most ${CLIPBOARD_MAX_BYTES} bytes of UTF-8 with no NUL character`;
      }
      return null;
    case "openUrl": {
      const { type: _type, ...request } = raw;
      if (typeof raw.url === "string" && /^app:/i.test(raw.url)) return "(openUrl) an app:// address opens with openApp or phone.open, not openUrl";
      const checked = validateOpenIntent(request);
      return checked.ok ? null : `(openUrl) ${checked.error}`;
    }
    case "clear":
    case "back":
    case "home":
    case "recent":
    case "screenshot":
    case "state":
      return null;
  }
}

export function interactDirectProblem(req: { interact_direct?: unknown; interact_code?: unknown; scrape?: unknown; deviceless?: boolean }, opts?: { a11yEngine?: boolean }): string | null {
  const input = req.interact_direct;
  if (input === undefined) return null;
  if (req.interact_code !== undefined) return "interact_direct and interact_code cannot be in one request";
  if (req.scrape !== undefined) return "interact_direct and scrape cannot be in one request";
  if (req.deviceless === true) return "interact_direct needs a phone";
  const list: unknown[] = Array.isArray(input) ? input : [input];
  if (list.length === 0) return "interact_direct must hold at least one action";
  if (list.length > INTERACT_DIRECT_MAX_ACTIONS) return `interact_direct holds more than ${INTERACT_DIRECT_MAX_ACTIONS} actions`;
  for (const [i, action] of list.entries()) {
    const problem = actionProblem(action, opts);
    if (problem) return `interact_direct${Array.isArray(input) ? `[${i}]` : ""} ${problem}`;
  }
  return null;
}

export function normalizeDirectActions(input: InteractDirectInput): { actions: DirectAction[]; single: boolean } {
  return Array.isArray(input) ? { actions: input, single: false } : { actions: [input], single: true };
}

export function pauseDirect(ms: number, signal?: AbortSignal): Promise<DirectActionData> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error(DIRECT_STOPPED));
    const stop = () => {
      clearTimeout(timer);
      reject(new Error(DIRECT_STOPPED));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve({});
    }, ms);
    signal?.addEventListener("abort", stop, { once: true });
  });
}

export async function runInteractDirect(actions: DirectAction[], io: DirectActionIo, signal?: AbortSignal): Promise<DirectRunResult> {
  const startedAt = performance.now();
  const since = (at: number) => Math.round(performance.now() - at);
  const results: DirectActionResult[] = [];
  for (const [index, action] of actions.entries()) {
    const at = performance.now();
    let error = DIRECT_STOPPED;
    let errorData: DirectActionData = {};
    if (!signal?.aborted) {
      try {
        const data = await io(action, signal);
        results.push({ type: action.type, ok: true, durationMs: since(at), ...data });
        continue;
      } catch (e) {
        if (!signal?.aborted) {
          error = e instanceof Error ? e.message : String(e);
          if (e instanceof DirectActionError) errorData = e.data;
        }
      }
    }
    results.push({ ...errorData, type: action.type, ok: false, durationMs: since(at), error });
    return { ok: false, results, failedIndex: index, error, durationMs: since(startedAt) };
  }
  return { ok: true, results, durationMs: since(startedAt) };
}
