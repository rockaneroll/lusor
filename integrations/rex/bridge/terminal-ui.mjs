import { StringDecoder } from "node:string_decoder";
import { clamp, pngSize } from "./device.mjs";
import { isPng } from "./stream.mjs";

export const ENTER_ALT_SCREEN = "\x1b[?1049h";
export const LEAVE_ALT_SCREEN = "\x1b[?1049l";
export const HIDE_CURSOR = "\x1b[?25l";
export const SHOW_CURSOR = "\x1b[?25h";
export const ENABLE_MOUSE = "\x1b[?1003h\x1b[?1006h\x1b[?1016h";
export const DISABLE_MOUSE = "\x1b[?1016l\x1b[?1006l\x1b[?1003l";
export const ENABLE_PASTE = "\x1b[?2004h";
export const DISABLE_PASTE = "\x1b[?2004l";
export const SYNC_BEGIN = "\x1b[?2026h";
export const SYNC_END = "\x1b[?2026l";
export const KITTY_DELETE = "\x1b_Ga=d,d=I,i=1,q=2\x1b\\";

const KITTY_CHUNK_SIZE = 4096;
const LONG_PRESS_MS = 500;
const DRAG_NORM_THRESHOLD = 0.02;
const DRAG_PIXEL_THRESHOLD = 10;
const WHEEL_SWIPE_FRACTION = 0.25;
const MAX_INPUT_BUFFER = 64 * 1024;
const MAX_TYPE_CHUNK = 8192;
const DEFAULT_CELL_WIDTH = 8;
const DEFAULT_CELL_HEIGHT = 16;

const TOOLBAR_DEFS = [
  { id: "back", label: "[Back]", priority: 2 },
  { id: "home", label: "[Home]", priority: 3 },
  { id: "recent", label: "[Recents]", priority: 6 },
  { id: "screenshot", label: "[Shot]", priority: 5 },
  { id: "reload", label: "[Reload]", priority: 4 },
  { id: "phones", label: "[Phones]", priority: 1 },
];

export function computeToolbarLayout(columns) {
  const cols = Math.max(1, Math.floor(Number(columns) || 80));
  const phonesDef = TOOLBAR_DEFS.find((item) => item.id === "phones");
  if (cols < phonesDef.label.length) {
    const label = truncateText(phonesDef.label, cols);
    return {
      leftPlain: label,
      buttons: [{ id: phonesDef.id, label, colStart: 1, colEnd: label.length }],
    };
  }
  if (cols === phonesDef.label.length) {
    return {
      leftPlain: phonesDef.label,
      buttons: [{ id: phonesDef.id, label: phonesDef.label, colStart: 1, colEnd: phonesDef.label.length }],
    };
  }
  const byPriority = [...TOOLBAR_DEFS].sort((a, b) => a.priority - b.priority);
  const chosen = new Set();
  let used = 0;
  for (const item of byPriority) {
    const needed = 1 + item.label.length;
    if (used + needed <= cols) {
      chosen.add(item.id);
      used += needed;
    }
  }
  let col = 2;
  const buttons = [];
  const parts = [];
  for (const item of TOOLBAR_DEFS) {
    if (!chosen.has(item.id)) continue;
    const colStart = col;
    const colEnd = col + item.label.length - 1;
    buttons.push({ id: item.id, label: item.label, colStart, colEnd });
    parts.push(item.label);
    col = colEnd + 2;
  }
  return {
    leftPlain: ` ${parts.join(" ")}`,
    buttons,
  };
}

export const TOOLBAR_BUTTONS = computeToolbarLayout(80).buttons;

export function computeImageLayout({
  columns,
  rows,
  cellWidth = 0,
  cellHeight = 0,
  imageWidth,
  imageHeight,
}) {
  const cols = Math.max(1, Math.floor(Number(columns) || 80));
  const totalRows = Math.max(2, Math.floor(Number(rows) || 24));
  const cw = cellWidth > 0 ? cellWidth : DEFAULT_CELL_WIDTH;
  const ch = cellHeight > 0 ? cellHeight : DEFAULT_CELL_HEIGHT;
  const availCols = cols;
  const availRows = Math.max(1, totalRows - 1);
  const availPxW = availCols * cw;
  const availPxH = availRows * ch;
  const imgW = imageWidth > 0 ? imageWidth : 9;
  const imgH = imageHeight > 0 ? imageHeight : 19.5;
  const scale = Math.min(availPxW / imgW, availPxH / imgH);
  const imgCols = Math.max(1, Math.min(availCols, Math.floor((imgW * scale) / cw) || 1));
  const imgRows = Math.max(1, Math.min(availRows, Math.floor((imgH * scale) / ch) || 1));
  const startCol = Math.floor((availCols - imgCols) / 2) + 1;
  const startRow = 2 + Math.floor((availRows - imgRows) / 2);
  return {
    columns: cols,
    rows: totalRows,
    cellWidth: cw,
    cellHeight: ch,
    imgCols,
    imgRows,
    startCol,
    startRow,
    x0: (startCol - 1) * cw,
    y0: (startRow - 1) * ch,
    pxWidth: imgCols * cw,
    pxHeight: imgRows * ch,
  };
}

