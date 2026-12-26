import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readClipboard, writeClipboard } from "../src/clipboard.js";
import type { ClipboardOutcome, OpenIntentOutcome, OpenIntentRequest } from "../src/device-driver.js";
import { AdbDriver, parseAndroidWindowLockState } from "../src/drivers/adb.js";
import { CLIP_HELPER_CLASS, CLIP_HELPER_DEX_SHA256 } from "../src/drivers/android-clip-helper/clip-helper-dex.js";
import { parseUiautomatorXml, uiautomatorRotation } from "../src/drivers/uiautomator.js";
import { CLIPBOARD_MAX_BYTES } from "../src/shortcuts.js";

const dir = mkdtempSync(join(tmpdir(), "lusor-adb-"));
const readArgvLog = (logPath: string): string[][] =>
  existsSync(logPath)
    ? readFileSync(logPath, "utf8").split("--\n").filter(Boolean).map((c) => c.trimEnd().split("\n"))
    : [];

function argvLogScript(scriptBody = ""): string {
  const lines = [
    "#!/bin/sh",
    'while ! mkdir "$0.lock" 2>/dev/null; do :; done',
    `trap 'rmdir "$0.lock" 2>/dev/null || true' EXIT INT TERM`,
    `for a in "$@"; do printf '%s\\n' "$a" >> "$0.log"; done`,
    `printf '%s\\n' "--" >> "$0.log"`,
    'rmdir "$0.lock" 2>/dev/null || true',
    "trap - EXIT INT TERM",
  ];
  if (scriptBody) lines.push(scriptBody);
  return `${lines.join("\n")}\n`;
}

function makeArgvAdbStub(name: string, scriptBody: string): { driver: AdbDriver; readCalls: () => string[][] } {
  const bin = join(dir, name);
  const logPath = `${bin}.log`;
  writeFileSync(bin, argvLogScript(scriptBody), { mode: 0o755 });
  return { driver: new AdbDriver("emulator-5554", dir, bin), readCalls: () => readArgvLog(logPath) };
}

const fakeAdb = join(dir, "adb");
const log = `${fakeAdb}.log`;
writeFileSync(fakeAdb, argvLogScript());
chmodSync(fakeAdb, 0o755);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const driver = new AdbDriver("emulator-5554", dir, fakeAdb);
const send = (verb: string, params: Record<string, unknown>) => driver.dispatch({ verb, params });
const calls = (): string[][] => readArgvLog(log);

beforeEach(() => rmSync(log, { force: true }));

describe("AdbDriver input", () => {
  test("refuses NUL bytes before running adb", async () => {
    const out = await send("type", { text: "pass\0word", clear: true, target: { bounds: { left: 0, top: 0, right: 10, bottom: 10 } } });
    expect(out).toMatchObject({ answered: true, reply: { ok: false, error: "type: text may not contain NUL bytes" } });
    expect(calls()).toEqual([]);
  });

  test("passes shell metacharacters as one escaped argument", async () => {
    const out = await send("type", { text: "a;b $(reboot)" });
    expect(out).toMatchObject({ answered: true, reply: { ok: true } });
    expect(calls()).toEqual([["-s", "emulator-5554", "shell", "input", "text", "a\\;b%s\\$\\(reboot\\)"]]);
  });

  test("keeps a literal %s apart from a typed space", async () => {
    await send("type", { text: "50%s" });
    expect(calls().map((c) => c.at(-1))).toEqual(["50\\%", "s"]);
  });

  test("sends a tap as fixed arguments", async () => {
    await send("tap", { x: 540.4, y: 1200 });
    expect(calls()).toEqual([["-s", "emulator-5554", "shell", "input", "tap", "540", "1200"]]);
  });

  test("refuses a package or activity name that is not one", async () => {
    expect(await send("start_app", { package: "com.app;reboot" })).toMatchObject({ reply: { ok: false, error: "start_app: 'com.app;reboot' is not a package id" } });
    expect(await send("start_app", { package: "com.example.app", activity: "Main';reboot" })).toMatchObject({ reply: { ok: false } });
    expect(await send("stop_app", { package: "$(reboot)" })).toMatchObject({ reply: { ok: false } });
    expect(calls()).toEqual([]);
  });

  test("answers 501 for a verb it does not know", async () => {
    expect(await send("shell", { command: "reboot" })).toMatchObject({ answered: false, status: 501 });
    expect(calls()).toEqual([]);
  });

  test("delegates dispatch('open_intent') through subclass openIntent override after validating params", async () => {
    const seen: OpenIntentRequest[] = [];
    class CustomAdbDriver extends AdbDriver {
      override async openIntent(request: OpenIntentRequest): Promise<OpenIntentOutcome> {
        seen.push(request);
        return { answered: true, reply: { ok: true, activity: "com.example.app/.DeepLinkActivity" } };
      }
    }

    const custom = new CustomAdbDriver("emulator-5554", dir, fakeAdb);
    const ok = await custom.dispatch({
      verb: "open_intent",
      params: { url: "https://example.com/item", package: "com.example.app" },
    });
    expect(ok).toEqual({
      answered: true,
      reply: { ok: true, verb: "open_intent", exit_code: 0, error: null, activity: "com.example.app/.DeepLinkActivity" },
    });
    expect(seen).toEqual([{ url: "https://example.com/item", app: "com.example.app" }]);

    const bad = await custom.dispatch({ verb: "open_intent", params: {} });
    expect(bad).toMatchObject({ answered: true, reply: { ok: false, error: expect.stringContaining("open_intent:") } });
    expect(seen).toHaveLength(1);
    expect(calls()).toEqual([]);
  });
});

