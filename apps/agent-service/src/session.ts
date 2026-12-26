import {
  createAgentSession,
  createCodemodeExtension,
  SessionManager,
  SettingsManager,
  DefaultResourceLoader,
  getAgentDir,
  loadSkills,
  parseFrontmatter,
  type AgentSession,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage, Model, ModelThinkingLevel, Usage } from "@earendil-works/pi-ai";
import type { RunConfig } from "./types.js";
import {
  FALLBACK_OVER_CAP_ERROR,
  hasRegisteredModelProvider,
  modelProvider,
  modelRequestUsage,
  type CustomerKey,
  type ModelProvider,
  type RequestAudit,
} from "./model-provider.js";
import {
  createMobileUseExtension,
  customerKeyUsage,
  DEVICE_SCRIPT_ONLY_TOOLS,
  DEVICE_SNAPSHOT_TOOL,
  devicelessTurnToolNames,
  estimateUsageCost,
  parseBalanceCap,
  poolCapMinutes,
  poolCapsFromEnv,
  recordingFinalized,
  type MobileToolRosterOptions,
} from "./extensions/mobile-use-tools.js";
import { parseReadMode, type ReadMode } from "@lusor/local/read-gate";
import type { DeviceDriver } from "@lusor/local/device-driver";
import { DEVICE_TOOL_NAMES } from "./extensions/device-tools.js";
import { db, dbConfigured } from "./db.js";
import { VIDEO_UNSUPPORTED, videoReader } from "./video.js";
import { isVideoFormat } from "./scrape.js";
import { deviceDriverFactoryRegistered, NO_DEVICE_DRIVER } from "./device-driver-factory.js";
import { createCatalogInstallProvider } from "./catalog-install.js";
import { defaultTurnJudge } from "@lusor/local/system-probe";
import { createSessionReadTool } from "./read-fence.js";
import { resolveSkillLanguage, type SkillLanguage } from "./skill-paths.js";
import { loadSessionConnectors } from "./session-connectors.js";
import { unregisterSessionEgress } from "@lusor/local/egress";
import { createRunAnalytics, messageGeneration } from "./analytics.js";
import { compactOversizedTranscript } from "./oversized-transcript.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseToml } from "smol-toml";
import { appliedSkillRefs, skillBlocks } from "@lusor/local/skill-context";
import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { RunRefusedError } from "./run-failure.js";
import { NO_DEVICE_CAPABILITIES, sessionControl } from "./session-control.js";
import { getWorkspaceToolsPlugin } from "./workspace-tools.js";

export { resolveSkillLanguage, type SkillLanguage };

type SkillSource = { real: string; directory: boolean };

function lstatIfExists(filePath: string, sessionId: string): fs.Stats | null | "error" {
  try {
    return fs.lstatSync(filePath);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    console.warn(`[agent-service] skill '${filePath}' could not be inspected; skipping (session ${sessionId})`, error);
    return "error";
  }
}

function isRegularFile(realPath: string, sessionId: string): boolean {
  try {
    return fs.statSync(realPath).isFile();
  } catch (error) {
    console.warn(`[agent-service] skill '${realPath}' is unreadable; skipping (session ${sessionId})`, error);
    return false;
  }
}

function skillSource(p: string, sessionId: string): SkillSource | null {
  try {
    const real = fs.realpathSync(p);
    return { real, directory: fs.statSync(real).isDirectory() };
  } catch (error) {
    console.warn(`[agent-service] skill_path '${p}' is unreadable; skipping (session ${sessionId})`, error);
    return null;
  }
}

function skillRealInsideSource(source: string, skillFile: string, sessionId: string): string | null {
  let real: string;
  try {
    real = fs.realpathSync(skillFile);
  } catch (error) {
    console.warn(`[agent-service] skill '${skillFile}' is unreadable; skipping (session ${sessionId})`, error);
    return null;
  }
  if (real === source) return real;
  const prefix = source.endsWith(path.sep) ? source : source + path.sep;
  if (real.startsWith(prefix)) return real;
  console.warn(
    `[agent-service] skill '${skillFile}' resolves outside configured skill_path '${source}'; skipping (session ${sessionId})`,
  );
  return null;
}

function skillRunsOn(skillFile: string, platform: "ios" | "android"): boolean {
  try {
    const declared = parseFrontmatter(fs.readFileSync(skillFile, "utf-8")).frontmatter.platform;
    if (declared === undefined) return true;
    const platforms = Array.isArray(declared) ? declared : [declared];
    return platforms.some((p) => typeof p === "string" && p.trim().toLowerCase() === platform);
  } catch (error) {
    console.warn(`[agent-service] skill '${skillFile}' front matter unreadable; skipping:`, error);
    return false;
  }
}

export type AppSkill = { filePath: string; readRoot: string; lang: SkillLanguage };