export function encodeKittyPng(pngBytes, { startCol, startRow, imgCols, imgRows, imageId = 1, placementId = 1 }) {
  const b64 = Buffer.isBuffer(pngBytes) ? pngBytes.toString("base64") : Buffer.from(pngBytes).toString("base64");
  const out = [`\x1b[${startRow};${startCol}H`];
  if (b64.length <= KITTY_CHUNK_SIZE) {
    out.push(`\x1b_Ga=T,f=100,i=${imageId},p=${placementId},c=${imgCols},r=${imgRows},q=2,m=0;${b64}\x1b\\`);
    return out.join("");
  }
  for (let offset = 0; offset < b64.length; offset += KITTY_CHUNK_SIZE) {
    const chunk = b64.slice(offset, offset + KITTY_CHUNK_SIZE);
    const more = offset + KITTY_CHUNK_SIZE < b64.length ? 1 : 0;
    if (offset === 0) {
      out.push(`\x1b_Ga=T,f=100,i=${imageId},p=${placementId},c=${imgCols},r=${imgRows},q=2,m=${more};${chunk}\x1b\\`);
    } else {
      out.push(`\x1b_Gm=${more};${chunk}\x1b\\`);
    }
  }
  return out.join("");
}

function sanitizeInline(text) {
  return String(text ?? "").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim();
}

function truncateText(text, maxWidth) {
  if (maxWidth <= 0) return "";
  if (text.length <= maxWidth) return text;
  if (maxWidth === 1) return text.slice(0, 1);
  return `${text.slice(0, maxWidth - 1)}…`;
}

export function renderToolbarLine({ columns, label = "", statusText = "" }) {
  const cols = Math.max(1, Math.floor(Number(columns) || 80));
  const { leftPlain } = computeToolbarLayout(cols);
  const rightRaw = [sanitizeInline(label), sanitizeInline(statusText)].filter(Boolean).join(" · ");
  const remaining = cols - leftPlain.length;
  let rightPlain = "";
  let gap = 0;
  if (rightRaw && remaining >= 4) {
    rightPlain = truncateText(rightRaw, remaining - 2);
    gap = Math.max(1, cols - leftPlain.length - rightPlain.length - 1);
  }
  const trailing = Math.max(0, cols - leftPlain.length - gap - rightPlain.length);
  const line = `${leftPlain}${" ".repeat(gap)}${rightPlain}${" ".repeat(trailing)}`;
  return `\x1b[1;1H\x1b[48;5;236m\x1b[38;5;252m${line}\x1b[0m\x1b[K`;
}

export function renderFallbackBody({ columns, rows, title = "", status = "waiting", message = "" }) {
  const cols = Math.max(1, Math.floor(Number(columns) || 80));
  const totalRows = Math.max(2, Math.floor(Number(rows) || 24));
  const lines = [];
  if (title) lines.push(sanitizeInline(title));
  lines.push(sanitizeInline(message) || (status === "connecting" ? "Connecting to phone..." : "No phone frame yet."));
  if (status !== "live") {
    lines.push("Click [Phones] (or press p) to choose a phone, or [Reload] to retry.");
  }
  const bodyRows = totalRows - 1;
  const startRow = 2 + Math.max(0, Math.floor((bodyRows - lines.length) / 2));
  const out = [];
  for (let r = 2; r <= totalRows; r++) {
    out.push(`\x1b[${r};1H\x1b[2K`);
  }
  for (let i = 0; i < lines.length; i++) {
    const row = startRow + i;
    if (row > totalRows) break;
    const text = truncateText(lines[i], Math.max(1, cols - 2));
    const col = Math.max(1, Math.floor((cols - text.length) / 2) + 1);
    const color = i === 0 ? "\x1b[1;37m" : i === 1 ? "\x1b[38;5;250m" : "\x1b[2;37m";
    out.push(`\x1b[${row};${col}H${color}${text}\x1b[0m`);
  }
  return out.join("");
}

