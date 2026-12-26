import { describe, expect, test } from "bun:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type {
  DeviceDriver,
  FrameOutcome,
  ScreenshotOutcome,
  VerbOutcome,
} from "@lusor/local/device-driver";
import type { StructuredNode } from "@lusor/format";
import { TREE_READS_NO_PICTURE, type ReadMode } from "@lusor/local/read-gate";
import {
  completionTransport,
  createInMemoryCompletionTransport,
  registerCompletionTransport,
} from "../src/completion.js";
import { readEnvironment } from "../src/extensions/mobile-use/environment.js";
import { deviceNamespace } from "../src/extensions/device-tools.js";
import { assembleSystemPrompt } from "../src/extensions/mobile-use/prompt.js";
import {
  clearAwakeableOutcome,
  forgetMechanicalRunners,
  getDirectRunner,
} from "../src/extensions/mobile-use/registry.js";
import {
  createMobileUseExtension,
  PICTURE_ONLY_TOOLS,
  TREE_DOWNGRADE_NOTICE,
} from "../src/extensions/mobile-use/session.js";

type EventHandler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown;

function makeNode(resourceId: string, text: string): StructuredNode & { package_name: string } {
  return {
    stable_id: resourceId,
    class_name: "android.widget.TextView",
    text,
    content_desc: "",
    resource_id: resourceId,
    package_name: "com.android.settings",
    depth: 0,
    visibility_pct: 100,
    bounds: { left: 20, top: 100, right: 400, bottom: 180 },
    flags: {
      clickable: true,
      enabled: true,
      focusable: true,
      focused: false,
      scrollable: false,
      checkable: false,
      checked: false,
      selected: false,
      long_clickable: false,
      password: false,
    },
  };
}

interface TestHarnessOptions {
  platform?: "android" | "ios";
  readMode?: ReadMode;
  sessionId?: string;
  extraEnv?: Record<string, string | undefined>;
  initialActiveTools?: string[];
  streamFrameOutcome?: FrameOutcome;
}

