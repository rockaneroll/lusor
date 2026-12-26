import { afterEach, describe, expect, test } from "bun:test";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, Model, Usage } from "@earendil-works/pi-ai/compat";
import type { DeviceDriver } from "@lusor/local/device-driver";
import {
  completionTransport,
  createInMemoryCompletionTransport,
  registerCompletionTransport,
} from "../src/completion.js";
import {
  FALLBACK_OVER_CAP_ERROR,
  modelProvider,
  registerModelProvider,
  type BalanceCheckInput,
  type ModelProvider,
  type RequestAudit,
} from "../src/model-provider.js";
import {
  createMobileUseExtension,
  poolCapMinutes,
  poolCapsFromEnv,
  poolOverage,
} from "../src/extensions/mobile-use-tools.js";
import { createRecording } from "../src/extensions/mobile-use/recording.js";
import type { MobileSession } from "../src/extensions/mobile-use/session.js";
import { createScrape } from "../src/extensions/mobile-use/scrape.js";
import { registerVideoWatch } from "../src/extensions/mobile-use/video-watch.js";
import { registerVideoReader, videoReader, type VideoReader } from "../src/video.js";
import { isFreshSinceCompaction } from "../src/session.js";

function makeUsage(totalCost: number, input = 1_000, output = 100): Usage {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: input + output,
    cost: { input: totalCost, output: 0, cacheRead: 0, cacheWrite: 0, total: totalCost },
  };
}

function makeAssistantMessage(overrides: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    role: "assistant",
    api: "openai-completions",
    provider: "primary-provider",
    model: "demo-flash",
    content: [{ type: "text", text: "ok" }],
    timestamp: 10_000,
    stopReason: "stop",
    usage: makeUsage(0.05),
    ...overrides,
  };
}

function makeModel(provider = "primary-provider", id = "demo-flash"): Model<string> {
  return {
    id,
    name: id,
    api: "openai-completions",
    provider,
    baseUrl: "https://example.invalid",
    reasoning: false,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8_192,
  };
}

function balanceOverCap(input: BalanceCheckInput): boolean {
  const share = (cost: number, cap: number) => (cost <= 0 ? 0 : cap > 0 ? cost / cap : Infinity);
  const shares = [
    share(input.standardUsd, input.standardCapUsd) + share(input.frontierUsd, input.frontierCapUsd),
    input.byokFeeCapUsd === null ? 0 : share(input.customerKeyUsd, input.byokFeeCapUsd),
    ...input.minutes.map((m) => (m.capSecs === null ? 0 : share(m.secs, m.capSecs))),
  ];
  if (input.capCredits === null || input.capCredits <= 0) return shares.reduce((sum, s) => sum + s, 0) >= 1 - 1e-9;
  return shares.reduce((sum, s) => sum + Math.ceil(s * input.capCredits! - 1e-6), 0) >= input.capCredits;
}

function makeDriver(): DeviceDriver {
  return {
    async dispatch() {
      return { answered: true, reply: { ok: true } };
    },
    async capture() {
      return { answered: true, reply: { elements: "", nodes: [], screen_dimensions: "1080x2400" } };
    },
    async shell() {
      return { answered: true, reply: { status: "sent" } };
    },
    async takeScreenshot() {
      return { answered: false, status: 503, body: "unavailable" };
    },
    async latestScreenshot() {
      return { answered: false, status: 404, body: "none" };
    },
    async streamFrame() {
      return { answered: false, status: 404, body: "no stream" };
    },
    async deviceDetails() {
      return null;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return null;
    },
    async channelShell() {
      return { answered: true, reply: { success: true, output: "" } };
    },
    async clipboard() {
      return { answered: true, reply: { ok: true } };
    },
    async startRecording() {
      return { ok: true, status: 200, reply: null };
    },
    async stopRecording() {
      return { ok: true, status: 200, reply: { status: "stopped" } };
    },
    async holdSavedFrames() {
      return { ok: true, status: 200, reply: null };
    },
    async readScreen() {
      return { answered: false, status: 501, body: "unused" };
    },
  };
}

type Handler = (...args: unknown[]) => unknown;

