import { createHash } from "node:crypto";

import { fastScreen } from "./tap-pick.js";

const MAX_HISTORY = 64;
const MAX_CYCLE_LEN = 8;
const MAX_SEEN_SCREENS = 512;
const SINGLE_REPEAT_BEFORE_STEER = 3;
const SINGLE_REPEAT_AFTER_STEER = 2;
const MAX_STEERS_PER_TURN = 2;

const digest = (text: string, chars: number): string => createHash("sha256").update(text).digest("hex").slice(0, chars);

const LEADING_INDEX = /^\[\d+\]\s*/;
const ELEMENT_ID_SUFFIX = /\s·\s*e\d+\b.*$/;
const ANDROID_BOUNDS = /\[-?\d+,-?\d+\]\[-?\d+,-?\d+\]/g;
const IOS_BOUNDS = /\{\{\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\}\s*,\s*\{\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\}\}/g;
const CENTRE_POINT = /\s@-?\d+,-?\d+$/;

export function screenFingerprint(tree: string | null | undefined): string | null {
  if (!tree) return null;
  const lines = fastScreen(tree).split("\n")
    .map((line) => line.trim()
      .replace(LEADING_INDEX, "")
      .replace(ELEMENT_ID_SUFFIX, "")
      .replace(ANDROID_BOUNDS, "")
      .replace(IOS_BOUNDS, "")
      .replace(CENTRE_POINT, "")
      .replace(/\s+/g, " ")
      .trim())
    .filter((line) => line.length > 0);
  return lines.length > 0 ? digest(lines.join("\n"), 16) : null;
}

type DeviceAction = { key: string; label: string; isWait: boolean };

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const squash = (v: unknown): string => String(v ?? "").replace(/\s+/g, " ").trim();
const lower = (v: unknown): string => squash(v).toLowerCase();
const bucket = (n: unknown): string => typeof n === "number" && Number.isFinite(n) ? String(Math.round(n / 12) * 12) : "?";
const valueHash = (v: unknown): string => digest(squash(v), 8);
const SELECTOR_KINDS = ["text", "desc", "res", "describe"] as const;
const LABEL_MAX = 60;

type Target = { key: string; shown: string };

function targetOf(v: unknown): Target | null {
  const o = record(v);
  for (const kind of SELECTOR_KINDS) {
    if (typeof o[kind] !== "string") continue;
    const nth = typeof o.index === "number" ? `#${o.index}` : "";
    return { key: `${kind}:${lower(o[kind])}${nth}`, shown: `"${squash(o[kind])}"${nth}` };
  }
  if (typeof o.x === "number" && typeof o.y === "number") {
    const point = `${bucket(o.x)},${bucket(o.y)}`;
    return { key: `@${point}`, shown: point };
  }
  if (typeof o.index === "number") return { key: `index:${o.index}`, shown: `[${o.index}]` };
  return null;
}

function labelOf(tool: string, detail: string): string {
  if (!detail) return tool.slice(0, LABEL_MAX);
  const room = LABEL_MAX - tool.length - 2;
  const shown = detail.length > room ? `${detail.slice(0, Math.max(0, room - 1))}…` : detail;
  return `${tool}(${shown})`;
}

function act(tool: string, key: string, shown: string): DeviceAction {
  return { key: key ? `${tool}|${key}` : tool, label: labelOf(tool, shown), isWait: false };
}

function targetAct(tool: string, target: Target | null, extraKey = ""): DeviceAction {
  const key = [target?.key ?? "", extraKey].filter(Boolean).join("|");
  return act(tool, key, target?.shown ?? "");
}

function pathOf(a: Record<string, unknown>): string {
  if (typeof a.direction === "string") return lower(a.direction);
  if (typeof a.startX === "number" || typeof a.endX === "number") {
    return `${bucket(a.startX)},${bucket(a.startY)}>${bucket(a.endX)},${bucket(a.endY)}`;
  }
  return "";
}

