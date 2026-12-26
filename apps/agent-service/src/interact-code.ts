import { randomBytes } from "node:crypto";
import type { Socket } from "node:net";
import { RemoteCodemodeSandbox, type CodemodeRemote, type CodemodeRemoteExchange, type CodemodeRemoteRequest, type CodemodeTool } from "@earendil-works/pi-codemode";
import { DEVICE_SCRIPT_TIMEOUT_MS } from "./extensions/device-tools.js";
import { encodeFrame, FRAME_VERSION, FrameReader, parseRunnerFrame, type HostFrame, type RunnerFrame } from "./interact-runner/frames.js";
import { CLIPBOARD_MAX_BYTES, validateOpenIntent } from "@lusor/local/shortcuts";
import { parseAddress, ScrapeAddressError } from "./scrape.js";
import { toolRefusal } from "./task-error.js";

const INTERACT_CODE_MAX_CHARS = 20_000;
const INTERACT_CODE_MAX_CALLS = 1_000;
const INTERACT_CODE_MAX_ARGS_BYTES = 32 * 1024;
const INTERACT_CODE_MAX_RESULT_BYTES = 256 * 1024;
const JSON_ESCAPED_BYTES_PER_BYTE = 6;
const CLIPBOARD_SET_ARGS_BYTES = JSON_ESCAPED_BYTES_PER_BYTE * CLIPBOARD_MAX_BYTES + 1024;
const CLIPBOARD_FRAME_BYTES = (JSON_ESCAPED_BYTES_PER_BYTE + 1) * CLIPBOARD_MAX_BYTES + 4 * 1024;
const INTERACT_CODE_MAX_RUNNER_FRAME_BYTES = CLIPBOARD_FRAME_BYTES;

export const INTERACT_TOOLS = [
  "phone_snapshot", "phone_screenshot", "phone_tap", "phone_longTap", "phone_type", "phone_wait", "phone_swipe", "phone_back",
  "phone_home", "phone_text", "phone_visible", "phone_count", "phone_press", "phone_open",
  "phone_clipboard_get", "phone_clipboard_set", "phone_notifications_list", "phone_files_push", "phone_files_pull",
] as const;
export type InteractTool = (typeof INTERACT_TOOLS)[number];
const INTERACT_TOOL_SET: ReadonlySet<string> = new Set(INTERACT_TOOLS);
const ARGS_BYTES: Partial<Record<InteractTool, number>> = { phone_files_push: 276 * 1024, phone_clipboard_set: CLIPBOARD_SET_ARGS_BYTES };
const RESULT_BYTES: Partial<Record<InteractTool, number>> = { phone_files_pull: 276 * 1024, phone_clipboard_get: CLIPBOARD_FRAME_BYTES };
const isInteractTool = (name: string): name is InteractTool => INTERACT_TOOL_SET.has(name);
const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const WEB_OR_APP = /^(?:app|https?):\/\//i;
const BARE_APP = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

