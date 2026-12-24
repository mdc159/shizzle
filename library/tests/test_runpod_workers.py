"""RunPod worker count from the administrator page (G12)."""

from __future__ import annotations

import json

import httpx
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from shizzle_server.api import admin as admin_module
from shizzle_server.main import create_app
from shizzle_server.orchestrator.runpod_workers import RunPodWorkers, RunPodWorkersError

HEADERS = {"x-shizzle-admin": "proxy-secret"}
KEY = "rp-secret-key"


class FakeRunPod:
    """The two GraphQL operations, with an endpoint that can drift."""

    def __init__(self, workers: int = 0) -> None:
        self.endpoint = {
            "id": "ep", "name": "shizzle", "workersMin": 0, "workersMax": workers,
            "gpuIds": "ADA_24", "idleTimeout": 10, "templateId": "tpl",
            "scalerType": "QUEUE_DELAY", "scalerValue": 4, "networkVolumeId": None,
            "locations": None, "executionTimeoutMs": 900000, "gpuCount": 1,
            "flashBootType": "FLASHBOOT", "minCudaVersion": "12.0",
        }
        self.saves: list[dict] = []
        self.drift: dict = {}
        self.status = 200

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == f"Bearer {KEY}"
        if self.status != 200:
            return httpx.Response(self.status, text=f"echo {KEY}")
        body = json.loads(request.content)
        if "saveEndpoint" in body["query"]:
            self.saves.append(body["variables"]["input"])
            self.endpoint.update(body["variables"]["input"], **self.drift)
            return httpx.Response(200, json={"data": {"saveEndpoint": {"id": "ep"}}})
        other = {**self.endpoint, "id": "someone-else", "workersMax": 9}
        return httpx.Response(
            200, json={"data": {"myself": {"endpoints": [other, self.endpoint]}}}
        )

    def client(self) -> RunPodWorkers:
        return RunPodWorkers(KEY, "ep", "https://rp.test/graphql", httpx.MockTransport(self))


async def test_changes_only_the_worker_count():
    fake = FakeRunPod(workers=0)
    before = dict(fake.endpoint)
    assert await fake.client().workers_max() == 0
    assert await fake.client().set_workers_max(2) == 2
    assert fake.endpoint == {**before, "workersMax": 2}
    sent = fake.saves[0]
    assert sent["templateId"] == "tpl" and sent["scalerValue"] == 4 and sent["workersMin"] == 0
    assert "networkVolumeId" not in sent  # unset stays unset
    # Asking for the current value sends nothing.
    assert await fake.client().set_workers_max(2) == 2
    assert len(fake.saves) == 1


async def test_reports_when_runpod_moves_another_setting():
    fake = FakeRunPod()
    fake.drift = {"executionTimeoutMs": 600000}
    with pytest.raises(RunPodWorkersError, match="executionTimeoutMs"):
        await fake.client().set_workers_max(1)


async def test_errors_never_carry_the_key_or_the_body():
    fake = FakeRunPod()
    fake.status = 401
    with pytest.raises(RunPodWorkersError) as caught:
        await fake.client().workers_max()
    assert str(caught.value) == "RunPod answered HTTP 401"


@pytest.mark.parametrize("value", [-1, 11, True])
async def test_out_of_range_counts_are_never_sent(value):
    fake = FakeRunPod()
    with pytest.raises(ValueError):
        await fake.client().set_workers_max(value)
    assert fake.saves == []


@pytest_asyncio.fixture
async def page(settings, monkeypatch):
    settings.shizzle_admin_proxy_secret = "proxy-secret"
    settings.runpod_api_key = KEY
    settings.runpod_endpoint_id = "ep"
    fake = FakeRunPod(workers=0)
    monkeypatch.setattr(admin_module, "_runpod_workers", lambda _settings: fake.client())

    async def _running(_settings):
        return 1

    monkeypatch.setattr(admin_module, "_workers_running", _running)
    app = create_app(settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c,
    ):
        yield c, fake, settings


async def test_page_reads_and_sets_workers(page):
    c, fake, _ = page
    assert (await c.get("/api/admin/runpod")).status_code == 404
    assert (await c.put("/api/admin/runpod", json={"workersMax": 1})).status_code == 404
    shown = (await c.get("/api/admin/runpod", headers=HEADERS)).json()
    assert shown["workersMax"] == 0 and shown["workersRunning"] == 1 and shown["manageable"]
    changed = await c.put("/api/admin/runpod", json={"workersMax": 2}, headers=HEADERS)
    assert changed.status_code == 200 and changed.json()["workersMax"] == 2
    assert fake.endpoint["workersMax"] == 2
    for bad in (-1, 11, "2", None):
        refused = await c.put("/api/admin/runpod", json={"workersMax": bad}, headers=HEADERS)
        assert refused.status_code == 422
    fake.status = 500
    shown = (await c.get("/api/admin/runpod", headers=HEADERS)).json()
    assert shown["workersMax"] is None and shown["error"] == "RunPod answered HTTP 500"
    failed = await c.put("/api/admin/runpod", json={"workersMax": 1}, headers=HEADERS)
    assert failed.status_code == 502 and KEY not in failed.text


async def test_staging_shows_but_cannot_change_the_shared_endpoint(page):
    c, fake, settings = page
    settings.runpod_manage_workers = False
    shown = (await c.get("/api/admin/runpod", headers=HEADERS)).json()
    assert shown["workersMax"] == 0 and shown["manageable"] is False
    refused = await c.put("/api/admin/runpod", json={"workersMax": 2}, headers=HEADERS)
    assert refused.status_code == 409 and fake.saves == []


async def test_unconfigured_runpod_says_so(settings):
    settings.shizzle_admin_proxy_secret = "proxy-secret"
    settings.runpod_api_key = ""
    app = create_app(settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c,
    ):
        shown = (await c.get("/api/admin/runpod", headers=HEADERS)).json()
        assert shown["configured"] is False
        put = await c.put("/api/admin/runpod", json={"workersMax": 1}, headers=HEADERS)
        assert put.status_code == 409
