import { execFile, spawn } from "node:child_process";
import { accessSync, constants as fsConstants, readFileSync, readdirSync, statSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import https from "node:https";
import net from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { cloudGeometryEqual, imageSize, mapEmulatorTouchPoint, parseCloudDisplayGeometry } from "./device.mjs";
import { LusorRefusal, formatLusorError, mintCloudStreamTicket, sanitizeCloudText, sanitizedChildEnv } from "./lusor.mjs";

const FRAME_MAX_BYTES = 32 * 1024 * 1024;
const MAX_DECODER_BACKLOG = 2 * 1024 * 1024;
const SHOT_MS = 15_000;
const FRAME_MS = 33;
const EMULATOR_WIDTH = 720;
const EMULATOR_TOUCH_PATH = "/android.emulation.control.EmulatorController/sendTouch";
const EMULATOR_TOUCH_TIMEOUT_MS = 2_000;
const EMULATOR_RELEASE_TIMEOUT_MS = 1_500;
const GRPC_CONFIRMED_NON_DELIVERY = new Set([3, 5, 7, 9, 12, 16]);
const HTTP_CONFIRMED_NON_DELIVERY = new Set([400, 401, 403, 404, 405, 415, 501]);
const WDA_STATUS_MS = 2_000;
const WDA_START_MS = 4_000;
const WDA_STOP_MS = 2_000;
const WDA_REPLY_BYTES = 1024 * 1024;
const CONNECT_MS = 2_000;
const CONNECT_RETRY_MS = 200;
const FIRST_FRAME_MS = 5_000;
const DECODER_STALL_MS = 5_000;
const SCREENSHOT_SILENT_MS = 8_000;
const START_SETTLE_MS = 2_500;
const DECODER_KILL_MS = 1_000;
const MAX_PACKET_BYTES = 8 * 1024 * 1024;
const PACKET_HEADER_BYTES = 12;
const CONFIG_FLAG = 1n << 63n;
const KEY_FRAME_FLAG = 1n << 62n;
const CONTROL_FLAG = 1n << 61n;
const AUDIO_FLAG = 1n << 60n;
const UTF8_DECODER = new TextDecoder("utf-8");
const ACCESS_UNIT_DELIMITER = Buffer.from([0, 0, 0, 1, 0x09, 0xf0]);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CLOUD_FIRST_FRAME_MS = 15_000;
const CLOUD_RECONNECT_BASE_MS = 1_000;
const CLOUD_RECONNECT_MAX_MS = 8_000;
const CLOUD_MAX_RECONNECT_ATTEMPTS = 5;
const TERMINAL_WS_CLOSE_REASONS = new Set([
  "ticket_unsupported_version",
  "ticket_malformed",
  "ticket_invalid",
  "live_view_refused",
  "device_resetting",
  "device_moved",
  "revoked",
  "live_view_revoked",
]);
const SCREENSHOT_STREAM = { fps: 30, bitrate: 3_500_000 };
const SCREENSHOT_STREAM_FALLBACK = { fps: 15, bitrate: 2_500_000 };
const DECODER_ARGS = [
  "-hide_banner", "-loglevel", "error", "-flags", "low_delay",
  "-probesize", "32", "-analyzeduration", "0",
  "-f", "h264", "-i", "pipe:0", "-vf", "scale='min(720,iw)':-2",
  "-threads", "2", "-thread_type", "slice", "-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "5", "pipe:1",
];
const DECODER_PNG_ARGS = [
  "-hide_banner", "-loglevel", "error", "-flags", "low_delay",
  "-probesize", "32", "-analyzeduration", "0",
  "-f", "h264", "-i", "pipe:0", "-vf", "scale='min(720,iw)':-2",
  "-threads", "2", "-thread_type", "slice", "-f", "image2pipe", "-vcodec", "png", "pipe:1",
];

export function decoderArgs(preferPng = false) {
  return preferPng ? DECODER_PNG_ARGS : DECODER_ARGS;
}

function envPort(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : fallback;
}

const BROADCAST_VIDEO_PORT = envPort("LUSOR_WDA_VIDEO_PORT", 9300);
const SCREENSHOT_VIDEO_PORT = envPort("LUSOR_WDA_SCREENSHOT_VIDEO_PORT", 9302);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

export function isPng(buf) {
  return Boolean(buf && buf.length > 24 && buf.length <= FRAME_MAX_BYTES && buf.subarray(0, 8).equals(PNG_SIGNATURE));
}

export function isJpeg(buf) {
  return Boolean(
    buf
    && buf.length > 4
    && buf.length <= FRAME_MAX_BYTES
    && buf[0] === 0xff
    && buf[1] === 0xd8
    && buf[buf.length - 2] === 0xff
    && buf[buf.length - 1] === 0xd9,
  );
}

function varint(n) {
  const out = [];
  for (; n > 127; n >>>= 7) out.push((n & 127) | 128);
  out.push(n);
  return out;
}

function readVarint(buf, offset) {
  let value = 0;
  for (let i = 0; i < 10 && offset < buf.length; i++) {
    const byte = buf[offset++];
    if (i < 7) value += (byte & 127) * 2 ** (i * 7);
    if (!(byte & 128)) return { value, offset };
  }
  return null;
}

function grpcFrame(payload) {
  const prefix = Buffer.alloc(5);
  prefix.writeUInt32BE(payload.length, 1);
  return Buffer.concat([prefix, payload]);
}

function walkProtobuf(buf, onField) {
  let i = 0;
  while (i < buf.length) {
    const tag = readVarint(buf, i);
    if (!tag) return false;
    i = tag.offset;
    const wire = tag.value & 7;
    const field = tag.value >> 3;
    if (wire === 0) {
      const v = readVarint(buf, i);
      if (!v) return false;
      i = v.offset;
      if (onField(field, wire, v.value) === false) return false;
    } else if (wire === 1) {
      if (i + 8 > buf.length) return false;
      i += 8;
    } else if (wire === 2) {
      const len = readVarint(buf, i);
      if (!len || len.offset + len.value > buf.length) return false;
      const sub = buf.subarray(len.offset, len.offset + len.value);
      i = len.offset + len.value;
      if (onField(field, wire, sub) === false) return false;
    } else if (wire === 5) {
      if (i + 4 > buf.length) return false;
      i += 4;
    } else {
      return false;
    }
  }
  return true;
}

export function extractEmulatorFrame(message) {
  let image = null;
  let rotation = null;
  let display = 0;
  let folded = false;
  const ok = walkProtobuf(message, (field, wire, value) => {
    if (wire !== 2) return;
    if (field === 4) {
      image = value;
    } else if (field === 1) {
      rotation = 0;
      display = 0;
      folded = false;
      return walkProtobuf(value, (f, w, v) => {
        if (f === 5 && w === 0) display = v;
        else if (f === 7 && w === 2) folded = true;
        else if (f === 2 && w === 2) {
          let r = 0;
          if (!walkProtobuf(v, (rf, rw, rv) => { if (rf === 1 && rw === 0) r = rv; })) return false;
          if (r < 0 || r > 3) return false;
          rotation = r;
        }
      });
    }
  });
  return ok && image ? { image, rotation, display, folded } : null;
}

export function extractEmulatorImageField(message) {
  return extractEmulatorFrame(message)?.image ?? null;
}

export function encodeEmulatorTouchEvent({ x, y, pressure, identifier = 0 }) {
  const vals = [x, y, identifier, pressure];
  if (vals.some((n) => !Number.isInteger(n) || n < 0 || n > 0x7fffffff)) {
    throw new Error("touch coordinates, identifier, and pressure must be non-negative 32-bit integers");
  }
  const touch = Buffer.from([
    0x08, ...varint(x),
    0x10, ...varint(y),
    0x18, ...varint(identifier),
    0x20, ...varint(pressure),
  ]);
  return Buffer.from([0x0a, ...varint(touch.length), ...touch]);
}

function decodeGrpcMessage(raw) {
  if (typeof raw !== "string" || !raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function sendEmulatorTouchUnary(client, token, framedPayload, timeoutMs) {
  if (!client || client.destroyed || client.closed) {
    return Promise.resolve({ outcome: "not_delivered", error: new Error("Emulator gRPC connection is not open.") });
  }
  return new Promise((resolve) => {
    let req;
    try {
      req = client.request({
        ":method": "POST",
        ":path": EMULATOR_TOUCH_PATH,
        "content-type": "application/grpc",
        te: "trailers",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      });
    } catch (error) {
      resolve({ outcome: "not_delivered", error });
      return;
    }
    let settled = false;
    let httpStatus = null;
    let grpcStatus = null;
    let grpcMessage = "";
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const readHeaders = (headers) => {
      if (headers[":status"] !== undefined) {
        const status = Number(headers[":status"]);
        if (Number.isInteger(status)) httpStatus = status;
      }
      if (headers["grpc-status"] !== undefined) {
        const status = Number(headers["grpc-status"]);
        if (Number.isInteger(status)) grpcStatus = status;
      }
      if (typeof headers["grpc-message"] === "string" && headers["grpc-message"]) {
        grpcMessage = headers["grpc-message"];
      }
    };
    const classify = (err) => {
      if (grpcStatus === 0 && httpStatus === 200) return { outcome: "ok" };
      if (grpcStatus !== null && GRPC_CONFIRMED_NON_DELIVERY.has(grpcStatus)) {
        const detail = decodeGrpcMessage(grpcMessage) || `gRPC status ${grpcStatus}`;
        return { outcome: "not_delivered", grpcStatus, error: new Error(`Emulator touch rejected: ${detail}`) };
      }
      if (grpcStatus === null && httpStatus !== null && HTTP_CONFIRMED_NON_DELIVERY.has(httpStatus)) {
        return { outcome: "not_delivered", httpStatus, error: new Error(`Emulator touch rejected with HTTP ${httpStatus}.`) };
      }
      if (req.rstCode === http2.constants.NGHTTP2_REFUSED_STREAM) {
        return { outcome: "not_delivered", error: err ?? new Error("Emulator gRPC refused stream.") };
      }
      if (grpcStatus !== null) {
        const detail = decodeGrpcMessage(grpcMessage) || `gRPC status ${grpcStatus}`;
        return { outcome: "ambiguous", grpcStatus, error: new Error(`Emulator touch failed: ${detail}`) };
      }
      return { outcome: "ambiguous", error: err ?? new Error("Emulator touch delivery was uncertain.") };
    };
    const timer = setTimeout(() => {
      try {
        if (!req.closed && !req.destroyed) {
          if (req.id) req.close(http2.constants.NGHTTP2_CANCEL);
          else req.destroy();
        }
      } catch {
        req.destroy();
      }
      finish({ outcome: "ambiguous", error: new Error("Emulator touch request timed out.") });
    }, timeoutMs);
    timer.unref?.();
    req.on("response", readHeaders);
    req.on("trailers", readHeaders);
    req.on("data", () => {});
    req.on("error", (error) => finish(classify(error)));
    req.on("aborted", () => finish(classify(new Error("Emulator touch stream aborted."))));
    req.on("close", () => finish(classify(null)));
    try {
      req.end(framedPayload);
    } catch (error) {
      finish(req.sentHeaders ? { outcome: "ambiguous", error } : { outcome: "not_delivered", error });
    }
  });
}

function releaseOnLiveConn(conn, framedUp, timeoutMs) {
  if (!conn.client || conn.client.destroyed || conn.client.closed || conn.goaway) return Promise.resolve();
  return sendEmulatorTouchUnary(conn.client, conn.token, framedUp, timeoutMs).then(() => {}, () => {});
}

export async function sendEmulatorTouchTap(conn, point, {
  timeoutMs = EMULATOR_TOUCH_TIMEOUT_MS,
  releaseTimeoutMs = EMULATOR_RELEASE_TIMEOUT_MS,
} = {}) {
  if (!conn || conn.touchUnsupported || conn.goaway || !conn.client || conn.client.destroyed || conn.client.closed) {
    return "fallback";
  }
  const framedDown = grpcFrame(encodeEmulatorTouchEvent({ x: point.x, y: point.y, pressure: 1, identifier: 0 }));
  const framedUp = grpcFrame(encodeEmulatorTouchEvent({ x: point.x, y: point.y, pressure: 0, identifier: 0 }));

  const down = await sendEmulatorTouchUnary(conn.client, conn.token, framedDown, timeoutMs);
  if (down.outcome === "not_delivered") {
    if (down.grpcStatus === 7 || down.grpcStatus === 12 || down.grpcStatus === 16) {
      conn.touchUnsupported = true;
    }
    return "fallback";
  }
  if (down.outcome !== "ok") {
    await releaseOnLiveConn(conn, framedUp, releaseTimeoutMs);
    throw down.error;
  }

  const up = await sendEmulatorTouchUnary(conn.client, conn.token, framedUp, timeoutMs);
  if (up.outcome === "ok") return "handled";
  await releaseOnLiveConn(conn, framedUp, releaseTimeoutMs);
  throw up.error;
}

export function createPngFrameParser(onPng, onError) {
  let buf = Buffer.alloc(1 << 20);
  let len = 0;
  let scan = PNG_SIGNATURE.length;
  return (chunk) => {
    if (len + chunk.length > buf.length) {
      const grown = Buffer.alloc(Math.max(buf.length * 2, len + chunk.length));
      buf.copy(grown, 0, 0, len);
      buf = grown;
    }
    chunk.copy(buf, len);
    len += chunk.length;
    for (;;) {
      if (len < PNG_SIGNATURE.length) return;
      if (!buf.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return onError();
      if (scan + 8 > len) return;
      const end = scan + 12 + buf.readUInt32BE(scan);
      if (end > FRAME_MAX_BYTES) return onError();
      if (end > len) return;
      const type = buf.toString("latin1", scan + 4, scan + 8);
      scan = end;
      if (type !== "IEND") continue;
      onPng(Buffer.from(buf.subarray(0, end)));
      buf.copy(buf, 0, end, len);
      len -= end;
      scan = PNG_SIGNATURE.length;
    }
  };
}

export function createJpegFrameParser(onJpeg, onError) {
  let buf = Buffer.alloc(1 << 18);
  let len = 0;
  let pos = 2;
  let inScan = false;
  return (chunk) => {
    if (!chunk.length) return;
    if (len + chunk.length > FRAME_MAX_BYTES * 2) return onError();
    if (len + chunk.length > buf.length) {
      const grown = Buffer.alloc(Math.max(buf.length * 2, len + chunk.length));
      buf.copy(grown, 0, 0, len);
      buf = grown;
    }
    chunk.copy(buf, len);
    len += chunk.length;
    for (;;) {
      if (len < 2) return;
      if (buf[0] !== 0xff || buf[1] !== 0xd8) return onError();
      if (!inScan) {
        if (pos >= len) {
          if (len > FRAME_MAX_BYTES) return onError();
          return;
        }
        if (buf[pos] !== 0xff) return onError();
        let m = pos + 1;
        while (m < len && buf[m] === 0xff) m++;
        if (m >= len) {
          if (len > FRAME_MAX_BYTES) return onError();
          return;
        }
        const marker = buf[m];
        if (marker === 0x00 || marker === 0xd8) return onError();
        if (marker === 0xd9) {
          const end = m + 1;
          if (end > FRAME_MAX_BYTES) return onError();
          onJpeg(Buffer.from(buf.subarray(0, end)));
          buf.copy(buf, 0, end, len);
          len -= end;
          pos = 2;
          inScan = false;
          continue;
        }
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          pos = m + 1;
          continue;
        }
        if (m + 3 > len) {
          if (len > FRAME_MAX_BYTES) return onError();
          return;
        }
        const segLen = buf.readUInt16BE(m + 1);
        if (segLen < 2) return onError();
        const nextPos = m + 1 + segLen;
        if (nextPos > FRAME_MAX_BYTES) return onError();
        if (nextPos > len) return;
        pos = nextPos;
        if (marker === 0xda) inScan = true;
      } else {
        const ff = buf.subarray(0, len).indexOf(0xff, pos);
        if (ff === -1) {
          pos = len;
          if (len > FRAME_MAX_BYTES) return onError();
          return;
        }
        let m = ff + 1;
        while (m < len && buf[m] === 0xff) m++;
        if (m >= len) {
          pos = ff;
          if (len > FRAME_MAX_BYTES) return onError();
          return;
        }
        const marker = buf[m];
        if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          pos = m + 1;
          continue;
        }
        if (marker === 0xd8) return onError();
        if (marker === 0xd9) {
          const end = m + 1;
          if (end > FRAME_MAX_BYTES) return onError();
          onJpeg(Buffer.from(buf.subarray(0, end)));
          buf.copy(buf, 0, end, len);
          len -= end;
          pos = 2;
          inScan = false;
          continue;
        }
        inScan = false;
        pos = ff;
      }
    }
  };
}

export function createH264PacketParser(onPayload, onError) {
  let pending = Buffer.alloc(0);
  let config = null;
  let started = false;
  return (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length >= PACKET_HEADER_BYTES) {
      const flags = pending.readBigUInt64BE(0);
      const length = pending.readUInt32BE(8);
      if (length > MAX_PACKET_BYTES) return onError();
      if (pending.length < PACKET_HEADER_BYTES + length) return;
      const payload = pending.subarray(PACKET_HEADER_BYTES, PACKET_HEADER_BYTES + length);
      pending = pending.subarray(PACKET_HEADER_BYTES + length);
      if (!length) continue;
      if (length < 5 || payload[0] !== 0 || payload[1] !== 0 || !(payload[2] === 1 || (payload[2] === 0 && payload[3] === 1))) {
        return onError();
      }
      if (flags & CONFIG_FLAG) {
        config = Buffer.from(payload);
        if (started) onPayload(config, false);
        continue;
      }
      if (!started) {
        if (!config || !(flags & KEY_FRAME_FLAG)) continue;
        started = true;
        onPayload(config, false);
      }
      onPayload(Buffer.concat([payload, ACCESS_UNIT_DELIMITER]), true);
    }
  };
}

function findEmulatorGrpc(serial) {
  const consolePort = /^emulator-(\d+)$/.exec(serial ?? "")?.[1];
  if (!consolePort) return null;
  const dirs = [
    join(homedir(), "Library/Caches/TemporaryItems/avd/running"),
    process.env.XDG_RUNTIME_DIR && join(process.env.XDG_RUNTIME_DIR, "avd/running"),
    process.env.ANDROID_EMULATOR_HOME && join(process.env.ANDROID_EMULATOR_HOME, "avd/running"),
    join(homedir(), ".android/avd/running"),
  ].filter(Boolean);
  for (const dir of dirs) {
    let names = [];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".ini"));
    } catch {
      continue;
    }
    for (const name of names) {
      let text = "";
      try {
        text = readFileSync(join(dir, name), "utf8");
      } catch {
        continue;
      }
      const ini = Object.fromEntries(
        text.split("\n").map((l) => l.trim().split("=")).filter((kv) => kv.length >= 2).map(([k, ...v]) => [k, v.join("=")]),
      );
      if (ini["port.serial"] === consolePort && /^\d+$/.test(ini["grpc.port"] ?? "")) {
        return { port: ini["grpc.port"], token: ini["grpc.token"] };
      }
    }
  }
  return null;
}

