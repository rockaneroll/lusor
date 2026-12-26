import { describe, expect, test } from "bun:test";
import type { IndexedElement } from "../src/extensions/mobile-use/elements.js";
import type { MobileSession } from "../src/extensions/mobile-use/session.js";
import {
  classifyClearedField,
  createTyping,
  matchesWithClearedPlaceholder,
  normalizeFieldText,
  typedDisplayMatches,
  type TypeMismatch,
} from "../src/extensions/mobile-use/typing.js";

function makeField(overrides: Partial<IndexedElement> = {}): IndexedElement {
  const text = overrides.text ?? "";
  return {
    index: 1,
    bounds: { left: 20, top: 100, right: 380, bottom: 160 },
    text,
    stable_id: "field-1",
    resource_id: "com.example.app:id/search_input",
    class_name: "android.widget.EditText",
    focused: true,
    field_text: "field_text" in overrides ? overrides.field_text : text,
    ...overrides,
  };
}

interface DispatchedCall {
  verb: string;
  params: Record<string, unknown>;
}

function makeTypingHarness(opts: {
  captures: IndexedElement[][];
  stealthInput?: boolean;
  dispatchResults?: Array<{ ok: true } | { ok: false; error_message: string; status?: number }>;
}) {
  const dispatched: DispatchedCall[] = [];
  const logs: string[] = [];
  let captureIdx = 0;
  let dispatchIdx = 0;

  const session = {
    config: {
      session_id: "s-typing-clear",
      stealth_input: opts.stealthInput ?? true,
    },
    egress: {
      scrub: (s: string) => s,
      project: (s: string) => s,
      hasSecret: () => false,
    },
    console: {
      info: (msg: string) => logs.push(msg),
      log: () => {},
      warn: () => {},
      error: () => {},
    },
    pi: {
      on: () => {},
    },
    screenshotsBlocked: () => false,
    provenance: { note: () => "" },
    lastInteractiveElements: [] as IndexedElement[],
    deviceMutationSeq: 1,
    matchTypedField: (els: readonly IndexedElement[], target: IndexedElement) =>
      els.find((e) => e.resource_id === target.resource_id && e.class_name === target.class_name),
    dispatchTypedVerb: async (verb: string, params: Record<string, unknown>) => {
      dispatched.push({ verb, params });
      const result = opts.dispatchResults?.[dispatchIdx] ?? { ok: true as const };
      dispatchIdx++;
      return result;
    },
    maybeCapture: async () => {
      const next = opts.captures[captureIdx] ?? opts.captures[opts.captures.length - 1] ?? [];
      captureIdx++;
      session.lastInteractiveElements = next;
      return { shown: "", elements: "" };
    },
  };

  const typing = createTyping(session as unknown as MobileSession);
  return { typing, dispatched, logs };
}

describe("normalizeFieldText and hint matching", () => {
  test("strips leading and trailing zero-width format characters and whitespace", () => {
    expect(normalizeFieldText("\u200bSearch or ask")).toBe("Search or ask");
    expect(normalizeFieldText(" \uFEFF\u200C\u200D\u2060Search\u200B ")).toBe("Search");
    expect(normalizeFieldText("\u200b\u2060\uFEFF   ")).toBe("");
  });

  test("preserves internal ZWJ and ZWNJ joiners in normalizeFieldText", () => {
    const familyEmoji = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
    const persianWord = "می\u200Cخواهم";

    expect(normalizeFieldText(` \u200B${familyEmoji}\uFEFF `)).toBe(familyEmoji);
    expect(normalizeFieldText(`\u200B${persianWord}\u2060`)).toBe(persianWord);
  });

  test("typedDisplayMatches rejects glued placeholder-prefixed text and requires a hint separator", () => {
    expect(typedDisplayMatches("\u200bSearch or askmaple", "maple", false, "Search or ask")).toBe(false);
    expect(typedDisplayMatches("Search or askmaple", "maple", false, "Search or ask")).toBe(false);
    expect(typedDisplayMatches("Search or ask\nmaple", "maple", false, "Search or ask")).toBe(true);
    expect(typedDisplayMatches("maple, Search or ask", "maple", false, "Search or ask")).toBe(true);
  });

  test("typedDisplayMatches preserves internal joiners when removing leading or trailing hints", () => {
    const familyEmoji = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
    const persianWord = "می\u200Cخواهم";

    expect(typedDisplayMatches(`Search or ask: ${persianWord}`, persianWord, false, "Search or ask")).toBe(true);
    expect(typedDisplayMatches(`Search or ask: ${familyEmoji}`, familyEmoji, false, "Search or ask")).toBe(true);
    expect(typedDisplayMatches(`${familyEmoji}, Search or ask`, familyEmoji, false, "\u200bSearch or ask")).toBe(true);
    expect(typedDisplayMatches(`${persianWord} Search or ask`, persianWord, false, "Search or ask")).toBe(true);
    expect(typedDisplayMatches(`Search or ask: میخواهم`, persianWord, false, "Search or ask")).toBe(false);
  });
});

