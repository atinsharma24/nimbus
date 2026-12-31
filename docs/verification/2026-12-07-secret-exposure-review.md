# Offline secret-exposure review — 2026-12-07

Decision: **ARCH-20261207-130629**. Base: `15778a6c`.
Scope: tracked source review, one static regression guard and this note.

## Consultation and rationale

Read `../DECISIONS.md`, `../USER-DECISIONS.md` and the latest verification note
before edits. The fresh Claude recommendation supplied by the launcher and
recorded under this decision says to review configuration diagnostics, HTTP
errors, server logging and the client boundary; add one offline static test;
change the three named log sites only if they can run outside development.
Those sites are development guarded, so no production source was changed.

This closes a bounded offline review gap before future queue/API work. Alternatives:
queue implementation remains held on ADR owner decisions; Node/CI changes cannot
supply missing Node 20 execution evidence here; new scanners/dependencies/tools
are outside the authorized scope. No new agent, external MCP or process for a
consultation/reviewer was launched by this writer. Launcher owns independent review.

## Source findings

| Surface | Finding and assessed risk |
| --- | --- |
| Configuration | **Low in reviewed paths.** [`configurationIssues`](../../packages/config/src/env.ts#L20-L32) returns unique field names, and the lazy `env` proxy's validation error contains those names only. Successful proxy reads do return configuration values and must remain server-side. Tracked TypeScript caller search found diagnostics in [middleware](../../apps/web/middleware.ts#L17-L18), [readiness](../../apps/web/app/api/health/readiness/route.ts#L8-L16), and the proxy itself; no application consumer of the exported `env` proxy was found. The [barrel](../../packages/config/src/index.ts#L12) reexports it. |
| Access/configuration responses | **Low for secret values.** [Middleware](../../apps/web/middleware.ts#L5-L18) returns fixed access messages, names and codes; [access verification](../../apps/web/lib/server/access.ts#L6-L28) returns numeric denial statuses or null rather than supplied credentials. Readiness returns a coarse DB status, with [DB exceptions discarded](../../packages/db/src/client.ts#L61-L70). |
| Upload/reindex/list/detail | **Low in reviewed paths.** [Runtime errors](../../apps/web/lib/server/runtime-error.ts#L3-L13) map codes to allowlisted messages. [Upload](../../apps/web/app/api/documents/route.ts#L115-L120) and [reindex](../../apps/web/app/api/documents/[id]/reindex/route.ts#L89-L95) use this boundary. [Pipeline failure storage](../../packages/rag-core/src/pipeline.ts#L94-L96) stores generic guidance; [list](../../apps/web/app/api/documents/route.ts#L43-L50) and [detail](../../apps/web/app/api/documents/[id]/route.ts#L41-L49) also mask legacy stored errors. This supports the [release-note claim](../BACKEND-RELEASE-NOTES.md#L37). |
| Chat and production logs | **Low in reviewed paths.** [Startup catch](../../apps/web/app/api/chat/route.ts#L49-L52), [pipeline error response/log](../../apps/web/app/api/chat/route.ts#L113-L114), [evaluation catch](../../apps/web/app/api/chat/route.ts#L167-L169), and [terminal SSE error](../../apps/web/app/api/chat/route.ts#L176-L184) omit raw provider exceptions. The [delete log](../../apps/web/app/api/documents/[id]/route.ts#L67-L68) includes document ID, not the DB cause. Production also logs [provider selection](../../packages/rag-core/src/pipeline.ts#L48-L53), [model identifier](../../packages/rag-core/src/generator.ts#L207-L210) and [latency](../../packages/rag-core/src/pipeline.ts#L343-L347); these are operational metadata, not designated secret fields. |
| Development logs | **Medium if development logs are shared.** [Evaluator](../../packages/rag-core/src/evaluator.ts#L112-L116) logs a raw provider error; [repository](../../packages/db/src/repository.ts#L305-L310) logs a raw DB cause; [decomposition](../../packages/rag-core/src/pipeline.ts#L392-L394) logs user-derived subqueries. All three require exact `NODE_ENV === 'development'`; no change authorized or needed on that evidence. Their development privacy risk remains. |
| Other HTTP responses | **Low in the inspected example.** [Collection PATCH](../../apps/web/app/api/collections/[id]/route.ts#L72-L77) serializes `result.error.message`, but [its repository producer](../../packages/db/src/repository.ts#L460-L478) returns a fixed DB failure message or a not-found message containing the requested ID, not the driver cause. No blanket assertion that every HTTP response uses `runtimeError` is made. |
| Client source | **No forbidden direct reference found in 14 tracked `use client` sources.** The new [guard](../../packages/rag-core/__tests__/client-secret-boundary.test.ts#L1-L57) scans app source for client directives, server-package literals and non-public/direct computed environment access. It covers package subpaths, dynamic imports/require and dot/bracket env forms; it allows literal `NEXT_PUBLIC_*` names. |
| Tracked env filenames/fixture | **Ignore-rule coverage limitation.** [`.gitignore`](../../.gitignore#L11-L15) ignores `.env`, `.env.local`, `.env.*.local`; it does **not** cover every variant such as `.env.production`. Filename inventory found only `.env.example` tracked; its contents were not opened. The [boundary-check credential](../../scripts/check-release-boundary.mjs#L8-L10) is explicitly synthetic. No ignore rules were changed. |

## Changes and verification

- Added only `packages/rag-core/__tests__/client-secret-boundary.test.ts` and this note.
  The test uses Node filesystem APIs and existing Vitest, without importing app
  modules, provider SDKs or database clients.
- Focused guard: **11/11 passed**. Synthetic cases exercise forbidden package,
  subpath, dynamic import, require, private/computed/destructured environment
  access, and allowed public names.
- Required mutation: appended `import { env } from '@nimbus/config'` to
  `apps/web/app/providers.tsx`; focused command exited **1**, with the source
  guard reporting `server package reference` (10 other cases passed). Restored
  the original bytes in `finally` and verified exact equality. No mutation remains.
- `NEXT_TELEMETRY_DISABLED=1 pnpm check`: **exit 0** on Node **26.13.0**:
  recursive typecheck, **23 backend/RAG files / 143 tests**, **12 frontend tests**,
  and Next.js production build passed. The command ran with only PATH, HOME,
  TMPDIR and telemetry opt-out inherited; build env filenames were checked absent
  without reading contents. Existing document-list hook dependency warning,
  Vite CJS deprecation and invalid-PDF fixture warning remain nonblocking.
- `rg -l 'OPENAI_API_KEY|GROQ_API_KEY|ANTHROPIC_API_KEY|DATABASE_URL|NIMBUS_DEMO_PASSWORD' apps/web/.next/static`:
  **exit 1, no matches** after the completed build. Only names were searched;
  matching asset contents were never printed. This is not a value-based scan.
- Final scope, source-link range and whitespace checks passed: tracked diffs are
  empty; untracked inventory is exactly the two allowed files. `git diff --check`
  passed, with a separate trailing-whitespace check for the new untracked files.
- Independent read-only Codex review: **pending launcher/user coordination**.
  Hold checkpoint acceptance until this cycle has its own passing review. Prior
  REVIEW_PASS results do not cover this change.

## Limits, blockers and rollback

This is a bounded source review, not a credential scanner, Git-history audit,
runtime penetration test or proof that secrets cannot leak. The static guard is
conservative text matching: comments/string examples can trigger it; it does not
resolve transitive imports, relative server-module imports, generated code,
arbitrary JavaScript aliases or all equivalent syntax. No real secret values,
`.env*` contents, supervisor logs or other existing logs were opened or printed.
The build artifact name scan is the explicit consulted exception to tracked-only
source inspection. No dependencies, routes, auth, settings, policy, ledger,
schema, original worktrees or CI were changed; no database/provider/network calls,
Docker, commits, pushes or deployments were used.

Node 20 execution and hosted CI remain unverified; no HTTP listen retry was made.
ADR-0001 owner decisions remain held. Claude's reported Dec 10–13 sign-in expiry
remains an owner follow-up; no credential action was taken. No release-readiness
claim is made.

Rollback: delete only the two new files above. There are no runtime, data,
configuration or external changes to reverse.