function connectWithRetry(host, port, signal) {
  return new Promise((resolve) => {
    let socket = null;
    let retry = null;
    const giveUp = () => {
      clearTimeout(retry);
      clearTimeout(deadline);
      signal.removeEventListener("abort", giveUp);
      socket?.destroy();
      resolve(null);
    };
    const deadline = setTimeout(giveUp, CONNECT_MS);
    const attempt = () => {
      socket = net.connect({ host, port });
      socket.once("connect", () => {
        clearTimeout(deadline);
        signal.removeEventListener("abort", giveUp);
        socket.removeAllListeners("error");
        resolve(socket);
      });
      socket.once("error", () => {
        socket.destroy();
        retry = setTimeout(attempt, CONNECT_RETRY_MS);
      });
    };
    if (signal.aborted) return giveUp();
    signal.addEventListener("abort", giveUp);
    attempt();
  });
}

function stopDecoder(child) {
  if (!child) return;
  try {
    child.stdin?.destroy();
  } catch {}
  try {
    child.stdout?.destroy();
  } catch {}
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const force = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {}
    }
  }, DECODER_KILL_MS);
  force.unref?.();
  child.once?.("exit", () => clearTimeout(force));
}

function isExecutableFile(candidate) {
  try {
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveFfmpegPath(env = process.env) {
  const pathEnv = env?.PATH;
  if (typeof pathEnv !== "string" || !pathEnv) return null;
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, "ffmpeg");
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function hasAnnexBStartCode(payload) {
  if (!payload || payload.byteLength < 4) return false;
  if (payload.byteLength >= 5 && payload[0] === 0 && payload[1] === 0 && payload[2] === 0 && payload[3] === 1) {
    return true;
  }
  return payload[0] === 0 && payload[1] === 0 && payload[2] === 1;
}

export function hasAnnexBParameterSet(payload) {
  if (!payload) return false;
  let i = 0;
  while (i + 3 < payload.byteLength) {
    if (
      i + 4 < payload.byteLength
      && payload[i] === 0 && payload[i + 1] === 0 && payload[i + 2] === 0 && payload[i + 3] === 1
    ) {
      const nalType = payload[i + 4] & 0x1f;
      if (nalType === 7 || nalType === 8) return true;
      i += 4;
      continue;
    }
    if (payload[i] === 0 && payload[i + 1] === 0 && payload[i + 2] === 1) {
      const nalType = payload[i + 3] & 0x1f;
      if (nalType === 7 || nalType === 8) return true;
      i += 3;
      continue;
    }
    i += 1;
  }
  return false;
}

export function parseCloudRelayPackets(bytes) {
  if (!bytes || bytes.byteLength < PACKET_HEADER_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  let offset = 0;
  while (offset < bytes.byteLength) {
    if (offset + PACKET_HEADER_BYTES > bytes.byteLength) return null;
    const flags = view.getBigUint64(offset, false);
    const length = view.getUint32(offset + 8, false);
    if (length > MAX_PACKET_BYTES) return null;
    const payloadStart = offset + PACKET_HEADER_BYTES;
    const payloadEnd = payloadStart + length;
    if (payloadEnd > bytes.byteLength) return null;
    const payload = bytes.subarray(payloadStart, payloadEnd);
    const isControl = (flags & CONTROL_FLAG) !== 0n;
    const isAudio = !isControl && (flags & AUDIO_FLAG) !== 0n;
    const isConfig = !isControl && !isAudio && (flags & CONFIG_FLAG) !== 0n;
    const isKeyframe = !isControl && !isAudio && (flags & KEY_FRAME_FLAG) !== 0n;
    if (isControl) {
      out.push({ kind: "control", payload, text: UTF8_DECODER.decode(payload) });
    } else if (isAudio) {
      out.push({ kind: "audio", payload });
    } else if (isConfig && !isKeyframe) {
      out.push({ kind: "config", payload });
    } else {
      out.push({ kind: "video", keyframe: isKeyframe, hasConfig: isConfig, payload });
    }
    offset = payloadEnd;
  }
  return out;
}

export function createCloudRelayH264Feeder({ onPayload, onControl, onMalformed }) {
  let config = null;
  let started = false;

  const reset = () => {
    config = null;
    started = false;
  };

  const push = (bytes) => {
    const packets = parseCloudRelayPackets(bytes);
    if (packets === null) {
      onMalformed?.();
      return;
    }
    for (const packet of packets) {
      if (packet.kind === "control") {
        if (!packet.text) continue;
        try {
          const parsed = JSON.parse(packet.text);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const action = typeof parsed.action === "string"
              ? parsed.action
              : typeof parsed.type === "string"
                ? parsed.type
                : "";
            if (action === "video_stopped" || (action === "live_locked" && parsed.reason !== "secret_hidden")) {
              reset();
            }
            if (action) onControl?.(action, parsed);
          }
        } catch {}
        continue;
      }
      if (packet.kind === "audio") continue;
      if (packet.kind === "config") {
        if (packet.payload.byteLength === 0) continue;
        if (!hasAnnexBStartCode(packet.payload)) {
          onMalformed?.();
          return;
        }
        config = Buffer.from(packet.payload);
        if (started) onPayload(config, false);
        continue;
      }
      if (packet.payload.byteLength === 0) continue;
      if (!hasAnnexBStartCode(packet.payload)) {
        onMalformed?.();
        return;
      }
      const inlineParamSets = packet.hasConfig || hasAnnexBParameterSet(packet.payload);
      if (!started) {
        if (!packet.keyframe) continue;
        if (!config && !inlineParamSets) continue;
        started = true;
        if (config && !inlineParamSets) {
          onPayload(config, false);
        }
      }
      onPayload(Buffer.concat([Buffer.from(packet.payload), ACCESS_UNIT_DELIMITER]), true);
    }
  };

  return { push, reset };
}

function sleepAbortable(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener("abort", done, { once: true });
  });
}