describe("classifyClearedField", () => {
  test("recognizes unflagged placeholder after typed suffix is cleared when preTypeField matches", () => {
    const preTypeField = makeField({ text: "\u200bSearch or ask" });
    const beforeField = makeField({ text: "\u200bSearch or askmaple" });
    const afterField = makeField({ text: "Search or ask" });
    const first: TypeMismatch = { actual: beforeField.text, moved: false, field: beforeField };

    expect(classifyClearedField({ afterField, first, typed: "maple", preTypeField })).toBe("placeholder");
  });

  test("handles suffix or prefix typed text with optional separating space when preTypeField matches", () => {
    const preTypeField = makeField({ text: "\u200bSearch or ask" });
    const suffixSpaceBefore = makeField({ text: "\u200bSearch or ask maple" });
    const prefixBefore = makeField({ text: "maple\u200bSearch or ask" });
    const prefixSpaceBefore = makeField({ text: "maple Search or ask" });
    const afterField = makeField({ text: "\u200bSearch or ask" });

    expect(
      classifyClearedField({
        afterField,
        first: { actual: suffixSpaceBefore.text, moved: false, field: suffixSpaceBefore },
        typed: "maple",
        preTypeField,
      }),
    ).toBe("placeholder");
    expect(
      classifyClearedField({
        afterField,
        first: { actual: prefixBefore.text, moved: false, field: prefixBefore },
        typed: "maple",
        preTypeField,
      }),
    ).toBe("placeholder");
    expect(
      classifyClearedField({
        afterField,
        first: { actual: prefixSpaceBefore.text, moved: false, field: prefixSpaceBefore },
        typed: "maple",
        preTypeField,
      }),
    ).toBe("placeholder");
  });

  test("rejects residual real text without matching pre-type placeholder as not_empty", () => {
    const beforeField = makeField({ text: "9123" });
    const afterField = makeField({ text: "9" });
    const first: TypeMismatch = { actual: beforeField.text, moved: false, field: beforeField };

    expect(
      classifyClearedField({
        afterField,
        first,
        typed: "123",
      }),
    ).toBe("not_empty");
    expect(
      classifyClearedField({
        afterField,
        first,
        typed: "123",
        preTypeField: makeField({ text: "" }),
      }),
    ).toBe("not_empty");
    expect(
      classifyClearedField({
        afterField,
        first,
        typed: "123",
        preTypeField: makeField({ text: "Search or ask" }),
      }),
    ).toBe("not_empty");
  });

  test("recognizes flagged hint with zero-width prefix as placeholder even when text did not change", () => {
    const beforeField = makeField({
      text: "\u200bSearch or ask",
      hint: "Search or ask",
    });
    const afterField = makeField({
      text: "\u200bSearch or ask",
      hint: "Search or ask",
    });
    const first: TypeMismatch = { actual: beforeField.text, moved: false, field: beforeField };

    expect(classifyClearedField({ afterField, first, typed: "maple" })).toBe("placeholder");
  });

  test("recognizes pre-type placeholder restored after partial type", () => {
    const preTypeField = makeField({ text: "\u200bSearch or ask" });
    const beforeField = makeField({ text: "\u200bSearch or asksam" });
    const afterField = makeField({ text: "Search or ask" });
    const first: TypeMismatch = { actual: beforeField.text, moved: false, field: beforeField };

    expect(
      classifyClearedField({
        afterField,
        first,
        typed: "sample query",
        preTypeField,
      }),
    ).toBe("placeholder");
  });

  test("returns empty when post-clear text is empty or only zero-width characters", () => {
    const beforeField = makeField({ text: "oldmaple" });
    const first: TypeMismatch = { actual: beforeField.text, moved: false, field: beforeField };

    expect(classifyClearedField({ afterField: makeField({ text: "" }), first, typed: "maple" })).toBe("empty");
    expect(
      classifyClearedField({ afterField: makeField({ text: "\u200b \uFEFF" }), first, typed: "maple" }),
    ).toBe("empty");
  });

  test("rejects no-op clear without flagged hint as not_empty", () => {
    const preTypeField = makeField({ text: "Search or ask" });
    const unchanged = makeField({ text: "Search or ask" });
    const first: TypeMismatch = { actual: unchanged.text, moved: false, field: unchanged };

    expect(
      classifyClearedField({
        afterField: unchanged,
        first,
        typed: "maple",
        preTypeField,
      }),
    ).toBe("not_empty");
  });

  test("rejects partial or unrelated post-clear text as not_empty", () => {
    const preTypeField = makeField({ text: "Search or ask" });
    const beforeField = makeField({ text: "existing draft maple" });
    const afterField = makeField({ text: "existing" });
    const first: TypeMismatch = { actual: beforeField.text, moved: false, field: beforeField };

    expect(
      classifyClearedField({
        afterField,
        first,
        typed: "maple",
        preTypeField,
      }),
    ).toBe("not_empty");
  });

  test("aborts non-empty password and secret fields as not_empty", () => {
    const pwBefore = makeField({
      text: "Enter passwordsecret",
      password: true,
      resource_id: "com.example:id/input",
    });
    const pwAfter = makeField({
      text: "Enter password",
      hint: "Enter password",
      password: true,
      resource_id: "com.example:id/input",
    });
    expect(
      classifyClearedField({
        afterField: pwAfter,
        first: { actual: pwBefore.text, moved: false, field: pwBefore },
        typed: "secret",
        preTypeField: makeField({ text: "Enter password", password: true, resource_id: "com.example:id/input" }),
      }),
    ).toBe("not_empty");

    const secureIdBefore = makeField({
      text: "PIN1234",
      resource_id: "com.example:id/password_field",
    });
    const secureIdAfter = makeField({
      text: "PIN",
      resource_id: "com.example:id/password_field",
    });
    expect(
      classifyClearedField({
        afterField: secureIdAfter,
        first: { actual: secureIdBefore.text, moved: false, field: secureIdBefore },
        typed: "1234",
      }),
    ).toBe("not_empty");

    const maskedBefore = makeField({ text: "••••••1234", resource_id: "com.example:id/input" });
    const maskedAfter = makeField({ text: "••••••", resource_id: "com.example:id/input" });
    expect(
      classifyClearedField({
        afterField: maskedAfter,
        first: { actual: maskedBefore.text, moved: false, field: maskedBefore },
        typed: "1234",
      }),
    ).toBe("not_empty");

    const emptyPassword = makeField({ text: "", password: true, resource_id: "com.example:id/password_field" });
    expect(
      classifyClearedField({
        afterField: emptyPassword,
        first: { actual: "••••", moved: false, field: maskedAfter },
        typed: "secret",
      }),
    ).toBe("empty");
  });
});

