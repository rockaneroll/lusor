import { describe, expect, test } from "bun:test";
import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { resolveDeviceProfile } from "@lusor/local/device-profile";
import {
  createInteractEngine,
  type InteractDispatchRequest,
  type InteractScreenInput,
} from "@lusor/local/interact-engine";
import {
  createDeviceRuns,
  withDeviceScriptPrelude,
  type DeviceElement,
  type DeviceHooks,
} from "../src/extensions/device-tools.js";
import { wrapInteractCode } from "../src/interact-code.js";

const SCREEN_SIZE = { width: 1080, height: 2400 };
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

const SyncFunction = Function as unknown as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

function makeElements(): DeviceElement[] {
  return [
    { index: 1, label: "Search", desc: "Search field", ident: "com.example:id/search_input", cls: "EditText", frame: [40, 400, 900, 100] },
    { index: 2, label: "Submit", desc: "Submit button", ident: "com.example:id/submit", cls: "Button", frame: [40, 560, 400, 88] },
  ];
}

function serializeScreen(els: readonly DeviceElement[]): string {
  return JSON.stringify({
    app: "com.example.app",
    title: "Home",
    elements: els.map((e) => ({
      type: e.cls,
      ...(e.label ? { text: e.label } : {}),
      ...(e.desc ? { desc: e.desc } : {}),
      ...(e.ident ? { res: e.ident } : {}),
      box: [e.frame[0], e.frame[1], e.frame[0] + e.frame[2], e.frame[1] + e.frame[3]],
    })),
  });
}

