import { describe, expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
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
import {
  clearAwakeableOutcome,
  forgetMechanicalRunners,
  getDirectRunner,
} from "../src/extensions/mobile-use/registry.js";
import { createMobileUseExtension } from "../src/extensions/mobile-use/session.js";
import { createReadPolicy } from "../src/read-policy.js";

function makePngBytes(width: number, height: number): Uint8Array {
  const buf = Buffer.alloc(32);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "latin1");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return new Uint8Array(buf);
}

const STREAM_PNG = makePngBytes(540, 1200);
const STREAM_PNG_B64 = Buffer.from(STREAM_PNG).toString("base64");
const FALLBACK_PNG = makePngBytes(480, 1000);
const FALLBACK_PNG_B64 = Buffer.from(FALLBACK_PNG).toString("base64");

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

const IMAGE_CTX = {
  model: { input: ["text", "image"] },
} as unknown as ExtensionToolContext;

const PROGRESS = { cursor: { next: "inspect screen" }, list: [] };

interface SessionHarnessOptions {
  readMode?: ReadMode;
  sessionId?: string;
  extraEnv?: Record<string, string | undefined>;
  streamFrame?: () => Promise<FrameOutcome>;
  takeScreenshot?: () => Promise<ScreenshotOutcome>;
  latestScreenshot?: () => Promise<FrameOutcome>;
}

async function setupAndroidSession(opts: SessionHarnessOptions = {}) {
  const tools = new Map<string, ToolDefinition>();
  let streamFrameCalls = 0;
  let takeScreenshotCalls = 0;
  let latestScreenshotCalls = 0;

  let streamHandler: () => Promise<FrameOutcome> =
    opts.streamFrame ?? (async () => ({ answered: false, status: 409, body: "stream_idle", reason: "unavailable", miss: "stream_idle" }));
  let takeHandler: () => Promise<ScreenshotOutcome> =
    opts.takeScreenshot ?? (async () => ({ answered: false, status: 503, body: "unavailable" }));
  let latestHandler: () => Promise<FrameOutcome> =
    opts.latestScreenshot ?? (async () => ({ answered: false, status: 404, body: "none" }));

  const pi = {
    on: () => undefined,
    registerTool: (def: ToolDefinition) => {
      tools.set(def.name, def);
    },
    appendEntry: () => undefined,
    getActiveTools: () => [...tools.keys()],
    setActiveTools: () => undefined,
    setThinkingLevel: () => undefined,
  } as unknown as ExtensionAPI;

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
      return takeHandler();
    },
    async latestScreenshot(): Promise<FrameOutcome> {
      latestScreenshotCalls++;
      return latestHandler();
    },
    async streamFrame(): Promise<FrameOutcome> {
      streamFrameCalls++;
      return streamHandler();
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
      MOBILE_USE_PLATFORM: "android",
      MOBILE_USE_OWN_ANDROID: "1",
      MOBILE_USE_DEVICE_SHELL: "1",
      MOBILE_USE_DEVICE_ID: "dev-stream-idle",
      MOBILE_USE_SESSION_ID: opts.sessionId ?? "sess-stream-idle",
      MOBILE_USE_READ_MODE: opts.readMode ?? "hybrid",
      MOBILE_USE_ADB_POST_DELAY_MS: "0",
      MOBILE_USE_TASK: "Inspect screen",
      ...opts.extraEnv,
    },
    { deviceDriver: driver },
  );
  await ext(pi);

  return {
    tools,
    setStreamFrame: (fn: () => Promise<FrameOutcome>) => {
      streamHandler = fn;
    },
    setTakeScreenshot: (fn: () => Promise<ScreenshotOutcome>) => {
      takeHandler = fn;
    },
    setLatestScreenshot: (fn: () => Promise<FrameOutcome>) => {
      latestHandler = fn;
    },
    counts: () => ({ streamFrameCalls, takeScreenshotCalls, latestScreenshotCalls }),
    resetCounts: () => {
      streamFrameCalls = 0;
      takeScreenshotCalls = 0;
      latestScreenshotCalls = 0;
    },
  };
}

