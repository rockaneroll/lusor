import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import {
  dispatchLocal,
  getScreenSize,
  imageSize,
  mapCloudPoint,
  orientedSize,
  toCloudDirectActions,
  unsupportedReason,
  validateAction,
} from "./device.mjs";
import {
  PHONES_URL,
  PRODUCTION_API,
  credentialIdentityKey,
  defaultRexphoneHome,
  formatLusorError,
  pressCloudDeviceKey,
  readPersistentEnvFile,
  readSecureEnvJsonFile,
  resolveApiOrigin,
  resolveEnvOrPersistentCredentials,
  runCloudTurn,
  swipeCloudDevice,
  tapCloudDevice,
  typeCloudDevice,
} from "./lusor.mjs";
import {
  discoverAll,
  discoverWda,
  formatPhoneLabel,
  isValidWdaUdid,
  matchPhone,
  normalizeWdaUrl,
  probeWda,
} from "./phones.mjs";
import { CloudFrameStream, FrameProducer, isPng, resolveFfmpegPath } from "./stream.mjs";
import { TerminalPhoneUI } from "./terminal-ui.mjs";

export const PLUGIN_VERSION = "0.2.0";
export const CREATOR_NAME = "ai.lusor";
export const FLAVOR_NAME = "ai.lusor.phone";
export const MAX_FRAME_PAYLOAD = 0x400000;
export const MAX_OUT_CHUNK = 256 * 1024;
export const MAX_TERMINAL_BACKLOG = 256 * 1024;
const MAX_ACTION_QUEUE = 4;

export const CREATOR_SPEC = {
  name: CREATOR_NAME,
  title: "Lusor Phone",
  description: "Live interactive Android and iPhone panes.",
  flavors: [
    {
      name: "phone",
      flavor: FLAVOR_NAME,
      title: "Phone",
      description: "Live interactive Android, iPhone, Emulator, Simulator, and Lusor Cloud phone screen.",
      ui: ["terminal"],
      options_schema: {
        type: "object",
        properties: {
          device: {
            type: "string",
            description: "Phone key (adb:<serial>, wda:<url>, cloud:<id>), serial, UDID, device ID, or unique name.",
          },
          wda_url: {
            type: "string",
            description: "iPhone runner WDA URL over USB iproxy, an isolated tunnel, or Simulator.",
          },
          title: {
            type: "string",
            description: "Optional display title for the block.",
          },
          local_only: {
            type: "boolean",
            description: "Match only local Android or iPhone devices and skip Lusor Cloud.",
          },
          reuse_key: {
            type: "string",
            description: "Optional slot key used by rexphone open --reuse.",
          },
          env_file: {
            type: "string",
            description: "Optional one-shot 0600 JSON file inside REXPHONE_HOME carrying caller LUSOR_API_KEY/LUSOR_API_URL.",
          },
        },
        additionalProperties: false,
      },
    },
  ],
  api: {
    methods: {
      status: {
        description: "Return phone connection state, target metadata, and frame geometry.",
        input_schema: { type: "object", additionalProperties: false },
        output_schema: { type: "object" },
      },
      screenshot: {
        description: "Save a PNG screenshot of the latest frame or return base64 PNG data.",
        input_schema: {
          type: "object",
          properties: {
            path: { type: "string", description: "Destination path for the PNG file." },
            base64: { type: "boolean", description: "Include base64-encoded PNG data in the reply." },
          },
          additionalProperties: false,
        },
        output_schema: { type: "object" },
      },
      tap: {
        description: "Tap normalized coordinates in [0, 1] on the phone screen.",
        input_schema: {
          type: "object",
          properties: {
            x: { type: "number", minimum: 0, maximum: 1 },
            y: { type: "number", minimum: 0, maximum: 1 },
            long_press: { type: "boolean" },
          },
          required: ["x", "y"],
          additionalProperties: false,
        },
        output_schema: { type: "object" },
      },
      swipe: {
        description: "Swipe between normalized coordinates in [0, 1].",
        input_schema: {
          type: "object",
          properties: {
            start_x: { type: "number", minimum: 0, maximum: 1 },
            start_y: { type: "number", minimum: 0, maximum: 1 },
            end_x: { type: "number", minimum: 0, maximum: 1 },
            end_y: { type: "number", minimum: 0, maximum: 1 },
            duration_ms: { type: "integer", minimum: 120, maximum: 2000 },
          },
          required: ["start_x", "start_y", "end_x", "end_y"],
          additionalProperties: false,
        },
        output_schema: { type: "object" },
      },
      type: {
        description: "Type text into the active input on the phone.",
        input_schema: {
          type: "object",
          properties: {
            text: { type: "string", minLength: 1, maxLength: 8192 },
          },
          required: ["text"],
          additionalProperties: false,
        },
        output_schema: { type: "object" },
      },
      key: {
        description: "Send a named key press to the phone.",
        input_schema: {
          type: "object",
          properties: {
            key: {
              type: "string",
              enum: [
                "Enter", "Backspace", "Tab", "Escape",
                "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
                "back", "home", "recent",
              ],
            },
          },
          required: ["key"],
          additionalProperties: false,
        },
        output_schema: { type: "object" },
      },
      back: {
        description: "Press the phone Back button.",
        input_schema: { type: "object", additionalProperties: false },
        output_schema: { type: "object" },
      },
      home: {
        description: "Press the phone Home button.",
        input_schema: { type: "object", additionalProperties: false },
        output_schema: { type: "object" },
      },
      recent: {
        description: "Open the phone app switcher.",
        input_schema: { type: "object", additionalProperties: false },
        output_schema: { type: "object" },
      },
      reload: {
        description: "Reconnect to the phone and refresh the screen.",
        input_schema: { type: "object", additionalProperties: false },
        output_schema: { type: "object" },
      },
      switch_device: {
        description: "Switch this block to another Android, iPhone, or Lusor Cloud phone.",
        input_schema: {
          type: "object",
          properties: {
            device: { type: "string" },
            wda_url: { type: "string" },
            title: { type: "string" },
            local_only: { type: "boolean" },
            env_file: { type: "string" },
          },
          additionalProperties: false,
        },
        output_schema: { type: "object" },
      },
    },
    events: {},
  },
};

export function buildCreatorSpec(rexphoneHome = null) {
  const spec = structuredClone(CREATOR_SPEC);
  const home = nonEmptyString(rexphoneHome);
  if (home) {
    spec.flavors[0].options_schema.properties.env_file["x-rexphone-home"] = path.resolve(home);
  }
  return spec;
}

export function encodeDataStreamHeader(tokenBase64Url) {
  if (typeof tokenBase64Url !== "string" || !tokenBase64Url) {
    throw new Error("missing terminal stream token");
  }
  const tokenBytes = Buffer.from(tokenBase64Url, "base64url");
  if (tokenBytes.length !== 16) {
    throw new Error(`invalid terminal stream token length: ${tokenBytes.length}`);
  }
  const header = Buffer.alloc(17);
  header[0] = 0x01;
  tokenBytes.copy(header, 1);
  return header;
}

export function encodeTerminalFrame(type, payload = Buffer.alloc(0)) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
  if (data.length > MAX_FRAME_PAYLOAD) {
    throw new Error(`terminal frame payload exceeds ${MAX_FRAME_PAYLOAD} bytes`);
  }
  const header = Buffer.alloc(5);
  header[0] = type & 0xff;
  header.writeUInt32BE(data.length, 1);
  return Buffer.concat([header, data]);
}

export function encodeTerminalDataFrames(data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), "utf8");
  if (buf.length === 0) return [];
  const frames = [];
  for (let offset = 0; offset < buf.length; offset += MAX_OUT_CHUNK) {
    const end = Math.min(buf.length, offset + MAX_OUT_CHUNK);
    frames.push(encodeTerminalFrame(1, buf.subarray(offset, end)));
  }
  return frames;
}

export function createTerminalFrameParser(onFrame, onError) {
  let pending = Buffer.alloc(0);
  return (chunk) => {
    if (!chunk || !chunk.length) return;
    pending = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
    while (pending.length >= 5) {
      const type = pending[0];
      const len = pending.readUInt32BE(1);
      if (len > MAX_FRAME_PAYLOAD) {
        pending = Buffer.alloc(0);
        onError?.(new Error(`terminal frame exceeds max payload (${len})`));
        return;
      }
      if (pending.length < 5 + len) return;
      const payload = Buffer.from(pending.subarray(5, 5 + len));
      pending = pending.subarray(5 + len);
      onFrame(type, payload);
    }
  };
}

