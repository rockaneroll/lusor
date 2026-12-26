import { afterEach, describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import type { Api, AssistantMessage, Context, Model, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { StructuredNode } from "@lusor/format";
import type { CaptureOutcome, DeviceDriver, FrameOutcome, VerbOutcome } from "@lusor/local/device-driver";
import { PUBLIC_JUDGE_DEFAULTS, registerJudgeConfig } from "@lusor/local/judge-config";
import { sendCheckTaskFits } from "@lusor/local/judge-steering";
import { createMobileUseExtension } from "../src/extensions/mobile-use/session.js";
import type { SendCheckModel } from "../src/extensions/mobile-use/contracts.js";
import { parseLocalSendCheckVerdict } from "../src/extensions/mobile-use/send.js";
import { SEND_REFUSAL_ENTRY } from "../src/extensions/mobile-use/journal.js";
import { withDeviceScriptPrelude } from "../src/extensions/device-tools.js";

function makeSolidPng(width: number, height: number): Uint8Array {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) crc = crcTable[(crc ^ out[i]!) & 0xff]! ^ (crc >>> 8);
    view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
    return out;
  };
  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width);
  ihdrView.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const stride = 1 + width * 3;
  const raw = new Uint8Array(stride * height);
  const idat = deflateSync(raw);
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c1 = chunk("IHDR", ihdr);
  const c2 = chunk("IDAT", idat);
  const c3 = chunk("IEND", new Uint8Array(0));
  const png = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) { png.set(part, off); off += part.length; }
  return png;
}

const VALID_PNG = makeSolidPng(320, 480);