describe("AdbDriver capture", () => {
  test("dumps a fallback tree to a fresh file on the phone and removes it", async () => {
    const oneLineAdb = join(dir, "adb-one-line");
    writeFileSync(oneLineAdb, `#!/bin/sh\necho "$*" >> "$0.log"\n`, { mode: 0o755 });
    const dumping = new AdbDriver("emulator-5554", dir, oneLineAdb);
    await dumping.capture({ captureType: "state" });
    await dumping.capture({ captureType: "state" });

    const lines = readFileSync(`${oneLineAdb}.log`, "utf8").trimEnd().split("\n");
    const paths = lines.flatMap((line) => /^-s emulator-5554 shell uiautomator dump (\S+)$/.exec(line)?.[1] ?? []);
    expect(paths).toHaveLength(2);
    expect(paths[0]).not.toBe(paths[1]);
    for (const path of paths) {
      expect(path).toMatch(/^\/data\/local\/tmp\/lusor-ui-[0-9a-f-]{36}\.xml$/);
      const read = lines.indexOf(`-s emulator-5554 exec-out cat ${path}`);
      expect(read).toBeGreaterThan(-1);
      expect(lines.indexOf(`-s emulator-5554 shell rm -f ${path}`)).toBeGreaterThan(read);
    }
  });
});

describe("clipboard", () => {
  test("reads and writes through shell-quoted cmd clipboard over adb", async () => {
    expect(await readClipboard({ driver, platform: "android" })).toEqual({ ok: true, text: "" });
    expect(await writeClipboard({ driver, platform: "android", text: "hi" })).toEqual({ ok: true });
    expect(calls()).toEqual([
      ["-s", "emulator-5554", "shell", "'cmd'", "'clipboard'", "'get-text'"],
      ["-s", "emulator-5554", "shell", "'cmd'", "'clipboard'", "'set-text'", "'hi'"],
    ]);
  });

  test("reads and writes through a driver that answers", async () => {
    const answering = { clipboard: async (): Promise<ClipboardOutcome> => ({ answered: true, reply: { text: "hello", ok: true } }) };
    expect(await readClipboard({ driver: answering, platform: "android" })).toEqual({ ok: true, text: "hello" });
    expect(await writeClipboard({ driver: answering, platform: "android", text: "hello" })).toEqual({ ok: true });
  });
});

const XML = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="1">`
  + `<node class="android.widget.FrameLayout" resource-id="" text="" scrollable="true" enabled="true" bounds="[0,0][1080,2400]">`
  + `<node class="android.widget.TextView" resource-id="android:id/title" text="Network &amp; internet" clickable="true" enabled="true" bounds="[0,200][1080,400]" />`
  + `<node class="android.widget.TextView" text="Below the screen" bounds="[0,2400][1080,2600]" />`
  + `<node class="android.widget.Button" content-desc="Say &quot;hi&quot;" bounds="[0,2300][1080,2500]" />`
  + `</node></hierarchy>`;

describe("parseUiautomatorXml", () => {
  test("reads visible nodes with their depth, words and flags", () => {
    const nodes = parseUiautomatorXml(XML, { width: 1080, height: 2400 });
    expect(nodes.map((n) => [n.stable_id, n.class_name, n.depth, n.visibility_pct])).toEqual([
      ["node_001", "android.widget.FrameLayout", 0, 100],
      ["node_002", "android.widget.TextView", 1, 100],
      ["node_003", "android.widget.Button", 1, 50],
    ]);
    expect(nodes[0]).toMatchObject({ resource_id: null, text: null, flags: { scrollable: true, clickable: false } });
    expect(nodes[1]).toMatchObject({ resource_id: "android:id/title", text: "Network & internet", flags: { clickable: true, enabled: true } });
    expect(nodes[2]).toMatchObject({ content_desc: 'Say "hi"', bounds: { left: 0, top: 2300, right: 1080, bottom: 2500 } });
  });

  test("keeps nodes whose attributes Android writes in single quotes", () => {
    const xml = `<hierarchy rotation="0">`
      + `<node class="android.widget.FrameLayout" text="" content-desc='Open "Sleep" folder' bounds="[0,0][1080,2400]">`
      + `<node text='No results were found for "tea &amp; toast"' resource-id="android:id/empty" class="android.widget.TextView" package="com.example" bounds="[0,0][1080,2169]" />`
      + `<node text="It's here" class="android.widget.TextView" package="com.example" bounds="[0,200][1080,400]" />`
      + `</node></hierarchy>`;
    const nodes = parseUiautomatorXml(xml, { width: 1080, height: 2400 });
    expect(nodes.map((n) => [n.text, n.content_desc, n.depth])).toEqual([
      [null, 'Open "Sleep" folder', 0],
      ['No results were found for "tea & toast"', null, 1],
      ["It's here", null, 1],
    ]);
  });

  test("reports paint order only where siblings can be compared", () => {
    const xml = `<hierarchy rotation="0">`
      + `<node class="Root" bounds="[0,0][1080,2400]" drawing-order="1">`
      + `<node class="Player" bounds="[0,0][1080,2169]" drawing-order="2" />`
      + `<node class="Page" bounds="[0,0][1080,2001]" drawing-order="1" />`
      + `<node class="Unordered" bounds="[0,2169][1080,2337]" drawing-order="0" />`
      + `<node class="Dropped" bounds="[0,2400][1080,2600]" drawing-order="3">`
      + `<node class="Orphan" bounds="[0,2300][1080,2400]" drawing-order="1" />`
      + `</node></node></hierarchy>`;
    const nodes = parseUiautomatorXml(xml, { width: 1080, height: 2400 });
    expect(nodes.map((n) => [n.class_name, n.drawing_order])).toEqual([
      ["Root", undefined], ["Player", 2], ["Page", 1], ["Unordered", undefined], ["Orphan", undefined],
    ]);
    expect(parseUiautomatorXml(XML, { width: 1080, height: 2400 }).some((n) => "drawing_order" in n)).toBe(false);
  });

  test("keeps the words of a password field out of the tree", () => {
    const xml = `<hierarchy rotation="0"><node class="android.widget.EditText" resource-id="com.example:id/password" text="hunter2" `
      + `content-desc="hunter2" password="true" focusable="true" bounds="[0,0][1080,200]" /></hierarchy>`;
    const [field] = parseUiautomatorXml(xml, { width: 1080, height: 2400 });
    expect(field).toMatchObject({ resource_id: "com.example:id/password", text: null, content_desc: null, flags: { focusable: true, password: true } });
    expect(JSON.stringify(field)).not.toContain("hunter2");
    expect(parseUiautomatorXml(XML, { width: 1080, height: 2400 }).map((n) => n.flags.password)).toEqual([undefined, undefined, undefined]);
  });

  test("reads the rotation", () => {
    expect(uiautomatorRotation(XML)).toBe(1);
    expect(uiautomatorRotation("<hierarchy>")).toBe(0);
  });
});

const ANDROID_15_POLICY_UNLOCKED = `WINDOW MANAGER POLICY STATE (dumpsys window policy)
    mSafeMode=false mSystemReady=true mSystemBooted=true
    mAwake=true
    mScreenOnEarly=true mScreenOnFully=true
    mKeyguardDrawComplete=true mWindowManagerDrawComplete=true
    mShowingDream=false mDreamingLockscreen=false
    isKeyguardShowing=false
    KeyguardServiceDelegate
      showing=false
      inputRestricted=false
      occluded=false
      secure=false
      dreaming=false
      screenState=SCREEN_STATE_ON
      interactiveState=INTERACTIVE_STATE_AWAKE