function makeFakePi() {
  const handlers = new Map<string, Handler[]>();
  let activeTools: string[] = ["phone_snapshot"];
  const pi = {
    on(event: string, handler: Handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {};
    },
    registerTool() {},
    appendEntry() {},
    sendMessage: async () => {},
    sendUserMessage: () => {},
    getActiveTools: () => activeTools,
    setActiveTools: (next: string[]) => { activeTools = next; },
  } as unknown as ExtensionAPI;

  async function emitInput(text: string, ctx: Record<string, unknown>) {
    let result: unknown = { action: "continue" };
    for (const handler of handlers.get("input") ?? []) {
      result = await handler({ type: "input", text, source: "user" }, ctx);
      if (result && typeof result === "object" && (result as { action?: string }).action === "handled") {
        return result;
      }
    }
    return result;
  }

  async function emit(event: string, payload: unknown, ctx: Record<string, unknown>) {
    for (const handler of handlers.get(event) ?? []) {
      await handler(payload, ctx);
    }
  }

  return { pi, handlers, emitInput, emit };
}

function makeCtx(model: Model<string>, extraModels: Model<string>[] = []) {
  let aborted = 0;
  const all = [model, ...extraModels];
  return {
    get aborted() { return aborted; },
    ctx: {
      hasUI: false,
      model,
      modelRegistry: {
        find(provider: string, id: string) {
          return all.find((candidate) => candidate.provider === provider && candidate.id === id);
        },
      },
      sessionManager: {
        getEntries: () => [],
        getHeader: () => undefined,
      },
      abort() {
        aborted++;
      },
    },
  };
}

const originalModelProvider = modelProvider();
const originalCompletionTransport = completionTransport();
const originalVideoReader = videoReader();

afterEach(() => {
  registerModelProvider(originalModelProvider);
  registerCompletionTransport(originalCompletionTransport);
  if (originalVideoReader) registerVideoReader(originalVideoReader);
});

describe("isFreshSinceCompaction", () => {
  const compactionEntry = (id: string, timestamp: string): SessionEntry => ({
    type: "compaction",
    id,
    parentId: null,
    timestamp,
    summary: "summary",
    firstKeptEntryId: "kept",
    tokensBefore: 1000,
  });

  const assistantEntry = (id: string, message: AssistantMessage): SessionEntry => ({
    type: "message",
    id,
    parentId: null,
    timestamp: new Date(message.timestamp).toISOString(),
    message,
  });

  test("handles missing branch and uncompacted branch", () => {
    const reply = makeAssistantMessage();
    expect(isFreshSinceCompaction(undefined, reply)).toBe(false);
    expect(isFreshSinceCompaction([assistantEntry("a1", reply)], reply)).toBe(true);
  });

  test("distinguishes before vs after compaction by reference and cloned context", () => {
    const keptBefore = makeAssistantMessage({ timestamp: 5_000, usage: makeUsage(0.01, 5_000, 100) });
    const freshAfter = makeAssistantMessage({ timestamp: 5_000, usage: makeUsage(0.02, 2_000, 100) });
    const branch: SessionEntry[] = [
      assistantEntry("b1", keptBefore),
      compactionEntry("c1", new Date(5_000).toISOString()),
      assistantEntry("a1", freshAfter),
    ];

    expect(isFreshSinceCompaction(branch, keptBefore)).toBe(false);
    expect(isFreshSinceCompaction(branch, freshAfter)).toBe(true);

    const clonedBefore = structuredClone(keptBefore);
    const clonedAfter = structuredClone(freshAfter);
    expect(isFreshSinceCompaction(branch, clonedBefore)).toBe(false);
    expect(isFreshSinceCompaction(branch, clonedAfter)).toBe(true);
  });

  test("breaks equal-fingerprint ties by content and fails closed on ambiguous or unpersisted ties", () => {
    const sharedUsage = makeUsage(0.03, 1_500, 80);
    const beforeReply = makeAssistantMessage({
      timestamp: 7_000,
      content: [{ type: "text", text: "before" }],
      usage: structuredClone(sharedUsage),
    });
    const afterReply = makeAssistantMessage({
      timestamp: 7_000,
      content: [{ type: "text", text: "after" }],
      usage: structuredClone(sharedUsage),
    });
    const branch: SessionEntry[] = [
      assistantEntry("b1", beforeReply),
      compactionEntry("c1", new Date(7_000).toISOString()),
      assistantEntry("a1", afterReply),
    ];

    expect(isFreshSinceCompaction(branch, structuredClone(beforeReply))).toBe(false);
    expect(isFreshSinceCompaction(branch, structuredClone(afterReply))).toBe(true);

    const identicalBranch: SessionEntry[] = [
      assistantEntry("b1", beforeReply),
      compactionEntry("c1", new Date(7_000).toISOString()),
      assistantEntry("a1", structuredClone(beforeReply)),
    ];
    expect(isFreshSinceCompaction(identicalBranch, structuredClone(beforeReply))).toBe(false);

    const unpersisted = makeAssistantMessage({ timestamp: 7_000, usage: makeUsage(0.09, 9_999, 99) });
    expect(isFreshSinceCompaction(branch, unpersisted)).toBe(false);
  });
});

