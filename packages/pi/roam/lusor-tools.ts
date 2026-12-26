import { forbidden, idOf, type JsonObject } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, type CodeModeReply, defineTool, type Holding } from "@earendil-works/pi-roam/v1/worker/harness";
import { type LusorToolsId, LusorToolsKind } from "./contract.ts";
import {
  AccountArgs,
  AccountResult,
  AgentArgs,
  AgentResult,
  CrawlArgs,
  CrawlResult,
  DevicesArgs,
  DevicesResult,
  InteractArgs,
  InteractResult,
  LusorService,
  MapArgs,
  MapResult,
  ScrapeArgs,
  ScrapeResult,
  SearchArgs,
  SearchResult,
} from "./own.ts";
import {
  LUSOR_ACCOUNT,
  LUSOR_AGENT,
  LUSOR_CRAWL,
  LUSOR_DEVICES,
  LUSOR_INTERACT,
  LUSOR_MAP,
  LUSOR_SCRAPE,
  LUSOR_SEARCH,
} from "./tool-names.ts";

export const LUSOR_DESCRIPTION =
  "Control real iPhones and Android phones and extract mobile app data locally or through Lusor Cloud.";

// INVARIANT: Keep LUSOR_INSTRUCTIONS under 400 characters (Pi Roam code mode drops longer namespace instructions).
export const LUSOR_INSTRUCTIONS =
  "Start with devices({ action: 'list' }). Local uses mode: 'local' with device or wda_url; cloud uses Pi Roam Settings key or LUSOR_API_KEY. " +
  "interact uses 0-based refs ({ ref: 'e0', seq }), selectors ({ text|desc|res, index? }), { describe }, or { x, y }. " +
  "Poll by id. Phone purchases, removal, and wipes happen in https://app.lusor.ai/devices.";

export type Held = { readonly value: Holding | undefined | null };

function inEffect(held: Held): LusorToolsId {
  const nearest = held.value?.things.get(LusorToolsKind.name)?.at(-1);
  const thing = nearest === undefined ? undefined : idOf(LusorToolsKind, nearest);
  if (thing === undefined) throw forbidden("lusor: no Lusor tools thing is in effect here");
  return thing;
}

function taskReply<const T extends { readonly summary: string; readonly status: string } & JsonObject>(
  value: T,
): CodeModeReply<T> {
  const output = [{ type: "text" as const, text: value.summary }];
  if (value.status === "failed" || value.status === "cancelled") {
    return { output, structuredOutput: value, isError: true };
  }
  return { output, structuredOutput: value };
}

export function lusorTools(held: Held) {
  return [
    devicesTool(held),
    interactTool(held),
    agentToolDef(held),
    scrapeTool(held),
    crawlTool(held),
    mapTool(held),
    searchTool(held),
    accountTool(held),
  ];
}

function devicesTool(held: Held) {
  return defineTool({
    name: LUSOR_DEVICES,
    description:
      'List Lusor Cloud phones and local phones on this computer (Android over Wi-Fi, USB, or emulators via adb; iPhones and iOS Simulators via WebDriverAgent), inspect one phone ("get"), or read cloud task occupancy ("occupancy").',
    parameters: DevicesArgs,
    structuredOutputSchema: DevicesResult,
    replay: "safe",
    execute: async (args, _api, context) =>
      answered(await chord(async (ctx) => (await ctx.get(LusorService, { thing: inEffect(held) })).devices(args, ctx), context)),
  });
}

function interactTool(held: Held) {
  return defineTool({
    name: LUSOR_INTERACT,
    description:
      'Drive one phone screen turn by turn with prompt, code (phone.* scripts), or direct actions. A direct {type:"state"} action returns seq and e0..eN refs for 0-based tap and fill; stale_ref returns a fresh screen for one-turn recovery. Continue with id, or end with id and stop: true.',
    parameters: InteractArgs,
    structuredOutputSchema: InteractResult,
    execute: async (args, _api, context) =>
      taskReply(await chord(async (ctx) => (await ctx.get(LusorService, { thing: inEffect(held) })).interact(args, ctx), context)),
  });
}

function agentToolDef(held: Held) {
  return defineTool({
    name: LUSOR_AGENT,
    description:
      'Run the Lusor phone agent on a multi-step task in plain words ("start"), wait on a running task ("status"), answer a non-secret question ("reply"), or cancel it ("stop"). Never start the same task twice; pass id to keep waiting.',
    parameters: AgentArgs,
    structuredOutputSchema: AgentResult,
    execute: async (args, _api, context) =>
      taskReply(await chord(async (ctx) => (await ctx.get(LusorService, { thing: inEffect(held) })).agent(args, ctx), context)),
  });
}

function scrapeTool(held: Held) {
  return defineTool({
    name: LUSOR_SCRAPE,
    description:
      "Read one screen of a mobile app as markdown, structured JSON (with schema, cloud only), or a screenshot. Follows app://<app>/<path> mechanically and scrolls up to max_screens. Pass id to wait on a running cloud scrape.",
    parameters: ScrapeArgs,
    structuredOutputSchema: ScrapeResult,
    execute: async (args, _api, context) =>
      taskReply(await chord(async (ctx) => (await ctx.get(LusorService, { thing: inEffect(held) })).scrape(args, ctx), context)),
  });
}

function crawlTool(held: Held) {
  return defineTool({
    name: LUSOR_CRAWL,
    description:
      "Crawl multiple pages of an app starting from app://<app>/<path> within limit and max_depth. Read-only: avoids destructive or purchase controls. Pass id with offset to wait or page through results.",
    parameters: CrawlArgs,
    structuredOutputSchema: CrawlResult,
    execute: async (args, _api, context) =>
      taskReply(await chord(async (ctx) => (await ctx.get(LusorService, { thing: inEffect(held) })).crawl(args, ctx), context)),
  });
}

function mapTool(held: Held) {
  return defineTool({
    name: LUSOR_MAP,
    description:
      "List known app:// screen addresses for an app from recorded workspace runs and Lusor's base map. Cloud only; answers immediately without touching a phone.",
    parameters: MapArgs,
    structuredOutputSchema: MapResult,
    execute: async (args, _api, context) =>
      answered(await chord(async (ctx) => (await ctx.get(LusorService, { thing: inEffect(held) })).map(args, ctx), context)),
  });
}

function searchTool(held: Held) {
  return defineTool({
    name: LUSOR_SEARCH,
    description:
      "Search TikTok, Instagram, or YouTube on a Lusor Cloud phone and extract video metadata, captions, and scenes. Cloud only; pass id to continue waiting.",
    parameters: SearchArgs,
    structuredOutputSchema: SearchResult,
    execute: async (args, _api, context) =>
      taskReply(await chord(async (ctx) => (await ctx.get(LusorService, { thing: inEffect(held) })).search(args, ctx), context)),
  });
}

function accountTool(held: Held) {
  return defineTool({
    name: LUSOR_ACCOUNT,
    description:
      "Manage the Lusor Cloud workspace: check balance, get connect_phone steps, search catalog, inspect installs, or install_app on a Lusor Phone. Purchasing, removing, or wiping phones (add_phone, remove_phone, wipe_phone) happens in the Lusor web app (https://app.lusor.ai/devices).",
    parameters: AccountArgs,
    structuredOutputSchema: AccountResult,
    execute: async (args, _api, context) =>
      answered(await chord(async (ctx) => (await ctx.get(LusorService, { thing: inEffect(held) })).account(args, ctx), context)),
  });
}
