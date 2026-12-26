#!/usr/bin/env node
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import LusorClient, { Lusor, LusorEnvironment, LusorError, LusorTimeoutError, type ListedDevice } from "@lusor/sdk";
import { version } from "../package.json";
import { adbNotReady, parseAdbDevices, type AdbDevice } from "../../local/src/adb-devices.js";
import {
  checkRexWatchAvailable,
  emitRexStatus,
  openRexPhone,
  resolveLocalRexDevice,
  runRexCommand,
} from "./rex.js";
import { maybePrintStarNudge } from "./star-nudge.js";
import { normalizeSkillLang, withSkillLang, type SkillLang } from "./skills.js";

const USAGE = `lusor ${version}: run Lusor's phone agent, scrapes and crawls on your own Android phone or iPhone, or on Lusor Cloud.

Usage:
  lusor devices [--wda-url <url>] [--cloud]
  lusor run "<task>" [--device <id>] [--wda-url <url>] [--read <mode>] [--lang <en|ko>] [--skill <path>]
            [--record] [--watch] [--model <provider/model>] [--artifacts <dir>] [--cloud]
  lusor scrape <app://address> [--device <id>] [--wda-url <url>] [--formats <list>] [--read <mode>] [--lang <en|ko>]
               [--max-screens <n>] [--record] [--watch] [--model <provider/model>] [--artifacts <dir>] [--cloud]
  lusor scrape <app://tiktok|instagram/reels|youtube/shorts> --formats video [--max-seconds <n>] [--prompt <text>]
               [--lang <en|ko>] [--device <id>] [--wda-url <url>] [--record] [--watch] [--artifacts <dir>]
  lusor crawl <app://address> [--device <id>] [--wda-url <url>] [--formats markdown] [--read <mode>] [--lang <en|ko>]
              [--limit <n>] [--max-depth <n>] [--record] [--watch] [--model <provider/model>] [--artifacts <dir>] [--cloud]
  lusor crawl <app://tiktok|instagram/reels|youtube/shorts> --formats video [--limit <n>] [--max-seconds <n>]
              [--prompt <text>] [--lang <en|ko>] [--device <id>] [--wda-url <url>] [--record] [--watch] [--artifacts <dir>]
  lusor interact [<address>] --direct <json> | --code <js> | --code-file <path|-> | --prompt <text> [--formats <list>]
                 [--read <mode>] [--lang <en|ko>] [--max-seconds <n>] [--video-prompt <text>] [--fresh-launch]
                 [--device <id>] [--wda-url <url>] [--record] [--watch] [--model <provider/model>] [--artifacts <dir>] [--cloud]
  lusor interact --id <id> --direct <json> | --code <js> | --code-file <path|-> | --prompt <text> [--formats <list>]
                 [--read <mode>] [--lang <en|ko>] [--max-seconds <n>] [--video-prompt <text>] [--watch] [--artifacts <dir>] [--cloud]
  lusor interact --id <id> --stop [--artifacts <dir>] [--cloud]
  lusor map <app://address> --cloud [--device <id>] [--search <words>] [--limit <n>]
  lusor search "<query>" --cloud --app <tiktok|instagram|youtube> [--device <id>] [--limit <n>]
  lusor browser [--device <id>] [--cloud]
  lusor doctor [--wda-url <url>] [--model <provider/model>] [--cloud]
  lusor init [--all] [--client <list>] [--auth <oauth|api-key>] [--scope <user|project>] [--dry-run]
  lusor skills <list|install> [--lang <en|ko>] [--group <core|apps|kits|all>] [--skill <name>...]
               [--agent <claude|cursor|codex|pi|agents>] [--scope <user|project>] [--target <dir>] [--source <dir>]
               [--dry-run] [--json]
  lusor rex <setup|devices|open|ls|focus|close|screenshot|doctor|skill> [args...]

Without --cloud, a command runs on this computer with your own model key. It drives an Android phone
attached over adb, or an iPhone through the Lusor WebDriverAgent runner: pass --wda-url <url> or set
LUSOR_WDA_URL, for example http://127.0.0.1:8100 after iproxy 8100 8100 forwards the runner's port
from an iPhone on USB. devices lists the phones it finds both ways.
A local run reads the phone's UI tree (--read tree, the default) and returns markdown. --read hybrid
also shows the model screenshots, and --read screen shows it screenshots only; both need a model
that accepts images. A local crawl reads the UI tree and opens the rows of its start page's list
(--limit pages, default 10; --max-depth up to 2). --record saves a video of the run (recording.mp4) and its
steps (steps.json) under the artifacts directory and uploads nothing. On an iPhone the video carries
the app's audio when ReplayKit Broadcast sends it; the screenshot stream and saved screenshots are
video only.
A local scrape --formats video watches one video of a feed app: it records a clip of the video on
screen (--max-seconds, default 15) and reads the clip's frames with your own vision model and its
sound with your own Whisper-compatible transcriber. A local crawl --formats video watches up to
--limit videos (default 10) the same way, swiping up after each, and returns one document
per video. Set LUSOR_VIDEO_READER_BASE_URL, LUSOR_VIDEO_READER_API_KEY and LUSOR_VIDEO_READER_MODEL,
or OPENAI_API_KEY, for the vision model, and LUSOR_VIDEO_TRANSCRIBER_API_KEY or OPENAI_API_KEY for
transcripts. --prompt asks each video a question. An iPhone clip carries the app's audio when
ReplayKit Broadcast sends it; an Android clip is video only.
--lang, --model, --artifacts, --wda-url, --record, --max-seconds, --prompt, --video-prompt and run's --read
apply to local runs. --lang en or --lang ko selects the active skill language for local runs without
modifying your shell environment. --skill <path> loads a local app skill for a local run, next to the
built-in ones: a skill folder or its SKILL.md. Repeat it for more skills. A local skill replaces a built-in
skill of the same name. A path with no skill for the phone, or with a SKILL.md that cannot be loaded, is refused.

interact works on a screen turn by turn. --direct runs phone actions in order with no model, given as
JSON: one action or a list, such as '[{"type":"state"},{"type":"tap","ref":"e0","seq":1},{"type":"screenshot"}]'.
state returns a monotonic seq and generational element refs (e0, e1, ...) with elements shaped as
{ref, frame, text, desc, id, class, value}. tap takes {ref, seq?}, a declarative selector
{text|desc|res, index?} (0-based match index), or coordinates {x, y}; fill takes
{ref, seq?, text, clear?} or {selector, text, clear?}. When a ref is stale or the
screen changed between turns, that action does not tap or type, though earlier actions in a direct list may
already have run. The turn's error starts with stale_ref:, and output carries code "stale_ref", expectedSeq,
currentSeq, and the fresh screen. --code runs a script that uses phone with
no model, supporting phone.snapshot(opts?), phone.screenshot(), phone.tap(target, opts?),
phone.longTap(target, opts?), phone.type(target, text, opts?), phone.press(key, target?, opts?),
phone.back(), phone.home(), phone.scroll(direction), phone.swipe(from, to), phone.open(target, opts?),
phone.wait(msOrTarget, opts?), phone.text(target), phone.visible(target), and phone.count(target),
where target is "e0", {ref, seq?}, {text|desc|id|res, index?}, {describe}, or {x, y}.
--code-file <path> reads that script from a UTF-8 file, or from stdin when <path> is -, avoiding shell
quoting issues and Windows .cmd newline truncation for multi-line scripts. phone.snapshot() returns
{seq, app, title, elements} where each element uses {ref, type, text, desc, res, box} (type, box, and
res versus class, frame, and id in direct state). --prompt has the agent do the steps. An address opens
first, and --fresh-launch stops its app before. A --code, --code-file or --prompt turn needs an address
or --id; a --direct turn without one acts on the screen the phone shows.
--formats markdown,screenshot reads the screen the turn ends on. On a local turn, --formats video watches
the video on that screen for --max-seconds, and --video-prompt asks it a question, since --prompt is the
turn's task. The output carries the interact's id: pass it as --id for the next turn, and with --stop to
end it. A local interact needs no API key, and its --direct, --code and --code-file turns need no model
key; its id starts with local-, and its next turns take the same --artifacts. A local turn that asks for
a screenshot reads hybrid unless --read names a mode.

With --cloud, the command runs on Lusor Cloud with the API key in LUSOR_API_KEY. LUSOR_API_URL
sets another API origin. A cloud scrape reads hybrid or screen and returns markdown and
screenshot, and a cloud crawl also opens the rows and tabs of the page it starts on. map lists
an app's known screens, and search watches the videos a video app's own search finds; not every
workspace has search yet.

browser prints the address of Chrome's DevTools Protocol on an Android phone, for Playwright's
chromium.connectOverCDP. On a phone over adb it forwards a local port and prints wsUrl, and keeps
the forward open until Ctrl-C. With --cloud it needs --device and prints the phone's url; send
Authorization: Bearer $LUSOR_API_KEY with it.

rex delegates to rexphone on macOS to open and control live phone panes in Superlogical Rex
(Android over Wi-Fi, USB, or Emulator; iPhone over isolated-tunnel WDA, USB iproxy, or Simulator;
and Lusor Cloud live views). Passing --watch to run, scrape, crawl or interact opens or reuses
a Rex phone pane while the command runs, and commands inside Rex report tab status via OSC 7501.

doctor checks local runtime, Android adb devices, iPhone WebDriverAgent and iproxy, ffmpeg, model
provider keys, Lusor Cloud API authentication, and MCP client configuration. init configures Lusor
MCP in Claude Code, Cursor, Codex, and Pi (auto-detected by default, or selected with --all or
--client; use --auth oauth for browser sign-in or --auth api-key for LUSOR_API_KEY env references).
skills lists and installs Lusor core skills, app skills, and Kits in one language at a time (--lang en
or --lang ko) so your agent never loads two copies of the same skill.

Every command prints JSON. A failure's "error" reads "<code>: <detail>".
Exit codes: 0 completed, 1 the run failed, 2 the request was refused before anything ran.
`;

