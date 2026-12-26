import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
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
  validateTarget,
} from "./device.mjs";
import {
  PHONES_URL,
  PRODUCTION_API,
  credentialIdentityKey,
  formatLusorError,
  pressCloudDeviceKey,
  resolveCredentialBundle,
  runCloudTurn,
  swipeCloudDevice,
  tapCloudDevice,
  typeCloudDevice,
} from "./lusor.mjs";
import { discoverAll, discoverWda, formatPhoneLabel, isValidWdaUdid, matchPhone, normalizeWdaUrl, probeWda } from "./phones.mjs";
import { CloudFrameStream, FrameProducer, resolveFfmpegPath } from "./stream.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const VIEWER_HTML = readFileSync(join(HERE, "viewer.html"), "utf8");
const WS_GUID = ["258EAFA5", "E914", "47DA", "95CA", "C5AB0DC85B11"].join("-");
const MAX_BODY_BYTES = 64 * 1024;
const MAX_WS_BACKLOG = 256 * 1024;
const MAX_WS_CONTROL_BACKLOG = 4 * 1024 * 1024;
const MAX_WS_INCOMING = 64 * 1024;
const MAX_ACTION_QUEUE = 4;

function tokenMatches(given, expected) {
  if (typeof given !== "string" || typeof expected !== "string" || !expected) return false;
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function encodeWsFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, "utf8");
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function attachWsReader(socket) {
  let pending = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    if (pending.length + chunk.length > MAX_WS_INCOMING) {
      socket.destroy();
      return;
    }
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= 2) {
      const b0 = pending[0];
      const b1 = pending[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (pending.length < 4) return;
        len = pending.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (pending.length < 10) return;
        const big = pending.readBigUInt64BE(2);
        if (big > BigInt(MAX_WS_INCOMING)) {
          socket.destroy();
          return;
        }
        len = Number(big);
        offset = 10;
      }
      const maskBytes = masked ? 4 : 0;
      if (pending.length < offset + maskBytes + len) return;
      const payload = Buffer.from(pending.subarray(offset + maskBytes, offset + maskBytes + len));
      if (masked) {
        const mask = pending.subarray(offset, offset + 4);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      pending = pending.subarray(offset + maskBytes + len);
      if (opcode === 0x08) {
        socket.end(encodeWsFrame(0x08, Buffer.alloc(0)));
        return;
      }
      if (opcode === 0x09) {
        socket.write(encodeWsFrame(0x0a, payload));
      }
    }
  });
}