export function renderPickerBody({ columns, rows, picker }) {
  const cols = Math.max(1, Math.floor(Number(columns) || 80));
  const totalRows = Math.max(2, Math.floor(Number(rows) || 24));
  const maxWidth = Math.max(1, cols - 2);
  const phones = Array.isArray(picker?.phones) ? picker.phones : [];
  const loading = Boolean(picker?.loading);
  const error = sanitizeInline(picker?.error || "");
  const cloudError = sanitizeInline(picker?.cloudError || "");
  const activeKey = picker?.activeKey || null;
  const rowMap = new Map();
  const out = [];

  for (let r = 2; r <= totalRows; r++) {
    out.push(`\x1b[${r};1H\x1b[2K`);
  }

  const headerRow = totalRows >= 8 ? 3 : 2;
  const headerText = loading
    ? "Phones · Discovering..."
    : phones.length > 0
      ? `Phones (${phones.length})`
      : "Phones";
  if (headerRow <= totalRows) {
    out.push(`\x1b[${headerRow};2H\x1b[1;37m${truncateText(headerText, maxWidth)}\x1b[0m`);
  }

  const helpRow = headerRow + 1;
  if (helpRow < totalRows) {
    const helpText = "Up/Down move · Enter or click to switch · r refresh · Esc close";
    out.push(`\x1b[${helpRow};2H\x1b[2;37m${truncateText(helpText, maxWidth)}\x1b[0m`);
  }

  const listStartRow = Math.min(totalRows, helpRow + (totalRows >= 10 ? 2 : 1));
  let scrollOffset = Math.max(0, Math.floor(Number(picker?.scrollOffset) || 0));
  const selectedIndex = phones.length > 0
    ? Math.max(0, Math.min(phones.length - 1, Math.floor(Number(picker?.selectedIndex) || 0)))
    : 0;

  if (loading) {
    if (listStartRow <= totalRows) {
      out.push(
        `\x1b[${listStartRow};2H\x1b[38;5;250m${truncateText("Discovering local Android, iPhone, and Lusor Cloud phones...", maxWidth)}\x1b[0m`,
      );
    }
    return { output: out.join(""), rowMap, scrollOffset: 0 };
  }

  if (error) {
    if (listStartRow <= totalRows) {
      out.push(`\x1b[${listStartRow};2H\x1b[38;5;210m${truncateText(`Error: ${error}`, maxWidth)}\x1b[0m`);
    }
    if (listStartRow + 1 <= totalRows) {
      out.push(`\x1b[${listStartRow + 1};2H\x1b[2;37m${truncateText("Press r to retry or Esc to close.", maxWidth)}\x1b[0m`);
    }
    return { output: out.join(""), rowMap, scrollOffset: 0 };
  }

  if (phones.length === 0) {
    const emptyLines = [
      ["\x1b[38;5;250m", "No phones found."],
      ["\x1b[2;37m", "Android: USB adb, Wi-Fi (adb connect), or Android Emulator"],
      ["\x1b[2;37m", "iPhone: USB (iproxy 8100 8100), tunnel WDA, or Simulator"],
      ["\x1b[2;37m", "Cloud: export LUSOR_API_KEY or save ~/.rexphone/env (0600)"],
    ];
    for (let i = 0; i < emptyLines.length; i++) {
      const r = listStartRow + i;
      if (r > totalRows) break;
      out.push(`\x1b[${r};2H${emptyLines[i][0]}${truncateText(emptyLines[i][1], maxWidth)}\x1b[0m`);
    }
    if (cloudError && totalRows > listStartRow + emptyLines.length) {
      out.push(`\x1b[${totalRows};2H\x1b[38;5;214m${truncateText(`Cloud: ${cloudError}`, maxWidth)}\x1b[0m`);
    }
    return { output: out.join(""), rowMap, scrollOffset: 0 };
  }

  const reserveFooter = Boolean(cloudError) || phones.length > Math.max(1, totalRows - listStartRow + 1);
  const listEndRow = Math.max(listStartRow, totalRows - (reserveFooter ? 1 : 0));
  const visibleRows = Math.max(1, listEndRow - listStartRow + 1);
  if (selectedIndex < scrollOffset) scrollOffset = selectedIndex;
  if (selectedIndex >= scrollOffset + visibleRows) scrollOffset = selectedIndex - visibleRows + 1;
  scrollOffset = Math.max(0, Math.min(scrollOffset, Math.max(0, phones.length - visibleRows)));

  for (let offset = 0; offset < visibleRows && scrollOffset + offset < phones.length; offset++) {
    const idx = scrollOffset + offset;
    const row = listStartRow + offset;
    const phone = phones[idx];
    rowMap.set(row, idx);
    const isSelected = idx === selectedIndex;
    const isActive = Boolean(activeKey && phone.key === activeKey);
    const pointer = isSelected ? "▸" : " ";
    const activeMark = isActive ? "●" : " ";
    const name = sanitizeInline(phone.name || phone.key);
    const label = sanitizeInline(phone.label || "");
    const state = sanitizeInline(phone.state || (phone.ready === false ? "Offline" : "Ready"));
    const rawLine = ` ${pointer} ${activeMark} ${name}${label ? ` · ${label}` : ""} [${state}]`;
    const clipped = truncateText(rawLine, cols);
    if (isSelected) {
      const padded = clipped.padEnd(cols, " ");
      out.push(`\x1b[${row};1H\x1b[48;5;238m\x1b[1;37m${padded}\x1b[0m`);
    } else {
      const color = phone.ready === false ? "\x1b[2;37m" : "\x1b[38;5;252m";
      out.push(`\x1b[${row};1H${color}${clipped}\x1b[0m`);
    }
  }

  if (reserveFooter && totalRows > listEndRow) {
    if (cloudError) {
      out.push(`\x1b[${totalRows};2H\x1b[38;5;214m${truncateText(`Cloud: ${cloudError}`, maxWidth)}\x1b[0m`);
    } else if (phones.length > visibleRows) {
      const endShown = Math.min(phones.length, scrollOffset + visibleRows);
      const paging = `Showing ${scrollOffset + 1}-${endShown} of ${phones.length}`;
      out.push(`\x1b[${totalRows};2H\x1b[2;37m${truncateText(paging, maxWidth)}\x1b[0m`);
    }
  }

  return { output: out.join(""), rowMap, scrollOffset };
}

function findSequenceEnd(str, start, prefixLen) {
  const st = str.indexOf("\x1b\\", start + prefixLen);
  return st === -1 ? -1 : st + 2;
}

