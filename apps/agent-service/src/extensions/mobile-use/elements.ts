import type { InteractiveElement, StructuredNode } from "@lusor/format";
import { paintedAbove } from "@lusor/local/paint-order";
import { boundsKey } from "@lusor/local/element-ids";
import { ownWord, sameRect, shortName, type ListIdentity, type ScrollWord } from "@lusor/local/scroll-signal";
import type { FrameFailureReason } from "@lusor/local/device-driver";

export interface IosFullSnapshot { tree: string; snapshot_id: string; size: { width: number; height: number }; filter: string; application?: string }
export type FrameMiss = { miss: string; reason?: FrameFailureReason };
export const IOS_TAP_COUNT_LIMIT = 10;
export const RECENT_INBOX_MESSAGES = 20;
export const RECENT_INBOX_CHARS = 4_000;
export const IOS_SET_VALUE_UNAVAILABLE =
  "set_value isn't available on this iPhone yet (its Lusor Mac app is older than 0.1.42). Set the wheel by tapping it, " +
  "one row per tap: tap at the wheel's centre x and at its centre y plus about one ninth of the wheel's height " +
  "(≈32 pt for a 291-pt wheel) to move one row down the list (the value increases), or minus that to move one row up " +
  "(the value decreases); read the wheel's value after each tap.";
export const IOS_SET_VALUE_UNAVAILABLE_DETAILS = { error: true, reason: "set_value_unavailable", platform: "ios" };

function isTextBlock(block: unknown): block is { type: "text"; text: string } {
  return (
    typeof block === "object" &&
    block !== null &&
    "type" in block &&
    block.type === "text" &&
    "text" in block &&
    typeof block.text === "string"
  );
}

function toolResultContent(result: unknown, headed?: string): unknown[] {
  if (!result || typeof result !== "object" || !("content" in result)) return [];
  const all = result.content;
  if (!Array.isArray(all)) return [];
  const lead = all[0];
  return headed !== undefined && isTextBlock(lead) && lead.text === headed ? all.slice(1) : all;
}

export function firstToolResultText(result: unknown, headed?: string): string {
  if (typeof result === "string") return result;
  const firstText = toolResultContent(result, headed).find(isTextBlock);
  return firstText?.text ?? "";
}

export function allToolResultText(result: unknown, headed?: string): string {
  if (typeof result === "string") return result;
  const texts: string[] = [];
  for (const block of toolResultContent(result, headed)) {
    if (isTextBlock(block)) texts.push(block.text);
  }
  return texts.join("\n");
}

export const FILE_EXTENSION_VALUE = /^\.[A-Za-z0-9]{1,8}(?:\.[A-Za-z0-9]{1,8})?$/;

/** A cached interactive element for `tap_element`: `formatElements`'s `interactive[]` entry plus its source node. */
export interface IndexedElement {
  ref?: string;
  index: number;
  bounds: { left: number; top: number; right: number; bottom: number };
  /** Best-effort display label for the element (text → content_desc → ""). */
  text: string;
  stable_id: string;
  resource_id: string;
  class_name: string;
  /** The node's accessibility label and focus, when the structured capture carries them. */
  content_desc?: string;
  focused?: boolean;
  /** The node's own text as the read showed it (no content_desc fallback); absent on the legacy string path. */
  field_text?: string;
  /** The field's hint as the capture sends it. */
  hint?: string;
  password?: boolean;
}

export type IosTypedField = Pick<IndexedElement, "text" | "class_name" | "resource_id">;

function nodeDisplayText(node: StructuredNode | undefined): string {
  if (!node) return "";
  if (node.text && node.text.length > 0) return node.text;
  if (node.content_desc && node.content_desc.length > 0) return node.content_desc;
  return "";
}

export function buildIndexedElements(
  interactive: ReadonlyArray<InteractiveElement>,
  nodes: ReadonlyArray<StructuredNode>,
): IndexedElement[] {
  const nodeById = new Map<string, StructuredNode>();
  for (const n of nodes) nodeById.set(n.stable_id, n);
  return interactive.map((e) => {
    const node = nodeById.get(e.stable_id);
    const hint = (node as { hint?: unknown } | undefined)?.hint;
    return {
      index: e.index,
      bounds: { ...e.bounds },
      stable_id: e.stable_id,
      text: nodeDisplayText(node),
      resource_id: node?.resource_id ?? "",
      class_name: node?.class_name ?? "",
      content_desc: node?.content_desc ?? "",
      focused: node?.flags?.focused === true,
      field_text: node?.text ?? "",
      ...(typeof hint === "string" ? { hint } : {}),
      ...(node?.flags?.password === true ? { password: true } : {}),
    };
  });
}