`;

describe("parseAndroidWindowLockState", () => {
  test("returns unlocked for Android 15 unlocked dumpsys window policy output", () => {
    expect(parseAndroidWindowLockState(ANDROID_15_POLICY_UNLOCKED)).toBe("unlocked");
  });

  test("returns locked when keyguard, lockscreen, dreaming, or screen-off flags are set", () => {
    expect(
      parseAndroidWindowLockState(`mAwake=true\nmScreenOnFully=true\nmDreamingLockscreen=false\nisKeyguardShowing=true`),
    ).toBe("locked");
    expect(
      parseAndroidWindowLockState(`mAwake=true\nmScreenOnFully=true\nmDreamingLockscreen=true\nisKeyguardShowing=false`),
    ).toBe("locked");
    expect(
      parseAndroidWindowLockState(`mAwake=false\nmScreenOnFully=false\nmDreamingLockscreen=false\nisKeyguardShowing=false`),
    ).toBe("locked");
    expect(
      parseAndroidWindowLockState(`mAwake=true\nmScreenOnFully=false\nisKeyguardShowing=false`),
    ).toBe("locked");
    expect(
      parseAndroidWindowLockState(`mInteractive=false\nisKeyguardShowing=false`),
    ).toBe("locked");
    expect(
      parseAndroidWindowLockState(`mShowingLockscreen=true\nmAwake=true`),
    ).toBe("locked");
  });

  test("handles legacy mShowingLockscreen and mCurrentFocus fallback", () => {
    expect(parseAndroidWindowLockState(`mShowingLockscreen=false\nmAwake=true`)).toBe("unlocked");
    expect(
      parseAndroidWindowLockState(`mShowingLockscreen=false\nmCurrentFocus=Window{a1b2c3 u0 com.android.settings/com.android.settings.Settings}`),
    ).toBe("unlocked");
    expect(
      parseAndroidWindowLockState(`mShowingLockscreen=false\nmCurrentFocus=Window{a1b2c3 u0 StatusBar}`),
    ).toBe("uncertain");
    expect(parseAndroidWindowLockState(`mShowingLockscreen=false\nmCurrentFocus=null`)).toBe("uncertain");
  });

  test("scopes showing=true/false to KeyguardServiceDelegate", () => {
    expect(
      parseAndroidWindowLockState(`KeyguardServiceDelegate\n  showing=true\n  screenState=SCREEN_STATE_ON`),
    ).toBe("locked");
    expect(
      parseAndroidWindowLockState(`KeyguardServiceDelegate\n  showing=false\n  screenState=SCREEN_STATE_ON\n  interactiveState=INTERACTIVE_STATE_AWAKE`),
    ).toBe("unlocked");
    expect(
      parseAndroidWindowLockState(`InputMethod\n  showing=true\nmAwake=true\nmScreenOnFully=true\nisKeyguardShowing=false`),
    ).toBe("unlocked");
  });

  test("returns uncertain for empty, garbage, or incomplete output", () => {
    expect(parseAndroidWindowLockState("")).toBe("uncertain");
    expect(parseAndroidWindowLockState("   \n\t  ")).toBe("uncertain");
    expect(parseAndroidWindowLockState("error: device offline")).toBe("uncertain");
    expect(parseAndroidWindowLockState("mAwake=true\nmScreenOnFully=true")).toBe("uncertain");
    expect(parseAndroidWindowLockState("isKeyguardShowing=false")).toBe("uncertain");
  });
});

describe("AdbDriver.deviceDetails", () => {
  function makeStubAdb(name: string, scriptBody: string): { driver: AdbDriver; logPath: string } {
    const bin = join(dir, name);
    const logPath = `${bin}.log`;
    writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${logPath}"\n${scriptBody}\n`, { mode: 0o755 });
    return { driver: new AdbDriver("emulator-5554", dir, bin), logPath };
  }

  test("returns unlocked details from dumpsys window policy in one adb call", async () => {
    const { driver: stub, logPath } = makeStubAdb(
      "adb-unlocked",
      `cat <<'EOF'\n${ANDROID_15_POLICY_UNLOCKED}EOF`,
    );
    const details = await stub.deviceDetails();
    expect(details).toEqual({
      status: "connected",
      locked: false,
      screen_lock_state: "unlocked",
      device_info: { platform: "android", slow_drag_ms: 800, screen_lock_events: true },
    });
    expect(readFileSync(logPath, "utf8").trimEnd().split("\n")).toEqual([
      "-s emulator-5554 shell dumpsys window policy",
    ]);
  });

  test("returns locked details when keyguard is showing", async () => {
    const { driver: stub } = makeStubAdb(
      "adb-locked",
      `printf 'mAwake=true\\nmScreenOnFully=true\\nisKeyguardShowing=true\\n'`,
    );
    expect(await stub.deviceDetails()).toEqual({
      status: "connected",
      locked: true,
      screen_lock_state: "locked",
      device_info: { platform: "android", slow_drag_ms: 800, screen_lock_events: true },
    });
  });

  test("falls back to full dumpsys window when policy output is uncertain", async () => {
    const { driver: stub, logPath } = makeStubAdb(
      "adb-fallback",
      `if [ "$*" = "-s emulator-5554 shell dumpsys window policy" ]; then\n  printf ''\nelse\n  printf 'mShowingLockscreen=false\\nmCurrentFocus=Window{1 u0 com.android.settings/.Settings}\\n'\nfi`,
    );
    expect(await stub.deviceDetails()).toEqual({
      status: "connected",
      locked: false,
      screen_lock_state: "unlocked",
      device_info: { platform: "android", slow_drag_ms: 800, screen_lock_events: true },
    });
    expect(readFileSync(logPath, "utf8").trimEnd().split("\n")).toEqual([
      "-s emulator-5554 shell dumpsys window policy",
      "-s emulator-5554 shell dumpsys window",
    ]);
  });

  test("preserves fail-closed details when adb fails or output is unparseable", async () => {
    const { driver: failing } = makeStubAdb("adb-fail", "exit 1");
    expect(await failing.deviceDetails()).toEqual({
      device_info: { platform: "android", slow_drag_ms: 800 },
    });

    const { driver: empty } = makeStubAdb("adb-empty", "printf ''");
    expect(await empty.deviceDetails()).toEqual({
      device_info: { platform: "android", slow_drag_ms: 800 },
    });
  });
});

