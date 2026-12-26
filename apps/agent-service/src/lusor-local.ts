#!/usr/bin/env bun
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, readdir, readFile, unlink, type FileHandle } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { adbNotReady, parseAdbDevices, type AdbDevice } from "@lusor/local/adb-devices";
import { asCrawlSpec, CRAWL_DEPTH_MAX, CRAWL_LIMIT_DEFAULT } from "@lusor/local/crawl";
import type { DeviceDriver } from "@lusor/local/device-driver";
import { ownerDir, writeOwnerFile } from "@lusor/local/owner-files";
import { LOCAL_IOS_PAGE_CRAWL_UNSUPPORTED } from "./crawl-pages.js";
import {
  interactDirectProblem, normalizeDirectActions, type DirectAction, type InteractDirectInput,
} from "./interact-direct.js";
import type { LocalRunOutcome } from "./run-local.js";
import { MAX_SECONDS_LIMIT, MAX_SECONDS_MIN, VIDEO_READER_ENV, videoReaderConfig, videoTranscriberConfig } from "./local-video-scrape.js";
import { isVideoFormat, parseAddress, SCRAPE_MAX_SCREENS_LIMIT, type ScrapeFormat, type ScrapeSpec } from "./scrape.js";
import { codedFailure } from "./task-error.js";
import { resolveSkillLanguage, type SkillLanguage } from "./skill-paths.js";
import type { RunConfig } from "./types.js";
import type { ReadMode } from "@lusor/local/read-gate";

const DEFAULT_WDA_URL = "http://127.0.0.1:8100";
const WDA_PROBE_MS = 1_500;

const USAGE = `lusor-local: run Lusor's phone agent, scrape and crawl on your own phone: an Android phone over adb, or an
iPhone over WebDriverAgent.

Usage:
  lusor-local devices [--wda-url <url>]
  lusor-local run "<task>" [--device <serial>] [--wda-url <url>] [--read tree|hybrid|screen] [--lang en|ko] [--skill <path>]
                  [--record] [--artifacts <dir>] [--model <id>]
  lusor-local scrape <app://address> [--device <serial>] [--wda-url <url>] [--formats markdown,screenshot]
                     [--read tree|hybrid|screen] [--max-screens <1-${SCRAPE_MAX_SCREENS_LIMIT}>] [--record] [--artifacts <dir>] [--model <id>]
  lusor-local scrape <app://tiktok|instagram/reels|youtube/shorts> --formats video
                     [--max-seconds <${MAX_SECONDS_MIN}-${MAX_SECONDS_LIMIT}>] [--prompt <text>] [--device <serial>] [--wda-url <url>]
                     [--record] [--artifacts <dir>]
  lusor-local crawl <app://address> [--device <serial>] [--formats markdown] [--read tree]
                    [--limit <n>] [--max-depth <0-${CRAWL_DEPTH_MAX}>] [--record] [--artifacts <dir>] [--model <id>]
  lusor-local crawl <app://tiktok|instagram/reels|youtube/shorts> --formats video [--limit <n>]
                    [--max-seconds <${MAX_SECONDS_MIN}-${MAX_SECONDS_LIMIT}>] [--prompt <text>] [--device <serial>] [--wda-url <url>]
                    [--record] [--artifacts <dir>]
  lusor-local interact [<address>] --direct <json> | --code <js> | --code-file <path|-> | --prompt <text> [--formats markdown,screenshot|video]
                       [--max-seconds <${MAX_SECONDS_MIN}-${MAX_SECONDS_LIMIT}>] [--video-prompt <text>] [--read tree|hybrid|screen] [--lang en|ko]
                       [--fresh-launch] [--device <serial>] [--wda-url <url>] [--record] [--artifacts <dir>] [--model <id>]
  lusor-local interact --id <id> --direct <json> | --code <js> | --code-file <path|-> | --prompt <text> [--formats markdown,screenshot|video]
                       [--max-seconds <${MAX_SECONDS_MIN}-${MAX_SECONDS_LIMIT}>] [--video-prompt <text>] [--read tree|hybrid|screen] [--lang en|ko]
                       [--artifacts <dir>] [--model <id>]
  lusor-local interact --id <id> --stop [--artifacts <dir>]

devices prints a JSON array of the phones it finds: the Android phones adb lists, and an iPhone
when a WebDriverAgent runner answers at LUSOR_WDA_URL, or at ${DEFAULT_WDA_URL} when that is unset.
It prints [] when it finds none. devices --wda-url <url> asks that address only. When adb cannot
run and no iPhone answers, devices prints an error object and exits 2. run, scrape and crawl each
print one JSON object. A failure's "error" reads "<code>: <detail>".
Exit codes: 0 completed, 1 the run failed, 2 the request was refused before anything ran.
--device may be left out when exactly one phone is found. It takes an adb serial, or the address
of an iPhone's WebDriverAgent runner. --wda-url <url> drives the iPhone whose runner answers at
that address, for example ${DEFAULT_WDA_URL} after iproxy 8100 8100 forwards the port of an
iPhone attached over USB. When LUSOR_WDA_URL is set, run, scrape and crawl drive the iPhone at
that address unless --device names another phone.
--read tree (the default) reads the phone's UI tree. --read hybrid also lets the model look at
screenshots, and --read screen reads screenshots only; both send the phone's screenshots to the
model you run with, which must accept images. The screenshot format needs --read hybrid or
--read screen; with --read screen a scrape takes the app's first screen and returns its screenshot
only. Each screenshot is saved under --artifacts and its path returned. crawl reads the UI tree on Android phones
and emulators; crawl --formats video works on Android and iPhone.
--lang en|ko selects one app-skill language for run and interact (default en; LUSOR_SKILL_LANG sets the default when --lang is omitted).
--skill <path> loads a local app skill for run, next to the built-in ones: a skill folder or its SKILL.md. Repeat it for
more skills. A local skill replaces a built-in skill of the same name. A path with no skill for the phone, or with a
SKILL.md that cannot be loaded, is refused.
--record saves a video of the run (recording.mp4) and the list of its steps (steps.json) under
<artifacts>/sessions/<session id>/, and adds "recording" and "stepsPath" to the output. Nothing
is uploaded. On an iPhone, --record takes the runner's own H.264 stream from the runner's host:
ReplayKit Broadcast on port 9300 with the app's audio on 9301, else the screenshot stream on 9302,
else screenshots. When a forward reaches the runner, forward those ports too (iproxy 9300 9300).
LUSOR_WDA_VIDEO_PORT, LUSOR_WDA_AUDIO_PORT and LUSOR_WDA_SCREENSHOT_VIDEO_PORT name other ports.
scrape --formats video watches one video of a feed app: it opens the app, records a clip of the
video on screen for --max-seconds (default 15), reads the clip's frames with your own vision model
and transcribes its sound with your own Whisper-compatible transcriber. crawl --formats video watches
up to --limit videos (default ${CRAWL_LIMIT_DEFAULT}) the same way, swiping up to the next one after each, and
returns one document per video in data. The vision model is set by ${VIDEO_READER_ENV}
(any OpenAI-compatible /chat/completions endpoint that accepts images), or OPENAI_API_KEY. The transcriber
uses LUSOR_VIDEO_TRANSCRIBER_API_KEY or OPENAI_API_KEY, with LUSOR_VIDEO_TRANSCRIBER_BASE_URL and
LUSOR_VIDEO_TRANSCRIBER_MODEL (default whisper-1); without a key each video's transcript is null.
An iPhone clip carries the app's audio from ReplayKit Broadcast; an Android clip is video only.
--prompt asks each video a question; its answer comes back as "answer" and "match".
Each video's frames are saved under <artifacts>/sessions/<session id>/video-frames/, and --record
also keeps each clip under video-clips/.
interact works on a screen turn by turn. --direct runs phone actions in order with no model: one JSON
action or a list, such as '[{"type":"state"},{"type":"tap","ref":"e0","seq":1},{"type":"screenshot"}]'.
state returns a monotonic seq and generational element refs (e0, e1, ...) with elements shaped as
{ref, frame, text, desc, id, class, value}. tap accepts {ref, seq?}, a declarative selector
{text|desc|res, index?} (0-based match index), or coordinates {x, y}; fill accepts
{ref, seq?, text, clear?} or {selector, text, clear?}. --code runs a script that uses phone with no
model, supporting phone.snapshot(), phone.tap("e0"), phone.type({ref: "e1", seq: 1}, value),
and declarative targets like phone.tap({text: "General"}).
--code-file <path> reads that script from a UTF-8 file, or from stdin when <path> is -, avoiding shell
quoting issues and Windows .cmd newline truncation for multi-line scripts. phone.snapshot() returns
{seq, app, title, elements} where each element uses {ref, type, text, desc, res, box} (type, box, and
res versus class, frame, and id in direct state). --prompt has your model do the steps. An address (or
--url <address>) is opened first, and --fresh-launch stops its app before. A --code, --code-file or
--prompt turn needs an address or --id; a --direct turn without one acts on the screen the phone shows.
--formats reads the screen the turn ends on. --formats video watches the video
on that screen for --max-seconds, with no swipe, and --video-prompt asks it a question, since --prompt
is the turn's task. A turn that asks for a screenshot reads hybrid unless --read names a mode. The output
carries the interact's id, local-<uuid>. Pass it as --id, with the same --artifacts, to run the next turn
on the same phone, and with --stop to end it.
A turn by --id runs only on the phone of the first turn: the same adb serial, or the same iPhone runner,
known by the id it reports. Every request of an iPhone turn names that id, and a runner runs it only when
the id is its own, so an iPhone runner that reports no id, has restarted, or does not check the id cannot
continue the interact. Snapshot refs persist across turns and verify live screen continuity before acting.
If the screen changed or seq is stale, that action does not tap or type, though earlier actions in a direct
list may already have run. The turn's error starts with stale_ref:, and output carries code "stale_ref",
expectedSeq, currentSeq, and the fresh screen. The interact is kept under <artifacts>/interact/<id>.json,
and --record records its first turn only.`;

