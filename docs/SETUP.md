# Setup

## What is required

| Use | Requirements |
|---|---|
| Work on API/UI | Git, uv, Python 3.11 or newer, Node.js 22/npm, FFmpeg and ffprobe on PATH |
| Run unit and mocked UI tests | The above; Playwright Chromium; see [Testing](TESTING.md) |
| Test database coordination | Isolated Postgres 16, normally Docker Compose; never use the production database |
| Run cloud ingestion | VPS API/orchestrator, shared job storage, Postgres, private S3 credentials, configured RunPod lossless endpoint with available workers |
| Deliver browser media | CloudFront with private S3 origin access, trusted signing key, Range/CORS support; HTTPS app origin |
| Build/operate production | Linux Docker/Compose host, DNS/TLS, GHCR image access, GitHub Actions/environment configuration and SSH trust |

Production uses `stemsplit/Dockerfile.lossless` for separation and
`library/Dockerfile.api` for the API/orchestrator. The slim API image includes
FFmpeg, not a GPU separator. The older GPU/local/reference images are retained
for tests and comparison and are not the production cloud worker.

## Local API and player

Run from the repository root in PowerShell. These environment values select a
local SQLite database under `data/dev-review` and disable automatic processing; the API can be
used for UI/API work without dispatching GPU jobs.

```powershell
uv sync --directory library --frozen
$env:DATA_DIR = Join-Path (Get-Location) 'data\dev-review'
New-Item -ItemType Directory -Force $env:DATA_DIR | Out-Null
$env:DATABASE_URL = 'sqlite+aiosqlite:///' + ((Join-Path $env:DATA_DIR 'shizzle.db') -replace '\\', '/')
$env:SHIZZLE_EMBEDDED_ORCHESTRATOR = 'false'
$env:SHIZZLE_PIPELINE = 'cloud'
$env:SHIZZLE_PASSCODE = ''
uv run --directory library uvicorn shizzle_server.main:app --host 127.0.0.1 --port 8001
```

In another terminal:

```powershell
npm --prefix player ci
npm --prefix player run dev
```

Open `http://localhost:5173`. If prompted, enter any nonempty value, such as
`dev`: the UI still requires an entry, while this local API has passcode checking
disabled. Vite proxies `/api` (including WebSocket upgrades) to
`localhost:8001`. A newly created database has an empty library; uploads stay pending with the
orchestrator disabled. `/api/health` will report the missing orchestrator, which
is expected for this API-only mode. SQLite initializes its own tables.

These values apply to the current terminal. Runtime `Settings` reads process
environment; a bare `uv run` does not automatically load the repository `.env`.
The server is intentionally unauthenticated only on loopback for this recipe.
Mocked UI tests supply their own API responses and do not require importing a
production library.

## Configuration

For Compose, copy `.env.example` to a new gitignored `.env` and fill the values
for the target environment. Keep an existing `.env` intact. Shell environment
variables take precedence over Compose interpolation, even with `--env-file`.
The template is not a live deployment snapshot and contains no usable secrets.

| Variables | Used for |
|---|---|
| `SHIZZLE_PASSCODE`, `TOKEN_SIGNING_SECRET`, `AUTH_VERSION` | Device tokens; empty passcode disables auth. Changing the passcode revokes existing tokens. |
| `SHIZZLE_ADMIN_PROXY_SECRET` | Admin proxy secret: Caddy's tailnet-only listeners inject it as `X-Shizzle-Admin`; the API-side `/api/admin/*` check is a separate application change, not present in this revision |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Compose Postgres; production constructs service DSNs from these values |
| `DATABASE_URL`, `DATA_DIR` | Native and staging API/orchestrator DSN (staging requires explicitly URL-encoded credentials) and shared job working directory |
| `SHIZZLE_PIPELINE=cloud`, `SHIZZLE_EMBEDDED_ORCHESTRATOR=false` | Production cloud stages and separate orchestrator process |
| `RUNPOD_API_KEY`, `RUNPOD_ENDPOINT_ID` | RunPod dispatch/poll/cancel; both required for new cloud work |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `S3_MEDIA_BUCKET` | Private source/package/delivery object storage |
| `AWS_ENDPOINT_URL` | Explicit S3-compatible override; leave empty for AWS and check ambient overrides |
| `CLOUDFRONT_DOMAIN`, `CLOUDFRONT_KEY_PAIR_ID`, `CLOUDFRONT_PRIVATE_KEY_PATH` | File-scoped signed media URLs and fallback cookies |
| `MEDIA_TTL_SECONDS`, `MEDIA_COOKIE_PATH` | Media expiry (86400 seconds default) and `/cdn` fallback path |
| `SHIZZLE_API_IMAGE` | Digest-pinned API image required by production Compose |
| `MAX_UPLOAD_BYTES`, `MAX_DURATION_SECONDS` | Upload copy and successful-duration-probe limits |
| `SHIZZLE_ADMIN_PROXY_SECRET` | Shared secret the Tailscale-only reverse proxy adds as `X-Shizzle-Admin` to open `/api/admin/*`. Empty (default) = every admin API route 404s: fail closed. Never configure it on the public listener. |
| `SHIZZLE_ADMIN_OPEN` | `1` skips the admin header check — local development and tests only. Never set it in production. |
| `RUNPOD_MAX_CONCURRENT` | Environment default for the admin-settable cap on jobs at RunPod at once (unset = no limit, `0` = pause dispatch). The admin page's runtime override wins when a row is stored. |

