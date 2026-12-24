"""RunPod endpoint worker count: read and set from the administrator page.

``workersMax = 0`` makes RunPod refuse every job (HTTP 409), so the owner must
be able to see and change it. RunPod exposes it only through its GraphQL API,
whose ``saveEndpoint`` takes the endpoint's whole configuration: every other
field is read first, sent back unchanged, and compared again afterwards.
"""

from __future__ import annotations

import asyncio
from typing import Any

import httpx

MAX_WORKERS = 10

# What saveEndpoint is given back, besides workersMax.
_SAVED_FIELDS = (
    "id",
    "name",
    "workersMin",
    "gpuIds",
    "idleTimeout",
    "templateId",
    "scalerType",
    "scalerValue",
    "networkVolumeId",
    "locations",
)
# Not sent, but must not move either.
_WATCHED_FIELDS = ("executionTimeoutMs", "gpuCount", "flashBootType", "minCudaVersion")

_QUERY = (
    "query { myself { endpoints { workersMax "
    + " ".join(_SAVED_FIELDS + _WATCHED_FIELDS)
    + " } } }"
)
_SAVE = (
    "mutation($input: EndpointInput!) "
    "{ saveEndpoint(input: $input) { id workersMax } }"
)


class RunPodWorkersError(Exception):
    """RunPod could not be read or changed; the message is safe to show."""


class RunPodWorkers:
    def __init__(
        self,
        api_key: str,
        endpoint_id: str,
        graphql_url: str,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._api_key = api_key
        self._endpoint_id = endpoint_id
        self._url = graphql_url
        self._transport = transport
        self._lock = asyncio.Lock()

    async def _post(self, query: str, variables: dict[str, Any] | None = None) -> dict[str, Any]:
        # Errors carry only a status or class name: never the key or a body.
        try:
            async with httpx.AsyncClient(transport=self._transport, timeout=8) as client:
                response = await client.post(
                    self._url,
                    json={"query": query, "variables": variables or {}},
                    headers={
                        "Authorization": f"Bearer {self._api_key}",
                        "User-Agent": "shizzle-admin/1.0",
                    },
                )
        except httpx.HTTPError as exc:
            raise RunPodWorkersError(f"RunPod did not answer ({type(exc).__name__})") from exc
        if response.status_code != 200:
            raise RunPodWorkersError(f"RunPod answered HTTP {response.status_code}")
        try:
            body = response.json()
        except ValueError as exc:
            raise RunPodWorkersError("RunPod's answer was not JSON") from exc
        if not isinstance(body, dict) or body.get("errors") or not isinstance(
            body.get("data"), dict
        ):
            raise RunPodWorkersError("RunPod refused the request")
        data: dict[str, Any] = body["data"]
        return data

    async def _endpoint(self) -> dict[str, Any]:
        data = await self._post(_QUERY)
        endpoints = (data.get("myself") or {}).get("endpoints") or []
        for endpoint in endpoints:
            if isinstance(endpoint, dict) and endpoint.get("id") == self._endpoint_id:
                return endpoint
        raise RunPodWorkersError("RunPod does not list the configured endpoint")

    async def workers_max(self) -> int:
        return _count(await self._endpoint())

    async def set_workers_max(self, value: int) -> int:
        """Change only ``workersMax``; report it when anything else moved."""
        if isinstance(value, bool) or not 0 <= value <= MAX_WORKERS:
            raise ValueError(f"workers must be 0 to {MAX_WORKERS}")
        async with self._lock:
            before = await self._endpoint()
            if _count(before) == value:
                return value
            saved = {k: before[k] for k in _SAVED_FIELDS if before.get(k) is not None}
            await self._post(_SAVE, {"input": {**saved, "workersMax": value}})
            after = await self._endpoint()
        moved = [
            field
            for field in _SAVED_FIELDS + _WATCHED_FIELDS
            if before.get(field) != after.get(field)
        ]
        if moved:
            raise RunPodWorkersError(
                f"RunPod also changed {', '.join(moved)}; check the endpoint at RunPod"
            )
        if _count(after) != value:
            raise RunPodWorkersError(f"RunPod still reports {_count(after)} workers")
        return value


def _count(endpoint: dict[str, Any]) -> int:
    value = endpoint.get("workersMax")
    if isinstance(value, bool) or not isinstance(value, int):
        raise RunPodWorkersError("RunPod did not report a worker count")
    return value


__all__ = ["MAX_WORKERS", "RunPodWorkers", "RunPodWorkersError"]