const FLAGS = {
  device: { type: "string" },
  "wda-url": { type: "string" },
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
  direct: { type: "string" },
  code: { type: "string" },
  "code-file": { type: "string" },
  url: { type: "string" },
  id: { type: "string" },
  record: { type: "boolean" },
  "fresh-launch": { type: "boolean" },
  stop: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const;

type Command = "devices" | "run" | "scrape" | "crawl" | "interact";
type Flag = Exclude<keyof typeof FLAGS, "help">;
type StringFlag = { [K in Flag]: (typeof FLAGS)[K]["type"] extends "string" ? K : never }[Flag];
type BooleanFlag = Exclude<Flag, StringFlag>;

const COMMAND_FLAGS: Record<Command, readonly Flag[]> = {
  devices: ["wda-url"],
  run: ["device", "wda-url", "artifacts", "model", "read", "lang", "skill", "record"],
  scrape: ["device", "wda-url", "artifacts", "model", "formats", "read", "max-screens", "max-videos", "max-seconds", "prompt", "record"],
  crawl: ["device", "wda-url", "artifacts", "model", "formats", "read", "limit", "max-depth", "max-screens", "max-videos", "max-seconds", "prompt", "record"],
  interact: [
    "device", "wda-url", "artifacts", "model", "formats", "read", "lang", "record", "direct", "code", "code-file", "prompt", "url", "fresh-launch", "id", "stop",
    "max-seconds", "video-prompt", "max-videos",
  ],
};

const BUILT_FORMATS = new Set(["markdown", "screenshot", "json", "video"]);

class Refusal extends Error {
  constructor(readonly code: string, detail: string) {
    super(`${code}: ${detail}`);
  }
}

function adbDevices(): Promise<AdbDevice[]> {
  return new Promise((resolve, reject) => {
    execFile("adb", ["devices", "-l"], { timeout: 15_000 }, (error, stdout, stderr) => {
      if (error) {
        reject(new Refusal("device_route_unavailable", `adb devices -l could not run: ${(stderr || error.message).trim()}`));
        return;
      }
      resolve(parseAdbDevices(stdout));
    });
  });
}

type AdbListing = { devices: AdbDevice[] } | { error: Refusal };

function adbListing(): Promise<AdbListing> {
  return adbDevices().then((devices) => ({ devices }), (error: Refusal) => ({ error }));
}

interface WdaDevice {
  url: string;
  model?: string;
  iosVersion?: string;
  udid?: string;
  runnerInstanceId?: string;
}

function wdaUrl(raw: string, source: string): string {
  let url: URL | undefined;
  try {
    url = new URL(raw.trim());
  } catch {
    url = undefined;
  }
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || url.search || url.hash) {
    throw new Refusal("bad_request", `${source} must be an http:// or https:// address with no user name, password, query or fragment`);
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function envWdaUrl(): string | undefined {
  const raw = process.env.LUSOR_WDA_URL?.trim();
  return raw ? wdaUrl(raw, "LUSOR_WDA_URL") : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function probeWda(baseUrl: string, timeoutMs = WDA_PROBE_MS): Promise<WdaDevice | null> {
  try {
    const response = await fetch(`${baseUrl}/status`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const value = record(record(await response.json())?.value);
    if (value?.ready !== true) return null;
    const ios = record(value.ios);
    if (!ios && !record(value.os) && !record(value.build) && !record(value.lusor_settings)) return null;
    const model = text(ios?.model) ?? text(value.device);
    const iosVersion = text(record(value.os)?.version);
    const udid = text(value.udid) ?? text(ios?.udid);
    const runnerInstanceId = text(ios?.runnerInstanceId);
    return {
      url: baseUrl,
      ...(model ? { model } : {}),
      ...(iosVersion ? { iosVersion } : {}),
      ...(udid ? { udid } : {}),
      ...(runnerInstanceId ? { runnerInstanceId } : {}),
    };
  } catch {
    return null;
  }
}

function wdaEntry(wda: WdaDevice) {
  return {
    serial: wda.url, state: "device", platform: "ios", wdaUrl: wda.url,
    ...(wda.udid ? { udid: wda.udid } : {}),
    ...(wda.model ? { model: wda.model } : {}),
    ...(wda.iosVersion ? { iosVersion: wda.iosVersion } : {}),
  };
}

async function listDevices(p: Parsed): Promise<unknown[]> {
  const named = last(p, "wda-url");
  if (named !== undefined) {
    const wda = await probeWda(wdaUrl(named, "--wda-url"));
    return wda ? [wdaEntry(wda)] : [];
  }
  const wdaBase = envWdaUrl() ?? DEFAULT_WDA_URL;
  const [adb, wda] = await Promise.all([adbListing(), probeWda(wdaBase)]);
  if ("error" in adb && !wda) throw adb.error;
  return [...("devices" in adb ? adb.devices : []), ...(wda ? [wdaEntry(wda)] : [])];
}

type Target =
  | { platform: "android"; serial: string }
  | { platform: "ios"; serial: string; wdaUrl: string; runnerInstanceId?: string; boundRunner?: string };

const RUNNER_PHONE_ID = "runner:";

function iosTarget(wda: WdaDevice): Target {
  return {
    platform: "ios", serial: wda.udid ?? wda.url, wdaUrl: wda.url,
    ...(wda.runnerInstanceId ? { runnerInstanceId: wda.runnerInstanceId } : {}),
  };
}

function phoneIdOf(target: Target): string | null {
  if (target.platform === "android") return `adb:${target.serial}`;
  return target.runnerInstanceId ? `${RUNNER_PHONE_ID}${target.runnerInstanceId}` : null;
}

async function namedWda(url: string, source: string): Promise<Target> {
  const wda = await probeWda(url);
  if (!wda) {
    throw new Refusal("device_route_unavailable", `no WebDriverAgent runner answers at ${url} (${source}); start the iPhone runner and forward its port, for example with iproxy 8100 8100`);
  }
  return iosTarget(wda);
}

export async function chooseTarget(p: Parsed): Promise<Target> {
  const named = last(p, "wda-url");
  const device = last(p, "device");
  if (named !== undefined && device !== undefined) throw new Refusal("bad_request", "pass --wda-url or --device, not both");
  if (named !== undefined) return namedWda(wdaUrl(named, "--wda-url"), "--wda-url");
  if (device !== undefined && /^https?:\/\//i.test(device.trim())) return namedWda(wdaUrl(device, "--device"), "--device");
  if (device !== undefined) {
    const adb = await adbListing();
    const found = "devices" in adb ? adb.devices.find((d) => d.serial === device) : undefined;
    if (found) {
      if (found.state !== "device") throw new Refusal("device_route_unavailable", adbNotReady(found));
      return { platform: "android", serial: device };
    }
    const wda = await probeWda(envWdaUrl() ?? DEFAULT_WDA_URL);
    if (wda?.udid === device) return iosTarget(wda);
    if ("error" in adb) throw adb.error;
    throw new Refusal("device_route_unavailable", `no device ${device} is attached over adb or answers over WebDriverAgent; lusor-local devices lists them`);
  }
  const env = envWdaUrl();
  if (env) return namedWda(env, "LUSOR_WDA_URL");
  const [adb, wda] = await Promise.all([adbListing(), probeWda(DEFAULT_WDA_URL)]);
  const ready: Target[] = [
    ...("devices" in adb ? adb.devices.filter((d) => d.state === "device").map((d): Target => ({ platform: "android", serial: d.serial })) : []),
    ...(wda ? [iosTarget(wda)] : []),
  ];
  if (ready.length === 1) return ready[0]!;
  if (ready.length > 1) {
    const names = ready.map((t) => (t.platform === "ios" ? t.wdaUrl : t.serial)).join(", ");
    throw new Refusal("device_required", `${ready.length} devices are ready (${names}); pass --device <serial> or --wda-url <url>`);
  }
  if ("error" in adb) throw adb.error;
  throw new Refusal("device_route_unavailable", "no Android phone is attached and authorized over adb, and no iPhone answers over WebDriverAgent " +
    `at ${DEFAULT_WDA_URL}; connect an Android phone and allow USB debugging, or start the iPhone runner, forward its port ` +
    "with iproxy 8100 8100 and pass --wda-url <url>");
}

function wholeNumber(raw: string | undefined, name: string, min: number, max?: number): number | undefined {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!/^\d+$/.test(raw.trim()) || !Number.isSafeInteger(n) || n < min || (max !== undefined && n > max)) {
    throw new Refusal("bad_request", `${name} must be a whole number ${max === undefined ? `of at least ${min}` : `from ${min} to ${max}`}`);
  }
  return n;
}

function readMode(raw: string | undefined): ReadMode | undefined {
  if (raw === undefined || raw === "tree" || raw === "hybrid" || raw === "screen") return raw;
  throw new Refusal("bad_request", `read must be tree, hybrid or screen, not "${raw}"`);
}

function skillLanguage(raw: string | undefined): SkillLanguage | undefined {
  if (raw === undefined || raw === "en" || raw === "ko") return raw;
  throw new Refusal("bad_request", `lang must be en or ko, not "${raw}"`);
}

function treeRead(raw: string | undefined): undefined {
  if ((readMode(raw) ?? "tree") === "tree") return undefined;
  throw new Refusal("unsupported_option", `read "${raw}": lusor-local crawl reads the UI tree only (--read tree)`);
}

function formatList(raw: string | undefined): string[] {
  const formats = (raw ?? "markdown").split(",").map((f) => f.trim()).filter(Boolean);
  if (formats.length === 0) throw new Refusal("bad_request", "formats names no format");
  return formats;
}

const PROMPT_MAX = 2000;

function videoAlone(formats: string[], command: "scrape" | "crawl" | "interact"): boolean {
  if (!formats.includes("video")) return false;
  if (formats.length > 1) {
    const reads = command === "scrape" ? "one scrape reads a page or watches one video" : command === "crawl"
      ? "one crawl reads pages or watches videos" : "one turn returns its ending screen's video, or its markdown and screenshot";
    throw new Refusal("unsupported_option", `--formats video is read alone: ${reads}, not both`);
  }
  return true;
}

function scrapeFormats(raw: string | undefined, mode: ReadMode): Array<"markdown" | "screenshot" | "video"> {
  const formats = [...new Set(formatList(raw))];
  if (videoAlone(formats, "scrape")) return ["video"];
  return formats.map((format) => {
    if (format === "markdown" || (format === "screenshot" && mode !== "tree")) return format;
    if (!BUILT_FORMATS.has(format)) throw new Refusal("unsupported_format", `format "${format}" is not one scrape reads; lusor-local reads markdown, screenshot and video`);
    if (format === "screenshot") throw new Refusal("unsupported_option", 'format "screenshot" needs the screen\'s picture: pass --read hybrid or --read screen');
    throw new Refusal("unsupported_option", `format "${format}" is not available in lusor-local; it reads markdown, screenshot and video`);
  });
}

function crawlFormats(raw: string | undefined): ["markdown"] | ["video"] {
  const formats = [...new Set(formatList(raw))];
  if (videoAlone(formats, "crawl")) return ["video"];
  const other = formats.find((f) => f !== "markdown");
  if (other) throw new Refusal("unsupported_format", `a crawl reads markdown or video, not "${other}"`);
  return ["markdown"];
}

function appAddress(raw: string | undefined, command: "scrape" | "crawl" | "interact"): string {
  if (!raw) throw new Refusal("bad_request", `${command} needs an address, for example app://settings/general`);
  let address;
  try {
    address = parseAddress(raw);
  } catch (error) {
    throw new Refusal("invalid_address", error instanceof Error ? error.message : String(error));
  }
  if (command === "crawl" && "web" in address) {
    throw new Refusal("bad_request", `"${raw}" is not an address crawl follows: write app://<app>/<path>, for example app://settings/general`);
  }
  return raw;
}

interface Parsed {
  command: Command;
  positionals: string[];
  values: Partial<Record<StringFlag, string[]>>;
  flags: Partial<Record<BooleanFlag, true>>;
}

function last(p: Parsed, flag: StringFlag): string | undefined {
  return p.values[flag]?.at(-1);
}

function everyGiven<T>(p: Parsed, flag: StringFlag, check: (raw: string | undefined) => T): T {
  const given = p.values[flag];
  return given?.length ? given.map(check).at(-1)! : check(undefined);
}

const isCommand = (name: string): name is Command => Object.hasOwn(COMMAND_FLAGS, name);
const isBooleanFlag = (name: Flag): name is BooleanFlag => FLAGS[name].type === "boolean";

function parse(argv: string[]): Parsed | "help" {
  const { values, positionals, tokens } = parseArgs({ args: argv, options: FLAGS, allowPositionals: true, strict: false, tokens: true });
  if (values.help === true || argv.length === 0) return "help";
  const [command, ...rest] = positionals;
  if (!command || !isCommand(command)) throw new Refusal("bad_request", `unknown command "${command ?? ""}"; run lusor-local --help`);
  const allowed = COMMAND_FLAGS[command];
  const given: Parsed["values"] = {};
  const flags: Parsed["flags"] = {};
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    const name = allowed.find((flag) => flag === token.name);
    if (!name) throw new Refusal("unsupported_option", `--${token.name} is not an option of lusor-local ${command}`);
    if (isBooleanFlag(name)) {
      if (token.value !== undefined) throw new Refusal("bad_request", `--${name} takes no value`);
      flags[name] = true;
      continue;
    }
    if (typeof token.value !== "string") throw new Refusal("bad_request", `--${name} needs a value`);
    (given[name] ??= []).push(token.value);
  }
  return { command, positionals: rest, values: given, flags };
}

interface LocalRequest {
  kind: "agent" | "scrape" | "crawl";
  task: string;
  request: Partial<RunConfig>;
}

function moreVideos(url: string): string {
  return `to watch more than one video, crawl the feed: lusor crawl ${url} --formats video --limit <n>`;
}

function scrapeRequest(p: Parsed): LocalRequest {
  if (p.positionals.length > 1) throw new Refusal("bad_request", "scrape reads one address");
  const url = appAddress(p.positionals[0], "scrape");
  if (p.values["max-videos"]) throw new Refusal("unsupported_option", `--max-videos: a scrape watches one video; ${moreVideos(url)}`);
  const read = everyGiven(p, "read", readMode);
  const formats = everyGiven(p, "formats", (raw) => scrapeFormats(raw, read ?? "tree"));
  if (formats.includes("video")) {
    if (p.values["max-screens"]) throw new Refusal("unsupported_option", "maxScreens is not a video option; a video scrape watches one video for --max-seconds");
    refuseModel(p);
    const scrape: ScrapeSpec = { url, ...videoOptions(p, url, "prompt") };
    return { kind: "scrape", task: `scrape ${url}`, request: { scrape } };
  }
  const videoOnly = (["max-seconds", "prompt"] as const).find((flag) => p.values[flag]);
  if (videoOnly) throw new Refusal("unsupported_option", `--${videoOnly} is a video option: pass --formats video`);
  if (read === "screen" && formats.some((f) => f !== "screenshot")) {
    throw new Refusal("unsupported_option", "--read screen returns the screen's picture only: pass --formats screenshot, or " +
      "--read hybrid --formats markdown,screenshot for the page's text; lusor-local run --read screen has the model read the screen");
  }
  const maxScreens = everyGiven(p, "max-screens", (raw) => wholeNumber(raw, "maxScreens", 1, SCRAPE_MAX_SCREENS_LIMIT));
  const scrape: ScrapeSpec = { url, formats, ...(maxScreens !== undefined ? { maxScreens } : {}) };
  return { kind: "scrape", task: `scrape ${url}`, request: { scrape, ...(read ? { read } : {}), ...modelOf(p) } };
}

function videoOptions(p: Parsed, url: string | undefined, promptFlag: "prompt" | "video-prompt"): { formats: [ScrapeFormat]; maxSecondsPerVideo?: number } {
  if (url !== undefined && "web" in parseAddress(url)) {
    throw new Refusal("invalid_address", `"${url}" is a web address; video is watched in a feed app, for example app://tiktok`);
  }
  const maxSecondsPerVideo = everyGiven(p, "max-seconds", (raw) => wholeNumber(raw, "maxSecondsPerVideo", MAX_SECONDS_MIN, MAX_SECONDS_LIMIT));
  const prompt = everyGiven(p, promptFlag, (raw) => {
    if (raw === undefined) return undefined;
    const asked = raw.trim();
    if (!asked || asked.length > PROMPT_MAX) throw new Refusal("bad_request", `${promptFlag === "prompt" ? "prompt" : "--video-prompt"} must be 1 to ${PROMPT_MAX} characters`);
    return asked;
  });
  const reader = videoReaderConfig();
  if ("problem" in reader) throw new Refusal("video_reader_unconfigured", reader.problem);
  const transcriber = videoTranscriberConfig();
  if (transcriber && "problem" in transcriber) throw new Refusal("video_transcriber_unconfigured", transcriber.problem);
  return { formats: [prompt ? { type: "video", prompt } : "video"], ...(maxSecondsPerVideo !== undefined ? { maxSecondsPerVideo } : {}) };
}

function refuseModel(p: Parsed): void {
  if (p.values.model) throw new Refusal("unsupported_option", `--model does not choose the video reader; set ${VIDEO_READER_ENV}`);
}

function crawlRequest(p: Parsed): LocalRequest {
  if (p.positionals.length > 1) throw new Refusal("bad_request", "crawl follows one address");
  const url = appAddress(p.positionals[0], "crawl");
  if (p.values["max-screens"]) {
    throw new Refusal("unsupported_option", "maxScreens is not a crawl option; each page a crawl opens is read to its end");
  }
  const formats = everyGiven(p, "formats", crawlFormats);
  if (formats[0] === "video") return videoCrawlRequest(p, url);
  const videoOnly = (["max-videos", "max-seconds", "prompt"] as const).find((flag) => p.values[flag]);
  if (videoOnly) throw new Refusal("unsupported_option", `--${videoOnly} is a video option: pass --formats video`);
  everyGiven(p, "read", treeRead);
  const limit = everyGiven(p, "limit", (raw) => wholeNumber(raw, "limit", 1));
  const maxDiscoveryDepth = everyGiven(p, "max-depth", (raw) => wholeNumber(raw, "maxDiscoveryDepth", 0, CRAWL_DEPTH_MAX));
  const spec = { url, formats, crawl: { ...(limit !== undefined ? { limit } : {}), ...(maxDiscoveryDepth !== undefined ? { maxDiscoveryDepth } : {}) } };
  try {
    asCrawlSpec(spec);
  } catch (error) {
    throw new Refusal("bad_request", error instanceof Error ? error.message : String(error));
  }
  return { kind: "crawl", task: `crawl ${url}`, request: { scrape: spec, ...modelOf(p) } };
}

function videoCrawlRequest(p: Parsed, url: string): LocalRequest {
  if (p.values["max-videos"]) throw new Refusal("unsupported_option", `--max-videos is not a crawl option; a video crawl counts its videos with --limit <n>`);
  if (p.values["max-depth"]) throw new Refusal("unsupported_option", "--max-depth is not a video option; a video crawl swipes through one feed");
  if (p.values.read) throw new Refusal("unsupported_option", "--read does not apply to a video crawl, which watches the screen's video");
  refuseModel(p);
  const limit = everyGiven(p, "limit", (raw) => wholeNumber(raw, "limit", 1)) ?? CRAWL_LIMIT_DEFAULT;
  const spec = { url, ...videoOptions(p, url, "prompt"), crawl: { limit } };
  return { kind: "crawl", task: `crawl ${url}`, request: { scrape: spec } };
}

function agentRequest(p: Parsed): LocalRequest {
  const task = p.positionals.join(" ").trim();
  if (!task) throw new Refusal("bad_request", 'run needs a task, for example lusor-local run "Turn on Wi-Fi"');
  const read = everyGiven(p, "read", readMode);
  const lang = everyGiven(p, "lang", skillLanguage);
  return {
    kind: "agent",
    task,
    request: {
      ...(read ? { read } : {}),
      ...(lang ? { skill_language: lang } : {}),
      ...modelOf(p),
    },
  };
}

function modelOf(p: Parsed): Partial<RunConfig> {
  const model = last(p, "model")?.trim();
  return model ? { model, model_requested: true } : {};
}

interface RunResult {
  status?: unknown;
  message?: unknown;
  failure_class?: unknown;
  output_mode?: unknown;
  answer?: unknown;
  extractions?: unknown;
  extraction_schema?: unknown;
  extraction_summary?: unknown;
  extraction_table_title?: unknown;
}

const FALLBACK_CODE: Record<LocalRequest["kind"], string> = { agent: "session_shutdown", scrape: "scrape_failed", crawl: "crawl_failed" };
const CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u;

function failureText(fallback: string, message: unknown, failureClass: unknown): string {
  const detail = typeof message === "string" ? message.trim() : "";
  const code = typeof failureClass === "string" && CODE.test(failureClass) ? failureClass : fallback;
  return detail ? codedFailure(code, detail) : code;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function agentData(result: RunResult): unknown {
  const empty = !result.extraction_summary && !result.extraction_schema && !result.extraction_table_title
    && !(Array.isArray(result.extractions) && result.extractions.length > 0);
  const output = result.output_mode === "official" ? result.answer : empty ? null : { summary: result.extraction_summary };
  const summary = record(output)?.summary;
  return typeof summary === "string" ? summary : null;
}

function crawlData(rows: readonly Record<string, unknown>[], crawl: Record<string, unknown> | null, completed: boolean): unknown[] {
  const listed = new Set(Array.isArray(crawl?.pages) ? crawl.pages.filter((n): n is number => Number.isInteger(n)) : []);
  const attempt = completed ? crawl?.attempt : rows.at(-1)?.attempt;
  const byIndex = new Map<number, unknown>();
  for (const row of rows) {
    if (row.attempt !== attempt || typeof row.index !== "number" || (completed && !listed.has(row.index))) continue;
    byIndex.set(row.index, row.document);
  }
  return [...byIndex.entries()].sort(([a], [b]) => a - b).map(([, document]) => document);
}

function savedVideo(entry: unknown, saved: (key: unknown) => string | undefined): unknown {
  const video = record(entry);
  if (!video) return entry;
  const { frames, clipKey, ...rest } = video;
  return {
    ...rest,
    ...(Array.isArray(frames) ? {
      frames: frames.map((frame) => {
        const { screenshotKey, ...seen } = record(frame) ?? {};
        const path = saved(screenshotKey);
        return { ...seen, ...(path ? { path } : {}) };
      }),
    } : {}),
    ...(typeof clipKey === "string" ? { clipPath: saved(clipKey) } : {}),
  };
}

export function apiShape(kind: LocalRequest["kind"], outcome: LocalRunOutcome, artifactDir: string): { body: Record<string, unknown>; ok: boolean } {
  const result: RunResult = outcome.status === "resolved" ? record(outcome.payload) ?? {} : {};
  const completed = outcome.status === "resolved" && result.status === "completed";
  const error = completed ? null
    : outcome.status === "rejected" ? failureText(FALLBACK_CODE[kind], outcome.reason, null)
    : failureText(FALLBACK_CODE[kind], result.message, result.failure_class);
  const status = completed ? "completed" : "failed";
  const recorded = outcome.recording || outcome.stepsPath ? { recording: outcome.recording ?? null, stepsPath: outcome.stepsPath ?? null } : {};
  const saved = (key: unknown) => (typeof key === "string" ? resolve(artifactDir, key) : undefined);
  const savedVideos = (videos: unknown) => (Array.isArray(videos) ? videos.map((entry) => savedVideo(entry, saved)) : undefined);
  if (kind === "agent") {
    return { ok: completed, body: { success: completed, status, ...(completed ? { data: agentData(result) } : {}), expiresAt: null, error, ...recorded } };
  }
  if (kind === "scrape") {
    const doc = record(result.answer);
    if (!completed || !doc) {
      return { ok: false, body: { status: "failed", error: error ?? codedFailure("scrape_failed", "the scrape finished without a document"), ...recorded } };
    }
    const { markdown, json, warning, metadata, screenshot, screenshots, screenshotKey, screenshotKeys, videos } = doc;
    const picture = saved(screenshotKey) ?? screenshot;
    const pictures = Array.isArray(screenshotKeys) ? screenshotKeys.map(saved) : screenshots;
    return { ok: true, body: { status, markdown, json, screenshot: picture, screenshots: pictures, videos: savedVideos(videos), warning, metadata, error: null, ...recorded } };
  }
  const answer = record(result.answer);
  const crawl = record(answer?.crawl);
  const stoppedAt = record(crawl?.stoppedAt);
  const stopped = record(crawl?.stopped)?.error;
  const id = record(answer?.metadata)?.scrapeId;
  const data = crawlData(outcome.crawlPages, crawl, completed).map((page) => {
    const document = record(page);
    return document && Array.isArray(document.videos) ? { ...document, videos: savedVideos(document.videos) } : page;
  });
  return {
    ok: completed,
    body: {
      success: completed,
      ...(typeof id === "string" ? { id } : {}),
      status,
      completed: data.length,
      total: data.length,
      ...(typeof crawl?.videoSecondsWatched === "number" ? { videoSecondsWatched: crawl.videoSecondsWatched } : {}),
      creditsUsed: 0,
      expiresAt: null,
      next: null,
      data,
      ...(stoppedAt ? { stoppedAt } : {}),
      ...(typeof crawl?.continues === "string" ? { continues: crawl.continues } : {}),
      ...(completed && typeof answer?.warning === "string" ? { warning: answer.warning } : {}),
      error: completed ? (typeof stopped === "string" ? stopped : null) : error,
      ...recorded,
    },
  };
}

function print(body: unknown): void {
  process.stdout.write(`${JSON.stringify(body, null, 2)}\n`);
}

async function driverFor(target: Target, artifactDir: string): Promise<DeviceDriver> {
  if (target.platform === "ios") {
    const { WdaDriver } = await import("@lusor/local/drivers/wda");
    return new WdaDriver(target.wdaUrl, artifactDir, target.boundRunner !== undefined ? { runnerInstanceId: target.boundRunner } : {});
  }
  const { AdbDriver } = await import("@lusor/local/drivers/adb");
  return new AdbDriver(target.serial, artifactDir);
}

async function artifactsOf(p: Parsed): Promise<string> {
  const { localRunConfig } = await import("./run-local.js");
  return localRunConfig({ task: p.command, artifactDir: last(p, "artifacts") }, []).artifactDir;
}

export async function runOn(
  target: Target,
  artifactDir: string,
  run: { task: string; request: Partial<RunConfig>; record: boolean; sessionId?: string; maxSecondsPerVideo?: number },
  driverOverride?: DeviceDriver,
): Promise<LocalRunOutcome> {
  const { runLocal } = await import("./run-local.js");
  const driver = driverOverride ?? await driverFor(target, artifactDir);
  const log = console.log;
  const info = console.info;
  const debug = console.debug;
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  try {
    return await runLocal({
      ...run, platform: target.platform, serial: target.serial, artifactDir,
      ...(target.platform === "ios" && target.boundRunner === undefined ? { wdaUrl: target.wdaUrl } : {}),
      driver, silent: true,
    });
  } finally {
    console.log = log;
    console.info = info;
    console.debug = debug;
  }
}

function isPageCrawl(local: LocalRequest): boolean {
  return local.kind === "crawl" && local.request.scrape?.formats?.some(isVideoFormat) !== true;
}

function refuseExplicitIosTarget(p: Parsed): void {
  const named = last(p, "wda-url");
  const device = last(p, "device");
  if (named !== undefined && device !== undefined) throw new Refusal("bad_request", "pass --wda-url or --device, not both");
  if (named !== undefined) {
    wdaUrl(named, "--wda-url");
    throw new Refusal("unsupported_option", LOCAL_IOS_PAGE_CRAWL_UNSUPPORTED);
  }
  if (device !== undefined && /^https?:\/\//i.test(device.trim())) {
    wdaUrl(device, "--device");
    throw new Refusal("unsupported_option", LOCAL_IOS_PAGE_CRAWL_UNSUPPORTED);
  }
  if (device === undefined && envWdaUrl()) {
    throw new Refusal("unsupported_option", LOCAL_IOS_PAGE_CRAWL_UNSUPPORTED);
  }
}

/** Checks the `--skill` paths and returns the request that loads them for a phone, ahead of the built-in skills so that a local skill wins its name. */
async function localSkills(p: Parsed, request: Partial<RunConfig>): Promise<(platform: Target["platform"]) => Partial<RunConfig>> {
  const given = p.values.skill;
  if (!given) return () => request;
  const { checkedLocalSkill, requireLocalSkillsFor } = await import("./local-skills.js");
  const { defaultLocalSkillPaths } = await import("./run-local.js");
  const language = resolveSkillLanguage(request.skill_language);
  const refused = <T>(check: () => T): T => {
    try {
      return check();
    } catch (error) {
      throw new Refusal("bad_request", error instanceof Error ? error.message : String(error));
    }
  };
  const paths = refused(() => given.map((path) => checkedLocalSkill(path, language)));
  return (platform) => {
    refused(() => requireLocalSkillsFor(paths, platform, language));
    return { ...request, skill_paths: [...paths, ...defaultLocalSkillPaths()] };
  };
}

async function run(parsed: Parsed, local: LocalRequest): Promise<number> {
  const pageCrawl = isPageCrawl(local);
  if (pageCrawl) refuseExplicitIosTarget(parsed);
  const requestFor = await localSkills(parsed, local.request);
  const target = await chooseTarget(parsed);
  if (pageCrawl && target.platform === "ios") {
    throw new Refusal("unsupported_option", LOCAL_IOS_PAGE_CRAWL_UNSUPPORTED);
  }
  const request = requestFor(target.platform);
  const artifactDir = await artifactsOf(parsed);
  const outcome = await runOn(target, artifactDir, { task: local.task, request, record: parsed.flags.record === true });
  const { body, ok } = apiShape(local.kind, outcome, artifactDir);
  print(body);
  return ok ? 0 : 1;
}

const INTERACT_ID = /^local-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INTERACT_PROMPT_MAX = 8192;
export const INTERACT_CODE_MAX_CHARS = 20_000;
const CODE_FILE_CHUNK_BYTES = 16 * 1024;
const UTF8_MAX_BYTES_PER_CODE_UNIT = 3;
const UTF8_BOM_BYTES = 3;

export type CodeFileReadResult =
  | { ok: true; code: string }
  | { ok: false; error: string };

export interface CodeFileStdin extends AsyncIterable<Uint8Array | string> {
  destroy?: () => void;
}

export interface ReadCodeFileOptions {
  stdin?: CodeFileStdin;
  maxChars?: number;
}

function codeFileErrorDetail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codeFileTooLong(maxChars: number): string {
  return `--code-file is longer than ${maxChars} characters`;
}

function maxUtf8BytesForCode(maxChars: number): number {
  return maxChars * UTF8_MAX_BYTES_PER_CODE_UNIT + UTF8_BOM_BYTES;
}

function decodeInteractCode(buffer: Uint8Array, maxChars: number): CodeFileReadResult {
  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
  } catch {
    return { ok: false, error: "--code-file must be valid UTF-8 text" };
  }
  const code = decoded.startsWith("\uFEFF") ? decoded.slice(1) : decoded;
  if (code.trim() === "") {
    return { ok: false, error: "--code-file must contain a non-empty script" };
  }
  if (code.length > maxChars) {
    return { ok: false, error: codeFileTooLong(maxChars) };
  }
  return { ok: true, code };
}

async function readBoundedCodeStdin(stdin: CodeFileStdin, maxChars: number): Promise<CodeFileReadResult> {
  const maxBytes = maxUtf8BytesForCode(maxChars);
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    for await (const chunk of stdin) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
      if (buf.length === 0) continue;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        stdin.destroy?.();
        return { ok: false, error: codeFileTooLong(maxChars) };
      }
      chunks.push(buf);
    }
  } catch (error) {
    return { ok: false, error: `could not read --code-file from stdin: ${codeFileErrorDetail(error)}` };
  }
  return decodeInteractCode(Buffer.concat(chunks, totalBytes), maxChars);
}