export function parseInteractiveElementsLegacy(elementsStr: string): IndexedElement[] {
  if (!elementsStr) return [];
  const results: IndexedElement[] = [];
  const lineRegex = /^\s*\[(\d+)\].*\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]\s*$/;
  const textRegex = /\/>\s*"((?:[^"\\]|\\.)*)"/;
  for (const line of elementsStr.split("\n")) {
    const m = lineRegex.exec(line);
    if (!m) continue;
    const index = parseInt(m[1]!, 10);
    const left = parseInt(m[2]!, 10);
    const top = parseInt(m[3]!, 10);
    const right = parseInt(m[4]!, 10);
    const bottom = parseInt(m[5]!, 10);
    let text = "";
    const textMatch = textRegex.exec(line);
    if (textMatch && typeof textMatch[1] === "string") text = textMatch[1];
    results.push({
      index,
      bounds: { left, top, right, bottom },
      text,
      stable_id: "",
      resource_id: "",
      class_name: "",
    });
  }
  return results;
}

const SCROLL_X_CAP = 0.85;

interface ScrollRect { left: number; top: number; right: number; bottom: number }

export interface ScrollArea {
  container?: ScrollRect;
  ownForward?: boolean;
  anyForward?: boolean;
  obstacles?: ScrollRect[];
  covers?: ScrollRect[];
  key?: string;
  scroll?: ScrollWord;
  list?: ListIdentity;
}

function containerKey(nodes: readonly StructuredNode[], i: number, size: { width: number; height: number }): string | undefined {
  const own = nodes[i]!;
  if (!own.bounds) return undefined;
  const rid = own.resource_id ?? "";
  const pkg = rid.includes(":") ? rid.slice(0, rid.indexOf(":")) : "";
  let end = i + 1;
  while (end < nodes.length && nodes[end]!.depth > own.depth) end++;
  const clip = (b: ScrollRect): ScrollRect => ({ left: Math.max(0, b.left), top: Math.max(0, b.top), right: Math.min(size.width, b.right), bottom: Math.min(size.height, b.bottom) });
  const overlaps = (b: ScrollRect, c: ScrollRect) => b.left < c.right && b.right > c.left && b.top < c.bottom && b.bottom > c.top;
  const c = clip(own.bounds);
  const chrome = nodes.flatMap((n, k) => {
    const t = (n.text || n.content_desc || "").replace(/\s+/g, " ").trim().toLowerCase();
    return t && (k < i || k >= end) && n.bounds && !overlaps(clip(n.bounds), c) && (n.resource_id ?? "").startsWith(`${pkg}:`) ? [t] : [];
  });
  return pkg && chrome.length > 0 ? `${rid}|${own.class_name}|${[...new Set(chrome)].sort().join("|")}` : undefined;
}

/**
 * The fields of a read that show their hint, by bounds: the capture's own `hint` flag, or a text equal to the field's hint. Their
 * text is no query the screen's lists could reflect.
 */
export function hintFields(nodes: readonly (StructuredNode & { hint?: unknown })[]): Set<string> {
  const out = new Set<string>();
  for (const n of nodes) {
    if (typeof n.hint !== "string" || !n.hint || !n.bounds) continue;
    if (!n.text || n.text === n.hint) out.add(boundsKey([n.bounds.left, n.bounds.top, n.bounds.right, n.bounds.bottom]));
  }
  return out;
}

export function scopeOf(nodes: readonly StructuredNode[], size: { width: number; height: number } | undefined): (list: ListIdentity) => string | undefined {
  return (l) => {
    if (!size) return undefined;
    const hits = nodes.flatMap((n, i) => (n.offscreen !== true && n.bounds && shortName(n.class_name, ".") === l.cls && shortName(n.resource_id, "/") === l.rid && sameRect(n.bounds, l) ? [i] : []));
    return hits.length === 1 ? (containerKey(nodes, hits[0]!, size) ?? "") : undefined;
  };
}