const FLAGS = {
  cloud: { type: "boolean" },
  local: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
  device: { type: "string" },
  "wda-url": { type: "string" },
  record: { type: "boolean" },
  watch: { type: "boolean" },
  artifacts: { type: "string" },
  model: { type: "string" },
  formats: { type: "string" },
  read: { type: "string" },
  lang: { type: "string" },
  skill: { type: "string" },
  "max-screens": { type: "string" },
  limit: { type: "string" },
  "max-depth": { type: "string" },
  "max-videos": { type: "string" },
  "max-seconds": { type: "string" },
  prompt: { type: "string" },
  "video-prompt": { type: "string" },
  search: { type: "string" },
  app: { type: "string" },
  direct: { type: "string" },
  code: { type: "string" },
  "code-file": { type: "string" },
  url: { type: "string" },
  id: { type: "string" },
  "fresh-launch": { type: "boolean" },
  stop: { type: "boolean" },
} as const;

type Flag = Exclude<keyof typeof FLAGS, "cloud" | "local" | "help" | "version">;
type Switch = { [K in Flag]: (typeof FLAGS)[K]["type"] extends "boolean" ? K : never }[Flag];
type Values = Partial<Record<Exclude<Flag, Switch>, string>>;
type CloudCommand = keyof typeof CLOUD_FLAGS;

