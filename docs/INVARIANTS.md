# Shizzle Invariants

This file is the single source of review truth for the shizzle repo. Consumers:
humans doing code review, the AI reviewers (CodeRabbit ingests this file via its
knowledge base; cubic receives mirrored rules — see
[docs/AUTOMATION.md](AUTOMATION.md)), and fleet builder agents that must not
regress these properties while refactoring.

The IDs are stable. They are cited in code review ("violates B3") and in
`.coderabbit.yaml` path instructions. A PR that changes an invariant MUST
update this file AND its guarding test in the same PR. `Where:` identifies
the implementation files; named guarding tests provide stable lookup anchors.

Unguarded invariants are explicitly marked; they are wanted-test candidates,
not optional properties.

## A. Handoff / interface contract (lossless-stem-v1)

### A1 — handoff.json is written last

**Invariant:** The worker MUST upload `handoff.json` only after every object it
references is durably in S3. A visible handoff implies a complete attempt.
- Where: `interfaces/lossless-stem-v1/spec.md`, `stemsplit/lossless_handler.py`, `library/src/shizzle_server/publish/lossless_intake.py`
- Guarded by: `library/tests/test_lossless_intake.py::test_download_package_missing_handoff_raises`, `library/tests/test_orchestrator_unit.py::test_cloud_verifying_missing_handoff_is_retryable`
- Violation smell: any upload or rename of `handoff.json` before the final stem
  PUT returns.

### A2 — exactly six stems, sixth role `shizzle`

**Invariant:** A lossless-stem-v1 package MUST contain exactly six canonical
stem roles — `vocals, drums, bass, guitar, piano, shizzle` — with the sixth role
named `shizzle` (renamed from the separator's `other`); no other role set is
accepted.
- Where: `interfaces/lossless-stem-v1/spec.md`, `stemsplit/lossless_worker.py`, `library/src/shizzle_server/publish/delivery_profile.py`, `library/src/shizzle_server/publish/lossless_intake.py`
- Guarded by: `library/tests/test_delivery_profile.py::test_manifest_requires_six_canonical_roles_and_paths`, `library/tests/test_lossless_intake.py::test_load_rejects_duplicate_roles_before_deduplication`
- Violation smell: adding or renaming a role in one place (worker, profile,
  intake) without the other two.

### A3 — stems are sample-identical lossless stereo

**Invariant:** Every stem MUST be stereo, 44100 Hz, `pcm_f32le`, starting at
sample 0, with identical sample counts across all six stems; no per-stem
normalization or lossy encode may be applied.
- Where: `interfaces/lossless-stem-v1/spec.md`, `stemsplit/lossless_worker.py`, `library/src/shizzle_server/publish/lossless_intake.py`
- Guarded by: `library/tests/test_lossless_intake.py::test_load_rejects_actual_stem_sample_count_mismatch`
- Violation smell: any `loudnorm`, per-stem gain, or non-float32 WAV write in
  the worker.

### A4 — handoff claims are re-proven against bytes

**Invariant:** Every handoff claim MUST be re-proven against the actual bytes
(size + sha256 + ffprobe); the handoff document is never trusted.
- Where: `library/src/shizzle_server/publish/lossless_intake.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_cloud_verifying_rejects_source_hash_mismatch`, `library/tests/test_orchestrator_unit.py::test_cloud_verifying_rejects_source_object_mismatch`
- Violation smell: reading a hash or duration from the handoff/manifest instead
  of recomputing it from the downloaded object.

### A5 — stem paths cannot escape the package

**Invariant:** Declared stem paths MUST NOT escape the package directory.
- Where: `library/src/shizzle_server/publish/lossless_intake.py`
- Guarded by: `library/tests/test_lossless_intake.py::test_download_package_rejects_path_traversal`, `library/tests/test_lossless_intake.py::test_verification_path_containment_rejects_escape`
- Violation smell: joining a manifest-supplied path into the package dir without
  a containment check.

### A6 — each dispatch attempt under its own immutable prefix

**Invariant:** Each dispatch attempt MUST write beneath its own immutable
`attempts/<sha256(idempotency_key)>` prefix. The prefix is claimed by a
conditional receipt write (`dispatch.json` PUT with `IfNoneMatch: *`,
carrying `claimed_at`, `heartbeat_at`, and a per-invocation `execution_id`),
and once `handoff.json` is visible the handler is a no-op for that attempt —
a redelivery returns the stored completion metadata with no writes.
Ownership is proven before every package write by a conditional receipt
heartbeat (`IfMatch` refresh of `heartbeat_at`: after download, after
separation, before each stem upload, and before the handoff), and staleness
is measured from `heartbeat_at`: a claim whose heartbeat is older than
`SHIZZLE_DISPATCH_STALE_SECONDS` (default 900 s) is abandoned and reclaimed
via an `IfMatch` receipt PUT; a live worker that heartbeats per stem can
never be reclaimed under. Any invocation that does not own the claim raises
`AttemptClaimedError` (naming the current owner) so the RunPod job fails and
the orchestrator retries under a fresh idempotency key (B12). After the
conditional `handoff.json` write the handler re-verifies the published
package (stem ETags against the recorded upload ETags, handoff bytes by
sha256) and raises "package changed under handoff" on any mismatch,
deleting nothing. On stores without conditional-write support,
`SHIZZLE_CONDITIONAL_DISPATCH=0` falls back to an unconditional receipt PUT
(guard degrades to the completion check).
- Where: `stemsplit/lossless_handler.py`
- Guarded by: `stemsplit/tests/test_wave3_hardening.py::test_attempt_prefix_is_deterministic_and_isolates_retries`, `stemsplit/tests/test_wave3_hardening.py::test_handler_isolates_each_dispatch_attempt`, `stemsplit/tests/test_wave3_hardening.py::test_handler_replay_of_completed_attempt_writes_nothing`, `stemsplit/tests/test_wave3_hardening.py::test_concurrent_replays_only_one_claims`, `stemsplit/tests/test_wave3_hardening.py::test_crash_after_claim_is_reclaimed_when_stale`, `stemsplit/tests/test_wave3_hardening.py::test_crash_after_claim_raises_when_not_stale`, `stemsplit/tests/test_wave3_hardening.py::test_lost_stale_reclaim_reports_owner_and_writes_nothing`, `stemsplit/tests/test_wave3_hardening.py::test_late_predecessor_cannot_write_handoff`, `stemsplit/tests/test_wave3_hardening.py::test_displaced_predecessor_cannot_overwrite_stems`, `stemsplit/tests/test_wave3_hardening.py::test_live_worker_heartbeats_per_stem_and_is_never_stale`, `stemsplit/tests/test_wave3_hardening.py::test_package_changed_under_handoff_raises`, `library/tests/test_orchestrator_unit.py::test_legacy_unconfirmed_package_uses_base_prefix`
- Violation smell: writing any package object outside the attempt prefix, or
  deriving the prefix from anything but the idempotency key hash.

### A7 — uploaded handoff is schema-strict

**Invariant:** The uploaded handoff.json MUST be schema-strict:
`_`-prefixed private keys are stripped before upload.
- Where: `stemsplit/lossless_handler.py`, `stemsplit/lossless_worker.py`
- Unguarded; candidate for a test asserting the uploaded document contains no
  `_`-prefixed keys.

### A8 — RunPod owns nothing past the interface

**Invariant:** The RunPod worker MUST own nothing past the lossless-stem-v1
interface — no AAC encode, no video, no delivery manifest.
- Where: `interfaces/lossless-stem-v1/spec.md`, `stemsplit/lossless_worker.py`, `stemsplit/Dockerfile.lossless`
- Structural: enforced by what the worker image contains and what the handler
  uploads. Violation smell: an ffmpeg AAC/MP4 invocation in `stemsplit/`.

### A9 — worker model weights are baked offline

**Invariant:** The worker image MUST bake the htdemucs_6s weights at build
time: the Dockerfile's `RUN --network=none` model-load check fails the build
if any weight would need a network download. That check loads the model
through the handler's own import path (`demucs.api.Separator`), so a demucs
version missing that module also fails the build, and the image runs with
`HF_HUB_OFFLINE=1`.
- Where: `stemsplit/Dockerfile.lossless`
- Enforced by the image build itself (the offline weights check fails the
  build if any weight is missing). Violation smell: removing the
  `--network=none` check or adding a runtime model download.

Runtime aspiration, NOT machine-enforced: at runtime the worker should reach
only object storage (plus RunPod progress reporting) and nothing else. The
build-time check proves offline model availability only — it does not impose
a network policy on containers created from the image. Real egress control
must be enforced at the RunPod/network layer.

### A10 — uploads carry locally computed sha256

**Invariant:** Every worker upload MUST carry a locally computed sha256; the
publisher verifies server-side before promotion.
- Where: `stemsplit/s3_ops.py`
- Guarded by: `library/tests/test_publish.py::test_staged_object_parses_worker_result_payload` (plus the staged-object verify tests in `library/tests/test_publish.py`)
- Violation smell: an upload record without a `sha256` field, or a publisher
  that promotes without re-verifying.

### A11 — transfer progress callback is lock-guarded

**Invariant:** The multipart progress callback closure is mutated by several
transfer-manager threads, so every read-modify-write MUST be lock-guarded and
progress MUST be monotonic.
- Where: `stemsplit/s3_ops.py`
- Guarded by: `stemsplit/tests/test_wave3_hardening.py::test_transfer_callback_is_thread_safe_and_monotonic`
- Violation smell: touching callback state without holding its lock.

### A12 — a node-downloaded source is complete only with source.json

A worker node (docs/WORKER-NODES.md) uploads `sources/<track>/source.mp4` and
then writes `sources/<track>/source.json` LAST. The orchestrator advances a
URL job out of `downloading` only after reading that receipt and re-proving
it: interface `shizzle-source-v1`, `object_key` equal to the pipeline's
source key, `track_id` equal to the job's, a 64-hex sha256 that equals the
object's stored S3 SHA-256 checksum (the node uploads with
`ChecksumSHA256`, so S3 verified those bytes on the way in), a positive
`bytes` that equals the object's `ContentLength`, a positive finite
`duration_seconds`, and duration and size within the upload limits. A
receipt that fails any of these after the node reported the download
complete closes that assignment as failed so the retry assigns afresh; while
the assignment is still open a failing marker is simply not yet proof, and the
orchestrator keeps polling until the node reports or the stall window expires
it. The node's completion report is a hint, never the proof:
the marker completes an open assignment even when the report was lost, and
the node writes both objects with `If-None-Match: *`, so a stale node that
was reassigned away can never overwrite a source the orchestrator accepted.
Only a link to one YouTube video is ever handed to a node (checked at
`POST /api/submit-url`, again in the orchestrator, and again by the agent).

