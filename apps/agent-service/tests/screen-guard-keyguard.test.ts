import { describe, expect, test } from "bun:test";
import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { StructuredNode } from "@lusor/format";
import type { JevAnswer, JevImage } from "@lusor/local/checker";
import type {
  DeviceDetails,
  FrameOutcome,
  ScreenshotOutcome,
  StreamFrameRequest,
  VerbOutcome,
} from "@lusor/local/device-driver";
import type { ReadMode } from "@lusor/local/read-gate";
import type { PresenceDriver } from "../src/device-driver-factory.js";
import { isAndroidOcrScreenBlocked } from "../src/extensions/mobile-use/screen.js";
import { createMobileUseExtension, type MobileSession } from "../src/extensions/mobile-use/session.js";
import { registerStartup } from "../src/extensions/mobile-use/startup.js";
import {
  ANDROID_LOCK_CHECK,
  createGuardedScreenDriver,
  deviceLockStateFromDetails,
  nodesHaveSystemUi,
  parseAndroidLockScreenAnswer,
  PHONE_LOCKED,
  startupLockDecision,
  SYSTEM_UI,
  type AndroidLockJudgment,
  type ScreenGuardConfig,
} from "../src/screen-guard.js";

const UNLOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: false,
  screen_lock_state: "unlocked",
  device_info: { screen_lock_events: true },
};

const LOCKED_DETAILS: DeviceDetails = {
  status: "connected",
  locked: true,
  screen_lock_state: "locked",
  device_info: { screen_lock_events: true },
};

const UNKNOWN_LOCK_DETAILS: DeviceDetails = {
  status: "connected",
  locked: false,
  screen_lock_state: "unknown",
  device_info: { screen_lock_events: true },
};

const DISCONNECTED_DETAILS: DeviceDetails = {
  status: "disconnected",
  locked: false,
  screen_lock_state: "unlocked",
  device_info: { screen_lock_events: true },
};

const NO_EVENTS_DETAILS: DeviceDetails = {
  status: "connected",
  locked: false,
  screen_lock_state: "unlocked",
  device_info: {},
};

const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAMPLE_PNG_B64 = Buffer.from(SAMPLE_PNG).toString("base64");

function makeNode(
  resourceId: string | null,
  visibilityPct = 100,
  packageName?: string | null,
): StructuredNode & { package_name?: string | null } {
  return {
    stable_id: resourceId ?? "node",
    class_name: "android.view.View",
    resource_id: resourceId,
    text: null,
    content_desc: null,
    depth: 0,
    visibility_pct: visibilityPct,
    bounds: { left: 0, top: 0, right: 100, bottom: 100 },
    flags: {},
    ...(packageName !== undefined ? { package_name: packageName } : {}),
  } as StructuredNode & { package_name?: string | null };
}

interface HarnessOptions {
  deviceDetails?: DeviceDetails | null | (() => Promise<DeviceDetails | null>);
  deviceShell?: boolean;
  foreground?: string;
  baseReadMode?: ReadMode;
  isCurrentScreenSystemUi?: boolean;
  canJudgeLockScreen?: () => boolean;
  screenshotsBlocked?: boolean;
  streamFrame?: FrameOutcome | ((req: StreamFrameRequest) => Promise<FrameOutcome>);
  takeScreenshot?: ScreenshotOutcome | (() => Promise<ScreenshotOutcome>);
  latestScreenshot?: FrameOutcome | (() => Promise<FrameOutcome>);
  judgeLockScreen?: ((shot: JevImage, signal?: AbortSignal) => Promise<AndroidLockJudgment>) | null;
}