const CLOUD_FLAGS = {
  devices: [],
  run: ["device", "watch"],
  scrape: ["device", "formats", "read", "max-screens", "watch"],
  crawl: ["device", "formats", "read", "limit", "max-depth", "watch"],
  interact: ["device", "url", "direct", "code", "code-file", "prompt", "formats", "read", "id", "fresh-launch", "stop", "watch"],
  map: ["device", "search", "limit"],
  search: ["device", "app", "limit"],
  browser: ["device"],
} satisfies Record<string, readonly Flag[]>;

const WATCH_COMMANDS = new Set(["run", "scrape", "crawl", "interact"]);
const LANG_COMMANDS = new Set(["run", "scrape", "crawl", "interact"]);
const STATUS_COMMANDS = new Set(["run", "scrape", "crawl", "interact"]);
const AGENT_TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled", "awaiting_human", "waiting_for_input"]);
const CRAWL_TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
const CRAWL_POLL_MS = 5_000;
const AGENT_WAIT_TIMEOUT_SECONDS = 900;
const SCRAPE_WAIT_TIMEOUT_SECONDS = 900;
const CRAWL_WAIT_TIMEOUT_SECONDS = 3_600;

function isCloudCommand(name: string): name is CloudCommand {
  return Object.hasOwn(CLOUD_FLAGS, name);
}

function isSwitch(name: Flag): name is Switch {
  return FLAGS[name].type === "boolean";
}

const SEARCH_POLL_MS = 2_000;
const PRODUCTION_PHONE_HOST = "wss://device.lusor.ai";

const PAGE_READS: readonly string[] = Object.values(Lusor.PageReadMode);
const READ_MODES: readonly string[] = Object.values(Lusor.ReadMode);

class Refusal extends Error {
  constructor(code: string, detail: string) {
    super(`${code}: ${detail}`);
  }
}

function print(body: unknown): void {
  process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
}

async function runLocally(argv: string[], command: string): Promise<number> {
  if (command === "map" || command === "search") {
    throw new Refusal("unsupported_option", `${command} runs on Lusor Cloud only; add --cloud`);
  }
  const config = fileURLToPath(new URL("./config.toml", import.meta.url));
  if (!process.env.MOBILE_USE_CONFIG_PATH && existsSync(config)) process.env.MOBILE_USE_CONFIG_PATH = config;
  const { main } = await import("../../../apps/agent-service/src/lusor-local.js");
  return main(argv);
}

function adbDevices(): Promise<AdbDevice[]> {
  return new Promise((resolve, reject) => {
    execFile("adb", ["devices"], { timeout: 15_000 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Refusal("device_route_unavailable", `adb devices could not run: ${(stderr || error.message).trim()}`));
        return;
      }
      resolve(parseAdbDevices(stdout));
    });
  });
}

async function chooseSerial(named: string | undefined): Promise<string> {
  const attached = await adbDevices();
  if (named) {
    const found = attached.find((d) => d.serial === named);
    if (!found) throw new Refusal("device_route_unavailable", `no device ${named} is attached over adb; lusor devices lists them`);
    if (found.state !== "device") throw new Refusal("device_route_unavailable", adbNotReady(found));
    return named;
  }
  const ready = attached.filter((d) => d.state === "device");
  const [first] = ready;
  if (!first) {
    throw new Refusal("device_route_unavailable", "no Android device is attached and authorized over adb; connect one and allow USB debugging");
  }
  if (ready.length === 1) return first.serial;
  throw new Refusal("device_required", `${ready.length} devices are attached (${ready.map((d) => d.serial).join(", ")}); pass --device <serial>`);
}

async function localBrowser(positionals: string[], values: Values): Promise<number> {
  if (positionals.length > 0) throw new Refusal("bad_request", "browser takes no arguments");
  const serial = await chooseSerial(values.device);
  const { AdbDriver } = await import("../../local/src/drivers/adb.js");
  const controller = new AbortController();
  const stopped = new Promise<void>((resolve) => controller.signal.addEventListener("abort", () => resolve(), { once: true }));
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const opened = await new AdbDriver(serial, process.cwd()).openBrowserCdp(controller.signal);
    if (!opened.answered) {
      if (controller.signal.aborted && !opened.cleanupError) return 0;
      print({ success: false, error: controller.signal.aborted ? opened.cleanupError : opened.error });
      return 1;
    }
    const { endpointUrl, wsUrl, port, close } = opened.handle;
    if (controller.signal.aborted) {
      try {
        await close();
      } catch (error) {
        print({ success: false, error: error instanceof Error ? error.message : String(error) });
        return 1;
      }
      return 0;
    }
    const keepAlive = setInterval(() => undefined, 2 ** 31 - 1);
    try {
      print({ mode: "local", device: serial, endpointUrl, wsUrl, port });
      process.stderr.write(`Chrome on ${serial} is at ${wsUrl}; press Ctrl-C to close the forward\n`);
      await stopped;
    } finally {
      clearInterval(keepAlive);
      await close();
    }
    return 0;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

function cloudClient(): LusorClient {
  const apiKey = process.env.LUSOR_API_KEY?.trim();
  if (!apiKey) throw new Refusal("unauthorized", "set LUSOR_API_KEY to an API key from the Lusor app");
  const userAgent = process.env.LUSOR_USER_AGENT?.trim();
  const headers = userAgent && /^[\t\x20-\x7e]+$/.test(userAgent) ? { "User-Agent": userAgent } : undefined;
  return new LusorClient({
    apiKey,
    baseUrl: process.env.LUSOR_API_URL?.trim() || LusorEnvironment.Production,
    ...(headers ? { headers } : {}),
  });
}

function oneAddress(positionals: string[], command: CloudCommand): string {
  const [address] = positionals;
  if (address === undefined || positionals.length > 1) throw new Refusal("bad_request", `${command} takes one address, for example app://settings/general`);
  return address;
}

function wholeNumber(raw: string | undefined, flag: Flag): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw.trim())) throw new Refusal("bad_request", `--${flag} must be a whole number`);
  return Number(raw);
}

