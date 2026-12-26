export type ByokRead = "hybrid" | "screen";

export const BYOK_HYBRID_NOTE =
  "SCREEN READING (hybrid):\n" +
  "- phone_snapshot returns the UI accessibility tree with a monotonic seq and generational snapshot refs (e0, e1, ...). " +
  "Prefer phone_tap({ selector: { ref } }) and phone_type({ selector: { ref }, text }) for current-screen controls " +
  "(or declarative { text }, { desc }, or { res } selectors). On a stale ref, StaleRefError returns a fresh screen with updated " +
  "refs so you can recover in one turn.\n" +
  "- phone_screenshot returns a fresh PNG screenshot for you to look at, with its {width, height} in tap coordinates. Use it for what " +
  "the tree cannot show: images, icons, colours, canvas, layout, or controls with no label.\n" +
  "- Tap something you can only see on the screenshot with phone_tap({ selector: { x, y } }) in those tap coordinates. A {describe} " +
  "selector needs a screen checker, which this session does not have.";

export const BYOK_SCREEN_NOTE =
  "SCREEN READING (screen):\n" +
  "- This session reads the phone from raw screenshots only with no parsed element list or UI accessibility tree, so {ref}, {text}, " +
  "{desc}, {res} and {describe} selectors are unavailable.\n" +
  "- phone_snapshot and phone_screenshot both return a PNG screenshot with its {width, height} in tap coordinates. Call " +
  "phone_snapshot first to see the screen.\n" +
  "- Act by coordinates: phone_tap({ selector: { x, y } }), phone_longTap({ selector: { x, y } }), phone_swipe, phone_scroll, " +
  "phone_back, phone_home and phone_press for system keys. To type, tap the field, then run codemode with " +
  "`await tools.type({ text, capture: false })`.\n" +
  "- A direct device action returns a fresh screenshot of the screen it left. Look at it to confirm what changed before the next step.";

export const BYOK_SNAPSHOT_SCREEN_SNIPPET =
  "phone_snapshot({options?}): look at the screen without acting; returns the current screen as a PNG image plus JSON " +
  "{app, source: \"screenshot\", width, height}, the size in the tap coordinates phone_tap({selector: {x, y}}) and phone_swipe use. " +
  "It lists no UI elements, and no {describe} selector is available.";

export const BYOK_SNAPSHOT_SCREEN_DESCRIPTION =
  "Capture the current screen without performing any action. Returns it as a PNG image plus JSON {app, source: \"screenshot\", " +
  "width, height}, where width and height are the screen's size in tap coordinates. It lists no UI elements: act on what you see " +
  "with phone_tap({selector: {x, y}}), phone_swipe and the other coordinate and key actions.";

export const BYOK_SCREEN_NEEDS_VISION =
  "phone_snapshot: --read screen sends the phone's screenshots to this session's model, and that model does not accept image " +
  "inputs. Run again with a vision-capable model, or with --read tree to read the UI accessibility tree.";

export const BYOK_SCREEN_UNREAD =
  "This session reads the phone from screenshots only, so no screen was read here: call phone_snapshot to look at the screen.";

export interface ByokScreenShot {
  image: { data: string; mimeType: string };
  size: { width: number; height: number } | null;
  app: string;
  imageAnalysisAvailable: boolean;
}

export function formatByokScreenSnapshot(shot: ByokScreenShot) {
  if (!shot.imageAnalysisAvailable) {
    return {
      content: [{ type: "text" as const, text: BYOK_SCREEN_NEEDS_VISION }],
      details: { error: true, source: "screenshot", has_image: false, image_analysis_available: false } as Record<string, unknown>,
    };
  }
  const size = shot.size ? { width: Math.round(shot.size.width), height: Math.round(shot.size.height) } : null;
  const screen = { app: shot.app, source: "screenshot", ...(size ?? {}) };
  return {
    content: [
      { type: "image" as const, data: shot.image.data, mimeType: shot.image.mimeType },
      { type: "text" as const, text: JSON.stringify(screen) },
    ],
    details: { source: "screenshot", has_image: true, image_analysis_available: true, ...(size ?? {}) } as Record<string, unknown>,
    structuredContent: screen,
  };
}