const PHONE_PRELUDE = `const phone = (() => {
  const unsupported = (name) => new Error(name + " is not supported in interact code");
  const guard = (owner, target) => new Proxy(target, { get(t, p) {
    if (typeof p === "symbol" || p in t || p === "then" || p === "toJSON") return t[p];
    throw unsupported(owner + "." + String(p));
  } });
  const timeout = (o) => (o && o.timeout !== undefined ? { timeout: o.timeout } : {});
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
      await tools.phone_swipe({ direction: fromOrOpts });
      return;
    }
    if (fromOrOpts && typeof fromOrOpts === "object" && !Array.isArray(fromOrOpts)) {
      if (fromOrOpts.duration !== undefined) throw unsupported("phone.swipe's duration option");
      if (fromOrOpts.direction !== undefined) {
        await tools.phone_swipe({ direction: fromOrOpts.direction });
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
    screenshot: () => tools.phone_screenshot({}),
    tap: (target, o) => done(tools.phone_tap({ selector: asTarget(target), ...timeout(o) })),
    longTap: (target, o) => done(tools.phone_longTap({ selector: asTarget(target), ...(o && o.duration !== undefined ? { duration: o.duration } : {}), ...timeout(o) })),
    type: (target, text, o) => done(tools.phone_type({ selector: asTarget(target), text: String(text), ...timeout(o) })),
    press: (key, targetOrOpts, o) => {
      if (targetOrOpts === undefined) {
        return done(tools.phone_press({ key: String(key), ...timeout(o) }));
      }
      if (o === undefined && isPressOpts(targetOrOpts)) {
        return done(tools.phone_press({ key: String(key), ...timeout(targetOrOpts) }));
      }
      return done(tools.phone_press({ key: String(key), selector: asTarget(targetOrOpts), ...timeout(o) }));
    },
    back: () => done(tools.phone_back({})),
    home: () => done(tools.phone_home({})),
    scroll: (direction, o) => {
      if (o !== undefined && (!o || typeof o !== "object" || Object.keys(o).length > 0)) {
        if (o && typeof o === "object" && o.behavior !== undefined) throw unsupported("phone.scroll's behavior option");
        throw unsupported("phone.scroll options");
      }
      return done(tools.phone_swipe({ direction }));
    },
    swipe,
    open: (target, o) => {
      if (target && typeof target === "object" && !Array.isArray(target)) {
        return done(tools.phone_open({
          ...(target.url !== undefined ? { url: String(target.url) } : {}),
          ...(target.app !== undefined ? { app: target.app } : {}),
          ...(target.action !== undefined ? { action: target.action } : {}),
          ...(target.extras !== undefined ? { extras: target.extras } : {}),
          ...(target.freshLaunch !== undefined ? { freshLaunch: target.freshLaunch } : {}),
        }));
      }
      return done(tools.phone_open({
        ...(target !== undefined && target !== null ? { url: String(target) } : {}),
        ...(o && o.app !== undefined ? { app: o.app } : {}),
        ...(o && o.action !== undefined ? { action: o.action } : {}),
        ...(o && o.extras !== undefined ? { extras: o.extras } : {}),
        ...(o && o.freshLaunch !== undefined ? { freshLaunch: o.freshLaunch } : {}),
      }));
    },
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
    clipboard: guard("phone.clipboard", {
      get: async () => (await tools.phone_clipboard_get({})).text,
      set: (text) => done(tools.phone_clipboard_set({ text })),
    }),
    notifications: guard("phone.notifications", {
      list: (o) => tools.phone_notifications_list({ ...(o && o.app !== undefined ? { app: o.app } : {}),
        ...(o && o.replyableOnly !== undefined ? { replyableOnly: o.replyableOnly } : {}) }),
    }),
    files: guard("phone.files", {
      push: (path, contentBase64) => tools.phone_files_push({ path, contentBase64 }),
      pull: (path) => tools.phone_files_pull({ path }),
    }),
  });
})();
`.replace(/\n\s*/g, " ");

export function wrapInteractCode(code: string, outPrefix: string): string {
  return `return (async (rawTools, rawConsole) => {
  "use strict";
  const outPrefix = ${JSON.stringify(outPrefix)};
  const toolErrors = new WeakMap();
  const track = (err) => {
    if (err instanceof Error && typeof err.message === "string") toolErrors.set(err, err.message);
    throw err;
  };
  const wrapped = Object.create(null);
  for (const key of Object.keys(rawTools)) {
    const fn = rawTools[key];
    wrapped[key] = (...args) => fn(...args).catch(track);
  }
  Object.freeze(wrapped);
  const tools = new Proxy(wrapped, {
    get(target, prop, receiver) {
      if (typeof prop === "symbol" || prop in target || prop === "then" || prop === "toJSON") {
        return Reflect.get(target, prop, receiver);
      }
      return rawTools[prop];
    },
  });
  const safeGlobalThis = Object.create(globalThis);
  Object.defineProperties(safeGlobalThis, {
    tools: { value: tools, enumerable: true },
    globalThis: { value: safeGlobalThis, enumerable: true },
  });
  Object.freeze(safeGlobalThis);
  ${PHONE_PRELUDE}
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = new AsyncFunction("phone", "tools", "console", "globalThis", ${JSON.stringify(code)});
  try {
    return await run(phone, tools, rawConsole, safeGlobalThis);
  } catch (err) {
    if (typeof err === "object" && err !== null) {
      const orig = toolErrors.get(err);
      if (orig !== undefined) {
        const desc = Object.getOwnPropertyDescriptor(err, "message");
        if (desc && "value" in desc && desc.value === orig) {
          throw new Error(outPrefix + orig);
        }
      }
    }
    throw err;
  }
})(tools, console);`;
}

