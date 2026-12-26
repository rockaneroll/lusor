import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { isAgentDeviceError } from 'agent-device';
import type { AttachmentInput, ProviderPluginHost } from 'agent-device/plugins';
import lusor from '../src/index.ts';
import { createLusorRuntime } from '../src/runtime.ts';
import { readLusorAttachedRoute } from '../src/credentials.ts';
import { LusorPluginError } from '../src/errors.ts';

const execFileAsync = promisify(execFile);
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT_DEVICE_BIN = path.join(PACKAGE_ROOT, 'node_modules', 'agent-device', 'bin', 'agent-device.mjs');

const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const ALL_RUNTIME_OPERATION_NAMES = [
  'acceptAlert', 'actionButton', 'appLogCleanup', 'appLogDoctor', 'appLogInspect', 'appLogReattach',
  'appLogStart', 'appState', 'appSwitcher', 'applyRuntimeHints', 'audioProbeCleanup', 'audioProbeQuery',
  'audioProbeReattach', 'audioProbeStart', 'awaitAlert', 'back', 'bootTarget', 'bootTargetHeadless',
  'captureScreenshot', 'accessibilityAudit', 'captureSnapshot', 'captureSnapshotWithCustomActions',
  'captureSnapshotWithoutActiveApp', 'clearRuntimeHints', 'closeApplication',
  'configureProviderPortReverse', 'deployApp', 'deployMaterializedApp', 'dismissAlert', 'ensureReady',
  'fillPoint', 'fillRef', 'finalizeApplicationClose', 'findText', 'focusPoint', 'gestureViewport',
  'home', 'hoverPoint', 'hoverRef', 'keyboardDismiss', 'keyboardEnter', 'keyboardPress',
  'keyboardStatus', 'voiceOver', 'listApps', 'lockScreen', 'lockScreenStatus', 'longPressPoint',
  'materializeAppSource', 'mediaFastForward', 'mediaNext', 'mediaPlayPause', 'mediaPrevious',
  'mediaRewind', 'mute', 'networkDump', 'openApplication', 'perfFrames', 'perfMemorySample',
  'perfMemorySnapshot', 'perfNativeCaptureCleanup', 'perfNativeCaptureReattach',
  'perfNativeCaptureStart', 'perfProfileReport', 'performDirectionalFlingPlan', 'performGesturePlan',
  'performMultiTouchGesturePlan', 'performTargetAuthoredDrag', 'power', 'prepareAppleRunner',
  'prepareApplicationOpen', 'pullAppGroupFile', 'pullDebugCrashes', 'querySelector', 'readAlert',
  'readClipboard', 'readDisplayDensity', 'readSetting', 'readTextAtPoint', 'resolveOpenTarget',
  'screenRecordingCleanup', 'screenRecordingReattach', 'screenRecordingStart', 'scrollDirection',
  'sendPushNotification', 'sendTelephonyEvent', 'setFoldPose', 'setOrientation', 'setSetting',
  'setViewport', 'shake', 'shutdownTarget', 'sleep', 'tapElementSelector', 'tapPoint', 'tapRef',
  'triggerAppEvent', 'tvRemote', 'typeText', 'uninstallApp', 'unlockOrientation', 'unlockScreen',
  'volumeDown', 'volumeUp', 'wake', 'writeClipboard',
] as const;

function createFlags(
  overrides: Record<string, unknown> = {},
): Parameters<NonNullable<ReturnType<typeof lusor>['contributes'][0]['connection']>['verify']>[0]['flags'] {
  return {
    json: false,
    help: false,
    version: false,
    ...overrides,
  };
}

function createHost(env: Record<string, string | undefined> = {}): ProviderPluginHost {
  return {
    env,
    options: {},
    clientVersion: '0.22.15',
    diagnostics: { emit: () => {} },
    createError: (code, message, details) =>
      new LusorPluginError(
        code as ConstructorParameters<typeof LusorPluginError>[0],
        message,
        details as Record<string, unknown> | undefined,
      ) as unknown as ReturnType<ProviderPluginHost['createError']>,
    runHostCommand: async () => {
      throw new Error('runHostCommand should not be called by @lusor/agent-device');
    },
  };
}

type RecordedRequest = {
  method: string;
  url: string;
  authorization: string | undefined;
  body: unknown;
};

async function startMockLusorServer(handler: (req: RecordedRequest) => { status: number; body: unknown; contentType?: string }) {
  const requests: RecordedRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString('utf8');
    let body: unknown = undefined;
    if (raw.length > 0) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const recorded: RecordedRequest = {
      method: req.method ?? 'GET',
      url: req.url ?? '/',
      authorization: req.headers.authorization,
      body,
    };
    requests.push(recorded);
    const reply = handler(recorded);
    if (Buffer.isBuffer(reply.body)) {
      res.writeHead(reply.status, { 'Content-Type': reply.contentType ?? 'image/png' });
      res.end(reply.body);
      return;
    }
    res.writeHead(reply.status, { 'Content-Type': reply.contentType ?? 'application/json' });
    res.end(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    requests,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

describe('package manifest metadata', () => {
  it('declares MIT, zero runtime dependencies, apiVersion 3, and dual exports', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(pkg.name, '@lusor/agent-device');
    assert.equal(pkg.version, '0.1.0');
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'module');
    assert.deepEqual(pkg.engines, { node: '>=22.12' });
    assert.deepEqual(pkg['agent-device'], { apiVersion: 3, provider: 'lusor' });
    assert.deepEqual(pkg.exports, {
      '.': { import: './dist/agent-device.mjs', types: './dist/agent-device.d.ts' },
      './agent-device': { import: './dist/agent-device.mjs', types: './dist/agent-device.d.ts' },
      './package.json': './package.json',
    });
    assert.deepEqual(pkg.files, ['dist', 'README.md', 'LICENSE', 'CHANGELOG.md']);
    assert.equal(pkg.dependencies, undefined);
    const devDeps = pkg.devDependencies as Record<string, string>;
    assert.equal(devDeps['agent-device'], '0.22.15');
  });
});

describe('plugin factory and credential fingerprinting', () => {
  it('declares apiVersion 3, direct-device-provider capabilities, and excludes option-overridden env vars', async () => {
    const defaultPlugin = lusor();
    assert.equal(defaultPlugin.apiVersion, 3);
    assert.equal(defaultPlugin.contributes.length, 1);
    const [contribution] = defaultPlugin.contributes;
    assert.equal(contribution.kind, 'provider');
    assert.equal(contribution.provider, 'lusor');
    assert.deepEqual(contribution.credentials.variables, [
      'LUSOR_API_KEY',
      'LUSOR_API_URL',
      'LUSOR_DEVICE_ID',
    ]);
    assert.deepEqual(contribution.connection?.capabilities, {
      leaseKind: 'direct-device-provider',
      requiresAppAttachment: false,
      requiresRemoteDaemon: false,
      supportsArtifacts: true,
      supportsDeferredAppSelection: false,
      supportsDirectPortReverse: false,
      usesCloudWebDriverLease: false,
      holdsCloudDevice: true,
    });
    assert.equal(contribution.hostedAttachment?.attachMode, 'direct');
    assert.deepEqual(contribution.hostedAttachment?.platforms, ['android', 'ios']);

    const withKey = lusor({ apiKey: 'example-option-key' });
    assert.deepEqual(withKey.contributes[0].credentials.variables, [
      'LUSOR_API_URL',
      'LUSOR_DEVICE_ID',
    ]);

    const withAll = lusor({
      apiKey: 'example-option-key',
      apiUrl: 'https://api.lusor.ai',
      deviceId: 'dev_123',
    });
    assert.deepEqual(withAll.contributes[0].credentials.variables, []);

    const androidFacts = await contribution.connection!.profileFacts!('android');
    const iosFacts = await contribution.connection!.profileFacts!('ios');
    const webFacts = await contribution.connection!.profileFacts!('web');
    assert.deepEqual(webFacts, {});
    for (const op of ALL_RUNTIME_OPERATION_NAMES) {
      assert.ok(op in androidFacts, `missing android fact: ${op}`);
      assert.ok(op in iosFacts, `missing ios fact: ${op}`);
    }
    assert.equal(androidFacts.appSwitcher?.available, true);
    assert.equal(iosFacts.appSwitcher?.available, false);
  });
});

