# Project Nimbus

> A production-grade **RAG (Retrieval-Augmented Generation) workspace** — upload documents, build a semantic search index, and query them through a streaming conversational interface.

**Stack:** Next.js 14 · TypeScript · PostgreSQL + pgvector · OpenAI Embeddings · Groq LLM · Drizzle ORM

---

## Quick Links

| Document | What it explains |
|---|---|
| [AI Concepts for Beginners](docs/concepts.md) | What is RAG? What are embeddings? Start here if AI is new to you. |
| [Pipeline Walkthrough](docs/pipeline-walkthrough.md) | Trace a real upload and query through the code, file by file. |
| [Design Patterns](docs/design-patterns.md) | Result monad, Strategy, Repository, Railway-Oriented Programming — explained plainly. |
| [Architecture Reference](docs/architecture.md) | System diagrams, package dependency graph, DB schema. |
| [Setup Guide](docs/nimbus-setup-guide.md) | Complete local development setup from zero. |

---

## Table of Contents

- [What is this project?](#what-is-this-project)
- [How RAG works — plain English](#how-rag-works--plain-english)
- [Tech Stack](#tech-stack)
- [Architecture](#architecture)
  - [Document Ingestion Pipeline](#document-ingestion-pipeline)
  - [Query Pipeline](#query-pipeline)
  - [Latency Budget](#latency-budget)
- [Design Patterns](#design-patterns)
- [Project Structure](#project-structure)
- [Database Schema](#database-schema)
- [Prerequisites](#prerequisites)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Available Scripts](#available-scripts)
- [Codebase Conventions](#codebase-conventions)

---

## What is this project?

**Nimbus** is a full-stack application that lets you:

1. **Upload documents** — PDFs, Markdown files, or plain text
2. **Index them** — the system converts every paragraph into a mathematical representation (a "vector embedding") stored in a PostgreSQL database
3. **Ask questions** — type a natural language question; the system finds the most relevant paragraphs and asks an AI to answer using only those paragraphs

The result: answers that are *grounded* in your documents. The LLM is instructed (via the system prompt) to answer only from the retrieved chunks and to say "I don't have enough information" otherwise. This **reduces** hallucination but does not eliminate it — nothing in the pipeline verifies the generated answer against the sources. An optional LLM-as-judge step scores faithfulness/relevance *after* the response is streamed, for analytics only.

---

## How RAG works — plain English

> Skip to [Architecture](#architecture) if you already know what RAG, embeddings, and pgvector are.

### The problem with standard LLMs

ChatGPT and similar LLMs are trained on public internet data up to a cutoff date. They know nothing about:
- Your company's internal docs
- A PDF you uploaded yesterday
- A research paper published last month

If you ask ChatGPT about your private documents, it either says "I don't know" or — worse — makes something up. This is called **hallucination**.

### What RAG does differently

RAG (Retrieval-Augmented Generation) splits the problem into two phases:

**Phase 1 — Indexing (happens once when you upload a document):**

```
Your PDF
   ↓
Split into ~200-word paragraphs ("chunks")
   ↓
Convert each chunk to a list of 1536 numbers ("embedding vector")
   ↓
Store those numbers in a database that can search by meaning
```

**Phase 2 — Querying (happens when you ask a question):**

```
Your question: "What were Q3 revenues?"
   ↓
Convert the question to the same kind of 1536-number vector
   ↓
Find which document chunks have vectors closest to the question vector
   ↓
Give those chunks to the LLM as context
   ↓
LLM reads the chunks and answers: "According to your document, Q3 revenue was $4.2M"
```

### What are embeddings?

An **embedding** is a way to represent text as a point in a high-dimensional space such that semantically similar texts land close to each other — even if they share no words in common.

For example, these two sentences have different words but end up very close in vector space:
- "What is the capital of France?"
- "Tell me about Paris"

Versus this sentence, which would land far away:
- "The quarterly earnings report shows..."

OpenAI's `text-embedding-3-small` model converts any text to a list of 1536 floating-point numbers. The system stores these 1536-dimensional "coordinates" in the database alongside the original text.

### What is pgvector?

PostgreSQL is a regular relational database. **pgvector** is an extension that adds a new column type (`vector(1536)`) and two special features:

1. **A vector distance operator** (`<=>` for cosine distance) — lets you write SQL like:  
   `ORDER BY embedding <=> $queryVector LIMIT 10`

2. **An HNSW index** — a graph-based index that makes "find the 10 most similar vectors" run in milliseconds instead of scanning every row

This means the entire RAG system runs on the same Postgres instance you'd use for any web app — no separate vector database service needed.

### Why not just use the OpenAI Assistant API?

You could. But building it yourself means you:
- Own all your data (no third-party storage)
- Control every stage (chunking strategy, reranking, prompt format)
- Understand exactly what's happening when answers are wrong
- Can swap models (OpenAI → Groq → local Ollama) without rewriting your app

---

## Tech Stack

| Layer | Technology | Version | Purpose |
|---|---|---|---|
| **Frontend** | Next.js App Router | 14 | Full-stack React framework with server-side route handlers |
| **Language** | TypeScript (strict mode) | 5.4 | End-to-end type safety across all packages |
| **Database** | PostgreSQL + pgvector | 16 + 0.8.2 | Relational storage + vector similarity search |
| **ORM** | Drizzle ORM | 0.31.4 | Type-safe database queries with schema-first types |
| **LLM** | Groq API — `llama-3.3-70b-versatile` | — | Streaming chat completion (LLM generation stage) |
| **Embeddings** | OpenAI `text-embedding-3-small` | 1536-dim | Convert text → float vectors for semantic search |
| **Styling** | Tailwind CSS | 3 | Utility-first CSS |
| **Testing** | Vitest | 1.6 | Unit and integration tests |
| **Package Manager** | pnpm workspaces | 10 | Monorepo dependency management |
| **Infrastructure** | Docker / OrbStack | — | Local PostgreSQL + pgvector |

---

## Architecture

### Document Ingestion Pipeline

This pipeline runs **once per uploaded document**, in the background after the API returns 202 Accepted.

```
POST /api/documents (user uploads a file)
         │
         │  202 Accepted ← returned immediately to the browser
         │
         ▼  (background, fire-and-forget)
   ┌─────────────────────────────────────────────────────────────────┐
   │  ingestDocument()  ─  packages/rag-core/src/pipeline.ts        │
   │                                                                  │
   │  1. updateDocumentStatus(id, 'processing')                      │
   │                                                                  │
   │  2. parseDocument(fileBytes, mimeType)                          │
   │        text/plain    → PlainTextParser  (identity transform)    │
   │        text/markdown → MarkdownParser   (strips YAML frontmatter)│
   │        application/pdf → PDFParser      (pdf-parse extraction)  │
   │        → Result<string>                                          │
   │                                                                  │
   │  3. FixedSizeChunker.chunk(text, documentId)                    │
   │        Tokenizes text with gpt-tokenizer (BPE vocabulary)       │
   │        Slides a 512-token window, 64-token overlap              │
   │        → Result<Chunk[]>                                         │
   │                                                                  │
   │  4. OpenAIEmbedder.embedBatch(chunk contents)                   │
   │        Single API call to text-embedding-3-small                │
   │        L2-normalises each 1536-dim vector                       │
   │        → Result<number[][]>                                      │
   │                                                                  │
   │  5. insertChunks(chunksWithEmbeddings)                          │
   │        Bulk INSERT into the chunks table                         │
   │        pgvector stores each 1536-dim vector                     │
   │        → Result<ChunkRow[]>                                      │
   │                                                                  │
   │  6. updateDocumentStatus(id, 'indexed')                         │
   └─────────────────────────────────────────────────────────────────┘
```

### Query Pipeline

This pipeline runs on **every chat message**, synchronously, before streaming the response.

```
POST /api/chat { query: "What are the Q3 revenues?" }
         │
         ▼
   ┌─────────────────────────────────────────────────────────────────┐
   │  queryPipeline()  ─  packages/rag-core/src/pipeline.ts         │
   │                                                                  │
   │  1. OpenAIEmbedder.embed(query)                                 │
   │        Same model as ingestion — critical for comparable vectors │
   │        → Result<number[]>  (1536-dim, L2-normalised)            │
   │                             ≈ 50ms                              │
   │                                                                  │
   │  2. HybridRetriever.retrieve(queryVector, { topK=10, queryText })│
   │        Dense leg: pgvector cosine (<=>), 3×topK candidates      │
   │        Sparse leg: Postgres full-text ts_rank, 3×topK candidates│
   │        Fused with Reciprocal Rank Fusion (k=60)                 │
   │        → Result<RetrievedChunk[]>  (≤10, score = RRF score)     │
   │                                                                  │
   │  3. RetrievalOrderReranker.rerank(query, chunks)                     │
   │        Preserve retrieval order and exact RRF scores │
   │        Pipeline keeps the top 5                                 │
   │        (optional: expand child chunks to parents)               │
   │                                                                  │
   │  4. getDocumentsByIds → build citation list (one per chunk)     │
   │                                                                  │
   │  5. Generator.generate(query, top5Chunks, { history })          │
   │        GroqGenerator (default) or AnthropicGenerator            │
   │        (AI_PROVIDER=anthropic); streams SSE `data:` events      │
   │                                                                  │
   │  6. Append a final `{"_type":"citations", sources}` SSE event   │
   └─────────────────────────────────────────────────────────────────┘
         │
         ▼  streaming SSE response
   ChatWindow.tsx reads token by token via response.body.getReader()
   Each token appended to the message in real-time
```

### What citations do — and don't — guarantee

- The citations event lists the **chunks that were passed to the LLM as context** (document filename, chunk index, and the selected retrieval score). Source chips in the UI are deduplicated per document.
- Citations are derived from **retrieval**, not from the answer. The model is not asked to cite `[Context N]` markers, and nothing checks that a given sentence came from a given source. A cited document was *available* to the model; it was not necessarily *used*.
- The percentage on a source chip is the selected score × 100, not a calibrated relevance probability. The default hybrid scores are raw RRF values (at most 2/61), so a small displayed percentage does not mean low answer confidence.

### Known limitations

- **No semantic reranking:** the default `RetrievalOrderReranker` preserves the hybrid retriever's order and raw RRF scores. It adds no position bonus or second model pass. The older `HeuristicReranker` remains explicitly injectable for compatible cosine-score experiments; its weights are unsuitable for raw RRF scores. No answer-quality improvement has been measured.
- **Decomposition mode** (`useDecomposition`) ignores `useParentChild`.
- **Empty-context detection happens after retrieval:** when processing succeeds but no context remains, both paths return `PIPELINE_NO_CHUNKS` before answer generation, and chat returns HTTP 422 with upload/selection guidance. If decomposition has no usable context and any branch failed, it propagates that failure instead. Embedding, HyDE and decomposition provider work may already have happened before retrieval finishes.

### Latency Budget

The system targets an **800ms SLA from query submission to first streamed token**.

| Stage | Budget | Implementation |
|---|---|---|
| Query Embedding | 50ms | `OpenAIEmbedder.embed()` |
| pgvector ANN Search | 20ms | HNSW index, `<=>` cosine distance |
| Reranking | 30ms | `RetrievalOrderReranker.rerank()` (preserves order; no model call) |
| LLM First Token | 600ms | Groq `llama-3.3-70b-versatile`, streaming |
| Overhead | 100ms | Next.js route handler, JSON parsing |
| **Total** | **800ms** | Warns to console when exceeded |

Latency budgets are defined in [`packages/config/src/constants.ts`](packages/config/src/constants.ts) and asserted with `console.warn` in each pipeline stage.

---

## Design Patterns

> Full explanation with code examples in [docs/design-patterns.md](docs/design-patterns.md).

### Result Monad

Every I/O-touching function returns `Result<T>` — never `throw` in business logic:

```typescript
// packages/config/src/types.ts
type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

// Every caller is forced to check ok before using value:
const result = await embedder.embed(text);
if (!result.ok) return result;    // propagate up — never swallow errors silently
const vector = result.value;      // TypeScript knows this is number[]
```

### Strategy Pattern

Every pipeline stage is defined as an interface. Concrete implementations are swappable:

```typescript
// packages/rag-core/src/interfaces.ts
interface Embedder {
  embed(text: string): Promise<Result<number[]>>;
  embedBatch(texts: string[]): Promise<Result<number[][]>>;
}

// Any of these work as drop-in replacements:
const embedder: Embedder = new OpenAIEmbedder();   // currently in use
// const embedder: Embedder = new OllamaEmbedder(); // local alternative
// const embedder: Embedder = new CohereEmbedder(); // future option
```

Interfaces defined: `Chunker`, `Embedder`, `Retriever`, `Reranker`, `Generator`.

### Repository Pattern

All database access lives in `packages/db/src/repository.ts`. No SQL or Drizzle queries appear in business logic — everything calls typed repository functions:

```typescript
// Business logic calls this — no SQL knowledge needed:
const result = await findSimilarChunks(queryEmbedding, 10);

// Never this — no raw SQL in pipeline code:
// await db.execute(sql`SELECT ... ORDER BY embedding <=> $1 LIMIT 10`)
```

### Railway-Oriented Programming

The pipeline short-circuits on any failure — no nested `if` chains:

```typescript
// pipeline.ts — each step returns Result<T>; failure skips all remaining steps
const parseResult = await parseDocument(content, mimeType);
if (!parseResult.ok) return fail(parseResult.error);  // ← railway switches track

const chunkResult = chunker.chunk(parseResult.value, documentId);
if (!chunkResult.ok) return fail(chunkResult.error);  // ← only reached if parse succeeded

// ... each step only runs if all previous steps succeeded
```

### Hexagonal Architecture

`packages/rag-core` contains no Drizzle or SQL code — it talks to the database only through the typed repository functions exported by `@nimbus/db` (the retrievers and `pipeline.ts` import them directly). Embedder, retriever, reranker and generator are injectable via options, and tests mock `@nimbus/db` at the module boundary, so pipeline stages are unit-testable without a real database.

---

## Project Structure

```
nimbus/
├── apps/
│   └── web/                        Next.js 14 App Router (the user-facing application)
│       └── app/
│           ├── page.tsx            Two-panel layout: Upload zone + Chat window
│           ├── layout.tsx          Root layout with dark theme
│           ├── globals.css         CSS custom properties (dark theme variables)
│           ├── api/
│           │   ├── documents/
│           │   │   └── route.ts    POST: upload file + fire-and-forget ingestion
│           │   │                   GET: list all documents + status
│           │   └── chat/
│           │       └── route.ts    POST: run query pipeline + stream SSE response
│           └── components/
│               ├── upload-zone.tsx     Drag-and-drop file upload with state machine
│               ├── document-list.tsx   Document status list (polls every 3s while processing)
│               └── chat-window.tsx     SSE streaming chat interface
│
├── packages/
│   ├── config/                     Shared foundation — types, constants, env validation
│   │   └── src/
│   │       ├── types.ts            Result<T>, Document, Chunk, Query, RetrievedChunk
│   │       ├── constants.ts        EMBEDDING_DIM=1536, latency budgets, model names
│   │       ├── env.ts              Zod-validated environment schema (fail-fast at startup)
│   │       └── index.ts            Public barrel export
│   │
│   ├── db/                         Data access layer — Drizzle + pgvector
│   │   └── src/
│   │       ├── schema.ts           documents + chunks tables; vector(1536) column definition
│   │       ├── client.ts           Lazy singleton Drizzle client (Proxy-based, HMR-safe)
│   │       ├── repository.ts       8 typed DB functions — the only place SQL lives
│   │       └── index.ts            Public barrel export
│   │
│   └── rag-core/                   RAG pipeline implementations (DB access only via @nimbus/db repository)
│       ├── src/
│       │   ├── interfaces.ts       Strategy interfaces for all 5 pipeline stages
│       │   ├── chunker.ts          FixedSizeChunker + ParentChildChunker
│       │   ├── embedder.ts         OpenAIEmbedder: text-embedding-3-small + L2 normalisation
│       │   ├── retriever.ts        PgVectorRetriever: dense-only cosine search via repository
│       │   ├── hybrid-retriever.ts HybridRetriever (default): dense + full-text, fused with RRF
│       │   ├── reranker.ts         RetrievalOrderReranker default; optional cosine HeuristicReranker
│       │   ├── generator.ts        GroqGenerator / AnthropicGenerator: streaming SSE
│       │   ├── parsers.ts          MIME-routed file parsers (PDF, Markdown, plain text)
│       │   ├── pipeline.ts         ingestDocument() + queryPipeline() orchestrators
│       │   └── index.ts            Public barrel export
│       └── __tests__/              Vitest unit tests (external SDKs and @nimbus/db mocked)
│
├── infra/
│   ├── docker-compose.yml          PostgreSQL 16 + pgvector + Adminer
│   └── init.sql                    CREATE EXTENSION vector (runs once on container creation)
│
├── docs/
│   ├── concepts.md                 AI concepts from scratch — embeddings, RAG, pgvector
│   ├── pipeline-walkthrough.md     Step-by-step code trace for upload and query
│   ├── design-patterns.md          All patterns used, explained for beginners
│   └── architecture.md             System diagrams and DB schema reference
│
├── .env.example                    Template with all required variable names
├── .env.local                      Your local secrets — NOT committed to git
├── pnpm-workspace.yaml             Monorepo package definitions
└── package.json                    Root scripts (dev, build, test, typecheck)
```

### Package dependency graph

```
apps/web
   ├── @nimbus/db          (DB access via repository functions)
   └── @nimbus/rag-core    (ingestDocument, queryPipeline)
         └── @nimbus/config  (Result<T>, types, constants)

packages/db
   └── @nimbus/config      (Result<T>, types)

packages/rag-core
   ├── @nimbus/config      (Result<T>, Chunk, RetrievedChunk, constants)
   └── @nimbus/db          (repository functions — imported directly; mocked in tests)
```

`@nimbus/config` has no internal dependencies — it is the foundation every other package builds on.

---

## Database Schema

### `documents` table

Tracks every uploaded source file and its processing status.

| Column | Type | Description |
|---|---|---|
| `id` | `uuid` PK | Auto-generated UUID (`gen_random_uuid()`) |
| `filename` | `text NOT NULL` | Original upload filename, e.g. `q4-report.pdf` |
| `mime_type` | `text NOT NULL` | Routes to the correct FileParser at ingestion time |
| `status` | `enum NOT NULL` | `pending → processing → indexed` (or `failed`) |
| `error_message` | `text` | Set when `status = 'failed'` — the pipeline error detail |
| `created_at` | `timestamp` | |
| `updated_at` | `timestamp` | Updated at each status transition |

**Status lifecycle:**

```
pending       ← set when the API creates the document record (before ingestion starts)
   │
   ▼
processing    ← set at the start of ingestDocument()
   │
   ├─ success ──→ indexed  ← set after all chunks are inserted into pgvector
   │
   └─ failure ──→ failed   ← set if any pipeline stage returns Result.error
```

### `chunks` table

One row per text segment. The `embedding` column is what makes semantic search possible.

| Column | Type | Description |
|---|---|---|
| `id` | `uuid` PK | Auto-generated UUID |
| `document_id` | `uuid FK` | References `documents.id` — cascade deletes when document is deleted |
| `content` | `text NOT NULL` | The raw text of this chunk (≤ 512 tokens) |
| `chunk_index` | `integer NOT NULL` | Position within the parent document (0-based) |
| `embedding` | `vector(1536)` | L2-normalised float array for cosine similarity search |
| `created_at` | `timestamp` | |

**HNSW Index:**  
`CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops);`  
Enables `ORDER BY embedding <=> $queryVector` to run in milliseconds via approximate nearest-neighbor search.

---

## Prerequisites

| Tool | Version | Install |
|---|---|---|
| Node.js | 20 LTS | [nodejs.org](https://nodejs.org) |
| pnpm | 10 | `npm install -g pnpm` |
| Docker or OrbStack | Recent | [orbstack.dev](https://orbstack.dev) |

**API Keys required:**
- **OpenAI API key** — for `text-embedding-3-small` embeddings ([platform.openai.com](https://platform.openai.com))
- **Groq API key** — free tier at [console.groq.com](https://console.groq.com)

---

## Getting Started

```bash
# 1. Install dependencies
pnpm install

# 2. Configure environment
cp .env.example .env.local
# Edit .env.local and fill in DATABASE_URL, OPENAI_API_KEY, GROQ_API_KEY

# 3. Start the database (Docker required)
cd infra && docker-compose up -d

# 4. Push the DB schema (creates tables + HNSW index)
pnpm db:push

# 5. Start the development server
pnpm dev
# → http://localhost:3000
```

**Verify everything works:**

```bash
pnpm test       # rag-core Vitest suite (see note below)
pnpm typecheck  # no TypeScript errors across all packages
pnpm build      # production build should succeed
```

> `pnpm test` runs the offline suite and excludes `__tests__/smoke.test.ts`. Tests do not load `.env.local`. The separate `pnpm test:live` command explicitly opts into an OpenAI embeddings call and requires an exported API key. See the [offline quality gate and demo checklist](docs/offline-quality-gate.md) for reproducible verification and its limits.

---

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string, e.g. `postgresql://user:pass@localhost:5432/nimbus_db` |
| `OPENAI_API_KEY` | Yes | OpenAI API key — used for `text-embedding-3-small` |
| `GROQ_API_KEY` | Yes | Groq API key — used for `llama-3.3-70b-versatile` |
| `NODE_ENV` | No | `development` (default) or `production` |
| `NEXT_PUBLIC_APP_URL` | No | Full public URL, defaults to `http://localhost:3000` |
| `SKIP_ENV_VALIDATION` | No | Set to `1` to bypass Zod validation in CI/test environments |

All variables are validated at startup via Zod in `packages/config/src/env.ts`. The application exits immediately with a clear error if any required variable is absent or malformed.

---

## Available Scripts

| Command | Description |
|---|---|
| `pnpm dev` | Start the Next.js development server with hot reload |
| `pnpm build` | Production build for all packages and the web app |
| `pnpm typecheck` | Run `tsc --noEmit` across all workspace packages |
| `pnpm test` | Run the Vitest test suite in `packages/rag-core` |
| `pnpm db:push` | Push Drizzle schema to the connected database (creates/alters tables) |
| `pnpm db:generate` | Generate Drizzle migration SQL files |
| `pnpm db:studio` | Open Drizzle Studio at `https://local.drizzle.studio` |

---

## Codebase Conventions

1. **Every I/O function returns `Result<T>`** — never `throw` in business logic. Errors propagate via the Result type, not exceptions.
2. **No `any` types** — use `unknown` and narrow explicitly.
3. **No raw SQL in application code** — all DB access goes through `packages/db/src/repository.ts`.
4. **`rag-core` has no Drizzle/SQL imports** — it operates on domain types (`Chunk`, `RetrievedChunk`) and reaches the database only through `@nimbus/db` repository functions.
5. **Latency-aware** — every pipeline stage includes `console.time`/`console.timeEnd` in dev mode and warns when its budget is exceeded.
6. **No comments explaining WHAT the code does** — well-named functions and variables do that. Comments explain WHY: hidden constraints, non-obvious invariants, intentional trade-offs.

---

*Project Nimbus — RAG workspace portfolio project | Atin Sharma*