export class TerminalPhoneUI {
  constructor({
    write,
    onAction,
    onToolbar,
    onPickerSelect,
    onPickerRefresh,
    onImageRendered = null,
    now = () => Date.now(),
    escTimeoutMs = 25,
    coordMode = "auto",
  }) {
    this.write = write;
    this.onAction = onAction;
    this.onToolbar = onToolbar;
    this.onPickerSelect = onPickerSelect;
    this.onPickerRefresh = onPickerRefresh;
    this.onImageRendered = onImageRendered;
    this.now = now;
    this.escTimeoutMs = escTimeoutMs;
    this.coordMode = coordMode;

    this.size = { columns: 80, rows: 24, cellWidth: 0, cellHeight: 0 };
    this.title = "Phone";
    this.status = "connecting";
    this.message = "Connecting...";
    this.toast = "";
    this.toastTimer = null;
    this.watched = true;
    this.closed = false;
    this.opened = false;

    this.latestFrame = null;
    this.latestFrameSize = null;
    this.latestFrameMeta = null;
    this.paintedFrameMeta = null;
    this.pendingBufferedImage = null;
    this.layout = null;
    this.hasRenderedImage = false;
    this.lastPlacementKey = "";
    this.picker = null;

    this.drag = null;
    this.inputDecoder = new StringDecoder("utf8");
    this.inputBuf = "";
    this.inPaste = false;
    this.pasteBuf = "";
    this.escTimer = null;
  }

  open(size) {
    if (size) this.applySize(size);
    this.opened = true;
    this.closed = false;
    this.layout = null;
    this.paintedFrameMeta = null;
    this.pendingBufferedImage = null;
    this.hasRenderedImage = false;
    this.lastPlacementKey = "";
    this.inputDecoder = new StringDecoder("utf8");
    this.inputBuf = "";
    this.inPaste = false;
    this.pasteBuf = "";
    this.emit(
      `${ENTER_ALT_SCREEN}${HIDE_CURSOR}${ENABLE_MOUSE}${ENABLE_PASTE}\x1b[2J\x1b[H`,
    );
    this.redraw(true);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.clearTimers();
    this.drag = null;
    this.picker = null;
    this.layout = null;
    this.paintedFrameMeta = null;
    this.pendingBufferedImage = null;
    this.hasRenderedImage = false;
    this.lastPlacementKey = "";
    this.inputDecoder = new StringDecoder("utf8");
    this.inputBuf = "";
    this.inPaste = false;
    this.pasteBuf = "";
    if (this.opened) {
      this.emit(
        `${KITTY_DELETE}${DISABLE_PASTE}${DISABLE_MOUSE}${SHOW_CURSOR}${LEAVE_ALT_SCREEN}`,
      );
      this.opened = false;
    }
  }

  clearTimers() {
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    if (this.escTimer) {
      clearTimeout(this.escTimer);
      this.escTimer = null;
    }
  }

  emit(text) {
    if (!text || !this.write) return false;
    const result = this.write(text);
    if (result === false) return false;
    if (result === "buffered") return "buffered";
    return true;
  }

  applySize(size) {
    const columns = Math.max(1, Math.floor(Number(size?.columns) || this.size.columns || 80));
    const rows = Math.max(2, Math.floor(Number(size?.rows) || this.size.rows || 24));
    const cellWidth = Math.max(0, Math.floor(Number(size?.cellWidth ?? size?.cell_width ?? size?.cell_width_px) || 0));
    const cellHeight = Math.max(0, Math.floor(Number(size?.cellHeight ?? size?.cell_height ?? size?.cell_height_px) || 0));
    this.size = { columns, rows, cellWidth, cellHeight };
  }

  resize(size) {
    this.applySize(size);
    this.drag = null;
    if (!this.opened || this.closed || !this.watched) return;
    this.redraw(true);
  }

  setWatched(watched) {
    const next = Boolean(watched);
    if (this.watched === next) return;
    this.watched = next;
    if (!next) {
      this.drag = null;
      return;
    }
    if (this.opened && !this.closed) {
      this.redraw(true);
    }
  }

  emitToolbarOnly() {
    if (!this.opened || this.closed || !this.watched) return;
    this.emit(`${SYNC_BEGIN}${HIDE_CURSOR}${this.toolbarOutput()}\x1b[1;1H${HIDE_CURSOR}${SYNC_END}`);
  }

  isPickerOpen() {
    return Boolean(this.picker);
  }

  openPickerLoading({ activeKey = null } = {}) {
    const prevSelectedKey = this.picker?.phones?.[this.picker.selectedIndex]?.key ?? null;
    this.drag = null;
    this.pendingBufferedImage = null;
    this.picker = {
      loading: true,
      phones: [],
      selectedIndex: 0,
      scrollOffset: 0,
      activeKey: activeKey ?? this.picker?.activeKey ?? null,
      preferredKey: prevSelectedKey,
      error: null,
      cloudStatus: null,
      cloudError: null,
      rowMap: new Map(),
    };
    if (this.opened && !this.closed && this.watched) {
      this.redraw(true);
    }
  }

  setPickerPhones({ phones = [], activeKey = null, error = null, cloudStatus = null, cloudError = null } = {}) {
    if (!this.picker) return false;
    const list = Array.isArray(phones) ? phones : [];
    const targetKey = this.picker.preferredKey ?? activeKey ?? this.picker.activeKey ?? null;
    let selectedIndex = 0;
    if (targetKey) {
      const idx = list.findIndex((p) => p.key === targetKey);
      if (idx >= 0) selectedIndex = idx;
    }
    this.picker = {
      loading: false,
      phones: list,
      selectedIndex,
      scrollOffset: 0,
      activeKey: activeKey ?? this.picker.activeKey ?? null,
      preferredKey: null,
      error: error ? String(error) : null,
      cloudStatus: cloudStatus ?? null,
      cloudError: cloudError ? String(cloudError) : null,
      rowMap: new Map(),
    };
    if (this.opened && !this.closed && this.watched) {
      this.redraw(true);
    }
    return true;
  }

