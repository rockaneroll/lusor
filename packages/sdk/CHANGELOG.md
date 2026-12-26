# Changelog

All notable changes to `@lusor/sdk` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this
package uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 2.3.0 - 2026-12-24

Added:

- Optional `platform` parameter (`"auto" | "ios" | "android"`, typed as `DataReadPlatformPreference`) on the six browser-backed `data` methods: `data.amazon.stealthProduct`, `data.amazon.stealthSearch`, `data.googleShopping.search`, `data.instagram.profile`, `data.tiktok.search`, and `data.x.profile`. Defaults to `"auto"`, routing to an idle Cloud iPhone Safari session and overflowing to Cloud Android when busy.
- Optional `platform` field (`"ios" | "android"`, typed as `DataReadBrowserPlatform`) on those six `data` responses indicating which mobile browser platform served the read.

## 2.2.0 - 2026-12-23

Added:

- `data` resource with 23 structured data endpoints across nine sources:
  - `data.appStore`: `search`, `app`, `charts`, and `reviews`
  - `data.playStore`: `search`, `app`, and `reviews`
  - `data.googleMaps`: `search`
  - `data.youtube`: `search`, `video`, `channel`, `comments`, and `transcript`
  - `data.tiktok`: `profile`, `video`, and `search`
  - `data.amazon`: `product`, `search`, `stealthProduct`, and `stealthSearch`
  - `data.googleShopping`: `search`
  - `data.instagram`: `profile`
  - `data.x`: `profile`
- `webhooks` resource (`list`, `create`, `delete`, `rotateSecret`, `rotateSigningSecret`, and `test`) for outbound run notifications, plus optional `callbackUrl` on `agent`, `crawl`, and `scrape` run starts.
- Generated pay-as-you-go timed Cloud Android request and response types (and generated `DevicesClient` methods `createPayg`, `pausePayg`, `resumePayg`, and `deletePayg`), plus timed power-state fields on `Device`.
- Updated billing, onboarding, and agent roster response fields, including `isPrimary` on agent roster rows, `githubStarBonus` on billing plan responses, and updated onboarding task and Cloud iPhone billing fields.

## Unreleased (3.0.0)

Added:

- `browser()` on `lusor.device(id)` connects Playwright to Chrome on an
  Android phone over the Chrome DevTools Protocol and returns Playwright's
  `Browser`. Install `playwright-core` or `playwright` next to the SDK.

- `cdpEndpoint()` on `lusor.device(id)` returns the phone's `url` and
  `headers` for another CDP client, such as Puppeteer. The API key travels
  only in the `Authorization` header.

- `devices.previewDeploy` takes `platform: "ios"` to quote Cloud iPhones.
  Such a quote also has `availableSeats`, `maxPerOrder`, `soldOut`,
  `unitPriceCents` and `signupBonusCredits`. `devices.deploy` confirms it.
  A declined card answers 402 `payment_failed` and changes nothing.

- `files.upload(file, { name })` stores a file of up to 50 MB in the
  workspace's library, `files.rename({ fileId, name })` renames one and
  `files.delete({ fileId })` deletes one. New errors `LengthRequiredError` (411)
  and `ContentTooLargeError` (413).

Changed:

- Simplified `interact` `code` scripts to the direct phone-native `phone`
  handle (`phone.snapshot()`, `phone.screenshot()`, `phone.tap()`,
  `phone.longTap()`, `phone.type()`, `phone.press()`, `phone.back()`,
  `phone.home()`, `phone.scroll()`, `phone.swipe()`, `phone.open()`,
  `phone.wait()`, `phone.text()`, `phone.visible()`, `phone.count()`, plus
  `phone.clipboard`, `phone.notifications`, and `phone.files`), accepting
  targets directly (`"e4"`, `{ ref, seq? }`,
  `{ text | desc | id | res, index? }`, `{ describe }`, or `{ x, y }`). The
  browser-style `page` handle and `getBy*` locator chains are removed; real
  Android Chrome CDP remains on `lusor.device(id).browser()` and
  `cdpEndpoint()`.

Removed:

- The direct-control calls on `lusor.device(id)`: `state`, `screenshot`,
  `takeScreenshot`, `tap`, `swipe`, `type`, `key`, `clear`, `back`, `home`,
  `recent`, `startApp`, `stopApp` and `chain`, with their request and result
  types. Send `direct` actions with `lusor.interact({ device, direct })`
  instead; they run in a tracked task with no model and no script runner.
- The locators `getByText`, `getByLabel` and `getByTestId` on
  `lusor.device(id)`, with `Locator`, `LocatorOptions` and
  `LusorAmbiguousError`. In an `interact` `code` turn, pass targets directly to
  flat `phone.*` verbs (`phone.tap({ text: "General" })`,
  `phone.type({ text: "Search" }, "slippers")`, `phone.text("e4")`).

The phone's management calls stay on its handle: `listApps`, `shell`,
`occupancy`, `restart`, the location, language, identity and Internet
settings, `sessions`, `installs` and `notifications`.

## 2.0.0 — 2026-12-05

Read data from phone apps with the calls Firecrawl uses for the web:
`agent`, `scrape`, `map`, `crawl` and `interact`. Drive a phone through one
handle, `lusor.device(id)`, by what its screen shows or call by call, and
follow each run through another, `lusor.session(id)`.

Added:

- `agent` runs a task on a phone in one call and returns its result in
  Firecrawl's shape: `success`, `status`, `data` and `expiresAt`, plus the
  run's `recordingUrl`. `status` is `processing` while the task runs, then
  `completed` or `failed`. It is `cancelled` for a stopped task, and
  `awaiting_human` when the task stops to ask you a question. `data` is the
  answer, or the object a `schema` describes. `startAgent` returns the task id
  at once, and `getAgentStatus` reads the task.

- An `agent` or `scrape` task sent to a phone that is running another task
  waits for it and starts when the phone is free, instead of being refused.
  `metadata.concurrencyLimited` and `metadata.concurrencyQueueDurationMs`
  report the wait, as Firecrawl's do. A task still waiting after 15 minutes
  fails with `queue_expired` and is not charged.

- `scrape` opens an app, follows an `app://` address with fixed rules, and
  reads the page to its end. It returns the page as Markdown, as the fields a
  `json` schema asks for, and as a `screenshot`. The screenshot is a link
  valid for up to 24 hours, or the picture inline as a data URL.
  `{ type: "screenshot", fullPage: true }` returns a picture of each screen
  read. `maxScreens` caps how many screens are read (default 10).
  `metadata.screensRead` counts them, and `metadata.reachedEnd` says whether
  the read reached the end of the page. `metadata.sourceURL` is the address
  you passed, and `metadata.url` is the screen the read ended on.
  `startScrape` returns the task id at once, and `getScrapeStatus` reads the
  task.

- On an Android phone, `scrape` also reads an `http://` or `https://`
  address in the phone's own browser. `app` chooses the app that opens it,
  such as `firefox`, or `amazon` for an Amazon product link. Without `app`,
  Chrome opens it.

- `scrape` and `crawl` fail with a short launch error. An app the phone
  doesn't have fails with `app_not_installed`. Any other launch the phone
  refuses fails with the phone's reason.

- `map("app://<app>", { search, limit })` lists an app's known screens as
  `{ url, title }` links that `scrape` can follow. The links come from the
  screens your runs passed through, plus a base map. `map` answers at once
  and never opens the app. `coverage` and `checkedAt` say where the links
  came from and when a run last read the app. Each answered call costs 1
  credit. A repeat of the same request with the same `Idempotency-Key`
  within 24 hours is not charged again.