describe("poolCapsFromEnv, poolOverage, and poolCapMinutes", () => {
  test("parses pool env values and computes phone and recording overages", () => {
    const raw: Record<string, string | undefined> = {
      MOBILE_USE_RECORDING_ENABLED: "true",
      MOBILE_USE_PHONE_POOL_REMAINING_SECS: "10",
      MOBILE_USE_PHONE_BALANCE_CAP_SECS: "60",
      MOBILE_USE_VIDEO_POOL_REMAINING_SECS: "5",
      MOBILE_USE_VIDEO_BALANCE_CAP_SECS: "30",
    };
    const pools = poolCapsFromEnv((key) => raw[key]);
    expect(pools).toEqual({
      recording_enabled: true,
      phone_pool_remaining_secs: 10,
      phone_balance_cap_secs: 60,
      video_pool_remaining_secs: 5,
      video_balance_cap_secs: 30,
    });

    const startedAt = Date.now() - 25_000;
    const overage = poolOverage(startedAt, pools);
    expect(overage.phoneSecs).toBeGreaterThanOrEqual(14.5);
    expect(overage.videoSecs).toBeGreaterThanOrEqual(19.5);

    const minutes = poolCapMinutes(startedAt, pools);
    expect(minutes).toHaveLength(2);
    expect(minutes[0]?.capSecs).toBe(60);
    expect(minutes[1]?.capSecs).toBe(30);

    const noRecOverage = poolOverage(startedAt, { ...pools, recording_enabled: false });
    expect(noRecOverage.videoSecs).toBe(0);
  });

  test("ignores empty, negative, or non-numeric cap values", () => {
    const raw: Record<string, string | undefined> = {
      MOBILE_USE_RECORDING_ENABLED: "0",
      MOBILE_USE_PHONE_POOL_REMAINING_SECS: "",
      MOBILE_USE_PHONE_BALANCE_CAP_SECS: "-5",
      MOBILE_USE_VIDEO_POOL_REMAINING_SECS: "NaN",
      MOBILE_USE_VIDEO_BALANCE_CAP_SECS: "0",
    };
    expect(poolCapsFromEnv((key) => raw[key])).toEqual({
      recording_enabled: false,
      phone_pool_remaining_secs: null,
      phone_balance_cap_secs: null,
      video_pool_remaining_secs: null,
      video_balance_cap_secs: 0,
    });
  });
});