export function appSkillRoots(
  skillPaths: readonly string[] | undefined,
  platform: "ios" | "android",
  deviceless: boolean,
  sessionId: string,
  skillLanguage: SkillLanguage = "en",
): AppSkill[] {
  if (deviceless) return [];
  return (skillPaths ?? []).filter((p) => {
    if (typeof p !== "string" || p.trim() === "") return false;
    if (!path.isAbsolute(p)) {
      console.warn(`[agent-service] skill_path '${p}' is not absolute; skipping (session ${sessionId})`);
      return false;
    }
    return true;
  }).flatMap((p) => {
    const source = skillSource(p, sessionId);
    if (!source) return [];
    const discovered = loadSkills({ cwd: process.cwd(), agentDir: getAgentDir(), skillPaths: [p], includeDefaults: false })
      .skills;
    if (!source.directory) {
      if (discovered.length === 0) return [];
      if (skillLanguage === "ko" && path.basename(source.real) === "SKILL.md") {
        const parentDir = path.dirname(source.real);
        const koPath = path.join(parentDir, "SKILL.ko.md");
        const koStat = lstatIfExists(koPath, sessionId);
        if (koStat === "error") return [];
        if (koStat !== null) {
          if (koStat.isSymbolicLink() || !koStat.isFile()) {
            console.warn(
              `[agent-service] sibling skill '${koPath}' is not a regular file inside '${parentDir}'; skipping (session ${sessionId})`,
            );
            return [];
          }
          const koReal = skillRealInsideSource(parentDir, koPath, sessionId);
          if (koReal === null) return [];
          return skillRunsOn(koReal, platform) ? [{ filePath: koReal, readRoot: koReal, lang: "ko" }] : [];
        }
      }
      if (!skillRunsOn(source.real, platform)) return [];
      const lang: SkillLanguage = path.basename(source.real).toLowerCase().endsWith(".ko.md") ? "ko" : "en";
      return [{ filePath: source.real, readRoot: source.real, lang }];
    }
    return discovered.flatMap((skill) => {
      const isDirectorySkill = path.basename(skill.filePath) === "SKILL.md";
      const root = isDirectorySkill ? skill.baseDir : skill.filePath;
      const fileReal = skillRealInsideSource(source.real, skill.filePath, sessionId);
      const rootReal = skillRealInsideSource(source.real, root, sessionId);
      if (fileReal === null || rootReal === null) return [];
      if (skillLanguage === "ko" && isDirectorySkill) {
        const koPath = path.join(skill.baseDir, "SKILL.ko.md");
        const koStat = lstatIfExists(koPath, sessionId);
        if (koStat === "error") return [];
        if (koStat !== null) {
          const koReal = skillRealInsideSource(source.real, koPath, sessionId);
          if (koReal === null || skillRealInsideSource(rootReal, koPath, sessionId) === null) return [];
          if (!isRegularFile(koReal, sessionId)) return [];
          return skillRunsOn(koReal, platform) ? [{ filePath: koReal, readRoot: rootReal, lang: "ko" }] : [];
        }
      }
      if (!skillRunsOn(fileReal, platform)) return [];
      const lang: SkillLanguage = path.basename(fileReal).toLowerCase().endsWith(".ko.md") ? "ko" : "en";
      return [{ filePath: fileReal, readRoot: rootReal, lang }];
    });
  });
}

function sessionReadMode(
  env: Record<string, string | undefined>,
  requested?: string,
  run?: Pick<RunConfig, "scrape" | "interact_url" | "interact_formats" | "interact_code" | "interact_direct">,
): ReadMode {
  const chosen = parseReadMode(requested);
  if (chosen) return chosen;
  const ownDefault = run !== undefined && !run.scrape && !run.interact_formats && run.interact_url === undefined &&
    run.interact_code === undefined && run.interact_direct === undefined;
  const own = ownDefault ? parseReadMode(env.MOBILE_USE_READ_MODE_OWN_ANDROID) : null;
  if (own) return own;
  const raw = env.MOBILE_USE_READ_MODE;
  const mode = parseReadMode(raw);
  if (mode === null && raw?.trim()) console.warn(`[session] MOBILE_USE_READ_MODE names no read mode; reading hybrid`);
  return mode ?? "hybrid";
}

const TENANT_LOOKUP_TIMEOUT_MS = 3_000;

async function workspaceCompanyContext(workspaceId: string | undefined): Promise<string> {
  if (!workspaceId || !dbConfigured()) return "";
  try {
    return (await db().companyContext(workspaceId, TENANT_LOOKUP_TIMEOUT_MS)).trim();
  } catch (error) {
    console.warn(`[session] company context lookup failed: ${error instanceof Error ? error.name : "error"}`);
    return "";
  }
}

function deviceCodemodeMode(env: Record<string, string | undefined>): "on" | "only" {
  return env.LUSOR_DEVICE_CODEMODE?.trim().toLowerCase() === "only" ? "only" : "on";
}

/** pi renders its `codemode` prompt section only into a prompt it builds, so the mobile-use prompt, which replaces it, carries the section itself. */
function deviceCodemodeExtension(mode: "on" | "only"): ExtensionFactory {
  const codemode = createCodemodeExtension({ models: false, mode });
  return async (pi) => {
    await codemode(pi);
    pi.on("before_agent_start", (event) => {
      const section = event.systemPromptOptions.sections.codemode;
      if (event.systemPromptOptions.forceSystemPrompt === undefined || !section) return undefined;
      return { systemPrompt: `${event.systemPrompt}\n\n<codemode>\n${section}\n</codemode>` };
    });
  };
}

