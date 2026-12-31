# ADR-0001: Durable ingestion with fenced Postgres jobs

**Status:** Proposed — no implementation authorized by this ADR.
**Date:** 2026-12-07
**Decision reference:** ARCH-20261207-125351
**Decider:** Atin (owner); independent Codex review required before acceptance.
**Source baseline:** `2d16ca6f02d9f2b4680a512998147a6a2d9e507a`.

## Context and verified problems

This proposal follows the supplied fresh read-only Claude consultation. Its advice
was to compare request-bound ingestion, a Postgres lease/fencing queue and an
external queue, recommend the Postgres option, and write only this proposed ADR.
No schema, runtime, API, dependency or deployment changes are made here.

| ID | Current behavior and evidence | Consequence |
| --- | --- | --- |
| F1 | Reindex claims the document, deletes its chunks, then ingests ([route:79–97](../../apps/web/app/api/documents/[id]/reindex/route.ts#L79-L97)). Parsing, embedding, insertion and status writes are separate operations ([pipeline:94–146](../../packages/rag-core/src/pipeline.ts#L94-L146), [insert:175–182](../../packages/db/src/repository.ts#L175-L182)). | Failure before insertion can destroy a working index and leave zero chunks. Failure after insertion can leave chunks with a failed or processing status. There is no atomic replacement guarantee. |
| F2 | The reindex claim excludes concurrent indexed/failed claims ([repository:767–774](../../packages/db/src/repository.ts#L767-L774)), but subsequent status updates match only document ID ([repository:130–137](../../packages/db/src/repository.ts#L130-L137)); chunk insertion has no attempt predicate ([repository:175–182](../../packages/db/src/repository.ts#L175-L182)). | The initial claim is useful, but does not fence a stale worker's later writes. |
| F3 | Upload creates pending state then awaits ingestion ([upload:100–122](../../apps/web/app/api/documents/route.ts#L100-L122)); both routes declare 60 seconds ([upload:22–28](../../apps/web/app/api/documents/route.ts#L22-L28), [reindex:32–34](../../apps/web/app/api/documents/[id]/reindex/route.ts#L32-L34)). Document fields have no lease or attempt count ([schema:63–88](../../packages/db/src/schema.ts#L63-L88)); reindex only claims indexed/failed ([claim:767–774](../../packages/db/src/repository.ts#L767-L774)). | Process death can leave pending/processing with no durable recovery path in this flow. The UI disables deletion in those states ([list:208–209](../../apps/web/app/components/document-list.tsx#L208-L209)). A declared duration does not prove a particular host enforces it. |
| F4 | Every valid upload calls createDocument without an idempotency lookup ([upload:100–106](../../apps/web/app/api/documents/route.ts#L100-L106)); that helper inserts a new row ([repository:50–59](../../packages/db/src/repository.ts#L50-L59)). | Retrying a request after an ambiguous response can create another document and repeat embedding work. |
| F5 | DB documentation describes push without migration files ([DB README:144–156](../../packages/db/README.md#L144-L156)); configuration already names a migrations output and explains generate versus push ([config:13–25](../../packages/db/drizzle.config.ts#L13-L25)). `git ls-files packages/db` at the baseline contains no migration history. | Queue rollout needs a reviewed baseline and ordered migrations before modifying a database; configured output is not applied migration evidence. |

The current success contract is upload **201 indexed** and reindex **200 indexed**
after awaited work ([upload:114–122](../../apps/web/app/api/documents/route.ts#L114-L122),
[reindex:90–97](../../apps/web/app/api/documents/[id]/reindex/route.ts#L90-L97)).
The upload limit is 4 MiB ([upload:28](../../apps/web/app/api/documents/route.ts#L28)).
These stay unchanged until a separately approved implementation.

## Options and risk comparison

All guarantees below are design targets requiring tests, not measured behavior.
Assume a single Postgres instance for the proposed first deployment. Worker
availability, durable DB storage and authorized provider capacity are prerequisites.

| Option | Guarantees if implemented correctly | Failure modes and risks | Cost / complexity | 60-second request and single-DB fit |
| --- | --- | --- | --- | --- |
| A: Await in request, atomic chunk swap, fenced stale-processing recovery | Old index survives preparation failure; a transactional swap publishes one complete replacement. A fenced recovery claim rejects old writers. | Host death still interrupts work; a sweeper alone cannot execute retries. Without fencing it races a live request. Requests can repeatedly exceed the host duration. | Lowest additional infrastructure; medium transaction/recovery complexity; repeated embedding still costs provider capacity. | Uses the existing DB and routes, but full ingestion remains inside the request duration. Suitable interim integrity fix, not durable execution. |
| B: Postgres job table, SKIP LOCKED claims, leases and fencing (recommended) | Atomic enqueue with document creation; at most one valid lease per job; recoverable execution attempts; fenced atomic publication; idempotent upload replay. | At-least-once execution can repeat paid embedding after crashes. Worker outage delays all jobs; polling and swaps consume DB capacity. Lease errors or inconsistent lock order can break safety. | Medium implementation/operations complexity; no new queue service, but worker hosting, DB load and provider retries have costs not yet measured. | Enqueue fits a short request. A separate worker can run beyond route duration. A cron route must instead checkpoint bounded work; merely moving the same long function is insufficient. |
| C: External queue plus transactional Postgres outbox | Durable delivery/retry tooling, conditional on the selected service; DB outbox bridges document creation and delivery. DB fencing and atomic publication remain necessary. | Duplicate delivery, outbox relay outage, service outage, retention mismatch and DB/queue disagreement. No cross-service exactly-once guarantee. | Highest operational/dependency burden here; new account/service and possible spend require approval. No price estimate or service trial performed. | Decouples requests, but still needs a runnable consumer outside the same duration constraint. Adds another system to a single-DB design. |

### Tests and rollback by option

- **A:** Inject failure before and inside the swap, race a sweeper with a request,
  and assert old chunks remain searchable and a stale token cannot commit. Test a
  request exceeding its execution window without claiming automatic recovery.
  Rollback: stop new ingestion, drain/invalidate claims, restore compatible route
  code; retain additive fencing metadata and the last committed chunks. Never
  restore delete-before-insert as an automatic rollback.
- **B:** Run the F1–F5 test matrix below, including process termination and two DB
  connections racing claims. Rollback: pause enqueue, stop consumers, expire and
  fence outstanding leases, reconcile jobs and retain committed data; revert API
  only after draining or explicitly resolving queued work. Keep additive tables
  until data retention and downgrade compatibility are reviewed.
- **C:** Add duplicate/redelivery tests, relay crash before/after queue delivery,
  outbox replay, service unavailability and consumer fencing to B's DB integrity
  tests. Rollback: stop publishing, drain or quarantine messages and outbox rows,
  invalidate consumers, then restore the compatible ingress path. Disconnecting
  services or deleting queues requires separate owner approval.

Implementing a queue without an ADR is rejected by the owner gate. UI test gaps
remain useful later work but do not address the demonstrated replacement risk.

## Proposed decision: option B in reviewable phases

Recommend B, with atomic publication as the first integrity phase. Do not implement
A's sweeper as an unfenced shortcut. The following details are proposed acceptance
requirements; exact schema and SQL require the next fresh consultation and review.

### State machine and ownership

Document lifecycle: `pending → queued → processing → indexed | failed`.
Job lifecycle: `queued → leased → succeeded | retry_wait | failed`;
`leased → expired lease → retry_wait | failed` on crash or missed renewal.
Expired lease is a computed condition using the DB clock, not another worker
permission. A due retry returns to queued. Claim increments the attempt count and
issues a new lease token before any embedding call. A reindex follows the same job
lifecycle while retaining its last committed index until replacement succeeds.

Proposed job metadata includes document ID, operation, attempt number/cap,
available-at, lease expiry/token, immutable input/config fingerprint, and redacted
error code. One active ingestion job per document is enforced by a DB constraint;
repeated reindex requests return that operation rather than scheduling overlaps.
The displayed operation state and availability of a prior index are distinct: a
failed refresh must not hide a still-valid previous index.

Claim due jobs in a short transaction using `FOR UPDATE SKIP LOCKED`, then record
the lease. Do not hold a DB transaction across parsing or provider calls. Renew
only with the matching token and unexpired lease, using DB time. Lease duration,
renewal interval, polling frequency and worker concurrency require measurement and
owner topology approval; they are not asserted as tuned values here.

Every worker-originated progress, retry, failure, heartbeat and completion write
must match job ID, attempt token and an unexpired lease. Recovery atomically
invalidates the old token. Document updates and chunk publication must be guarded
by that same authority; checking a token and later writing outside that transaction
is insufficient. Lock job then document consistently in claim/recovery/publication
paths. Invalidation and publication serialize on the job row. A publication already
holding a valid row lock completes or rolls back before takeover; an expired worker
cannot newly acquire publication authority, even before a replacement claims it.

### Atomic index replacement

Prepare parsing/embeddings under an attempt-specific generation marker outside
the searchable chunks table. Prefer bounded in-memory prepared rows initially;
any persistent staging must be invisible to all retrieval paths and cleaned up
only after lease invalidation. Input size alone does not bound expanded chunk
count: require a chunk/token ceiling before embedding or publication.

In one short DB transaction, lock and validate the lease and document, delete old
chunks, insert the complete replacement (including parent/child relationships),
mark document indexed and job succeeded. Any insert/status failure rolls back the
whole swap. No provider calls occur inside it. Search sees the old committed set
until commit and the new set afterward, never a committed empty intermediate set.
Multi-query retrieval must pin a generation or use a consistent snapshot if it
needs cross-query consistency; the swap alone only guarantees per-statement
visibility. Current dense retrieval reads chunks directly
([repository:215–232](../../packages/db/src/repository.ts#L215-L232)); implementation
must preserve visibility across dense, full-text and parent expansion paths.

An attempt that loses its lease discards its prepared result. Failure updates the
operation state with a redacted error while preserving old searchable chunks.
First-ingestion failure has no old index to preserve. This guarantees one valid
publication, not exactly-once provider execution.

### Upload idempotency

Recommend client-generated **Idempotency-Key**, stable across transport retries
of a single user action. Do not use content hash alone: intentionally uploading the
same bytes twice may be valid. Store a server-computed fingerprint of bytes, MIME,
filename and ingestion configuration alongside the key to reject key reuse with
different input (409). Enforce uniqueness within an authenticated owner/workspace
scope; no global key lookup may disclose another owner's document.

Create the idempotency mapping, document/raw bytes and initial job atomically.
Concurrent same-key requests return the same document/operation; rollback leaves
none of those rows. Replays return the existing resource's current state and must
not enqueue or embed again. Key lookup is not authorization. Owner identity and
retention/deletion semantics remain implementation blockers: retain a mapping or
tombstone for the agreed replay window, and do not silently turn a deleted
resource's replay into a fresh charged upload. Bound key length and storage.

### Retries and provider cost ceiling

Propose **three total attempts**, including the initial claim. Retry only transient
timeouts, rate limits and unavailable dependencies; validation, unsupported input,
authorization and exhausted budget are terminal. Suggested retry delays are
30 seconds then 120 seconds, with bounded jitter and a bounded Retry-After.
These are reviewable starting values, not measured tuning. Expired leases consume
an attempt too. At the cap, mark failed with a generic error/code, never provider
payloads, source text or credentials. A late worker cannot overwrite failure.

An attempt cap alone is not a monetary cap. Reserve a configured maximum embedding
token allowance per attempt atomically before calling a provider, enforce per-job
and per-owner totals plus a global concurrency limit, and bound provider SDK retries
inside those limits. Ambiguous provider outcomes retain the reservation, since a
request may have been billed. Missing budget configuration fails closed. Manual
retries must also consume the owner budget and cannot reset it by creating a job.
Budget values, pricing and live behavior need owner approval/evidence later; no
paid calls or budget configuration changes occur in this cycle.

### API and frontend migration

Recommend **202 + polling** for the future asynchronous API: upload/reindex return
document ID, operation ID, queued/current state and a status resource Location.
Acceptance means durable enqueue, never indexed completion. A replay uses the same
resource identifiers and exposes current state; completion is observed via polling.
Existing 201/200 indexed responses remain the current contract until approval.

Coordinate backend and frontend behind an explicit versioned contract or atomic
release boundary; never send 202 to an old client that treats any 2xx as indexed.
Update these known consumers together:

- `apps/web/app/components/upload-zone.tsx`: persist the action's key across retry,
  show queued/processing versus indexed, and poll after accepted upload. It currently
  treats `res.ok` as success ([38–45](../../apps/web/app/components/upload-zone.tsx#L38-L45))
  and says ready for questions ([69](../../apps/web/app/components/upload-zone.tsx#L69)).
- `apps/web/app/components/document-list.tsx`: accept queued/retry states, distinguish
  refresh failure from index availability, and report reindex acceptance separately
  from completion. Its current validation/polling and 2xx completion behavior are
  [76–89](../../apps/web/app/components/document-list.tsx#L76-L89) and
  [109–128](../../apps/web/app/components/document-list.tsx#L109-L128).
- Update shared response/status types, route/frontend tests and current contract
  documentation in the later implementation. Keep the 4 MiB limit unless separately
  consulted. Unknown external consumers must be inventoried before removing the
  synchronous contract; supporting it temporarily still carries the duration risk.

### Migration approach

Propose generated, reviewed Drizzle migrations instead of push for durable queue
changes. First inventory the approved target's actual schema, pgvector extension,
indexes and drift; baseline existing installations without replaying CREATE against
populated tables. Check generated SQL into version control only in an authorized
implementation cycle. Fresh database application and existing-schema upgrade must
both be tested. Do not infer a deployed schema from TypeScript definitions.

Use additive jobs/idempotency metadata first; keep old code compatible while
disabled. Any enum additions, constraints, index build locks and backfills require
explicit review. Migrations run only against an explicitly approved disposable
target initially. Shared/production migration execution remains a separate gate.

## Later implementation acceptance tests

These are specifications only. None of these DB tests is implemented or run by
this ADR. Use public synthetic documents, deterministic fake embeddings and a
disposable local pgvector DB behind an explicit opt-in flag (proposed
`NIMBUS_TEST_PGVECTOR=1`). Refuse an absent/non-disposable target; do not fall back
to DATABASE_URL or provider credentials. Real DB access needs owner approval.

| Finding | Test IDs and required observations |
| --- | --- |
| F1: replacement integrity | T1: fail parsing/embedding, then fail insertion and final status update inside the swap; previous chunk IDs and retrieval results remain. T2: successful commit replaces all chunks, including parent/child results, with no intermediate visible empty set. Test concurrent readers and first ingestion separately. |
| F2: stale-worker authority | T3: race two connections; exactly one holds a valid lease for the same job. T4: after expiry (with and without takeover), stale heartbeat, indexed/failure updates and chunk writes affect zero rows; newer generation remains intact. Race recovery against publication. |
| F3: crash recovery and retry bounds | T5: terminate a worker during processing; after DB-clock lease expiry another attempt claims it and completes. T6: transient failures back off, count expired attempts and stop at three; terminal errors do not retry; failed state contains only a redacted error. T7: budget reservations survive ambiguous outcomes, SDK retries cannot exceed token/attempt ceilings, and outage/restart does not reset them. |
| F4: upload replay | T8: concurrent and sequential same-owner/same-key uploads yield one document/job and one ingestion; mismatched fingerprint returns 409; a lost HTTP response replays safely. Cross-owner lookup, deletion tombstone and key retention tests prevent leakage/recreation. |
| F5: migration history | T9: apply the reviewed migration chain to fresh pgvector and upgrade a synthetic baseline with chunks; assert preserved IDs/search results, constraints, safe old-code compatibility, and a tested pause/downgrade procedure. No push used as test setup substitute. |

This is one finding-to-test-group mapping with multiple assertions per group; F2
and F3 need multiple tests to cover both races and crash boundaries. Add route and
UI contract tests proving 202 is never shown as indexed, polling reaches terminal
state, transport retries reuse keys, and the old/new API compatibility boundary
works. Mocked unit tests alone cannot establish lock or rollback correctness.

## Phases, acceptance and rollback

| Phase (all require later authorization) | Exit evidence | Rollback / hold behavior |
| --- | --- | --- |
| 0: Approve ADR, topology, contract, migration and disposable DB scope | Owner decisions recorded; fresh consultation and independent review | Delete this proposal if rejected; no runtime effects. |
| 1: Migration baseline and additive metadata; atomic replacement with fenced synchronous attempts | T1–T4, T9 and existing offline gate; current API unchanged | Stop ingress, finish or invalidate attempts, revert compatible application code; keep additive schema and committed index. Avoid schema drops and delete-first fallback. |
| 2: Durable jobs, idempotent enqueue, worker, retry/budget controls, initially disabled | T3–T9 including crash and restart; approved topology and bounded resource measurements | Pause enqueue/consumers, invalidate leases, reconcile pending jobs; retain rows and old chunks. Do not silently discard accepted work or re-enable obsolete writer paths. |
| 3: Coordinated 202 API/UI cutover | Route/UI compatibility tests and approved local end-to-end evidence; independent review | Restore compatible API/UI only after draining or explicitly resolving accepted async operations. If safe downgrade is unproven, keep ingress paused rather than revert blindly. |

Disabling an actual account/workflow setting, operating a shared DB, deploying or
publishing remains an explicit owner action; this table authorizes none of them.
Retain additive schema during rollback. Destructive cleanup is a separately
reviewed migration after compatibility and retention obligations end.

## Open owner decisions and evidence gaps

1. Approve/modify option B and whether phase 1 should precede worker work.
2. Approve 202 + polling and its client compatibility/versioning boundary.
3. Select separate Node worker (recommended for unbounded route duration), or a
   bounded cron runner with resumable stages. Hosting/costs remain unverified.
4. Approve generated migrations and the baseline process; authorize disposable
   local pgvector/Docker tests separately. No DB access is authorized here.
5. Agree authenticated ownership scope, idempotency retention/deletion policy,
   input/chunk/token ceilings, concurrency and retry budgets before implementation.
6. Provide supported Node 20 execution or approve hosted CI. The existing evidence
   is on Node 26; this ADR does not close that gap. The prior HTTP check was blocked
   by sandbox listen EPERM, and no network/DB/provider/release evidence is added.

Independent read-only Codex review must confirm scope and source accuracy before
checkpoint acceptance. This cycle launches no agents; the launcher/user coordinates
that review. Consultation reported Claude sign-in expiry between Dec 10 and 13;
renewal is an owner concern, not a credential action authorized by this ADR.
