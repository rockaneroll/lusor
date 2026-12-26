import { describe, expect, test } from "bun:test";
import { canonicalDeviceAction, RepeatCycleDetector } from "../src/repeat-cycle.js";
import { buildFailedCallJudgeInput, treeOf } from "../src/failed-call-judge.js";

describe("repeat-cycle phone_* and legacy device_* support", () => {
  test("canonicalizes phone_* tools alongside legacy device_* tools", () => {
    expect(canonicalDeviceAction("phone_wait", { ms: 500 })).toEqual({ key: "wait", label: "wait", isWait: true });
    expect(canonicalDeviceAction("device_wait", { ms: 500 })).toEqual({ key: "wait", label: "wait", isWait: true });

    expect(canonicalDeviceAction("phone_tap", { selector: { text: "Send" } })?.key).toBe('phone_tap|text:send');
    expect(canonicalDeviceAction("device_tap", { selector: { text: "Send" } })?.key).toBe('device_tap|text:send');
    expect(canonicalDeviceAction("phone_longTap", { selector: { desc: "Message" } })?.key).toBe('phone_longTap|desc:message');

    const typeText = canonicalDeviceAction("phone_type", { selector: { text: "Search" }, text: "cats" });
    const typeValue = canonicalDeviceAction("phone_type", { selector: { text: "Search" }, value: "cats" });
    const legacyFill = canonicalDeviceAction("device_fill", { selector: { text: "Search" }, value: "cats" });
    const typeDiff = canonicalDeviceAction("phone_type", { selector: { text: "Search" }, text: "dogs" });
    expect(typeText?.key).toBe(typeValue?.key);
    expect(typeText?.key.split("|").slice(1)).toEqual(legacyFill?.key.split("|").slice(1));
    expect(typeText?.key).not.toBe(typeDiff?.key);

    expect(canonicalDeviceAction("phone_scroll", { direction: "down" })?.key).toBe("phone_scroll|down");
    expect(canonicalDeviceAction("phone_swipe", { startX: 100, startY: 500, endX: 100, endY: 100 })?.key).toBe("phone_swipe|96,504>96,96");
    expect(canonicalDeviceAction("phone_back", {})).toEqual({ key: "back", label: "phone_back", isWait: false });
    expect(canonicalDeviceAction("phone_home", {})).toEqual({ key: "home", label: "phone_home", isWait: false });
    expect(canonicalDeviceAction("phone_press", { key: "Enter", selector: { text: "Search" } })?.key).toBe("phone_press|enter|text:search");
    expect(canonicalDeviceAction("phone_open", { app: "com.android.settings" })?.key).toBe("phone_open|com.android.settings");
    expect(canonicalDeviceAction("phone_goto", { route: ["General", "About"] })?.key).toBe("phone_goto|general > about");
  });

  test("RepeatCycleDetector catches repeated phone_tap on an unchanged screen", () => {
    const detector = new RepeatCycleDetector();
    const args = { selector: { text: "Retry" } };
    expect(detector.observe({ toolName: "phone_tap", args, before: "fp1", after: "fp1" }).kind).toBe("none");
    expect(detector.observe({ toolName: "phone_tap", args, before: "fp1", after: "fp1" }).kind).toBe("none");
    const third = detector.observe({ toolName: "phone_tap", args, before: "fp1", after: "fp1" });
    expect(third.kind).toBe("steer");
  });
});

describe("failed-call-judge phone_snapshot and phone_open support", () => {
  test("treeOf extracts JSON elements from phone_snapshot and legacy device_snapshot", () => {
    const payload = JSON.stringify({ elements: '[1]<Button> "Continue" [0,0][100,40]' });
    expect(treeOf("phone_snapshot", payload)).toBe('[1]<Button> "Continue" [0,0][100,40]');
    expect(treeOf("device_snapshot", payload)).toBe('[1]<Button> "Continue" [0,0][100,40]');
  });

  test("digest records phone_open alongside legacy open_app", () => {
    const input = buildFailedCallJudgeInput("Open Settings", [
      {
        stepIdx: 1,
        callId: "c1",
        tool: "phone_open",
        args: { app: "com.android.settings" },
        next: "open settings",
        result: "opened",
        isError: false,
        postTree: null,
      },
    ]);
    expect(input.state.turn_digest.screens_visited_in_order).toEqual(["open_app com.android.settings"]);
  });
});