function formatCloudCloseReason(reason) {
  switch (reason) {
    case "device_moved":
      return "Phone moved to another workspace. Reload to reconnect.";
    case "device_resetting":
      return "Cloud phone is resetting. Reload once it is back online.";
    case "live_view_refused":
    case "revoked":
    case "live_view_revoked":
      return "Live video session was closed by the server.";
    case "ticket_unsupported_version":
      return "Live video stream version is not supported by the server.";
    case "ticket_invalid":
    case "ticket_malformed":
      return "Live video authentication was rejected.";
    default:
      return null;
  }
}

export class CloudFrameStream {
  constructor(target, {
    credentials,
    onFrame,
    onGeometry,
    onStatus,
    onMeta,
    onDecoderUnavailable = null,
    preferPng = false,
    env = process.env,
    ffmpegPath,
    spawnImpl = spawn,
    WebSocketImpl = globalThis.WebSocket,
    mintTicketImpl = mintCloudStreamTicket,
    fetchImpl,
    firstFrameTimeoutMs = CLOUD_FIRST_FRAME_MS,
    decoderStallMs = DECODER_STALL_MS,
    reconnectBaseMs = CLOUD_RECONNECT_BASE_MS,
    reconnectMaxMs = CLOUD_RECONNECT_MAX_MS,
    maxReconnectAttempts = CLOUD_MAX_RECONNECT_ATTEMPTS,
  }) {
    this.target = target;
    this.credentials = credentials;
    this.onFrame = onFrame;
    this.onGeometry = onGeometry;
    this.onStatus = onStatus;
    this.onMeta = onMeta;
    this.onDecoderUnavailable = onDecoderUnavailable;
    this.preferPng = Boolean(preferPng);
    this.env = env;
    this.ffmpegPath = ffmpegPath !== undefined ? ffmpegPath : resolveFfmpegPath(env);
    this.spawnImpl = spawnImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.mintTicketImpl = mintTicketImpl;
    this.fetchImpl = fetchImpl;
    this.firstFrameTimeoutMs = firstFrameTimeoutMs;
    this.decoderStallMs = decoderStallMs;
    this.reconnectBaseMs = reconnectBaseMs;
    this.reconnectMaxMs = reconnectMaxMs;
    this.maxReconnectAttempts = maxReconnectAttempts;

    this.running = false;
    this.stopping = false;
    this.abortController = new AbortController();
    this.loopPromise = null;
    this.activeWs = null;
    this.liveChildren = new Set();
    this.geometrySeq = 0;
    this.frameSeq = 0;
    this.decoderGen = 0;
    this.activeDecoder = null;
  }