describe("ReadPolicy transient pictureMissed vs permanent pictureGone", () => {
  test("tracks transient pictureMissed on current action count and clears without reverting permanent tree", () => {
    let actions = 0;
    const policy = createReadPolicy("hybrid", "android", false, {
      actions: () => actions,
      foregroundApp: async () => null,
    });

    expect(policy.base).toBe("hybrid");
    expect(policy.isPictureMissed()).toBe(false);

    policy.pictureMissed();
    expect(policy.base).toBe("tree");
    expect(policy.isPictureMissed()).toBe(true);

    policy.clearPictureMissed();
    expect(policy.base).toBe("hybrid");
    expect(policy.isPictureMissed()).toBe(false);

    policy.pictureMissed();
    expect(policy.isPictureMissed()).toBe(true);
    actions++;
    expect(policy.base).toBe("hybrid");
    expect(policy.isPictureMissed()).toBe(false);

    policy.pictureMissed();
    expect(policy.isPictureMissed()).toBe(true);
    expect(policy.pictureGone()).toBe(true);
    expect(policy.base).toBe("tree");
    expect(policy.isPictureMissed()).toBe(false);

    policy.clearPictureMissed();
    expect(policy.base).toBe("tree");
    expect(policy.isPictureMissed()).toBe(false);

    policy.pictureMissed();
    expect(policy.base).toBe("tree");
    expect(policy.isPictureMissed()).toBe(false);
  });

  test("permanent tree start never reports transient pictureMissed and cannot be cleared to hybrid", () => {
    const policy = createReadPolicy("tree", "android", false, {
      actions: () => 0,
      foregroundApp: async () => null,
    });

    expect(policy.base).toBe("tree");
    expect(policy.isPictureMissed()).toBe(false);

    policy.pictureMissed();
    expect(policy.base).toBe("tree");
    expect(policy.isPictureMissed()).toBe(false);

    policy.clearPictureMissed();
    expect(policy.base).toBe("tree");
    expect(policy.isPictureMissed()).toBe(false);
  });
});