export type InteractCodeFailureKind =
  | "runner_unavailable"
  | "runner_exited"
  | "frame_too_large" | "malformed_frame" | "concurrent_call" | "too_many_calls" | "call_too_large" | "tool_not_allowed"
  | "result_too_large"
  | "timeout" | "stopped" | "script" | "refused" | "sandbox";
export type InteractCodeResult =
  | { ok: true; value: unknown }
  | { ok: false; kind: InteractCodeFailureKind; message: string; fromTool?: true };
export type RunnerTimeMs = number | null;
export type RunnerReceipt = { runtime_ms: RunnerTimeMs };
export type InteractCodeRun = InteractCodeResult & { runtimeMs: RunnerTimeMs };
type Failure = Extract<InteractCodeResult, { ok: false }>;

const failure = (kind: InteractCodeFailureKind, message: string, fromTool?: true): Failure =>
  fromTool ? { ok: false, kind, message, fromTool } : { ok: false, kind, message };

export function interactCodeProblem(req: { interact_code?: unknown; interact_direct?: unknown; scrape?: unknown; deviceless?: boolean }): string | null {
  const code = req.interact_code;
  if (code === undefined) return null;
  if (typeof code !== "string" || code.trim() === "") return "interact_code must be a non-empty string";
  if (code.length > INTERACT_CODE_MAX_CHARS) return `interact_code is longer than ${INTERACT_CODE_MAX_CHARS} characters`;
  if (req.scrape !== undefined) return "interact_code and scrape cannot be in one request";
  if (req.interact_direct !== undefined) return "interact_code and interact_direct cannot be in one request";
  if (req.deviceless === true) return "interact_code needs a phone";
  return null;
}

export function interactUrlProblem(req: { interact_url?: unknown; scrape?: unknown; deviceless?: boolean }): string | null {
  const url = req.interact_url;
  if (url === undefined) return null;
  if (typeof url !== "string" || url.trim() === "") return "interact_url must be a non-empty string";
  if (req.scrape !== undefined) return "interact_url and scrape cannot be in one request";
  if (req.deviceless === true) return "interact_url needs a phone";
  return null;
}

type LinkState =
  | { phase: "idle" }
  | { phase: "running"; socket: Socket; heard: boolean; calls: number; onCall: number | null }
  | { phase: "ended"; failure: Failure | null };

class RunnerLink implements CodemodeRemote {
  private state: LinkState = { phase: "idle" };
  private settle: (failure: Failure | null) => void = () => undefined;
  connected = false;
  constructor(private readonly open: () => Socket) {}

  get failure(): Failure | null {
    return this.state.phase === "ended" ? this.state.failure : null;
  }

  close(): void {
    this.end(null);
  }