function codeFileOpenError(filePath: string, error: unknown): string {
  const code = errnoCode(error);
  if (code === "ENOENT") return `--code-file could not be read (${filePath}): file not found`;
  if (code === "EISDIR") return `--code-file points to a directory, not a file: ${filePath}`;
  if (code === "EACCES" || code === "EPERM") {
    return `--code-file could not be read (${filePath}): permission denied`;
  }
  return `--code-file could not be read (${filePath}): ${codeFileErrorDetail(error)}`;
}

async function readBoundedCodeFile(filePath: string, maxChars: number): Promise<CodeFileReadResult> {
  const maxBytes = maxUtf8BytesForCode(maxChars);
  let handle: FileHandle;
  try {
    handle = await open(filePath, "r");
  } catch (error) {
    return { ok: false, error: codeFileOpenError(filePath, error) };
  }
  try {
    const st = await handle.stat();
    if (st.isDirectory()) {
      return { ok: false, error: `--code-file points to a directory, not a file: ${filePath}` };
    }
    if (st.isFile() && st.size > maxBytes) {
      return { ok: false, error: codeFileTooLong(maxChars) };
    }
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for (;;) {
      const remaining = maxBytes - totalBytes + 1;
      const chunk = Buffer.allocUnsafe(Math.min(CODE_FILE_CHUNK_BYTES, remaining));
      // INVARIANT: position null uses the descriptor offset so pipes, FIFOs, and process substitutions work without ESPIPE.
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      if (totalBytes > maxBytes) {
        return { ok: false, error: codeFileTooLong(maxChars) };
      }
      chunks.push(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
    return decodeInteractCode(Buffer.concat(chunks, totalBytes), maxChars);
  } catch (error) {
    return { ok: false, error: codeFileOpenError(filePath, error) };
  } finally {
    await handle.close().catch(() => {});
  }
}

export async function readInteractCodeFile(
  rawPath: string,
  options: ReadCodeFileOptions = {},
): Promise<CodeFileReadResult> {
  if (rawPath.trim() === "") {
    return { ok: false, error: '--code-file needs a file path, or "-" to read from stdin' };
  }
  const maxChars = options.maxChars ?? INTERACT_CODE_MAX_CHARS;
  if (rawPath === "-") {
    return readBoundedCodeStdin(options.stdin ?? process.stdin, maxChars);
  }
  return readBoundedCodeFile(rawPath, maxChars);
}

interface InteractSession {
  id: string;
  createdAt: string;
  platform: "android" | "ios";
  serial: string;
  wdaUrl?: string;
  phoneId?: string | null;
  sessionJsonlPath: string;
  stoppedAt?: string;
}

type InteractTurn =
  | { kind: "direct"; actions: DirectAction[]; single: boolean }
  | { kind: "code"; code: string; source: "code" | "code-file" }
  | { kind: "prompt"; prompt: string };

type InteractTurnSpec =
  | { kind: "direct"; raw: string }
  | { kind: "code"; raw: string }
  | { kind: "code-file"; path: string }
  | { kind: "prompt"; raw: string };

const OUTPUT_KIND: Record<InteractTurn["kind"], string> = { direct: "direct", code: "code", prompt: "task" };
const INTERACT_FALLBACK_CODE: Record<InteractTurn["kind"], string> = { direct: "action_failed", code: "script", prompt: "session_shutdown" };

function interactTurnSpecOf(p: Parsed): InteractTurnSpec | null {
  if ((p.values["code-file"]?.length ?? 0) > 1) {
    throw new Refusal("bad_request", "--code-file is given more than once");
  }
  const given = (["direct", "code", "code-file", "prompt"] as const).filter((flag) => p.values[flag]);
  if (given.length > 1) throw new Refusal("bad_request", "pass one of --direct, --code, --code-file and --prompt");
  const flag = given[0];
  if (flag === undefined) return null;
  const raw = last(p, flag)!;
  if (flag === "code-file") return { kind: "code-file", path: raw };
  return { kind: flag, raw };
}

function parseDirectTurn(raw: string): Extract<InteractTurn, { kind: "direct" }> {
  let direct: unknown;
  try {
    direct = JSON.parse(raw);
  } catch {
    throw new Refusal("bad_request", `--direct must be JSON: one action or a list of them, for example '[{"type":"state"}]'`);
  }
  assertDirectInput(direct);
  return { kind: "direct", ...normalizeDirectActions(direct) };
}

async function resolveInteractTurn(spec: InteractTurnSpec): Promise<InteractTurn> {
  switch (spec.kind) {
    case "direct":
      return parseDirectTurn(spec.raw);
    case "code":
      return { kind: "code", code: spec.raw, source: "code" };
    case "code-file": {
      const loaded = await readInteractCodeFile(spec.path);
      if (!loaded.ok) throw new Refusal("bad_request", loaded.error);
      return { kind: "code", code: loaded.code, source: "code-file" };
    }
    case "prompt": {
      const prompt = spec.raw.trim();
      if (!prompt || prompt.length > INTERACT_PROMPT_MAX) throw new Refusal("bad_request", `--prompt must be 1 to ${INTERACT_PROMPT_MAX} characters`);
      return { kind: "prompt", prompt };
    }
  }
}

function assertDirectInput(value: unknown): asserts value is InteractDirectInput {
  const problem = interactDirectProblem({ interact_direct: value });
  if (problem) throw new Refusal("bad_request", problem);
}

function interactUrl(p: Parsed): string | undefined {
  if (p.positionals.length > 1) throw new Refusal("bad_request", "interact opens one address");
  const positional = p.positionals[0];
  const flagged = last(p, "url");
  if (positional !== undefined && flagged !== undefined) throw new Refusal("bad_request", "pass the address once: as the first argument or as --url");
  const raw = positional ?? flagged;
  return raw === undefined ? undefined : appAddress(raw, "interact");
}

function interactFormats(raw: string | undefined): Array<"markdown" | "screenshot" | "video"> {
  if (raw === undefined) return [];
  const formats = [...new Set(formatList(raw))];
  if (videoAlone(formats, "interact")) return ["video"];
  return formats.map((format) => {
    if (format === "markdown" || format === "screenshot") return format;
    throw new Refusal("unsupported_format", `format "${format}" is not one a local interact turn reads; it reads markdown, screenshot and video`);
  });
}

function interactRead(raw: string | undefined, directHasScreenshot: boolean, formats: readonly string[]): ReadMode {
  const read = readMode(raw);
  const pictured = formats.includes("screenshot") || directHasScreenshot;
  if (!pictured) return read ?? "tree";
  if (read === "tree") {
    throw new Refusal("unsupported_option", "a screenshot needs the screen's picture, which --read tree never takes: pass --read hybrid, or leave --read out");
  }
  return read ?? "hybrid";
}

function isStaleRefDirectOutput(payload: unknown): boolean {
  const items = Array.isArray(payload) ? payload : [payload];
  return items.some((item) => record(item)?.code === "stale_ref");
}

const STALE_LOCK_GRACE_MS = 5_000;
const LOCK_ENTRY_RE = /^\d+-(\d+)-[0-9a-f]+\.lock$/;
const LOCK_CLAIM_RETRY_MAX = 15;
const LOCK_CLAIM_RETRY_MS = 10;

interface LiveLockEntry {
  name: string;
  pid: number | null;
  state: "claiming" | "active";
}

interface LockFileIdentity {
  dev: number;
  ino: number;
}

interface LockClaim {
  name: string;
  path: string;
  handle: FileHandle;
  identity: LockFileIdentity;
  stateOffset: number;
}

export interface InteractLockHooks {
  onBeforePromote?: (claimPath: string) => Promise<void> | void;
  onAfterPromoteCheck?: (claimPath: string) => Promise<void> | void;
}

function assertInteractId(id: string): void {
  if (!INTERACT_ID.test(id)) throw new Refusal("bad_request", "--id must be the local-<uuid> id a local interact printed");
}

function interactSessionFile(artifactDir: string, id: string): string {
  return join(artifactDir, "interact", `${id}.json`);
}

export function interactLockDir(artifactDir: string, id: string): string {
  assertInteractId(id);
  return join(artifactDir, "interact", `${id}.locks`);
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoCode(error) === "EPERM";
  }
}

function parseLockPayload(raw: string): { pid: number | null; state: "claiming" | "active" } {
  try {
    const parsed = record(JSON.parse(raw));
    const pid = parsed?.pid;
    const validPid = typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : null;
    const rawState = typeof parsed?.state === "string" ? parsed.state.trim() : "";
    const state = rawState === "active" ? "active" : "claiming";
    return { pid: validPid, state };
  } catch {
    return { pid: null, state: "claiming" };
  }
}

function busyRefusal(id: string, pid: number | null): Refusal {
  const holder = pid !== null ? ` (pid ${pid})` : "";
  return new Refusal("busy", `interact ${id} already has a turn running${holder}; wait for it to finish before starting another turn`);
}

function makeLockClaimName(): string {
  const ts = String(Date.now()).padStart(16, "0");
  const pid = String(process.pid).padStart(10, "0");
  const rand = randomBytes(8).toString("hex");
  return `${ts}-${pid}-${rand}.lock`;
}

function parseLockNamePid(name: string): number | null {
  const match = LOCK_ENTRY_RE.exec(name);
  if (!match) return null;
  const pid = Number(match[1]);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

async function lockFileMatchesIdentity(path: string, identity: LockFileIdentity): Promise<boolean> {
  try {
    const st = await lstat(path);
    return st.isFile() && !st.isSymbolicLink() && st.dev === identity.dev && st.ino === identity.ino;
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return false;
    throw error;
  }
}

async function claimStillOwned(claim: LockClaim): Promise<boolean> {
  const fdStat = await claim.handle.stat();
  if (fdStat.nlink !== 1) return false;
  return lockFileMatchesIdentity(claim.path, claim.identity);
}

async function createInteractLockClaim(lockDir: string): Promise<LockClaim> {
  const payload = `${JSON.stringify({ pid: process.pid, state: "claiming", startedAt: new Date().toISOString() })}\n`;
  const stateIndex = payload.indexOf("claiming");
  if (stateIndex < 0 || payload.slice(stateIndex, stateIndex + 8) !== "claiming") {
    throw new Error("failed to locate claiming state slot in interact lock payload");
  }
  const stateOffset = Buffer.byteLength(payload.slice(0, stateIndex), "utf8");
  const payloadBuf = Buffer.from(payload, "utf8");

  for (let attempt = 0; attempt < 3; attempt++) {
    const name = makeLockClaimName();
    const path = join(lockDir, name);
    const initTmpPath = join(lockDir, `.${name}.init.tmp`);
    let handle: FileHandle | null = null;
    let createdTmp = false;
    let published = false;
    try {
      handle = await open(initTmpPath, "wx+", 0o600);
      createdTmp = true;
      await handle.chmod(0o600);
      let written = 0;
      while (written < payloadBuf.length) {
        const res = await handle.write(payloadBuf, written, payloadBuf.length - written, written);
        if (res.bytesWritten <= 0) throw new Error("short write while creating interact lock claim");
        written += res.bytesWritten;
      }
      const st = await handle.stat();
      const identity: LockFileIdentity = { dev: st.dev, ino: st.ino };
      await link(initTmpPath, path);
      published = true;
      return { name, path, handle, identity, stateOffset };
    } catch (error) {
      if (handle && !published) {
        await handle.close().catch(() => {});
      }
      if (errnoCode(error) === "EEXIST" && attempt < 2) continue;
      throw error;
    } finally {
      if (createdTmp) await unlink(initTmpPath).catch(() => {});
    }
  }
  throw new Error("failed to create a unique interact lock claim");
}

async function promoteInteractLockClaim(
  id: string,
  claim: LockClaim,
  hooks?: InteractLockHooks,
): Promise<void> {
  if (!(await claimStillOwned(claim))) {
    throw busyRefusal(id, null);
  }
  if (hooks?.onAfterPromoteCheck) {
    await hooks.onAfterPromoteCheck(claim.path);
  }
  const activeSlot = Buffer.from("active  ", "ascii");
  let written = 0;
  while (written < activeSlot.length) {
    const res = await claim.handle.write(activeSlot, written, activeSlot.length - written, claim.stateOffset + written);
    if (res.bytesWritten <= 0) throw new Error("short write while promoting interact lock claim");
    written += res.bytesWritten;
  }
  if (!(await claimStillOwned(claim))) {
    throw busyRefusal(id, null);
  }
}

async function readRegularLockFile(path: string): Promise<{ raw: string; mtimeMs: number } | "missing" | "non_regular"> {
  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(path);
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return "missing";
    throw error;
  }
  if (st.isSymbolicLink() || !st.isFile()) return "non_regular";
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = errnoCode(error);
    if (code === "ENOENT") return "missing";
    if (code === "ELOOP") return "non_regular";
    throw error;
  }
  try {
    const fstat = await handle.stat();
    if (!fstat.isFile()) return "non_regular";
    return { raw: await handle.readFile("utf8"), mtimeMs: fstat.mtimeMs };
  } finally {
    await handle.close();
  }
}

