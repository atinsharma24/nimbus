# Durable-ingestion proposal evidence — 2026-12-07

Decision: **ARCH-20261207-125351**. Base: `2d16ca6f`.
Scope: one proposed ADR and this verification note; no implementation or commit.

## Consultation, rationale and alternatives

Read `../DECISIONS.md`, `../USER-DECISIONS.md`, the latest current-contract
verification note and the previous independent review before edits. The supplied
fresh Claude consultation is already recorded in the ledger under this decision
ID. Actual advice: write a Proposed durable-ingestion ADR only; compare request
await + atomic swap/recovery, Postgres SKIP LOCKED + leases/fencing, and an external
queue/outbox; recommend Postgres jobs; hold implementation for owner decisions.
No new Claude/Codex process, external MCP, network tool or agent was launched here.

Selected the consulted ADR scope because delete-before-ingest can remove an
existing usable index, while request death has no durable recovery in this flow.
The proposal compares all three options' guarantees, costs, duration constraints,
failure modes, tests and rollback. It recommends fenced Postgres jobs with atomic
replacement, action-scoped Idempotency-Key, capped retries/budget reservations,
future 202 + polling and generated migrations, all explicitly proposed.
UI tests are useful later work but do not resolve the demonstrated integrity gap.

Source inspection refined the consultation's blanket zero-chunks statement:
failure before chunk insertion can leave zero chunks; a later failure can leave
chunks with failed/processing status. F1 in the ADR distinguishes these outcomes.
This is a source-accuracy clarification within the consulted scope, not a runtime
change. Proposed numeric retry values are reviewable starting points, not tuning
evidence. No option, schema, API or topology is marked accepted.

## Changed files

- `docs/adr/0001-durable-ingestion.md`: source-backed F1–F5, A–C risk comparison,
  recommendation, state machine, fencing/publication invariants, idempotency,
  retry/budget policy, API/UI migration, migration baseline, test mapping,
  phased rollback and owner questions.
- `docs/verification/2026-12-07-durable-ingestion-adr.md`: this evidence note.

## Checks and review

- Local Python link check: all **24** ADR source links point to existing files and
  valid line ranges; Markdown code fences balanced.
- Local Python coverage check: Proposed status, consultation ID, F1–F5, T1–T9,
  options, rollback and owner-question sections present. This is a document check,
  not evidence that proposed database guarantees work.
- `NEXT_TELEMETRY_DISABLED=1 pnpm check`: **exit 0** on Node **26.13.0**;
  recursive typecheck, 22 backend/RAG files / **132 tests**, **12 frontend tests**,
  and Next.js production build passed. Log: `/tmp/nimbus-125351-check.log`.
  Existing document-list hook warning, Vite CJS deprecation and invalid-PDF fixture
  warning remain; no gate failure.
- `git diff --check`: passed. Tracked diff is empty; untracked inventory contains
  exactly the two allowed Markdown files. A separate whitespace check covers the
  new files (which plain git diff does not include).
- Independent read-only Codex review: **pending launcher/user coordination**.
  The prior cycle's REVIEW_PASS does not review these new files. Hold checkpoint
  acceptance until this cycle passes its own independent review. No new reviewer
  agent is launched by this writer.

## Held decisions and limitations

Owner approval is required before implementing the ADR choice, asynchronous API,
worker topology, migration workflow or disposable pgvector tests, as required by
the consultation. Ownership scope, idempotency retention and resource budgets
remain open. No database tests were written or run; all T1–T9 are future specs.
Node 20 and hosted CI remain unverified; the prior sandbox listen EPERM was not
retried. Claude's reported Dec 10–13 sign-in expiry is an owner follow-up, not an
authorized credential change. No secrets audit or release-readiness claim is made.

No source, tests, schema, dependencies, CI, policy, ledger, settings or original
worktrees were edited. No database, Docker, provider, push, deployment or external
communication was used. No Git commit was created; launcher owns checkpoints.

## Rollback

Remove only the two new Markdown files above, preserving subsequent owner/launcher
changes. No data, schema, code or external state needs reversal. Implementation
phase rollback plans in the ADR are specifications requiring later review.