function allowedHost(hostHeader, port) {
  const host = String(hostHeader ?? "").toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function allowedOrigin(originHeader, port) {
  if (!originHeader) return true;
  const origin = String(originHeader).toLowerCase();
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function parseRequestUrl(rawUrl, port) {
  try {
    return new URL(rawUrl ?? "/", `http://127.0.0.1:${port}`);
  } catch {
    return null;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("request body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": payload.length,
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

export function parseCredentialsStdin(raw) {
  if (typeof raw !== "string") {
    throw new Error("invalid credentials JSON on stdin");
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) {
    throw new Error("credentials JSON on stdin exceeds size limit");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { apiKey: null, apiUrl: PRODUCTION_API };
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("invalid credentials JSON on stdin");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("credentials JSON on stdin must be an object");
  }
  const checkField = (val, name) => {
    if (val === undefined || val === null) return null;
    if (typeof val !== "string" || /[\r\n\0]/.test(val)) {
      throw new Error(`invalid ${name} in credentials stdin`);
    }
    return val;
  };
  const apiKey = checkField(parsed.apiKey, "apiKey");
  const apiUrl = checkField(parsed.apiUrl, "apiUrl");
  return resolveCredentialBundle({
    apiKey,
    ...(apiUrl !== null ? { apiUrl } : {}),
  });
}

export async function createBridgeServer({
  target,
  port = 0,
  token = randomBytes(32).toString("hex"),
  autoStart = true,
  maxControlBacklog = MAX_WS_CONTROL_BACKLOG,
  credentials = null,
  CloudFrameStreamImpl = CloudFrameStream,
  resolveFfmpegPathImpl = null,
  runCloudTurnImpl = runCloudTurn,
  cloudControlImpl = null,
}) {
  if (!validateTarget(target)) {
    throw new Error("invalid phone target");
  }

  const isPairedTarget = target.route === "cloud" && (target.tier === "paired" || target.link === "paired");
  const hasLiveDecoder = () => {
    if (typeof resolveFfmpegPathImpl === "function") return Boolean(resolveFfmpegPathImpl());
    if (CloudFrameStreamImpl !== CloudFrameStream) return true;
    return Boolean(resolveFfmpegPath());
  };

  const resolvedCredentials = credentials !== null && credentials !== undefined
    ? resolveCredentialBundle(credentials)
    : resolveCredentialBundle({}, process.env);
  const cloudCredIdentity = resolvedCredentials.apiKey ? credentialIdentityKey(resolvedCredentials) : null;
  const cloudControls = {
    tapCloudDevice: cloudControlImpl?.tapCloudDevice ?? tapCloudDevice,
    swipeCloudDevice: cloudControlImpl?.swipeCloudDevice ?? swipeCloudDevice,
    typeCloudDevice: cloudControlImpl?.typeCloudDevice ?? typeCloudDevice,
    pressCloudDeviceKey: cloudControlImpl?.pressCloudDeviceKey ?? pressCloudDeviceKey,
  };

  const sockets = new Set();
  let closed = false;
  let latestFrame = null;
  let frameDims = null;
  let screenDims = null;
  let screenDimsPromise = null;
  let status = target.ready === false ? "waiting" : "connecting";
  let statusMessage = target.ready === false
    ? `${target.name}: ${target.state ?? "not ready"}`
    : `Connecting to ${target.name}...`;
  let liveViewUrl = target.route === "cloud" ? PHONES_URL : null;
  let cloudFallbackMode = false;
  let cloudTaskId = null;
  let geoSeqCounter = 0;
  let fallbackGeoSeq = null;
  let fallbackGeoKey = null;
  let fallbackFrameSeq = 0;
  let fallbackAbort = null;
  let cloudWorkspaceId = null;
  let cloudGeometry = null;
  let cloudGeometrySeq = null;
  let cloudStreamGeoSeq = null;
  let geometryFirstFrameSeq = null;
  let paintedFrame = null;
  let lastBroadcastGeoSeq = null;
  let lastBroadcastGeoReady = false;
  let refreshPending = false;
  const workQueue = [];
  let draining = false;
  let producer = null;
  let cloudStream = null;
  let pendingCloudStop = null;
  let cancelCloudStartup = null;
  let boundPort = port;

  const isCloudGeometryReady = () => Boolean(
    cloudGeometry
    && cloudGeometrySeq !== null
    && paintedFrame
    && paintedFrame.geometry
    && paintedFrame.geometrySeq === cloudGeometrySeq
  );

  const metaPayload = () => JSON.stringify({
    type: "meta",
    name: target.name,
    platform: target.platform,
    link: target.link,
    label: formatPhoneLabel(target),
    route: target.route,
    status,
    message: statusMessage,
    liveViewUrl,
    phonesUrl: PHONES_URL,
    ...(target.route === "cloud"
      ? cloudFallbackMode
        ? {
            geometrySeq: fallbackGeoSeq,
            frameSeq: fallbackFrameSeq > 0 ? fallbackFrameSeq : null,
            geometryReady: Boolean(latestFrame && fallbackGeoSeq !== null && fallbackFrameSeq > 0),
          }
        : {
            geometrySeq: cloudGeometrySeq,
            frameSeq: paintedFrame?.frameSeq ?? null,
            geometryReady: isCloudGeometryReady(),
          }
      : {}),
  });

  const flushPendingMeta = (sock) => {
    sock._metaDrainAttached = false;
    if (sock.destroyed || !sock.writable) {
      sock._pendingMeta = null;
      return;
    }
    const pending = sock._pendingMeta;
    if (pending == null) return;
    if (sock.writableLength >= maxControlBacklog) {
      sock._metaDrainAttached = true;
      sock.once("drain", () => flushPendingMeta(sock));
      return;
    }
    sock._pendingMeta = null;
    sock.write(encodeWsFrame(0x01, pending));
  };

  const writeText = (sock, text, frame) => {
    if (sock.destroyed || !sock.writable) return;
    if (sock.writableLength >= maxControlBacklog) {
      sock._pendingMeta = text;
      if (!sock._metaDrainAttached) {
        sock._metaDrainAttached = true;
        sock.once("drain", () => flushPendingMeta(sock));
      }
      return;
    }
    sock._pendingMeta = null;
    sock.write(frame ?? encodeWsFrame(0x01, text));
  };

  const broadcastText = (text) => {
    const frame = encodeWsFrame(0x01, text);
    for (const sock of sockets) {
      writeText(sock, text, frame);
    }
  };

  const broadcastFrame = (frameBytes) => {
    latestFrame = frameBytes;
    const dims = imageSize(frameBytes);
    if (dims) frameDims = dims;
    if (status !== "live") {
      status = "live";
      statusMessage = "";
      broadcastText(metaPayload());
    }
    const frame = encodeWsFrame(0x02, frameBytes);
    for (const sock of sockets) {
      if (!sock.destroyed && sock.writableLength < MAX_WS_BACKLOG) sock.write(frame);
    }
  };

  const broadcastFallbackFrame = (frameBytes) => {
    latestFrame = frameBytes;
    const dims = imageSize(frameBytes);
    if (dims) frameDims = dims;
    status = "live";
    statusMessage = "";
    const geo = orientedSize(screenDims ?? frameDims, frameDims);
    const geoKey = `${dims?.width ?? 0}x${dims?.height ?? 0}|${geo?.width ?? 0}x${geo?.height ?? 0}`;
    if (geoKey !== fallbackGeoKey || fallbackGeoSeq === null) {
      geoSeqCounter += 1;
      fallbackGeoSeq = geoSeqCounter;
      fallbackGeoKey = geoKey;
    }
    fallbackFrameSeq += 1;
    broadcastText(metaPayload());
    const frame = encodeWsFrame(0x02, frameBytes);
    for (const sock of sockets) {
      if (!sock.destroyed && sock.writableLength < MAX_WS_BACKLOG) sock.write(frame);
    }
  };

  const broadcastCloudFrame = (cloudFrame) => {
    const frameBytes = cloudFrame?.bytes;
    const dims = cloudFrame?.dims ?? imageSize(frameBytes);
    if (!frameBytes || !dims) return;
    latestFrame = frameBytes;
    frameDims = dims;
    if (cloudFrame.geometry) {
      screenDims = { width: cloudFrame.geometry.displayWidth, height: cloudFrame.geometry.displayHeight };
    }
    if (
      cloudFrame.geometry
      && typeof cloudFrame.geometrySeq === "number"
      && cloudFrame.geometrySeq === cloudStreamGeoSeq
      && cloudGeometrySeq !== null
      && typeof cloudFrame.frameSeq === "number"
    ) {
      if (geometryFirstFrameSeq === null) {
        geometryFirstFrameSeq = cloudFrame.frameSeq;
      }
      paintedFrame = {
        frameSeq: cloudFrame.frameSeq,
        geometry: cloudFrame.geometry,
        geometrySeq: cloudGeometrySeq,
        dims,
      };
    } else {
      paintedFrame = null;
    }
    const nextReady = isCloudGeometryReady();
    const shouldSendMeta =
      status !== "live"
      || lastBroadcastGeoSeq !== cloudGeometrySeq
      || lastBroadcastGeoReady !== nextReady;
    if (status !== "live") {
      status = "live";
      statusMessage = "";
    }
    if (shouldSendMeta) {
      lastBroadcastGeoSeq = cloudGeometrySeq;
      lastBroadcastGeoReady = nextReady;
      broadcastText(metaPayload());
    }
    const frame = encodeWsFrame(0x02, frameBytes);
    for (const sock of sockets) {
      if (!sock.destroyed && sock.writableLength < MAX_WS_BACKLOG) sock.write(frame);
    }
  };

  const ensureScreenDims = () => {
    if (screenDims) return Promise.resolve(screenDims);
    if (!screenDimsPromise) {
      screenDimsPromise = getScreenSize(target)
        .then((dims) => {
          screenDims = dims;
          return dims;
        })
        .finally(() => {
          screenDimsPromise = null;
        });
    }
    return screenDimsPromise;
  };

  const setStatus = (nextStatus, message) => {
    status = nextStatus;
    statusMessage = message ?? "";
    if (target.route === "cloud" && nextStatus !== "live") {
      latestFrame = null;
      frameDims = null;
      cloudGeometry = null;
      cloudGeometrySeq = null;
      cloudStreamGeoSeq = null;
      geometryFirstFrameSeq = null;
      paintedFrame = null;
      lastBroadcastGeoSeq = null;
      lastBroadcastGeoReady = false;
    }
    broadcastText(metaPayload());
  };

  async function stopCloudStream() {
    const cancel = cancelCloudStartup;
    cancelCloudStartup = null;
    if (cancel) cancel();
    const active = cloudStream;
    cloudStream = null;
    cloudWorkspaceId = null;
    cloudGeometry = null;
    cloudGeometrySeq = null;
    cloudStreamGeoSeq = null;
    geometryFirstFrameSeq = null;
    paintedFrame = null;
    lastBroadcastGeoSeq = null;
    lastBroadcastGeoReady = false;
    if (active) {
      const stopPromise = active.stop().catch(() => {});
      const prev = pendingCloudStop;
      const combined = prev ? Promise.all([prev, stopPromise]).then(() => {}) : stopPromise;
      pendingCloudStop = combined;
      try {
        await combined;
      } finally {
        if (pendingCloudStop === combined) pendingCloudStop = null;
      }
    } else if (pendingCloudStop) {
      await pendingCloudStop;
    }
  }

  async function executeCloudTurn(directActions) {
    if (closed) {
      throw Object.assign(new Error("Bridge server closed."), { statusCode: 409 });
    }
    if (!resolvedCredentials.apiKey) {
      const msg = "Set LUSOR_API_KEY in your shell to reach Lusor Cloud";
      setStatus("error", msg);
      throw Object.assign(new Error(msg), { statusCode: 401 });
    }
    const controller = new AbortController();
    fallbackAbort = controller;
    try {
      const reply = await runCloudTurnImpl({
        deviceId: target.id,
        taskId: cloudTaskId,
        actions: directActions,
        apiKey: resolvedCredentials.apiKey,
        apiUrl: resolvedCredentials.apiUrl,
        signal: controller.signal,
      });
      if (closed) {
        throw Object.assign(new Error("Bridge server closed."), { statusCode: 409 });
      }
      if (reply.taskId) cloudTaskId = reply.taskId;
      if (reply.liveViewUrl) liveViewUrl = reply.liveViewUrl;
      if (reply.screen) screenDims = reply.screen;
      if (!reply.ok) {
        if (!latestFrame) setStatus("error", reply.error);
        else broadcastText(metaPayload());
        throw new Error(reply.error);
      }
      if (reply.png) {
        broadcastFallbackFrame(reply.png);
      } else {
        broadcastText(metaPayload());
      }
      return { ok: true, liveViewUrl };
    } catch (error) {
      if (closed) {
        throw Object.assign(new Error("Bridge server closed."), { statusCode: 409 });
      }
      const msg = formatLusorError(error, [resolvedCredentials.apiKey]);
      if (!latestFrame) setStatus("error", msg);
      const statusCode = error?.status === 402 || error?.status === 409 || error?.status === 401
        ? error.status
        : error?.statusCode ?? 502;
      throw Object.assign(new Error(msg), { statusCode });
    } finally {
      if (fallbackAbort === controller) fallbackAbort = null;
    }
  }

  async function startCloudStream() {
    if (closed) {
      throw Object.assign(new Error("Bridge server closed."), { statusCode: 409 });
    }
    await stopCloudStream();
    if (closed) {
      throw Object.assign(new Error("Bridge server closed."), { statusCode: 409 });
    }
    if (!resolvedCredentials.apiKey) {
      const msg = "Set LUSOR_API_KEY in your shell to reach Lusor Cloud";
      setStatus("error", msg);
      throw Object.assign(new Error(msg), { statusCode: 401 });
    }
    if (cloudFallbackMode || (isPairedTarget && !hasLiveDecoder())) {
      cloudFallbackMode = true;
      if (!latestFrame) {
        setStatus("connecting", `Taking a screenshot of ${target.name}...`);
      }
      return executeCloudTurn([{ type: "state" }, { type: "screenshot" }]);
    }
    setStatus("connecting", `Connecting to ${target.name}...`);
    return new Promise((resolve, reject) => {
      if (closed) {
        reject(Object.assign(new Error("Bridge server closed."), { statusCode: 409 }));
        return;
      }
      let startupSettled = false;
      const settleOk = (result = { ok: true, liveViewUrl }) => {
        if (startupSettled) return;
        startupSettled = true;
        if (cancelCloudStartup === onCancel) cancelCloudStartup = null;
        resolve(result);
      };
      const settleErr = (msg, statusCode = 502) => {
        if (startupSettled) return;
        startupSettled = true;
        if (cancelCloudStartup === onCancel) cancelCloudStartup = null;
        reject(Object.assign(new Error(msg || "Cloud live video failed."), { statusCode }));
      };
      const onCancel = () => settleErr("Cloud stream stopped.", 409);
      cancelCloudStartup = onCancel;

      const stream = new CloudFrameStreamImpl(target, {
        credentials: resolvedCredentials,
        preferPng: false,
        onDecoderUnavailable: isPairedTarget
          ? () => {
              if (cloudStream !== stream || closed) return;
              cloudStream = null;
              cloudFallbackMode = true;
              executeCloudTurn([{ type: "state" }, { type: "screenshot" }])
                .then((result) => settleOk(result))
                .catch((err) => settleErr(err?.message ?? String(err), err?.statusCode ?? 502));
            }
          : undefined,
        onMeta: (meta) => {
          if (cloudStream !== stream || closed) return;
          cloudWorkspaceId = typeof meta?.workspaceId === "string" && meta.workspaceId ? meta.workspaceId : null;
          settleOk();
        },
        onGeometry: ({ geometry, geometrySeq }) => {
          if (cloudStream !== stream || closed) return;
          cloudGeometry = geometry ?? null;
          if (typeof geometrySeq === "number") {
            cloudStreamGeoSeq = geometrySeq;
            geoSeqCounter += 1;
            cloudGeometrySeq = geoSeqCounter;
          } else {
            cloudStreamGeoSeq = null;
            cloudGeometrySeq = null;
          }
          geometryFirstFrameSeq = null;
          paintedFrame = null;
          if (!geometry) {
            latestFrame = null;
            frameDims = null;
          }
          screenDims = geometry ? { width: geometry.displayWidth, height: geometry.displayHeight } : null;
          lastBroadcastGeoSeq = cloudGeometrySeq;
          lastBroadcastGeoReady = false;
          broadcastText(metaPayload());
        },
        onFrame: (cloudFrame) => {
          if (cloudStream !== stream || closed) return;
          broadcastCloudFrame(cloudFrame);
          settleOk();
        },
        onStatus: (nextStatus, message) => {
          if (cloudStream !== stream || closed) return;
          setStatus(nextStatus, message);
          if (nextStatus === "error") {
            settleErr(message);
          }
        },
      });
      if (closed) {
        stream.stop?.().catch?.(() => {});
        settleErr("Bridge server closed.", 409);
        return;
      }
      cloudStream = stream;
      stream.start();
    });
  }

  async function executeCloudAction(action) {
    if (!resolvedCredentials.apiKey || !cloudCredIdentity || credentialIdentityKey(resolvedCredentials) !== cloudCredIdentity) {
      throw Object.assign(new Error("Set LUSOR_API_KEY in your shell to reach Lusor Cloud"), { statusCode: 401 });
    }
    if (!cloudWorkspaceId) {
      throw Object.assign(new Error("Cloud phone stream is not connected yet."), { statusCode: 409 });
    }
    if (!isCloudGeometryReady()) {
      throw Object.assign(
        new Error("Phone screen geometry is not ready yet. Wait for the next live frame."),
        { statusCode: 409 },
      );
    }
    if (action.geometrySeq !== undefined && action.geometrySeq !== cloudGeometrySeq) {
      throw Object.assign(new Error("Screen geometry changed before action ran."), { statusCode: 409 });
    }
    if (
      action.frameSeq !== undefined
      && (geometryFirstFrameSeq === null
        || action.frameSeq < geometryFirstFrameSeq
        || action.frameSeq > paintedFrame.frameSeq)
    ) {
      throw Object.assign(new Error("Painted frame is stale; wait for the next live frame."), { statusCode: 409 });
    }

    const common = {
      workspaceId: cloudWorkspaceId,
      deviceId: target.id,
      apiKey: resolvedCredentials.apiKey,
      apiUrl: resolvedCredentials.apiUrl,
    };
    try {
      if (action.type === "tap") {
        const pt = mapCloudPoint(action.x, action.y, paintedFrame.geometry, paintedFrame.dims);
        if (!pt) throw Object.assign(new Error("Phone screen geometry is not ready yet."), { statusCode: 409 });
        await cloudControls.tapCloudDevice({ ...common, x: pt.x, y: pt.y, longPress: action.longPress });
      } else if (action.type === "swipe") {
        const start = mapCloudPoint(action.startX, action.startY, paintedFrame.geometry, paintedFrame.dims);
        const end = mapCloudPoint(action.endX, action.endY, paintedFrame.geometry, paintedFrame.dims);
        if (!start || !end) throw Object.assign(new Error("Phone screen geometry is not ready yet."), { statusCode: 409 });
        await cloudControls.swipeCloudDevice({
          ...common,
          startX: start.x,
          startY: start.y,
          endX: end.x,
          endY: end.y,
          durationMs: action.durationMs,
        });
      } else if (action.type === "type") {
        await cloudControls.typeCloudDevice({ ...common, text: action.text });
      } else if (action.type === "key") {
        await cloudControls.pressCloudDeviceKey({ ...common, key: action.key });
      }
      return { ok: true, liveViewUrl };
    } catch (error) {
      const msg = formatLusorError(error, [resolvedCredentials.apiKey]);
      const statusCode = error?.status === 402 || error?.status === 409 || error?.status === 401
        ? error.status
        : error?.statusCode ?? 502;
      throw Object.assign(new Error(msg), { statusCode });
    }
  }

  async function runActionNow(action, expectedGeoSeq) {
    const reason = unsupportedReason(target, action);
    if (reason) throw new Error(reason);
    if (target.route === "cloud") {
      if (cloudFallbackMode) {
        if ((action.type === "tap" || action.type === "swipe") && expectedGeoSeq !== undefined && expectedGeoSeq !== fallbackGeoSeq) throw Object.assign(new Error("Screen orientation changed; retry on the updated frame."), { statusCode: 409 });
        const geometry = orientedSize(screenDims ?? frameDims, frameDims);
        if (!geometry && (action.type === "tap" || action.type === "swipe")) {
          throw Object.assign(new Error("Phone screen size is not available yet."), { statusCode: 409 });
        }
        const direct = toCloudDirectActions(action, geometry ?? { width: 1080, height: 2400 });
        return executeCloudTurn(direct);
      }
      return executeCloudAction(action);
    }
    if (!screenDims) {
      await ensureScreenDims();
    }
    if (
      target.route === "adb"
      && action.type === "tap"
      && !action.longPress
      && producer
      && screenDims
      && !screenDims.overridden
    ) {
      const fast = await producer.tryEmulatorTap(action.x, action.y, screenDims);
      if (fast === "handled") return { ok: true };
    }
    const oriented = orientedSize(screenDims, frameDims);
    if (!oriented && (action.type === "tap" || action.type === "swipe")) {
      throw new Error("Phone screen size is not available yet.");
    }
    await dispatchLocal(target, action, oriented ?? { width: 1080, height: 2400 });
    return { ok: true };
  }

  function enqueueWork(run) {
    return new Promise((resolve, reject) => {
      if (closed) {
        reject(Object.assign(new Error("Bridge server closed."), { statusCode: 409 }));
        return;
      }
      if (workQueue.length >= MAX_ACTION_QUEUE) {
        reject(Object.assign(new Error("Phone is still catching up."), { statusCode: 429 }));
        return;
      }
      workQueue.push({ run, resolve, reject });
      if (draining) return;
      draining = true;
      (async () => {
        while (workQueue.length) {
          const item = workQueue.shift();
          if (closed) {
            item.reject(Object.assign(new Error("Bridge server closed."), { statusCode: 409 }));
            continue;
          }
          try {
            const result = await item.run();
            item.resolve(result);
          } catch (error) {
            item.reject(error);
          }
        }
        draining = false;
      })();
    });
  }

  function enqueueAction(action) {
    const activeGeoSeq = cloudFallbackMode ? fallbackGeoSeq : cloudGeometrySeq;
    const expectedGeoSeq = action.geometrySeq ?? activeGeoSeq ?? (geoSeqCounter > 0 ? geoSeqCounter : undefined);
    return enqueueWork(() => runActionNow(action, expectedGeoSeq));
  }

  function enqueueCloudRefresh() {
    if (closed) {
      return Promise.reject(Object.assign(new Error("Bridge server closed."), { statusCode: 409 }));
    }
    if (refreshPending) {
      return Promise.reject(Object.assign(new Error("Refresh already in progress."), { statusCode: 429 }));
    }
    refreshPending = true;
    return enqueueWork(() => startCloudStream())
      .finally(() => {
        refreshPending = false;
      });
  }

  const server = http.createServer(async (req, res) => {
    if (!allowedHost(req.headers.host, boundPort)) {
      return sendJson(res, 403, { error: "invalid Host header" });
    }
    if (!allowedOrigin(req.headers.origin, boundPort)) {
      return sendJson(res, 403, { error: "cross-origin requests are rejected" });
    }

    const url = parseRequestUrl(req.url, boundPort);
    if (!url) {
      return sendJson(res, 400, { error: "malformed request target" });
    }
    const route = url.pathname;
    const headerToken = req.headers["x-rexphone-bridge-token"];
    const queryToken = url.searchParams.get("token");

    if (req.method === "GET" && route === "/") {
      if (!tokenMatches(queryToken, token) && !tokenMatches(headerToken, token)) {
        return sendJson(res, 401, { error: "missing or invalid token" });
      }
      const html = Buffer.from(VIEWER_HTML, "utf8");
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": html.length,
        "Cache-Control": "no-store",
        "Content-Security-Policy": `default-src 'self' 'unsafe-inline'; img-src blob: data:; connect-src ws://127.0.0.1:${boundPort} http://127.0.0.1:${boundPort} ws://localhost:${boundPort} http://localhost:${boundPort}`,
      });
      res.end(html);
      return;
    }

    if (!tokenMatches(headerToken, token)) {
      return sendJson(res, 401, { error: "missing or invalid X-RexPhone-Bridge-Token" });
    }

    if (req.method === "GET" && route === "/health") {
      return sendJson(res, 200, {
        ok: true,
        port: boundPort,
        route: target.route,
        device: target.key,
        name: target.name,
        status,
        clients: sockets.size,
        hasFrame: Boolean(latestFrame),
      });
    }

    if (req.method === "POST" && route === "/action") {
      try {
        const body = await readJsonBody(req);
        const action = validateAction(body);
        const result = await enqueueAction(action);
        return sendJson(res, 200, result);
      } catch (error) {
        return sendJson(res, error?.statusCode ?? 400, { error: String(error?.message ?? error) });
      }
    }

    if (req.method === "POST" && route === "/refresh") {
      if (target.route !== "cloud") {
        return sendJson(res, 200, { ok: true, status });
      }
      try {
        const result = await enqueueCloudRefresh();
        return sendJson(res, 200, result);
      } catch (error) {
        return sendJson(res, error?.statusCode ?? 502, { error: String(error?.message ?? error) });
      }
    }

    sendJson(res, 404, { error: `unknown route ${req.method} ${route}` });
  });

  server.on("upgrade", (req, socket) => {
    socket.on("error", () => {
      socket._pendingMeta = null;
      socket._metaDrainAttached = false;
      sockets.delete(socket);
      socket.destroy();
    });
    if (!allowedHost(req.headers.host, boundPort) || !allowedOrigin(req.headers.origin, boundPort)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const url = parseRequestUrl(req.url, boundPort);
    if (!url) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const queryToken = url.searchParams.get("token");
    const headerToken = req.headers["x-rexphone-bridge-token"];
    if (url.pathname !== "/ws" || (!tokenMatches(queryToken, token) && !tokenMatches(headerToken, token))) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const wsKey = req.headers["sec-websocket-key"];
    if (typeof wsKey !== "string" || !wsKey) {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(`${wsKey}${WS_GUID}`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.setNoDelay(true);
    sockets.add(socket);
    attachWsReader(socket);
    socket.on("close", () => {
      socket._pendingMeta = null;
      socket._metaDrainAttached = false;
      sockets.delete(socket);
    });
    socket.write(encodeWsFrame(0x01, metaPayload()));
    if (latestFrame) socket.write(encodeWsFrame(0x02, latestFrame));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      boundPort = server.address().port;
      resolve();
    });
  });

  if (autoStart) {
    if (target.route === "adb" || target.route === "wda") {
      if (target.ready !== false) {
        ensureScreenDims().catch(() => {});
        producer = new FrameProducer(target, {
          onFrame: broadcastFrame,
          onStatus: setStatus,
        });
        producer.start();
      }
    } else if (target.route === "cloud" && target.ready !== false) {
      enqueueCloudRefresh().catch(() => {});
    }
  }

  return {
    port: boundPort,
    token,
    url: `http://127.0.0.1:${boundPort}/?token=${encodeURIComponent(token)}`,
    controlUrl: `http://127.0.0.1:${boundPort}`,
    pushFrame(frame) {
      broadcastFrame(frame);
    },
    async close() {
      closed = true;
      if (fallbackAbort) {
        fallbackAbort.abort();
        fallbackAbort = null;
      }
      const closedErr = Object.assign(new Error("Bridge server closed."), { statusCode: 409 });
      while (workQueue.length) {
        workQueue.shift().reject(closedErr);
      }
      if (producer) await producer.stop();
      await stopCloudStream();
      for (const sock of sockets) sock.destroy();
      sockets.clear();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function resolveCliTarget(args, { credentials = null, adbPath } = {}) {
  let deviceSelector = "";
  let wdaUrl = "";
  let port = 0;
  let localOnly = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if ((a === "--device" || a === "-d") && args[i + 1]) deviceSelector = args[++i];
    else if (a.startsWith("--device=")) deviceSelector = a.slice(9);
    else if (a === "--wda-url" && args[i + 1]) wdaUrl = args[++i];
    else if (a.startsWith("--wda-url=")) wdaUrl = a.slice(10);
    else if (a === "--port" && args[i + 1]) port = Number(args[++i]);
    else if (a.startsWith("--port=")) port = Number(a.slice(7));
    else if (a === "--local-only") localOnly = true;
    else if (a === "--credentials-stdin") continue;
  }

  if (wdaUrl && deviceSelector) {
    throw new Error("cannot combine --device with --wda-url");
  }

  if (wdaUrl) {
    const normalized = normalizeWdaUrl(wdaUrl);
    if (!normalized) throw new Error(`invalid --wda-url: ${wdaUrl}`);
    const probed = await probeWda(normalized);
    if (!probed) throw new Error(`no iPhone runner responded at ${normalized}/status`);
    return { target: probed, port };
  }

  if (deviceSelector.startsWith("wda:")) {
    const normalized = normalizeWdaUrl(deviceSelector.slice(4));
    if (!normalized) throw new Error(`invalid WDA device key: ${deviceSelector}`);
    const probed = await probeWda(normalized);
    if (!probed) throw new Error(`no iPhone runner responded at ${normalized}/status`);
    return { target: probed, port };
  }

  if (deviceSelector.startsWith("wda-udid:")) {
    const expectedUdid = deviceSelector.slice("wda-udid:".length);
    if (!isValidWdaUdid(expectedUdid)) {
      throw new Error(`invalid iPhone UDID key: ${deviceSelector}`);
    }
    const wda = await discoverWda();
    const matched = wda.phones.find((p) => p.udid === expectedUdid);
    if (matched) return { target: matched, port };
    if (wda.phones.length > 0) {
      const reported = wda.phones.map((p) => p.udid ?? "none").join(", ");
      throw new Error(`iPhone runner UDID mismatch: expected "${expectedUdid}", reported ${reported}`);
    }
    throw new Error(`no iPhone runner matched UDID "${expectedUdid}"`);
  }

  const found = await discoverAll({
    includeCloud: !localOnly,
    adbPath,
    ...(credentials ? { apiKey: credentials.apiKey, apiUrl: credentials.apiUrl } : {}),
  });
  const candidates = localOnly ? found.phones.filter((p) => p.route !== "cloud") : found.phones;
  const target = matchPhone(candidates, deviceSelector);
  if (!target) {
    const detail = deviceSelector
      ? localOnly
        ? `no local phone matched "${deviceSelector}"`
        : `no phone matched "${deviceSelector}"`
      : localOnly
        ? "no local Android or iPhone phones found"
        : "no Android, iPhone, or Lusor Cloud phones found";
    throw new Error(detail);
  }
  return { target, port };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const cliArgs = process.argv.slice(2);
    let credentialBundle = null;
    if (cliArgs.includes("--credentials-stdin")) {
      delete process.env.LUSOR_API_KEY;
      delete process.env.LUSOR_API_URL;
      delete process.env.REXPHONE_ENV_FILE;
      credentialBundle = parseCredentialsStdin(readFileSync(0, "utf8"));
    }
    const { target, port } = await resolveCliTarget(cliArgs, { credentials: credentialBundle });
    const token = process.env.REXPHONE_BRIDGE_TOKEN || randomBytes(32).toString("hex");
    const bridge = await createBridgeServer({ target, port, token, credentials: credentialBundle });
    const title = `${target.name} (${formatPhoneLabel(target)})`;
    process.stdout.write(`${JSON.stringify({
      ok: true,
      port: bridge.port,
      url: bridge.url,
      controlUrl: bridge.controlUrl,
      token: bridge.token,
      title,
      device: target,
    })}\n`);
    const shutdown = () => {
      bridge.close().finally(() => process.exit(0));
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    process.on("SIGHUP", shutdown);
  } catch (error) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: String(error?.message ?? error) })}\n`);
    process.exit(1);
  }
}
