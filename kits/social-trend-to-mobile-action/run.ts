import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Lusor from "@lusor/sdk";

export type SupportedApp = "youtube" | "tiktok" | "instagram";

export interface DiscoveredVideo {
  handle: string;
  caption: string;
  likes: string;
  likesApprox: number;
  comments: string;
  scenes: string[];
}

export interface SelectedCreator {
  handle: string;
  selectionReason: string;
}

export interface MobileProfileAction {
  app: SupportedApp;
  actionTaken: "inspected_profile";
  /** Always false. Reflects the read-only prompt constraint and no runner-initiated write actions, not a server-audited write trace. */
  writeActionExecuted: false;
  channelName: string;
  handle: string;
  subscribers: string;
  videoCount: string;
  bio: string;
  topTitles: string[];
}

export interface SocialTrendWorkflowReport {
  app: SupportedApp;
  query: string;
  videosAnalyzed: number;
  discoveredVideos: DiscoveredVideo[];
  selectedCreator: SelectedCreator;
  mobileAction: MobileProfileAction;
}

interface ExtractedProfile {
  channelName: string;
  handle: string;
  subscribers: string;
  videoCount: string;
  bio: string;
  topTitles: string[];
}

interface SearchTaskStarted {
  id: string;
}

export interface StopInteractionResult {
  success: boolean;
  status: string;
}

type SearchTaskPollResult =
  | { kind: "processing" }
  | { kind: "completed"; videos: DiscoveredVideo[] }
  | { kind: "failed"; message: string };

const SEARCH_POLL_INTERVAL_MS = 3_000;
const SEARCH_TIMEOUT_MS = 10 * 60 * 1_000;
const HTTP_TIMEOUT_MS = 30_000;
const QUERY_MAX_LENGTH = 200;
const VIDEO_LIMIT_MAX = 50;

const YOUTUBE_SHORTS_PREP_CODE =
  'if (await phone.visible({ text: "Dismiss" })) { await phone.tap({ text: "Dismiss" }); } if (await phone.visible({ text: "Shorts" })) { await phone.tap({ text: "Shorts" }); } return "ready";';

const PROFILE_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["channelName", "handle", "subscribers", "videoCount", "bio", "topTitles"],
  properties: {
    channelName: { type: "string", minLength: 1 },
    handle: { type: "string", minLength: 1 },
    subscribers: { type: "string", minLength: 1 },
    videoCount: { type: "string" },
    bio: { type: "string" },
    topTitles: {
      type: "array",
      items: { type: "string", minLength: 1 },
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSupportedApp(value: unknown): value is SupportedApp {
  return value === "youtube" || value === "tiktok" || value === "instagram";
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(record).every((key) => allowed.has(key));
}

function parseNonEmptyStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim().length === 0) return null;
    items.push(entry);
  }
  return items;
}

export function parseCompactCount(raw: string): number {
  const normalized = raw.trim().replace(/,/g, "");
  if (normalized.length === 0) return 0;
  const match = /^(\d+(?:\.\d+)?)\s*([kmb])?$/i.exec(normalized);
  if (!match) return 0;
  const numeric = Number(match[1]);
  if (!Number.isFinite(numeric) || numeric < 0) return 0;
  const suffix = match[2]?.toLowerCase();
  const multiplier =
    suffix === "b" ? 1_000_000_000 : suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  return Math.round(numeric * multiplier);
}

function parseAppInput(raw: string | undefined): SupportedApp {
  const value = (raw ?? "youtube").trim().toLowerCase();
  if (!isSupportedApp(value)) {
    throw new Error('APP must be one of "youtube", "tiktok", or "instagram".');
  }
  return value;
}

function isValidQuery(value: string): boolean {
  const codePoints = Array.from(value).length;
  return codePoints > 0 && codePoints <= QUERY_MAX_LENGTH && !/[\p{Cc}\p{Cs}]/u.test(value);
}

export function parseQueryInput(raw: string | undefined): string {
  const value = (raw ?? "espresso").trim();
  const codePoints = Array.from(value).length;
  if (codePoints === 0 || codePoints > QUERY_MAX_LENGTH) {
    throw new Error(`QUERY must be between 1 and ${QUERY_MAX_LENGTH} Unicode characters.`);
  }
  if (/[\p{Cc}\p{Cs}]/u.test(value)) {
    throw new Error("QUERY must not contain control characters or unpaired surrogates.");
  }
  return value;
}