function formatList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const formats = raw.split(",").map((f) => f.trim()).filter(Boolean);
  if (formats.length === 0) throw new Refusal("bad_request", "formats names no format");
  return formats;
}

function scrapeFormats(raw: string | undefined): Lusor.ScrapeFormat[] | undefined {
  return formatList(raw)?.map((format) => {
    if (format === "markdown" || format === "screenshot") return format;
    throw new Refusal("unsupported_format", `format "${format}" is not one lusor scrape sends; it sends markdown and screenshot`);
  });
}

function crawlFormats(raw: string | undefined): Lusor.CrawlFormat[] | undefined {
  return formatList(raw)?.map((format) => {
    if (format === "markdown") return format;
    throw new Refusal("unsupported_format", `a crawl reads markdown only, not "${format}"`);
  });
}

function pageRead(raw: string | undefined): Lusor.PageReadMode | undefined {
  if (raw === undefined) return undefined;
  const isPageRead = (mode: string): mode is Lusor.PageReadMode => PAGE_READS.includes(mode);
  if (!isPageRead(raw)) throw new Refusal("unsupported_option", `--read ${raw}: Lusor Cloud reads ${PAGE_READS.join(" or ")}`);
  return raw;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return text;
  }
}

async function requestJson(
  lusor: LusorClient,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
): Promise<{ body: Record<string, unknown>; headers: Headers }> {
  const response = await lusor.fetch(
    path,
    { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) },
    { maxRetries: method === "GET" ? 2 : 0 },
  );
  const text = await response.text();
  const parsed = parseJson(text);
  if (!response.ok) throw new LusorError({ statusCode: response.status, body: parsed });
  if (!isRecord(parsed)) throw new LusorError({ message: `unexpected_response: ${path} answered ${text.slice(0, 200)}` });
  return { body: parsed, headers: response.headers };
}

async function sendJson(lusor: LusorClient, method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await requestJson(lusor, method, path, body)).body;
}

async function search(lusor: LusorClient, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  const started = await sendJson(lusor, "POST", "/v1/search", request);
  if (typeof started.id !== "string") throw new LusorError({ message: "search_failed: the search started but its id did not come back; do not start it again" });
  const path = `/v1/search/${encodeURIComponent(started.id)}`;
  for (;;) {
    let status: Record<string, unknown>;
    try {
      status = await sendJson(lusor, "GET", path);
    } catch (error) {
      const reason = error instanceof LusorError ? apiFailure(error).error : error instanceof Error ? error.message : String(error);
      throw new LusorError({ message: `search_failed: search ${started.id} started, but reading its status failed (${reason}); read it with GET ${path} instead of starting it again` });
    }
    if (status.status !== "processing") return { id: started.id, ...status };
    await new Promise((resolve) => setTimeout(resolve, SEARCH_POLL_MS));
  }
}

function createLiveViewWatcher(enabled: boolean): ((url: string | undefined) => void) | undefined {
  if (!enabled || !checkRexWatchAvailable(true)) return undefined;
  let openedUrl: string | undefined;
  return (url: string | undefined) => {
    if (!url || openedUrl === url) return;
    openedUrl = url;
    openRexPhone({ url, reuseKey: "lusor-cli", focus: false });
  };
}

async function readBeforeDeadline<T>(
  deadlineMs: number,
  timedOut: () => LusorTimeoutError,
  read: (abortSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) throw timedOut();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(timedOut());
        controller.abort();
      }, remainingMs);
    });
    return await Promise.race([read(controller.signal), expired]);
  } finally {
    clearTimeout(timer);
  }
}

async function watchCloudAgent(
  lusor: LusorClient,
  request: Lusor.AgentTaskInput,
  onLiveView: (url: string | undefined) => void,
): Promise<Lusor.AgentTaskStatus> {
  const started = await lusor.startAgent(request);
  onLiveView(started.liveViewUrl);
  const deadlineMs = Date.now() + AGENT_WAIT_TIMEOUT_SECONDS * 1000;
  let lastStatus: string | undefined;
  const timedOut = () =>
    new LusorTimeoutError(
      `Stopped waiting for task ${started.id} after ${AGENT_WAIT_TIMEOUT_SECONDS}s` +
        (lastStatus === undefined ? "" : ` (last status: ${lastStatus})`) +
        `. The task keeps running on the phone; read it with getAgentStatus(${JSON.stringify(started.id)}).`,
    );
  for (;;) {
    const status = await readBeforeDeadline(deadlineMs, timedOut, (abortSignal) =>
      lusor.getAgentStatus(started.id, { abortSignal }),
    );
    onLiveView(status.liveViewUrl);
    if (AGENT_TERMINAL_STATUSES.has(status.status)) return status;
    lastStatus = status.status;
    if (Date.now() + SEARCH_POLL_MS > deadlineMs) throw timedOut();
    await new Promise((resolve) => setTimeout(resolve, SEARCH_POLL_MS));
  }
}