  closePicker({ redraw = true } = {}) {
    if (!this.picker) return false;
    this.picker = null;
    this.drag = null;
    if (redraw && this.opened && !this.closed && this.watched) {
      this.redraw(true);
    }
    return true;
  }

  movePickerSelection(delta) {
    if (!this.picker || this.picker.loading || !this.picker.phones.length) return;
    const next = Math.max(0, Math.min(this.picker.phones.length - 1, this.picker.selectedIndex + delta));
    if (next === this.picker.selectedIndex) return;
    this.picker.selectedIndex = next;
    if (this.opened && !this.closed && this.watched) {
      this.redraw(false);
    }
  }

  confirmPickerSelection() {
    if (!this.picker || this.picker.loading) return;
    const picked = this.picker.phones[this.picker.selectedIndex];
    if (!picked) return;
    this.onPickerSelect?.(picked);
  }

  clearFrameMeta() {
    this.latestFrameMeta = null;
    this.paintedFrameMeta = null;
    this.pendingBufferedImage = null;
    this.drag = null;
  }

  setMeta({ title, status, message } = {}) {
    if (typeof title === "string" && title.trim()) this.title = title.trim();
    if (typeof status === "string" && status) this.status = status;
    if (typeof message === "string") this.message = message;
    if (this.status !== "live") {
      this.latestFrame = null;
      this.latestFrameSize = null;
      this.latestFrameMeta = null;
      this.paintedFrameMeta = null;
      this.pendingBufferedImage = null;
      this.drag = null;
    }
    if (!this.opened || this.closed || !this.watched) return;
    if (this.picker) {
      this.emitToolbarOnly();
      return;
    }
    if (this.status === "live" && this.latestFrame) {
      this.emitToolbarOnly();
    } else {
      this.redraw(true);
    }
  }

  showToast(text, durationMs = 3_000) {
    this.toast = sanitizeInline(text);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    if (this.toast && durationMs > 0) {
      this.toastTimer = setTimeout(() => {
        this.toastTimer = null;
        this.toast = "";
        this.emitToolbarOnly();
      }, durationMs);
      this.toastTimer.unref?.();
    }
    this.emitToolbarOnly();
  }

  pushFrame(frameBytes, frameMeta = null) {
    if (!isPng(frameBytes)) {
      this.latestFrame = null;
      this.latestFrameSize = null;
      this.latestFrameMeta = null;
      this.message = "Non-PNG frame received; waiting for PNG frame.";
      if (this.opened && !this.closed && this.watched && !this.picker) {
        this.redraw(true);
      }
      return false;
    }
    const dims = pngSize(frameBytes);
    if (!dims) return false;
    const prevStatus = this.status;
    this.latestFrame = frameBytes;
    this.latestFrameSize = dims;
    this.latestFrameMeta = frameMeta && typeof frameMeta === "object" ? { ...frameMeta } : null;
    this.status = "live";
    this.message = "";
    if (!this.opened || this.closed || !this.watched || this.picker) return false;
    return this.redraw(prevStatus !== "live");
  }

  toolbarOutput() {
    const statusText = this.toast
      || (this.picker
        ? "Phones"
        : this.status === "live"
          ? "Live"
          : this.status === "connecting"
            ? "Connecting"
            : this.status === "error"
              ? "Error"
              : "Waiting");
    return renderToolbarLine({
      columns: this.size.columns,
      label: this.title,
      statusText,
    });
  }

  redraw(clearBody = false) {
    if (!this.opened || this.closed || !this.watched) return false;
    const parts = [SYNC_BEGIN, HIDE_CURSOR, this.toolbarOutput()];

    if (this.picker) {
      if (this.hasRenderedImage || clearBody) {
        parts.push(KITTY_DELETE);
      }
      const rendered = renderPickerBody({
        columns: this.size.columns,
        rows: this.size.rows,
        picker: this.picker,
      });
      parts.push(rendered.output, "\x1b[1;1H", HIDE_CURSOR, SYNC_END);
      if (this.emit(parts.join("")) === false) return false;
      this.pendingBufferedImage = null;
      if (this.hasRenderedImage || clearBody) {
        this.hasRenderedImage = false;
        this.lastPlacementKey = "";
      }
      this.layout = null;
      this.paintedFrameMeta = null;
      this.picker.rowMap = rendered.rowMap;
      this.picker.scrollOffset = rendered.scrollOffset;
      return false;
    }

    if (this.latestFrame && this.latestFrameSize) {
      const nextLayout = computeImageLayout({
        columns: this.size.columns,
        rows: this.size.rows,
        cellWidth: this.size.cellWidth,
        cellHeight: this.size.cellHeight,
        imageWidth: this.latestFrameSize.width,
        imageHeight: this.latestFrameSize.height,
      });
      const placementKey = `${nextLayout.startCol}:${nextLayout.startRow}:${nextLayout.imgCols}:${nextLayout.imgRows}:${nextLayout.columns}:${nextLayout.rows}`;
      const geometryChanged = placementKey !== this.lastPlacementKey;
      const nextMeta = this.latestFrameMeta ? { ...this.latestFrameMeta } : null;
      const metaGeometryChanged = Boolean(
        nextMeta?.geometrySeq !== undefined
        && nextMeta.geometrySeq !== this.paintedFrameMeta?.geometrySeq
      );
      const transitionChanged = geometryChanged || metaGeometryChanged;
      if (clearBody || geometryChanged) {
        parts.push(KITTY_DELETE);
        for (let r = 2; r <= this.size.rows; r++) {
          parts.push(`\x1b[${r};1H\x1b[2K`);
        }
      }
      parts.push(encodeKittyPng(this.latestFrame, nextLayout), "\x1b[1;1H", HIDE_CURSOR, SYNC_END);
      const emitted = this.emit(parts.join(""));
      if (emitted === false) return false;
      if (emitted === "buffered") {
        if (transitionChanged) this.drag = null;
        this.pendingBufferedImage = {
          layout: nextLayout,
          placementKey,
          frameMeta: nextMeta,
          geometryChanged: transitionChanged,
        };
        return false;
      }
      if (transitionChanged) this.drag = null;
      this.pendingBufferedImage = null;
      this.layout = nextLayout;
      this.lastPlacementKey = placementKey;
      this.hasRenderedImage = true;
      this.paintedFrameMeta = nextMeta;
      this.onImageRendered?.(this.paintedFrameMeta);
      return true;
    }

    if (this.hasRenderedImage || clearBody) {
      parts.push(KITTY_DELETE);
    }
    parts.push(
      renderFallbackBody({
        columns: this.size.columns,
        rows: this.size.rows,
        title: this.title,
        status: this.status,
        message: this.message,
      }),
      "\x1b[1;1H",
      HIDE_CURSOR,
      SYNC_END,
    );
    if (this.emit(parts.join("")) === false) return false;
    this.pendingBufferedImage = null;
    if (this.hasRenderedImage || clearBody) {
      this.hasRenderedImage = false;
      this.lastPlacementKey = "";
    }
    this.layout = null;
    this.paintedFrameMeta = null;
    return false;
  }