  execute(request: CodemodeRemoteRequest, exchange: CodemodeRemoteExchange): Promise<void> {
    if (this.state.phase !== "idle") return Promise.reject(new Error("a runner link serves one execution"));
    return new Promise<void>((resolve, reject) => {
      const socket = this.open();
      const state: LinkState = { phase: "running", socket, heard: false, calls: 0, onCall: null };
      this.state = state;
      this.settle = (f) => (f ? reject(new Error(f.message)) : resolve());
      const reader = new FrameReader(INTERACT_CODE_MAX_RUNNER_FRAME_BYTES);
      socket.on("connect", () => {
        this.connected = true;
        this.send({ type: "start", v: FRAME_VERSION, request });
      });
      socket.on("data", (chunk: Buffer) => {
        const read = reader.push(chunk);
        if ("error" in read) return this.end(failure(read.error, `the runner sent a ${read.error.replace(/_/g, " ")}; the script was stopped`));
        for (const raw of read.frames) {
          if (this.state !== state) return;
          this.receive(state, parseRunnerFrame(raw), exchange);
        }
      });
      const lost = () => this.end(state.heard
        ? failure("runner_exited", "the script's runner stopped before the script finished")
        : failure("runner_unavailable", "no script runner is available right now; nothing was sent to the phone"));
      socket.on("error", lost);
      socket.on("close", lost);
    });
  }

  private receive(state: Extract<LinkState, { phase: "running" }>, frame: RunnerFrame | null, exchange: CodemodeRemoteExchange): void {
    if (!frame) return this.end(failure("malformed_frame", "the runner sent a malformed frame; the script was stopped"));
    state.heard = true;
    if (frame.type !== "call") {
      void exchange([frame]);
      return this.end(null);
    }
    if (state.onCall !== null) {
      return this.end(failure("concurrent_call", "the runner sent a device call while another was unanswered; the script was stopped"));
    }
    const { name } = frame;
    if (frame.target !== "tool" || !isInteractTool(name)) {
      return this.end(failure("tool_not_allowed", "the script called a tool interact code cannot use; the script was stopped"));
    }
    const maxArgs = ARGS_BYTES[name] ?? INTERACT_CODE_MAX_ARGS_BYTES;
    if (frame.args !== undefined && Buffer.byteLength(frame.args) > maxArgs) {
      return this.end(failure("call_too_large", `a ${frame.name} call's arguments were larger than ${maxArgs} bytes; the script was stopped`));
    }
    if (state.calls >= INTERACT_CODE_MAX_CALLS) {
      return this.end(failure("too_many_calls", `the script made more than ${INTERACT_CODE_MAX_CALLS} device calls and was stopped`));
    }
    state.calls += 1;
    state.onCall = frame.id;
    exchange([frame]).then((reply) => {
      if (this.state !== state) return;
      state.onCall = null;
      if (reply?.type !== "result") {
        this.send({ type: "stop" });
        return this.end(null);
      }
      const bytes = encodeFrame(reply);
      const maxResult = RESULT_BYTES[name] ?? INTERACT_CODE_MAX_RESULT_BYTES;
      if (bytes.length - 4 > maxResult) {
        return this.end(failure("result_too_large", `a ${frame.name} call's result was larger than ${maxResult} bytes; the script was stopped`));
      }
      state.socket.write(bytes);
    }, () => this.end(failure("sandbox", "the script host failed")));
  }

  private send(frame: HostFrame): void {
    if (this.state.phase === "running") this.state.socket.write(encodeFrame(frame));
  }

  private end(failure: Failure | null): void {
    if (this.state.phase === "ended") return;
    const socket = this.state.phase === "running" ? this.state.socket : null;
    this.state = { phase: "ended", failure };
    socket?.destroy();
    this.settle(failure);
  }
}

export type InteractCodeRunnerOpener = () => Socket;

let registeredRunner: InteractCodeRunnerOpener | null = null;

export function registerInteractCodeRunner(open: InteractCodeRunnerOpener | null): void {
  registeredRunner = open;
}

export function interactCodeRunner(): InteractCodeRunnerOpener | null {
  return registeredRunner;
}

