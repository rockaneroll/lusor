from http import HTTPStatus
from typing import Any

import httpx2

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.agent_device_error import AgentDeviceError
from ...models.busy import Busy
from ...models.crawl_task_input import CrawlTaskInput
from ...models.crawl_task_started import CrawlTaskStarted
from ...models.error_response import ErrorResponse
from ...types import UNSET, Response, Unset


def _get_kwargs(
    *,
    body: CrawlTaskInput,
    idempotency_key: str | Unset = UNSET,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}
    if not isinstance(idempotency_key, Unset):
        headers["Idempotency-Key"] = idempotency_key

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/v1/crawl",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse | None:
    if response.status_code == 202:
        response_202 = CrawlTaskStarted.from_dict(response.json())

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

    if response.status_code == 404:
        response_404 = ErrorResponse.from_dict(response.json())

        return response_404

    if response.status_code == 429:
        response_429 = Busy.from_dict(response.json())

        return response_429

    if response.status_code == 503:
        response_503 = ErrorResponse.from_dict(response.json())

        return response_503

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> Response[AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse]:
    return Response(
        status_code=HTTPStatus(response.status_code),
        content=response.content,
        headers=response.headers,
        parsed=_parse_response(client=client, response=response),
    )


def sync_detailed(
    *,
    client: AuthenticatedClient | Client,
    body: CrawlTaskInput,
    idempotency_key: str | Unset = UNSET,
) -> Response[AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse]:
    """Read many pages of an app

     Starts at an `app://` address and reads that page as
    `POST /v1/scrape` reads it. Then it opens each row of the page's
    list that leads to another page, in list order, and reads those
    pages too, until `limit` pages are read or every row has been
    tried. When the address names an app alone (`app://music`) and
    its first screen has a tab bar, the crawl also opens each tab
    and reads its page, before the start page's rows, then the
    pages each tab's rows open. Each page is stored as soon as it is
    read. The task is a
    session: the id is the session id, so `GET /v1/crawl/{id}` answers
    its status and pages.

    Every row and tab is opened unless `includePaths` or
    `excludePaths` leave its address out, including a row that acts
    when tapped (a number that dials, Shut Down): exclude those
    yourself. A switch, slider or picker is never tapped, nothing is
    typed, and a passcode keypad is never touched. After every move
    the crawl checks which app is on screen. When the screen shows
    another app, or cannot say which app it is, the crawl stops there
    and does not return that page. A popup, sheet, passcode or Face
    ID prompt over the app is backed out of once, by the close control
    the screen checker finds (or the Back key on Android when it finds
    none), and noted in the next page's `warning`; one that does not
    close stops the crawl. With `haltOnInterruption: true` the crawl
    stops at the first one instead, and nothing on it is pressed. With
    `freshLaunch: true` the app is stopped and launched cold before the
    start page is opened. When the phone cannot stop the app, or the stop
    fails or is refused, the app opens where it was left and the crawl
    backs out as by default.

    A crawl that stopped answers `stoppedAt: { url, handle }`, and every
    page carries its row's `metadata.handle`. Pass a handle as
    `continueFrom` (with the same `url`) to resume that crawl's list:
    `resume: "continue"` (the default) carries on from the screen as it
    is, only where it proves the same app, the list with nothing over
    it, the screen's rows at the stop's place and the stop's frame, else
    it fails `continue_unproven` with nothing tapped; `"startOver"`
    opens the address and walks the list again from its proven top past
    the rows already handled; `"goto"` opens the address and moves to
    the handle's row. A handle whose row is not found within a page of
    its place ends `handle_not_found`, that row untapped. The resumed
    crawl returns only the pages it read, and `continues` names the
    crawl it resumed.

    `maxDiscoveryDepth` is 0 to 2: 1 opens the start page's rows and
    its tabs, 2 also each tab's rows. `limit` has no maximum. Pages are returned as `markdown`
    only. Any other format, and any unsupported crawl option
    (`webhook` and the rest), is refused with a `400` that names it,
    before a phone is chosen, as is a path pattern that is not a
    regular expression.

    Price: the AI the crawl uses (its screen checks and icon naming) at
    twice its cost, whether it completes, fails, is cancelled or stores
    no page. It is not charged per screen. Phone time on a Lusor cloud
    phone and recording minutes are charged as they are for any task.

    Args:
        idempotency_key (str | Unset):
        body (CrawlTaskInput):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse]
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
    body: CrawlTaskInput,
    idempotency_key: str | Unset = UNSET,
) -> AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse | None:
    """Read many pages of an app

     Starts at an `app://` address and reads that page as
    `POST /v1/scrape` reads it. Then it opens each row of the page's
    list that leads to another page, in list order, and reads those
    pages too, until `limit` pages are read or every row has been
    tried. When the address names an app alone (`app://music`) and
    its first screen has a tab bar, the crawl also opens each tab
    and reads its page, before the start page's rows, then the
    pages each tab's rows open. Each page is stored as soon as it is
    read. The task is a
    session: the id is the session id, so `GET /v1/crawl/{id}` answers
    its status and pages.

    Every row and tab is opened unless `includePaths` or
    `excludePaths` leave its address out, including a row that acts
    when tapped (a number that dials, Shut Down): exclude those
    yourself. A switch, slider or picker is never tapped, nothing is
    typed, and a passcode keypad is never touched. After every move
    the crawl checks which app is on screen. When the screen shows
    another app, or cannot say which app it is, the crawl stops there
    and does not return that page. A popup, sheet, passcode or Face
    ID prompt over the app is backed out of once, by the close control
    the screen checker finds (or the Back key on Android when it finds
    none), and noted in the next page's `warning`; one that does not
    close stops the crawl. With `haltOnInterruption: true` the crawl
    stops at the first one instead, and nothing on it is pressed. With
    `freshLaunch: true` the app is stopped and launched cold before the
    start page is opened. When the phone cannot stop the app, or the stop
    fails or is refused, the app opens where it was left and the crawl
    backs out as by default.

    A crawl that stopped answers `stoppedAt: { url, handle }`, and every
    page carries its row's `metadata.handle`. Pass a handle as
    `continueFrom` (with the same `url`) to resume that crawl's list:
    `resume: "continue"` (the default) carries on from the screen as it
    is, only where it proves the same app, the list with nothing over
    it, the screen's rows at the stop's place and the stop's frame, else
    it fails `continue_unproven` with nothing tapped; `"startOver"`
    opens the address and walks the list again from its proven top past
    the rows already handled; `"goto"` opens the address and moves to
    the handle's row. A handle whose row is not found within a page of
    its place ends `handle_not_found`, that row untapped. The resumed
    crawl returns only the pages it read, and `continues` names the
    crawl it resumed.

    `maxDiscoveryDepth` is 0 to 2: 1 opens the start page's rows and
    its tabs, 2 also each tab's rows. `limit` has no maximum. Pages are returned as `markdown`
    only. Any other format, and any unsupported crawl option
    (`webhook` and the rest), is refused with a `400` that names it,
    before a phone is chosen, as is a path pattern that is not a
    regular expression.

    Price: the AI the crawl uses (its screen checks and icon naming) at
    twice its cost, whether it completes, fails, is cancelled or stores
    no page. It is not charged per screen. Phone time on a Lusor cloud
    phone and recording minutes are charged as they are for any task.

    Args:
        idempotency_key (str | Unset):
        body (CrawlTaskInput):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse
    """

    return sync_detailed(
        client=client,
        body=body,
        idempotency_key=idempotency_key,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient | Client,
    body: CrawlTaskInput,
    idempotency_key: str | Unset = UNSET,
) -> Response[AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse]:
    """Read many pages of an app

     Starts at an `app://` address and reads that page as
    `POST /v1/scrape` reads it. Then it opens each row of the page's
    list that leads to another page, in list order, and reads those
    pages too, until `limit` pages are read or every row has been
    tried. When the address names an app alone (`app://music`) and
    its first screen has a tab bar, the crawl also opens each tab
    and reads its page, before the start page's rows, then the
    pages each tab's rows open. Each page is stored as soon as it is
    read. The task is a
    session: the id is the session id, so `GET /v1/crawl/{id}` answers
    its status and pages.

    Every row and tab is opened unless `includePaths` or
    `excludePaths` leave its address out, including a row that acts
    when tapped (a number that dials, Shut Down): exclude those
    yourself. A switch, slider or picker is never tapped, nothing is
    typed, and a passcode keypad is never touched. After every move
    the crawl checks which app is on screen. When the screen shows
    another app, or cannot say which app it is, the crawl stops there
    and does not return that page. A popup, sheet, passcode or Face
    ID prompt over the app is backed out of once, by the close control
    the screen checker finds (or the Back key on Android when it finds
    none), and noted in the next page's `warning`; one that does not
    close stops the crawl. With `haltOnInterruption: true` the crawl
    stops at the first one instead, and nothing on it is pressed. With
    `freshLaunch: true` the app is stopped and launched cold before the
    start page is opened. When the phone cannot stop the app, or the stop
    fails or is refused, the app opens where it was left and the crawl
    backs out as by default.

    A crawl that stopped answers `stoppedAt: { url, handle }`, and every
    page carries its row's `metadata.handle`. Pass a handle as
    `continueFrom` (with the same `url`) to resume that crawl's list:
    `resume: "continue"` (the default) carries on from the screen as it
    is, only where it proves the same app, the list with nothing over
    it, the screen's rows at the stop's place and the stop's frame, else
    it fails `continue_unproven` with nothing tapped; `"startOver"`
    opens the address and walks the list again from its proven top past
    the rows already handled; `"goto"` opens the address and moves to
    the handle's row. A handle whose row is not found within a page of
    its place ends `handle_not_found`, that row untapped. The resumed
    crawl returns only the pages it read, and `continues` names the
    crawl it resumed.

    `maxDiscoveryDepth` is 0 to 2: 1 opens the start page's rows and
    its tabs, 2 also each tab's rows. `limit` has no maximum. Pages are returned as `markdown`
    only. Any other format, and any unsupported crawl option
    (`webhook` and the rest), is refused with a `400` that names it,
    before a phone is chosen, as is a path pattern that is not a
    regular expression.

    Price: the AI the crawl uses (its screen checks and icon naming) at
    twice its cost, whether it completes, fails, is cancelled or stores
    no page. It is not charged per screen. Phone time on a Lusor cloud
    phone and recording minutes are charged as they are for any task.

    Args:
        idempotency_key (str | Unset):
        body (CrawlTaskInput):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse]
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
    body: CrawlTaskInput,
    idempotency_key: str | Unset = UNSET,
) -> AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse | None:
    """Read many pages of an app

     Starts at an `app://` address and reads that page as
    `POST /v1/scrape` reads it. Then it opens each row of the page's
    list that leads to another page, in list order, and reads those
    pages too, until `limit` pages are read or every row has been
    tried. When the address names an app alone (`app://music`) and
    its first screen has a tab bar, the crawl also opens each tab
    and reads its page, before the start page's rows, then the
    pages each tab's rows open. Each page is stored as soon as it is
    read. The task is a
    session: the id is the session id, so `GET /v1/crawl/{id}` answers
    its status and pages.

    Every row and tab is opened unless `includePaths` or
    `excludePaths` leave its address out, including a row that acts
    when tapped (a number that dials, Shut Down): exclude those
    yourself. A switch, slider or picker is never tapped, nothing is
    typed, and a passcode keypad is never touched. After every move
    the crawl checks which app is on screen. When the screen shows
    another app, or cannot say which app it is, the crawl stops there
    and does not return that page. A popup, sheet, passcode or Face
    ID prompt over the app is backed out of once, by the close control
    the screen checker finds (or the Back key on Android when it finds
    none), and noted in the next page's `warning`; one that does not
    close stops the crawl. With `haltOnInterruption: true` the crawl
    stops at the first one instead, and nothing on it is pressed. With
    `freshLaunch: true` the app is stopped and launched cold before the
    start page is opened. When the phone cannot stop the app, or the stop
    fails or is refused, the app opens where it was left and the crawl
    backs out as by default.

    A crawl that stopped answers `stoppedAt: { url, handle }`, and every
    page carries its row's `metadata.handle`. Pass a handle as
    `continueFrom` (with the same `url`) to resume that crawl's list:
    `resume: "continue"` (the default) carries on from the screen as it
    is, only where it proves the same app, the list with nothing over
    it, the screen's rows at the stop's place and the stop's frame, else
    it fails `continue_unproven` with nothing tapped; `"startOver"`
    opens the address and walks the list again from its proven top past
    the rows already handled; `"goto"` opens the address and moves to
    the handle's row. A handle whose row is not found within a page of
    its place ends `handle_not_found`, that row untapped. The resumed
    crawl returns only the pages it read, and `continues` names the
    crawl it resumed.

    `maxDiscoveryDepth` is 0 to 2: 1 opens the start page's rows and
    its tabs, 2 also each tab's rows. `limit` has no maximum. Pages are returned as `markdown`
    only. Any other format, and any unsupported crawl option
    (`webhook` and the rest), is refused with a `400` that names it,
    before a phone is chosen, as is a path pattern that is not a
    regular expression.

    Price: the AI the crawl uses (its screen checks and icon naming) at
    twice its cost, whether it completes, fails, is cancelled or stores
    no page. It is not charged per screen. Phone time on a Lusor cloud
    phone and recording minutes are charged as they are for any task.

    Args:
        idempotency_key (str | Unset):
        body (CrawlTaskInput):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        AgentDeviceError | ErrorResponse | Busy | CrawlTaskStarted | ErrorResponse
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
            idempotency_key=idempotency_key,
        )
    ).parsed
