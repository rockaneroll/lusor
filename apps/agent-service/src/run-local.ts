import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { CRAWL_LIMIT_DEFAULT } from "@lusor/local/crawl";
import type { DeviceDriver } from "@lusor/local/device-driver";
import { unregisterSessionEgress } from "@lusor/local/egress";
import {
  LocalStepRecorder,
  startLocalRecording,
  type LocalRecordingHandle,
  type LocalRecordingOptions,
  type LocalRecordingResult,
} from "@lusor/local/local-recorder";
import type { RunConfig } from "./types.js";
import { createMobileUseSession } from "./session.js";
import { runTurn } from "./run-turn.js";
import { completionTransport, createInMemoryCompletionTransport, registerCompletionTransport, type CompletionOutcome } from "./completion.js";
import { artifactStore, directoryArtifactStore, registerArtifactStore, type ArtifactStore } from "./artifact-store.js";
import { clearAwakeableOutcome, forgetMechanicalRunners, getPendingFailure } from "./extensions/mobile-use-tools.js";
import { runFailureMessage } from "./run-failure.js";
import { registerCrawlPageSink } from "./crawl-pages.js";
import { runLocalVideoScrape, type LocalVideoMode } from "./local-video-scrape.js";
import { asScrapeSpec, isVideoFormat, type ScrapeFormat, type TurnDocument } from "./scrape.js";
import { videoReader } from "./video.js";
import { interactCodeRunner, registerInteractCodeRunner } from "./interact-code.js";
import { startLocalCodeRunner, type LocalCodeRunner } from "./interact-runner/local.js";

