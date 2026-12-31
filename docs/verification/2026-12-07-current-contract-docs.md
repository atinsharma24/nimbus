# Current contract documentation — 2026-12-07

Decision reference: **ARCH-20261207-123643**. Base: `d2a6e58`.
Documentation-only local patch; no commit. Read `../DECISIONS.md`,
`../USER-DECISIONS.md` and the prior contract-gate evidence before edits.
Policy, decision history and original worktrees are unchanged.

## Consultation and decision

Fresh Claude advice was supplied by the launcher/owner and recorded under the
above decision ID: “Update only those current-state docs to match the code:
201 or 200 with indexed after indexing finishes, a 4 MiB limit, and the
STREAM_INTERRUPTED terminal event.” It also required retaining the interrupted
request/processing/409 limitation and deferring the queue ADR. This cycle did not
launch another Claude or Codex process or make external MCP calls.

Implement that documentation scope because the existing frontend gate is already
wired and the current deployment/architecture descriptions contradict the routes.
Alternatives considered in consultation: queue ADR (separate major decision),
mounted component tests (dependency/scope expansion), runtime/CI changes (no new
execution evidence), and a docs drift checker (unnecessary churn).

The consultation says “eight” files but names only six; only those six were
changed, plus this note. Source inspection also contradicted its assertion that
chat persistence/evaluation is still detached: `chat/route.ts:141–171` awaits
those operations in `flush()`. Corrected descriptions and illustrative snippets
inside the same named docs to match that source; no runtime/architecture decision
was made. Independent review should specifically inspect this discrepancy.

## Files and source evidence

- `README.md`: ingestion diagram and request-interruption limitation.
- `apps/web/README.md`: route-tree description and contract source links.
- `docs/deployment-guide.md`: request-bound indexing, storage limit, terminal SSE.
- `docs/architecture.md`: ingestion trigger, route table, pattern and stream lifetime.
- `docs/pipeline-walkthrough.md`: client validation, awaited upload, stream completion.
- `docs/design-patterns.md`: explain awaited ingestion, mark old 202 design as
  superseded, retain polling explanation, correct illustrative flush callback.

Each changed contract description links source lines. Authoritative evidence:

- [Upload:23,28,60,74–79,100–122](../../apps/web/app/api/documents/route.ts#L23):
  60-second declaration, 4 MiB file bound, stored bytes, awaited 201 indexed.
- [Reindex:33,57–62,79–97](../../apps/web/app/api/documents/[id]/reindex/route.ts#L33):
  processing/pending claim guards, awaited 200 indexed and failure paths.
- [Chat:141–183](../../apps/web/app/api/chat/route.ts#L141-L183):
  awaited flush side effects and redacted terminal error on failed stream piping.
- [Upload helper:72–78](../../apps/web/app/components/chat-stream.ts#L72-L78),
  [upload UI:28–45,69](../../apps/web/app/components/upload-zone.tsx#L28-L45),
  [list:84–89,109–118](../../apps/web/app/components/document-list.tsx#L84-L89),
  [chat client:379–410](../../apps/web/app/components/chat-window.tsx#L379-L410).

## Checks and review

- `NEXT_TELEMETRY_DISABLED=1 pnpm check`: exit 0 on Node 26.13.0; recursive
  typecheck, 22 backend/RAG test files / 132 tests, 12 frontend tests, and Next.js
  production build passed. Log: `/tmp/nimbus-docs-123643-check.log`. Existing
  document-list React hook warning, Vite CJS deprecation and invalid-PDF fixture
  warning remain; no gate failures.
- `git diff --check`: passed after documentation edits.
- Local Python check: balanced code fences and all 35 source-line links in the
  six docs resolve to existing files and valid line ranges.
- Search `202|fire-and-forget|10 ?MB` in the six docs: only the explicitly
  superseded ingestion design and unrelated dates/synthetic year examples remain.
- Tracked diff contains only the six named Markdown files; this note is the only
  added file. No source, tests, dependencies, CI, policy or ledger edits.

Self-review only. **Independent read-only Codex review is pending launcher/user
coordination; hold checkpoint acceptance until it passes.** No new agents are
permitted in this cycle. This patch does not establish release readiness.

## Blockers and remaining risks

Node 20 execution and hosted CI remain unverified (current runtime: Node 26.13.0).
The prior HTTP-boundary test failed before assertions with sandbox
`listen 127.0.0.1:3107` EPERM; it was not retried or escalated here. No actual DB,
provider, browser, auth/ownership or secret-exposure audit was performed. Existing
unrelated stale documentation remains outside this bounded contract pass; this
note does not certify every statement in these docs. Request-bound ingestion
still has no durable recovery guarantee. A queue/lease/fencing/idempotency ADR
requires a fresh major-decision consultation in a later cycle.

## Rollback

Restore only the six named tracked Markdown files from `d2a6e58` and remove this
new note, preserving any subsequent launcher/user edits. No code, schema,
dependency, settings, credentials or external side effects need reversal.
