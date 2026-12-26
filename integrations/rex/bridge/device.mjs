import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { sanitizedChildEnv } from "./lusor.mjs";
import { normalizeWdaUrl } from "./phones.mjs";

export const ADB_KEYS = {
  Enter: 66,
  Backspace: 67,
  Tab: 61,
  Escape: 111,
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  back: 4,
  home: 3,
  recent: 187,
};

export const WDA_KEYS = {
  Enter: "enter",
  Backspace: "backspace",
  back: "back",
  home: "home",
  recent: "app_switcher",
};

export const VALID_KEYS = new Set([
  "Enter", "Backspace", "Tab", "Escape",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "back", "home", "recent",
]);

const CLOUD_IOS_KEYS = new Set(["Enter", "Backspace", "Tab", "Escape", "back", "home", "recent"]);
const CLOUD_BUTTONS = new Set(["back", "home", "recent"]);
const SERIAL_RE = /^[\w.:@%-]{1,200}$/;
const CLOUD_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_DISPLAY_DIM = 16_384;

function parseOptionalPositiveSeq(value, fieldName) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${fieldName} must be a positive integer`);
  }
  return value;
}

export function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, value));
}

export function validateTarget(phone) {
  if (!phone || typeof phone !== "object") return false;
  if (phone.route === "adb") {
    return typeof phone.adb === "string" && isAbsolute(phone.adb) && SERIAL_RE.test(phone.serial ?? "");
  }
  if (phone.route === "wda") {
    return normalizeWdaUrl(phone.url) !== null;
  }
  if (phone.route === "cloud") {
    return CLOUD_ID_RE.test(phone.id ?? "");
  }
  return false;
}

export function validateAction(raw) {
  if (!raw || typeof raw !== "object") throw new Error("action must be a JSON object");
  const type = raw.type;
  if (type === "back" || type === "home" || type === "recent") {
    return { type: "key", key: type };
  }
  if (type === "tap") {
    if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y) || raw.x < 0 || raw.x > 1 || raw.y < 0 || raw.y > 1) {
      throw new Error("tap coordinates must be normalized numbers in [0, 1]");
    }
    const geometrySeq = parseOptionalPositiveSeq(raw.geometrySeq, "tap.geometrySeq");
    const frameSeq = parseOptionalPositiveSeq(raw.frameSeq, "tap.frameSeq");
    return {
      type: "tap",
      x: raw.x,
      y: raw.y,
      longPress: raw.longPress === true,
      ...(geometrySeq !== undefined ? { geometrySeq } : {}),
      ...(frameSeq !== undefined ? { frameSeq } : {}),
    };
  }
  if (type === "swipe") {
    const coords = [raw.startX, raw.startY, raw.endX, raw.endY];
    if (coords.some((n) => !Number.isFinite(n) || n < 0 || n > 1)) {
      throw new Error("swipe coordinates must be normalized numbers in [0, 1]");
    }
    const durationMs = raw.durationMs === undefined
      ? 300
      : Math.round(clamp(Number(raw.durationMs), 120, 2_000));
    if (!Number.isFinite(durationMs)) throw new Error("swipe durationMs must be finite");
    const geometrySeq = parseOptionalPositiveSeq(raw.geometrySeq, "swipe.geometrySeq");
    const frameSeq = parseOptionalPositiveSeq(raw.frameSeq, "swipe.frameSeq");
    return {
      type: "swipe",
      startX: raw.startX,
      startY: raw.startY,
      endX: raw.endX,
      endY: raw.endY,
      durationMs,
      ...(geometrySeq !== undefined ? { geometrySeq } : {}),
      ...(frameSeq !== undefined ? { frameSeq } : {}),
    };
  }
  if (type === "type") {
    if (typeof raw.text !== "string" || raw.text.length < 1 || raw.text.length > 8192) {
      throw new Error("type.text must be a non-empty string up to 8192 chars");
    }
    return { type: "type", text: raw.text };
  }
  if (type === "key") {
    if (typeof raw.key !== "string" || !VALID_KEYS.has(raw.key)) {
      throw new Error(`unsupported key ${JSON.stringify(raw.key)}`);
    }
    return { type: "key", key: raw.key };
  }
  throw new Error(`unknown action type ${JSON.stringify(type)}`);
}

export function unsupportedReason(phone, action) {
  if (action.type !== "key") return null;
  const supported = phone.route === "adb" ? action.key in ADB_KEYS
    : phone.route === "wda" ? action.key in WDA_KEYS
    : phone.platform === "ios" ? CLOUD_IOS_KEYS.has(action.key)
    : action.key in ADB_KEYS;
  return supported ? null : `${action.key} is not supported on this ${phone.platform === "ios" ? "iPhone" : "phone"}.`;
}

export function pngSize(bytes) {
  if (!bytes || bytes.length < 24) return null;
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function jpegSize(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    while (i < bytes.length && bytes[i] === 0xff) i++;
    if (i >= bytes.length) return null;
    const marker = bytes[i++];
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > bytes.length) return null;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2 || i + segLen > bytes.length) return null;
    if (marker >= 0xc0 && marker <= 0xc3) {
      if (segLen < 7) return null;
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += segLen;
  }
  return null;
}

export function imageSize(bytes) {
  return pngSize(bytes) ?? jpegSize(bytes);
}

export function orientedSize(screenSize, frameSize) {
  if (!screenSize || !frameSize) return screenSize;
  const sameOrientation = (screenSize.width > screenSize.height) === (frameSize.width > frameSize.height);
  return sameOrientation ? screenSize : { width: screenSize.height, height: screenSize.width };
}

export function mapPoint(x, y, size) {
  return {
    x: Math.round(clamp(x, 0, 1) * (size.width - 1)),
    y: Math.round(clamp(y, 0, 1) * (size.height - 1)),
  };
}

export function parseCloudDisplayGeometry(message) {
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  const dw = message.display_width;
  const dh = message.display_height;
  if (
    typeof dw !== "number" || !Number.isInteger(dw) || dw <= 0 || dw > MAX_DISPLAY_DIM
    || typeof dh !== "number" || !Number.isInteger(dh) || dh <= 0 || dh > MAX_DISPLAY_DIM
  ) {
    return null;
  }
  let rotation = 0;
  if (message.rotation !== undefined && message.rotation !== null) {
    if (
      typeof message.rotation !== "number"
      || !Number.isInteger(message.rotation)
      || message.rotation < 0
      || message.rotation > 3
    ) {
      return null;
    }
    rotation = message.rotation;
  }
  return { displayWidth: dw, displayHeight: dh, rotation };
}

export function cloudGeometryEqual(a, b) {
  return Boolean(
    a && b
    && a.displayWidth === b.displayWidth
    && a.displayHeight === b.displayHeight
    && a.rotation === b.rotation
  );
}

function rotateQuarterTurns(u, v, turns) {
  switch (turns & 3) {
    case 1:
      return { u: 1 - v, v: u };
    case 2:
      return { u: 1 - u, v: 1 - v };
    case 3:
      return { u: v, v: 1 - u };
    default:
      return { u, v };
  }
}

function frameInDisplaySpace(frame, display, turns) {
  if (turns % 2 === 0) return true;
  if (frame.width === frame.height || display.width === display.height) return true;
  return (frame.width > frame.height) === (display.width > display.height);
}

export function mapCloudPoint(normalizedX, normalizedY, geometry, frameSize) {
  if (
    !Number.isFinite(normalizedX) || !Number.isFinite(normalizedY)
    || normalizedX < 0 || normalizedX > 1 || normalizedY < 0 || normalizedY > 1
  ) {
    return null;
  }
  if (
    !geometry
    || !Number.isInteger(geometry.displayWidth) || geometry.displayWidth <= 0
    || !Number.isInteger(geometry.displayHeight) || geometry.displayHeight <= 0
    || !Number.isInteger(geometry.rotation) || geometry.rotation < 0 || geometry.rotation > 3
  ) {
    return null;
  }
  if (
    !frameSize
    || !Number.isFinite(frameSize.width) || frameSize.width <= 0
    || !Number.isFinite(frameSize.height) || frameSize.height <= 0
  ) {
    return null;
  }
  const u = clamp(normalizedX, 0, 1);
  const v = clamp(normalizedY, 0, 1);
  const display = { width: geometry.displayWidth, height: geometry.displayHeight };
  const point = frameInDisplaySpace(frameSize, display, geometry.rotation)
    ? { u, v }
    : rotateQuarterTurns(u, v, geometry.rotation);
  return {
    x: Math.round(clamp(point.u * display.width, 0, display.width - 1)),
    y: Math.round(clamp(point.v * display.height, 0, display.height - 1)),
  };
}

function parseSizeMatch(match) {
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function parseAdbScreenSize(out) {
  const physical = parseSizeMatch(/Physical size: (\d+)x(\d+)/.exec(out));
  const override = parseSizeMatch(/Override size: (\d+)x(\d+)/.exec(out));
  const active = override ?? physical;
  if (!active) return null;
  const overridden = Boolean(
    override && (!physical || override.width !== physical.width || override.height !== physical.height),
  );
  return overridden ? { ...active, overridden: true } : active;
}

export function mapEmulatorTouchPoint(x, y, physicalSize, rotation, frameSize) {
  if (rotation !== 0) return null;
  if (!physicalSize || !(physicalSize.width > 0 && physicalSize.height > 0)) return null;
  if (!frameSize || !(frameSize.width > 0 && frameSize.height > 0)) return null;
  const physicalLandscape = physicalSize.width > physicalSize.height;
  const frameLandscape = frameSize.width > frameSize.height;
  if ((physicalSize.width !== physicalSize.height || frameSize.width !== frameSize.height)
    && physicalLandscape !== frameLandscape) {
    return null;
  }
  const aspectRatio = (frameSize.width * physicalSize.height) / (frameSize.height * physicalSize.width);
  if (!Number.isFinite(aspectRatio) || Math.abs(aspectRatio - 1) > 0.03) return null;
  return mapPoint(x, y, physicalSize);
}

function encodeAdbChunk(text) {
  let out = "";
  for (const ch of text) {
    if (ch === " ") out += "%s";
    else if (/[A-Za-z0-9]/.test(ch) || ch.codePointAt(0) > 0x7f) out += ch;
    else out += `\\${ch}`;
  }
  return out;
}

export function adbTextArgs(text) {
  const parts = text.split("%s");
  return parts.map((part, i) =>
    encodeAdbChunk(`${i > 0 ? "s" : ""}${part}${i < parts.length - 1 ? "%" : ""}`));
}

function execAdbShell(phone, args, timeout = 15_000) {
  return new Promise((resolve, reject) => {
    execFile(
      phone.adb,
      ["-s", phone.serial, "shell", ...args.map(String)],
      { encoding: "utf8", timeout, env: sanitizedChildEnv() },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr?.trim().split("\n").pop() || error.message;
          reject(new Error(detail || "adb command failed"));
          return;
        }
        resolve(stdout ?? "");
      },
    );
  });
}

async function postWda(phone, path, body) {
  const response = await fetch(`${phone.url}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  if (response.ok) return text;
  let message = null;
  try {
    const parsed = JSON.parse(text);
    message = parsed?.message ?? parsed?.error ?? parsed?.value?.message ?? null;
  } catch {}
  throw new Error(typeof message === "string" && message ? message.slice(0, 240) : `iPhone runner answered ${response.status}.`);
}