const READ_MODES: readonly string[] = ["tree", "hybrid", "screen"];
const NO_SERIAL = "local";
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function existingDirectory(dir: string): string | undefined {
  const resolved = resolve(dir);
  try {
    return statSync(resolved).isDirectory() ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function existingGuidanceDirectory(dir: string): string | undefined {
  const resolved = existingDirectory(dir);
  if (!resolved) return undefined;
  try {
    return statSync(resolve(resolved, "agent-guidelines.md")).isFile() ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves the default mobile-agent guidance directory (`agent-guidelines.md` and `platform/*.md`) for local runs.
 * Prefers `MOBILE_USE_SKILLS_DIR` when it points to an existing directory containing `agent-guidelines.md`,
 * otherwise falls back to the bundled `skills/` directory next to the package source or CLI dist bundle.
 */
export function defaultLocalGuidanceDir(env: Record<string, string | undefined> = process.env): string | undefined {
  const configured = env.MOBILE_USE_SKILLS_DIR?.trim();
  if (configured) {
    const dir = existingGuidanceDirectory(configured);
    if (dir) return dir;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [resolve(here, "../skills"), resolve(here, "skills")]) {
    const dir = existingGuidanceDirectory(candidate);
    if (dir) return dir;
  }
  return undefined;
}

/**
 * Resolves the default approved app-skill catalog directory for local runs.
 * Prefers `MOBILE_USE_APP_SKILLS_DIR` when it points to an existing directory,
 * otherwise falls back to the package-relative approved `skills` catalog.
 */
export function defaultLocalSkillPaths(env: Record<string, string | undefined> = process.env): string[] {
  const configured = env.MOBILE_USE_APP_SKILLS_DIR?.trim();
  if (configured) {
    const dir = existingDirectory(configured);
    if (dir) return [dir];
  }
  const bundled = existingDirectory(resolve(dirname(fileURLToPath(import.meta.url)), "../../../skills"));
  return bundled ? [bundled] : [];
}

function checkedRead(request: Partial<RunConfig> | undefined): string {
  const read = request?.read ?? "tree";
  if (!READ_MODES.includes(read)) throw new Error(`read must be tree, hybrid or screen, not "${read}"`);
  const turnFormats = request?.interact_formats ?? [];
  if (turnFormats.some(isVideoFormat) && turnFormats.length > 1) {
    throw new Error('interact format "video" is read alone: a turn returns the video on the screen it ended on, or that screen\'s markdown and screenshot');
  }
  for (const format of turnFormats) {
    const name = typeof format === "string" ? format : format.type;
    if (name === "markdown" || isVideoFormat(format) || (name === "screenshot" && read !== "tree")) continue;
    if (name === "screenshot") throw new Error('interact format "screenshot" needs the screen\'s picture, which read "tree" never takes; pass read "hybrid" or "screen"');
    throw new Error(`interact format "${name}" is not supported in a local run, which returns markdown, screenshot and video`);
  }
  const scrape = request?.scrape;
  const formats = scrape?.formats ?? [];
  if (!formats.some(isVideoFormat)) return read;
  if (formats.length > 1) throw new Error('scrape format "video" is read alone: one scrape reads a page or watches a feed, not both');
  const crawl = videoCrawlOf(request);
  if (crawl === null && (scrape?.maxVideos ?? 1) > 1) {
    throw new Error('a scrape watches one video: to watch more, crawl the feed with formats ["video"] and crawl.limit');
  }
  if (crawl !== null && scrape?.maxVideos !== undefined) throw new Error("a video crawl counts its videos with crawl.limit, not maxVideos");
  return read;
}

function videoCrawlOf(request: Partial<RunConfig> | undefined): { limit: number } | null {
  const crawl: unknown = (request?.scrape as { crawl?: unknown } | undefined)?.crawl;
  if (crawl === undefined || crawl === null) return null;
  if (typeof crawl !== "object" || Array.isArray(crawl)) throw new Error("the crawl spec is not an object");
  const { limit = CRAWL_LIMIT_DEFAULT, ...other } = crawl as Record<string, unknown>;
  const extra = Object.keys(other)[0];
  if (extra !== undefined) throw new Error(`a video crawl takes crawl.limit only, not crawl.${extra}`);
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1) {
    throw new Error("the crawl's limit must be a whole number of at least 1");
  }
  return { limit };
}

/** A scrape or crawl asking for video runs the local video scraper, unless the host registered its own video reader. */
export function runsLocalVideo(request: Partial<RunConfig> | undefined): boolean {
  return request?.scrape?.formats?.some(isVideoFormat) === true && videoReader() === null;
}

/** An interact turn asking for video watches its ending screen with the local video scraper, unless the host registered its own video reader. */
export function watchesTurnVideo(request: Partial<RunConfig> | undefined): boolean {
  return request?.interact_formats?.some(isVideoFormat) === true && videoReader() === null;
}

export interface LocalRunConfig {
  task: string;
  platform: "android" | "ios";
  serial: string;
  /** Where the run keeps its screenshots and screen trees, under `sessions/<session id>/`. */
  artifactDir: string;
  /** The iPhone runner's base URL; a recorded iOS run takes the phone's own video and audio stream from its host. */
  wdaUrl?: string;
}

/**
 * Fields in `given` win over `--task`, `--platform`, `--serial` and `--artifacts`, which win over `LUSOR_TASK`, `LUSOR_PLATFORM`,
 * `LUSOR_SERIAL` and `LUSOR_ARTIFACT_DIR`. Artifacts default to `./lusor-artifacts`.
 */
export function localRunConfig(
  given: Partial<LocalRunConfig> = {},
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): LocalRunConfig {
  const { values } = parseArgs({
    args: argv,
    options: { task: { type: "string" }, platform: { type: "string" }, serial: { type: "string" }, artifacts: { type: "string" } },
    strict: false,
  });
  const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  const task = text(given.task) ?? text(values.task) ?? text(env.LUSOR_TASK);
  if (!task) throw new Error("a local run needs a task: pass --task or set LUSOR_TASK");
  const platform = given.platform ?? text(values.platform) ?? text(env.LUSOR_PLATFORM) ?? "android";
  if (platform !== "android" && platform !== "ios") throw new Error(`platform must be android or ios, not ${platform}`);
  const wdaUrl = platform === "ios" ? text(given.wdaUrl) : undefined;
  return {
    task, platform, serial: text(given.serial) ?? text(values.serial) ?? text(env.LUSOR_SERIAL) ?? NO_SERIAL,
    artifactDir: resolve(text(given.artifactDir) ?? text(values.artifacts) ?? text(env.LUSOR_ARTIFACT_DIR) ?? "lusor-artifacts"),
    ...(wdaUrl ? { wdaUrl } : {}),
  };
}

function port(value: string | undefined): number | undefined {
  const parsed = value !== undefined && /^\d{1,5}$/.test(value.trim()) ? Number(value.trim()) : NaN;
  return parsed >= 1 && parsed <= 65535 ? parsed : undefined;
}

function wdaStreamPorts(env: Record<string, string | undefined> = process.env): LocalRecordingTuning {
  return {
    wdaVideoPort: port(env.LUSOR_WDA_VIDEO_PORT),
    wdaAudioPort: port(env.LUSOR_WDA_AUDIO_PORT),
    wdaScreenshotVideoPort: port(env.LUSOR_WDA_SCREENSHOT_VIDEO_PORT),
  };
}

export interface LocalRunOptions extends Partial<LocalRunConfig> {
  driver: DeviceDriver;
  /**
   * The run's session id, which names its artifacts under `sessions/<id>/`. A run that reuses an earlier run's id and its
   * `session_jsonl_path` continues that run's transcript. Defaults to a new `local-<uuid>`.
   */
  sessionId?: string;
  /** Replaces the directory store at `artifactDir`. */
  artifacts?: ArtifactStore;
  /** Extra start fields, such as `scrape`, `interact_direct` or `model`. */
  request?: Partial<RunConfig>;
  signal?: AbortSignal;
  /** Returns the result without printing it. */
  silent?: boolean;
  /** Records `recording.mp4` and `steps.json` under `<artifactDir>/sessions/<session id>/`. Nothing is uploaded. */
  record?: boolean;
  recording?: LocalRecordingTuning;
  /** With an interact turn's `video` format, the seconds the video on its ending screen is watched (4 to 60, default 15). */
  maxSecondsPerVideo?: number;
}

export type LocalRecordingTuning = Partial<Omit<LocalRecordingOptions, "platform" | "sessionId" | "artifactDir" | "driver" | "serial" | "signal">>;

/**
 * A local run's completion result and, for a crawl, the rows of the pages it stored, in the order it stored them.
 * A recorded run adds its video result and the path of its `steps.json`.
 */
export type LocalRunOutcome = CompletionOutcome & {
  crawlPages: Record<string, unknown>[];
  recording?: LocalRecordingResult;
  stepsPath?: string;
};

export interface LocalRunRecorder {
  /** Stops following the session and finishes the video. Never rejects; later calls return the same result. */
  stop(): Promise<LocalRecordingResult>;
  /** Stops, then writes `steps.json` with the run's outcome. A failed write is logged and leaves `stepsPath` unset. */
  finish(completion: CompletionOutcome): Promise<Pick<LocalRunOutcome, "recording" | "stepsPath">>;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function completionError(completion: CompletionOutcome): string | undefined {
  if (completion.status === "rejected") return completion.reason;
  const payload = completion.payload as { status?: unknown; message?: unknown } | null | undefined;
  if (payload?.status === "completed") return undefined;
  return typeof payload?.message === "string" && payload.message ? payload.message : "the run did not complete";
}

/** Records the screen and every tool call of `session` until `stop` or `finish`. */
export function startLocalRunRecording(
  options: {
    config: LocalRunConfig;
    sessionId: string;
    driver: Pick<DeviceDriver, "streamFrame">;
    signal?: AbortSignal;
    tuning?: LocalRecordingTuning;
  },
  session: Pick<AgentSession, "subscribe">,
): LocalRunRecorder {
  const { config, sessionId } = options;
  const serial = config.serial === NO_SERIAL ? undefined : config.serial;
  const method = config.platform === "android" && serial ? "adb_screenrecord" : "frame_capture";
  let video: LocalRecordingHandle;
  try {
    video = startLocalRecording({
      ...(config.wdaUrl ? { wdaUrl: config.wdaUrl, ...wdaStreamPorts() } : {}),
      ...options.tuning,
      platform: config.platform,
      sessionId,
      artifactDir: config.artifactDir,
      driver: options.driver,
      serial,
      signal: options.signal,
    });
  } catch (err) {
    const failed: LocalRecordingResult = { status: "failed", method, durationMs: 0, reason: errorText(err) };
    video = { stop: async () => failed };
  }
  const steps = new LocalStepRecorder({ artifactDir: config.artifactDir, sessionId, platform: config.platform, task: config.task });
  const unsubscribe = session.subscribe((event) => steps.onSessionEvent(event));
  const startedAt = Date.now();
  let stopped: Promise<LocalRecordingResult> | undefined;
  const stop = () => (stopped ??= (async () => {
    unsubscribe();
    return video.stop().catch((err: unknown): LocalRecordingResult => ({
      status: "failed",
      method,
      durationMs: Date.now() - startedAt,
      reason: errorText(err),
    }));
  })());
  return {
    stop,
    async finish(completion) {
      const recording = await stop();
      const error = completionError(completion);
      try {
        const { path } = await steps.write({ status: error === undefined ? "completed" : "failed", ...(error !== undefined ? { error } : {}), recording });
        return { recording, stepsPath: path };
      } catch (err) {
        console.warn(`[run-local] could not write steps.json for ${sessionId}: ${errorText(err)}`);
        return { recording };
      }
    },
  };
}

let running = false;

/**
 * Runs one task in this process on `driver`, prints its completion result as JSON unless `silent`, and returns it.
 * One local run at a time per process: a call while another is running is refused.
 */
export async function runLocal(opts: LocalRunOptions): Promise<LocalRunOutcome> {
  const read = checkedRead(opts.request);
  const config = localRunConfig({ task: opts.task, platform: opts.platform, serial: opts.serial, artifactDir: opts.artifactDir, wdaUrl: opts.wdaUrl });
  if (opts.sessionId !== undefined && !SESSION_ID.test(opts.sessionId)) {
    throw new Error("sessionId must be 1 to 128 letters, digits, dashes or underscores, starting with a letter or digit");
  }
  if (running) throw new Error("another local run is still running in this process; start the next one after it finishes");
  running = true;
  const hostTransport = completionTransport();
  const hostStore = artifactStore();
  let codeRunner: LocalCodeRunner | null = null;
  try {
    if (opts.request?.interact_code !== undefined && !interactCodeRunner()) {
      codeRunner = await startLocalCodeRunner();
      registerInteractCodeRunner(codeRunner.open);
    }
    return runsLocalVideo(opts.request) ? await runVideoAlone(opts, config) : await runAlone(opts, read, config);
  } finally {
    registerCompletionTransport(hostTransport);
    registerArtifactStore(hostStore);
    if (codeRunner) {
      registerInteractCodeRunner(null);
      await codeRunner.close();
    }
    running = false;
  }
}

function clipTuning(opts: LocalRunOptions, config: LocalRunConfig) {
  const { ffmpegPath, adbPath, wdaFetch, audio, wdaVideoPort, wdaAudioPort, wdaScreenshotVideoPort } = {
    ...(config.wdaUrl ? wdaStreamPorts() : {}),
    ...opts.recording,
  };
  return { ffmpegPath, adbPath, wdaFetch, audio, wdaVideoPort, wdaAudioPort, wdaScreenshotVideoPort };
}

async function runVideoAlone(opts: LocalRunOptions, config: LocalRunConfig): Promise<LocalRunOutcome> {
  const crawl = videoCrawlOf(opts.request);
  const mode: LocalVideoMode = crawl ? { kind: "crawl", limit: crawl.limit } : { kind: "scrape" };
  const sessionId = `local-${randomUUID()}`;
  const spec = asScrapeSpec(opts.request?.scrape);
  const result = await runLocalVideoScrape({
    spec,
    mode,
    driver: opts.driver,
    platform: config.platform,
    sessionId,
    artifactDir: config.artifactDir,
    serial: config.serial === NO_SERIAL ? undefined : config.serial,
    wdaUrl: config.wdaUrl,
    clip: clipTuning(opts, config),
    record: opts.record,
    signal: opts.signal,
  });
  const attempt = sessionId;
  const crawlPages = result.status === "completed" && crawl
    ? result.pages.map((document, index) => ({ attempt, index, url: spec.url, depth: 0, document }))
    : [];
  const answer = result.status !== "completed" ? null : !crawl ? result.document : {
    crawl: { attempt, pages: crawlPages.map((page) => page.index), errors: [], robotsBlocked: [], stopped: null,
      videoSecondsWatched: result.document.metadata.videoSecondsWatched },
    metadata: result.document.metadata,
    ...(result.document.warning ? { warning: result.document.warning } : {}),
  };
  const payload = result.status === "completed"
    ? { status: "completed", output_mode: "official", answer }
    : { status: "failed", message: result.error };
  const outcome: LocalRunOutcome = { status: "resolved", payload, crawlPages, ...(result.stepsPath ? { stepsPath: result.stepsPath } : {}) };
  if (!opts.silent) console.log(JSON.stringify(outcome));
  return outcome;
}

async function turnVideo(
  opts: LocalRunOptions,
  config: LocalRunConfig,
  sessionId: string,
  format: ScrapeFormat,
): Promise<{ turn_document: TurnDocument } | { turn_document_error: string }> {
  const result = await runLocalVideoScrape({
    spec: {
      url: opts.request?.interact_url ?? "",
      formats: [format],
      ...(opts.maxSecondsPerVideo !== undefined ? { maxSecondsPerVideo: opts.maxSecondsPerVideo } : {}),
    },
    mode: { kind: "turn" },
    driver: opts.driver,
    platform: config.platform,
    sessionId,
    artifactDir: config.artifactDir,
    serial: config.serial === NO_SERIAL ? undefined : config.serial,
    wdaUrl: config.wdaUrl,
    clip: clipTuning(opts, config),
    signal: opts.signal,
  });
  if (result.status !== "completed") return { turn_document_error: result.error };
  const { url: _url, sourceURL: _sourceURL, ...metadata } = result.document.metadata;
  return { turn_document: { ...result.document, metadata } };
}

async function runAlone(opts: LocalRunOptions, read: string, config: LocalRunConfig): Promise<LocalRunOutcome> {
  const signal = opts.signal ?? new AbortController().signal;
  const transport = createInMemoryCompletionTransport();
  registerCompletionTransport(transport);
  registerArtifactStore(opts.artifacts ?? directoryArtifactStore(config.artifactDir));
  const id = opts.sessionId ?? `local-${randomUUID()}`;
  const videoFormat = watchesTurnVideo(opts.request) ? opts.request!.interact_formats!.find(isVideoFormat) : undefined;
  const { interact_formats: _video, ...turnRequest } = opts.request ?? {};
  const defaultSkillsDir = opts.request?.skills_dir === undefined ? defaultLocalGuidanceDir() : undefined;
  const req: RunConfig = {
    ...(videoFormat ? turnRequest : opts.request),
    ...(defaultSkillsDir !== undefined ? { skills_dir: defaultSkillsDir } : {}),
    ...(opts.request?.skill_paths === undefined ? { skill_paths: defaultLocalSkillPaths() } : {}),
    read,
    session_id: id,
    task: config.task,
    platform: config.platform,
    device_id: config.serial,
    device_api_url: "",
    control_url: "",
    completion_id: id,
  };
  const crawlPages: Record<string, unknown>[] = [];
  const dropSink = registerCrawlPageSink(id, (data) => { crawlPages.push(data); });
  let recorder: LocalRunRecorder | undefined;
  try {
    const { session, closeConnectors, endAnalytics, readTool } = await createMobileUseSession(req, {
      deviceDriver: opts.driver,
      signal,
    });
    let failed = false;
    try {
      if (opts.record) {
        recorder = startLocalRunRecording({ config, sessionId: id, driver: opts.driver, signal, tuning: opts.recording }, session);
      }
      await runTurn(req, session, { signal, readTool });
      const pending = getPendingFailure(id);
      await transport.resolve("", id, pending?.result ?? {
        status: "failed",
        message: pending?.message ?? "the run ended without a result",
        failure_class: pending?.failureClass,
      });
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      await recorder?.stop();
      clearAwakeableOutcome(id);
      endAnalytics?.(failed);
      await closeConnectors();
      forgetMechanicalRunners(id);
      session.dispose();
    }
  } catch (err) {
    await transport.reject("", id, runFailureMessage(err));
  } finally {
    dropSink();
    unregisterSessionEgress(id);
  }
  let completion = await transport.wait(id);
  if (videoFormat && completion.status === "resolved" && !signal.aborted) {
    const payload = completion.payload as Record<string, unknown> | null;
    if (payload?.status === "completed") completion = { ...completion, payload: { ...payload, ...(await turnVideo(opts, config, id, videoFormat)) } };
  }
  const outcome: LocalRunOutcome = { ...completion, crawlPages, ...(await recorder?.finish(completion)) };
  if (!opts.silent) console.log(JSON.stringify(outcome));
  return outcome;
}
