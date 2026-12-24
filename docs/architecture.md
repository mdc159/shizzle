# Architecture

This describes the implemented cloud path. Operational readiness still depends
on the deployed configuration and provider availability; see [Setup](SETUP.md).
Known deviations and bugs are tracked in [Review](REVIEW.md).

## Components and ownership

| Component | Implementation | Responsibility |
|---|---|---|
| API | `library/src/shizzle_server/api/` | Uploads, passcode/token authentication, jobs, library, manifests with signed media URLs, telemetry, worker-node API, fail-closed admin API, WebSocket relay |
| Durable state | `library/src/shizzle_server/db/` | Postgres jobs, stage/event ledger, leases, tracks, active-generation pointer, heartbeats, nodes and node assignments, runtime settings overrides |
| Orchestrator | `library/src/shizzle_server/orchestrator/` | Claims work, transfers sources, assigns downloads and separations to worker nodes or RunPod under the runtime routing policy, reconciles dispatch receipts, verifies and publishes |
| GPU separation | `stemsplit/lossless_handler.py`, `lossless_worker.py` | Downloads source from S3, extracts audio, separates with htdemucs_6s, writes lossless package and progress; run by a worker node or the RunPod image |
| Worker nodes | `node/` (`shizzle-node`) on the owner's machines | Poll the node API over HTTPS; download YouTube links with yt-dlp; run the separation above on their own GPU if they have one ([Worker nodes](WORKER-NODES.md)) |
| Delivery policy | `library/src/shizzle_server/publish/` | Verifies lossless bytes, derives AAC/video, measures common attenuation, audits, stages and promotes |
| Media storage | Private S3 | Sources, per-dispatch packages, staged and published generations |
| Edge delivery | CloudFront | Signed access to published objects, Range support, CORS |
| Browser | `player/src/` | Audio-master-aligned playback, six-stem mixing, health sensing, remote and dashboard pages, Tailscale-only administrator page |