  start() {
    if (this.running || this.stopping) return;
    this.running = true;
    this.loopPromise = this.run().catch(() => {}).finally(() => {
      this.running = false;
    });
  }

  trackChild(child) {
    this.liveChildren.add(child);
    const untrack = () => {
      this.liveChildren.delete(child);
    };
    child.once?.("exit", untrack);
    child.once?.("close", untrack);
  }

  async waitForChildrenExit(timeoutMs = DECODER_KILL_MS + 300) {
    const remaining = Array.from(this.liveChildren).filter(
      (child) => child.exitCode === null && child.signalCode === null,
    );
    if (remaining.length === 0) return;
    await Promise.race([
      Promise.all(
        remaining.map(
          (child) =>
            new Promise((resolve) => {
              if (child.exitCode !== null || child.signalCode !== null) return resolve();
              child.once?.("exit", resolve);
              child.once?.("close", resolve);
            }),
        ),
      ),
      sleep(timeoutMs),
    ]);
    for (const child of this.liveChildren) {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {}
      }
    }
  }

  async stop() {
    this.stopping = true;
    this.abortController.abort();
    const ws = this.activeWs;
    this.activeWs = null;
    if (ws) {
      try {
        ws.close();
      } catch {}
    }
    this.decoderGen++;
    if (this.activeDecoder) {
      stopDecoder(this.activeDecoder.child);
      this.activeDecoder = null;
    }
    for (const child of this.liveChildren) {
      stopDecoder(child);
    }
    if (this.loopPromise) {
      await Promise.race([this.loopPromise, sleep(2_000)]);
    }
    await this.waitForChildrenExit();
  }

  async run() {
    const signal = this.abortController.signal;
    if (!this.ffmpegPath) {
      if (typeof this.onDecoderUnavailable === "function") {
        this.onDecoderUnavailable();
        return;
      }
      this.onStatus?.(
        "error",
        "ffmpeg is required for Lusor Cloud live video. Install ffmpeg (e.g. brew install ffmpeg) and reload.",
      );
      return;
    }
    if (typeof this.WebSocketImpl !== "function") {
      this.onStatus?.("error", "Node.js 22+ WebSocket support is required for Lusor Cloud live video.");
      return;
    }

    let attempts = 0;
    while (!this.stopping && !signal.aborted) {
      this.onStatus?.("connecting", attempts === 0 ? `Connecting to ${this.target.name}...` : `Reconnecting to ${this.target.name}...`);
      let minted;
      try {
        minted = await this.mintTicketImpl({
          deviceId: this.target.id,
          apiKey: this.credentials?.apiKey,
          apiUrl: this.credentials?.apiUrl,
          signal,
          ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
        });
      } catch (error) {
        if (this.stopping || signal.aborted) return;
        const msg = formatLusorError(error, [this.credentials?.apiKey]);
        const status = error?.status;
        if (status === 401 || status === 402 || status === 403 || status === 404 || status === 409 || error instanceof LusorRefusal) {
          this.onGeometry?.({ geometry: null, geometrySeq: null });
          this.onStatus?.("error", msg);
          return;
        }
        attempts++;
        if (attempts > this.maxReconnectAttempts) {
          this.onGeometry?.({ geometry: null, geometrySeq: null });
          this.onStatus?.("error", msg);
          return;
        }
        const delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** (attempts - 1));
        await sleepAbortable(delay, signal);
        continue;
      }

      if (this.stopping || signal.aborted) return;
      this.onMeta?.({
        workspaceId: minted.workspaceId,
        watchOnly: minted.watchOnly,
        viewerId: minted.viewerId,
      });

      const outcome = await this.runSocketSession(minted, signal);
      this.onGeometry?.({ geometry: null, geometrySeq: null });
      if (this.stopping || signal.aborted) return;

      if (outcome.decoderUnavailable && typeof this.onDecoderUnavailable === "function") {
        this.onDecoderUnavailable();
        return;
      }

      if (outcome.fatal) {
        this.onStatus?.("error", outcome.message || "Cloud live video stopped.");
        return;
      }

      if (outcome.streamed) {
        attempts = 0;
      }
      attempts++;
      if (attempts > this.maxReconnectAttempts) {
        this.onStatus?.("error", outcome.message || "Cloud live video disconnected. Reload to reconnect.");
        return;
      }
      const delay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * 2 ** (attempts - 1));
      this.onStatus?.("connecting", `Reconnecting to ${this.target.name}...`);
      await sleepAbortable(delay, signal);
    }
  }

  runSocketSession(minted, signal) {
    const wsEndpoint = `${minted.wsUrl}/v1/workspaces/${encodeURIComponent(minted.workspaceId)}/devices/${encodeURIComponent(this.target.id)}/stream`;
    const secrets = [this.credentials?.apiKey, minted.ticket];
    const redact = (text) => sanitizeCloudText(text, secrets);

    return new Promise((resolve) => {
      let settled = false;
      let streamed = false;
      let sawLiveStart = false;
      let locked = false;
      let suspendedForReset = false;
      let currentGeometry = null;
      let activeGeometrySeq = null;
      let ws = null;
      let firstFrameTimer = null;
      let watchTimer = null;

      const suspendDecoder = () => {
        this.decoderGen++;
        const prev = this.activeDecoder;
        this.activeDecoder = null;
        if (prev) stopDecoder(prev.child);
      };

      const finish = (outcome) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        clearTimeout(firstFrameTimer);
        clearInterval(watchTimer);
        suspendDecoder();
        if (this.activeWs === ws) this.activeWs = null;
        if (ws) {
          try {
            ws.onopen = null;
            ws.onmessage = null;
            ws.onerror = null;
            ws.onclose = null;
            ws.close();
          } catch {}
          ws = null;
        }
        resolve({ streamed, ...outcome });
      };

      const onAbort = () => finish({ fatal: false, message: "" });
      if (signal.aborted || this.stopping) {
        finish({ fatal: false, message: "" });
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });

      const resetFirstFrameTimer = () => {
        clearTimeout(firstFrameTimer);
        if (settled || locked || !(this.firstFrameTimeoutMs > 0)) return;
        firstFrameTimer = setTimeout(() => {
          if (!settled && !locked && !streamed) {
            finish({ fatal: false, message: "Timed out waiting for Cloud video frames." });
          }
        }, this.firstFrameTimeoutMs);
        firstFrameTimer.unref?.();
      };

      const ensureDecoder = () => {
        if (settled || this.stopping || signal.aborted) return null;
        if (this.activeDecoder) return this.activeDecoder;
        const gen = ++this.decoderGen;
        const boundGeometry = currentGeometry ? { ...currentGeometry } : null;
        const boundGeometrySeq = activeGeometrySeq;
        let child;
        try {
          child = this.spawnImpl(this.ffmpegPath, decoderArgs(this.preferPng), {
            stdio: ["pipe", "pipe", "ignore"],
            env: sanitizedChildEnv(this.env),
          });
        } catch (error) {
          if (error?.code === "ENOENT") {
            finish({
              fatal: true,
              decoderUnavailable: true,
              message: "ffmpeg is required for Lusor Cloud live video. Install ffmpeg (e.g. brew install ffmpeg) and reload.",
            });
          } else {
            finish({ fatal: false, message: redact(`Could not start video decoder: ${error?.message ?? error}`) });
          }
          return null;
        }
        this.trackChild(child);
        const state = {
          gen,
          child,
          geometry: boundGeometry,
          geometrySeq: boundGeometrySeq,
          unanswered: 0,
          unansweredSince: 0,
        };
        this.activeDecoder = state;

        child.on("error", (error) => {
          if (settled || this.decoderGen !== gen) return;
          if (error?.code === "ENOENT") {
            finish({
              fatal: true,
              decoderUnavailable: true,
              message: "ffmpeg is required for Lusor Cloud live video. Install ffmpeg (e.g. brew install ffmpeg) and reload.",
            });
            return;
          }
          finish({ fatal: false, message: redact(`Cloud video decoder error: ${error?.message ?? error}`) });
        });
        child.on("exit", () => {
          if (settled || this.decoderGen !== gen) return;
          finish({ fatal: false, message: "Cloud video decoder exited." });
        });
        child.stdin?.on("error", () => {
          if (settled || this.decoderGen !== gen) return;
          finish({ fatal: false, message: "Cloud video decoder pipe closed." });
        });

        const onDecoded = (frame) => {
          if (settled || this.stopping || signal.aborted || this.decoderGen !== gen || locked) return;
          if (!(this.preferPng ? isPng(frame) : isJpeg(frame))) return;
          const dims = imageSize(frame);
          if (!dims) return;
          if (!streamed) {
            streamed = true;
            clearTimeout(firstFrameTimer);
          }
          state.unanswered = 0;
          state.unansweredSince = 0;
          const frameSeq = ++this.frameSeq;
          this.onFrame?.({
            bytes: frame,
            dims,
            frameSeq,
            geometry: state.geometry,
            geometrySeq: state.geometrySeq,
          });
        };

        const parser = this.preferPng
          ? createPngFrameParser(onDecoded, () => {
            if (!settled && this.decoderGen === gen) {
              finish({ fatal: false, message: "Cloud video decoder produced corrupt PNG output." });
            }
          })
          : createJpegFrameParser(onDecoded, () => {
            if (!settled && this.decoderGen === gen) {
              finish({ fatal: false, message: "Cloud video decoder produced corrupt JPEG output." });
            }
          });
        child.stdout?.on("data", parser);
        return state;
      };

      const clearAndResetEncoder = (nextStatus, nextMessage) => {
        sawLiveStart = false;
        suspendedForReset = true;
        currentGeometry = null;
        activeGeometrySeq = null;
        suspendDecoder();
        feeder.reset();
        this.onGeometry?.({ geometry: null, geometrySeq: null });
        if (nextStatus) this.onStatus?.(nextStatus, nextMessage ?? "");
      };

      const handleControl = (action, message) => {
        if (settled || this.stopping || signal.aborted) return;
        if (action === "live_locked") {
          if (message.reason === "secret_hidden") return;
          locked = true;
          clearTimeout(firstFrameTimer);
          clearAndResetEncoder("waiting", "Phone screen is locked. Unlock it to resume live video.");
          return;
        }
        if (action === "live_unlocked") {
          if (!locked) return;
          locked = false;
          if (!streamed) resetFirstFrameTimer();
          this.onStatus?.("connecting", "Phone unlocked. Resuming live video...");
          return;
        }
        if (action === "live_unavailable") {
          const reason = typeof message.reason === "string" && message.reason ? ` (${message.reason})` : "";
          finish({
            fatal: false,
            message: redact(`Cloud video stream is unavailable${reason}.`),
          });
          return;
        }
        if (action === "video_stopped") {
          clearAndResetEncoder(
            locked ? null : "connecting",
            locked ? "" : "Video stream paused. Waiting for phone...",
          );
          return;
        }
        if (action === "live_start" || action === "video_format") {
          if (locked) return;
          const nextGeo = parseCloudDisplayGeometry(message);
          const isHandoff = action === "live_start" && sawLiveStart;
          if (action === "live_start") sawLiveStart = true;

          if (!nextGeo) {
            suspendedForReset = true;
            currentGeometry = null;
            activeGeometrySeq = null;
            suspendDecoder();
            feeder.reset();
            this.onGeometry?.({ geometry: null, geometrySeq: null });
            return;
          }

          const wasSuspended = suspendedForReset;
          suspendedForReset = false;
          const geoChanged = !cloudGeometryEqual(currentGeometry, nextGeo);
          if (geoChanged || isHandoff) {
            const hadPrior = currentGeometry !== null || this.activeDecoder !== null || isHandoff || wasSuspended;
            currentGeometry = nextGeo;
            this.geometrySeq += 1;
            activeGeometrySeq = this.geometrySeq;
            if (hadPrior) {
              suspendDecoder();
              feeder.reset();
            }
            this.onGeometry?.({ geometry: nextGeo, geometrySeq: activeGeometrySeq });
          }
        }
      };

      const feeder = createCloudRelayH264Feeder({
        onPayload: (payload, isPicture) => {
          if (settled || this.stopping || signal.aborted || locked || suspendedForReset) return;
          const dec = ensureDecoder();
          if (!dec || !dec.child.stdin || dec.child.stdin.destroyed) return;
          if ((dec.child.stdin.writableLength ?? 0) > MAX_DECODER_BACKLOG) {
            suspendDecoder();
            feeder.reset();
            return;
          }
          if (isPicture) {
            if (dec.unanswered === 0) dec.unansweredSince = Date.now();
            dec.unanswered += 1;
          }
          try {
            dec.child.stdin.write(payload);
          } catch {
            if (!settled && this.decoderGen === dec.gen) {
              finish({ fatal: false, message: "Cloud video decoder write failed." });
            }
          }
        },
        onControl: handleControl,
        onMalformed: () => {
          if (!settled) {
            finish({ fatal: false, message: "Malformed Cloud video packet received." });
          }
        },
      });

      watchTimer = setInterval(() => {
        if (settled || this.stopping || signal.aborted) {
          finish({ fatal: false, message: "" });
          return;
        }
        const dec = this.activeDecoder;
        if (dec && dec.unanswered >= 2 && Date.now() - dec.unansweredSince > this.decoderStallMs) {
          finish({ fatal: false, message: "Cloud video decoder stalled." });
        }
      }, 500);
      watchTimer.unref?.();

      resetFirstFrameTimer();

      try {
        ws = new this.WebSocketImpl(wsEndpoint);
      } catch (error) {
        finish({ fatal: false, message: redact(`Could not open Cloud video socket: ${error?.message ?? error}`) });
        return;
      }
      this.activeWs = ws;
      ws.binaryType = "arraybuffer";

      let blobQueue = Promise.resolve();
      const handleBinary = (bytes) => {
        if (settled || this.stopping || signal.aborted) return;
        feeder.push(bytes);
      };

      ws.onopen = () => {
        if (settled || this.stopping || signal.aborted || !ws) return;
        try {
          ws.send(JSON.stringify({ type: "auth", ticket: minted.ticket }));
        } catch (error) {
          finish({ fatal: false, message: redact(`Could not authenticate Cloud video socket: ${error?.message ?? error}`) });
        }
      };

      ws.onmessage = (event) => {
        if (settled || this.stopping || signal.aborted) return;
        const data = event?.data;
        if (typeof data === "string") {
          try {
            const parsed = JSON.parse(data);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              const action = typeof parsed.action === "string"
                ? parsed.action
                : typeof parsed.type === "string"
                  ? parsed.type
                  : "";
              if (action) handleControl(action, parsed);
            }
          } catch {}
          return;
        }
        if (data instanceof ArrayBuffer) {
          handleBinary(new Uint8Array(data));
        } else if (ArrayBuffer.isView(data)) {
          handleBinary(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        } else if (data && typeof data.arrayBuffer === "function") {
          blobQueue = blobQueue
            .then(() => data.arrayBuffer())
            .then((ab) => handleBinary(new Uint8Array(ab)))
            .catch(() => {});
        }
      };

      ws.onerror = () => {
        if (settled) return;
        finish({ fatal: false, message: "Cloud video WebSocket connection error." });
      };

      ws.onclose = (event) => {
        if (settled) return;
        const reason = typeof event?.reason === "string" ? event.reason.trim() : "";
        const friendly = formatCloudCloseReason(reason);
        const fatal = TERMINAL_WS_CLOSE_REASONS.has(reason);
        finish({
          fatal,
          message: friendly ?? (reason ? redact(`Cloud video closed (${reason}).`) : "Cloud video connection closed."),
        });
      };
    });
  }
}

