import {
  arr,
  bool,
  bytes,
  described,
  int,
  type JsonValue,
  lit,
  map,
  method,
  nul,
  num,
  obj,
  oneOf,
  opt,
  Server,
  SessionId,
  str,
  ThingId,
  union,
  unsafe,
  WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MAX_LIVE_FRAME_BYTES } from "./live-tracker.ts";
import { lusorPlugin } from "./plugin.ts";

const ModeSchema = oneOf("local", "cloud");
const DeviceActionSchema = oneOf("list", "get", "occupancy");
const AgentActionSchema = oneOf("start", "status", "reply", "stop");
const AccountActionSchema = oneOf(
  "balance",
  "connect_phone",
  "catalog",
  "installs",
  "install_app",
  "add_phone",
  "remove_phone",
  "wipe_phone",
);
const PressKeySchema = oneOf(
  "Enter",
  "Backspace",
  "Tab",
  "Escape",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Search",
);

const WaitSecondsSchema = described(
  int({ min: 0, max: 600 }),
  "Seconds to wait for the result (default 60, at most 600). The task keeps running after the wait ends; check it again with its id.",
);

const DeviceParamSchema = described(
  str({ min: 1, max: 255 }),
  "Phone id from devices. Needed only when several phones are available. In local mode, an adb serial or WebDriverAgent URL.",
);

const ModeParamSchema = described(
  ModeSchema,
  'Execution mode: "local" runs the lusor CLI on this computer (Android over Wi-Fi, USB, or emulator; iPhone over isolated tunnel WDA, USB iproxy, or Simulator); "cloud" uses the Lusor Cloud API. Defaults to local when wda_url, a local- id, or a URL device is passed, or when LUSOR_API_KEY is unset.',
);

const CloudOnlyModeParamSchema = described(
  ModeSchema,
  'Cloud only: this tool runs on Lusor Cloud and rejects mode "local".',
);

const WdaUrlParamSchema = described(
  str({ min: 1, max: 2048 }),
  "Local mode: WebDriverAgent runner URL for an iPhone or iOS Simulator, such as http://127.0.0.1:8100.",
);

const DirectSelectorSchema = obj({
  text: opt(described(str({ min: 1, max: 2048 }), "Visible text of the element.")),
  desc: opt(described(str({ min: 1, max: 2048 }), "Accessibility label or content description.")),
  res: opt(described(str({ min: 1, max: 2048 }), "Android resource id or iOS accessibility identifier.")),
  describe: opt(described(str({ min: 1, max: 2048 }), "Visual description where visual grounding is available.")),
  index: opt(described(int({ min: 0 }), "Optional 0-based match index when multiple elements share the selector.")),
});