function parseIntegerInRange(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number | null,
  name: string,
): number {
  if (!raw || raw.trim().length === 0) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < min || (max !== null && parsed > max)) {
    const rangeLabel = max === null ? `>= ${min}` : `between ${min} and ${max}`;
    throw new Error(`${name} must be an integer ${rangeLabel}.`);
  }
  return parsed;
}

function parseBaseUrl(raw: string | undefined): string {
  const value = (raw ?? "https://api.lusor.ai").trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("LUSOR_BASE_URL must be a valid http or https origin.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("LUSOR_BASE_URL must use http or https.");
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new Error("LUSOR_BASE_URL must not include credentials.");
  }
  if ((parsed.pathname !== "" && parsed.pathname !== "/") || parsed.search.length > 0 || parsed.hash.length > 0) {
    throw new Error("LUSOR_BASE_URL must be an origin without a path, query, or fragment.");
  }
  return parsed.origin;
}

function parseMetricText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return String(Math.round(value));
  return "";
}

export function normalizeHandle(raw: string): string {
  const bare = raw.trim().replace(/^@+/, "").trim();
  if (bare.length === 0) return "";
  return `@${bare}`;
}

export function handlesMatch(expected: string, actual: string): boolean {
  const normalizedExpected = normalizeHandle(expected).toLowerCase();
  const normalizedActual = normalizeHandle(actual).toLowerCase();
  return normalizedExpected.length > 0 && normalizedExpected === normalizedActual;
}

export async function stopPrepInteraction(
  stopInteraction: (id: string) => Promise<StopInteractionResult>,
  taskId: string,
): Promise<void> {
  const stopped = await stopInteraction(taskId);
  if (!stopped.success) {
    throw new Error(`Failed to stop YouTube Shorts prep interaction (status: ${stopped.status}).`);
  }
  if (stopped.status === "noop" || stopped.status === "cancelled") {
    return;
  }
  throw new Error(
    `YouTube Shorts prep interaction did not confirm release (status: ${stopped.status}).`,
  );
}

function parseSearchVideo(value: unknown): DiscoveredVideo | null {
  if (!isRecord(value)) return null;
  const rawHandle = typeof value.handle === "string" ? normalizeHandle(value.handle) : "";
  if (rawHandle.length === 0) return null;

  const caption = typeof value.caption === "string" ? value.caption.trim() : "";
  const likes = parseMetricText(value.likes);
  const comments = parseMetricText(value.comments);
  const scenes: string[] = [];
  if (Array.isArray(value.scenes)) {
    for (const item of value.scenes) {
      if (typeof item === "string" && item.trim().length > 0) {
        scenes.push(item.trim());
      }
    }
  }

  return {
    handle: rawHandle,
    caption,
    likes,
    likesApprox: parseCompactCount(likes),
    comments,
    scenes,
  };
}

function parseSearchStarted(value: unknown): SearchTaskStarted | null {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.trim().length === 0) {
    return null;
  }
  return { id: value.id.trim() };
}

function extractErrorDetails(body: unknown): { code: string | null; message: string | null } {
  if (!isRecord(body)) return { code: null, message: null };
  const code = typeof body.error === "string" ? body.error : null;
  const message =
    typeof body.message === "string"
      ? body.message
      : typeof body.error === "string"
        ? body.error
        : null;
  return { code, message };
}

function parseSearchPollResponse(body: unknown): SearchTaskPollResult {
  if (!isRecord(body) || typeof body.status !== "string") {
    return { kind: "failed", message: "GET /v1/search returned an invalid response shape." };
  }

  if (body.status === "completed") {
    if (!Array.isArray(body.videos)) {
      return { kind: "failed", message: "GET /v1/search completed without a videos array." };
    }
    const videos: DiscoveredVideo[] = [];
    for (const entry of body.videos) {
      const parsed = parseSearchVideo(entry);
      if (parsed) videos.push(parsed);
    }
    return { kind: "completed", videos };
  }

  if (body.status === "failed" || body.status === "cancelled") {
    const details = extractErrorDetails(body);
    return {
      kind: "failed",
      message: `Search ended with ${body.status}${details.message ? `: ${details.message}` : ""}`,
    };
  }

  return { kind: "processing" };
}