async function setupSession(opts: TestHarnessOptions = {}) {
  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, EventHandler[]>();
  let streamFrameCalls = 0;
  let takeScreenshotCalls = 0;
  let latestScreenshotCalls = 0;
  let activeTools = opts.initialActiveTools
    ? [...opts.initialActiveTools]
    : [
        "phone_snapshot",
        "phone_tap",
        "phone_type",
        "phone_screenshot",
        "screenshot",
        "check_image",
        "watch_video",
        "list_apps",
        "codemode",
        "done",
      ];
  const setActiveCalls: string[][] = [];

  const pi = {
    on: (name: string, fn: EventHandler) => {
      const list = handlers.get(name) ?? [];
      list.push(fn);
      handlers.set(name, list);
    },
    registerTool: (def: ToolDefinition) => {
      tools.set(def.name, def);
    },
    appendEntry: () => undefined,
    getActiveTools: () => [...activeTools],
    setActiveTools: (next: string[]) => {
      setActiveCalls.push([...next]);
      activeTools = [...next];
    },
    setThinkingLevel: () => undefined,
  } as unknown as ExtensionAPI;

  const streamOutcome: FrameOutcome = opts.streamFrameOutcome ?? {
    answered: false,
    status: 404,
    body: "no_stream",
    reason: "never_started",
    miss: "no_stream",
  };

  const driver: DeviceDriver = {
    async dispatch(): Promise<VerbOutcome> {
      return { answered: true, reply: { ok: true } };
    },
    async capture() {
      return {
        answered: true,
        reply: {
          nodes: [makeNode("com.android.settings:id/title", "Settings")],
          screen_dimensions: "1080x2400",
        },
      };
    },
    async shell() {
      return { answered: true, reply: { status: "sent" } };
    },
    async takeScreenshot(): Promise<ScreenshotOutcome> {
      takeScreenshotCalls++;
      return { answered: false, status: 503, body: "unavailable" };
    },
    async latestScreenshot(): Promise<FrameOutcome> {
      latestScreenshotCalls++;
      return { answered: false, status: 404, body: "none" };
    },
    async streamFrame(): Promise<FrameOutcome> {
      streamFrameCalls++;
      return streamOutcome;
    },
    async deviceDetails() {
      return null;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return { bundleId: "com.android.settings", name: "Settings" };
    },
    async channelShell() {
      return { answered: true, reply: { success: true, output: "" } };
    },
    async clipboard() {
      return { answered: true, reply: { ok: true } };
    },
    async stopRecording() {
      return { ok: true, status: 200, reply: null };
    },
    async startRecording() {
      return { ok: true, status: 200, reply: null };
    },
    async holdSavedFrames() {
      return { ok: true, status: 200, reply: null };
    },
    async readScreen() {
      return { answered: false, status: 501, body: "unused" };
    },
  };

  const ext = createMobileUseExtension(
    {
      MOBILE_USE_PLATFORM: opts.platform ?? "android",
      MOBILE_USE_OWN_ANDROID: opts.platform === "ios" ? "0" : "1",
      MOBILE_USE_DEVICE_SHELL: "1",
      MOBILE_USE_DEVICE_ID: "dev-tree-downgrade",
      MOBILE_USE_SESSION_ID: opts.sessionId ?? "sess-tree-downgrade",
      MOBILE_USE_READ_MODE: opts.readMode ?? "hybrid",
      MOBILE_USE_ADB_POST_DELAY_MS: "0",
      MOBILE_USE_TASK: "Inspect settings",
      ...opts.extraEnv,
    },
    { deviceDriver: driver },
  );
  await ext(pi);

  const emitToolResult = async (event: {
    toolName: string;
    toolCallId: string;
    content: Array<{ type: "text"; text: string }>;
    details?: Record<string, unknown>;
    isError?: boolean;
    parentToolCallId?: string;
  }) => {
    let current = { ...event };
    for (const handler of handlers.get("tool_result") ?? []) {
      const patch = await handler(current, {});
      if (patch && typeof patch === "object" && "content" in patch && Array.isArray(patch.content)) {
        current = { ...current, content: patch.content as Array<{ type: "text"; text: string }> };
      }
    }
    return current;
  };

  const emitBeforeAgentStart = async () => {
    let systemPrompt: string | undefined;
    const messages: Array<{ customType?: string; content?: string; display?: boolean }> = [];
    const ctx = {
      abort: () => undefined,
      sessionManager: {
        getHeader: () => undefined,
        getEntries: () => [],
        getBranch: () => [],
        getSessionFile: () => undefined,
      },
    };
    for (const handler of handlers.get("before_agent_start") ?? []) {
      const res = await handler(
        { messageType: "user", prompt: "Inspect settings", systemPrompt: "" },
        ctx,
      );
      if (res && typeof res === "object") {
        if ("systemPrompt" in res && typeof res.systemPrompt === "string") {
          systemPrompt = res.systemPrompt;
        }
        if ("message" in res && res.message && typeof res.message === "object") {
          messages.push(res.message as { customType?: string; content?: string; display?: boolean });
        }
      }
    }
    return { systemPrompt, messages };
  };

  return {
    tools,
    getActiveTools: () => [...activeTools],
    setActiveCalls,
    counts: () => ({ streamFrameCalls, takeScreenshotCalls, latestScreenshotCalls }),
    emitToolResult,
    emitBeforeAgentStart,
  };
}

const setupHybridSession = (opts: TestHarnessOptions = {}) => setupSession({ ...opts, readMode: "hybrid" });

async function withCheckerEnv<T>(run: () => Promise<T> | T): Promise<T> {
  const prevUrl = process.env.LUSOR_JEV_BASE_URL;
  const prevKey = process.env.LUSOR_JEV_API_KEY;
  process.env.LUSOR_JEV_BASE_URL = "http://127.0.0.1:9";
  process.env.LUSOR_JEV_API_KEY = "checker-configured";
  try {
    return await run();
  } finally {
    if (prevUrl === undefined) delete process.env.LUSOR_JEV_BASE_URL;
    else process.env.LUSOR_JEV_BASE_URL = prevUrl;
    if (prevKey === undefined) delete process.env.LUSOR_JEV_API_KEY;
    else process.env.LUSOR_JEV_API_KEY = prevKey;
  }
}

