import assert from "node:assert/strict";
import type { ChildProcess, spawn as spawnType } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import net from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { PassThrough, type Duplex } from "node:stream";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { buildCloudConfigKey, createShellEnvStore, stripCloudCredentialsFromEnv } from "../config.ts";
import {
  buildAndroidExecEnv,
  buildEmulatorScreenshotRequest,
  clampUnit,
  createCloudRelayH264Feeder,
  createFrameThrottler,
  createH264PacketParser,
  createPngFrameScanner,
  decodeInlineScreenshot,
  discoverLocalStreamDevices,
  encodeVarint,
  extractProtobufImageField,
  findEmulatorGrpcTarget,
  localPhoneNotReady,
  mapClickToDeviceCoords,
  mapCloudTapPoint,
  mapNormalizedPointToDevice,
  orientDeviceSize,
  parseAdbDevicesOutput,
  parseCloudDisplayGeometry,
  parseCloudRelayPackets,
  parseEmulatorIni,
  parseImageDimensions,
  parseSimctlBootedDevices,
  parseWdaStatus,
  startCloudFrameStream,
  startCloudWatchFrameStream,
  startLocalFrameStream,
  validateCloudStreamWsUrl,
  validateWdaUrl,
  type CapturedFrame,
  type CloudCapturedFrame,
  type CloudDisplayGeometry,
  type CloudWatchStreamMeta,
  type LocalStreamDevice,
} from "../live-stream.ts";
import {
  applyCloudGeometryUpdate,
  assertBoundSelection,
  assertCloudControlReady,
  canUseCloudScreenshotFallback,
  captureBoundCloudScreenshot,
  createSessionLiveTracker,
  evaluateLiveViewAdmission,
  extractLiveViewToken,
  hasFetchedLiveFrame,
  isCloudTapReady,
  isLiveTaskActive,
  isPaintedCloudFrameTapReady,
  LIVE_VIEW_CSP,
  LiveViewPermissionError,
  LiveViewValidationError,
  MAX_LIVE_FRAME_BYTES,
  pairCloudFrameGeometry,
  recordCloudFramePairing,
  resolveCloudFrameDeviceBinding,
  resolveCloudIdleWatchDecision,
  resolveCloudLiveViewBootstrap,
  runBoundCloudControl,
  selectBoundLiveFrame,
  shouldPaintLiveFrame,
  stopTrackedLiveTask,
  validateLiveViewUrl,
  type CloudControlStateSnapshot,
  type CloudGeometryRecord,
  type CloudWorkspaceRecord,
  type LiveFrameRecord,
  type LiveFrameTarget,
  type SessionLiveTask,
  type SessionLiveTaskPatch,
  type TrackedLiveScreenshotInput,
} from "../live-tracker.ts";
import { LusorApiError, LusorCloudClient } from "../lusor-client.ts";
import { createLusorService } from "../service.ts";

const ROAM_ROOT = fileURLToPath(new URL("..", import.meta.url));

function makeMinimalPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(width, 0);
  ihdrData.writeUInt32BE(height, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const ihdrLen = Buffer.alloc(4);
  ihdrLen.writeUInt32BE(13, 0);
  const ihdrType = Buffer.from("IHDR");
  const ihdrCrc = Buffer.alloc(4);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  return Buffer.concat([sig, ihdrLen, ihdrType, ihdrData, ihdrCrc, iend]);
}

function makeMinimalJpeg(width: number, height: number): Buffer {
  const buf = Buffer.alloc(15);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  buf[2] = 0xff;
  buf[3] = 0xc0;
  buf.writeUInt16BE(11, 4);
  buf[6] = 8;
  buf.writeUInt16BE(height, 7);
  buf.writeUInt16BE(width, 9);
  buf[11] = 3;
  buf[13] = 0xff;
  buf[14] = 0xd9;
  return buf;
}

function buildProtobufImagePayload(imageBytes: Uint8Array, extraPrefix?: Buffer): Buffer {
  const parts: Buffer[] = [];
  if (extraPrefix) parts.push(extraPrefix);
  parts.push(Buffer.from([0x22]));
  parts.push(Buffer.from(encodeVarint(imageBytes.byteLength)));
  parts.push(Buffer.from(imageBytes));
  return Buffer.concat(parts);
}

describe("Live View admission and CSP security", () => {
  it("enforces person-only admission and nearest LusorToolsKind permission ticks", () => {
    const toolsKind = "lusor.phone-use.tools";

    const workerRes = evaluateLiveViewAdmission(
      { kind: "worker" },
      { t1: { kind: toolsKind, ticks: ["read", "use", "edit"], depth: 0 } },
      toolsKind,
    );
    assert.equal(workerRes.kind, "deny");

    const serverRes = evaluateLiveViewAdmission(
      { kind: "server" },
      { t1: { kind: toolsKind, ticks: ["read", "edit"], depth: 0 } },
      toolsKind,
    );
    assert.equal(serverRes.kind, "deny");

    const missingKind = evaluateLiveViewAdmission(
      { kind: "person" },
      { t1: { kind: "other.plugin.tools", ticks: ["read", "edit"], depth: 0 } },
      toolsKind,
    );
    assert.equal(missingKind.kind, "deny");

    const noRead = evaluateLiveViewAdmission(
      { kind: "person" },
      { t1: { kind: toolsKind, ticks: ["use"], depth: 0 } },
      toolsKind,
    );
    assert.equal(noRead.kind, "deny");

    const readOnly = evaluateLiveViewAdmission(
      { kind: "person" },
      { t1: { kind: toolsKind, ticks: ["read"], depth: 1 } },
      toolsKind,
    );
    assert.deepEqual(readOnly, { kind: "allow", thing: "t1", canControl: false });

    const editAllowed = evaluateLiveViewAdmission(
      { kind: "person" },
      { t1: { kind: toolsKind, ticks: ["read", "edit"], depth: 2 } },
      toolsKind,
    );
    assert.deepEqual(editAllowed, { kind: "allow", thing: "t1", canControl: true });

    const useAllowed = evaluateLiveViewAdmission(
      { kind: "person" },
      { t1: { kind: toolsKind, ticks: ["read", "use"], depth: 0 } },
      toolsKind,
    );
    assert.deepEqual(useAllowed, { kind: "allow", thing: "t1", canControl: true });

    const nearestWins = evaluateLiveViewAdmission(
      { kind: "person" },
      {
        parentThing: { kind: toolsKind, ticks: ["read", "edit"], depth: 2 },
        sessionThing: { kind: toolsKind, ticks: ["read"], depth: 0 },
      },
      toolsKind,
    );
    assert.deepEqual(nearestWins, { kind: "allow", thing: "sessionThing", canControl: false });
  });

  it("validates liveViewUrl strictly to https://app.lusor.ai, extracts tokens, and contributes narrow CSP without frame-src", () => {
    assert.deepEqual(LIVE_VIEW_CSP, {
      "img-src": ["blob:"],
    });
    assert.equal("frame-src" in LIVE_VIEW_CSP, false);

    assert.equal(
      validateLiveViewUrl("https://app.lusor.ai/live/session-123?embed=1"),
      "https://app.lusor.ai/live/session-123?embed=1",
    );
    assert.equal(validateLiveViewUrl("https://APP.LUSOR.AI/devices"), "https://app.lusor.ai/devices");
    assert.equal(extractLiveViewToken("https://app.lusor.ai/live/test_live_view_token_1"), "test_live_view_token_1");
    assert.equal(extractLiveViewToken("https://app.lusor.ai/live/lv1.payloadPart.sigPart"), "lv1.payloadPart.sigPart");
    assert.equal(extractLiveViewToken("https://app.lusor.ai/live/../../etc"), null);
    assert.equal(extractLiveViewToken("https://app.lusor.ai/devices"), null);
    assert.equal(extractLiveViewToken("https://evil.example/live/test_live_view_token_1"), null);

    for (const bad of [
      "",
      "   ",
      null,
      undefined,
      123,
      "http://app.lusor.ai/live/1",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "blob:https://app.lusor.ai/abc",
      "https://app.lusor.ai.evil.com/live/1",
      "https://evil.com/https://app.lusor.ai/live/1",
      "https://user:pass@app.lusor.ai/live/1",
      "https://app.lusor.ai:8443/live/1",
      "https://app.lusor.ai/live/1\nfoo",
      "https://app.lusor.ai/live/1 bar",
    ]) {
      assert.equal(validateLiveViewUrl(bad), null, `Expected rejection for ${String(bad)}`);
    }
  });
});

describe("Session live task tracker and service wiring", () => {
  it("tracks per-(session, thing) cloud task updates, sanitizes URLs, notifies subscribers, and bounds size", () => {
    let clock = 1_000;
    const tracker = createSessionLiveTracker({ now: () => (clock += 10), maxSessions: 2 });
    const events: (string | null)[] = [];
    const unsubscribe = tracker.subscribe("s1", "thing-1", () => {
      events.push(tracker.get("s1", "thing-1")?.status ?? null);
    });

    const first = tracker.update("s1", "thing-1", {
      taskId: "task-1",
      kind: "agent",
      deviceId: "dev-1",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/task-1",
      finished: false,
    });
    assert.equal(first.liveViewUrl, "https://app.lusor.ai/live/task-1");
    assert.equal(first.deviceId, "dev-1");
    assert.equal(first.finished, false);

    const second = tracker.update("s1", "thing-1", {
      taskId: "task-1",
      kind: "agent",
      status: "completed",
      liveViewUrl: "https://evil.example/hijack",
      finished: true,
    });
    assert.equal(second.liveViewUrl, "https://app.lusor.ai/live/task-1");
    assert.equal(second.deviceId, "dev-1");
    assert.equal(second.finished, true);

    const third = tracker.update("s1", "thing-1", {
      taskId: "task-2",
      kind: "interact",
      status: "processing",
      liveViewUrl: "javascript:alert(1)",
      finished: false,
    });
    assert.equal(third.liveViewUrl, null);
    assert.equal(third.deviceId, null);

    tracker.update("s2", "thing-1", { taskId: "t2", kind: "scrape", status: "processing", finished: false });
    tracker.update("s3", "thing-1", { taskId: "t3", kind: "crawl", status: "processing", finished: false });
    assert.equal(tracker.size(), 2);
    assert.equal(tracker.get("s1", "thing-1"), null);

    unsubscribe();
    tracker.clear("s2", "thing-1");
    assert.equal(events.length, 3);
  });

  it("isolates tasks, liveViewUrl, subscriptions, and stop lookups across different tools things in one session", () => {
    const tracker = createSessionLiveTracker();
    let thingAEvents = 0;
    let thingBEvents = 0;
    const unsubA = tracker.subscribe("sess-shared", "tools-thing-a", () => {
      thingAEvents += 1;
    });
    const unsubB = tracker.subscribe("sess-shared", "tools-thing-b", () => {
      thingBEvents += 1;
    });

    tracker.update("sess-shared", "tools-thing-a", {
      taskId: "task-a",
      kind: "agent",
      deviceId: "cloud-a",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/bearer-token-a",
      finished: false,
    });

    assert.equal(thingAEvents, 1);
    assert.equal(thingBEvents, 0);
    assert.equal(tracker.get("sess-shared", "tools-thing-a")?.liveViewUrl, "https://app.lusor.ai/live/bearer-token-a");
    assert.equal(tracker.get("sess-shared", "tools-thing-b"), null);

    tracker.update("sess-shared", "tools-thing-b", {
      taskId: "task-b",
      kind: "interact",
      deviceId: "cloud-b",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/bearer-token-b",
      finished: false,
    });

    assert.equal(thingAEvents, 1);
    assert.equal(thingBEvents, 1);
    assert.equal(tracker.get("sess-shared", "tools-thing-a")?.taskId, "task-a");
    assert.equal(tracker.get("sess-shared", "tools-thing-b")?.taskId, "task-b");
    assert.notEqual(tracker.get("sess-shared", "tools-thing-b")?.taskId, "task-a");

    tracker.clear("sess-shared", "tools-thing-b");
    assert.equal(tracker.get("sess-shared", "tools-thing-b"), null);
    assert.equal(tracker.get("sess-shared", "tools-thing-a")?.taskId, "task-a");

    tracker.update("a:b", "c", { taskId: "task-ab-c", kind: "agent", status: "processing", finished: false });
    assert.equal(tracker.get("a", "b:c"), null);
    assert.equal(tracker.get("a:b", "c")?.taskId, "task-ab-c");

    unsubA();
    unsubB();
  });

  it("emits onTaskUpdate hooks from service agent and interact calls", async () => {
    const patches: SessionLiveTaskPatch[] = [];
    const responses = new Map<string, { status: number; body: unknown }>([
      [
        "POST /v1/agent",
        { status: 200, body: { id: "ag-1", liveViewUrl: "https://app.lusor.ai/live/ag-1" } },
      ],
      [
        "GET /v1/agent/ag-1",
        {
          status: 200,
          body: { status: "completed", data: { ok: true }, error: null, liveViewUrl: "https://app.lusor.ai/live/ag-1" },
        },
      ],
      ["POST /v1/sessions/ag-1/stop", { status: 200, body: { status: "stopped" } }],
    ]);

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      const hit = responses.get(key);
      assert.ok(hit, `Unexpected request: ${key}`);
      return new Response(JSON.stringify(hit.body), {
        status: hit.status,
        headers: { "content-type": "application/json" },
      });
    };

    const service = createLusorService({
      env: { LUSOR_API_KEY: "lus_test_key" },
      createClient: () => new LusorCloudClient({ apiKey: "lus_test_key", fetchFn: fakeFetch }),
      pollIntervalMs: 1,
    });

    await service.agent(
      { action: "start", prompt: "Check settings", device: "cloud-1" },
      { onTaskUpdate: (patch) => patches.push(patch) },
    );
    assert.equal(patches.length, 2);
    assert.equal(patches[0]!.taskId, "ag-1");
    assert.equal(patches[0]!.finished, false);
    assert.equal(patches[0]!.liveViewUrl, "https://app.lusor.ai/live/ag-1");
    assert.equal(patches[1]!.status, "completed");
    assert.equal(patches[1]!.finished, true);

    await service.agent(
      { action: "stop", id: "ag-1", device: "cloud-1" },
      { onTaskUpdate: (patch) => patches.push(patch) },
    );
    assert.equal(patches[2]!.status, "stopped");
    assert.equal(patches[2]!.finished, true);
  });

  it("treats awaiting_human and waiting_for_input as active in the pane and allows stopping paused tasks", async () => {
    const baseTask: SessionLiveTask = {
      deviceId: "cloud-1",
      taskId: "ag-paused",
      kind: "agent",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/ag-paused",
      liveViewApiUrl: "https://api.lusor.ai",
      finished: false,
      updatedAt: 1_000,
    };

    assert.equal(isLiveTaskActive(null), false);
    assert.equal(isLiveTaskActive(baseTask), true);
    assert.equal(isLiveTaskActive({ ...baseTask, status: "awaiting_human", finished: true }), true);
    assert.equal(isLiveTaskActive({ ...baseTask, status: "waiting_for_input", finished: true }), true);
    assert.equal(isLiveTaskActive({ ...baseTask, status: "completed", finished: true }), false);
    assert.equal(isLiveTaskActive({ ...baseTask, status: "stopped", finished: true }), false);
    assert.equal(isLiveTaskActive({ ...baseTask, status: "failed", finished: true }), false);

    const tracker = createSessionLiveTracker();
    tracker.update("sess-1", "thing-1", {
      taskId: "ag-paused",
      kind: "agent",
      deviceId: "cloud-1",
      status: "awaiting_human",
      liveViewUrl: "https://app.lusor.ai/live/ag-paused",
      finished: true,
    });
    assert.equal(isLiveTaskActive(tracker.get("sess-1", "thing-1")), true);

    const stoppedTaskIds: string[] = [];
    const result = await stopTrackedLiveTask({
      tracker,
      session: "sess-1",
      thing: "thing-1",
      taskId: "ag-paused",
      stopRemote: async (task) => {
        stoppedTaskIds.push(task.taskId);
        return { status: "stopped" };
      },
    });
    assert.deepEqual(result, { ok: true, status: "stopped" });
    assert.deepEqual(stoppedTaskIds, ["ag-paused"]);
    const afterStop = tracker.get("sess-1", "thing-1");
    assert.ok(afterStop);
    assert.equal(afterStop.status, "stopped");
    assert.equal(afterStop.finished, true);
    assert.equal(isLiveTaskActive(afterStop), false);

    await assert.rejects(
      () =>
        stopTrackedLiveTask({
          tracker,
          session: "sess-1",
          thing: "thing-1",
          taskId: "ag-paused",
          stopRemote: async () => {
            throw new Error("stopRemote should not run on an already stopped task");
          },
        }),
      LiveViewValidationError,
    );

    tracker.update("sess-1", "thing-1", {
      taskId: "it-paused",
      kind: "interact",
      deviceId: "cloud-2",
      status: "waiting_for_input",
      liveViewUrl: "https://app.lusor.ai/live/it-paused",
      finished: true,
    });
    const interactStop = await stopTrackedLiveTask({
      tracker,
      session: "sess-1",
      thing: "thing-1",
      taskId: "it-paused",
      stopRemote: async () => ({ status: "stopped" }),
    });
    assert.deepEqual(interactStop, { ok: true, status: "stopped" });
    assert.equal(tracker.get("sess-1", "thing-1")?.status, "stopped");
    assert.equal(tracker.get("sess-1", "thing-1")?.finished, true);
  });
});