export const DirectActionSchema = union([
  obj({
    type: lit("tap"),
    ref: described(str({ min: 1, max: 128 }), 'Generational snapshot ref from state, such as "e0", "@e0", or "s1:e0".'),
    seq: opt(described(int({ min: 0 }), "Expected snapshot sequence number.")),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("tap"),
    text: described(str({ min: 1, max: 2048 }), "Visible text of the element to tap."),
    index: opt(described(int({ min: 0 }), "Optional 0-based match index.")),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("tap"),
    desc: described(str({ min: 1, max: 2048 }), "Accessibility label or content description to tap."),
    index: opt(described(int({ min: 0 }), "Optional 0-based match index.")),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("tap"),
    res: described(str({ min: 1, max: 2048 }), "Android resource id or iOS accessibility identifier to tap."),
    index: opt(described(int({ min: 0 }), "Optional 0-based match index.")),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("tap"),
    describe: described(str({ min: 1, max: 2048 }), "Visual description of the control to tap."),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("tap"),
    x: num({ min: 0 }),
    y: num({ min: 0 }),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("fill"),
    ref: described(str({ min: 1, max: 128 }), 'Generational snapshot ref from state, such as "e0", "@e0", or "s1:e0".'),
    seq: opt(described(int({ min: 0 }), "Expected snapshot sequence number.")),
    text: str({ min: 1, max: 8192 }),
    clear: opt(bool()),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("fill"),
    selector: DirectSelectorSchema,
    text: str({ min: 1, max: 8192 }),
    clear: opt(bool()),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("swipe"),
    startX: num({ min: 0 }),
    startY: num({ min: 0 }),
    endX: num({ min: 0 }),
    endY: num({ min: 0 }),
    durationMs: opt(int({ min: 1, max: 60_000 })),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("type"),
    text: str({ min: 1, max: 8192 }),
    clear: opt(bool()),
    stealth: opt(bool()),
  }),
  obj({
    type: lit("key"),
    key: PressKeySchema,
  }),
  obj({
    type: lit("key"),
    keyCode: int({ min: 0, max: 2000 }),
  }),
  obj({
    type: lit("openApp"),
    app: str({ min: 1, max: 255 }),
    activity: opt(str({ min: 1, max: 255 })),
  }),
  obj({
    type: lit("stopApp"),
    app: str({ min: 1, max: 255 }),
  }),
  obj({
    type: lit("wait"),
    ms: int({ min: 1, max: 30_000 }),
  }),
  obj({
    type: lit("setClipboard"),
    text: str({ max: 65_536 }),
  }),
  obj({
    type: lit("openUrl"),
    url: opt(str({ min: 1, max: 2048 })),
    app: opt(str({ min: 1, max: 255 })),
    action: opt(str({ min: 1, max: 255 })),
    extras: opt(map(union([str({ max: 1024 }), num(), bool()]))),
  }),
  obj({
    type: oneOf("state", "back", "home", "recent", "clear", "screenshot"),
  }),
]);

export const DevicesArgs = obj({
  action: opt(described(DeviceActionSchema, 'list (default), get, or occupancy.')),
  device_id: opt(described(str({ min: 1, max: 255 }), "The phone id, required for get and occupancy.")),
  mode: opt(ModeParamSchema),
  wda_url: opt(WdaUrlParamSchema),
});

const PhoneSchema = obj({
  id: str(),
  mode: ModeSchema,
  connected: bool(),
  state: opt(str()),
  nextStep: opt(str()),
  name: opt(str()),
  platform: opt(str()),
  tier: opt(str()),
  model: opt(str()),
  osVersion: opt(str()),
  appVersion: opt(str()),
  udid: opt(str()),
  wdaUrl: opt(str()),
  pairedAt: opt(str()),
});

export const DevicesResult = obj({
  summary: str(),
  action: DeviceActionSchema,
  phones: opt(arr(PhoneSchema)),
  cloudError: opt(str()),
  localError: opt(str()),
  phone: opt(PhoneSchema),
  deviceId: opt(str()),
  free: opt(bool()),
  active: opt(
    obj({
      taskId: str(),
      startedAt: opt(str()),
      source: opt(str()),
      agentName: opt(str()),
    }),
  ),
  queue: opt(
    arr(
      obj({
        taskId: str(),
        agentName: str(),
        queuedAt: str(),
      }),
    ),
  ),
});