export async function runInteractCode(
  code: string,
  call: (name: InteractTool, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
  options: { signal?: AbortSignal; open?: InteractCodeRunnerOpener } = {},
): Promise<InteractCodeRun> {
  const open = options.open ?? registeredRunner;
  if (!open) {
    return { ok: false, kind: "runner_unavailable", message: "no script runner is configured; register one with registerInteractCodeRunner or pass options.open", runtimeMs: null };
  }
  const startedAt = performance.now();
  const link = new RunnerLink(open);
  const settled = (result: InteractCodeResult): InteractCodeRun => ({
    ...result,
    runtimeMs: link.connected && !(!result.ok && result.kind === "runner_unavailable")
      ? Math.max(1, Math.ceil(performance.now() - startedAt))
      : null,
  });
  const outPrefix = `\0lusor_settled_${randomBytes(16).toString("hex")}:`;
  const refusals = new Set<string>();
  const run = (name: InteractTool, record: Record<string, unknown>, signal: AbortSignal) => {
    if (name === "phone_snapshot") {
      return call(name, {
        ...(record.options !== undefined ? { options: record.options } : {}),
        ...(record.full !== undefined ? { full: record.full } : {}),
      }, signal);
    }
    if (name !== "phone_open") return call(name, record, signal);
    if (record.freshLaunch !== undefined && typeof record.freshLaunch !== "boolean") throw new Error("phone.open: freshLaunch must be true or false");
    const url = record.url !== undefined ? String(record.url) : undefined;
    const trimmedUrl = url?.trim();
    if (record.action === undefined && record.extras === undefined) {
      if (trimmedUrl === undefined && typeof record.app === "string" && record.app.trim() !== "") {
        return call(name, { ...parseAddress(`app://${encodeURIComponent(record.app.trim())}`), ...(record.freshLaunch === true ? { freshLaunch: true } : {}) }, signal);
      }
      if (trimmedUrl !== undefined && !trimmedUrl.includes(":") && BARE_APP.test(trimmedUrl)) {
        return call(name, { ...parseAddress(`app://${encodeURIComponent(trimmedUrl)}`, record.app), ...(record.freshLaunch === true ? { freshLaunch: true } : {}) }, signal);
      }
      if (trimmedUrl !== undefined && WEB_OR_APP.test(trimmedUrl)) {
        return call(name, { ...parseAddress(trimmedUrl, record.app), ...(record.freshLaunch === true ? { freshLaunch: true } : {}) }, signal);
      }
    }
    if (record.freshLaunch === true) throw new ScrapeAddressError("phone.open: freshLaunch opens an app://, app name/id, or web address from scratch; a custom scheme or an intent takes none");
    const checked = validateOpenIntent({ ...(url !== undefined ? { url } : {}), ...(record.app !== undefined ? { app: record.app } : {}),
      ...(record.action !== undefined ? { action: record.action } : {}), ...(record.extras !== undefined ? { extras: record.extras } : {}) });
    if (!checked.ok) throw new ScrapeAddressError(`phone.open: ${checked.error}`);
    return call(name, { intent: checked.value }, signal);
  };
  const tools: CodemodeTool[] = INTERACT_TOOLS.map((name) => ({
    name,
    execute: async (args: unknown, { signal }: { signal: AbortSignal }) => {
      const record = isRecord(args) ? args : {};
      try {
        return await run(name, record, signal);
      } catch (error) {
        const refusal = toolRefusal(error);
        if (refusal !== undefined) {
          refusals.add(refusal);
          throw new Error(refusal);
        }
        throw error;
      }
    },
  }));
  const sandbox = new RemoteCodemodeSandbox({
    tools, timeoutMs: DEVICE_SCRIPT_TIMEOUT_MS, remote: () => link,
  });
  try {
    const result = await sandbox.execute(wrapInteractCode(code, outPrefix), { signal: options.signal });
    const linkFailure = link.failure;
    if (linkFailure) return settled(linkFailure);
    if (result.ok) return settled({ ok: true, value: result.value === undefined ? null : result.value });
    const { kind, message } = result.error;
    if (kind === "timeout") return settled(failure("timeout", `the script ran past its time or compute limit and was stopped (${message})`));
    if (kind === "aborted") return settled(failure("stopped", "the script was stopped"));
    if (kind === "script" && message.startsWith(outPrefix)) {
      const orig = message.slice(outPrefix.length);
      return settled(failure(refusals.has(orig) ? "refused" : "script", orig, true));
    }
    return settled(failure(kind, message));
  } finally {
    link.close();
    await sandbox.close();
  }
}