describe("Emulator gRPC, protobuf, and local discovery parsers", () => {
  it("parses emulator ini files and locates grpc targets by serial", () => {
    const parsed = parseEmulatorIni(
      [
        "port.serial=5554",
        "grpc.port=8554",
        "grpc.token=abc=def==123",
        "# comment line",
      ].join("\n"),
    );
    assert.deepEqual(parsed, {
      portSerial: "5554",
      grpcPort: "8554",
      grpcToken: "abc=def==123",
    });

    const tempHome = mkdtempSync(join(tmpdir(), "lusor-emu-ini-"));
    try {
      const avdDir = join(tempHome, ".android", "avd", "running");
      mkdirSync(avdDir, { recursive: true });
      writeFileSync(join(avdDir, "pid_1234.ini"), "port.serial=5554\ngrpc.port=8554\ngrpc.token=tok=1\n");
      writeFileSync(join(avdDir, "pid_9999.ini"), "port.serial=5556\ngrpc.port=99999\n");

      const target = findEmulatorGrpcTarget("emulator-5554", { homeDir: tempHome, env: {} });
      assert.deepEqual(target, { port: 8554, token: "tok=1" });
      assert.equal(findEmulatorGrpcTarget("emulator-5556", { homeDir: tempHome, env: {} }), null);
      assert.equal(findEmulatorGrpcTarget("emulator-5558", { homeDir: tempHome, env: {} }), null);
      assert.equal(findEmulatorGrpcTarget("usb-serial-1", { homeDir: tempHome, env: {} }), null);
    } finally {
      rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it("encodes gRPC screenshot requests and extracts protobuf image bytes safely", () => {
    assert.deepEqual(encodeVarint(0), [0x00]);
    assert.deepEqual(encodeVarint(720), [0xd0, 0x05]);
    const req = buildEmulatorScreenshotRequest(720);
    assert.equal(req[0], 0x00);
    assert.equal(req.readUInt32BE(1), req.length - 5);

    const png = makeMinimalPng(720, 1280);
    const prefix = Buffer.concat([
      Buffer.from([0x0a, 0x04, 0x08, 0x00, 0x10, 0x01]),
      Buffer.from([0x10, 0x01]),
      Buffer.from([0x19, 1, 2, 3, 4, 5, 6, 7, 8]),
      Buffer.from([0x2d, 1, 2, 3, 4]),
    ]);
    const payload = buildProtobufImagePayload(png, prefix);
    const extracted = extractProtobufImageField(payload);
    assert.ok(extracted);
    assert.deepEqual(Buffer.from(extracted), png);

    assert.equal(extractProtobufImageField(Buffer.from([0x22, 0x10, 0x01, 0x02])), null);
    assert.equal(extractProtobufImageField(Buffer.from([0x08, 0x01])), null);
    assert.equal(extractProtobufImageField(Buffer.from([0x0f])), null);
  });

  it("parses adb devices, simctl booted simulators, and WDA status", async () => {
    const adbOutput = [
      "List of devices attached",
      "emulator-5554          device product:sdk_gphone64_arm64 model:Pixel_8_API_35 device:emu64a transport_id:1",
      "192.168.1.50:5555      device model:SM_S928U transport_id:2",
      "R5CW123456A            unauthorized model:Pixel_9 transport_id:3",
      "adb-12345._adb-tls-connect._tcp device model:Nothing_Phone transport_id:4",
      "",
    ].join("\n");

    const adbDevices = parseAdbDevicesOutput(adbOutput, "/usr/bin/adb");
    assert.equal(adbDevices.length, 4);
    assert.equal(adbDevices[0]!.kind, "emulator");
    assert.equal(adbDevices[0]!.name, "Pixel 8 API 35");
    assert.equal(adbDevices[0]!.connected, true);
    assert.equal(adbDevices[1]!.kind, "android_wifi");
    assert.equal(adbDevices[2]!.kind, "android_usb");
    assert.equal(adbDevices[2]!.connected, false);
    assert.equal(adbDevices[2]!.state, "unauthorized");
    assert.equal(adbDevices[3]!.kind, "android_wifi");

    const fakeSimUdid = (ch: string) =>
      [ch.repeat(8), ch.repeat(4), ch.repeat(4), ch.repeat(4), ch.repeat(12)].join("-");
    const bootedUdid = fakeSimUdid("1");
    const simJson = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [
          { udid: bootedUdid, name: "iPhone 16 Pro", state: "Booted", isAvailable: true },
          { udid: fakeSimUdid("a"), name: "iPhone 15", state: "Shutdown", isAvailable: true },
          { udid: fakeSimUdid("9"), name: "Broken", state: "Booted", isAvailable: false },
        ],
      },
    });
    const sims = parseSimctlBootedDevices(simJson);
    assert.equal(sims.length, 1);
    assert.equal(sims[0]!.id, `sim:${bootedUdid}`);
    assert.equal(sims[0]!.name, "iPhone 16 Pro (iOS 18.2)");
    assert.equal(sims[0]!.route, "simctl");
    assert.equal(sims[0]!.kind, "ios_simulator");
    assert.equal(sims[0]!.detail, bootedUdid);

    assert.equal(validateWdaUrl("http://127.0.0.1:8100/"), "http://127.0.0.1:8100");
    assert.equal(validateWdaUrl("https://user:pw@example.com"), null);
    assert.equal(validateWdaUrl("javascript:alert(1)"), null);

    const wdaPayload = {
      value: { ready: true, ios: { udid: "00008130-001122334455" }, os: { name: "iOS", version: "18.1" } },
    };
    const wda = parseWdaStatus("http://127.0.0.1:8100", wdaPayload);
    assert.ok(wda);
    assert.equal(wda.kind, "ios_wda");
    assert.equal(wda.route, "wda");
    assert.equal(wda.name, "iPhone (WDA) · iOS 18.1");
    assert.equal(wda.udid, "00008130-001122334455");

    const wdaSim = parseWdaStatus("http://127.0.0.1:8100", {
      value: { ready: true, ios: { simulatorVersion: "18.2" }, os: { version: "18.2" } },
    });
    assert.ok(wdaSim);
    assert.equal(wdaSim.kind, "ios_simulator");
    assert.equal(wdaSim.route, "wda");

    const discovered = await discoverLocalStreamDevices({
      platform: "darwin",
      adbPath: "/usr/bin/adb",
      env: { LUSOR_WDA_URL: "http://127.0.0.1:8100" },
      execBuffer: async (file) => {
        if (file === "/usr/bin/adb") return { stdout: Buffer.from(adbOutput), stderr: Buffer.alloc(0) };
        if (file === "xcrun") return { stdout: Buffer.from(simJson), stderr: Buffer.alloc(0) };
        throw new Error(`Unexpected binary ${file}`);
      },
      fetchFn: async () =>
        new Response(JSON.stringify(wdaPayload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    assert.equal(discovered.error, null);
    assert.equal(discovered.devices.length, 6);
  });
});

describe("Frame decoding, throttling, tap mapping, and live stream teardown", () => {
  it("keeps adb's two-word no permissions state whole and points it to USB access, not to unlocking the phone", () => {
    const [blocked, offline] = parseAdbDevicesOutput(
      [
        "List of devices attached",
        "R3CN123456A            no permissions (user in plugdev group; are your udev rules wrong?); see [http://developer.android.com/tools/device.html] usb:1-1 transport_id:1",
        "R5CW123456A            offline usb:1-2 transport_id:2",
      ].join("\n"),
      "/usr/bin/adb",
    );
    assert.equal(blocked!.connected, false);
    assert.equal(blocked!.state, "no permissions");
    assert.equal(localPhoneNotReady(blocked!), "R3CN123456A can't be opened over USB. Give your user permission to access it and refresh.");
    assert.equal(localPhoneNotReady(offline!), "R5CW123456A is offline. Unlock or reconnect it and refresh.");
  });

  it("parses PNG and JPEG dimensions and enforces size bounds", () => {
    const png = makeMinimalPng(1080, 2400);
    assert.deepEqual(parseImageDimensions(png), { mime: "image/png", width: 1080, height: 2400 });
    assert.equal(parseImageDimensions(png, 10), null);

    const jpeg = makeMinimalJpeg(720, 1560);
    assert.deepEqual(parseImageDimensions(jpeg), { mime: "image/jpeg", width: 720, height: 1560 });
    assert.equal(parseImageDimensions(Buffer.from("not an image")), null);
  });

  it("scans chunked PNG streams and H.264 framed packets", () => {
    const png1 = makeMinimalPng(360, 640);
    const png2 = makeMinimalPng(720, 1280);
    const found: Buffer[] = [];
    let pngErr = false;
    const scan = createPngFrameScanner(
      (frame) => found.push(Buffer.from(frame)),
      () => {
        pngErr = true;
      },
      4096,
    );

    const combined = Buffer.concat([png1, png2]);
    scan(combined.subarray(0, 11));
    scan(combined.subarray(11, 35));
    scan(combined.subarray(35));
    assert.equal(pngErr, false);
    assert.equal(found.length, 2);
    assert.deepEqual(found[0], png1);
    assert.deepEqual(found[1], png2);

    let badSig = false;
    const badScan = createPngFrameScanner(
      () => {},
      () => {
        badSig = true;
      },
      1024,
    );
    badScan(Buffer.from("not-a-png-stream"));
    assert.equal(badSig, true);

    const h264Out: { len: number; isPicture: boolean }[] = [];
    let aborted = false;
    const parseH264 = createH264PacketParser(
      (payload, isPicture) => h264Out.push({ len: payload.length, isPicture }),
      () => {
        aborted = true;
      },
    );
    const cfg = Buffer.alloc(12 + 5);
    cfg.writeBigUInt64BE(1n << 63n, 0);
    cfg.writeUInt32BE(5, 8);
    cfg.set([0, 0, 0, 1, 0x67], 12);
    const key = Buffer.alloc(12 + 5);
    key.writeBigUInt64BE(1n << 62n, 0);
    key.writeUInt32BE(5, 8);
    key.set([0, 0, 0, 1, 0x65], 12);
    parseH264(Buffer.concat([cfg, key]));
    assert.equal(aborted, false);
    assert.equal(h264Out.length, 2);
    assert.equal(h264Out[0]!.isPicture, false);
    assert.equal(h264Out[1]!.isPicture, true);
    assert.equal(h264Out[1]!.len, 5 + 6);
  });

  it("throttles frames with monotonic seq and enforces maxBytes", () => {
    let clock = 1_000;
    const emitted: CapturedFrame[] = [];
    const png = makeMinimalPng(400, 800);
    const throttler = createFrameThrottler({
      minIntervalMs: 100,
      maxBytes: 1024,
      now: () => clock,
      onFrame: (frame) => emitted.push(frame),
    });

    assert.ok(throttler.push(png) !== null);
    clock += 50;
    assert.equal(throttler.push(png), null);
    clock += 60;
    assert.ok(throttler.push(png) !== null);
    assert.equal(throttler.push(Buffer.alloc(2048)), null);
    assert.equal(emitted.length, 2);
    assert.equal(emitted[0]!.seq, 1);
    assert.equal(emitted[1]!.seq, 2);
  });

  it("maps normalized clicks and viewport rects with orientation awareness", () => {
    assert.equal(clampUnit(-0.5), 0);
    assert.equal(clampUnit(1.5), 1);
    assert.equal(clampUnit(Number.NaN), 0);

    assert.deepEqual(orientDeviceSize({ width: 1080, height: 2400 }, { width: 1280, height: 720 }), {
      width: 2400,
      height: 1080,
    });
    assert.deepEqual(orientDeviceSize({ width: 1080, height: 2400 }, { width: 720, height: 1280 }), {
      width: 1080,
      height: 2400,
    });

    assert.deepEqual(
      mapNormalizedPointToDevice(0.5, 0.25, { width: 1080, height: 2400 }, { width: 720, height: 1600 }),
      { x: 540, y: 600 },
    );
    assert.deepEqual(
      mapClickToDeviceCoords({
        clickX: 100,
        clickY: 200,
        renderedWidth: 200,
        renderedHeight: 400,
        deviceWidth: 1001,
        deviceHeight: 2001,
      }),
      { x: 500, y: 1000 },
    );
    assert.equal(
      mapClickToDeviceCoords({
        clickX: 10,
        clickY: 10,
        renderedWidth: 0,
        renderedHeight: 100,
        deviceWidth: 100,
        deviceHeight: 100,
      }),
      null,
    );
  });

  it("binds readFrame, frame painting, tap, and key to selection epoch and deviceId while advancing newer same-selection frames", () => {
    assert.equal(MAX_LIVE_FRAME_BYTES, 4 * 1024 * 1024);
    const png = makeMinimalPng(390, 844);
    const phoneAFrame: LiveFrameRecord = {
      seq: 3,
      epoch: 1,
      deviceId: "phone-a",
      mime: "image/png",
      width: 390,
      height: 844,
      bytes: png,
      byteLength: png.byteLength,
      updatedAt: 1_000,
    };

    const phoneASelection = { selectedDeviceId: "phone-a", streamEpoch: 1 };
    const exact = selectBoundLiveFrame(phoneAFrame, phoneASelection, { seq: 3, epoch: 1 });
    assert.ok(exact);
    assert.equal(exact.seq, 3);
    assert.equal(exact.epoch, 1);
    assert.equal(exact.deviceId, "phone-a");

    const advanced = selectBoundLiveFrame(phoneAFrame, phoneASelection, { seq: 1, epoch: 1 });
    assert.ok(advanced);
    assert.equal(advanced.seq, 3);
    assert.equal(advanced.epoch, 1);
    assert.equal(advanced.deviceId, "phone-a");

    assert.equal(selectBoundLiveFrame(phoneAFrame, phoneASelection, { seq: 4, epoch: 1 }), null);
    assert.equal(selectBoundLiveFrame(phoneAFrame, { selectedDeviceId: "phone-b", streamEpoch: 1 }, { seq: 1, epoch: 1 }), null);
    assert.equal(selectBoundLiveFrame(phoneAFrame, { selectedDeviceId: null, streamEpoch: 1 }, { seq: 1, epoch: 1 }), null);
    assert.equal(selectBoundLiveFrame(phoneAFrame, { selectedDeviceId: "phone-a", streamEpoch: 2 }, { seq: 1, epoch: 1 }), null);
    assert.equal(selectBoundLiveFrame(null, { selectedDeviceId: "phone-a", streamEpoch: 2 }, { seq: 1, epoch: 1 }), null);
    assert.equal(selectBoundLiveFrame(phoneAFrame, phoneASelection, { seq: 1, epoch: 2 }), null);
    assert.equal(selectBoundLiveFrame(phoneAFrame, phoneASelection, { seq: 1, epoch: 1 }, 8), null);

    const requestedSeq1: LiveFrameTarget = { seq: 1, epoch: 1, deviceId: "phone-a" };
    const wantedSeq4: LiveFrameTarget = { seq: 4, epoch: 1, deviceId: "phone-a" };
    const phoneBTarget: LiveFrameTarget = { seq: 3, epoch: 2, deviceId: "phone-b" };

    assert.equal(
      shouldPaintLiveFrame({ wanted: requestedSeq1, requested: requestedSeq1, received: advanced, painted: null }),
      true,
    );
    assert.equal(
      shouldPaintLiveFrame({ wanted: wantedSeq4, requested: requestedSeq1, received: advanced, painted: null }),
      true,
    );
    assert.equal(
      shouldPaintLiveFrame({ wanted: wantedSeq4, requested: requestedSeq1, received: advanced, painted: advanced }),
      false,
    );
    assert.equal(
      shouldPaintLiveFrame({
        wanted: wantedSeq4,
        requested: { seq: 4, epoch: 1, deviceId: "phone-a" },
        received: advanced,
        painted: null,
      }),
      false,
    );
    assert.equal(
      shouldPaintLiveFrame({ wanted: null, requested: requestedSeq1, received: advanced, painted: null }),
      false,
    );
    assert.equal(
      shouldPaintLiveFrame({ wanted: phoneBTarget, requested: requestedSeq1, received: advanced, painted: null }),
      false,
    );
    assert.equal(
      shouldPaintLiveFrame({
        wanted: phoneBTarget,
        requested: phoneBTarget,
        received: { seq: 3, epoch: 2, deviceId: "phone-a" },
        painted: null,
      }),
      false,
    );
    assert.equal(
      shouldPaintLiveFrame({
        wanted: phoneBTarget,
        requested: phoneBTarget,
        received: { seq: 3, epoch: 1, deviceId: "phone-b" },
        painted: null,
      }),
      false,
    );
    assert.equal(hasFetchedLiveFrame(advanced, requestedSeq1), true);
    assert.equal(hasFetchedLiveFrame(advanced, { seq: 3, epoch: 1, deviceId: "phone-a" }), true);
    assert.equal(hasFetchedLiveFrame(advanced, wantedSeq4), false);
    assert.equal(hasFetchedLiveFrame(advanced, phoneBTarget), false);
    assert.equal(hasFetchedLiveFrame(null, requestedSeq1), false);

    const dispatched: string[] = [];
    const dispatchGuarded = (
      selection: { readonly selectedDeviceId: string | null; readonly streamEpoch: number },
      action: "tap" | "key",
      target: { readonly deviceId: string; readonly epoch: number },
    ) => {
      assertBoundSelection(selection, target, action);
      dispatched.push(`${action}:${target.deviceId}@${target.epoch}`);
    };

    const currentSelection = { selectedDeviceId: "phone-b", streamEpoch: 2 };
    assert.throws(
      () => dispatchGuarded(currentSelection, "tap", { deviceId: "phone-a", epoch: 1 }),
      LiveViewValidationError,
    );
    assert.throws(
      () => dispatchGuarded(currentSelection, "tap", { deviceId: "phone-a", epoch: 2 }),
      LiveViewValidationError,
    );
    assert.throws(
      () => dispatchGuarded(currentSelection, "tap", { deviceId: "phone-b", epoch: 1 }),
      LiveViewValidationError,
    );
    assert.throws(
      () => dispatchGuarded(currentSelection, "key", { deviceId: "phone-a", epoch: 1 }),
      LiveViewValidationError,
    );
    assert.throws(
      () => dispatchGuarded({ selectedDeviceId: null, streamEpoch: 3 }, "key", { deviceId: "phone-b", epoch: 2 }),
      LiveViewValidationError,
    );
    assert.equal(dispatched.length, 0);

    dispatchGuarded(currentSelection, "tap", { deviceId: "phone-b", epoch: 2 });
    dispatchGuarded(currentSelection, "key", { deviceId: "phone-b", epoch: 2 });
    assert.deepEqual(dispatched, ["tap:phone-b@2", "key:phone-b@2"]);
  });

  it("strips cloud credentials from local capture subprocess environments", async () => {
    const dirtyEnv: Record<string, string | undefined> = {
      PATH: "/usr/bin",
      ANDROID_HOME: "/opt/android-sdk",
      LUSOR_API_KEY: "lus_secret_api_key",
      LUSOR_API_URL: "https://api.lusor.ai",
      LUSOR_CUSTOM_KEY: "secret_custom_key",
      LUSOR_SESSION_TOKEN: "secret_session_token",
      LUSOR_SIGNING_SECRET: "secret_signing_value",
      LUSOR_WDA_URL: "http://127.0.0.1:8100",
      LUSOR_WDA_VIDEO_PORT: "9300",
      LUSOR_WDA_SCREENSHOT_VIDEO_PORT: "9302",
    };

    const stripped = stripCloudCredentialsFromEnv(dirtyEnv);
    assert.equal(stripped.LUSOR_API_KEY, undefined);
    assert.equal(stripped.LUSOR_API_URL, undefined);
    assert.equal(stripped.LUSOR_CUSTOM_KEY, undefined);
    assert.equal(stripped.LUSOR_SESSION_TOKEN, undefined);
    assert.equal(stripped.LUSOR_SIGNING_SECRET, undefined);
    assert.equal(stripped.LUSOR_WDA_URL, "http://127.0.0.1:8100");
    assert.equal(stripped.ANDROID_HOME, "/opt/android-sdk");

    const androidEnv = buildAndroidExecEnv(dirtyEnv, "/tmp/nonexistent-home");
    assert.equal(androidEnv.LUSOR_API_KEY, undefined);
    assert.equal(androidEnv.LUSOR_API_URL, undefined);
    assert.equal(androidEnv.LUSOR_CUSTOM_KEY, undefined);
    assert.equal(androidEnv.LUSOR_SESSION_TOKEN, undefined);
    assert.equal(androidEnv.LUSOR_SIGNING_SECRET, undefined);
    assert.equal(androidEnv.LUSOR_WDA_URL, "http://127.0.0.1:8100");
    assert.equal(androidEnv.LUSOR_WDA_VIDEO_PORT, "9300");
    assert.equal(androidEnv.LUSOR_WDA_SCREENSHOT_VIDEO_PORT, "9302");

    let seenChildEnv: NodeJS.ProcessEnv | undefined;
    await discoverLocalStreamDevices({
      platform: "linux",
      adbPath: "/usr/bin/adb",
      env: dirtyEnv,
      execBuffer: async (_file, _args, options) => {
        seenChildEnv = options.env;
        return { stdout: Buffer.from("List of devices attached\n"), stderr: Buffer.alloc(0) };
      },
      fetchFn: async () => new Response("{}", { status: 404 }),
    });
    assert.ok(seenChildEnv);
    assert.equal(seenChildEnv.LUSOR_API_KEY, undefined);
    assert.equal(seenChildEnv.LUSOR_API_URL, undefined);
    assert.equal(seenChildEnv.LUSOR_CUSTOM_KEY, undefined);
    assert.equal(seenChildEnv.LUSOR_SESSION_TOKEN, undefined);
    assert.equal(seenChildEnv.LUSOR_SIGNING_SECRET, undefined);
  });

  it("attaches read-only when WDA is already broadcasting or capturing and falls back to /vision/screenshot when idle without POST calls", async () => {
    const tempBin = mkdtempSync(join(tmpdir(), "lusor-wda-readonly-"));
    const h264Png = makeMinimalPng(360, 640);
    const screenshotPng = makeMinimalPng(390, 844);
    const pngPath = join(tempBin, "frame.png");
    writeFileSync(pngPath, h264Png);
    const fakeFfmpeg = join(tempBin, "ffmpeg");
    writeFileSync(fakeFfmpeg, `#!/bin/sh\n/bin/cat "${pngPath}"\nexec /bin/cat >/dev/null\n`);
    chmodSync(fakeFfmpeg, 0o755);

    const sockets = new Set<net.Socket>();
    const tcpServer = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", () => resolve()));
    const tcpAddr = tcpServer.address();
    assert.ok(tcpAddr && typeof tcpAddr === "object");

    const startMockWda = async (config: {
      broadcastState?: "idle" | "broadcasting";
      screenshotState: "idle" | "capturing";
      sessionId?: string;
    }) => {
      const screenshotState = config.screenshotState;
      const sessionId = config.sessionId ?? null;
      const mutatingRequests: string[] = [];
      let visionScreenshotCalls = 0;

      const server = http.createServer((req, res) => {
        if (req.method !== "GET") {
          mutatingRequests.push(`${req.method ?? "UNKNOWN"} ${req.url ?? ""}`);
          res.writeHead(405, { "content-type": "application/json" });
          res.end(JSON.stringify({ value: { error: "read-only" } }));
          return;
        }
        if (req.url === "/stream") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ value: { state: config.broadcastState ?? "idle" } }));
          return;
        }
        if (req.url === "/stream/screenshot") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              value:
                screenshotState === "capturing"
                  ? { state: "capturing", sessionId }
                  : { state: "idle" },
            }),
          );
          return;
        }
        if (req.url === "/vision/screenshot") {
          visionScreenshotCalls += 1;
          res.writeHead(200, {
            "content-type": "image/png",
            "content-length": String(screenshotPng.byteLength),
          });
          res.end(screenshotPng);
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const address = server.address();
      assert.ok(address && typeof address === "object");

      return {
        url: `http://127.0.0.1:${address.port}`,
        getState: () => ({ screenshotState, sessionId, mutatingRequests, visionScreenshotCalls }),
        close: async () => {
          server.closeAllConnections?.();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        },
      };
    };

    const makeWdaDevice = (url: string): LocalStreamDevice => ({
      id: url,
      name: "iPhone (WDA)",
      platform: "ios",
      mode: "local",
      kind: "ios_wda",
      route: "wda",
      connected: true,
      state: "ready",
      wdaUrl: url,
    });

    try {
      const wdaBroadcasting = await startMockWda({
        broadcastState: "broadcasting",
        screenshotState: "idle",
      });
      try {
        const controller = new AbortController();
        const frames: CapturedFrame[] = [];
        let handle!: ReturnType<typeof startLocalFrameStream>;
        const gotFrame = new Promise<void>((resolve) => {
          handle = startLocalFrameStream(makeWdaDevice(wdaBroadcasting.url), {
            signal: controller.signal,
            env: { PATH: tempBin, LUSOR_WDA_VIDEO_PORT: String(tcpAddr.port) },
            minIntervalMs: 0,
            onFrame: (frame) => {
              frames.push(frame);
              resolve();
            },
          });
        });

        await gotFrame;
        await handle.stop();
        assert.equal(frames.length >= 1, true);
        assert.equal(frames[0]!.width, 360);
        assert.equal(frames[0]!.height, 640);
        assert.deepEqual(wdaBroadcasting.getState().mutatingRequests, []);
        assert.equal(wdaBroadcasting.getState().visionScreenshotCalls, 0);
      } finally {
        await wdaBroadcasting.close();
      }

      const wdaCapturing = await startMockWda({
        screenshotState: "capturing",
        sessionId: "external-capture-session",
      });
      try {
        const controller = new AbortController();
        const frames: CapturedFrame[] = [];
        let handle!: ReturnType<typeof startLocalFrameStream>;
        const gotFrame = new Promise<void>((resolve) => {
          handle = startLocalFrameStream(makeWdaDevice(wdaCapturing.url), {
            signal: controller.signal,
            env: { PATH: tempBin, LUSOR_WDA_SCREENSHOT_VIDEO_PORT: String(tcpAddr.port) },
            minIntervalMs: 0,
            onFrame: (frame) => {
              frames.push(frame);
              resolve();
            },
          });
        });

        await gotFrame;
        await handle.stop();
        assert.equal(frames.length >= 1, true);
        assert.equal(frames[0]!.width, 360);
        assert.equal(frames[0]!.height, 640);
        assert.deepEqual(wdaCapturing.getState().mutatingRequests, []);
        assert.equal(wdaCapturing.getState().visionScreenshotCalls, 0);
        assert.equal(wdaCapturing.getState().screenshotState, "capturing");
        assert.equal(wdaCapturing.getState().sessionId, "external-capture-session");
      } finally {
        await wdaCapturing.close();
      }

      const wdaIdle = await startMockWda({ screenshotState: "idle" });
      try {
        const controller = new AbortController();
        const frames: CapturedFrame[] = [];
        let handle!: ReturnType<typeof startLocalFrameStream>;
        const gotFrame = new Promise<void>((resolve) => {
          handle = startLocalFrameStream(makeWdaDevice(wdaIdle.url), {
            signal: controller.signal,
            env: { PATH: tempBin, LUSOR_WDA_SCREENSHOT_VIDEO_PORT: String(tcpAddr.port) },
            minIntervalMs: 0,
            onFrame: (frame) => {
              frames.push(frame);
              resolve();
            },
          });
        });

        await gotFrame;
        await handle.stop();
        assert.equal(frames.length >= 1, true);
        assert.equal(frames[0]!.width, 390);
        assert.equal(frames[0]!.height, 844);
        assert.deepEqual(wdaIdle.getState().mutatingRequests, []);
        assert.equal(wdaIdle.getState().visionScreenshotCalls >= 1, true);
        assert.equal(wdaIdle.getState().screenshotState, "idle");
      } finally {
        await wdaIdle.close();
      }
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
      rmSync(tempBin, { recursive: true, force: true });
    }
  });

  it("streams live PNG frames from a local HTTP/2 EmulatorController gRPC endpoint and tears down on abort", async () => {
    const png = makeMinimalPng(720, 1280);
    const protoBody = buildProtobufImagePayload(png);
    const grpcFrame = Buffer.alloc(5 + protoBody.length);
    grpcFrame[0] = 0;
    grpcFrame.writeUInt32BE(protoBody.length, 1);
    protoBody.copy(grpcFrame, 5);

    const server = http2.createServer();
    const activeSessions = new Set<http2.ServerHttp2Session>();
    server.on("session", (sess) => {
      activeSessions.add(sess);
      sess.on("close", () => activeSessions.delete(sess));
    });
    let seenAuth: string | undefined;
    server.on("stream", (stream: http2.ServerHttp2Stream, headers) => {
      if (headers[":path"] === "/android.emulation.control.EmulatorController/streamScreenshot") {
        seenAuth = typeof headers.authorization === "string" ? headers.authorization : undefined;
        stream.respond({ ":status": 200, "content-type": "application/grpc" });
        stream.write(grpcFrame);
      } else {
        stream.respond({ ":status": 404 });
        stream.end();
      }
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");

    const tempHome = mkdtempSync(join(tmpdir(), "lusor-grpc-live-"));
    try {
      const avdDir = join(tempHome, ".android", "avd", "running");
      mkdirSync(avdDir, { recursive: true });
      writeFileSync(
        join(avdDir, "pid_4242.ini"),
        `port.serial=5554\ngrpc.port=${address.port}\ngrpc.token=secret-emu-token\n`,
      );

      const controller = new AbortController();
      const frames: CapturedFrame[] = [];
      const statuses: string[] = [];
      const emulatorDevice: LocalStreamDevice = {
        id: "emulator-5554",
        name: "Pixel 8",
        platform: "android",
        mode: "local",
        kind: "emulator",
        route: "adb",
        connected: true,
        state: "ready",
        serial: "emulator-5554",
        adbPath: "/bin/true",
      };

      let handle!: ReturnType<typeof startLocalFrameStream>;
      const gotFirstFrame = new Promise<void>((resolve) => {
        handle = startLocalFrameStream(emulatorDevice, {
          signal: controller.signal,
          homeDir: tempHome,
          env: {},
          minIntervalMs: 0,
          onFrame: (frame) => {
            frames.push(frame);
            resolve();
          },
          onStatus: (status) => {
            statuses.push(status);
          },
        });
      });

      await gotFirstFrame;
      await handle.stop();
      assert.equal(seenAuth, "Bearer secret-emu-token");
      assert.equal(frames.length, 1);
      assert.equal(frames[0]!.mime, "image/png");
      assert.equal(frames[0]!.width, 720);
      assert.equal(frames[0]!.height, 1280);
      assert.ok(statuses.includes("streaming"));
    } finally {
      for (const sess of activeSessions) sess.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempHome, { recursive: true, force: true });
    }
  });

  it("captures iOS Simulator simctl screenshots via a private temp file and cleans up on stop and failure", async () => {
    const tempBin = mkdtempSync(join(tmpdir(), "lusor-simctl-test-"));
    const jpegFixture = join(tempBin, "fixture.jpg");
    const argsLog = join(tempBin, "args.log");
    const failMarker = join(tempBin, "fail.mode");
    const fakeXcrun = join(tempBin, "xcrun");
    const udid = ["1".repeat(8), "1".repeat(4), "1".repeat(4), "1".repeat(4), "1".repeat(12)].join("-");
    const dashInCwd = join(process.cwd(), "-");
    const hadDashBefore = existsSync(dashInCwd);

    writeFileSync(jpegFixture, makeMinimalJpeg(390, 844));
    writeFileSync(
      fakeXcrun,
      [
        "#!/bin/sh",
        `printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$1" "$2" "$3" "$4" "$5" "$6" >> ${JSON.stringify(argsLog)}`,
        'out="$6"',
        'if [ "$out" = "-" ]; then exit 99; fi',
        `if [ -f ${JSON.stringify(failMarker)} ]; then`,
        '  printf "corrupt" > "$out"',
        "  exit 1",
        "fi",
        `cp ${JSON.stringify(jpegFixture)} "$out"`,
      ].join("\n") + "\n",
    );
    chmodSync(fakeXcrun, 0o755);

    const simDevice: LocalStreamDevice = {
      id: `sim:${udid}`,
      name: "iPhone 16 Pro",
      platform: "ios",
      mode: "local",
      kind: "ios_simulator",
      route: "simctl",
      connected: true,
      state: "ready",
      udid,
    };

    try {
      const controller = new AbortController();
      const frames: CapturedFrame[] = [];
      const statuses: string[] = [];
      let handle!: ReturnType<typeof startLocalFrameStream>;
      const gotFrame = new Promise<void>((resolve) => {
        handle = startLocalFrameStream(simDevice, {
          signal: controller.signal,
          env: { PATH: `${tempBin}:/usr/bin:/bin` },
          minIntervalMs: 0,
          onFrame: (frame) => {
            frames.push(frame);
            resolve();
          },
          onStatus: (status) => {
            statuses.push(status);
          },
        });
      });

      await gotFrame;
      await handle.stop();

      assert.equal(frames.length >= 1, true);
      assert.equal(frames[0]!.mime, "image/jpeg");
      assert.equal(frames[0]!.width, 390);
      assert.equal(frames[0]!.height, 844);
      assert.ok(statuses.includes("streaming"));
      assert.equal(existsSync(dashInCwd), hadDashBefore);

      const successLines = readFileSync(argsLog, "utf8").trim().split("\n").filter(Boolean);
      assert.ok(successLines.length >= 1);
      const successTempDirs = new Set<string>();
      for (const line of successLines) {
        const parts = line.split("\t");
        assert.deepEqual(parts.slice(0, 5), ["simctl", "io", udid, "screenshot", "--type=jpeg"]);
        const outPath = parts[5]!;
        assert.notEqual(outPath, "-");
        assert.equal(basename(outPath), "frame.jpg");
        const dir = dirname(outPath);
        assert.ok(basename(dir).startsWith("lusor-simctl-"));
        successTempDirs.add(dir);
      }
      for (const dir of successTempDirs) {
        assert.equal(existsSync(dir), false, `Expected temp dir ${dir} to be removed after stop`);
      }

      writeFileSync(argsLog, "");
      writeFileSync(failMarker, "1");
      const failController = new AbortController();
      const failFrames: CapturedFrame[] = [];
      const failHandle = startLocalFrameStream(simDevice, {
        signal: failController.signal,
        env: { PATH: `${tempBin}:/usr/bin:/bin` },
        minIntervalMs: 0,
        onFrame: (frame) => {
          failFrames.push(frame);
        },
      });

      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const logged = readFileSync(argsLog, "utf8").trim();
        if (logged.length > 0) break;
        await new Promise((r) => setTimeout(r, 15));
      }
      await failHandle.stop();

      assert.equal(failFrames.length, 0);
      assert.equal(existsSync(dashInCwd), hadDashBefore);
      const failLines = readFileSync(argsLog, "utf8").trim().split("\n").filter(Boolean);
      assert.ok(failLines.length >= 1);
      for (const line of failLines) {
        const outPath = line.split("\t")[5]!;
        assert.notEqual(outPath, "-");
        assert.equal(existsSync(outPath), false, `Expected failed frame ${outPath} to be removed`);
        assert.equal(existsSync(dirname(outPath)), false, `Expected temp dir ${dirname(outPath)} to be removed on failure`);
      }
    } finally {
      rmSync(tempBin, { recursive: true, force: true });
    }
  });
});