function makeGuardHarness(opts: HarnessOptions = {}) {
  let captureCalls = 0;
  let deviceDetailsCalls = 0;
  let dispatchCalls = 0;
  let streamFrameCalls = 0;
  let takeScreenshotCalls = 0;
  let latestScreenshotCalls = 0;
  let jevCalls = 0;
  const streamRequests: StreamFrameRequest[] = [];
  const judgedShots: JevImage[] = [];

  const raw: PresenceDriver = {
    async dispatch(): Promise<VerbOutcome> {
      dispatchCalls++;
      return { answered: true, reply: { ok: true } };
    },
    async capture() {
      captureCalls++;
      return { answered: true, reply: { nodes: [makeNode("com.example.app:id/root")] } };
    },
    async shell() {
      return { answered: true, reply: { status: "ok" } };
    },
    async takeScreenshot(): Promise<ScreenshotOutcome> {
      takeScreenshotCalls++;
      if (typeof opts.takeScreenshot === "function") return opts.takeScreenshot();
      return opts.takeScreenshot ?? { answered: false, status: 503, body: "unavailable" };
    },
    async latestScreenshot(): Promise<FrameOutcome> {
      latestScreenshotCalls++;
      if (typeof opts.latestScreenshot === "function") return opts.latestScreenshot();
      return opts.latestScreenshot ?? { answered: false, status: 404, body: "none" };
    },
    async streamFrame(request): Promise<FrameOutcome> {
      streamFrameCalls++;
      streamRequests.push(request);
      if (typeof opts.streamFrame === "function") return opts.streamFrame(request);
      return (
        opts.streamFrame ?? {
          answered: true,
          reply: { data: SAMPLE_PNG, mimeType: "image/png", takenAtMs: Date.now() },
        }
      );
    },
    async deviceDetails() {
      deviceDetailsCalls++;
      if (typeof opts.deviceDetails === "function") return opts.deviceDetails();
      return opts.deviceDetails === undefined ? UNLOCKED_DETAILS : opts.deviceDetails;
    },
    async vaultCapability() {
      return null;
    },
    async foregroundApp() {
      return opts.foreground ? { bundleId: opts.foreground, name: opts.foreground } : null;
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

  const judgeFn =
    opts.judgeLockScreen === null
      ? undefined
      : async (shot: JevImage, signal?: AbortSignal): Promise<AndroidLockJudgment> => {
          jevCalls++;
          judgedShots.push(shot);
          if (opts.judgeLockScreen) return opts.judgeLockScreen(shot, signal);
          return "unlocked";
        };

  const cfg: ScreenGuardConfig = {
    platform: "android",
    sessionId: "sess-lock-check-test",
    ownAndroid: true,
    deviceShell: opts.deviceShell ?? true,
    mechanicalRun: false,
    byokVision: false,
    byokScreen: false,
    readModeFor: () => opts.baseReadMode ?? "hybrid",
    baseReadMode: () => opts.baseReadMode ?? "hybrid",
    onRead: () => undefined,
    screenshotsBlocked: () => opts.screenshotsBlocked ?? false,
    isCurrentScreenSystemUi: () => opts.isCurrentScreenSystemUi ?? false,
    ...(opts.canJudgeLockScreen ? { canJudgeLockScreen: opts.canJudgeLockScreen } : {}),
    ...(judgeFn ? { judgeLockScreen: judgeFn } : {}),
    foregroundNow: async () => opts.foreground ?? "",
    askForeground: async () => (opts.foreground ? { bundleId: opts.foreground, name: opts.foreground } : null),
    knownApp: () => "com.example.app",
    hasTaskApp: () => true,
    maybeAcceptTaskStartApp: () => undefined,
    reopenApp: () => "com.example.app",
    sendGateActive: () => false,
    currentToolCallId: () => undefined,
    sendLike: () => null,
    refuseByokSend: async () => "",
    hostedSendGate: async () => null,
    noteDeviceAnswer: () => undefined,
  };

  return {
    driver: createGuardedScreenDriver(raw, cfg),
    counts: () => ({
      captureCalls,
      deviceDetailsCalls,
      dispatchCalls,
      streamFrameCalls,
      takeScreenshotCalls,
      latestScreenshotCalls,
      jevCalls,
    }),
    streamRequests,
    judgedShots,
  };
}

describe("parseAndroidLockScreenAnswer", () => {
  test("defines ANDROID_LOCK_CHECK choice question with lock_screen and unlocked criteria", () => {
    expect(ANDROID_LOCK_CHECK.type).toBe("choice");
    if (ANDROID_LOCK_CHECK.type === "choice") {
      expect(ANDROID_LOCK_CHECK.instructions).toContain("`screen`");
      expect(typeof ANDROID_LOCK_CHECK.criteria.lock_screen).toBe("string");
      expect(typeof ANDROID_LOCK_CHECK.criteria.unlocked).toBe("string");
    }
  });

  test("returns unlocked only when choice is unlocked with probability >= 0.5 and lock_screen <= 0.5", () => {
    expect(
      parseAndroidLockScreenAnswer({
        screen: { choice: "unlocked", probabilities: { unlocked: 0.94, lock_screen: 0.06 } },
      }),
    ).toBe("unlocked");
    expect(
      parseAndroidLockScreenAnswer({
        screen: { choice: "unlocked", probabilities: { unlocked: 0.5, lock_screen: 0.5 } },
      }),
    ).toBe("unlocked");
    expect(parseAndroidLockScreenAnswer({ screen: { choice: "unlocked", confidence: 0.85 } })).toBe("unlocked");
  });

  test("returns locked whenever choice is lock_screen", () => {
    expect(
      parseAndroidLockScreenAnswer({
        screen: { choice: "lock_screen", probabilities: { lock_screen: 0.91, unlocked: 0.09 } },
      }),
    ).toBe("locked");
    expect(parseAndroidLockScreenAnswer({ screen: { choice: "lock_screen", confidence: 0.3 } })).toBe("locked");
  });

  test("fails closed to uncertain on low confidence, contradictory probabilities, missing fields, or non-finite values", () => {
    const cases: Array<Record<string, JevAnswer>> = [
      {},
      { screen: {} },
      { screen: { choice: "unlocked" } },
      { screen: { choice: "unlocked", probabilities: { unlocked: 0.49, lock_screen: 0.51 } } },
      { screen: { choice: "unlocked", confidence: 0.45 } },
      { screen: { choice: "unlocked", probabilities: { unlocked: 0.7, lock_screen: 0.6 } } },
      { screen: { choice: "unlocked", probabilities: { unlocked: Number.NaN, lock_screen: 0 } } },
      { screen: { choice: "unlocked", probabilities: { unlocked: 0.9, lock_screen: Number.NaN } } },
      { screen: { choice: "unlocked", confidence: Number.POSITIVE_INFINITY } },
      { screen: { choice: "other", confidence: 0.99 } },
    ];
    for (const answers of cases) {
      expect(parseAndroidLockScreenAnswer(answers)).toBe("uncertain");
    }
  });
});

describe("nodesHaveSystemUi", () => {
  test("detects visible SystemUI package_name or resource_id prefix and ignores invisible or app nodes", () => {
    expect(nodesHaveSystemUi([])).toBe(false);
    expect(nodesHaveSystemUi([makeNode("com.tencent.mm:id/chat_list", 100, "com.tencent.mm")])).toBe(false);
    expect(nodesHaveSystemUi([makeNode("com.android.systemui:id/clock", 100)])).toBe(true);
    expect(nodesHaveSystemUi([makeNode(null, 100, SYSTEM_UI)])).toBe(true);
    expect(nodesHaveSystemUi([makeNode("com.android.systemui:id/clock", 0, SYSTEM_UI)])).toBe(false);
    expect(nodesHaveSystemUi([makeNode("com.android.systemui.fake:id/view", 100, "com.android.systemui.fake")])).toBe(false);
  });
});

describe("deviceLockStateFromDetails and startupLockDecision", () => {
  test("maps strict authoritative OS lock state from device details", () => {
    expect(deviceLockStateFromDetails(UNLOCKED_DETAILS)).toBe("unlocked");
    expect(deviceLockStateFromDetails(LOCKED_DETAILS)).toBe("locked");
    expect(
      deviceLockStateFromDetails({
        status: "connected",
        locked: true,
        screen_lock_state: "unlocked",
        device_info: { screen_lock_events: true },
      }),
    ).toBe("locked");
    expect(
      deviceLockStateFromDetails({
        status: "connected",
        locked: false,
        screen_lock_state: "locked",
        device_info: { screen_lock_events: true },
      }),
    ).toBe("locked");
    expect(deviceLockStateFromDetails(UNKNOWN_LOCK_DETAILS)).toBe("uncertain");
    expect(deviceLockStateFromDetails(DISCONNECTED_DETAILS)).toBe("uncertain");
    expect(deviceLockStateFromDetails(NO_EVENTS_DETAILS)).toBe("uncertain");
    expect(deviceLockStateFromDetails(null)).toBe("uncertain");
  });

  test("evaluates startupLockDecision cleanly", () => {
    expect(startupLockDecision(LOCKED_DETAILS)).toBe("locked");
    expect(startupLockDecision({ locked: true })).toBe("locked");
    expect(startupLockDecision({ screen_lock_state: "locked", locked: false })).toBe("locked");
    expect(startupLockDecision(UNLOCKED_DETAILS)).toBe("unlocked");
    expect(startupLockDecision(UNKNOWN_LOCK_DETAILS)).toBe("ambiguous");
    expect(startupLockDecision(DISCONNECTED_DETAILS)).toBe("ambiguous");
    expect(startupLockDecision(NO_EVENTS_DETAILS)).toBe("ambiguous");
    expect(startupLockDecision(null)).toBe("ambiguous");
  });
});

describe("guardedScreenAction lock-screen guard", () => {
  test("allows shell-backed normal app actions with 0 deviceDetails, 0 captures, 0 screenshots, and 0 checker calls", async () => {
    const { driver, counts } = makeGuardHarness({
      deviceShell: true,
      foreground: "com.tencent.mm",
      isCurrentScreenSystemUi: false,
    });

    const res = await driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 100, y: 200 } });
    expect(res.guarded).toBe(true);
    expect(counts()).toEqual({
      captureCalls: 0,
      deviceDetailsCalls: 0,
      dispatchCalls: 1,
      streamFrameCalls: 0,
      takeScreenshotCalls: 0,
      latestScreenshotCalls: 0,
      jevCalls: 0,
    });
  });

  test("allows Basic-mode unlocked non-SystemUI actions with 0 captures, 0 screenshots, and 0 checker calls", async () => {
    const { driver, counts } = makeGuardHarness({
      deviceShell: false,
      deviceDetails: UNLOCKED_DETAILS,
      isCurrentScreenSystemUi: false,
    });

    const res = await driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 50, y: 50 } });
    expect(res.guarded).toBe(true);
    expect(counts()).toEqual({
      captureCalls: 0,
      deviceDetailsCalls: 1,
      dispatchCalls: 1,
      streamFrameCalls: 0,
      takeScreenshotCalls: 0,
      latestScreenshotCalls: 0,
      jevCalls: 0,
    });
  });

  test("refuses immediately when OS reports locked with 0 screenshots and 0 checker calls", async () => {
    for (const opts of [
      { deviceShell: false, deviceDetails: LOCKED_DETAILS, isCurrentScreenSystemUi: false },
      { deviceShell: true, foreground: SYSTEM_UI, deviceDetails: LOCKED_DETAILS, isCurrentScreenSystemUi: true },
    ]) {
      const { driver, counts } = makeGuardHarness(opts);
      const res = await driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 10, y: 10 } });
      expect(res.guarded).toBe(false);
      if (!res.guarded) expect(res.refused).toBe(PHONE_LOCKED);
      expect(counts()).toEqual({
        captureCalls: 0,
        deviceDetailsCalls: 1,
        dispatchCalls: 0,
        streamFrameCalls: 0,
        takeScreenshotCalls: 0,
        latestScreenshotCalls: 0,
        jevCalls: 0,
      });
    }
  });

  test("asks screen checker on unlocked SystemUI screens (shade/Quick Settings) and allows unlocked while refusing locked/uncertain", async () => {
    const allowed = makeGuardHarness({
      deviceShell: true,
      foreground: SYSTEM_UI,
      deviceDetails: UNLOCKED_DETAILS,
      isCurrentScreenSystemUi: true,
      judgeLockScreen: async () => "unlocked",
    });
    const okRes = await allowed.driver.guardedScreenAction({ kind: "dispatch", verb: "swipe", params: { x1: 1, y1: 2, x2: 3, y2: 4 } });
    expect(okRes.guarded).toBe(true);
    expect(allowed.counts()).toEqual({
      captureCalls: 0,
      deviceDetailsCalls: 1,
      dispatchCalls: 1,
      streamFrameCalls: 1,
      takeScreenshotCalls: 0,
      latestScreenshotCalls: 0,
      jevCalls: 1,
    });
    expect(allowed.streamRequests[0]).toEqual({
      sessionId: "sess-lock-check-test",
      maxAgeMs: 500,
      settle: false,
    });

    for (const verdict of ["locked", "uncertain"] as const) {
      const blocked = makeGuardHarness({
        deviceShell: false,
        deviceDetails: UNLOCKED_DETAILS,
        isCurrentScreenSystemUi: true,
        judgeLockScreen: async () => verdict,
      });
      const res = await blocked.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 10, y: 10 } });
      expect(res.guarded).toBe(false);
      if (!res.guarded) expect(res.refused).toBe(PHONE_LOCKED);
      expect(blocked.counts().jevCalls).toBe(1);
      expect(blocked.counts().dispatchCalls).toBe(0);
    }
  });

  test("asks screen checker when deviceLock is uncertain and fails closed on locked, uncertain, error, screenshotsBlocked, or missing checker", async () => {
    const uncertainDetails: Array<DeviceDetails | null> = [
      NO_EVENTS_DETAILS,
      DISCONNECTED_DETAILS,
      UNKNOWN_LOCK_DETAILS,
      null,
    ];
    for (const details of uncertainDetails) {
      const ok = makeGuardHarness({
        deviceShell: false,
        deviceDetails: details,
        judgeLockScreen: async () => "unlocked",
      });
      const okRes = await ok.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
      expect(okRes.guarded).toBe(true);
      expect(ok.counts().jevCalls).toBe(1);

      const locked = makeGuardHarness({
        deviceShell: false,
        deviceDetails: details,
        judgeLockScreen: async () => "locked",
      });
      const lockedRes = await locked.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
      expect(lockedRes.guarded).toBe(false);
      if (!lockedRes.guarded) expect(lockedRes.refused).toBe(PHONE_LOCKED);
    }

    const errored = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      judgeLockScreen: async () => {
        throw new Error("checker down");
      },
    });
    const errRes = await errored.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
    expect(errRes.guarded).toBe(false);
    if (!errRes.guarded) expect(errRes.refused).toBe(PHONE_LOCKED);

    const blockedShots = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      screenshotsBlocked: true,
      judgeLockScreen: async () => "unlocked",
    });
    const blockedRes = await blockedShots.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
    expect(blockedRes.guarded).toBe(false);
    if (!blockedRes.guarded) expect(blockedRes.refused).toBe(PHONE_LOCKED);
    expect(blockedShots.counts().streamFrameCalls).toBe(0);
    expect(blockedShots.counts().takeScreenshotCalls).toBe(0);
    expect(blockedShots.counts().jevCalls).toBe(0);

    const noJev = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      judgeLockScreen: null,
    });
    const noJevRes = await noJev.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
    expect(noJevRes.guarded).toBe(false);
    if (!noJevRes.guarded) expect(noJevRes.refused).toBe(PHONE_LOCKED);
    expect(noJev.counts().streamFrameCalls).toBe(0);
    expect(noJev.counts().takeScreenshotCalls).toBe(0);
  });

  test("does not take shell fast path when resumed app sits behind a SystemUI overlay", async () => {
    const lockedOs = makeGuardHarness({
      deviceShell: true,
      foreground: "com.tencent.mm",
      deviceDetails: LOCKED_DETAILS,
      isCurrentScreenSystemUi: true,
      judgeLockScreen: async () => "unlocked",
    });
    const lockedOsRes = await lockedOs.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 100, y: 200 },
    });
    expect(lockedOsRes.guarded).toBe(false);
    if (!lockedOsRes.guarded) expect(lockedOsRes.refused).toBe(PHONE_LOCKED);
    expect(lockedOs.counts()).toEqual({
      captureCalls: 0,
      deviceDetailsCalls: 1,
      dispatchCalls: 0,
      streamFrameCalls: 0,
      takeScreenshotCalls: 0,
      latestScreenshotCalls: 0,
      jevCalls: 0,
    });

    const allowed = makeGuardHarness({
      deviceShell: true,
      foreground: "com.tencent.mm",
      deviceDetails: UNLOCKED_DETAILS,
      isCurrentScreenSystemUi: true,
      judgeLockScreen: async () => "unlocked",
    });
    const okRes = await allowed.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 100, y: 200 },
    });
    expect(okRes.guarded).toBe(true);
    expect(allowed.counts().deviceDetailsCalls).toBe(1);
    expect(allowed.counts().jevCalls).toBe(1);
    expect(allowed.counts().dispatchCalls).toBe(1);

    for (const verdict of ["locked", "uncertain"] as const) {
      const blocked = makeGuardHarness({
        deviceShell: true,
        foreground: "com.tencent.mm",
        deviceDetails: UNLOCKED_DETAILS,
        isCurrentScreenSystemUi: true,
        judgeLockScreen: async () => verdict,
      });
      const res = await blocked.driver.guardedScreenAction({
        kind: "dispatch",
        verb: "tap",
        params: { x: 100, y: 200 },
      });
      expect(res.guarded).toBe(false);
      if (!res.guarded) expect(res.refused).toBe(PHONE_LOCKED);
      expect(blocked.counts().deviceDetailsCalls).toBe(1);
      expect(blocked.counts().jevCalls).toBe(1);
      expect(blocked.counts().dispatchCalls).toBe(0);
    }
  });

  test("refuses without taking screenshots in tree-only mode or when canJudgeLockScreen returns false", async () => {
    for (const opts of [
      {
        deviceShell: false,
        deviceDetails: NO_EVENTS_DETAILS,
        baseReadMode: "tree" as const,
        judgeLockScreen: async () => "unlocked" as const,
      },
      {
        deviceShell: true,
        foreground: SYSTEM_UI,
        deviceDetails: UNLOCKED_DETAILS,
        isCurrentScreenSystemUi: true,
        baseReadMode: "tree" as const,
        judgeLockScreen: async () => "unlocked" as const,
      },
      {
        deviceShell: false,
        deviceDetails: NO_EVENTS_DETAILS,
        baseReadMode: "hybrid" as const,
        canJudgeLockScreen: () => false,
        judgeLockScreen: async () => "unlocked" as const,
      },
    ]) {
      const { driver, counts } = makeGuardHarness(opts);
      const res = await driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 10, y: 10 } });
      expect(res.guarded).toBe(false);
      if (!res.guarded) expect(res.refused).toBe(PHONE_LOCKED);
      expect(counts().streamFrameCalls).toBe(0);
      expect(counts().takeScreenshotCalls).toBe(0);
      expect(counts().latestScreenshotCalls).toBe(0);
      expect(counts().jevCalls).toBe(0);
      expect(counts().dispatchCalls).toBe(0);
    }
  });

  test("asks screen checker when deviceShell is true and foreground is empty even if OS reports unlocked", async () => {
    const { driver, counts } = makeGuardHarness({
      deviceShell: true,
      foreground: "",
      deviceDetails: UNLOCKED_DETAILS,
      isCurrentScreenSystemUi: false,
      judgeLockScreen: async () => "locked",
    });

    const res = await driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 10, y: 10 } });
    expect(res.guarded).toBe(false);
    if (!res.guarded) expect(res.refused).toBe(PHONE_LOCKED);
    expect(counts().jevCalls).toBe(1);
    expect(counts().dispatchCalls).toBe(0);
  });

  test("falls back from streamFrame miss to takeScreenshot inline or fresh latestScreenshot, and fails closed when both miss or latest is stale", async () => {
    const inlineFallback = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      streamFrame: { answered: false, status: 404, body: "no stream" },
      takeScreenshot: {
        answered: true,
        reply: { ok: true, capture: { kind: "native", png_base64: SAMPLE_PNG_B64 } },
      },
      judgeLockScreen: async () => "unlocked",
    });
    const inlineRes = await inlineFallback.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
    expect(inlineRes.guarded).toBe(true);
    expect(inlineFallback.counts()).toEqual({
      captureCalls: 0,
      deviceDetailsCalls: 1,
      dispatchCalls: 1,
      streamFrameCalls: 1,
      takeScreenshotCalls: 1,
      latestScreenshotCalls: 0,
      jevCalls: 1,
    });
    expect(inlineFallback.judgedShots[0]).toEqual({ data: SAMPLE_PNG_B64, mimeType: "image/png" });

    const latestFallback = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      streamFrame: { answered: false, status: 404, body: "no stream" },
      takeScreenshot: { answered: true, reply: { ok: true, command_id: "cmd-1" } },
      latestScreenshot: async () => ({
        answered: true,
        reply: { data: SAMPLE_PNG, mimeType: "image/png", takenAtMs: Date.now() },
      }),
      judgeLockScreen: async () => "unlocked",
    });
    const latestRes = await latestFallback.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
    expect(latestRes.guarded).toBe(true);
    expect(latestFallback.counts().takeScreenshotCalls).toBe(1);
    expect(latestFallback.counts().latestScreenshotCalls).toBe(1);
    expect(latestFallback.counts().jevCalls).toBe(1);

    const untimestampedLatest = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      streamFrame: { answered: false, status: 404, body: "no stream" },
      takeScreenshot: { answered: true, reply: { ok: true, command_id: "cmd-untimestamped" } },
      latestScreenshot: {
        answered: true,
        reply: { data: SAMPLE_PNG, mimeType: "image/png" },
      },
      judgeLockScreen: async () => "unlocked",
    });
    const untimestampedRes = await untimestampedLatest.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 1, y: 1 },
    });
    expect(untimestampedRes.guarded).toBe(false);
    if (!untimestampedRes.guarded) expect(untimestampedRes.refused).toBe(PHONE_LOCKED);
    expect(untimestampedLatest.counts().jevCalls).toBe(0);

    const preRequestLatest = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      streamFrame: { answered: false, status: 404, body: "no stream" },
      takeScreenshot: { answered: true, reply: { ok: true, command_id: "cmd-pre" } },
      latestScreenshot: {
        answered: true,
        reply: { data: SAMPLE_PNG, mimeType: "image/png", takenAtMs: Date.now() - 500 },
      },
      judgeLockScreen: async () => "unlocked",
    });
    const preRequestRes = await preRequestLatest.driver.guardedScreenAction({
      kind: "dispatch",
      verb: "tap",
      params: { x: 1, y: 1 },
    });
    expect(preRequestRes.guarded).toBe(false);
    if (!preRequestRes.guarded) expect(preRequestRes.refused).toBe(PHONE_LOCKED);
    expect(preRequestLatest.counts().jevCalls).toBe(0);

    const staleLatest = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      streamFrame: { answered: false, status: 404, body: "no stream" },
      takeScreenshot: { answered: true, reply: { ok: true, command_id: "cmd-2" } },
      latestScreenshot: {
        answered: true,
        reply: { data: SAMPLE_PNG, mimeType: "image/png", takenAtMs: Date.now() - 60_000 },
      },
      judgeLockScreen: async () => "unlocked",
    });
    const staleRes = await staleLatest.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
    expect(staleRes.guarded).toBe(false);
    if (!staleRes.guarded) expect(staleRes.refused).toBe(PHONE_LOCKED);
    expect(staleLatest.counts().jevCalls).toBe(0);

    const bothMiss = makeGuardHarness({
      deviceShell: false,
      deviceDetails: NO_EVENTS_DETAILS,
      streamFrame: { answered: false, status: 404, body: "no stream" },
      takeScreenshot: { answered: false, status: 503, body: "shot failed" },
      judgeLockScreen: async () => "unlocked",
    });
    const missRes = await bothMiss.driver.guardedScreenAction({ kind: "dispatch", verb: "tap", params: { x: 1, y: 1 } });
    expect(missRes.guarded).toBe(false);
    if (!missRes.guarded) expect(missRes.refused).toBe(PHONE_LOCKED);
    expect(bothMiss.counts().jevCalls).toBe(0);
    expect(bothMiss.counts().latestScreenshotCalls).toBe(0);
  });
});