describe('connection.resolve and connection.verify', () => {
  it('validates credentials, URL scheme, platform, and refused provider flags', async () => {
    const [contribution] = lusor().contributes;
    const connection = contribution.connection!;

    await assert.rejects(
      () =>
        Promise.resolve(
          connection.resolve({
            flags: createFlags({ platform: 'android' }),
            stateDir: '/tmp',
            cwd: '/tmp',
            env: {},
            host: createHost({}),
          }),
        ),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.code, 'INVALID_ARGS');
        assert.equal(error.details?.reason, 'missing_provider_credentials');
        return true;
      },
    );

    const dummyApiKey = ['dummy', 'api', 'key', 'alpha'].join('-');

    await assert.rejects(
      () =>
        Promise.resolve(
          connection.resolve({
            flags: createFlags({ platform: 'android' }),
            stateDir: '/tmp',
            cwd: '/tmp',
            env: { LUSOR_API_KEY: dummyApiKey, LUSOR_API_URL: 'http://example.com' },
            host: createHost({
              LUSOR_API_KEY: dummyApiKey,
              LUSOR_API_URL: 'http://example.com',
            }),
          }),
        ),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.code, 'INVALID_ARGS');
        assert.match(error.message, /https/i);
        return true;
      },
    );

    await assert.rejects(
      () =>
        Promise.resolve(
          connection.resolve({
            flags: createFlags({ platform: 'android', providerProject: 'my-proj' }),
            stateDir: '/tmp',
            cwd: '/tmp',
            env: { LUSOR_API_KEY: dummyApiKey },
            host: createHost({ LUSOR_API_KEY: dummyApiKey }),
          }),
        ),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.code, 'INVALID_ARGS');
        assert.match(error.message, /--provider-project/);
        return true;
      },
    );

    const resolved = await connection.resolve({
      flags: createFlags({ platform: 'android' }),
      stateDir: '/tmp',
      cwd: '/tmp',
      env: { LUSOR_API_KEY: dummyApiKey, LUSOR_DEVICE_ID: 'dev_pinned' },
      host: createHost({ LUSOR_API_KEY: dummyApiKey, LUSOR_DEVICE_ID: 'dev_pinned' }),
    });
    assert.deepEqual(resolved.profile, {
      leaseProvider: 'lusor',
      platform: 'android',
      device: 'dev_pinned',
    });
  });

  it('verifies via GET /v1/devices without allocating an interact session and redacts leaked keys', async () => {
    const sampleCred = ['example', 'verify', 'cred', 'one'].join('_');
    let rejectAuth = false;
    const server = await startMockLusorServer((req) => {
      if (rejectAuth) {
        return {
          status: 401,
          body: { error: 'unauthorized', message: `Invalid token ${sampleCred} in Bearer ${sampleCred}` },
        };
      }
      if (req.method === 'GET' && req.url === '/v1/devices') {
        return {
          status: 200,
          body: {
            data: [
              {
                id: 'dev_android_1',
                name: 'Pixel Cloud',
                platform: 'android',
                connected: true,
                paused: false,
                androidVersion: '14',
                tier: 'cloud_managed',
                occupancy: { active: null, queue: [], assigned: [] },
              },
              {
                id: 'dev_ios_1',
                name: 'iPhone Cloud',
                platform: 'ios',
                connected: true,
                paused: false,
                tier: 'cloud_managed',
                occupancy: { active: null, queue: [], assigned: [] },
              },
            ],
          },
        };
      }
      return { status: 500, body: { error: 'unexpected_call' } };
    });

    try {
      const [contribution] = lusor({ apiKey: sampleCred, apiUrl: server.baseUrl }).contributes;
      const verification = await contribution.connection!.verify({
        flags: createFlags({ platform: 'android' }),
        env: {},
        host: createHost({}),
      });
      assert.equal(verification.provider, 'lusor');
      assert.equal(verification.service, 'Lusor');
      assert.equal(verification.device.status, 'verified');
      assert.equal(verification.device.reference, 'dev_android_1');
      assert.equal(server.requests.length, 1);
      assert.equal(server.requests[0]!.method, 'GET');
      assert.equal(server.requests[0]!.url, '/v1/devices');
      assert.equal(server.requests[0]!.authorization, `Bearer ${sampleCred}`);

      rejectAuth = true;
      await assert.rejects(
        () =>
          contribution.connection!.verify({
            flags: createFlags({ platform: 'android' }),
            env: {},
            host: createHost({}),
          }),
        (error: unknown) => {
          assert.ok(isAgentDeviceError(error));
          assert.equal(error.code, 'UNAUTHORIZED');
          assert.equal(error.message.includes(sampleCred), false);
          assert.match(error.message, /\[REDACTED\]/);
          return true;
        },
      );
    } finally {
      await server.close();
    }
  });
});