Use the bucket's actual AWS region. This repository defaults to `us-east-1`;
that is independent of a developer's general AWS-region preference. CloudFront
key files are mounted read-only into the API; never put private keys into Git.
Worker settings and its image identity are documented in
[RunPod setup](../deploy/runpod/README.md).

### Administrator page (local development)

The `/api/admin/*` routes are served through the owner's Tailscale-only
reverse proxy in production, which adds the `X-Shizzle-Admin` header. The
Tailscale header-injecting listener is being added separately in #66; until it
is deployed, only the local-development path below is available. The public
SPA fallback may serve the `/admin` shell anywhere, but its admin API calls
answer 404 off the tailnet and the page reports that it cannot fetch data. For
local development against the recipe above, either set
`SHIZZLE_ADMIN_PROXY_SECRET` and send the header yourself, or set
`SHIZZLE_ADMIN_OPEN=1` to skip the check (tests use this; never in
production). Routing and the RunPod concurrency limit can then be changed at
runtime from the page or `PUT /api/admin/settings`; a missing runtime value
always falls back to the environment `Settings` value. Failed jobs can be
retried, dismissed/restored and bulk-processed; Library tracks and duplicates
are cleaned only through reversible dismiss/soft-delete actions. The node
switch controls separation only—unchecked nodes still download URLs.

## Production commissioning

1. Prepare private S3 source/package/delivery access and CloudFront origin
   access, signing keys, CORS and Range behavior. Review
   [AWS setup](../deploy/aws/README.md); there is no complete automated
   provisioner for the current topology in this repository.
2. Prepare the Linux VPS, persistent volumes, DNS/TLS, secret file and release
   directory using [VPS setup](../deploy/vps/README.md). The checked-in production
   Compose expects an existing external Caddy certificate volume.
3. Configure GitHub credentials, environment approval, SSH host trust and registry
   access following [Automation](AUTOMATION.md). Build the UI and digest-pinned
   API image through the supported release workflow. Apply schema migrations
   (through `0008_job_dismissal`) through the explicit deploy transaction.
4. Publish the lossless GPU image using `worker-image.yml`, configure/repoint the
   RunPod template, and verify endpoint configuration. Repointing intentionally
   parks the pool; enabling workers is a separate operational action.
5. Set both RunPod credentials on the orchestrator, select the cloud pipeline,
   and verify API, database and orchestrator health. Healthy control-plane status
   alone does not prove that a GPU worker can run or media can play.
6. As an intentional acceptance run, upload `fixtures/golden-30s.mp4`. Require
   the job to become `ready`, verify the selected lossless attempt and published
   generation, and play it through the actual browser. This step creates a job,
   storage objects and potentially billed GPU work.
7. Run the relevant [browser continuity and listening checks](TESTING.md), and
   record the deployed revision, image and sanitized evidence.

Use `docker compose -p shizzle -f compose.prod.yml` from the production release
directory for inspection. Do not substitute `up` for the release transaction:
it does not take a rollback snapshot or migrate the database. API and orchestrator
must use the same image and shared data volume.

## Staging commissioning

A staging copy of the whole site runs beside production on the same VPS,
reachable only from the tailnet (`https://shizzle.tailfedd3b.ts.net:8443`;
an admin listener for production answers on `:8444`). It has its own `.env`
template (`deploy/vps/.env.staging.example`), its own S3 bucket and CloudFront
distribution (file-scoped signed URLs, no application change), real RunPod
separation, and no worker nodes (`SHIZZLE_NODE_TOKENS` stays empty, so URL
jobs cannot complete there until a node agent is repointed). Deploys are the
manual `deploy-staging` workflow: only the image and the player bundle come
from the chosen ref — the privileged image-builder workflow is pinned to a
reviewed default-branch commit, the root-executed deploy assets come from the
default branch, and the deploy runs under the `staging` GitHub environment, whose
deployment-branch rule must allow the default branch only (required; see
AUTOMATION §3b).
Bring-up order and undo steps:
[VPS setup — staging](../deploy/vps/README.md#staging-stack)
and [Automation §3b–3c](AUTOMATION.md).

## Ingesting a dropped package

A producer that finished a complete `shizzle-browser-v1` package can drop it
under `imports/{source_ref}/` (see
[contributing completed media](contributing-completed-media.md)). Ingest it on
the VPS — the api image has ffmpeg/ffprobe and the same `.env` as the
orchestrator:

```bash
cd /opt/shizzle/prod && docker compose -f compose.prod.yml exec api python -m shizzle_server.publish.browser_import --source-ref <ref>
```

The command validates, publishes immutably, and registers the track with no
re-separation or re-encode; `--dry-run` validates only. Exit codes: 0 ok,
2 rejected, 3 not ready.

## Supported boundaries

URL acquisition runs only on worker nodes; set `SHIZZLE_NODE_TOKENS` in the
production `.env` and start a node ([`node/README.md`](../node/README.md)).
`local` mode requires FFmpeg/Demucs and
retains reference processing; `test` additionally requires
`SHIZZLE_ALLOW_TEST_PIPELINE=1` and produces no media. Neither provides accepted
cloud publication under C7. The [VM harness](../deploy/vps/vm-test/README.md)
also has compatibility limitations recorded in the review.

An installed dependency, passing unit test, healthy endpoint or old successful
run does not establish current end-to-end operation. Use the
[review issue list](REVIEW.md) when planning fixes and acceptance runs.
