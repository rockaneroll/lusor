import type { ImageContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Lusor, LusorClient } from "@lusor/sdk";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { lusorClient, sendJson } from "./client.ts";
import {
  LIMITS,
  clip,
  credits,
  failure,
  json,
  attach,
  isPicture,
  links,
  renderCallLine,
  renderResultView,
  result,
  showScreenshot,
  type ToolResult,
} from "./format.ts";
import { formatLocalRefusal, isLocal, runLusor, targetArgs, type Mode } from "./local.ts";
import { defined, device, mode, oneOf, taskId, waitSeconds, wdaUrl } from "./params.ts";
import {
  AgentOutput,
  DevicesOutput,
  InteractOutput,
  type AgentData,
  type DevicesData,
  type InteractData,
  type PhoneData,
} from "./schemas.ts";
import { isRecord, LocalPhones, LocalRun, LocalStop, LocalTurn, readResponse } from "./responses.ts";
import { emitRexStatus, localRexDevice, syncRexPane } from "./rex.ts";
import { track, type StartedTask } from "./task.ts";

const SECRET_QUESTIONS = new Set(["credential", "2fa"]);

export function registerPhones(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "lusor_devices",
    label: "Lusor phones",
    description:
      'List the phones in your Lusor workspace and the phones attached to this computer, show one phone, or see what is running on it. action "list" (default) lists every phone with its id, platform, connection status and state (including unauthorized and offline Android phones with recovery steps): Lusor Cloud phones when LUSOR_API_KEY is set, and local phones (Android phones over Wi-Fi, USB or emulators via adb, and iPhones or iOS Simulators whose WebDriverAgent runner answers) through the lusor CLI. When both sources are queried and one is unavailable, the available source is still returned with cloudError or localError naming what failed. mode "cloud" or "local" lists one kind only and fails when that source fails. "get" shows one phone\'s details. "occupancy" shows the task running on a Lusor Cloud phone and the tasks queued for it. get and occupancy need device_id.',
    promptSnippet: "List your Lusor phones (iPhone and Android), show one, or see what runs on it",
    promptGuidelines: [
      "lusor_scrape, lusor_crawl, lusor_search, lusor_agent and lusor_interact return a task id. When a task is still running, call the same tool again with its id; never start the same job again, which runs it twice and spends credits twice.",
      "Use lusor_map to find app:// addresses before lusor_scrape or lusor_crawl. Use lusor_agent for a phone job that needs judgment or many steps, and lusor_interact for exact steps on one screen.",
      'A phone that lusor_devices lists as local is driven with mode "local" and its id as device (or wda_url for an iPhone or iOS Simulator). A local call runs to its end before it returns, with no Lusor API key; its direct and code turns need no model key either.',
      "When lusor_devices reports a local Android phone as unauthorized or offline, share its nextStep recovery guidance instead of running phone actions on it, then re-run lusor_devices after the user fixes it.",
    ],
    parameters: Type.Object({
      action: Type.Optional(oneOf(["list", "get", "occupancy"], "list (default), get or occupancy.")),
      device_id: Type.Optional(Type.String({ description: "The phone's id, for get and occupancy." })),
      mode,
      wda_url: wdaUrl,
    }),
    outputSchema: DevicesOutput,
    renderCall: (args, theme) => renderCallLine("lusor devices", [args.action ?? "list", args.device_id].filter(Boolean).join(" "), theme),
    renderResult: renderResultView,
    async execute(_call, params, signal) {
      const action = params.action ?? "list";
      const deviceId = params.device_id;
      if (action === "list") return listPhones(params.mode, params.wda_url, signal);
      if (!deviceId) throw new Error(`Pass device_id for ${action}; lusor_devices lists the ids.`);
      if (isLocal({ mode: params.mode, wda_url: params.wda_url, device: deviceId })) {
        if (action === "occupancy") throw new Error("occupancy reads Lusor Cloud tasks. A phone on this computer runs one lusor call at a time.");
        return localPhoneResult(deviceId, params.wda_url, signal);
      }
      const client = lusorClient();
      try {
        if (action === "occupancy") {
          const { data } = await client.device(deviceId).occupancy({}, { abortSignal: signal });
          return occupancyResult(deviceId, data);
        }
        const phones = await client.devices.list({}, { abortSignal: signal });
        const phone = phones.find((candidate) => candidate.id === deviceId);
        if (!phone) throw new Error(`No phone in this workspace has id ${deviceId}. lusor_devices lists the ids.`);
        return phoneResult(phone);
      } catch (error) {
        throw failure(error);
      }
    },
  });

  pi.registerTool({
    name: "lusor_agent",
    label: "Lusor agent",
    description:
      'Run Lusor\'s phone agent on a task in plain words ("open Settings and tell me the iOS version"). It works on the phone by itself and returns its answer, a recording link and the credits used. action "start" (default with prompt) starts a task and waits for it; "status" (default with id) waits on a task already started; "reply" answers the question a task is waiting on (status awaiting_human); "stop" cancels a task. A password or code question can only be answered in the Lusor app.',
    promptSnippet: "Run Lusor's phone agent on a task, check it, answer its question or stop it",
    parameters: Type.Object({
      action: Type.Optional(oneOf(["start", "status", "reply", "stop"], "start (default with prompt), status (default with id), reply or stop.")),
      prompt: Type.Optional(Type.String({ minLength: 1, description: "The task, in plain words and self-contained." })),
      schema: Type.Optional(
        Type.Record(Type.String(), Type.Unknown(), { description: "JSON Schema the answer must satisfy; the answer then comes back as that object." }),
      ),
      device,
      max_credits: Type.Optional(Type.Number({ exclusiveMinimum: 0, description: "The most credits the task may spend in total; it stops when it reaches them." })),
      id: taskId("lusor_agent"),
      reply: Type.Optional(Type.String({ minLength: 1, description: "For reply: the answer to the task's question." })),
      wait_seconds: waitSeconds,
      mode,
      wda_url: wdaUrl,
    }),
    outputSchema: AgentOutput,
    renderCall: (args, theme) =>
      renderCallLine(
        "lusor agent",
        [args.action ?? (args.id ? "status" : "start"), args.id ?? (args.prompt && `"${clip(args.prompt, 60).split("\n")[0]}"`)]
          .filter(Boolean)
          .join(" "),
        theme,
      ),
    renderResult: renderResultView,
    async execute(_call, params, signal, onUpdate) {
      const action = params.action ?? (params.id ? "status" : "start");
      if (isLocal(params)) return localAgent(action, params, signal);
      const client = lusorClient();
      if (action === "stop" || action === "reply") {
        if (!params.id) throw new Error(`Pass id for ${action}.`);
        try {
          return action === "stop" ? await stopTask(client, params.id, signal) : await answerTask(client, params.id, params.reply, signal);
        } catch (error) {
          throw failure(error);
        }
      }
      return track({
        id: action === "start" ? undefined : params.id,
        tool: "lusor_agent",
        label: "Task",
        waitSeconds: params.wait_seconds,
        signal,
        onUpdate,
        start: async () => {
          if (!params.prompt) throw new Error("Pass prompt to start a task, or id to check one.");
          const request = { prompt: params.prompt, ...defined({ schema: params.schema, device: params.device, maxCredits: params.max_credits }) };
          const started = await client.startAgent(request, { abortSignal: signal });
          return { id: started.id, liveViewUrl: started.liveViewUrl };
        },
        read: (taskId, readSignal) => client.getAgentStatus(taskId, { abortSignal: readSignal }),
        running: (task) => task.status === "processing",
        liveViewUrl: (task) => task.liveViewUrl,
        present: (id, status, finished) => agentResult(client, id, status, finished, signal),
      });
    },
  });

  pi.registerTool({
    name: "lusor_interact",
    label: "Lusor interact",
    description:
      "Work on a phone screen turn by turn. Start from url with a prompt (for the agent), code (a JavaScript script that uses phone) or direct (exact phone actions run in order, no model); or send direct alone to act on the screen the phone shows now. A direct state action returns seq and generational element refs (e0, e1, ...) for tap and fill, and a stale ref fails with stale_ref carrying a fresh screen in output for one-turn recovery. Continue the same task with id and the next prompt, code or direct; id alone reads the last turn. formats returns the screen the turn ends on. Finish with id and stop: true. In local mode each turn runs to its end in the call, and the task's id starts with local-.",
    promptSnippet: "Drive one phone screen turn by turn with a prompt, a script or exact actions",
    parameters: Type.Object({
      url: Type.Optional(Type.String({ description: "The app address to open first, app://<app>/<path>, or an https page on Android." })),
      id: taskId("lusor_interact, lusor_scrape or lusor_agent"),
      prompt: Type.Optional(Type.String({ minLength: 1, description: "What to do on the screen, in plain words." })),
      code: Type.Optional(
        Type.String({
          minLength: 1,
          description:
            'JavaScript run with phone: call const snap = await phone.snapshot() for { seq, elements }, then pass targets directly to phone.tap(), phone.longTap(), phone.type(), phone.wait(), phone.text(), phone.visible(), or phone.count() using { ref, seq? }, { text | desc | res, index? }, or { describe } ({ x, y } coordinates apply to phone.tap() and phone.longTap() only), plus phone.press(key), phone.back(), phone.home(), phone.scroll(direction), phone.swipe(...), phone.open(appOrUrl), and phone.screenshot().',
        }),
      ),
      direct: Type.Optional(
        Type.Array(Type.Object({ type: Type.String() }, { additionalProperties: true }), {
          minItems: 1,
          maxItems: 100,
          description:
            'Phone actions run in order: {type:"state"} (returns seq and e0..eN refs), {type:"tap",ref,seq?}, {type:"tap",text|desc|res,index?} (0-based match index), {type:"tap",x,y}, {type:"fill",ref,seq?,text,clear?}, {type:"fill",selector:{text|desc|res,index?},text,clear?}, {type:"swipe",startX,startY,endX,endY,durationMs?}, {type:"type",text,clear?}, {type:"key",key:"Enter"}, {type:"openApp",app}, {type:"stopApp",app}, {type:"wait",ms}, {type:"setClipboard",text}, {type:"openUrl",url|action,...}, and {type:"back"}, "home", "recent", "clear" or "screenshot".',
        }),
      ),
      formats: Type.Optional(
        Type.Array(oneOf(["markdown", "screenshot"], "markdown or screenshot."), { description: "Also read the screen the turn ends on." }),
      ),
      device,
      fresh_launch: Type.Optional(Type.Boolean({ description: "With url: stop the app and launch it cold first." })),
      stop: Type.Optional(Type.Boolean({ description: "With id: end the task and free the phone." })),
      wait_seconds: waitSeconds,
      mode,
      wda_url: wdaUrl,
    }),
    outputSchema: InteractOutput,
    renderCall: (args, theme) => {
      const turn = args.stop ? "stop" : args.prompt ? `"${clip(args.prompt, 60).split("\n")[0]}"` : args.code ? "code" : args.direct ? `${args.direct.length} actions` : undefined;
      return renderCallLine("lusor interact", [args.url ?? (args.id && `id ${args.id}`), turn].filter(Boolean).join(" "), theme);
    },
    renderResult: renderResultView,
    async execute(_call, params, signal, onUpdate) {
      if (isLocal(params)) return localInteract(params, signal);
      const client = lusorClient();
      const turns = [
        params.prompt !== undefined && { prompt: params.prompt },
        params.code !== undefined && { code: params.code },
        params.direct !== undefined && { direct: params.direct },
      ].filter((turn) => turn !== false);
      if (turns.length > 1) throw new Error("Pass one of prompt, code or direct.");
      const turn = turns[0];
      const formats = params.formats?.length ? params.formats : undefined;
      if (params.url && params.id) throw new Error("Pass url to start a task or id to continue one, not both.");

      if (params.stop) {
        if (!params.id) throw new Error("Pass id with stop.");
        try {
          const stopped = await client.stopInteraction(params.id, { abortSignal: signal });
          const sessionSeconds = Math.round(stopped.sessionDurationMs / 1000);
          return result(
            `Interact ${params.id}: ${stopped.status}`,
            [`session: ${sessionSeconds}s`, stopped.creditsBilled !== undefined && `credits billed: ${stopped.creditsBilled}`],
            { id: params.id, status: stopped.status, finished: true, sessionSeconds, creditsUsed: stopped.creditsBilled } satisfies InteractData,
          );
        } catch (error) {
          throw failure(error);
        }
      }

      if (params.url && !turn) throw new Error("Pass a prompt, code or direct with url. To read a screen without acting on it, use lusor_scrape.");
      if (!params.url && !params.id && params.direct === undefined && turn) {
        throw new Error("A prompt or code turn needs url to start from, or id to continue a task.");
      }
      return track({
        id: turn ? undefined : params.id,
        tool: "lusor_interact",
        label: "Interact",
        waitSeconds: params.wait_seconds,
        signal,
        onUpdate,
        start: async () => {
          if (!turn) {
            throw new Error("Pass url with a prompt, code or direct to start; id to continue or read a task; or direct alone to act on the screen the phone shows.");
          }
          return sendTurn(client, turn, params, formats, signal);
        },
        read: (taskId, readSignal) => readInteractTurn(client, taskId, readSignal),
        running: (turnStatus) => turnStatus.status === "processing",
        liveViewUrl: (turnStatus) => {
          const body: unknown = turnStatus.body;
          return isRecord(body) && typeof body.liveViewUrl === "string" ? body.liveViewUrl : undefined;
        },
        present: (id, turnStatus, finished) => interactResult(id, turnStatus.body, finished, turnStatus.directOutput, signal),
      });
    },
  });
}