  commitBufferedRender() {
    const pending = this.pendingBufferedImage;
    if (!pending) return false;
    this.pendingBufferedImage = null;
    if (!this.opened || this.closed || !this.watched || this.picker) return false;
    if (pending.geometryChanged) this.drag = null;
    this.layout = pending.layout;
    this.lastPlacementKey = pending.placementKey;
    this.hasRenderedImage = true;
    this.paintedFrameMeta = pending.frameMeta ? { ...pending.frameMeta } : null;
    this.onImageRendered?.(this.paintedFrameMeta);
    return true;
  }

  usePixelCoords() {
    if (this.coordMode === "pixels") return true;
    if (this.coordMode === "cells") return false;
    return this.size.cellWidth > 0 && this.size.cellHeight > 0;
  }

  hitTestToolbar(x, y) {
    const pixelMode = this.usePixelCoords();
    let col;
    if (pixelMode) {
      const ch = this.size.cellHeight || DEFAULT_CELL_HEIGHT;
      const cw = this.size.cellWidth || DEFAULT_CELL_WIDTH;
      if (y < 1 || y > ch) return null;
      if (x < 1 || x > this.size.columns * cw) return null;
      col = Math.floor((x - 1) / cw) + 1;
    } else {
      if (y !== 1) return null;
      col = x;
    }
    if (col < 1 || col > this.size.columns) return null;
    const { buttons } = computeToolbarLayout(this.size.columns);
    return buttons.find((btn) => col >= btn.colStart && col <= btn.colEnd) ?? null;
  }

  mapToNormalizedImage(x, y, clampInside = false) {
    const layout = this.layout;
    if (!layout) return null;
    const pixelMode = this.usePixelCoords();
    if (pixelMode) {
      const minX = layout.x0 + 1;
      const maxX = layout.x0 + layout.pxWidth;
      const minY = layout.y0 + 1;
      const maxY = layout.y0 + layout.pxHeight;
      if (!clampInside && (x < minX || x > maxX || y < minY || y > maxY)) return null;
      return {
        x: clamp((x - 1 - layout.x0) / layout.pxWidth, 0, 1),
        y: clamp((y - 1 - layout.y0) / layout.pxHeight, 0, 1),
      };
    }
    const minCol = layout.startCol;
    const maxCol = layout.startCol + layout.imgCols - 1;
    const minRow = layout.startRow;
    const maxRow = layout.startRow + layout.imgRows - 1;
    if (!clampInside && (x < minCol || x > maxCol || y < minRow || y > maxRow)) return null;
    return {
      x: clamp((x - layout.startCol + 0.5) / layout.imgCols, 0, 1),
      y: clamp((y - layout.startRow + 0.5) / layout.imgRows, 0, 1),
    };
  }

