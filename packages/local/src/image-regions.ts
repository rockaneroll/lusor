import { createHash } from "node:crypto";
import type { JevImage } from "./checker.js";

const REGION_MIN_SIDE = 280;
const REGION_SHORT_MAX = 540;
const REGION_LONG_MAX = 1200;
const REGION_MAX_BASE64 = 300_000;
const PAD = [128, 128, 128, 255] as const;
const MARK = [220, 38, 38, 255] as const;

export interface Rect { left: number; top: number; right: number; bottom: number }

interface CutRegion {
  image: JevImage;
  width: number;
  height: number;
  source: Rect;
  scale: number;
  padded: boolean;
  mapPoint(x: number, y: number): readonly [number, number];
}

interface Raster { w: number; h: number; px: Uint8Array }

type Photon = typeof import("@silvia-odwyer/photon-node");
let photonModule: Promise<Photon> | null = null;
const loadPhoton = () => (photonModule ??= import("@silvia-odwyer/photon-node"));

export async function pixelsBelowKey(capture: JevImage, topFraction: number): Promise<string | undefined> {
  const photon = await loadPhoton();
  try {
    const image = photon.PhotonImage.new_from_byteslice(Buffer.from(capture.data, "base64"));
    try {
      const w = image.get_width(), h = image.get_height(), band = h * topFraction, top = Math.ceil(band);
      if (!Number.isFinite(band) || band < 1 || top >= h) return undefined;
      return createHash("sha256").update(`${w}x${h}:${top}:`).update(image.get_raw_pixels().subarray(4 * w * top)).digest("hex");
    } finally { image.free(); }
  } catch { return undefined; }
}

function cropRaster(src: Raster, r: Rect): Raster {
  const w = r.right - r.left, h = r.bottom - r.top, px = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) px.set(src.px.subarray(((r.top + y) * src.w + r.left) * 4, ((r.top + y) * src.w + r.left + w) * 4), y * w * 4);
  return { w, h, px };
}

const words = (r: Raster) => { const px = r.px.byteOffset % 4 ? r.px.slice() : r.px; return new Uint32Array(px.buffer, px.byteOffset, r.w * r.h); };

function nearest(src: Raster, k: number): Raster {
  const w = src.w * k, h = src.h * k, out = { w, h, px: new Uint8Array(w * h * 4) }, s = words(src), d = words(out);
  for (let sy = 0; sy < src.h; sy++) {
    const o = sy * k * w;
    for (let x = 0; x < w; x++) d[o + x] = s[sy * src.w + Math.floor(x / k)]!;
    for (let r = 1; r < k; r++) d.copyWithin(o + r * w, o, o + w);
  }
  return out;
}

function pad(src: Raster, w: number, h: number): Raster {
  const out = { w, h, px: new Uint8Array(w * h * 4) };
  words(out).fill(new Uint32Array(Uint8Array.from(PAD).buffer)[0]!);
  const ox = Math.floor((w - src.w) / 2), oy = Math.floor((h - src.h) / 2);
  for (let y = 0; y < src.h; y++) out.px.set(src.px.subarray(y * src.w * 4, (y + 1) * src.w * 4), ((oy + y) * w + ox) * 4);
  return out;
}

function encode(photon: Photon, r: Raster): JevImage | null {
  const img = new photon.PhotonImage(r.px, r.w, r.h);
  try {
    const png = Buffer.from(img.get_bytes()).toString("base64");
    if (png.length <= REGION_MAX_BASE64) return { data: png, mimeType: "image/png" };
    for (const q of [85, 70, 55]) {
      const jpeg = Buffer.from(img.get_bytes_jpeg(q)).toString("base64");
      if (jpeg.length <= REGION_MAX_BASE64) return { data: jpeg, mimeType: "image/jpeg" };
    }
    return null;
  } finally { img.free(); }
}

