from http import HTTPStatus
from typing import Any

import httpx2

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.agent_device_error import AgentDeviceError
from ...models.busy import Busy
from ...models.error_response import ErrorResponse
from ...models.interact_start_input import InteractStartInput
from ...models.interact_task_started import InteractTaskStarted
from ...types import UNSET, Response, Unset


def _get_kwargs(
    *,
    body: InteractStartInput,
    idempotency_key: str | Unset = UNSET,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}
    if not isinstance(idempotency_key, Unset):
        headers["Idempotency-Key"] = idempotency_key

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/v1/interact",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted | None:
    if response.status_code == 202:
        response_202 = InteractTaskStarted.from_dict(response.json())

        return response_202

    if response.status_code == 400:

        def _parse_response_400(data: object) -> AgentDeviceError | ErrorResponse:
            try:
                if not isinstance(data, dict):
                    raise TypeError()
                response_400_type_0 = AgentDeviceError.from_dict(data)

                return response_400_type_0
            except (TypeError, ValueError, AttributeError, KeyError):
                pass
            if not isinstance(data, dict):
                raise TypeError()
            response_400_type_1 = ErrorResponse.from_dict(data)

            return response_400_type_1

        response_400 = _parse_response_400(response.json())

        return response_400

    if response.status_code == 401:
        response_401 = ErrorResponse.from_dict(response.json())

        return response_401

    if response.status_code == 402:
        response_402 = ErrorResponse.from_dict(response.json())

        return response_402

    if response.status_code == 403:
        response_403 = ErrorResponse.from_dict(response.json())

        return response_403

    if response.status_code == 429:
        response_429 = Busy.from_dict(response.json())

        return response_429

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> Response[AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted]:
    return Response(
        status_code=HTTPStatus(response.status_code),
        content=response.content,
        headers=response.headers,
        parsed=_parse_response(client=client, response=response),
    )