const ENV_KEYS = [
  "LUSOR_JUDGE_API_KEY",
  "LUSOR_JUDGE_BASE_URL",
  "LUSOR_JUDGE_MODEL",
  "LUSOR_JUDGE_API",
  "LUSOR_JUDGE_SEND_CHECK",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

afterEach(() => {
  registerJudgeConfig(PUBLIC_JUDGE_DEFAULTS);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

function clearJudgeEnv(): void {
  for (const k of ENV_KEYS) delete process.env[k];
}

function makeModel(overrides: Partial<Model<Api>> = {}): Model<Api> {
  return {
    id: "test-local-model",
    name: "Test Local Model",
    api: "openai-responses",
    provider: "openai",
    baseUrl: "https://example.invalid",
    reasoning: false,
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 4_096,
    ...overrides,
  };
}

function assistantText(text: string, stopReason: AssistantMessage["stopReason"] = "stop"): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "openai-responses",
    provider: "openai",
    model: "test-local-model",
    usage: {
      input: 120,
      output: 8,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 128,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  };
}

function androidNode(
  id: string,
  cls: string,
  bounds: [number, number, number, number],
  opts: { text?: string | null; desc?: string | null; clickable?: boolean; editable?: boolean; focused?: boolean } = {},
): StructuredNode {
  return {
    stable_id: id,
    class_name: cls,
    resource_id: `com.example.msg:id/${id}`,
    text: opts.text ?? null,
    content_desc: opts.desc ?? null,
    depth: 1,
    visibility_pct: 100,
    bounds: { left: bounds[0], top: bounds[1], right: bounds[2], bottom: bounds[3] },
    flags: {
      clickable: Boolean(opts.clickable),
      focusable: Boolean(opts.editable || opts.clickable),
      checkable: false,
      scrollable: false,
      long_clickable: false,
      enabled: true,
      focused: Boolean(opts.focused),
    },
  };
}

interface HarnessResult {
  tools: Map<string, ToolDefinition>;
  dispatches: Array<{ verb: string; params: Record<string, unknown> }>;
  modelCalls: Array<{ context: Context; options?: ModelsSimpleStreamOptions }>;
  journalEntries: Array<Record<string, unknown>>;
  setNodes: (next: StructuredNode[]) => void;
  fireBeforeAgentStart: (event: Record<string, unknown>) => Promise<void>;
  callTool: (name: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

async function createExtensionHarness(opts: {
  platform?: "android" | "ios";
  task?: string;
  readMode?: "tree" | "hybrid";
  nodes?: StructuredNode[];
  iosTree?: string;
  frame?: Uint8Array;
  sendCheckModel?: SendCheckModel;
  env?: Record<string, string | undefined>;
  initialJournalEntries?: Array<Record<string, unknown>>;
  uiInput?: () => Promise<string | undefined>;
} = {}): Promise<HarnessResult> {
  const platform = opts.platform ?? "android";
  const dispatches: Array<{ verb: string; params: Record<string, unknown> }> = [];
  const modelCalls: Array<{ context: Context; options?: ModelsSimpleStreamOptions }> = [];
  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
  const journalEntries: Array<Record<string, unknown>> = [...(opts.initialJournalEntries ?? [])];

  let currentNodes = opts.nodes ?? [
    androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "Alice" }),
    androidNode("compose_input", "android.widget.EditText", [40, 1800, 820, 1920], { text: "Hello", clickable: true, editable: true, focused: true }),
    androidNode("action_btn", "android.widget.Button", [860, 1800, 1040, 1920], { text: "OK", clickable: true }),
  ];

  const iosTree = opts.iosTree ?? [
    `Application, {{0, 0}, {390, 844}}, label: 'Messages'`,
    `[0] StaticText, {{120, 60}, {150, 24}}, label: 'Alice'`,
    `[1] TextField, {{20, 740}, {280, 40}}, label: 'Message', Keyboard Focused`,
    `[2] Button, {{310, 740}, {60, 40}}, label: 'OK'`,
  ].join("\n");

  const rawDriver: DeviceDriver = {
    async dispatch(payload): Promise<VerbOutcome> {
      if (payload.verb === "get_ui_state") {
        return {
          answered: true,
          reply: {
            ok: true,
            capture: { a11y_tree: iosTree, screen_width: 390, screen_height: 844 },
          },
        };
      }
      if (payload.verb === "device_clock") {
        return { answered: false, status: 501, error: "unsupported", unsupported: true };
      }
      dispatches.push({ verb: payload.verb, params: { ...payload.params } });
      return { answered: true, reply: { ok: true } };
    },
    async capture(): Promise<CaptureOutcome> {
      return {
        answered: true,
        reply: {
          package_name: "com.example.msg",
          screen_width: 1080,
          screen_height: 2400,
          nodes: currentNodes,
        },
      };
    },
    async streamFrame(): Promise<FrameOutcome> {
      if (opts.frame) {
        return { answered: true, reply: { data: opts.frame, mimeType: "image/png", takenAtMs: Date.now() + 5 } };
      }
      return { answered: false, status: 404, body: "no frame" };
    },
    async takeScreenshot() {
      return { answered: false, status: 404, body: "no screenshot" };
    },
    async latestScreenshot() {
      return { answered: false, status: 404, body: "no screenshot" };
    },
    async readScreen() {
      return { answered: false, status: 501, body: "unsupported" };
    },
    async shell() {
      return { answered: true, reply: { status: "sent" } };
    },
    async channelShell() {
      return { answered: true, reply: { success: true, output: "" } };
    },
    async foregroundApp() {
      const id = platform === "ios" ? "com.apple.MobileSMS" : "com.example.msg";
      return { bundleId: id, name: id };
    },
    async deviceDetails() {
      return { status: "connected", locked: false, screen_lock_state: "unlocked", device_info: { screen_lock_events: true } };
    },
    async vaultCapability() {
      return null;
    },
    async clipboard() {
      return { answered: false, status: 501, body: "unsupported" };
    },
    async startRecording() {
      return { ok: true, status: 200, reply: null };
    },
    async stopRecording() {
      return { ok: true, status: 200, reply: null };
    },
    async holdSavedFrames() {
      return { ok: true, status: 200, reply: null };
    },
    async pushFile() {
      return { answered: false, status: 501, error: "unsupported" };
    },
    async pullFile() {
      return { answered: false, status: 501, error: "unsupported" };
    },
  };

  const wrappedModel: SendCheckModel | undefined = opts.sendCheckModel
    ? {
        model: opts.sendCheckModel.model,
        completeSimple: async (m, ctx, o) => {
          modelCalls.push({ context: ctx, options: o });
          return opts.sendCheckModel!.completeSimple(m, ctx, o);
        },
      }
    : undefined;

  const pi = {
    registerTool(def: ToolDefinition) {
      tools.set(def.name, def);
    },
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    appendEntry(customType: string, data?: unknown) {
      journalEntries.push({ type: "custom", customType, data });
    },
    getActiveTools: () => [...tools.keys()],
    setActiveTools() {},
  } as unknown as ExtensionAPI;

  const factory = createMobileUseExtension(
    {
      MOBILE_USE_PLATFORM: platform,
      MOBILE_USE_DEVICE_ID: "local-test-device",
      MOBILE_USE_SESSION_ID: "test-session-hybrid",
      MOBILE_USE_TASK: opts.task ?? 'Send "Hello" to Alice',
      MOBILE_USE_READ_MODE: opts.readMode ?? "tree",
      MOBILE_USE_ADB_POST_DELAY_MS: "0",
      ...opts.env,
    },
    {
      deviceDriver: rawDriver,
      sendCheckModel: wrappedModel,
    },
  );
  await factory(pi);

  let callSeq = 0;
  const sessionManager = {
    getEntries: () => journalEntries,
    getBranch: () => journalEntries,
    getHeader: () => ({}),
    getSessionFile: () => undefined,
  };
  const ctx = {
    model: wrappedModel?.model,
    hasUI: Boolean(opts.uiInput),
    ui: opts.uiInput ? { input: opts.uiInput } : undefined,
    sessionManager,
    abort() {},
  } as unknown as ExtensionToolContext;
  const fireBeforeAgentStart = async (event: Record<string, unknown>): Promise<void> => {
    const list = handlers.get("before_agent_start") ?? [];
    for (const handler of list) {
      await handler({ type: "before_agent_start", systemPrompt: "", ...event }, ctx);
    }
  };
  const callTool = async (name: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const def = tools.get(name);
    if (!def) throw new Error(`tool ${name} not registered`);
    const withProgress = "progress" in params ? params : { ...params, progress: { cursor: { next: `run ${name}` } } };
    const prepared = def.prepareArguments ? def.prepareArguments(withProgress) : withProgress;
    const res = await def.execute(`call_${++callSeq}`, prepared as never, undefined, undefined, ctx);
    return res as unknown as Record<string, unknown>;
  };

  return {
    tools,
    dispatches,
    modelCalls,
    journalEntries,
    setNodes: (next: StructuredNode[]) => { currentNodes = next; },
    fireBeforeAgentStart,
    callTool,
  };
}

describe("parseLocalSendCheckVerdict", () => {
  test("accepts strict JSON and fenced JSON verdicts and rejects malformed outputs", () => {
    expect(parseLocalSendCheckVerdict(assistantText('{"verdict":"yes"}'))).toBe("yes");
    expect(parseLocalSendCheckVerdict(assistantText('{"verdict":"no"}'))).toBe("no");
    expect(parseLocalSendCheckVerdict(assistantText('{"verdict":"unsure"}'))).toBe("unsure");
    expect(parseLocalSendCheckVerdict(assistantText('```json\n{"verdict":"YES"}\n```'))).toBe("yes");

    expect(parseLocalSendCheckVerdict(assistantText('Sure: {"verdict":"yes"}'))).toBe("error");
    expect(parseLocalSendCheckVerdict(assistantText('{"verdict":"maybe"}'))).toBe("error");
    expect(parseLocalSendCheckVerdict(assistantText("{}"))).toBe("error");
    expect(parseLocalSendCheckVerdict(assistantText("yes"))).toBe("error");
    expect(parseLocalSendCheckVerdict(assistantText('{"verdict":"yes"}', "length"))).toBe("error");
    expect(parseLocalSendCheckVerdict(assistantText('{"verdict":"yes"}', "error"))).toBe("error");
  });
});

describe("irreversible flag schema, propagation, stripping, and codemode prelude", () => {
  test("phone_tap and phone_press expose optional irreversible boolean", async () => {
    clearJudgeEnv();
    const h = await createExtensionHarness();
    const tapProps = (h.tools.get("phone_tap")?.parameters as { properties?: Record<string, { type?: string }> }).properties;
    const pressProps = (h.tools.get("phone_press")?.parameters as { properties?: Record<string, { type?: string }> }).properties;
    expect(tapProps?.irreversible?.type).toBe("boolean");
    expect(pressProps?.irreversible?.type).toBe("boolean");
  });

  test("irreversible: true triggers check on plain tap and press and is stripped before driver dispatch", async () => {
    clearJudgeEnv();
    const h = await createExtensionHarness({
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"yes"}'),
      },
    });

    await h.callTool("phone_snapshot", {});

    // Normal tap on plain "OK" button stays at 0 model calls.
    await h.callTool("phone_tap", { selector: { ref: "e2" }, progress: { cursor: { next: "tap" } } });
    expect(h.modelCalls).toHaveLength(0);
    expect(h.dispatches).toHaveLength(1);
    expect("irreversible" in h.dispatches[0]!.params).toBe(false);

    // Re-read snapshot and tap with irreversible: true -> triggers check, approves, strips wire param.
    await h.callTool("phone_snapshot", {});
    await h.callTool("phone_tap", { selector: { ref: "e2" }, irreversible: true, progress: { cursor: { next: "confirm" } } });
    expect(h.modelCalls).toHaveLength(1);
    expect(h.dispatches).toHaveLength(2);
    expect("irreversible" in h.dispatches[1]!.params).toBe(false);

    // Non-Enter key press with irreversible: true -> triggers check, approves, strips wire param.
    await h.callTool("phone_press", { key: "Tab", irreversible: true, progress: { cursor: { next: "submit" } } });
    expect(h.modelCalls).toHaveLength(2);
    expect(h.dispatches).toHaveLength(3);
    expect(h.dispatches[2]!.verb).toBe("key");
    expect("irreversible" in h.dispatches[2]!.params).toBe(false);

    // Focus tap for phone_press with selector must NOT trigger send check; only the key press does.
    await h.callTool("phone_snapshot", {});
    await h.callTool("phone_press", {
      key: "Tab",
      selector: { ref: "e1" },
      irreversible: true,
      progress: { cursor: { next: "focus and press" } },
    });
    expect(h.modelCalls).toHaveLength(3);
    expect(h.dispatches).toHaveLength(5);
    expect(h.dispatches[3]!.verb).toBe("tap");
    expect(h.dispatches[4]!.verb).toBe("key");
    expect("irreversible" in h.dispatches[3]!.params).toBe(false);
    expect("irreversible" in h.dispatches[4]!.params).toBe(false);
  });

  test("iOS press(Enter, irreversible: true) preserves irreversible for send gate and strips it from type wire params", async () => {
    clearJudgeEnv();
    const h = await createExtensionHarness({
      platform: "ios",
      iosTree: [
        `Application, {{0, 0}, {390, 844}}, label: 'Notes'`,
        `[0] StaticText, {{120, 60}, {150, 24}}, label: 'Bob'`,
        `[1] TextField, {{20, 740}, {280, 40}}, label: 'Search', Keyboard Focused`,
      ].join("\n"),
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_press", {
        key: "Enter",
        irreversible: true,
        progress: { cursor: { next: "enter" } },
      }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(1);
    expect(h.dispatches).toHaveLength(0);
  });

  test("phone prelude forwards irreversible option on tap and press", async () => {
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    const tools = {
      phone_tap: async (args: Record<string, unknown>) => {
        calls.push({ tool: "phone_tap", args });
        return { ok: true };
      },
      phone_press: async (args: Record<string, unknown>) => {
        calls.push({ tool: "phone_press", args });
        return { ok: true };
      },
    };
    const wrapped = withDeviceScriptPrelude(
      `
        await phone.tap("e0", { irreversible: true });
        await phone.press("Enter", { irreversible: true });
        await phone.press("Search", "e1", { timeout: 1500, irreversible: true });
      `,
      30_000,
    );
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
      ...args: string[]
    ) => (...values: unknown[]) => Promise<unknown>;
    await new AsyncFunction("tools", wrapped)(tools);
    expect(calls).toEqual([
      { tool: "phone_tap", args: { selector: { ref: "e0" }, irreversible: true } },
      { tool: "phone_press", args: { key: "Enter", irreversible: true } },
      { tool: "phone_press", args: { key: "Search", selector: { ref: "e1" }, timeout: 1500, irreversible: true } },
    ]);
  });
});