function fit(photon: Photon, r: Raster) {
  let scale = 1;
  const f = Math.min(1, REGION_SHORT_MAX / Math.min(r.w, r.h), REGION_LONG_MAX / Math.max(r.w, r.h));
  if (f < 1) {
    const img = new photon.PhotonImage(r.px, r.w, r.h);
    const small = photon.resize(img, Math.max(1, Math.floor(r.w * f)), Math.max(1, Math.floor(r.h * f)), photon.SamplingFilter.Lanczos3);
    r = { w: small.get_width(), h: small.get_height(), px: small.get_raw_pixels() };
    img.free(); small.free();
    scale = f;
  }
  const short = Math.min(r.w, r.h), long = Math.max(r.w, r.h);
  if (short < REGION_MIN_SIDE) {
    const k = Math.min(Math.ceil(REGION_MIN_SIDE / short), Math.floor(REGION_LONG_MAX / long), Math.floor(REGION_SHORT_MAX / short));
    if (k >= 2) { r = nearest(r, k); scale *= k; }
  }
  const contentWidth = r.w, contentHeight = r.h;
  const padded = Math.min(r.w, r.h) < REGION_MIN_SIDE;
  const raster = padded ? pad(r, Math.max(r.w, REGION_MIN_SIDE), Math.max(r.h, REGION_MIN_SIDE)) : r;
  return { raster, scale, padded, contentWidth, contentHeight };
}

export async function cutRegions(capture: JevImage, rects: Record<string, Rect | null>, space: { width: number; height: number } | null,
  mayContinue: () => boolean): Promise<{ regions: Record<string, CutRegion>; errors: Record<string, string> } | { error: string } | "blocked"> {
  const photon = await loadPhoton();
  let src: Raster;
  try {
    const img = photon.PhotonImage.new_from_byteslice(Buffer.from(capture.data, "base64"));
    src = { w: img.get_width(), h: img.get_height(), px: img.get_raw_pixels() };
    img.free();
  } catch { return { error: "the capture could not be decoded" }; }
  const regions: Record<string, CutRegion> = {}, errors: Record<string, string> = {};
  for (const [name, rect] of Object.entries(rects)) {
    if (!mayContinue()) return "blocked";
    const sx = space && space.width > 0 ? src.w / space.width : 1, sy = space && space.height > 0 ? src.h / space.height : 1;
    const c = rect ? { left: rect.left * sx, top: rect.top * sy, right: rect.right * sx, bottom: rect.bottom * sy } : { left: 0, top: 0, right: src.w, bottom: src.h };
    const source = { left: Math.max(0, Math.floor(c.left)), top: Math.max(0, Math.floor(c.top)),
      right: Math.min(src.w, Math.ceil(c.right)), bottom: Math.min(src.h, Math.ceil(c.bottom)) };
    if (![c.left, c.top, c.right, c.bottom].every(Number.isFinite) || source.right - source.left < 1 || source.bottom - source.top < 1) {
      errors[name] = `it is outside the ${src.w}×${src.h} capture; give a box inside the screen`;
      continue;
    }
    const { raster, scale, padded, contentWidth, contentHeight } = fit(photon, cropRaster(src, source));
    const { w: width, h: height } = raster;
    const image = encode(photon, raster);
    if (!image) { errors[name] = "it could not be encoded within the checker's size limit; use a smaller box"; continue; }
    const ox = Math.floor((width - contentWidth) / 2), oy = Math.floor((height - contentHeight) / 2);
    regions[name] = { image, width, height, source, scale, padded, mapPoint: (x, y) => [
      ox + (x * sx - source.left) * contentWidth / (source.right - source.left),
      oy + (y * sy - source.top) * contentHeight / (source.bottom - source.top),
    ] };
  }
  return mayContinue() ? { regions, errors } : "blocked";
}