type LocalPhoneData = Static<typeof LocalPhones>[number];
type LocalAndroidIssue = "unauthorized" | "offline";

type SourceOutcome<T> =
  | { kind: "skipped" }
  | { kind: "ok"; items: T[] }
  | { kind: "error"; error: string };

const ANDROID_RECOVERY_STEPS: Record<LocalAndroidIssue, string> = {
  unauthorized:
    "Unlock the Android phone and accept the debugging authorization prompt on screen, then run lusor_devices again.",
  offline:
    "Reconnect the Android phone over USB or re-establish Wireless Debugging / adb connect (or restart the emulator), then run lusor_devices again.",
};

export function parseLocalPhones(body: unknown): LocalPhoneData[] {
  if (!Array.isArray(body)) {
    const actual = body === null ? "null" : typeof body;
    throw new Error(`lusor devices returned an invalid response format: expected a JSON array of devices, got ${actual}.`);
  }
  if (!Check(LocalPhones, body) || body.some((entry) => entry.serial.trim().length === 0 || entry.state.trim().length === 0)) {
    throw new Error("lusor devices returned an invalid device list: each entry must be an object with non-empty string serial and state fields.");
  }
  return body;
}

async function localPhones(wda: string | undefined, signal: AbortSignal | undefined): Promise<LocalPhoneData[]> {
  const { body, failed } = await runLusor(["devices", ...(wda ? [`--wda-url=${wda}`] : [])], signal);
  if (failed) {
    const message =
      isRecord(body) && typeof body.error === "string" && body.error.trim().length > 0
        ? formatLocalRefusal(body.error.trim())
        : "lusor devices failed with a non-zero exit code.";
    throw new Error(message);
  }
  return parseLocalPhones(body);
}