describe('direct mode HTTP action mapping, artifacts, redaction, and teardown', () => {
  it('maps all direct verbs, exposes Live View artifacts, redacts errors, and stops cleanly', async () => {
    const sampleCred = ['example', 'direct', 'cred', 'two'].join('_');
    const sentActions: unknown[] = [];
    let stopCalls = 0;
    let pollCounter = 0;
    let nextOutput: unknown = null;
    let nextError: string | null = null;
    let screenshotViaUrl = false;

    const server = await startMockLusorServer((req) => {
      if (req.method === 'GET' && req.url === '/v1/devices') {
        return {
          status: 200,
          body: {
            data: [
              {
                id: 'dev_cloud_android',
                name: 'Cloud Pixel',
                platform: 'android',
                connected: true,
                paused: false,
                androidVersion: '14',
                tier: 'cloud_managed',
                occupancy: { active: null, queue: [], assigned: [] },
              },
            ],
          },
        };
      }
      if (req.method === 'GET' && req.url === '/artifacts/shot.png') {
        assert.equal(req.authorization, undefined);
        return { status: 200, body: VALID_PNG_BYTES, contentType: 'image/png' };
      }
      if (req.method === 'GET' && req.url === '/artifacts/shot.png?sig=abc') {
        assert.equal(req.authorization, undefined);
        return { status: 200, body: VALID_PNG_BYTES, contentType: 'image/png' };
      }
      if (req.method === 'POST' && (req.url === '/v1/interact' || req.url === '/v1/interact/int_session_42')) {
        const body = req.body as { direct: unknown };
        sentActions.push(body.direct);
        const list = Array.isArray(body.direct) ? body.direct : [body.direct];
        const last = list[list.length - 1] as { type: string };
        if (last.type === 'state') {
          nextOutput = {
            type: 'state',
            ok: true,
            seq: sentActions.length,
            screenWidth: 1080,
            screenHeight: 2400,
            elementCount: 2,
            elements: [
              {
                ref: 'e0',
                frame: [40, 120, 400, 90],
                text: 'Settings',
                desc: 'Open settings',
                id: 'com.android.settings:id/title',
                class: 'android.widget.TextView',
              },
              {
                ref: 'e1',
                frame: [40, 240, 400, 90],
                text: 'Search',
                class: 'android.widget.EditText',
                value: '',
              },
            ],
          };
        } else if (last.type === 'screenshot') {
          nextOutput = {
            type: 'screenshot',
            ok: true,
            mimeType: 'image/png',
            width: 1,
            height: 1,
            screenshot: screenshotViaUrl
              ? `${server.baseUrl}/artifacts/shot.png?sig=abc`
              : `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`,
          };
        } else {
          nextOutput = Array.isArray(body.direct)
            ? list.map((a) => ({ type: (a as { type: string }).type, ok: true }))
            : { type: last.type, ok: true };
        }
        return {
          status: 202,
          body: {
            id: 'int_session_42',
            liveViewUrl: 'https://api.lusor.ai/v1/live/int_session_42',
          },
        };
      }
      if (req.method === 'GET' && req.url === '/v1/interact/int_session_42') {
        pollCounter += 1;
        if (nextError !== null) {
          const err = nextError;
          nextError = null;
          return {
            status: 200,
            body: { success: false, status: 'failed', output: null, error: err },
          };
        }
        return {
          status: 200,
          body: {
            success: true,
            status: 'completed',
            output: JSON.stringify(nextOutput),
            error: null,
          },
        };
      }
      if (req.method === 'POST' && req.url === '/v1/interact/int_session_42/stop') {
        stopCalls += 1;
        return {
          status: 200,
          body: { success: true, id: 'int_session_42', status: 'cancelled', sessionDurationMs: 1200 },
        };
      }
      return { status: 404, body: { error: 'not_found' } };
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lusor-agent-device-test-'));
    try {
      const setup = createLusorRuntime({
        mode: 'direct',
        apiKey: sampleCred,
        apiUrl: server.baseUrl,
        clientVersion: '0.22.15',
        pollIntervalMs: 5,
      });
      const lease = {
        leaseId: 'lease_01',
        tenantId: 't1',
        runId: 'r1',
        backend: 'android-instance' as const,
        leaseProvider: 'lusor',
        createdAt: Date.now(),
        heartbeatAt: Date.now(),
        expiresAt: Date.now() + 60_000,
      };

      const rented: string[] = [];
      const allocated = await setup.runtime.leaseLifecycle.allocate!(lease, {
        rental: { beforeCreate: () => {}, rented: (id) => rented.push(id) },
      });
      assert.ok(allocated);
      assert.equal(allocated.providerSessionId, 'int_session_42');
      assert.deepEqual(rented, ['int_session_42']);

      const devices = await setup.runtime.deviceInventoryProvider({
        leaseProvider: 'lusor',
        leaseId: lease.leaseId,
        platform: 'android',
      });
      assert.ok(devices && devices.length === 1);
      const device = devices[0]!;
      assert.equal(setup.runtime.ownsDevice(device), true);

      const owner = (await (setup.platformModule.loadRuntime as () => Promise<{
        bind: (req: unknown) => Promise<{
          facts: { operations: Record<string, { available: boolean }> };
          operations: Record<string, (...args: unknown[]) => Promise<unknown>>;
        }>;
      }>)());
      const controller = new AbortController();
      const binding = await owner.bind({
        device,
        intent: { kind: 'ordinary' },
        scope: { signal: controller.signal },
      });

      const snap = (await binding.operations.captureSnapshot!({})) as {
        nodes: { label?: string; contentDescription?: string; identifier?: string; rect?: { x: number } }[];
        viewport?: { width: number; height: number };
        backend: string;
        producer: string;
      };
      assert.equal(snap.backend, 'android');
      assert.equal(snap.producer, 'lusor-android-tree');
      assert.deepEqual(snap.viewport, { width: 1080, height: 2400 });
      assert.equal(snap.nodes.length, 2);
      assert.equal(snap.nodes[0]!.label, 'Settings');
      assert.equal(snap.nodes[0]!.contentDescription, 'Open settings');
      assert.equal(snap.nodes[0]!.identifier, 'com.android.settings:id/title');

      const shot1 = path.join(tmpDir, 'inline.png');
      await binding.operations.captureScreenshot!({ outPath: shot1 });
      assert.deepEqual(fs.readFileSync(shot1), VALID_PNG_BYTES);

      screenshotViaUrl = true;
      const shot2 = path.join(tmpDir, 'presigned.png');
      await binding.operations.captureScreenshot!({ outPath: shot2 });
      assert.deepEqual(fs.readFileSync(shot2), VALID_PNG_BYTES);

      await binding.operations.tapPoint!({
        point: { x: 100.4, y: 200.6 },
        options: { button: 'primary', count: 1, intervalMs: 0, holdMs: 0, jitterPx: 0, doubleTap: false },
      });
      await binding.operations.longPressPoint!({ point: { x: 150, y: 300 }, durationMs: 900 });
      await binding.operations.typeText!({ text: 'hello world' });
      await binding.operations.fillPoint!({ point: { x: 240, y: 285 }, text: 'lusor' });
      await binding.operations.fillPoint!({ point: { x: 240, y: 285 }, text: '' });
      await binding.operations.scrollDirection!({ direction: 'down', options: { amount: 0.5, durationMs: 400 } });
      await binding.operations.performGesturePlan!({
        plan: {
          topology: 'single',
          durationMs: 250,
          pointers: [{ samples: [{ point: { x: 500, y: 1200 } }, { point: { x: 500, y: 400 } }] }],
        },
      });
      await binding.operations.back!({});
      await binding.operations.home!({});
      await binding.operations.appSwitcher!({});
      const enterRes = await binding.operations.keyboardEnter!({});
      assert.deepEqual(enterRes, { kind: 'android-acknowledged' });
      await binding.operations.keyboardPress!({ key: 'Search' });
      await binding.operations.writeClipboard!({ text: 'copied text' });
      await binding.operations.openApplication!({ positionals: ['com.android.settings'] });
      await binding.operations.openApplication!({ positionals: ['https://example.com'] });
      await binding.operations.closeApplication!({ positionals: ['com.android.settings'] });

      const interactor = setup.runtime.getInteractor(device) as unknown as { wait: (ms: number) => Promise<void> };
      await interactor.wait(1200);

      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'tap', x: 100, y: 201 })));
      assert.ok(
        sentActions.some(
          (a) =>
            JSON.stringify(a) ===
            JSON.stringify({ type: 'swipe', startX: 150, startY: 300, endX: 150, endY: 300, durationMs: 900 }),
        ),
      );
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'type', text: 'hello world' })));
      assert.ok(
        sentActions.some(
          (a) =>
            JSON.stringify(a) ===
            JSON.stringify([
              { type: 'tap', x: 240, y: 285 },
              { type: 'type', text: 'lusor', clear: true },
            ]),
        ),
      );
      assert.ok(
        sentActions.some(
          (a) =>
            JSON.stringify(a) ===
            JSON.stringify([
              { type: 'tap', x: 240, y: 285 },
              { type: 'clear' },
            ]),
        ),
      );
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'back' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'home' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'recent' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'key', key: 'Enter' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'key', key: 'Search' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'setClipboard', text: 'copied text' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'openApp', app: 'com.android.settings' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'openUrl', url: 'https://example.com' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'stopApp', app: 'com.android.settings' })));
      assert.ok(sentActions.some((a) => JSON.stringify(a) === JSON.stringify({ type: 'wait', ms: 1200 })));

      nextError = `app_not_installed: com.missing.app failed with ${sampleCred}`;
      await assert.rejects(
        () => binding.operations.openApplication!({ positionals: ['com.missing.app'] }),
        (error: unknown) => {
          assert.ok(isAgentDeviceError(error));
          assert.equal(error.code, 'APP_NOT_INSTALLED');
          assert.equal(error.message.includes(sampleCred), false);
          return true;
        },
      );

      const artifactsCustom = await (
        setup.runtime as unknown as {
          cloudArtifacts: { listCloudArtifacts: (q: { provider: string; leaseId: string }) => Promise<{ status: string }> };
        }
      ).cloudArtifacts.listCloudArtifacts({ provider: 'lusor', leaseId: lease.leaseId });
      assert.equal(artifactsCustom.status, 'unavailable');

      const release = await setup.runtime.leaseLifecycle.release!(lease);
      assert.equal(release?.release, 'confirmed');
      assert.equal(stopCalls, 1);
      assert.ok(pollCounter > 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      await server.close();
    }
  });

  it('exposes https://app.lusor.ai/session/<interactId> via CloudArtifactProvider on public API origin before and after release', async () => {
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === 'https://api.lusor.ai/v1/devices') {
        return new Response(
          JSON.stringify({
            data: [{ id: 'dev_1', name: 'Cloud Phone', platform: 'android', connected: true, paused: false }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://api.lusor.ai/v1/interact') {
        return new Response(JSON.stringify({ id: 'sess_live_99' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://api.lusor.ai/v1/interact/sess_live_99') {
        return new Response(
          JSON.stringify({
            success: true,
            status: 'completed',
            output: JSON.stringify({ type: 'state', ok: true, seq: 1, elements: [], elementCount: 0, screenWidth: 1080, screenHeight: 2400 }),
            error: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === 'https://api.lusor.ai/v1/interact/sess_live_99/stop') {
        return new Response(JSON.stringify({ success: true, id: 'sess_live_99' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    };

    const setup = createLusorRuntime({
      mode: 'direct',
      apiKey: ['example', 'public', 'cred'].join('_'),
      apiUrl: 'https://api.lusor.ai',
      clientVersion: '0.22.15',
      fetchFn: fetchMock,
      pollIntervalMs: 1,
    });
    const lease = {
      leaseId: 'lease_pub',
      tenantId: 't1',
      runId: 'r1',
      backend: 'android-instance' as const,
      leaseProvider: 'lusor',
      createdAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };

    const allocated = await setup.runtime.leaseLifecycle.allocate!(lease);
    assert.equal(allocated?.viewerUrl, 'https://app.lusor.ai/session/sess_live_99');

    const cloudArtifacts = (
      setup.runtime as unknown as {
        cloudArtifacts: {
          listCloudArtifacts: (q: { provider: string; leaseId: string }) => Promise<{
            status: string;
            cloudArtifacts: { url: string; kind: string }[];
          }>;
        };
      }
    ).cloudArtifacts;

    const liveArtifacts = await cloudArtifacts.listCloudArtifacts({ provider: 'lusor', leaseId: lease.leaseId });
    assert.equal(liveArtifacts.status, 'ready');
    assert.equal(liveArtifacts.cloudArtifacts[0]!.url, 'https://app.lusor.ai/session/sess_live_99');
    assert.equal(liveArtifacts.cloudArtifacts[0]!.kind, 'provider-session');

    await setup.runtime.leaseLifecycle.release!(lease);
    const afterReleaseArtifacts = await cloudArtifacts.listCloudArtifacts({
      provider: 'lusor',
      leaseId: lease.leaseId,
    });
    assert.equal(afterReleaseArtifacts.status, 'ready');
    assert.equal(afterReleaseArtifacts.cloudArtifacts[0]!.url, 'https://app.lusor.ai/session/sess_live_99');
  });

  it('registers created interact session before polling and stops it on initial poll failure without masking the error', async () => {
    const sampleCred = ['example', 'cleanup', 'cred', 'one'].join('_');
    const stopCalls: string[] = [];
    const rented: string[] = [];

    const fetchMock: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/devices') {
        return new Response(
          JSON.stringify({
            data: [{ id: 'dev_1', name: 'Cloud Phone', platform: 'android', connected: true, paused: false }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact') {
        return new Response(JSON.stringify({ id: 'int_init_fail_1' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/interact/int_init_fail_1') {
        return new Response(
          JSON.stringify({
            success: false,
            status: 'failed',
            output: null,
            error: 'phone_offline: target device disconnected',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact/int_init_fail_1/stop') {
        stopCalls.push('int_init_fail_1');
        return new Response(
          JSON.stringify({ error: 'internal_error', message: `stop failed for ${sampleCred}` }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    };

    const setup = createLusorRuntime({
      mode: 'direct',
      apiKey: sampleCred,
      apiUrl: 'https://api.lusor.ai',
      clientVersion: '0.22.15',
      fetchFn: fetchMock,
      pollIntervalMs: 1,
    });
    const lease = {
      leaseId: 'lease_init_fail',
      tenantId: 't1',
      runId: 'r1',
      backend: 'android-instance' as const,
      leaseProvider: 'lusor',
      createdAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };

    await assert.rejects(
      () =>
        setup.runtime.leaseLifecycle.allocate!(lease, {
          rental: { beforeCreate: () => {}, rented: (id) => rented.push(id) },
        }),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.code, 'DEVICE_NOT_FOUND');
        assert.match(error.message, /phone_offline/);
        assert.equal(error.message.includes(sampleCred), false);
        return true;
      },
    );

    assert.deepEqual(rented, ['int_init_fail_1']);
    assert.deepEqual(stopCalls, ['int_init_fail_1']);
    const devices = await setup.runtime.deviceInventoryProvider({
      leaseProvider: 'lusor',
      leaseId: lease.leaseId,
      platform: 'android',
    });
    assert.equal(devices, null);
  });

  it('stops created interact session when AbortSignal cancels or times out during initial state poll', async () => {
    const sampleCred = ['example', 'cleanup', 'cred', 'two'].join('_');
    const stopCalls: { id: string; aborted: boolean }[] = [];
    const rented: string[] = [];
    const controller = new AbortController();

    const fetchMock: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/devices') {
        return new Response(
          JSON.stringify({
            data: [{ id: 'dev_2', name: 'Cloud Phone', platform: 'android', connected: true, paused: false }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact') {
        return new Response(JSON.stringify({ id: 'int_init_abort_2' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/interact/int_init_abort_2') {
        controller.abort();
        return new Response(
          JSON.stringify({ success: false, status: 'running', output: null, error: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact/int_init_abort_2/stop') {
        stopCalls.push({ id: 'int_init_abort_2', aborted: init?.signal?.aborted === true });
        return new Response(JSON.stringify({ success: true, id: 'int_init_abort_2' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    };

    const setup = createLusorRuntime({
      mode: 'direct',
      apiKey: sampleCred,
      apiUrl: 'https://api.lusor.ai',
      clientVersion: '0.22.15',
      fetchFn: fetchMock,
      pollIntervalMs: 50,
    });
    const lease = {
      leaseId: 'lease_init_abort',
      tenantId: 't1',
      runId: 'r1',
      backend: 'android-instance' as const,
      leaseProvider: 'lusor',
      createdAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };

    await assert.rejects(
      () =>
        setup.runtime.leaseLifecycle.allocate!(lease, {
          signal: controller.signal,
          rental: { beforeCreate: () => {}, rented: (id) => rented.push(id) },
        }),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.code, 'COMMAND_FAILED');
        assert.equal(error.details?.reason, 'request_canceled');
        return true;
      },
    );

    assert.deepEqual(rented, ['int_init_abort_2']);
    assert.deepEqual(stopCalls, [{ id: 'int_init_abort_2', aborted: false }]);

    const timeoutStopCalls: string[] = [];
    const timeoutRented: string[] = [];
    const timeoutFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/devices') {
        return new Response(
          JSON.stringify({
            data: [{ id: 'dev_3', name: 'Cloud Phone', platform: 'android', connected: true, paused: false }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact') {
        return new Response(JSON.stringify({ id: 'int_init_timeout_3' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/interact/int_init_timeout_3') {
        return new Response(
          JSON.stringify({ success: false, status: 'running', output: null, error: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact/int_init_timeout_3/stop') {
        timeoutStopCalls.push('int_init_timeout_3');
        return new Response(JSON.stringify({ success: true, id: 'int_init_timeout_3' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    };

    const timeoutSetup = createLusorRuntime({
      mode: 'direct',
      apiKey: sampleCred,
      apiUrl: 'https://api.lusor.ai',
      clientVersion: '0.22.15',
      fetchFn: timeoutFetch,
      pollIntervalMs: 1,
      pollTimeoutMs: 0,
    });
    const timeoutLease = {
      leaseId: 'lease_init_timeout',
      tenantId: 't1',
      runId: 'r1',
      backend: 'android-instance' as const,
      leaseProvider: 'lusor',
      createdAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };

    await assert.rejects(
      () =>
        timeoutSetup.runtime.leaseLifecycle.allocate!(timeoutLease, {
          rental: { beforeCreate: () => {}, rented: (id) => timeoutRented.push(id) },
        }),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.code, 'COMMAND_FAILED');
        assert.match(error.message, /Timed out/);
        return true;
      },
    );

    assert.deepEqual(timeoutRented, ['int_init_timeout_3']);
    assert.deepEqual(timeoutStopCalls, ['int_init_timeout_3']);
  });

  it('retains pending interact ID when cleanup stop fails with 503 or times out, returns unknown on failing release, and confirms once stopped or 404', async () => {
    const sampleCred = ['example', 'retain', 'cred', 'one'].join('_');
    const stopAttempts: string[] = [];
    let stopMode: '503' | '200' | '404' | 'hang' = '503';

    const fetchMock: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/devices') {
        return new Response(
          JSON.stringify({
            data: [{ id: 'dev_retain_1', name: 'Cloud Phone', platform: 'android', connected: true, paused: false }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact') {
        return new Response(JSON.stringify({ id: 'int_retain_503' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/interact/int_retain_503') {
        return new Response(
          JSON.stringify({
            success: false,
            status: 'failed',
            output: null,
            error: 'phone_offline: target device disconnected',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact/int_retain_503/stop') {
        stopAttempts.push(stopMode);
        if (stopMode === 'hang') {
          return await new Promise<Response>((_, reject) => {
            const keepAlive = setTimeout(() => {
              reject(new Error('expected cleanup abort signal to fire before fallback timer'));
            }, 5_000);
            init?.signal?.addEventListener(
              'abort',
              () => {
                clearTimeout(keepAlive);
                reject(init.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
              },
              { once: true },
            );
          });
        }
        if (stopMode === '503') {
          return new Response(
            JSON.stringify({
              error: 'cancel_unconfirmed',
              message: 'Could not confirm the run was stopped; it may still start.',
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (stopMode === '404') {
          return new Response(JSON.stringify({ error: 'not_found' }), {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({ success: true, id: 'int_retain_503', status: 'cancelled', sessionDurationMs: 0 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    };

    const setup = createLusorRuntime({
      mode: 'direct',
      apiKey: sampleCred,
      apiUrl: 'https://api.lusor.ai',
      clientVersion: '0.22.15',
      fetchFn: fetchMock,
      pollIntervalMs: 1,
      cleanupStopTimeoutMs: 25,
    });
    const lease = {
      leaseId: 'lease_retain_503',
      tenantId: 't1',
      runId: 'r1',
      backend: 'android-instance' as const,
      leaseProvider: 'lusor',
      createdAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };

    await assert.rejects(
      () => setup.runtime.leaseLifecycle.allocate!(lease),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.code, 'DEVICE_NOT_FOUND');
        assert.match(error.message, /phone_offline/);
        return true;
      },
    );
    assert.deepEqual(stopAttempts, ['503']);

    const firstRelease = await setup.runtime.leaseLifecycle.release!(lease);
    assert.equal(firstRelease?.release, 'unknown');
    assert.equal(firstRelease?.provider?.providerSessionId, 'int_retain_503');
    assert.ok(isAgentDeviceError(firstRelease?.error));
    assert.deepEqual(stopAttempts, ['503', '503']);

    stopMode = '200';
    const secondRelease = await setup.runtime.leaseLifecycle.release!(lease);
    assert.equal(secondRelease?.release, 'confirmed');
    assert.equal(secondRelease?.provider?.providerSessionId, 'int_retain_503');
    assert.deepEqual(stopAttempts, ['503', '503', '200']);

    const thirdRelease = await setup.runtime.leaseLifecycle.release!(lease);
    assert.equal(thirdRelease?.release, 'confirmed');
    assert.deepEqual(stopAttempts, ['503', '503', '200']);

    stopAttempts.length = 0;
    stopMode = 'hang';
    const timeoutLease = {
      ...lease,
      leaseId: 'lease_retain_timeout',
    };
    await assert.rejects(
      () => setup.runtime.leaseLifecycle.allocate!(timeoutLease),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.code, 'DEVICE_NOT_FOUND');
        assert.match(error.message, /phone_offline/);
        return true;
      },
    );
    assert.deepEqual(stopAttempts, ['hang']);

    stopMode = '404';
    const hashedRentalLease = {
      ...timeoutLease,
      leaseId: `rental-${createHash('sha256').update(timeoutLease.leaseId).digest('hex')}`,
    };
    const confirmedOn404 = await setup.runtime.leaseLifecycle.release!(hashedRentalLease);
    assert.equal(confirmedOn404?.release, 'confirmed');
    assert.equal(confirmedOn404?.provider?.providerSessionId, 'int_retain_503');
    assert.deepEqual(stopAttempts, ['hang', '404']);

    const afterCleared = await setup.runtime.leaseLifecycle.release!(timeoutLease);
    assert.equal(afterCleared?.release, 'confirmed');
    assert.deepEqual(stopAttempts, ['hang', '404']);
  });

  it('stops retained pending interact IDs via recoverExpiredLease and shutdown', async () => {
    const sampleCred = ['example', 'retain', 'cred', 'two'].join('_');
    const stopCalls: { id: string; status: number }[] = [];
    let nextInteractSeq = 0;
    let failStop = true;

    const fetchMock: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url === 'https://api.lusor.ai/v1/devices') {
        return new Response(
          JSON.stringify({
            data: [{ id: 'dev_retain_2', name: 'Cloud Phone', platform: 'android', connected: true, paused: false }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url === 'https://api.lusor.ai/v1/interact') {
        nextInteractSeq += 1;
        return new Response(JSON.stringify({ id: `int_pending_${nextInteractSeq}` }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.startsWith('https://api.lusor.ai/v1/interact/int_pending_')) {
        return new Response(
          JSON.stringify({
            success: false,
            status: 'failed',
            output: null,
            error: 'phone_offline: target device disconnected',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const stopMatch = /^https:\/\/api\.lusor\.ai\/v1\/interact\/(int_pending_\d+)\/stop$/.exec(url);
      if (method === 'POST' && stopMatch) {
        const id = stopMatch[1]!;
        if (failStop) {
          stopCalls.push({ id, status: 503 });
          return new Response(JSON.stringify({ error: 'cancel_unconfirmed', message: 'retry' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        stopCalls.push({ id, status: 200 });
        return new Response(JSON.stringify({ success: true, id, status: 'noop', sessionDurationMs: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 });
    };

    const setup = createLusorRuntime({
      mode: 'direct',
      apiKey: sampleCred,
      apiUrl: 'https://api.lusor.ai',
      clientVersion: '0.22.15',
      fetchFn: fetchMock,
      pollIntervalMs: 1,
    });
    const runtime = setup.runtime as typeof setup.runtime & {
      recoverExpiredLease: (lease: {
        leaseId: string;
        backend: string;
        leaseProvider: string;
      }) => Promise<void>;
    };

    const lease1 = {
      leaseId: 'lease_pending_recover',
      tenantId: 't1',
      runId: 'r1',
      backend: 'android-instance' as const,
      leaseProvider: 'lusor',
      createdAt: Date.now(),
      heartbeatAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const lease2 = {
      ...lease1,
      leaseId: 'lease_pending_shutdown',
    };

    await assert.rejects(() => runtime.leaseLifecycle.allocate!(lease1));
    await assert.rejects(() => runtime.leaseLifecycle.allocate!(lease2));
    assert.deepEqual(stopCalls, [
      { id: 'int_pending_1', status: 503 },
      { id: 'int_pending_2', status: 503 },
    ]);

    await assert.rejects(() => runtime.recoverExpiredLease(lease1));
    assert.deepEqual(stopCalls.at(-1), { id: 'int_pending_1', status: 503 });

    failStop = false;
    await runtime.recoverExpiredLease(lease1);
    assert.deepEqual(stopCalls.at(-1), { id: 'int_pending_1', status: 200 });

    const confirmed1 = await runtime.leaseLifecycle.release!(lease1);
    assert.equal(confirmed1?.release, 'confirmed');
    assert.equal(stopCalls.filter((c) => c.id === 'int_pending_1').length, 3);

    await runtime.shutdown();
    assert.deepEqual(
      stopCalls.filter((c) => c.id === 'int_pending_2'),
      [
        { id: 'int_pending_2', status: 503 },
        { id: 'int_pending_2', status: 200 },
      ],
    );

    const confirmed2 = await runtime.leaseLifecycle.release!(lease2);
    assert.equal(confirmed2?.release, 'confirmed');
    assert.equal(stopCalls.filter((c) => c.id === 'int_pending_2').length, 2);
  });

  it('isolates pending and unknown leases from another active lease referenced by deviceKey', async () => {
    const stops: string[] = [];
    let seq = 0;
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/v1/devices')) return Response.json({ data: [{ id: 'dev_1', name: 'Cloud', platform: 'android', connected: true, paused: false }] });
      if (url.endsWith('/v1/interact')) return Response.json({ id: `int_iso_${++seq}` }, { status: 202 });
      if (url.endsWith('/stop')) { stops.push(url.split('/').at(-2) ?? ''); return Response.json({ success: true }, { status: stops.length <= 2 ? 503 : 200 }); }
      return Response.json(url.endsWith('/int_iso_1') ? { success: true, status: 'completed', output: '{"type":"state","ok":true,"seq":1,"elements":[],"elementCount":0,"screenWidth":1080,"screenHeight":2400}', error: null } : { success: false, status: 'failed', output: null, error: 'phone_offline' });
    };
    const setup = createLusorRuntime({ mode: 'direct', apiKey: ['example', 'iso', 'cred'].join('_'), apiUrl: 'https://api.lusor.ai', clientVersion: '0.22.15', fetchFn, pollIntervalMs: 1 });
    const base = { tenantId: 't1', runId: 'r1', backend: 'android-instance' as const, leaseProvider: 'lusor', createdAt: 1, heartbeatAt: 1, expiresAt: 60_000 };
    await setup.runtime.leaseLifecycle.allocate!({ ...base, leaseId: 'lease_active_a' });
    const leaseB = { ...base, leaseId: 'lease_pending_b', deviceKey: 'lusor:android:lease_active_a' };
    await assert.rejects(() => setup.runtime.leaseLifecycle.allocate!(leaseB));
    const [unconfirmed, confirmed, unknown] = [await setup.runtime.leaseLifecycle.release!(leaseB), await setup.runtime.leaseLifecycle.release!(leaseB), await setup.runtime.leaseLifecycle.release!({ ...base, leaseId: 'lease_unknown_c', deviceKey: 'lusor:android:lease_active_a' })];
    assert.deepEqual([unconfirmed?.release, unconfirmed?.provider?.providerSessionId, confirmed?.release, confirmed?.provider?.providerSessionId, unknown?.provider, stops], ['unknown', 'int_iso_2', 'confirmed', 'int_iso_2', undefined, ['int_iso_2', 'int_iso_2', 'int_iso_2']]);
    assert.equal((await setup.runtime.deviceInventoryProvider({ leaseProvider: 'lusor', leaseId: 'lease_active_a', platform: 'android' }))?.length, 1);
  });
});

describe('hostedAttachment (ADR 0042 attachMode: direct)', () => {
  const futureIso = () => new Date(Date.now() + 600_000).toISOString();
  const pastIso = () => new Date(Date.now() - 60_000).toISOString();

  function makeAttachment(overrides: Partial<AttachmentInput> = {}): AttachmentInput {
    return {
      sessionId: 'booking_abc123',
      platform: 'android',
      expiresAt: futureIso(),
      token: ['example', 'scoped', 'bearer', 'one'].join('-'),
      data: {
        apiUrl: 'https://api.lusor.ai',
        deviceId: 'dev_booked_42',
      },
      ...overrides,
    };
  }

  it('inspect validates pinned origin, deviceId, token, future expiresAt without I/O and returns stable nonsecret assignment', () => {
    const [contribution] = lusor().contributes;
    const hosted = contribution.hostedAttachment!;

    const firstToken = ['example', 'tok', 'alpha'].join('-');
    const secondToken = ['example', 'tok', 'beta'].join('-');
    const first = hosted.inspect(makeAttachment({ token: firstToken, expiresAt: new Date(Date.now() + 300_000).toISOString() }));
    const renewed = hosted.inspect(
      makeAttachment({
        token: secondToken,
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        data: { apiUrl: 'https://api.lusor.ai/', deviceId: 'dev_booked_42' },
      }),
    );
    assert.equal(first.target, 'mobile');
    assert.equal(first.assignment, renewed.assignment);
    assert.equal(first.assignment.includes(firstToken), false);
    assert.equal(first.assignment.includes(secondToken), false);

    assert.throws(
      () => hosted.inspect(makeAttachment({ expiresAt: pastIso() })),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.details?.reason, 'cloud_attachment_token_rejected');
        return true;
      },
    );

    for (const badOrigin of [
      'http://api.lusor.ai',
      'https://evil.example.com',
      'https://api.lusor.ai.evil.com',
      'https://api.lusor.ai:8443',
    ]) {
      assert.throws(
        () => hosted.inspect(makeAttachment({ data: { apiUrl: badOrigin, deviceId: 'dev_booked_42' } })),
        (error: unknown) => {
          assert.ok(isAgentDeviceError(error));
          assert.equal(error.details?.reason, 'provider-attachment-origin-refused');
          return true;
        },
      );
    }

    assert.throws(
      () => hosted.inspect(makeAttachment({ data: { apiUrl: 'https://api.lusor.ai', deviceId: '' } })),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.details?.reason, 'provider-attachment-invalid');
        return true;
      },
    );

    assert.throws(
      () => hosted.inspect(makeAttachment({ platform: 'harmonyos' })),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.details?.reason, 'provider-attachment-invalid');
        return true;
      },
    );
  });

  it('rejects impossible calendar dates in expiresAt and validates leap days and timezone offsets strictly', async () => {
    const fixedNowMs = Date.UTC(2025, 0, 1, 0, 0, 0);
    const invalidDates = [
      '2027-02-30T00:00:00Z',
      '2027-04-31T00:00:00Z',
      '2026-02-29T00:00:00Z',
      '2100-02-29T00:00:00Z',
      '2027-02-30T00:00:00+02:00',
      '2027-01-01T24:00:00Z',
      '2027-01-01T12:60:00Z',
      '2027-01-01T12:00:60Z',
      '2027-01-01T12:00:00+24:00',
      '2027-01-01T12:00:00-00:60',
    ];

    for (const expiresAt of invalidDates) {
      assert.throws(
        () => readLusorAttachedRoute(makeAttachment({ expiresAt }), { nowMs: fixedNowMs }),
        (error: unknown) => {
          assert.ok(isAgentDeviceError(error));
          assert.equal(error.details?.reason, 'provider-attachment-invalid');
          return true;
        },
        `expected readLusorAttachedRoute to reject ${expiresAt}`,
      );
    }

    const [contribution] = lusor().contributes;
    const hosted = contribution.hostedAttachment!;
    for (const expiresAt of ['2027-02-30T00:00:00Z', '2027-04-31T00:00:00Z', '2026-02-29T00:00:00Z']) {
      assert.throws(
        () => hosted.inspect(makeAttachment({ expiresAt })),
        (error: unknown) => {
          assert.ok(isAgentDeviceError(error));
          assert.equal(error.details?.reason, 'provider-attachment-invalid');
          return true;
        },
        `expected inspect to reject ${expiresAt}`,
      );
      await assert.rejects(
        async () => await hosted.bind(createHost({}), makeAttachment({ expiresAt })),
        (error: unknown) => {
          assert.ok(isAgentDeviceError(error));
          assert.equal(error.details?.reason, 'provider-attachment-invalid');
          return true;
        },
        `expected bind to reject ${expiresAt}`,
      );
    }

    const leapRoute = readLusorAttachedRoute(
      makeAttachment({ expiresAt: '2028-02-29T00:00:00Z' }),
      { nowMs: fixedNowMs },
    );
    assert.equal(leapRoute.expiresAtMs, Date.UTC(2028, 1, 29, 0, 0, 0));

    const plusOffsetRoute = readLusorAttachedRoute(
      makeAttachment({ expiresAt: '2028-02-29T02:00:00+02:00' }),
      { nowMs: fixedNowMs },
    );
    assert.equal(plusOffsetRoute.expiresAtMs, Date.UTC(2028, 1, 29, 0, 0, 0));

    const minusOffsetRoute = readLusorAttachedRoute(
      makeAttachment({ expiresAt: '2028-02-29T22:30:15.25-05:30' }),
      { nowMs: fixedNowMs },
    );
    assert.equal(minusOffsetRoute.expiresAtMs, Date.UTC(2028, 2, 1, 4, 0, 15, 250));

    assert.throws(
      () =>
        readLusorAttachedRoute(makeAttachment({ expiresAt: '2028-02-29T01:00:00+02:00' }), {
          nowMs: Date.UTC(2028, 1, 29, 0, 0, 0),
        }),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.details?.reason, 'cloud_attachment_token_rejected');
        return true;
      },
    );
  });

  it('bind ignores ambient env, performs zero allocation/teardown, and fails closed on expiry', async () => {
    const attachedToken = ['example', 'attached', 'bearer', 'nine'].join('-');
    const attachment = makeAttachment({
      token: attachedToken,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      data: {
        apiUrl: 'https://api.lusor.ai',
        deviceId: 'dev_booked_42',
        interactId: 'int_prebooked_7',
      },
    });

    const route = readLusorAttachedRoute(attachment);
    let currentTime = Date.now();
    const seenCalls: { method: string; url: string; auth: string | null }[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      seenCalls.push({ method: init?.method ?? 'GET', url, auth: headers.get('authorization') });
      if (url === 'https://api.lusor.ai/v1/interact/int_prebooked_7' && (init?.method ?? 'GET') === 'POST') {
        return new Response(JSON.stringify({ id: 'int_prebooked_7' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'https://api.lusor.ai/v1/interact/int_prebooked_7' && (init?.method ?? 'GET') === 'GET') {
        return new Response(
          JSON.stringify({
            success: true,
            status: 'completed',
            output: JSON.stringify({ type: 'home', ok: true }),
            error: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ error: 'unexpected' }), { status: 500 });
    };

    const setup = createLusorRuntime({
      mode: 'attached',
      route,
      clientVersion: '0.22.15',
      fetchFn: mockFetch,
      pollIntervalMs: 1,
      nowMs: () => currentTime,
    });

    const lease = {
      leaseId: 'lease_attached_1',
      tenantId: 't1',
      runId: 'r1',
      backend: 'android-instance' as const,
      leaseProvider: 'lusor',
      createdAt: currentTime,
      heartbeatAt: currentTime,
      expiresAt: currentTime + 60_000,
    };

    const allocated = await setup.runtime.leaseLifecycle.allocate!(lease);
    assert.equal(allocated?.providerSessionId, 'int_prebooked_7');
    assert.equal(seenCalls.length, 0);

    const devices = await setup.runtime.deviceInventoryProvider({
      leaseProvider: 'lusor',
      leaseId: lease.leaseId,
    });
    assert.ok(devices && devices.length === 1);
    const interactor = setup.runtime.getInteractor(devices[0]!) as unknown as { home: () => Promise<void> };
    await interactor.home();

    assert.equal(seenCalls.length, 2);
    assert.equal(seenCalls[0]!.url, 'https://api.lusor.ai/v1/interact/int_prebooked_7');
    assert.equal(seenCalls[0]!.auth, `Bearer ${attachedToken}`);

    currentTime = route.expiresAtMs + 1;
    await assert.rejects(
      () => interactor.home(),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.details?.reason, 'cloud_attachment_token_rejected');
        return true;
      },
    );
    assert.equal(seenCalls.length, 2);

    const released = await setup.runtime.leaseLifecycle.release!(lease);
    assert.equal(released?.release, 'confirmed');
    await setup.runtime.shutdown();
    assert.equal(seenCalls.length, 2);

    const ambientPoison = ['ambient', 'unused', 'value'].join('-');
    const [contribution] = lusor({
      apiKey: ambientPoison,
      apiUrl: 'https://evil.example.com',
      deviceId: 'dev_poison',
    }).contributes;
    await assert.rejects(
      async () =>
        await contribution.hostedAttachment!.bind(
          createHost({
            LUSOR_API_KEY: ambientPoison,
            LUSOR_API_URL: 'https://evil.example.com',
          }),
          makeAttachment({ expiresAt: pastIso() }),
        ),
      (error: unknown) => {
        assert.ok(isAgentDeviceError(error));
        assert.equal(error.details?.reason, 'cloud_attachment_token_rejected');
        return true;
      },
    );

    const bound = await contribution.hostedAttachment!.bind(
      createHost({
        LUSOR_API_KEY: ambientPoison,
        LUSOR_API_URL: 'https://evil.example.com',
      }),
      attachment,
    );
    assert.equal(bound.runtime.provider, 'lusor');
    assert.equal(bound.platformModule.owner.provider, 'lusor');
  });
});

describe('built dist/agent-device.mjs integration with agent-device@0.22.15 loader', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lusor-agent-device-loader-'));
  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('loads built dist/agent-device.mjs and passes agent-device plugins add + plugins list + connect lusor', async () => {
    const distEntry = path.join(PACKAGE_ROOT, 'dist', 'agent-device.mjs');
    assert.ok(fs.existsSync(distEntry), 'dist/agent-device.mjs must be built before contract test');

    const loaded = (await import(pathToFileURL(distEntry).href)) as { default: typeof lusor };
    assert.equal(typeof loaded.default, 'function');
    const plugin = loaded.default();
    assert.equal(plugin.apiVersion, 3);
    assert.equal(plugin.contributes[0].provider, 'lusor');

    const packDir = path.join(tmpRoot, 'pack');
    const agentDeviceHome = path.join(tmpRoot, 'agent-device-home');
    fs.mkdirSync(packDir, { recursive: true });
    fs.mkdirSync(agentDeviceHome, { recursive: true });

    const { stdout: packOut } = await execFileAsync(
      'npm',
      ['pack', '--ignore-scripts', '--pack-destination', packDir, '--json'],
      { cwd: PACKAGE_ROOT },
    );
    const packInfo = JSON.parse(packOut) as { filename: string }[];
    const tgzPath = path.join(packDir, packInfo[0]!.filename);
    assert.ok(fs.existsSync(tgzPath));

    const cleanEnv = {
      ...process.env,
      AGENT_DEVICE_HOME: agentDeviceHome,
      LUSOR_API_KEY: undefined,
      LUSOR_API_URL: undefined,
      LUSOR_DEVICE_ID: undefined,
    };

    await execFileAsync(process.execPath, [AGENT_DEVICE_BIN, 'plugins', 'add', tgzPath], {
      cwd: tmpRoot,
      env: cleanEnv,
    });

    const { stdout: listOut } = await execFileAsync(
      process.execPath,
      [AGENT_DEVICE_BIN, 'plugins', 'list', '--json'],
      { cwd: tmpRoot, env: cleanEnv },
    );
    const listJson = JSON.parse(listOut) as {
      data?: { plugins?: { name: string; version?: string; provider?: string; compatible?: boolean }[] };
      plugins?: { name: string; version?: string; provider?: string; compatible?: boolean }[];
    };
    const plugins = listJson.data?.plugins ?? listJson.plugins ?? [];
    const lusorEntry = plugins.find((entry) => entry.name === '@lusor/agent-device');
    assert.ok(lusorEntry, `expected @lusor/agent-device in plugins list: ${listOut}`);
    assert.equal(lusorEntry.version, '0.1.0');
    assert.equal(lusorEntry.provider, 'lusor');
    assert.equal(lusorEntry.compatible, true);

    const server = await startMockLusorServer((req) => {
      if (req.method === 'GET' && req.url === '/v1/devices') {
        return {
          status: 200,
          body: {
            data: [
              {
                id: 'dev_cli_test_1',
                name: 'CLI Cloud Android',
                platform: 'android',
                connected: true,
                paused: false,
                androidVersion: '14',
                tier: 'cloud_managed',
                occupancy: { active: null, queue: [], assigned: [] },
              },
            ],
          },
        };
      }
      return { status: 404, body: { error: 'not_found' } };
    });

    try {
      const stateDir = path.join(tmpRoot, 'connect-state');
      const { stdout: connectOut } = await execFileAsync(
        process.execPath,
        [
          AGENT_DEVICE_BIN,
          'connect',
          'lusor',
          '--platform',
          'android',
          '--session',
          'lusor-test',
          '--state-dir',
          stateDir,
          '--json',
        ],
        {
          cwd: tmpRoot,
          env: {
            ...cleanEnv,
            LUSOR_API_KEY: ['example', 'cli', 'connect', 'cred'].join('-'),
            LUSOR_API_URL: server.baseUrl,
          },
        },
      );
      const connectJson = JSON.parse(connectOut) as {
        success: boolean;
        data: {
          connected: boolean;
          leaseProvider: string;
          leaseBackend: string;
          verification: { status: string; service: string };
          device: { status: string; reference: string };
        };
      };
      assert.equal(connectJson.success, true);
      assert.equal(connectJson.data.connected, true);
      assert.equal(connectJson.data.leaseProvider, 'lusor');
      assert.equal(connectJson.data.leaseBackend, 'android-instance');
      assert.equal(connectJson.data.verification.status, 'verified');
      assert.equal(connectJson.data.verification.service, 'Lusor');
      assert.equal(connectJson.data.device.status, 'verified');
      assert.equal(connectJson.data.device.reference, 'dev_cli_test_1');
      assert.equal(server.requests.length, 1);
      assert.equal(server.requests[0]!.method, 'GET');
      assert.equal(server.requests[0]!.url, '/v1/devices');
    } finally {
      await server.close();
    }
  });
});