async function scanOtherInteractLocks(lockDir: string, myName: string): Promise<LiveLockEntry[]> {
  const entries = await readdir(lockDir);
  const liveOthers: LiveLockEntry[] = [];
  for (const otherName of entries) {
    if (otherName === myName || !LOCK_ENTRY_RE.test(otherName)) continue;
    const otherPath = join(lockDir, otherName);
    const entry = await readRegularLockFile(otherPath);
    if (entry === "missing") continue;
    const namePid = parseLockNamePid(otherName);
    if (entry === "non_regular") {
      liveOthers.push({ name: otherName, pid: namePid, state: "active" });
      continue;
    }
    const parsed = parseLockPayload(entry.raw);
    const bodyAlive = parsed.pid !== null && isPidAlive(parsed.pid);
    const nameAlive = namePid !== null && isPidAlive(namePid);
    if (bodyAlive || nameAlive) {
      liveOthers.push({
        name: otherName,
        pid: bodyAlive ? parsed.pid : namePid,
        state: parsed.state,
      });
      continue;
    }
    const knownDead = parsed.pid !== null || namePid !== null;
    if (knownDead || Date.now() - entry.mtimeMs > STALE_LOCK_GRACE_MS) {
      await unlink(otherPath).catch((error) => {
        if (errnoCode(error) !== "ENOENT") throw error;
      });
      continue;
    }
    liveOthers.push({ name: otherName, pid: null, state: parsed.state });
  }
  return liveOthers;
}