The [README system diagram](../README.md#where-everything-runs) maps these boundaries.
`ingest/` is documentation, not a deployed process. The app origin is Caddy on
the VPS; CloudFront is the media origin. Same-origin `/cdn` proxy delivery is a
retained fallback, not the normal seven-object media path.

## Upload to publication

This lane shows RunPod as the executor. When a worker node takes the
separation, the node polls `/api/nodes/*` for its assignment instead of
RunPod delivering a job, and writes the same `dispatch.json`, stems and
`handoff.json` under the same attempt prefix; the orchestrator's
reconciliation and everything from verification on are identical. Routing
and the URL download lane are in [Worker nodes](WORKER-NODES.md).

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as VPS API
    participant D as Postgres
    participant O as VPS orchestrator
    participant S as Private S3
    participant R as RunPod API
    participant W as GPU worker
    B->>A: POST /api/upload (video, title, artist)
    Note over A,O: API writes shared DATA_DIR/job-id/source.mp4
    A->>D: Create pending job and source checksum
    A-->>B: jobId and resolved metadata
    O->>D: Claim lease, pending to downloading
    O->>S: Upload sources/track-id/source.mp4
    O->>D: Advance to dispatched, reserve attempt before request
    O->>R: POST run with source key and attempt identity
    R-->>O: Assigned RunPod job id
    O->>D: Confirm remote id
    par Provider execution
        R->>W: Deliver job
        W->>S: Write dispatch.json receipt
        W->>S: Download source
        Note over W: Extract audio and separate six stems
        W-->>R: Phase and progress updates
        W->>S: Upload six aligned float32 WAV files
        W->>S: Write handoff.json last
        W-->>R: Return completed package result
    and Orchestrator reconciliation
        loop While remote work is pending
            O->>R: Poll status and progress
            R-->>O: Queue / progress / completion / failure
            O->>D: Record progress, park between pending polls
        end
    end
    Note over O,S: Lost submit response: reconcile dispatch receipt or handoff marker
    O->>D: dispatched to verifying with selected package prefix
    O->>S: Download selected package
    Note over O: Validate handoff fields, source identity, hashes, sizes, sample format and alignment
    O->>D: verifying to publishing
    Note over O: Measure lossless mix gain, derive AAC/video, audit media
    O->>S: Upload staging set, verify bytes and gates
    O->>S: Copy media into tracks/track-id/1/
    O->>S: Publish manifest.json last
    O->>D: Create track and mark job ready in one transaction
    Note over O: Remove successful job's local working directory
```

Sources: `api/routes.py`, `orchestrator/stages.py`, `orchestrator/cloud.py`,
`orchestrator/runpod_client.py`, `stemsplit/lossless_handler.py`,
`stemsplit/lossless_worker.py`, `publish/lossless_intake.py`,
`publish/publisher.py`, and `db/repository.py`.

The parallel lanes show polling during provider execution. Worker execution can
also start before submission confirmation reaches Postgres. Completion is detected by polling and
S3 reconciliation, not an inbound callback. The receipt can recover an accepted
job whose submission response or database confirmation was lost.

## Drop-box import

A producer that has already finished a complete `shizzle-browser-v1`
package (six AAC stems, silent video, v3 manifest — for example the Mac
pipeline) drops it under `imports/{source_ref}/` and the VPS ingests it with
no re-separation, no source download and no re-encode. Client contract:
[contributing completed media](contributing-completed-media.md).

```mermaid
sequenceDiagram
    participant M as Producer (Mac)
    participant S as Private S3
    participant I as VPS ingest
    participant D as Postgres
    participant P as /api/library
    M->>S: upload stems/ + video.mp4
    M->>S: upload manifest.json LAST (drop complete)
    I->>S: head imports/{ref}/manifest.json
    Note over I: not ready until the manifest exists (A1/C2 rule)
    I->>S: read manifest, list prefix, download seven media objects
    Note over I: sha256 re-proof, delivery audit, spread/bitrate/stem gates (C8)
    I->>S: server-side copy into tracks/{id}/{gen}/staging/, manifest last
    I->>S: Publisher verify staging, promote to tracks/{id}/{gen}/ (C1-C3)
    I->>D: upsert_imported row (deterministic uuid5 id, C4/C5)
    I->>S: delete staging + dropped media, write imports/{ref}/result.json
    P->>D: list/read the registered track
```

Sources: `publish/browser_import.py`, `publish/publisher.py`,
`publish/media_audit.py`, `db/repository.py`, and
`ops/drop_browser_package.py`.

Reruns converge: staging copies are idempotent, publish no-ops on an existing
generation manifest, and an existing generation counts as a completed retry
only when its published manifest hash equals the dropped manifest's hash —
otherwise the drop is refused as `TRACK_CONFLICT` without touching the row.

## Job state and recovery

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> downloading
    downloading --> dispatched: source in S3 (upload copied, or node source.json)
    downloading --> downloading: park while a node downloads or none is online
    dispatched --> dispatched: park while queued or running on a node or RunPod
    dispatched --> verifying: complete package selected
    downloading --> splitting: local or test mode only
    splitting --> verifying: reference pipeline result
    verifying --> publishing: verification passed
    publishing --> ready: cloud publication transaction
    ready --> [*]
    downloading --> failed: NO_NODE_AVAILABLE, YTDLP_BLOCKED, or terminal source error
    dispatched --> failed: terminal error or retry budget exhausted
    splitting --> failed: terminal error or retry budget exhausted
    verifying --> failed: invalid package or retry budget exhausted
    publishing --> failed: refused publication or retry budget exhausted
    failed --> [*]
```

The diagram shows successful and terminal transitions. Retryable errors schedule
another attempt at the same stage; pending-stage errors can also fail.
Parking releases a lease without charging an attempt. A failed remote worker can
be dispatched under a fresh reservation and package prefix. Unresolved dispatch
identity fails closed rather than silently creating duplicate GPU work.

Local and test modes retain reference/fault-injection behavior; their
`local/` output is refused by the canonical publication guard (C7). They are
not alternate supported production publication paths.

Postgres claims use `FOR UPDATE SKIP LOCKED`. Lease renewal runs during a stage.
Do not infer that every state-writing method is fully fenced by that fact:
the [review findings](REVIEW.md) cover stale-owner and liveness defects.

## Object layout and publication

```text
sources/<track-id>/source.mp4
sources/<track-id>/source.json        (node downloads only, written last)
tracks/<track-id>/1/separation/attempts/<sha256-idempotency-key>/
  dispatch.json
  handoff.json
  stems/{vocals,drums,bass,guitar,piano,shizzle}.wav
tracks/<track-id>/<generation>/
  manifest.json
  video.mp4
  stems/{vocals,drums,bass,guitar,piano,shizzle}.m4a
```

New ingestion uses generation 1 and a deterministic track UUID derived from the
job. Attempt packages are separate keys below the separation prefix and are
never referenced by the browser manifest. Staging prefixes hold inputs to
promotion; successful cloud publication removes local working files but retains
the S3 source, package, and staging objects. The manifest is the
published-generation completion marker.

Subsequent generation migration tools audit a candidate and use an atomic
compare-and-swap activation with an event ledger. Generation rollback changes
the active pointer; it does not overwrite accepted media. Application-release
rollback additionally restores the schema, image/configuration and UI through
[the deployment transaction](AUTOMATION.md).

## Playback and media grant

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as VPS API
    participant D as Postgres
    participant S as Private S3
    participant C as CloudFront
    B->>A: Authenticated GET /api/tracks/{id}/manifest
    A->>D: Resolve active track generation
    A->>S: Read manifest
    A-->>B: Manifest with file-scoped signed URLs
    B->>C: Load six AAC elements with Range requests
    C->>S: Fetch private origin objects on cache miss
    Note over B: Wait for stem readiness
    B->>C: Fetch audio-less video with 128 MiB size cap
    C->>S: Fetch video on cache miss
    Note over B: Create revocable video Blob
    B->>B: User Play starts video and six stem elements
    Note over B: Align stems with per-stem delays, move video to their audible position, recover stalls
    B->>A: Credential-free playback telemetry
```

Six independent decoders feed per-stem gains, a master gain with fixed -3 dB
headroom, a DynamicsCompressor, and post-compressor measurement. Sharing one
AudioContext does not make their clocks identical. The engine measures each
stem separately. The stems are the audible master timeline (audio-master
alignment); AAC remains streamed, while only one video Blob is retained and
revoked on track change.

`window.__shizzlePlaybackHealth.getMetrics()` exposes read-only health,
per-stem skew/PCM, output PCM, limiter reduction and bounded incidents. The
mutating `window.__shizzle` engine/store hook exists only in development builds.
Mixer preferences persist; use Reset when a known mix is needed for comparison.
See [Testing](TESTING.md) for natural playback, repeated seeking, fault recovery,
end/replay and listening acceptance.

## Remote-control swim lanes

```mermaid
sequenceDiagram
    participant R as Remote page
    participant W as API WebSocket relay
    participant P as Playing browser
    R->>W: Authenticated /api/remote/ws connection
    R->>W: sync-request
    W->>P: Forward frame
    P->>W: state snapshot
    W->>R: Forward snapshot
    Note over R: Publish commands only after authoritative snapshot
    R->>W: mix / mute / solo / master command
    W->>P: Forward frame
    Note over P: Validate command, update store, apply to engine
    P->>W: Updated state snapshot
    W->>R: Forward snapshot
    Note over R,P: Disconnected commands are dropped, reconnect requests a new snapshot
```

Sources: `api/remote.py` and `player/src/hooks/useRemoteSync.ts`.
The relay is in-process fan-out with no stored mix or room routing. Every
connected client shares it; the diagram shows one player and one remote.
The playing browser owns state. The remote page has no playback audio graph.
The deployment is single-user by design: one shared passcode, device tokens
that carry no user identity, and one deployment-wide relay room. Any
authenticated client can observe and control the playing browser, so the relay
must not serve more than one trusted user without adding session routing.

## Dashboard and operational checks

The shared `PipelinePanel` polls jobs and `/api/health` every five seconds while
active, shows stage columns and recent outcomes, and loads the selected job's
event timeline. Failed job cards carry the structured error code and message.
Its duration baseline is currently a 40-second placeholder.
It does not measure RunPod pool capacity or source-duration-specific baselines.

## Administrator page (/admin)

The `/admin` page is the owner's operational console, served on the same build
as the player but backed by `/api/admin` routes that are reachable only
through the Tailscale-only reverse proxy (it adds the `X-Shizzle-Admin`
secret header; the public proxy strips it; an empty secret means every admin
route 404s — invariant G1). It traces each job end to end: failure detail,
event timeline with wall-clock gaps, node assignments, and an evidence
checklist of database checks (ready→track join, open assignments on terminal
jobs, stale busy pointers, unresolved reservations, overdue acknowledgements,
stalls and caps, expired leases, over-window waits, silent stages) plus
optional `?verify=s3` storage checks that HEAD the exact source, attempt-package
and generation keys (S3 errors report `unknown`, never a false verdict). It
also steers runtime behaviour without a restart: separation-only node
switches (unchecked nodes still download), the four routing modes
(`prefer`, `only`, `off`, `download_only`) and the RunPod
concurrency limit (park-without-attempt, never disturbing dispatched work,
invariant G3). These overrides live in the `runtime_settings` table
(migration `0007`) and fall back to the environment `Settings` values when
unset; the orchestrator re-reads them at each routing decision.

Failed-job actions use durable history: retry either reuses a completion-proven
selected package or restarts from pending with a fresh dispatch key after
source/executor checks. Dismiss/restore hides failed history without deleting
rows or S3 objects and removes only the confined working directory. Migration
`0008` adds dismissal and separation-only node flags. Admin Library removal is
soft and ledgered. Duplicate groups use checksum, YouTube id or folded
song/artist identity; keep-the-good-one preserves the newest live ready track
and reversibly dismisses/removes the rest (G7–G10).

Production uses separate API/orchestrator services, Postgres and Caddy.
Only the explicit release transaction migrates the production schema.
[Invariants](INVARIANTS.md) documents the contracts; [Review](REVIEW.md)
distinguishes their intended guarantees from reproduced implementation defects.
