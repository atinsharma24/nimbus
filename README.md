# Project Nimbus

> A **retrieval-augmented generation (RAG) workspace** portfolio project. You upload documents, Nimbus indexes them in PostgreSQL + pgvector, and you ask questions in a chat UI that streams answers.

**Stack:** Next.js 14 (App Router) · TypeScript · PostgreSQL 16 + pgvector · Drizzle ORM · OpenAI embeddings · Groq LLM (Anthropic optional for answers) · Vitest · pnpm workspaces

**Release status (V1, local demo):** The offline, mocked test suite has passed locally. Nobody has verified live integration with PostgreSQL, OpenAI, Groq, or Anthropic, and no hosted deployment has been tested. The app has **no authentication**, so run it only on your own machine or a private network. See [Test evidence](#test-evidence) and [Limitations](#limitations).

---

## Quick links

| Document | Purpose |
|---|---|
| [Local setup guide](docs/nimbus-setup-guide.md) | Run Nimbus locally against a disposable Docker database |
| [Offline quality gate and demo checklist](docs/offline-quality-gate.md) | Reproducible offline checks plus a manual demo checklist |
| [Deployment notes](docs/deployment-guide.md) | Why hosted deployment is out of scope for V1, and what blocks it |
| [Architecture reference](docs/architecture.md) | Detailed diagrams, API routes, and schema |
| [Pipeline walkthrough](docs/pipeline-walkthrough.md) · [Design patterns](docs/design-patterns.md) · [Concepts](docs/concepts.md) | Background reading (older docs; parts may lag behind the code) |

---

## Features in this snapshot

These are implemented in the source code. They have been exercised only through the mocked tests and have not been verified against live services.

**Documents**
- Upload PDF, Markdown, or plain-text files up to 4 MiB (`POST /api/documents`). The UI normalizes the MIME type from supported file extensions; the server validates the supplied MIME type.
- Upload waits for ingestion and returns `201` with `status: "indexed"` on success: parse → 512-token chunks with 64-token overlap → OpenAI `text-embedding-3-small` (1536-dim) → store in pgvector.
- Status lifecycle `pending → processing → indexed | failed`, with UI polling.
- Raw file bytes are stored in Postgres so you can re-index a document (`POST /api/documents/[id]/reindex`). You can also delete documents.

**Chat**
- Answers stream as server-sent events (SSE). Each response ends with a citations event listing the chunks that were sent to the LLM.
- Retrieval is hybrid: pgvector cosine search plus Postgres full-text `ts_rank`, merged with Reciprocal Rank Fusion (k=60). The top 5 of up to 10 candidates go to the LLM.
- Conversations and their message history are saved to the database and reloaded as chat history.
- Optional per-message modes:
  - **HyDE:** Groq writes a hypothetical answer, and that answer is embedded for retrieval.
  - **Query decomposition:** Groq splits the question into sub-queries.
  - **Parent-chunk expansion:** has no effect on documents uploaded through the app; see [Limitations](#limitations).
- Answer generation uses Groq `llama-3.3-70b-versatile` by default, or Anthropic when `AI_PROVIDER=anthropic`.

**Organisation and analytics**
- Collections group documents and can scope retrieval to one collection.
- `query_logs` records latency, chunk and citation counts, and LLM-as-judge faithfulness and relevance scores from Groq. The scoring runs after each answer finishes streaming and does not affect the answer. The scores appear on the Analytics tab.
- UI extras: dark/light theme and a ⌘K command palette.

---

## Architecture

Upload awaits ingestion before returning 201 with `status: "indexed"`; reindex returns 200 after completion. See [`documents/route.ts:114–122`](apps/web/app/api/documents/route.ts#L114-L122) and [`reindex/route.ts:90–97`](apps/web/app/api/documents/[id]/reindex/route.ts#L90-L97).

```
 Browser (Next.js client)
 ┌──────────────┬──────────────┬─────────────────┬──────────────┬─────────────┐
 │ Upload zone  │ Document list│ Chat window     │ Collections  │ Analytics   │
 └──────┬───────┴──────┬───────┴────────┬────────┴──────┬───────┴──────┬──────┘
        │ multipart    │ poll           │ JSON → SSE    │              │
        ▼              ▼                ▼               ▼              ▼
 Next.js route handlers (Node.js runtime) — NO AUTHENTICATION ON ANY ROUTE
   /api/documents[/id][/reindex]   /api/chat   /api/collections[/id][/documents]
   /api/conversations[/id]         /api/analytics
        │                               │
        │ awaited before response       │ awaited, then streamed
        ▼                               ▼
 @nimbus/rag-core                 @nimbus/rag-core
 ingestDocument()                 queryPipeline() / decomposedQueryPipeline()
  parse (pdf-parse/MD/TXT)         [HyDE? ─────────────► Groq]
  FixedSizeChunker 512/64          embed query ────────► OpenAI embeddings
  embedBatch ─────────► OpenAI     HybridRetriever (dense + full-text, RRF)
  insertChunks                     RetrievalOrderReranker → top 5
        │                          generate ───────────► Groq (default) | Anthropic
        │                          citations SSE event
        │                               │ after stream: LLM-as-judge ─► Groq
        ▼                               ▼
 @nimbus/db  (Drizzle repository layer — the only place SQL lives)
        │
        ▼
 PostgreSQL 16 + pgvector  (local: infra/docker-compose.yml)
   documents · chunks (vector(1536)) · conversations · messages · collections
   document_collections · query_logs · query_decompositions
```

`@nimbus/config` holds the shared types (`Result<T>`), constants, and Zod environment validation. Every package depends on it.

### What citations mean

- The citations event comes from **retrieval**, not from the answer. A cited chunk was given to the model, but nothing checks that any sentence in the answer came from it.
- The system prompt tells the model to answer only from the supplied context. This **reduces** hallucination but does not prevent it.
- The percentage on a source chip is the retrieval score × 100. Hybrid scores are raw RRF values, at most 2/61, so this is not a confidence or relevance probability.

### Latency targets

`packages/config/src/constants.ts` sets an 800 ms target from query to first token (embedding 50 ms, vector search 20 ms, rerank 30 ms, LLM first token 600 ms, overhead 100 ms). Several stages log `console.warn` when they exceed these targets. They are **design targets, not measured results**; no latency benchmark has been recorded.

---

## Project structure

```
apps/web/                 Next.js 14 app: page.tsx, components/, api/ route handlers
packages/config/          Result<T>, domain types, constants, Zod env schema
packages/db/              Drizzle schema (8 tables), lazy client, repository.ts
packages/rag-core/        Parsers, chunkers, embedder, retrievers, rerankers,
                          generators, HyDE, decomposer, evaluator, pipeline
  __tests__/              Vitest suite (SDKs and @nimbus/db mocked); smoke.test.ts is live-only
infra/                    docker-compose.yml (pgvector/pgvector:pg16 + Adminer), init.sql
.github/workflows/        quality.yml: typecheck, test, build on pull requests
docs/                     Setup, quality gate, deployment notes, architecture, background docs
```

---

## Local setup (summary)

The full steps, with safety notes, are in [docs/nimbus-setup-guide.md](docs/nimbus-setup-guide.md).

Prerequisites: Node.js ≥ 20, pnpm 10.33.4 (pinned via `packageManager`), and Docker. For a live demo you also need an OpenAI API key and a Groq API key; Anthropic is optional.

```bash
pnpm install --frozen-lockfile
pnpm check                       # offline: typecheck + mocked tests + build; no keys or DB needed

cp .env.example .env.local       # then fill in values (see table below)
cd infra && docker compose up -d && cd ..   # local disposable Postgres + pgvector
pnpm db:push                     # creates tables in the DATABASE_URL database
pnpm dev                         # http://localhost:3000
```

### Environment variables

These are the variables validated by `packages/config/src/env.ts` at server runtime. Validation is skipped during `next build` and in Vitest.

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | Yes | Must be a valid URL. Local Docker: `postgresql://nimbus:nimbus@localhost:5432/nimbus_db` |
| `OPENAI_API_KEY` | Yes | Embeddings. **Missing from `.env.example`; add it yourself.** |
| `GROQ_API_KEY` | Yes | Required **even when `AI_PROVIDER=anthropic`**, because HyDE, decomposition, and evaluation always call Groq |
| `AI_PROVIDER` | No | `groq` (default) or `anthropic`; affects answer generation only |
| `ANTHROPIC_API_KEY` | Only for `AI_PROVIDER=anthropic` | |
| `ANTHROPIC_MODEL` | No | Defaults to the value in `env.ts` |
| `NODE_ENV` | No | `development` (default), `production`, `test` |
| `NEXT_PUBLIC_APP_URL` | No | Defaults to `http://localhost:3000` |

`SKIP_ENV_VALIDATION=1` is a test-only escape hatch, and the Vitest config sets it. Do not use it to make a running app look healthy.

**Demo authentication and separate demo credentials are pending implementation.** The code has no login, no access control, and no separate demo-credential configuration, and no variables for them exist yet. Until they are built, use only throwaway documents and provider keys you are willing to have used by anyone who can reach the app.

### Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | Next.js dev server (`@nimbus/web`) |
| `pnpm build` | Next.js production build of `@nimbus/web` (needs no DB or keys) |
| `pnpm typecheck` | `tsc --noEmit` in every workspace package |
| `pnpm test` | Offline RAG/backend Vitest suite (`NIMBUS_LIVE_TESTS=0`) followed by frontend Node tests; excludes live smoke tests |
| `pnpm check` | `typecheck` → `test` → `build` |
| `pnpm test:live` | **Paid network call.** Runs only `smoke.test.ts` against OpenAI and needs an exported `OPENAI_API_KEY` |
| `pnpm db:push` / `db:generate` / `db:studio` | drizzle-kit against `DATABASE_URL`, loaded from `.env.local` unless already exported |
| `pnpm lint` | ESLint in every package |

---

## Test evidence

| Check | Status | Scope |
|---|---|---|
| `pnpm test` (offline backend + frontend) | **132 backend/RAG + 12 frontend tests passed locally, 2026-12-07** | Mocked OpenAI, Groq, and Anthropic SDKs, mocked `@nimbus/db`, invented fixtures. Covers chunking, parsing, embedder and generator adapters, hybrid/dense retrieval logic, reranking, HyDE, decomposition, evaluator, pipeline no-context and parent-child paths, and one chat-route parent-child case |
| GitHub Actions `quality.yml` | Not yet run on GitHub | Triggers only on pull requests |
| `pnpm test:live` (OpenAI smoke) | Not run for this release | Paid network opt-in |
| PostgreSQL / pgvector integration | **Unverified** | No database integration tests exist |
| Live provider calls (OpenAI, Groq, Anthropic) | **Unverified** | |
| End-to-end upload → answer in a browser | **Unverified** | Use the manual checklist in [offline-quality-gate.md](docs/offline-quality-gate.md) and record a dated result |
| Hosted deployment | **Not attempted** | See [deployment notes](docs/deployment-guide.md) |

These tests are unit and contract tests with mocks. They show that the code paths behave as specified against fixtures. They do **not** show retrieval quality, answer accuracy, latency, or that the app works with a real database or real models. The current uncommitted contract/gate patch passed `pnpm check` on Node 26.13.0; Node 20 and hosted CI remain unverified. See [cycle evidence](docs/verification/2026-12-07-contract-gate.md).

---

## Limitations

- **No authentication or isolation.** Every API route is open: upload, delete, reindex, conversations, collections, and analytics. Anyone who can reach the server can read every document and conversation and spend your provider credits. Demo auth and demo-credential separation are pending implementation.
- **Live integration unverified.** See [Test evidence](#test-evidence).
- **Parent-chunk toggle is a no-op for app uploads.** Upload and re-index always use `FixedSizeChunker`. `ParentChildChunker` exists and is unit-tested, but no route uses it, so documents ingested through the app have no parent chunks. Decomposition mode also ignores `useParentChild`.
- **No semantic reranking.** The default `RetrievalOrderReranker` keeps the hybrid retriever's order and RRF scores. No answer-quality improvement has been measured.
- **No vector or full-text indexes are created.** `db:push` creates tables only. The schema defines no HNSW index on `chunks.embedding` and no GIN full-text index, so searches scan every row. That is acceptable for a small demo, but there is no tested index-creation step.
- **Ingestion runs within the request.** Upload and reindex await indexing, but abrupt process or request termination can still leave a document `processing`; reindex refuses that state with HTTP 409. Both routes declare `maxDuration = 60`; there is no durable recovery queue. Sources: [`upload:23,114–122`](apps/web/app/api/documents/route.ts#L23), [`reindex:33,57–62,90–97`](apps/web/app/api/documents/[id]/reindex/route.ts#L33).
- **Extra provider calls per chat.** Every successful answer triggers a Groq LLM-as-judge call. HyDE and decomposition add more Groq calls. Groq is needed even when Anthropic generates answers.
- **Analytics model label.** `query_logs.model` always records the Groq model name, even when Anthropic generated the answer.
- **Empty-context handling.** If retrieval yields no usable chunks, chat returns HTTP 422 with guidance to upload or select a processed document. Embedding, HyDE, or decomposition calls may already have been made by then.
- **Build warning.** Next.js 14 reports `serverExternalPackages` as an unrecognised key in `next.config.mjs`. The build still completes; the warning is tracked, not fixed.
- **Template gap.** `.env.example` omits `OPENAI_API_KEY`, `AI_PROVIDER`, and `ANTHROPIC_MODEL`.

---

## Codebase conventions

1. I/O functions return `Result<T>` (`{ ok: true, value } | { ok: false, error }`) instead of throwing in business logic.
2. All SQL lives in `packages/db/src/repository.ts`. `rag-core` reaches the database only through `@nimbus/db` functions, which tests mock at the module boundary.
3. Pipeline stages (`Chunker`, `Embedder`, `Retriever`, `Reranker`, `Generator`) are interfaces with injectable implementations.
4. No `any`; use `unknown` and narrow it.

---

*Project Nimbus — RAG workspace portfolio project | Atin Sharma*