def sync_detailed(
    *,
    client: AuthenticatedClient | Client,
    body: InteractStartInput,
    idempotency_key: str | Unset = UNSET,
) -> Response[AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted]:
    """Start a task on a phone and run its first turn

     Opens an address and runs a `prompt` for the agent, a `code` script
    or `direct` phone actions on the screen it reaches, in one task. The
    address opens exactly as `POST /v1/scrape` opens it, with the same
    addresses, refusals and phone choice, and the task is queued behind a
    busy phone and keyed by `Idempotency-Key` as a scrape is. Read the
    turn with `GET /v1/interact/{id}`; send the next turn with
    `POST /v1/interact/{id}` and end it with `POST /v1/interact/{id}/stop`.

    With `direct`, `url` is optional: without it the actions run on the
    screen the phone shows, and `freshLaunch` is a `400 bad_request`.
    `direct` runs one action or a list of them in order, with no model
    and no script runner. `state` returns snapshot `seq` and element
    `ref`s (`e0..eN`), `tap` and `fill` accept `{ ref, seq? }` or
    declarative selectors (failing with `stale_ref` and a fresh `screen`
    when a ref is stale), and `code` scripts use the flat `phone` handle
    (`phone.snapshot()`, `phone.screenshot()`, `phone.tap(target)`,
    `phone.longTap(target)`, `phone.type(target, text)`,
    `phone.press(key, target?)`, `phone.back()`, `phone.home()`,
    `phone.scroll(direction)`, `phone.swipe(from, to)`,
    `phone.open(target, opts?)`, `phone.wait(msOrTarget, opts?)`,
    `phone.text(target)`, `phone.visible(target)`, `phone.count(target)`,
    plus `phone.clipboard`, `phone.notifications`, and `phone.files`),
    passing targets directly (`"e4"`, `{ ref, seq? }`,
    `{ text | desc | id | res, index? }`, `{ describe }`, or `{ x, y }`).

    Opening the address is not charged. The turn is charged as a turn:
    a script by its runner minutes, a prompt by the AI it uses, and
    `direct` actions nothing. With
    `formats`, the screen the turn ends on is read once and charged as a
    one-screen scrape: 1 credit, plus 4 for `{type: "json"}`. A request
    refused before a phone is chosen is not charged.

    A popup, sheet, passcode or Face ID prompt over the app while the
    address opens is backed out of once, by the close control the
    screen checker finds (or the Back key on Android when it finds
    none); one that does not close fails the task before the turn runs.
    With `haltOnInterruption: true` the task stops at the first one
    instead, and nothing on it is pressed.

    With `freshLaunch: true` the address's app is stopped and launched
    cold, so the open starts on its first screen instead of backing out
    of wherever the app was left. When the phone cannot stop the app, or
    the stop fails or is refused, the open backs out as by default.

    With none of `prompt`, `code` and `direct` the request is a scrape:
    it starts the same task `POST /v1/scrape` starts, read with
    `GET /v1/scrape/{id}`, at the same price. That includes the system
    reads `app://clipboard`, `app://notifications` and
    `app://notifications/<app>`, which read the phone itself. They open
    no screen, so with `prompt`, `code` or `direct` they are a
    `400 bad_request` and nothing runs.

    Args:
        idempotency_key (str | Unset):
        body (InteractStartInput): An address, and at most one of `prompt`, `code` and `direct`.
            With
            none the request is a scrape and takes scrape's options, `app` and
            `maxScreens` included, and `haltOnInterruption` is a
            `400 bad_request`; with one, `app` and `maxScreens` are a
            `400 bad_request`. Without them `read: tree` is a `400 bad_request`,
            as on scrape; with `prompt` or `code`, or `direct` with `url`, the
            address is not opened and the task fails, saying why. `direct` may
            leave out `url` and run on the screen the phone shows.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted]
    """

    kwargs = _get_kwargs(
        body=body,
        idempotency_key=idempotency_key,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    *,
    client: AuthenticatedClient | Client,
    body: InteractStartInput,
    idempotency_key: str | Unset = UNSET,
) -> AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted | None:
    """Start a task on a phone and run its first turn

     Opens an address and runs a `prompt` for the agent, a `code` script
    or `direct` phone actions on the screen it reaches, in one task. The
    address opens exactly as `POST /v1/scrape` opens it, with the same
    addresses, refusals and phone choice, and the task is queued behind a
    busy phone and keyed by `Idempotency-Key` as a scrape is. Read the
    turn with `GET /v1/interact/{id}`; send the next turn with
    `POST /v1/interact/{id}` and end it with `POST /v1/interact/{id}/stop`.

    With `direct`, `url` is optional: without it the actions run on the
    screen the phone shows, and `freshLaunch` is a `400 bad_request`.
    `direct` runs one action or a list of them in order, with no model
    and no script runner. `state` returns snapshot `seq` and element
    `ref`s (`e0..eN`), `tap` and `fill` accept `{ ref, seq? }` or
    declarative selectors (failing with `stale_ref` and a fresh `screen`
    when a ref is stale), and `code` scripts use the flat `phone` handle
    (`phone.snapshot()`, `phone.screenshot()`, `phone.tap(target)`,
    `phone.longTap(target)`, `phone.type(target, text)`,
    `phone.press(key, target?)`, `phone.back()`, `phone.home()`,
    `phone.scroll(direction)`, `phone.swipe(from, to)`,
    `phone.open(target, opts?)`, `phone.wait(msOrTarget, opts?)`,
    `phone.text(target)`, `phone.visible(target)`, `phone.count(target)`,
    plus `phone.clipboard`, `phone.notifications`, and `phone.files`),
    passing targets directly (`"e4"`, `{ ref, seq? }`,
    `{ text | desc | id | res, index? }`, `{ describe }`, or `{ x, y }`).

    Opening the address is not charged. The turn is charged as a turn:
    a script by its runner minutes, a prompt by the AI it uses, and
    `direct` actions nothing. With
    `formats`, the screen the turn ends on is read once and charged as a
    one-screen scrape: 1 credit, plus 4 for `{type: "json"}`. A request
    refused before a phone is chosen is not charged.

    A popup, sheet, passcode or Face ID prompt over the app while the
    address opens is backed out of once, by the close control the
    screen checker finds (or the Back key on Android when it finds
    none); one that does not close fails the task before the turn runs.
    With `haltOnInterruption: true` the task stops at the first one
    instead, and nothing on it is pressed.

    With `freshLaunch: true` the address's app is stopped and launched
    cold, so the open starts on its first screen instead of backing out
    of wherever the app was left. When the phone cannot stop the app, or
    the stop fails or is refused, the open backs out as by default.

    With none of `prompt`, `code` and `direct` the request is a scrape:
    it starts the same task `POST /v1/scrape` starts, read with
    `GET /v1/scrape/{id}`, at the same price. That includes the system
    reads `app://clipboard`, `app://notifications` and
    `app://notifications/<app>`, which read the phone itself. They open
    no screen, so with `prompt`, `code` or `direct` they are a
    `400 bad_request` and nothing runs.

    Args:
        idempotency_key (str | Unset):
        body (InteractStartInput): An address, and at most one of `prompt`, `code` and `direct`.
            With
            none the request is a scrape and takes scrape's options, `app` and
            `maxScreens` included, and `haltOnInterruption` is a
            `400 bad_request`; with one, `app` and `maxScreens` are a
            `400 bad_request`. Without them `read: tree` is a `400 bad_request`,
            as on scrape; with `prompt` or `code`, or `direct` with `url`, the
            address is not opened and the task fails, saying why. `direct` may
            leave out `url` and run on the screen the phone shows.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted
    """

    return sync_detailed(
        client=client,
        body=body,
        idempotency_key=idempotency_key,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient | Client,
    body: InteractStartInput,
    idempotency_key: str | Unset = UNSET,
) -> Response[AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted]:
    """Start a task on a phone and run its first turn

     Opens an address and runs a `prompt` for the agent, a `code` script
    or `direct` phone actions on the screen it reaches, in one task. The
    address opens exactly as `POST /v1/scrape` opens it, with the same
    addresses, refusals and phone choice, and the task is queued behind a
    busy phone and keyed by `Idempotency-Key` as a scrape is. Read the
    turn with `GET /v1/interact/{id}`; send the next turn with
    `POST /v1/interact/{id}` and end it with `POST /v1/interact/{id}/stop`.

    With `direct`, `url` is optional: without it the actions run on the
    screen the phone shows, and `freshLaunch` is a `400 bad_request`.
    `direct` runs one action or a list of them in order, with no model
    and no script runner. `state` returns snapshot `seq` and element
    `ref`s (`e0..eN`), `tap` and `fill` accept `{ ref, seq? }` or
    declarative selectors (failing with `stale_ref` and a fresh `screen`
    when a ref is stale), and `code` scripts use the flat `phone` handle
    (`phone.snapshot()`, `phone.screenshot()`, `phone.tap(target)`,
    `phone.longTap(target)`, `phone.type(target, text)`,
    `phone.press(key, target?)`, `phone.back()`, `phone.home()`,
    `phone.scroll(direction)`, `phone.swipe(from, to)`,
    `phone.open(target, opts?)`, `phone.wait(msOrTarget, opts?)`,
    `phone.text(target)`, `phone.visible(target)`, `phone.count(target)`,
    plus `phone.clipboard`, `phone.notifications`, and `phone.files`),
    passing targets directly (`"e4"`, `{ ref, seq? }`,
    `{ text | desc | id | res, index? }`, `{ describe }`, or `{ x, y }`).

    Opening the address is not charged. The turn is charged as a turn:
    a script by its runner minutes, a prompt by the AI it uses, and
    `direct` actions nothing. With
    `formats`, the screen the turn ends on is read once and charged as a
    one-screen scrape: 1 credit, plus 4 for `{type: "json"}`. A request
    refused before a phone is chosen is not charged.

    A popup, sheet, passcode or Face ID prompt over the app while the
    address opens is backed out of once, by the close control the
    screen checker finds (or the Back key on Android when it finds
    none); one that does not close fails the task before the turn runs.
    With `haltOnInterruption: true` the task stops at the first one
    instead, and nothing on it is pressed.

    With `freshLaunch: true` the address's app is stopped and launched
    cold, so the open starts on its first screen instead of backing out
    of wherever the app was left. When the phone cannot stop the app, or
    the stop fails or is refused, the open backs out as by default.

    With none of `prompt`, `code` and `direct` the request is a scrape:
    it starts the same task `POST /v1/scrape` starts, read with
    `GET /v1/scrape/{id}`, at the same price. That includes the system
    reads `app://clipboard`, `app://notifications` and
    `app://notifications/<app>`, which read the phone itself. They open
    no screen, so with `prompt`, `code` or `direct` they are a
    `400 bad_request` and nothing runs.

    Args:
        idempotency_key (str | Unset):
        body (InteractStartInput): An address, and at most one of `prompt`, `code` and `direct`.
            With
            none the request is a scrape and takes scrape's options, `app` and
            `maxScreens` included, and `haltOnInterruption` is a
            `400 bad_request`; with one, `app` and `maxScreens` are a
            `400 bad_request`. Without them `read: tree` is a `400 bad_request`,
            as on scrape; with `prompt` or `code`, or `direct` with `url`, the
            address is not opened and the task fails, saying why. `direct` may
            leave out `url` and run on the screen the phone shows.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted]
    """

    kwargs = _get_kwargs(
        body=body,
        idempotency_key=idempotency_key,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    *,
    client: AuthenticatedClient | Client,
    body: InteractStartInput,
    idempotency_key: str | Unset = UNSET,
) -> AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted | None:
    """Start a task on a phone and run its first turn

     Opens an address and runs a `prompt` for the agent, a `code` script
    or `direct` phone actions on the screen it reaches, in one task. The
    address opens exactly as `POST /v1/scrape` opens it, with the same
    addresses, refusals and phone choice, and the task is queued behind a
    busy phone and keyed by `Idempotency-Key` as a scrape is. Read the
    turn with `GET /v1/interact/{id}`; send the next turn with
    `POST /v1/interact/{id}` and end it with `POST /v1/interact/{id}/stop`.

    With `direct`, `url` is optional: without it the actions run on the
    screen the phone shows, and `freshLaunch` is a `400 bad_request`.
    `direct` runs one action or a list of them in order, with no model
    and no script runner. `state` returns snapshot `seq` and element
    `ref`s (`e0..eN`), `tap` and `fill` accept `{ ref, seq? }` or
    declarative selectors (failing with `stale_ref` and a fresh `screen`
    when a ref is stale), and `code` scripts use the flat `phone` handle
    (`phone.snapshot()`, `phone.screenshot()`, `phone.tap(target)`,
    `phone.longTap(target)`, `phone.type(target, text)`,
    `phone.press(key, target?)`, `phone.back()`, `phone.home()`,
    `phone.scroll(direction)`, `phone.swipe(from, to)`,
    `phone.open(target, opts?)`, `phone.wait(msOrTarget, opts?)`,
    `phone.text(target)`, `phone.visible(target)`, `phone.count(target)`,
    plus `phone.clipboard`, `phone.notifications`, and `phone.files`),
    passing targets directly (`"e4"`, `{ ref, seq? }`,
    `{ text | desc | id | res, index? }`, `{ describe }`, or `{ x, y }`).

    Opening the address is not charged. The turn is charged as a turn:
    a script by its runner minutes, a prompt by the AI it uses, and
    `direct` actions nothing. With
    `formats`, the screen the turn ends on is read once and charged as a
    one-screen scrape: 1 credit, plus 4 for `{type: "json"}`. A request
    refused before a phone is chosen is not charged.

    A popup, sheet, passcode or Face ID prompt over the app while the
    address opens is backed out of once, by the close control the
    screen checker finds (or the Back key on Android when it finds
    none); one that does not close fails the task before the turn runs.
    With `haltOnInterruption: true` the task stops at the first one
    instead, and nothing on it is pressed.

    With `freshLaunch: true` the address's app is stopped and launched
    cold, so the open starts on its first screen instead of backing out
    of wherever the app was left. When the phone cannot stop the app, or
    the stop fails or is refused, the open backs out as by default.

    With none of `prompt`, `code` and `direct` the request is a scrape:
    it starts the same task `POST /v1/scrape` starts, read with
    `GET /v1/scrape/{id}`, at the same price. That includes the system
    reads `app://clipboard`, `app://notifications` and
    `app://notifications/<app>`, which read the phone itself. They open
    no screen, so with `prompt`, `code` or `direct` they are a
    `400 bad_request` and nothing runs.

    Args:
        idempotency_key (str | Unset):
        body (InteractStartInput): An address, and at most one of `prompt`, `code` and `direct`.
            With
            none the request is a scrape and takes scrape's options, `app` and
            `maxScreens` included, and `haltOnInterruption` is a
            `400 bad_request`; with one, `app` and `maxScreens` are a
            `400 bad_request`. Without them `read: tree` is a `400 bad_request`,
            as on scrape; with `prompt` or `code`, or `direct` with `url`, the
            address is not opened and the task fails, saying why. `direct` may
            leave out `url` and run on the screen the phone shows.

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        AgentDeviceError | ErrorResponse | Busy | ErrorResponse | InteractTaskStarted
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
            idempotency_key=idempotency_key,
        )
    ).parsed