export function parseResizePayload(payload) {
  if (!payload || payload.length < 16) return null;
  return {
    columns: payload.readUInt32BE(0),
    rows: payload.readUInt32BE(4),
    cellWidth: payload.readUInt32BE(8),
    cellHeight: payload.readUInt32BE(12),
  };
}

function normalizeOptions(raw = {}) {
  const opts = raw && typeof raw === "object" ? raw : {};
  const device = typeof opts.device === "string" ? opts.device.trim() : "";
  const wda_url = typeof opts.wda_url === "string"
    ? opts.wda_url.trim()
    : typeof opts.wdaUrl === "string"
      ? opts.wdaUrl.trim()
      : "";
  const title = typeof opts.title === "string" ? opts.title.trim() : "";
  const local_only = Boolean(opts.local_only ?? opts.localOnly);
  const reuse_key = typeof opts.reuse_key === "string"
    ? opts.reuse_key.trim()
    : typeof opts.reuseKey === "string"
      ? opts.reuseKey.trim()
      : "";
  return { device, wda_url, title, local_only, reuse_key };
}

function writeAtomicFile(destPath, content, mode = 0o600) {
  const dir = path.dirname(destPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(destPath)}.${process.pid}.${randomBytes(6).toString("hex")}`);
  fs.writeFileSync(tmp, content, { flag: "wx", mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, destPath);
}

function resolveSocketPath(endpoint) {
  if (typeof endpoint !== "string" || !endpoint.trim()) {
    throw new Error("missing data_endpoint");
  }
  const trimmed = endpoint.trim();
  return trimmed.startsWith("unix://") ? trimmed.slice(7) : trimmed;
}

function defaultConnectDataEndpoint(endpoint, token, isCanceled = null) {
  const sockPath = resolveSocketPath(endpoint);
  const header = encodeDataStreamHeader(token);
  return new Promise((resolve, reject) => {
    if (isCanceled?.()) {
      reject(Object.assign(new Error("terminal open canceled"), { code: "conflict" }));
      return;
    }
    const socket = net.createConnection(sockPath);
    const onErr = (err) => {
      socket.destroy();
      reject(err);
    };
    socket.once("error", onErr);
    socket.once("connect", () => {
      socket.off("error", onErr);
      if (isCanceled?.()) {
        socket.on("error", () => {});
        socket.destroy();
        reject(Object.assign(new Error("terminal open canceled"), { code: "conflict" }));
        return;
      }
      socket.setNoDelay?.(true);
      socket.write(header, (err) => {
        if (err) {
          socket.destroy();
          reject(err);
          return;
        }
        if (isCanceled?.()) {
          socket.on("error", () => {});
          socket.destroy();
          reject(Object.assign(new Error("terminal open canceled"), { code: "conflict" }));
          return;
        }
        resolve(socket);
      });
    });
  });
}

function targetKey(target) {
  return target && typeof target.key === "string" ? target.key : null;
}

function isPairedCloudTarget(target) {
  return Boolean(target && target.route === "cloud" && (target.tier === "paired" || target.link === "paired"));
}

function wdaUdidTarget(udid, normalizedUrl) {
  const digest = createHash("sha256").update(`${udid}\n${normalizedUrl}`).digest("hex");
  return `device:wda-udid-sha256:${digest}`;
}

function canonicalTargetFor(target, options = {}) {
  if (!target || typeof target.key !== "string" || !target.key || typeof target.route !== "string" || !target.route) {
    return null;
  }
  if (target.route === "adb") {
    return target.key.startsWith("adb:") && target.key.length > 4 ? `device:${target.key}` : null;
  }
  if (target.route === "cloud") {
    return target.key.startsWith("cloud:") && target.key.length > 6 ? `device:${target.key}` : null;
  }
  if (target.route === "wda") {
    const rawUrl = typeof target.url === "string" && target.url
      ? target.url
      : target.key.startsWith("wda:")
        ? target.key.slice(4)
        : "";
    const normalizedUrl = normalizeWdaUrl(rawUrl);
    if (!normalizedUrl || target.key !== `wda:${normalizedUrl}`) return null;
    const requestedDevice = typeof options.device === "string" ? options.device : "";
    const requestedWdaUrl = typeof options.wda_url === "string" ? options.wda_url : "";
    const isUdidPinned = requestedDevice.startsWith("wda-udid:");
    const isUrlOnly = !isUdidPinned && (
      Boolean(requestedWdaUrl)
      || requestedDevice.startsWith("wda:")
      || requestedDevice.startsWith("http://")
      || requestedDevice.startsWith("https://")
    );
    if (isUrlOnly) {
      return `device:wda:${normalizedUrl}`;
    }
    if (isUdidPinned) {
      const expectedUdid = requestedDevice.slice("wda-udid:".length);
      if (!isValidWdaUdid(expectedUdid) || target.udid !== expectedUdid) return null;
      return wdaUdidTarget(expectedUdid, normalizedUrl);
    }
    if (typeof target.udid === "string" && isValidWdaUdid(target.udid)) {
      return wdaUdidTarget(target.udid, normalizedUrl);
    }
    return `device:wda:${normalizedUrl}`;
  }
  return null;
}

function summarizeTarget(target) {
  if (!target) return null;
  return {
    key: target.key,
    route: target.route,
    platform: target.platform,
    link: target.link,
    name: target.name,
    detail: target.detail,
    label: formatPhoneLabel(target),
    ready: target.ready !== false,
    state: target.state ?? "",
    ...(typeof target.url === "string" && target.url ? { url: target.url } : {}),
    ...(typeof target.udid === "string" && target.udid ? { udid: target.udid } : {}),
  };
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function consumeEnvFileOption(raw, homeDir, readEnvJson) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw Object.assign(new Error("env_file must be a path string"), { code: "bad_request" });
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return readEnvJson(trimmed, homeDir, { unlink: true });
  } catch (error) {
    throw Object.assign(new Error(`invalid env_file: ${error?.message ?? error}`), { code: "bad_request" });
  }
}

class PhoneBlockSession {
  constructor({ blockId, sessionId, options, scratchDir, rexphoneHome, credentials, deps }) {
    this.blockId = blockId;
    this.sessionId = sessionId;
    this.options = normalizeOptions(options);
    this.scratchDir = scratchDir || os.tmpdir();
    this.rexphoneHome = rexphoneHome || defaultRexphoneHome();
    this.credentialBundle = credentials
      ? {
          apiKey: nonEmptyString(credentials.apiKey),
          apiUrl: credentials.apiUrl ? resolveApiOrigin(credentials.apiUrl) : PRODUCTION_API,
        }
      : null;
    this.deps = deps;

    this.target = null;
    this.status = "connecting";
    this.message = "Looking for phone...";
    this.latestFrame = null;
    this.frameDims = null;
    this.screenDims = null;
    this.screenDimsPromise = null;
    this.liveViewUrl = null;
    this.cloudFallbackMode = false;
    this.cloudTaskId = null;
    this.fallbackGeo = null;
    this.refreshPending = false;
    this.cloudWorkspaceId = null;
    this.cloudGeometry = null;
    this.cloudGeometrySeq = null;
    this.geometryFirstFrameSeq = null;
    this.paintedFrame = null;
    this.pendingCloudFrame = null;
    this.cloudCredIdentity = null;
    this.cloudFrameWaiters = [];
    this.producer = null;
    this.watched = true;
    this.closed = false;
    this.switching = false;
    this.connectEpoch = 0;
    this.targetEpoch = 0;
    this.terminalOpenEpoch = 0;
    this.pickerEpoch = 0;

    this.workQueue = [];
    this.draining = false;

    this.streamId = null;
    this.pendingStreamId = null;
    this.dataSocket = null;
    this.terminalBackpressured = false;
    this.pendingTerminalRedraw = false;
    this.detachingTerminal = false;
    this.onSocketDrain = null;
    this.ui = new TerminalPhoneUI({
      write: (text) => this.writeTerminalText(text),
      onImageRendered: (frameMeta) => this.onTerminalImageRendered(frameMeta),
      onAction: (action) => {
        this.enqueueAction(action).catch((err) => {
          this.ui.showToast(`Error: ${err?.message ?? err}`);
        });
      },
      onToolbar: (id) => {
        this.handleToolbar(id).catch((err) => {
          this.ui.showToast(`Error: ${err?.message ?? err}`);
        });
      },
      onPickerSelect: (phone) => {
        this.selectPickedPhone(phone).catch((err) => {
          this.ui.showToast(`Error: ${err?.message ?? err}`);
        });
      },
      onPickerRefresh: () => {
        this.refreshPicker().catch((err) => {
          this.ui.showToast(`Error: ${err?.message ?? err}`);
        });
      },
    });
  }

  effectiveCredentials() {
    if (this.credentialBundle !== null) {
      return {
        apiKey: this.credentialBundle.apiKey,
        apiUrl: this.credentialBundle.apiUrl,
      };
    }
    return resolveEnvOrPersistentCredentials({
      homeDir: this.rexphoneHome,
      readPersistent: this.deps.readPersistentEnvFile,
    });
  }

  label() {
    if (this.options.title) return this.options.title;
    if (this.target?.name) return this.target.name;
    if (this.options.device) return this.options.device;
    if (this.options.wda_url) return "iPhone";
    return "Phone";
  }

  displayTitle() {
    if (this.options.title) return this.options.title;
    if (this.target) return `${this.target.name} (${formatPhoneLabel(this.target)})`;
    return this.label();
  }

  snapshotState() {
    const state = {
      device: this.options.device || this.target?.key || "",
      wda_url: this.options.wda_url || "",
      title: this.options.title || "",
      local_only: Boolean(this.options.local_only),
    };
    if (this.options.reuse_key) state.reuse_key = this.options.reuse_key;
    return state;
  }

  armTerminalDrain(sock) {
    if (this.onSocketDrain || !sock || sock.destroyed) return;
    const onDrain = () => {
      if (this.onSocketDrain === onDrain) {
        this.onSocketDrain = null;
      }
      if (this.dataSocket !== sock || this.closed || sock.destroyed || !sock.writable) return;
      if ((sock.writableLength ?? 0) >= MAX_TERMINAL_BACKLOG) {
        this.armTerminalDrain(sock);
        return;
      }
      this.terminalBackpressured = false;
      if (this.pendingTerminalRedraw) {
        this.pendingTerminalRedraw = false;
        this.ui.redraw(true);
      } else {
        this.ui.commitBufferedRender();
      }
    };
    this.onSocketDrain = onDrain;
    sock.once("drain", onDrain);
  }

  writeTerminalText(text) {
    const sock = this.dataSocket;
    if (!sock || sock.destroyed || !sock.writable) return false;
    if (!this.detachingTerminal && (this.terminalBackpressured || (sock.writableLength ?? 0) >= MAX_TERMINAL_BACKLOG)) {
      this.terminalBackpressured = true;
      this.pendingTerminalRedraw = true;
      this.armTerminalDrain(sock);
      return false;
    }
    const frames = encodeTerminalDataFrames(text);
    if (frames.length === 0) return false;
    let backpressured = false;
    for (const frame of frames) {
      if (this.dataSocket !== sock || sock.destroyed || !sock.writable) {
        return false;
      }
      if (sock.write(frame) === false) backpressured = true;
    }
    if (!this.detachingTerminal && (backpressured || (sock.writableLength ?? 0) >= MAX_TERMINAL_BACKLOG)) {
      this.terminalBackpressured = true;
      this.armTerminalDrain(sock);
      return "buffered";
    }
    return true;
  }

  setStatus(nextStatus, message) {
    this.status = nextStatus;
    this.message = message ?? "";
    this.ui.setMeta({
      title: this.displayTitle(),
      status: this.status,
      message: this.message,
    });
  }

  clearCloudState() {
    this.cloudFallbackMode = false;
    this.cloudTaskId = null;
    this.fallbackGeo = null;
    this.refreshPending = false;
    this.cloudWorkspaceId = null;
    this.cloudGeometry = null;
    this.cloudGeometrySeq = null;
    this.geometryFirstFrameSeq = null;
    this.paintedFrame = null;
    this.pendingCloudFrame = null;
    this.cloudCredIdentity = null;
    this.ui.clearFrameMeta();
    this.resolveCloudFrameWaiters(null);
  }

  hasLiveDecoder() {
    if (typeof this.deps.resolveFfmpegPath === "function") {
      return Boolean(this.deps.resolveFfmpegPath());
    }
    if (this.deps.CloudFrameStream !== CloudFrameStream) {
      return true;
    }
    return Boolean(resolveFfmpegPath());
  }

  commitCloudPaintedFrame(candidate) {
    if (!candidate || candidate.geometrySeq !== this.cloudGeometrySeq) return false;
    if (this.geometryFirstFrameSeq === null) {
      this.geometryFirstFrameSeq = candidate.frameSeq;
    }
    this.paintedFrame = candidate;
    this.frameDims = candidate.dims;
    this.screenDims = {
      width: candidate.geometry.displayWidth,
      height: candidate.geometry.displayHeight,
    };
    return true;
  }

  onTerminalImageRendered(frameMeta) {
    if (this.closed || this.target?.route !== "cloud") return;
    const pending = this.pendingCloudFrame;
    if (
      pending
      && frameMeta
      && frameMeta.frameSeq === pending.frameSeq
      && frameMeta.geometrySeq === pending.geometrySeq
    ) {
      this.commitCloudPaintedFrame(pending);
    } else if (!frameMeta) {
      this.paintedFrame = null;
    }
  }

  resolveCloudFrameWaiters(frame) {
    if (this.cloudFrameWaiters.length === 0) return;
    const waiters = this.cloudFrameWaiters.splice(0, this.cloudFrameWaiters.length);
    for (const resolve of waiters) resolve(frame);
  }

  waitForCloudFrame(timeoutMs = 6_000) {
    if (this.latestFrame && isPng(this.latestFrame)) {
      return Promise.resolve(this.latestFrame);
    }
    return new Promise((resolve) => {
      let settled = false;
      const done = (frame) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const idx = this.cloudFrameWaiters.indexOf(done);
        if (idx !== -1) this.cloudFrameWaiters.splice(idx, 1);
        resolve(frame);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      timer.unref?.();
      this.cloudFrameWaiters.push(done);
    });
  }

  onFrame(frameBytes) {
    if (this.closed || !isPng(frameBytes)) return;
    const dims = imageSize(frameBytes);
    this.latestFrame = frameBytes;
    if (dims) this.frameDims = dims;
    if (this.cloudFallbackMode) {
      const geo = orientedSize(this.screenDims ?? this.frameDims, this.frameDims);
      const key = `${dims?.width ?? 0}x${dims?.height ?? 0}|${geo?.width ?? 0}x${geo?.height ?? 0}`;
      if (key !== this.fallbackGeo?.key) this.fallbackGeo = { seq: (this.fallbackGeo?.seq ?? 0) + 1, key };
    }
    this.status = "live";
    this.message = "";
    this.ui.pushFrame(frameBytes, this.cloudFallbackMode && this.fallbackGeo ? { geometrySeq: this.fallbackGeo.seq } : null);
  }

  onCloudFrame(frame) {
    const frameBytes = frame?.bytes;
    if (this.closed || !isPng(frameBytes)) return;
    const dims = frame.dims ?? imageSize(frameBytes);
    if (!dims) return;
    const candidate = (
      frame.geometry
      && typeof frame.geometrySeq === "number"
      && frame.geometrySeq === this.cloudGeometrySeq
      && typeof frame.frameSeq === "number"
    )
      ? {
          frameSeq: frame.frameSeq,
          geometry: frame.geometry,
          geometrySeq: frame.geometrySeq,
          dims,
        }
      : null;
    const frameMeta = candidate
      ? { frameSeq: candidate.frameSeq, geometrySeq: candidate.geometrySeq }
      : null;
    this.latestFrame = frameBytes;
    this.pendingCloudFrame = candidate;
    this.status = "live";
    this.message = "";
    this.ui.pushFrame(frameBytes, frameMeta);
    this.resolveCloudFrameWaiters(frameBytes);
  }

  async resolveTarget() {
    const { device, wda_url, local_only } = this.options;
    if (device.startsWith("wda-udid:")) {
      const expectedUdid = device.slice("wda-udid:".length);
      if (!isValidWdaUdid(expectedUdid)) {
        throw new Error(`invalid iPhone UDID key: ${device}`);
      }
      if (wda_url) {
        const normalized = normalizeWdaUrl(wda_url);
        if (!normalized) throw new Error(`invalid wda_url: ${wda_url}`);
        const probed = await this.deps.probeWda(normalized);
        if (!probed) throw new Error(`no iPhone runner responded at ${normalized}/status`);
        if (probed.udid !== expectedUdid) {
          throw new Error(`iPhone runner UDID mismatch: expected "${expectedUdid}", reported ${probed.udid ?? "none"}`);
        }
        return probed;
      }
      const wda = this.deps.discoverWda
        ? await this.deps.discoverWda()
        : this.deps.discoverAll !== discoverAll
          ? await this.deps.discoverAll({ includeCloud: false })
          : await discoverWda();
      const wdaPhones = (wda?.phones ?? []).filter((p) => p.route === "wda");
      const matched = wdaPhones.find((p) => p.udid === expectedUdid);
      if (matched) return matched;
      if (wdaPhones.length > 0) {
        const reported = wdaPhones.map((p) => p.udid ?? "none").join(", ");
        throw new Error(`iPhone runner UDID mismatch: expected "${expectedUdid}", reported ${reported}`);
      }
      throw new Error(`no iPhone runner matched UDID "${expectedUdid}"`);
    }
    if (wda_url) {
      const normalized = normalizeWdaUrl(wda_url);
      if (!normalized) throw new Error(`invalid wda_url: ${wda_url}`);
      const probed = await this.deps.probeWda(normalized);
      if (!probed) throw new Error(`no iPhone runner responded at ${normalized}/status`);
      return probed;
    }
    if (device.startsWith("wda:")) {
      const normalized = normalizeWdaUrl(device.slice(4));
      if (!normalized) throw new Error(`invalid WDA device key: ${device}`);
      const probed = await this.deps.probeWda(normalized);
      if (!probed) throw new Error(`no iPhone runner responded at ${normalized}/status`);
      return probed;
    }
    if (local_only && device.startsWith("cloud:")) {
      throw new Error(`cannot open cloud device "${device}" with local_only`);
    }
    const creds = this.effectiveCredentials();
    const found = await this.deps.discoverAll({
      includeCloud: !local_only,
      apiKey: creds.apiKey,
      apiUrl: creds.apiUrl,
    });
    const candidates = local_only ? found.phones.filter((p) => p.route !== "cloud") : found.phones;
    const matched = matchPhone(candidates, device);
    if (!matched) {
      const detail = device
        ? local_only
          ? `No local phone matched "${device}".`
          : `No phone matched "${device}".`
        : local_only
          ? "No local Android or iPhone phones found."
          : "No Android, iPhone, or Lusor Cloud phones found.";
      throw new Error(detail);
    }
    return matched;
  }

  async stopProducer() {
    const active = this.producer;
    this.producer = null;
    if (this.target?.route === "cloud" || active instanceof CloudFrameStream) {
      this.clearCloudState();
    }
    if (active) {
      await active.stop().catch(() => {});
    }
  }

  startProducerIfReady() {
    if (this.closed || !this.watched || !this.target) return;
    if (this.target.ready === false) return;
    if (this.target.route === "adb" || this.target.route === "wda") {
      if (this.producer) return;
      this.ensureScreenDims().catch(() => {});
      const ProducerCtor = this.deps.FrameProducer;
      const producer = new ProducerCtor(this.target, {
        preferPng: true,
        onFrame: (frame) => {
          if (this.producer === producer) this.onFrame(frame);
        },
        onStatus: (nextStatus, message) => {
          if (this.producer === producer) this.setStatus(nextStatus, message);
        },
      });
      this.producer = producer;
      producer.start();
    } else if (this.target.route === "cloud") {
      const creds = this.effectiveCredentials();
      if (!creds.apiKey) {
        this.setStatus("error", "Set LUSOR_API_KEY in your shell to reach Lusor Cloud");
        return;
      }
      if (this.cloudFallbackMode || (isPairedCloudTarget(this.target) && !this.hasLiveDecoder())) {
        this.cloudFallbackMode = true;
        if (!this.latestFrame && !this.refreshPending) {
          this.enqueueCloudRefresh().catch(() => {});
        }
        return;
      }
      if (this.producer) return;
      this.cloudCredIdentity = credentialIdentityKey(creds);
      const CloudStreamCtor = this.deps.CloudFrameStream;
      const stream = new CloudStreamCtor(this.target, {
        credentials: creds,
        preferPng: true,
        onDecoderUnavailable: isPairedCloudTarget(this.target)
          ? () => {
              if (this.producer !== stream || this.closed) return;
              this.producer = null;
              this.cloudFallbackMode = true;
              if (!this.latestFrame && !this.refreshPending) {
                this.enqueueCloudRefresh().catch(() => {});
              }
            }
          : undefined,
        onMeta: (meta) => {
          if (this.producer !== stream || this.closed) return;
          this.cloudWorkspaceId = typeof meta?.workspaceId === "string" && meta.workspaceId ? meta.workspaceId : null;
        },
        onGeometry: ({ geometry, geometrySeq }) => {
          if (this.producer !== stream || this.closed) return;
          this.cloudGeometry = geometry ?? null;
          this.cloudGeometrySeq = typeof geometrySeq === "number" ? geometrySeq : null;
          this.geometryFirstFrameSeq = null;
          this.pendingCloudFrame = null;
          if (!geometry) {
            this.latestFrame = null;
            this.frameDims = null;
            this.screenDims = null;
            this.paintedFrame = null;
            this.ui.clearFrameMeta();
          }
        },
        onFrame: (frame) => {
          if (this.producer === stream) this.onCloudFrame(frame);
        },
        onStatus: (nextStatus, message) => {
          if (this.producer !== stream || this.closed) return;
          if (nextStatus !== "live") {
            this.latestFrame = null;
            this.frameDims = null;
            this.screenDims = null;
            this.cloudGeometry = null;
            this.cloudGeometrySeq = null;
            this.geometryFirstFrameSeq = null;
            this.paintedFrame = null;
            this.pendingCloudFrame = null;
            this.ui.clearFrameMeta();
            if (nextStatus === "error") {
              this.resolveCloudFrameWaiters(null);
            }
          }
          this.setStatus(nextStatus, message);
        },
      });
      this.producer = stream;
      stream.start();
    }
  }

  async connect() {
    const epoch = ++this.connectEpoch;
    this.switching = true;
    this.target = null;
    this.latestFrame = null;
    this.frameDims = null;
    this.screenDims = null;
    this.screenDimsPromise = null;
    this.liveViewUrl = null;
    this.clearCloudState();
    this.invalidateTargetQueue("phone target changed before action ran");
    this.setStatus("connecting", "Connecting to phone...");

    try {
      await this.stopProducer();
      if (this.closed || epoch !== this.connectEpoch) return;
      const target = await this.resolveTarget();
      if (this.closed || epoch !== this.connectEpoch) return;
      this.target = target;
      this.switching = false;
      if (target.route === "cloud") this.liveViewUrl = PHONES_URL;
      if (target.ready === false) {
        this.setStatus("waiting", `${target.name}: ${target.state || "not ready"}`);
        return;
      }
      this.setStatus("connecting", `Connecting to ${target.name}...`);
      this.startProducerIfReady();
    } catch (error) {
      if (this.closed || epoch !== this.connectEpoch) return;
      this.switching = false;
      this.setStatus("waiting", String(error?.message ?? error));
    }
  }

  beginTerminalOpen(streamId = null) {
    this.pendingStreamId = streamId;
    return ++this.terminalOpenEpoch;
  }

  isTerminalOpenCurrent(openEpoch) {
    return !this.closed && openEpoch === this.terminalOpenEpoch;
  }

  async attachTerminal({ streamId, socket, size, openEpoch = this.terminalOpenEpoch }) {
    if (!this.isTerminalOpenCurrent(openEpoch)) {
      try {
        socket?.on?.("error", () => {});
        socket?.destroy?.();
      } catch {}
      return false;
    }
    if (this.dataSocket) this.detachTerminal();
    this.streamId = streamId;
    this.pendingStreamId = null;
    this.dataSocket = socket;
    this.terminalBackpressured = false;
    this.pendingTerminalRedraw = false;
    this.onSocketDrain = null;
    this.watched = true;

    const parser = createTerminalFrameParser(
      (type, payload) => {
        if (this.dataSocket !== socket || this.closed) return;
        if (type === 1) {
          this.ui.feedInput(payload);
        } else if (type === 2) {
          const nextSize = parseResizePayload(payload);
          if (nextSize) this.ui.resize(nextSize);
        } else if (type === 3) {
          const nextWatched = payload.length > 0 && payload[0] !== 0;
          this.setWatched(nextWatched);
        }
      },
      () => {
        if (this.dataSocket === socket) this.detachTerminal();
      },
    );

    socket.on("data", parser);
    socket.on("error", () => {
      if (this.dataSocket === socket) this.detachTerminal();
    });
    socket.on("close", () => {
      if (this.dataSocket === socket) this.detachTerminal();
    });

    this.ui.setMeta({
      title: this.displayTitle(),
      status: this.status,
      message: this.message,
    });
    this.ui.open(size);
    if (this.latestFrame && this.ui.latestFrame !== this.latestFrame) {
      const pending = this.pendingCloudFrame ?? this.paintedFrame;
      const frameMeta = pending
        ? { frameSeq: pending.frameSeq, geometrySeq: pending.geometrySeq }
        : this.cloudFallbackMode && this.fallbackGeo ? { geometrySeq: this.fallbackGeo.seq } : null;
      this.ui.pushFrame(this.latestFrame, frameMeta);
    }
    this.startProducerIfReady();
    return true;
  }

  detachTerminal() {
    const sock = this.dataSocket;
    this.streamId = null;
    if (sock && this.onSocketDrain) {
      sock.off?.("drain", this.onSocketDrain);
      this.onSocketDrain = null;
    }
    this.terminalBackpressured = false;
    this.pendingTerminalRedraw = false;
    if (sock && !sock.destroyed) {
      this.detachingTerminal = true;
      try {
        this.ui.close();
      } catch {}
      this.detachingTerminal = false;
      this.dataSocket = null;
      sock.end();
      sock.destroy();
    } else {
      this.dataSocket = null;
      this.ui.clearTimers();
      this.ui.opened = false;
    }
    this.stopProducer().catch(() => {});
  }

  setWatched(watched) {
    const next = Boolean(watched);
    if (this.watched === next) return;
    this.watched = next;
    this.ui.setWatched(next);
    if (!next) {
      this.stopProducer().catch(() => {});
    } else {
      this.startProducerIfReady();
    }
  }

  staleTargetError(reason) {
    const message = reason || (this.closed ? "block closed" : "phone target changed before action ran");
    return Object.assign(new Error(message), { code: "conflict" });
  }

  assertTargetEpoch(epoch, expectedTarget = undefined, expectedKey = undefined) {
    if (this.closed) {
      throw this.staleTargetError("block closed");
    }
    if (this.switching) {
      throw this.staleTargetError("phone target changed before action ran");
    }
    if (epoch !== this.targetEpoch) {
      throw this.staleTargetError("phone target changed before action ran");
    }
    if (!this.target) {
      throw Object.assign(new Error("No phone connected."), { code: "conflict" });
    }
    if (expectedTarget !== undefined && this.target !== expectedTarget) {
      throw this.staleTargetError("phone target changed before action ran");
    }
    if (expectedKey !== undefined && targetKey(this.target) !== expectedKey) {
      throw this.staleTargetError("phone target changed before action ran");
    }
  }

  invalidateTargetQueue(reason) {
    this.targetEpoch++;
    const stale = this.workQueue.splice(0, this.workQueue.length);
    const err = this.staleTargetError(reason);
    for (const item of stale) {
      item.reject(err);
    }
  }

  ensureScreenDims() {
    if (!this.target) return Promise.resolve(null);
    if (this.screenDims) return Promise.resolve(this.screenDims);
    if (!this.screenDimsPromise) {
      const target = this.target;
      const epoch = this.targetEpoch;
      const connectEpoch = this.connectEpoch;
      const promise = this.deps.getScreenSize(target)
        .then((dims) => {
          if (this.target === target && this.targetEpoch === epoch && this.connectEpoch === connectEpoch && !this.closed) {
            this.screenDims = dims;
          }
          return dims;
        })
        .finally(() => {
          if (this.screenDimsPromise === promise) {
            this.screenDimsPromise = null;
          }
        });
      this.screenDimsPromise = promise;
    }
    return this.screenDimsPromise;
  }

  async executeCloudAction(
    action,
    epoch = this.targetEpoch,
    expectedTarget = this.target,
    expectedKey = targetKey(expectedTarget),
  ) {
    this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
    if (!expectedTarget || expectedTarget.route !== "cloud") {
      throw new Error("Target is not a Lusor Cloud phone.");
    }
    const creds = this.effectiveCredentials();
    if (!creds.apiKey) {
      throw Object.assign(new Error("Set LUSOR_API_KEY in your shell to reach Lusor Cloud"), { code: "conflict" });
    }
    if (!this.cloudCredIdentity || credentialIdentityKey(creds) !== this.cloudCredIdentity) {
      throw Object.assign(new Error("Lusor Cloud credentials changed. Reload the phone pane."), { code: "conflict" });
    }
    const workspaceId = this.cloudWorkspaceId;
    if (!workspaceId) {
      throw Object.assign(new Error("Cloud phone stream is not connected yet."), { code: "conflict" });
    }
    const currentGeo = this.cloudGeometry;
    const currentGeoSeq = this.cloudGeometrySeq;
    const painted = this.paintedFrame;
    if (
      !currentGeo
      || currentGeoSeq === null
      || !painted
      || !painted.geometry
      || painted.geometrySeq !== currentGeoSeq
    ) {
      throw Object.assign(
        new Error("Phone screen geometry is not ready yet. Wait for the next live frame."),
        { code: "conflict" },
      );
    }
    if (action.geometrySeq !== undefined && action.geometrySeq !== currentGeoSeq) {
      throw Object.assign(new Error("Screen geometry changed before action ran."), { code: "conflict" });
    }
    if (
      action.frameSeq !== undefined
      && (this.geometryFirstFrameSeq === null
        || action.frameSeq < this.geometryFirstFrameSeq
        || action.frameSeq > painted.frameSeq)
    ) {
      throw Object.assign(new Error("Painted frame is stale; wait for the next live frame."), { code: "conflict" });
    }

    try {
      const common = {
        workspaceId,
        deviceId: expectedTarget.id,
        apiKey: creds.apiKey,
        apiUrl: creds.apiUrl,
      };
      if (action.type === "tap") {
        const pt = mapCloudPoint(action.x, action.y, painted.geometry, painted.dims);
        if (!pt) throw Object.assign(new Error("Phone screen geometry is not ready yet."), { code: "conflict" });
        await this.deps.tapCloudDevice({ ...common, x: pt.x, y: pt.y, longPress: action.longPress });
      } else if (action.type === "swipe") {
        const start = mapCloudPoint(action.startX, action.startY, painted.geometry, painted.dims);
        const end = mapCloudPoint(action.endX, action.endY, painted.geometry, painted.dims);
        if (!start || !end) throw Object.assign(new Error("Phone screen geometry is not ready yet."), { code: "conflict" });
        await this.deps.swipeCloudDevice({
          ...common,
          startX: start.x,
          startY: start.y,
          endX: end.x,
          endY: end.y,
          durationMs: action.durationMs,
        });
      } else if (action.type === "type") {
        await this.deps.typeCloudDevice({ ...common, text: action.text });
      } else if (action.type === "key") {
        await this.deps.pressCloudDeviceKey({ ...common, key: action.key });
      }
      this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
      return { ok: true, live_view_url: this.liveViewUrl };
    } catch (error) {
      if (this.closed || this.switching || epoch !== this.targetEpoch || this.target !== expectedTarget || targetKey(this.target) !== expectedKey) {
        throw this.staleTargetError();
      }
      const msg = formatLusorError(error, [creds.apiKey]);
      throw Object.assign(new Error(msg), error?.code ? { code: error.code } : {});
    }
  }

  enqueueWork(run, epoch = this.targetEpoch) {
    return new Promise((resolve, reject) => {
      if (this.closed) {
        reject(this.staleTargetError("block closed"));
        return;
      }
      if (this.switching || epoch !== this.targetEpoch) {
        reject(this.staleTargetError("phone target changed before action ran"));
        return;
      }
      if (this.workQueue.length >= MAX_ACTION_QUEUE) {
        reject(Object.assign(new Error("Phone is still catching up."), { code: "conflict" }));
        return;
      }
      this.workQueue.push({ epoch, run, resolve, reject });
      if (this.draining) return;
      this.draining = true;
      (async () => {
        try {
          while (this.workQueue.length) {
            const item = this.workQueue.shift();
            if (this.closed) {
              item.reject(this.staleTargetError("block closed"));
              continue;
            }
            if (this.switching || item.epoch !== this.targetEpoch) {
              item.reject(this.staleTargetError("phone target changed before action ran"));
              continue;
            }
            try {
              item.resolve(await item.run(item.epoch));
            } catch (error) {
              item.reject(error);
            }
          }
        } finally {
          this.draining = false;
        }
      })();
    });
  }

  async executeCloudTurn(
    directActions,
    epoch = this.targetEpoch,
    expectedTarget = this.target,
    expectedKey = targetKey(expectedTarget),
  ) {
    this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
    if (!expectedTarget || expectedTarget.route !== "cloud") {
      throw new Error("Target is not a Lusor Cloud phone.");
    }
    const creds = this.effectiveCredentials();
    if (!creds.apiKey) {
      const msg = "Set LUSOR_API_KEY in your shell to reach Lusor Cloud";
      if (!this.latestFrame) this.setStatus("error", msg);
      throw Object.assign(new Error(msg), { code: "conflict" });
    }
    try {
      const reply = await this.deps.runCloudTurn({
        deviceId: expectedTarget.id,
        taskId: this.cloudTaskId,
        actions: directActions,
        apiKey: creds.apiKey,
        apiUrl: creds.apiUrl,
      });
      this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
      if (reply.taskId) this.cloudTaskId = reply.taskId;
      if (reply.liveViewUrl) this.liveViewUrl = reply.liveViewUrl;
      if (reply.screen) this.screenDims = reply.screen;
      if (!reply.ok) {
        if (!this.latestFrame) this.setStatus("error", reply.error);
        throw new Error(reply.error);
      }
      if (reply.png) {
        this.onFrame(reply.png);
      }
      return { ok: true, live_view_url: this.liveViewUrl };
    } catch (error) {
      if (this.closed || this.switching || epoch !== this.targetEpoch || this.target !== expectedTarget || targetKey(this.target) !== expectedKey) {
        throw this.staleTargetError();
      }
      const msg = formatLusorError(error, [creds.apiKey]);
      if (!this.latestFrame) this.setStatus("error", msg);
      throw Object.assign(new Error(msg), error?.code ? { code: error.code } : {});
    }
  }

  enqueueCloudRefresh() {
    if (this.refreshPending) {
      return Promise.reject(Object.assign(new Error("Refresh already in progress."), { code: "conflict" }));
    }
    const epoch = this.targetEpoch;
    const expectedTarget = this.target;
    const expectedKey = targetKey(expectedTarget);
    this.refreshPending = true;
    return this.enqueueWork(
      (entryEpoch) => this.executeCloudTurn([{ type: "state" }, { type: "screenshot" }], entryEpoch, expectedTarget, expectedKey),
      epoch,
    ).finally(() => {
      this.refreshPending = false;
    });
  }

  async runActionNow(rawAction, entry = {}) {
    const epoch = entry.epoch ?? this.targetEpoch;
    const expectedTarget = entry.expectedTarget ?? this.target;
    const expectedKey = entry.expectedKey ?? targetKey(expectedTarget);
    this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
    const target = this.target;
    const action = validateAction(rawAction);
    const reason = unsupportedReason(target, action);
    if (reason) throw Object.assign(new Error(reason), { code: "not_supported" });

    if (target.route === "cloud") {
      if (this.cloudFallbackMode) {
        if ((action.type === "tap" || action.type === "swipe") && entry.fallbackGeoSeq !== undefined && (action.geometrySeq ?? entry.fallbackGeoSeq) !== (this.fallbackGeo?.seq ?? null)) throw Object.assign(new Error("Screen orientation changed; retry on the updated frame."), { code: "conflict" });
        const geometry = orientedSize(this.screenDims ?? this.frameDims, this.frameDims);
        if (!geometry && (action.type === "tap" || action.type === "swipe")) {
          throw Object.assign(new Error("Phone screen size is not available yet."), { code: "conflict" });
        }
        const direct = toCloudDirectActions(action, geometry ?? { width: 1080, height: 2400 });
        this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
        return this.executeCloudTurn(direct, epoch, expectedTarget, expectedKey);
      }
      return this.executeCloudAction(action, epoch, expectedTarget, expectedKey);
    }

    if (!this.screenDims) {
      await this.ensureScreenDims();
      this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
    }
    if (
      target.route === "adb"
      && action.type === "tap"
      && !action.longPress
      && this.producer
      && this.screenDims
      && !this.screenDims.overridden
    ) {
      const producer = this.producer;
      this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
      const fast = await producer.tryEmulatorTap(action.x, action.y, this.screenDims);
      if (fast === "handled") return { ok: true };
      this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
    }
    const oriented = orientedSize(this.screenDims, this.frameDims);
    if (!oriented && (action.type === "tap" || action.type === "swipe")) {
      throw Object.assign(new Error("Phone screen size is not available yet."), { code: "conflict" });
    }
    this.assertTargetEpoch(epoch, expectedTarget, expectedKey);
    await this.deps.dispatchLocal(target, action, oriented ?? { width: 1080, height: 2400 });
    return { ok: true };
  }

  enqueueAction(action) {
    if (this.closed) {
      return Promise.reject(this.staleTargetError("block closed"));
    }
    if (this.switching) {
      return Promise.reject(this.staleTargetError("phone target changed before action ran"));
    }
    if (!this.target) {
      return Promise.reject(Object.assign(new Error("No phone connected."), { code: "conflict" }));
    }
    const epoch = this.targetEpoch;
    const expectedTarget = this.target;
    const expectedKey = targetKey(expectedTarget);
    const fallbackGeoSeq = action?.geometrySeq ?? this.fallbackGeo?.seq ?? null;
    return this.enqueueWork(
      (entryEpoch) => this.runActionNow(action, { epoch: entryEpoch, expectedTarget, expectedKey, fallbackGeoSeq }),
      epoch,
    );
  }

  async handleToolbar(id) {
    if (id === "phones") {
      if (this.ui.isPickerOpen()) {
        this.pickerEpoch++;
        this.ui.closePicker();
        return;
      }
      await this.openPicker();
      return;
    }
    if (id === "reload") {
      if (this.ui.isPickerOpen()) {
        await this.refreshPicker();
        return;
      }
      this.ui.showToast("Reloading...");
      await this.reload();
      return;
    }
    if (this.ui.isPickerOpen()) {
      this.pickerEpoch++;
      this.ui.closePicker({ redraw: true });
    }
    if (id === "back" || id === "home" || id === "recent") {
      await this.enqueueAction({ type: "key", key: id });
      return;
    }
    if (id === "screenshot") {
      const res = await this.takeScreenshot({});
      this.ui.showToast(`Saved ${path.basename(res.path)}`);
    }
  }

  async openPicker() {
    const epoch = ++this.pickerEpoch;
    const activeKey = this.target?.key ?? (this.options.device || null);
    this.ui.openPickerLoading({ activeKey });
    await this.loadPickerPhones(epoch, activeKey);
  }

  async refreshPicker() {
    if (!this.ui.isPickerOpen()) return;
    const epoch = ++this.pickerEpoch;
    const activeKey = this.target?.key ?? (this.options.device || null);
    this.ui.openPickerLoading({ activeKey });
    await this.loadPickerPhones(epoch, activeKey);
  }

  async loadPickerPhones(epoch, activeKey) {
    try {
      const creds = this.effectiveCredentials();
      const extraWda = this.options.wda_url ? [this.options.wda_url] : [];
      const found = await this.deps.discoverAll({
        includeCloud: !this.options.local_only,
        wdaUrls: extraWda,
        apiKey: creds.apiKey,
        apiUrl: creds.apiUrl,
      });
      if (this.closed || epoch !== this.pickerEpoch || !this.ui.isPickerOpen()) return;
      const phones = (Array.isArray(found?.phones) ? found.phones : []).map((phone) => ({
        key: phone.key,
        route: phone.route,
        platform: phone.platform,
        link: phone.link,
        name: phone.name,
        detail: phone.detail,
        label: formatPhoneLabel(phone),
        ready: phone.ready !== false,
        state: phone.state || (phone.ready === false ? "Offline" : "Ready"),
        url: phone.url,
      }));
      this.ui.setPickerPhones({
        phones,
        activeKey,
        cloudStatus: found?.cloud?.status ?? null,
        cloudError: found?.cloud?.error ?? null,
      });
    } catch (error) {
      if (this.closed || epoch !== this.pickerEpoch || !this.ui.isPickerOpen()) return;
      this.ui.setPickerPhones({
        phones: [],
        activeKey,
        error: formatLusorError(error),
      });
    }
  }

  async selectPickedPhone(phone) {
    if (!phone || typeof phone.key !== "string" || !phone.key) return;
    this.pickerEpoch++;
    this.ui.closePicker({ redraw: false });
    this.ui.showToast(`Switching to ${phone.name || phone.key}...`);
    const nextArgs = phone.route === "wda" && phone.url
      ? { wda_url: phone.url, device: "", local_only: this.options.local_only }
      : { device: phone.key, wda_url: "", local_only: this.options.local_only };
    await this.switchDevice(nextArgs);
  }

  async takeScreenshot(args = {}) {
    if ((!this.latestFrame || !isPng(this.latestFrame)) && this.target && this.target.ready !== false) {
      if (this.target.route === "cloud") {
        if (this.cloudFallbackMode || (isPairedCloudTarget(this.target) && !this.hasLiveDecoder())) {
          this.cloudFallbackMode = true;
          await this.enqueueCloudRefresh();
        } else {
          this.startProducerIfReady();
          await this.waitForCloudFrame(6_000);
        }
      } else {
        const ProducerCtor = this.deps.FrameProducer;
        const oneShot = this.producer ?? new ProducerCtor(this.target, {
          preferPng: true,
          onFrame: () => {},
          onStatus: () => {},
        });
        const captured = typeof oneShot.captureOnce === "function" ? await oneShot.captureOnce() : null;
        if (captured && isPng(captured)) {
          this.onFrame(captured);
        }
      }
    }
    if (!this.latestFrame || !isPng(this.latestFrame)) {
      throw Object.assign(new Error("No PNG frame available yet."), { code: "conflict" });
    }
    const png = this.latestFrame;
    const dims = imageSize(png);
    const out = {
      ok: true,
      bytes: png.length,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
    };
    if (args.base64 === true) {
      out.base64 = png.toString("base64");
    }
    if (typeof args.path === "string" && args.path.trim()) {
      const dest = path.resolve(args.path.trim());
      writeAtomicFile(dest, png, 0o600);
      out.path = dest;
    } else if (args.base64 !== true) {
      const suffix = this.blockId.replace(/[^A-Za-z0-9_-]/g, "").slice(-8) || "phone";
      const file = path.join(this.scratchDir || os.tmpdir(), `rexphone-${suffix}-${Date.now()}.png`);
      writeAtomicFile(file, png, 0o600);
      out.path = file;
    }
    return out;
  }

  async reload() {
    if (this.target?.route === "cloud" && this.cloudFallbackMode && !this.hasLiveDecoder()) {
      await this.enqueueCloudRefresh();
      return this.statusPayload();
    }
    await this.connect();
    return this.statusPayload();
  }

  async switchDevice(args = {}) {
    const incomingCreds = consumeEnvFileOption(
      args.env_file,
      this.rexphoneHome,
      this.deps.readSecureEnvJsonFile,
    );
    if (incomingCreds !== null) {
      this.credentialBundle = {
        apiKey: nonEmptyString(incomingCreds.apiKey),
        apiUrl: incomingCreds.apiUrl ? resolveApiOrigin(incomingCreds.apiUrl) : PRODUCTION_API,
      };
    }
    this.pickerEpoch++;
    this.ui.closePicker({ redraw: false });
    this.switching = true;
    this.target = null;
    this.invalidateTargetQueue("phone target changed before action ran");
    const next = normalizeOptions({
      device: args.device ?? "",
      wda_url: args.wda_url ?? args.wdaUrl ?? "",
      title: args.title ?? "",
      local_only: args.local_only ?? args.localOnly ?? this.options.local_only,
      reuse_key: this.options.reuse_key,
    });
    this.options = next;
    await this.connect();
    return this.statusPayload();
  }

  statusPayload() {
    const isCloudStream = this.target?.route === "cloud" && !this.cloudFallbackMode;
    const activeTarget = this.switching ? null : this.target;
    return {
      block_id: this.blockId,
      status: this.status,
      message: this.message,
      title: this.displayTitle(),
      label: this.label(),
      target: canonicalTargetFor(activeTarget, this.options),
      device: summarizeTarget(activeTarget),
      requested_device: this.options.device || null,
      wda_url: this.options.wda_url || null,
      local_only: this.options.local_only,
      reuse_key: this.options.reuse_key || null,
      watched: this.watched,
      has_frame: Boolean(this.latestFrame),
      frame_size: isCloudStream ? (this.paintedFrame?.dims ?? null) : this.frameDims,
      screen_size: this.screenDims,
      geometry_seq: isCloudStream ? (this.paintedFrame?.geometrySeq ?? null) : null,
      frame_seq: isCloudStream ? (this.paintedFrame?.frameSeq ?? null) : null,
      terminal_size: this.ui.size,
      live_view_url: this.liveViewUrl,
    };
  }

  async call(method, args = {}) {
    const input = args && typeof args === "object" ? args : {};
    switch (method) {
      case "status":
        return this.statusPayload();
      case "screenshot":
        return this.takeScreenshot(input);
      case "tap":
        return this.enqueueAction({
          type: "tap",
          x: input.x,
          y: input.y,
          longPress: Boolean(input.long_press ?? input.longPress),
        });
      case "swipe":
        return this.enqueueAction({
          type: "swipe",
          startX: input.start_x ?? input.startX,
          startY: input.start_y ?? input.startY,
          endX: input.end_x ?? input.endX,
          endY: input.end_y ?? input.endY,
          durationMs: input.duration_ms ?? input.durationMs,
        });
      case "type":
        return this.enqueueAction({ type: "type", text: input.text });
      case "key":
        return this.enqueueAction({ type: "key", key: input.key });
      case "back":
      case "home":
      case "recent":
        return this.enqueueAction({ type: "key", key: method });
      case "reload":
        return this.reload();
      case "switch_device":
        return this.switchDevice(input);
      default:
        throw Object.assign(new Error(`unknown method: ${method}`), { code: "not_found" });
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.switching = false;
    this.target = null;
    this.credentialBundle = null;
    this.connectEpoch++;
    this.terminalOpenEpoch++;
    this.pickerEpoch++;
    this.pendingStreamId = null;
    this.ui.closePicker({ redraw: false });
    this.clearCloudState();
    this.invalidateTargetQueue("block closed");
    this.detachTerminal();
    await this.stopProducer();
    this.ui.clearTimers();
  }
}

export function createPluginHost({
  readStream,
  writeStream,
  deps = {},
  onShutdown = null,
  rexphoneHome = null,
}) {
  const resolvedHome = path.resolve(rexphoneHome || deps.rexphoneHome || defaultRexphoneHome());
  const resolvedDeps = {
    discoverAll: deps.discoverAll ?? discoverAll,
    probeWda: deps.probeWda ?? probeWda,
    FrameProducer: deps.FrameProducer ?? FrameProducer,
    CloudFrameStream: deps.CloudFrameStream ?? CloudFrameStream,
    resolveFfmpegPath: deps.resolveFfmpegPath ?? null,
    dispatchLocal: deps.dispatchLocal ?? dispatchLocal,
    getScreenSize: deps.getScreenSize ?? getScreenSize,
    runCloudTurn: deps.runCloudTurn ?? runCloudTurn,
    tapCloudDevice: deps.tapCloudDevice ?? tapCloudDevice,
    swipeCloudDevice: deps.swipeCloudDevice ?? swipeCloudDevice,
    typeCloudDevice: deps.typeCloudDevice ?? typeCloudDevice,
    pressCloudDeviceKey: deps.pressCloudDeviceKey ?? pressCloudDeviceKey,
    connectDataEndpoint: deps.connectDataEndpoint ?? defaultConnectDataEndpoint,
    readSecureEnvJsonFile: deps.readSecureEnvJsonFile ?? readSecureEnvJsonFile,
    readPersistentEnvFile: deps.readPersistentEnvFile ?? readPersistentEnvFile,
  };

  const blocks = new Map();
  let helloInfo = null;
  let closed = false;
  const lineDecoder = new StringDecoder("utf8");
  let lineBuf = "";

  const send = (obj) => {
    if (closed || !writeStream || writeStream.destroyed) return;
    try {
      writeStream.write(`${JSON.stringify(obj)}\n`);
    } catch {}
  };

  const replyOk = (id, result = {}) => {
    if (id === undefined || id === null) return;
    send({ type: "reply", id, result });
  };

  const replyErr = (id, error) => {
    if (id === undefined || id === null) return;
    const code = typeof error?.code === "string" && error.code ? error.code : "internal";
    const message = String(error?.message ?? error);
    send({ type: "reply", id, error: { code, message } });
  };

  const createBlock = (msg, restoredState = null) => {
    const flavor = msg.flavor || FLAVOR_NAME;
    if (flavor !== FLAVOR_NAME && flavor !== "phone") {
      throw Object.assign(new Error(`unsupported flavor: ${flavor}`), { code: "bad_request" });
    }
    const safeRestored = restoredState && typeof restoredState === "object" ? { ...restoredState } : {};
    delete safeRestored.env_file;
    const rawOptions = msg.options && typeof msg.options === "object" ? msg.options : {};
    const credentials = consumeEnvFileOption(
      rawOptions.env_file,
      resolvedHome,
      resolvedDeps.readSecureEnvJsonFile,
    );
    const mergedOptions = {
      ...safeRestored,
      ...rawOptions,
    };
    const session = new PhoneBlockSession({
      blockId: msg.block_id,
      sessionId: msg.session_id || "",
      options: mergedOptions,
      scratchDir: helloInfo?.scratch_dir || os.tmpdir(),
      rexphoneHome: resolvedHome,
      credentials,
      deps: resolvedDeps,
    });
    blocks.set(msg.block_id, session);
    session.connect().catch(() => {});
    return session;
  };

  const handleMessage = async (msg) => {
    if (!msg || typeof msg !== "object") return;
    const type = msg.type;

    if (type === "hello") {
      helloInfo = msg;
      send({
        type: "welcome",
        api_revision: msg.api_revision,
        version: PLUGIN_VERSION,
        creators: [buildCreatorSpec(resolvedHome)],
      });
      return;
    }

    if (type === "ping") {
      replyOk(msg.id, {});
      return;
    }

    if (type === "shutdown") {
      const all = Array.from(blocks.values());
      blocks.clear();
      await Promise.all(all.map((b) => b.close().catch(() => {})));
      send({ type: "bye" });
      closed = true;
      writeStream?.end?.();
      onShutdown?.();
      return;
    }

    if (type === "block.event") {
      if (msg.block_id && typeof msg.seq === "number") {
        send({ type: "ack", block_id: msg.block_id, seq: msg.seq });
      }
      return;
    }

    if (
      type === "cancel"
      || type === "stopping"
      || type === "data.stop_input"
    ) {
      return;
    }
    if (type === "data.closed" || type === "data.input_end") {
      const session = msg.block_id ? blocks.get(msg.block_id) : null;
      const closedStreamId = typeof msg.stream_id === "string" && msg.stream_id ? msg.stream_id : null;
      if (session && closedStreamId) {
        if (session.pendingStreamId === closedStreamId) {
          session.terminalOpenEpoch++;
          session.pendingStreamId = null;
        }
        if (session.streamId === closedStreamId) {
          session.detachTerminal();
        }
      }
      return;
    }

    if (type === "block.create") {
      try {
        const session = createBlock(msg);
        replyOk(msg.id, { label: session.label() });
      } catch (error) {
        replyErr(msg.id, error);
      }
      return;
    }

    if (type === "block.restore") {
      try {
        let restored = null;
        if (typeof msg.dir === "string" && msg.dir) {
          const statePath = path.join(msg.dir, "state.json");
          if (fs.existsSync(statePath)) {
            try {
              restored = JSON.parse(fs.readFileSync(statePath, "utf8"));
            } catch {}
          }
        }
        const session = createBlock(msg, restored);
        replyOk(msg.id, { label: session.label() });
      } catch (error) {
        replyErr(msg.id, error);
      }
      return;
    }

    if (type === "block.snapshot") {
      try {
        const session = blocks.get(msg.block_id);
        if (!session) throw Object.assign(new Error(`unknown block: ${msg.block_id}`), { code: "not_found" });
        if (typeof msg.dir !== "string" || !msg.dir) {
          throw Object.assign(new Error("missing snapshot dir"), { code: "bad_request" });
        }
        writeAtomicFile(
          path.join(msg.dir, "state.json"),
          `${JSON.stringify(session.snapshotState(), null, 2)}\n`,
          0o600,
        );
        replyOk(msg.id, {});
      } catch (error) {
        replyErr(msg.id, error);
      }
      return;
    }

    if (type === "block.call") {
      try {
        const session = blocks.get(msg.block_id);
        if (!session) throw Object.assign(new Error(`unknown block: ${msg.block_id}`), { code: "not_found" });
        const result = await session.call(msg.method, msg.args);
        replyOk(msg.id, result ?? {});
      } catch (error) {
        replyErr(msg.id, error);
      }
      return;
    }

    if (type === "terminal.open") {
      let socket = null;
      let replied = false;
      try {
        const session = blocks.get(msg.block_id);
        if (!session || session.closed) {
          throw Object.assign(new Error(`unknown block: ${msg.block_id}`), { code: "not_found" });
        }
        const openEpoch = session.beginTerminalOpen(msg.stream_id ?? null);
        const isStale = () => closed || blocks.get(msg.block_id) !== session || !session.isTerminalOpenCurrent(openEpoch);
        const endpoint = helloInfo?.data_endpoint;
        socket = await resolvedDeps.connectDataEndpoint(endpoint, msg.token, isStale);
        if (isStale()) {
          try {
            socket?.on?.("error", () => {});
            socket?.destroy?.();
          } catch {}
          socket = null;
          const gone = closed || session.closed || blocks.get(msg.block_id) !== session;
          throw Object.assign(
            new Error(gone ? `block closed: ${msg.block_id}` : `terminal.open superseded: ${msg.block_id}`),
            { code: gone ? "not_found" : "conflict" },
          );
        }
        replyOk(msg.id, {});
        replied = true;
        await session.attachTerminal({
          streamId: msg.stream_id ?? null,
          socket,
          size: msg.size ?? { columns: 80, rows: 24, cell_width: 8, cell_height: 16 },
          openEpoch,
        });
      } catch (error) {
        if (socket && !socket.destroyed) {
          try {
            socket.on?.("error", () => {});
            socket.destroy();
          } catch {}
        }
        if (!replied) replyErr(msg.id, error);
      }
      return;
    }

    if (type === "block.close") {
      try {
        const session = blocks.get(msg.block_id);
        blocks.delete(msg.block_id);
        if (session) await session.close();
        replyOk(msg.id, {});
      } catch (error) {
        replyErr(msg.id, error);
      }
      return;
    }

    if (msg.id !== undefined && msg.id !== null) {
      replyErr(msg.id, Object.assign(new Error(`unsupported request type: ${type}`), { code: "not_supported" }));
    }
  };

  readStream.on("data", (chunk) => {
    const decoded = Buffer.isBuffer(chunk)
      ? lineDecoder.write(chunk)
      : chunk instanceof Uint8Array
        ? lineDecoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        : String(chunk);
    lineBuf += decoded;
    for (;;) {
      const nl = lineBuf.indexOf("\n");
      if (nl === -1) break;
      const line = lineBuf.slice(0, nl).trim();
      lineBuf = lineBuf.slice(nl + 1);
      if (!line) continue;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      handleMessage(parsed).catch(() => {});
    }
  });

  const closeAll = async () => {
    const all = Array.from(blocks.values());
    blocks.clear();
    await Promise.all(all.map((b) => b.close().catch(() => {})));
  };

  readStream.on("end", () => {
    lineDecoder.end();
    closeAll().finally(() => {
      closed = true;
      onShutdown?.();
    });
  });

  return {
    blocks,
    closeAll,
  };
}

export function parsePluginPipes(raw = process.env.REX_PLUGIN_PIPES) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("REX_PLUGIN_PIPES is not set");
  }
  const parts = raw.trim().split(",");
  if (parts.length !== 2) {
    throw new Error(`invalid REX_PLUGIN_PIPES value: ${raw}`);
  }
  const readFd = Number(parts[0]);
  const writeFd = Number(parts[1]);
  if (!Number.isInteger(readFd) || readFd < 0 || !Number.isInteger(writeFd) || writeFd < 0) {
    throw new Error(`invalid file descriptors in REX_PLUGIN_PIPES: ${raw}`);
  }
  return { readFd, writeFd };
}

export function parsePluginArgs(argv = process.argv.slice(2), env = process.env) {
  let rexphoneHome = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--home") {
      const next = argv[i + 1];
      if (typeof next !== "string" || !next.trim()) {
        throw new Error("missing value for --home");
      }
      rexphoneHome = next.trim();
      i++;
    } else if (arg.startsWith("--home=")) {
      const val = arg.slice(7).trim();
      if (!val) throw new Error("missing value for --home");
      rexphoneHome = val;
    }
  }
  return {
    rexphoneHome: rexphoneHome ? path.resolve(rexphoneHome) : defaultRexphoneHome(env),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { rexphoneHome } = parsePluginArgs(process.argv.slice(2), process.env);
    const { readFd, writeFd } = parsePluginPipes(process.env.REX_PLUGIN_PIPES);
    const readStream = fs.createReadStream(null, { fd: readFd, autoClose: true });
    const writeStream = fs.createWriteStream(null, { fd: writeFd, autoClose: true });
    const host = createPluginHost({
      readStream,
      writeStream,
      rexphoneHome,
      onShutdown: () => {
        setTimeout(() => process.exit(0), 20).unref?.();
      },
    });
    const onSignal = () => {
      host.closeAll().finally(() => process.exit(0));
    };
    process.on("SIGTERM", onSignal);
    process.on("SIGINT", onSignal);
  } catch (error) {
    process.stderr.write(`rexphone-plugin: ${error?.message ?? error}\n`);
    process.exit(1);
  }
}