function createHarness() {
  const dispatched: InteractDispatchRequest[] = [];
  const engine = createInteractEngine<DeviceElement>({
    platform: "android",
    readMode: "tree",
    profile: resolveDeviceProfile({
      platform: "android",
      route: "android_dex",
      readMode: "tree",
      swipeCatchSchema: 2,
      checkerConfigured: false,
    }),
    size: () => SCREEN_SIZE,
    shot: async () => ({ data: TINY_PNG_BASE64, mimeType: "image/png", px: SCREEN_SIZE }),
    ask: async () => ({}),
    dispatch: async (request) => {
      dispatched.push(request);
      return { ok: true };
    },
    readScreen: async (): Promise<InteractScreenInput<DeviceElement>> => {
      const els = makeElements();
      const text = serializeScreen(els);
      return { text, tree: text, els, size: SCREEN_SIZE, source: "tree", app: "com.example.app", settled: true };
    },
  });

  const hooks: DeviceHooks = {
    platform: "android",
    sessionId: "phone-type-args-session",
    readMode: "tree",
    checkerConfigured: false,
    requireChecker: false,
    egress: { project: (value) => value },
    size: () => SCREEN_SIZE,
    shot: async () => ({ data: TINY_PNG_BASE64, mimeType: "image/png", px: SCREEN_SIZE }),
    ask: async () => ({}),
    readTree: async () => {
      const r = await engine.read({ fresh: true, raw: true });
      return { els: [...r.screen.els], text: r.screen.text };
    },
    engine,
    currentEls: () => (engine.currentEls ? [...engine.currentEls] : undefined),
    readScreen: async () => (await engine.read({ fresh: true, raw: true })).screen.text,
    openUrl: async () => ({ ok: false, text: "", details: {} }),
    backButton: () => null,
    progress: async () => {},
    mayContinue: () => true,
    mutationSeq: () => engine.mutationSeq,
    foregroundApp: () => "com.example.app",
    foregroundNow: async () => "com.example.app",
    currentTree: () => engine.currentTree,
  };

  const runs = createDeviceRuns(hooks);
  const ctx = {} as ExtensionToolContext;
  const toolByName = (name: string): ToolDefinition => {
    const tool = runs.tools.find((t) => t.name === name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return tool;
  };
  const snapshot = async (callId: string) => {
    const r = await engine.read({ fresh: true, raw: false });
    runs.noteRead(callId, { els: [...r.screen.els], text: r.screen.text }, "tree");
    return r.screen;
  };
  const invokeTool = async (name: string, callId: string, rawArgs: unknown) => {
    const tool = toolByName(name);
    const prepared = tool.prepareArguments ? tool.prepareArguments(rawArgs) : rawArgs;
    return await tool.execute(callId, prepared, undefined, undefined, ctx);
  };

  return { engine, runs, dispatched, ctx, toolByName, snapshot, invokeTool };
}

function isResultError(res: unknown): boolean {
  if (typeof res !== "object" || res === null) return false;
  if ("isError" in res && res.isError === true) return true;
  if ("details" in res && typeof res.details === "object" && res.details !== null && "error" in res.details) {
    return res.details.error === true;
  }
  return false;
}

describe("phone_type top-level text payload validation", () => {
  test("phone_type prepareArguments + execute accepts selector ref, selector text, point selector, top-level ref, legacy value, and empty text", async () => {
    const h = createHarness();

    const s1 = await h.snapshot("snap-1");
    const refSelRes = await h.invokeTool("phone_type", "type-ref-sel", {
      selector: { ref: "e0", seq: s1.seq },
      text: "hello",
    });
    expect(isResultError(refSelRes)).toBe(false);

    const textSelRes = await h.invokeTool("phone_type", "type-text-sel", {
      selector: { text: "Search" },
      text: "hello",
    });
    expect(isResultError(textSelRes)).toBe(false);

    const pointSelRes = await h.invokeTool("phone_type", "type-point-sel", {
      selector: { x: 100, y: 200 },
      text: "hello",
    });
    expect(isResultError(pointSelRes)).toBe(false);

    const s2 = await h.snapshot("snap-2");
    const topRefRes = await h.invokeTool("phone_type", "type-top-ref", {
      ref: "e0",
      seq: s2.seq,
      text: "hello",
    });
    expect(isResultError(topRefRes)).toBe(false);

    const s3 = await h.snapshot("snap-3");
    const legacyPrepared = h.toolByName("phone_type").prepareArguments?.({
      selector: "e0",
      value: "hello",
    });
    expect(legacyPrepared).toEqual({ selector: "e0", text: "hello" });
    const legacyRes = await h.toolByName("phone_type").execute("type-legacy", legacyPrepared, undefined, undefined, h.ctx);
    expect(isResultError(legacyRes)).toBe(false);

    const s4 = await h.snapshot("snap-4");
    const bothRes = await h.invokeTool("phone_type", "type-both", {
      selector: { ref: "e0", seq: s4.seq },
      text: "preferred",
      value: "legacy",
    });
    expect(isResultError(bothRes)).toBe(false);

    const clearRes = await h.invokeTool("phone_type", "type-clear", {
      selector: { text: "Search" },
      text: "",
      value: "legacy",
    });
    expect(isResultError(clearRes)).toBe(false);

    const typedPayloads = h.dispatched
      .filter((d) => d.verb === "type")
      .map((d) => d.params.text);
    expect(typedPayloads).toEqual(["hello", "hello", "hello", "hello", "hello", "preferred", ""]);
  });

  test("AGENT_PHONE_PRELUDE and INTERACT_PHONE_PRELUDE phone.type execute real phone_type cleanly", async () => {
    const hAgent = createHarness();
    await hAgent.snapshot("snap-agent");
    let agentCallIndex = 0;
    const agentTools = {
      phone_type: async (args: Record<string, unknown>) =>
        await hAgent.invokeTool("phone_type", `agent-type-${++agentCallIndex}`, args),
    };
    const agentFn = new AsyncFunction(
      "tools",
      withDeviceScriptPrelude(
        `
          await phone.type("e0", "hello");
          await phone.type({ text: "Search" }, "hello");
        `,
        30_000,
      ),
    );
    await agentFn(agentTools);
    expect(
      hAgent.dispatched.filter((d) => d.verb === "type").map((d) => d.params.text),
    ).toEqual(["hello", "hello"]);

    const hInteract = createHarness();
    await hInteract.snapshot("snap-interact");
    let interactCallIndex = 0;
    const interactTools = {
      phone_type: async (args: Record<string, unknown>) =>
        await hInteract.invokeTool("phone_type", `interact-type-${++interactCallIndex}`, args),
    };
    const interactFn = new SyncFunction(
      "tools",
      "console",
      wrapInteractCode(
        `
          await phone.type("e0", "hello");
          await phone.type({ text: "Search" }, "hello");
        `,
        "__OUT__:",
      ),
    );
    await interactFn(interactTools, console);
    expect(
      hInteract.dispatched.filter((d) => d.verb === "type").map((d) => d.params.text),
    ).toEqual(["hello", "hello"]);
  });

  test("phone_type still rejects competing top-level target keys, point selector text, and invalid seq before coercion or mutation", async () => {
    const h = createHarness();
    const phoneType = h.toolByName("phone_type");

    const invalidCases: Array<{ label: string; args: Record<string, unknown>; pattern: RegExp }> = [
      {
        label: "selector + top-level desc",
        args: { selector: { ref: "e0" }, desc: "bad", text: "hello" },
        pattern: /cannot pass both selector and top-level target fields \(desc\)/,
      },
      {
        label: "selector + top-level res",
        args: { selector: { ref: "e0" }, res: "bad", text: "hello" },
        pattern: /cannot pass both selector and top-level target fields \(res\)/,
      },
      {
        label: "selector + top-level x",
        args: { selector: { ref: "e0" }, x: 10, text: "hello" },
        pattern: /cannot pass both selector and top-level target fields \(x\)/,
      },
      {
        label: "ref + top-level desc",
        args: { ref: "e0", desc: "bad", text: "hello" },
        pattern: /got ref, desc/,
      },
      {
        label: "point selector containing text",
        args: { selector: { x: 10, y: 20, text: "bad" }, text: "hello" },
        pattern: /point targets cannot be combined with text/,
      },
      {
        label: "string seq at top level",
        args: { selector: { ref: "e0" }, seq: "1", text: "hello" },
        pattern: /invalid snapshot seq "1"/,
      },
      {
        label: "null seq inside selector",
        args: { selector: { ref: "e0", seq: null }, text: "hello" },
        pattern: /invalid snapshot seq null/,
      },
      {
        label: "null seq with legacy value validated before mutation",
        args: { selector: { ref: "e0", seq: null }, value: "hello" },
        pattern: /invalid snapshot seq null/,
      },
    ];

    for (const c of invalidCases) {
      expect(() => phoneType.prepareArguments?.(c.args), `${c.label} prepareArguments`).toThrow(c.pattern);
      await expect(
        phoneType.execute(`exec-${c.label}`, c.args, undefined, undefined, h.ctx),
        `${c.label} execute`,
      ).rejects.toThrow(c.pattern);
    }
    expect(h.dispatched).toHaveLength(0);
  });

  test("non-type tools still reject top-level text alongside selector, ref, or point coordinates", async () => {
    const h = createHarness();
    const nonTypeTools = [
      { name: "phone_tap", extra: {} },
      { name: "phone_longTap", extra: {} },
      { name: "phone_wait", extra: {} },
      { name: "phone_press", extra: { key: "Enter" } },
      { name: "phone_text", extra: {} },
      { name: "phone_visible", extra: {} },
      { name: "phone_count", extra: {} },
    ] as const;

    for (const { name, extra } of nonTypeTools) {
      const tool = h.toolByName(name);
      const selArgs = { ...extra, selector: { ref: "e0" }, text: "bad" };
      expect(() => tool.prepareArguments?.(selArgs), `${name} selector+text prepare`).toThrow(
        /cannot pass both selector and top-level target fields \(text\)/,
      );
      await expect(
        tool.execute(`${name}-sel-text`, selArgs, undefined, undefined, h.ctx),
        `${name} selector+text execute`,
      ).rejects.toThrow(/cannot pass both selector and top-level target fields \(text\)/);

      const refArgs = { ...extra, ref: "e0", text: "bad" };
      expect(() => tool.prepareArguments?.(refArgs), `${name} ref+text prepare`).toThrow(/got ref, text/);
      await expect(
        tool.execute(`${name}-ref-text`, refArgs, undefined, undefined, h.ctx),
        `${name} ref+text execute`,
      ).rejects.toThrow(/got ref, text/);
    }

    const tapTool = h.toolByName("phone_tap");
    const pointArgs = { x: 10, y: 20, text: "bad" };
    expect(() => tapTool.prepareArguments?.(pointArgs)).toThrow(/point targets cannot be combined with text/);
    await expect(
      tapTool.execute("tap-point-text", pointArgs, undefined, undefined, h.ctx),
    ).rejects.toThrow(/point targets cannot be combined with text/);
    expect(h.dispatched).toHaveLength(0);
  });
});
