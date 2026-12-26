import type { LusorPlatform } from './credentials.ts';

export type LusorDirectStateElement = Readonly<{
  ref?: string;
  frame?: readonly [number, number, number, number];
  text?: string;
  desc?: string;
  id?: string;
  class?: string;
  value?: string;
}>;

export type LusorDirectStateResult = Readonly<{
  type: 'state';
  ok: boolean;
  durationMs?: number;
  seq: number;
  elements: readonly LusorDirectStateElement[];
  elementCount: number;
  screenWidth?: number;
  screenHeight?: number;
}>;

export type LusorSnapshotRect = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

export type LusorRawSnapshotNode = Readonly<{
  index: number;
  type: string;
  label?: string;
  contentDescription?: string;
  value?: string;
  identifier?: string;
  rect?: LusorSnapshotRect;
  enabled: boolean;
  visibleToUser: boolean;
  hittable?: boolean;
  clickable?: boolean;
  depth: number;
}>;

export type LusorSnapshotResult = Readonly<{
  nodes: readonly LusorRawSnapshotNode[];
  backend: 'android' | 'xctest';
  producer: string;
  foregroundOwnerApp: null;
  viewport?: Readonly<{ width: number; height: number }>;
}>;

function parseRect(frame: readonly [number, number, number, number] | undefined): LusorSnapshotRect | undefined {
  if (!frame || frame.length !== 4) return undefined;
  const [x, y, width, height] = frame;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return undefined;
  }
  return { x, y, width, height };
}

function defaultElementType(platform: LusorPlatform): string {
  return platform === 'ios' ? 'XCUIElementTypeOther' : 'android.view.View';
}

export function buildLusorSnapshotResult(
  platform: LusorPlatform,
  state: LusorDirectStateResult,
): LusorSnapshotResult {
  const nodes: LusorRawSnapshotNode[] = state.elements.map((element, index) => {
    const rect = parseRect(element.frame);
    const label = element.text ?? element.desc;
    const contentDescription =
      element.text !== undefined && element.desc !== undefined && element.desc !== element.text
        ? element.desc
        : undefined;
    return {
      index,
      type: element.class?.trim() || defaultElementType(platform),
      ...(label !== undefined ? { label } : {}),
      ...(contentDescription !== undefined ? { contentDescription } : {}),
      ...(element.value !== undefined ? { value: element.value } : {}),
      ...(element.id !== undefined ? { identifier: element.id } : {}),
      ...(rect !== undefined ? { rect, hittable: true, clickable: true } : {}),
      enabled: true,
      visibleToUser: true,
      depth: 0,
    };
  });

  const viewport =
    typeof state.screenWidth === 'number' &&
    Number.isFinite(state.screenWidth) &&
    state.screenWidth > 0 &&
    typeof state.screenHeight === 'number' &&
    Number.isFinite(state.screenHeight) &&
    state.screenHeight > 0
      ? { width: Math.round(state.screenWidth), height: Math.round(state.screenHeight) }
      : undefined;

  return {
    nodes,
    backend: platform === 'ios' ? 'xctest' : 'android',
    producer: platform === 'ios' ? 'lusor-ios-tree' : 'lusor-android-tree',
    foregroundOwnerApp: null,
    ...(viewport === undefined ? {} : { viewport }),
  };
}