/** pi renders its `model` prompt section only into a prompt it builds, so a forced mobile-use prompt carries it in pi's own words. */
function forcedPromptModelExtension(): ExtensionFactory {
  return (pi) => {
    pi.on("before_agent_start", (event, ctx) => {
      if (event.systemPromptOptions.forceSystemPrompt === undefined) return undefined;
      const model = ctx.model ?? event.systemPromptOptions.model;
      if (!model) return undefined;
      const details = model.name === model.id ? `provider: ${model.provider}` : `id: ${model.id}, provider: ${model.provider}`;
      const block = `<model>\nYou are powered by the model ${model.name} (${details}).\n</model>`;
      if (event.systemPrompt.includes(block)) return undefined;
      return { systemPrompt: `${event.systemPrompt}\n\n${block}` };
    });
  };
}

/** SDK allowlist, before script-only verbs leave the model's active set. */
function mobileUseToolNames(config: MobileToolRosterOptions): string[] {
  if (config.deviceless) return devicelessTurnToolNames(config.connector_names, config.orchestrator);
  return [
    "read", DEVICE_SNAPSHOT_TOOL,
    "crawl", "scrape",
    ...(config.platform === "ios" ? ["set_value"] : []),
    "kill", "screenshot", "check_image", "watch_video", "phone_restart", "install_app",
    "type_secret", ...(getWorkspaceToolsPlugin()?.deviceTurnTools ?? []),
    "calculate",
    ...(config.platform === "ios" ? [] : ["pull_file"]),
    "list_apps",
    "phone_clipboard",
    ...(config.platform === "ios" ? [] : ["notifications"]),
    ...(config.save_secret_enabled ? ["save_secret"] : []),
    "codemode", ...DEVICE_TOOL_NAMES,
    "request_human", "request_secret", "done",
    ...(config.connector_names ?? []),
  ];
}

export interface SessionRunResult {
  session: AgentSession;
  closeConnectors: () => Promise<void>;
  endAnalytics?: (failed?: boolean) => void;
  readTool?: string;
}

const DEFAULT_MODEL = "deepseek/deepseek-flash";

function concreteModelRequest<T extends Pick<RunConfig, "model" | "model_requested" | "effort">>(req: T): T {
  const models = modelProvider();
  const { aliases } = models;
  const id = req.model?.trim() ?? "";
  const direct = Object.hasOwn(aliases.retiredSpec, id) ? aliases.retiredSpec[id] : undefined;
  if (direct !== undefined) return { ...req, model: direct };
  const legacy = Object.hasOwn(aliases.presetEffort, id) ? aliases.presetEffort[id] : undefined;
  if (legacy === undefined) return req;
  const sent = req.effort?.trim() ?? "";
  const effort = sent && models.efforts(DEFAULT_MODEL)?.includes(sent) ? sent : legacy;
  return { ...req, model: DEFAULT_MODEL, model_requested: true, effort };
}

function requestedModelLabel(req: Pick<RunConfig, "model" | "model_requested">): string {
  return req.model_requested === true && req.model?.includes("/") ? req.model.trim() : "";
}

async function agentDefaults(): Promise<{ model?: string; thinking?: unknown }> {
  const file = process.env.MOBILE_USE_CONFIG_PATH ?? path.join(__dirname, "..", "config.toml");
  try {
    const { agent } = parseToml(await fs.promises.readFile(file, "utf-8"));
    if (!agent || typeof agent !== "object") return {};
    return {
      model: "model" in agent && typeof agent.model === "string" ? agent.model : undefined,
      thinking: "thinking" in agent ? agent.thinking : undefined,
    };
  } catch {
    return {};
  }
}

function thinkingLevel(value: unknown): ModelThinkingLevel {
  switch (value) {
    case "off":
    case "minimal":
    case "low":
    case "medium":
    case "high":
    case "xhigh":
    case "max":
      return value;
    default:
      return "off";
  }
}

function requestedEffort(req: Pick<RunConfig, "model" | "model_requested" | "effort">): string {
  const effort = req.effort?.trim() ?? "";
  const model = requestedModelLabel(req);
  return effort && model && modelProvider().efforts(model)?.includes(effort) ? effort : "";
}

function verifyWorkEnv(req: Pick<RunConfig, "verify_work">): "0" | "1" {
  return req.verify_work === true ? "1" : "0";
}

function balanceCapEnv(req: Pick<RunConfig, "balance_cap_usd">): string {
  const cap = req.balance_cap_usd;
  return typeof cap === "number" && Number.isFinite(cap) && cap >= 0 ? String(cap) : "";
}

function frontierBalanceCapEnv(req: Pick<RunConfig, "frontier_balance_cap_usd">): string {
  const cap = req.frontier_balance_cap_usd;
  return typeof cap === "number" && Number.isFinite(cap) && cap >= 0 ? String(cap) : "";
}