- `crawl(url, { limit, maxDiscoveryDepth })` reads the page at an `app://`
  address and the pages its rows open, each as `scrape` reads it, as
  Markdown. Started at an app's address, it also reads each tab of the app
  and the pages that the tab's rows open. It answers Firecrawl's crawl
  status, with the pages in `data`, which fills as pages are read.
  `includePaths` and `excludePaths` choose which rows and tabs it opens, as
  Firecrawl's do. Without them it opens every row, including a row that acts
  when tapped, such as a number that dials or Shut Down, so exclude those
  rows yourself. A crawl never taps a switch, types or reads another app,
  and it leaves a row that opens another app with Back. When a popup, a
  sheet, or the phone's passcode or Face ID prompt covers the app, it backs
  out once with the close control it finds, and notes it in the next page's
  `warning`. One that does not close stops the crawl. Pass
  `haltOnInterruption: true` to stop at the first one instead. A crawl that
  stops before its walk ends, other than at its `limit`, says why in its
  status's `error`. `startCrawl` returns the task id at once,
  `getCrawlStatus` reads the task, and `getCrawlErrors` lists the pages it
  did not return.

- A crawl can resume where an earlier one stopped. A stopped crawl answers
  `stoppedAt: { url, handle }`, and each page carries its row's
  `metadata.handle`. Pass a handle as `continueFrom`, with the same `url`,
  and choose how with `resume`: `"continue"` (the default) carries on from
  the screen as it is, and fails with `continue_unproven` and nothing
  tapped when it can't prove the phone is still at the stop;
  `"startOver"` opens the address and walks down past the rows already
  handled; `"goto"` opens the address and moves to the handle's row. The
  resumed crawl returns only the pages it read and names that crawl in
  `continues`. `"continue"` and `"startOver"` never open a row the earlier
  crawl handled; `"goto"` may open the handle's own row again.

- `interact` and `startInteract` send a `prompt` for the agent, or a `code`
  script that uses `page`, to the screen that an `agent`, `scrape` or earlier
  `interact` task left open. A script runs without a model and returns its
  value as text. Pass `formats` to also get `data`, the document of the
  screen the turn ended on, in `scrape`'s formats. `getInteractStatus` reads
  a started turn, and `stopInteraction` stops it.

- `interact` and `startInteract` also take an address in place of a task
  id. `interact("app://chrome", { code, formats })` opens the address as
  `scrape` does and runs the turn on the screen it reaches, in one call.
  Opening the address costs nothing. The result carries the new task's `id`
  for the next turn. With an address and neither `prompt` nor `code`,
  `interact` is `scrape`: it takes `scrape`'s `app` and `maxScreens` and
  returns the scrape's document, whose id is `metadata.scrapeId`. Beside a
  `prompt` or `code`, `app` and `maxScreens` are refused before a phone is
  chosen.

- `interact` and `startInteract` take `haltOnInterruption`. By default, a
  popup, sheet, passcode or Face ID prompt over the app while the address
  opens is backed out of once with the close control the screen checker
  finds, and the phone's passcode or Face ID prompt before an iPhone action
  in a turn is closed the same way. Pass `haltOnInterruption: true` to stop
  at the first one instead, with nothing pressed.

- `scrape`, `crawl` and `interact` from an address take `freshLaunch`. By
  default the app opens wherever it was left and the call backs out from
  there. Pass `freshLaunch: true` to stop the app and launch it cold, so the
  call starts on its first screen without backing out. A turn on an existing
  task does not take it.

- `read` on `agent` and `interact` sets how the run reads the phone's
  screen: `"hybrid"`, `"tree"` or `"screen"` (in beta). It does not change
  what comes back. Without `read`, the run reads in `"hybrid"`: the
  accessibility tree, with the screen picture checking it, and apps that
  break when their tree is read are read from the picture. A turn's `read`
  applies to that turn only. A start from an address with `read: "tree"`
  fails before the address opens.

- `scrape` and `crawl` take `read` too, as `"hybrid"` or `"screen"` (in
  beta). Without `read`, they read in `"hybrid"`: each page is read from the
  accessibility tree, with the screen picture checking it and judging where
  the page ends, and a crawl walks its list on the tree, with the picture
  checking each open and each Back. An app that breaks when its tree is read
  is read and walked on the picture. `"screen"` reads every page and walks
  every list from the screenshot alone. `"tree"` is not available on them,
  because the picture judges where each page ends.