async function watchCloudScrape(
  lusor: LusorClient,
  url: string,
  request: Omit<Lusor.ScrapeTaskInput, "url">,
  onLiveView: (url: string | undefined) => void,
): Promise<Record<string, unknown>> {
  const started = await lusor.startScrape({ ...request, url });
  onLiveView(started.liveViewUrl);
  const deadlineMs = Date.now() + SCRAPE_WAIT_TIMEOUT_SECONDS * 1000;
  let lastStatus: string | undefined;
  const timedOut = () =>
    new LusorTimeoutError(
      `Scrape ${started.id} is still ${lastStatus ?? "processing"} after ${SCRAPE_WAIT_TIMEOUT_SECONDS}s; read it with getScrapeStatus(${JSON.stringify(started.id)}).`,
    );
  for (;;) {
    const status = await readBeforeDeadline(deadlineMs, timedOut, (abortSignal) =>
      lusor.getScrapeStatus(started.id, { abortSignal }),
    );
    onLiveView(status.liveViewUrl);
    if (status.status === "completed") {
      if (!status.metadata || !("scrapeId" in status.metadata)) {
        throw new LusorError({ message: `Scrape ${started.id} completed without a document.` });
      }
      return {
        ...(status.markdown !== undefined ? { markdown: status.markdown } : {}),
        ...(status.json !== undefined ? { json: status.json } : {}),
        ...(status.screenshot !== undefined ? { screenshot: status.screenshot } : {}),
        ...(status.screenshots !== undefined ? { screenshots: status.screenshots } : {}),
        metadata: status.metadata,
      };
    }
    if (status.status === "failed" || status.status === "cancelled") {
      throw new LusorError({
        message: status.error ?? `Scrape ${started.id} ended ${status.status}; read it with getScrapeStatus(${JSON.stringify(started.id)}).`,
      });
    }
    lastStatus = status.status;
    if (Date.now() + SEARCH_POLL_MS > deadlineMs) throw timedOut();
    await new Promise((resolve) => setTimeout(resolve, SEARCH_POLL_MS));
  }
}

async function watchCloudCrawl(
  lusor: LusorClient,
  url: string,
  request: Omit<Lusor.CrawlTaskInput, "url">,
  onLiveView: (url: string | undefined) => void,
): Promise<Lusor.CrawlTaskStatus> {
  const started = await lusor.startCrawl(url, request);
  onLiveView(started.liveViewUrl);
  const deadlineMs = Date.now() + CRAWL_WAIT_TIMEOUT_SECONDS * 1000;
  let lastStatus: string | undefined;
  const timedOut = () =>
    new LusorTimeoutError(
      `Crawl ${started.id} is still ${lastStatus ?? "processing"} after ${CRAWL_WAIT_TIMEOUT_SECONDS}s; read it with getCrawlStatus(${JSON.stringify(started.id)}).`,
    );
  for (;;) {
    const status = await readBeforeDeadline(deadlineMs, timedOut, (abortSignal) =>
      lusor.getCrawlStatus(started.id, { abortSignal }),
    );
    onLiveView(status.liveViewUrl);
    if (CRAWL_TERMINAL_STATUSES.has(status.status)) return status;
    lastStatus = status.status;
    if (Date.now() + CRAWL_POLL_MS > deadlineMs) throw timedOut();
    await new Promise((resolve) => setTimeout(resolve, CRAWL_POLL_MS));
  }
}

async function interactTurn(
  lusor: LusorClient,
  id: string,
  onLiveView?: (url: string | undefined) => void,
): Promise<Record<string, unknown>> {
  const path = `/v1/interact/${encodeURIComponent(id)}`;
  for (;;) {
    let read: Awaited<ReturnType<typeof requestJson>>;
    try {
      read = await requestJson(lusor, "GET", path);
    } catch (error) {
      const reason = error instanceof LusorError ? apiFailure(error).error : error instanceof Error ? error.message : String(error);
      throw new LusorError({ message: `interact_failed: reading interact ${id} failed (${reason}); read it with lusor interact --cloud --id ${id} instead of sending the turn again` });
    }
    if (typeof read.body.liveViewUrl === "string") onLiveView?.(read.body.liveViewUrl);
    if (read.body.status !== "processing") {
      const outputKind = read.headers.get("x-lusor-interact-output-kind");
      return { id, ...read.body, ...(outputKind ? { outputKind } : {}) };
    }
    await new Promise((resolve) => setTimeout(resolve, SEARCH_POLL_MS));
  }
}

function interactFormats(raw: string | undefined): Lusor.InteractFormat[] | undefined {
  return formatList(raw)?.map((format) => {
    if (format === "markdown" || format === "screenshot") return format;
    throw new Refusal("unsupported_format", `format "${format}" is not one lusor interact sends; it sends markdown and screenshot`);
  });
}