function byokFeeBalanceCapEnv(req: Pick<RunConfig, "byok_fee_balance_cap_usd">): string {
  const cap = req.byok_fee_balance_cap_usd;
  return typeof cap === "number" && Number.isFinite(cap) && cap >= 0 ? String(cap) : "";
}

function capFigureEnv(figure: number | undefined): string {
  return typeof figure === "number" && Number.isFinite(figure) && figure >= 0 ? String(figure) : "";
}

function creditLimitEnv(req: Pick<RunConfig, "credit_limit">): "1" | "" {
  return req.credit_limit === true ? "1" : "";
}

type StartupSpend = { standardUsd: number; frontierUsd: number; customerKeyUsd: number };

function openingCapReachedBy(
  env: Record<string, string | undefined>,
  sessionStartedAt: number,
  spent: () => StartupSpend,
): RequestAudit["capReachedBy"] {
  const cap = parseBalanceCap(env.MOBILE_USE_BALANCE_CAP_USD);
  if (cap === null) return undefined;
  const frontier = env.MOBILE_USE_TOKEN_RATE === "frontier";
  const frontierCap = parseBalanceCap(env.MOBILE_USE_FRONTIER_BALANCE_CAP_USD) ?? cap;
  const byokFeeCap = parseBalanceCap(env.MOBILE_USE_BYOK_FEE_BALANCE_CAP_USD);
  const credits = parseBalanceCap(env.MOBILE_USE_BALANCE_CAP_CREDITS);
  const pools = poolCapsFromEnv((key) => env[key]);
  return (usd) => {
    const current = spent();
    return modelProvider().balanceCapReached({
      standardUsd: current.standardUsd + (frontier ? 0 : usd),
      frontierUsd: current.frontierUsd + (frontier ? usd : 0),
      standardCapUsd: cap,
      frontierCapUsd: frontierCap,
      customerKeyUsd: current.customerKeyUsd,
      byokFeeCapUsd: byokFeeCap,
      minutes: poolCapMinutes(sessionStartedAt, pools),
      capCredits: credits,
    });
  };
}

export function isFreshSinceCompaction(
  branch: ReadonlyArray<SessionEntry> | undefined,
  message: AssistantMessage,
): boolean {
  if (!branch) return false;
  let compactionIdx = -1;
  for (let i = branch.length - 1; i >= 0; i--) {
    if (branch[i]?.type === "compaction") {
      compactionIdx = i;
      break;
    }
  }
  if (compactionIdx === -1) return true;
  const before = branch.slice(0, compactionIdx);
  const after = branch.slice(compactionIdx + 1);
  const sameReference = (entry: SessionEntry): boolean =>
    entry.type === "message" &&
    entry.message.role === "assistant" &&
    (entry.message === message || entry.message.usage === message.usage);
  const afterRef = after.some(sameReference);
  const beforeRef = before.some(sameReference);
  if (afterRef && !beforeRef) return true;
  if (beforeRef) return false;
  const sameFingerprint = (entry: SessionEntry): boolean => {
    if (entry.type !== "message" || entry.message.role !== "assistant") return false;
    const candidate = entry.message;
    return (
      candidate.timestamp === message.timestamp &&
      candidate.api === message.api &&
      candidate.provider === message.provider &&
      candidate.model === message.model &&
      candidate.stopReason === message.stopReason &&
      candidate.usage?.input === message.usage?.input &&
      candidate.usage?.output === message.usage?.output &&
      candidate.usage?.cacheRead === message.usage?.cacheRead &&
      candidate.usage?.cacheWrite === message.usage?.cacheWrite &&
      candidate.usage?.totalTokens === message.usage?.totalTokens &&
      candidate.usage?.cost?.total === message.usage?.cost?.total
    );
  };
  const afterMatches = after.filter(sameFingerprint);
  const beforeMatches = before.filter(sameFingerprint);
  if (afterMatches.length > 0 && beforeMatches.length === 0) return true;
  if (beforeMatches.length > 0 && afterMatches.length === 0) return false;
  if (afterMatches.length > 0 && beforeMatches.length > 0) {
    const messageContent = JSON.stringify(message.content);
    const sameContent = (entry: SessionEntry): boolean =>
      entry.type === "message" &&
      entry.message.role === "assistant" &&
      JSON.stringify(entry.message.content) === messageContent;
    return afterMatches.some(sameContent) && !beforeMatches.some(sameContent);
  }
  return false;
}

export function splitModelSpec(spec: string): { provider: string; modelId: string } {
  const slashIdx = spec.indexOf("/");
  return slashIdx === -1
    ? { provider: spec, modelId: "" }
    : { provider: spec.slice(0, slashIdx), modelId: spec.slice(slashIdx + 1) };
}

export function selectServingModelSpec(
  askedModel: string,
  customerKey: CustomerKey | undefined,
  servingSpec: (spec: string) => string,
): string {
  return customerKey ? askedModel : servingSpec(askedModel);
}