describe("explicit phone_screenshot during transient stream_idle fallback", () => {
  test("succeeds via fresh stream frame when stream recovers and leaves pictureMissed cleared", async () => {
    const harness = await setupAndroidSession();
    const bgScreenshot = harness.tools.get("screenshot")!;
    const deviceScreenshot = harness.tools.get("phone_screenshot")!;
    expect(deviceScreenshot).toBeDefined();

    await bgScreenshot.execute("idle-trigger", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    expect(harness.counts()).toEqual({ streamFrameCalls: 1, takeScreenshotCalls: 0, latestScreenshotCalls: 0 });
    harness.resetCounts();

    harness.setStreamFrame(async () => ({
      answered: true,
      reply: {
        data: STREAM_PNG,
        mimeType: "image/png",
        takenAtMs: Date.now(),
      },
    }));

    const res = await deviceScreenshot.execute("shot-1", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    expect(harness.counts()).toEqual({ streamFrameCalls: 1, takeScreenshotCalls: 0, latestScreenshotCalls: 0 });
    expect(res.content).toContainEqual({ type: "image", data: STREAM_PNG_B64, mimeType: "image/png" });
    expect((res as { structuredContent?: unknown }).structuredContent).toEqual({ width: 540, height: 1200 });

    harness.resetCounts();
    const later = await bgScreenshot.execute("bg-after-recover", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    expect(harness.counts().streamFrameCalls).toBe(1);
    expect(later.details).toMatchObject({ ok: true, has_image: true });
  });

  test("falls back to Android direct take_screenshot when stream stays idle and restores pictureMissed for background reads", async () => {
    const harness = await setupAndroidSession({
      takeScreenshot: async () => ({
        answered: true,
        reply: {
          ok: true,
          capture: { mime_type: "image/png", png_base64: FALLBACK_PNG_B64 },
        },
      }),
    });
    const bgScreenshot = harness.tools.get("screenshot")!;
    const deviceScreenshot = harness.tools.get("phone_screenshot")!;

    await bgScreenshot.execute("idle-trigger", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    harness.resetCounts();

    const first = await deviceScreenshot.execute("shot-fallback-1", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    expect(harness.counts()).toEqual({ streamFrameCalls: 1, takeScreenshotCalls: 1, latestScreenshotCalls: 0 });
    expect(first.content).toContainEqual({ type: "image", data: FALLBACK_PNG_B64, mimeType: "image/png" });
    expect((first as { structuredContent?: unknown }).structuredContent).toEqual({ width: 480, height: 1000 });

    harness.resetCounts();
    const quietBg = await bgScreenshot.execute("bg-still-quiet", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    expect(harness.counts()).toEqual({ streamFrameCalls: 0, takeScreenshotCalls: 0, latestScreenshotCalls: 0 });
    expect(quietBg.details).toMatchObject({ error: true });

    harness.setTakeScreenshot(async () => ({ answered: true, reply: { ok: true, command_id: "cmd-latest" } }));
    harness.setLatestScreenshot(async () => ({
      answered: true,
      reply: {
        data: FALLBACK_PNG,
        mimeType: "image/png",
        takenAtMs: Date.now(),
      },
    }));

    const second = await deviceScreenshot.execute("shot-fallback-2", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    expect(harness.counts()).toEqual({ streamFrameCalls: 1, takeScreenshotCalls: 1, latestScreenshotCalls: 1 });
    expect(second.content).toContainEqual({ type: "image", data: FALLBACK_PNG_B64, mimeType: "image/png" });
  });

  test("throws honest frame-unavailable error when stream and fallback both fail and restores pictureMissed", async () => {
    const harness = await setupAndroidSession();
    const bgScreenshot = harness.tools.get("screenshot")!;
    const deviceScreenshot = harness.tools.get("phone_screenshot")!;

    await bgScreenshot.execute("idle-trigger", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    harness.resetCounts();

    let caught: Error | null = null;
    try {
      await deviceScreenshot.execute("shot-miss", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    } catch (error) {
      caught = error instanceof Error ? error : new Error(String(error));
    }
    expect(caught).not.toBeNull();
    expect(caught!.message).toContain("the screen's picture could not be taken: the phone did not supply a fresh frame");
    expect(caught!.message).not.toContain(TREE_READS_NO_PICTURE);
    expect(harness.counts()).toEqual({ streamFrameCalls: 1, takeScreenshotCalls: 1, latestScreenshotCalls: 0 });

    harness.resetCounts();
    await bgScreenshot.execute("bg-still-quiet", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    expect(harness.counts()).toEqual({ streamFrameCalls: 0, takeScreenshotCalls: 0, latestScreenshotCalls: 0 });
  });

  test("permanent tree mode omits phone_screenshot from registered tools and refuses direct screenshot with TREE_READS_NO_PICTURE and 0 driver calls", async () => {
    const prevTransport = completionTransport();
    const transport = createInMemoryCompletionTransport();
    const sessionId = "sess-stream-idle-perm-tree";
    const awakeableId = "awk-stream-idle-perm-tree";
    registerCompletionTransport(transport);
    try {
      const harness = await setupAndroidSession({
        readMode: "tree",
        sessionId,
        extraEnv: {
          MOBILE_USE_INTERACT_DIRECT: "1",
          MOBILE_USE_AWAKEABLE_ID: awakeableId,
        },
        takeScreenshot: async () => ({
          answered: true,
          reply: { ok: true, capture: { mime_type: "image/png", png_base64: FALLBACK_PNG_B64 } },
        }),
      });
      expect(harness.tools.get("phone_screenshot")).toBeUndefined();
      expect(harness.tools.get("screenshot")).toBeUndefined();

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

  test("post-streamPicturesGone downgrade refuses phone_screenshot with TREE_READS_NO_PICTURE and 0 driver calls", async () => {
    const harness = await setupAndroidSession({
      streamFrame: async () => ({
        answered: false,
        status: 404,
        body: "stream_lost",
        reason: "dropped",
        miss: "stream_lost",
      }),
      takeScreenshot: async () => ({
        answered: true,
        reply: { ok: true, capture: { mime_type: "image/png", png_base64: FALLBACK_PNG_B64 } },
      }),
    });
    const bgScreenshot = harness.tools.get("screenshot")!;
    const deviceScreenshot = harness.tools.get("phone_screenshot")!;

    await bgScreenshot.execute("downgrade-trigger", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX);
    expect(harness.counts().streamFrameCalls).toBe(1);
    harness.resetCounts();

    await expect(
      deviceScreenshot.execute("shot-after-gone", { progress: PROGRESS }, undefined, undefined, IMAGE_CTX),
    ).rejects.toThrow(TREE_READS_NO_PICTURE);
    expect(harness.counts()).toEqual({ streamFrameCalls: 0, takeScreenshotCalls: 0, latestScreenshotCalls: 0 });
  });
});