function readMode(raw: string | undefined): Lusor.ReadMode | undefined {
  if (raw === undefined) return undefined;
  const isReadMode = (mode: string): mode is Lusor.ReadMode => READ_MODES.includes(mode);
  if (!isReadMode(raw)) throw new Refusal("bad_request", `--read must be ${READ_MODES.join(", ")}, not "${raw}"`);
  return raw;
}

function directActions(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Refusal("bad_request", `--direct must be JSON: one action or a list of them, for example '[{"type":"state"}]'`);
  }
}

async function cloudInteract(positionals: string[], values: Values, switches: ReadonlySet<Switch>): Promise<CloudCall> {
  if (positionals.length > 1) throw new Refusal("bad_request", "interact opens one address");
  if (positionals[0] !== undefined && values.url !== undefined) throw new Refusal("bad_request", "pass the address once: as the first argument or as --url");
  const url = positionals[0] ?? values.url;
  const id = values.id;
  const freshLaunch = switches.has("fresh-launch");
  const turns = (["direct", "code", "code-file", "prompt"] as const).flatMap((kind) => {
    const value = values[kind];
    return value === undefined ? [] : [{ kind, value }];
  });
  if (turns.length > 1) throw new Refusal("bad_request", "pass one of --direct, --code, --code-file and --prompt");
  const turn = turns[0];
  if (switches.has("stop")) {
    if (!id) throw new Refusal("bad_request", "--stop needs --id, the id of the interact to end");
    if (turn || url !== undefined || freshLaunch || values.formats || values.read || values.device) {
      throw new Refusal("bad_request", "--stop takes only --id");
    }
    return async (lusor) => ({ body: await lusor.stopInteraction(id), completed: true });
  }
  if (id !== undefined && (url !== undefined || freshLaunch || values.device)) {
    throw new Refusal("bad_request", "a turn by --id works on the screen the interact left open: it takes no address, --device or --fresh-launch");
  }
  if (id === undefined && !turn) {
    throw new Refusal("bad_request", url !== undefined
      ? "pass --direct, --code, --code-file or --prompt with the address; lusor scrape --cloud reads a screen without acting on it"
      : "pass --direct, --code, --code-file or --prompt");
  }
  if (id === undefined && url === undefined && turn && turn.kind !== "direct") {
    throw new Refusal("bad_request", `a --${turn.kind} turn needs an address to start from, or --id to continue an interact`);
  }
  if (freshLaunch && url === undefined) throw new Refusal("bad_request", "--fresh-launch opens an address from scratch: pass the address too");
  if (!turn && (values.formats || values.read)) throw new Refusal("bad_request", "--formats and --read go with a turn: pass --direct, --code, --code-file or --prompt");
  const formats = interactFormats(values.formats);
  const read = readMode(values.read);
  let turnPayload: Record<string, unknown> = {};
  if (turn) {
    if (turn.kind === "direct") {
      turnPayload = { direct: directActions(turn.value) };
    } else if (turn.kind === "code-file") {
      const { readInteractCodeFile } = await import("../../../apps/agent-service/src/lusor-local.js");
      const loaded = await readInteractCodeFile(turn.value);
      if (!loaded.ok) throw new Refusal("bad_request", loaded.error);
      turnPayload = { code: loaded.code };
    } else {
      turnPayload = { [turn.kind]: turn.value };
    }
  }
  const body: Record<string, unknown> = {
    ...turnPayload,
    formats,
    read,
    ...(id === undefined ? { url, device: values.device, freshLaunch: freshLaunch || undefined } : {}),
  };
  const watch = switches.has("watch");
  return async (lusor) => {
    const onLiveView = createLiveViewWatcher(watch);
    const sent = turn ? await sendJson(lusor, "POST", id === undefined ? "/v1/interact" : `/v1/interact/${encodeURIComponent(id)}`, body) : { id };
    if (typeof sent.id !== "string") throw new LusorError({ message: "interact_failed: the turn was sent but its id did not come back; do not send it again" });
    if (typeof sent.liveViewUrl === "string") onLiveView?.(sent.liveViewUrl);
    const status = await interactTurn(lusor, sent.id, onLiveView);
    return { body: status, completed: status.status === "completed" };
  };
}

function cdpUrl(device: string): string {
  const api = new URL(process.env.LUSOR_API_URL?.trim() || LusorEnvironment.Production);
  const base = new URL(api.origin === LusorEnvironment.Production ? PRODUCTION_PHONE_HOST : api);
  base.protocol = base.protocol === "http:" ? "ws:" : "wss:";
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  return new URL(`v1/devices/${encodeURIComponent(device)}/browser/cdp`, base).toString();
}

function phoneFields(phone: ListedDevice) {
  const { id, name, platform, connected, tier, planId, pairedAt, androidVersion, apiLevel, appVersion, connectedAt, lastSeen } = phone;
  return { id, name, platform, connected, tier, planId, pairedAt, androidVersion, apiLevel, appVersion, connectedAt, lastSeen };
}

type CloudCall = (lusor: LusorClient) => Promise<{ body: unknown; completed: boolean }>;