describe("AdbDriver app launch", () => {
  const makeLaunchStub = makeArgvAdbStub;

  test("resolves launcher activity and launches via am start -W with MAIN/LAUNCHER flags for .DefaultIcon and inner classes", async () => {
    const { driver: aliasDriver, readCalls: aliasCalls } = makeLaunchStub(
      "adb-launch-alias",
      `if [ "$4" = "cmd" ]; then\n  printf 'priority=0 preferredOrder=0 match=0x108000 specificIndex=-1 isDefault=true\\r\\ncom.example.app/.DefaultIcon\\r\\n'\nelse\n  printf 'Starting: Intent { act=android.intent.action.MAIN cat=[android.intent.category.LAUNCHER] cmp=com.example.app/.DefaultIcon }\\nStatus: ok\\nComplete\\n'\nfi`,
    );

    const out = await aliasDriver.dispatch({ verb: "open_app", params: { package: "com.example.app" } });
    expect(out).toMatchObject({ answered: true, reply: { ok: true, verb: "open_app" } });
    expect(aliasCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.example.app"],
      ["-s", "emulator-5554", "shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "-n", "'com.example.app/.DefaultIcon'"],
    ]);

    const { driver: innerDriver, readCalls: innerCalls } = makeLaunchStub(
      "adb-launch-inner",
      `if [ "$4" = "cmd" ]; then\n  printf 'priority=0 preferredOrder=0\\ncom.example.app/com.example.app.MainActivity$DefaultIcon\\n'\nelse\n  printf 'Status: ok\\nComplete\\n'\nfi`,
    );

    const innerOut = await innerDriver.dispatch({ verb: "start_app", params: { app: "com.example.app" } });
    expect(innerOut).toMatchObject({ answered: true, reply: { ok: true, verb: "start_app" } });
    expect(innerCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.example.app"],
      ["-s", "emulator-5554", "shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "-n", "'com.example.app/com.example.app.MainActivity$DefaultIcon'"],
    ]);

    const { driver: explicitDriver, readCalls: explicitCalls } = makeLaunchStub(
      "adb-launch-explicit",
      `printf 'Status: ok\\nComplete\\n'`,
    );
    const explicitOut = await explicitDriver.dispatch({ verb: "open_app", params: { package: "com.example.app", activity: ".SettingsActivity" } });
    expect(explicitOut).toMatchObject({ answered: true, reply: { ok: true, verb: "open_app" } });
    expect(explicitCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "am", "start", "-W", "-n", "'com.example.app/.SettingsActivity'"],
    ]);
  });

  test("falls back to monkey when resolve-activity fails, prints No activity found, or am start fails", async () => {
    const { driver: noActDriver, readCalls: noActCalls } = makeLaunchStub(
      "adb-launch-no-activity",
      `if [ "$4" = "cmd" ]; then\n  printf 'No activity found\\n'\nfi`,
    );
    expect(await noActDriver.dispatch({ verb: "startapp", params: { package: "com.example.app" } })).toMatchObject({
      answered: true,
      reply: { ok: true, verb: "startapp" },
    });
    expect(noActCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.example.app"],
      ["-s", "emulator-5554", "shell", "monkey", "-p", "com.example.app", "-c", "android.intent.category.LAUNCHER", "1"],
    ]);

    const { driver: failResolveDriver, readCalls: failResolveCalls } = makeLaunchStub(
      "adb-launch-resolve-fail",
      `if [ "$4" = "cmd" ]; then\n  printf 'Unknown command\\n' >&2\n  exit 1\nfi`,
    );
    expect(await failResolveDriver.dispatch({ verb: "start_app", params: { package: "com.example.app" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(failResolveCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.example.app"],
      ["-s", "emulator-5554", "shell", "monkey", "-p", "com.example.app", "-c", "android.intent.category.LAUNCHER", "1"],
    ]);

    const { driver: failAmDriver, readCalls: failAmCalls } = makeLaunchStub(
      "adb-launch-am-fail",
      `if [ "$4" = "cmd" ]; then\n  printf 'com.example.app/.BrokenActivity\\n'\nelif [ "$4" = "am" ]; then\n  printf 'Error: Activity class does not exist.\\n'\nfi`,
    );
    expect(await failAmDriver.dispatch({ verb: "open_app", params: { package: "com.example.app" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(failAmCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.example.app"],
      ["-s", "emulator-5554", "shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "-n", "'com.example.app/.BrokenActivity'"],
      ["-s", "emulator-5554", "shell", "monkey", "-p", "com.example.app", "-c", "android.intent.category.LAUNCHER", "1"],
    ]);
  });

  test("rejects spoofed packages and unsafe characters in resolve-activity output and falls back safely", async () => {
    const unsafeOutputs = [
      ["spoofed-pkg", "com.other.app/.MainActivity"],
      ["quote-inject", "com.example.app/.Main';reboot"],
      ["subshell-inject", "com.example.app/.Main$(id)"],
      ["space-inject", "com.example.app/.Main --es k v"],
    ] as const;

    for (const [label, output] of unsafeOutputs) {
      const { driver: stub, readCalls } = makeLaunchStub(
        `adb-launch-${label}`,
        `if [ "$4" = "cmd" ]; then\n  cat <<'EOF'\n${output}\nEOF\nfi`,
      );
      expect(await stub.dispatch({ verb: "open_app", params: { package: "com.example.app" } })).toMatchObject({
        answered: true,
        reply: { ok: true },
      });
      expect(readCalls()).toEqual([
        ["-s", "emulator-5554", "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.example.app"],
        ["-s", "emulator-5554", "shell", "monkey", "-p", "com.example.app", "-c", "android.intent.category.LAUNCHER", "1"],
      ]);
    }
  });

  async function waitForFile(path: string, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!existsSync(path)) {
      if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}`);
      await Bun.sleep(10);
    }
  }

  test("does not swallow caller abort during resolve-activity or am start", async () => {
    const controller = new AbortController();
    controller.abort(new Error("caller cancelled"));
    const { driver: stub, readCalls } = makeLaunchStub("adb-launch-abort", "exit 0");
    const out = await stub.dispatch({ verb: "open_app", params: { package: "com.example.app" } }, controller.signal);
    expect(out).toMatchObject({ answered: false, status: 503 });
    expect(readCalls()).toEqual([]);
  });

  test("aborts cleanly while resolve-activity is in flight without falling back to monkey", async () => {
    const marker = join(dir, "resolve-in-flight.started");
    const controller = new AbortController();
    const { driver: stub, readCalls } = makeLaunchStub(
      "adb-launch-abort-resolve-inflight",
      `if [ "$4" = "cmd" ]; then\n  printf 'started\\n' > "${marker}"\n  exec sleep 30\nfi`,
    );
    const pending = stub.dispatch({ verb: "open_app", params: { package: "com.example.app" } }, controller.signal);
    await waitForFile(marker);
    controller.abort(new Error("cancelled during resolve-activity"));
    const out = await pending;
    expect(out).toMatchObject({ answered: false, status: 503 });
    expect(readCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.example.app"],
    ]);
  });

  test("aborts cleanly while am start -W is in flight without falling back to monkey", async () => {
    const marker = join(dir, "am-start-in-flight.started");
    const controller = new AbortController();
    const { driver: stub, readCalls } = makeLaunchStub(
      "adb-launch-abort-am-inflight",
      `if [ "$4" = "cmd" ]; then\n  printf 'com.example.app/.MainActivity\\n'\nelif [ "$4" = "am" ]; then\n  printf 'started\\n' > "${marker}"\n  exec sleep 30\nfi`,
    );
    const pending = stub.dispatch({ verb: "open_app", params: { package: "com.example.app" } }, controller.signal);
    await waitForFile(marker);
    controller.abort(new Error("cancelled during am start"));
    const out = await pending;
    expect(out).toMatchObject({ answered: false, status: 503 });
    expect(readCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "cmd", "package", "resolve-activity", "--brief", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "com.example.app"],
      ["-s", "emulator-5554", "shell", "am", "start", "-W", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER", "-n", "'com.example.app/.MainActivity'"],
    ]);
  });
});

describe("AdbDriver dynamic foldable screenSize", () => {
  const makeCaptureStub = makeArgvAdbStub;

  test("refreshes wm size across capture() calls on foldable unfold and Override size changes without dropping expanded nodes", async () => {
    const sizeFile = join(dir, "wm-size.txt");
    const foldableXml = `<hierarchy rotation="0">`
      + `<node class="android.widget.FrameLayout" text="" bounds="[0,0][1856,2160]">`
      + `<node class="android.widget.TextView" text="Left pane" bounds="[40,100][900,300]" />`
      + `<node class="android.widget.TextView" text="Mid pane" bounds="[1050,100][1400,300]" />`
      + `<node class="android.widget.TextView" text="Right pane" bounds="[1500,100][1820,300]" />`
      + `</node></hierarchy>`;

    const { driver: stub, readCalls } = makeCaptureStub(
      "adb-foldable-wm-size",
      `if [ "$3" = "shell" ] && [ "$4" = "wm" ] && [ "$5" = "size" ]; then\n`
        + `  cat "${sizeFile}"\n`
        + `elif [ "$3" = "exec-out" ] && [ "$4" = "uiautomator" ]; then\n`
        + `  printf '%s\\n' '${foldableXml}'\n`
        + `fi`,
    );

    writeFileSync(sizeFile, "Physical size: 968x2376\n");
    const folded = await stub.capture({ captureType: "state" });
    expect(folded.answered).toBe(true);
    if (!folded.answered) throw new Error("expected capture reply");
    expect(folded.reply.screen_dimensions).toBe("968x2376");
    expect(folded.reply.screen_width).toBe(968);
    expect(folded.reply.screen_height).toBe(2376);
    expect(folded.reply.nodes?.map((n) => n.text).filter(Boolean)).toEqual(["Left pane"]);

    writeFileSync(sizeFile, "Physical size: 1856x2160\n");
    const unfolded = await stub.capture({ captureType: "state" });
    expect(unfolded.answered).toBe(true);
    if (!unfolded.answered) throw new Error("expected capture reply");
    expect(unfolded.reply.screen_dimensions).toBe("1856x2160");
    expect(unfolded.reply.screen_width).toBe(1856);
    expect(unfolded.reply.screen_height).toBe(2160);
    expect(unfolded.reply.nodes?.map((n) => n.text).filter(Boolean)).toEqual(["Left pane", "Mid pane", "Right pane"]);

    writeFileSync(sizeFile, "Physical size: 1856x2160\nOverride size: 1440x2160\n");
    const overridden = await stub.capture({ captureType: "state" });
    expect(overridden.answered).toBe(true);
    if (!overridden.answered) throw new Error("expected capture reply");
    expect(overridden.reply.screen_dimensions).toBe("1440x2160");
    expect(overridden.reply.screen_width).toBe(1440);
    expect(overridden.reply.screen_height).toBe(2160);
    expect(overridden.reply.nodes?.map((n) => n.text).filter(Boolean)).toEqual(["Left pane", "Mid pane"]);

    const wmCalls = readCalls().filter((c) => c[2] === "shell" && c[3] === "wm" && c[4] === "size");
    expect(wmCalls).toHaveLength(3);
  });

  test("propagates abort during screenSize() instead of swallowing it", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    const { driver: stub, readCalls } = makeCaptureStub("adb-wm-abort", "exit 0");
    const out = await stub.capture({ captureType: "state" }, controller.signal);
    expect(out).toMatchObject({ answered: false, status: 503 });
    expect(readCalls()).toEqual([]);
  });
});

describe("AdbDriver Unicode/Hangul typing and ClipHelper fallback", () => {
  const expectedDexPath = `/data/local/tmp/lusor-clip-${CLIP_HELPER_DEX_SHA256.slice(0, 12)}.dex`;
  const makeAdbStub = makeArgvAdbStub;

  test("keeps pure ASCII type and type_secret strictly on adb shell input text with zero clipboard calls", async () => {
    const { driver: stub, readCalls } = makeAdbStub("adb-ascii-only", "exit 0");
    expect(await stub.dispatch({ verb: "type", params: { text: "hello world" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(await stub.dispatch({ verb: "type_secret", params: { text: "s3cr3t-pass" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(readCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "input", "text", "hello%sworld"],
      ["-s", "emulator-5554", "shell", "input", "text", "s3cr3t\\-pass"],
    ]);
  });

  test("types Korean Hangul, mixed Unicode, multi-line, leading dash, quotes, and emoji via cmd clipboard when supported", async () => {
    const { driver: stub, readCalls } = makeAdbStub("adb-cmd-clip-ok", "exit 0");

    expect(await stub.dispatch({ verb: "type", params: { text: "강남 맛집" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(await stub.dispatch({ verb: "type", params: { text: "쿠팡" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(await stub.dispatch({ verb: "type", params: { text: "강남 맛집\nASCII line\n-쿠팡 'quote' \"dbl\" 🔥" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });

    expect(readCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "'cmd'", "'clipboard'", "'set-text'", "'강남 맛집'"],
      ["-s", "emulator-5554", "shell", "getprop", "ro.build.version.sdk"],
      ["-s", "emulator-5554", "shell", "input", "keycombination", "113", "50"],
      ["-s", "emulator-5554", "shell", "'cmd'", "'clipboard'", "'set-text'", "'쿠팡'"],
      ["-s", "emulator-5554", "shell", "input", "keycombination", "113", "50"],
      ["-s", "emulator-5554", "shell", "'cmd'", "'clipboard'", "'set-text'", "'강남 맛집'"],
      ["-s", "emulator-5554", "shell", "input", "keycombination", "113", "50"],
      ["-s", "emulator-5554", "shell", "input", "keyevent", "66"],
      ["-s", "emulator-5554", "shell", "input", "text", "ASCII%sline"],
      ["-s", "emulator-5554", "shell", "input", "keyevent", "66"],
      ["-s", "emulator-5554", "shell", "'cmd'", "'clipboard'", "'set-text'", "'-쿠팡 '\\''quote'\\'' \"dbl\" 🔥'"],
      ["-s", "emulator-5554", "shell", "input", "keycombination", "113", "50"],
    ]);
  });

  test("falls back automatically to ClipHelper when cmd clipboard returns No shell command implementation and caches helper backend", async () => {
    const dexStagedFlag = join(dir, "dex-staged.flag");
    const { driver: stub, readCalls } = makeAdbStub(
      "adb-clip-helper-fallback",
      `if [ "$3" = "shell" ] && [ "$4" = "'cmd'" ] && [ "$5" = "'clipboard'" ]; then\n`
        + `  printf 'No shell command implementation.\\n'\n`
        + `  exit 0\n`
        + `elif [ "$3" = "shell" ] && [ "$4" = "test" ] && [ "$5" = "-f" ]; then\n`
        + `  [ -f "${dexStagedFlag}" ] && exit 0 || exit 1\n`
        + `elif [ "$3" = "push" ]; then\n`
        + `  exit 0\n`
        + `elif [ "$3" = "shell" ]; then\n`
        + `  case "$4" in\n`
        + `    chmod\\ 0444*)\n`
        + `      touch "${dexStagedFlag}"\n`
        + `      exit 0\n`
        + `      ;;\n`
        + `    *"${CLIP_HELPER_CLASS} get"*)\n`
        + `      printf 'text:%s\\n' "${Buffer.from("강남 맛집", "utf8").toString("base64")}"\n`
        + `      exit 0\n`
        + `      ;;\n`
        + `  esac\n`
        + `fi\n`
        + `exit 0`,
    );

    const first = await stub.dispatch({ verb: "type", params: { text: "강남 맛집" } });
    expect(first).toMatchObject({ answered: true, reply: { ok: true } });

    const second = await stub.dispatch({ verb: "type", params: { text: "쿠팡" } });
    expect(second).toMatchObject({ answered: true, reply: { ok: true } });

    const readBack = await readClipboard({ driver: stub, platform: "android" });
    expect(readBack).toEqual({ ok: true, text: "강남 맛집" });

    const all = readCalls();
    const cmdProbeCalls = all.filter((c) => c[3] === "'cmd'" && c[4] === "'clipboard'");
    expect(cmdProbeCalls).toHaveLength(1);

    const pushCalls = all.filter((c) => c[2] === "push");
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]![4]).toMatch(/^\/data\/local\/tmp\/\.lusor-clip-[0-9a-f-]{36}\.tmp$/);

    const installCall = all.find((c) => c[2] === "shell" && c[3]?.startsWith("chmod 0444 "));
    expect(installCall?.[3]).toContain(`mv -f '${pushCalls[0]![4]}' '${expectedDexPath}'`);

    const helperSetCalls = all.filter((c) => c[2] === "shell" && c[3]?.includes(`${CLIP_HELPER_CLASS} set `));
    expect(helperSetCalls.map((c) => c[3])).toEqual([
      `CLASSPATH='${expectedDexPath}' app_process / ${CLIP_HELPER_CLASS} set '${Buffer.from("강남 맛집", "utf8").toString("base64")}'`,
      `CLASSPATH='${expectedDexPath}' app_process / ${CLIP_HELPER_CLASS} set '${Buffer.from("쿠팡", "utf8").toString("base64")}'`,
    ]);

    const pasteCalls = all.filter((c) => c[2] === "shell" && c[3] === "input" && c[4] === "keycombination");
    expect(pasteCalls).toHaveLength(2);
  });

  test("type_secret with Hangul routes directly to ClipHelper set-secret-file with umask 077 pre-create, cleans local/remote temps, and clears clipboard", async () => {
    const secret = "비밀번호-강남-2026!";
    const capturedSecretFile = join(dir, "pushed-secret.txt");
    const { driver: stub, readCalls } = makeAdbStub(
      "adb-secret-hangul",
      `if [ "$3" = "shell" ] && [ "$4" = "test" ] && [ "$5" = "-f" ]; then\n`
        + `  exit 0\n`
        + `elif [ "$3" = "push" ]; then\n`
        + `  cp "$4" "${capturedSecretFile}"\n`
        + `  exit 0\n`
        + `fi\n`
        + `exit 0`,
    );

    const out = await stub.dispatch({ verb: "type_secret", params: { text: secret } });
    expect(out).toMatchObject({ answered: true, reply: { ok: true } });

    const all = readCalls();
    expect(all.some((c) => c[3] === "'cmd'" && c[4] === "'clipboard'")).toBe(false);

    const flatCmds = all.map((c) => c.join(" "));
    const secretB64 = Buffer.from(secret, "utf8").toString("base64");
    for (const cmd of flatCmds) {
      expect(cmd).not.toContain(secret);
      expect(cmd).not.toContain(secretB64);
    }

    expect(readFileSync(capturedSecretFile, "utf8")).toBe(secret);

    const pushIdx = all.findIndex((c) => c[2] === "push");
    expect(pushIdx).toBeGreaterThan(-1);
    const localTemp = all[pushIdx]![3]!;
    const remoteTemp = all[pushIdx]![4]!;
    expect(remoteTemp).toMatch(/^\/data\/local\/tmp\/\.lusor-clip-secret-[0-9a-f-]{36}\.txt$/);
    expect(existsSync(localTemp)).toBe(false);

    const preCreateIdx = all.findIndex((c) =>
      c[2] === "shell" && c[3] === `umask 077 && : > '${remoteTemp}'`,
    );
    expect(preCreateIdx).toBeGreaterThan(-1);
    expect(preCreateIdx).toBeLessThan(pushIdx);

    const setSecretIdx = all.findIndex((c) =>
      c[2] === "shell" && c[3] === `chmod 0600 '${remoteTemp}' && CLASSPATH='${expectedDexPath}' app_process / ${CLIP_HELPER_CLASS} set-secret-file '${remoteTemp}'`,
    );
    expect(setSecretIdx).toBeGreaterThan(pushIdx);

    const rmIdx = all.findIndex((c) => c[2] === "shell" && c[3] === "rm" && c[4] === "-f" && c[5] === `'${remoteTemp}'`);
    expect(rmIdx).toBeGreaterThan(setSecretIdx);

    const pasteIdx = all.findIndex((c) => c[2] === "shell" && c[3] === "input" && c[4] === "keycombination");
    expect(pasteIdx).toBeGreaterThan(rmIdx);

    const clearIdx = all.findIndex((c) =>
      c[2] === "shell" && c[3] === `CLASSPATH='${expectedDexPath}' app_process / ${CLIP_HELPER_CLASS} set ''`,
    );
    expect(clearIdx).toBeGreaterThan(pasteIdx);
  });

  test("type_secret does not push secret bytes when remote umask 077 pre-create fails, and still cleans up", async () => {
    const { driver: stub, readCalls } = makeAdbStub(
      "adb-secret-precreate-fail",
      `if [ "$3" = "shell" ] && [ "$4" = "test" ] && [ "$5" = "-f" ]; then\n`
        + `  exit 0\n`
        + `elif [ "$3" = "shell" ]; then\n`
        + `  case "$4" in\n`
        + `    umask\\ 077*)\n`
        + `      printf 'Read-only file system\\n' >&2\n`
        + `      exit 1\n`
        + `      ;;\n`
        + `  esac\n`
        + `fi\n`
        + `exit 0`,
    );

    const out = await stub.dispatch({ verb: "type_secret", params: { text: "비밀번호" } });
    expect(out).toMatchObject({
      answered: true,
      reply: { ok: false, error: expect.stringContaining("could not create input") },
    });

    const all = readCalls();
    expect(all.some((c) => c[2] === "push")).toBe(false);
    expect(all.some((c) => c[2] === "shell" && c[3] === "rm" && c[4] === "-f")).toBe(true);
    expect(all.some((c) => c[2] === "shell" && c[3] === "input")).toBe(false);
  });

  test("type_secret still clears clipboard to empty string in finally when pasting fails", async () => {
    const { driver: stub, readCalls } = makeAdbStub(
      "adb-secret-paste-fail",
      `if [ "$3" = "shell" ] && [ "$4" = "input" ]; then\n`
        + `  printf 'Error: paste failed\\n' >&2\n`
        + `  exit 1\n`
        + `fi\n`
        + `exit 0`,
    );

    const out = await stub.dispatch({ verb: "type_secret", params: { text: "비밀번호" } });
    expect(out).toMatchObject({ answered: true, reply: { ok: false, error: "Error: paste failed" } });

    const all = readCalls();
    expect(
      all.some((c) => c[2] === "shell" && c[3] === `CLASSPATH='${expectedDexPath}' app_process / ${CLIP_HELPER_CLASS} set ''`),
    ).toBe(true);
  });

  test("returns explicit error without silently dropping text when both cmd clipboard and ClipHelper fail", async () => {
    const { driver: stub, readCalls } = makeAdbStub(
      "adb-clip-both-fail",
      `if [ "$3" = "shell" ] && [ "$4" = "'cmd'" ] && [ "$5" = "'clipboard'" ]; then\n`
        + `  printf 'No shell command implementation.\\n'\n`
        + `  exit 0\n`
        + `elif [ "$3" = "shell" ] && [ "$4" = "test" ]; then\n`
        + `  exit 0\n`
        + `elif [ "$3" = "shell" ]; then\n`
        + `  case "$4" in\n`
        + `    *"${CLIP_HELPER_CLASS}"*)\n`
        + `      printf 'UnsupportedOperationException: no compatible setPrimaryClip method on IClipboard\\n' >&2\n`
        + `      exit 1\n`
        + `      ;;\n`
        + `  esac\n`
        + `fi\n`
        + `exit 0`,
    );

    const out = await stub.dispatch({ verb: "type", params: { text: "강남 맛집" } });
    expect(out).toMatchObject({
      answered: true,
      reply: { ok: false, error: expect.stringContaining("clipboard helper") },
    });
    const pasteCalls = readCalls().filter(
      (c) =>
        c[2] === "shell" &&
        c[3] === "input" &&
        ((c[4] === "keyevent" && c[5] === "279") ||
          (c[4] === "keycombination" && c[5] === "113" && c[6] === "50")),
    );
    expect(pasteCalls).toEqual([]);
  });

  test("rejects oversized non-ASCII text before calling adb", async () => {
    const { driver: stub, readCalls } = makeAdbStub("adb-oversized-unicode", "exit 0");
    const huge = "가".repeat(Math.ceil(CLIPBOARD_MAX_BYTES / 3) + 1);
    const out = await stub.dispatch({ verb: "type", params: { text: huge } });
    expect(out).toMatchObject({
      answered: true,
      reply: { ok: false, error: expect.stringContaining(`at most ${CLIPBOARD_MAX_BYTES} fit`) },
    });
    expect(readCalls()).toEqual([]);
  });

  test("uses ClipHelper set-file (not set-secret-file) for large non-secret payloads over 16384 bytes", async () => {
    const large = "가".repeat(6000);
    const { driver: stub, readCalls } = makeAdbStub("adb-large-clip", "exit 0");
    const res = await writeClipboard({ driver: stub, platform: "android", text: large });
    expect(res).toEqual({ ok: true });

    const all = readCalls();
    expect(all.some((c) => c[3] === "'cmd'" && c[4] === "'clipboard'")).toBe(false);
    expect(all.some((c) => c[2] === "shell" && c[3]?.includes(`${CLIP_HELPER_CLASS} set-file `))).toBe(true);
    expect(all.some((c) => c[2] === "shell" && c[3]?.includes(`${CLIP_HELPER_CLASS} set-secret-file `))).toBe(false);
    expect(all.some((c) => c[2] === "shell" && c[3] === "rm" && c[4] === "-f")).toBe(true);
  });

  test("pastes non-ASCII text with Ctrl+V, which Flutter text fields handle and KEYCODE_PASTE does not", async () => {
    const { driver: stub, readCalls } = makeAdbStub("adb-paste-ctrl-v", "exit 0");
    expect(await stub.dispatch({ verb: "type", params: { text: "شاورما" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(readCalls()).toEqual([
      ["-s", "emulator-5554", "shell", "'cmd'", "'clipboard'", "'set-text'", "'شاورما'"],
      ["-s", "emulator-5554", "shell", "getprop", "ro.build.version.sdk"],
      ["-s", "emulator-5554", "shell", "input", "keycombination", "113", "50"],
    ]);
  });

  test("falls back to KEYCODE_PASTE when input has no keycombination command", async () => {
    const { driver: stub, readCalls } = makeAdbStub(
      "adb-paste-no-combo",
      `if [ "$5" = "keycombination" ]; then echo 'Error: Unknown command: keycombination'; fi\nexit 0`,
    );
    expect(await stub.dispatch({ verb: "type", params: { text: "쿠팡" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(readCalls().slice(1)).toEqual([
      ["-s", "emulator-5554", "shell", "getprop", "ro.build.version.sdk"],
      ["-s", "emulator-5554", "shell", "input", "keycombination", "113", "50"],
      ["-s", "emulator-5554", "shell", "input", "keyevent", "279"],
    ]);
  });

  test("uses KEYCODE_PASTE directly on Android 12/12L (API 31-32) and caches SDK level across pastes", async () => {
    for (const api of ["31", "32"]) {
      const { driver: stub, readCalls } = makeAdbStub(
        `adb-paste-api-${api}`,
        `if [ "$3" = "shell" ] && [ "$4" = "getprop" ] && [ "$5" = "ro.build.version.sdk" ]; then\n`
          + `  printf '${api}\\n'\n`
          + `fi\n`
          + `exit 0`,
      );
      expect(await stub.dispatch({ verb: "type", params: { text: "강남" } })).toMatchObject({
        answered: true,
        reply: { ok: true },
      });
      expect(await stub.dispatch({ verb: "type", params: { text: "쿠팡" } })).toMatchObject({
        answered: true,
        reply: { ok: true },
      });

      const calls = readCalls();
      expect(calls.filter((c) => c[2] === "shell" && c[3] === "getprop")).toHaveLength(1);
      expect(calls.filter((c) => c[2] === "shell" && c[3] === "input" && c[4] === "keycombination")).toEqual([]);
      expect(calls.filter((c) => c[2] === "shell" && c[3] === "input" && c[4] === "keyevent" && c[5] === "279")).toHaveLength(2);
    }
  });

  test("uses Ctrl+V on Android 13+ (API 33+) and caches SDK level across pastes", async () => {
    const { driver: stub, readCalls } = makeAdbStub(
      "adb-paste-api-33",
      `if [ "$3" = "shell" ] && [ "$4" = "getprop" ] && [ "$5" = "ro.build.version.sdk" ]; then\n`
        + `  printf '33\\n'\n`
        + `fi\n`
        + `exit 0`,
    );
    expect(await stub.dispatch({ verb: "type", params: { text: "강남" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(await stub.dispatch({ verb: "type", params: { text: "쿠팡" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });

    const calls = readCalls();
    expect(calls.filter((c) => c[2] === "shell" && c[3] === "getprop")).toHaveLength(1);
    expect(calls.filter((c) => c[2] === "shell" && c[3] === "input" && c[4] === "keycombination" && c[5] === "113" && c[6] === "50")).toHaveLength(2);
    expect(calls.filter((c) => c[2] === "shell" && c[3] === "input" && c[4] === "keyevent" && c[5] === "279")).toEqual([]);
  });

  test("supports key verb with 'paste' key name (KEYCODE_PASTE = 279)", async () => {
    const { driver: stub, readCalls } = makeAdbStub("adb-key-paste", "exit 0");
    expect(await stub.dispatch({ verb: "key", params: { key: "paste" } })).toMatchObject({
      answered: true,
      reply: { ok: true },
    });
    expect(readCalls()).toEqual([["-s", "emulator-5554", "shell", "input", "keyevent", "279"]]);
  });
});