function localPhoneState(phone: LocalPhoneData): string {
  const normalized = phone.state.trim().toLowerCase();
  return normalized === "device" ? "ready" : normalized;
}

function localPhoneNextStep(phone: LocalPhoneData): string | undefined {
  if ((phone.platform ?? "android") !== "android") return undefined;
  const state = localPhoneState(phone);
  if (state === "unauthorized") return ANDROID_RECOVERY_STEPS.unauthorized;
  if (state === "offline") return ANDROID_RECOVERY_STEPS.offline;
  return undefined;
}

function localPhoneData(phone: LocalPhoneData): PhoneData {
  const state = localPhoneState(phone);
  const nextStep = localPhoneNextStep(phone);
  return {
    id: phone.serial,
    mode: "local",
    connected: state === "ready",
    state,
    ...(nextStep ? { nextStep } : {}),
    platform: phone.platform ?? "android",
    model: phone.model,
    osVersion: phone.iosVersion,
    udid: phone.udid,
    wdaUrl: phone.wdaUrl,
  };
}

function localPhoneLine(phone: LocalPhoneData): string {
  const ios = phone.platform === "ios";
  const system = ios ? `iOS${phone.iosVersion ? ` ${phone.iosVersion}` : ""}` : "android";
  const state = localPhoneState(phone);
  return `${phone.model ?? (ios ? "iPhone" : "Android phone")} · id ${phone.serial} · ${system} · ${state} · on this computer`;
}

