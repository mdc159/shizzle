# Worker nodes

Worker nodes are the owner's own machines doing the GPU-side work for
<https://shizzle.systems>: downloading a pasted YouTube link and separating
stems. RunPod serverless can separate too. Which machines are online, what
each one does, and whether RunPod or a node separates are shown and controlled
on the [administrator page](../README.md#the-administrator-page), not in this
document. The VPS remains the
one control plane: it holds the job ledger, verifies every package, derives
the browser media and publishes. Nodes produce exactly what RunPod produces,
a [`lossless-stem-v1`](../interfaces/lossless-stem-v1/spec.md) package.

The agent is `node/` (`shizzle-node`); install and operation are in
[`node/README.md`](../node/README.md). The planning record, including the
owner's decisions, is archived in
[worker-nodes-plan-2026-11-05](archive/worker-nodes-plan-2026-11-05.md).

## What a node is

A node runs master's `node/` and, if it separates,
`stemsplit/lossless_handler.py`: the same separation code RunPod runs. It
registers itself with its first heartbeat and says what it is able to do
(`download`, `separate`, or both); a machine without a GPU advertises
`download` only and is never offered a separation. The administrator page can
switch either kind of work off for a node. A node takes one assignment at a
time. A node that is asleep or switched off is simply offline.

## Rules the orchestrator enforces

1. A URL job is downloaded by an online node. The VPS never runs yt-dlp
   (datacenter addresses are blocked). With no download-capable node online
   the job waits, up to 24 hours by default, then fails
   `NO_NODE_AVAILABLE`. RunPod cannot download, so there is no fallback for
   this step.
2. Separation, for URL and uploaded jobs alike, follows the choice made on the
   administrator page: nodes first with RunPod as the fallback, nodes only,
   or RunPod only.
3. Completion is proven in S3 (`source.json`, `handoff.json`) and only
   reported over the API. The orchestrator treats the S3 marker as truth,
   exactly as it does for RunPod (A1, B10).
4. A node that goes away mid-job is treated like a dead RunPod worker: the
   attempt fails, the job redispatches under a fresh key, and the next
   executor may be another node or RunPod (B12, B16).
5. Everything after the lossless package is unchanged: the VPS verifies,
   measures gain, encodes AAC and video, publishes and activates.

## Architecture

```mermaid
flowchart LR
    subgraph Browser
        UI["player: paste URL or upload"]
    end
    subgraph VPS["VPS control plane"]
        API["FastAPI<br/>/api/submit-url, /api/upload<br/>/api/nodes/* (node-token auth)"]
        DB[("Postgres<br/>jobs, job_events,<br/>nodes, node_assignments")]
        ORC["Orchestrator<br/>routing policy per stage"]
    end
    subgraph Nodes["Worker nodes (outbound HTTPS only)"]
        NODE["shizzle-node<br/>download, separate, or both"]
    end
    YT["YouTube"]
    subgraph AWS
        S3[("Private S3<br/>sources/, tracks/.../attempts/")]
    end
    RP["RunPod serverless<br/>(separation)"]
    UI --> API
    API <--> DB
    ORC <--> DB
    NODE -.->|"heartbeat, long-poll, report"| API
    YT -->|"yt-dlp"| NODE
    NODE -->|"source.mp4 + source.json<br/>stems + handoff.json"| S3
    ORC -.->|"submit / poll / cancel"| RP
    RP --> S3
    ORC <--> S3
```

Design choices and why:

- **Nodes pull; the VPS never connects to a node.** The machines sit behind
  home NAT. Outbound HTTPS to the API needs no Tailscale, no port forwarding,
  and works when a machine wakes up late.
- **Nodes authenticate with their own tokens, not the shared passcode.** The
  passcode gate is intentionally open (owner decision 2026-09-03). Node
  routes require a per-node bearer token that grants nothing on the library
  or playback routes (E6).
- **Nodes produce `lossless-stem-v1`, not browser media.** The VPS keeps the
  delivery transform, the D-gates and publication. A node package differs
  from a RunPod one only in `separation.worker_image`, which records the
  node agent and device.

## Data model

Migrations `0006_worker_nodes` and later:

```text
nodes
  id                 text pk           (chosen when the node is added)
  display_name       text
  (no token column: tokens live only in SHIZZLE_NODE_TOKENS on the VPS, E6)
  capabilities       jsonb             {"download": true, "separate": true,
                                        "device": "mps", "agent": "shizzle-node/0.1.0"}
  agent_version      text
  last_seen_at       timestamptz
  busy_assignment_id uuid null
  disabled_at        timestamptz null  (operator kill switch)
  separation_disabled_at  timestamptz null  (administrator page switch)
  download_disabled_at    timestamptz null  (administrator page switch)

node_assignments
  id                 uuid pk
  job_id             uuid fk jobs
  node_id            text fk nodes
  kind               text              "download" | "separate"
  idempotency_key    text              (separate: the job's dispatch key)
  status             text              assigned | acknowledged | running |
                                        completed | failed | expired
  heartbeat_at       timestamptz
  phase              text              last progress string
  detail             jsonb             sha256, bytes, error, timings
  created_at / updated_at
```

A node row is created on its first authenticated heartbeat. `jobs.executor`
(`runpod` or `node:<id>`) records who holds the current attempt. Job events
add `node_assigned`, `node_acknowledged`, `node_progress`, `node_completed`,
`node_failed`, `node_wait` and `fallback_runpod`.

Separation on a node reuses the dispatch reservation, so its events keep
their historical names: `runpod_dispatch_started` and `runpod_dispatched`
appear for node jobs too. `runpod_job_id` of `node:<assignment id>` marks a
node; only a bare RunPod job id means RunPod ran.

## Node API

Every node route requires the bearer token configured for the `{node_id}`
in the path, and an assignment can be acknowledged, progressed, completed or
failed only by the node it names (E6). Responses never include credentials.
The job's `source_ref` (the URL) is delivered here and nowhere else (E2).

| Route | Purpose |
|---|---|
| `POST /api/nodes/{node_id}/heartbeat` | display name, capabilities, agent version, busy assignment. Updates `last_seen_at`. Every 15 s. |
| `GET /api/nodes/{node_id}/assignments/next?wait=25` | long-poll; at most one assignment for this node, or 204. |
| `POST /api/nodes/{node_id}/assignments/{aid}/ack` | the node has started. |
| `POST /api/nodes/{node_id}/assignments/{aid}/progress` | phase string, deduplicated on change (B8). A 409 tells the node the assignment is no longer its own. |
| `POST /api/nodes/{node_id}/assignments/{aid}/complete` | download: sha256, bytes, duration, title; separate: package prefix. The orchestrator re-proves against S3. |
| `POST /api/nodes/{node_id}/assignments/{aid}/fail` | structured error code and bounded detail. |

`GET /api/nodes` (passcode auth, like the rest of the app) lists nodes with
online and busy state for `/dashboard`.

## Routing policy in the orchestrator

A node is **online** when `last_seen_at` is younger than
`NODE_ONLINE_SECONDS` (45) and `disabled_at` is null. It is **available**
for a kind when it is online, advertises that capability, and
`busy_assignment_id` is null. Separation additionally requires
`separation_disabled_at` to be null, and a download requires
`download_disabled_at` to be null. The two switches on the administrator page
change only those fields and are independent of each other (G5, G11).
Among several available nodes the one least recently updated is chosen, ties
by name.

### downloading stage

```text
upload job   -> upload_source() to S3, advance to dispatched
url job      -> routing = off  -> fail YTDLP_BLOCKED
                not a single YouTube video   -> fail YTDLP_BLOCKED (refused at
                                                submit too)
                if a download assignment exists for this job:
                  source.json present in S3 and re-proven against source.mp4
                  (object key, sha256, size)  -> record input_checksum, advance
                      to dispatched; the marker completes the assignment even
                      if the node's report was lost
                  assignment heartbeat older than NODE_STALL_SECONDS
                      -> mark assignment failed, node_failed event, fall through
                  otherwise park (recheck NODE_POLL_SECONDS)
                else if an available download node exists
                  -> create assignment, node_assigned event, park
                else
                  -> node_wait event (once per outage), park;
                     after NODE_DOWNLOAD_WAIT_SECONDS (24 h)
                     fail NO_NODE_AVAILABLE, non-retryable
```

### dispatched stage

```text
if job.executor startswith "node:"
   and its CONFIRMED dispatch key == <job hex>:<attempt>
                                    -> poll that node separation assignment:
     handoff.json present under the attempt prefix -> verifying
                                                      (the marker, not the report)
     assignment failed or heartbeat stale          -> fail attempt, redispatch
                                                      fresh key (B12)
     otherwise park
   (a retained node: executor from an earlier URL download is not proof a
    separation reservation is node-bound; it falls through to fresh routing)
elif job.executor == "runpod"       -> RunPod branch
else (no executor yet):
     routing = off or download_only -> RunPod dispatch, no node lookup
     available separate node that has not already expired/failed this job
                                    -> create assignment with key, reserve and
                                       confirm executor = node:<assignment>, park
     no node ever registered        -> RunPod at once (prefer)
     no node, waited < NODE_SEPARATE_WAIT_SECONDS
                                    -> node_wait event, park
     no node, routing = prefer, RunPod configured
                                    -> fallback_runpod event, RunPod dispatch
     no node, routing = only, or RunPod unconfigured
                                    -> keep waiting for a node (never RunPod)
```

A node deletes its working files when each assignment ends, so a separation
always reads the source back from S3, even on the node that downloaded it.

Routing and the RunPod concurrency limit are set on the administrator page
(stored in the `runtime_settings` table). The orchestrator reads the effective
value at each decision, so a change applies to the next one without a restart.
The number of RunPod workers is also set there; that is a property of the
RunPod endpoint itself (G12).

| Administrator page | Stored value | Meaning |
|---|---|---|
| RunPod only | `download_only` | nodes download; separation goes to RunPod at once, with no node wait (G4) |
| My machines first | `prefer` | a free node separates; RunPod takes over if none does within the wait |
| My machines only | `only` | never RunPod |
| No machines | `off` | links are refused; RunPod separates uploads |

The environment variables below are only the values used until something is
chosen on the page, plus timings that are not on it.

| Setting | Default | Meaning |
|---|---|---|
| `SHIZZLE_NODE_ROUTING` | `prefer` | starting value until the page sets one |
| `RUNPOD_MAX_CONCURRENT` | none | starting value for the cap on jobs holding a RunPod reservation or confirmed RunPod job; at or over the cap a fresh dispatch parks without spending an attempt (one `runpod_wait` event per outage) and dispatched work is never disturbed (G3). `0` pauses RunPod dispatch. |
| `SHIZZLE_NODE_TOKENS` | empty | `<node-id>=<token>,<node-id>=<token>` |
| `NODE_ONLINE_SECONDS` | 45 | heartbeat age that still counts as online |
| `NODE_ACK_SECONDS` | 120 | an assignment not acknowledged in this window expires |
| `NODE_STALL_SECONDS` | 300 | assignment heartbeat age that fails the attempt |
| `NODE_ASSIGNMENT_MAX_SECONDS` | 10800 | absolute cap on one assignment (B16) |
| `NODE_SEPARATE_WAIT_SECONDS` | 120 | how long a separation waits for a node before RunPod |
| `NODE_DOWNLOAD_WAIT_SECONDS` | 86400 | how long a URL job waits for any download node |
| `NODE_POLL_SECONDS` | 10 | park interval while an assignment runs |

## Credentials

- **Node token:** one per node, generated on the VPS, stored in the
  production `.env` (`SHIZZLE_NODE_TOKENS`) and in that node's env file.
  Nothing else holds it.
- **AWS:** one IAM user per node, `shizzle-node-<node-id>`, with the inline
  policy `shizzle-node-s3` below and one access key that lives only in that
  node's env file. A download-only node takes the narrower policy in
  [`node/README.md`](../node/README.md#iam-policy-for-a-node).

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:GetObject"],
      "Resource": [
        "arn:aws:s3:::karaoke-pimpshizzle/sources/*",
        "arn:aws:s3:::karaoke-pimpshizzle/tracks/*/1/separation/attempts/*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::karaoke-pimpshizzle",
      "Condition": {"StringLike": {"s3:prefix": ["sources/*", "tracks/*/1/separation/attempts/*"]}}
    }
  ]
}
```

HEAD is authorized by `s3:GetObject`. A GET or HEAD carries no `s3:prefix`,
so under this prefix-conditioned `s3:ListBucket` a missing key may answer
403 rather than 404. The node and the separation handler therefore never
read 403 as "missing" on its own: they confirm absence with a listing
limited to exactly that key, which the condition allows, and a 403 for a key
that exists (or a refused listing) stays an error. The policy needs no
bucket-wide `s3:ListBucket`. Accepted risk: the policy covers every job's source and
attempt prefix, not only the current assignment's. The nodes are the owner's
machines; conditional writes (first writer wins) stop a stale node from
replacing an accepted `source.mp4`, `source.json`, `dispatch.json` or
`handoff.json`. Nodes never hold RunPod, CloudFront, database or deploy
credentials.

## Player and dashboard

- Add Source has a URL field that calls `POST /api/submit-url`. The job card
  shows the executor and phase: "Fetching source", "Separating on <node>",
  "Separating on RunPod".
- `/dashboard` has a nodes strip (name, online, device, busy job, last seen)
  and shows each job's executor.
- `NO_NODE_AVAILABLE` reads "No download node was online within the wait
  window. Start the node agent and try again."

## Invariants

A12 (a node-downloaded source is complete only with `source.json`), B16
(node assignments are fenced like dispatches), B17 (RunPod is the fallback,
not the default) and E6 (node tokens are node-scoped) are in
[Invariants](INVARIANTS.md) with their guarding tests.

## Open items

- Phase 4 ideas from the plan remain unbuilt: per-assignment STS
  credentials, more than one job per node, disk and image-digest reporting in
  the heartbeat, and moving the delivery transform onto nodes.