export async function withInteractLock<T>(
  artifactDir: string,
  id: string,
  work: () => Promise<T>,
  hooks?: InteractLockHooks,
): Promise<T> {
  const lockDir = interactLockDir(artifactDir, id);
  await ownerDir(lockDir, artifactDir);
  const claim = await createInteractLockClaim(lockDir);
  try {
    let acquired = false;
    let blockerPid: number | null = null;
    for (let attempt = 0; attempt <= LOCK_CLAIM_RETRY_MAX; attempt++) {
      const liveOthers = await scanOtherInteractLocks(lockDir, claim.name);
      if (liveOthers.length === 0) {
        acquired = true;
        break;
      }
      const immediateBlocker =
        liveOthers.find((other) => other.state === "active") ?? liveOthers.find((other) => other.name < claim.name);
      if (immediateBlocker) {
        throw busyRefusal(id, immediateBlocker.pid);
      }
      blockerPid = liveOthers[0]?.pid ?? null;
      if (attempt < LOCK_CLAIM_RETRY_MAX) {
        await new Promise<void>((resolveTimer) => setTimeout(resolveTimer, LOCK_CLAIM_RETRY_MS));
      }
    }
    if (!acquired) {
      throw busyRefusal(id, blockerPid);
    }
    if (hooks?.onBeforePromote) {
      await hooks.onBeforePromote(claim.path);
    }
    await promoteInteractLockClaim(id, claim, hooks);
    return await work();
  } finally {
    try {
      if (await claimStillOwned(claim)) {
        await unlink(claim.path).catch((error) => {
          if (errnoCode(error) !== "ENOENT") throw error;
        });
      }
    } finally {
      await claim.handle.close().catch(() => {});
    }
  }
}