  handleMouse(btn, x, y, kind) {
    const isWheel = (btn & 64) !== 0;
    const isMotion = (btn & 32) !== 0;
    const baseBtn = btn & 3;

    if (kind === "M" && !isMotion && !isWheel && baseBtn === 0) {
      const button = this.hitTestToolbar(x, y);
      if (button) {
        this.drag = null;
        this.onToolbar?.(button.id);
        return;
      }
    }

    if (this.picker) {
      if (isWheel && kind === "M") {
        const scrollUp = (btn & 1) === 0;
        this.movePickerSelection(scrollUp ? -1 : 1);
        return;
      }
      if (kind === "M" && !isMotion && baseBtn === 0 && !this.picker.loading) {
        const cols = this.size.columns;
        let row;
        if (this.usePixelCoords()) {
          const cw = this.size.cellWidth || DEFAULT_CELL_WIDTH;
          const ch = this.size.cellHeight || DEFAULT_CELL_HEIGHT;
          const px = x - 1;
          const py = y - 1;
          if (px < 0 || px >= cols * cw || py < 0 || py >= this.size.rows * ch) return;
          const col = Math.floor(px / cw) + 1;
          if (col < 1 || col > cols) return;
          row = Math.floor(py / ch) + 1;
        } else {
          if (x < 1 || x > cols || y < 1 || y > this.size.rows) return;
          row = y;
        }
        const idx = this.picker.rowMap.get(row);
        if (idx !== undefined && this.picker.phones[idx]) {
          this.picker.selectedIndex = idx;
          this.onPickerSelect?.(this.picker.phones[idx]);
        }
      }
      return;
    }

    if (this.pendingBufferedImage?.geometryChanged) {
      this.drag = null;
      return;
    }

    if (isWheel && kind === "M") {
      const pt = this.mapToNormalizedImage(x, y, false);
      if (!pt) return;
      const scrollUp = (btn & 1) === 0;
      const dy = scrollUp ? WHEEL_SWIPE_FRACTION : -WHEEL_SWIPE_FRACTION;
      const endY = clamp(pt.y + dy, 0.04, 0.96);
      if (Math.abs(endY - pt.y) >= DRAG_NORM_THRESHOLD) {
        const meta = this.paintedFrameMeta;
        this.onAction?.({
          type: "swipe",
          startX: pt.x,
          startY: pt.y,
          endX: pt.x,
          endY,
          durationMs: 260,
          ...(meta?.geometrySeq ? { geometrySeq: meta.geometrySeq } : {}),
          ...(meta?.frameSeq ? { frameSeq: meta.frameSeq } : {}),
        });
      }
      return;
    }

    if (kind === "M" && !isMotion && baseBtn === 0) {
      const pt = this.mapToNormalizedImage(x, y, false);
      if (!pt) {
        this.drag = null;
        return;
      }
      this.drag = {
        startRawX: x,
        startRawY: y,
        startNorm: pt,
        lastNorm: pt,
        startedAt: this.now(),
        moved: false,
        frameMeta: this.paintedFrameMeta ? { ...this.paintedFrameMeta } : null,
      };
      return;
    }

    if (kind === "M" && isMotion && this.drag) {
      const pt = this.mapToNormalizedImage(x, y, true);
      if (!pt) return;
      this.drag.lastNorm = pt;
      const normDist = Math.hypot(pt.x - this.drag.startNorm.x, pt.y - this.drag.startNorm.y);
      const rawDist = Math.hypot(x - this.drag.startRawX, y - this.drag.startRawY);
      const thresholdMet = this.usePixelCoords()
        ? (rawDist >= DRAG_PIXEL_THRESHOLD || normDist >= DRAG_NORM_THRESHOLD)
        : normDist >= DRAG_NORM_THRESHOLD;
      if (thresholdMet) this.drag.moved = true;
      return;
    }

    if (kind === "m" && this.drag) {
      const drag = this.drag;
      this.drag = null;
      const endPt = this.mapToNormalizedImage(x, y, true) ?? drag.lastNorm;
      const elapsed = Math.max(0, this.now() - drag.startedAt);
      const normDist = Math.hypot(endPt.x - drag.startNorm.x, endPt.y - drag.startNorm.y);
      const rawDist = Math.hypot(x - drag.startRawX, y - drag.startRawY);
      const isSwipe = drag.moved
        || (this.usePixelCoords() ? (rawDist >= DRAG_PIXEL_THRESHOLD && normDist >= DRAG_NORM_THRESHOLD) : normDist >= DRAG_NORM_THRESHOLD);
      const meta = drag.frameMeta;
      const seqFields = {
        ...(meta?.geometrySeq ? { geometrySeq: meta.geometrySeq } : {}),
        ...(meta?.frameSeq ? { frameSeq: meta.frameSeq } : {}),
      };
      if (isSwipe) {
        this.onAction?.({
          type: "swipe",
          startX: drag.startNorm.x,
          startY: drag.startNorm.y,
          endX: endPt.x,
          endY: endPt.y,
          durationMs: Math.round(clamp(elapsed, 120, 2_000)),
          ...seqFields,
        });
      } else {
        this.onAction?.({
          type: "tap",
          x: drag.startNorm.x,
          y: drag.startNorm.y,
          longPress: elapsed >= LONG_PRESS_MS,
          ...seqFields,
        });
      }
    }
  }

  emitType(text) {
    if (!text) return;
    for (let i = 0; i < text.length; i += MAX_TYPE_CHUNK) {
      const slice = text.slice(i, i + MAX_TYPE_CHUNK);
      if (slice) this.onAction?.({ type: "type", text: slice });
    }
  }

  handleKeyInput(key) {
    if (this.picker) {
      if (key === "ArrowUp") this.movePickerSelection(-1);
      else if (key === "ArrowDown") this.movePickerSelection(1);
      else if (key === "Enter") this.confirmPickerSelection();
      else if (key === "Escape") this.closePicker();
      return;
    }
    this.onAction?.({ type: "key", key });
  }

  handlePrintableInput(text) {
    if (!text) return;
    if (this.picker) {
      for (const ch of text) {
        if (ch === "r" || ch === "R") {
          this.onPickerRefresh?.();
        } else if (ch === "j") {
          this.movePickerSelection(1);
        } else if (ch === "k") {
          this.movePickerSelection(-1);
        } else if (ch === "q" || ch === "Q") {
          this.closePicker();
          break;
        }
      }
      return;
    }
    if ((this.status === "waiting" || this.status === "error") && !this.latestFrame && (text === "p" || text === "P")) {
      this.onToolbar?.("phones");
      return;
    }
    this.emitType(text);
  }