export async function resolveSessionModel(
  models: Pick<ModelProvider, "customerKey" | "servingSpec">,
  req: RunConfig,
  askedModel: string,
  apiBaseUrl: string,
): Promise<{
  customerKey: CustomerKey | undefined;
  modelSpec: string;
  provider: string;
  modelId: string;
}> {
  const { provider: askedProvider } = splitModelSpec(askedModel);
  const customerKey = await models.customerKey(req, askedProvider, apiBaseUrl);
  const modelSpec = selectServingModelSpec(askedModel, customerKey, (spec) => models.servingSpec(spec));
  const { provider, modelId } = splitModelSpec(modelSpec);
  return { customerKey, modelSpec, provider, modelId };
}

export async function recordingAfterPark(req: RunConfig): Promise<RunConfig> {
  const deviceId = req.device_id;
  if (req.recording_enabled !== true || req.recording_resume_after_park !== true || !deviceId || !dbConfigured()) return req;
  let stopReason: string | null;
  try {
    stopReason = await db().recordingStopReason(req.session_id, deviceId, 10_000);
  } catch (error) {
    console.warn(`[agent-service] recording reservation read failed for ${req.session_id}; resuming as before:`, error);
    return req;
  }
  if (!recordingFinalized(stopReason)) return req;
  console.warn(
    `[agent-service] ${req.session_id}'s recording ended before its park (${stopReason}); the continuation runs unrecorded`,
  );
  return { ...req, recording_enabled: false, recording_deferred: false };
}

/**
 * A session's recorder, started with the session. `settled` is the start itself: a failed start fails the run. `stop` waits for that
 * settlement before it asks the recorder to stop, so a stop never lands ahead of its own start.
 */
function beginRecording(req: RunConfig, signal?: AbortSignal) {
  const control = sessionControl();
  const recording = control ? control.startRecording(req, signal) : Promise.resolve(false);
  const started = recording.then(async (isRecording) => {
    if (!control || isRecording || req.deviceless || !req.device_id || !req.execution_id || !req.internal_api_token) return;
    await control.startRunVideo(req, req.device_id, req.internal_api_token, signal);
  });
  void started.catch(() => {});
  return {
    settled: () => started,
    stop: async (reason: "cancelled" | "session_ended" = "cancelled") => {
      if (control && await recording.catch(() => false)) await control.stopRecording(req, reason);
    },
  };
}

function openTranscript(sessionPath: string): SessionManager {
  try {
    fs.mkdirSync(path.dirname(sessionPath), { recursive: true });
    fs.accessSync(
      fs.existsSync(sessionPath) ? sessionPath : path.dirname(sessionPath),
      fs.constants.W_OK,
    );
  } catch (e) {
    const code = e && typeof e === "object" && "code" in e ? e.code : undefined;
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
      throw new Error(
        `transcript ${sessionPath} is not writable by the agent-service identity; refusing to run unbilled`,
      );
    }
    throw e;
  }
  return SessionManager.open(sessionPath, path.dirname(sessionPath));
}

export type SessionOptions = {
  extensions?: Array<(pi: ExtensionAPI) => void>;
  signal?: AbortSignal;
  deviceDriver?: DeviceDriver;
};

export async function createMobileUseSession(
  startReq: RunConfig,
  opts?: SessionOptions,
): Promise<SessionRunResult> {
  const req = concreteModelRequest(startReq);
  if (req.deviceless === true && req.recording_enabled === true) {
    throw new Error(
      `session ${req.session_id} is a deviceless run and cannot record`,
    );
  }
  const video = videoReader();
  if (!video && req.scrape?.formats?.some(isVideoFormat)) throw new RunRefusedError(VIDEO_UNSUPPORTED);
  if (!opts?.deviceDriver && !deviceDriverFactoryRegistered()) throw new RunRefusedError(NO_DEVICE_DRIVER);
  const videoReaderProblem = video && req.scrape?.formats?.includes("video") ? video.configProblem() : null;
  if (videoReaderProblem) {
    throw new Error(`session ${req.session_id}: the video reader is not configured (${videoReaderProblem})`);
  }
  const recorder = beginRecording(req, opts?.signal);
  try {
    return await constructSession(req, opts, recorder);
  } catch (error) {
    await recorder.stop();
    throw error;
  }
}