describe("hybrid-to-tree downgrade active tool filtering", () => {
  test("drops phone_screenshot and picture-only tools on no_stream downgrade and delivers one-time tree notice", async () => {
    const harness = await setupHybridSession();
    const screenshotTool = harness.tools.get("screenshot");
    const snapshotTool = harness.tools.get("phone_snapshot");
    expect(screenshotTool).toBeDefined();
    expect(snapshotTool).toBeDefined();

    const progress = { cursor: { next: "read screen" }, list: [] };
    const dummyCtx = {} as never;

    const shotResult = await screenshotTool!.execute("call-1", { progress }, undefined, undefined, dummyCtx);
    const shotText = shotResult.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    expect(shotText).toContain("phone_snapshot");

    expect(harness.setActiveCalls).toHaveLength(1);
    expect(harness.getActiveTools()).toEqual([
      "phone_snapshot",
      "phone_tap",
      "phone_type",
      "list_apps",
      "codemode",
      "done",
    ]);
    for (const picTool of PICTURE_ONLY_TOOLS) {
      expect(harness.getActiveTools()).not.toContain(picTool);
    }

    const snapResult = await snapshotTool!.execute("call-2", { progress }, undefined, undefined, dummyCtx);
    const firstResult = await harness.emitToolResult({
      toolName: "phone_snapshot",
      toolCallId: "call-2",
      content: snapResult.content.filter((c): c is { type: "text"; text: string } => c.type === "text"),
      details: snapResult.details as Record<string, unknown>,
    });
    const firstText = firstResult.content.map((c) => c.text).join("\n");
    expect(firstText).toContain(TREE_DOWNGRADE_NOTICE);
    expect(firstText).toContain("phone_screenshot");
    expect(firstText).toContain("tree-only");

    const secondResult = await harness.emitToolResult({
      toolName: "phone_snapshot",
      toolCallId: "call-3",
      content: [{ type: "text", text: '{"seq":2,"elements":[]}' }],
    });
    const secondText = secondResult.content.map((c) => c.text).join("\n");
    expect(secondText).not.toContain(TREE_DOWNGRADE_NOTICE);

    await screenshotTool!.execute("call-4", { progress }, undefined, undefined, dummyCtx);
    expect(harness.setActiveCalls).toHaveLength(1);

    const nextTurn = await harness.emitBeforeAgentStart();
    expect(nextTurn.systemPrompt).toBeDefined();
    expect(nextTurn.systemPrompt).not.toContain("watch_video({maxSeconds?");
    expect(nextTurn.messages.some((m) => m.customType === "lusor-tree-downgrade")).toBe(false);
  });

  test("delivers tree downgrade notice via before_agent_start if not yet consumed by tool_result", async () => {
    const harness = await setupHybridSession();
    const progress = { cursor: { next: "read screen" }, list: [] };
    await harness.tools.get("screenshot")!.execute("call-1", { progress }, undefined, undefined, {} as never);

    const nextTurn = await harness.emitBeforeAgentStart();
    expect(nextTurn.messages).toContainEqual({
      customType: "lusor-tree-downgrade",
      content: TREE_DOWNGRADE_NOTICE,
      display: false,
    });

    const laterResult = await harness.emitToolResult({
      toolName: "phone_snapshot",
      toolCallId: "call-2",
      content: [{ type: "text", text: '{"seq":1,"elements":[]}' }],
    });
    expect(laterResult.content.map((c) => c.text).join("\n")).not.toContain(TREE_DOWNGRADE_NOTICE);
  });

  test("does not call setActiveTools when active tools are empty or already exclude picture-only tools", async () => {
    const emptyHarness = await setupHybridSession({ initialActiveTools: [] });
    const progress = { cursor: { next: "read screen" }, list: [] };
    await emptyHarness.tools.get("screenshot")!.execute("call-1", { progress }, undefined, undefined, {} as never);
    expect(emptyHarness.setActiveCalls).toHaveLength(0);
    expect(emptyHarness.getActiveTools()).toEqual([]);

    const filteredHarness = await setupHybridSession({
      initialActiveTools: ["phone_snapshot", "phone_tap", "list_apps", "done"],
      streamFrameOutcome: {
        answered: false,
        status: 404,
        body: "stream dropped",
        reason: "dropped",
        miss: "no_stream",
      },
    });
    await filteredHarness.tools.get("screenshot")!.execute("call-2", { progress }, undefined, undefined, {} as never);
    expect(filteredHarness.setActiveCalls).toHaveLength(0);
    expect(filteredHarness.getActiveTools()).toEqual(["phone_snapshot", "phone_tap", "list_apps", "done"]);

    const result = await filteredHarness.emitToolResult({
      toolName: "phone_snapshot",
      toolCallId: "call-3",
      content: [{ type: "text", text: '{"seq":1,"elements":[]}' }],
    });
    expect(result.content.map((c) => c.text).join("\n")).toContain(TREE_DOWNGRADE_NOTICE);
  });

  test("mid-run hybrid-to-tree downgrade omits check_image and codemode screenshot on subsequent prompt rebuilds", async () => {
    await withCheckerEnv(async () => {
      const harness = await setupHybridSession();
      const beforeDowngrade = await harness.emitBeforeAgentStart();
      expect(beforeDowngrade.systemPrompt).toContain("check_image({images,checks,progress}):");
      expect(beforeDowngrade.systemPrompt).toContain("Verbs on `phone`: snapshot, screenshot, tap, longTap, type, press, back, home, scroll, swipe, open, wait, text, visible, count, scrape and crawl.");

      const progress = { cursor: { next: "read screen" }, list: [] };
      await harness.tools.get("screenshot")!.execute("call-1", { progress }, undefined, undefined, {} as never);

      const afterDowngrade = await harness.emitBeforeAgentStart();
      expect(afterDowngrade.systemPrompt).toBeDefined();
      expect(afterDowngrade.systemPrompt).not.toContain("check_image({images,checks,progress}):");
      expect(afterDowngrade.systemPrompt).not.toContain("watch_video({maxSeconds?");
      expect(afterDowngrade.systemPrompt).not.toContain("phone_screenshot");
      expect(afterDowngrade.systemPrompt).not.toContain("snapshot, screenshot, tap");
      expect(afterDowngrade.systemPrompt).toContain("Verbs on `phone`: snapshot, tap, longTap, type, press, back, home, scroll, swipe, open, wait, text, visible, count, scrape and crawl.");
    });
  });
});

