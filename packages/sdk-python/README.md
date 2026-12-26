# Lusor for Python

Turn mobile apps into agent-ready data from Python. Scrape, crawl and interact with mobile app data on iOS and Android devices. The client covers every call in Lusor's public REST API, with the same field names, statuses, and errors as the TypeScript SDK `@lusor/sdk`, in Python's snake case.

This package is not on PyPI. Install it from a wheel built from this directory:

```bash
uv build --wheel          # writes dist/lusor-<version>-py3-none-any.whl
pip install dist/lusor-*.whl
```

It needs Python 3.11 or later.

## Quickstart

Create an API key in the Lusor dashboard under **Settings › API Keys**. A key belongs to one workspace.

```python
from lusor import Lusor

lusor = Lusor(api_key="...")

about = lusor.scrape("app://settings/general/about", formats=["markdown"])
print(about.markdown)

screens = lusor.map("app://settings", search="about")
print([link.url for link in screens.links])

task = lusor.agent(prompt="What iOS version is this iPhone on?")
print(task.status, task.data)

phone = lusor.devices.list()[0]
print([app.package for app in phone.list_apps().apps])
```

`api_key` must be a string of printable ASCII with no spaces or line breaks; anything else raises `TypeError` or `ValueError` before any request, and the error does not repeat it. The client sends it on each request and keeps it nowhere else: neither the client nor its handles print, pickle or copy it, and no error carries it. Pickling a client raises `TypeError`; create a new client where you need one.

[`examples/quickstart.py`](examples/quickstart.py) runs the first three calls. Set `LUSOR_API_KEY`, and set `LUSOR_BASE_URL` to send the requests somewhere other than `https://api.lusor.ai`.

## Calls

| Method | Request | Returns |
|---|---|---|
| `scrape(url, ...)` | `POST /v1/scrape`, then `GET /v1/scrape/{id}` until the task ends | The document: `markdown`, `json`, `screenshot`, `screenshots`, `metadata` |
| `start_scrape(url, ...)` | `POST /v1/scrape` | `id` and `live_view_url` |
| `get_scrape_status(id)` | `GET /v1/scrape/{id}` | `status`, and the document once completed |
| `agent(prompt, ...)` | `POST /v1/agent`, then `GET /v1/agent/{id}` until the task ends | `status`, `data`, `error`, `credits_used`, `recording_url` |
| `start_agent(prompt, ...)` | `POST /v1/agent` | `id` and `live_view_url` |
| `get_agent_status(id)` | `GET /v1/agent/{id}` | `status` and, once ended, `data` |
| `map(url, search=, limit=)` | `POST /v1/map` | `links` (`url`, `title`), `coverage`, `checked_at`, `message` |
| `crawl(url, ...)` | `POST /v1/crawl`, then `GET /v1/crawl/{id}` until the crawl ends | `status`, `data` (the pages), `error` |
| `start_crawl(url, ...)` | `POST /v1/crawl` | `id` |
| `get_crawl_status(id)` | `GET /v1/crawl/{id}` | `status` and the pages read so far |
| `get_crawl_errors(id)` | `GET /v1/crawl/{id}/errors` | The pages the crawl could not read |
| `interact(target, prompt=, code= or direct=, ...)` | `POST /v1/interact` (an address) or `POST /v1/interact/{id}` (a task id), then `GET /v1/interact/{id}` | `(id, status)`: the task id for the next turn, and the turn's result |
| `interact(direct=, device=)` | `POST /v1/interact` on the screen the phone shows, then `GET /v1/interact/{id}` | `(id, status)`, as above |
| `interact(url, ...)` with none of `prompt`, `code` and `direct` | `POST /v1/interact`, then `GET /v1/scrape/{id}` until the task ends | The scrape's document, as `scrape()` returns it |
| `start_interact(target, ...)` | `POST /v1/interact` or `POST /v1/interact/{id}` | `id` |
| `get_interact_status(id)` | `GET /v1/interact/{id}` | `status` and, once ended, the result |
| `stop_interaction(id)` | `POST /v1/interact/{id}/stop` | The stopped task |