async function readJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.trim().length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function runHostedSearch(params: {
  baseUrl: string;
  apiKey: string;
  app: SupportedApp;
  query: string;
  limit: number;
  deviceId: string;
}): Promise<DiscoveredVideo[]> {
  const startResponse = await fetch(`${params.baseUrl}/v1/search`, {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    headers: {
      "X-Api-Key": params.apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      query: params.query,
      app: params.app,
      format: "video",
      limit: params.limit,
      device: params.deviceId,
    }),
  });

  if (startResponse.status >= 300 && startResponse.status < 400) {
    throw new Error(`POST /v1/search returned unexpected redirect HTTP ${startResponse.status}.`);
  }

  const startBody = await readJsonSafe(startResponse);
  if (!startResponse.ok) {
    const details = extractErrorDetails(startBody);
    const suffix = details.message ? `: ${details.message}` : "";
    throw new Error(`POST /v1/search failed with HTTP ${startResponse.status}${suffix}`);
  }

  const started = parseSearchStarted(startBody);
  if (!started) {
    throw new Error("POST /v1/search did not return a valid task id.");
  }

  const deadline = Date.now() + SEARCH_TIMEOUT_MS;
  const pollUrl = `${params.baseUrl}/v1/search/${encodeURIComponent(started.id)}`;

  while (Date.now() < deadline) {
    const pollResponse = await fetch(pollUrl, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      headers: {
        "X-Api-Key": params.apiKey,
        Accept: "application/json",
      },
    });

    if (pollResponse.status >= 300 && pollResponse.status < 400) {
      throw new Error(`GET /v1/search returned unexpected redirect HTTP ${pollResponse.status}.`);
    }

    const pollBody = await readJsonSafe(pollResponse);
    if (pollResponse.status === 503) {
      const details = extractErrorDetails(pollBody);
      if (details.code === "result_unavailable") {
        throw new Error(
          `Search failed with terminal HTTP 503 result_unavailable${details.message ? `: ${details.message}` : ""}`,
        );
      }
      throw new Error(
        `GET /v1/search failed with terminal HTTP 503${details.message ? `: ${details.message}` : ""}`,
      );
    }

    if (!pollResponse.ok) {
      const details = extractErrorDetails(pollBody);
      const suffix = details.message ? `: ${details.message}` : "";
      throw new Error(`GET /v1/search failed with HTTP ${pollResponse.status}${suffix}`);
    }

    const result = parseSearchPollResponse(pollBody);
    switch (result.kind) {
      case "completed":
        return result.videos;
      case "failed":
        throw new Error(result.message);
      case "processing":
        await new Promise((resolveTimer) => setTimeout(resolveTimer, SEARCH_POLL_INTERVAL_MS));
        break;
      default: {
        const _exhaustive: never = result;
        return _exhaustive;
      }
    }
  }

  throw new Error(`Timed out waiting for GET /v1/search after ${SEARCH_TIMEOUT_MS / 1000}s.`);
}

function selectTopCreator(videos: readonly DiscoveredVideo[]): {
  rankedVideos: DiscoveredVideo[];
  selectedCreator: SelectedCreator;
} {
  if (videos.length === 0) {
    throw new Error("Search returned no videos with identifiable creator handles.");
  }

  const rankedVideos = [...videos].sort((a, b) => {
    if (b.likesApprox !== a.likesApprox) return b.likesApprox - a.likesApprox;
    return parseCompactCount(b.comments) - parseCompactCount(a.comments);
  });

  const winner = rankedVideos[0];
  if (!winner) {
    throw new Error("Unable to select a creator from discovered videos.");
  }

  const metricParts: string[] = [];
  if (winner.likes.length > 0) metricParts.push(`${winner.likes} likes`);
  if (winner.comments.length > 0) metricParts.push(`${winner.comments} comments`);
  const metricSuffix = metricParts.length > 0 ? ` (${metricParts.join(", ")})` : "";

  return {
    rankedVideos,
    selectedCreator: {
      handle: winner.handle,
      selectionReason: `Highest engagement among discovered videos${metricSuffix}`,
    },
  };
}

function parseExtractedProfile(value: unknown): ExtractedProfile | null {
  if (!isRecord(value)) return null;
  const topTitles = parseNonEmptyStringArray(value.topTitles);
  const handle = typeof value.handle === "string" ? normalizeHandle(value.handle) : "";
  if (
    typeof value.channelName !== "string" ||
    value.channelName.trim().length === 0 ||
    handle.length === 0 ||
    typeof value.subscribers !== "string" ||
    value.subscribers.trim().length === 0 ||
    typeof value.videoCount !== "string" ||
    typeof value.bio !== "string" ||
    topTitles === null
  ) {
    return null;
  }

  return {
    channelName: value.channelName.trim(),
    handle,
    subscribers: value.subscribers.trim(),
    videoCount: value.videoCount.trim(),
    bio: value.bio.trim(),
    topTitles: topTitles.map((title) => title.trim()),
  };
}