export function scrollAreaFromNodes(nodes: readonly StructuredNode[], size: { width: number; height: number }): ScrollArea {
  const clip = (b: ScrollRect): ScrollRect => ({
    left: Math.max(0, b.left), top: Math.max(0, b.top), right: Math.min(size.width, b.right), bottom: Math.min(size.height, b.bottom),
  });
  const area = (b: ScrollRect) => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
  const overlaps = (b: ScrollRect, c: ScrollRect) => b.left < c.right && b.right > c.left && b.top < c.bottom && b.bottom > c.top;
  const subtreeEnd = (i: number) => {
    let end = i + 1;
    while (end < nodes.length && nodes[end]!.depth > nodes[i]!.depth) end++;
    return end;
  };
  const all = nodes.flatMap((n, i) => {
    if (!n.flags?.scrollable || !n.bounds || n.visibility_pct <= 0) return [];
    const b = clip(n.bounds);
    return b.right - b.left >= size.width * 0.1 && b.bottom - b.top >= size.height * 0.04 ? [{ i, b, depth: n.depth }] : [];
  });
  if (all.length === 0) return {};
  const reachable = all.filter((c) => c.b.left < Math.floor(size.width * SCROLL_X_CAP));
  const candidates = reachable.length > 0 ? reachable : all;
  const large = candidates.filter((c) => c.b.bottom - c.b.top >= size.height / 4 && c.b.right - c.b.left >= size.width * 0.4);
  const pool = large.length > 0 ? large : candidates;
  const largest = Math.max(...pool.map((c) => area(c.b)));
  let pick = pool.filter((c) => area(c.b) >= largest / 2).reduce((a, c) => (c.depth > a.depth ? c : a));
  const end = subtreeEnd(pick.i);
  const above = candidates.filter((c) => c.i >= end && c.b.bottom - c.b.top >= size.height * 0.12 && overlaps(c.b, pick.b));
  if (above.length > 0) pick = above[above.length - 1]!;
  const c = pick.b;
  const over = (n: StructuredNode, shown: boolean) => {
    if (!n.bounds || (shown && n.visibility_pct <= 0)) return undefined;
    const b = clip(n.bounds);
    const encloses = b.left <= c.left && b.top <= c.top && b.right >= c.right && b.bottom >= c.bottom;
    return overlaps(b, c) && !encloses ? b : undefined;
  };
  const tappable = (n: StructuredNode) => Boolean(n.flags?.clickable || n.flags?.long_clickable);
  const obstacles = nodes.slice(subtreeEnd(pick.i)).flatMap((n) => {
    const b = tappable(n) ? over(n, false) : undefined;
    return b ? [b] : [];
  });
  const drawnAfter = subtreeEnd(pick.i);
  const covers = nodes.flatMap((n, i) => {
    if (i < drawnAfter) return [];
    const b = over(n, true);
    return b && nodes.slice(i, subtreeEnd(i)).some(tappable) ? [b] : [];
  });
  const key = containerKey(nodes, pick.i, size);
  const own = nodes[pick.i]!;
  const ident: ListIdentity | undefined = /(?:RecyclerView|ListView|GridView)$/.test(own.class_name ?? "") && own.bounds
    ? { cls: shortName(own.class_name, "."), rid: shortName(own.resource_id, "/"), ...own.bounds }
    : undefined;
  const word = ident ? ownWord(nodes, ident) : undefined;
  const ownForward = typeof own.can_scroll_forward === "boolean" ? own.can_scroll_forward : undefined;
  const anyForward = nodes.some((n) => n.visibility_pct > 0 && n.flags?.scrollable && n.can_scroll_forward !== false);
  return { container: c, obstacles, covers, ...(key ? { key } : {}), ...(word ? { scroll: word } : {}), ...(ident ? { list: ident } : {}),
    ...(ownForward !== undefined ? { ownForward, anyForward } : {}) };
}

type TapHit = { point: [number, number]; covers: ScrollRect[] } | { covered: true; by: string; byId?: string };

function coverName(n: StructuredNode, b: ScrollRect): string {
  return JSON.stringify(n.text || n.content_desc || n.resource_id || `${n.class_name.split(".").pop()} at [${b.left},${b.top}][${b.right},${b.bottom}]`);
}