  flushBareEscape() {
    if (this.escTimer) {
      clearTimeout(this.escTimer);
      this.escTimer = null;
    }
    if (this.inputBuf === "\x1b") {
      this.inputBuf = "";
      this.handleKeyInput("Escape");
    }
  }

  feedInput(chunk) {
    if (this.closed) return;
    const text = Buffer.isBuffer(chunk)
      ? this.inputDecoder.write(chunk)
      : chunk instanceof Uint8Array
        ? this.inputDecoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))
        : String(chunk ?? "");
    if (!text) return;
    if (this.escTimer) {
      clearTimeout(this.escTimer);
      this.escTimer = null;
    }
    this.inputBuf += text;
    if (this.inputBuf.length > MAX_INPUT_BUFFER) {
      this.inputBuf = this.inputBuf.slice(-MAX_INPUT_BUFFER);
    }

    let printable = "";
    const flushPrintable = () => {
      if (!printable) return;
      const out = printable;
      printable = "";
      this.handlePrintableInput(out);
    };

    let i = 0;
    const s = this.inputBuf;
    while (i < s.length) {
      if (this.inPaste) {
        const endIdx = s.indexOf("\x1b[201~", i);
        if (endIdx !== -1) {
          this.pasteBuf += s.slice(i, endIdx);
          const cleaned = this.pasteBuf.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
          this.pasteBuf = "";
          this.inPaste = false;
          i = endIdx + 6;
          if (cleaned && !this.picker) this.emitType(cleaned);
          continue;
        }
        const safeCut = Math.max(i, s.length - 5);
        this.pasteBuf += s.slice(i, safeCut);
        if (this.pasteBuf.length > MAX_INPUT_BUFFER) {
          this.pasteBuf = this.pasteBuf.slice(-MAX_INPUT_BUFFER);
        }
        i = safeCut;
        break;
      }

      const code = s.charCodeAt(i);
      if (code === 0x1b) {
        flushPrintable();
        if (i + 1 >= s.length) {
          break;
        }
        const next = s[i + 1];

        if (next === "_" || next === "P" || next === "^" || next === "X") {
          const end = findSequenceEnd(s, i, 2);
          if (end === -1) break;
          i = end;
          continue;
        }

        if (next === "]") {
          const bel = s.indexOf("\x07", i + 2);
          const st = s.indexOf("\x1b\\", i + 2);
          if (bel === -1 && st === -1) break;
          if (bel !== -1 && (st === -1 || bel < st)) i = bel + 1;
          else i = st + 2;
          continue;
        }

        if (next === "O") {
          if (i + 2 >= s.length) break;
          const key = s[i + 2];
          i += 3;
          if (key === "A") this.handleKeyInput("ArrowUp");
          else if (key === "B") this.handleKeyInput("ArrowDown");
          else if (key === "C") this.handleKeyInput("ArrowRight");
          else if (key === "D") this.handleKeyInput("ArrowLeft");
          continue;
        }

        if (next === "[") {
          let j = i + 2;
          while (j < s.length) {
            const c = s.charCodeAt(j);
            if (c >= 0x40 && c <= 0x7e) break;
            j++;
          }
          if (j >= s.length) break;
          const params = s.slice(i + 2, j);
          const final = s[j];
          i = j + 1;

          if (params === "200" && final === "~") {
            this.inPaste = true;
            this.pasteBuf = "";
            continue;
          }
          if (params === "201" && final === "~") {
            continue;
          }

          if (params.startsWith("<") && (final === "M" || final === "m")) {
            const m = /^<(\d+);(\d+);(\d+)$/.exec(params);
            if (m) {
              this.handleMouse(Number(m[1]), Number(m[2]), Number(m[3]), final);
            }
            continue;
          }

          if (params === "" || params === "1") {
            if (final === "A") this.handleKeyInput("ArrowUp");
            else if (final === "B") this.handleKeyInput("ArrowDown");
            else if (final === "C") this.handleKeyInput("ArrowRight");
            else if (final === "D") this.handleKeyInput("ArrowLeft");
          }
          continue;
        }

        this.handleKeyInput("Escape");
        i += 1;
        continue;
      }

      if (code === 0x0d || code === 0x0a) {
        flushPrintable();
        this.handleKeyInput("Enter");
        i += 1;
        continue;
      }
      if (code === 0x7f || code === 0x08) {
        flushPrintable();
        this.handleKeyInput("Backspace");
        i += 1;
        continue;
      }
      if (code === 0x09) {
        flushPrintable();
        this.handleKeyInput("Tab");
        i += 1;
        continue;
      }
      if (code < 0x20) {
        flushPrintable();
        i += 1;
        continue;
      }

      const cp = s.codePointAt(i);
      const step = cp > 0xffff ? 2 : 1;
      printable += s.slice(i, i + step);
      i += step;
    }

    flushPrintable();
    this.inputBuf = s.slice(i);

    if (this.inputBuf === "\x1b" && !this.inPaste) {
      if (this.escTimeoutMs <= 0) {
        this.flushBareEscape();
      } else {
        this.escTimer = setTimeout(() => this.flushBareEscape(), this.escTimeoutMs);
        this.escTimer.unref?.();
      }
    }
  }
}