const REPORT_KEYS = new Set([
  "app",
  "query",
  "videosAnalyzed",
  "discoveredVideos",
  "selectedCreator",
  "mobileAction",
]);

const VIDEO_KEYS = new Set(["handle", "caption", "likes", "likesApprox", "comments", "scenes"]);
const CREATOR_KEYS = new Set(["handle", "selectionReason"]);
const ACTION_KEYS = new Set([
  "app",
  "actionTaken",
  "writeActionExecuted",
  "channelName",
  "handle",
  "subscribers",
  "videoCount",
  "bio",
  "topTitles",
]);

function parseDiscoveredVideoStrict(value: unknown): DiscoveredVideo | null {
  if (!isRecord(value) || !hasOnlyKeys(value, VIDEO_KEYS)) return null;
  const scenes = parseNonEmptyStringArray(value.scenes);
  if (
    typeof value.handle !== "string" ||
    value.handle.length === 0 ||
    typeof value.caption !== "string" ||
    typeof value.likes !== "string" ||
    !isNonNegativeInt(value.likesApprox) ||
    typeof value.comments !== "string" ||
    scenes === null
  ) {
    return null;
  }

  return {
    handle: value.handle,
    caption: value.caption,
    likes: value.likes,
    likesApprox: value.likesApprox,
    comments: value.comments,
    scenes,
  };
}

export function parseWorkflowReport(value: unknown): SocialTrendWorkflowReport | null {
  if (!isRecord(value) || !hasOnlyKeys(value, REPORT_KEYS)) return null;
  if (
    !isSupportedApp(value.app) ||
    typeof value.query !== "string" ||
    !isValidQuery(value.query) ||
    typeof value.videosAnalyzed !== "number" ||
    !Number.isInteger(value.videosAnalyzed) ||
    value.videosAnalyzed < 1 ||
    !Array.isArray(value.discoveredVideos) ||
    value.discoveredVideos.length === 0 ||
    !isRecord(value.selectedCreator) ||
    !hasOnlyKeys(value.selectedCreator, CREATOR_KEYS) ||
    !isRecord(value.mobileAction) ||
    !hasOnlyKeys(value.mobileAction, ACTION_KEYS)
  ) {
    return null;
  }

  const discoveredVideos: DiscoveredVideo[] = [];
  for (const entry of value.discoveredVideos) {
    const parsed = parseDiscoveredVideoStrict(entry);
    if (!parsed) return null;
    discoveredVideos.push(parsed);
  }

  if (
    typeof value.selectedCreator.handle !== "string" ||
    value.selectedCreator.handle.length === 0 ||
    typeof value.selectedCreator.selectionReason !== "string" ||
    value.selectedCreator.selectionReason.length === 0
  ) {
    return null;
  }

  const action = value.mobileAction;
  const topTitles = parseNonEmptyStringArray(action.topTitles);
  if (
    !isSupportedApp(action.app) ||
    action.app !== value.app ||
    action.actionTaken !== "inspected_profile" ||
    action.writeActionExecuted !== false ||
    typeof action.channelName !== "string" ||
    action.channelName.length === 0 ||
    typeof action.handle !== "string" ||
    action.handle.length === 0 ||
    !handlesMatch(value.selectedCreator.handle, action.handle) ||
    typeof action.subscribers !== "string" ||
    action.subscribers.length === 0 ||
    typeof action.videoCount !== "string" ||
    typeof action.bio !== "string" ||
    topTitles === null
  ) {
    return null;
  }

  return {
    app: value.app,
    query: value.query,
    videosAnalyzed: value.videosAnalyzed,
    discoveredVideos,
    selectedCreator: {
      handle: value.selectedCreator.handle,
      selectionReason: value.selectedCreator.selectionReason,
    },
    mobileAction: {
      app: action.app,
      actionTaken: action.actionTaken,
      writeActionExecuted: action.writeActionExecuted,
      channelName: action.channelName,
      handle: action.handle,
      subscribers: action.subscribers,
      videoCount: action.videoCount,
      bio: action.bio,
      topTitles,
    },
  };
}

