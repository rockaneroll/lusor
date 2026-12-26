# @lusor/sdk

TypeScript client for the [Lusor API](https://docs.lusor.ai). Turn mobile apps into agent-ready data. Scrape, crawl and interact with mobile app data on iOS and Android devices.

The client is generated from the Lusor OpenAPI specification, so every endpoint in the [API reference](https://docs.lusor.ai/api-reference/introduction) is available here with typed requests and responses.

## Install

```bash
npm install @lusor/sdk
```

Node 18.17+ (or any runtime with `fetch`).

## Authenticate

Create an API key in the Lusor app: open your workspace and choose **API keys** in the sidebar. Keep it on your server.

```ts
import { randomUUID } from "node:crypto";
import Lusor from "@lusor/sdk";

const lusor = new Lusor({ apiKey: process.env.LUSOR_API_KEY! });
```

The client is the package's default export. It is also
exported by name as `LusorClient`. The named `Lusor` export holds the API's
types and errors. Your default import already uses the name `Lusor`, so import
the named export under another name:

```ts
import Lusor, { Lusor as LusorApi } from "@lusor/sdk";

const lusor = new Lusor({ apiKey: process.env.LUSOR_API_KEY! });
const task: LusorApi.AgentTaskStatus = await lusor.agent({ prompt: "Open Settings" });
```

A key is bound to one workspace, so `workspaceId` is optional wherever it appears as a query or body field.

## Run a task

One call runs a task on a phone and returns its result:

```ts
const task = await lusor.agent({
  prompt: "Open Settings and tell me which Android version this phone runs.",
});
console.log(task.data, task.recordingUrl);
```

The workspace's only phone runs the task. When the workspace has more than
one, pass `device` with the phone's id:

```ts
const [phone] = await lusor.devices.list();
await lusor.agent({ prompt: "...", device: phone.id });
```

The result returns `success`, `status`, `data`
(the answer) and `expiresAt` (when the answer leaves your plan's history
window, or `null`), plus `recordingUrl` and, while the task runs,
`liveViewUrl`. Ask for an object your own schema describes, and read it from
`data`:

```ts
const task = await lusor.agent({
  prompt: "Open Settings → About and read the OS version and the model.",
  schema: {
    type: "object",
    properties: { version: { type: "string" }, model: { type: "string" } },
    required: ["version", "model"],
  },
});
console.log((task.data as { version: string }).version);
```

`agent()` starts the task, then reads `GET /v1/agent/{id}` every 2 seconds
while its `status` is `processing`, until the task ends (`completed`,
`failed`, `cancelled`) or stops to ask a question (`awaiting_human`). Start without waiting, and read it later, with
`startAgent()` and `getAgentStatus()`:

```ts
const { id } = await lusor.startAgent({ prompt: "Open Settings and tap About" });
const status = await lusor.getAgentStatus(id);
```

A task is a run: its id is the session id, so `lusor.session(id).get()`
and `lusor.session(id).recording()` describe the same run. One task holds
its phone for its duration. A task sent to a phone that is running another one
waits for it in the phone's queue and starts when the phone
frees; its result's `metadata.concurrencyLimited` and
`metadata.concurrencyQueueDurationMs` say it waited and for how long. A task
still waiting after 15 minutes fails with `queue_expired`, uncharged.

## Read a screen

`scrape` reads one page of an app: it opens the app, follows an `app://`
address to the page, scrolls it to its end and returns all of it as one
document. Nothing chooses where to go — the address says it, and a path the
screen does not carry fails the call with the step named, instead of reading a
different page.

```ts
const doc = await lusor.scrape("app://settings/general/about", {
  formats: ["markdown", "screenshot"],
});
console.log(doc.markdown, doc.metadata.title);
```

Formats: `markdown` (the page's text, each row once, top to bottom),
`screenshot` (the picture of the screen the address reached, a PNG: usually a
link valid for up to 24 hours, never past the scrape's stay in the task
history, otherwise the picture inline as a `data:image/png;base64,…` URL), and
`{type: "json", schema}` for fields read off the page:

```ts
const doc = await lusor.scrape("app://settings/general/about", {
  formats: [
    { type: "json", schema: { type: "object", properties: { version: { type: "string" } } } },
  ],
});
console.log(doc.json?.version);
```

`maxScreens` caps how far down the page is read (default 10); `maxScreens: 1`
reads only the screen the address reaches. `doc.metadata.screensRead` says how
many screens were read; `doc.metadata.sourceURL` is the address you passed and
`doc.metadata.url` the screen the read ended on. For a picture of every screen read, ask for
`{ type: "screenshot", fullPage: true }`: `doc.screenshots` holds one picture
per screen, top to bottom, in the same form as `screenshot`. Read the scrape
again with `getScrapeStatus(id)` for fresh links.

```ts
const doc = await lusor.scrape("app://settings/privacy-&-security", {
  formats: ["markdown", { type: "screenshot", fullPage: true }],
  maxScreens: 5,
});
console.log(doc.metadata.screensRead, doc.screenshots?.length);
```

The address's host is an app name (`settings`) or a package / bundle id
(`com.apple.Preferences`); the path is each screen's name in lowercase with
dashes. Start without waiting with `startScrape()`, and read a started scrape
with `getScrapeStatus(id)`.

On an Android phone, an `http://` or `https://` address opens in the phone's
browser and the page is read like any other. `app` chooses the app that opens
it, named the same way as an address's host; without it the page opens in
Chrome. A link an app owns opens in that app:

```ts
const doc = await lusor.scrape("https://www.amazon.com/dp/…", { app: "amazon" });
```

For an app other than Chrome, an app already in front is sent to the Home
screen first, and the page is read once the app comes back to the front for
this link. That shows the app took the link, not which page it chose to show:
an app that comes forward on its earlier screen is read as it is. An app that
doesn't open the link fails the call without reading anything, and an app the
phone doesn't have fails with `app_not_installed`. A `phone.open` call that fails
ends the script like any other error, and the turn is priced as a turn. Chrome reports the page's address after any
redirect as `metadata.url`; for any other app, `metadata.url` is the address
you passed.

## List an app's screens

`map` lists the screens of an app that are already known, as addresses
`scrape` can follow. It answers at once and never opens the app: the links come
from the screens your earlier runs passed through, plus a small base map Lusor
ships. Every `scrape` and `agent` run adds the screens it passes through.

```ts
const map = await lusor.map("app://settings", { search: "about" });
const doc = await lusor.scrape(map.links[0].url, { formats: ["markdown"] });
```

Each link is `{ url, title }`, the app's first screen first. `search` keeps the
links whose name or address contains its words, best match first, and `limit`
caps the list (default and most 5,000). A path keeps only the links under it:
`map("app://settings/general")`. `coverage` counts the links from your runs
(`recorded`) and from the base map (`base`), and `checkedAt` says when a run
last read the app. A map is never complete. An app no run has passed through
answers an empty `links` and a `message`. Each answered call costs 1 credit.
A repeat of the same request with the same `Idempotency-Key` within 24 hours
returns the first answer without a second charge.

Screen names differ by platform, so the map is the named `device`'s platform,
or the platform all your phones share.

## Read many pages

`crawl` starts at an `app://` address, reads that page, then opens each row of
its list that leads to another page and reads those too, until `limit` pages
are read or every row has been tried. Started at an app's address
(`app://music`), it also opens each tab of the app's tab bar and the rows of
each tab's page. Each page is read the way `scrape` reads
one, as Markdown. It returns the crawl status: `status`, `completed`,
`total`, `creditsUsed` and the pages in `data`. While a crawl runs,
`getCrawlStatus(id)` already holds the pages read so far.

```ts
const general = await lusor.crawl("app://settings/general", {
  limit: 30,
  maxDiscoveryDepth: 1,
});
for (const page of general.data) {
  console.log(page.metadata.url, page.markdown);
}
```

`includePaths` and `excludePaths` choose the rows and tabs a crawl opens:
regular expressions matched against the path of the address a
row or tab would have (`/general/shut-down` of
`app://settings/general/shut-down`). Without them a crawl opens every row,
including one that acts when tapped (a number that dials, Shut Down), so
exclude those yourself:

```ts
await lusor.crawl("app://settings", {
  excludePaths: ["general/shut-down", "general/transfer-or-reset.*"],
});
```

A crawl never taps a switch, types, or touches a passcode keypad. After every move it checks the app on screen and stops when the screen
shows another app or cannot say which app it is. When something covers the app
(a popup, an alert, a sheet, or the phone's passcode or Face ID prompt), it
backs out once by the close control it finds (the Back key on Android when it
finds none), checks the screen is clear, notes it in the next page's `warning`
and goes on; one that does not close stops the crawl. Pass
`haltOnInterruption: true` to stop at the first one instead, with nothing
pressed. The phone's passcode is never entered. `getCrawlErrors(id)` lists
the pages that could not be read (`errors`). `limit` defaults to 10, with no maximum, and
`maxDiscoveryDepth` to 2 (at most 2: a row or a tab is one step, so 2 reaches
the rows of each tab's page). A crawl costs twice the AI it uses (its screen
checks and icon naming), not a price per screen, plus Lusor cloud phone minutes
as for any task. One that fails or is cancelled part-way still returns the pages
it read, and is charged the AI it used. Start one without waiting with
`startCrawl(url, options)`, and read it with `getCrawlStatus(id)`.

A crawl that stops before the end of its list, at its `limit` too, answers
`stoppedAt: { url, handle }`, and each page carries its row's
`metadata.handle`. Pass a handle as `continueFrom`, with the same `url`, to
resume that crawl's list:

```ts
const first = await lusor.crawl("app://settings", { limit: 10 });
if (first.stoppedAt) {
  const rest = await lusor.crawl("app://settings", {
    limit: 30,
    continueFrom: first.stoppedAt.handle,
  });
  console.log(rest.continues, rest.data.length);
}
```

`resume` says how. `"continue"`, the default, carries on from the screen as
it is. It first checks that the phone still shows the same app and list at
the stop's place; when it can't, the crawl fails with `continue_unproven` and
nothing is tapped. `"startOver"` opens the address and walks down the list
past the rows already handled. `"goto"` opens the address and moves to the
handle's row. A resumed crawl returns only the pages it read and names that
crawl in `continues`. `"continue"` and `"startOver"` never open a row the
earlier crawl handled; `"goto"` may open the handle's own row again. A handle
whose row is not found ends the crawl with `handle_not_found`.

## Work on a screen

Pass an address and either a `prompt` for the agent or a `code` script. The
call opens the address as `scrape` does, runs the steps on the screen it
reaches, and returns the result in one call. A script runs without a model
and uses the flat `phone` handle to read and operate the phone.

```ts
const turn = await lusor.interact("app://chrome", {
  code: `
    await phone.type({ text: "Search or type URL" }, "fluffy slippers");
    await phone.press("Enter");
  `,
  formats: ["markdown"],
});
console.log(turn.data?.markdown);
```

Opening the address costs nothing. The steps cost what a turn costs: a script
by its runner minutes, a prompt by the AI it uses. `formats` costs what a
one-screen scrape does (below). With an address and neither `prompt` nor
`code`, `interact` is `scrape` and returns its document, whose id is
`metadata.scrapeId`: use `scrape` when a screen has an address and needs no
steps. `app` and `maxScreens` apply only to that scrape; beside a `prompt` or
`code` they are refused with `400 bad_request` and nothing runs.

A turn's result carries the task's `id`. Pass it, or the id from `agent` or
`scrape`, to keep working on the screen the task left open:

```ts
const next = await lusor.interact(turn.id, {
  code: 'return await phone.visible({ text: "Free delivery" });',
});
console.log(next.output); // "true" or "false"
```

Pass `formats`, as `scrape` takes them, to also read the screen the turn ended
on. A completed turn then answers `data`, that screen's document, without
walking from the app's first screen. The read costs what a one-screen scrape
does: 1 credit, plus 4 with `json`. If the screen can't be read, the turn
still completes with its `output`, `data` is absent, `error` says why, and the
read costs nothing.

```ts
const turn = await lusor.interact(id, { prompt: "Open the most recent order", formats: ["markdown"] });
console.log(turn.data?.markdown);
```

When a popup, a sheet, or the phone's passcode or Face ID prompt covers the
app while the address opens, the call backs out once by the close control it
finds (the Back key on Android when it finds none); one that does not close
fails the task before the steps run. During a turn, the passcode or Face ID
prompt before an iPhone tap, swipe, scroll or text is closed the same way.
Pass `haltOnInterruption: true` to stop at the first one instead, with nothing
pressed. The phone's passcode is never entered.

An address opens on the app wherever it was left, and the call backs out
from there. Pass `freshLaunch: true` to stop the app and launch it cold
instead, so the call starts on its first screen without backing out (on an
Android phone without privileged access it backs out as before). `scrape` and
`crawl` take it too; a turn on an existing task does not.

Use `startInteract` to start without waiting, `getInteractStatus` to read the
result, or `stopInteraction` to end the current turn. The phone is not held
between turns.

## What a task costs

Every task result reports what it was charged in credits:
`creditsUsed` on `agent` results, and `metadata.creditsUsed` on a scrape
document (the AI the scrape used at twice its cost, plus 4 with `json`). Lusor cloud phone minutes
are charged every 5 minutes while a run goes and everything else when it ends,
so `creditsUsed` can grow during a run.

`maxCredits` caps an `agent` run's whole bill: its AI, its Lusor cloud phone
minutes and its recording minutes count together. The agent checks that total
after each model reply and stops the run when it reaches the cap; on a Lusor
cloud phone the phone meter also stops the run within 5 minutes once the
minutes it has charged leave no room. The run ends `failed` with
`error: "Agent reached max credits"` and `stopReason: "credit_limit_reached"`,
and the bill never settles above `maxCredits`: what passes the cap is not
billed. Internet data is billed monthly and doesn't count toward maxCredits.
The cap defaults to 10,000 credits; pass a higher or lower number to replace
it. `creditsUsed` settles a moment after the run ends; read the task again for
the final figure:

```ts
const task = await lusor.agent({ prompt: "Find the cheapest flight to Lisbon", maxCredits: 200 });
if (task.stopReason === "credit_limit_reached") console.log("stopped at", task.creditsUsed);
```

## Watch a task run

A running task answers `liveViewUrl`, a short link
(`https://app.lusor.ai/live/<id>`) that opens its phone on a bare player page
you can embed in an iframe, with no Lusor login:

```ts
const task = await lusor.startAgent({ prompt: "In Settings, open About" });
// Hand the link to your page as an iframe's src. It is a credential, so don't log it.
const { liveViewUrl } = task;
```

The link is watch-only: its stream carries video only, and the server refuses
taps, typing and keys for it. It is scoped to that task and that phone, expires
within six hours, and stops working when the task ends — pass `expiresIn`
(seconds) to shorten it. A task you awaited to completion has already ended, so
its result carries no link; read it while the task runs with
`getAgentStatus(id)` / `getScrapeStatus(id)`.

## Agents and their turns

An agent is a named, persistent assistant with its own phone and thread.
Messages to it are turns, and a turn can continue a conversation, answer a
question, or follow up on earlier work.

```ts
const [phone] = await lusor.devices.list();
const { data: agent } = await lusor.agents.create({
  name: "My agent",
  devices: [{ device_id: phone.id }],
});

const run = await lusor.agents.turns.create({
  id: agent.id,
  prompt: "Open Settings and tell me which Android version this phone runs.",
  "Idempotency-Key": randomUUID(),
});

const done = new Set(["completed", "complete", "failed", "cancelled"]);
while (!done.has((await run.status()).status)) {
  await new Promise((r) => setTimeout(r, 3000));
}
const session = await run.get();
console.log(session.status, session.output, session.error);
```

`turns.create()` returns the handle of the run the turn starts. A run's
handle carries every call the API has for one run, with its id filled in:
`get()`, `status()`, `events()`, `answer()`, `continue()`, `stop()`,
`recording()`, `replay()` and the rest. `lusor.session(id)` returns the handle
of any run by its id, and `lusor.sessions.list()` returns a handle for each
run in the workspace's history, with the listing's fields (`prompt`,
`createdAt`, `output`, …).

A task's id is its run's id. `startAgent()`, `startScrape()`, `startCrawl()`
and `startInteract()` return it as `id`. A `crawl()` result and an
`interact()` turn with a `prompt` or `code` carry it as `id`. A scrape
document carries it as `metadata.scrapeId`, whether `scrape()` returned it or
`interact()` did for an address with neither `prompt` nor `code`.
`agent()` waits and answers the result without an id, so start a task you
want to follow with `startAgent()`:

```ts
const { id } = await lusor.startAgent({ prompt: "Open Settings and tap About" });
const run = lusor.session(id);
const { status } = await run.status();

const doc = await lusor.scrape("app://settings/general/about");
const { data: events } = await lusor.session(doc.metadata.scrapeId).events();

const page = await lusor.interact("app://settings/general/about");
const read = await lusor.session(page.metadata.scrapeId).status();
```

To give the agent its next task, send it a new turn. It keeps the context of
its earlier turns, including one that failed or ran out of credits. A turn's
session does not take follow-up messages: `continue()` on it answers
`409` (`recording_required`, or `agent_needs_device` when the agent has no
phone).

```ts
await lusor.agents.turns.create({
  id: agent.id,
  prompt: "Now tell me its security patch level.",
  "Idempotency-Key": randomUUID(),
});
```

## Sessions without an agent: answer, follow up, and watch the recording

A session started on a phone without an agent runs on that phone, is recorded
unless you pass `recording: false`, and takes follow-up messages on the same
conversation. When the run asks you a question, it pauses with status
`awaiting_human`. Its question is the latest `hitl_requested` event.

```ts
const run = await phone.sessions.create({
  prompt: "Open GitHub and count the open issues in my repository.",
  "Idempotency-Key": randomUUID(),
});

const session = lusor.session(run.id);
const { data: events } = await session.events();
const ask = events.findLast((e) => e.type === "hitl_requested");
await session.answer({
  correlation_id: ask!.data!.correlation_id as string,
  response: "The open issues only",
});

await session.continue({
  prompt: "Now count the closed ones too.",
  "Idempotency-Key": randomUUID(),
});

// Poll while recording_status is "pending"; segment URLs expire.
// "unavailable" means the phone could not record; recording_status_reason says why.
const recording = await session.recording();
console.log(recording.recording_status, recording.data?.segments.map((s) => s.url));
```

## Drive a phone directly

Send `direct` actions to `interact` to tap, swipe, type, press keys, open or
stop apps, or read the screen. They run as you send them, one action or a
list of up to 100 in order, inside a tracked task, with no agent model and no
script runner. Without an address or a task id, `device` picks the phone and
the actions run on the screen it shows.

```ts
const turn = await lusor.interact({
  device: deviceId,
  direct: [{ type: "home" }, { type: "tap", x: 200, y: 640 }, { type: "screenshot" }],
});
await lusor.interact(turn.id, { direct: { type: "back" } });
await lusor.interact(turn.id, { prompt: "Open Wi-Fi" });
```

A direct turn costs 0 credits. On a Lusor Phone, the task uses Lusor Phone
minutes as any task does. See [Direct actions](https://docs.lusor.ai/interact/direct).

## Manage a phone

A phone handle carries every call the API has for one phone, with the
phone's workspace and id filled in. `lusor.devices.list()` returns a handle
for each phone in the workspace, with the listing's fields (`name`,
`connected`, `platform`, …), and `lusor.device(id)` returns the handle of a
phone whose id you know. `device(id)` works with an API key that belongs to
one workspace, which it reads with your key on its first call. Making a
handle sends nothing.

```ts
const phone = lusor.device(deviceId);

const { apps } = await phone.listApps();
console.log(apps.map((app) => app.package));
```

The handle also reads and sets the phone's location, language, identity and
Internet (`getGeo()`, `setLanguage()`, `setInternetLocation()`, `rotateIp()`, …), starts
and lists its runs (`sessions.create()`, `sessions.list()`), installs apps
(`installs.create()`, `installs.createBatch()`, …), and reads its
notification settings (`notifications.getSettings()`).

### Restart a phone

```ts
const restart = await phone.restart();
console.log(restart.state); // "back", or "needs_unlock" when it came back locked
```

`restart()` restarts the phone once and waits for it to reconnect, reading
its progress every `pollIntervalSeconds` (default 5) for up to
`timeoutSeconds` (default 300). Nothing on the phone is erased. Lusor Phones
and Android phones with full access can be restarted. A phone that can't be
restarted yet (`not_supported`), an Android phone in limited access
(`full_access_required`), an offline Android phone (`device_offline`) or a
busy phone (`phone_busy`: it runs a task, or is restarting, resetting or
still being set up) throws `LusorApi.ConflictError` and is not restarted. A
phone not covered by a paid plan (`billing_required`) throws
`LusorApi.PaymentRequiredError` and is not restarted. A failed restart throws `LusorError` with the progress, its
`reason` included, as `body`. A phone not back in time throws
`LusorTimeoutError`; the restart goes on, and `getRestart()` reads it.
`startRestart()` starts a restart without waiting.
When the restart's answer is lost, it reads the progress once, within
`timeoutSeconds`, instead of restarting again.

### Drive Chrome on an Android phone with Playwright

`browser()` connects Playwright to Chrome on the phone over the Chrome
DevTools Protocol and returns Playwright's `Browser`. Install
`playwright-core` or `playwright` next to the SDK. `browser.contexts()[0]`
is the phone's Chrome profile, and `browser.close()` disconnects.

```ts
const browser = await lusor.device(deviceId).browser();
const context = browser.contexts()[0];
const page = await context.newPage();
await page.goto("https://example.com/");
console.log(await page.title());
await browser.close();
```

Pass `playwright` to choose the module, which also types the result as its
`Browser`: `browser({ playwright: await import("playwright") })`.
`cdpEndpoint()` returns the socket's `url` and `headers` for another CDP
client, such as Puppeteer. The API key travels only in the `Authorization`
header, never in the URL. Both take `cdpUrl` to connect somewhere else, such
as `ws://127.0.0.1:9222/devtools/browser/<id>` after `adb forward`. A
`cdpUrl` on another origin gets only the `headers` passed with that call,
never the client's API key.

## Errors

Non-2xx responses throw a subclass of `LusorError` (for example `LusorApi.UnauthorizedError`, `LusorApi.PaymentRequiredError`, `LusorApi.NotFoundError`, with `LusorApi` imported as in [Authenticate](#authenticate)), with `statusCode` and the parsed `body`. Timeouts throw `LusorTimeoutError`.

**Task failures.** A task that ends `failed` says why in `error`, a string that starts with a code: `app_not_installed: youtube (com.google.ios.youtube) is not on this phone`. Branch on the part before the first colon, and show the rest to a person. `agent()` and `crawl()` return the failed status; `scrape()` throws the string as its error's message.

```ts
const { id } = await lusor.startScrape({ url: "app://youtube" });
const status = await lusor.getScrapeStatus(id);
const code = status.status === "failed" ? status.error?.split(":")[0] : undefined;
if (code === "app_not_installed") {
  // install the app, then scrape again
} else if (code === "queue_expired") {
  // the phone stayed busy for 15 minutes: start the task again
}
```

The codes each task can fail with are listed under `x-lusor-error-codes` on the `error` property of its status in the OpenAPI spec. An `agent` run that reached its `maxCredits` keeps the wording `Agent reached max credits`, with the code in `stopReason`.

**Retries.** Reads (`GET`) are retried automatically on `408`, `429`, `502`, `503` and `504`, twice by default (`maxRetries` on the client or per request). Writes are never retried automatically, because most of them are not idempotent: a retried `direct` turn runs its actions again. A write that timed out or lost its connection may have run anyway. If you have the task's id, read the task with `getAgentStatus(id)` or `getScrapeStatus(id)` instead of starting it again. A wait that ran out names its task's id in the error. If you have no id and retry a turn, an `agent` start, or a `scrape` start yourself, send the same `Idempotency-Key` both times so the API can recognize the repeat. A late repeat can still run the task a second time.

## Options

| Option | Default | |
| --- | --- | --- |
| `apiKey` | none | Your Lusor API key (Settings → API Keys). |
| `baseUrl` | `https://api.lusor.ai` | Override for testing. |
| `timeoutInSeconds` | 60 | Per request. |
| `maxRetries` | 2 | Retries for reads. Writes are never retried. |

## License

MIT, see `LICENSE`. The request runtime under `src/core/` is generator template code under the Apache License 2.0; see `THIRD_PARTY_NOTICES.md` and `LICENSE-APACHE-2.0.txt`.