export async function getScreenSize(phone) {
  if (phone.route === "adb") {
    const out = await execAdbShell(phone, ["wm", "size"], 10_000);
    const size = parseAdbScreenSize(out);
    if (!size) throw new Error("Phone did not report its screen size.");
    return size;
  }
  if (phone.route === "wda") {
    const reply = JSON.parse(await postWda(phone, "/state", {}));
    const bounds = reply?.device_context?.screen_bounds;
    if (!(bounds?.width > 0 && bounds?.height > 0)) {
      throw new Error("iPhone runner did not report screen bounds.");
    }
    return { width: bounds.width, height: bounds.height };
  }
  return null;
}

const wdaRect = (x, y) => `{{${x},${y}},{0,0}}`;

export async function dispatchLocal(phone, action, size) {
  const reason = unsupportedReason(phone, action);
  if (reason) throw new Error(reason);

  if (phone.route === "adb") {
    if (action.type === "tap") {
      const p = mapPoint(action.x, action.y, size);
      if (action.longPress) {
        await execAdbShell(phone, ["input", "swipe", p.x, p.y, p.x, p.y, 600]);
      } else {
        await execAdbShell(phone, ["input", "tap", p.x, p.y]);
      }
      return;
    }
    if (action.type === "swipe") {
      const a = mapPoint(action.startX, action.startY, size);
      const b = mapPoint(action.endX, action.endY, size);
      await execAdbShell(phone, ["input", "swipe", a.x, a.y, b.x, b.y, action.durationMs], 15_000 + action.durationMs);
      return;
    }
    if (action.type === "key") {
      await execAdbShell(phone, ["input", "keyevent", ADB_KEYS[action.key]]);
      return;
    }
    for (const chunk of adbTextArgs(action.text)) {
      await execAdbShell(phone, ["input", "text", chunk], 15_000 + chunk.length * 50);
    }
    return;
  }

  if (phone.route === "wda") {
    if (action.type === "tap") {
      const p = mapPoint(action.x, action.y, size);
      await postWda(phone, "/gestures/tap", { rect: wdaRect(p.x, p.y), count: 1, long_press: action.longPress });
      return;
    }
    if (action.type === "swipe") {
      const a = mapPoint(action.startX, action.startY, size);
      const b = mapPoint(action.endX, action.endY, size);
      await postWda(phone, "/gestures/swipe", {
        rect: wdaRect(a.x, a.y),
        end_x: b.x,
        end_y: b.y,
        duration_ms: action.durationMs,
      });
      return;
    }
    if (action.type === "key") {
      await postWda(phone, "/inputs/key", { key: WDA_KEYS[action.key] });
      return;
    }
    await postWda(phone, "/inputs/type", { rect: "", text: action.text, clear: false });
  }
}

export function toCloudDirectActions(action, size) {
  if (action.type === "tap") {
    const p = mapPoint(action.x, action.y, size);
    const step = action.longPress
      ? { type: "swipe", startX: p.x, startY: p.y, endX: p.x, endY: p.y, durationMs: 600 }
      : { type: "tap", x: p.x, y: p.y };
    return [step, { type: "wait", ms: 600 }, { type: "screenshot" }];
  }
  if (action.type === "swipe") {
    const a = mapPoint(action.startX, action.startY, size);
    const b = mapPoint(action.endX, action.endY, size);
    return [
      { type: "swipe", startX: a.x, startY: a.y, endX: b.x, endY: b.y, durationMs: action.durationMs },
      { type: "wait", ms: 600 },
      { type: "screenshot" },
    ];
  }
  if (action.type === "key") {
    const step = CLOUD_BUTTONS.has(action.key) ? { type: action.key } : { type: "key", key: action.key };
    return [step, { type: "wait", ms: 600 }, { type: "screenshot" }];
  }
  return [{ type: "type", text: action.text }, { type: "wait", ms: 600 }, { type: "screenshot" }];
}