async function main(): Promise<void> {
  const apiKey = process.env.LUSOR_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Set LUSOR_API_KEY to an API key from the Lusor app.");
  }

  const app = parseAppInput(process.env.APP);
  const query = parseQueryInput(process.env.QUERY);
  const videoLimit = parseIntegerInRange(process.env.VIDEO_LIMIT, 2, 1, VIDEO_LIMIT_MAX, "VIDEO_LIMIT");
  const prepShorts = process.env.PREP_SHORTS?.trim().toLowerCase() !== "false";
  const maxCredits = parseIntegerInRange(process.env.MAX_CREDITS, 120, 1, null, "MAX_CREDITS");
  const baseUrl = parseBaseUrl(process.env.LUSOR_BASE_URL);

  const lusor = new Lusor({ apiKey, baseUrl });

  const phones = await lusor.devices.list();
  const deviceId = process.env.LUSOR_DEVICE_ID?.trim();
  const phone = deviceId ? phones.find((p) => p.id === deviceId) : phones.find((p) => p.connected);
  if (!phone) {
    throw new Error(
      deviceId
        ? `Phone ${deviceId} not found in this workspace.`
        : "No connected phone found. Connect one in the Lusor app under Phones.",
    );
  }

  if (app === "youtube" && prepShorts) {
    const prep = await lusor.interact("app://youtube", {
      device: phone.id,
      code: YOUTUBE_SHORTS_PREP_CODE,
    });
    let prepError: Error | null = null;
    if (!prep.success || prep.status !== "completed") {
      prepError = new Error(
        `YouTube Shorts prep ended with ${prep.status}${prep.error ? `: ${prep.error}` : ""}`,
      );
    }
    try {
      await stopPrepInteraction((id) => lusor.stopInteraction(id), prep.id);
    } catch (stopErr: unknown) {
      const stopMessage = stopErr instanceof Error ? stopErr.message : String(stopErr);
      if (prepError) {
        throw new Error(`${prepError.message}; also failed to stop prep interaction: ${stopMessage}`);
      }
      throw new Error(`Failed to release phone after YouTube Shorts prep: ${stopMessage}`);
    }
    if (prepError) {
      throw prepError;
    }
  }

  const videos = await runHostedSearch({
    baseUrl,
    apiKey,
    app,
    query,
    limit: videoLimit,
    deviceId: phone.id,
  });

  const { rankedVideos, selectedCreator } = selectTopCreator(videos);

  const task = await lusor.agent({
    device: phone.id,
    maxCredits,
    schema: PROFILE_SCHEMA,
    prompt: [
      `Open app://${app} on the phone and navigate to the channel or profile page for creator "${selectedCreator.handle}".`,
      "If you are not already on their profile, use the app's search bar to find that exact handle and open their channel or profile page.",
      "Read and return the visible channelName, handle, subscribers (or follower count), videoCount (or post count), bio, and topTitles (up to 5 visible video or post titles on the profile).",
      "Strict read-only rule: never tap Subscribe, Follow, Like, Comment, Share, or Message/DM. Stop immediately after reading the profile fields.",
    ].join(" "),
  });

  if (task.status !== "completed") {
    throw new Error(`Stage 2 agent ended with ${task.status}${task.error ? `: ${task.error}` : ""}`);
  }

  const profile = parseExtractedProfile(task.data);
  if (!profile) {
    throw new Error("Stage 2 agent returned profile data that did not match the expected schema.");
  }

  if (!handlesMatch(selectedCreator.handle, profile.handle)) {
    throw new Error(
      `Stage 2 agent opened unexpected profile "${profile.handle}" instead of selected creator "${selectedCreator.handle}".`,
    );
  }

  const report = parseWorkflowReport({
    app,
    query,
    videosAnalyzed: rankedVideos.length,
    discoveredVideos: rankedVideos,
    selectedCreator,
    mobileAction: {
      app,
      actionTaken: "inspected_profile",
      // INVARIANT: Reflects the read-only prompt constraint and no runner-initiated write, not a server-audited trace.
      writeActionExecuted: false,
      channelName: profile.channelName,
      handle: profile.handle,
      subscribers: profile.subscribers,
      videoCount: profile.videoCount,
      bio: profile.bio,
      topTitles: profile.topTitles,
    },
  });

  if (!report) {
    throw new Error("Combined report did not match output.schema.json.");
  }

  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(message);
    process.exit(1);
  });
}