describe("Local BYOK send_check fallback and precedence", () => {
  test("refuses wrong recipient, ambiguous recipient, malformed JSON, and model errors (fail-closed)", async () => {
    clearJudgeEnv();
    const koreanSendNodes = [
      androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "Bob" }),
      androidNode("msg", "android.widget.EditText", [40, 1800, 820, 1920], { text: "Hello", clickable: true, editable: true }),
      androidNode("send", "android.widget.Button", [860, 1800, 1040, 1920], { text: "보내기", clickable: true }),
    ];

    for (const reply of [
      () => Promise.resolve(assistantText('{"verdict":"no"}')),
      () => Promise.resolve(assistantText('{"verdict":"unsure"}')),
      () => Promise.resolve(assistantText("not json at all")),
      () => Promise.reject(new Error("network failure")),
    ]) {
      const h = await createExtensionHarness({
        task: 'Send "Hello" to Alice',
        nodes: koreanSendNodes,
        sendCheckModel: { model: makeModel(), completeSimple: reply },
      });
      await h.callTool("phone_snapshot", {});
      await expect(
        h.callTool("phone_tap", { selector: { ref: "e2" }, progress: { cursor: { next: "send" } } }),
      ).rejects.toThrow("Not sent:");
      expect(h.modelCalls).toHaveLength(1);
      expect(h.dispatches).toHaveLength(0);
    }
  });

  test("fails closed when neither classifier nor session sendCheckModel is available", async () => {
    clearJudgeEnv();
    const h = await createExtensionHarness({
      nodes: [
        androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "Alice" }),
        androidNode("send", "android.widget.Button", [860, 1800, 1040, 1920], { text: "Send", clickable: true }),
      ],
      sendCheckModel: undefined,
    });
    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { ref: "e1" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.dispatches).toHaveLength(0);
  });

  test("respects LUSOR_JUDGE_* precedence and hosted judgeSettings().transport precedence", async () => {
    clearJudgeEnv();
    let hostedClassifyCalls = 0;
    registerJudgeConfig({
      ...PUBLIC_JUDGE_DEFAULTS,
      name: "hosted-test",
      transport: {
        api: "hosted-test-api",
        classify: async () => {
          hostedClassifyCalls++;
          return {
            answers: {
              destination_is_intended: {
                type: "choice",
                choice: "yes",
                probabilities: { yes: 0.99, no: 0.005, unsure: 0.005 },
              },
            },
            stopReason: "stop",
          } as never;
        },
        image: async () => ({}),
        requestId: () => "req-1",
      },
    });
    const sendNodes = [
      androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "Alice" }),
      androidNode("send", "android.widget.Button", [860, 1800, 1040, 1920], { text: "Send", clickable: true }),
    ];

    // Hosted transport registered without LUSOR_JUDGE_* env vars: fails closed, never falls back to session model.
    const hostedOnly = await createExtensionHarness({
      nodes: sendNodes,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"yes"}'),
      },
    });
    await hostedOnly.callTool("phone_snapshot", {});
    await expect(
      hostedOnly.callTool("phone_tap", { selector: { ref: "e1" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(hostedOnly.modelCalls).toHaveLength(0);
    expect(hostedOnly.dispatches).toHaveLength(0);

    // Hosted transport + LUSOR_JUDGE_* configured: runs classifier, never calls session model.
    process.env.LUSOR_JUDGE_API_KEY = "test-key";
    process.env.LUSOR_JUDGE_BASE_URL = "https://judge.invalid";
    process.env.LUSOR_JUDGE_MODEL = "judge-model";
    process.env.LUSOR_JUDGE_API = "hosted-test-api";

    const h = await createExtensionHarness({
      nodes: sendNodes,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });
    await h.callTool("phone_snapshot", {});
    await h.callTool("phone_tap", { selector: { ref: "e1" }, progress: { cursor: { next: "send" } } });
    expect(hostedClassifyCalls).toBe(1);
    expect(h.modelCalls).toHaveLength(0);
    expect(h.dispatches).toHaveLength(1);

    // LUSOR_JUDGE_* configured in local mode (no hosted transport): classifier takes precedence over session model.
    registerJudgeConfig(PUBLIC_JUDGE_DEFAULTS);
    process.env.LUSOR_JUDGE_API = "nonexistent-local-classifier";
    const envOnly = await createExtensionHarness({
      nodes: sendNodes,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"yes"}'),
      },
    });
    await envOnly.callTool("phone_snapshot", {});
    await expect(
      envOnly.callTool("phone_tap", { selector: { ref: "e1" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(envOnly.modelCalls).toHaveLength(0);
    expect(envOnly.dispatches).toHaveLength(0);
  });

  test("passes screenshot only when model supports image input and mode is not tree, and adjusts temperature for reasoning models", async () => {
    clearJudgeEnv();
    const nodes = [
      androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "Alice" }),
      androidNode("send", "android.widget.Button", [860, 1800, 1040, 1920], { text: "Send", clickable: true }),
    ];

    const multimodal = await createExtensionHarness({
      readMode: "hybrid",
      frame: VALID_PNG,
      nodes,
      sendCheckModel: {
        model: makeModel({ input: ["text", "image"], reasoning: true }),
        completeSimple: async () => assistantText('{"verdict":"yes"}'),
      },
    });
    await multimodal.callTool("phone_snapshot", {});
    await multimodal.callTool("phone_tap", { selector: { ref: "e1" }, progress: { cursor: { next: "send" } } });
    expect(multimodal.modelCalls).toHaveLength(1);
    const mmContent = multimodal.modelCalls[0]!.context.messages[0]!.content;
    expect(Array.isArray(mmContent)).toBe(true);
    expect((mmContent as Array<{ type: string }>).some((b) => b.type === "image")).toBe(true);
    expect(multimodal.modelCalls[0]!.options?.temperature).toBeUndefined();

    const textOnly = await createExtensionHarness({
      readMode: "hybrid",
      frame: VALID_PNG,
      nodes,
      sendCheckModel: {
        model: makeModel({ input: ["text"], reasoning: false }),
        completeSimple: async () => assistantText('{"verdict":"yes"}'),
      },
    });
    await textOnly.callTool("phone_snapshot", {});
    await textOnly.callTool("phone_tap", { selector: { ref: "e1" }, progress: { cursor: { next: "send" } } });
    expect(textOnly.modelCalls).toHaveLength(1);
    expect(typeof textOnly.modelCalls[0]!.context.messages[0]!.content).toBe("string");
    expect(textOnly.modelCalls[0]!.options?.temperature).toBe(0);

    const treeMode = await createExtensionHarness({
      readMode: "tree",
      frame: VALID_PNG,
      nodes,
      sendCheckModel: {
        model: makeModel({ input: ["text", "image"] }),
        completeSimple: async () => assistantText('{"verdict":"yes"}'),
      },
    });
    await treeMode.callTool("phone_snapshot", {});
    await treeMode.callTool("phone_tap", { selector: { ref: "e1" }, progress: { cursor: { next: "send" } } });
    expect(treeMode.modelCalls).toHaveLength(1);
    expect(typeof treeMode.modelCalls[0]!.context.messages[0]!.content).toBe("string");
  });

  test("mechanical runs (direct/code) skip send_check and make zero model calls", async () => {
    clearJudgeEnv();
    const h = await createExtensionHarness({
      env: { MOBILE_USE_INTERACT_DIRECT: "1" },
      nodes: [
        androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "Bob" }),
        androidNode("send", "android.widget.Button", [860, 1800, 1040, 1920], { text: "Send", clickable: true }),
      ],
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });
    await h.callTool("phone_snapshot", {});
    await h.callTool("phone_tap", { selector: { ref: "e1" }, irreversible: true, progress: { cursor: { next: "send" } } });
    expect(h.modelCalls).toHaveLength(0);
    expect(h.dispatches).toHaveLength(1);
    expect("irreversible" in h.dispatches[0]!.params).toBe(false);
  });
});

