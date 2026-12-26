from http import HTTPStatus
from typing import Any

import httpx2

from ... import errors
from ...client import AuthenticatedClient, Client
from ...models.agent_device_error import AgentDeviceError
from ...models.error_response import ErrorResponse
from ...models.map_input import MapInput
from ...models.map_result import MapResult
from ...types import UNSET, Response, Unset


def _get_kwargs(
    *,
    body: MapInput,
    idempotency_key: str | Unset = UNSET,
) -> dict[str, Any]:
    headers: dict[str, Any] = {}
    if not isinstance(idempotency_key, Unset):
        headers["Idempotency-Key"] = idempotency_key

    _kwargs: dict[str, Any] = {
        "method": "post",
        "url": "/v1/map",
    }

    _kwargs["json"] = body.to_dict()

    headers["Content-Type"] = "application/json"

    _kwargs["headers"] = headers
    return _kwargs


def _parse_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> AgentDeviceError | ErrorResponse | ErrorResponse | MapResult | None:
    if response.status_code == 200:
        response_200 = MapResult.from_dict(response.json())

        return response_200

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

    if response.status_code == 409:
        response_409 = ErrorResponse.from_dict(response.json())

        return response_409

    if response.status_code == 422:
        response_422 = ErrorResponse.from_dict(response.json())

        return response_422

    if response.status_code == 503:
        response_503 = ErrorResponse.from_dict(response.json())

        return response_503

    if client.raise_on_unexpected_status:
        raise errors.UnexpectedStatus(response.status_code, response.content)
    else:
        return None


def _build_response(
    *, client: AuthenticatedClient | Client, response: httpx2.Response
) -> Response[AgentDeviceError | ErrorResponse | ErrorResponse | MapResult]:
    return Response(
        status_code=HTTPStatus(response.status_code),
        content=response.content,
        headers=response.headers,
        parsed=_parse_response(client=client, response=response),
    )


def sync_detailed(
    *,
    client: AuthenticatedClient | Client,
    body: MapInput,
    idempotency_key: str | Unset = UNSET,
) -> Response[AgentDeviceError | ErrorResponse | ErrorResponse | MapResult]:
    """List an app's known screens

     Lists the screens of an app that are already known, as `app://`
    addresses `scrape` can follow. It answers at once: it reads what this
    workspace's runs recorded (every scrape and agent run records the
    screens it passes through) plus the base map Lusor ships, and it never
    opens the app or walks a phone.

    A recorded map is per platform, because the names on screen are:
    the named `device`'s platform, otherwise the platform every phone
    of the workspace shares, otherwise both. Each address is the
    shortest recorded chain of tapped row names from the app's first
    screen. The list is never claimed to be complete; `coverage` says
    where each link came from and `checkedAt` when a run last read the
    app. An app no run has passed through answers an empty `links` and
    a `message` saying why.

    Each answered call is charged, an empty list included. A call
    refused or failed (any 4xx or 5xx) is not charged, and an
    `Idempotency-Key` repeat answers the first response without a
    second charge. A refused or failed call does not use up its key.

    Args:
        idempotency_key (str | Unset):
        body (MapInput):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[AgentDeviceError | ErrorResponse | ErrorResponse | MapResult]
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
    body: MapInput,
    idempotency_key: str | Unset = UNSET,
) -> AgentDeviceError | ErrorResponse | ErrorResponse | MapResult | None:
    """List an app's known screens

     Lists the screens of an app that are already known, as `app://`
    addresses `scrape` can follow. It answers at once: it reads what this
    workspace's runs recorded (every scrape and agent run records the
    screens it passes through) plus the base map Lusor ships, and it never
    opens the app or walks a phone.

    A recorded map is per platform, because the names on screen are:
    the named `device`'s platform, otherwise the platform every phone
    of the workspace shares, otherwise both. Each address is the
    shortest recorded chain of tapped row names from the app's first
    screen. The list is never claimed to be complete; `coverage` says
    where each link came from and `checkedAt` when a run last read the
    app. An app no run has passed through answers an empty `links` and
    a `message` saying why.

    Each answered call is charged, an empty list included. A call
    refused or failed (any 4xx or 5xx) is not charged, and an
    `Idempotency-Key` repeat answers the first response without a
    second charge. A refused or failed call does not use up its key.

    Args:
        idempotency_key (str | Unset):
        body (MapInput):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        AgentDeviceError | ErrorResponse | ErrorResponse | MapResult
    """

    return sync_detailed(
        client=client,
        body=body,
        idempotency_key=idempotency_key,
    ).parsed


async def asyncio_detailed(
    *,
    client: AuthenticatedClient | Client,
    body: MapInput,
    idempotency_key: str | Unset = UNSET,
) -> Response[AgentDeviceError | ErrorResponse | ErrorResponse | MapResult]:
    """List an app's known screens

     Lists the screens of an app that are already known, as `app://`
    addresses `scrape` can follow. It answers at once: it reads what this
    workspace's runs recorded (every scrape and agent run records the
    screens it passes through) plus the base map Lusor ships, and it never
    opens the app or walks a phone.

    A recorded map is per platform, because the names on screen are:
    the named `device`'s platform, otherwise the platform every phone
    of the workspace shares, otherwise both. Each address is the
    shortest recorded chain of tapped row names from the app's first
    screen. The list is never claimed to be complete; `coverage` says
    where each link came from and `checkedAt` when a run last read the
    app. An app no run has passed through answers an empty `links` and
    a `message` saying why.

    Each answered call is charged, an empty list included. A call
    refused or failed (any 4xx or 5xx) is not charged, and an
    `Idempotency-Key` repeat answers the first response without a
    second charge. A refused or failed call does not use up its key.

    Args:
        idempotency_key (str | Unset):
        body (MapInput):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        Response[AgentDeviceError | ErrorResponse | ErrorResponse | MapResult]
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
    body: MapInput,
    idempotency_key: str | Unset = UNSET,
) -> AgentDeviceError | ErrorResponse | ErrorResponse | MapResult | None:
    """List an app's known screens

     Lists the screens of an app that are already known, as `app://`
    addresses `scrape` can follow. It answers at once: it reads what this
    workspace's runs recorded (every scrape and agent run records the
    screens it passes through) plus the base map Lusor ships, and it never
    opens the app or walks a phone.

    A recorded map is per platform, because the names on screen are:
    the named `device`'s platform, otherwise the platform every phone
    of the workspace shares, otherwise both. Each address is the
    shortest recorded chain of tapped row names from the app's first
    screen. The list is never claimed to be complete; `coverage` says
    where each link came from and `checkedAt` when a run last read the
    app. An app no run has passed through answers an empty `links` and
    a `message` saying why.

    Each answered call is charged, an empty list included. A call
    refused or failed (any 4xx or 5xx) is not charged, and an
    `Idempotency-Key` repeat answers the first response without a
    second charge. A refused or failed call does not use up its key.

    Args:
        idempotency_key (str | Unset):
        body (MapInput):

    Raises:
        errors.UnexpectedStatus: If the server returns an undocumented status code and Client.raise_on_unexpected_status is True.
        httpx2.TimeoutException: If the request takes longer than Client.timeout.

    Returns:
        AgentDeviceError | ErrorResponse | ErrorResponse | MapResult
    """

    return (
        await asyncio_detailed(
            client=client,
            body=body,
            idempotency_key=idempotency_key,
        )
    ).parsed