export function visibleTapPoint(
  target: ScrollRect,
  nodes: readonly StructuredNode[],
  stableId: string,
  size: { width: number; height: number } | undefined,
  extra: ReadonlyArray<{ b: ScrollRect; by: string }> = [],
): TapHit {
  const clip = (b: ScrollRect): ScrollRect => size
    ? { left: Math.max(0, b.left), top: Math.max(0, b.top), right: Math.min(size.width, b.right), bottom: Math.min(size.height, b.bottom) }
    : b;
  const overlaps = (b: ScrollRect, c: ScrollRect) => b.left < c.right && b.right > c.left && b.top < c.bottom && b.bottom > c.top;
  const encloses = (b: ScrollRect, c: ScrollRect) => b.left <= c.left && b.top <= c.top && b.right >= c.right && b.bottom >= c.bottom;
  const area = (b: ScrollRect) => Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
  const t = clip(target);
  const covers: Array<{ b: ScrollRect; by: string; id?: string }> = [];
  const i = nodes.findIndex((n) => n.stable_id === stableId);
  if (i < 0) {
    for (const e of extra) if (!encloses(t, clip(e.b))) covers.push({ b: clip(e.b), by: e.by });
  } else {
    const parent: number[] = [];
    const last: number[] = [];
    const stack: number[] = [];
    nodes.forEach((n, k) => {
      while (stack.length && nodes[stack[stack.length - 1]!]!.depth >= n.depth) last[stack.pop()!] = k;
      parent.push(n.depth > 0 && stack.length ? stack[stack.length - 1]! : -1);
      stack.push(k);
    });
    for (const k of stack) last[k] = nodes.length;
    const chain = new Map<number, number>();
    for (let c = i; parent[c]! >= 0; c = parent[c]!) chain.set(parent[c]!, c);
    const tappable = (n: StructuredNode) => Boolean((n.flags?.clickable || n.flags?.long_clickable) && n.bounds && n.visibility_pct > 0);
    const key = (r: ScrollRect) => `${r.left},${r.top},${r.right},${r.bottom}`;
    const stacked = new Map<number, boolean>();
    const isStacked = (own: number, branch: number) => {
      if (!stacked.has(branch)) {
        const mine = new Set(nodes.slice(own, last[own]).filter(tappable).map((n) => key(n.bounds)));
        stacked.set(branch, nodes.slice(branch, last[branch]).some((n) => tappable(n) && mine.has(key(n.bounds))));
      }
      return stacked.get(branch)!;
    };
    let root = i;
    while (parent[root]! >= 0) root = parent[root]!;
    const windowArea = area(clip(nodes[root]!.bounds));
    const isScrim = (k: number) => area(clip(nodes[k]!.bounds)) >= 0.9 * windowArea &&
      !nodes.slice(k + 1, last[k]).some((d) => d.text || d.content_desc);
    for (let k = 0; k < nodes.length; k++) {
      if ((k >= i && k < last[i]!) || chain.has(k)) continue;
      const n = nodes[k]!;
      if (!tappable(n)) continue;
      const b = clip(n.bounds);
      if (area(b) <= 0 || !overlaps(b, t)) continue;
      let branch = k;
      while (parent[branch]! >= 0 && !chain.has(parent[branch]!)) branch = parent[branch]!;
      const lca = parent[branch]!;
      if (lca >= 0) {
        const own = chain.get(lca)!;
        const above = paintedAbove(nodes[branch], nodes[own]);
        if (above === false) continue;
        const treeCovers = k > i &&
          (own === i || isScrim(k) || !(area(clip(nodes[branch]!.bounds)) >= area(clip(nodes[own]!.bounds)) || isStacked(own, branch)));
        if (above === undefined ? !treeCovers
          : !treeCovers && !nodes.slice(branch, last[branch]).some((d) => d.text?.trim() || d.content_desc?.trim())) continue;
      } else if (k < i) continue;
      covers.push({ b, by: coverName(n, b), id: n.stable_id });
    }
  }
  const centre: [number, number] = [Math.round((t.left + t.right) / 2), Math.round((t.top + t.bottom) / 2)];
  if (t.right <= t.left || t.bottom <= t.top) return { covered: true, by: '"the screen edge"' };
  if (covers.length === 0) return { point: centre, covers: [] };
  const pad = 3;
  const hit = (x: number, y: number, c: ScrollRect) => x >= c.left - pad && x <= c.right + pad && y >= c.top - pad && y <= c.bottom + pad;
  const cuts = (lo: number, hi: number, edges: number[]) => {
    const pts = [lo, ...edges.filter((e) => e > lo && e < hi).sort((a, b) => a - b), hi];
    const mids: number[] = [];
    for (let k = 0; k + 1 < pts.length; k++) mids.push(Math.round((pts[k]! + pts[k + 1]!) / 2));
    return mids;
  };
  const xs = [centre[0], ...cuts(t.left, t.right, covers.flatMap((c) => [c.b.left, c.b.right]))];
  const ys = [centre[1], ...cuts(t.top, t.bottom, covers.flatMap((c) => [c.b.top, c.b.bottom]))];
  let best: [number, number] | undefined;
  let bestD = Infinity;
  for (const x of xs) for (const y of ys) {
    if (covers.some((c) => hit(x, y, c.b))) continue;
    const d = (x - centre[0]) ** 2 + (y - centre[1]) ** 2;
    if (d < bestD) { bestD = d; best = [x, y]; }
  }
  if (!best) return { covered: true, by: covers[0]!.by, byId: covers[0]!.id };
  return { point: best, covers: covers.map((c) => c.b) };
}

export const TREE_UNAVAILABLE_STEER = " The accessibility tree is unavailable right now — do not wait or keep retrying phone_snapshot. " +
  "Use phone_screenshot to read the screen and phone_tap/phone_type with {describe: ...} to act.";