describe("startup phoneIsLocked integration", () => {
  async function runStartupLockProbe(opts: {
    deviceShell?: boolean;
    deviceDetails: () => Promise<DeviceDetails | null>;
    foregroundNow?: () => Promise<string>;
    checkAndroidLockScreen?: () => Promise<AndroidLockJudgment>;
  }): Promise<{
    parked: boolean;
    infos: string[];
    warns: string[];
    foregroundCalls: number;
    jevCalls: number;
  }> {
    const inputHandlers: Array<(event: { source?: string; text: string }, ctx: unknown) => Promise<{ action: string }>> = [];
    const infos: string[] = [];
    const warns: string[] = [];
    let parked = false;
    let foregroundCalls = 0;
    let jevCalls = 0;

    const pi = {
      on(event: string, handler: (e: { source?: string; text: string }, ctx: unknown) => Promise<{ action: string }>) {
        if (event === "input") inputHandlers.push(handler);
      },
      getActiveTools: () => [],
      setActiveTools: () => undefined,
    };

    const mobile = {
      pi,
      driver: {
        deviceDetails: opts.deviceDetails,
        checkAndroidLockScreen: async () => {
          jevCalls++;
          return opts.checkAndroidLockScreen ? opts.checkAndroidLockScreen() : "uncertain";
        },
        guardedScreenRead: async () => ({ answered: false, status: 500, error: "unused" }),
      },
      foregroundNow: async () => {
        foregroundCalls++;
        return opts.foregroundNow ? opts.foregroundNow() : "";
      },
      config: {
        own_android: true,
        device_shell: opts.deviceShell ?? false,
        device_id: "dev-1",
        session_id: "sess-startup",
        completion_awakeable_id: "awk-1",
        task: "open settings",
        output_schema: null,
        agent_context: null,
        recording_resume_after_park: false,
        interact_turn: false,
      },
      console: {
        log: () => undefined,
        info: (msg: string) => infos.push(msg),
        warn: (msg: string) => warns.push(msg),
        error: () => undefined,
      },
      transcript: { appendMessage: () => undefined },
      stopSignal: undefined,
      recordHitlAsk: async () => ({ correlationId: "corr-1" }),
      parkState: { asking: false, pending: null, parked: false },
      parkForHuman: async () => {
        parked = true;
      },
      env: (name: string) => (name === "LUSOR_INITIAL_SCREEN" ? "0" : undefined),
      egressToolResult: (r: unknown) => r,
      readEvidence: { note: () => undefined },
      sourceCorpus: { note: () => undefined },
      deviceClock: { value: null, takeLine: () => undefined },
      scrapeSpec: {},
      modelFreeTurn: false,
      systemProbeJudge: undefined,
      onJudgeUsage: undefined,
      stopVideoRecordingAtTerminal: async () => undefined,
      doneState: { completed: false },
      extractState: {},
      writeEvent: () => undefined,
      resolveAwakeable: async () => undefined,
      screenReaderNow: () => null,
      routedTurn: undefined,
    } as unknown as MobileSession;

    registerStartup(mobile);
    const ctx = { sessionManager: { getEntries: () => [] } };
    for (const handler of inputHandlers) {
      const res = await handler({ source: "user", text: "open settings" }, ctx);
      if (res?.action === "handled") break;
    }
    return { parked, infos, warns, foregroundCalls, jevCalls };
  }

  test("parks on OS locked with 0 checker calls and allows OS unlocked with 0 checker calls", async () => {
    const locked = await runStartupLockProbe({
      deviceDetails: async () => LOCKED_DETAILS,
      checkAndroidLockScreen: async () => "unlocked",
    });
    expect(locked.parked).toBe(true);
    expect(locked.jevCalls).toBe(0);
    expect(locked.infos.some((l) => l.includes("[lock-check]") && l.includes('"at":"start"'))).toBe(true);

    const unlocked = await runStartupLockProbe({
      deviceDetails: async () => UNLOCKED_DETAILS,
      checkAndroidLockScreen: async () => "locked",
    });
    expect(unlocked.parked).toBe(false);
    expect(unlocked.jevCalls).toBe(0);
    expect(unlocked.foregroundCalls).toBe(0);
  });

  test("uses shell foreground fast-path on ambiguous details and falls back to screen checker otherwise", async () => {
    const shellApp = await runStartupLockProbe({
      deviceShell: true,
      deviceDetails: async () => NO_EVENTS_DETAILS,
      foregroundNow: async () => "com.android.settings",
      checkAndroidLockScreen: async () => "locked",
    });
    expect(shellApp.parked).toBe(false);
    expect(shellApp.foregroundCalls).toBe(1);
    expect(shellApp.jevCalls).toBe(0);

    const jevLocked = await runStartupLockProbe({
      deviceShell: true,
      deviceDetails: async () => NO_EVENTS_DETAILS,
      foregroundNow: async () => SYSTEM_UI,
      checkAndroidLockScreen: async () => "locked",
    });
    expect(jevLocked.parked).toBe(true);
    expect(jevLocked.jevCalls).toBe(1);
    expect(jevLocked.infos.some((l) => l.includes("[lock-check]") && l.includes('"at":"start"') && l.includes('"checker":"locked"'))).toBe(true);

    const jevUnlocked = await runStartupLockProbe({
      deviceShell: false,
      deviceDetails: async () => {
        throw new Error("network down");
      },
      checkAndroidLockScreen: async () => "unlocked",
    });
    expect(jevUnlocked.parked).toBe(false);
    expect(jevUnlocked.warns.length).toBe(1);
    expect(jevUnlocked.jevCalls).toBe(1);

    const jevUncertain = await runStartupLockProbe({
      deviceShell: false,
      deviceDetails: async () => NO_EVENTS_DETAILS,
      checkAndroidLockScreen: async () => "uncertain",
    });
    expect(jevUncertain.parked).toBe(true);
    expect(jevUncertain.jevCalls).toBe(1);
  });
});