export const InteractArgs = obj({
  url: opt(described(str({ min: 1, max: 2048 }), "App address to open first, app://<app>/<path>, or an https page on Android.")),
  id: opt(described(str({ min: 1, max: 255 }), "Task id from an earlier interact, scrape, or agent call.")),
  prompt: opt(described(str({ min: 1, max: 16_384 }), "What to do on the screen, in plain words.")),
  code: opt(
    described(
      str({ min: 1, max: 65_536 }),
      'JavaScript run with phone: await phone.snapshot(), phone.tap({ ref, seq? }), phone.longTap(target), phone.type(target, text), phone.press(key), phone.scroll(direction), phone.open(appOrUrl), phone.wait(target), phone.text(target), phone.visible(target), phone.count(target), with targets { ref, seq? }, { text | desc | res, index? }, or { describe } ({ x, y } coordinates apply to phone.tap and phone.longTap only).',
    ),
  ),
  direct: opt(
    described(
      arr(DirectActionSchema, { min: 1, max: 100 }),
      'Direct actions run in order with 0-based targeting: {type:"state"} returns seq and e0..eN refs; tap and fill accept {ref, seq?}, 0-based {text|desc|res, index?}, {describe}, or {x, y}.',
    ),
  ),
  formats: opt(described(arr(oneOf("markdown", "screenshot")), "Also read the screen the turn ends on.")),
  device: opt(DeviceParamSchema),
  fresh_launch: opt(described(bool(), "With url: stop the app and launch it cold first.")),
  stop: opt(described(bool(), "With id: end the task and free the phone.")),
  wait_seconds: opt(WaitSecondsSchema),
  mode: opt(ModeParamSchema),
  wda_url: opt(WdaUrlParamSchema),
});

export const InteractResult = obj({
  summary: str(),
  id: str(),
  status: str(),
  finished: bool(),
  error: opt(str()),
  creditsUsed: opt(num()),
  liveViewUrl: opt(str()),
  output: opt(unsafe<JsonValue>()),
  markdown: opt(str()),
  json: opt(unsafe<JsonValue>()),
  screenshot: opt(str()),
  screenshots: opt(arr(str())),
  recordingUrl: opt(str()),
  sessionSeconds: opt(num()),
});

export const AgentArgs = obj({
  action: opt(described(AgentActionSchema, "start (default with prompt), status (default with id), reply, or stop.")),
  prompt: opt(described(str({ min: 1, max: 16_384 }), "Self-contained task in plain words.")),
  schema: opt(described(map(unsafe<JsonValue>()), "JSON Schema the final answer must satisfy.")),
  device: opt(DeviceParamSchema),
  max_credits: opt(described(num({ min: 0.0001 }), "Maximum credits the task may spend.")),
  id: opt(described(str({ min: 1, max: 255 }), "Task id from an earlier agent call.")),
  reply: opt(described(str({ min: 1, max: 8192 }), "For reply: the answer to the task's non-secret question.")),
  wait_seconds: opt(WaitSecondsSchema),
  mode: opt(ModeParamSchema),
  wda_url: opt(WdaUrlParamSchema),
});

export const AgentResult = obj({
  summary: str(),
  id: str(),
  status: str(),
  finished: bool(),
  error: opt(str()),
  creditsUsed: opt(num()),
  liveViewUrl: opt(str()),
  output: opt(unsafe<JsonValue>()),
  stopReason: opt(str()),
  recordingUrl: opt(str()),
  question: opt(
    obj({
      text: opt(str()),
      options: opt(arr(str())),
      kind: opt(str()),
      secret: bool(),
    }),
  ),
});

export const ScrapeArgs = obj({
  url: opt(described(str({ min: 1, max: 2048 }), "App address app://<app>/<path>, or an https web page on Android.")),
  formats: opt(described(arr(oneOf("markdown", "json", "screenshot")), "Defaults to markdown, or json when schema is given.")),
  schema: opt(described(map(unsafe<JsonValue>()), "JSON Schema of fields to extract from the screen. Implies json format.")),
  device: opt(DeviceParamSchema),
  max_screens: opt(described(int({ min: 1, max: 50 }), "Maximum screens to read while scrolling (default 10).")),
  fresh_launch: opt(described(bool(), "Stop the app and launch it cold before following the address.")),
  read: opt(described(oneOf("hybrid", "screen"), "Screen reading mode: hybrid (default) or screen.")),
  wait_seconds: opt(WaitSecondsSchema),
  id: opt(described(str({ min: 1, max: 255 }), "Scrape id from an earlier scrape call.")),
  mode: opt(ModeParamSchema),
  wda_url: opt(WdaUrlParamSchema),
});