async function constructSession(
  req: RunConfig,
  opts: SessionOptions | undefined,
  recorder: ReturnType<typeof beginRecording>,
): Promise<SessionRunResult> {
  const sessionStartedAt = Date.now();
  const deviceless = req.deviceless === true;
  const recordingEnabled = req.recording_enabled === true;

  const platform = req.platform === "ios" ? "ios" : "android";
  const companyContext = await workspaceCompanyContext(req.workspace_id);
  const control = sessionControl();
  const deviceCapabilities = deviceless || platform !== "android" ? NO_DEVICE_CAPABILITIES
    : opts?.deviceDriver ? { ...NO_DEVICE_CAPABILITIES, ownAndroid: true }
    : control ? await control.deviceCapabilities(req.device_api_url, req.device_id ?? "") : NO_DEVICE_CAPABILITIES;
  const devicePrivileged = deviceCapabilities.privileged;
  const readMode = sessionReadMode(process.env, req.read, deviceCapabilities.ownAndroid ? req : undefined);
  console.error(
    `[session] session_id=${req.session_id} agent=${req.agent_id?.slice(0, 8) || "none"} read=${readMode}${deviceCapabilities.ownAndroid ? " own_android=1" : ""}`,
  );

  const caps: Partial<RunConfig> = hasRegisteredModelProvider() ? req : {};
  const sessionEnv: Record<string, string> = {
    DEVICE_API_URL: req.device_api_url,
    MOBILE_USE_DEVICE_ID: req.device_id ?? "",
    MOBILE_USE_PLATFORM: platform,
    MOBILE_USE_DEVICELESS: deviceless ? "1" : "0",
    MOBILE_USE_SESSION_ID: req.session_id,
    MOBILE_USE_EXECUTION_ID: req.execution_id ?? "",
    MOBILE_USE_RECORDING_ENABLED: recordingEnabled ? "1" : "0",
    MOBILE_USE_STEALTH_INPUT: req.stealth_input === true ? "1" : "0",
    MOBILE_USE_RECORDING_RESERVED_SECONDS: String(req.recording_reserved_seconds ?? ""),
    MOBILE_USE_RECORDING_MAX_DURATION_SECS: String(req.max_duration_secs ?? ""),
    MOBILE_USE_RECORDING_RESUME_AFTER_PARK:
      req.recording_resume_after_park === true ? "1" : "0",
    MOBILE_USE_PARK_RECORDING_ON_COMPLETE: req.park_recording_on_complete === true ? "1" : "",
    MOBILE_USE_INTERACT_TURN: req.interact_turn === true ? "1" : "",
    MOBILE_USE_CONTROL_URL: req.control_url,
    MOBILE_USE_AWAKEABLE_ID: req.completion_id,
    MOBILE_USE_TASK: req.task,
    MOBILE_USE_SKILLS_DIR: req.skills_dir ?? "",
    MOBILE_USE_RESTORED_STATE_FILE: req.restored_state_path ?? "",
    MOBILE_USE_OUTPUT_SCHEMA_FILE: req.output_schema_path ?? "",
    MOBILE_USE_DEVICE_PRIVILEGED: devicePrivileged ? "1" : "0",
    MOBILE_USE_DEVICE_A11Y_ENGINE: deviceCapabilities.a11yEngine ? "1" : "0",
    MOBILE_USE_DEVICE_SHELL: deviceCapabilities.shell ? "1" : "0",
    MOBILE_USE_DEVICE_NOTIFICATIONS: deviceCapabilities.notifications ? "1" : "0",
    MOBILE_USE_OWN_ANDROID: deviceCapabilities.ownAndroid ? "1" : "0",
    MOBILE_USE_WORKSPACE_ID: req.workspace_id ?? "",
    LUSOR_API_BASE_URL: req.api_base_url || process.env.LUSOR_API_BASE_URL || "",
    MOBILE_USE_INTERNAL_API_TOKEN: req.internal_api_token ?? "",
    MOBILE_USE_COMPANY_CONTEXT: companyContext,
    MOBILE_USE_AGENT_CONTEXT: req.agent_context
      ? JSON.stringify(req.agent_context)
      : "",
    MOBILE_USE_SKILLS_APPLIED: JSON.stringify(appliedSkillRefs(req.skill_context)),
    MOBILE_USE_JUDGE_SKILLS: skillBlocks(req.skill_context),
    MOBILE_USE_REQUESTED_MODEL: requestedModelLabel(req),
    MOBILE_USE_REQUESTED_EFFORT: requestedEffort(req),
    MOBILE_USE_VERIFY_WORK: verifyWorkEnv(req),
    MOBILE_USE_BALANCE_CAP_USD: balanceCapEnv(caps),
    MOBILE_USE_FRONTIER_BALANCE_CAP_USD: frontierBalanceCapEnv(caps),
    MOBILE_USE_BYOK_FEE_BALANCE_CAP_USD: byokFeeBalanceCapEnv(caps),
    MOBILE_USE_CREDIT_LIMIT: creditLimitEnv(caps),
    MOBILE_USE_BALANCE_CAP_CREDITS: capFigureEnv(caps.balance_cap_credits),
    MOBILE_USE_PHONE_POOL_REMAINING_SECS: capFigureEnv(caps.phone_pool_remaining_secs),
    MOBILE_USE_PHONE_BALANCE_CAP_SECS: capFigureEnv(caps.phone_balance_cap_secs),
    MOBILE_USE_VIDEO_POOL_REMAINING_SECS: capFigureEnv(caps.video_pool_remaining_secs),
    MOBILE_USE_VIDEO_BALANCE_CAP_SECS: capFigureEnv(caps.video_balance_cap_secs),
    MOBILE_USE_READ_MODE: readMode,
    MOBILE_USE_SCRAPE: req.scrape ? JSON.stringify(req.scrape) : "",
    MOBILE_USE_INTERACT_CODE: req.interact_code !== undefined ? "1" : "",
    MOBILE_USE_INTERACT_DIRECT: req.interact_direct !== undefined ? "1" : "",
    MOBILE_USE_INTERACT_URL: req.interact_url !== undefined ? "1" : "",
    MOBILE_USE_INTERACT_FORMATS: req.interact_formats ? JSON.stringify(req.interact_formats) : "",
    MOBILE_USE_HALT_ON_INTERRUPTION: req.interact_halt_on_interruption === true ? "1" : "",
    MOBILE_USE_FRESH_LAUNCH: req.interact_fresh_launch === true ? "1" : "",
  };

    const config = await agentDefaults();
    const requestedModel = req.model?.trim();
    const askedModel = requestedModel ?? config.model ?? DEFAULT_MODEL;
    const models = modelProvider();
    models.assertRunModel(askedModel);
    sessionEnv.MOBILE_USE_TOKEN_RATE = models.tokenRate(askedModel);
    if (!requestedModel && askedModel.includes("/")) sessionEnv.MOBILE_USE_REQUESTED_MODEL ||= askedModel;

    const { customerKey, modelSpec, provider, modelId } = await resolveSessionModel(
      models,
      req,
      askedModel,
      sessionEnv.LUSOR_API_BASE_URL,
    );
    sessionEnv.MOBILE_USE_CUSTOMER_KEY_PROVIDER = customerKey?.provider ?? "";

    let requestTranscript: ReturnType<typeof openTranscript> | undefined;
    const analytics = createRunAnalytics(req, modelSpec);
    const startupUsage: Array<{ usage: Usage; model?: Model<string> }> = [];
    const startupSpend: StartupSpend = { standardUsd: 0, frontierUsd: 0, customerKeyUsd: 0 };
    const startupTokenRate = sessionEnv.MOBILE_USE_TOKEN_RATE === "frontier" ? "frontier" : "standard";
    const startupKeyProvider = sessionEnv.MOBILE_USE_CUSTOMER_KEY_PROVIDER;
    let extensionAttached = false;
    let runtimeRef: Awaited<ReturnType<typeof models.createRuntime>> | undefined;
    let resolvedModel: Model<string> | undefined;
    const requestAudit: RequestAudit = {
      sessionId: req.session_id,
      onRequestEnd: (message) => {
        requestTranscript?.appendCustomEntry("model_request", modelRequestUsage(message));
        analytics?.generation(messageGeneration(message, "main"));
        if (!extensionAttached && message.usage) {
          const served = runtimeRef?.getModel(message.provider, message.model) ?? resolvedModel;
          startupUsage.push({ usage: message.usage, model: served });
          const customer = customerKeyUsage(message.usage, served, startupKeyProvider);
          if (customer === null) {
            const cost = estimateUsageCost(message.usage, served);
            if (startupTokenRate === "frontier") startupSpend.frontierUsd += cost;
            else startupSpend.standardUsd += cost;
          } else {
            startupSpend.customerKeyUsd += customer;
          }
        }
      },
      capReachedBy: openingCapReachedBy(sessionEnv, sessionStartedAt, () => startupSpend),
      isFreshSinceCompaction: (message) => isFreshSinceCompaction(requestTranscript?.getBranch(), message),
    };
    const modelRuntime = await models.createRuntime(provider, requestAudit, { customerKey });
    runtimeRef = modelRuntime;
    const model = modelRuntime.getModel(provider, modelId);
    if (!model) {
      throw new Error(`Model ${modelSpec} not found. Check provider/model name.`);
    }
    resolvedModel = model;

    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: true },
      cacheWarming: "off",
      retry: models.retrySettings(provider, modelId, customerKey !== undefined),
    });

    const sid = req.session_id;
    const defaultSessionPath = path.join(`/tmp/mobile-use-${sid}`, "session.jsonl");
    const sessionPath = ((): string => {
      const raw = req.session_jsonl_path?.trim();
      if (!raw) return defaultSessionPath;
      const norm = path.normalize(raw);
      const parent = path.basename(path.dirname(norm));
      const agentParent = req.agent_id?.trim();
      const agentPathSafe = Boolean(agentParent) &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          agentParent!,
        ) &&
        parent === agentParent &&
        path.basename(path.dirname(path.dirname(norm))) === "agents" &&
        path.basename(path.dirname(path.dirname(path.dirname(norm)))) === "storage";
      const safe =
        path.isAbsolute(norm) &&
        !norm.split(path.sep).includes("..") &&
        path.basename(norm) === "session.jsonl" &&
        (parent === sid || parent === `mobile-use-${sid}` || agentPathSafe);
      if (!safe) {
        console.warn(
          `[agent-service] session_jsonl_path '${raw}' failed validation for session ${sid}; using default`,
        );
        return defaultSessionPath;
      }
      return norm;
    })();
    const sessionManager = openTranscript(sessionPath);
    requestTranscript = sessionManager;

    const compactionSettings = settingsManager.getCompactionSettings(model);
    if (compactionSettings.enabled) {
      const startupCapStopped = () =>
        Boolean(requestAudit.capRefused) || Boolean(requestAudit.capReachedBy?.(0));
      try {
        const compacted = await compactOversizedTranscript({
          sessionManager, model, signal: opts?.signal,
          streamFn: (requestModel, context, requestOptions) => {
            if (startupCapStopped()) throw new Error(FALLBACK_OVER_CAP_ERROR);
            return modelRuntime.stream(requestModel, context, requestOptions);
          },
          keepRecentTokens: compactionSettings.keepRecentTokens,
        });
        if (compacted) {
          console.error(
            `[agent-service] ${sid} opened on a compacted transcript: ${compacted.tokensBefore} -> ` +
              `${compacted.tokensAfter} replayed tokens (${compacted.summarizedMessages} messages summarised in ` +
              `${compacted.passes} pass${compacted.passes === 1 ? "" : "es"})`,
          );
        }
      } catch (error) {
        if (opts?.signal?.aborted) throw error;
        if (startupCapStopped()) {
          console.warn(`[agent-service] ${sid}'s startup compaction stopped at the run's credit cap:`, error);
        } else {
          console.warn(
            `[agent-service] ${sid}'s replayed transcript is over budget and could not be compacted ` +
              `at open; the turn runs as before:`, error,
          );
        }
      }
    }

    const connectors = await loadSessionConnectors(req, {
      apiBaseUrl: sessionEnv.LUSOR_API_BASE_URL,
      logPath: path.join(path.dirname(sessionPath), "mcp.log"),
      signal: opts?.signal,
    });
    const closeConnectors = async () => {
      await connectors?.close();
    };

    extensionAttached = true;
    const extensionFactories: ExtensionFactory[] = [
      createMobileUseExtension(sessionEnv, { catalogInstaller: createCatalogInstallProvider(sessionEnv), stopSignal: opts?.signal, onBilledGeneration: analytics?.generation, screenshotSink: analytics?.screenshots,
        transcript: sessionManager, requestAudit, startupUsage, sessionStartedAt, deviceDriver: opts?.deviceDriver,
        piRetriesModel: () => settingsManager.getRetrySettings().enabled, systemProbeJudge: defaultTurnJudge,
        sendCheckModel: { model, completeSimple: (m, ctx, o) => modelRuntime.completeSimple(m, ctx, o) } }),
      forcedPromptModelExtension(),
      ...(deviceless ? [] : [deviceCodemodeExtension(deviceCodemodeMode(process.env))]),
      ...(opts?.extensions ?? []),
      ...(connectors ? [connectors.factory] : []),
      ...(analytics ? [analytics.factory] : []),
    ];

    const skillLanguage = resolveSkillLanguage(req.skill_language);
    const appSkills = appSkillRoots(req.skill_paths, platform, deviceless, req.session_id, skillLanguage);
    const appSkillPaths = appSkills.map((skill) => skill.filePath);

    sessionEnv.MOBILE_USE_READ_ROOTS = JSON.stringify(appSkills.map((skill) => skill.readRoot));

    const resourceLoader = new DefaultResourceLoader({
      cwd: process.cwd(),
      agentDir: getAgentDir(),
      extensionFactories,
      additionalSkillPaths: appSkillPaths,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPromptOverride: () => undefined,
      appendSystemPromptOverride: () => [],
    });
    await resourceLoader.reload();
    const langBySkillFile = new Map(appSkills.map((skill) => [skill.filePath, skill.lang] as const));
    const loadedSkills = resourceLoader.getSkills().skills;
    const skillDirs = new Map(loadedSkills.map((s) => [s.name, s.baseDir] as const));
    const skillEntries = new Map(loadedSkills.map((s) => {
      let realFile = s.filePath;
      try { realFile = fs.realpathSync(s.filePath); } catch {}
      const lang = langBySkillFile.get(realFile)
        ?? (path.basename(s.filePath).toLowerCase().endsWith(".ko.md") ? "ko" : "en");
      return [s.name, { baseDir: s.baseDir, lang, filePath: s.filePath }] as const;
    }));
    const readTool = await createSessionReadTool(process.cwd(), sessionEnv, skillDirs, {
      skillLanguage,
      skills: skillEntries,
    });

    const mobileUseTools = mobileUseToolNames({
      platform,
      deviceless,
      orchestrator: deviceless && req.agent_context?.orchestrator === true,
      save_secret_enabled: ["1", "true"].includes((process.env.MOBILE_USE_SAVE_SECRET ?? "").toLowerCase()),
      connector_names: connectors?.toolNames,
    });
    opts?.signal?.throwIfAborted();
    const { session } = await createAgentSession({
        model,
        thinkingLevel: thinkingLevel(requestedEffort(req) || config.thinking || "minimal"),
        modelRuntime,
        tools: mobileUseTools,
        customTools: [readTool],
        sessionManager,
        settingsManager,
        resourceLoader,
    });
    session.setActiveToolsByName(session.getActiveToolNames().filter((n) => !DEVICE_SCRIPT_ONLY_TOOLS.has(n)));

    try {
      opts?.signal?.throwIfAborted();
      await recorder.settled();
      opts?.signal?.throwIfAborted();
      return { session, closeConnectors, endAnalytics: analytics?.end, readTool: DEVICE_SNAPSHOT_TOOL };
    } catch (error) {
      await closeConnectors();
      session.dispose();
      unregisterSessionEgress(req.session_id);
      throw error;
    }
}