function localPhoneLines(phone: LocalPhoneData): string[] {
  const nextStep = localPhoneNextStep(phone);
  return [`- ${localPhoneLine(phone)}`, ...(nextStep ? [`  next step: ${nextStep}`] : [])];
}

function localPhoneCountSummary(phones: LocalPhoneData[]): string {
  const base = `${phones.length} on this computer`;
  if (phones.length === 0) return base;
  let ready = 0;
  let unauthorized = 0;
  let offline = 0;
  let other = 0;
  for (const phone of phones) {
    const state = localPhoneState(phone);
    if (state === "ready") ready++;
    else if (state === "unauthorized") unauthorized++;
    else if (state === "offline") offline++;
    else other++;
  }
  if (ready === phones.length) return base;
  const parts = [
    ready > 0 && `${ready} ready`,
    unauthorized > 0 && `${unauthorized} unauthorized`,
    offline > 0 && `${offline} offline`,
    other > 0 && `${other} other`,
  ].filter((part): part is string => typeof part === "string");
  return `${base} (${parts.join(", ")})`;
}

function formatUnavailableSource(label: string, error: string): string[] {
  const [first, ...rest] = error
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return [`${label}: unavailable.${first ? ` ${first}` : ""}`, ...rest.map((line) => `  ${line}`)];
}

async function listPhones(mode: Mode | undefined, wda: string | undefined, signal: AbortSignal | undefined): Promise<ToolResult> {
  if (mode === "cloud" && wda !== undefined) throw new Error('wda_url names a phone on this computer: use mode "local".');
  const cloud = mode === "cloud" || (mode === undefined && wda === undefined && Boolean(process.env.LUSOR_API_KEY?.trim()));
  const local = mode !== "cloud";
  const [cloudOutcome, localOutcome] = await Promise.all([
    cloud
      ? Promise.resolve()
          .then(() => lusorClient().devices.list({}, { abortSignal: signal }))
          .then(
            (items): SourceOutcome<Lusor.Device> => ({ kind: "ok", items }),
            (error: unknown): SourceOutcome<Lusor.Device> => ({ kind: "error", error: failure(error).message }),
          )
      : Promise.resolve<SourceOutcome<Lusor.Device>>({ kind: "skipped" }),
    local
      ? localPhones(wda, signal).then(
          (items): SourceOutcome<LocalPhoneData> => ({ kind: "ok", items }),
          (error: unknown): SourceOutcome<LocalPhoneData> => ({
            kind: "error",
            error: error instanceof Error ? error.message : String(error),
          }),
        )
      : Promise.resolve<SourceOutcome<LocalPhoneData>>({ kind: "skipped" }),
  ]);
  if (signal?.aborted) {
    throw new Error("Phone discovery was stopped.");
  }
  if (cloudOutcome.kind === "error" && localOutcome.kind === "skipped") {
    throw new Error(cloudOutcome.error);
  }
  if (localOutcome.kind === "error" && cloudOutcome.kind === "skipped") {
    throw new Error(localOutcome.error);
  }
  if (cloudOutcome.kind === "error" && localOutcome.kind === "error") {
    throw new Error(
      `Could not list phones from Lusor Cloud or on this computer.\nLusor Cloud: ${cloudOutcome.error}\nOn this computer: ${localOutcome.error}`,
    );
  }

  const counts: string[] = [];
  const lines: string[] = [];
  if (cloudOutcome.kind === "ok") {
    const connected = cloudOutcome.items.filter((phone) => phone.connected).length;
    counts.push(`${cloudOutcome.items.length} in Lusor Cloud, ${connected} connected`);
    lines.push(
      cloudOutcome.items.length > 0
        ? "Lusor Cloud:"
        : "Lusor Cloud: no phones in this workspace. Pair your iPhone or Android phone in the Lusor app, or add a Lusor Phone there.",
      ...cloudOutcome.items.map((phone) => `- ${phoneLine(phone)}`),
    );
  } else if (cloudOutcome.kind === "error") {
    lines.push(...formatUnavailableSource("Lusor Cloud", cloudOutcome.error));
  }

  if (localOutcome.kind === "ok") {
    counts.push(localPhoneCountSummary(localOutcome.items));
    lines.push(
      localOutcome.items.length > 0
        ? 'On this computer (use mode "local"):'
        : "On this computer: no Android phone over adb, and no iPhone or iOS Simulator runner answers.",
      ...localOutcome.items.flatMap(localPhoneLines),
    );
  } else if (localOutcome.kind === "error") {
    lines.push(...formatUnavailableSource("On this computer", localOutcome.error));
  }

  if (cloudOutcome.kind === "error") {
    counts.push("Lusor Cloud unavailable");
  }
  if (localOutcome.kind === "error") {
    counts.push("local discovery unavailable");
  }

  return result(counts.length > 0 ? `Phones: ${counts.join("; ")}` : "Phones", lines, {
    action: "list",
    phones: [
      ...(cloudOutcome.kind === "ok" ? cloudOutcome.items.map(cloudPhoneData) : []),
      ...(localOutcome.kind === "ok" ? localOutcome.items.map(localPhoneData) : []),
    ],
    cloudError: cloudOutcome.kind === "error" ? cloudOutcome.error : undefined,
    localError: localOutcome.kind === "error" ? localOutcome.error : undefined,
  } satisfies DevicesData);
}