export const ScrapeResult = obj({
  summary: str(),
  id: str(),
  status: str(),
  finished: bool(),
  error: opt(str()),
  creditsUsed: opt(num()),
  liveViewUrl: opt(str()),
  url: opt(str()),
  title: opt(str()),
  markdown: opt(str()),
  json: opt(unsafe<JsonValue>()),
  screenshot: opt(str()),
  screenshots: opt(arr(str())),
  screensRead: opt(num()),
  reachedEnd: opt(bool()),
  unverified: opt(arr(str())),
});

export const CrawlArgs = obj({
  url: opt(described(str({ min: 1, max: 2048 }), "Start app address, app://<app>/<path>.")),
  limit: opt(described(int({ min: 1 }), "Maximum pages to return including the start page (default 10).")),
  max_depth: opt(described(int({ min: 0 }), "Maximum navigation depth from the start page (default 2).")),
  include_paths: opt(described(arr(str({ min: 1, max: 512 })), "Regular expressions matching paths to include (cloud only).")),
  exclude_paths: opt(described(arr(str({ min: 1, max: 512 })), "Regular expressions matching paths to exclude (cloud only).")),
  device: opt(DeviceParamSchema),
  wait_seconds: opt(WaitSecondsSchema),
  id: opt(described(str({ min: 1, max: 255 }), "Crawl id from an earlier crawl call.")),
  offset: opt(described(int({ min: 0 }), "With id: 0-based page offset to page through results.")),
  mode: opt(ModeParamSchema),
  wda_url: opt(WdaUrlParamSchema),
});

export const CrawlResult = obj({
  summary: str(),
  id: str(),
  status: str(),
  finished: bool(),
  error: opt(str()),
  creditsUsed: opt(num()),
  liveViewUrl: opt(str()),
  completed: opt(num()),
  total: opt(num()),
  pages: opt(
    arr(
      obj({
        url: str(),
        title: opt(str()),
        depth: num(),
        screensRead: num(),
        reachedEnd: bool(),
        handle: opt(str()),
        markdown: opt(str()),
        warning: opt(str()),
      }),
    ),
  ),
  offset: opt(num()),
  nextOffset: opt(num()),
  totalPages: opt(num()),
  stoppedAt: opt(
    obj({
      url: str(),
      handle: opt(str()),
    }),
  ),
});

export const MapArgs = obj({
  url: described(str({ min: 1, max: 2048 }), "App address app://<app>, or a subpath to filter under."),
  search: opt(described(str({ min: 1, max: 255 }), "Keep only addresses matching these words.")),
  limit: opt(described(int({ min: 1, max: 500 }), "Maximum addresses to return.")),
  mode: opt(CloudOnlyModeParamSchema),
});

export const MapResult = obj({
  summary: str(),
  url: str(),
  links: arr(obj({ url: str(), title: opt(str()) })),
  coverage: obj({ recorded: num(), base: num() }),
  message: opt(str()),
});

export const SearchArgs = obj({
  query: opt(described(str({ min: 1, max: 200 }), "Search query to enter in the video app.")),
  app: opt(described(str({ min: 1, max: 64 }), "Video app to search: tiktok, instagram, or youtube.")),
  limit: opt(described(int({ min: 1, max: 50 }), "Maximum videos to watch (default 10).")),
  device: opt(DeviceParamSchema),
  wait_seconds: opt(WaitSecondsSchema),
  id: opt(described(str({ min: 1, max: 255 }), "Search id from an earlier search call.")),
  mode: opt(CloudOnlyModeParamSchema),
});

export const SearchResult = obj({
  summary: str(),
  id: str(),
  status: str(),
  finished: bool(),
  error: opt(str()),
  creditsUsed: opt(num()),
  liveViewUrl: opt(str()),
  videos: opt(
    arr(
      obj({
        handle: opt(str()),
        caption: opt(str()),
        likes: opt(str()),
        comments: opt(str()),
        scenes: opt(arr(str())),
        answer: opt(str()),
      }),
    ),
  ),
  warning: opt(str()),
  recordingUrl: opt(str()),
});

