from http import HTTPStatus
from typing import Any
from urllib.parse import quote
from uuid import UUID

import httpx2

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.error_response import ErrorResponse
from ...models.scrape_task_status import ScrapeTaskStatus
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
        "url": "/v1/scrape/{id}".format(
            id=quote(str(id), safe=""),
        ),
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> ErrorResponse | ScrapeTaskStatus | None:
    if response.status_code == 200:
        response_200 = ScrapeTaskStatus.from_dict(response.json())

        return response_200

    if response.status_code == 401:
        response_401 = ErrorResponse.from_dict(response.json())

        return response_401

    if response.status_code == 404:
        response_404 = ErrorResponse.from_dict(response.json())

        return response_404

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> Response[ErrorResponse | ScrapeTaskStatus]:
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
) -> Response[ErrorResponse | ScrapeTaskStatus]:
    """Get a scrape's status and document

     `status` is `processing` while the task waits for its phone or
    works, and `completed`, `failed` or `cancelled` once it ended.

    A completed task returns a document with `markdown`, `json`
    (only when the task asked for `{type: "json", schema}`), `screenshot`
    (a link to the screen's own picture, valid up to 24 hours, or the
    picture itself as a data URL), and `metadata`.

    A failed task answers `error`: the reason it stopped, including the
    step of the address the screen did not match.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[ErrorResponse | ScrapeTaskStatus]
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
) -> ErrorResponse | ScrapeTaskStatus | None:
    """Get a scrape's status and document

     `status` is `processing` while the task waits for its phone or
    works, and `completed`, `failed` or `cancelled` once it ended.

    A completed task returns a document with `markdown`, `json`
    (only when the task asked for `{type: "json", schema}`), `screenshot`
    (a link to the screen's own picture, valid up to 24 hours, or the
    picture itself as a data URL), and `metadata`.

    A failed task answers `error`: the reason it stopped, including the
    step of the address the screen did not match.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        ErrorResponse | ScrapeTaskStatus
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
) -> Response[ErrorResponse | ScrapeTaskStatus]:
    """Get a scrape's status and document

     `status` is `processing` while the task waits for its phone or
    works, and `completed`, `failed` or `cancelled` once it ended.

    A completed task returns a document with `markdown`, `json`
    (only when the task asked for `{type: "json", schema}`), `screenshot`
    (a link to the screen's own picture, valid up to 24 hours, or the
    picture itself as a data URL), and `metadata`.

    A failed task answers `error`: the reason it stopped, including the
    step of the address the screen did not match.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[ErrorResponse | ScrapeTaskStatus]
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
) -> ErrorResponse | ScrapeTaskStatus | None:
    """Get a scrape's status and document

     `status` is `processing` while the task waits for its phone or
    works, and `completed`, `failed` or `cancelled` once it ended.

    A completed task returns a document with `markdown`, `json`
    (only when the task asked for `{type: "json", schema}`), `screenshot`
    (a link to the screen's own picture, valid up to 24 hours, or the
    picture itself as a data URL), and `metadata`.

    A failed task answers `error`: the reason it stopped, including the
    step of the address the screen did not match.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        ErrorResponse | ScrapeTaskStatus
    """

    return (
        await asyncio_detailed(
            id=id,
            client=client,
            workspace_id=workspace_id,
            expires_in=expires_in,
        )
    ).parsed