- A running `agent`, `scrape`, `crawl` or `interact` task answers
  `liveViewUrl`, a short watch-only link (`https://app.lusor.ai/live/<id>`)
  that opens the phone in a browser with no Lusor login. The link is scoped
  to the task and its phone, expires within six hours, and stops working
  when the task ends. Pass `expiresIn` to shorten it. Read it from
  `startAgent`, `getAgentStatus`, `startScrape`, `getScrapeStatus`,
  `startCrawl`, `getCrawlStatus` or `startInteract`. A task you awaited to
  completion has already ended, so its result carries no link.

- `agent` results report `creditsUsed`, and a scrape document reports
  `metadata.creditsUsed`. `agent({ maxCredits })` caps the run's whole bill:
  its AI, Lusor cloud phone minutes and recording minutes count together. The
  agent checks that total after each model reply and stops the run when it
  reaches the cap, and on a Lusor cloud phone the phone meter also stops it
  within 5 minutes once the minutes it has charged leave no room. The run
  ends with `stopReason: "credit_limit_reached"`, and the bill never settles
  above `maxCredits`. Internet data is billed monthly and doesn't count
  toward maxCredits. Without `maxCredits`, an `agent` run is capped at 10,000
  credits. Lusor cloud phone minutes are charged every 5 minutes while a run
  goes, so `creditsUsed` can grow during a run; it settles a moment after the
  run ends, so read the task again for the final figure.

- A run's `recording()` answers `recording_status: "unavailable"` when the
  phone could not record the session, and `recording_status_reason` says
  why: for example `screen_locked`, or `background_start_blocked` on a
  Xiaomi phone that doesn't allow Lusor to show pop-up windows while it runs
  in the background.

- `lusor.device(id).getByText("General").tap()` taps the one element that
  shows the text, and `.textContent()` returns what the element shows, its
  value included. A text that two elements show throws `LusorAmbiguousError`
  and taps nothing.

- `lusor.device(id).getByLabel("Photo")` finds a control by its
  accessibility label, so an icon with no text can be found.
  `.getByTestId("com.app:id/save")` finds an element by its Android resource
  id or its iPhone accessibility identifier. Both wait and throw as
  `getByText` does.

- `lusor.device(id).restart()` restarts a phone and waits until it
  reconnects. Its result's `state` is `back`, or `needs_unlock` when the
  phone came back locked. `startRestart()` starts a restart without
  waiting, and `getRestart()` reads its progress. Lusor Phones and Android phones with full access can be
  restarted. An Android phone in limited access throws
  `LusorApi.ConflictError` (409, `body.error` `"full_access_required"`),
  and a phone that can't be restarted yet throws it with `"not_supported"`.

- `lusor.device(id).listApps()` lists the apps installed on a phone: each
  app's Android package name or iPhone bundle id, and on an iPhone its name
  and version when the phone reports them. `includeSystem: true` adds the
  apps that come with the phone's system.

- `lusor.device(id).shell()` returns the command's output in `output`.

- `lusor.session(id)` is a run's handle: an `agent`, `scrape`, `crawl` or
  `interact` task, or the run an agent turn started. `lusor.sessions.list()`
  returns a handle for each run, with the listing's fields (`prompt`,
  `createdAt`, `output`, …), and `lusor.agents.turns.create()` returns the
  handle of the run it starts.

- `lusor.device(id).setInternetLocation()` pins a Lusor Phone's Internet to a state
  and a city (`state`, `city`), and to one network operator by its AS number
  on Home or Mobile (`asn`). GET and PUT responses return them.

- `lusor.device(id).checkInternetLocation()` checks, on a Lusor Phone itself,
  the IP, city, region, country and network its traffic exits from. It
  answers at once: a reading under 30 seconds old comes back as it is, and
  otherwise a check starts with `state` `pending`.
  `getInternetLocationCheck()` reads the result: read it until its `state`
  is not `pending` and its `checkedAt` is the same as the pending one's or
  later.

- `lusor.device(id).rotateIp()` gives a Lusor Phone a new IP on its rotating
  Lusor Internet, in the same country, state and city, and clears its last
  `getInternetLocationCheck()` reading. Changes are at least 60 seconds
  apart: a call sooner throws `LusorApi.TooManyRequestsError`
  (429, `body.error` `"rotate_cooldown"`), and its `Retry-After` header says
  when to try again. A phone on its Persistent IP or on your own proxy
  throws `LusorApi.ConflictError`.