Options use snake case: `max_screens`, `max_credits`, `workspace_id`, `expires_in`. On `agent()`, `start_agent()`, `scrape()` and `start_scrape()`, `read` (`"hybrid"`, `"tree"` or `"screen"`, which is in beta) sets how the run reads the phone's screen; without it the run reads `"hybrid"`, the default. A scrape reads each page from the screen picture, so it takes `"hybrid"` or `"screen"`; the API answers `read="tree"` with a 400. The SDK sends them as the API's camel-case fields. `idempotency_key` is sent as the `Idempotency-Key` header. Results are the models in `lusor.rest.models`, with snake-case attributes. A field the API adds later is kept in a model's `additional_properties`.

`formats` takes the API's own values: `"markdown"`, `"screenshot"`, `{"type": "screenshot", "fullPage": True}`, and `{"type": "json", "schema": {...}}`. Read a `json` field with `doc.json["version"]`.

## Phones, runs and records

A phone and a run each have a handle that carries every call on it. Everything else is a resource with its own methods.

```python
phone = lusor.device("phone-id")          # or one of lusor.devices.list()
phone.list_apps()
phone.app_installs.list()
phone.sessions.list()

run = lusor.session(task_id)              # any agent, scrape, crawl or interact task id
run.events()
run.answer(body={"correlation_id": question_id, "response": "yes"})
run.continue_(body={"prompt": "Now open Wi-Fi"})
[r.id for r in lusor.sessions.list()]

lusor.agents.list()
lusor.routines.list(workspace_id, agent_id)
lusor.datasets.create(session_id, body={"run_id": run_id, "name": "Prices"})
lusor.health.check()
```

- `lusor.device(id)` reads the API key's workspace once, on its first call; pass `workspace_id=` to skip that read. `lusor.devices.list()` and `lusor.devices.list_in_workspace(workspace_id)` return handles; a handle's `info` is the phone's row. `lusor.devices` also has `preview_deploy`, `deploy` and `list_internet_locations`.
- `lusor.sessions.list()` returns `Session` handles, and `lusor.agents.turns.create(...)` returns the new turn's `Session`. `continue_` has a trailing underscore because `continue` is a Python keyword.
- A method's arguments are the request's path and query parameters, in snake case, and `body`. `body` takes the request model from `lusor.rest.models` or a dict with the API's own field names.
- Reads are retried as below. Writes are sent once.

### Event streams

`phone.app_installs.events()` returns an `EventStream` that yields each event as it arrives. Its connection stays open until the stream ends, its `with` block exits or you call `close()`. An iterator you keep (`events = iter(stream)`) and stop reading holds the connection open, so open the stream with `with` or call `close()`. A stream cannot be pickled or copied.

```python
with phone.app_installs.events() as stream:
    for event in stream:
        print(event.event, event.data)
```

A stream waits up to 120 seconds for its next byte, then raises `LusorTimeoutError`.

### Drive a phone

The phone handle carries the phone's own calls: its apps, installs, settings and runs. To tap, swipe, type or read the screen, send `direct` actions or a flat `phone.*` script in `code` to `interact()`. They run in a tracked task, with no model.

```python
task_id, turn = lusor.interact(
    device="phone-id",
    direct=[{"type": "home"}, {"type": "tap", "x": 200, "y": 640}, {"type": "screenshot"}],
)
lusor.interact(task_id, direct={"type": "back"})
lusor.interact(task_id, code='await phone.tap({ text: "Wi-Fi" });')
lusor.interact(task_id, prompt="Open Wi-Fi")
```

### Restart a phone

```python
restart = phone.restart()
print(restart.state)  # "back", or "needs_unlock" when the phone came back locked
```