async function localPhoneResult(deviceId: string, wda: string | undefined, signal: AbortSignal | undefined): Promise<ToolResult> {
  const phones = await localPhones(wda ?? (/^https?:\/\//i.test(deviceId) ? deviceId : undefined), signal);
  const phone = phones.find((candidate) => [candidate.serial, candidate.wdaUrl, candidate.udid].includes(deviceId));
  if (!phone) throw new Error(`No phone on this computer has id ${deviceId}. lusor_devices with mode "local" lists them.`);
  const nextStep = localPhoneNextStep(phone);
  return result(
    localPhoneLine(phone),
    [nextStep && `next step: ${nextStep}`, phone.udid && `udid: ${phone.udid}`, phone.wdaUrl && `runner: ${phone.wdaUrl}`],
    {
      action: "get",
      phone: localPhoneData(phone),
    } satisfies DevicesData,
  );
}

interface LocalAgentParams {
  prompt?: string;
  schema?: unknown;
  max_credits?: number;
  device?: string;
  wda_url?: string;
}

async function localAgent(action: string, params: LocalAgentParams, signal: AbortSignal | undefined): Promise<ToolResult> {
  if (action !== "start") throw new Error(`A local task runs to its end within one lusor_agent call, so it has no ${action}. Start a new task with prompt.`);
  if (!params.prompt) throw new Error("Pass prompt to start a task.");
  if (params.schema !== undefined || params.max_credits !== undefined) {
    throw new Error("schema and max_credits work on Lusor Cloud only. A local task returns the agent's answer as text and runs on your own model key.");
  }
  const rexDevice = localRexDevice(params);
  if (rexDevice) syncRexPane({ device: rexDevice, reuseKey: "pi", force: true });
  emitRexStatus("working", "Local task");
  try {
    const { body, failed } = await runLusor(["run", ...targetArgs(params), "--", params.prompt], signal);
    const run = readResponse(LocalRun, body, "lusor run");
    const status = run.status ?? (failed ? "failed" : "completed");
    emitRexStatus(failed ? "error" : "done", `Local task ${status}`);
    return {
      ...result(
        `Local task ${status}`,
        [run.data !== undefined && run.data !== null && `answer:\n${json(run.data, LIMITS.output)}`, run.error && `error: ${run.error}`],
        { id: run.id ?? "local", status, finished: true, output: run.data ?? undefined, error: run.error ?? undefined } satisfies AgentData,
      ),
      ...(failed ? { isError: true } : {}),
    };
  } catch (error) {
    emitRexStatus("error", "Local task failed");
    throw error;
  }
}

interface LocalInteractParams {
  url?: string;
  id?: string;
  prompt?: string;
  code?: string;
  direct?: unknown[];
  formats?: string[];
  device?: string;
  wda_url?: string;
  fresh_launch?: boolean;
  stop?: boolean;
}

async function localInteract(params: LocalInteractParams, signal: AbortSignal | undefined): Promise<ToolResult> {
  if (params.url && params.id) throw new Error("Pass url to start a task or id to continue one, not both.");
  if (params.stop && !params.id) throw new Error("Pass id with stop.");
  const turns = [
    params.prompt !== undefined && `--prompt=${params.prompt}`,
    params.code !== undefined && `--code=${params.code}`,
    params.direct !== undefined && `--direct=${JSON.stringify(params.direct)}`,
  ].filter((turn): turn is string => typeof turn === "string");
  if (turns.length > 1) throw new Error("Pass one of prompt, code or direct.");
  if (!params.stop) {
    const rexDevice = localRexDevice(params);
    if (rexDevice) syncRexPane({ device: rexDevice, reuseKey: "pi", force: true });
  }
  emitRexStatus("working", params.stop ? "Local interact stop" : "Local interact");
  try {
    const { body, failed } = await runLusor(
      [
        "interact",
        ...turns,
        ...(params.formats?.length ? [`--formats=${params.formats.join(",")}`] : []),
        ...(params.fresh_launch ? ["--fresh-launch"] : []),
        ...(params.id ? [`--id=${params.id}`] : []),
        ...(params.stop ? ["--stop"] : targetArgs(params)),
        ...(params.url ? ["--", params.url] : []),
      ],
      signal,
    );
    if (params.stop) {
      const turn = readResponse(LocalStop, body, "lusor interact --stop");
      emitRexStatus("done", `Interact ${turn.id}: ${turn.status}`);
      const sessionSeconds = Math.round((turn.sessionDurationMs ?? 0) / 1000);
      return result(`Interact ${turn.id}: ${turn.status}`, [`session: ${sessionSeconds}s`], {
        id: turn.id,
        status: turn.status,
        finished: true,
        sessionSeconds,
      } satisfies InteractData);
    }
    const turn = readResponse(LocalTurn, body, "lusor interact");
    emitRexStatus(failed || turn.status === "failed" ? "error" : "done", `Interact ${turn.id}: ${turn.status}`);
    return interactResult(turn.id, turn, true, turn.outputKind === "direct", signal, true);
  } catch (error) {
    emitRexStatus("error", "Local interact failed");
    throw error;
  }
}

async function stopTask(client: LusorClient, id: string, signal: AbortSignal | undefined): Promise<ToolResult> {
  const stopped = await client.session(id).stop({}, { abortSignal: signal });
  return result(`Task ${id}: ${stopped.status}`, [stopped.reason], {
    id,
    status: stopped.status,
    finished: true,
    stopReason: stopped.reason,
  } satisfies AgentData);
}

async function answerTask(client: LusorClient, id: string, reply: string | undefined, signal: AbortSignal | undefined): Promise<ToolResult> {
  if (!reply) throw new Error("Pass reply with the answer to the task's question.");
  const question = await latestQuestion(client, id, signal);
  if (!question?.correlation_id) throw new Error(`Task ${id} is not waiting on a question. Check it with action "status".`);
  if (SECRET_QUESTIONS.has(String(question.kind))) {
    throw new Error("The task is asking for a password or code. Enter it in the Lusor app; it cannot be answered here.");
  }
  const answered = await client.session(id).answer({ correlation_id: String(question.correlation_id), response: reply }, { abortSignal: signal });
  return result(
    `Answered task ${id}`,
    [
      answered.data.idempotent && "That question was already answered.",
      `The task is working again. Call lusor_agent with id "${id}" to wait for its result.`,
    ],
    { id, status: "processing", finished: false } satisfies AgentData,
  );
}

async function sendTurn(
  client: LusorClient,
  turn: Record<string, unknown>,
  target: { url?: string; id?: string; device?: string; fresh_launch?: boolean },
  formats: string[] | undefined,
  signal: AbortSignal | undefined,
): Promise<StartedTask> {
  const body = target.id
    ? { ...turn, ...defined({ formats }) }
    : { ...turn, ...defined({ url: target.url, formats, device: target.device, freshLaunch: target.fresh_launch }) };
  const path = target.id ? `/v1/interact/${encodeURIComponent(target.id)}` : "/v1/interact";
  const started = await sendJson(client, "POST", path, body, signal);
  if (!isRecord(started) || typeof started.id !== "string") throw new Error("The turn was sent but no task id came back. Do not send it again.");
  return { id: started.id, liveViewUrl: typeof started.liveViewUrl === "string" ? started.liveViewUrl : undefined };
}

function phoneLine(phone: Lusor.Device): string {
  const kind = phone.tier === "cloud_managed" ? "Lusor Phone" : phone.tier === "byod" ? "own phone" : undefined;
  const facts = [phone.platform, kind, phone.connected ? "connected" : "offline"].filter(Boolean);
  return `${phone.name ?? "(unnamed)"} · id ${phone.id} · ${facts.join(" · ")}`;
}

function cloudPhoneData(phone: Lusor.Device): PhoneData {
  return {
    id: phone.id,
    mode: "cloud",
    connected: phone.connected,
    state: phone.connected ? "connected" : "offline",
    name: phone.name ?? undefined,
    platform: phone.platform,
    tier: phone.tier ?? undefined,
    osVersion: phone.androidVersion ?? undefined,
    appVersion: phone.appVersion ?? undefined,
    pairedAt: phone.pairedAt,
  };
}

function phoneResult(phone: Lusor.Device): ToolResult {
  return result(
    phoneLine(phone),
    [
      `paired: ${phone.pairedAt}`,
      phone.androidVersion && `Android version: ${phone.androidVersion}`,
      phone.appVersion && `app version: ${phone.appVersion}`,
    ],
    { action: "get", phone: cloudPhoneData(phone) } satisfies DevicesData,
  );
}

function occupancyResult(deviceId: string, occupancy: Lusor.DeviceOccupancy): ToolResult {
  const active = occupancy.active;
  const source = active ? (active.source.label ?? active.source.kind ?? undefined) : undefined;
  return result(
    active ? `Phone ${deviceId} is running task ${active.sessionId}` : `Phone ${deviceId} is free`,
    [
      active && `started: ${active.startedAt ?? "unknown"} · source: ${source ?? "unknown"}${active.agentName ? ` · agent: ${active.agentName}` : ""}`,
      occupancy.queue.length > 0 && `queued: ${occupancy.queue.map((item) => `${item.sessionId} (${item.agentName})`).join(", ")}`,
    ],
    {
      action: "occupancy",
      deviceId,
      free: !active,
      active: active
        ? { taskId: active.sessionId, startedAt: active.startedAt ?? undefined, source, agentName: active.agentName ?? undefined }
        : undefined,
      queue: occupancy.queue.map((item) => ({ taskId: item.sessionId, agentName: item.agentName, queuedAt: item.queuedAt })),
    } satisfies DevicesData,
  );
}

async function latestQuestion(client: LusorClient, id: string, signal: AbortSignal | undefined) {
  const events = await client.session(id).events({}, { abortSignal: signal });
  return events.data.filter((event) => event.type === "hitl_requested").at(-1)?.data ?? undefined;
}

async function agentResult(
  client: LusorClient,
  id: string,
  status: Lusor.AgentTaskStatus,
  finished: boolean,
  signal: AbortSignal | undefined,
): Promise<ToolResult> {
  const summary = !finished
    ? `Task ${id} is still running`
    : status.status === "awaiting_human"
      ? `Task ${id} is waiting for an answer`
      : `Task ${id} ${status.status}`;
  let question: string[] = [];
  let asking: AgentData["question"];
  if (status.status === "awaiting_human") {
    const asked = await latestQuestion(client, id, signal).catch(() => undefined);
    const options = Array.isArray(asked?.options) ? asked.options.map(String) : [];
    const secret = SECRET_QUESTIONS.has(String(asked?.kind));
    question = [
      `question: ${asked?.question ?? "(could not be read; check the task again)"}`,
      options.length > 0 ? `options: ${options.join(" | ")}` : "",
      secret
        ? "It asks for a password or code: the user enters it in the Lusor app."
        : `Answer with lusor_agent action "reply", id "${id}" and the user's answer.`,
    ];
    asking = {
      text: asked?.question == null ? undefined : String(asked.question),
      options: options.length > 0 ? options : undefined,
      kind: asked?.kind == null ? undefined : String(asked.kind),
      secret,
    };
  }
  const answer = status.data === undefined || status.data === null ? undefined : `answer:\n${json(status.data, LIMITS.output)}`;
  return {
    ...result(
      summary,
      [
        answer,
        status.error && `error: ${status.error}`,
        status.stopReason && `stopped: ${status.stopReason}`,
        credits(status.creditsUsed),
        ...question,
        !finished && `Call lusor_agent with id "${id}" to keep waiting. Do not start it again.`,
        !finished && status.liveViewUrl && `live view: ${status.liveViewUrl}`,
        status.recordingUrl && `recording: ${status.recordingUrl}`,
      ],
      {
        id,
        status: status.status,
        finished,
        output: status.data ?? undefined,
        error: status.error ?? undefined,
        stopReason: status.stopReason,
        creditsUsed: status.creditsUsed,
        liveViewUrl: status.liveViewUrl,
        recordingUrl: status.recordingUrl || undefined,
        question: asking,
      } satisfies AgentData,
    ),
    ...(status.status === "failed" || status.status === "cancelled" ? { isError: true } : {}),
  };
}

interface InteractTurn {
  status: Lusor.InteractStatus["status"];
  body: Lusor.InteractStatus;
  directOutput: boolean;
}

async function readInteractTurn(client: LusorClient, id: string, signal: AbortSignal): Promise<InteractTurn> {
  const { data, rawResponse } = await client.getInteractStatus(id, { abortSignal: signal }).withRawResponse();
  const outputKind = rawResponse.headers.get("x-lusor-interact-output-kind");
  return { status: data.status, body: data, directOutput: outputKind?.trim().toLowerCase() === "direct" };
}

interface StaleRefInfo {
  index: number;
  ref?: string;
  expectedSeq?: number;
  currentSeq?: number;
  hasFreshScreen: boolean;
  priorActionsRan: boolean;
}

function findStaleRef(data: unknown): StaleRefInfo | undefined {
  const isBatch = Array.isArray(data);
  const items = isBatch ? data : [data];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (!isRecord(item) || item.code !== "stale_ref") continue;
    const screen = isRecord(item.screen) ? item.screen : undefined;
    const currentSeq =
      typeof item.currentSeq === "number" ? item.currentSeq : typeof screen?.seq === "number" ? screen.seq : undefined;
    return {
      index,
      ref: typeof item.ref === "string" ? item.ref : undefined,
      expectedSeq: typeof item.expectedSeq === "number" ? item.expectedSeq : undefined,
      currentSeq,
      hasFreshScreen:
        screen !== undefined
        && Array.isArray(screen.elements)
        && screen.elements.some((el) => isRecord(el) && typeof el.ref === "string" && el.ref.length > 0),
      priorActionsRan: isBatch && index > 0,
    };
  }
  return undefined;
}

function formatInteractOutput(
  output: { text: string; textValue: unknown },
  staleRef: StaleRefInfo | undefined,
  outputLimit: number,
): { text: string; freshRefsVisible: boolean } {
  if (!staleRef) {
    return { text: clip(output.text, outputLimit), freshRefsVisible: false };
  }
  if (output.text.length <= outputLimit) {
    return { text: output.text, freshRefsVisible: staleRef.hasFreshScreen };
  }
  if (Array.isArray(output.textValue) && staleRef.index < output.textValue.length) {
    const staleItem = output.textValue[staleRef.index];
    const staleText = JSON.stringify(staleItem);
    if (staleRef.index > 0) {
      const note = `Earlier direct actions (${staleRef.index}) omitted to keep stale_ref recovery within output limit.`;
      const prioritized = `${note}\n${staleText}`;
      if (prioritized.length <= outputLimit) {
        return { text: prioritized, freshRefsVisible: staleRef.hasFreshScreen };
      }
      if (staleText.length <= outputLimit) {
        return { text: staleText, freshRefsVisible: staleRef.hasFreshScreen };
      }
      return { text: clip(prioritized, outputLimit), freshRefsVisible: false };
    }
    if (output.textValue.length > 1 && staleText.length <= outputLimit) {
      return { text: staleText, freshRefsVisible: staleRef.hasFreshScreen };
    }
  }
  return { text: clip(output.text, outputLimit), freshRefsVisible: false };
}

export async function interactResult(
  id: string,
  status: Lusor.InteractStatus | Static<typeof LocalTurn>,
  finished: boolean,
  directOutput: boolean,
  signal: AbortSignal | undefined,
  local = false,
): Promise<ToolResult> {
  const images: ImageContent[] = [];
  const output = typeof status.output === "string" ? await withoutPictures(status.output, images, directOutput, signal, local) : undefined;
  const staleRef = status.status === "failed" ? findStaleRef(output?.data) : undefined;
  const document = status.data;
  const { line: screenshot, ...shot } = await showScreenshot(document?.screenshot, images, signal, local);
  const next = `Next turn: lusor_interact with id "${id}" and a prompt, code or direct. End it with id "${id}" and stop: true.`;
  const summary = !finished
    ? `Interact ${id} is still ${status.status}`
    : staleRef
      ? `Interact ${id} failed (stale_ref${staleRef.currentSeq !== undefined ? `, current seq ${staleRef.currentSeq}` : ""})`
      : `Interact ${id} ${status.status}`;
  const outputLimit = staleRef?.hasFreshScreen ? LIMITS.markdown : LIMITS.output;
  const formattedOutput = output ? formatInteractOutput(output, staleRef, outputLimit) : undefined;
  const freshRefsVisible = Boolean(staleRef && formattedOutput?.freshRefsVisible);
  const staleRefLead = staleRef?.priorActionsRan
    ? "stale_ref: the stale action did not tap or type (earlier actions in this direct list already ran)."
    : "stale_ref: nothing was tapped or typed.";
  const staleRefHint = staleRef
    ? freshRefsVisible
      ? `${staleRefLead} Retry with a ref${staleRef.currentSeq !== undefined ? ` and seq ${staleRef.currentSeq}` : ""} from the fresh screen in output.`
      : staleRef.hasFreshScreen
        ? `${staleRefLead} The fresh screen did not fit in output; read the screen again with {type:"state"} and retry.`
        : `${staleRefLead} Read the screen again with {type:"state"} and retry.`
    : undefined;
  return {
    ...result(
      summary,
      [
        staleRefHint,
        formattedOutput && `output:\n${formattedOutput.text}`,
        status.error && `error: ${status.error}`,
        credits(status.creditsUsed),
        screenshot,
        document?.json ? `json:\n${json(document.json)}` : undefined,
        document?.markdown && `markdown:\n${clip(document.markdown, LIMITS.markdown)}`,
        finished ? next : `Call lusor_interact with id "${id}" to keep waiting. Do not send the turn again.`,
      ],
      {
        id,
        status: status.status,
        finished,
        output: output?.data,
        error: status.error ?? undefined,
        creditsUsed: status.creditsUsed,
        markdown: document?.markdown,
        json: document?.json,
        ...shot,
        screenshots: links(document?.screenshots),
        recordingUrl: status.recordingUrl || undefined,
      } satisfies InteractData,
      images,
    ),
    ...(status.status === "failed" ? { isError: true } : {}),
  };
}

type Stripped = [text: unknown, data: unknown];

async function withoutPictures(
  output: string,
  images: ImageContent[],
  directOutput: boolean,
  signal: AbortSignal | undefined,
  local: boolean,
): Promise<{ text: string; textValue: unknown; data: unknown }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return { text: output, textValue: output, data: output };
  }
  const directResults = new Set<unknown>(directOutput ? (Array.isArray(parsed) ? parsed : [parsed]) : []);
  const picture = async (value: string, link: boolean): Promise<Stripped> => {
    if (!link && !isPicture(value)) return [value, value];
    const attached = await attach(value, images, signal, local);
    if (isPicture(value)) {
      const note = attached ? "(attached below)" : "(picture omitted)";
      return [note, note];
    }
    return [attached ? (local ? `${value} (attached below)` : "(attached below)") : value, value];
  };
  const strip = async (value: unknown): Promise<Stripped> => {
    if (typeof value === "string") return picture(value, false);
    if (Array.isArray(value)) {
      const items: Stripped[] = [];
      for (const item of value) items.push(await strip(item));
      return [items.map(([text]) => text), items.map(([, data]) => data)];
    }
    if (isRecord(value)) {
      const screenshotResult = directResults.has(value) && value.type === "screenshot";
      const entries: [string, Stripped][] = [];
      for (const [name, item] of Object.entries(value)) {
        const link = screenshotResult && name === "screenshot" && typeof item === "string";
        entries.push([name, link ? await picture(item, true) : await strip(item)]);
      }
      return [Object.fromEntries(entries.map(([name, [text]]) => [name, text])), Object.fromEntries(entries.map(([name, [, data]]) => [name, data]))];
    }
    return [value, value];
  };
  const [textValue, data] = await strip(parsed);
  return { text: JSON.stringify(textValue), textValue, data };
}