async function cloudCall(command: CloudCommand, positionals: string[], values: Values, switches: ReadonlySet<Switch>): Promise<CloudCall> {
  const device = values.device ? { device: values.device } : {};
  switch (command) {
    case "interact":
      return await cloudInteract(positionals, values, switches);
    case "devices":
      return async (lusor) => ({ body: (await lusor.devices.list()).map(phoneFields), completed: true });
    case "run": {
      const prompt = positionals.join(" ").trim();
      if (!prompt) throw new Refusal("bad_request", 'run needs a task, for example lusor run "Turn on Wi-Fi" --cloud');
      const watch = switches.has("watch");
      return async (lusor) => {
        const onLiveView = createLiveViewWatcher(watch);
        const task = onLiveView
          ? await watchCloudAgent(lusor, { prompt, ...device }, onLiveView)
          : await lusor.agent({ prompt, ...device });
        return { body: task, completed: task.status === "completed" };
      };
    }
    case "scrape": {
      const url = oneAddress(positionals, command);
      const request = {
        ...device,
        formats: scrapeFormats(values.formats),
        read: pageRead(values.read),
        maxScreens: wholeNumber(values["max-screens"], "max-screens"),
      };
      const watch = switches.has("watch");
      return async (lusor) => {
        const onLiveView = createLiveViewWatcher(watch);
        return {
          body: onLiveView
            ? await watchCloudScrape(lusor, url, request, onLiveView)
            : await lusor.scrape(url, request),
          completed: true,
        };
      };
    }
    case "crawl": {
      const url = oneAddress(positionals, command);
      const formats = crawlFormats(values.formats);
      const request = {
        ...device,
        read: pageRead(values.read),
        limit: wholeNumber(values.limit, "limit"),
        maxDiscoveryDepth: wholeNumber(values["max-depth"], "max-depth"),
        ...(formats ? { scrapeOptions: { formats } } : {}),
      };
      const watch = switches.has("watch");
      return async (lusor) => {
        const onLiveView = createLiveViewWatcher(watch);
        const crawl = onLiveView
          ? await watchCloudCrawl(lusor, url, request, onLiveView)
          : await lusor.crawl(url, request);
        return { body: crawl, completed: crawl.status === "completed" };
      };
    }
    case "map": {
      const url = oneAddress(positionals, command);
      const request = { ...device, search: values.search, limit: wholeNumber(values.limit, "limit") };
      return async (lusor) => ({ body: await lusor.map(url, request), completed: true });
    }
    case "search": {
      const query = positionals.join(" ").trim();
      if (!query) throw new Refusal("bad_request", 'search needs a query, for example lusor search "fluffy slippers" --cloud --app tiktok');
      if (!values.app) throw new Refusal("bad_request", "search needs --app tiktok, instagram or youtube");
      const limit = wholeNumber(values.limit, "limit");
      const request = { query, app: values.app, ...device, ...(limit !== undefined ? { limit } : {}) };
      return async (lusor) => {
        const result = await search(lusor, request);
        return { body: result, completed: result.status === "completed" };
      };
    }
    case "browser": {
      if (positionals.length > 0) throw new Refusal("bad_request", "browser takes no arguments");
      if (!values.device) throw new Refusal("device_required", "browser --cloud needs --device <id>; lusor devices --cloud lists them");
      const body = { mode: "cloud", device: values.device, url: cdpUrl(values.device), authHeader: "Authorization: Bearer $LUSOR_API_KEY" };
      return async () => ({ body, completed: true });
    }
  }
}

function apiFailure(error: LusorError): { error: string; exitCode: number } {
  const body = isRecord(error.body) ? error.body : {};
  const code = typeof body.error === "string" ? body.error : undefined;
  const detail = typeof body.message === "string" ? body.message : undefined;
  const refused = error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500;
  return { error: code ? (detail ? `${code}: ${detail}` : code) : detail ?? error.message, exitCode: refused ? 2 : 1 };
}

function openLocalWatchPane(
  device: string | undefined,
  wdaUrl: string | undefined,
  isContinuation: boolean,
): void {
  if (!checkRexWatchAvailable(true)) return;
  const target = resolveLocalRexDevice(device, wdaUrl, isContinuation ? {} : process.env);
  if (!target) return;
  openRexPhone({ device: target, reuseKey: "lusor-cli", focus: false });
}

