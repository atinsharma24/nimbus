# Upload/SSE contract and frontend quality gate — 2026-12-07

Proposed decision reference: NIM-005 (not added to the supervisor ledger).
Base: `cfba804`; local patch only, no commit. One writer; no delegated agents.
Read `../DECISIONS.md` and `../USER-DECISIONS.md` before changes; corrections
were empty. Policy and ledger files are unchanged.

## Decision and rationale

Complete the existing backend/frontend contract and include the frontend helper
suite in the root gate. The backend already awaits upload/reindex ingestion,
returns 201/200 with indexed status, enforces 4 MiB, and terminates failed chat
streams with a named SSE error. The frontend still advertised 10 MB, reported
reindex as pending after completion, and could append the named error frame to
partial answer text. Frontend tests were outside `pnpm test`, and their direct
TypeScript imports depended on the newer local Node runtime.

Use the installed TypeScript compiler to compile only the two dependency-free
helpers to temporary ESM files, run the existing Node test suites, and remove
temporary output in `finally`. The root typecheck remains responsible for types.
CI and local checks now use the same `pnpm check` command. No lockfile or dependency
changes. Node 20 remains CI's configured runtime; actual execution here was 26.13.0.

Alternatives: raising the Node minimum solely for type stripping would change
runtime support unnecessarily. Adding a loader/dependency or migrating both suites
to Vitest would add dependency/test churn. Leaving tests as a separate manual step
would leave regressions outside the gate. A durable queue is higher scope and
belongs to a later ADR-led cycle.

## Files

- `package.json`, `apps/web/package.json`: include both suites in root test/check.
- `.github/workflows/quality.yml`: invoke the shared root gate on existing Node 20.
- `scripts/test-frontend.mjs`: temporary helper compilation and Node test runner.
- `apps/web/app/components/chat-stream.ts`: 4 MiB limit; terminal named error event,
  local interruption guidance; no rendering arbitrary error payloads or later DONE.
- `apps/web/app/components/chat-window.tsx`: route parsed errors through existing
  partial-answer/retry handling.
- `apps/web/app/components/upload-zone.tsx`: 4 MiB copy and indexed completion.
- `apps/web/app/components/document-list.tsx`: successful reindex means indexed.
- `apps/web/app/components/__tests__/chat-stream.test.mjs`: exact 4 MiB boundary;
  named errors with and without partial text across every byte split, Unicode,
  LF/CRLF, payload suppression and late DONE rejection. Existing EOF and
  citations-after-DONE cases remain.
- `README.md`, `apps/web/README.md`, `docs/offline-quality-gate.md`: current
  contract, commands and measured verification; this file records cycle evidence.

## Actual checks

| Command | Observed result |
| --- | --- |
| `pnpm --filter @nimbus/web test` | Passed, 12 tests, Node 26.13.0 |
| `NEXT_TELEMETRY_DISABLED=1 pnpm check` | Exit 0: recursive typecheck, 22 backend/RAG files / 132 tests, 12 frontend tests, Next production build |
| `git diff --check` | Passed |
| `pnpm install --offline --frozen-lockfile --ignore-scripts` | Exit 1: `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`; no forced purge/retry. Fresh offline installation not reverified in this cycle |
| `node scripts/check-release-boundary.mjs` | Exit 1 before assertions: sandbox denied `listen 127.0.0.1:3107` with EPERM. No escalation or retry |

Raw gate output: `/tmp/nimbus-cycle-quality.log`; boundary output:
`/tmp/nimbus-cycle-boundary.log`. These local temporary logs are not committed.
The build retained the existing document-list React hook dependency warning and
emitted a webpack cache large-string warning. Vitest emitted its existing Vite
CJS API deprecation and the invalid-PDF fixture warning. No checks failed inside
the completed root gate.

## Risks and review status

Self-reviewed source diff; independent read-only review is pending launcher/user
coordination. No new agent processes were started. Hold checkpoint acceptance
until that review; no automatic release. Actual Node 20 execution, hosted CI,
production HTTP boundary, browser rendering and DB/provider integration are
unverified. The frontend suite exercises helpers, not mounted React components.
No release-readiness claim. Existing raw-token SSE framing remains ambiguous if a
model token itself contains protocol-shaped delimiters; typed SSE is future work.

## Rollback

The worktree was clean before this task. Revert only the tracked files listed
above to `cfba804`, and remove the new runner and this evidence file; retain any
later launcher/user edits. There are no migrations, settings changes, dependency
changes or external side effects to undo. Original worktrees, policy and decision
history were not modified. No commits, pushes, deployments, actual databases,
provider calls, credentials or account/model routing changes were used.