async function loadInteract(artifactDir: string, id: string): Promise<InteractSession> {
  assertInteractId(id);
  let saved: InteractSession & { lastState?: unknown };
  try {
    saved = JSON.parse(await readFile(interactSessionFile(artifactDir, id), "utf8")) as InteractSession & { lastState?: unknown };
  } catch {
    throw new Refusal("not_found", `no interact ${id} is kept under ${artifactDir}; pass the --artifacts directory its first turn used`);
  }
  if (saved.id !== id || (saved.platform !== "android" && saved.platform !== "ios")) {
    throw new Refusal("not_found", `${interactSessionFile(artifactDir, id)} does not hold interact ${id}`);
  }
  const { lastState: _ignoredLastState, ...rest } = saved;
  return rest;
}

async function saveInteract(artifactDir: string, session: InteractSession): Promise<void> {
  await ownerDir(join(artifactDir, "interact"), artifactDir);
  await writeOwnerFile(interactSessionFile(artifactDir, session.id), `${JSON.stringify(session, null, 2)}\n`);
}

async function interactTarget(p: Parsed, saved: InteractSession | null, artifactDir: string): Promise<Target> {
  if (!saved) return chooseTarget(p);
  if (!saved.phoneId || (saved.platform === "ios" && !saved.phoneId.startsWith(RUNNER_PHONE_ID))) {
    throw new Refusal("device_unverified", `interact ${saved.id} cannot prove which phone it runs on: its iPhone runner reported no ` +
      "instance id, or an earlier lusor-local kept it. Nothing was sent. Start a new interact, and end this one with --stop");
  }
  const named = last(p, "wda-url") !== undefined || last(p, "device") !== undefined;
  const route = saved.platform === "ios" ? { "wda-url": [saved.wdaUrl ?? saved.serial] } : { device: [saved.serial] };
  const target = await chooseTarget(named ? p : { ...p, values: route });
  const phoneId = phoneIdOf(target);
  const kept = "Nothing was sent and the interact is kept";
  if (phoneId === saved.phoneId) {
    if (target.platform === "android") return target;
    const bound: Target = { ...target, boundRunner: saved.phoneId.slice(RUNNER_PHONE_ID.length) };
    if (await (await driverFor(bound, artifactDir)).deviceDetails()) return bound;
    throw new Refusal("device_unverified", `the iPhone runner at ${target.wdaUrl} did not answer a request bound to its id: it predates ` +
      `that check, or another runner took its place. ${kept}: update the runner and start a new interact`);
  }
  if (saved.platform === "android") {
    throw new Refusal("device_mismatch", `interact ${saved.id} runs on the Android phone ${saved.serial}, not ${target.platform === "ios" ? target.wdaUrl : target.serial}. ` +
      `${kept}: leave out --device and --wda-url to continue it on ${saved.serial}`);
  }
  const reached = target.platform === "ios" ? `the iPhone runner at ${target.wdaUrl}` : `the Android phone ${target.serial}`;
  throw new Refusal("device_mismatch", `${reached} is not the iPhone runner interact ${saved.id} started on` +
    `${phoneId === null ? ": it reports no instance id" : ""}. ${kept}: continue it on that runner, or start a new interact ` +
    "if the runner has restarted");
}

