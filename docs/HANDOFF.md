# Current handoff

Use the [README](../README.md) for the application overview and the system
diagrams, and [Setup](SETUP.md) to bring up the API, player, or cloud
pipeline.

The code implements upload and YouTube-link submission, worker-node download
and node or RunPod separation, S3 source transfer,
lossless verification, browser derivation, immutable publication, playback,
remote mixing, the pipeline dashboard, and the administrator page (`/admin`:
what is online now, per-node download and separation switches, who separates,
RunPod workers, job tracing with evidence checks, safe
failed-job retry/dismiss, soft Library and duplicate cleanup, through the
Tailscale-only proxy).

## Production state

<https://shizzle.systems> is production. Which machines are online, what each
one does, who separates and how many RunPod workers are allowed are live
facts: see and change them on the administrator page,
<https://shizzle.tailfedd3b.ts.net:8445/admin> (tailnet only). Installing or
updating a node: [`node/README.md`](../node/README.md).

The deployed digest, database contents and prior acceptance runs are also
live facts, not source-code guarantees. Confirm them using [Deployment and rollback](AUTOMATION.md), the
[RunPod runbook](../deploy/runpod/README.md), and `/dashboard`.

## Open

- Issue #29: Download Multi-Track cannot succeed for cloud uploads.
- PR #50 (authenticated finished-media import) stays parked; nodes use the
  lossless path instead.
- Worker-node follow-ups (per-assignment STS credentials, more than one job
  per node, heartbeat disk reporting) are listed in
  [Worker nodes](WORKER-NODES.md#open-items).

The [current review](REVIEW.md) records the inspected revision, tests, live
browser observations and GitHub issues. Review those issues before deciding
on runtime changes.

## Map

- [Architecture](architecture.md): component and job/remote swim lanes.
- [Worker nodes](WORKER-NODES.md): how nodes work, routing, node API and
  credentials; install in [`node/README.md`](../node/README.md).
- [Setup](SETUP.md#administrator-page-local-development): the administrator
  page's access model (Tailscale proxy secret, `SHIZZLE_ADMIN_OPEN` for local
  development only).
- [Invariants](INVARIANTS.md): required contracts and guards.
- [Testing](TESTING.md): automated, stem optimization, browser stress and listening procedures.
- [Playback troubleshooting](playback-troubleshooting.md): diagnosis and evidence.
- [Contributing completed media](contributing-completed-media.md): the S3 drop-box
  for finished `shizzle-browser-v1` packages and its VPS ingest (issue #45).
- [Staging](../deploy/vps/README.md#staging-stack): a tailnet-only copy of the
  site on the same VPS (project `shizzle-staging`, loopback-only listeners
  fronted by `tailscale serve`), deployed per branch or commit by the manual
  `deploy-staging` workflow — see [Automation §3b–3c](AUTOMATION.md).
- [Lossless handoff](../interfaces/lossless-stem-v1/spec.md) and
  [browser delivery](../interfaces/shizzle-browser-v1/spec.md): format contracts.
- [Archive](archive/): planning records kept for their reasoning, not
  current behavior.

Experiments under `evidence/` are retained for reproducibility. Their dated
results describe those runs, not current deployment status.