export class FrameProducer {
  constructor(target, { onFrame, onStatus, preferPng = false }) {
    this.target = target;
    this.onFrame = onFrame;
    this.onStatus = onStatus;
    this.preferPng = Boolean(preferPng);
    this.running = false;
    this.stopping = false;
    this.noDecoder = false;
    this.ownedCapture = null;
    this.starting = null;
    this.releasing = Promise.resolve();
    this.teardown = null;
    this.decoder = null;
    this.loopPromise = null;
    this.emulatorGrpc = null;
  }

  async tryEmulatorTap(x, y, physicalSize) {
    if (this.stopping) return "fallback";
    const conn = this.emulatorGrpc;
    if (!conn || conn.touchUnsupported || conn.folded || conn.display !== 0 || conn.goaway) {
      return "fallback";
    }
    const point = mapEmulatorTouchPoint(x, y, physicalSize, conn.rotation, conn.frameSize);
    if (!point) return "fallback";
    return sendEmulatorTouchTap(conn, point);
  }

  start() {
    if (this.running || this.stopping) return;
    this.running = true;
    this.loopPromise = this.run().catch(() => {}).finally(() => {
      this.running = false;
    });
  }

  async stop() {
    this.stopping = true;
    this.teardown?.();
    if (this.starting) await Promise.race([this.starting, sleep(START_SETTLE_MS)]);
    await this.releaseCapture();
    if (this.loopPromise) await Promise.race([this.loopPromise, sleep(2_000)]);
    this.decoder?.kill("SIGKILL");
  }