describe("tree read mode startup tool roster and prompt", () => {
  test("starting in read mode tree registers zero picture-only tools while keeping core device tools", async () => {
    await withCheckerEnv(async () => {
      for (const platform of ["android", "ios"] as const) {
        const harness = await setupSession({
          platform,
          readMode: "tree",
          sessionId: `sess-tree-start-${platform}`,
        });
        for (const picTool of PICTURE_ONLY_TOOLS) {
          expect(harness.tools.has(picTool)).toBe(false);
        }
        expect(harness.tools.has("phone_snapshot")).toBe(true);
        expect(harness.tools.has("phone_tap")).toBe(true);
        expect(harness.tools.has("phone_type")).toBe(true);
        expect(harness.tools.has("done")).toBe(true);

        const startTurn = await harness.emitBeforeAgentStart();
        expect(startTurn.systemPrompt).toBeDefined();
        expect(startTurn.systemPrompt).toContain("codemode({code}):");
        expect(startTurn.systemPrompt).toContain("phone_snapshot({options?, full?}):");
        expect(startTurn.systemPrompt).toContain("Verbs on `phone`: snapshot, tap, longTap, type, press, back, home, scroll, swipe, open, wait, text, visible, count, scrape and crawl.");
        expect(startTurn.systemPrompt).not.toContain("check_image({images,checks,progress}):");
        expect(startTurn.systemPrompt).not.toContain("watch_video({maxSeconds?");
        expect(startTurn.systemPrompt).not.toContain("phone_screenshot");
        expect(startTurn.systemPrompt).not.toContain("snapshot, screenshot, tap");

        for (const tool of harness.tools.values()) {
          const ns = (tool as ToolDefinition & { namespace?: { name?: string; instructions?: string } }).namespace;
          if (ns?.name === "phone") {
            expect(ns.instructions ?? "").not.toContain("phone.screenshot()");
            expect(ns.instructions ?? "").not.toContain("phone_screenshot({})");
          }
        }
      }
    });
  });

  test("deviceNamespace omits phone.screenshot() and phone_screenshot({}) when pictures are disabled", () => {
    const withPictures = deviceNamespace(false, false, false);
    expect(withPictures.name).toBe("phone");
    expect(withPictures.instructions).toContain("`phone.screenshot()`");
    expect(withPictures.instructions).toContain("`phone_screenshot({})`");

    const withoutPictures = deviceNamespace(false, false, true);
    expect(withoutPictures.instructions).not.toContain("phone.screenshot()");
    expect(withoutPictures.instructions).not.toContain("phone_screenshot({})");
    expect(withoutPictures.instructions).toContain("`phone.snapshot()`");
    expect(withoutPictures.instructions).toContain("`phone_count({selector})`");
  });

  test("assembleSystemPrompt with picturesBlocked omits picture-only tools and codemode screenshot", async () => {
    await withCheckerEnv(() => {
      const { config } = readEnvironment({
        MOBILE_USE_PLATFORM: "android",
        MOBILE_USE_DEVICE_ID: "dev-prompt-tree",
        MOBILE_USE_SESSION_ID: "sess-prompt-tree",
        MOBILE_USE_TASK: "Inspect settings",
      });

      const withPictures = assembleSystemPrompt(config, false, null, "", true, false);
      expect(withPictures).toContain("check_image({images,checks,progress}):");
      expect(withPictures).toContain("watch_video({maxSeconds?");
      expect(withPictures).toContain("Verbs on `phone`: snapshot, screenshot, tap, longTap, type, press, back, home, scroll, swipe, open, wait, text, visible, count, scrape and crawl.");

      const withoutPictures = assembleSystemPrompt(config, false, null, "", true, true);
      expect(withoutPictures).not.toContain("check_image({images,checks,progress}):");
      expect(withoutPictures).not.toContain("watch_video({maxSeconds?");
      expect(withoutPictures).not.toContain("phone_screenshot");
      expect(withoutPictures).not.toContain("snapshot, screenshot, tap");
      expect(withoutPictures).toContain("Verbs on `phone`: snapshot, tap, longTap, type, press, back, home, scroll, swipe, open, wait, text, visible, count, scrape and crawl.");
      expect(withoutPictures).toContain("codemode({code}):");
      expect(withoutPictures).toContain("phone_snapshot({options?, full?}):");
      expect(withoutPictures).toContain("done({summary,schema?,rows,evidence,progress}):");
    });
  });

  test("interact direct screenshot in read mode tree still refuses cleanly with zero picture tool registrations", async () => {
    const prevTransport = completionTransport();
    const transport = createInMemoryCompletionTransport();
    const sessionId = "sess-tree-direct-refusal";
    const awakeableId = "awk-tree-direct-refusal";
    registerCompletionTransport(transport);
    try {
      const harness = await setupSession({
        readMode: "tree",
        sessionId,
        extraEnv: {
          MOBILE_USE_INTERACT_DIRECT: "1",
          MOBILE_USE_AWAKEABLE_ID: awakeableId,
        },
      });
      for (const picTool of PICTURE_ONLY_TOOLS) {
        expect(harness.tools.has(picTool)).toBe(false);
      }

      const runDirect = getDirectRunner(sessionId);
      expect(runDirect).not.toBeNull();
      await runDirect!([{ type: "screenshot" }], true);

      const settled = await transport.wait(awakeableId);
      expect(settled.status).toBe("resolved");
      const payload = settled.status === "resolved" ? settled.payload as Record<string, unknown> : {};
      expect(payload.status).toBe("failed");
      expect(String(payload.message ?? "")).toContain(TREE_READS_NO_PICTURE);
      expect(harness.counts()).toEqual({ streamFrameCalls: 0, takeScreenshotCalls: 0, latestScreenshotCalls: 0 });
    } finally {
      registerCompletionTransport(prevTransport);
      forgetMechanicalRunners(sessionId);
      clearAwakeableOutcome(awakeableId);
    }
  });
});
