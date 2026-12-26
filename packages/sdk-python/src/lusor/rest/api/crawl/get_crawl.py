from http import HTTPStatus
from typing import Any
from urllib.parse import quote
from uuid import UUID

import httpx2

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.crawl_task_status import CrawlTaskStatus
from ...models.error_response import ErrorResponse
from ...types import UNSET, Response, Unset


def _get_kwargs(
    id: str,
    *,
    workspace_id: UUID | Unset = UNSET,
    expires_in: int | Unset = UNSET,
) -> dict[str, Any]:

    params: dict[str, Any] = {}

    json_workspace_id: str | Unset = UNSET
    if not isinstance(workspace_id, Unset):
        json_workspace_id = str(workspace_id)
    params["workspaceId"] = json_workspace_id

    params["expiresIn"] = expires_in

    params = {k: v for k, v in params.items() if v is not UNSET and v is not None}

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/v1/crawl/{id}".format(
            id=quote(str(id), safe=""),
        ),
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> CrawlTaskStatus | ErrorResponse | None:
    if response.status_code == 200:
        response_200 = CrawlTaskStatus.from_dict(response.json())

        return response_200

    if response.status_code == 401:
        response_401 = ErrorResponse.from_dict(response.json())

        return response_401

    if response.status_code == 404:
        response_404 = ErrorResponse.from_dict(response.json())

        return response_404

    if response.status_code == 503:
        response_503 = ErrorResponse.from_dict(response.json())

        return response_503

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> Response[CrawlTaskStatus | ErrorResponse]:
    return Response(
        status_code=HTTPStatus(response.status_code),
        content=response.content,
        headers=response.headers,
        parsed=_parse_response(client=client, response=response),
    )


def sync_detailed(
    id: str,
    *,
    client: AuthenticatedClient | Client,
    workspace_id: UUID | Unset = UNSET,
    expires_in: int | Unset = UNSET,
) -> Response[CrawlTaskStatus | ErrorResponse]:
    """Get a crawl's status and pages

     Returns the crawl's current status and pages. `status` is `scraping`
    while the task waits for its phone or works, and `completed`, `failed`
    or `cancelled` once it ended; the first read that says `completed`
    carries every page.

    While the crawl runs, `data` holds the pages stored so far. Once it
    completed, `data` is exactly the pages its answer lists. A crawl that
    failed or was cancelled keeps the pages it stored. `creditsUsed` is
    what the task was charged so far: the AI the crawl used, at twice
    its cost, and Lusor cloud phone minutes and recording minutes as for
    any task. A crawl is not charged per screen.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[CrawlTaskStatus | ErrorResponse]
    """

    kwargs = _get_kwargs(
        id=id,
        workspace_id=workspace_id,
        expires_in=expires_in,
    )

    response = client.get_httpx_client().request(
        **kwargs,
    )

    return _build_response(client=client, response=response)


def sync(
    id: str,
    *,
    client: AuthenticatedClient | Client,
    workspace_id: UUID | Unset = UNSET,
    expires_in: int | Unset = UNSET,
) -> CrawlTaskStatus | ErrorResponse | None:
    """Get a crawl's status and pages

     Returns the crawl's current status and pages. `status` is `scraping`
    while the task waits for its phone or works, and `completed`, `failed`
    or `cancelled` once it ended; the first read that says `completed`
    carries every page.

    While the crawl runs, `data` holds the pages stored so far. Once it
    completed, `data` is exactly the pages its answer lists. A crawl that
    failed or was cancelled keeps the pages it stored. `creditsUsed` is
    what the task was charged so far: the AI the crawl used, at twice
    its cost, and Lusor cloud phone minutes and recording minutes as for
    any task. A crawl is not charged per screen.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        CrawlTaskStatus | ErrorResponse
    """

    return sync_detailed(
        id=id,
        client=client,
        workspace_id=workspace_id,
        expires_in=expires_in,
    ).parsed


async def asyncio_detailed(
    id: str,
    *,
    client: AuthenticatedClient | Client,
    workspace_id: UUID | Unset = UNSET,
    expires_in: int | Unset = UNSET,
) -> Response[CrawlTaskStatus | ErrorResponse]:
    """Get a crawl's status and pages

     Returns the crawl's current status and pages. `status` is `scraping`
    while the task waits for its phone or works, and `completed`, `failed`
    or `cancelled` once it ended; the first read that says `completed`
    carries every page.

    While the crawl runs, `data` holds the pages stored so far. Once it
    completed, `data` is exactly the pages its answer lists. A crawl that
    failed or was cancelled keeps the pages it stored. `creditsUsed` is
    what the task was charged so far: the AI the crawl used, at twice
    its cost, and Lusor cloud phone minutes and recording minutes as for
    any task. A crawl is not charged per screen.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[CrawlTaskStatus | ErrorResponse]
    """

    kwargs = _get_kwargs(
        id=id,
        workspace_id=workspace_id,
        expires_in=expires_in,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    id: str,
    *,
    client: AuthenticatedClient | Client,
    workspace_id: UUID | Unset = UNSET,
    expires_in: int | Unset = UNSET,
) -> CrawlTaskStatus | ErrorResponse | None:
    """Get a crawl's status and pages

     Returns the crawl's current status and pages. `status` is `scraping`
    while the task waits for its phone or works, and `completed`, `failed`
    or `cancelled` once it ended; the first read that says `completed`
    carries every page.

    While the crawl runs, `data` holds the pages stored so far. Once it
    completed, `data` is exactly the pages its answer lists. A crawl that
    failed or was cancelled keeps the pages it stored. `creditsUsed` is
    what the task was charged so far: the AI the crawl used, at twice
    its cost, and Lusor cloud phone minutes and recording minutes as for
    any task. A crawl is not charged per screen.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        CrawlTaskStatus | ErrorResponse
    """

    return (
        await asyncio_detailed(
            id=id,
            client=client,
            workspace_id=workspace_id,
            expires_in=expires_in,
        )
    ).parsed