- `lusor.device(id).setIpRotation({ intervalSecs })` sets how often a Lusor
  Phone takes a new IP: every 300, 900, 3600, 21600 or 86400 seconds, or
  `null` for only when you call `rotateIp()`. `getIpRotation()` reads the
  interval and when the next change is due.

- `lusor.internet.catalog({ workspaceId })` lists every country a Lusor
  Phone's Internet can exit from, with its network operators, states and
  cities, and `lusor.internet.cities({ workspaceId, country, state })` lists
  one state's cities. Their tokens are the `state`, `city` and `asn` that
  `setInternetLocation()` takes. A city with `fewAddresses: true` has few
  exit addresses, so phones pinned there may share one IP.

- `lusor.agents.setSkill({ id, skillId, enabled })` turns one skill on or
  off for an agent and returns the agent's skills that are off.

- `lusor.me.get()` returns who the API key acts as: its workspace, account
  and user.

- When the API key or its account sends too many requests,
  `checkInternetLocation()`, `getInternetLocationCheck()`, `rotateIp()`,
  `getIpRotation()`, `setIpRotation()`, `internet.catalog()`,
  `internet.cities()`, `agents.setSkill()` and `me.get()` throw
  `LusorApi.TooManyRequestsError` (429, `body.error`
  `"rate_limit_exceeded"`), and its `Retry-After` header says when to try
  again.

- `setInternetLocation()` waits up to 60 seconds for the phone's new exit
  when a change on Lusor Internet pins both a `city` and an `asn`, and its
  default timeout is 90 seconds so the answer arrives. If the phone's exit
  reads found none in that time, the location is still saved and the
  response carries `warning` (`code: "no_exit"`) with a sentence to show.
  `getInternetLocation()` returns `exitObserved` and `generationAt`, which
  tell whether the current location has an exit yet.