export function canonicalDeviceAction(toolName: string, args: unknown): DeviceAction | null {
  const a = record(args);
  switch (toolName) {
    case "phone_wait":
    case "device_wait":
    case "wait":
      return { key: "wait", label: "wait", isWait: true };
    case "phone_tap":
    case "phone_longTap":
    case "device_tap":
    case "device_longTap":
      return targetAct(toolName, targetOf(a.selector));
    case "tap":
    case "tap_element":
    case "long_tap":
      return targetAct(toolName, targetOf(a.selector ?? a));
    case "phone_type":
    case "device_fill":
      return targetAct(toolName, targetOf(a.selector), valueHash(a.text ?? a.value));
    case "type":
    case "type_text":
      return targetAct(toolName, targetOf(a.selector ?? { index: a.index }), valueHash(a.text ?? a.value));
    case "set_value":
      return targetAct(toolName, targetOf(a.selector ?? a), valueHash(a.value));
    case "type_secret":
      return { key: `type_secret|${squash(a.secret_id)}`, label: "type_secret", isWait: false };
    case "phone_scroll":
    case "device_scroll":
    case "scroll": {
      const dir = lower(a.direction);
      const container = a.container === undefined ? "" : lower(typeof a.container === "string" ? a.container : JSON.stringify(a.container));
      return act(toolName, [dir, container].filter(Boolean).join("|"), dir);
    }
    case "phone_swipe":
    case "device_swipe":
    case "swipe": {
      const path = pathOf(a);
      return act(toolName, path, path);
    }
    case "phone_back":
    case "device_back":
    case "back":
      return { key: "back", label: toolName, isWait: false };
    case "phone_home":
    case "device_pressHome":
    case "home":
      return { key: "home", label: toolName, isWait: false };
    case "phone_press":
    case "device_press":
    case "key": {
      const key = squash(a.key ?? a.keyCode);
      const target = targetOf(a.selector);
      return act(toolName, [key.toLowerCase(), target?.key ?? ""].filter(Boolean).join("|"), key);
    }
    case "phone_open":
    case "device_openApp":
    case "open_app":
    case "start_app": {
      const app = squash(a.app ?? a.url);
      return act(toolName, app.toLowerCase(), app);
    }
    case "phone_goto":
    case "device_goto": {
      const route = Array.isArray(a.route) ? a.route.map(squash).join(" > ") : squash(a.route);
      const place = [a.app, a.path, a.url].filter((v) => typeof v === "string").map(squash).join(" ");
      const shown = [place, route].filter(Boolean).join(" ");
      return act(toolName, shown.toLowerCase(), shown);
    }
    default:
      return null;
  }
}

type RepeatRule = "single" | "contiguous" | "revisited" | "wait";
export type RepeatVerdict =
  | { kind: "none" }
  | { kind: "steer" | "stop"; rule: RepeatRule; summary: string; notice: string };

type Step = {
  seq: number; key: string; label: string; before: string | null; after: string | null; isNewScreen: boolean; owner?: string;
};
type Phase = "normal" | "steered" | "stopped";

const NONE: RepeatVerdict = { kind: "none" };

const steerNotice = (summary: string): string =>
  `[No-progress loop detected] You repeated ${summary} and ended on the same unchanged screen without making progress. ` +
  "Try a genuinely different approach or check whether the app supports this action; if you repeat without screen progress " +
  "again, device actions will be stopped so you can finish cleanly.";
const stopNotice = (summary: string): string =>
  `[No-progress stop] You repeated ${summary} again with no screen progress after being warned. Further device actions are ` +
  "now blocked for this turn. Call done() now explaining what you tried and what the app did not do (or request_human() if " +
  "user action is needed).";

export class RepeatCycleDetector {
  private steps: Step[] = [];
  private stepSeq = 0;
  private seenScreens = new Set<string>();
  private consecutiveUnchangedWaits = 0;
  private phase: Phase = "normal";
  private steeredAtSeq = 0;
  private steerCount = 0;

  reset(): void {
    this.steps = [];
    this.stepSeq = 0;
    this.seenScreens.clear();
    this.consecutiveUnchangedWaits = 0;
    this.phase = "normal";
    this.steeredAtSeq = 0;
    this.steerCount = 0;
  }

  noteScreen(fp: string | null): boolean {
    const isNew = this.see(fp);
    this.disarmOn(isNew);
    return isNew;
  }

