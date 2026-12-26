from http import HTTPStatus
from typing import Any
from urllib.parse import quote
from uuid import UUID

import httpx2

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.agent_task_status import AgentTaskStatus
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
        "url": "/v1/agent/{id}".format(
            id=quote(str(id), safe=""),
        ),
        "params": params,
    }

    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> AgentTaskStatus | ErrorResponse | None:
    if response.status_code == 200:
        response_200 = AgentTaskStatus.from_dict(response.json())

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
) -> Response[AgentTaskStatus | ErrorResponse]:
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
) -> Response[AgentTaskStatus | ErrorResponse]:
    """Get a task's status and result

     `status` is `processing` while the task waits for its phone or
    works, `awaiting_human` when it stopped to ask a question, and
    `completed`, `failed` or `cancelled` once it ended.

    The result returns `success`, `status`, `data`, and `expiresAt`.
    `data` is the task's final answer: the object its `schema` describes
    when it was started with one, otherwise the answer as text.

    `recordingUrl` is the run's recording. Fetch it with the same API
    key to get signed video segments. It is an absolute URL.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[AgentTaskStatus | ErrorResponse]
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
) -> AgentTaskStatus | ErrorResponse | None:
    """Get a task's status and result

     `status` is `processing` while the task waits for its phone or
    works, `awaiting_human` when it stopped to ask a question, and
    `completed`, `failed` or `cancelled` once it ended.

    The result returns `success`, `status`, `data`, and `expiresAt`.
    `data` is the task's final answer: the object its `schema` describes
    when it was started with one, otherwise the answer as text.

    `recordingUrl` is the run's recording. Fetch it with the same API
    key to get signed video segments. It is an absolute URL.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        AgentTaskStatus | ErrorResponse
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
) -> Response[AgentTaskStatus | ErrorResponse]:
    """Get a task's status and result

     `status` is `processing` while the task waits for its phone or
    works, `awaiting_human` when it stopped to ask a question, and
    `completed`, `failed` or `cancelled` once it ended.

    The result returns `success`, `status`, `data`, and `expiresAt`.
    `data` is the task's final answer: the object its `schema` describes
    when it was started with one, otherwise the answer as text.

    `recordingUrl` is the run's recording. Fetch it with the same API
    key to get signed video segments. It is an absolute URL.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[AgentTaskStatus | ErrorResponse]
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
) -> AgentTaskStatus | ErrorResponse | None:
    """Get a task's status and result

     `status` is `processing` while the task waits for its phone or
    works, `awaiting_human` when it stopped to ask a question, and
    `completed`, `failed` or `cancelled` once it ended.

    The result returns `success`, `status`, `data`, and `expiresAt`.
    `data` is the task's final answer: the object its `schema` describes
    when it was started with one, otherwise the answer as text.

    `recordingUrl` is the run's recording. Fetch it with the same API
    key to get signed video segments. It is an absolute URL.

    Args:
        id (str):
        workspace_id (UUID | Unset):
        expires_in (int | Unset):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        AgentTaskStatus | ErrorResponse
    """

    return (
        await asyncio_detailed(
            id=id,
            client=client,
            workspace_id=workspace_id,
            expires_in=expires_in,
        )
    ).parsed