- The client is the package's default export: `import Lusor from
  "@lusor/sdk"`.

Changed:

- Migrating from 1.x: a phone and a run each have a handle that carries
  every call the API has for it. `lusor.devices.tap({ workspaceId,
  deviceId, … })` is now `lusor.device(id).tap({ … })`; a phone's runs, app
  installs and notification calls are on its handle too (`phone.sessions`,
  `phone.installs`, `phone.notifications`), and `devices.restart` is
  `phone.startRestart()`. `lusor.sessions.status({ id })` is now
  `lusor.session(id).status()`, and the same holds for `get`, `update`,
  `events`, `answer`, `continue`, `stop`, `recording`, `replay` and the
  rest. `lusor.devices.list()`, `lusor.sessions.list()` and
  `lusor.agents.turns.create()` return handles. `datasets.promote({ id })` is
  now `datasets.create({ sessionId })`.
- `sessions.getLegacy` is gone: read a run with `lusor.session(id).get()`.
- `sessions.liveView` is gone, with no replacement in the SDK. To watch a
  task's phone, open the `liveViewUrl` its start or status call returns.
- `lusor.agentTasks`, `lusor.scrapeTasks`, `lusor.interactTasks`,
  `lusor.crawlTasks` and `lusor.appMaps` are gone: use `lusor.agent()`,
  `scrape()`, `interact()`, `crawl()` and `map()`, or their `start…` and
  `get…Status` calls. `crawlTasks.errors` is `getCrawlErrors()`, and
  `interactTasks.stop` is `stopInteraction()`.
- Logging or serialising a client, one of its resources, a phone handle or a
  run handle no longer shows the API key or any header value.
- Device sessions are recorded by default. Pass `recording: false` to opt
  out.
- Errors the API sent as 502 or 504 now arrive as
  `LusorApi.ServiceUnavailableError` (503), with the same `body.error` code,
  such as `upstream_error`.
- A phone that does not answer in time now throws
  `LusorApi.ServiceUnavailableError` (503, `body.error` `"device_timeout"`)
  instead of an `upstream_error`, from a phone's `state`, `screenshot`,
  `takeScreenshot`, `tap`, `swipe`, `type`, `key`, `clear`, `back`, `home`,
  `recent`, `startApp`, `stopApp`, `chain` and `shell`. An action that timed
  out may still have run, so check the screen before you retry it.
- An action the phone can't perform now throws
  `LusorApi.UnprocessableEntityError` (422, `body.error`
  `"unsupported_device"`) from `tap`, `swipe`, `type`, `key`, `clear`,
  `back`, `home`, `recent`, `startApp` and `stopApp`, instead of returning
  `ok: false`. Nothing ran on the phone.
- A screenshot of a phone that is offline now throws
  `LusorApi.ConflictError` (409, `body.error` `"phone_offline"`) from
  `screenshot` and `takeScreenshot`, instead of a `NotFoundError` or a
  `ServiceUnavailableError`. Reconnect the phone, then try again.
- `stop()` on a run that is still starting now returns
  `status: "stopping"` with `reason: "stop_queued"` instead of throwing an
  `upstream_error`. The stop is applied as soon as the run can take it, and
  a run that has already ended is left as it is. Read the session for its
  final status.

Deprecated:

- `LusorApi.BadGatewayError` and `LusorApi.GatewayTimeoutError`: catch
  `LusorApi.ServiceUnavailableError` instead.

## 1.3.0 — 2026-11-15

Added:

- Billing: read the workspace's plan and the credits it has left
  (`billing.getPlan`).
- Run sources: sessions, agent turns and a phone's occupancy say what
  started each run, such as the Lusor app, an agent, an API key, a
  connected AI app over MCP, or a routine (`source`).
- Runs from AI apps: list the threads of runs started from connected AI
  apps and API keys (`sessions.listOutsideApps`), and the runs in one
  thread (`sessions.listOutsideAppRuns`).
- Phones: list a phone's recent runs (`devices.listDeviceActivity`).
- Lusor Phones: deploy new phones on one of your saved proxies. Choose
  it on the deploy preview (`internetConnection: "byop"` with
  `byopProxyId` on `devices.previewDeploy`), then confirm with
  `devices.deploy`.

## 1.2.0 — 2026-11-13

Added:

- Routines: give a routine a display name (`name` on `routines.create`
  and `routines.update`), returned on every routine. Without one, a
  routine is named after the first 60 characters of its prompt.

## 1.1.0 — 2026-11-12

Added:

- Routines: list, create, update and delete an agent's routines
  (`routines`).
- Phones: rename a phone or move it to another workspace
  (`devices.update`), and wipe a phone (`devices.wipe`).
- Internet: change a Lusor Phone's Internet exit country
  (`devices.setInternetLocation`); put a phone on or take it off a static
  IP (`devices.enableStaticIp`, `devices.disableStaticIp`); list the
  workspace's Persistent IPs for a phone (`devices.listOwnedStaticIps`);
  and read a Persistent IP replacement's price
  (`devices.getStaticIpReplacement`). The replacement itself is made in
  the Lusor dashboard.
- Persistent IPs: quote, buy, check and release a Persistent IP
  (`persistentIps`).
- Phone numbers: browse the catalog, quote, order, read and abandon a
  number order, and cancel a number (`numberOrders`).
- Inbox: choose the username of a new address when previewing it
  (`emails.previewAddAddress({ username })`).

## 1.0.0 — 2026-11-12

Initial public release.

- Agents, sessions and turns: create an agent, start a turn, follow the run
  and read its output.
- Human-in-the-loop: answer the agent's question and resume a paused run.
- Follow-ups: send a further message to an existing session.
- Recordings: a run's video as signed segment URLs, plus a step-by-step
  screenshot replay.
- Direct device control: read screen state and drive a phone (tap, type,
  swipe and more), and manage a phone's device configuration.
- Sessions: rename a session, read a step's captured UI state, and cancel a
  queued follow-up or queued agent turn.
- Skills: create a skill.
- Agents: get or create the workspace's primary agent.
- Phones: read occupancy, Internet location, static IP status and
  wipe-and-reset progress.
- Catalog: list installable apps and fetch an app's icon.
- Workspaces: read the workspace an API key is bound to.
- Typed errors per HTTP status, and automatic retries for reads.