export const AccountArgs = obj({
  action: described(
    AccountActionSchema,
    "balance, connect_phone, catalog, installs, install_app, or dashboard handoff for add_phone, remove_phone, and wipe_phone.",
  ),
  platform: opt(described(oneOf("iphone", "android"), "For connect_phone: iphone or android.")),
  device_id: opt(described(str({ min: 1, max: 255 }), "Phone id for installs or install_app.")),
  app_id: opt(described(str({ min: 1, max: 255 }), 'For install_app: package id or display name such as "Instagram".')),
  search: opt(described(str({ min: 1, max: 255 }), "For catalog: filter apps by name, package, developer, or category.")),
  mode: opt(CloudOnlyModeParamSchema),
});

export const AccountResult = obj({
  summary: str(),
  action: AccountActionSchema,
  workspaceId: opt(str()),
  workspaceName: opt(str()),
  plan: opt(str()),
  creditsRemaining: opt(num()),
  platform: opt(str()),
  link: opt(str()),
  guide: opt(str()),
  needs: opt(arr(str())),
  steps: opt(arr(str())),
  apps: opt(
    arr(
      obj({
        package: str(),
        name: str(),
        developer: opt(str()),
        category: opt(str()),
        version: opt(str()),
      }),
    ),
  ),
  deviceId: opt(str()),
  installs: opt(
    arr(
      obj({
        package: str(),
        status: str(),
        error: opt(str()),
        updatedAt: str(),
      }),
    ),
  ),
  applied: opt(bool()),
});

export const CloudConfigSourceSchema = oneOf("saved", "shell", "env", "none");

export const CloudConfigState = obj({
  configured: bool(),
  source: CloudConfigSourceSchema,
  baseUrl: str(),
});

export const SaveCloudConfigArgs = obj({
  apiKey: opt(str({ max: 8192 })),
  baseUrl: opt(str({ max: 2048 })),
});

export const LusorCloudConfig = lusorPlugin.remote("cloud-settings", {
  version: 1,
  params: { workspace: WorkspaceId, thing: ThingId },
  hostAddress: () => Server(),
  admission: obj({}),
  state: {
    config: CloudConfigState,
  },
  methods: {
    saveConfig: method(SaveCloudConfigArgs, CloudConfigState),
    clearApiKey: method(obj({}), CloudConfigState),
  },
  ticks: {
    edit: { gives: ["saveConfig", "clearApiKey"] },
  },
});

export const LusorService = lusorPlugin.remote("service", {
  version: 1,
  params: { thing: ThingId },
  hostAddress: () => Server(),
  admission: obj({ session: SessionId }),
  state: {},
  methods: {
    devices: method(DevicesArgs, DevicesResult),
    interact: method(InteractArgs, InteractResult),
    agent: method(AgentArgs, AgentResult),
    scrape: method(ScrapeArgs, ScrapeResult),
    crawl: method(CrawlArgs, CrawlResult),
    map: method(MapArgs, MapResult),
    search: method(SearchArgs, SearchResult),
    account: method(AccountArgs, AccountResult),
  },
});

export const LiveDeviceKindSchema = oneOf(
  "cloud",
  "emulator",
  "android_usb",
  "android_wifi",
  "ios_simulator",
  "ios_wda",
);

export const LiveDeviceRouteSchema = oneOf("cloud", "adb", "simctl", "wda");
export const LiveStreamStatusSchema = oneOf("idle", "connecting", "streaming", "error");
export const LiveTaskKindSchema = oneOf("agent", "interact", "scrape", "crawl", "search");
export const LiveImageMimeSchema = oneOf("image/png", "image/jpeg");
export const LiveNavKeySchema = oneOf("back", "home");