  captureOnce() {
    if (this.target.route === "adb") return this.screencap();
    if (this.target.route === "wda") return this.wdaShot();
    return Promise.resolve(null);
  }

  screencap() {
    return new Promise((resolve) => {
      execFile(
        this.target.adb,
        ["-s", this.target.serial, "exec-out", "screencap", "-p"],
        { encoding: "buffer", maxBuffer: FRAME_MAX_BYTES, timeout: SHOT_MS, env: sanitizedChildEnv() },
        (error, stdout) => resolve(!error && isPng(stdout) ? stdout : null),
      );
    });
  }

  wdaShot() {
    const url = new URL(`${this.target.url}/vision/screenshot`);
    return new Promise((resolve) => {
      const request = (url.protocol === "https:" ? https : http).get(url, { agent: false, timeout: SHOT_MS }, (response) => {
        const parts = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > FRAME_MAX_BYTES) request.destroy();
          else parts.push(chunk);
        });
        response.on("end", () => {
          const png = Buffer.concat(parts);
          resolve(response.statusCode === 200 && isPng(png) ? png : null);
        });
        response.on("error", () => resolve(null));
      });
      request.on("timeout", () => request.destroy());
      request.on("error", () => resolve(null));
    });
  }

  wdaCall(method, path, body, ms) {
    const url = new URL(`${this.target.url}${path}`);
    const payload = body ? JSON.stringify(body) : null;
    const headers = payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {};
    return new Promise((resolve) => {
      const request = (url.protocol === "https:" ? https : http).request(url, { method, agent: false, headers }, (response) => {
        const parts = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > WDA_REPLY_BYTES) request.destroy();
          else parts.push(chunk);
        });
        response.on("end", () => {
          let value = null;
          try {
            value = JSON.parse(Buffer.concat(parts).toString("utf8"))?.value ?? null;
          } catch {}
          const ok = response.statusCode >= 200 && response.statusCode < 300 && value !== null && typeof value === "object" && !value.error;
          resolve({ status: response.statusCode, value: ok ? value : null });
        });
        response.on("close", () => resolve({ status: 0, value: null }));
      });
      const timer = setTimeout(() => request.destroy(), ms);
      request.on("close", () => clearTimeout(timer));
      request.on("error", () => resolve({ status: 0, value: null }));
      request.end(payload ?? undefined);
    });
  }

  releaseCapture() {
    const session = this.ownedCapture;
    if (!session) return this.releasing;
    this.ownedCapture = null;
    this.releasing = this.wdaCall("GET", "/stream/screenshot", null, WDA_STATUS_MS).then((status) =>
      status.value?.state === "capturing" && status.value.sessionId === session
        ? this.wdaCall("POST", "/stream/screenshot/stop", {}, WDA_STOP_MS)
        : null);
    return this.releasing;
  }

  emulatorStream() {
    const grpc = findEmulatorGrpc(this.target.serial);
    if (!grpc) return Promise.resolve(false);
    return new Promise((resolve) => {
      let streamed = false;
      let settled = false;
      let goaway = false;
      let call = null;
      const client = http2.connect(`http://127.0.0.1:${grpc.port}`);
      const finish = () => {
        if (settled) return;
        settled = true;
        if (this.emulatorGrpc?.client === client) this.emulatorGrpc = null;
        clearTimeout(firstFrame);
        clearInterval(watch);
        if (call) {
          try {
            if (!call.closed && !call.destroyed) {
              if (call.id) call.close(http2.constants.NGHTTP2_CANCEL);
              else call.destroy();
            }
          } catch {
            call.destroy();
          }
        }
        if (!client.destroyed) {
          client.close();
          const forceDestroy = setTimeout(() => {
            if (!client.destroyed) client.destroy();
          }, 50);
          forceDestroy.unref?.();
        }
        if (this.teardown === finish) this.teardown = null;
        resolve(streamed);
      };
      this.teardown = finish;
      const firstFrame = setTimeout(finish, FIRST_FRAME_MS);
      const watch = setInterval(() => {
        if (this.stopping) finish();
      }, 250);
      client.on("goaway", () => {
        goaway = true;
        if (this.emulatorGrpc?.client === client) {
          this.emulatorGrpc.goaway = true;
          this.emulatorGrpc = null;
        }
      });
      client.on("error", finish);
      client.on("close", finish);
      if (this.stopping) {
        finish();
        return;
      }
      call = client.request({
        ":method": "POST",
        ":path": "/android.emulation.control.EmulatorController/streamScreenshot",
        "content-type": "application/grpc",
        te: "trailers",
        ...(grpc.token ? { authorization: `Bearer ${grpc.token}` } : {}),
      });
      const format = Buffer.from([0x08, 0x00, 0x18, ...varint(EMULATOR_WIDTH), 0x20, ...varint(EMULATOR_WIDTH * 4)]);
      call.end(grpcFrame(format));
      let pending = Buffer.alloc(0);
      call.on("data", (chunk) => {
        if (settled) return;
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= 5) {
          const length = pending.readUInt32BE(1);
          if (length > FRAME_MAX_BYTES + 1024) {
            finish();
            return;
          }
          if (pending.length < 5 + length) break;
          const frame = extractEmulatorFrame(pending.subarray(5, 5 + length));
          pending = pending.subarray(5 + length);
          if (frame && isPng(frame.image)) {
            const png = Buffer.from(frame.image);
            const dims = imageSize(png);
            if (!streamed) {
              streamed = true;
              clearTimeout(firstFrame);
            }
            if (!settled && !goaway && !client.destroyed && !client.closed) {
              if (!this.emulatorGrpc || this.emulatorGrpc.client !== client) {
                this.emulatorGrpc = {
                  client,
                  token: grpc.token,
                  rotation: frame.rotation,
                  display: frame.display,
                  folded: frame.folded,
                  frameSize: dims,
                  touchUnsupported: false,
                  goaway: false,
                };
              } else {
                this.emulatorGrpc.rotation = frame.rotation;
                this.emulatorGrpc.display = frame.display;
                this.emulatorGrpc.folded = frame.folded;
                this.emulatorGrpc.frameSize = dims;
              }
            }
            this.onFrame(png);
          }
        }
      });
      call.on("close", finish);
      call.on("error", finish);
    });
  }

  async h264Preview(port, silentMs) {
    const host = new URL(this.target.url).hostname.replace(/^\[|\]$/g, "");
    const child = spawn("ffmpeg", decoderArgs(this.preferPng), {
      stdio: ["pipe", "pipe", "ignore"],
      env: sanitizedChildEnv(),
    });
    this.decoder = child;
    const abort = new AbortController();
    let streamed = false;
    let settled = false;
    let stopped = null;
    let tcp = null;
    let lastData = 0;
    let unanswered = 0;
    let unansweredSince = 0;
    let ended;
    const done = new Promise((resolve) => (ended = resolve));
    const finish = () => {
      if (!settled) {
        settled = true;
        abort.abort();
        clearTimeout(firstFrame);
        clearInterval(watch);
        tcp?.destroy();
        stopDecoder(child);
        ended();
      }
      stopped ??= this.releaseCapture();
      return stopped;
    };
    this.teardown = finish;
    const firstFrame = setTimeout(finish, FIRST_FRAME_MS);
    const watch = setInterval(() => {
      const now = Date.now();
      const stalled = unanswered >= 2 && now - unansweredSince > DECODER_STALL_MS;
      const silent = streamed && silentMs && now - lastData > silentMs;
      if (this.stopping || stalled || silent) finish();
    }, 500);
    child.on("error", (error) => {
      if (error.code === "ENOENT") this.noDecoder = true;
      finish();
    });
    child.on("exit", finish);
    child.stdin.on("error", finish);
    const onDecodedFrame = (frame) => {
      if (settled || !(this.preferPng ? isPng(frame) : isJpeg(frame))) return;
      if (!streamed) {
        streamed = true;
        clearTimeout(firstFrame);
      }
      unanswered = 0;
      this.onFrame(frame);
    };
    child.stdout.on(
      "data",
      this.preferPng
        ? createPngFrameParser(onDecodedFrame, finish)
        : createJpegFrameParser(onDecodedFrame, finish),
    );
    const feed = (payload, picture) => {
      if (settled) return;
      if (child.stdin.writableLength > MAX_DECODER_BACKLOG) {
        finish();
        return;
      }
      if (picture && !unanswered++) unansweredSince = Date.now();
      if (!child.stdin.write(payload) && !tcp.isPaused()) {
        tcp.pause();
        child.stdin.once("drain", () => {
          if (!settled && tcp && !tcp.destroyed) tcp.resume();
        });
      }
    };
    tcp = await connectWithRetry(host, port, abort.signal);
    if (!tcp || settled) {
      tcp?.destroy();
      finish();
    } else {
      const packets = createH264PacketParser(feed, finish);
      lastData = Date.now();
      tcp.setNoDelay(true);
      tcp.on("data", (chunk) => {
        lastData = Date.now();
        packets(chunk);
      });
      tcp.on("error", finish);
      tcp.on("close", finish);
    }
    await done;
    await finish();
    if (this.teardown === finish) this.teardown = null;
    if (this.decoder === child) this.decoder = null;
    return streamed;
  }

  async wdaH264Stream() {
    if (this.noDecoder || this.stopping) return false;
    const broadcast = await this.wdaCall("GET", "/stream", null, WDA_STATUS_MS);
    if (broadcast.value?.state === "broadcasting" && !this.stopping && (await this.h264Preview(BROADCAST_VIDEO_PORT, 0))) {
      return true;
    }
    if (this.stopping) return false;
    const shot = await this.wdaCall("GET", "/stream/screenshot", null, WDA_STATUS_MS);
    if (shot.value?.state === "capturing") {
      return !this.stopping && this.h264Preview(SCREENSHOT_VIDEO_PORT, SCREENSHOT_SILENT_MS);
    }
    if (shot.value?.state !== "idle" || this.stopping) return false;
    this.starting = (async () => {
      let start = await this.wdaCall("POST", "/stream/screenshot/start", SCREENSHOT_STREAM, WDA_START_MS);
      if (start.status >= 400 && !this.stopping) {
        start = await this.wdaCall("POST", "/stream/screenshot/start", SCREENSHOT_STREAM_FALLBACK, WDA_START_MS);
      }
      if (start.value?.state === "capturing" && typeof start.value.sessionId === "string") {
        this.ownedCapture = start.value.sessionId;
      }
    })();
    await this.starting;
    this.starting = null;
    if (!this.ownedCapture) return false;
    if (this.stopping) {
      await this.releaseCapture();
      return false;
    }
    return this.h264Preview(SCREENSHOT_VIDEO_PORT, SCREENSHOT_SILENT_MS);
  }

  async run() {
    while (!this.stopping) {
      if (this.target.route === "adb") {
        const usedGrpc = await this.emulatorStream();
        if (this.stopping) break;
        if (usedGrpc) {
          await sleep(1_000);
          continue;
        }
      } else if (this.target.route === "wda") {
        const usedH264 = await this.wdaH264Stream();
        if (this.stopping) break;
        if (usedH264) {
          await sleep(500);
          continue;
        }
      }
      let misses = 0;
      while (!this.stopping) {
        const started = Date.now();
        const png = this.target.route === "adb" ? await this.screencap() : await this.wdaShot();
        if (this.stopping) break;
        if (png) {
          misses = 0;
          this.onFrame(png);
          await sleep(FRAME_MS - (Date.now() - started));
        } else {
          misses++;
          if (misses >= 5) {
            this.onStatus("error", `${this.target.name} stopped sending frames. Check that the phone is unlocked and connected.`);
            await sleep(2_000);
            break;
          }
          await sleep(1_000);
        }
      }
    }
  }
}
