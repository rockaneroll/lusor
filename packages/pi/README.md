# @lusor/pi-phone-use

Phone use for [Pi](https://pi.dev). Turn mobile apps into agent-ready data. Scrape, crawl and interact with mobile app data on iOS and Android devices through [Lusor](https://lusor.ai), or on a phone attached to your own computer.

![Lusor phone use for Pi](https://unpkg.com/@lusor/pi-phone-use@0.5.1/assets/preview.png)

## Install

### Pi CLI

```bash
pi install npm:@lusor/pi-phone-use
```

### Pi Roam Desktop

`@lusor/pi-phone-use` includes a native Pi Roam plugin (`lusor.phone-use`) in `roam/` with zero runtime dependencies outside Pi Roam, React, and Node built-ins.

1. Open **Plugins** in Pi Roam Desktop and click **Add plugin**.
2. Paste `https://github.com/lusor-ai/lusor@pi-roam` into the **Source** box.
3. Click **Look up**, then click **Install** and apply plugin changes.

Pi Roam Desktop bundles Node without `npm`. Use `npm:@lusor/pi-phone-use` for Pi CLI and Node or server Pi Roam setups that include `npm`, and use `https://github.com/lusor-ai/lusor@pi-roam` in the Pi Roam Desktop UI so installation runs over `git` with zero `npm` calls.

To install from a local checkout instead, clone `https://github.com/lusor-ai/lusor.git` and point **Add plugin** **Source** at `packages/pi/roam` (or run `pi-roam plugin install ./lusor/packages/pi/roam`).

After applying plugin changes, toggle individual tools under workspace **Lusor** settings and open **Live View** from a session side pane to watch Lusor Cloud runs or local Android phones, Android Emulators, iOS Simulators, and WebDriverAgent iPhones beside the conversation. See [roam/README.md](roam/README.md) for the Pi Roam tool namespace (`lusor__phone_use__tools`) and details.

## Set up

These steps set up Lusor Cloud. To use a phone attached to your computer with no Lusor account, see [Phones on your computer](#phones-on-your-computer).

1. Create a Lusor account at [app.lusor.ai](https://app.lusor.ai/?utm_source=pi&utm_medium=package&utm_campaign=pi-phone-use).
2. Create an API key: in [app.lusor.ai](https://app.lusor.ai/?utm_source=pi&utm_medium=package&utm_campaign=pi-phone-use), open your workspace and choose **API keys** in the sidebar.
3. Export the key in the shell that starts Pi:

   ```bash
   export LUSOR_API_KEY="your_api_key"
   ```

4. Pair your own iPhone or Android phone in [app.lusor.ai](https://app.lusor.ai/?utm_source=pi&utm_medium=package&utm_campaign=pi-phone-use), or add a Lusor Phone there.

Start Pi and ask for something on your phone. The tools call the Lusor API at `https://api.lusor.ai`; set `LUSOR_API_URL` to use another address.

## Tools

| Tool | What it does |
| --- | --- |
| `lusor_devices` | Lists your phones, shows one phone, or shows the task running on a phone and the tasks queued for it. |
| `lusor_map` | Lists the known screens of an app as `app://` addresses. It answers at once and never touches a phone. |
| `lusor_scrape` | Reads one app screen as markdown, as JSON fields a schema asks for, or as a screenshot. |
| `lusor_crawl` | Starts at one screen and reads each page its rows and tabs open, within a page limit and a depth. |
| `lusor_search` | Searches TikTok, Instagram or YouTube on a phone and reads each video it finds. Not every workspace has search yet; where it is missing, the tool says so. |
| `lusor_agent` | Runs Lusor's phone agent on a task in plain words. Also checks a task, answers its question or stops it. |
| `lusor_interact` | Works on one screen turn by turn, with a prompt, a `phone` script (`phone.snapshot()`, `phone.tap()`, `phone.type()`, `phone.press()`, `phone.open()`, `phone.wait()`, `phone.text()`, and object targets like `{ ref, seq }`, `{ text, index }`, or `{ describe }`), or exact `direct` actions (`state` with `seq` and `e0..eN` refs, `tap` and `fill` by ref or selector, swipes, typing and screenshots). |
| `lusor_account` | Shows the plan and the credits left, gives the steps to connect your own phone, lists and installs catalog apps on a Lusor Phone, and adds, removes or wipes a Lusor Phone. |

An app address is `app://<app>/<path>`: the app's name, then each screen's name in lowercase with dashes, such as `app://settings/general/about`.

## Skill

The package includes the `lusor-phone` skill. It teaches Pi which tool fits a job, how `app://` addresses work, how to wait on a running task without starting it twice, and to ask you before it taps a button that buys, deletes or signs out.

## Examples

Type these into Pi:

- "List my Lusor phones."
- "Which screens of the Settings app do you know about?"
- "Scrape app://settings/general/about and tell me the phone's model."
- "Crawl app://settings/general one level deep and summarize each page."
- "Take a screenshot of my Android phone."
- "Use the Lusor agent to turn on Dark Mode on my iPhone."
- "How many Lusor credits do I have left?"
- "How do I connect my Android phone to Lusor?"

## Phones on your computer

The tools also drive a phone attached to the computer Pi runs on: an Android phone or emulator over `adb`, or an iPhone or iOS Simulator through the Lusor WebDriverAgent runner. Local mode runs the [`lusor-ai` CLI](https://www.npmjs.com/package/lusor-ai) and needs no Lusor account.

1. Install the CLI with `npm install -g lusor-ai`, or set `LUSOR_CLI_BIN` to the path of the `lusor` command or of its `dist/cli.js`.
2. Attach the phone. For an iPhone or iOS Simulator, start the runner as the CLI's README shows, then pass its address as `wda_url` or set `LUSOR_WDA_URL`.
3. For `prompt` turns and `lusor_agent`, export your model provider's key, such as `DEEPSEEK_API_KEY`. `direct` and `code` turns need no key.

Pass `mode: "local"` to use it. When a call leaves `mode` out, it runs locally if it names `wda_url`, a `local-` id or a device address, or if `LUSOR_API_KEY` is not set. Otherwise it runs on Lusor Cloud.

| Tool | In local mode |
| --- | --- |
| `lusor_devices` | Lists the phones on your computer (including `ready`, `unauthorized` and `offline` Android states with recovery steps). Without `mode` and with `LUSOR_API_KEY` set, it lists both Lusor Cloud and local phones and keeps local phones visible with `cloudError` if Lusor Cloud is unavailable. |
| `lusor_interact` | Takes `direct`, `code` and `prompt` turns with the same `seq` and `e0..eN` snapshot refs and `stale_ref` fresh-screen recovery as Lusor Cloud. Continue with the `local-` id it returns, and end with `stop: true`. |
| `lusor_scrape` | Reads one screen as markdown or a screenshot. |
| `lusor_crawl` | Reads the start page of an Android app and the pages its rows open. The crawl's id pages through its results with `offset` while Pi runs. |
| `lusor_agent` | Runs the agent on a task with your own model key and returns its answer. |

A local call runs to its end within the call and uses no credits. Screenshots are saved as files on your computer and attached as images. `lusor_map`, `lusor_search` and `lusor_account` work on Lusor Cloud only.

## Account and phones

`lusor_account` takes an `action`:

| Action | What it does |
| --- | --- |
| `balance` | The workspace, its plan and the credits left. |
| `connect_phone` | The link and short steps to connect your own iPhone or Android phone, with `platform: "iphone"` or `"android"`. It changes nothing. |
| `catalog` | The apps a Lusor Phone can install. `search` narrows the list. |
| `installs` | The catalog installs on a phone, with each one's status. Needs `device_id`. |
| `install_app` | Installs a catalog app on a Lusor Phone, by package or name in `app_id`, with `device_id`. |
| `add_phone` | Buys Lusor Phones for the workspace, charged to the saved card. |
| `remove_phone` | Removes a Lusor Phone from the plan. The phone is wiped and the unused rest of the period is credited to the account. |
| `wipe_phone` | Erases every app, sign-in, file and setting on a Lusor Phone. The phone stays on the plan. |

`add_phone`, `remove_phone` and `wipe_phone` take two calls. The first call, without `confirm`, returns a preview and changes nothing: the price, the phones on the plan and any change in paid Lusor Inbox addresses for `add_phone` and `remove_phone`, and what will be erased for `wipe_phone`. Pi shows you the preview. Only after you agree does it call again with `confirm: true` and the preview's `preview_id`. A preview expires after 10 minutes and applies once.

## How tasks run

`lusor_scrape`, `lusor_crawl`, `lusor_search`, `lusor_agent` and `lusor_interact` start a task on a phone. Each one waits for the result for `wait_seconds` (60 by default, 600 at most). When the wait ends first, the tool returns the task's id, and the task keeps running. Call the same tool with `id` to wait again. Starting the task again would run it twice.

A phone runs one task at a time. `lusor_devices` with `action: "occupancy"` shows what is running on it.

A question the agent asks shows up in `lusor_agent`'s result. Answer it with `action: "reply"`. A question that asks for a password or a code is answered in the Lusor app.

Tasks use credits from your Lusor workspace, and each result shows the credits used.

## Scripts

Each tool declares an output schema. In a Pi `codemode` script, a call resolves to an object instead of text:

```js
const about = await tools.lusor_scrape({
  url: "app://settings/general/about",
  schema: { type: "object", properties: { model: { type: "string" } } },
});
return about.json.model;
```

`json` holds the fields the schema asked for as parsed JSON. A script gets the full markdown and every `lusor_map` address. `lusor_crawl` returns its pages with `nextOffset`: pass it as `offset` with the crawl's `id` to read the next pages. Screenshots stay out of the object: `screenshot` is a link, or a file path in local mode. A task still running resolves with `finished: false` and its `id`.

## Output size

Results stay small enough for the model's context. A screen's markdown is cut at 20,000 characters, and a crawl shows up to 24,000 characters of pages per call; pass `offset` with the crawl's `id` to read the rest. Screenshots are attached as images, at most three per result.

## Live phone panes in Rex

Inside Superlogical Rex on macOS with `rexphone` installed, run `/lusor-rex on` or set `LUSOR_REX_AUTO=1` to open or reuse a phone pane beside Pi automatically during local Android (Wi-Fi, USB, or Emulator), local iPhone (isolated-tunnel WebDriverAgent, USB `iproxy`, or Simulator) and Lusor Cloud runs. Use `/lusor-rex off` to disable it or `/lusor-rex status` to check it. Tasks running inside Rex also report status to the tab via OSC 7501.

## Learn more

- [Lusor docs](https://docs.lusor.ai)
- [`@lusor/sdk`](https://www.npmjs.com/package/@lusor/sdk), the TypeScript client these tools use

## License

MIT