export const LiveDeviceSchema = obj({
  id: str(),
  name: str(),
  platform: oneOf("android", "ios"),
  mode: ModeSchema,
  kind: LiveDeviceKindSchema,
  route: LiveDeviceRouteSchema,
  connected: bool(),
  state: str(),
  detail: opt(str()),
  wdaUrl: opt(str()),
  udid: opt(str()),
});

export const LiveTaskSchema = obj({
  deviceId: union([str(), nul()]),
  taskId: str(),
  kind: LiveTaskKindSchema,
  status: str(),
  liveViewUrl: union([str(), nul()]),
  finished: bool(),
  updatedAt: num(),
});

export const LiveFrameMetaSchema = obj({
  seq: int({ min: 0 }),
  epoch: int({ min: 0 }),
  deviceId: str(),
  mime: LiveImageMimeSchema,
  width: int({ min: 1 }),
  height: int({ min: 1 }),
  byteLength: int({ min: 1 }),
  updatedAt: num(),
  geometrySeq: union([int({ min: 1 }), nul()]),
});

export const LiveFramePayloadSchema = obj({
  seq: int({ min: 0 }),
  epoch: int({ min: 0 }),
  deviceId: str(),
  mime: LiveImageMimeSchema,
  width: int({ min: 1 }),
  height: int({ min: 1 }),
  bytes: bytes({ max: MAX_LIVE_FRAME_BYTES }),
  geometrySeq: union([int({ min: 1 }), nul()]),
});

export const LiveViewStateSchema = obj({
  canControl: bool(),
  cloudTapReady: bool(),
  devices: arr(LiveDeviceSchema),
  cloudError: union([str(), nul()]),
  localError: union([str(), nul()]),
  selectedDeviceId: union([str(), nul()]),
  selectedRoute: union([LiveDeviceRouteSchema, nul()]),
  streamEpoch: int({ min: 0 }),
  streamStatus: LiveStreamStatusSchema,
  streamError: union([str(), nul()]),
  task: union([LiveTaskSchema, nul()]),
  frame: union([LiveFrameMetaSchema, nul()]),
});

export const LusorLiveView = lusorPlugin.remote(
  "live-view-session",
  {
    version: 1,
    params: { session: SessionId },
    hostAddress: () => Server(),
    admission: obj({ thing: ThingId, canControl: bool() }),
    state: {
      live: LiveViewStateSchema,
    },
    methods: {
      refreshDevices: method(obj({}), arr(LiveDeviceSchema)),
      readFrame: method(obj({ seq: int({ min: 0 }), epoch: int({ min: 0 }) }), union([LiveFramePayloadSchema, nul()])),
      startStream: method(obj({ deviceId: str({ min: 1, max: 512 }) }), LiveViewStateSchema),
      stopStream: method(obj({}), LiveViewStateSchema),
      refreshScreenshot: method(obj({ deviceId: str({ min: 1, max: 512 }) }), LiveViewStateSchema),
      tap: method(
        obj({
          deviceId: str({ min: 1, max: 512 }),
          epoch: int({ min: 0 }),
          x: num({ min: 0, max: 1 }),
          y: num({ min: 0, max: 1 }),
          frameSeq: opt(int({ min: 0 })),
          geometrySeq: opt(int({ min: 1 })),
        }),
        obj({ ok: bool() }),
      ),
      key: method(
        obj({
          deviceId: str({ min: 1, max: 512 }),
          epoch: int({ min: 0 }),
          key: LiveNavKeySchema,
        }),
        obj({ ok: bool() }),
      ),
      stopTask: method(obj({ taskId: str({ min: 1, max: 255 }) }), obj({ ok: bool(), status: str() })),
    },
    ticks: {
      control: { gives: ["startStream", "stopStream", "refreshScreenshot", "tap", "key", "stopTask"] },
    },
  },
  { linger: false },
);