function makeRelayPacket(flags: bigint, payload: Uint8Array): Buffer {
  const header = Buffer.alloc(12);
  header.writeBigUInt64BE(flags, 0);
  header.writeUInt32BE(payload.byteLength, 8);
  return Buffer.concat([header, Buffer.from(payload)]);
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x80 | opcode, len]), payload]);
  }
  if (len < 65_536) {
    const hdr = Buffer.alloc(4);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
    return Buffer.concat([hdr, payload]);
  }
  const hdr = Buffer.alloc(10);
  hdr[0] = 0x80 | opcode;
  hdr[1] = 127;
  hdr.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([hdr, payload]);
}

function decodeMaskedClientWsText(chunk: Buffer): string | null {
  if (chunk.length < 6) return null;
  const masked = (chunk[1]! & 0x80) !== 0;
  let len = chunk[1]! & 0x7f;
  let offset = 2;
  if (len === 126) {
    if (chunk.length < 8) return null;
    len = chunk.readUInt16BE(2);
    offset = 4;
  }
  if (!masked || chunk.length < offset + 4 + len) return null;
  const mask = chunk.subarray(offset, offset + 4);
  const data = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    data[i] = chunk[offset + 4 + i]! ^ mask[i % 4]!;
  }
  return data.toString("utf8");
}