Guard: `library/tests/test_node_routing.py`
(`test_rejected_source_receipt_is_a_retryable_checksum_failure`,
`test_url_job_runs_download_then_separation_on_the_node_to_ready`);
`node/tests/test_download.py`
(`test_upload_writes_source_then_receipt_last_and_is_idempotent`).

## B. Orchestrator lease / dispatch

### B1 — claim uses FOR UPDATE SKIP LOCKED

**Invariant:** Job claim MUST use `SELECT ... FOR UPDATE SKIP LOCKED`; an
expired foreign lease is reclaimed with a `lease_reclaimed` event.
- Where: `library/src/shizzle_server/db/repository.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_claim_respects_active_lease_and_retry_time`, `library/tests/contract/test_orchestrator_postgres.py::test_expired_foreign_lease_reclaimed_by_second_instance`, `library/tests/contract/test_orchestrator_postgres.py::test_live_lease_not_stolen`
- Violation smell: a plain SELECT claim, or reclaiming a lease that has not
  expired.

### B2 — lease ownership checked inside the locked transaction

**Invariant:** Lease ownership MUST be checked INSIDE the locked transaction:
reserve/record dispatch reject unless `status == dispatched` AND
`lease_owner == worker_id` AND the lease is unexpired; renew/release/park are
scoped the same way. Stage-outcome writes are fenced identically (issue #19):
`advance`, `fail_job`, `schedule_retry`, and `publish_track` require
`lease_owner == worker_id` with an unexpired lease (raising
`InvalidTransition` otherwise), and `record_worker_progress` is a silent no-op
for any caller without an unexpired lease it owns (owner plus expiry, the
same rule). `append_event` is fenced the same way whenever a worker-context
caller passes `worker_id` (skipped silently without a live lease); API and
non-worker callers append unfenced. `owns_lease` exposes the owner-plus-
expiry predicate for callers that gate remote effects (e.g. cancelling the
RunPod job) rather than writes. `confirm_dispatch` stays
lease-independent by design (B4).

Operator publication recovery is a separate, explicit claim, never a normal
`advance` from a terminal state. `recover_publication` locks the exact failed
job with `FOR UPDATE SKIP LOCKED`, requires a recoverable publication failure
(or a selected-package verification failure whose completion evidence the
admin retry has checked), checks the expected provider/input/reservation
identity, refuses a live lease, dismissal or published track, and grants a
bounded lease at `verifying`. It preserves the provider ID, reservation and attempt counter
and appends recovery provenance. The operator command first verifies provider
completion, package bytes and source identity. A crash can only resume
verification/publication, never dispatch. Ordinary terminal transitions stay
forbidden.
Reusing a recovery UUID is refused and every operator process gets a fresh
lease-owner nonce. Later verification/publication failures retain that checked
recovery provenance, permitting another explicit recovery after its cause is
fixed without resetting the dispatch attempt counter. An already-published
generation can activate only when its immutable manifest equals the rebuilt
candidate; mismatches fail closed for reconciliation.
- Recovery guards: `library/tests/test_publication_recovery.py`
- Where: `library/src/shizzle_server/db/repository.py`
- Guarded by: `library/tests/test_repository.py::test_record_dispatch_requires_dispatched_stage_and_lease_owner`, `library/tests/test_repository.py::test_record_dispatch_rejects_expired_or_missing_lease`, `library/tests/test_repository.py::test_stale_worker_cannot_fail_retry_or_advance_after_reclaim`, `library/tests/test_repository.py::test_stale_worker_cannot_append_events_after_reclaim`, `library/tests/test_orchestrator_unit.py::test_renew_and_release_lease_ownership`, `library/tests/test_orchestrator_unit.py::test_stage_error_yields_when_lease_was_lost`, `library/tests/contract/test_orchestrator_postgres.py::test_stale_worker_cannot_write_after_lease_reclaim`, `library/tests/test_runtime_routing.py::test_reserve_dispatch_rechecks_lease_after_capacity_wait`
- Violation smell: any repository mutation that trusts a job_id + worker_id
  pair without re-reading owner and expiry under lock.

### B3 — reservation commits before the external call

**Invariant:** The dispatch reservation MUST commit BEFORE the external API
call; a reclaimed lease reconciles the outstanding reservation instead of
paying for another worker, and timeout/5xx responses never trigger a second
dispatch.
- Where: `library/src/shizzle_server/db/repository.py`, `library/src/shizzle_server/orchestrator/stages.py`
- Guarded by: `library/tests/test_repository.py::test_dispatch_reservation_blocks_duplicate_and_survives_lease_turnover`, `library/tests/test_orchestrator_unit.py::test_dispatch_timeout_reservation_prevents_redispatch`
- Violation smell: calling RunPod before the reservation transaction commits, or
  a retry path that allocates a new idempotency key for a timeout.

### B4 — confirmation survives lease loss

**Invariant:** Confirmation deliberately does NOT require the original lease;
the latest reservation key MUST block stale-dispatcher overwrite.
- Where: `library/src/shizzle_server/db/repository.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_accepted_dispatch_survives_confirmation_failure`, `library/tests/test_repository.py::test_keyed_confirmation_does_not_clear_legacy_pending_dispatch`
- Violation smell: keying confirmation on lease ownership, or letting an older
  dispatcher's confirmation clear a newer reservation.

### B5 — legacy dispatch_unconfirmed fails closed

**Invariant:** Legacy `dispatch_unconfirmed` events MUST fail closed across
rolling upgrades (block redispatch rather than pay for a duplicate worker).
- Where: `library/src/shizzle_server/db/repository.py`
- Guarded by: `library/tests/test_repository.py::test_legacy_unconfirmed_dispatch_blocks_redispatch_after_upgrade`
- Violation smell: treating an unconfirmed legacy dispatch as retryable.

### B6 — poll-failure events dedupe per outage

**Invariant:** Poll-failure events MUST dedupe to one `runpod_poll_failed` row
per outage; any other event resets the dedup window.
- Where: `library/src/shizzle_server/orchestrator/stages.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_transient_poll_failure_dedupes_one_event_per_outage`, `library/tests/test_orchestrator_unit.py::test_successful_poll_resets_outage_even_when_phase_is_unchanged`
- Violation smell: appending a poll-failed event on every retry tick.

### B7 — cancel never masks the original error

**Invariant:** A failed RunPod cancel MUST NEVER mask the original error:
`_cancel_best_effort` logs and swallows cancel failures so the original
transient poll error propagates.
- Where: `library/src/shizzle_server/orchestrator/stages.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_stale_worker_cancel_failure_does_not_mask_transient_poll_error`, `library/tests/test_orchestrator_unit.py::test_stale_poll_outage_cancels_and_marks_existing_job_failed`
- Violation smell: an unguarded `await runpod.cancel(...)` in an error path.

### B8 — heartbeats only on phase change

**Invariant:** Worker-phase heartbeats MUST be written only on phase change
(bounded history per job). Leaving `dispatched` for verification clears the
separator's final phase; verification and publication then report each real
step in plain language. Each changed step atomically appends a lease-fenced
`publish_step` event (`step`, `previous_step`, `previous_seconds`) with the
phase write, is best-effort and logged on failure, and never fails media work.
Terminal `ready` and `failed` transitions clear the executor phase.
- Where: `library/src/shizzle_server/db/repository.py`, `library/src/shizzle_server/orchestrator/cloud.py`, `library/src/shizzle_server/publish/lossless_intake.py`
- Guarded by: `library/tests/test_repository.py::test_worker_progress_writes_only_on_phase_change`, `library/tests/test_repository.py::test_publish_step_is_change_only_and_lease_fenced`, `library/tests/test_orchestrator_unit.py::test_cloud_publish_progress_replaces_executor_phase_and_records_steps`, `library/tests/test_orchestrator_unit.py::test_cloud_progress_write_failure_does_not_fail_verification`
- Violation smell: a DB write per progress tick, a stale separator upload
  percentage displayed during publication, an unfenced/unlogged progress
  write, or a terminal job still displaying its last executor step.

### B9 — park frees the lease, costs no attempt

**Invariant:** Parking MUST free the lease WITHOUT consuming an attempt or
appending an event; stages signal it purely via `ctx.park_seconds`.
- Where: `library/src/shizzle_server/db/repository.py`, `library/src/shizzle_server/orchestrator/stages.py`
- Guarded by: `library/tests/test_repository.py::test_park_frees_lease_without_consuming_attempt_or_adding_event`, `library/tests/test_orchestrator_unit.py::test_cloud_dispatched_park_does_not_increment_attempt`, `library/tests/test_orchestrator_unit.py::test_transient_poll_failure_parks_without_consuming_attempt`, `library/tests/test_orchestrator_unit.py::test_queue_watchdog_age_survives_two_parks`
- Violation smell: incrementing `attempt` or appending an event in the park
  path.

### B10 — unresolvable dispatch identity fails closed

**Invariant:** An unresolvable dispatch identity MUST fail closed after
`max(queue_timeout, cold_start) + worker_stall` — explicit operator recovery,
never silent redispatch. The window includes `cold_start` (not just
`queue_timeout`) because the queue-timeout watchdog (B13) itself waits that
long before failing a job whose worker is still initializing.
- Where: `library/src/shizzle_server/orchestrator/stages.py`
- Indirect coverage via the reservation tests (`test_dispatch_reservation_blocks_duplicate_and_survives_lease_turnover`, `test_dispatch_timeout_reservation_prevents_redispatch`).
- Violation smell: any automatic retry after a dispatch identity is lost, or a
  fail-closed window shorter than the queue-timeout watchdog can legitimately
  wait.

### B11 — stage handlers idempotent under crash-rerun

**Invariant:** Stage handlers MUST be idempotent under crash-rerun (marker and
manifest guarded on disk; deterministic-id idempotent publish transaction).
- Where: `library/src/shizzle_server/orchestrator/stages.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_effect_counter_stage_idempotency`, `library/tests/contract/test_orchestrator_postgres.py::test_kill_mid_stage_then_restart_resumes_exactly_once`, `library/tests/contract/test_orchestrator_postgres.py::test_two_live_instances_process_each_job_exactly_once`
- Violation smell: a stage whose re-run duplicates an event, upload, or
  reservation.

### B12 — failed RunPod job dispatches fresh

**Invariant:** A RunPod job already marked failed MUST be treated as absent —
retry dispatches fresh under a NEW idempotency key. A legacy worker's
`SUPERSEDED` output inside a RunPod `COMPLETED` result MUST NOT advance to
verification or record `worker_completed` unless the corresponding dispatch's
`handoff.json` exists. An absent handoff marks the worker failed and triggers
a fresh dispatch; a failed S3 read remains retryable without marking the
worker failed. The marker location comes from the confirmed dispatch key
(legacy base prefix when no key was recorded), never the worker output.
- Where: `library/src/shizzle_server/orchestrator/stages.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_cloud_dispatched_runpod_failed_redispatches_fresh`, `library/tests/test_orchestrator_unit.py::test_superseded_completion_requires_handoff`
- Violation smell: reusing the old idempotency key after a RunPod-side
  failure.

### B13 — queue timeout defers to cold start before cancelling

**Invariant:** When `IN_QUEUE` age exceeds `runpod_queue_timeout_seconds`, the
handler MUST consult RunPod endpoint health before cancelling. If workers are
reported `initializing` and the queue age is still within
`runpod_cold_start_seconds`, the job MUST keep waiting instead of being
cancelled and redispatched under a new key onto the same endpoint. Once queue
age exceeds `runpod_cold_start_seconds`, or the health check itself fails
(carries no signal either way), the existing cancel behavior applies
unchanged. A cold-start extension records one `runpod_cold_start_extended`
event per RunPod job id (deduped per dispatch attempt, not per poll) — see B6
for the dedup pattern this follows. This check runs before the B2 lease-owner
gate, same as the existing queue-timeout cancel.
- Where: `library/src/shizzle_server/orchestrator/stages.py`, `library/src/shizzle_server/orchestrator/runpod_client.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_cold_start_extends_queue_wait_when_workers_initializing`, `library/tests/test_orchestrator_unit.py::test_cold_start_budget_exhausted_still_cancels`, `library/tests/test_orchestrator_unit.py::test_health_check_failure_falls_back_to_existing_cancel_behavior`, `library/tests/lib/test_runpod_client.py::test_health_returns_worker_and_job_counts`
- Violation smell: cancelling a queued job without checking health first, or
  granting an unbounded extension when workers never leave `initializing`.

### B14 — running-stall heartbeat is established on the queued-to-running transition

**Invariant:** The first `IN_PROGRESS` observation after `worker_phase` is
`"dispatched"` or `"queued"` MUST establish a fresh running heartbeat (via
`record_worker_progress`) and skip the running-stall check for that one
observation, rather than comparing the running-stall timeout against the
queue-phase heartbeat age. A subsequent stall — no progress for longer than
`runpod_worker_stall_seconds` measured from that fresh heartbeat — MUST still
cancel and fail the job. The heartbeat is a durable DB column, so this holds
across orchestrator restarts (issue #20).
- Where: `library/src/shizzle_server/orchestrator/stages.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_queued_to_running_transition_does_not_trip_running_stall`, `library/tests/test_orchestrator_unit.py::test_actual_running_stall_after_transition_still_times_out`
- Violation smell: computing `stalled_for` from `worker_heartbeat_at` before
  the queued-to-running transition has had a chance to refresh it.

### B15 — service liveness heartbeat is independent of job processing

**Invariant:** The orchestrator's service-liveness heartbeat (the row
`/api/health` reads for `orchestratorAlive`, which gates VPS deploy health
checks) MUST be written on its own schedule, never as a side effect that a
long job stage can delay. It runs on a task separate from the claim/process
loop and from the per-job lease renewer, is cancelled cleanly on shutdown,
and a write failure (e.g. DB unreachable) is logged rather than swallowed —
the row is left stale so the age check correctly reports the process as not
alive. This is distinct from job-level worker-phase heartbeats, which write
only on phase change (B8).
- Where: `library/src/shizzle_server/orchestrator/loop.py`
- Guarded by: `library/tests/test_orchestrator_unit.py::test_service_heartbeat_stays_fresh_through_a_long_healthy_stage`, `library/tests/test_orchestrator_unit.py::test_service_heartbeat_stops_when_loop_stops`, `library/tests/test_orchestrator_unit.py::test_service_heartbeat_db_failure_is_logged_and_does_not_crash_loop`
- Violation smell: writing the service heartbeat only from inside the
  claim-and-process loop, so a busy healthy stage (source transfer, package
  verification, AAC/video derivation) starves it past the liveness threshold
  (issue #21).

### B16 — node assignments are fenced like dispatches

An assignment is created only by the orchestrator while it owns the job's
unexpired lease, inside one transaction that also marks the node busy and
records `jobs.executor`. Only the node named on an assignment can
acknowledge, report progress on, complete or fail it; a terminal report or an
orchestrator expiry frees the node. A node separation reuses the dispatch
reservation and confirmation with executor id `node:<assignment>` in
`jobs.runpod_job_id`, so B3/B4/B10/B12 apply unchanged. A silent node
(no acknowledgement within `NODE_ACK_SECONDS`, no progress within
`NODE_STALL_SECONDS`) is expired and the job redispatches under a fresh key.
A node's heartbeat that names the assignment it holds counts as progress
(a long ffmpeg or demucs run prints nothing), so an assignment is also
expired once it is older than `NODE_ASSIGNMENT_MAX_SECONDS` regardless of
heartbeats: a wedged run on a live node is reclaimed, never parked forever.

Guard: `library/tests/test_nodes_api.py`
(`test_create_assignment_requires_the_job_lease`,
`test_only_the_named_node_can_report`);
`library/tests/test_node_routing.py`
(`test_unacknowledged_download_expires_and_is_reassigned`,
`test_stalled_node_separation_is_expired_and_redispatched_to_another_node`).

### B17 — RunPod is the fallback, not the default

With `SHIZZLE_NODE_ROUTING=prefer`, an online separation node is chosen
before RunPod; a registered node that is offline earns
`NODE_SEPARATE_WAIT_SECONDS` before the orchestrator records
`fallback_runpod` and dispatches to RunPod. With `only`, RunPod is never
called. With no separation node ever registered, RunPod is used at once
(when RunPod is configured; an unconfigured RunPod parks the job as before). URL downloads
have no RunPod fallback: RunPod cannot download, so the job waits up to
`NODE_DOWNLOAD_WAIT_SECONDS` and then fails `NO_NODE_AVAILABLE`.

Guard: `library/tests/test_node_routing.py`
(`test_upload_job_prefers_an_online_separation_node`,
`test_separation_falls_back_to_runpod_after_the_wait_window`,
`test_routing_only_never_dispatches_to_runpod`,
`test_no_registered_node_dispatches_to_runpod_immediately`,
`test_url_job_waits_then_fails_without_any_download_node`).

## C. Publication immutability

### C1 — generations are immutable

**Invariant:** Published generations MUST be immutable and never overwritten
(CloudFront caches them); if the destination manifest already exists the
publish is a no-op returning `already_published`.
- Where: `library/src/shizzle_server/publish/publisher.py`, `docs/architecture.md`
- Guarded by: `library/tests/test_publish.py::test_published_generation_is_never_overwritten`, `library/tests/test_publish.py::test_new_generation_publishes_alongside_the_old`
- Violation smell: any PUT/copy targeting an existing published generation
  prefix.

### C2 — manifest written last

**Invariant:** The manifest MUST be written LAST as the completion marker;
death mid-promotion leaves a manifest-less prefix and a rerun redoes the
idempotent copies.
- Where: `library/src/shizzle_server/publish/publisher.py`, `docs/architecture.md`
- Guarded by: `library/tests/test_publish.py::test_promote_uses_server_side_copy_and_writes_manifest_last`, `library/tests/test_publish.py::test_manifest_absent_from_destination_until_every_object_copied`, `library/tests/test_publish.py::test_promote_refuses_a_staged_set_with_no_manifest`
- Violation smell: copying `manifest.json` before every other object, or
  download/re-upload instead of server-side copy.

### C3 — format guard before promotion

**Invariant:** The format guard MUST run before promotion: no raw PCM
(`.m4a` required for stems), `MAX_STEM_BYTES` 64 MiB per stem.
- Where: `library/src/shizzle_server/publish/publisher.py`
- Guarded by: `library/tests/test_publish.py::test_validate_stem_object_accepts_normal_m4a`, `library/tests/test_publish.py::test_validate_stem_object_rejects_wav`, `library/tests/test_publish.py::test_validate_stem_object_rejects_oversized_m4a`, `library/tests/test_publish.py::test_validate_stem_object_ignores_non_stem_objects`, `library/tests/test_publish.py::test_validate_stem_object_handles_unknown_size`, `library/tests/test_publish.py::test_validate_stem_objects_raises_with_every_problem_listed`, `library/tests/test_publish.py::test_publish_refuses_wav_stems_and_promotes_nothing`, `library/tests/test_publish.py::test_publish_refuses_oversized_stem`
- Violation smell: promoting a staged set before `validate_stem_objects`, or
  raising the byte cap.

### C4 — deterministic uuid5 track ids

**Invariant:** Track ids MUST be deterministic uuid5 values, so a crashed/rerun
publish or duplicate completion converges instead of double-publishing.
- Where: `library/src/shizzle_server/db/repository.py`
- Guarded by: `library/tests/test_publish.py::test_publish_job_writes_track_row_and_is_idempotent`, `library/tests/test_publish.py::test_track_id_for_import_is_deterministic_and_distinct_from_job_ids`, `library/tests/contract/test_orchestrator_postgres.py::test_concurrent_duplicate_completion_single_track`
- Violation smell: deriving a track id from a uuid4, timestamp, or job id.

### C5 — generation activation is compare-and-swap

**Invariant:** Generation activation MUST be a compare-and-swap under
`with_for_update`, with the ledger event committed in the SAME transaction.
**Invariant:** Generation activation MUST be a compare-and-swap under
`with_for_update`, with the ledger event committed in the SAME transaction.
`TrackRepository.upsert_imported` refuses existing rows whose generation
differs from the import's or that are soft-deleted (raising `ImportConflict`),
so no path other than `activate_generation` can move the active-generation
pointer or resurrect a deleted track.
- Where: `library/src/shizzle_server/db/repository.py` (`TrackRepository.activate_generation`, `TrackRepository.upsert_imported`)
- Guarded by: `library/tests/test_repository.py::test_generation_activation_is_compare_and_swap_with_append_only_event`, `library/tests/test_repository.py::test_generation_rollback_uses_same_atomic_ledger`, `library/tests/test_publish.py::test_upsert_imported_same_generation_refresh_converges_and_refuses_deleted`, `library/tests/test_publish.py::test_upsert_imported_refuses_generation_reset_on_advanced_deleted_track`
- Violation smell: flipping the active-generation pointer outside the CAS, or
  appending the ledger event in a second transaction.

### C6 — DB pointer flips only after a complete candidate

**Invariant:** The database pointer MUST flip only after the complete candidate
passes; a failed candidate stays outside the library; retry is idempotent.
- Where: `library/src/shizzle_server/orchestrator/cloud.py`, `library/src/shizzle_server/publish/lossless_intake.py`, `library/src/shizzle_server/db/repository.py`, `docs/architecture.md`
- Guarded by: `library/tests/test_lossless_intake.py::test_candidate_audit_fails_closed_on_release_blocking_issue`
- Violation smell: writing a library row before the candidate audit passes.

### C7 — track rows point at real published objects

**Invariant:** A track row MUST be created only with a non-empty canonical
`s3_prefix` under `tracks/` (no empty segments or trailing slash) and the
`manifest_key` equal to `<s3_prefix>/manifest.json`; the repository refuses
anything else, recording a `publish_refused` job event (at most once per job
— the refusal is deterministic and the check-and-insert is serialized on the
job row FOR UPDATE) instead of publishing. The stub test pipeline MUST
require the explicit opt-in `SHIZZLE_ALLOW_TEST_PIPELINE` (default off), and
`/api/library` MUST never list a row outside `tracks/`.
- Where: `library/src/shizzle_server/db/repository.py`, `library/src/shizzle_server/orchestrator/pipelines.py`, `library/src/shizzle_server/settings.py`
- Guarded by: `library/tests/test_publish_guard.py::test_2026_08_19_phantom_replay_fails_closed`, `library/tests/test_publish_guard.py::test_publish_track_refuses_local_prefix_and_records_event`, `library/tests/test_publish_guard.py::test_publish_track_refuses_non_manifest_key`, `library/tests/test_publish_guard.py::test_publish_track_refuses_bare_tracks_prefix`, `library/tests/test_publish_guard.py::test_publish_track_refuses_manifest_outside_prefix`, `library/tests/test_publish_guard.py::test_publish_track_refusal_is_recorded_once`, `library/tests/test_publish_guard.py::test_publish_track_refusal_locks_job_row_before_event_check`, `library/tests/test_publish_guard.py::test_list_tracks_never_lists_non_tracks_prefix`, `library/tests/test_publish_guard.py::test_build_pipeline_refuses_test_pipeline_without_opt_in`, `library/tests/contract/test_orchestrator_postgres.py::TestConcurrentRefusal`
- Violation smell: a `local/` or otherwise non-S3 prefix reaching the tracks
  table (the 2026-08-19 phantom), or `SHIZZLE_PIPELINE=test` selected
  without the opt-in flag.

### C8 — drop-box imports register only after validation

**Invariant:** A drop-box import MUST register a track only after the dropped
bytes pass sha256 verification and the full delivery-profile audit and the
Publisher's staged verification; an existing generation MUST be treated as a
completed retry only when its published manifest hash equals the dropped
manifest's hash, otherwise refused without touching the row; a rejected drop
MUST leave no row and no generation manifest.
- Where: `library/src/shizzle_server/publish/browser_import.py`, `docs/contributing-completed-media.md`
- Guarded by: `library/tests/test_browser_import.py::test_sha_mismatch_rejected_no_generation_no_row`, `library/tests/test_browser_import.py::test_audit_error_rejected_no_generation_no_row`, `library/tests/test_browser_import.py::test_happy_path_publishes_and_registers`, `library/tests/test_browser_import.py::test_rerun_after_crash_between_publish_and_register`, `library/tests/test_browser_import.py::test_same_content_rerun_is_already_published_row_untouched`, `library/tests/test_browser_import.py::test_different_content_conflict_refused_row_untouched`, `library/tests/test_browser_import.py::test_soft_deleted_row_rejected_never_resurrected`, `library/tests/contract/test_browser_import_postgres.py::test_ingest_cannot_resurrect_soft_deleted_track`, `library/tests/contract/test_browser_import_postgres.py::test_advanced_generation_with_different_manifest_is_rejected_unchanged`
- Violation smell: writing the tracks row before the downloaded bytes are
  re-hashed and audited, re-copying or overwriting an existing generation
  whose manifest hash differs from the drop, or a rejection that leaves a
  row or generation objects behind.

## D. Delivery-profile gates

### D1 — track duration tolerance 0.100 s

**Invariant:** `TRACK_DURATION_TOLERANCE_SEC` MUST be 0.100 (at least one full
30 fps frame of headroom; 0.050 tripped on H.264 GOP quantization).
derive_video's post-encode probe and the profile stream check are the SAME
invariant via the shared constant.
- Where: `library/src/shizzle_server/publish/delivery_profile.py`, `library/src/shizzle_server/publish/lossless_intake.py`
- Guarded by: `library/tests/test_lossless_intake.py::test_track_duration_tolerance_covers_h264_frame_quantization`, `library/tests/test_lossless_intake.py::test_derive_video_tolerates_clean_frame_quantization`
- Violation smell: a locally redefined tolerance at either consumer, or a
  literal `0.1`/`0.05` in a probe comparison.

### D2 — stem tolerances 0.080 / 0.005 s

**Invariant:** `STEM_DURATION_TOLERANCE_SEC` MUST be 0.080 (AAC
priming/padding headroom) while `STEM_INTER_DURATION_TOLERANCE_SEC` 0.005 is
the hard identical-timeline invariant between stems.
- Where: `library/src/shizzle_server/publish/delivery_profile.py`
- Guarded by: `library/tests/test_delivery_profile.py::test_passing_audio_probe`, `library/tests/test_delivery_profile.py::test_broken_legacy_video_shape_is_release_blocking`
- Violation smell: widening the inter-stem tolerance, or comparing stems to
  video with the inter-stem tolerance.

### D3 — one common attenuation, never a boost

**Invariant:** There MUST be at most ONE common attenuation across stems —
never per-stem, never a boost — with a true-peak ceiling of -1.0 dBTP.
- Where: `library/src/shizzle_server/publish/lossless_intake.py`, `docs/architecture.md`
- Guarded by: `library/tests/test_lossless_intake.py::test_common_gain_never_rounds_toward_zero`, `player/e2e/manifest-trim.spec.ts` (player keeps the manifest trim under user fader changes and Reset mixer)
- Violation smell: per-stem gain, or a gain above 1.0.

### D4 — browser generation ≤ 2.5 Mb/s average

**Invariant:** A complete browser generation MUST NOT exceed 2,500,000 b/s
average total bitrate.
- Where: `library/src/shizzle_server/publish/delivery_profile.py`, `library/src/shizzle_server/publish/lossless_intake.py`
- Guarded by: `library/tests/test_delivery_profile.py::test_existing_low_bitrate_is_warning_but_new_encode_is_error`
- Violation smell: raising the cap or exempting an artifact class from the
  average.

### D5 — new encodes AAC-LC 256k@44.1k, existing preserved

**Invariant:** New encodes MUST be AAC-LC 256 kbps at 44.1 kHz; existing
passing material is preserved, never lossily up-transcoded (warning, not
error).
- Where: `library/src/shizzle_server/publish/delivery_profile.py`
- Guarded by: `library/tests/test_delivery_profile.py::test_existing_48khz_is_preserved_but_new_derivation_uses_44k1`, `library/tests/test_delivery_profile.py::test_compatible_source_frame_rates_and_high_profile_are_preserved`
- Violation smell: an error (instead of warning) on legacy-compatible
  material, or a new encode at 48 kHz.

### D6 — delivery video audio-less, bounded keyframes/start

**Invariant:** Delivery video MUST be audio-less, with
`VIDEO_MAX_KEYFRAME_INTERVAL_SEC` 2.05 and `START_TOLERANCE_SEC` 0.020.
- Where: `library/src/shizzle_server/publish/delivery_profile.py`
- Guarded by: `library/tests/test_delivery_profile.py::test_passing_video_probe_matches_repaired_pot`, `library/tests/test_delivery_profile.py::test_broken_legacy_video_shape_is_release_blocking`
- Violation smell: an audio track in the delivery video, or a keyframe
  interval above 2.05 s.

### D7 — delivery_profile.py is pure policy

**Invariant:** `delivery_profile.py` MUST stay a PURE policy module — no
boto3/ffmpeg/db imports — and all consumers use the one profile.
- Where: `library/src/shizzle_server/publish/delivery_profile.py`
- Guarded by: `library/tests/test_delivery_profile.py::test_profile_manifest_block_is_versioned_and_unit_bearing`
- Violation smell: any new import of boto3, ffmpeg, or a database module in
  this file, or a consumer redefining profile constants locally.

## E. Credentials never persisted

### E1 — no credentials in telemetry

**Invariant:** Query credentials MUST NEVER appear in telemetry or durable
browser evidence — the validator rejects credential-shaped keys recursively
(authorization/cookie/password/passcode/token/url) and caps sizes.
- Where: `library/src/shizzle_server/api/models.py`, `library/src/shizzle_server/api/routes.py`
- Guarded by: `library/tests/test_playback_telemetry.py::test_telemetry_payload_rejects_credentials_and_unbounded_detail`
- Violation smell: widening the forbidden-key set's complement, raising the
  size caps, or logging raw query strings.

### E2 — source_ref never exposed in API responses

**Invariant:** `source_ref` (the raw submitted URL) is stored on the job row
but MUST NEVER be exposed in API responses (`JobResponse` omits it). Public
job responses and event details MUST also pass their free-text fields through
the shared recursive redaction policy, so error text or nested diagnostics
cannot echo credential-bearing URLs, access keys or API keys (E1/G6).
- Where: `library/src/shizzle_server/api/models.py`, `library/src/shizzle_server/api/routes.py`, `library/src/shizzle_server/api/redaction.py`, `library/src/shizzle_server/db/models.py`
- Guarded by: `library/tests/test_api.py::test_public_job_free_text_uses_the_shared_redaction_policy`

### E3 — secrets only in env

**Invariant:** Secrets MUST live only in gitignored `.env` / the production
environment — never printed or committed — and worker images are published only
through the Actions workflow.
- Where: `docs/HANDOFF.md`, `deploy/vps/compose.prod.yml` (CloudFront key mounted read-only)
- Violation smell: a secret literal in any tracked file, log line, or
  hand-pushed image tag.

### E4 — passcode bound into every token signature

**Invariant:** The passcode MUST be bound into every token signature, so
rotating it revokes all tokens without a token store.
- Where: `library/src/shizzle_server/api/auth.py`, `library/src/shizzle_server/settings.py`
- Guarded by: `library/tests/test_auth_media.py`
- Violation smell: signing tokens over expiry alone.

### E5 — CloudFront URLs file-scoped under tracks/

**Invariant:** CloudFront signed URLs MUST be file-scoped and the signed key
MUST be under `tracks/`.
- Where: `library/src/shizzle_server/api/cloudfront.py`
- Guarded by: `library/tests/test_auth_media.py`
- Violation smell: a wildcard `tracks/*` cookie where a file-scoped URL
  suffices, or signing a key outside `tracks/`.

### E6 — node tokens are node-scoped

A node authenticates every `/api/nodes/{id}/...` call with its own bearer
token from `SHIZZLE_NODE_TOKENS`; the token must be the one configured for
the `{id}` in the path (another node's valid token is a 401), it is compared
in constant time, an unknown node, missing token and wrong token all answer
401, an assignment accepts reports only from the node it names (409 for any
other), and a node token opens no passcode-gated route. Tokens live only in the environment;
the `nodes` row never stores one. The assignment payload is the only place
a job's `source_ref` URL is delivered (E2 still holds for the public job API).

Guard: `library/tests/test_nodes_api.py`
(`test_heartbeat_requires_the_nodes_own_token`,
`test_node_token_does_not_open_passcode_routes`).

## F. Migration / DB conventions

### F1 — single linear migration chain

**Invariant:** Migrations MUST form a single linear chain with numeric prefix ==
revision id, explicit `down_revision`, and a paired real downgrade.
- Where: `library/alembic/versions/` — revisions 0001 through 0008
- Violation smell: a branch, a filename/revision mismatch, or a no-op
  downgrade.

### F2 — alembic DSN and metadata

**Invariant:** Alembic MUST take its DSN from `DATABASE_URL` and use
`target_metadata = Base.metadata`.
- Where: `library/alembic/env.py`
- Violation smell: a hardcoded URL or drift between models and metadata.

### F3 — single schema writer

**Invariant:** ONLY the explicit production deploy transaction migrates the
production database, using the api image after a rollback snapshot and prior
revision have been recorded; the orchestrator and long-running api service
never migrate. An unclosed rollback transaction blocks the next deployment
rather than being overwritten. Isolated contract databases may run
`alembic upgrade head`.
- Where: `deploy/vps/deploy-release.sh`, `deploy/vps/restore-release.sh`
- Guarded by: `deploy/vps/tests/test_release_transaction.sh`
- Violation smell: a migration command in a long-running service entrypoint,
  or rollback that restores an old image without first downgrading the schema.

### F4 — the migration itself is under test

**Invariant:** The contract suite MUST apply the schema via a real
`alembic upgrade head` subprocess, never `create_all`.
- Where: `library/tests/contract/conftest.py`
- Guarded by: `library/tests/contract/test_orchestrator_postgres.py::test_migration_produced_expected_tables_and_constraints`
- Violation smell: `create_all` anywhere in test fixtures.

### F5 — job events append-only and ordered

**Invariant:** Job events MUST be append-only and ordered.
- Where: `library/src/shizzle_server/db/repository.py`
- Guarded by: `library/tests/test_repository.py::test_events_append_only_ordering`
- Violation smell: an UPDATE or DELETE on the events table.

### F6 — idempotency key unique per job

**Invariant:** The idempotency key MUST be unique per job.
- Guarded by: `library/tests/test_repository.py::test_idempotency_key_unique`
- Violation smell: relaxing the unique constraint or reusing a key across
  dispatches.

## G. Administrator surface (/api/admin, /admin)

The admin API exists to trace jobs end to end and to steer routing at runtime.
Every `/api/admin/*` route is reachable only through the owner's Tailscale-only
reverse proxy, which adds the shared `X-Shizzle-Admin` header; the public proxy
strips it. The public SPA fallback may still serve the `/admin` page shell, but
it cannot fetch admin data off the tailnet. Runtime overrides live in the
`runtime_settings` table (migration 0007)
and are read by the orchestrator at each routing decision, so a change takes
effect on the next pass without a restart; a missing key falls back to the
environment `Settings` value.

### G1 — admin routes fail closed without the proxy secret

**Invariant:** Every `/api/admin` route MUST require the `X-Shizzle-Admin`
header to equal `SHIZZLE_ADMIN_PROXY_SECRET`, compared in constant time. When
the setting is empty every admin route returns 404 — fail closed. The check
exists as a dependency (`require_admin`) applied to every route in
`library/src/shizzle_server/api/admin.py`; `SHIZZLE_ADMIN_OPEN=1` skips it for
local development and tests only (documented in `docs/SETUP.md`).
- Where: `library/src/shizzle_server/api/admin.py`
- Guarded by: `library/tests/test_admin_api.py::test_admin_routes_404_without_the_secret_header`, `library/tests/test_admin_api.py::test_empty_secret_means_every_admin_route_404s`
- Violation smell: an admin route without the `Admin` dependency, a non-constant-time comparison, or a non-empty-secret default that opens the surface.

### G2 — admin responses never carry source_ref

**Invariant:** No admin response MUST ever expose `source_ref` (the raw
submitted URL), node assignment payloads (which carry it, E6), node tokens,
S3 credentials, signed URLs or the admin secret itself. The job-detail
response includes every other job column; assignments are returned without
their `payload`. Because real history can echo credential-bearing values in
unexpected places — the URL-download completion event stores
`detail.source.source_ref`, node failure text quotes URLs, integrity blobs
may embed signed URLs — every nested detail and diagnostic string an admin
route returns is recursively redacted at the response boundary (G6):
credential-shaped keys (including access-key, API-key and source_ref fields)
are omitted entirely and URL-shaped strings scrubbed (defense in depth on top
of E2/E3).
- Where: `library/src/shizzle_server/api/admin.py`, `library/src/shizzle_server/api/redaction.py`
- Guarded by: `library/tests/test_admin_api.py::test_no_admin_response_ever_carries_source_ref`, `library/tests/test_admin_api.py::test_job_detail_excludes_assignment_payloads`, `library/tests/test_admin_api.py::test_populated_history_and_reports_are_redacted`, `library/tests/test_admin_api.py::test_track_integrity_is_redacted`
- Violation smell: adding `source_ref` or the assignment `payload` to an admin
  schema, or echoing request URLs into evidence text.

### G3 — the RunPod limit parks without spending an attempt and never disturbs dispatched work

**Invariant:** When the count of jobs holding a RunPod reservation or
confirmed RunPod job in `dispatched` is at or above `runpod_max_concurrent`,
a FRESH dispatch MUST park instead of submitting: no attempt is consumed and exactly
one deduplicated `runpod_wait` event is appended per wait outage (the B6/B9
pattern). Work already dispatched is never cancelled, expired or otherwise
disturbed to make room; the count only gates fresh dispatches. The count
counts LIVE work only — a worker the orchestrator marked failed is a closed
execution whose retry dispatches fresh (B12) and must not count itself, and a
retained `executor = node:<id>` from an earlier URL download is not proof
that a separation reservation is node-bound (only a separation assignment
carrying the reservation's idempotency key is). The check is ATOMIC with the
reservation: on Postgres every capacity-gated `reserve_dispatch` takes the
capacity advisory xact lock before counting, so two orchestrator instances
racing for the last slot serialize and exactly one reserves. The capacity
count reads jobs, events and separation assignments in one SQL statement, so
a concurrent confirmation cannot split them across snapshots or hide live
work; it does not use per-job queries.
- Where: `library/src/shizzle_server/orchestrator/stages.py`, `library/src/shizzle_server/db/repository.py` (`reserve_dispatch`, `_count_runpod_work`)
- Guarded by: `library/tests/test_runtime_routing.py::test_runpod_limit_parks_without_attempt_and_never_disturbs_dispatched_work`, `library/tests/test_runtime_routing.py::test_runpod_limit_zero_pauses_dispatch`, `library/tests/test_runtime_routing.py::test_count_excludes_failed_worker_executions`, `library/tests/test_runtime_routing.py::test_count_includes_unconfirmed_reservations_ignoring_download_executor`, `library/tests/test_capacity_retry.py::test_retry_reservation_counts_despite_closed_execution`, `library/tests/test_capacity_retry.py::test_submit_timeout_reservation_counts_and_predecessor_does_not`, `library/tests/contract/test_admin_postgres.py::test_concurrent_reservations_one_instance_takes_the_final_slot`, `library/tests/contract/test_admin_postgres.py::test_concurrent_reservations_see_a_retry_reservation_slot`, `library/tests/contract/test_admin_postgres.py::test_capacity_count_cannot_miss_a_concurrent_confirmation`, `library/tests/test_runtime_routing.py::test_capacity_count_uses_one_consistent_snapshot`, `library/tests/test_runtime_routing.py::test_reserve_dispatch_rechecks_lease_after_capacity_wait`
- Violation smell: counting node-held work or closed executions, spending an
  attempt or appending a `runpod_wait` per poll, cancelling/polling-failing a
dispatched job when the limit is reached, or checking capacity outside the
reservation's lock.

### G4 — download_only never assigns separation to a node

**Invariant:** In `download_only` routing, URL downloads are assigned to
nodes exactly as in `prefer`, but separation MUST NEVER be assigned to a node:
a fresh separation dispatch goes to RunPod at once, with no node wait and no
`node_wait`/`fallback_runpod` events. Routing overrides apply only to fresh
choices: a same-attempt node assignment left unconfirmed by a crash is adopted
first (B16), never duplicated on RunPod.
- Where: `library/src/shizzle_server/orchestrator/stages.py`, `library/src/shizzle_server/orchestrator/runtime.py`
- Guarded by: `library/tests/test_runtime_routing.py::test_download_only_url_job_downloads_via_node_then_separates_on_runpod`, `library/tests/test_runtime_routing.py::test_download_only_dispatches_runpod_with_no_node_wait`, `library/tests/test_runtime_routing.py::test_routing_override_adopts_existing_separation_before_runpod`
- Violation smell: a `separate` assignment created while the effective routing
  is `download_only`, or a wait window inserted before the RunPod dispatch.

### G5 — separation-unchecked nodes still download

**Invariant:** A node with `separation_disabled_at` set MUST NOT be offered or
assigned new separation work, but its eligibility for downloads MUST be
unchanged (that is G11's separate switch); work it already holds is left alone. The admin separation
enable/disable endpoints flip only this new field, never the legacy
`disabled_at` kill switch. In `prefer`, having no separation-eligible node
triggers immediate RunPod fallback; `only` waits, while `download_only` and
`off` are unaffected.
- Where: `library/src/shizzle_server/db/repository.py` (`NodeRepository.available`, `create_assignment`, `set_separation_disabled`), `library/src/shizzle_server/api/admin.py`, `library/src/shizzle_server/orchestrator/nodes.py`
- Guarded by: `library/tests/test_runtime_routing.py::test_separation_disabled_node_still_receives_downloads`, `library/tests/test_runtime_routing.py::test_prefer_separation_disabled_falls_back_to_runpod_at_once`, `library/tests/test_runtime_routing.py::test_only_separation_disabled_waits_for_an_eligible_node`, `library/tests/test_runtime_routing.py::test_runpod_modes_ignore_separation_disabled`
- Violation smell: an unchecked node losing a download assignment, a fresh
  separation assignment racing the locked write, or `prefer` waiting for a
  node whose separation is unchecked.

### G11 — the download switch is separate and locked

**Invariant:** A node with `download_disabled_at` set MUST NOT be offered or
assigned new downloads, but its eligibility for separation MUST be unchanged;
work it already holds is left alone. Assignment re-checks the switch under the
node's row lock, so a switch-off that commits first wins. The admin download
endpoints flip only this field.
- Where: `library/src/shizzle_server/db/repository.py` (`NodeRepository.available`, `create_assignment`, `set_download_disabled`), `library/src/shizzle_server/api/admin.py`
- Guarded by: `library/tests/test_admin_api.py::test_node_download_switch_leaves_separation_alone`, `library/tests/test_admin_api.py::test_download_switch_wins_the_race_with_an_assignment`
- Violation smell: one switch changing the other kind of work, or a download
  assigned after its switch-off committed.

### G12 — the page changes only RunPod's worker count

**Invariant:** The administrator page MUST change only `workersMax` on the
configured RunPod endpoint: every other field is read and written back, then
re-read, and any difference is reported as an error. RunPod errors never carry
the API key or the provider's response body. With `RUNPOD_MANAGE_WORKERS=false`
(staging, which shares production's endpoint) the page shows the workers and
MUST refuse to change them.
- Where: `library/src/shizzle_server/orchestrator/runpod_workers.py`, `library/src/shizzle_server/api/admin.py`, `deploy/vps/compose.staging.yml`
- Guarded by: `library/tests/test_runpod_workers.py`
- Violation smell: a save that omits or alters another endpoint field, or
  staging able to turn production's RunPod workers on or off.

### G7 — admin retry is source-safe, fenced and fresh

**Invariant:** Only a non-dismissed failed job can be retried. Upload restart
uses the explicit admin-only failed-to-pending transition, an obtainable source,
a monotonically fresh dispatch attempt, and one locked transaction that expires
open assignments, clears old execution state and appends `admin_retry_started`.
Ordinary `advance()` remains unable to reopen failed jobs. An unresolved accepted
reservation refuses reopening even when no provider id was recorded, but it is
resolved by durable evidence in a fixed order: a structured terminal dispatch
rejection (`provider_accepted: false`, with only the client's exact legacy
rejection shapes as fallback); otherwise exact-attempt `dispatch.json` and
`handoff.json` inspection; otherwise an empty prefix older than B10's shared
reconciliation deadline. Receipt presence, handoff presence and every storage
error fail closed. A valid handoff can instead enter publication recovery for
the same reservation and immutable package. Inside the deadline, refusal reports
when retry becomes eligible; all such operator refusals name Dismiss. The locked
transaction revalidates the exact reservation event id, and resolution/cancel
outcome is recorded as `reservation_resolution` on the retry event. The pending
restart event is an append-only authority boundary so old reservations/receipts
cannot satisfy the new attempt, including through the repository's filtered SQL
queries; publication recovery does not open a fresh authority window. Resolved
RunPod work is cancelled best-effort and the outcome recorded; node identities
instead expire their assignments and never call RunPod cancellation. Failure to
confirm other uncertain executors stopped refuses the retry. A
verifying/publishing failure with a selected package first uses
completion, package-byte and source-identity-checked publication recovery
without another separation, and records why if it falls back to the ordinary
source-checked restart, whose preflight fallback reason is appended even when
source checking or executor cancellation later refuses the retry. S3-only
uploads are restored and validated at the expected local path before
downloading. A failed URL job that cannot use publication recovery is instead
RESUBMITTED AS A NEW JOB: new id, track id and storage keys, with
`admin_resubmitted` on the old job, `admin_resubmitted_from` on the new job,
and dismissal of the old job in the same transaction. A12's canonical
`sources/<track>/source.mp4` and `source.json` interface is unchanged; no
per-attempt source/receipt naming or cross-attempt adoption is introduced.
Dismissed jobs require restore first, except that `retry?restore=true` may
atomically restore and retry under the final locked retry transaction. Its
normal preflight/refusal rules are unchanged, and a refusal leaves the job
dismissed without an `admin_restored` or `admin_retry_started` event. A
concurrent standalone restore converges to one restore and one retry. Retry
preflight reads the job and event authority under one short row lock; the final
transition refuses any newer dismissal event, so intervening cleanup cannot
validate stale source/package evidence. Concurrent URL restore-retries have one
resubmission winner even though the predecessor remains dismissed; durable
`admin_resubmitted` evidence permanently bars another successor for that old
job. Concurrent retries or an orchestrator lease produce one winner.
- Where: `library/src/shizzle_server/api/admin.py`, `library/src/shizzle_server/db/repository.py`, `library/src/shizzle_server/orchestrator/recover_publication.py`
- Guarded by: `library/tests/test_admin_actions.py` (including `test_restore_and_retry_is_one_successful_action`, `test_restore_and_retry_refusal_leaves_job_dismissed`, `test_restore_and_retry_fences_new_dismissal_after_source_preflight`, `test_dismissed_url_restore_retry_cannot_resubmit_twice`, `test_retry_uses_durable_closed_executor_evidence_after_phase_clear`, `test_terminal_dispatch_rejection_retries_with_real_fresh_key_fence`, `test_empty_attempt_after_deadline_retries_and_cancel_is_best_effort`, `test_unconfirmed_valid_handoff_recovers_and_selects_exact_prefix`), `library/tests/contract/test_admin_postgres.py::test_restore_and_retry_racing_restore_converges_on_postgres`, `library/tests/contract/test_admin_postgres.py::test_dismissed_url_restore_retries_have_one_postgres_winner`, `library/tests/contract/test_admin_postgres.py::test_simultaneous_admin_retries_have_exactly_one_winner`, `library/tests/contract/test_admin_postgres.py::test_retry_racing_an_orchestrator_pass_is_refused`, `library/tests/contract/test_admin_postgres.py::test_retry_with_resolved_reservation_racing_orchestrator_is_refused`

### G8 — dismissal hides history without deleting evidence

**Invariant:** Only failed jobs can be dismissed/restored. Dismissal appends an
event, expires open assignments, and removes only the exact
`DATA_DIR/<job hex>` working directory (never a symlink or outside path). A
exclusive job row lock is acquired/revalidated before cleanup and retained
through cleanup and dismissal commit, so a losing dismissal cannot remove a
successfully retried or leased job's files. Every request cancellation, including
repeated cancellation, remains shielded while waiting for the locked
operation's durable outcome; deletion and dismissal resolve before retry can
reopen, and only then is the cancellation re-raised.
A filesystem failure is an
actionable per-item refusal before the dismissal marker commits, and bulk/group
processing continues with later items. It
deletes no database rows or S3 objects. Dismissed jobs disappear from public
and default admin history/counts, are visible through explicit filters, and
cannot be retried until restored (or atomically restored and retried through
G7's explicit `restore=true` action).
- Where: `library/src/shizzle_server/api/admin.py`, `library/src/shizzle_server/db/models.py`, `library/src/shizzle_server/db/repository.py`, `library/alembic/versions/0008_job_dismissal.py`
- Guarded by: `library/tests/test_admin_actions.py::test_dismiss_restore_visibility_workdir_and_retry_guard`, `library/tests/test_alembic_chain.py::test_0008_adds_job_dismissal_and_rolls_back`

### G9 — admin library removal is soft and ledgered

**Invariant:** Admin remove/restore changes only `tracks.deleted_at` and commits
an `admin_removed`/`admin_restored` generation-ledger event in the same
transaction. It never deletes S3 objects. Deleted-track filters and originating
job ids are explicit in the admin API.
- Where: `library/src/shizzle_server/api/admin.py`, `library/src/shizzle_server/db/repository.py`
- Guarded by: `library/tests/test_admin_actions.py::test_track_remove_restore_and_deleted_filters`

### G10 — duplicate cleanup keeps a live ready track and stays reversible

**Invariant:** Duplicate groups use input checksum, YouTube video id, then
case/whitespace/punctuation-folded title+artist, never expose source URLs, and
select only the newest ready non-deleted track as keeper (none when no such
track exists). A ready job and the track it produced are ONE item: the job
retains grouping evidence internally while only its track is displayed, and a
group requires at least two distinct items. Before any cleanup, the action
revalidates keeper existence,
readiness, deletion state and exact group membership, then locks keeper and
alternative rows so a stale/unavailable keeper cannot cause the last live
alternative to be removed. Group actions dismiss failed jobs and soft-remove
non-keeper tracks through the same reversible single-item rules; no-keeper
groups only dismiss failed jobs. No action hard-deletes rows or media.
- Where: `library/src/shizzle_server/api/admin.py`
- Guarded by: `library/tests/test_admin_actions.py::test_duplicate_grouping_rules_and_url_redaction`, `library/tests/test_admin_actions.py::test_single_ready_job_and_its_track_are_not_a_duplicate_group`, `library/tests/test_admin_actions.py::test_two_ready_jobs_same_file_form_one_two_item_group`, `library/tests/test_admin_actions.py::test_failed_job_plus_different_ready_item_is_a_duplicate_group`, `library/tests/test_admin_actions.py::test_duplicate_keeper_choice_and_group_actions`, `player/e2e/admin-dashboard.spec.ts`

### G6 — every admin response string crosses one redaction boundary

**Invariant:** Every string in every `/api/admin/*` response MUST pass through
`AdminResponseRedactionMiddleware` and the single recursive `_redact_value`
policy, including nested values, dictionary keys, newly added fields and
framework-generated error responses. Credential/source-reference keys are
omitted rather than returned with placeholders. URL matching is
case-insensitive, and noncredential keys that sanitize to the same placeholder
are disambiguated without leaking or dropping entries. Serializers may redact
earlier for defense in depth, but
no admin response may depend on per-field redaction for safety.
- Where: `library/src/shizzle_server/api/admin.py`, `library/src/shizzle_server/api/redaction.py`, `library/src/shizzle_server/main.py`
- Guarded by: `library/tests/test_admin_api.py::test_every_admin_response_string_uses_the_redaction_choke_point`, `library/tests/test_admin_api.py::test_redaction_covers_url_keys_mixed_case_schemes_and_collisions`, `library/tests/test_admin_api.py::test_track_integrity_is_redacted`
- Violation smell: returning a new admin field without response-boundary
  coverage, bypassing the middleware, or maintaining a second divergent
  redaction policy.