describe("User-confirmed single-use screen-scoped send override", () => {
  const thread5550101 = [
    androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "555-0101" }),
    androidNode("msg_1", "android.widget.TextView", [40, 420, 780, 500], { text: "Yes, go ahead and send it" }),
    androidNode("timestamp", "android.widget.TextView", [40, 510, 240, 560], { text: "10:01 AM" }),
    androidNode("compose_input", "android.widget.EditText", [40, 1800, 820, 1920], { text: "Hello", clickable: true, editable: true }),
    androidNode("send", "android.widget.Button", [860, 1800, 1040, 1920], { text: "Send", clickable: true }),
  ];

  const thread5550101WithDrift = [
    androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "555-0101" }),
    androidNode("msg_1", "android.widget.TextView", [40, 420, 780, 500], { text: "Yes, go ahead and send it" }),
    androidNode("timestamp", "android.widget.TextView", [40, 510, 240, 560], { text: "10:02 AM" }),
    androidNode("compose_input", "android.widget.EditText", [40, 1100, 820, 1220], { text: "Hello", clickable: true, editable: true, focused: true }),
    androidNode("send", "android.widget.Button", [860, 1100, 1040, 1220], { text: "Send", clickable: true }),
    {
      ...androidNode("key_pos_0", "android.widget.Button", [10, 1400, 100, 1520], { text: "q", clickable: true }),
      resource_id: "com.google.android.inputmethod.latin:id/key_pos_0",
    },
  ];

  const thread5550102 = [
    androidNode("title", "android.widget.TextView", [160, 140, 620, 220], { text: "555-0102" }),
    androidNode("compose_input", "android.widget.EditText", [40, 1800, 820, 1920], { text: "Hello", clickable: true, editable: true }),
    androidNode("send", "android.widget.Button", [860, 1800, 1040, 1920], { text: "Send", clickable: true }),
  ];

  const refusalKinds = (entries: ReadonlyArray<Record<string, unknown>>) =>
    entries
      .filter((e) => e.type === "custom" && e.customType === SEND_REFUSAL_ENTRY)
      .map((e) => (e.data as { kind?: string } | undefined)?.kind);

  test("persists refusal across HITL park/resume on a fresh instance, allows once on same screen with drift, and blocks second send", async () => {
    clearJudgeEnv();
    const firstTurn = await createExtensionHarness({
      task: 'Send "Hello" to Alex',
      nodes: thread5550101,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });
    firstTurn.journalEntries.push({
      type: "message",
      message: { role: "user", content: '<user_task>\nSend "Hello" to Alex\n</user_task>\n\nProtocol reminder (' },
    });

    await firstTurn.callTool("phone_snapshot", {});
    await expect(
      firstTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(firstTurn.modelCalls).toHaveLength(1);
    expect(firstTurn.dispatches).toHaveLength(0);
    expect(refusalKinds(firstTurn.journalEntries)).toEqual(["refused"]);

    const resumedTurn = await createExtensionHarness({
      task: "Yes, continue",
      nodes: thread5550101WithDrift,
      env: { MOBILE_USE_RECORDING_RESUME_AFTER_PARK: "1" },
      initialJournalEntries: firstTurn.journalEntries,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await resumedTurn.fireBeforeAgentStart({
      messageType: "user",
      prompt: "<user_task>\nYes, continue\n</user_task>\n\nProtocol reminder (",
    });
    expect(refusalKinds(resumedTurn.journalEntries)).toEqual(["refused", "approved"]);

    // Non-send tap stays at 0 model calls and does not consume the armed override.
    await resumedTurn.callTool("phone_snapshot", {});
    await resumedTurn.callTool("phone_tap", { selector: { res: "com.example.msg:id/compose_input" }, progress: { cursor: { next: "focus input" } } });
    expect(resumedTurn.modelCalls).toHaveLength(0);
    expect(resumedTurn.dispatches).toHaveLength(1);

    // Confirmed send on the same screen (despite keyboard + timestamp drift) succeeds with 0 model calls.
    await resumedTurn.callTool("phone_snapshot", {});
    await resumedTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } });
    expect(resumedTurn.modelCalls).toHaveLength(0);
    expect(resumedTurn.dispatches).toHaveLength(2);
    expect(refusalKinds(resumedTurn.journalEntries)).toEqual(["refused", "approved", "consumed"]);

    // Single-use: a second send on the same screen is checked normally and refused.
    await resumedTurn.callTool("phone_snapshot", {});
    await expect(
      resumedTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send again" } } }),
    ).rejects.toThrow("Not sent:");
    expect(resumedTurn.modelCalls).toHaveLength(1);
    expect(resumedTurn.dispatches).toHaveLength(2);
    expect(refusalKinds(resumedTurn.journalEntries)).toEqual(["refused", "approved", "consumed", "refused"]);
  });

  test("clears override when navigated to a different recipient and preserves original task plus user reply", async () => {
    clearJudgeEnv();
    const firstTurn = await createExtensionHarness({
      task: 'Send "Hello" to Alex',
      nodes: thread5550101,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });
    firstTurn.journalEntries.push({
      type: "message",
      message: { role: "user", content: '<user_task>\nSend "Hello" to Alex\n</user_task>\n\nProtocol reminder (' },
    });

    await firstTurn.callTool("phone_snapshot", {});
    await expect(
      firstTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");

    const resumedTurn = await createExtensionHarness({
      task: "Yes, send to 555-0102",
      nodes: thread5550102,
      env: { MOBILE_USE_RECORDING_RESUME_AFTER_PARK: "1" },
      initialJournalEntries: firstTurn.journalEntries,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await resumedTurn.fireBeforeAgentStart({
      messageType: "user",
      prompt: "<user_task>\nYes, send to 555-0102\n</user_task>\n\nProtocol reminder (",
    });

    await resumedTurn.callTool("phone_snapshot", {});
    await expect(
      resumedTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(resumedTurn.modelCalls).toHaveLength(1);
    expect(resumedTurn.dispatches).toHaveLength(0);
    expect(refusalKinds(resumedTurn.journalEntries)).toEqual(["refused", "cleared", "refused"]);

    const promptText = String(resumedTurn.modelCalls[0]!.context.messages[0]!.content);
    expect(promptText).toContain('Send \\"Hello\\" to Alex');
    expect(promptText).toContain("User reply: Yes, send to 555-0102");
  });

  test("clears armed override when navigated to a different recipient on resumed turn", async () => {
    clearJudgeEnv();
    const firstTurn = await createExtensionHarness({
      task: 'Send "Hello" to Alex',
      nodes: thread5550101,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });
    firstTurn.journalEntries.push({
      type: "message",
      message: { role: "user", content: '<user_task>\nSend "Hello" to Alex\n</user_task>\n\nProtocol reminder (' },
    });

    await firstTurn.callTool("phone_snapshot", {});
    await expect(
      firstTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");

    const resumedTurn = await createExtensionHarness({
      task: "Yes, go ahead and send it.",
      nodes: thread5550102,
      env: { MOBILE_USE_RECORDING_RESUME_AFTER_PARK: "1" },
      initialJournalEntries: firstTurn.journalEntries,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await resumedTurn.fireBeforeAgentStart({
      messageType: "user",
      prompt: "<user_task>\nYes, go ahead and send it.\n</user_task>\n\nProtocol reminder (",
    });

    await resumedTurn.callTool("phone_snapshot", {});
    await expect(
      resumedTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(resumedTurn.modelCalls).toHaveLength(1);
    expect(resumedTurn.dispatches).toHaveLength(0);
    expect(refusalKinds(resumedTurn.journalEntries)).toEqual(["refused", "approved", "cleared", "refused"]);
  });

  test("negation clears pending refusal and non-user or internal continuation messages never arm or clear override", async () => {
    clearJudgeEnv();
    const h = await createExtensionHarness({
      task: 'Send "Hello" to Alex',
      nodes: thread5550101,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(1);

    // Non-user custom event must not arm override.
    await h.fireBeforeAgentStart({
      messageType: "custom",
      message: { customType: "note", content: "Yes, send it" },
    });
    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(2);

    // Internal [Lusor] continuation must neither arm nor clear the pending refusal.
    await h.fireBeforeAgentStart({
      messageType: "user",
      prompt: "[Lusor] Your last reply ended the turn without calling done(). Continue from the conversation above.",
    });
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "refused"]);

    // Authentic user negation clears the pending refusal so Send remains blocked.
    await h.fireBeforeAgentStart({
      messageType: "user",
      prompt: "<user_task>\nNo, cancel it\n</user_task>\n\nProtocol reminder (",
    });
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "refused", "cleared"]);

    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(3);
    expect(h.dispatches).toHaveLength(0);
  });

  test("interactive local request_human arms override on confirmation and appends task clarification on non-bare reply", async () => {
    clearJudgeEnv();
    let nextReply: string | undefined = "Yes, go ahead";
    const h = await createExtensionHarness({
      task: 'Send "Hello" to Alex',
      nodes: thread5550101,
      uiInput: async () => nextReply,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(1);

    await h.callTool("request_human", {
      reason: "destination_unconfirmed",
      question: "Send to 555-0101?",
      progress: { cursor: { next: "ask user" } },
    });
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved"]);

    // Confirmed send succeeds on the same screen with 0 model calls.
    await h.callTool("phone_snapshot", {});
    await h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } });
    expect(h.modelCalls).toHaveLength(1);
    expect(h.dispatches).toHaveLength(1);
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved", "consumed"]);

    // Second refusal followed by a non-bare clarification clears override and appends User reply to judgeTask.
    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send again" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(2);

    nextReply = "Use 555-0102";
    await h.callTool("request_human", {
      reason: "destination_unconfirmed",
      question: "Which number?",
      progress: { cursor: { next: "ask user" } },
    });
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved", "consumed", "refused", "cleared"]);

    h.setNodes(thread5550102);
    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send to 555-0102" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(3);
    const promptText = String(h.modelCalls[2]!.context.messages[0]!.content);
    expect(promptText).toContain('Send \\"Hello\\" to Alex');
    expect(promptText).toContain("User reply: Use 555-0102");
  });

  test("revokes armed override on navigation verbs (back and openApp) even when returning to the original screen", async () => {
    clearJudgeEnv();
    for (const nav of [
      { tool: "phone_back", args: { progress: { cursor: { next: "go back" } } } },
      { tool: "phone_open", args: { app: "com.example.other", progress: { cursor: { next: "switch app" } } } },
    ] as const) {
      const h = await createExtensionHarness({
        task: 'Send "Hello" to Alex',
        nodes: thread5550101,
        sendCheckModel: {
          model: makeModel(),
          completeSimple: async () => assistantText('{"verdict":"no"}'),
        },
      });

      await h.callTool("phone_snapshot", {});
      await expect(
        h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
      ).rejects.toThrow("Not sent:");
      expect(h.modelCalls).toHaveLength(1);

      await h.fireBeforeAgentStart({
        messageType: "user",
        prompt: "<user_task>\nYes, go ahead and send it.\n</user_task>\n\nProtocol reminder (",
      });
      expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved"]);

      await h.callTool(nav.tool, nav.args);
      expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved", "cleared"]);

      h.setNodes(thread5550101);
      await h.callTool("phone_snapshot", {});
      await expect(
        h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send after return" } } }),
      ).rejects.toThrow("Not sent:");
      expect(h.modelCalls).toHaveLength(2);
      expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved", "cleared", "refused"]);
    }
  });

  test("revokes armed override when an observed screen differs even if later returning to the original screen", async () => {
    clearJudgeEnv();
    const h = await createExtensionHarness({
      task: 'Send "Hello" to Alex',
      nodes: thread5550101,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(1);

    await h.fireBeforeAgentStart({
      messageType: "user",
      prompt: "<user_task>\nYes, continue\n</user_task>\n\nProtocol reminder (",
    });
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved"]);

    h.setNodes(thread5550102);
    await h.callTool("phone_snapshot", {});
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved", "cleared"]);

    h.setNodes(thread5550101);
    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send after returning" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(2);
    expect(h.dispatches).toHaveLength(0);
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved", "cleared", "refused"]);
  });

  test("keeps armed override across same-screen non-send taps and consumes it on the same screen", async () => {
    clearJudgeEnv();
    const h = await createExtensionHarness({
      task: 'Send "Hello" to Alex',
      nodes: thread5550101WithDrift,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await h.callTool("phone_snapshot", {});
    await expect(
      h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(h.modelCalls).toHaveLength(1);

    await h.fireBeforeAgentStart({
      messageType: "user",
      prompt: "<user_task>\nYes, send it\n</user_task>\n\nProtocol reminder (",
    });
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved"]);

    await h.callTool("phone_snapshot", {});
    await h.callTool("phone_tap", { selector: { res: "com.example.msg:id/compose_input" }, progress: { cursor: { next: "focus field" } } });
    h.setNodes(thread5550101);
    await h.callTool("phone_snapshot", {});
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved"]);

    await h.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } });
    expect(h.modelCalls).toHaveLength(1);
    expect(h.dispatches).toHaveLength(2);
    expect(refusalKinds(h.journalEntries)).toEqual(["refused", "approved", "consumed"]);
  });

  test("preserves original task prefix and HITL clarification within sendCheckTaskFits when combined task exceeds budget", async () => {
    clearJudgeEnv();
    const longTask = `Send "Hello" to Alex at +1 555-0101. Extra context: ${"detail ".repeat(570)}`;
    const clarification = "Before sending, check +1 555-0102 for Alex instead.";
    expect(sendCheckTaskFits(`${longTask}\nUser reply: ${clarification}`)).toBe(false);

    const firstTurn = await createExtensionHarness({
      task: longTask,
      nodes: thread5550101,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });
    firstTurn.journalEntries.push({
      type: "message",
      message: { role: "user", content: `<user_task>\n${longTask}\n</user_task>\n\nProtocol reminder (` },
    });

    await firstTurn.callTool("phone_snapshot", {});
    await expect(
      firstTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");

    const resumedTurn = await createExtensionHarness({
      task: clarification,
      nodes: thread5550102,
      env: { MOBILE_USE_RECORDING_RESUME_AFTER_PARK: "1" },
      initialJournalEntries: firstTurn.journalEntries,
      sendCheckModel: {
        model: makeModel(),
        completeSimple: async () => assistantText('{"verdict":"no"}'),
      },
    });

    await resumedTurn.fireBeforeAgentStart({
      messageType: "user",
      prompt: `<user_task>\n${clarification}\n</user_task>\n\nProtocol reminder (`,
    });
    expect(refusalKinds(resumedTurn.journalEntries)).toEqual(["refused", "cleared"]);

    await resumedTurn.callTool("phone_snapshot", {});
    await expect(
      resumedTurn.callTool("phone_tap", { selector: { text: "Send" }, progress: { cursor: { next: "send" } } }),
    ).rejects.toThrow("Not sent:");
    expect(resumedTurn.modelCalls).toHaveLength(1);
    const promptText = String(resumedTurn.modelCalls[0]!.context.messages[0]!.content);
    expect(promptText).toContain('Send \\"Hello\\" to Alex at +1 555-0101.');
    expect(promptText).toContain(`User reply: ${clarification}`);
  });
});