describe("Cloud native relay streaming, chat screenshots, refresh RPC, and iframe removal", () => {
  it("parses 12-byte Cloud relay packets (config, keyframe, delta, control, audio) and rejects malformed lengths", () => {
    const CONFIG_FLAG = 1n << 63n;
    const KEY_FLAG = 1n << 62n;
    const CONTROL_FLAG = 1n << 61n;
    const AUDIO_FLAG = 1n << 60n;

    const sps = Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1e]);
    const idr = Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x84]);
    const delta = Buffer.from([0, 0, 0, 1, 0x41, 0x9a]);
    const controlJson = Buffer.from(JSON.stringify({ action: "video_stopped", reason: "pause" }), "utf8");
    const audioBytes = Buffer.from([0xde, 0xad, 0xbe, 0xef]);

    const combined = Buffer.concat([
      makeRelayPacket(CONTROL_FLAG, controlJson),
      makeRelayPacket(AUDIO_FLAG, audioBytes),
      makeRelayPacket(CONFIG_FLAG, sps),
      makeRelayPacket(KEY_FLAG | 1000n, idr),
      makeRelayPacket(2000n, delta),
    ]);

    const parsed = parseCloudRelayPackets(combined);
    assert.ok(parsed);
    assert.equal(parsed.length, 5);
    assert.equal(parsed[0]!.kind, "control");
    assert.equal(parsed[1]!.kind, "audio");
    assert.equal(parsed[2]!.kind, "config");
    assert.equal(parsed[3]!.kind, "video");
    assert.equal(parsed[3]!.kind === "video" && parsed[3]!.keyframe, true);
    assert.equal(parsed[4]!.kind, "video");
    assert.equal(parsed[4]!.kind === "video" && parsed[4]!.keyframe, false);

    assert.equal(parseCloudRelayPackets(Buffer.alloc(4)), null);
    const truncated = Buffer.alloc(14);
    truncated.writeUInt32BE(10, 8);
    assert.equal(parseCloudRelayPackets(truncated), null);
    const oversized = Buffer.alloc(12);
    oversized.writeUInt32BE(16 * 1024 * 1024, 8);
    assert.equal(parseCloudRelayPackets(oversized), null);

    const fed: { len: number; isPicture: boolean }[] = [];
    const controls: string[] = [];
    let malformedCount = 0;
    const feeder = createCloudRelayH264Feeder({
      onPayload: (payload, isPicture) => fed.push({ len: payload.length, isPicture }),
      onControl: (action) => controls.push(action),
      onMalformed: () => {
        malformedCount += 1;
      },
    });

    feeder(makeRelayPacket(500n, delta));
    assert.equal(fed.length, 0);

    feeder(makeRelayPacket(AUDIO_FLAG, audioBytes));
    feeder(makeRelayPacket(CONTROL_FLAG, controlJson));
    feeder(makeRelayPacket(CONFIG_FLAG, sps));
    feeder(makeRelayPacket(KEY_FLAG, idr));
    feeder(makeRelayPacket(3000n, delta));
    assert.deepEqual(controls, ["video_stopped"]);
    assert.equal(fed.length, 3);
    assert.equal(fed[0]!.isPicture, false);
    assert.equal(fed[0]!.len, sps.length);
    assert.equal(fed[1]!.isPicture, true);
    assert.equal(fed[1]!.len, idr.length + 6);
    assert.equal(fed[2]!.isPicture, true);
    assert.equal(fed[2]!.len, delta.length + 6);

    feeder(truncated);
    assert.equal(malformedCount, 1);
  });

  it("validates dynamic wsUrl strictly (wss: only, first-party lusor.ai boundary, exact host for custom APIs)", () => {
    assert.equal(
      validateCloudStreamWsUrl("wss://api.lusor.ai/", "https://api.lusor.ai"),
      "wss://api.lusor.ai",
    );
    assert.equal(
      validateCloudStreamWsUrl("wss://lusor.ai/", "https://api.lusor.ai"),
      "wss://lusor.ai",
    );
    assert.equal(
      validateCloudStreamWsUrl("wss://relay.lusor.ai/", "https://api.lusor.ai"),
      "wss://relay.lusor.ai",
    );
    assert.equal(
      validateCloudStreamWsUrl("wss://stream.lusor.ai/", "https://api.lusor.ai"),
      "wss://stream.lusor.ai",
    );
    assert.equal(
      validateCloudStreamWsUrl("wss://us-east.relay.lusor.ai", "https://api.lusor.ai"),
      "wss://us-east.relay.lusor.ai",
    );
    assert.equal(
      validateCloudStreamWsUrl("wss://relay.lusor.ai", "https://lusor.ai"),
      "wss://relay.lusor.ai",
    );
    assert.equal(
      validateCloudStreamWsUrl("wss://custom.example.com/", "https://custom.example.com"),
      "wss://custom.example.com",
    );
    assert.equal(
      validateCloudStreamWsUrl("wss://api.shared-host.test/ws/", "https://api.shared-host.test"),
      "wss://api.shared-host.test/ws",
    );

    for (const bad of [
      "",
      null,
      undefined,
      "ws://127.0.0.1:9999",
      "ws://127.0.0.1:9999/",
      "ws://localhost:9999",
      "ws://[::1]:9999",
      "ws://stream.lusor.ai",
      "http://127.0.0.1:9999",
      "https://stream.lusor.ai",
      "wss://127.0.0.1:9999",
      "wss://localhost:9999",
      "wss://evil.example",
      "wss://notlusor.ai",
      "wss://lusor.ai.evil.example",
      "wss://stream.lusor.ai.",
      "wss://user:pass@stream.lusor.ai",
      "wss://stream.lusor.ai?token=1",
      "wss://stream.lusor.ai#frag",
      "wss://co.uk",
      "wss://com",
    ]) {
      assert.equal(
        validateCloudStreamWsUrl(bad, "https://api.lusor.ai"),
        null,
        `Expected rejection for ${String(bad)}`,
      );
    }

    assert.equal(validateCloudStreamWsUrl("wss://other.shared-host.test", "https://api.shared-host.test"), null);
    assert.equal(validateCloudStreamWsUrl("wss://other.shared-paas.example", "https://app.shared-paas.example"), null);
    assert.equal(validateCloudStreamWsUrl("wss://other.example.com", "https://api.example.com"), null);
    assert.equal(validateCloudStreamWsUrl("wss://stream.example.test/", "https://api.example.test"), null);
    assert.equal(validateCloudStreamWsUrl("wss://relay.example.co.uk/", "https://api.example.co.uk"), null);
    assert.equal(validateCloudStreamWsUrl("wss://sub.custom.example.com", "https://custom.example.com"), null);
    assert.equal(validateCloudStreamWsUrl("wss://custom.example.com", "https://sub.custom.example.com"), null);
    assert.equal(validateCloudStreamWsUrl("wss://evil.co.uk", "https://co.uk"), null);
    assert.equal(validateCloudStreamWsUrl("wss://evil.co.uk", "https://example.co.uk"), null);
    assert.equal(validateCloudStreamWsUrl("wss://evil.com", "https://com"), null);
    assert.equal(validateCloudStreamWsUrl("wss://localhost:9999", "https://localhost:9999"), null);
    assert.equal(validateCloudStreamWsUrl("ws://127.0.0.1:9999", "http://127.0.0.1:9999"), null);
    assert.equal(validateCloudStreamWsUrl("wss://stream.lusor.ai", "http://127.0.0.1:9999"), null);
  });

  it("boots native Cloud relay stream over loopback HTTP + WebSocket, decodes frames, falls back when ffmpeg is absent, and cleans up", async () => {
    const tempBin = mkdtempSync(join(tmpdir(), "lusor-cloud-relay-"));
    const decodedPng = makeMinimalPng(720, 1280);
    const fallbackPng = makeMinimalPng(390, 844);
    const pngPath = join(tempBin, "cloud-frame.png");
    const ffmpegInputLog = join(tempBin, "ffmpeg-bytes.bin");
    writeFileSync(pngPath, decodedPng);
    const fakeFfmpeg = join(tempBin, "ffmpeg");
    writeFileSync(
      fakeFfmpeg,
      [
        "#!/bin/sh",
        "/bin/dd bs=1 count=1 >/dev/null 2>&1 || /usr/bin/dd bs=1 count=1 >/dev/null 2>&1 || exit 1",
        `/bin/cat "${pngPath}"`,
        `exec /bin/cat > "${ffmpegInputLog}"`,
      ].join("\n") + "\n",
    );
    chmodSync(fakeFfmpeg, 0o755);

    const viewerLinkId = "test_live_view_token_1";
    const expectedTicket = "test-stream-ticket";
    let liveViewCalls = 0;
    let ticketCalls = 0;
    let seenAuthHeader: string | undefined;
    let seenTicketViewerId: string | undefined;
    let seenWsAuthTicket: string | undefined;
    let wsPathSeen: string | undefined;
    let wsClosedCount = 0;
    const sockets = new Set<Duplex>();

    const server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "POST" && url.pathname === "/v1/live-view") {
        liveViewCalls += 1;
        seenAuthHeader = req.headers.authorization;
        if (liveViewCalls === 1) {
          res.writeHead(503, { "content-type": "application/json", "retry-after": "0" });
          res.end(JSON.stringify({ error: "live_view_busy", message: "warming up" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: {
              sessionId: "sess-cloud-1",
              deviceId: "dev-cloud-1",
              workspaceId: "ws-cloud-1",
              mode: "view",
              expiresAt: Date.now() + 60_000,
            },
          }),
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/v1/workspaces/ws-cloud-1/devices/dev-cloud-1/stream/ticket") {
        ticketCalls += 1;
        let raw = "";
        req.on("data", (chunk: Buffer) => {
          raw += chunk.toString("utf8");
        });
        req.on("end", () => {
          try {
            const parsed = JSON.parse(raw) as { viewer_id?: string };
            seenTicketViewerId = parsed.viewer_id;
          } catch {}
          const addr = server.address();
          const port = addr && typeof addr === "object" ? addr.port : 0;
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              data: {
                ticket: expectedTicket,
                wsUrl: `ws://127.0.0.1:${port}`,
              },
            }),
          );
        });
        return;
      }
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
    });

    server.on("upgrade", (req, socket) => {
      sockets.add(socket);
      wsPathSeen = req.url;
      socket.on("error", () => {});
      socket.on("close", () => {
        wsClosedCount += 1;
        sockets.delete(socket);
      });
      const key = req.headers["sec-websocket-key"];
      assert.equal(typeof key, "string");
      const wsMagicGuid = ["258EAFA5", "E914", "47DA", "95CA", "C5AB0DC85B11"].join("-");
      const accept = createHash("sha1")
        .update(`${key}${wsMagicGuid}`)
        .digest("base64");
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          "",
        ].join("\r\n"),
      );
      let authed = false;
      socket.on("data", (chunk: Buffer) => {
        if (!authed) {
          authed = true;
          const text = decodeMaskedClientWsText(chunk);
          if (text) {
            try {
              const msg = JSON.parse(text) as { type?: string; ticket?: string };
              if (msg.type === "auth") seenWsAuthTicket = msg.ticket;
            } catch {}
          }
          const cfg = makeRelayPacket(1n << 63n, Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1e]));
          const idr = makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x84]));
          const audio = makeRelayPacket(1n << 60n, Buffer.from([0xaa, 0xbb]));
          socket.write(encodeWsFrame(0x2, audio));
          socket.write(encodeWsFrame(0x2, cfg));
          socket.write(encodeWsFrame(0x2, idr));
          return;
        }
        if ((chunk[0]! & 0x0f) === 0x08) {
          socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
          socket.end();
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const apiBase = `http://127.0.0.1:${address.port}`;
    const loopbackWsUrl = `ws://127.0.0.1:${address.port}`;
    const testLoopbackWsValidator = (raw: unknown): string | null =>
      typeof raw === "string" && raw === loopbackWsUrl ? raw : null;

    try {
      const controller = new AbortController();
      const frames: CloudCapturedFrame[] = [];
      const statuses: string[] = [];
      let metaSeen: { sessionId: string; deviceId: string; workspaceId: string } | undefined;
      let handle!: ReturnType<typeof startCloudFrameStream>;
      const gotFrame = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for decoded Cloud relay frame")), 5_000);
        handle = startCloudFrameStream({
          liveViewUrl: `https://app.lusor.ai/live/${viewerLinkId}`,
          apiUrl: apiBase,
          expectedDeviceId: "dev-cloud-1",
          validateWsUrl: testLoopbackWsValidator,
          signal: controller.signal,
          env: { PATH: tempBin },
          minIntervalMs: 0,
          onMeta: (meta) => {
            metaSeen = meta;
          },
          onFrame: (frame) => {
            clearTimeout(timer);
            frames.push(frame);
            resolve();
          },
          onStatus: (status) => {
            statuses.push(status);
          },
        });
      });

      await gotFrame;
      await handle.stop();

      assert.equal(liveViewCalls, 2);
      assert.equal(ticketCalls, 1);
      assert.equal(seenAuthHeader, `Bearer ${viewerLinkId}`);
      assert.ok(seenTicketViewerId?.startsWith("pi-roam-"));
      assert.equal(wsPathSeen, "/v1/workspaces/ws-cloud-1/devices/dev-cloud-1/stream");
      assert.equal(seenWsAuthTicket, expectedTicket);
      assert.deepEqual(metaSeen, {
        sessionId: "sess-cloud-1",
        deviceId: "dev-cloud-1",
        workspaceId: "ws-cloud-1",
      });
      assert.equal(frames.length >= 1, true);
      assert.equal(frames[0]!.deviceId, "dev-cloud-1");
      assert.equal(frames[0]!.mime, "image/png");
      assert.equal(frames[0]!.width, 720);
      assert.equal(frames[0]!.height, 1280);
      assert.ok(statuses.includes("streaming"));

      const closeDeadline = Date.now() + 2_000;
      while (wsClosedCount === 0 && Date.now() < closeDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(wsClosedCount >= 1);

      const rejectedStatuses: { status: string; error: string | null }[] = [];
      const rejectedFrames: CloudCapturedFrame[] = [];
      const rejectedHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerLinkId}`,
        apiUrl: apiBase,
        expectedDeviceId: "dev-cloud-1",
        signal: new AbortController().signal,
        env: { PATH: tempBin },
        onFrame: (frame) => rejectedFrames.push(frame),
        onStatus: (status, error) => rejectedStatuses.push({ status, error }),
      });
      await rejectedHandle.done;
      assert.equal(rejectedFrames.length, 0);
      assert.equal(rejectedStatuses.at(-1)?.status, "error");

      const fallbackFrames: CloudCapturedFrame[] = [];
      let fallbackCalls = 0;
      let fallbackDeviceSeen = "";
      let fbHandle!: ReturnType<typeof startCloudFrameStream>;
      const gotFallback = new Promise<void>((resolve) => {
        fbHandle = startCloudFrameStream({
          liveViewUrl: `https://app.lusor.ai/live/${viewerLinkId}`,
          apiUrl: apiBase,
          signal: new AbortController().signal,
          env: { PATH: "/nonexistent-dir-without-ffmpeg" },
          minIntervalMs: 0,
          fallbackPollMs: 500,
          fetchFallbackScreenshot: async (_sig, deviceId) => {
            fallbackCalls += 1;
            fallbackDeviceSeen = deviceId;
            return fallbackPng;
          },
          onFrame: (frame) => {
            fallbackFrames.push(frame);
            resolve();
          },
        });
      });

      await gotFallback;
      await fbHandle.stop();
      assert.equal(fallbackCalls >= 1, true);
      assert.equal(fallbackDeviceSeen, "dev-cloud-1");
      assert.equal(fallbackFrames[0]!.deviceId, "dev-cloud-1");
      assert.equal(fallbackFrames[0]!.width, 390);
      assert.equal(fallbackFrames[0]!.height, 844);

      const endedStatuses: { status: string; error: string | null }[] = [];
      const endedHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerLinkId}`,
        apiUrl: apiBase,
        signal: new AbortController().signal,
        fetchFn: async () =>
          new Response(JSON.stringify({ error: "live_view_ended", message: "ended" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
        onFrame: () => {},
        onStatus: (status, error) => endedStatuses.push({ status, error }),
      });
      await endedHandle.done;
      assert.deepEqual(endedStatuses.at(-1), { status: "idle", error: null });
    } finally {
      for (const s of sockets) s.destroy();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempBin, { recursive: true, force: true });
    }
  });

  it("gates refreshScreenshot by canControl, enforces MAX_LIVE_FRAME_BYTES, and renders via readFrame", async () => {
    const png = makeMinimalPng(720, 1560);
    let seq = 0;

    await assert.rejects(
      () =>
        captureBoundCloudScreenshot({
          canControl: false,
          deviceId: "cloud-1",
          epoch: 1,
          nextSeq: () => ++seq,
          fetchScreenshot: async () => ({ mime: "image/png", width: 720, height: 1560, bytes: png }),
        }),
      LiveViewPermissionError,
    );
    assert.equal(seq, 0);

    await assert.rejects(
      () =>
        captureBoundCloudScreenshot({
          canControl: true,
          deviceId: "cloud-1",
          epoch: 1,
          nextSeq: () => ++seq,
          fetchScreenshot: async () => ({
            mime: "image/png",
            width: 720,
            height: 1560,
            bytes: new Uint8Array(MAX_LIVE_FRAME_BYTES + 1),
          }),
        }),
      LiveViewValidationError,
    );

    const frame = await captureBoundCloudScreenshot({
      canControl: true,
      deviceId: "cloud-1",
      epoch: 2,
      nextSeq: () => ++seq,
      fetchScreenshot: async () => ({ mime: "image/png", width: 720, height: 1560, bytes: png }),
      now: () => 5_000,
    });
    assert.equal(frame.seq, 1);
    assert.equal(frame.epoch, 2);
    assert.equal(frame.deviceId, "cloud-1");
    assert.equal(frame.byteLength, png.byteLength);

    const served = selectBoundLiveFrame(frame, { selectedDeviceId: "cloud-1", streamEpoch: 2 }, { seq: 1, epoch: 2 });
    assert.ok(served);
    assert.equal(served.mime, "image/png");
    assert.equal(served.width, 720);
    assert.equal(served.height, 1560);
    assert.deepEqual(Buffer.from(served.bytes), png);

    const ownSource = readFileSync(join(ROAM_ROOT, "own.ts"), "utf8");
    assert.ok(ownSource.includes("refreshScreenshot: method("));
    assert.ok(ownSource.includes('"refreshScreenshot"'));
    const serverSource = readFileSync(join(ROAM_ROOT, "server.ts"), "utf8");
    assert.ok(serverSource.includes("refreshScreenshot: async ({ deviceId }, ctx) => {\n          requireControl();"));
  });

  it("paints Cloud interact and scrape screenshots into liveTracker and retains the last frame after task completion", async () => {
    const interactPng = makeMinimalPng(540, 1200);
    const scrapeJpeg = makeMinimalJpeg(720, 1280);
    const interactDataUrl = `data:image/png;base64,${interactPng.toString("base64")}`;
    const scrapeRawBase64 = scrapeJpeg.toString("base64");

    const decoded = decodeInlineScreenshot(interactDataUrl);
    assert.ok(decoded);
    assert.equal(decoded.mime, "image/png");
    assert.equal(decoded.width, 540);
    assert.equal(decoded.height, 1200);

    const tracker = createSessionLiveTracker();
    const capturedShots: TrackedLiveScreenshotInput[] = [];
    const responses = new Map<string, { status: number; body: unknown }>([
      ["POST /v1/interact", { status: 200, body: { id: "it-shot-1", liveViewUrl: "https://app.lusor.ai/live/test_live_view_token_1" } }],
      [
        "GET /v1/interact/it-shot-1",
        {
          status: 200,
          body: {
            status: "completed",
            output: JSON.stringify([{ type: "screenshot", screenshot: interactDataUrl }]),
            data: { screenshot: interactDataUrl },
            error: null,
            liveViewUrl: "https://app.lusor.ai/live/test_live_view_token_1",
          },
        },
      ],
      ["POST /v1/scrape", { status: 200, body: { id: "sc-shot-1", liveViewUrl: "https://app.lusor.ai/live/test_live_view_token_1" } }],
      [
        "GET /v1/scrape/sc-shot-1",
        {
          status: 200,
          body: {
            status: "completed",
            screenshot: scrapeRawBase64,
            markdown: "# Settings",
            error: null,
            liveViewUrl: "https://app.lusor.ai/live/test_live_view_token_1",
          },
        },
      ],
    ]);

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      const hit = responses.get(key);
      assert.ok(hit, `Unexpected request: ${key}`);
      return new Response(JSON.stringify(hit.body), {
        status: hit.status,
        headers: { "content-type": "application/json" },
      });
    };

    const service = createLusorService({
      env: { LUSOR_API_KEY: "lus_test_key" },
      createClient: () => new LusorCloudClient({ apiKey: "lus_test_key", fetchFn: fakeFetch }),
      pollIntervalMs: 1,
    });

    await service.interact(
      { url: "app://settings", direct: [{ type: "screenshot" }], device: "cloud-1" },
      {
        onTaskUpdate: (patch) => tracker.update("sess-1", "thing-1", patch),
        onScreenshot: (shot) => {
          capturedShots.push(shot);
          tracker.recordScreenshot("sess-1", "thing-1", shot);
        },
      },
    );

    assert.equal(capturedShots.length, 1);
    const trackedInteractShot = tracker.getScreenshot("sess-1", "thing-1", "cloud-1");
    assert.ok(trackedInteractShot);
    assert.equal(trackedInteractShot.mime, "image/png");
    assert.equal(trackedInteractShot.width, 540);
    assert.equal(trackedInteractShot.height, 1200);
    assert.equal(isLiveTaskActive(tracker.get("sess-1", "thing-1")), false);

    const retainedFrame: LiveFrameRecord = {
      seq: trackedInteractShot.seq,
      epoch: 1,
      deviceId: "cloud-1",
      mime: trackedInteractShot.mime,
      width: trackedInteractShot.width,
      height: trackedInteractShot.height,
      bytes: trackedInteractShot.bytes,
      byteLength: trackedInteractShot.byteLength,
      updatedAt: trackedInteractShot.updatedAt,
    };
    const stillReadable = selectBoundLiveFrame(
      retainedFrame,
      { selectedDeviceId: "cloud-1", streamEpoch: 1 },
      { seq: retainedFrame.seq, epoch: 1 },
    );
    assert.ok(stillReadable);
    assert.deepEqual(Buffer.from(stillReadable.bytes), interactPng);

    assert.equal(
      selectBoundLiveFrame(retainedFrame, { selectedDeviceId: "cloud-2", streamEpoch: 2 }, { seq: retainedFrame.seq, epoch: 1 }),
      null,
    );

    await service.scrape(
      { url: "app://settings", formats: ["screenshot"], device: "cloud-1" },
      {
        onTaskUpdate: (patch) => tracker.update("sess-1", "thing-1", patch),
        onScreenshot: (shot) => {
          capturedShots.push(shot);
          tracker.recordScreenshot("sess-1", "thing-1", shot);
        },
      },
    );
    assert.equal(capturedShots.length, 2);
    const trackedScrapeShot = tracker.getScreenshot("sess-1", "thing-1", "cloud-1");
    assert.ok(trackedScrapeShot);
    assert.equal(trackedScrapeShot.mime, "image/jpeg");
    assert.equal(trackedScrapeShot.width, 720);
    assert.equal(trackedScrapeShot.height, 1280);

    assert.equal(
      tracker.recordScreenshot("sess-1", "thing-1", {
        deviceId: "cloud-1",
        mime: "image/png",
        width: 100,
        height: 100,
        bytes: new Uint8Array(MAX_LIVE_FRAME_BYTES + 1),
      }),
      null,
    );
    tracker.clearScreenshots("sess-1", "thing-1");
    assert.equal(tracker.getScreenshot("sess-1", "thing-1", "cloud-1"), null);
  });

  it("removes iframe from live-view-pane.tsx and exposes Refresh screen for Cloud phones", () => {
    const paneSource = readFileSync(join(ROAM_ROOT, "live-view-pane.tsx"), "utf8");
    const cssSource = readFileSync(join(ROAM_ROOT, "live-view-pane.module.css"), "utf8");
    assert.equal(paneSource.includes("<iframe"), false, "live-view-pane.tsx must not render an iframe");
    assert.equal(paneSource.includes("data-lusor-cloud-iframe"), false);
    assert.equal(cssSource.includes(".cloudFrame"), false);
    assert.ok(paneSource.includes("data-lusor-refresh-screen"));
    assert.ok(paneSource.includes("control.refreshScreenshot("));
  });

  it("drops mismatched boot.deviceId frames and rejects device-less screenshots in liveTracker", async () => {
    assert.deepEqual(
      resolveCloudFrameDeviceBinding({
        selectedDeviceId: "phone-a",
        selectedRoute: "cloud",
        confirmedDeviceId: "phone-b",
      }),
      { kind: "drop", reason: "device_mismatch" },
    );
    assert.deepEqual(
      resolveCloudFrameDeviceBinding({
        selectedDeviceId: null,
        selectedRoute: null,
        confirmedDeviceId: "phone-b",
      }),
      { kind: "accept", deviceId: "phone-b", bindSelection: true },
    );
    assert.deepEqual(
      resolveCloudFrameDeviceBinding({
        selectedDeviceId: "phone-a",
        selectedRoute: "cloud",
        confirmedDeviceId: "phone-a",
      }),
      { kind: "accept", deviceId: "phone-a", bindSelection: false },
    );
    assert.deepEqual(
      resolveCloudFrameDeviceBinding({
        selectedDeviceId: "phone-a",
        selectedRoute: "adb",
        confirmedDeviceId: "phone-a",
      }),
      { kind: "drop", reason: "route_mismatch" },
    );
    assert.deepEqual(
      resolveCloudFrameDeviceBinding({
        selectedDeviceId: null,
        selectedRoute: null,
        confirmedDeviceId: "   ",
      }),
      { kind: "drop", reason: "missing_device" },
    );

    let ticketCalled = false;
    let fallbackCalled = false;
    const mismatchFrames: CloudCapturedFrame[] = [];
    const mismatchStatuses: { status: string; error: string | null }[] = [];
    const mismatchHandle = startCloudFrameStream({
      liveViewUrl: "https://app.lusor.ai/live/test_live_view_mismatch_1",
      apiUrl: "https://api.example.test",
      expectedDeviceId: "phone-a",
      signal: new AbortController().signal,
      fetchFn: async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/v1/live-view")) {
          return new Response(
            JSON.stringify({
              data: {
                sessionId: "sess-mismatch",
                deviceId: "phone-b",
                workspaceId: "ws-1",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        ticketCalled = true;
        return new Response("{}", { status: 500 });
      },
      fetchFallbackScreenshot: async () => {
        fallbackCalled = true;
        return makeMinimalPng(390, 844);
      },
      onFrame: (frame) => mismatchFrames.push(frame),
      onStatus: (status, error) => mismatchStatuses.push({ status, error }),
    });
    await mismatchHandle.done;
    assert.equal(ticketCalled, false);
    assert.equal(fallbackCalled, false);
    assert.equal(mismatchFrames.length, 0);
    assert.deepEqual(mismatchStatuses.at(-1), { status: "idle", error: null });

    const tracker = createSessionLiveTracker();
    const phoneAPng = makeMinimalPng(540, 1200);
    const phoneBPng = makeMinimalPng(720, 1560);
    const storedA = tracker.recordScreenshot("sess-bind", "thing-1", {
      deviceId: "phone-a",
      mime: "image/png",
      width: 540,
      height: 1200,
      bytes: phoneAPng,
    });
    assert.ok(storedA);
    assert.equal(storedA.deviceId, "phone-a");

    assert.equal(
      tracker.recordScreenshot("sess-bind", "thing-1", {
        deviceId: null,
        mime: "image/png",
        width: 720,
        height: 1560,
        bytes: phoneBPng,
      }),
      null,
    );
    assert.equal(
      tracker.recordScreenshot("sess-bind", "thing-1", {
        deviceId: "   ",
        mime: "image/png",
        width: 720,
        height: 1560,
        bytes: phoneBPng,
      }),
      null,
    );
    assert.equal(
      tracker.recordScreenshot("sess-bind", "thing-1", {
        mime: "image/png",
        width: 720,
        height: 1560,
        bytes: phoneBPng,
      }),
      null,
    );

    const stillA = tracker.getScreenshot("sess-bind", "thing-1", "phone-a");
    assert.ok(stillA);
    assert.equal(stillA.deviceId, "phone-a");
    assert.deepEqual(Buffer.from(stillA.bytes), phoneAPng);
    assert.equal(tracker.getScreenshot("sess-bind", "thing-1", "phone-b"), null);
    assert.equal(tracker.getScreenshot("sess-bind", "thing-1", ""), null);
  });

  it("never fetches remote screenshot URLs from tool output while still painting inline base64 and Uint8Array screenshots", async () => {
    const inlinePng = makeMinimalPng(540, 1200);
    const decodedBytes = decodeInlineScreenshot(inlinePng);
    assert.ok(decodedBytes);
    assert.equal(decodedBytes.mime, "image/png");
    assert.equal(decodedBytes.width, 540);
    assert.equal(decodedBytes.height, 1200);

    const seenUrls: string[] = [];
    const originalGlobalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(`GLOBAL:${url}`);
      throw new Error(`Unexpected global fetch to ${url}`);
    }) as typeof fetch;

    try {
      const apiResponses = new Map<string, { status: number; body: unknown }>([
        ["POST /v1/interact", { status: 200, body: { id: "it-ssrf-1" } }],
        [
          "GET /v1/interact/it-ssrf-1",
          {
            status: 200,
            body: {
              status: "completed",
              output: JSON.stringify({ screenshot: "https://evil.example/ssrf-from-output.png" }),
              data: { screenshot: "https://evil.example/ssrf-from-data.png" },
              error: null,
            },
          },
        ],
        ["POST /v1/scrape", { status: 200, body: { id: "sc-ssrf-1" } }],
        [
          "GET /v1/scrape/sc-ssrf-1",
          {
            status: 200,
            body: {
              status: "completed",
              screenshot: "https://evil.example/ssrf-from-scrape.png",
              markdown: "# Screen",
              error: null,
            },
          },
        ],
      ]);

      const fakeApiFetch: typeof fetch = async (input, init) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        seenUrls.push(url.toString());
        const key = `${init?.method ?? "GET"} ${url.pathname}`;
        const hit = apiResponses.get(key);
        assert.ok(hit, `Unexpected API request: ${key}`);
        return new Response(JSON.stringify(hit.body), {
          status: hit.status,
          headers: { "content-type": "application/json" },
        });
      };

      const service = createLusorService({
        env: { LUSOR_API_KEY: "lus_test_key" },
        createClient: () => new LusorCloudClient({ apiKey: "lus_test_key", fetchFn: fakeApiFetch }),
        pollIntervalMs: 1,
      });

      const shots: TrackedLiveScreenshotInput[] = [];
      await service.interact(
        { url: "app://settings", direct: [{ type: "screenshot" }], device: "cloud-1" },
        { onScreenshot: (shot) => shots.push(shot) },
      );
      await service.scrape(
        { url: "app://settings", formats: ["screenshot"], device: "cloud-1" },
        { onScreenshot: (shot) => shots.push(shot) },
      );

      assert.equal(shots.length, 0);
      assert.equal(
        seenUrls.some((url) => url.includes("evil.example") || url.startsWith("GLOBAL:")),
        false,
        `Unexpected outbound fetch URLs: ${seenUrls.join(", ")}`,
      );
    } finally {
      globalThis.fetch = originalGlobalFetch;
    }
  });

  it("catches stalled response.text() timeout rejections cleanly in live-view boot and stream ticket mint without unhandled rejections", async () => {
    const tempBin = mkdtempSync(join(tmpdir(), "lusor-body-timeout-"));
    const fakeFfmpeg = join(tempBin, "ffmpeg");
    writeFileSync(fakeFfmpeg, "#!/bin/sh\nexit 0\n");
    chmodSync(fakeFfmpeg, 0o755);

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const keepAlive = setInterval(() => {}, 50);

    const makeStalledTextResponse = (reqSignal: AbortSignal | null | undefined): Response =>
      ({
        ok: true,
        status: 200,
        redirected: false,
        type: "basic",
        headers: new Headers({ "content-type": "application/json" }),
        body: null,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            const abort = () => reject(reqSignal?.reason ?? new Error("Body read timed out for token_secret_live_view_999"));
            if (reqSignal?.aborted) {
              abort();
              return;
            }
            reqSignal?.addEventListener("abort", abort, { once: true });
          }),
      }) as unknown as Response;

    try {
      const bootToken = "token_secret_live_view_999";
      const bootStatuses: { status: string; error: string | null }[] = [];
      const bootHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${bootToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 25,
        signal: new AbortController().signal,
        fetchFn: async (_input, init) => makeStalledTextResponse(init?.signal),
        onFrame: () => {},
        onStatus: (status, error) => bootStatuses.push({ status, error }),
      });
      await bootHandle.done;
      const lastBoot = bootStatuses.at(-1);
      assert.equal(lastBoot?.status, "error");
      assert.equal(lastBoot?.error?.includes(bootToken), false);

      const fallbackPng = makeMinimalPng(390, 844);
      const ticketFallbackFrames: CloudCapturedFrame[] = [];
      let ticketFallbackHandle!: ReturnType<typeof startCloudFrameStream>;
      const gotTicketFallback = new Promise<void>((resolve) => {
        ticketFallbackHandle = startCloudFrameStream({
          liveViewUrl: `https://app.lusor.ai/live/${bootToken}`,
          apiUrl: "https://api.example.test",
          requestTimeoutMs: 25,
          fallbackPollMs: 500,
          env: { PATH: tempBin },
          signal: new AbortController().signal,
          fetchFn: async (input, init) => {
            const url = typeof input === "string" ? input : input.toString();
            if (url.endsWith("/v1/live-view")) {
              return new Response(
                JSON.stringify({
                  data: {
                    sessionId: "sess-ticket-timeout",
                    deviceId: "dev-timeout-1",
                    workspaceId: "ws-timeout-1",
                  },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            return makeStalledTextResponse(init?.signal);
          },
          fetchFallbackScreenshot: async (_sig, deviceId) => {
            assert.equal(deviceId, "dev-timeout-1");
            return fallbackPng;
          },
          onFrame: (frame) => {
            ticketFallbackFrames.push(frame);
            resolve();
          },
        });
      });
      await gotTicketFallback;
      await ticketFallbackHandle.stop();
      assert.equal(ticketFallbackFrames.length, 1);
      assert.equal(ticketFallbackFrames[0]!.deviceId, "dev-timeout-1");

      const ticketNoFallbackStatuses: { status: string; error: string | null }[] = [];
      const ticketErrorHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${bootToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 25,
        env: { PATH: tempBin },
        signal: new AbortController().signal,
        fetchFn: async (input, init) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/v1/live-view")) {
            return new Response(
              JSON.stringify({
                data: {
                  sessionId: "sess-ticket-timeout-2",
                  deviceId: "dev-timeout-2",
                  workspaceId: "ws-timeout-2",
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return makeStalledTextResponse(init?.signal);
        },
        onFrame: () => {},
        onStatus: (status, error) => ticketNoFallbackStatuses.push({ status, error }),
      });
      await ticketErrorHandle.done;
      const lastTicket = ticketNoFallbackStatuses.at(-1);
      assert.equal(lastTicket?.status, "error");
      assert.equal(lastTicket?.error?.includes(bootToken), false);

      await new Promise((r) => setTimeout(r, 20));
      assert.equal(unhandled.length, 0, `Expected zero unhandled rejections, saw: ${String(unhandled)}`);

      const serverSource = readFileSync(join(ROAM_ROOT, "server.ts"), "utf8");
      const doneCatchMatches = serverSource.match(/handle\.done\.catch\(/g) ?? [];
      assert.equal(doneCatchMatches.length, 2, "Expected handle.done.catch() on both Cloud and local streams in server.ts");
    } finally {
      clearInterval(keepAlive);
      process.off("unhandledRejection", onUnhandled);
      rmSync(tempBin, { recursive: true, force: true });
    }
  });

  it("ignores mismatched input.device on by-ID interact and scrape screenshots and requires confirmed task device", async () => {
    const png = makeMinimalPng(540, 1200);
    const dataUrl = `data:image/png;base64,${png.toString("base64")}`;

    const responses = new Map<string, { status: number; body: unknown }>([
      ["POST /v1/interact/it-tracked", { status: 200, body: { id: "it-tracked" } }],
      [
        "GET /v1/interact/it-tracked",
        { status: 200, body: { status: "completed", output: "ok", data: { screenshot: dataUrl }, error: null } },
      ],
      ["POST /v1/interact/it-resp-dev", { status: 200, body: { id: "it-resp-dev" } }],
      [
        "GET /v1/interact/it-resp-dev",
        {
          status: 200,
          body: {
            status: "completed",
            output: "ok",
            device_id: "cloud-from-response",
            data: { screenshot: dataUrl },
            error: null,
          },
        },
      ],
      ["POST /v1/interact/it-unconfirmed", { status: 200, body: { id: "it-unconfirmed" } }],
      [
        "GET /v1/interact/it-unconfirmed",
        { status: 200, body: { status: "completed", output: "ok", data: { screenshot: dataUrl }, error: null } },
      ],
      [
        "GET /v1/scrape/sc-tracked",
        { status: 200, body: { status: "completed", screenshot: dataUrl, markdown: "# ok", error: null } },
      ],
      [
        "GET /v1/scrape/sc-resp-dev",
        {
          status: 200,
          body: {
            status: "completed",
            deviceId: "cloud-scrape-response",
            screenshot: dataUrl,
            markdown: "# ok",
            error: null,
          },
        },
      ],
      [
        "GET /v1/scrape/sc-unconfirmed",
        { status: 200, body: { status: "completed", screenshot: dataUrl, markdown: "# ok", error: null } },
      ],
      ["POST /v1/interact", { status: 200, body: { id: "it-fresh", device_id: "cloud-assigned" } }],
      [
        "GET /v1/interact/it-fresh",
        { status: 200, body: { status: "completed", output: "ok", data: { screenshot: dataUrl }, error: null } },
      ],
    ]);

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      const hit = responses.get(key);
      assert.ok(hit, `Unexpected request: ${key}`);
      return new Response(JSON.stringify(hit.body), {
        status: hit.status,
        headers: { "content-type": "application/json" },
      });
    };

    const service = createLusorService({
      env: { LUSOR_API_KEY: "lus_test_key" },
      createClient: () => new LusorCloudClient({ apiKey: "lus_test_key", fetchFn: fakeFetch }),
      pollIntervalMs: 1,
    });

    const tracker = createSessionLiveTracker();
    const published: TrackedLiveScreenshotInput[] = [];
    const callOpts = () => ({
      onTaskUpdate: (patch: SessionLiveTaskPatch) => tracker.update("sess-byid", "thing-1", patch),
      onScreenshot: (shot: TrackedLiveScreenshotInput) => {
        published.push(shot);
        tracker.recordScreenshot("sess-byid", "thing-1", shot);
      },
      getTrackedTask: () => tracker.get("sess-byid", "thing-1"),
    });

    tracker.update("sess-byid", "thing-1", {
      taskId: "it-tracked",
      kind: "interact",
      deviceId: "cloud-confirmed-1",
      status: "processing",
      finished: false,
    });
    await service.interact(
      { id: "it-tracked", direct: [{ type: "screenshot" }], device: "spoofed-device" },
      callOpts(),
    );
    assert.equal(published.length, 1);
    assert.equal(published[0]!.deviceId, "cloud-confirmed-1");
    assert.equal(tracker.get("sess-byid", "thing-1")?.deviceId, "cloud-confirmed-1");
    assert.equal(tracker.getScreenshot("sess-byid", "thing-1", "spoofed-device"), null);
    assert.ok(tracker.getScreenshot("sess-byid", "thing-1", "cloud-confirmed-1"));

    await service.interact(
      { id: "it-resp-dev", direct: [{ type: "screenshot" }], device: "spoofed-device" },
      callOpts(),
    );
    assert.equal(published.length, 2);
    assert.equal(published[1]!.deviceId, "cloud-from-response");
    assert.equal(tracker.getScreenshot("sess-byid", "thing-1", "spoofed-device"), null);

    const beforeUnconfirmedInteract = published.length;
    await service.interact(
      { id: "it-unconfirmed", direct: [{ type: "screenshot" }], device: "spoofed-device" },
      callOpts(),
    );
    assert.equal(published.length, beforeUnconfirmedInteract);
    assert.equal(tracker.getScreenshot("sess-byid", "thing-1", "spoofed-device"), null);

    tracker.update("sess-byid", "thing-1", {
      taskId: "sc-tracked",
      kind: "scrape",
      deviceId: "cloud-confirmed-scrape",
      status: "processing",
      finished: false,
    });
    await service.scrape({ id: "sc-tracked", device: "spoofed-device" }, callOpts());
    assert.equal(published.length, 3);
    assert.equal(published[2]!.deviceId, "cloud-confirmed-scrape");
    assert.equal(tracker.get("sess-byid", "thing-1")?.deviceId, "cloud-confirmed-scrape");
    assert.equal(tracker.getScreenshot("sess-byid", "thing-1", "spoofed-device"), null);

    await service.scrape({ id: "sc-resp-dev", device: "spoofed-device" }, callOpts());
    assert.equal(published.length, 4);
    assert.equal(published[3]!.deviceId, "cloud-scrape-response");

    const beforeUnconfirmedScrape = published.length;
    await service.scrape({ id: "sc-unconfirmed", device: "spoofed-device" }, callOpts());
    assert.equal(published.length, beforeUnconfirmedScrape);
    assert.equal(tracker.getScreenshot("sess-byid", "thing-1", "spoofed-device"), null);

    await service.interact(
      { url: "app://settings", direct: [{ type: "screenshot" }], device: "requested-device" },
      callOpts(),
    );
    assert.equal(published.length, 5);
    assert.equal(published[4]!.deviceId, "cloud-assigned");
  });

  it("gates Cloud screenshot fallback by canControl, skips unconfirmed boot fallback, and bounds fallback by liveness and attempts", async () => {
    assert.equal(canUseCloudScreenshotFallback({ canControl: false, hasCloudApiKey: true }), false);
    assert.equal(canUseCloudScreenshotFallback({ canControl: false, hasCloudApiKey: false }), false);
    assert.equal(canUseCloudScreenshotFallback({ canControl: true, hasCloudApiKey: false }), false);
    assert.equal(canUseCloudScreenshotFallback({ canControl: true, hasCloudApiKey: true }), true);

    const serverSource = readFileSync(join(ROAM_ROOT, "server.ts"), "utf8");
    assert.ok(serverSource.includes("resolveCloudLiveViewBootstrap({"));
    assert.equal(serverSource.includes("resolveCloudApiUrl"), false);
    assert.ok(serverSource.includes("canControl: admitted.canControl"));
    assert.ok(serverSource.includes("isTaskActive: isCloudTaskStillActive"));
    assert.ok(
      serverSource.includes(
        "client.getDeviceScreenshot(binding.deviceId, wsId, sig, undefined, 0)",
      ),
    );

    const png = makeMinimalPng(390, 844);
    const viewerToken = "test_live_view_fallback_gate_1";

    let readOnlyFallbackCalls = 0;
    const readOnlyAllowFallback = canUseCloudScreenshotFallback({ canControl: false, hasCloudApiKey: true });
    const readOnlyStatuses: { status: string; error: string | null }[] = [];
    const readOnlyHandle = startCloudFrameStream({
      liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
      apiUrl: "https://api.example.test",
      signal: new AbortController().signal,
      env: { PATH: "/nonexistent-dir-without-ffmpeg" },
      fetchFn: async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/v1/live-view")) {
          return new Response(
            JSON.stringify({ data: { sessionId: "sess-ro", deviceId: "dev-ro", workspaceId: "ws-ro" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response("{}", { status: 500 });
      },
      fetchFallbackScreenshot: readOnlyAllowFallback
        ? async () => {
            readOnlyFallbackCalls += 1;
            return png;
          }
        : undefined,
      onFrame: () => {},
      onStatus: (status, error) => readOnlyStatuses.push({ status, error }),
    });
    await readOnlyHandle.done;
    assert.equal(readOnlyFallbackCalls, 0);
    assert.equal(readOnlyStatuses.at(-1)?.status, "error");

    let bootErrFallbackCalls = 0;
    const bootErrStatuses: { status: string; error: string | null }[] = [];
    const bootErrHandle = startCloudFrameStream({
      liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
      apiUrl: "https://api.example.test",
      expectedDeviceId: "dev-unconfirmed",
      isTaskActive: () => true,
      signal: new AbortController().signal,
      fetchFn: async () => new Response(JSON.stringify({ error: "internal_error" }), { status: 500 }),
      fetchFallbackScreenshot: async () => {
        bootErrFallbackCalls += 1;
        return png;
      },
      onFrame: () => {},
      onStatus: (status, error) => bootErrStatuses.push({ status, error }),
    });
    await bootErrHandle.done;
    assert.equal(bootErrFallbackCalls, 0);
    assert.equal(bootErrStatuses.at(-1)?.status, "error");

    let endedFallbackCalls = 0;
    const endedStatuses: { status: string; error: string | null }[] = [];
    const endedHandle = startCloudFrameStream({
      liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
      apiUrl: "https://api.example.test",
      expectedDeviceId: "dev-ended",
      isTaskActive: () => true,
      signal: new AbortController().signal,
      fetchFn: async () =>
        new Response(JSON.stringify({ error: "live_view_ended" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      fetchFallbackScreenshot: async () => {
        endedFallbackCalls += 1;
        return png;
      },
      onFrame: () => {},
      onStatus: (status, error) => endedStatuses.push({ status, error }),
    });
    await endedHandle.done;
    assert.equal(endedFallbackCalls, 0);
    assert.deepEqual(endedStatuses.at(-1), { status: "idle", error: null });

    let activeFlag = true;
    let taskActiveFallbackCalls = 0;
    const taskActiveStatuses: { status: string; error: string | null }[] = [];
    const taskActiveHandle = startCloudFrameStream({
      liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
      apiUrl: "https://api.example.test",
      isTaskActive: () => activeFlag,
      fallbackPollMs: 15,
      fallbackMaxAttempts: 10,
      fallbackLivenessIntervalMs: 60_000,
      env: { PATH: "/nonexistent-dir-without-ffmpeg" },
      signal: new AbortController().signal,
      fetchFn: async () =>
        new Response(
          JSON.stringify({ data: { sessionId: "sess-act", deviceId: "dev-act", workspaceId: "ws-act" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      fetchFallbackScreenshot: async () => {
        taskActiveFallbackCalls += 1;
        if (taskActiveFallbackCalls >= 2) activeFlag = false;
        return png;
      },
      onFrame: () => {},
      onStatus: (status, error) => taskActiveStatuses.push({ status, error }),
    });
    await taskActiveHandle.done;
    assert.equal(taskActiveFallbackCalls, 2);
    assert.deepEqual(taskActiveStatuses.at(-1), { status: "idle", error: null });

    let liveViewPollCount = 0;
    let livenessFallbackCalls = 0;
    const livenessStatuses: { status: string; error: string | null }[] = [];
    const livenessHandle = startCloudFrameStream({
      liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
      apiUrl: "https://api.example.test",
      isTaskActive: () => true,
      fallbackPollMs: 15,
      fallbackMaxAttempts: 10,
      fallbackLivenessIntervalMs: 15,
      env: { PATH: "/nonexistent-dir-without-ffmpeg" },
      signal: new AbortController().signal,
      fetchFn: async () => {
        liveViewPollCount += 1;
        if (liveViewPollCount === 1) {
          return new Response(
            JSON.stringify({ data: { sessionId: "sess-live", deviceId: "dev-live", workspaceId: "ws-live" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ error: "live_view_ended" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      },
      fetchFallbackScreenshot: async () => {
        livenessFallbackCalls += 1;
        return png;
      },
      onFrame: () => {},
      onStatus: (status, error) => livenessStatuses.push({ status, error }),
    });
    await livenessHandle.done;
    assert.equal(liveViewPollCount, 2);
    assert.equal(livenessFallbackCalls, 1);
    assert.deepEqual(livenessStatuses.at(-1), { status: "idle", error: null });

    let boundedFallbackCalls = 0;
    const boundedHandle = startCloudFrameStream({
      liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
      apiUrl: "https://api.example.test",
      isTaskActive: () => true,
      fallbackPollMs: 10,
      fallbackMaxAttempts: 3,
      fallbackLivenessIntervalMs: 60_000,
      env: { PATH: "/nonexistent-dir-without-ffmpeg" },
      signal: new AbortController().signal,
      fetchFn: async () =>
        new Response(
          JSON.stringify({ data: { sessionId: "sess-cap", deviceId: "dev-cap", workspaceId: "ws-cap" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      fetchFallbackScreenshot: async () => {
        boundedFallbackCalls += 1;
        return png;
      },
      onFrame: () => {},
    });
    await boundedHandle.done;
    assert.equal(boundedFallbackCalls, 3);
  });

  it("binds tracked liveViewUrl to its issuing API origin, fails closed on missing or invalid origins, and preserves origin on stop", async () => {
    const tracker = createSessionLiveTracker();

    const started = tracker.update("sess-origin", "thing-1", {
      taskId: "task-origin-1",
      kind: "agent",
      deviceId: "cloud-1",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/origin_token_1",
      liveViewApiUrl: "https://custom.example.com/",
      finished: false,
    });
    assert.equal(started.liveViewUrl, "https://app.lusor.ai/live/origin_token_1");
    assert.equal(started.liveViewApiUrl, "https://custom.example.com");

    const statusOnly = tracker.update("sess-origin", "thing-1", {
      taskId: "task-origin-1",
      kind: "agent",
      status: "processing",
      finished: false,
    });
    assert.equal(statusOnly.liveViewUrl, "https://app.lusor.ai/live/origin_token_1");
    assert.equal(statusOnly.liveViewApiUrl, "https://custom.example.com");

    const sameUrlNoApi = tracker.update("sess-origin", "thing-1", {
      taskId: "task-origin-1",
      kind: "agent",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/origin_token_1",
      finished: false,
    });
    assert.equal(sameUrlNoApi.liveViewApiUrl, "https://custom.example.com");

    const invalidUrlIgnored = tracker.update("sess-origin", "thing-1", {
      taskId: "task-origin-1",
      kind: "agent",
      status: "processing",
      liveViewUrl: "https://evil.example/live/hijack_token",
      liveViewApiUrl: "https://other.example.com",
      finished: false,
    });
    assert.equal(invalidUrlIgnored.liveViewUrl, "https://app.lusor.ai/live/origin_token_1");
    assert.equal(invalidUrlIgnored.liveViewApiUrl, "https://custom.example.com");

    await stopTrackedLiveTask({
      tracker,
      session: "sess-origin",
      thing: "thing-1",
      taskId: "task-origin-1",
      stopRemote: async () => ({ status: "stopped" }),
    });
    const afterStop = tracker.get("sess-origin", "thing-1");
    assert.ok(afterStop);
    assert.equal(afterStop.status, "stopped");
    assert.equal(afterStop.liveViewUrl, "https://app.lusor.ai/live/origin_token_1");
    assert.equal(afterStop.liveViewApiUrl, "https://custom.example.com");

    const rotatedBearerNoOrigin = tracker.update("sess-origin", "thing-1", {
      taskId: "task-origin-1",
      kind: "agent",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/origin_token_2",
      finished: false,
    });
    assert.equal(rotatedBearerNoOrigin.liveViewUrl, "https://app.lusor.ai/live/origin_token_2");
    assert.equal(rotatedBearerNoOrigin.liveViewApiUrl, null);

    const invalidApiOrigin = tracker.update("sess-origin", "thing-1", {
      taskId: "task-origin-1",
      kind: "agent",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/origin_token_2",
      liveViewApiUrl: "http://untrusted.example.com",
      finished: false,
    });
    assert.equal(invalidApiOrigin.liveViewApiUrl, null);

    const clearedUrl = tracker.update("sess-origin", "thing-1", {
      taskId: "task-origin-1",
      kind: "agent",
      status: "completed",
      liveViewUrl: null,
      liveViewApiUrl: "https://custom.example.com",
      finished: true,
    });
    assert.equal(clearedUrl.liveViewUrl, null);
    assert.equal(clearedUrl.liveViewApiUrl, null);

    const newTaskNoOrigin = tracker.update("sess-origin", "thing-1", {
      taskId: "task-origin-2",
      kind: "interact",
      status: "processing",
      liveViewUrl: "https://app.lusor.ai/live/origin_token_3",
      finished: false,
    });
    assert.equal(newTaskNoOrigin.liveViewUrl, "https://app.lusor.ai/live/origin_token_3");
    assert.equal(newTaskNoOrigin.liveViewApiUrl, null);

    assert.deepEqual(
      resolveCloudLiveViewBootstrap({
        liveViewApiUrl: null,
        currentApiBaseUrl: "https://api.lusor.ai",
        canControl: true,
        hasCloudApiKey: true,
      }),
      { kind: "refuse" },
    );
    assert.deepEqual(
      resolveCloudLiveViewBootstrap({
        liveViewApiUrl: "http://evil.example",
        currentApiBaseUrl: "https://api.lusor.ai",
        canControl: true,
        hasCloudApiKey: true,
      }),
      { kind: "refuse" },
    );
    assert.deepEqual(
      resolveCloudLiveViewBootstrap({
        liveViewApiUrl: "https://custom.example.com/",
        currentApiBaseUrl: "https://other.example.com",
        canControl: true,
        hasCloudApiKey: true,
      }),
      { kind: "start", apiUrl: "https://custom.example.com", allowScreenshotFallback: false },
    );
    assert.deepEqual(
      resolveCloudLiveViewBootstrap({
        liveViewApiUrl: "https://custom.example.com",
        currentApiBaseUrl: null,
        canControl: true,
        hasCloudApiKey: true,
      }),
      { kind: "start", apiUrl: "https://custom.example.com", allowScreenshotFallback: false },
    );
    assert.deepEqual(
      resolveCloudLiveViewBootstrap({
        liveViewApiUrl: "https://custom.example.com/",
        currentApiBaseUrl: "https://custom.example.com",
        canControl: true,
        hasCloudApiKey: true,
      }),
      { kind: "start", apiUrl: "https://custom.example.com", allowScreenshotFallback: true },
    );
    assert.deepEqual(
      resolveCloudLiveViewBootstrap({
        liveViewApiUrl: "https://custom.example.com",
        currentApiBaseUrl: "https://custom.example.com",
        canControl: false,
        hasCloudApiKey: true,
      }),
      { kind: "start", apiUrl: "https://custom.example.com", allowScreenshotFallback: false },
    );
  });

  it("propagates fallbackMaxDurationMs deadline to liveness checks and screenshot fallback without post-deadline dispatches", async () => {
    const tempBin = mkdtempSync(join(tmpdir(), "lusor-deadline-test-"));
    const fakeFfmpeg = join(tempBin, "ffmpeg");
    writeFileSync(fakeFfmpeg, "#!/bin/sh\nexec /bin/cat >/dev/null\n");
    chmodSync(fakeFfmpeg, 0o755);

    class ImmediateCloseWebSocket extends EventTarget {
      binaryType = "arraybuffer";
      constructor(_url: string) {
        super();
        queueMicrotask(() => {
          this.dispatchEvent(new Event("close"));
        });
      }
      send(): void {}
      close(): void {}
    }

    const viewerToken = "test_live_view_deadline_1";
    const png = makeMinimalPng(390, 844);
    const keepAlive = setInterval(() => {}, 15);

    try {
      let slowLivenessCalls = 0;
      let slowLivenessAborted = false;
      let slowLivenessShotCalls = 0;
      const slowLivenessStatuses: { status: string; error: string | null }[] = [];
      const slowLivenessStartedAt = Date.now();
      const slowLivenessHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 5_000,
        fallbackDelayMs: 60_000,
        fallbackPollMs: 5_000,
        fallbackMaxDurationMs: 45,
        env: { PATH: tempBin },
        webSocketCtor: ImmediateCloseWebSocket as unknown as typeof WebSocket,
        signal: new AbortController().signal,
        fetchFn: async (input, init) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/v1/live-view")) {
            slowLivenessCalls += 1;
            if (slowLivenessCalls === 1) {
              return new Response(
                JSON.stringify({ data: { sessionId: "sess-dl-1", deviceId: "dev-dl-1", workspaceId: "ws-dl-1" } }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            return await new Promise<Response>((_resolve, reject) => {
              const onAbort = () => {
                slowLivenessAborted = true;
                reject(init?.signal?.reason ?? new Error("aborted"));
              };
              if (init?.signal?.aborted) {
                onAbort();
                return;
              }
              init?.signal?.addEventListener("abort", onAbort, { once: true });
            });
          }
          return new Response(
            JSON.stringify({ data: { ticket: "ticket-dl-1", wsUrl: "wss://api.example.test" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        fetchFallbackScreenshot: async () => {
          slowLivenessShotCalls += 1;
          return png;
        },
        onFrame: () => {},
        onStatus: (status, error) => slowLivenessStatuses.push({ status, error }),
      });
      await slowLivenessHandle.done;
      const slowLivenessElapsed = Date.now() - slowLivenessStartedAt;
      assert.equal(slowLivenessCalls, 2);
      assert.equal(slowLivenessAborted, true);
      assert.equal(slowLivenessShotCalls, 0);
      assert.equal(slowLivenessElapsed < 1_000, true, `Expected abort near 45ms deadline, took ${slowLivenessElapsed}ms`);
      assert.deepEqual(slowLivenessStatuses.at(-1), { status: "idle", error: null });

      let lateLivenessCalls = 0;
      let lateLivenessShotCalls = 0;
      const lateLivenessStatuses: { status: string; error: string | null }[] = [];
      const lateLivenessHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 5_000,
        fallbackDelayMs: 60_000,
        fallbackPollMs: 5_000,
        fallbackMaxDurationMs: 35,
        env: { PATH: tempBin },
        webSocketCtor: ImmediateCloseWebSocket as unknown as typeof WebSocket,
        signal: new AbortController().signal,
        fetchFn: async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/v1/live-view")) {
            lateLivenessCalls += 1;
            if (lateLivenessCalls > 1) {
              await new Promise((r) => setTimeout(r, 70));
            }
            return new Response(
              JSON.stringify({ data: { sessionId: "sess-dl-2", deviceId: "dev-dl-2", workspaceId: "ws-dl-2" } }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({ data: { ticket: "ticket-dl-2", wsUrl: "wss://api.example.test" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        fetchFallbackScreenshot: async () => {
          lateLivenessShotCalls += 1;
          return png;
        },
        onFrame: () => {},
        onStatus: (status, error) => lateLivenessStatuses.push({ status, error }),
      });
      await lateLivenessHandle.done;
      assert.equal(lateLivenessCalls, 2);
      assert.equal(lateLivenessShotCalls, 0);
      assert.deepEqual(lateLivenessStatuses.at(-1), { status: "idle", error: null });

      let slowShotCalls = 0;
      let slowShotAborted = false;
      const slowShotStatuses: { status: string; error: string | null }[] = [];
      const slowShotStartedAt = Date.now();
      const slowShotHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 5_000,
        fallbackPollMs: 5_000,
        fallbackMaxDurationMs: 45,
        fallbackLivenessIntervalMs: 60_000,
        env: { PATH: "/nonexistent-dir-without-ffmpeg" },
        signal: new AbortController().signal,
        fetchFn: async () =>
          new Response(
            JSON.stringify({ data: { sessionId: "sess-dl-3", deviceId: "dev-dl-3", workspaceId: "ws-dl-3" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        fetchFallbackScreenshot: async (shotSignal) => {
          slowShotCalls += 1;
          return await new Promise<Uint8Array | null>((_resolve, reject) => {
            const onAbort = () => {
              slowShotAborted = true;
              reject(shotSignal.reason ?? new Error("aborted"));
            };
            if (shotSignal.aborted) {
              onAbort();
              return;
            }
            shotSignal.addEventListener("abort", onAbort, { once: true });
          });
        },
        onFrame: () => {},
        onStatus: (status, error) => slowShotStatuses.push({ status, error }),
      });
      await slowShotHandle.done;
      const slowShotElapsed = Date.now() - slowShotStartedAt;
      assert.equal(slowShotCalls, 1);
      assert.equal(slowShotAborted, true);
      assert.equal(slowShotElapsed < 1_000, true, `Expected shot abort near 45ms deadline, took ${slowShotElapsed}ms`);
      assert.deepEqual(slowShotStatuses.at(-1), { status: "idle", error: null });

      let clampedSleepShotCalls = 0;
      const clampedSleepStartedAt = Date.now();
      const clampedSleepHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
        apiUrl: "https://api.example.test",
        fallbackPollMs: 5_000,
        fallbackMaxDurationMs: 40,
        fallbackLivenessIntervalMs: 60_000,
        env: { PATH: "/nonexistent-dir-without-ffmpeg" },
        signal: new AbortController().signal,
        fetchFn: async () =>
          new Response(
            JSON.stringify({ data: { sessionId: "sess-dl-4", deviceId: "dev-dl-4", workspaceId: "ws-dl-4" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        fetchFallbackScreenshot: async () => {
          clampedSleepShotCalls += 1;
          return png;
        },
        onFrame: () => {},
      });
      await clampedSleepHandle.done;
      const clampedSleepElapsed = Date.now() - clampedSleepStartedAt;
      assert.equal(clampedSleepShotCalls, 1);
      assert.equal(
        clampedSleepElapsed < 1_000,
        true,
        `Expected trailing sleep to clamp to 40ms deadline, took ${clampedSleepElapsed}ms`,
      );

      class DelayedCloseWebSocket extends EventTarget {
        binaryType = "arraybuffer";
        constructor(_url: string) {
          super();
          setTimeout(() => {
            this.dispatchEvent(new Event("close"));
          }, 25);
        }
        send(): void {}
        close(): void {}
      }

      let waitFirstShotCalls = 0;
      let waitFirstLivenessCalls = 0;
      const waitFirstStartedAt = Date.now();
      const waitFirstHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 5_000,
        fallbackDelayMs: 5,
        fallbackPollMs: 5_000,
        fallbackMaxDurationMs: 35,
        env: { PATH: tempBin },
        webSocketCtor: DelayedCloseWebSocket as unknown as typeof WebSocket,
        signal: new AbortController().signal,
        fetchFn: async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/v1/live-view")) {
            waitFirstLivenessCalls += 1;
            return new Response(
              JSON.stringify({ data: { sessionId: "sess-dl-5", deviceId: "dev-dl-5", workspaceId: "ws-dl-5" } }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({ data: { ticket: "ticket-dl-5", wsUrl: "wss://api.example.test" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        fetchFallbackScreenshot: async () => {
          waitFirstShotCalls += 1;
          return png;
        },
        onFrame: () => {},
      });
      await waitFirstHandle.done;
      const waitFirstElapsed = Date.now() - waitFirstStartedAt;
      assert.equal(waitFirstLivenessCalls, 1);
      assert.equal(waitFirstShotCalls, 1);
      assert.equal(
        waitFirstElapsed < 1_000,
        true,
        `Expected waitFirst sleep to clamp to 35ms deadline, took ${waitFirstElapsed}ms`,
      );
    } finally {
      clearInterval(keepAlive);
      rmSync(tempBin, { recursive: true, force: true });
    }
  });

  it("shares one fallbackMaxDurationMs deadline from warmup fallback into post-close polling", async () => {
    const tempBin = mkdtempSync(join(tmpdir(), "lusor-shared-deadline-test-"));
    const fakeFfmpeg = join(tempBin, "ffmpeg");
    writeFileSync(fakeFfmpeg, "#!/bin/sh\nexec /bin/cat >/dev/null\n");
    chmodSync(fakeFfmpeg, 0o755);

    const makeDelayedCloseWebSocket = (closeAfterMs: number, onClose?: () => void) =>
      class DelayedCloseWebSocket extends EventTarget {
        binaryType = "arraybuffer";
        constructor(_url: string) {
          super();
          setTimeout(() => {
            onClose?.();
            this.dispatchEvent(new Event("close"));
          }, closeAfterMs);
        }
        send(): void {}
        close(): void {}
      };

    const viewerToken = "test_live_view_shared_deadline_1";
    const png = makeMinimalPng(390, 844);
    const keepAlive = setInterval(() => {}, 15);

    try {
      let expiredLivenessCalls = 0;
      let expiredShotCalls = 0;
      const expiredStatuses: { status: string; error: string | null }[] = [];
      let expiredClosedAt = 0;
      const expiredHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 5_000,
        fallbackDelayMs: 5,
        fallbackPollMs: 15,
        fallbackMaxDurationMs: 45,
        env: { PATH: tempBin },
        webSocketCtor: makeDelayedCloseWebSocket(110, () => {
          expiredClosedAt = Date.now();
        }) as unknown as typeof WebSocket,
        signal: new AbortController().signal,
        isTaskActive: () => true,
        fetchFn: async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/v1/live-view")) {
            expiredLivenessCalls += 1;
            return new Response(
              JSON.stringify({ data: { sessionId: "sess-sdl-1", deviceId: "dev-sdl-1", workspaceId: "ws-sdl-1" } }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({ data: { ticket: "ticket-sdl-1", wsUrl: "wss://api.example.test" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        fetchFallbackScreenshot: async () => {
          expiredShotCalls += 1;
          return png;
        },
        onFrame: () => {},
        onStatus: (status, error) => expiredStatuses.push({ status, error }),
      });
      await expiredHandle.done;
      const postCloseElapsed = Date.now() - expiredClosedAt;
      assert.equal(expiredLivenessCalls, 1);
      assert.equal(expiredShotCalls, 1);
      assert.equal(
        postCloseElapsed < 200,
        true,
        `Expected immediate idle after expired deadline, took ${postCloseElapsed}ms`,
      );
      assert.deepEqual(expiredStatuses.at(-1), { status: "idle", error: null });

      let partialCappedLivenessCalls = 0;
      let partialCappedShotCalls = 0;
      const partialCappedStatuses: { status: string; error: string | null }[] = [];
      let partialCappedWarmupAt = 0;
      const partialCappedHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 5_000,
        fallbackDelayMs: 5,
        fallbackPollMs: 120,
        fallbackMaxDurationMs: 180,
        env: { PATH: tempBin },
        webSocketCtor: makeDelayedCloseWebSocket(95) as unknown as typeof WebSocket,
        signal: new AbortController().signal,
        isTaskActive: () => true,
        fetchFn: async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/v1/live-view")) {
            partialCappedLivenessCalls += 1;
            return new Response(
              JSON.stringify({ data: { sessionId: "sess-sdl-2", deviceId: "dev-sdl-2", workspaceId: "ws-sdl-2" } }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({ data: { ticket: "ticket-sdl-2", wsUrl: "wss://api.example.test" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        fetchFallbackScreenshot: async () => {
          partialCappedShotCalls += 1;
          if (partialCappedWarmupAt === 0) partialCappedWarmupAt = Date.now();
          return png;
        },
        onFrame: () => {},
        onStatus: (status, error) => partialCappedStatuses.push({ status, error }),
      });
      await partialCappedHandle.done;
      const partialCappedElapsed = Date.now() - partialCappedWarmupAt;
      assert.equal(partialCappedLivenessCalls, 1);
      assert.equal(partialCappedShotCalls, 1);
      assert.equal(
        partialCappedElapsed < 1_000,
        true,
        `Expected exit at shared 180ms deadline without a second window, took ${partialCappedElapsed}ms`,
      );
      assert.deepEqual(partialCappedStatuses.at(-1), { status: "idle", error: null });

      let partialActiveLivenessCalls = 0;
      const partialActiveShotTimes: number[] = [];
      const partialActiveStatuses: { status: string; error: string | null }[] = [];
      const partialActiveHandle = startCloudFrameStream({
        liveViewUrl: `https://app.lusor.ai/live/${viewerToken}`,
        apiUrl: "https://api.example.test",
        requestTimeoutMs: 5_000,
        fallbackDelayMs: 5,
        fallbackPollMs: 25,
        fallbackMaxDurationMs: 220,
        fallbackLivenessIntervalMs: 60_000,
        env: { PATH: tempBin },
        webSocketCtor: makeDelayedCloseWebSocket(100) as unknown as typeof WebSocket,
        signal: new AbortController().signal,
        isTaskActive: () => true,
        fetchFn: async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/v1/live-view")) {
            partialActiveLivenessCalls += 1;
            return new Response(
              JSON.stringify({ data: { sessionId: "sess-sdl-3", deviceId: "dev-sdl-3", workspaceId: "ws-sdl-3" } }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({ data: { ticket: "ticket-sdl-3", wsUrl: "wss://api.example.test" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        fetchFallbackScreenshot: async () => {
          partialActiveShotTimes.push(Date.now());
          return png;
        },
        onFrame: () => {},
        onStatus: (status, error) => partialActiveStatuses.push({ status, error }),
      });
      await partialActiveHandle.done;
      assert.equal(partialActiveLivenessCalls, 2);
      assert.equal(
        partialActiveShotTimes.length >= 2,
        true,
        `Expected post-close polling within remaining budget, got ${partialActiveShotTimes.length} shots`,
      );
      const warmupAt = partialActiveShotTimes.at(0);
      const lastShotAt = partialActiveShotTimes.at(-1);
      assert.ok(warmupAt !== undefined && lastShotAt !== undefined);
      assert.equal(
        lastShotAt - warmupAt <= 245,
        true,
        `Expected all fallback shots within shared 220ms deadline, last shot at +${lastShotAt - warmupAt}ms`,
      );
      assert.deepEqual(partialActiveStatuses.at(-1), { status: "idle", error: null });
    } finally {
      clearInterval(keepAlive);
      rmSync(tempBin, { recursive: true, force: true });
    }
  });
});

describe("Idle Cloud watch-only streaming (v3), Cloud display geometry, and metered tap/key gates", () => {
  it("parses live_start and video_format display geometry strictly and rejects malformed rotations or missing dimensions", () => {
    assert.deepEqual(
      parseCloudDisplayGeometry({
        action: "live_start",
        display_width: 1080,
        display_height: 2400,
        rotation: 0,
      }),
      { displayWidth: 1080, displayHeight: 2400, rotation: 0 },
    );
    assert.deepEqual(
      parseCloudDisplayGeometry({
        type: "video_format",
        display_width: 1179,
        display_height: 2556,
        rotation: 3,
      }),
      { displayWidth: 1179, displayHeight: 2556, rotation: 3 },
    );
    assert.deepEqual(
      parseCloudDisplayGeometry({
        action: "live_start",
        display_width: 1080,
        display_height: 2400,
      }),
      { displayWidth: 1080, displayHeight: 2400, rotation: 0 },
    );
    assert.deepEqual(
      parseCloudDisplayGeometry({
        action: "video_format",
        display_width: 1080,
        display_height: 2400,
        rotation: null,
      }),
      { displayWidth: 1080, displayHeight: 2400, rotation: 0 },
    );

    for (const bad of [
      null,
      undefined,
      "live_start",
      { action: "other", display_width: 1080, display_height: 2400, rotation: 0 },
      { action: "live_start", width: 720, height: 1280 },
      { action: "live_start", display_width: 0, display_height: 2400, rotation: 0 },
      { action: "live_start", display_width: 1080, display_height: -1, rotation: 0 },
      { action: "live_start", display_width: Number.NaN, display_height: 2400, rotation: 0 },
      { action: "video_format", display_width: 1080, display_height: 2400, rotation: 90 },
      { action: "video_format", display_width: 1080, display_height: 2400, rotation: 180 },
      { action: "video_format", display_width: 1080, display_height: 2400, rotation: 270 },
      { action: "video_format", display_width: 1080, display_height: 2400, rotation: -1 },
      { action: "video_format", display_width: 1080, display_height: 2400, rotation: 4 },
      { action: "video_format", display_width: 1080, display_height: 2400, rotation: 1.5 },
      { action: "video_format", display_width: 1080, display_height: 2400, rotation: "1" },
    ]) {
      assert.equal(parseCloudDisplayGeometry(bad), null, `Expected null geometry for ${JSON.stringify(bad)}`);
    }
  });

  it("maps Cloud tap coordinates with rotation-aware parity to device-coords.js and never falls back to capture dimensions", () => {
    const portraitFrame = { width: 720, height: 1600 };
    const landscapeFrame = { width: 1600, height: 720 };

    assert.deepEqual(
      mapCloudTapPoint(0.5, 0.25, portraitFrame, { displayWidth: 1080, displayHeight: 2400, rotation: 0 }),
      { x: 540, y: 600 },
    );

    assert.deepEqual(
      mapCloudTapPoint(0.2, 0.3, portraitFrame, { displayWidth: 2400, displayHeight: 1080, rotation: 1 }),
      { x: Math.round((1 - 0.3) * 2400), y: Math.round(0.2 * 1080) },
    );
    assert.deepEqual(
      mapCloudTapPoint(0.2, 0.3, landscapeFrame, { displayWidth: 2400, displayHeight: 1080, rotation: 1 }),
      { x: Math.round(0.2 * 2400), y: Math.round(0.3 * 1080) },
    );

    assert.deepEqual(
      mapCloudTapPoint(0.2, 0.3, portraitFrame, { displayWidth: 1080, displayHeight: 2400, rotation: 2 }),
      { x: Math.round(0.2 * 1080), y: Math.round(0.3 * 2400) },
    );

    assert.deepEqual(
      mapCloudTapPoint(0.2, 0.3, portraitFrame, { displayWidth: 2400, displayHeight: 1080, rotation: 3 }),
      { x: Math.round(0.3 * 2400), y: Math.round((1 - 0.2) * 1080) },
    );
    assert.deepEqual(
      mapCloudTapPoint(0.2, 0.3, landscapeFrame, { displayWidth: 2400, displayHeight: 1080, rotation: 3 }),
      { x: Math.round(0.2 * 2400), y: Math.round(0.3 * 1080) },
    );

    assert.equal(mapCloudTapPoint(0.5, 0.5, portraitFrame, null), null);
    assert.equal(mapCloudTapPoint(0.5, 0.5, portraitFrame, undefined), null);
    assert.equal(
      mapCloudTapPoint(0.5, 0.5, null, { displayWidth: 1080, displayHeight: 2400, rotation: 0 }),
      null,
    );
    assert.equal(
      mapCloudTapPoint(-0.01, 0.5, portraitFrame, { displayWidth: 1080, displayHeight: 2400, rotation: 0 }),
      null,
    );
    assert.equal(
      mapCloudTapPoint(0.5, 1.01, portraitFrame, { displayWidth: 1080, displayHeight: 2400, rotation: 0 }),
      null,
    );
    assert.equal(
      mapCloudTapPoint(Number.NaN, 0.5, portraitFrame, { displayWidth: 1080, displayHeight: 2400, rotation: 0 }),
      null,
    );
  });

  it("streams idle Cloud phones watch-only over WebSocket, sends only auth frame, parses geometry, never puts ticket in URL, and never polls screenshots", async () => {
    const tempBin = mkdtempSync(join(tmpdir(), "lusor-cloud-watch-"));
    const decodedPng = makeMinimalPng(720, 1280);
    const pngPath = join(tempBin, "watch-frame.png");
    const envLog = join(tempBin, "ffmpeg-env.log");
    writeFileSync(pngPath, decodedPng);
    const fakeFfmpeg = join(tempBin, "ffmpeg");
    writeFileSync(
      fakeFfmpeg,
      [
        "#!/bin/sh",
        `printf '%s' "\${LUSOR_API_KEY:-}" > "${envLog}"`,
        "/bin/dd bs=1 count=1 >/dev/null 2>&1 || /usr/bin/dd bs=1 count=1 >/dev/null 2>&1 || exit 1",
        `/bin/cat "${pngPath}"`,
        "exec /bin/cat >/dev/null",
      ].join("\n") + "\n",
    );
    chmodSync(fakeFfmpeg, 0o755);

    const watchTicket = "v3-watch-secret-ticket-999";
    let seenWsPath = "";
    const clientMessages: string[] = [];
    let wsClosedCount = 0;
    const sockets = new Set<Duplex>();

    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    server.on("upgrade", (req, socket) => {
      sockets.add(socket);
      seenWsPath = req.url ?? "";
      socket.on("error", () => {});
      socket.on("close", () => {
        wsClosedCount += 1;
        sockets.delete(socket);
      });
      const key = req.headers["sec-websocket-key"];
      assert.equal(typeof key, "string");
      const wsMagicGuid = ["258EAFA5", "E914", "47DA", "95CA", "C5AB0DC85B11"].join("-");
      const accept = createHash("sha1")
        .update(`${key}${wsMagicGuid}`)
        .digest("base64");
      socket.write(
        [
          "HTTP/1.1 101 Switching Protocols",
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Accept: ${accept}`,
          "",
          "",
        ].join("\r\n"),
      );
      let authed = false;
      socket.on("data", (chunk: Buffer) => {
        if ((chunk[0]! & 0x0f) === 0x08) {
          socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
          socket.end();
          return;
        }
        const text = decodeMaskedClientWsText(chunk);
        if (text) clientMessages.push(text);
        if (!authed) {
          authed = true;
          socket.write(
            encodeWsFrame(
              0x1,
              Buffer.from(
                JSON.stringify({
                  action: "live_start",
                  type: "live_start",
                  device_id: "cloud-idle-1",
                  width: 720,
                  height: 1280,
                  display_width: 1080,
                  display_height: 2400,
                  rotation: 0,
                }),
              ),
            ),
          );
          socket.write(
            encodeWsFrame(
              0x1,
              Buffer.from(
                JSON.stringify({
                  action: "video_format",
                  type: "video_format",
                  device_id: "cloud-idle-1",
                  display_width: 2400,
                  display_height: 1080,
                  rotation: 1,
                }),
              ),
            ),
          );
          const cfg = makeRelayPacket(1n << 63n, Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1e]));
          const idr = makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x84]));
          socket.write(encodeWsFrame(0x2, cfg));
          socket.write(encodeWsFrame(0x2, idr));
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const loopbackWsUrl = `ws://127.0.0.1:${address.port}`;
    const allowLoopbackWs = (raw: unknown): string | null =>
      typeof raw === "string" && raw === loopbackWsUrl ? raw : null;

    try {
      let seenViewerId = "";
      let seenMeta: CloudWatchStreamMeta | undefined;
      const seenGeometries: (CloudDisplayGeometry | null)[] = [];
      const frames: CloudCapturedFrame[] = [];
      const statuses: { status: string; error: string | null }[] = [];
      let handle!: ReturnType<typeof startCloudWatchFrameStream>;

      const gotFrame = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for watch-only Cloud frame")), 5_000);
        handle = startCloudWatchFrameStream({
          deviceId: "cloud-idle-1",
          apiUrl: "https://api.lusor.ai",
          validateWsUrl: allowLoopbackWs,
          signal: new AbortController().signal,
          env: { PATH: tempBin, LUSOR_API_KEY: "lus_must_not_reach_ffmpeg" },
          minIntervalMs: 0,
          mintTicket: async (viewerId) => {
            seenViewerId = viewerId;
            return {
              ticket: watchTicket,
              wsUrl: loopbackWsUrl,
              workspaceId: "ws-idle-1",
              watchOnly: true,
            };
          },
          onMeta: (meta) => {
            seenMeta = meta;
          },
          onGeometry: (geom) => {
            seenGeometries.push(geom);
          },
          onFrame: (frame) => {
            clearTimeout(timer);
            frames.push(frame);
            resolve();
          },
          onStatus: (status, error) => {
            statuses.push({ status, error });
          },
        });
      });

      await gotFrame;
      await handle.stop();

      assert.ok(seenViewerId.startsWith("pi-roam-"));
      assert.equal(seenWsPath, "/v1/workspaces/ws-idle-1/devices/cloud-idle-1/stream");
      assert.equal(seenWsPath.includes(watchTicket), false, "Ticket must never appear in the WebSocket URL");
      assert.equal(seenWsPath.includes("?ticket="), false, "Ticket must never ride in query params");
      assert.deepEqual(clientMessages, [JSON.stringify({ type: "auth", ticket: watchTicket })]);
      assert.deepEqual(seenMeta, { deviceId: "cloud-idle-1", workspaceId: "ws-idle-1", watchOnly: true });
      assert.deepEqual(seenGeometries, [
        { displayWidth: 1080, displayHeight: 2400, rotation: 0 },
        { displayWidth: 2400, displayHeight: 1080, rotation: 1 },
      ]);
      assert.equal(frames.length >= 1, true);
      assert.equal(frames[0]!.deviceId, "cloud-idle-1");
      assert.equal(frames[0]!.width, 720);
      assert.equal(frames[0]!.height, 1280);
      assert.ok(statuses.some((s) => s.status === "streaming"));
      assert.equal(readFileSync(envLog, "utf8"), "", "ffmpeg subprocess must not inherit LUSOR_API_KEY");

      const closeDeadline = Date.now() + 2_000;
      while (wsClosedCount === 0 && Date.now() < closeDeadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.ok(wsClosedCount >= 1);

      let untrustedWsConstructed = false;
      class FailIfConstructedWs extends EventTarget {
        constructor() {
          super();
          untrustedWsConstructed = true;
        }
      }
      const untrustedStatuses: { status: string; error: string | null }[] = [];
      const untrustedHandle = startCloudWatchFrameStream({
        deviceId: "cloud-idle-1",
        apiUrl: "https://api.lusor.ai",
        signal: new AbortController().signal,
        env: { PATH: tempBin },
        webSocketCtor: FailIfConstructedWs as unknown as typeof WebSocket,
        mintTicket: async () => ({
          ticket: watchTicket,
          wsUrl: "wss://evil.example",
          workspaceId: "ws-idle-1",
          watchOnly: true,
        }),
        onFrame: () => {},
        onStatus: (status, error) => untrustedStatuses.push({ status, error }),
      });
      await untrustedHandle.done;
      assert.equal(untrustedWsConstructed, false, "Untrusted wsUrl must fail closed before WebSocket connect");
      assert.equal(untrustedStatuses.at(-1)?.status, "error");
      assert.equal(untrustedStatuses.at(-1)?.error?.includes(watchTicket), false);

      let missingFfmpegMints = 0;
      const missingFfmpegStatuses: { status: string; error: string | null }[] = [];
      const missingFfmpegHandle = startCloudWatchFrameStream({
        deviceId: "cloud-idle-1",
        apiUrl: "https://api.lusor.ai",
        signal: new AbortController().signal,
        env: { PATH: "/nonexistent-no-ffmpeg" },
        mintTicket: async () => {
          missingFfmpegMints += 1;
          return { ticket: watchTicket, wsUrl: "wss://stream.lusor.ai", workspaceId: "ws-1", watchOnly: true };
        },
        onFrame: () => {},
        onStatus: (status, error) => missingFfmpegStatuses.push({ status, error }),
      });
      await missingFfmpegHandle.done;
      assert.equal(missingFfmpegMints, 0, "Missing ffmpeg should fail before minting a single-use ticket");
      assert.equal(missingFfmpegStatuses.at(-1)?.status, "error");
      assert.ok(missingFfmpegStatuses.at(-1)?.error?.includes("ffmpeg"));

      const pausedStatuses: { status: string; error: string | null }[] = [];
      const pausedHandle = startCloudWatchFrameStream({
        deviceId: "cloud-paused-1",
        apiUrl: "https://api.lusor.ai",
        signal: new AbortController().signal,
        env: { PATH: tempBin },
        mintTicket: async () => {
          throw new LusorApiError(
            409,
            { error: "device_paused", message: "Paused timed phone" },
            "lus_secret_key",
          );
        },
        onFrame: () => {},
        onStatus: (status, error) => pausedStatuses.push({ status, error }),
      });
      await pausedHandle.done;
      assert.equal(pausedStatuses.at(-1)?.status, "error");
      assert.ok(pausedStatuses.at(-1)?.error?.toLowerCase().includes("paused"));

      const mismatchGeoms: (CloudDisplayGeometry | null)[] = [];
      const mismatchStatuses: { status: string; error: string | null }[] = [];
      class MismatchDeviceWs extends EventTarget {
        binaryType = "arraybuffer";
        constructor(_url: string) {
          super();
          queueMicrotask(() => {
            this.dispatchEvent(new Event("open"));
            this.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({
                  action: "live_start",
                  device_id: "other-cloud-phone",
                  display_width: 1080,
                  display_height: 2400,
                  rotation: 0,
                }),
              }),
            );
          });
        }
        send(): void {}
        close(): void {}
      }
      const mismatchWatch = startCloudWatchFrameStream({
        deviceId: "cloud-idle-1",
        apiUrl: "https://api.lusor.ai",
        signal: new AbortController().signal,
        env: { PATH: tempBin },
        webSocketCtor: MismatchDeviceWs as unknown as typeof WebSocket,
        mintTicket: async () => ({
          ticket: watchTicket,
          wsUrl: "wss://stream.lusor.ai",
          workspaceId: "ws-1",
          watchOnly: true,
        }),
        onGeometry: (geom) => mismatchGeoms.push(geom),
        onFrame: () => {},
        onStatus: (status, error) => mismatchStatuses.push({ status, error }),
      });
      await mismatchWatch.done;
      assert.equal(mismatchGeoms.some((g) => g !== null), false);
      assert.equal(mismatchStatuses.at(-1)?.status, "error");

      const close4401Statuses: { status: string; error: string | null }[] = [];
      class UnsupportedVersionWs extends EventTarget {
        binaryType = "arraybuffer";
        constructor(_url: string) {
          super();
          queueMicrotask(() => {
            this.dispatchEvent(new Event("open"));
            const closeEvent = Object.assign(new Event("close"), {
              code: 4401,
              reason: "ticket_unsupported_version",
            });
            this.dispatchEvent(closeEvent);
          });
        }
        send(): void {}
        close(): void {}
      }
      const close4401Handle = startCloudWatchFrameStream({
        deviceId: "cloud-idle-1",
        apiUrl: "https://api.lusor.ai",
        signal: new AbortController().signal,
        env: { PATH: tempBin },
        webSocketCtor: UnsupportedVersionWs as unknown as typeof WebSocket,
        mintTicket: async () => ({
          ticket: watchTicket,
          wsUrl: "wss://stream.lusor.ai",
          workspaceId: "ws-1",
          watchOnly: true,
        }),
        onFrame: () => {},
        onStatus: (status, error) => close4401Statuses.push({ status, error }),
      });
      await close4401Handle.done;
      assert.equal(close4401Statuses.at(-1)?.status, "error");
      assert.ok(close4401Statuses.at(-1)?.error?.includes("not supported by this server"));
      assert.equal(close4401Statuses.at(-1)?.error?.includes(watchTicket), false);
    } finally {
      for (const s of sockets) s.destroy();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tempBin, { recursive: true, force: true });
    }
  });

  it("emits onGeometry from active Cloud task streams and clears it on close", async () => {
    const tempBin = mkdtempSync(join(tmpdir(), "lusor-active-geom-"));
    const fakeFfmpeg = join(tempBin, "ffmpeg");
    writeFileSync(fakeFfmpeg, "#!/bin/sh\nexec /bin/cat >/dev/null\n");
    chmodSync(fakeFfmpeg, 0o755);

    class GeometryWs extends EventTarget {
      binaryType = "arraybuffer";
      constructor(_url: string) {
        super();
        queueMicrotask(() => {
          this.dispatchEvent(new Event("open"));
          this.dispatchEvent(
            new MessageEvent("message", {
              data: JSON.stringify({
                action: "live_start",
                device_id: "dev-active-1",
                display_width: 1080,
                display_height: 2400,
                rotation: 0,
              }),
            }),
          );
          this.dispatchEvent(
            new MessageEvent("message", {
              data: JSON.stringify({
                action: "video_format",
                device_id: "dev-active-1",
                display_width: 2400,
                display_height: 1080,
                rotation: 3,
              }),
            }),
          );
          this.dispatchEvent(new Event("close"));
        });
      }
      send(): void {}
      close(): void {}
    }

    try {
      const seenGeoms: (CloudDisplayGeometry | null)[] = [];
      const handle = startCloudFrameStream({
        liveViewUrl: "https://app.lusor.ai/live/test_active_geom_token_1",
        apiUrl: "https://api.lusor.ai",
        env: { PATH: tempBin },
        webSocketCtor: GeometryWs as unknown as typeof WebSocket,
        signal: new AbortController().signal,
        fetchFn: async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/v1/live-view")) {
            return new Response(
              JSON.stringify({
                data: { sessionId: "sess-g1", deviceId: "dev-active-1", workspaceId: "ws-g1" },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({
              data: { ticket: "ticket-g1", wsUrl: "wss://stream.lusor.ai" },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
        onGeometry: (geom) => seenGeoms.push(geom),
        onFrame: () => {},
      });
      await handle.done;
      assert.deepEqual(seenGeoms, [
        { displayWidth: 1080, displayHeight: 2400, rotation: 0 },
        { displayWidth: 2400, displayHeight: 1080, rotation: 3 },
        null,
      ]);
    } finally {
      rmSync(tempBin, { recursive: true, force: true });
    }
  });

  it("gates cloudTapReady and idle Cloud watch-only decisions strictly on permissions, credentials, workspace, and current-epoch geometry", () => {
    const portraitGeometry: CloudDisplayGeometry = { displayWidth: 1080, displayHeight: 2400, rotation: 0 };
    const landscapeGeometry: CloudDisplayGeometry = { displayWidth: 2400, displayHeight: 1080, rotation: 1 };
    const readyArgs = {
      canControl: true,
      selectedRoute: "cloud",
      selectedDeviceId: "cloud-1",
      selectedDeviceConnected: true,
      hasCloudApiKey: true,
      workspaceId: "ws-1",
      geometryEpoch: 3,
      geometrySeq: 1,
      geometry: portraitGeometry,
      streamEpoch: 3,
      frame: { epoch: 3, deviceId: "cloud-1", geometrySeq: 1, geometry: portraitGeometry },
    } as const;

    assert.equal(isCloudTapReady(readyArgs), true);
    assert.equal(isCloudTapReady({ ...readyArgs, canControl: false }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, selectedRoute: "adb" }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, selectedDeviceId: null }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, selectedDeviceConnected: false }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, hasCloudApiKey: false }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, workspaceId: null }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, workspaceId: "   " }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, geometryEpoch: undefined }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, geometryEpoch: 2 }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, geometrySeq: undefined }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, geometrySeq: 0 }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, geometry: null }), false);
    assert.equal(isCloudTapReady({ ...readyArgs, frame: null }), false);
    assert.equal(
      isCloudTapReady({
        ...readyArgs,
        frame: { epoch: 2, deviceId: "cloud-1", geometrySeq: 1, geometry: portraitGeometry },
      }),
      false,
    );
    assert.equal(
      isCloudTapReady({
        ...readyArgs,
        frame: { epoch: 3, deviceId: "cloud-2", geometrySeq: 1, geometry: portraitGeometry },
      }),
      false,
    );
    assert.equal(
      isCloudTapReady({
        ...readyArgs,
        geometrySeq: 2,
        geometry: landscapeGeometry,
        frame: { epoch: 3, deviceId: "cloud-1", geometrySeq: 1, geometry: portraitGeometry },
      }),
      false,
    );
    assert.equal(
      isCloudTapReady({
        ...readyArgs,
        frame: { epoch: 3, deviceId: "cloud-1", geometrySeq: 1, geometry: landscapeGeometry },
      }),
      false,
    );
    assert.equal(
      isCloudTapReady({
        ...readyArgs,
        frame: { epoch: 3, deviceId: "cloud-1", geometrySeq: null, geometry: null },
      }),
      false,
    );

    const onlineCloud = { id: "cloud-1", name: "Cloud Pixel", route: "cloud", connected: true };
    const offlineCloud = { id: "cloud-1", name: "Cloud Pixel", route: "cloud", connected: false };
    const baseWatch = {
      canControl: true,
      hasCloudApiKey: true,
      apiBaseUrl: "https://api.lusor.ai",
      selectedRoute: "cloud",
      selectedDeviceId: "cloud-1",
      selectedDevice: onlineCloud,
      userStoppedDeviceId: null,
      streamEpoch: 2,
      watchSettledKey: null,
    } as const;

    assert.deepEqual(resolveCloudIdleWatchDecision(baseWatch), {
      kind: "watch",
      deviceId: "cloud-1",
      apiUrl: "https://api.lusor.ai",
    });
    assert.deepEqual(resolveCloudIdleWatchDecision({ ...baseWatch, canControl: false }), { kind: "skip" });
    assert.deepEqual(resolveCloudIdleWatchDecision({ ...baseWatch, hasCloudApiKey: false }), { kind: "skip" });
    assert.deepEqual(resolveCloudIdleWatchDecision({ ...baseWatch, apiBaseUrl: "http://evil.example" }), {
      kind: "skip",
    });
    assert.deepEqual(resolveCloudIdleWatchDecision({ ...baseWatch, userStoppedDeviceId: "cloud-1" }), {
      kind: "skip",
    });
    assert.deepEqual(
      resolveCloudIdleWatchDecision({ ...baseWatch, watchSettledKey: "2:cloud-1:https://api.lusor.ai" }),
      { kind: "skip" },
    );
    assert.deepEqual(resolveCloudIdleWatchDecision({ ...baseWatch, selectedDevice: offlineCloud }), {
      kind: "offline",
      deviceName: "Cloud Pixel",
    });

    const ownSource = readFileSync(join(ROAM_ROOT, "own.ts"), "utf8");
    assert.ok(ownSource.includes("cloudTapReady: bool()"));
    assert.ok(ownSource.includes("geometrySeq: union([int({ min: 1 }), nul()])"));
    assert.ok(ownSource.includes("frameSeq: opt(int({ min: 0 }))"));
    assert.ok(ownSource.includes("geometrySeq: opt(int({ min: 1 }))"));

    const serverSource = readFileSync(join(ROAM_ROOT, "server.ts"), "utf8");
    assert.ok(serverSource.includes("startCloudWatchFrameStream("));
    assert.ok(serverSource.includes("mapCloudTapPoint("));
    assert.ok(serverSource.includes("client.tapCloudDevice("));
    assert.ok(serverSource.includes("client.pressCloudDeviceKey("));
    assert.ok(serverSource.includes("cloudGeometries.clear()"));
    assert.ok(serverSource.includes("runBoundCloudControl"));
    assert.ok(serverSource.includes("rotateSelectionAbort"));
    assert.ok(serverSource.includes("recordCloudFramePairing"));
    assert.ok(serverSource.includes("buildCloudConfigKey"));
    assert.ok(serverSource.includes("shellEnv.cloudRevision()"));
    assert.ok(serverSource.includes("env: stripCloudCredentialsFromEnv(runtime.env)"));
    assert.equal(serverSource.includes("client.getMe("), false, "Cloud nav keys must not fall back to getMe()");

    const liveStreamSource = readFileSync(join(ROAM_ROOT, "live-stream.ts"), "utf8");
    assert.equal(liveStreamSource.includes("LUSOR_API_KEY"), false, "live-stream.ts must never read LUSOR_API_KEY from env");

    const paneSource = readFileSync(join(ROAM_ROOT, "live-view-pane.tsx"), "utf8");
    assert.ok(paneSource.includes("live.cloudTapReady"));
    assert.ok(paneSource.includes("isPaintedCloudFrameTapReady"));
    assert.ok(paneSource.includes("const canSendCloudNavKeys = Boolean(control && live.cloudTapReady);"));
    assert.ok(paneSource.includes("frameSeq"));
    assert.ok(paneSource.includes("geometrySeq"));
    assert.ok(paneSource.includes('t("liveViewCloudTapHint")'));
  });

  it("aborts and refuses Cloud tap and Back/Home after a delayed vault lookup if selection, epoch, Stop, settings, or geometry changes", async () => {
    const receivedPosts: { path: string; body: string }[] = [];
    let releaseHttpResponse: (() => void) | null = null;
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        receivedPosts.push({ path: req.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
        const sendOk = () => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        };
        if (releaseHttpResponse !== null) {
          const prev = releaseHttpResponse;
          releaseHttpResponse = () => {
            prev();
            sendOk();
          };
          return;
        }
        sendOk();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    try {
      const portraitGeometry: CloudDisplayGeometry = { displayWidth: 1080, displayHeight: 2400, rotation: 0 };
      const landscapeGeometry: CloudDisplayGeometry = { displayWidth: 2400, displayHeight: 1080, rotation: 1 };
      const makeReadyState = (): CloudControlStateSnapshot => ({
        aborted: false,
        selectedDeviceId: "cloud-1",
        selectedRoute: "cloud",
        streamEpoch: 1,
        selectedDeviceConnected: true,
        selectedDeviceName: "Cloud Pixel",
        hasCloudApiKey: true,
        apiBaseUrl: baseUrl,
        configKey: `tok-1|${baseUrl}|0|${baseUrl}`,
        workspace: { epoch: 1, workspaceId: "ws-1" },
        geometry: { epoch: 1, geometrySeq: 1, geometry: portraitGeometry },
        latestFrame: {
          seq: 1,
          epoch: 1,
          deviceId: "cloud-1",
          mime: "image/png",
          width: 720,
          height: 1600,
          bytes: makeMinimalPng(720, 1600),
          byteLength: 100,
          updatedAt: Date.now(),
          geometry: portraitGeometry,
          geometrySeq: 1,
        },
      });

      const runWithDelayedVault = async (
        action: "tap" | "key",
        mutateDuringVault: (
          mutable: { state: CloudControlStateSnapshot },
          selectionAbort: AbortController,
        ) => void,
      ) => {
        const mutable = { state: makeReadyState() };
        const selectionAbort = new AbortController();
        let releaseVault!: () => void;
        const vaultGate = new Promise<void>((resolve) => {
          releaseVault = resolve;
        });
        const client = new LusorCloudClient({ apiKey: "lus_test_key", baseUrl });

        const promise = runBoundCloudControl<LusorCloudClient>({
          action,
          requested:
            action === "tap"
              ? { deviceId: "cloud-1", epoch: 1, frameSeq: 1, geometrySeq: 1 }
              : { deviceId: "cloud-1", epoch: 1 },
          signal: selectionAbort.signal,
          readState: () => mutable.state,
          withCloudClient: async (fn) => {
            await vaultGate;
            return await fn(client);
          },
          dispatch: async (c, ready, sig) => {
            if (action === "tap") {
              const mapped = mapCloudTapPoint(
                0.5,
                0.5,
                { width: ready.frame.width, height: ready.frame.height },
                ready.geometry,
              );
              assert.ok(mapped);
              await c.tapCloudDevice(ready.workspaceId, "cloud-1", mapped.x, mapped.y, sig);
            } else {
              await c.pressCloudDeviceKey(ready.workspaceId, "cloud-1", "back", sig);
            }
          },
        });

        await Promise.resolve();
        mutateDuringVault(mutable, selectionAbort);
        releaseVault();
        await assert.rejects(promise, LiveViewValidationError);
      };

      await runWithDelayedVault("tap", (mutable, selectionAbort) => {
        selectionAbort.abort();
        mutable.state = {
          ...mutable.state,
          selectedDeviceId: "cloud-2",
          streamEpoch: 2,
        };
      });
      assert.equal(receivedPosts.length, 0, "Device switch during vault lookup must send 0 tap POSTs");

      await runWithDelayedVault("key", (mutable, selectionAbort) => {
        selectionAbort.abort();
        mutable.state = {
          ...mutable.state,
          selectedDeviceId: null,
          selectedRoute: null,
          streamEpoch: 2,
          workspace: undefined,
          geometry: undefined,
          latestFrame: null,
        };
      });
      assert.equal(receivedPosts.length, 0, "Stop during vault lookup must send 0 key POSTs");

      await runWithDelayedVault("tap", (mutable) => {
        mutable.state = {
          ...mutable.state,
          apiBaseUrl: "https://other.lusor.ai",
          configKey: "tok-2|https://other.lusor.ai|1|https://other.lusor.ai",
        };
      });
      assert.equal(receivedPosts.length, 0, "Cloud settings change during vault lookup must send 0 tap POSTs");

      await runWithDelayedVault("tap", (mutable) => {
        mutable.state = {
          ...mutable.state,
          geometry: { epoch: 1, geometrySeq: 2, geometry: landscapeGeometry },
          latestFrame: {
            ...mutable.state.latestFrame!,
            seq: 2,
            width: 1600,
            height: 720,
            geometry: landscapeGeometry,
            geometrySeq: 2,
          },
        };
      });
      assert.equal(receivedPosts.length, 0, "Geometry rotation during vault lookup must send 0 tap POSTs");

      const postMutable = { state: makeReadyState() };
      const postAbort = new AbortController();
      const postClient = new LusorCloudClient({ apiKey: "lus_test_key", baseUrl });
      let httpArrived!: () => void;
      const httpArrivedPromise = new Promise<void>((resolve) => {
        httpArrived = resolve;
      });
      releaseHttpResponse = () => {};
      const postPromise = runBoundCloudControl<LusorCloudClient>({
        action: "key",
        requested: { deviceId: "cloud-1", epoch: 1 },
        signal: postAbort.signal,
        readState: () => postMutable.state,
        withCloudClient: async (fn) => await fn(postClient),
        dispatch: async (c, ready, sig) => {
          queueMicrotask(() => {
            const poll = () => {
              if (receivedPosts.length > 0) {
                httpArrived();
                return;
              }
              setTimeout(poll, 5);
            };
            poll();
          });
          await c.pressCloudDeviceKey(ready.workspaceId, "cloud-1", "home", sig);
        },
      });
      await httpArrivedPromise;
      postMutable.state = { ...postMutable.state, selectedDeviceId: "cloud-2", streamEpoch: 2 };
      const flush = releaseHttpResponse;
      releaseHttpResponse = null;
      flush();
      await assert.rejects(
        postPromise,
        LiveViewValidationError,
        "Selection change while POST is in flight must refuse returning ok: true",
      );
      assert.equal(receivedPosts.length, 1);
      assert.equal(receivedPosts[0]!.path, "/v1/workspaces/ws-1/devices/cloud-1/home");
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("refuses Cloud Back/Home until confirmed current-epoch workspace, display geometry, and paired frame are ready", async () => {
    let postCalls = 0;
    const portraitGeometry: CloudDisplayGeometry = { displayWidth: 1080, displayHeight: 2400, rotation: 0 };
    const readyFrame: LiveFrameRecord = {
      seq: 1,
      epoch: 2,
      deviceId: "cloud-1",
      mime: "image/png",
      width: 720,
      height: 1600,
      bytes: makeMinimalPng(720, 1600),
      byteLength: 100,
      updatedAt: Date.now(),
      geometry: portraitGeometry,
      geometrySeq: 1,
    };
    const baseState: CloudControlStateSnapshot = {
      aborted: false,
      selectedDeviceId: "cloud-1",
      selectedRoute: "cloud",
      streamEpoch: 2,
      selectedDeviceConnected: true,
      selectedDeviceName: "Cloud Pixel",
      hasCloudApiKey: true,
      apiBaseUrl: "https://api.lusor.ai",
      configKey: "k",
      workspace: { epoch: 2, workspaceId: "ws-2" },
      geometry: { epoch: 2, geometrySeq: 1, geometry: portraitGeometry },
      latestFrame: readyFrame,
    };

    const unreadyCases: readonly CloudControlStateSnapshot[] = [
      { ...baseState, workspace: undefined },
      { ...baseState, workspace: { epoch: 1, workspaceId: "ws-old" } },
      { ...baseState, geometry: undefined },
      { ...baseState, geometry: { epoch: 1, geometrySeq: 1, geometry: portraitGeometry } },
      { ...baseState, latestFrame: null },
      { ...baseState, latestFrame: { ...readyFrame, geometrySeq: null, geometry: null } },
    ];

    for (const unready of unreadyCases) {
      await assert.rejects(
        runBoundCloudControl({
          action: "key",
          requested: { deviceId: "cloud-1", epoch: 2 },
          signal: new AbortController().signal,
          readState: () => unready,
          withCloudClient: async (fn) => await fn({}),
          dispatch: async () => {
            postCalls += 1;
          },
        }),
        LiveViewValidationError,
      );
    }
    assert.equal(postCalls, 0, "Unready Cloud Back/Home states must dispatch 0 POSTs");

    const ok = await runBoundCloudControl({
      action: "key",
      requested: { deviceId: "cloud-1", epoch: 2 },
      signal: new AbortController().signal,
      readState: () => baseState,
      withCloudClient: async (fn) => await fn({}),
      dispatch: async (_client, ready) => {
        assert.equal(ready.workspaceId, "ws-2");
        assert.deepEqual(ready.geometry, portraitGeometry);
        postCalls += 1;
      },
    });
    assert.deepEqual(ok, { ok: true });
    assert.equal(postCalls, 1);
  });

  it("invalidates Cloud tap readiness on video_format rotation until a fresh paired frame arrives without flickering on identical repeats", async () => {
    const portrait: CloudDisplayGeometry = { displayWidth: 1080, displayHeight: 2400, rotation: 0 };
    const landscape: CloudDisplayGeometry = { displayWidth: 2400, displayHeight: 1080, rotation: 1 };
    let seq = 0;
    const nextSeq = () => {
      seq += 1;
      return seq;
    };

    let currentGeo: CloudGeometryRecord | undefined =
      applyCloudGeometryUpdate({ existing: undefined, epoch: 1, nextGeometry: portrait, nextSeq }) ?? undefined;
    assert.equal(currentGeo?.geometrySeq, 1);

    const pairedPortrait = pairCloudFrameGeometry({
      geometryRecord: currentGeo,
      epoch: 1,
      frameGeometry: portrait,
    });
    currentGeo = recordCloudFramePairing({
      existing: currentGeo,
      epoch: 1,
      frameSeq: 1,
      pairedGeometrySeq: pairedPortrait.geometrySeq,
    });
    let latestFrame: LiveFrameRecord = {
      seq: 1,
      epoch: 1,
      deviceId: "cloud-rot-1",
      mime: "image/png",
      width: 720,
      height: 1600,
      bytes: makeMinimalPng(720, 1600),
      byteLength: 100,
      updatedAt: Date.now(),
      geometry: pairedPortrait.geometry,
      geometrySeq: pairedPortrait.geometrySeq,
    };

    const checkReady = () =>
      isCloudTapReady({
        canControl: true,
        selectedRoute: "cloud",
        selectedDeviceId: "cloud-rot-1",
        selectedDeviceConnected: true,
        hasCloudApiKey: true,
        workspaceId: "ws-rot",
        geometryEpoch: currentGeo?.epoch,
        geometrySeq: currentGeo?.geometrySeq,
        geometry: currentGeo?.geometry,
        streamEpoch: 1,
        frame: latestFrame,
      });

    assert.equal(checkReady(), true);

    currentGeo =
      applyCloudGeometryUpdate({ existing: currentGeo, epoch: 1, nextGeometry: { ...portrait }, nextSeq }) ?? undefined;
    assert.equal(currentGeo?.geometrySeq, 1, "Identical repeated geometry must not bump geometrySeq");
    assert.equal(currentGeo?.pairedFromFrameSeq, 1, "Identical repeated geometry must keep pairedFromFrameSeq");
    assert.equal(checkReady(), true, "Identical repeated geometry must not flicker cloudTapReady off");

    currentGeo =
      applyCloudGeometryUpdate({ existing: currentGeo, epoch: 1, nextGeometry: landscape, nextSeq }) ?? undefined;
    assert.equal(currentGeo?.geometrySeq, 2, "Dimension/rotation change must bump geometrySeq");
    assert.equal(currentGeo?.pairedFromFrameSeq, null);
    assert.equal(checkReady(), false, "Retained portrait frame must not stay tappable after landscape video_format");

    const staleState: CloudControlStateSnapshot = {
      aborted: false,
      selectedDeviceId: "cloud-rot-1",
      selectedRoute: "cloud",
      streamEpoch: 1,
      selectedDeviceConnected: true,
      selectedDeviceName: "Cloud Pixel",
      hasCloudApiKey: true,
      apiBaseUrl: "https://api.lusor.ai",
      configKey: "k",
      workspace: { epoch: 1, workspaceId: "ws-rot" },
      geometry: currentGeo,
      latestFrame,
    };
    assert.throws(
      () =>
        assertCloudControlReady({
          state: staleState,
          requested: { deviceId: "cloud-rot-1", epoch: 1, frameSeq: 1, geometrySeq: 1 },
          action: "tap",
          expectedConfigKey: "k",
          expectedApiBaseUrl: "https://api.lusor.ai",
        }),
      LiveViewValidationError,
    );

    const pairedLandscape = pairCloudFrameGeometry({
      geometryRecord: currentGeo,
      epoch: 1,
      frameGeometry: landscape,
    });
    currentGeo = recordCloudFramePairing({
      existing: currentGeo,
      epoch: 1,
      frameSeq: 2,
      pairedGeometrySeq: pairedLandscape.geometrySeq,
    });
    latestFrame = {
      ...latestFrame,
      seq: 2,
      width: 1600,
      height: 720,
      geometry: pairedLandscape.geometry,
      geometrySeq: pairedLandscape.geometrySeq,
    };
    assert.equal(checkReady(), true, "Fresh landscape frame restores cloudTapReady");

    const rotatedServerState: CloudControlStateSnapshot = {
      ...staleState,
      geometry: currentGeo,
      latestFrame,
    };
    assert.equal(
      isPaintedCloudFrameTapReady({
        canControl: true,
        cloudTapReady: true,
        selectedDeviceId: "cloud-rot-1",
        streamEpoch: 1,
        serverFrame: { seq: 2, epoch: 1, deviceId: "cloud-rot-1", geometrySeq: 2 },
        paintedFrame: { seq: 1, epoch: 1, deviceId: "cloud-rot-1", geometrySeq: 1 },
      }),
      false,
      "Pane must disable Cloud tap while painted image is still the pre-rotation portrait frame",
    );
    assert.equal(
      isPaintedCloudFrameTapReady({
        canControl: true,
        cloudTapReady: true,
        selectedDeviceId: "cloud-rot-1",
        streamEpoch: 1,
        serverFrame: { seq: 2, epoch: 1, deviceId: "cloud-rot-1", geometrySeq: 2 },
        paintedFrame: { seq: 2, epoch: 1, deviceId: "cloud-rot-1", geometrySeq: 2 },
      }),
      true,
      "Pane restores Cloud tap once the rotated landscape frame is painted",
    );

    assert.throws(
      () =>
        assertCloudControlReady({
          state: rotatedServerState,
          requested: { deviceId: "cloud-rot-1", epoch: 1, frameSeq: 1, geometrySeq: 1 },
          action: "tap",
          expectedConfigKey: "k",
          expectedApiBaseUrl: "https://api.lusor.ai",
        }),
      LiveViewValidationError,
      "Tap from retained pre-rotation painted frame must be refused after server advances to landscape",
    );
    assert.throws(
      () =>
        assertCloudControlReady({
          state: rotatedServerState,
          requested: { deviceId: "cloud-rot-1", epoch: 1, frameSeq: 1, geometrySeq: 2 },
          action: "tap",
          expectedConfigKey: "k",
          expectedApiBaseUrl: "https://api.lusor.ai",
        }),
      LiveViewValidationError,
      "Tap carrying pre-rotation frameSeq must be refused even if geometrySeq matches latest",
    );
    assert.throws(
      () =>
        assertCloudControlReady({
          state: rotatedServerState,
          requested: { deviceId: "cloud-rot-1", epoch: 1 },
          action: "tap",
          expectedConfigKey: "k",
          expectedApiBaseUrl: "https://api.lusor.ai",
        }),
      LiveViewValidationError,
      "Cloud tap without painted frameSeq and geometrySeq must be refused",
    );

    const readyCtx = assertCloudControlReady({
      state: rotatedServerState,
      requested: { deviceId: "cloud-rot-1", epoch: 1, frameSeq: 2, geometrySeq: 2 },
      action: "tap",
      expectedConfigKey: "k",
      expectedApiBaseUrl: "https://api.lusor.ai",
    });
    assert.deepEqual(readyCtx.geometry, landscape);
    assert.deepEqual(
      mapCloudTapPoint(0.25, 0.5, { width: readyCtx.frame.width, height: readyCtx.frame.height }, readyCtx.geometry),
      { x: 600, y: 540 },
    );

    const newerSameGeoFrame: LiveFrameRecord = { ...latestFrame, seq: 3 };
    const sameGeoCtx = assertCloudControlReady({
      state: { ...rotatedServerState, latestFrame: newerSameGeoFrame },
      requested: { deviceId: "cloud-rot-1", epoch: 1, frameSeq: 2, geometrySeq: 2 },
      action: "tap",
      expectedConfigKey: "k",
      expectedApiBaseUrl: "https://api.lusor.ai",
    });
    assert.deepEqual(sameGeoCtx.geometry, landscape, "Same-geometry streaming advance must not reject painted frame");

    const tempBin = mkdtempSync(join(tmpdir(), "lusor-watch-rot-"));
    const portraitPng = makeMinimalPng(720, 1600);
    const landscapePng = makeMinimalPng(1600, 720);
    const p1Path = join(tempBin, "p1.png");
    const p2Path = join(tempBin, "p2.png");
    const spawnCountPath = join(tempBin, "spawn-count");
    writeFileSync(p1Path, portraitPng);
    writeFileSync(p2Path, landscapePng);
    const fakeFfmpeg = join(tempBin, "ffmpeg");
    writeFileSync(
      fakeFfmpeg,
      [
        "#!/bin/sh",
        `if [ ! -f "${spawnCountPath}" ]; then`,
        `  echo 1 > "${spawnCountPath}"`,
        `  /bin/dd bs=1 count=1 >/dev/null 2>&1 && /bin/cat "${p1Path}"`,
        "else",
        `  /bin/dd bs=1 count=1 >/dev/null 2>&1 && /bin/cat "${p2Path}"`,
        "fi",
        "exec /bin/cat >/dev/null",
      ].join("\n") + "\n",
    );
    chmodSync(fakeFfmpeg, 0o755);

    try {
      class RotationTestWs extends EventTarget {
        binaryType = "arraybuffer";
        constructor(_url: string) {
          super();
          wsHolder.current = this;
          queueMicrotask(() => {
            this.dispatchEvent(new Event("open"));
            this.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({
                  action: "live_start",
                  device_id: "cloud-rot-live",
                  display_width: 1080,
                  display_height: 2400,
                  rotation: 0,
                }),
              }),
            );
            const cfg = makeRelayPacket(1n << 63n, Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1e]));
            const idr = makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x84]));
            this.dispatchEvent(new MessageEvent("message", { data: cfg }));
            this.dispatchEvent(new MessageEvent("message", { data: idr }));
          });
        }
        send(): void {}
        close(): void {}
      }
      const wsHolder: { current: RotationTestWs | null } = { current: null };

      const frames: CloudCapturedFrame[] = [];
      let resolveFirst!: () => void;
      let resolveSecond!: () => void;
      const firstFrameReady = new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
      const secondFrameReady = new Promise<void>((resolve) => {
        resolveSecond = resolve;
      });

      const handle = startCloudWatchFrameStream({
        deviceId: "cloud-rot-live",
        apiUrl: "https://api.lusor.ai",
        env: { PATH: tempBin },
        minIntervalMs: 10_000,
        webSocketCtor: RotationTestWs as unknown as typeof WebSocket,
        mintTicket: async () => ({
          ticket: "v3-rot-ticket",
          wsUrl: "wss://stream.lusor.ai",
          workspaceId: "ws-rot-live",
          watchOnly: true,
        }),
        signal: new AbortController().signal,
        onFrame: (frame) => {
          frames.push(frame);
          if (frames.length === 1) resolveFirst();
          if (frames.length === 2) resolveSecond();
        },
      });

      await firstFrameReady;
      assert.deepEqual(frames[0]!.geometry, portrait);
      assert.equal(frames[0]!.width, 720);

      const activeWs = wsHolder.current;
      assert.ok(activeWs !== null);
      activeWs.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            action: "video_format",
            device_id: "cloud-rot-live",
            display_width: 2400,
            display_height: 1080,
            rotation: 1,
          }),
        }),
      );
      const idrLandscape = makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x85]));
      activeWs.dispatchEvent(new MessageEvent("message", { data: idrLandscape }));

      await secondFrameReady;
      await handle.stop();
      assert.deepEqual(frames[1]!.geometry, landscape);
      assert.equal(frames[1]!.width, 1600);
    } finally {
      rmSync(tempBin, { recursive: true, force: true });
    }
  });

  it("isolates queued pre-rotation decoder output across format changes and refuses taps on retained old painted frames in both active and watch Cloud streams", async () => {
    const portrait: CloudDisplayGeometry = { displayWidth: 1080, displayHeight: 2400, rotation: 0 };
    const landscape: CloudDisplayGeometry = { displayWidth: 2400, displayHeight: 1080, rotation: 1 };
    const invertedPortrait: CloudDisplayGeometry = { displayWidth: 1080, displayHeight: 2400, rotation: 2 };
    const portraitPng = makeMinimalPng(720, 1600);
    const landscapePng = makeMinimalPng(1600, 720);

    interface FakeDecoderChild {
      readonly proc: ChildProcess;
      readonly stdin: PassThrough;
      readonly stdout: PassThrough;
      readonly writes: Buffer[];
      killed: boolean;
    }

    const createFakeSpawn = () => {
      const children: FakeDecoderChild[] = [];
      const spawnFn = ((() => {
        const emitter = new EventEmitter();
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const writes: Buffer[] = [];
        stdin.on("data", (chunk: Buffer) => writes.push(Buffer.from(chunk)));
        const entry: FakeDecoderChild = {
          proc: Object.assign(emitter, {
            stdin,
            stdout,
            exitCode: null as number | null,
            signalCode: null as NodeJS.Signals | null,
            kill: () => {
              entry.killed = true;
              return true;
            },
          }) as unknown as ChildProcess,
          stdin,
          stdout,
          writes,
          killed: false,
        };
        children.push(entry);
        return entry.proc;
      }) as unknown) as typeof spawnType;
      return { spawnFn, children };
    };

    const verifyStreamIsolation = async (mode: "watch" | "active") => {
      const { spawnFn, children } = createFakeSpawn();
      let activeWs: EventTarget | null = null;
      class IsolationWs extends EventTarget {
        binaryType = "arraybuffer";
        constructor(_url: string) {
          super();
          activeWs = this;
          queueMicrotask(() => {
            this.dispatchEvent(new Event("open"));
            this.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({
                  action: "live_start",
                  device_id: "cloud-iso-1",
                  display_width: 1080,
                  display_height: 2400,
                  rotation: 0,
                }),
              }),
            );
            const cfg = makeRelayPacket(1n << 63n, Buffer.from([0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1e]));
            const idr1 = makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x81]));
            const idr2Queued = makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x82]));
            this.dispatchEvent(new MessageEvent("message", { data: cfg }));
            this.dispatchEvent(new MessageEvent("message", { data: idr1 }));
            this.dispatchEvent(new MessageEvent("message", { data: idr2Queued }));
          });
        }
        send(): void {}
        close(): void {}
      }

      const frames: CloudCapturedFrame[] = [];
      const streamState: {
        latestGeo: CloudGeometryRecord | undefined;
        latestFrame: LiveFrameRecord | null;
      } = {
        latestGeo: undefined,
        latestFrame: null,
      };
      let geoSeqCounter = 0;
      let frameSeqCounter = 0;
      const handleFrame = (frame: CloudCapturedFrame) => {
        frames.push(frame);
        const paired = pairCloudFrameGeometry({
          geometryRecord: streamState.latestGeo,
          epoch: 1,
          frameGeometry: frame.geometry,
        });
        frameSeqCounter += 1;
        streamState.latestGeo = recordCloudFramePairing({
          existing: streamState.latestGeo,
          epoch: 1,
          frameSeq: frameSeqCounter,
          pairedGeometrySeq: paired.geometrySeq,
        });
        streamState.latestFrame = {
          ...frame,
          seq: frameSeqCounter,
          epoch: 1,
          deviceId: frame.deviceId,
          geometry: paired.geometry,
          geometrySeq: paired.geometrySeq,
        };
      };
      const handleGeometry = (geometry: CloudDisplayGeometry | null) => {
        streamState.latestGeo =
          applyCloudGeometryUpdate({
            existing: streamState.latestGeo,
            epoch: 1,
            nextGeometry: geometry,
            nextSeq: () => {
              geoSeqCounter += 1;
              return geoSeqCounter;
            },
          }) ?? undefined;
      };

      const streamHandle =
        mode === "watch"
          ? startCloudWatchFrameStream({
              deviceId: "cloud-iso-1",
              apiUrl: "https://api.lusor.ai",
              minIntervalMs: 0,
              spawnFn,
              webSocketCtor: IsolationWs as unknown as typeof WebSocket,
              mintTicket: async () => ({
                ticket: "v3-iso-ticket",
                wsUrl: "wss://stream.lusor.ai",
                workspaceId: "ws-iso",
                watchOnly: true,
              }),
              signal: new AbortController().signal,
              onGeometry: handleGeometry,
              onFrame: handleFrame,
            })
          : startCloudFrameStream({
              liveViewUrl: "https://app.lusor.ai/live/iso_live_view_token_1234",
              apiUrl: "https://api.lusor.ai",
              minIntervalMs: 0,
              spawnFn,
              webSocketCtor: IsolationWs as unknown as typeof WebSocket,
              fetchFn: async (input) => {
                const url = typeof input === "string" ? input : input.toString();
                if (url.endsWith("/v1/live-view")) {
                  return new Response(
                    JSON.stringify({
                      data: { sessionId: "sess-iso", deviceId: "cloud-iso-1", workspaceId: "ws-iso" },
                    }),
                    { status: 200, headers: { "content-type": "application/json" } },
                  );
                }
                return new Response(
                  JSON.stringify({ data: { ticket: "v2-iso-ticket", wsUrl: "wss://stream.lusor.ai" } }),
                  { status: 200, headers: { "content-type": "application/json" } },
                );
              },
              signal: new AbortController().signal,
              onGeometry: handleGeometry,
              onFrame: handleFrame,
            });

      const waitUntil = async (predicate: () => boolean) => {
        const deadline = Date.now() + 2_000;
        while (!predicate() && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        assert.equal(predicate(), true, `${mode}: timed out waiting for decoder state`);
      };

      await waitUntil(() => children.length === 1 && children[0]!.writes.length >= 2 && activeWs !== null);

      children[0]!.stdout.emit("data", portraitPng);
      await waitUntil(() => frames.length === 1);
      assert.deepEqual(frames[0]!.geometry, portrait);
      const paintedOldFrame = selectBoundLiveFrame(
        streamState.latestFrame,
        { selectedDeviceId: "cloud-iso-1", streamEpoch: 1 },
        { seq: 1, epoch: 1 },
      );
      assert.ok(paintedOldFrame !== null);
      assert.equal(paintedOldFrame.seq, 1);
      assert.equal(paintedOldFrame.geometrySeq, 1);

      activeWs!.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            action: "video_format",
            device_id: "cloud-iso-1",
            display_width: 2400,
            display_height: 1080,
            rotation: 1,
          }),
        }),
      );
      await waitUntil(() => children.length === 2);
      assert.equal(children[0]!.killed, true, `${mode}: old decoder must be killed on rotation`);

      const idrLandscape = makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x83]));
      activeWs!.dispatchEvent(new MessageEvent("message", { data: idrLandscape }));
      await waitUntil(() => children[1]!.writes.length >= 1);

      children[0]!.stdout.emit("data", portraitPng);
      assert.equal(
        frames.length,
        1,
        `${mode}: queued pre-rotation decoder output must never be stamped with post-rotation landscape geometry`,
      );

      children[1]!.stdout.emit("data", landscapePng);
      await waitUntil(() => frames.length === 2);
      assert.deepEqual(frames[1]!.geometry, landscape);
      assert.equal(frames[1]!.width, 1600);
      assert.equal(streamState.latestFrame?.seq, 2);
      assert.equal(streamState.latestFrame?.geometrySeq, 2);

      let dispatchedTaps = 0;
      await assert.rejects(
        () =>
          runBoundCloudControl<object>({
            action: "tap",
            requested: {
              deviceId: "cloud-iso-1",
              epoch: 1,
              frameSeq: paintedOldFrame.seq,
              geometrySeq: paintedOldFrame.geometrySeq ?? undefined,
            },
            signal: new AbortController().signal,
            readState: () => ({
              aborted: false,
              selectedDeviceId: "cloud-iso-1",
              selectedRoute: "cloud",
              streamEpoch: 1,
              selectedDeviceConnected: true,
              selectedDeviceName: "Cloud Pixel",
              hasCloudApiKey: true,
              apiBaseUrl: "https://api.lusor.ai",
              configKey: "saved:tok-1||https://api.lusor.ai",
              workspace: { epoch: 1, workspaceId: "ws-iso" },
              geometry: streamState.latestGeo,
              latestFrame: streamState.latestFrame,
            }),
            withCloudClient: async (fn) => await fn({}),
            dispatch: async () => {
              dispatchedTaps += 1;
            },
          }),
        LiveViewValidationError,
        `${mode}: tap clicked on retained old-format painted frame after rotation must be refused at dispatch`,
      );
      assert.equal(dispatchedTaps, 0);

      activeWs!.dispatchEvent(
        new MessageEvent("message", {
          data: JSON.stringify({
            action: "video_format",
            device_id: "cloud-iso-1",
            display_width: 1080,
            display_height: 2400,
            rotation: 2,
          }),
        }),
      );
      await waitUntil(() => children.length === 3);
      assert.equal(children[1]!.killed, true, `${mode}: 180-degree rotation must also isolate queued decoder output`);
      children[1]!.stdout.emit("data", landscapePng);
      assert.equal(frames.length, 2, `${mode}: stale decoder output after 180-degree rotation must be discarded`);

      const idrInverted = makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x84]));
      activeWs!.dispatchEvent(new MessageEvent("message", { data: idrInverted }));
      await waitUntil(() => children[2]!.writes.length >= 1);
      children[2]!.stdout.emit("data", portraitPng);
      await waitUntil(() => frames.length === 3);
      assert.deepEqual(frames[2]!.geometry, invertedPortrait);

      activeWs!.dispatchEvent(new MessageEvent("message", { data: makeRelayPacket(1n << 61n, Buffer.from('{"action":"video_stopped"}')) }));
      await waitUntil(() => children.length === 4 && streamState.latestGeo === undefined);
      assert.equal(children[2]!.killed, true);
      activeWs!.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ action: "live_start", device_id: "cloud-iso-1", display_width: 1080, display_height: 2400, rotation: 2 }) }));
      const postStopState = () => ({ aborted: false, selectedDeviceId: "cloud-iso-1", selectedRoute: "cloud", streamEpoch: 1, selectedDeviceConnected: true, selectedDeviceName: "Cloud Pixel", hasCloudApiKey: true, apiBaseUrl: "https://api.lusor.ai", configKey: "saved:tok-1||https://api.lusor.ai", workspace: { epoch: 1, workspaceId: "ws-iso" }, geometry: streamState.latestGeo, latestFrame: streamState.latestFrame });
      assert.throws(() => assertCloudControlReady({ state: postStopState(), requested: { deviceId: "cloud-iso-1", epoch: 1, frameSeq: 3, geometrySeq: 3 }, action: "tap", expectedConfigKey: "saved:tok-1||https://api.lusor.ai", expectedApiBaseUrl: "https://api.lusor.ai" }), LiveViewValidationError);
      assert.throws(() => assertCloudControlReady({ state: postStopState(), requested: { deviceId: "cloud-iso-1", epoch: 1, frameSeq: 3, geometrySeq: 4 }, action: "tap", expectedConfigKey: "saved:tok-1||https://api.lusor.ai", expectedApiBaseUrl: "https://api.lusor.ai" }), LiveViewValidationError);
      activeWs!.dispatchEvent(new MessageEvent("message", { data: makeRelayPacket(1n << 62n, Buffer.from([0, 0, 0, 1, 0x65, 0x88, 0x85])) }));
      await waitUntil(() => children[3]!.writes.length >= 1);
      children[3]!.stdout.emit("data", portraitPng);
      await waitUntil(() => frames.length === 4);
      assert.equal(assertCloudControlReady({ state: postStopState(), requested: { deviceId: "cloud-iso-1", epoch: 1, frameSeq: 4, geometrySeq: 4 }, action: "tap", expectedConfigKey: "saved:tok-1||https://api.lusor.ai", expectedApiBaseUrl: "https://api.lusor.ai" }).geometrySeq, 4);
      activeWs!.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ action: "video_stopped" }) }));
      await waitUntil(() => children.length === 5 && streamState.latestGeo === undefined);
      assert.equal(children[3]!.killed, true);

      await streamHandle.stop();
    };

    await verifyStreamIsolation("watch");
    await verifyStreamIsolation("active");
  });

  it("preserves Cloud workspace and geometry binding when only local shell PATH or LUSOR_CLI_BIN changes", async () => {
    const shellEnv = createShellEnvStore();
    const saved = { secretToken: "tok_active_1", baseUrl: null as string | null };
    const readKey = () =>
      buildCloudConfigKey({
        saved,
        cloudShellRevision: shellEnv.cloudRevision(),
        hasCloudApiKey: true,
        apiBaseUrl: "https://api.lusor.ai",
      });

    const initialKey = readKey();
    const portrait: CloudDisplayGeometry = { displayWidth: 1080, displayHeight: 2400, rotation: 0 };
    const latestFrame: LiveFrameRecord = {
      seq: 1,
      epoch: 1,
      deviceId: "cloud-path-1",
      mime: "image/png",
      width: 720,
      height: 1600,
      bytes: makeMinimalPng(720, 1600),
      byteLength: 100,
      updatedAt: Date.now(),
      geometry: portrait,
      geometrySeq: 1,
    };

    shellEnv.changed("PATH", "/opt/homebrew/bin:/usr/bin");
    shellEnv.changed("LUSOR_CLI_BIN", "/opt/homebrew/bin/lusor");
    assert.equal(readKey(), initialKey, "PATH and LUSOR_CLI_BIN updates must not change the Cloud config binding key");

    let dispatched = 0;
    const res = await runBoundCloudControl<object>({
      action: "tap",
      requested: { deviceId: "cloud-path-1", epoch: 1, frameSeq: 1, geometrySeq: 1 },
      signal: new AbortController().signal,
      readState: () => ({
        aborted: false,
        selectedDeviceId: "cloud-path-1",
        selectedRoute: "cloud",
        streamEpoch: 1,
        selectedDeviceConnected: true,
        selectedDeviceName: "Cloud Pixel",
        hasCloudApiKey: true,
        apiBaseUrl: "https://api.lusor.ai",
        configKey: readKey(),
        workspace: { epoch: 1, workspaceId: "ws-path" },
        geometry: { epoch: 1, geometrySeq: 1, geometry: portrait, pairedFromFrameSeq: 1 },
        latestFrame,
      }),
      withCloudClient: async (fn) => {
        shellEnv.changed("PATH", "/usr/local/bin:/usr/bin");
        return await fn({});
      },
      dispatch: async () => {
        dispatched += 1;
      },
    });
    assert.deepEqual(res, { ok: true });
    assert.equal(dispatched, 1);
  });

  it("removes parent AbortSignal listeners cleanly on early startup failures in Cloud stream helpers", async () => {
    const trackParentSignal = () => {
      const controller = new AbortController();
      let added = 0;
      let removed = 0;
      const origAdd = controller.signal.addEventListener.bind(controller.signal);
      const origRemove = controller.signal.removeEventListener.bind(controller.signal);
      controller.signal.addEventListener = ((
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => {
        if (type === "abort") added += 1;
        origAdd(type, listener, options);
      }) as AbortSignal["addEventListener"];
      controller.signal.removeEventListener = ((
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
      ) => {
        if (type === "abort") removed += 1;
        origRemove(type, listener, options);
      }) as AbortSignal["removeEventListener"];
      return {
        signal: controller.signal,
        get active() {
          return added - removed;
        },
      };
    };

    const watchTracker = trackParentSignal();
    const watchFailures = [
      startCloudWatchFrameStream({
        deviceId: "   ",
        apiUrl: "https://api.lusor.ai",
        signal: watchTracker.signal,
        env: { PATH: "/nonexistent-no-ffmpeg" },
        mintTicket: async () => {
          throw new Error("should not mint");
        },
        onFrame: () => {},
      }),
      startCloudWatchFrameStream({
        deviceId: "cloud-1",
        apiUrl: "http://evil.example",
        signal: watchTracker.signal,
        env: { PATH: "/nonexistent-no-ffmpeg" },
        mintTicket: async () => {
          throw new Error("should not mint");
        },
        onFrame: () => {},
      }),
      startCloudWatchFrameStream({
        deviceId: "cloud-1",
        apiUrl: "https://api.lusor.ai",
        signal: watchTracker.signal,
        env: { PATH: "/nonexistent-no-ffmpeg" },
        mintTicket: async () => {
          throw new Error("should not mint");
        },
        onFrame: () => {},
      }),
    ];
    for (const handle of watchFailures) {
      await handle.done;
    }
    assert.equal(watchTracker.active, 0, "Early startCloudWatchFrameStream failures must not leak abort listeners");

    const activeTracker = trackParentSignal();
    const activeFailures = [
      startCloudFrameStream({
        liveViewUrl: "https://evil.example/not-valid",
        apiUrl: "https://api.lusor.ai",
        signal: activeTracker.signal,
        env: { PATH: "/nonexistent-no-ffmpeg" },
        onFrame: () => {},
      }),
      startCloudFrameStream({
        liveViewUrl: "https://app.lusor.ai/live/valid_token_12345678",
        apiUrl: "http://evil.example",
        signal: activeTracker.signal,
        env: { PATH: "/nonexistent-no-ffmpeg" },
        onFrame: () => {},
      }),
    ];
    for (const handle of activeFailures) {
      await handle.done;
    }
    assert.equal(activeTracker.active, 0, "Early startCloudFrameStream failures must not leak abort listeners");
  });
});