describe("mobile-use extension credit-cap settlement and input gating", () => {
  function installCappedProvider(): void {
    const provider: ModelProvider = {
      ...originalModelProvider,
      keepsReportedCost: (p) => p === "metered-router",
      balanceCapReached: balanceOverCap,
    };
    registerModelProvider(provider);
  }

  test("replays startupUsage once and stops at input before startup handlers or probe judge run", async () => {
    installCappedProvider();
    const transport = createInMemoryCompletionTransport();
    registerCompletionTransport(transport);

    const { pi, emitInput } = makeFakePi();
    const requestAudit: RequestAudit = { sessionId: "sess-startup-cap" };
    let probeCalls = 0;
    const model = makeModel("metered-router", "acme/demo-flash");
    const startupEntryUsage = Object.assign(makeUsage(0.6, 4_000, 200), { provider: "metered-router" });

    const ext = createMobileUseExtension(
      {
        MOBILE_USE_PLATFORM: "android",
        MOBILE_USE_DEVICE_ID: "dev-1",
        MOBILE_USE_SESSION_ID: "sess-startup-cap",
        MOBILE_USE_AWAKEABLE_ID: "awk-startup-cap",
        MOBILE_USE_TASK: "Check settings",
        MOBILE_USE_BALANCE_CAP_USD: "0.5",
        MOBILE_USE_CREDIT_LIMIT: "1",
        MOBILE_USE_BALANCE_CAP_CREDITS: "1000",
        MOBILE_USE_DEVICELESS: "1",
      },
      {
        deviceDriver: makeDriver(),
        requestAudit,
        startupUsage: [{ usage: startupEntryUsage, model }],
        systemProbeJudge: async () => {
          probeCalls++;
          return null;
        },
      },
    );
    await ext(pi);

    expect(requestAudit.capReachedBy?.(0)).toBe(true);

    const run = makeCtx(model);
    const inputResult = await emitInput("Check settings", run.ctx);
    expect(inputResult).toEqual({ action: "handled" });
    expect(requestAudit.spendStopped).toBe(true);
    expect(probeCalls).toBe(0);
    expect(run.aborted).toBe(1);

    const outcome = await transport.wait("awk-startup-cap");
    expect(outcome.status).toBe("resolved");
    const payload = (outcome as { status: "resolved"; payload: { failure_class?: string; telemetry?: { estimated_cost_usd?: number } } }).payload;
    expect(payload.failure_class).toBe("credit_limit_reached");
    expect(payload.telemetry?.estimated_cost_usd).toBeCloseTo(0.6, 6);
  });

  test("stops at input when elapsed time crosses cap after extension init (e.g. video startup delay)", async () => {
    installCappedProvider();
    const transport = createInMemoryCompletionTransport();
    registerCompletionTransport(transport);

    const { pi, emitInput } = makeFakePi();
    const requestAudit: RequestAudit = { sessionId: "sess-video-delay" };
    let probeCalls = 0;
    let driverDetailsCalls = 0;
    const driver: DeviceDriver = {
      ...makeDriver(),
      async deviceDetails() {
        driverDetailsCalls++;
        return null;
      },
    };
    const model = makeModel();
    const openedAt = Date.now() - 40_000;

    const ext = createMobileUseExtension(
      {
        MOBILE_USE_PLATFORM: "android",
        MOBILE_USE_OWN_ANDROID: "1",
        MOBILE_USE_DEVICE_ID: "dev-2",
        MOBILE_USE_SESSION_ID: "sess-video-delay",
        MOBILE_USE_AWAKEABLE_ID: "awk-video-delay",
        MOBILE_USE_TASK: "Open settings",
        MOBILE_USE_BALANCE_CAP_USD: "1.0",
        MOBILE_USE_PHONE_POOL_REMAINING_SECS: "0",
        MOBILE_USE_PHONE_BALANCE_CAP_SECS: "30",
        MOBILE_USE_CREDIT_LIMIT: "1",
      },
      {
        deviceDriver: driver,
        requestAudit,
        sessionStartedAt: openedAt,
        systemProbeJudge: async () => {
          probeCalls++;
          return null;
        },
      },
    );
    await ext(pi);

    const run = makeCtx(model);
    const inputResult = await emitInput("Open settings", run.ctx);
    expect(inputResult).toEqual({ action: "handled" });
    expect(requestAudit.spendStopped).toBe(true);
    expect(driverDetailsCalls).toBe(0);
    expect(probeCalls).toBe(0);
    expect(run.aborted).toBe(1);
  });

  test("continues input normally when spend is below cap", async () => {
    installCappedProvider();
    const { pi, emitInput } = makeFakePi();
    const requestAudit: RequestAudit = { sessionId: "sess-under-cap" };
    const model = makeModel();

    const ext = createMobileUseExtension(
      {
        MOBILE_USE_PLATFORM: "android",
        MOBILE_USE_DEVICE_ID: "dev-under",
        MOBILE_USE_SESSION_ID: "sess-under-cap",
        MOBILE_USE_TASK: "Open settings",
        MOBILE_USE_BALANCE_CAP_USD: "1.0",
        MOBILE_USE_CREDIT_LIMIT: "1",
        MOBILE_USE_DEVICELESS: "1",
      },
      {
        deviceDriver: makeDriver(),
        requestAudit,
        startupUsage: [{ usage: makeUsage(0.1), model }],
      },
    );
    await ext(pi);

    expect(requestAudit.capReachedBy?.(0)).toBe(false);
    const run = makeCtx(model);
    const inputResult = await emitInput("Open settings", run.ctx);
    expect(inputResult).toEqual({ action: "continue" });
    expect(requestAudit.spendStopped).toBeUndefined();
    expect(run.aborted).toBe(0);
  });

  test("tracks mid-run compaction audited usage, exposes compactionExhausted, and settles failed compaction once", async () => {
    installCappedProvider();
    const transport = createInMemoryCompletionTransport();
    registerCompletionTransport(transport);

    const { pi, emit } = makeFakePi();
    const requestAudit: RequestAudit = { sessionId: "sess-mid-fail" };
    const routerModel = makeModel("metered-router", "acme/demo-flash");
    const primaryModel = makeModel("primary-provider", "demo-flash");

    const ext = createMobileUseExtension(
      {
        MOBILE_USE_PLATFORM: "android",
        MOBILE_USE_DEVICE_ID: "dev-3",
        MOBILE_USE_SESSION_ID: "sess-mid-fail",
        MOBILE_USE_AWAKEABLE_ID: "awk-mid-fail",
        MOBILE_USE_TASK: "Run task",
        MOBILE_USE_BALANCE_CAP_USD: "0.5",
        MOBILE_USE_CREDIT_LIMIT: "1",
        MOBILE_USE_DEVICELESS: "1",
      },
      { deviceDriver: makeDriver(), requestAudit },
    );
    await ext(pi);

    const run = makeCtx(primaryModel, [routerModel]);
    await emit("session_before_compact", { type: "session_before_compact" }, run.ctx);
    expect(requestAudit.compactionExhausted?.()).toBe(false);

    const part1Usage = Object.assign(makeUsage(0.55, 10_000, 500), { provider: "metered-router" });
    requestAudit.onRequestEnd?.(makeAssistantMessage({
      provider: "metered-router",
      model: "acme/demo-flash",
      usage: part1Usage,
    }));

    expect(requestAudit.compactionExhausted?.()).toBe(true);
    expect(requestAudit.capReachedBy?.(0)).toBe(true);

    await emit("session_compact_failed", { type: "session_compact_failed", reason: "threshold" }, run.ctx);
    expect(requestAudit.compactionExhausted?.()).toBe(false);
    expect(requestAudit.spendStopped).toBe(true);
    expect(run.aborted).toBe(1);

    const outcome = await transport.wait("awk-mid-fail");
    expect(outcome.status).toBe("resolved");
    const payload = (outcome as { status: "resolved"; payload: { failure_class?: string; telemetry?: { estimated_cost_usd?: number } } }).payload;
    expect(payload.failure_class).toBe("credit_limit_reached");
    expect(payload.telemetry?.estimated_cost_usd).toBeCloseTo(0.55, 6);
  });

  test("prefers audited provider-reported compaction usage over stripped compactionEntry usage without double-counting", async () => {
    installCappedProvider();
    const transport = createInMemoryCompletionTransport();
    registerCompletionTransport(transport);

    const { pi, emit } = makeFakePi();
    const requestAudit: RequestAudit = { sessionId: "sess-mid-ok" };
    const routerModel = makeModel("metered-router", "acme/demo-flash");
    const primaryModel = makeModel("primary-provider", "demo-flash");

    const ext = createMobileUseExtension(
      {
        MOBILE_USE_PLATFORM: "android",
        MOBILE_USE_DEVICE_ID: "dev-4",
        MOBILE_USE_SESSION_ID: "sess-mid-ok",
        MOBILE_USE_AWAKEABLE_ID: "awk-mid-ok",
        MOBILE_USE_TASK: "Run task",
        MOBILE_USE_BALANCE_CAP_USD: "0.4",
        MOBILE_USE_CREDIT_LIMIT: "1",
        MOBILE_USE_DEVICELESS: "1",
      },
      { deviceDriver: makeDriver(), requestAudit },
    );
    await ext(pi);

    const run = makeCtx(primaryModel, [routerModel]);
    await emit("session_before_compact", { type: "session_before_compact" }, run.ctx);

    const auditedPart = Object.assign(makeUsage(0.42, 8_000, 400), { provider: "metered-router" });
    requestAudit.onRequestEnd?.(makeAssistantMessage({
      provider: "metered-router",
      model: "acme/demo-flash",
      usage: auditedPart,
    }));

    const strippedUsage = makeUsage(0.11, 8_000, 400);
    await emit("session_compact", {
      type: "session_compact",
      reason: "threshold",
      compactionEntry: { usage: strippedUsage },
    }, run.ctx);

    expect(requestAudit.spendStopped).toBe(true);
    expect(run.aborted).toBe(1);

    const outcome = await transport.wait("awk-mid-ok");
    expect(outcome.status).toBe("resolved");
    const payload = (outcome as { status: "resolved"; payload: { telemetry?: { estimated_cost_usd?: number } } }).payload;
    expect(payload.telemetry?.estimated_cost_usd).toBeCloseTo(0.42, 6);
  });

  test("stops at cap on message_end when pre-send check emits FALLBACK_OVER_CAP_ERROR", async () => {
    installCappedProvider();
    const transport = createInMemoryCompletionTransport();
    registerCompletionTransport(transport);

    const { pi, emit } = makeFakePi();
    const requestAudit: RequestAudit = { sessionId: "sess-presend-end" };
    const model = makeModel();

    const ext = createMobileUseExtension(
      {
        MOBILE_USE_PLATFORM: "android",
        MOBILE_USE_DEVICE_ID: "dev-5",
        MOBILE_USE_SESSION_ID: "sess-presend-end",
        MOBILE_USE_AWAKEABLE_ID: "awk-presend-end",
        MOBILE_USE_TASK: "Run task",
        MOBILE_USE_BALANCE_CAP_USD: "1.0",
        MOBILE_USE_CREDIT_LIMIT: "1",
        MOBILE_USE_DEVICELESS: "1",
      },
      { deviceDriver: makeDriver(), requestAudit },
    );
    await ext(pi);

    const run = makeCtx(model);
    await emit("message_end", {
      type: "message_end",
      message: makeAssistantMessage({
        stopReason: "error",
        errorMessage: FALLBACK_OVER_CAP_ERROR,
        usage: makeUsage(0, 0, 0),
      }),
    }, run.ctx);

    expect(requestAudit.spendStopped).toBe(true);
    expect(run.aborted).toBe(1);
    const outcome = await transport.wait("awk-presend-end");
    expect(outcome.status).toBe("resolved");
    const payload = (outcome as { status: "resolved"; payload: { failure_class?: string } }).payload;
    expect(payload.failure_class).toBe("credit_limit_reached");
  });
});