describe("session SystemUI state across pre-dispatch seq bump", () => {
  test("preserves SystemUI state across InteractEngine pre-dispatch seq bump and clears on accepted mutation or non-SystemUI capture", async () => {
    const tools = new Map<string, ToolDefinition>();
    const pi = {
      on: () => undefined,
      registerTool: (def: ToolDefinition) => {
        tools.set(def.name, def);
      },
      appendEntry: () => undefined,
      getActiveTools: () => [...tools.keys()],
      setActiveTools: () => undefined,
    } as unknown as ExtensionAPI;

    let captureNodes: ReadonlyArray<StructuredNode & { package_name?: string | null }> = [
      makeNode("com.android.systemui:id/clock", 100, SYSTEM_UI),
    ];
    let failCapture = false;
    let deviceDetailsCalls = 0;
    let dispatchCalls = 0;

    const raw: PresenceDriver = {
      async dispatch(): Promise<VerbOutcome> {
        dispatchCalls++;
        return { answered: true, reply: { ok: true } };
      },
      async capture() {
        if (failCapture) return { answered: false, status: 503, error: "capture skipped" };
        return {
          answered: true,
          reply: {
            nodes: [...captureNodes],
            screen_dimensions: "1080x2400",
          },
        };
      },
      async shell() {
        return { answered: true, reply: { status: "sent" } };
      },
      async takeScreenshot(): Promise<ScreenshotOutcome> {
        return { answered: false, status: 503, body: "unavailable" };
      },
      async latestScreenshot(): Promise<FrameOutcome> {
        return { answered: false, status: 404, body: "none" };
      },
      async streamFrame(): Promise<FrameOutcome> {
        return { answered: false, status: 404, body: "no stream" };
      },
      async deviceDetails() {
        deviceDetailsCalls++;
        return LOCKED_DETAILS;
      },
      async vaultCapability() {
        return null;
      },
      async foregroundApp() {
        return { bundleId: "com.tencent.mm", name: "WeChat" };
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
        MOBILE_USE_DEVICE_ID: "dev-seq-bump",
        MOBILE_USE_SESSION_ID: "sess-seq-bump",
        MOBILE_USE_READ_MODE: "hybrid",
        MOBILE_USE_ADB_POST_DELAY_MS: "0",
        MOBILE_USE_TASK: "Open WeChat",
      },
      { deviceDriver: raw },
    );
    await ext(pi);

    const snapshotTool = tools.get("phone_snapshot");
    const openAppTool = tools.get("phone_open");
    const tapTool = tools.get("phone_tap");
    const swipeTool = tools.get("phone_swipe");
    const backTool = tools.get("phone_back");
    expect(snapshotTool).toBeDefined();
    expect(openAppTool).toBeDefined();
    expect(tapTool).toBeDefined();
    expect(swipeTool).toBeDefined();
    expect(backTool).toBeDefined();

    const dummyCtx = {} as never;
    const progress = { cursor: { next: "verify lock guard" }, list: [] };

    const tapAt = async (id: string): Promise<string> => {
      try {
        const res = await tapTool!.execute(id, { selector: { x: 50, y: 50 }, progress }, undefined, undefined, dummyCtx);
        return res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };
    const swipeAt = async (id: string): Promise<string> => {
      try {
        const res = await swipeTool!.execute(
          id,
          { startX: 50, startY: 200, endX: 50, endY: 50, progress },
          undefined,
          undefined,
          dummyCtx,
        );
        return res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    };

    captureNodes = [makeNode("com.tencent.mm:id/chat_list", 100, "com.tencent.mm")];
    await openAppTool!.execute("c0", { app: "com.tencent.mm", progress }, undefined, undefined, dummyCtx);
    const dispatchAfterOpen = dispatchCalls;

    captureNodes = [makeNode("com.android.systemui:id/clock", 100, SYSTEM_UI)];
    await snapshotTool!.execute("c1", { progress }, undefined, undefined, dummyCtx);
    const detailsAfterSnap = deviceDetailsCalls;

    expect(await tapAt("c2")).toContain(PHONE_LOCKED);
    expect(deviceDetailsCalls).toBe(detailsAfterSnap + 1);
    expect(dispatchCalls).toBe(dispatchAfterOpen);

    expect(await tapAt("c3")).toContain(PHONE_LOCKED);
    expect(deviceDetailsCalls).toBe(detailsAfterSnap + 2);
    expect(dispatchCalls).toBe(dispatchAfterOpen);

    failCapture = true;
    await backTool!.execute("c4", { progress }, undefined, undefined, dummyCtx);
    const detailsAfterBack = deviceDetailsCalls;
    const dispatchAfterBack = dispatchCalls;
    expect(dispatchAfterBack).toBe(dispatchAfterOpen + 1);

    expect(await swipeAt("c5")).not.toContain(PHONE_LOCKED);
    expect(deviceDetailsCalls).toBe(detailsAfterBack);
    expect(dispatchCalls).toBe(dispatchAfterBack + 1);

    failCapture = false;
    captureNodes = [makeNode("com.android.systemui:id/clock", 100, SYSTEM_UI)];
    await snapshotTool!.execute("c6", { progress }, undefined, undefined, dummyCtx);

    captureNodes = [makeNode("com.tencent.mm:id/chat_list", 100, "com.tencent.mm")];
    await snapshotTool!.execute("c7", { progress }, undefined, undefined, dummyCtx);
    const detailsAfterAppCapture = deviceDetailsCalls;

    expect(await tapAt("c8")).not.toContain(PHONE_LOCKED);
    expect(deviceDetailsCalls).toBe(detailsAfterAppCapture);
    expect(dispatchCalls).toBe(dispatchAfterBack + 2);
  });
});

describe("isAndroidOcrScreenBlocked", () => {
  test("returns false with 0 calls for non-ownAndroid or populated non-SystemUI trees", async () => {
    let detailsCalls = 0;
    let jevCalls = 0;
    const base = {
      deviceDetails: async () => {
        detailsCalls++;
        return LOCKED_DETAILS;
      },
      checkAndroidLockScreen: async (): Promise<AndroidLockJudgment> => {
        jevCalls++;
        return "locked";
      },
    };

    expect(
      await isAndroidOcrScreenBlocked({
        ...base,
        ownAndroid: false,
        nodes: [makeNode("com.android.systemui:id/clock")],
      }),
    ).toBe(false);
    expect(
      await isAndroidOcrScreenBlocked({
        ...base,
        ownAndroid: false,
        nodes: [],
      }),
    ).toBe(false);
    expect(
      await isAndroidOcrScreenBlocked({
        ...base,
        ownAndroid: true,
        nodes: [makeNode("com.example.app:id/toolbar")],
      }),
    ).toBe(false);
    expect(detailsCalls).toBe(0);
    expect(jevCalls).toBe(0);
  });

  test("checks OS lock state on empty own-Android trees (0 checker calls when OS unlocked or locked; fail-closed on uncertain)", async () => {
    let lockedJevCalls = 0;
    expect(
      await isAndroidOcrScreenBlocked({
        ownAndroid: true,
        nodes: [],
        deviceDetails: async () => LOCKED_DETAILS,
        checkAndroidLockScreen: async () => {
          lockedJevCalls++;
          return "unlocked";
        },
      }),
    ).toBe(true);
    expect(lockedJevCalls).toBe(0);

    let unlockedJevCalls = 0;
    expect(
      await isAndroidOcrScreenBlocked({
        ownAndroid: true,
        nodes: [],
        deviceDetails: async () => UNLOCKED_DETAILS,
        checkAndroidLockScreen: async () => {
          unlockedJevCalls++;
          return "locked";
        },
      }),
    ).toBe(false);
    expect(unlockedJevCalls).toBe(0);

    let uncertainUnlockedCalls = 0;
    expect(
      await isAndroidOcrScreenBlocked({
        ownAndroid: true,
        nodes: [],
        deviceDetails: async () => NO_EVENTS_DETAILS,
        checkAndroidLockScreen: async () => {
          uncertainUnlockedCalls++;
          return "unlocked";
        },
      }),
    ).toBe(false);
    expect(uncertainUnlockedCalls).toBe(1);

    for (const verdict of ["locked", "uncertain"] as const) {
      let calls = 0;
      expect(
        await isAndroidOcrScreenBlocked({
          ownAndroid: true,
          nodes: [],
          deviceDetails: async () => NO_EVENTS_DETAILS,
          checkAndroidLockScreen: async () => {
            calls++;
            return verdict;
          },
        }),
      ).toBe(true);
      expect(calls).toBe(1);
    }
  });

  test("blocks immediately on OS locked with 0 checker calls and unblocks SystemUI OCR only on checker unlocked", async () => {
    let jevCalls = 0;
    expect(
      await isAndroidOcrScreenBlocked({
        ownAndroid: true,
        nodes: [makeNode("com.android.systemui:id/clock")],
        deviceDetails: async () => LOCKED_DETAILS,
        checkAndroidLockScreen: async () => {
          jevCalls++;
          return "unlocked";
        },
      }),
    ).toBe(true);
    expect(jevCalls).toBe(0);

    for (const details of [UNLOCKED_DETAILS, NO_EVENTS_DETAILS]) {
      expect(
        await isAndroidOcrScreenBlocked({
          ownAndroid: true,
          nodes: [makeNode("com.android.systemui:id/notification_stack_scroller")],
          deviceDetails: async () => details,
          checkAndroidLockScreen: async () => "unlocked",
        }),
      ).toBe(false);

      for (const verdict of ["locked", "uncertain"] as const) {
        expect(
          await isAndroidOcrScreenBlocked({
            ownAndroid: true,
            nodes: [makeNode("com.android.systemui:id/notification_stack_scroller")],
            deviceDetails: async () => details,
            checkAndroidLockScreen: async () => verdict,
          }),
        ).toBe(true);
      }
    }
  });
});
