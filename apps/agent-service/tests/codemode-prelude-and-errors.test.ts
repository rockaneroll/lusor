import { describe, expect, test } from "bun:test";
import { withDeviceScriptPrelude } from "../src/extensions/device-tools.js";
import { INTERACT_TOOLS, runInteractCode, wrapInteractCode, type InteractTool } from "../src/interact-code.js";
import { startLocalCodeRunner } from "../src/interact-runner/local.js";
import { allToolResultText, firstToolResultText } from "../src/extensions/mobile-use/elements.js";
import { capEventStringFields } from "../src/extensions/mobile-use/events.js";
import { boundCodemodeResult, registerToolEvents } from "../src/extensions/mobile-use/tool-events.js";
import type { MobileSession } from "../src/extensions/mobile-use/session.js";

type ToolCallRecord = { tool: string; args: Record<string, unknown> };
type MockToolHandler = (args: Record<string, unknown>) => unknown | Promise<unknown>;

const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

const SyncFunction = Function as unknown as new (
  ...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

const REMOVED_PLAYWRIGHT_MEMBERS = [
  "getByText",
  "getByLabel",
  "getByTestId",
  "getByDescription",
  "getByRef",
  "click",
  "fill",
  "goto",
  "goBack",
  "pressHome",
  "waitForTimeout",
  "keyboard",
  "openApp",
  "scrollIntoViewIfNeeded",
] as const;

function createMockTools(overrides: Partial<Record<string, MockToolHandler>> = {}) {
  const calls: ToolCallRecord[] = [];
  const defaults: Record<string, MockToolHandler> = {
    phone_tap: () => ({ ok: true }),
    phone_longTap: () => ({ ok: true }),
    phone_type: () => ({ ok: true }),
    phone_wait: () => ({ ok: true }),
    phone_open: () => ({ ok: true }),
    phone_scroll: () => ({ ok: true }),
    phone_swipe: () => ({ ok: true }),
    phone_back: () => ({ ok: true }),
    phone_home: () => ({ ok: true }),
    phone_press: () => ({ ok: true }),
    phone_text: () => ({ text: "sample" }),
    phone_visible: () => ({ visible: true }),
    phone_count: () => ({ count: 1 }),
    phone_goto: () => ({ ok: true }),
    phone_snapshot: () => ({ seq: 1, app: "com.example", title: "Home", elements: [] }),
    phone_screenshot: () => ({ width: 1080, height: 2400 }),
    phone_scrape: () => ({ url: "app://example", screensRead: 1, reachedEnd: true }),
    phone_crawl: () => ({ count: 0, end_proven: true, next: null, pages: [] }),
    phone_clipboard_get: () => ({ text: "clip-val" }),
    phone_clipboard_set: () => ({ ok: true }),
    phone_notifications_list: () => ({ notifications: [] }),
    phone_files_push: () => ({ bytes: 4 }),
    phone_files_pull: () => ({ contentBase64: "ZGF0YQ==", bytes: 4 }),
  };
  const tools: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {};
  for (const name of new Set([...Object.keys(defaults), ...Object.keys(overrides)])) {
    const handler = overrides[name] ?? defaults[name]!;
    tools[name] = async (args: Record<string, unknown>) => {
      calls.push({ tool: name, args });
      return await handler(args);
    };
  }
  return { tools, calls };
}

async function runPreludeScript(
  code: string,
  overrides: Partial<Record<string, MockToolHandler>> = {},
) {
  const { tools, calls } = createMockTools(overrides);
  const wrapped = withDeviceScriptPrelude(code, 30_000);
  const fn = new AsyncFunction("tools", wrapped);
  const value = await fn(tools);
  return { value, calls };
}

async function runWrappedInteractScript(
  code: string,
  overrides: Partial<Record<string, MockToolHandler>> = {},
) {
  const { tools, calls } = createMockTools(overrides);
  const wrapped = wrapInteractCode(code, "__OUT__:");
  const fn = new SyncFunction("tools", "console", wrapped);
  const value = await fn(tools, console);
  return { value, calls };
}

describe("AGENT_PHONE_PRELUDE via withDeviceScriptPrelude", () => {
  test("setTimeout delays via phone_wait, chunks > 5000ms, clamps > 30000ms, and supports microtask zero/NaN delays", async () => {
    const single = await runPreludeScript(`
      let argGot = null;
      await new Promise((r) => setTimeout((v) => { argGot = v; r(); }, 2500, "done"));
      return argGot;
    `);
    expect(single.value).toBe("done");
    expect(single.calls).toEqual([{ tool: "phone_wait", args: { ms: 2500 } }]);

    const chunked = await runPreludeScript(`
      await new Promise((r) => setTimeout(r, 12_300));
      return "ok";
    `);
    expect(chunked.value).toBe("ok");
    expect(chunked.calls).toEqual([
      { tool: "phone_wait", args: { ms: 5000 } },
      { tool: "phone_wait", args: { ms: 5000 } },
      { tool: "phone_wait", args: { ms: 2300 } },
    ]);

    const clamped = await runPreludeScript(`
      await new Promise((r) => setTimeout(r, 90_000));
      return "clamped";
    `);
    expect(clamped.value).toBe("clamped");
    expect(clamped.calls).toEqual([
      { tool: "phone_wait", args: { ms: 5000 } },
      { tool: "phone_wait", args: { ms: 5000 } },
      { tool: "phone_wait", args: { ms: 5000 } },
      { tool: "phone_wait", args: { ms: 5000 } },
      { tool: "phone_wait", args: { ms: 5000 } },
      { tool: "phone_wait", args: { ms: 5000 } },
    ]);

    const immediate = await runPreludeScript(`
      const seen = [];
      await new Promise((r) => setTimeout(() => { seen.push("zero"); r(); }, 0));
      await new Promise((r) => setTimeout(() => { seen.push("neg"); r(); }, -10));
      await new Promise((r) => setTimeout(() => { seen.push("nan"); r(); }, Number.NaN));
      return seen;
    `);
    expect(immediate.value).toEqual(["zero", "neg", "nan"]);
    expect(immediate.calls).toEqual([]);
  });

  test("clearTimeout cancels before first wait and mid-chunk, and phone_wait rejection does not invoke callback", async () => {
    const cancelledImmediate = await runPreludeScript(`
      let fired = false;
      const h = setTimeout(() => { fired = true; }, 2500);
      clearTimeout(h);
      await Promise.resolve();
      await Promise.resolve();
      return fired;
    `);
    expect(cancelledImmediate.value).toBe(false);
    expect(cancelledImmediate.calls).toEqual([]);

    let releaseFirstChunk: (() => void) | null = null;
    const cancelledMidChunk = await runPreludeScript(
      `
        let fired = false;
        const h = setTimeout(() => { fired = true; }, 12_000);
        await new Promise((r) => setTimeout(r, 0));
        clearTimeout(h);
        await new Promise((r) => setTimeout(r, 0));
        return fired;
      `,
      {
        phone_wait: async () => {
          await new Promise<void>((resolve) => {
            releaseFirstChunk = resolve;
            queueMicrotask(() => releaseFirstChunk?.());
          });
          return { ok: true };
        },
      },
    );
    expect(cancelledMidChunk.value).toBe(false);
    expect(cancelledMidChunk.calls).toEqual([{ tool: "phone_wait", args: { ms: 5000 } }]);

    const aborted = await runPreludeScript(
      `
        let fired = false;
        setTimeout(() => { fired = true; }, 1000);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        return fired;
      `,
      {
        phone_wait: async () => {
          throw new Error("aborted");
        },
      },
    );
    expect(aborted.value).toBe(false);
    expect(aborted.calls).toEqual([{ tool: "phone_wait", args: { ms: 1000 } }]);
  });

  test("page is hard-removed (throws ReferenceError) and Playwright members throw missing errors", async () => {
    try {
      await runPreludeScript(`return page;`);
      throw new Error("expected ReferenceError");
    } catch (error) {
      expect(error).toBeInstanceOf(ReferenceError);
      expect((error as Error).message).toContain("page");
    }

    for (const member of REMOVED_PLAYWRIGHT_MEMBERS) {
      await expect(
        runPreludeScript(`return phone.${member};`),
      ).rejects.toThrow(`phone.${member} is not part of phone`);
    }
  });

  test("phone.open handles app strings, objects, URLs, app:// addresses, and screen-path arrays", async () => {
    const res = await runPreludeScript(`
      await phone.open({ app: "com.android.settings" });
      await phone.open({ app: "com.example.app", activity: ".MainActivity" });
      await phone.open({ url: "https://example.com/path" });
      await phone.open("https://example.org/docs");
      await phone.open("com.android.chrome");
      await phone.open("app://settings");
      await phone.open("app://settings/General/About");
      await phone.open(["Display", "Brightness"]);
      await phone.open(["General", "About"], { app: "Settings" });
    `);
    expect(res.calls).toEqual([
      { tool: "phone_open", args: { app: "com.android.settings" } },
      { tool: "phone_open", args: { app: "com.example.app", activity: ".MainActivity" } },
      { tool: "phone_open", args: { url: "https://example.com/path" } },
      { tool: "phone_open", args: { url: "https://example.org/docs" } },
      { tool: "phone_open", args: { app: "com.android.chrome" } },
      { tool: "phone_open", args: { app: "settings" } },
      { tool: "phone_open", args: { app: "settings" } },
      { tool: "phone_goto", args: { route: ["General", "About"] } },
      { tool: "phone_goto", args: { route: ["Display", "Brightness"] } },
      { tool: "phone_open", args: { app: "Settings" } },
      { tool: "phone_goto", args: { route: ["General", "About"] } },
    ]);
  });

  test("phone.swipe supports (from, to), {from,to}, {startX,startY,endX,endY}, direction strings, and {direction}", async () => {
    const res = await runPreludeScript(`
      await phone.swipe({ x: 10, y: 20 }, { x: 30, y: 40 });
      await phone.swipe({ from: { x: 100, y: 800 }, to: { x: 100, y: 200 } });
      await phone.swipe({ startX: 50, startY: 400, endX: 550, endY: 400 });
      await phone.swipe("down");
      await phone.swipe({ direction: "up" });
    `);
    expect(res.calls).toEqual([
      { tool: "phone_swipe", args: { startX: 10, startY: 20, endX: 30, endY: 40 } },
      { tool: "phone_swipe", args: { startX: 100, startY: 800, endX: 100, endY: 200 } },
      { tool: "phone_swipe", args: { startX: 50, startY: 400, endX: 550, endY: 400 } },
      { tool: "phone_scroll", args: { direction: "down" } },
      { tool: "phone_scroll", args: { direction: "up" } },
    ]);
  });

  test("flat phone.* verbs normalize targets ({id}->{res}, {res}, string refs, coords) and handle press/wait/queries/extras", async () => {
    const res = await runPreludeScript(
      `
        const snap = await phone.snapshot();
        const shot = await phone.screenshot();
        await phone.tap("e0");
        await phone.tap({ ref: "e1", seq: 2 }, { timeout: 1500, irreversible: true });
        await phone.tap({ id: "com.example:id/btn", index: 1 });
        await phone.tap({ res: "com.example:id/legacy", index: 0 });
        await phone.tap({ x: 120, y: 340 });
        await phone.longTap({ text: "Item" }, { duration: 900, timeout: 2000 });
        await phone.type({ desc: "Search" }, "oat milk", { timeout: 1000 });
        await phone.press("Enter");
        await phone.press("Enter", { irreversible: true });
        await phone.press("Enter", { timeout: 1200 });
        await phone.press("Search", "e2", { timeout: 1500 });
        await phone.press("Search", { id: "com.example:id/q" }, { timeout: 1500, irreversible: true });
        await phone.back();
        await phone.home();
        await phone.scroll("down");
        await phone.wait(500);
        await phone.wait({ text: "Loaded" }, { scroll: true, timeout: 2000 });
        await phone.wait({ id: "com.example:id/spinner" }, { state: "gone", timeout: 3000 });
        await phone.wait("e1", { state: "gone" });
        const txt = await phone.text({ id: "com.example:id/title" });
        const vis = await phone.visible({ desc: "Banner" });
        const cnt = await phone.count({ text: "Row" });
        const scraped = await phone.scrape("app://settings/about", { maxScreens: 2 });
        const crawled = await phone.crawl({ levels: 1 });
        return { snap, shot, txt, vis, cnt, scraped, crawled };
      `,
      {
        phone_visible: (args) => {
          const sel = args.selector as Record<string, unknown>;
          return { visible: sel.ref === "e1" ? false : true };
        },
        phone_text: () => ({ text: "Hello" }),
        phone_count: () => ({ count: 4 }),
      },
    );
    expect(res.value).toEqual({
      snap: { seq: 1, app: "com.example", title: "Home", elements: [] },
      shot: { width: 1080, height: 2400 },
      txt: "Hello",
      vis: true,
      cnt: 4,
      scraped: { url: "app://example", screensRead: 1, reachedEnd: true },
      crawled: { count: 0, end_proven: true, next: null, pages: [] },
    });
    expect(res.calls).toEqual([
      { tool: "phone_snapshot", args: {} },
      { tool: "phone_screenshot", args: {} },
      { tool: "phone_tap", args: { selector: { ref: "e0" } } },
      { tool: "phone_tap", args: { selector: { ref: "e1", seq: 2 }, timeout: 1500, irreversible: true } },
      { tool: "phone_tap", args: { selector: { res: "com.example:id/btn", index: 1 } } },
      { tool: "phone_tap", args: { selector: { res: "com.example:id/legacy", index: 0 } } },
      { tool: "phone_tap", args: { selector: { x: 120, y: 340 } } },
      { tool: "phone_longTap", args: { selector: { text: "Item" }, duration: 900, timeout: 2000 } },
      { tool: "phone_type", args: { selector: { desc: "Search" }, text: "oat milk", timeout: 1000 } },
      { tool: "phone_press", args: { key: "Enter" } },
      { tool: "phone_press", args: { key: "Enter", irreversible: true } },
      { tool: "phone_press", args: { key: "Enter", timeout: 1200 } },
      { tool: "phone_press", args: { key: "Search", selector: { ref: "e2" }, timeout: 1500 } },
      { tool: "phone_press", args: { key: "Search", selector: { res: "com.example:id/q" }, timeout: 1500, irreversible: true } },
      { tool: "phone_back", args: {} },
      { tool: "phone_home", args: {} },
      { tool: "phone_scroll", args: { direction: "down" } },
      { tool: "phone_wait", args: { ms: 500 } },
      { tool: "phone_wait", args: { selector: { text: "Loaded" }, state: "visible", scroll: true, timeout: 2000 } },
      { tool: "phone_wait", args: { selector: { res: "com.example:id/spinner" }, state: "gone", timeout: 3000 } },
      { tool: "phone_visible", args: { selector: { ref: "e1" } } },
      { tool: "phone_text", args: { selector: { res: "com.example:id/title" } } },
      { tool: "phone_visible", args: { selector: { desc: "Banner" } } },
      { tool: "phone_count", args: { selector: { text: "Row" } } },
      { tool: "phone_scrape", args: { url: "app://settings/about", maxScreens: 2 } },
      { tool: "phone_crawl", args: { levels: 1 } },
    ]);
  });

  test("target validation rejects {id, res} together, ref+index, describe+index, and ref wait mismatch", async () => {
    await expect(
      runPreludeScript(`await phone.tap({ id: "a", res: "b" });`),
    ).rejects.toThrow(/cannot specify both id and res/);

    await expect(
      runPreludeScript(`await phone.tap({ ref: "e0", index: 0 });`),
    ).rejects.toThrow(/snapshot ref targets do not support index/);

    await expect(
      runPreludeScript(`await phone.tap({ describe: "search icon", index: 0 });`),
    ).rejects.toThrow(/describe selectors do not support index/);

    await expect(
      runPreludeScript(`await phone.press("Enter", { ref: "e0", index: 0 });`),
    ).rejects.toThrow(/snapshot ref targets do not support index/);

    await expect(
      runPreludeScript(`await phone.wait("e1", { state: "gone" });`, {
        phone_visible: () => ({ visible: true }),
      }),
    ).rejects.toThrow(/TimeoutError: wait: e1 is visible \(wanted gone\)/);

    await expect(
      runPreludeScript(`await phone.wait("e1");`, {
        phone_visible: () => ({ visible: false }),
      }),
    ).rejects.toThrow(/TimeoutError: wait: e1 is not visible \(wanted visible\)/);

    const { tools } = createMockTools();
    delete tools.phone_screenshot;
    const fn = new AsyncFunction("tools", withDeviceScriptPrelude(`await phone.screenshot();`, 30_000));
    await expect(fn(tools)).rejects.toThrow(/phone\.screenshot is not part of phone/);
  });
});

describe("PHONE_PRELUDE via wrapInteractCode and runInteractCode", () => {
  test("INTERACT_TOOLS uses phone_* and includes phone_home and phone_screenshot with no page_* tools", () => {
    expect(INTERACT_TOOLS).toContain("phone_home");
    expect(INTERACT_TOOLS).toContain("phone_screenshot");
    expect(INTERACT_TOOLS).toContain("phone_open");
    expect(INTERACT_TOOLS).toContain("phone_clipboard_get");
    expect(INTERACT_TOOLS).toContain("phone_clipboard_set");
    expect(INTERACT_TOOLS).toContain("phone_notifications_list");
    expect(INTERACT_TOOLS).toContain("phone_files_push");
    expect(INTERACT_TOOLS).toContain("phone_files_pull");
    for (const tool of INTERACT_TOOLS) {
      expect(tool.startsWith("phone_")).toBe(true);
      expect(tool.startsWith("page_")).toBe(false);
      expect(tool.startsWith("device_")).toBe(false);
    }
  });

  test("wrapInteractCode hard-removes page (ReferenceError) and Playwright members", async () => {
    try {
      await runWrappedInteractScript(`return page;`);
      throw new Error("expected ReferenceError");
    } catch (error) {
      expect(error).toBeInstanceOf(ReferenceError);
      expect((error as Error).message).toContain("page");
    }

    for (const member of REMOVED_PLAYWRIGHT_MEMBERS) {
      await expect(
        runWrappedInteractScript(`return phone.${member};`),
      ).rejects.toThrow(`phone.${member} is not supported in interact code`);
    }
  });

  test("wrapInteractCode supports all flat phone.* verbs, target normalization, and interact-only extras", async () => {
    const res = await runWrappedInteractScript(
      `
        const snap = await phone.snapshot({ full: true });
        const shot = await phone.screenshot();
        await phone.tap("e0");
        await phone.tap({ id: "com.example:id/ok", index: 1 }, { timeout: 1000 });
        await phone.tap({ res: "com.example:id/alias" });
        await phone.tap({ x: 50, y: 60 });
        await phone.longTap("e2", { duration: 750 });
        await phone.type({ id: "com.example:id/input" }, "hello", { timeout: 1200 });
        await phone.press("Enter", { irreversible: true });
        await phone.press("Search", "e2", { timeout: 1500 });
        await phone.back();
        await phone.home();
        await phone.scroll("down");
        await phone.swipe({ x: 10, y: 20 }, { x: 30, y: 40 });
        await phone.swipe({ from: { x: 1, y: 2 }, to: { x: 3, y: 4 } });
        await phone.swipe({ startX: 5, startY: 6, endX: 7, endY: 8 });
        await phone.swipe("up");
        await phone.open("app://settings/general", { freshLaunch: true });
        await phone.open({ action: "android.settings.WIFI_SETTINGS" });
        await phone.wait(500);
        await phone.wait({ text: "Loaded" }, { scroll: true, timeout: 2000 });
        await phone.wait("e1", { state: "gone" });
        const txt = await phone.text({ id: "com.example:id/label" });
        const vis = await phone.visible({ text: "Loaded" });
        const cnt = await phone.count({ desc: "Row" });
        const clip = await phone.clipboard.get();
        await phone.clipboard.set("copied");
        const notifs = await phone.notifications.list({ app: "com.example", replyableOnly: true });
        const pushed = await phone.files.push("/sdcard/Download/a.txt", "ZGF0YQ==");
        const pulled = await phone.files.pull("/sdcard/Download/a.txt");
        return { snap, shot, txt, vis, cnt, clip, notifs, pushed, pulled };
      `,
      {
        phone_visible: (args) => {
          const sel = args.selector as Record<string, unknown>;
          return { visible: sel.ref === "e1" ? false : true };
        },
        phone_text: () => ({ text: "World" }),
        phone_count: () => ({ count: 2 }),
      },
    );

    expect(res.value).toEqual({
      snap: { seq: 1, app: "com.example", title: "Home", elements: [] },
      shot: { width: 1080, height: 2400 },
      txt: "World",
      vis: true,
      cnt: 2,
      clip: "clip-val",
      notifs: { notifications: [] },
      pushed: { bytes: 4 },
      pulled: { contentBase64: "ZGF0YQ==", bytes: 4 },
    });
    expect(res.calls).toEqual([
      { tool: "phone_snapshot", args: { full: true } },
      { tool: "phone_screenshot", args: {} },
      { tool: "phone_tap", args: { selector: { ref: "e0" } } },
      { tool: "phone_tap", args: { selector: { res: "com.example:id/ok", index: 1 }, timeout: 1000 } },
      { tool: "phone_tap", args: { selector: { res: "com.example:id/alias" } } },
      { tool: "phone_tap", args: { selector: { x: 50, y: 60 } } },
      { tool: "phone_longTap", args: { selector: { ref: "e2" }, duration: 750 } },
      { tool: "phone_type", args: { selector: { res: "com.example:id/input" }, text: "hello", timeout: 1200 } },
      { tool: "phone_press", args: { key: "Enter" } },
      { tool: "phone_press", args: { key: "Search", selector: { ref: "e2" }, timeout: 1500 } },
      { tool: "phone_back", args: {} },
      { tool: "phone_home", args: {} },
      { tool: "phone_swipe", args: { direction: "down" } },
      { tool: "phone_swipe", args: { startX: 10, startY: 20, endX: 30, endY: 40 } },
      { tool: "phone_swipe", args: { startX: 1, startY: 2, endX: 3, endY: 4 } },
      { tool: "phone_swipe", args: { startX: 5, startY: 6, endX: 7, endY: 8 } },
      { tool: "phone_swipe", args: { direction: "up" } },
      { tool: "phone_open", args: { url: "app://settings/general", freshLaunch: true } },
      { tool: "phone_open", args: { action: "android.settings.WIFI_SETTINGS" } },
      { tool: "phone_wait", args: { ms: 500 } },
      { tool: "phone_wait", args: { selector: { text: "Loaded" }, state: "visible", scroll: true, timeout: 2000 } },
      { tool: "phone_visible", args: { selector: { ref: "e1" } } },
      { tool: "phone_text", args: { selector: { res: "com.example:id/label" } } },
      { tool: "phone_visible", args: { selector: { text: "Loaded" } } },
      { tool: "phone_count", args: { selector: { desc: "Row" } } },
      { tool: "phone_clipboard_get", args: {} },
      { tool: "phone_clipboard_set", args: { text: "copied" } },
      { tool: "phone_notifications_list", args: { app: "com.example", replyableOnly: true } },
      { tool: "phone_files_push", args: { path: "/sdcard/Download/a.txt", contentBase64: "ZGF0YQ==" } },
      { tool: "phone_files_pull", args: { path: "/sdcard/Download/a.txt" } },
    ]);

    await expect(
      runWrappedInteractScript(`await phone.tap({ id: "a", res: "b" });`),
    ).rejects.toThrow(/cannot specify both id and res/);

    await expect(
      runWrappedInteractScript(`await phone.scroll("down", { behavior: "smooth" });`),
    ).rejects.toThrow(/phone\.scroll's behavior option/);
  });

  test("runInteractCode executes phone.* end-to-end through local runner and rejects page with ReferenceError", async () => {
    const runner = await startLocalCodeRunner();
    try {
      const seen: Array<{ name: InteractTool; args: Record<string, unknown> }> = [];
      const call = async (name: InteractTool, args: Record<string, unknown>) => {
        seen.push({ name, args });
        if (name === "phone_screenshot") return { width: 1080, height: 2400 };
        if (name === "phone_clipboard_get") return { text: "from-clip" };
        if (name === "phone_notifications_list") return { notifications: [{ key: "n1" }] };
        if (name === "phone_files_pull") return { contentBase64: "QQ==", bytes: 1 };
        return { ok: true };
      };

      const refErr = await runInteractCode(`return page.snapshot();`, call, { open: runner.open });
      expect(refErr.ok).toBe(false);
      if (!refErr.ok) {
        expect(refErr.kind).toBe("script");
        expect(refErr.message).toContain("page is not defined");
      }

      const caughtRefErr = await runInteractCode(
        `try { return page; } catch (e) { return { name: e.name, isRef: e instanceof ReferenceError, message: e.message }; }`,
        call,
        { open: runner.open },
      );
      expect(caughtRefErr.ok).toBe(true);
      if (caughtRefErr.ok) {
        expect(caughtRefErr.value).toEqual({
          name: "ReferenceError",
          isRef: true,
          message: "page is not defined",
        });
      }

      const badFreshLaunch = await runInteractCode(
        `await phone.open("myapp://open", { freshLaunch: true });`,
        call,
        { open: runner.open },
      );
      expect(badFreshLaunch.ok).toBe(false);
      if (!badFreshLaunch.ok) {
        expect(badFreshLaunch.message).toContain("phone.open:");
        expect(badFreshLaunch.message).not.toContain("page.goto:");
      }

      const okRun = await runInteractCode(
        `
          await phone.open("settings");
          await phone.open("com.android.settings");
          await phone.open({ app: "com.android.settings", freshLaunch: true });
          await phone.open("app://settings/general", { freshLaunch: true });
          await phone.home();
          const shot = await phone.screenshot();
          const clip = await phone.clipboard.get();
          const notifs = await phone.notifications.list();
          const file = await phone.files.pull("/sdcard/Download/a.txt");
          return { shot, clip, notifs, file };
        `,
        call,
        { open: runner.open },
      );
      expect(okRun.ok).toBe(true);
      if (okRun.ok) {
        expect(okRun.value).toEqual({
          shot: { width: 1080, height: 2400 },
          clip: "from-clip",
          notifs: { notifications: [{ key: "n1" }] },
          file: { contentBase64: "QQ==", bytes: 1 },
        });
      }
      expect(seen).toEqual([
        { name: "phone_open", args: { app: "settings", path: [] } },
        { name: "phone_open", args: { app: "com.android.settings", path: [] } },
        { name: "phone_open", args: { app: "com.android.settings", path: [], freshLaunch: true } },
        { name: "phone_open", args: { app: "settings", path: ["general"], freshLaunch: true } },
        { name: "phone_home", args: {} },
        { name: "phone_screenshot", args: {} },
        { name: "phone_clipboard_get", args: {} },
        { name: "phone_notifications_list", args: {} },
        { name: "phone_files_pull", args: { path: "/sdcard/Download/a.txt" } },
      ]);
    } finally {
      await runner.close();
    }
  });
});

describe("allToolResultText and codemode tool-events persistence", () => {
  test("allToolResultText joins all text blocks and strips matching headed clock line", () => {
    const result = {
      content: [
        { type: "text", text: "[Device time: 10:00]" },
        { type: "text", text: "Script failed\nWall time 0.0 seconds\nOutput:\n" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
        { type: "text", text: "Script error:\nReferenceError: nope is not defined" },
      ],
    };
    expect(firstToolResultText(result, "[Device time: 10:00]")).toBe(
      "Script failed\nWall time 0.0 seconds\nOutput:\n",
    );
    expect(allToolResultText(result, "[Device time: 10:00]")).toBe(
      "Script failed\nWall time 0.0 seconds\nOutput:\n\nScript error:\nReferenceError: nope is not defined",
    );
    expect(allToolResultText("plain text")).toBe("plain text");
    expect(allToolResultText(null)).toBe("");
  });

  test("registerToolEvents persists full redacted codemode Script error and clear non-script-tool refusal", async () => {
    type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => unknown;
    const handlers = new Map<string, Handler[]>();
    const writtenEvents: Array<{ type: string; data: Record<string, unknown> }> = [];

    const mockMobile = {
      pi: {
        on(name: string, fn: Handler) {
          const list = handlers.get(name) ?? [];
          list.push(fn);
          handlers.set(name, list);
        },
        sendUserMessage() {},
      },
      spendCapStopped: false,
      phoneOffline: null,
      streamStop: null,
      readEvidence: { noteTyped() {}, note() {}, noteImage() {} },
      provenance: { noteTyped() {} },
      sourceCorpus: { typed() {}, note() {}, image() {} },
      repeatWatch: false,
      endForNoProgress: async () => {},
      codemodeCalls: new Map(),
      repeatCallBefore: new Map(),
      typedTask: null,
      typedTaskRefusal: () => null,
      fieldCheck: null,
      typedTaskCalls: new Map(),
      questionGuard: null,
      questionCalls: new Map(),
      console,
      config: { session_id: "", control_url: "" },
      journalJudgeVerdict() {},
      egress: {
        project<T>(value: T): T {
          if (typeof value === "string") {
            return value.replaceAll("SECRET_TOKEN", "[REDACTED]") as T;
          }
          return value;
        },
      },
      codemodeScheduled: () => false,
      takeDeviceTicket() {},
      POST_SETTLE_NEUTRAL_TOOLS: new Set<string>(),
      postSettleCalls: new Map(),
      postSettleSeq: 0,
      startedToolCallsCount: 0,
      egressDeep: <T>(v: T) => v,
      toolMayCaptureUi: () => false,
      nextUiStateIndex: 0,
      replayCaptureEnabled: () => false,
      REPLAY_ACTION_TOOLS: new Set<string>(),
      allocateReplayStepIndex: () => 0,
      iterations: 1,
      lastAssistantInferenceModel: "test-model",
      modelSpec: () => "test-model",
      currentScreen: null,
      screenReadSeq: 0,
      appMapTargetLabel: () => "",
      appMap: { startSteps() {}, endSteps() {}, noteAction() {} },
      activeToolCalls: new Map(),
      journal() {},
      writeEvent(type: string, data: Record<string, unknown>) {
        writtenEvents.push({ type, data });
      },
      eventParentTool: () => ({}),
      eventScreen: (s: unknown) => s,
      publicModelLabel: () => "lusor",
      deviceClock: { value: null, takeLine: () => null },
      treeInContent: () => null,
      clockHeadedCalls: new Map(),
      seenImages: [],
      SEEN_IMAGES_KEPT: 4,
      releaseDeviceTicket() {},
      deviceMutationCalls: new Set(),
      toolCallsCount: 0,
      toolFailed: (_result: unknown, isError?: boolean) => isError === true,
      chainReportedFailure: () => false,
      toolCallCounts: {},
      chainScreens: new Map(),
      deviceEventCalls: new Map(),
      recordJudgeStep() {},
      askHumanSteering: new Map(),
      reserveReplayCapture: () => undefined,
      writeEventWithReplayFrame: async () => {},
    } as unknown as MobileSession;

    registerToolEvents(mockMobile);

    const runHandlers = async (name: string, event: Record<string, unknown>) => {
      const results: unknown[] = [];
      for (const fn of handlers.get(name) ?? []) {
        results.push(await fn(event, { abort() {}, model: undefined }));
      }
      return results;
    };

    const blockedRead = await runHandlers("tool_call", {
      toolCallId: "child-1",
      parentToolCallId: "cm-1",
      toolName: "read",
      input: { path: "skill://example/SKILL.md" },
    });
    expect(blockedRead[0]).toEqual({
      block: true,
      reason: expect.stringContaining("call 'read' directly as a top-level tool outside codemode"),
    });

    const blockedListApps = await runHandlers("tool_call", {
      toolCallId: "child-2",
      parentToolCallId: "cm-1",
      toolName: "list_apps",
      input: {},
    });
    expect(blockedListApps[0]).toEqual({
      block: true,
      reason: expect.stringContaining("call 'list_apps' directly as a top-level tool outside codemode"),
    });

    const blockedWatchVideo = await runHandlers("tool_call", {
      toolCallId: "child-3",
      parentToolCallId: "cm-1",
      toolName: "watch_video",
      input: {},
    });
    expect(blockedWatchVideo[0]).toEqual({
      block: true,
      reason: expect.stringContaining("call 'watch_video' directly as a top-level tool outside codemode"),
    });

    await runHandlers("tool_execution_start", {
      toolCallId: "cm-fail-1",
      toolName: "codemode",
      args: { code: "await phone.open({ app: 'x' })" },
    });
    await runHandlers("tool_execution_end", {
      toolCallId: "cm-fail-1",
      toolName: "codemode",
      isError: true,
      result: {
        content: [
          { type: "text", text: "Script failed\nWall time 0.0 seconds\nOutput:\n" },
          {
            type: "text",
            text: "console line SECRET_TOKEN\nScript error:\nTypeError: Cannot read properties of undefined (reading 'x')",
          },
        ],
        details: { calls: [] },
      },
    });

    const completed = writtenEvents.find(
      (e) => e.type === "action_completed" && e.data.call_id === "cm-fail-1",
    );
    expect(completed).toBeDefined();
    expect(completed?.data.is_error).toBe(true);
    expect(completed?.data.result).toContain("Script error:");
    expect(completed?.data.result).toContain(
      "TypeError: Cannot read properties of undefined (reading 'x')",
    );
    expect(completed?.data.result).toContain("console line [REDACTED]");
    expect(String(completed?.data.result)).not.toContain("SECRET_TOKEN");

    const longOutput = "x".repeat(20_000);
    await runHandlers("tool_execution_start", {
      toolCallId: "cm-fail-2",
      toolName: "codemode",
      args: { code: "console.log('big')" },
    });
    await runHandlers("tool_execution_end", {
      toolCallId: "cm-fail-2",
      toolName: "codemode",
      isError: true,
      result: {
        content: [
          { type: "text", text: "Script failed\nWall time 1.2 seconds\nOutput:\n" },
          { type: "text", text: `${longOutput}\nScript error:\nRangeError: boom` },
        ],
        details: { calls: [] },
      },
    });

    const completedLong = writtenEvents.find(
      (e) => e.type === "action_completed" && e.data.call_id === "cm-fail-2",
    );
    expect(completedLong).toBeDefined();
    expect(String(completedLong?.data.result).length).toBeLessThanOrEqual(12_000);
    expect(completedLong?.data.result).toContain("Script error:\nRangeError: boom");
  });

  test("boundCodemodeResult enforces UTF-8 byte budget without splitting multi-byte sequences or dropping Script error", () => {
    const encoder = new TextEncoder();
    const cjkInput = `${"漢".repeat(6_000)}\nScript error:\nTypeError: cjk failure`;
    const cjkBounded = boundCodemodeResult(cjkInput);
    expect(encoder.encode(cjkBounded).byteLength).toBeLessThanOrEqual(12_000);
    expect(cjkBounded).toContain("Script error:\nTypeError: cjk failure");
    expect(Buffer.from(cjkBounded, "utf8").toString("utf8")).toBe(cjkBounded);

    const emojiInput = `${"😀".repeat(4_000)}\nScript error:\nRangeError: emoji failure`;
    const emojiBounded = boundCodemodeResult(emojiInput);
    expect(encoder.encode(emojiBounded).byteLength).toBeLessThanOrEqual(12_000);
    expect(emojiBounded).toContain("Script error:\nRangeError: emoji failure");
    expect(Buffer.from(emojiBounded, "utf8").toString("utf8")).toBe(emojiBounded);

    const eventCapped = capEventStringFields({ result: emojiBounded }) as { result: string };
    expect(eventCapped.result).toBe(emojiBounded);
    expect(eventCapped.result).toContain("Script error:\nRangeError: emoji failure");
  });
});