describe("separate recordingStartedAt vs sessionStartedAt clock", () => {
  test("createRecording anchors recordingBudgetDeadlineMs on recordingStartedAt while keeping earlier sessionStartedAt", () => {
    const openedAt = Date.now() - 90_000;
    const before = Date.now();
    const rec = createRecording({
      openedAt,
      config: {
        recording_max_duration_secs: 300,
        recording_reserved_seconds: 0,
        recording_enabled: true,
        device_id: "dev-rec",
        session_id: "sess-rec",
        execution_id: "exec-rec",
        park_recording_on_complete: false,
      },
      driver: makeDriver(),
      console: { info: () => {}, warn: () => {}, error: () => {} },
      writeEvent: () => {},
      releasePendingRecordingReservation: async () => {},
    } as unknown as MobileSession);
    const after = Date.now();

    expect(rec.sessionStartedAt).toBe(openedAt);
    expect(rec.recordingStartedAt).toBeGreaterThanOrEqual(before);
    expect(rec.recordingStartedAt).toBeLessThanOrEqual(after);
    expect(rec.recordingBudgetDeadlineMs).toBe(rec.recordingStartedAt + 300_000);
    expect(rec.recordingBudgetDeadlineMs - openedAt).toBeGreaterThanOrEqual(389_000);
  });

  test("createScrape passes recordingStartedAt (not earlier sessionStartedAt) as video origin", async () => {
    const capturedOpts: Array<{ origin: number; deadline: number }> = [];
    const mockVideo: VideoReader = {
      configProblem: () => null,
      async runVideoScrape(_spec, _io, opts) {
        capturedOpts.push({ origin: opts.origin, deadline: opts.deadline });
        return { title: "feed", app: "com.zhiliaoapp.musically", screensRead: 1, reachedEnd: true, tabs: [], moves: [], videos: [] };
      },
      async watchCurrentVideo(_spec, _io, opts) {
        capturedOpts.push({ origin: opts.origin, deadline: opts.deadline });
        return { title: "clip", app: "com.zhiliaoapp.musically", screensRead: 1, reachedEnd: true, tabs: [], moves: [], videos: [] };
      },
      async cutClip() {
        throw new Error("unused");
      },
      async readClip() {
        throw new Error("unused");
      },
      async readComments() {
        return [];
      },
      async pictureThumb() {
        return new Uint8Array();
      },
    };
    registerVideoReader(mockVideo);

    const sessionStartedAt = Date.now() - 120_000;
    const recordingStartedAt = Date.now();
    const recordingBudgetDeadlineMs = recordingStartedAt + 600_000;

    const scrape = createScrape({
      driver: makeDriver(),
      config: {
        platform: "android",
        device_api_url: "http://127.0.0.1:3000",
        device_id: "dev-vid",
        session_id: "sess-vid",
        halt_on_interruption: false,
        fresh_launch: false,
      },
      egress: { project: <T,>(v: T) => v },
      scrapeStreamStop: new AbortController(),
      scrapeSpec: null,
      stopForStream: () => {},
      crawlSpec: null,
      videoCrawl: null,
      console: { info: () => {}, warn: () => {}, error: () => {} },
      extractState: { extractions: [], schema: undefined, summary: undefined, tableTitle: undefined, answer: undefined, outputMode: "unofficial" },
      settleMechanical: async () => {},
      systemScrape: null,
      readMode: "hybrid",
      byokVision: false,
      byokScreen: false,
      onJudgeUsage: () => {},
      enqueueEventWrite: () => {},
      EVENT_INSERT_TIMEOUT_MS: 5_000,
      sessionStartedAt,
      recordingStartedAt,
      recordingBudgetDeadlineMs,
      appMap: { noteScreen: () => {}, noteTransition: () => {}, payload: () => ({}) },
      readPolicy: { ask: async () => ({ package: "com.zhiliaoapp.musically" }) },
      sessionCheckerProblem: () => null,
      jevAskEgress: async () => ({}),
      screenshotsBlocked: () => false,
      egressDeep: <T,>(v: T) => v,
      egressText: (t: string) => t,
      knownApp: () => "com.zhiliaoapp.musically",
      extract: async () => null,
      screenshotExposureError: "blocked",
      stopSignal: undefined,
      interactTurn: { formats: ["video"], video: {} },
      turnReader: {
        size: () => ({ width: 411, height: 915 }),
        read: async () => ({ title: "", app: "com.zhiliaoapp.musically", lines: [], icons: [] }),
        cancel: () => {},
      },
      NO_SCREEN_READER: "no screen reader",
      deviceProfile: async () => ({}),
      interactEngine: {
        screenshot: async () => ({ data: "", mimeType: "image/png" }),
        dispatch: async () => ({ ok: true }),
      },
      keepMapShot: () => null,
      keepMapShotUploaded: async () => null,
    } as unknown as MobileSession);

    await scrape.readTurnDocument(["video"]);
    expect(capturedOpts).toHaveLength(1);
    expect(capturedOpts[0]).toEqual({
      origin: recordingStartedAt,
      deadline: recordingBudgetDeadlineMs,
    });
    expect(capturedOpts[0]!.origin).not.toBe(sessionStartedAt);
  });

  test("registerVideoWatch passes recordingStartedAt as clip origin while keeping sessionStartedAt for spend checks", async () => {
    const balanceChecks: BalanceCheckInput[] = [];
    registerModelProvider({
      ...originalModelProvider,
      balanceCapReached(input) {
        balanceChecks.push(input);
        return balanceOverCap(input);
      },
    });

    const capturedOpts: Array<{ origin: number; deadline: number }> = [];
    const mockVideo: VideoReader = {
      configProblem: () => null,
      async runVideoScrape() {
        throw new Error("unused");
      },
      async watchCurrentVideo(_spec, _io, opts) {
        capturedOpts.push({ origin: opts.origin, deadline: opts.deadline });
        return {
          title: "clip",
          app: "com.zhiliaoapp.musically",
          screensRead: 1,
          reachedEnd: true,
          tabs: [],
          moves: [],
          watchEnd: "loop",
          videoSecondsWatched: 4,
          videos: [{
            index: 0,
            handle: "",
            caption: "",
            likes: "",
            comments: "",
            startMs: 0,
            endMs: 4_000,
            scenes: ["intro"],
            onScreenText: [],
            topComments: [],
          }],
        };
      },
      async cutClip() {
        throw new Error("unused");
      },
      async readClip() {
        throw new Error("unused");
      },
      async readComments() {
        return [];
      },
      async pictureThumb() {
        return new Uint8Array();
      },
    };
    registerVideoReader(mockVideo);

    const buildWatchTool = (phoneBalanceCapSecs: number, recordingMaxSecs = 120) => {
      const sessionStartedAt = Date.now() - 120_000;
      const recordingStartedAt = Date.now();
      const recordingBudgetDeadlineMs = recordingStartedAt + recordingMaxSecs * 1_000;
      let executeTool: ((id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{
        details?: Record<string, unknown>;
      }>) | undefined;

      const registered = registerVideoWatch({
        config: {
          deviceless: false,
          platform: "android",
          device_api_url: "http://127.0.0.1:3000",
          device_id: "dev-watch",
          session_id: "sess-watch",
          balance_cap_usd: 1.0,
          frontier_balance_cap_usd: 1.0,
          byok_fee_balance_cap_usd: null,
          phone_pool_remaining_secs: 0,
          phone_balance_cap_secs: phoneBalanceCapSecs,
          recording_enabled: true,
          video_pool_remaining_secs: 0,
          video_balance_cap_secs: phoneBalanceCapSecs,
          balance_cap_credits: null,
          credit_limit: true,
          max_session_cost: 0,
        },
        readMode: "hybrid",
        byokVision: false,
        pictureReader: {
          size: () => ({ width: 411, height: 915 }),
          read: async () => ({ title: "", app: "com.zhiliaoapp.musically", lines: [], icons: [] }),
          cancel: () => {},
        },
        deviceDriver: undefined,
        registerToolMU(def: { name: string; execute: typeof executeTool }) {
          if (def.name === "watch_video") executeTool = def.execute;
        },
        processProgressField: async () => {},
        screenshotsBlocked: () => false,
        screenshotExposureResult: () => ({ content: [{ type: "text", text: "blocked" }], details: { error: true } }),
        readPolicy: { base: "hybrid", ask: async () => ({ package: "com.zhiliaoapp.musically" }) },
        knownApp: () => "com.zhiliaoapp.musically",
        onJudgeUsage: () => {},
        recordingStartedAt,
        sessionStartedAt,
        recordingBudgetDeadlineMs,
        stopSignal: undefined,
        egress: { project: <T,>(v: T) => v },
        console: { info: () => {}, warn: () => {}, error: () => {} },
        requestAudit: undefined,
        estimatedCostUsd: 0,
        frontierCostUsd: 0,
        customerKeyCostUsd: 0,
        spendCapStopped: false,
        picturesGone: false,
        streamStop: null,
        NO_SCREEN_READER: "no screen reader",
        interactEngine: undefined,
        videoIo: () => ({
          read: async () => ({ title: "", app: "com.zhiliaoapp.musically", lines: [], icons: [] }),
          clip: async () => { throw new Error("unused"); },
          readClip: async () => { throw new Error("unused"); },
          frameThumb: async () => new Uint8Array(),
        }),
      } as unknown as MobileSession);

      expect(registered).toBe(true);
      expect(executeTool).toBeDefined();
      return { executeTool: executeTool!, sessionStartedAt, recordingStartedAt, recordingBudgetDeadlineMs };
    };

    const underCap = buildWatchTool(600, 120);
    const okResult = await underCap.executeTool("tc-1", { maxSeconds: 300 });
    expect(okResult.details?.ok).toBe(true);
    expect(capturedOpts).toHaveLength(1);
    expect(capturedOpts[0]).toEqual({
      origin: underCap.recordingStartedAt,
      deadline: underCap.recordingBudgetDeadlineMs,
    });
    expect(capturedOpts[0]!.origin).not.toBe(underCap.sessionStartedAt);
    expect(balanceChecks).toHaveLength(1);
    expect(balanceChecks[0]!.minutes[0]!.secs).toBeGreaterThanOrEqual(119);
    expect(balanceChecks[0]!.minutes[1]!.secs).toBeGreaterThanOrEqual(119);

    const overCap = buildWatchTool(60, 120);
    const stopResult = await overCap.executeTool("tc-2", { maxSeconds: 300 });
    expect(stopResult.details).toEqual({ error: true, reason: "credit_limit_reached" });
    expect(capturedOpts).toHaveLength(1);
  });
});
