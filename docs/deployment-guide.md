# Project Nimbus — Deployment Notes

**Status for V1: no hosted deployment has been attempted or verified, and this document is not a deployment runbook.** The supported way to run Nimbus is the local setup in [nimbus-setup-guide.md](nimbus-setup-guide.md).

An earlier version of this file gave step-by-step guides for Vercel + Neon, Vercel + Supabase, and Render, with free-tier details and cost estimates. None of those paths were tested against this code, the provider plan details could not be checked, and several statements about the code were wrong. That material has been removed rather than left in as unverified instructions.

---

## Blockers before any internet-reachable deployment

1. **No authentication or authorization.** Every route under `/api/*` is public: document upload, read, delete, and re-index; chat; conversations; collections; and analytics. On a public URL, anyone could read every uploaded document and conversation, delete data, and run up your OpenAI, Groq, and Anthropic bills.
2. **Demo authentication and separate demo credentials are pending implementation.** The code has no login, no access gate, and no way to give a demo its own provider keys or rate limits. No environment variables for these exist. Do not deploy publicly until they are built and tested.
3. **No live integration evidence.** The recorded evidence is the offline mocked suite (106 tests, local). Real PostgreSQL/pgvector queries, real provider calls, and the browser upload-to-answer flow have not been verified. See the [README test evidence](../README.md#test-evidence).

---

## Known technical constraints for a future hosted deployment

These come from reading the source code. None of them has been tested on a host.

- **Background ingestion.** `POST /api/documents` and `POST /api/documents/[id]/reindex` start `ingestDocument()` without awaiting it, then return `202`. A long-running Node server (`next start`) keeps running that work. Serverless platforms may stop it after the response is sent, which would leave documents in `pending` or `processing`. A stuck `processing` document cannot be re-indexed (HTTP 409).
- **Monorepo build.** Workspace packages (`@nimbus/config`, `@nimbus/db`, `@nimbus/rag-core`) resolve only when you install from the repository root. The root scripts are `pnpm install --frozen-lockfile`, `pnpm build` (builds `@nimbus/web`), and `pnpm --filter @nimbus/web start`.
- **Build vs runtime environment.** `next build` skips environment validation (`NEXT_PHASE=phase-production-build`) and needs no secrets. The running server validates `DATABASE_URL`, `OPENAI_API_KEY`, and `GROQ_API_KEY` (plus `ANTHROPIC_API_KEY` when `AI_PROVIDER=anthropic` is used for generation) and fails if they are missing. Never set `SKIP_ENV_VALIDATION=1` outside tests.
- **Database.** You need PostgreSQL with the `vector` extension enabled before `pnpm db:push`. The schema has 8 tables and **no HNSW or GIN indexes**, so searches scan every row. The Drizzle client already uses `prepare: false` and a pool of at most 10 connections (`packages/db/src/client.ts`). Whether a given pooler works with that setup has not been tested.
- **Schema changes.** `db:push` applies `schema.ts` to whatever `DATABASE_URL` points to, and it may ask about changes that lose data. It is not guaranteed to be additive. For a shared database, review SQL produced by `pnpm db:generate` (written to `packages/db/migrations`) before applying it.
- **Upload storage.** Raw file bytes (up to 10 MB each) are stored in Postgres (`documents.raw_content`). Plan database size with that in mind.
- **Provider usage per chat.** Each successful answer makes a query embedding call, a generation call, and a Groq LLM-as-judge evaluation call. HyDE and decomposition add more Groq calls. Groq is required even when Anthropic generates the answers.
- **Build warning.** Next.js 14 reports `serverExternalPackages` in `apps/web/next.config.mjs` as unrecognised. This is tracked and not fixed.

---

## Minimum bar before writing a real deployment runbook

- [ ] Authentication and access control implemented and tested, including a decision on per-demo credentials and rate limits.
- [ ] Manual local demo checklist completed and recorded with a date ([offline-quality-gate.md](offline-quality-gate.md)).
- [ ] At least one recorded run against a real PostgreSQL + pgvector database, covering upload, indexing, retrieval, and chat.
- [ ] A decision on background ingestion (long-running server or a job queue) suited to the chosen host.
- [ ] Index strategy (HNSW and full-text) decided and tested, if the data volume needs it.
- [ ] Then document the exact host, commands, and variables that were actually used, and record the verification date.