describe("retypeAndReadBack clear flag behavior", () => {
  test("sends clear: true on retry when clear leaves only an unflagged placeholder", async () => {
    const preTypeField = makeField({ text: "\u200bSearch or ask" });
    const beforeField = makeField({ text: "\u200bSearch or askmaple" });
    const afterClearField = makeField({ text: "Search or ask" });
    const afterRetypeField = makeField({ text: "maple" });

    const { typing, dispatched, logs } = makeTypingHarness({
      captures: [[afterClearField], [afterRetypeField]],
    });

    const mismatch = await typing.retypeAndReadBack(
      { actual: beforeField.text, moved: false, field: beforeField },
      "maple",
      undefined,
      {},
      undefined,
      preTypeField,
    );

    expect(mismatch).toBeNull();
    expect(dispatched.map((c) => c.verb)).toEqual(["clear", "type"]);
    expect(dispatched[1]?.params.clear).toBe(true);
    expect(dispatched[1]?.params.text).toBe("maple");
    expect(logs.some((l) => l.includes('"clear":"placeholder"'))).toBe(true);
  });

  test("detects glued placeholder-prefixed first fill with hint and retries via clear then type(clear: true)", async () => {
    const preTypeField = makeField({ text: "\u200bSearch or ask", hint: "Search or ask" });
    const afterFirstFill = makeField({ text: "\u200bSearch or askmaple", hint: "Search or ask" });
    const afterClearField = makeField({ text: "\u200bSearch or ask", hint: "Search or ask" });
    const afterRetypeField = makeField({ text: "maple", hint: "Search or ask" });

    const { typing, dispatched, logs } = makeTypingHarness({
      captures: [[afterFirstFill], [afterClearField], [afterRetypeField]],
    });

    const firstMismatch = await typing.typedFieldMismatch(preTypeField, "maple", undefined);
    expect(firstMismatch).not.toBeNull();
    expect(firstMismatch?.actual).toBe("\u200bSearch or askmaple");

    const retryMismatch = await typing.retypeAndReadBack(
      firstMismatch!,
      "maple",
      undefined,
      {},
      undefined,
      preTypeField,
    );

    expect(retryMismatch).toBeNull();
    expect(dispatched.map((c) => c.verb)).toEqual(["clear", "type"]);
    expect(dispatched[1]?.params.clear).toBe(true);
    expect(dispatched[1]?.params.text).toBe("maple");
    expect(logs.some((l) => l.includes('"clear":"placeholder"'))).toBe(true);
  });

  test("sends clear: true on retry when clear leaves a flagged hint with zero-width prefix", async () => {
    const beforeField = makeField({
      text: "\u200bSearch or ask",
      hint: "Search or ask",
    });
    const afterClearField = makeField({
      text: "\u200bSearch or ask",
      hint: "Search or ask",
    });
    const afterRetypeField = makeField({
      text: "maple",
      hint: "Search or ask",
    });

    const { typing, dispatched } = makeTypingHarness({
      captures: [[afterClearField], [afterRetypeField]],
    });

    const mismatch = await typing.retypeAndReadBack(
      { actual: beforeField.text, moved: false, field: beforeField },
      "maple",
      undefined,
    );

    expect(mismatch).toBeNull();
    expect(dispatched.map((c) => c.verb)).toEqual(["clear", "type"]);
    expect(dispatched[1]?.params.clear).toBe(true);
  });

  test("sends clear: false on retry when clear leaves the field genuinely empty", async () => {
    const beforeField = makeField({ text: "stalemaple" });
    const afterClearField = makeField({ text: "" });
    const afterRetypeField = makeField({ text: "maple" });

    const { typing, dispatched, logs } = makeTypingHarness({
      captures: [[afterClearField], [afterRetypeField]],
    });

    const mismatch = await typing.retypeAndReadBack(
      { actual: beforeField.text, moved: false, field: beforeField },
      "maple",
      undefined,
    );

    expect(mismatch).toBeNull();
    expect(dispatched.map((c) => c.verb)).toEqual(["clear", "type"]);
    expect(dispatched[1]?.params.clear).toBe(false);
    expect(logs.some((l) => l.includes('"clear":"empty"'))).toBe(true);
  });

  test("aborts without retyping when clear is a no-op on non-hint text", async () => {
    const unchangedField = makeField({ text: "existing text" });
    const { typing, dispatched, logs } = makeTypingHarness({
      captures: [[unchangedField]],
    });

    const mismatch = await typing.retypeAndReadBack(
      { actual: unchangedField.text, moved: false, field: unchangedField },
      "maple",
      undefined,
    );

    expect(mismatch).not.toBeNull();
    expect(mismatch?.uncleared).toBe(true);
    expect(mismatch?.actual).toBe("existing text");
    expect(dispatched.map((c) => c.verb)).toEqual(["clear"]);
    expect(logs.some((l) => l.includes('"clear":"not_empty"'))).toBe(true);
  });
});