  observe(o: { toolName: string; args: unknown; before: string | null; after: string | null; owner?: string }): RepeatVerdict {
    if (this.phase === "stopped") return NONE;
    this.see(o.before);
    const isNewScreen = this.see(o.after);
    this.disarmOn(isNewScreen);
    const action = canonicalDeviceAction(o.toolName, o.args);
    if (!action) return NONE;
    if (action.isWait) {
      if (o.after === null || (o.before !== null && o.after === o.before)) {
        this.consecutiveUnchangedWaits++;
        const limit = this.repeatLimit();
        if (this.consecutiveUnchangedWaits >= limit) {
          this.consecutiveUnchangedWaits = 0;
          return this.escalate("wait", `wait ${limit} times`);
        }
      } else {
        this.consecutiveUnchangedWaits = 0;
      }
      return NONE;
    }
    this.consecutiveUnchangedWaits = 0;
    this.steps.push({ seq: ++this.stepSeq, key: action.key, label: action.label, before: o.before, after: o.after, isNewScreen, owner: o.owner });
    if (this.steps.length > MAX_HISTORY) this.steps.shift();
    return this.checkAtTail();
  }

  updateLastAfter(after: string | null, owner?: string): RepeatVerdict {
    const last = this.steps.at(-1);
    if (this.phase === "stopped" || !last || last.after !== null || last.owner !== owner || after === null) return NONE;
    last.isNewScreen = this.see(after);
    this.disarmOn(last.isNewScreen);
    last.after = after;
    return this.checkAtTail();
  }

  private see(fp: string | null): boolean {
    if (fp === null || this.seenScreens.has(fp)) return false;
    this.seenScreens.add(fp);
    if (this.seenScreens.size > MAX_SEEN_SCREENS) {
      const oldest = this.seenScreens.values().next().value;
      if (oldest !== undefined) this.seenScreens.delete(oldest);
    }
    return true;
  }

  private disarmOn(isNew: boolean): void {
    if (isNew && this.phase === "steered" && this.steerCount < MAX_STEERS_PER_TURN) this.phase = "normal";
  }

  private repeatLimit(): number {
    return this.phase === "steered" ? SINGLE_REPEAT_AFTER_STEER : SINGLE_REPEAT_BEFORE_STEER;
  }

  private fresh(step: Step): boolean {
    return step.seq > this.steeredAtSeq;
  }

  private checkAtTail(): RepeatVerdict {
    const steps = this.steps;
    const n = steps.length;
    const tail = steps[n - 1];
    if (!tail || tail.after === null) return NONE;

    const limit = this.repeatLimit();
    if (n >= limit) {
      const run = steps.slice(n - limit);
      const stuck = run.every((s) => s.key === tail.key && s.before !== null && s.before === s.after &&
        s.after === tail.after && this.fresh(s));
      if (stuck) return this.escalate("single", `${tail.label} ${limit} times`);
    }

    for (let len = 2; len <= MAX_CYCLE_LEN && 2 * len <= n; len++) {
      let same = true;
      for (let j = 0; same && j < len; j++) {
        const curr = steps[n - len + j]!;
        const prev = steps[n - 2 * len + j]!;
        same = curr.key === prev.key && curr.after !== null && curr.after === prev.after && !curr.isNewScreen;
      }
      if (same && this.fresh(steps[n - len]!)) {
        return this.escalate("contiguous", steps.slice(n - len).map((s) => s.label).join(" -> "));
      }
    }

    if (n >= 4) {
      const prev = steps[n - 2]!;
      const curr = tail;
      if (prev.after !== null && this.fresh(prev)) {
        for (let i = n - 3; i >= 1; i--) {
          const a = steps[i - 1]!;
          const b = steps[i]!;
          if (a.key !== prev.key || a.after !== prev.after || b.key !== curr.key || b.after !== curr.after) continue;
          if (steps.slice(i + 1).some((s) => s.isNewScreen)) break;
          return this.escalate("revisited", `${prev.label} -> ${curr.label}`);
        }
      }
    }
    return NONE;
  }

  private escalate(rule: RepeatRule, summary: string): RepeatVerdict {
    if (this.phase === "normal" && this.steerCount < MAX_STEERS_PER_TURN) {
      this.phase = "steered";
      this.steerCount++;
      this.steeredAtSeq = this.stepSeq;
      return { kind: "steer", rule, summary, notice: steerNotice(summary) };
    }
    this.phase = "stopped";
    return { kind: "stop", rule, summary, notice: stopNotice(summary) };
  }
}
