"""Runtime settings for the API and orchestrator (pydantic-settings, env-driven)."""

from __future__ import annotations

from pathlib import Path

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

_DEFAULT_DATA_DIR = Path(__file__).resolve().parent.parent.parent / "data"
ROUTING_MODES = ("prefer", "only", "off", "download_only")


class Settings(BaseSettings):
    """All knobs come from the environment (compose/.env); defaults suit the local profile."""

    model_config = SettingsConfigDict(env_prefix="", extra="ignore")

    # --- storage -------------------------------------------------------------
    # Default: SQLite next to the data dir so the single-container `local`
    # profile works with no Postgres. The `stack` profile overrides with the
    # compose Postgres DSN (postgresql+asyncpg://...).
    database_url: str = f"sqlite+aiosqlite:///{_DEFAULT_DATA_DIR / 'shizzle.db'}"
    data_dir: Path = _DEFAULT_DATA_DIR

    # --- upload guards (carried from k25 lineage) ----------------------------
    max_upload_bytes: int = 2 * 1024 * 1024 * 1024  # 2 GB
    max_duration_seconds: int = 1800  # 30 minutes

    # --- orchestrator --------------------------------------------------------
    # Embedded mode runs the orchestrator loop inside the API process (single
    # container `local` profile). The `stack` profile sets this false and runs
    # `python -m shizzle_server.orchestrator` as its own service.
    shizzle_embedded_orchestrator: bool = True
    orchestrator_poll_seconds: float = 1.0
    orchestrator_lease_seconds: float = 120.0
    orchestrator_heartbeat_seconds: float = 30.0
    orchestrator_max_attempts: int = 3
    orchestrator_retry_base_seconds: float = 5.0
    orchestrator_retry_cap_seconds: float = 300.0
    # Orchestrator is considered dead for /api/health after this long without
    # a heartbeat row update.
    orchestrator_liveness_seconds: float = 90.0

    # --- pipeline selection --------------------------------------------------
    # "local"  — reuse processing.run_pipeline (ffmpeg + Demucs on this host).
    # "test"   — deterministic marker-file pipeline for fault-injection tests
    #            (sleeps, effect counters; see orchestrator/testing.py).
    shizzle_pipeline: str = "local"
    # Explicit opt-in required for shizzle_pipeline="test" (default OFF).
    # The test pipeline is a stub: it marks stages done without producing
    # media. A production container that accidentally ran it published a
    # phantom, unplayable library row on 2026-08-19 (invariant C7).
    shizzle_allow_test_pipeline: bool = False
    # Fault-injection knobs, read only by the "test" pipeline.
    shizzle_test_stage_sleep: float = 0.0
    shizzle_test_fail_times: int = 0

    # RunPod serverless settings, used only when shizzle_pipeline="cloud".
    runpod_api_key: str = ""
    runpod_endpoint_id: str = ""
    runpod_api_base: str = "https://api.runpod.ai/v2"
    # Worker count (admin page). Staging shares production's endpoint, so it
    # sets RUNPOD_MANAGE_WORKERS=false and only shows the number.
    runpod_graphql_url: str = "https://api.runpod.io/graphql"
    runpod_manage_workers: bool = True
    runpod_poll_seconds: float = 10.0
    runpod_queue_timeout_seconds: float = 900.0
    runpod_worker_stall_seconds: float = 300.0
    # Cold start grace: a worker that is allocated but still pulling its
    # multi-GB image reports IN_QUEUE past runpod_queue_timeout_seconds with
    # no fault of its own (2026-09-24 production incident — cancelling and
    # redispatching under a new key just restarts the same wait on the same
    # endpoint). When the endpoint health check reports workers still
    # initializing, the queue timeout is extended up to this separate budget
    # before the existing cancel/redispatch behavior applies.
    runpod_cold_start_seconds: float = 1800.0
    # Cap on jobs holding a RunPod reservation or confirmed RunPod job at
    # once (admin page runtime override; null = no limit, 0 = pause dispatch).
    # Env name: RUNPOD_MAX_CONCURRENT (field has no SHIZZLE_ prefix, like the
    # other runpod_* knobs).
    runpod_max_concurrent: int | None = Field(default=None, ge=0)

    processing_profile_version: int = 1

    # --- worker nodes (docs/WORKER-NODES.md) --------------------------------
    # "prefer": an online node takes download and separation first, RunPod is
    #           the separation fallback after node_separate_wait_seconds.
    # "only":   never dispatch to RunPod; wait for a node.
    # "off":    today's behavior (URL jobs fail YTDLP_BLOCKED, RunPod separates).
    # "download_only": max-performance mode — nodes only download URLs (exactly
    #           as "prefer"), separation always goes to RunPod at once with no
    #           node wait. Runtime-settable from the admin page.
    shizzle_node_routing: str = "prefer"
    # Per-node bearer tokens: "node-a=<token>,node-b=<token>". The node
    # row is created on first authenticated heartbeat; tokens live only here (E3).
    shizzle_node_tokens: str = ""
    # A node whose last heartbeat is older than this is not online.
    node_online_seconds: float = 45.0
    # An assignment the node has not acknowledged within this window expires.
    node_ack_seconds: float = 120.0
    # A running assignment whose heartbeat is older than this is failed and
    # redispatched under a fresh key (mirrors runpod_worker_stall_seconds).
    node_stall_seconds: float = 300.0
    # Absolute cap on one assignment's age, whatever the node reports: the
    # node heartbeat keeps a long ffmpeg/demucs run alive, so a wedged run on
    # a live node must still be reclaimed (B16).
    node_assignment_max_seconds: float = 3 * 3600.0
    # How long a separation waits for a node before RunPod is used.
    node_separate_wait_seconds: float = 120.0
    # How long a URL job waits for any download node (a sleeping Mac may wake).
    node_download_wait_seconds: float = 86400.0
    # Park interval while a node assignment is in flight.
    node_poll_seconds: float = 10.0

    # --- auth (design spec §7) -----------------------------------------------
    # One shared passcode friends enter once per device. When empty (the local
    # and test default) the gate is OFF — every route is open, which keeps the
    # single-container profile and the unit suite working with no secrets. Set
    # a real value on the VPS to turn the gate on. Rotating the passcode (its
    # value is bound into every token's signature) revokes all issued tokens.
    shizzle_passcode: str = ""
    auth_version: int = 1
    token_signing_secret: str = "dev-insecure-change-me"
    auth_token_ttl_seconds: int = 7 * 24 * 3600

    # --- AWS / S3 media ------------------------------------------------------
    # The imported legacy library lives in `karaoke-pimpshizzle` under
    # `tracks/{id}/{generation}/…` (see ops/import_legacy_library.py). The
    # media-manifest route reads manifest.json from here.
    aws_region: str = "us-east-1"
    # Machine gotcha: a global AWS_ENDPOINT_URL points this PC at Cloudflare R2.
    # Empty means "use real AWS"; the S3 client factory pops the env override.
    aws_endpoint_url: str = ""
    s3_media_bucket: str = "karaoke-pimpshizzle"

    # --- CloudFront signed-cookie media delivery (design spec §3/§7) ---------
    # Media is served through CloudFront (OAC over the private bucket + a
    # trusted key group requiring signed cookies). Caddy reverse-proxies the
    # same-origin path `media_cookie_path` (/cdn) to the distribution so the
    # signed cookies — set on shizzle.systems — ride along same-origin.
    cloudfront_domain: str = ""  # e.g. d2488k8kjndpsy.cloudfront.net
    cloudfront_key_pair_id: str = ""
    cloudfront_private_key_path: str = ""
    # Same-origin path under shizzle.systems that Caddy maps to the CDN. The
    # signed cookies are scoped here; the rewritten manifest points media at it.
    media_cookie_path: str = "/cdn"
    # Signed-cookie validity. Refreshed by /api/media/session.
    media_ttl_seconds: int = 24 * 3600

    # --- administrator surface (/api/admin, /admin) -------------------------
    # The admin routes are reachable only through the owner's Tailscale-only
    # reverse proxy, which adds this shared secret header; the public proxy
    # strips it. Empty (the default) means every admin route 404s: fail
    # closed. SHIZZLE_ADMIN_OPEN=1 skips the check for local dev/tests only.
    shizzle_admin_proxy_secret: str = ""
    shizzle_admin_open: bool = False

    @field_validator("shizzle_node_routing")
    @classmethod
    def _routing_mode(cls, value: str) -> str:
        # Fail at startup, not silently as "prefer": a typo here would make
        # URL jobs wait a day instead of failing fast.
        mode = value.strip().lower()
        if mode not in ROUTING_MODES:
            raise ValueError(
                "SHIZZLE_NODE_ROUTING must be one of prefer, only, off, download_only"
            )
        return mode

    @property
    def node_routing(self) -> str:
        # Normalized here as well: a value assigned after construction (tests,
        # tooling) bypasses the validator.
        mode = self.shizzle_node_routing.strip().lower()
        if mode not in ROUTING_MODES:
            raise ValueError(
                "SHIZZLE_NODE_ROUTING must be one of prefer, only, off, download_only"
            )
        return mode

    @property
    def node_routing_enabled(self) -> bool:
        return self.node_routing != "off"

    @property
    def node_tokens(self) -> dict[str, str]:
        """``{node_id: token}`` parsed from SHIZZLE_NODE_TOKENS; malformed entries are skipped."""
        tokens: dict[str, str] = {}
        for entry in self.shizzle_node_tokens.split(","):
            entry = entry.strip()
            if not entry or "=" not in entry:
                continue
            node_id, token = entry.split("=", 1)
            node_id, token = node_id.strip(), token.strip()
            if node_id and token:
                tokens[node_id] = token
        return tokens

    @property
    def cloud_pipeline(self) -> bool:
        return self.shizzle_pipeline == "cloud"

    @property
    def auth_enabled(self) -> bool:
        return bool(self.shizzle_passcode)

    @property
    def cloudfront_enabled(self) -> bool:
        return bool(
            self.cloudfront_domain
            and self.cloudfront_key_pair_id
            and self.cloudfront_private_key_path
        )

    @property
    def cloudfront_resource_base(self) -> str:
        """The URL prefix CloudFront sees (behind the Caddy /cdn proxy)."""
        return f"https://{self.cloudfront_domain}"


def get_settings() -> Settings:
    """Fresh settings from the environment (cheap; no global cache so tests can override env)."""
    return Settings()