`restart()` restarts the phone once and waits for it to reconnect. It reads the restart's progress every `poll_interval` seconds (default 5) for up to `timeout` seconds (default 300). Nothing on the phone is erased. Lusor Phones, Android phones with full access and paired iPhones that are online can be restarted.

- A refused restart raises `LusorApiError` and nothing is restarted. A 409 carries `not_supported`, `full_access_required` (an Android phone in limited access), `device_offline` (an offline Android phone) or `phone_busy` (the phone runs a task, or is restarting, resetting or still being set up). A 402 carries `billing_required` when no paid plan covers the phone.
- A failed restart raises `LusorError` with its reason.
- A phone not back in time raises `LusorTimeoutError`. The restart goes on, and `get_restart()` reads it.
- When the restart's answer is lost, `restart()` reads the progress once, within `timeout`, instead of restarting again.

`start_restart()` starts a restart and returns at once without waiting.

## Waiting for a task

`scrape()`, `agent()`, `interact()` and `crawl()` start a task and read its status every `poll_interval` seconds (default 2, at least 1; 5 for `crawl()`). A task reads `processing` while it waits for its phone or works.

- `agent()` returns when the status is `completed`, `failed`, `cancelled`, or `awaiting_human`. Check `status` and `error` on the result.
- `scrape()` returns the document when the status is `completed`. It raises `LusorError` with the task's reason when the task failed or was cancelled, for example a path step that the screen does not show.
- `interact()` returns as `agent()` does, and `crawl()` when the crawl is `completed`, `failed` or `cancelled`. `interact(url)` with neither `prompt` nor `code` returns as `scrape()` does.
- Each stops after `timeout` seconds (default 900, 3600 for `crawl()`) and raise `LusorTimeoutError` with the task id. The task keeps running on the phone. Read it later with `get_agent_status(id)` or `get_scrape_status(id)`. Pass `timeout=0` to wait for as long as the task runs.

A task's status reads keep the `workspace_id` you started it with.

## Errors and repeats

Every failure is a `LusorError`:

- `LusorApiError`: the API answered with an error status. Branch on `error`, the API's code, such as `device_busy`, `device_required`, or `credits_exhausted`. `status_code` is the HTTP status, `body` is the decoded answer (a device refusal lists `devices`), or its text when the answer is not JSON, such as an error page from the network in front of the API, and `headers` carries `Retry-After`.
- `LusorTimeoutError`: a request ran longer than the client's `timeout` (default 60 seconds, 90 for `set_internet_location()`), or a wait ran out.
- `LusorError`: a scrape that ended without a document, a failed restart, a connection failure, or an answer the SDK cannot read, such as one missing a required field.

The SDK sends each start and map request once and never repeats it on its own, because a repeated start can start a second task.

A start that raised `LusorTimeoutError`, or `LusorError` for a connection failure, may have started its task anyway. If you have the task's id, read the task with `get_agent_status(id)` or `get_scrape_status(id)` instead of starting it again. A wait that ran out names its task's id in the error. If you have no id and repeat the start yourself, pass the same `idempotency_key` both times so the API can recognize the repeat. A late repeat can still run the task a second time.

A `map()` repeated with the same `idempotency_key` and the same arguments within 24 hours returns the first answer and is not charged again. A map that was refused or failed does not use up its key.

A status read is retried after a 408, 429, 502, 503, or 504, up to 3 attempts in all. A retry waits for `Retry-After`, or 1 second and then 2 seconds. Inside `agent()` and `scrape()`, a retry that would pass the wait's `timeout` raises `LusorTimeoutError` instead.

## Not in this package yet

- `search`.
- An async client.

## Generated and handwritten code

`lusor.rest` and `src/lusor/_surface.py` (the resources and the `Device` and `Session` handles) are generated from the API's OpenAPI document and rewritten on every regeneration. `Lusor`, its flat app-data calls, the phone handle's waiting `restart()`, and the errors are handwritten in `src/lusor/_client.py`, `src/lusor/_base.py` and `src/lusor/_errors.py`.