export async function annotateRegions(capture: JevImage, rects: Record<string, Rect>, space: { width: number; height: number } | null,
  mayContinue: () => boolean): Promise<Record<string, JevImage> | "blocked" | null> {
  const photon = await loadPhoton();
  let src: Raster;
  try {
    const img = photon.PhotonImage.new_from_byteslice(Buffer.from(capture.data, "base64"));
    src = { w: img.get_width(), h: img.get_height(), px: img.get_raw_pixels() };
    img.free();
  } catch { return null; }
  const sx = space && space.width > 0 ? src.w / space.width : 1, sy = space && space.height > 0 ? src.h / space.height : 1;
  const stroke = Math.max(3, Math.round(Math.min(src.w, src.h) * 0.006));
  const out: Record<string, JevImage> = {};
  for (const [name, rect] of Object.entries(rects)) {
    if (!mayContinue()) return "blocked";
    const l = Math.max(0, Math.floor(rect.left * sx)), t = Math.max(0, Math.floor(rect.top * sy));
    const r = Math.min(src.w, Math.ceil(rect.right * sx)), b = Math.min(src.h, Math.ceil(rect.bottom * sy));
    if (![l, t, r, b].every(Number.isFinite) || r - l < 1 || b - t < 1) continue;
    const px = Uint8Array.from(src.px);
    const mark = (x: number, y: number) => { const i = (y * src.w + x) * 4; px[i] = MARK[0]; px[i + 1] = MARK[1]; px[i + 2] = MARK[2]; px[i + 3] = MARK[3]; };
    for (let y = t; y < Math.min(b, t + stroke); y++) for (let x = l; x < r; x++) mark(x, y);
    for (let y = Math.max(t, b - stroke); y < b; y++) for (let x = l; x < r; x++) mark(x, y);
    for (let x = l; x < Math.min(r, l + stroke); x++) for (let y = t; y < b; y++) mark(x, y);
    for (let x = Math.max(l, r - stroke); x < r; x++) for (let y = t; y < b; y++) mark(x, y);
    const { raster } = fit(photon, { w: src.w, h: src.h, px });
    const image = encode(photon, raster);
    if (image) out[name] = image;
  }
  return mayContinue() ? out : "blocked";
}