async function main(argv: string[]): Promise<number> {
  let activeStatusCommand: string | undefined;
  try {
    if (argv[0] === "rex") return await runRexCommand(argv.slice(1));
    if (argv[0] === "doctor") {
      const { runDoctorCommand } = await import("./doctor.js");
      return await runDoctorCommand(argv.slice(1));
    }
    if (argv[0] === "init") {
      const { runInitCommand } = await import("./init.js");
      return await runInitCommand(argv.slice(1));
    }
    if (argv[0] === "skills") {
      const { runSkillsCommand } = await import("./skills.js");
      return await runSkillsCommand(argv.slice(1));
    }
    const { values, positionals, tokens } = parseArgs({ args: argv, options: FLAGS, allowPositionals: true, strict: false, tokens: true });
    if (values.version === true) {
      process.stdout.write(`${version}\n`);
      return 0;
    }
    if (values.help === true || argv.length === 0) {
      process.stdout.write(USAGE);
      return 0;
    }
    const routing = tokens.flatMap((token) => (token.kind === "option" && (token.name === "cloud" || token.name === "local") ? [token] : []));
    const cloud = routing.some((token) => token.name === "cloud");
    if (cloud && routing.some((token) => token.name === "local")) {
      throw new Refusal("bad_request", "--cloud and --local cannot be used together");
    }
    const [command, ...rest] = positionals;
    if (!command) throw new Refusal("bad_request", "name a command; run lusor --help");
    if (command === "doctor" || command === "init" || command === "skills") {
      const index = argv.indexOf(command);
      const subArgv = index >= 0 ? [...argv.slice(0, index), ...argv.slice(index + 1)] : argv;
      if (command === "doctor") {
        const { runDoctorCommand } = await import("./doctor.js");
        return await runDoctorCommand(subArgv);
      }
      if (command === "skills") {
        const { runSkillsCommand } = await import("./skills.js");
        return await runSkillsCommand(subArgv);
      }
      const { runInitCommand } = await import("./init.js");
      return await runInitCommand(subArgv);
    }
    if (!cloud && command !== "browser") {
      const watchTokens = tokens.flatMap((token) => (token.kind === "option" && token.name === "watch" ? [token] : []));
      for (const token of watchTokens) {
        if (token.value !== undefined) throw new Refusal("bad_request", "--watch takes no value");
      }
      const watch = watchTokens.length > 0;
      if (watch && !WATCH_COMMANDS.has(command)) {
        throw new Refusal("unsupported_option", `--watch is not an option of lusor ${command}`);
      }
      const langTokens = tokens.flatMap((token) => (token.kind === "option" && token.name === "lang" ? [token] : []));
      let skillLang: SkillLang | undefined;
      if (langTokens.length > 1) {
        throw new Refusal("bad_request", "--lang is given more than once");
      }
      const [langToken] = langTokens;
      if (langToken) {
        if (!LANG_COMMANDS.has(command)) {
          throw new Refusal("unsupported_option", `--lang is not an option of lusor ${command}`);
        }
        if (typeof langToken.value !== "string" || !langToken.value.trim()) {
          throw new Refusal("bad_request", "--lang needs a value (en or ko)");
        }
        const normalized = normalizeSkillLang(langToken.value);
        if (!normalized) {
          throw new Refusal("bad_request", `--lang must be en or ko, not "${langToken.value}"`);
        }
        skillLang = normalized;
      }
      const dropped = new Set([...routing, ...watchTokens].map((token) => token.index));
      if (langToken) {
        dropped.add(langToken.index);
        if (langToken.inlineValue === false && langToken.value !== undefined) {
          dropped.add(langToken.index + 1);
        }
      }
      const localArgv = argv.filter((_, index) => !dropped.has(index));
      if (watch && !(command === "interact" && values.stop === true)) {
        const isContinuation = command === "interact" && typeof values.id === "string" && values.id.trim().length > 0;
        openLocalWatchPane(
          typeof values.device === "string" ? values.device : undefined,
          typeof values["wda-url"] === "string" ? values["wda-url"] : undefined,
          isContinuation,
        );
      }
      if (STATUS_COMMANDS.has(command)) {
        activeStatusCommand = command;
        emitRexStatus("working", `lusor ${command}`);
      }
      const exitCode = await withSkillLang(skillLang, () => runLocally(localArgv, command));
      if (activeStatusCommand) {
        emitRexStatus(exitCode === 0 ? "done" : "error", exitCode === 0 ? `lusor ${activeStatusCommand}` : `lusor ${activeStatusCommand} failed`);
        activeStatusCommand = undefined;
      }
      if (exitCode === 0 && STATUS_COMMANDS.has(command)) {
        maybePrintStarNudge({ argv });
      }
      return exitCode;
    }
    if (!isCloudCommand(command)) throw new Refusal("bad_request", `unknown command "${command}"; run lusor --help`);
    const allowed: readonly Flag[] = CLOUD_FLAGS[command];
    const given: Values = {};
    const switches = new Set<Switch>();
    for (const token of tokens) {
      if (token.kind !== "option" || token.name === "cloud" || token.name === "local") continue;
      if (token.name === "lang" && cloud) {
        throw new Refusal("unsupported_option", "--lang applies only to local runs and lusor skills, not --cloud");
      }
      const name = allowed.find((flag) => flag === token.name);
      if (!name) throw new Refusal("unsupported_option", `--${token.name} is not an option of lusor ${command}${cloud ? " --cloud" : ""}`);
      if (isSwitch(name)) {
        if (token.value !== undefined) throw new Refusal("bad_request", `--${name} takes no value`);
        switches.add(name);
        continue;
      }
      if (typeof token.value !== "string") throw new Refusal("bad_request", `--${name} needs a value`);
      if (given[name] !== undefined) throw new Refusal("bad_request", `--${name} is given more than once`);
      given[name] = token.value;
    }
    if (!cloud) return await localBrowser(rest, given);
    const call = await cloudCall(command, rest, given, switches);
    if (STATUS_COMMANDS.has(command)) {
      activeStatusCommand = command;
      emitRexStatus("working", `lusor ${command}`);
    }
    const { body, completed } = await call(cloudClient());
    if (activeStatusCommand) {
      const taskStatus = isRecord(body) && typeof body.status === "string" ? body.status : undefined;
      if (taskStatus === "awaiting_human" || taskStatus === "waiting_for_input") {
        emitRexStatus("blocked", `lusor ${activeStatusCommand}: waiting for input`, "question");
      } else {
        emitRexStatus(completed ? "done" : "error", completed ? `lusor ${activeStatusCommand}` : `lusor ${activeStatusCommand} failed`);
      }
      activeStatusCommand = undefined;
    }
    print(body);
    return completed ? 0 : 1;
  } catch (error) {
    if (activeStatusCommand) {
      emitRexStatus("error", `lusor ${activeStatusCommand} failed`);
    }
    if (error instanceof Refusal) {
      print({ success: false, error: error.message });
      return 2;
    }
    if (error instanceof LusorError) {
      const failure = apiFailure(error);
      print({ success: false, error: failure.error });
      return failure.exitCode;
    }
    throw error;
  }
}

process.exitCode = await main(process.argv.slice(2));