function savedPicture(value: unknown, artifactDir: string): unknown {
  const result = record(value);
  if (typeof result?.screenshotKey !== "string") return value;
  const { screenshotKey, ...rest } = result;
  return { ...rest, screenshot: resolve(artifactDir, screenshotKey) };
}

export function interactShape(id: string, turn: InteractTurn, outcome: LocalRunOutcome, artifactDir: string) {
  const result: RunResult & { turn_document?: unknown; turn_document_error?: unknown } =
    outcome.status === "resolved" ? record(outcome.payload) ?? {} : {};
  const completed = outcome.status === "resolved" && result.status === "completed";
  const answer = turn.kind === "prompt" ? agentData(result) : record(result.answer)?.output ?? null;
  const value = turn.kind !== "direct" ? answer : Array.isArray(answer) ? answer.map((r) => savedPicture(r, artifactDir)) : savedPicture(answer, artifactDir);
  const error = completed ? (typeof result.turn_document_error === "string" ? result.turn_document_error : null)
    : outcome.status === "rejected" ? failureText(INTERACT_FALLBACK_CODE[turn.kind], outcome.reason, null)
    : failureText(INTERACT_FALLBACK_CODE[turn.kind], result.message, result.failure_class);
  const staleDirect = !completed && turn.kind === "direct" && typeof error === "string" && error.startsWith("stale_ref:") && isStaleRefDirectOutput(answer);
  const output = (!completed && !staleDirect) || value === null ? null : typeof value === "string" ? value : JSON.stringify(value);
  const doc = completed ? record(result.turn_document) : null;
  const saved = (key: unknown) => (typeof key === "string" ? resolve(artifactDir, key) : undefined);
  const recorded = outcome.recording || outcome.stepsPath ? { recording: outcome.recording ?? null, stepsPath: outcome.stepsPath ?? null } : {};
  return {
    completed,
    answer,
    body: {
      success: completed,
      id,
      status: completed ? "completed" : "failed",
      output,
      ...(output !== null ? { outputKind: OUTPUT_KIND[turn.kind] } : {}),
      ...(doc ? {
        data: {
          markdown: doc.markdown,
          json: doc.json,
          screenshot: saved(doc.screenshotKey) ?? doc.screenshot,
          ...(Array.isArray(doc.videos) ? { videos: doc.videos.map((entry) => savedVideo(entry, saved)) } : {}),
          ...(typeof doc.warning === "string" ? { warning: doc.warning } : {}),
          metadata: doc.metadata,
        },
      } : {}),
      error,
      creditsUsed: 0,
      ...recorded,
    },
  };
}