describe("matchesWithClearedPlaceholder", () => {
  test("matches glued and separator-separated placeholder on the proven edge", () => {
    expect(matchesWithClearedPlaceholder("ZprávaAhoj", "Zpráva", "Ahoj", "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder("Zpráva Ahoj", "Zpráva", "Ahoj", "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder("Zpráva: Ahoj", "Zpráva", "Ahoj", "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder("Zpráva · Ahoj", "Zpráva", "Ahoj", "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder("AhojZpráva", "Zpráva", "Ahoj", "suffix")).toBe(true);
    expect(matchesWithClearedPlaceholder("Ahoj - Zpráva", "Zpráva", "Ahoj", "suffix")).toBe(true);
    expect(matchesWithClearedPlaceholder("ZprávaAhoj", "Zpráva", "Ahoj", "either")).toBe(true);
    expect(matchesWithClearedPlaceholder("AhojZpráva", "Zpráva", "Ahoj", "either")).toBe(true);
  });

  test("handles non-ASCII diacritics, CJK, Korean, typographic punctuation, and internal joiners", () => {
    const familyEmoji = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
    const persianWord = "می\u200Cخواهم";

    expect(matchesWithClearedPlaceholder("ZprávaPříliš žluťoučký", "Zpráva", "Příliš žluťoučký", "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder("搜索天气预报", "搜索", "天气预报", "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder("안녕하세요메시지", "메시지", "안녕하세요", "suffix")).toBe(true);
    expect(matchesWithClearedPlaceholder("Don’t missIt’s ready — now", "Don't miss", "It's ready - now", "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder(`Zpráva${familyEmoji}`, "Zpráva", familyEmoji, "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder(`Zpráva${persianWord}`, "Zpráva", persianWord, "prefix")).toBe(true);
    expect(matchesWithClearedPlaceholder("Zprávaمیخواهم", "Zpráva", persianWord, "prefix")).toBe(false);
  });

  test("rejects wrong edge, bare placeholder, empty inputs, and wrong or partial remainder", () => {
    expect(matchesWithClearedPlaceholder("AhojZpráva", "Zpráva", "Ahoj", "prefix")).toBe(false);
    expect(matchesWithClearedPlaceholder("ZprávaAhoj", "Zpráva", "Ahoj", "suffix")).toBe(false);
    expect(matchesWithClearedPlaceholder("Zpráva", "Zpráva", "Ahoj", "prefix")).toBe(false);
    expect(matchesWithClearedPlaceholder("Zpráva: ", "Zpráva", "Ahoj", "prefix")).toBe(false);
    expect(matchesWithClearedPlaceholder("ZprávaAho", "Zpráva", "Ahoj", "prefix")).toBe(false);
    expect(matchesWithClearedPlaceholder("ZprávaOther", "Zpráva", "Ahoj", "prefix")).toBe(false);
    expect(matchesWithClearedPlaceholder("ZprávaoldAhoj", "Zpráva", "Ahoj", "prefix")).toBe(false);
    expect(matchesWithClearedPlaceholder("ZprávaAhoj", "", "Ahoj", "prefix")).toBe(false);
    expect(matchesWithClearedPlaceholder("ZprávaAhoj", "Zpráva", "   ", "prefix")).toBe(false);
  });
});

describe("classifyClearedField prefilled draft and inherited hint handling", () => {
  test("recognizes unflagged prefix or suffix placeholder cleared from a prefilled draft", () => {
    const prePrefixOld = makeField({ text: "Zprávaold draft" });
    const beforePrefix = makeField({ text: "Zprávanew reply" });
    const afterPrefix = makeField({ text: "Zpráva" });

    expect(
      classifyClearedField({
        afterField: afterPrefix,
        first: { actual: beforePrefix.text, moved: false, field: beforePrefix },
        typed: "new reply",
        preTypeField: prePrefixOld,
      }),
    ).toBe("placeholder");

    const prePrefixSame = makeField({ text: "Zprávanew reply" });
    expect(
      classifyClearedField({
        afterField: afterPrefix,
        first: { actual: beforePrefix.text, moved: false, field: beforePrefix },
        typed: "new reply",
        preTypeField: prePrefixSame,
      }),
    ).toBe("placeholder");

    const preSuffixOld = makeField({ text: "old draft메시지" });
    const beforeSuffix = makeField({ text: "새 답장메시지" });
    const afterSuffix = makeField({ text: "메시지" });

    expect(
      classifyClearedField({
        afterField: afterSuffix,
        first: { actual: beforeSuffix.text, moved: false, field: beforeSuffix },
        typed: "새 답장",
        preTypeField: preSuffixOld,
      }),
    ).toBe("placeholder");

    const preTypo = makeField({ text: "Don’t missold" });
    const beforeTypo = makeField({ text: "Don't missIt’s fine" });
    const afterTypo = makeField({ text: "Don't miss" });
    expect(
      classifyClearedField({
        afterField: afterTypo,
        first: { actual: beforeTypo.text, moved: false, field: beforeTypo },
        typed: "It's fine",
        preTypeField: preTypo,
      }),
    ).toBe("placeholder");
  });

  test("recognizes placeholder when hint is present on preTypeField or first.field", () => {
    const afterField = makeField({ text: "Zpráva" });
    const beforeField = makeField({ text: "Zpráva" });

    expect(
      classifyClearedField({
        afterField,
        first: { actual: beforeField.text, moved: false, field: beforeField },
        typed: "Ahoj",
        preTypeField: makeField({ text: "Zpráva", hint: "Zpráva" }),
      }),
    ).toBe("placeholder");

    expect(
      classifyClearedField({
        afterField,
        first: { actual: beforeField.text, moved: false, field: makeField({ text: "Zpráva", hint: "Zpráva" }) },
        typed: "Ahoj",
      }),
    ).toBe("placeholder");
  });

  test("rejects numeric/symbol/single-char shards and mismatched preNorm on prefilled draft clear", () => {
    expect(
      classifyClearedField({
        afterField: makeField({ text: "9" }),
        first: { actual: "9123", moved: false, field: makeField({ text: "9123" }) },
        typed: "123",
        preTypeField: makeField({ text: "9456" }),
      }),
    ).toBe("not_empty");

    expect(
      classifyClearedField({
        afterField: makeField({ text: "90" }),
        first: { actual: "90123", moved: false, field: makeField({ text: "90123" }) },
        typed: "123",
        preTypeField: makeField({ text: "90456" }),
      }),
    ).toBe("not_empty");

    expect(
      classifyClearedField({
        afterField: makeField({ text: "---" }),
        first: { actual: "---new", moved: false, field: makeField({ text: "---new" }) },
        typed: "new",
        preTypeField: makeField({ text: "---old" }),
      }),
    ).toBe("not_empty");

    expect(
      classifyClearedField({
        afterField: makeField({ text: "a" }),
        first: { actual: "anew", moved: false, field: makeField({ text: "anew" }) },
        typed: "new",
        preTypeField: makeField({ text: "aold" }),
      }),
    ).toBe("not_empty");

    expect(
      classifyClearedField({
        afterField: makeField({ text: "Message" }),
        first: { actual: "MessageHello", moved: false, field: makeField({ text: "MessageHello" }) },
        typed: "Hello",
        preTypeField: makeField({ text: "Other draft" }),
      }),
    ).toBe("not_empty");

    expect(
      classifyClearedField({
        afterField: makeField({ text: "Message" }),
        first: { actual: "MessageHello", moved: false, field: makeField({ text: "MessageHello" }) },
        typed: "Hello",
        preTypeField: makeField({ text: "oldMessage" }),
      }),
    ).toBe("not_empty");
  });
});

describe("retypeAndReadBack persistent cleared placeholder affix", () => {
  test("accepts persistent Czech prefix placeholder on retry while Attempt 1 still flags mismatch", async () => {
    const preTypeField = makeField({ text: "Zpráva" });
    const afterFirstFill = makeField({ text: "ZprávaAhoj světe" });
    const afterClearField = makeField({ text: "Zpráva" });
    const afterRetypeField = makeField({ text: "ZprávaAhoj světe" });

    const { typing, dispatched, logs } = makeTypingHarness({
      captures: [[afterFirstFill], [afterClearField], [afterRetypeField]],
    });

    const firstMismatch = await typing.typedFieldMismatch(preTypeField, "Ahoj světe", undefined);
    expect(firstMismatch).not.toBeNull();
    expect(firstMismatch?.actual).toBe("ZprávaAhoj světe");

    const retryMismatch = await typing.retypeAndReadBack(
      firstMismatch!,
      "Ahoj světe",
      undefined,
      {},
      undefined,
      preTypeField,
    );

    expect(retryMismatch).toBeNull();
    expect(dispatched.map((c) => c.verb)).toEqual(["clear", "type"]);
    expect(dispatched[1]?.params.clear).toBe(true);
    expect(logs.some((l) => l.includes('"ok":true') && l.includes('"clear":"placeholder"'))).toBe(true);
  });

  test("accepts persistent suffix placeholder with CJK/Korean and typographic punctuation", async () => {
    const preTypeField = makeField({ text: "메시지" });
    const afterFirstFill = makeField({ text: "It’s ready메시지" });
    const afterClearField = makeField({ text: "메시지" });
    const afterRetypeField = makeField({ text: "It’s ready메시지" });

    const { typing, dispatched, logs } = makeTypingHarness({
      captures: [[afterFirstFill], [afterClearField], [afterRetypeField]],
    });

    const firstMismatch = await typing.typedFieldMismatch(preTypeField, "It's ready", undefined);
    expect(firstMismatch).not.toBeNull();

    const retryMismatch = await typing.retypeAndReadBack(
      firstMismatch!,
      "It's ready",
      undefined,
      {},
      undefined,
      preTypeField,
    );

    expect(retryMismatch).toBeNull();
    expect(dispatched.map((c) => c.verb)).toEqual(["clear", "type"]);
    expect(logs.some((l) => l.includes('"ok":true') && l.includes('"clear":"placeholder"'))).toBe(true);
  });

  test("completes full retypeAndReadBack when clearing a prefilled draft leaves a persistent placeholder", async () => {
    const preTypeField = makeField({ text: "Zprávaold draft" });
    const afterFirstFill = makeField({ text: "Zprávaupdated reply" });
    const afterClearField = makeField({ text: "Zpráva" });
    const afterRetypeField = makeField({ text: "Zprávaupdated reply" });

    const { typing, dispatched, logs } = makeTypingHarness({
      captures: [[afterClearField], [afterRetypeField]],
    });

    const retryMismatch = await typing.retypeAndReadBack(
      { actual: afterFirstFill.text, moved: false, field: afterFirstFill },
      "updated reply",
      undefined,
      {},
      undefined,
      preTypeField,
    );

    expect(retryMismatch).toBeNull();
    expect(dispatched.map((c) => c.verb)).toEqual(["clear", "type"]);
    expect(dispatched[1]?.params.clear).toBe(true);
    expect(logs.some((l) => l.includes('"ok":true') && l.includes('"clear":"placeholder"'))).toBe(true);
  });

  test("rejects persistent placeholder when post-retype remainder is wrong, partial, or bare placeholder", async () => {
    const preTypeField = makeField({ text: "Zpráva" });
    const beforeField = makeField({ text: "ZprávaAhoj" });
    const afterClearField = makeField({ text: "Zpráva" });

    for (const badAfter of ["ZprávaWrong", "ZprávaAh", "Zpráva", "AhojZpráva"]) {
      const { typing, logs } = makeTypingHarness({
        captures: [[afterClearField], [makeField({ text: badAfter })]],
      });
      const mismatch = await typing.retypeAndReadBack(
        { actual: beforeField.text, moved: false, field: beforeField },
        "Ahoj",
        undefined,
        {},
        undefined,
        preTypeField,
      );
      expect(mismatch).not.toBeNull();
      expect(mismatch?.actual).toBe(badAfter);
      expect(logs.some((l) => l.includes('"ok":false'))).toBe(true);
    }
  });

  test("never accepts persistent placeholder when target field moved to another input", async () => {
    const preTypeField = makeField({ text: "Zpráva" });
    const beforeField = makeField({ text: "ZprávaAhoj" });
    const afterClearField = makeField({ text: "Zpráva" });
    const movedField = makeField({
      text: "ZprávaAhoj",
      resource_id: "com.example.app:id/other_input",
    });

    const { typing } = makeTypingHarness({
      captures: [[afterClearField], [movedField]],
    });
    const mismatch = await typing.retypeAndReadBack(
      { actual: beforeField.text, moved: false, field: beforeField },
      "Ahoj",
      undefined,
      {},
      undefined,
      preTypeField,
    );
    expect(mismatch).not.toBeNull();
    expect(mismatch?.actual).toBe("ZprávaAhoj");
  });

  test("never accepts persistent placeholder when target field is gone after retype", async () => {
    const preTypeField = makeField({ text: "Zpráva" });
    const beforeField = makeField({ text: "ZprávaAhoj" });
    const afterClearField = makeField({ text: "Zpráva" });

    const { typing } = makeTypingHarness({
      captures: [[afterClearField], []],
    });
    const mismatch = await typing.retypeAndReadBack(
      { actual: beforeField.text, moved: false, field: beforeField },
      "Ahoj",
      undefined,
      {},
      undefined,
      preTypeField,
    );
    expect(mismatch).not.toBeNull();
    expect(mismatch?.gone).toBe(true);
  });

  test("never accepts persistent placeholder when post-retype field is secret", async () => {
    const preTypeField = makeField({ text: "Zpráva" });
    const afterClearField = makeField({ text: "Zpráva" });
    const maskedField = makeField({ text: "ZprávaAhoj", field_text: "••••••" });

    const { typing } = makeTypingHarness({
      captures: [[afterClearField], [maskedField]],
    });
    const mismatch = await typing.retypeAndReadBack(
      { actual: "ZprávaAhoj", moved: false, untargeted: true },
      "Ahoj",
      undefined,
      {},
      undefined,
      preTypeField,
    );
    expect(mismatch).not.toBeNull();
    expect(mismatch?.actual).toBe("ZprávaAhoj");
  });

  test("never accepts persistent placeholder when retype dispatch fails", async () => {
    const preTypeField = makeField({ text: "Zpráva" });
    const beforeField = makeField({ text: "ZprávaAhoj" });
    const afterClearField = makeField({ text: "Zpráva" });

    const { typing } = makeTypingHarness({
      captures: [[afterClearField], [makeField({ text: "ZprávaAhoj" })]],
      dispatchResults: [{ ok: true }, { ok: false, error_message: "dispatch failed" }],
    });
    const mismatch = await typing.retypeAndReadBack(
      { actual: beforeField.text, moved: false, field: beforeField },
      "Ahoj",
      undefined,
      {},
      undefined,
      preTypeField,
    );
    expect(mismatch).not.toBeNull();
  });
});
