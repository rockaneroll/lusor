from http import HTTPStatus
from typing import Any
from urllib.parse import quote
from uuid import UUID

import httpx2

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.crawl_errors import CrawlErrors
from ...models.error_response import ErrorResponse
from ...types import UNSET, Response, Unset


def _get_kwargs(
    id: str,
    *,
    workspace_id: UUID | Unset = UNSET,
) -> dict[str, Any]:

    params: dict[str, Any] = {}

    json_workspace_id: str | Unset = UNSET
    if not isinstance(workspace_id, Unset):
        json_workspace_id = str(workspace_id)
    params["workspaceId"] = json_workspace_id

    params = {k: v for k, v in params.items() if v is not UNSET and v is not None}

    _kwargs: dict[str, Any] = {
        "method": "get",
        "url": "/v1/crawl/{id}/errors".format(
            id=quote(str(id), safe=""),
        ),
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> CrawlErrors | ErrorResponse | None:
    if response.status_code == 200:
        response_200 = CrawlErrors.from_dict(response.json())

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
) -> Response[CrawlErrors | ErrorResponse]:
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
) -> Response[CrawlErrors | ErrorResponse]:
    """Get the pages a crawl did not return

     Returns the crawl's per-page errors. `errors` lists each page the crawl
    could not read or store, and, for a crawl that failed, why it stopped.
    `robotsBlocked` is always empty: an app has no robots.txt, and the
    rows `includePaths` and `excludePaths` leave out are not listed.

    Args:
        id (str):
        workspace_id (UUID | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[CrawlErrors | ErrorResponse]
    """

    kwargs = _get_kwargs(
        id=id,
        workspace_id=workspace_id,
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
) -> CrawlErrors | ErrorResponse | None:
    """Get the pages a crawl did not return

     Returns the crawl's per-page errors. `errors` lists each page the crawl
    could not read or store, and, for a crawl that failed, why it stopped.
    `robotsBlocked` is always empty: an app has no robots.txt, and the
    rows `includePaths` and `excludePaths` leave out are not listed.

    Args:
        id (str):
        workspace_id (UUID | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        CrawlErrors | ErrorResponse
    """

    return sync_detailed(
        id=id,
        client=client,
        workspace_id=workspace_id,
    ).parsed


async def asyncio_detailed(
    id: str,
    *,
    client: AuthenticatedClient | Client,
    workspace_id: UUID | Unset = UNSET,
) -> Response[CrawlErrors | ErrorResponse]:
    """Get the pages a crawl did not return

     Returns the crawl's per-page errors. `errors` lists each page the crawl
    could not read or store, and, for a crawl that failed, why it stopped.
    `robotsBlocked` is always empty: an app has no robots.txt, and the
    rows `includePaths` and `excludePaths` leave out are not listed.

    Args:
        id (str):
        workspace_id (UUID | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[CrawlErrors | ErrorResponse]
    """

    kwargs = _get_kwargs(
        id=id,
        workspace_id=workspace_id,
    )

    response = await client.get_async_httpx_client().request(**kwargs)

    return _build_response(client=client, response=response)


async def asyncio(
    id: str,
    *,
    client: AuthenticatedClient | Client,
    workspace_id: UUID | Unset = UNSET,
) -> CrawlErrors | ErrorResponse | None:
    """Get the pages a crawl did not return

     Returns the crawl's per-page errors. `errors` lists each page the crawl
    could not read or store, and, for a crawl that failed, why it stopped.
    `robotsBlocked` is always empty: an app has no robots.txt, and the
    rows `includePaths` and `excludePaths` leave out are not listed.

    Args:
        id (str):
        workspace_id (UUID | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        CrawlErrors | ErrorResponse
    """

    return (
        await asyncio_detailed(
            id=id,
            client=client,
            workspace_id=workspace_id,
        )
    ).parsed