async function stopInteract(artifactDir: string, id: string): Promise<number> {
  const saved = await loadInteract(artifactDir, id);
  const now = new Date();
  if (!saved.stoppedAt) await saveInteract(artifactDir, { ...saved, stoppedAt: now.toISOString() });
  print({
    success: true,
    id,
    status: saved.stoppedAt ? "noop" : "stopped",
    sessionDurationMs: saved.stoppedAt ? 0 : Math.max(0, now.getTime() - Date.parse(saved.createdAt)),
    creditsBilled: 0,
  });
  return 0;
}

async function interact(p: Parsed): Promise<number> {
  const id = last(p, "id");
  const turnSpec = interactTurnSpecOf(p);
  const url = interactUrl(p);
  const freshLaunch = p.flags["fresh-launch"] === true;
  if (p.flags.stop) {
    if (id === undefined) throw new Refusal("bad_request", "--stop needs --id, the id of the interact to end");
    const other = (["direct", "code", "code-file", "prompt", "url", "formats", "read", "lang", "model", "device", "wda-url", "max-seconds", "video-prompt", "max-videos"] as const)
      .find((flag) => p.values[flag]);
    if (turnSpec || url || freshLaunch || other || p.flags.record) throw new Refusal("bad_request", "--stop takes only --id and --artifacts");
    const artifactDir = await artifactsOf(p);
    return withInteractLock(artifactDir, id, () => stopInteract(artifactDir, id));
  }
  if (!turnSpec) {
    throw new Refusal("bad_request", id !== undefined
      ? "pass --direct, --code, --code-file or --prompt for the next turn, or --stop to end the interact"
      : url ? "pass --direct, --code, --code-file or --prompt with the address; lusor-local scrape reads a screen without acting on it"
      : "pass --direct, --code, --code-file or --prompt");
  }
  if (id !== undefined && (url !== undefined || freshLaunch)) {
    throw new Refusal("bad_request", "a turn by --id works on the screen the interact left open: it takes no address and no --fresh-launch");
  }
  if (id !== undefined && p.flags.record) throw new Refusal("unsupported_option", "--record records an interact's first turn; a turn by --id is not recorded");
  if (freshLaunch && url === undefined) throw new Refusal("bad_request", "--fresh-launch opens an address from scratch: pass the address too");
  if (id === undefined && url === undefined && turnSpec.kind !== "direct") {
    throw new Refusal("bad_request", `a --${turnSpec.kind} turn needs an address to start from, or --id to continue an interact`);
  }
  if (id !== undefined) assertInteractId(id);
  const formats = everyGiven(p, "formats", interactFormats);
  if (p.values["max-videos"]) {
    throw new Refusal("unsupported_option", `--max-videos: a turn watches the one video on the screen it ends on; ${moreVideos(url ?? "<address>")}`);
  }
  const video = formats[0] === "video" ? videoOptions(p, undefined, "video-prompt") : undefined;
  if (!video) {
    const videoOnly = (["max-seconds", "video-prompt"] as const).find((flag) => p.values[flag]);
    if (videoOnly) throw new Refusal("unsupported_option", `--${videoOnly} is a video option: pass --formats video`);
  }
  const parsedDirect = turnSpec.kind === "direct" ? parseDirectTurn(turnSpec.raw) : null;
  const directHasScreenshot = parsedDirect !== null && parsedDirect.actions.some((a) => a.type === "screenshot");
  const read = everyGiven(p, "read", (raw) => interactRead(raw, directHasScreenshot, formats));
  const lang = everyGiven(p, "lang", skillLanguage);
  const turn = parsedDirect ?? await resolveInteractTurn(turnSpec);
  if (turn.kind === "code") {
    const { interactCodeProblem } = await import("./interact-code.js");
    const problem = interactCodeProblem({ interact_code: turn.code });
    if (problem) throw new Refusal("bad_request", problem.replace(/^interact_code/, `--${turn.source}`));
  }
  const artifactDir = await artifactsOf(p);
  const runTurn = async (): Promise<number> => {
    const saved = id === undefined ? null : await loadInteract(artifactDir, id);
    if (saved?.stoppedAt) throw new Refusal("bad_request", `interact ${saved.id} was stopped; start a new one without --id`);
    const target = await interactTarget(p, saved, artifactDir);
    const sessionId = saved?.id ?? `local-${randomUUID()}`;
    const session: InteractSession = saved ?? {
      id: sessionId,
      createdAt: new Date().toISOString(),
      platform: target.platform,
      serial: target.serial,
      ...(target.platform === "ios" ? { wdaUrl: target.wdaUrl } : {}),
      phoneId: phoneIdOf(target),
      sessionJsonlPath: join(artifactDir, "sessions", sessionId, "session.jsonl"),
    };
    await ownerDir(dirname(session.sessionJsonlPath), artifactDir);
    const request: Partial<RunConfig> = {
      ...(turn.kind === "direct" ? { interact_direct: turn.single ? turn.actions[0]! : turn.actions } : turn.kind === "code" ? { interact_code: turn.code } : {}),
      ...(url !== undefined ? { interact_url: url } : {}),
      ...(video ? { interact_formats: video.formats } : formats.length ? { interact_formats: formats } : {}),
      ...(freshLaunch ? { interact_fresh_launch: true } : {}),
      read,
      ...(lang ? { skill_language: lang } : {}),
      session_jsonl_path: session.sessionJsonlPath,
      ...(saved ? { is_continuation: true } : {}),
      ...modelOf(p),
    };
    const outcome = await runOn(target, artifactDir, {
      task: turn.kind === "prompt" ? turn.prompt : `interact ${url ?? sessionId}`, request, record: p.flags.record === true, sessionId,
      ...(video?.maxSecondsPerVideo !== undefined ? { maxSecondsPerVideo: video.maxSecondsPerVideo } : {}),
    });
    const { body, completed } = interactShape(sessionId, turn, outcome, artifactDir);
    await saveInteract(artifactDir, session);
    print(body);
    return completed ? 0 : 1;
  };
  return id === undefined ? runTurn() : withInteractLock(artifactDir, id, runTurn);
}

export async function main(argv: string[]): Promise<number> {
  try {
    const parsed = parse(argv);
    if (parsed === "help") {
      process.stdout.write(`${USAGE}\n`);
      return 0;
    }
    if (parsed.command === "devices") {
      print(await listDevices(parsed));
      return 0;
    }
    if (parsed.command === "interact") return await interact(parsed);
    const local = parsed.command === "run" ? agentRequest(parsed) : parsed.command === "scrape" ? scrapeRequest(parsed) : crawlRequest(parsed);
    return await run(parsed, local);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    print({ success: false, error: error.message });
    return 2;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
