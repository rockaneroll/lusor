import { describe, expect, test } from "bun:test";
import { parseImageCheck, refuseChecksUsing } from "../src/image-regions.js";
import { createInteractEngine, type InteractElement } from "../src/interact-engine.js";

describe("parseImageCheck { ref } support", () => {
  test("accepts canonical, @-prefixed, inline-seq, and explicit-seq snapshot refs alongside screen/box/element", () => {
    const parsed = parseImageCheck(
      {
        full: "screen",
        a: { ref: "e0" },
        b: { ref: "@e2" },
        c: { ref: "s3:e4" },
        d: { ref: "e5", seq: 7 },
        e: { ref: "s7:e6", seq: 7 },
        boxImg: { box: [10, 20, 110, 120] },
        legacy: { element: 1 },
      },
      {
        pick: {
          instructions: "Which of `a`, `b`, `c`, `d`, `e` matches `boxImg`?",
          criteria: { a: "`a`", b: "`b`" },
        },
      },
    );
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.badImages).toEqual({});
    expect(parsed.images.full).toBe("screen");
    expect(parsed.images.a).toEqual({ ref: "e0" });
    expect(parsed.images.b).toEqual({ ref: "e2" });
    expect(parsed.images.c).toEqual({ ref: "e4", seq: 3 });
    expect(parsed.images.d).toEqual({ ref: "e5", seq: 7 });
    expect(parsed.images.e).toEqual({ ref: "e6", seq: 7 });
    expect(parsed.images.boxImg).toEqual({ box: [10, 20, 110, 120] });
    expect(parsed.images.legacy).toEqual({ element: 1 });
  });

  test("rejects malformed refs, negative seq, and conflicting inline vs explicit seq", () => {
    const parsed = parseImageCheck(
      {
        good: { ref: "e1" },
        badRef: { ref: "button1" },
        badSeq: { ref: "e1", seq: -1 },
        conflict: { ref: "s2:e1", seq: 3 },
        extra: { ref: "e1", box: [0, 0, 10, 10] },
      },
      {
        okCheck: { instructions: "Is `good` red?" },
        badCheck: { instructions: "Compare `badRef`, `badSeq`, `conflict`, `extra`" },
      },
    );
    expect("error" in parsed).toBe(false);
    if ("error" in parsed) return;
    expect(parsed.images.good).toEqual({ ref: "e1" });
    expect(parsed.badImages.badRef).toContain("not a valid snapshot ref");
    expect(parsed.badImages.badRef).toContain("phone_snapshot");
    expect(parsed.badImages.badSeq).toContain("invalid snapshot seq");
    expect(parsed.badImages.conflict).toContain("conflicting snapshot seq");
    expect(parsed.badImages.extra).toContain('{ref: "e0"}');

    refuseChecksUsing(parsed);
    expect(parsed.checks.okCheck).toBeDefined();
    expect(parsed.checks.badCheck).toBeUndefined();
    expect(parsed.refused.badCheck).toContain("badRef");
  });
});

describe("InteractEngine real_tree serialized screen seq + ref stamping", () => {
  test("stamps top-level seq and per-element ref e0..eN on real_tree JSON screens", () => {
    const els: InteractElement[] = [
      { index: null, label: "Settings", desc: "", ident: "title", cls: "TextView", frame: [40, 80, 260, 60] },
      { index: 1, label: "General", desc: "General", ident: "row_general", cls: "Button", frame: [20, 180, 350, 60] },
    ];
    const engine = createInteractEngine<InteractElement>({
      platform: "android",
      readMode: "tree",
      size: () => ({ width: 393, height: 852 }),
      readScreen: async () => ({
        text: JSON.stringify({
          app: "com.android.settings",
          title: "Settings",
          elements: [
            { type: "TextView", text: "Settings", res: "title", box: [40, 80, 300, 140] },
            { type: "Button", text: "General", desc: "General", res: "row_general", box: [20, 180, 370, 240] },
          ],
        }),
        els,
        size: { width: 393, height: 852 },
        source: "tree",
      }),
      dispatch: async () => ({ ok: true }),
    });

    const adopted = engine.adoptRead({
      text: JSON.stringify({
        app: "com.android.settings",
        title: "Settings",
        elements: [
          { type: "TextView", text: "Settings", res: "title", box: [40, 80, 300, 140] },
          { type: "Button", text: "General", desc: "General", res: "row_general", box: [20, 180, 370, 240] },
        ],
      }),
      els,
      size: { width: 393, height: 852 },
      source: "tree",
    });

    const json = JSON.parse(adopted.text) as {
      seq: number;
      app: string;
      elements: Array<{ ref: string; type: string; text?: string }>;
    };
    expect(json.seq).toBe(1);
    expect(json.app).toBe("com.android.settings");
    expect(json.elements.map((e) => e.ref)).toEqual(["e0", "e1"]);
    expect(engine.resolveSnapshotRef("e1", 1)?.semanticLabel).toBe("General");
  });
});