export const IMAGE_CHECK_MAX_IMAGES = 12;
export const IMAGE_CHECK_MAX_CHECKS = 8;
export const IMAGE_CHECK_MAX_CRITERIA = 8;
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,23}$/u;
const NAME_RULE = "a name is a letter, then up to 23 letters, digits or _";
const SNAPSHOT_REF_RE = /^@?(?:s(0|[1-9]\d*):)?(e(?:0|[1-9]\d*))$/;
type ImageCheckRegion = "screen" | { ref: string; seq?: number } | { element: number } | { box: [number, number, number, number] };
interface ImageCheck { instructions: string; criteria?: Record<string, string> }
interface ImageCheckRequest {
  images: Record<string, ImageCheckRegion>;
  checks: Record<string, ImageCheck>;
  badImages: Record<string, string>;
  refused: Record<string, string>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function parseImageCheck(images: unknown, checks: unknown): ImageCheckRequest | { error: string } {
  const entries = (v: unknown, what: string, max: number): [string, unknown][] | { error: string } => {
    if (!isRecord(v)) return { error: `${what} must be an object of name → ${what === "images" ? "region" : "check"}` };
    const e = Object.entries(v);
    if (e.length < 1) return { error: `${what}: give at least one` };
    if (e.length > max) return { error: `${what}: max ${max} ${what} in one call, got ${e.length}: split into two calls` };
    return e;
  };
  const img = entries(images, "images", IMAGE_CHECK_MAX_IMAGES);
  if ("error" in img) return img;
  const chk = entries(checks, "checks", IMAGE_CHECK_MAX_CHECKS);
  if ("error" in chk) return chk;
  const out: ImageCheckRequest = { images: {}, checks: {}, badImages: {}, refused: {} };
  for (const [name, r] of img) {
    if (!NAME.test(name)) out.badImages[name] = `${JSON.stringify(name)} is not a valid image name (${NAME_RULE})`;
    else if (r === "screen") out.images[name] = r;
    else if (isRecord(r) && "ref" in r && Object.keys(r).every((k) => k === "ref" || k === "seq")) {
      const rawRef = typeof r.ref === "string" ? r.ref.trim() : "";
      const m = rawRef ? SNAPSHOT_REF_RE.exec(rawRef) : null;
      const inlineSeq = m?.[1] !== undefined ? Number(m[1]) : null;
      const inlineOk = inlineSeq === null || (Number.isSafeInteger(inlineSeq) && inlineSeq >= 0);
      const explicitSeq = r.seq;
      const explicitOk = explicitSeq === undefined || (typeof explicitSeq === "number" && Number.isSafeInteger(explicitSeq) && explicitSeq >= 0);
      if (!m || !inlineOk) {
        out.badImages[name] = `{ref: ${JSON.stringify(r.ref)}} is not a valid snapshot ref: expected "e0", "@e0", or "s<seq>:e0" from the latest phone_snapshot`;
      } else if (!explicitOk) {
        out.badImages[name] = `invalid snapshot seq ${JSON.stringify(explicitSeq)}: expected a non-negative integer`;
      } else if (inlineSeq !== null && explicitSeq !== undefined && inlineSeq !== explicitSeq) {
        out.badImages[name] = `conflicting snapshot seq: ref ${JSON.stringify(r.ref)} specifies ${inlineSeq} but seq is ${explicitSeq}`;
      } else {
        const seq = explicitSeq ?? (inlineSeq ?? undefined);
        out.images[name] = seq !== undefined ? { ref: m[2]!, seq } : { ref: m[2]! };
      }
    } else if (isRecord(r) && Object.keys(r).length === 1 && "element" in r) {
      if (Number.isInteger(r.element) && (r.element as number) >= 1) out.images[name] = { element: r.element as number };
      else out.badImages[name] = `{element: ${JSON.stringify(r.element)}} is not an element: element must be a whole [N] ≥ 1 from the latest get_ui_state (element indices start at 1)`;
    } else if (isRecord(r) && Object.keys(r).length === 1 && Array.isArray(r.box) && r.box.length === 4 && r.box.every((n) => typeof n === "number" && Number.isFinite(n)) &&
      r.box[2] > r.box[0] && r.box[3] > r.box[1]) out.images[name] = { box: r.box as [number, number, number, number] };
    else out.badImages[name] = `it must be "screen", {ref: "e0"}, {element: N} or {box: [x1, y1, x2, y2]} with x2 > x1 and y2 > y1`;
  }
  for (const [id, c] of chk) {
    if (!NAME.test(id)) { out.refused[id] = `${JSON.stringify(id)} is not a valid check id (${NAME_RULE})`; continue; }
    if (!isRecord(c) || typeof c.instructions !== "string" || !c.instructions.trim() || c.instructions.length > 1000) {
      out.refused[id] = "it needs instructions (1–1000 characters)"; continue;
    }
    const crit = c.criteria;
    if (crit === undefined || crit === null || (isRecord(crit) && Object.keys(crit).length === 0)) { out.checks[id] = { instructions: c.instructions }; continue; }
    const e = isRecord(crit) ? Object.entries(crit) : [];
    if (e.length < 2 || e.length > IMAGE_CHECK_MAX_CRITERIA) {
      out.refused[id] = `criteria needs 2–${IMAGE_CHECK_MAX_CRITERIA} options (id → description), got ${e.length}; for a yes/no check omit criteria`; continue;
    }
    const badKey = e.find(([k]) => !NAME.test(k));
    if (badKey) { out.refused[id] = `criterion ${JSON.stringify(badKey[0])} is not a valid id (${NAME_RULE})`; continue; }
    if (e.some(([, d]) => typeof d !== "string" || !d.trim() || d.length > 120)) { out.refused[id] = "each criterion needs a description of 1–120 characters"; continue; }
    out.checks[id] = { instructions: c.instructions, criteria: Object.fromEntries(e) as Record<string, string> };
  }
  return out;
}

function imagesUsedBy(check: ImageCheck, names: string[]): string[] {
  const text = [check.instructions, ...Object.values(check.criteria ?? {})].join("\n");
  const named = names.filter((n) => text.includes(`\`${n}\``));
  return named.length ? named : names;
}

export function refuseChecksUsing(req: ImageCheckRequest): void {
  const names = [...Object.keys(req.images), ...Object.keys(req.badImages)];
  for (const [id, c] of Object.entries(req.checks)) {
    const bad = imagesUsedBy(c, names).filter((n) => Object.hasOwn(req.badImages, n));
    if (!bad.length) continue;
    req.refused[id] = bad.map((n) => `image ${JSON.stringify(n)}: ${req.badImages[n]}`).join("; ");
    delete req.checks[id];
  }
}
