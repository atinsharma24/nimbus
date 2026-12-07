# Architecture Reference

> **Stack:** Next.js 14 · TypeScript 5 · PostgreSQL 16 + pgvector · Drizzle ORM · OpenAI Embeddings · Groq LLM

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [Package Structure](#2-package-structure)
3. [Package Dependency Graph](#3-package-dependency-graph)
4. [Document Ingestion Pipeline](#4-document-ingestion-pipeline)
5. [Query Pipeline (Standard)](#5-query-pipeline-standard)
6. [Advanced Retrieval Modes](#6-advanced-retrieval-modes)
7. [Latency Budget](#7-latency-budget)
8. [Database Schema](#8-database-schema)
9. [API Routes Reference](#9-api-routes-reference)
10. [Design Patterns Quick Reference](#10-design-patterns-quick-reference)
11. [Infrastructure](#11-infrastructure)
12. [Environment Variables Reference](#12-environment-variables-reference)

---

## 1. System Overview

Nimbus is a **RAG (Retrieval-Augmented Generation) workspace**. Users upload documents (PDF, Markdown, plain text), the system indexes them using vector embeddings, and users ask natural language questions answered using only those documents.

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                              Browser (Next.js)                               │
│                                                                               │
│  ┌──────────────┐  ┌──────────────┐  ┌─────────────────┐  ┌──────────────┐ │
│  │ Upload Zone  │  │  Doc List    │  │   Chat Window    │  │  Analytics   │ │
│  │ (drag+drop)  │  │  (polling)   │  │ (SSE streaming)  │  │  (charts)    │ │
│  └──────┬───────┘  └──────────────┘  └────────┬─────────┘  └──────────────┘ │
└─────────┼─────────────────────────────────────┼─────────────────────────────┘
          │ POST /api/documents                  │ POST /api/chat
          ▼                                      ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                         Next.js App Router (Node.js)                         │
│                                                                               │
│  /api/documents[/id][/reindex]     /api/chat                                 │
│  /api/conversations[/id]           /api/collections[/id][/documents]         │
│  /api/analytics                                                               │
└────────────────────────────────────┬────────────────────────────────────────┘
                                     │
                    ┌────────────────┴──────────────────┐
                    ▼                                   ▼
         ┌────────────────────┐             ┌───────────────────────┐
         │  @nimbus/rag-core  │             │  @nimbus/rag-core     │
         │  ingestDocument()  │             │  queryPipeline()      │
         │  - parseDocument   │             │  - [HyDE?] embed      │
         │  - chunk text      │             │  - hybrid retrieve    │
         │  - embed chunks    │             │    (dense + BM25+RRF) │
         │  - insertChunks    │             │  - rerank → top-5     │
         └─────────┬──────────┘             │  - [expand parents?]  │
                   │                        │  - generate SSE       │
                   │                        │  - append citations   │
                   │                        └──────────┬────────────┘
                   └─────────────────────────────────┐ │
                                                     ▼ ▼
                              ┌────────────────────────────────────────────┐
                              │     @nimbus/db (Repository Layer)          │
                              │  insertChunks  findSimilarChunks           │
                              │  findChunksByFullText  getParentChunks     │
                              │  createQueryLog  createQueryDecomposition  │
                              └────────────────────┬───────────────────────┘
                                                   │
                                                   ▼
                                      ┌─────────────────────────┐
                                      │  PostgreSQL + pgvector   │
                                      │  documents               │
                                      │  chunks (HNSW index)     │
                                      │  conversations + messages│
                                      │  collections             │
                                      │  document_collections    │
                                      │  query_logs              │
                                      │  query_decompositions    │
                                      └─────────────────────────┘

External APIs:
  OpenAI → text-embedding-3-small (embeddings, 1536-dim)
  Groq   → llama-3.3-70b-versatile (LLM generation + evaluation + HyDE + decomposition)
```

---

## 2. Package Structure

```
nimbus/
├── apps/
│   └── web/                              Next.js 14 App Router
│       ├── app/
│       │   ├── page.tsx                  Root page (left sidebar + tabbed right panel)
│       │   ├── layout.tsx                Root layout + dark theme
│       │   ├── globals.css               CSS custom properties
│       │   ├── api/
│       │   │   ├── documents/
│       │   │   │   ├── route.ts          POST upload, GET list
│       │   │   │   └── [id]/
│       │   │   │       ├── route.ts      GET detail, DELETE
│       │   │   │       └── reindex/
│       │   │   │           └── route.ts  POST re-index from stored bytes
│       │   │   ├── chat/
│       │   │   │   └── route.ts          POST query → SSE stream (+ evaluation)
│       │   │   ├── conversations/
│       │   │   │   ├── route.ts          GET list
│       │   │   │   └── [id]/route.ts     GET messages
│       │   │   ├── collections/
│       │   │   │   ├── route.ts          GET list, POST create
│       │   │   │   └── [id]/
│       │   │   │       ├── route.ts      GET (with docs), PATCH, DELETE
│       │   │   │       └── documents/
│       │   │   │           └── route.ts  POST add doc, DELETE remove doc
│       │   │   └── analytics/
│       │   │       └── route.ts          GET query stats (latency, quality, volume)
│       │   └── components/
│       │       ├── upload-zone.tsx        State machine upload UI
│       │       ├── document-list.tsx      Live-polling status list + delete/retry
│       │       ├── conversation-list.tsx  Conversation history sidebar
│       │       ├── collection-picker.tsx  Collection scope selector + inline create
│       │       ├── chat-window.tsx        SSE streaming chat + citation chips + HyDE/Decompose toggles
│       │       └── analytics-panel.tsx    Latency, quality scores, daily chart, top docs
│       ├── next.config.mjs
│       └── tailwind.config.ts
│
├── packages/
│   ├── config/                           Foundation package (no deps)
│   │   └── src/
│   │       ├── types.ts                  Result<T>, Chunk, RetrievedChunk, CitationSource, ConversationMessage
│   │       ├── constants.ts              EMBEDDING_DIM, LATENCY_BUDGET, model names
│   │       └── env.ts                    Zod env validation
│   │
│   ├── db/                               Data access layer
│   │   └── src/
│   │       ├── schema.ts                 Drizzle schema (7 tables + enums)
│   │       ├── client.ts                 Lazy singleton Drizzle client
│   │       └── repository.ts             30+ typed DB functions
│   │
│   └── rag-core/                         RAG pipeline implementations
│       ├── src/
│       │   ├── interfaces.ts             Strategy interfaces
│       │   ├── parsers.ts                PDF/MD/TXT parsers
│       │   ├── chunker.ts                FixedSizeChunker + ParentChildChunker
│       │   ├── embedder.ts               OpenAIEmbedder
│       │   ├── retriever.ts              PgVectorRetriever (dense only)
│       │   ├── hybrid-retriever.ts       HybridRetriever (dense + BM25 + RRF)
│       │   ├── reranker.ts               RetrievalOrderReranker
│       │   ├── generator.ts              GroqGenerator (multi-turn history)
│       │   ├── evaluator.ts              LLMEvaluator (faithfulness + relevance)
│       │   ├── hyde.ts                   HyDEExpander (hypothetical document embeddings)
│       │   ├── decomposer.ts             QueryDecomposer (multi-hop sub-query fan-out)
│       │   └── pipeline.ts               ingestDocument + queryPipeline + decomposedQueryPipeline
│       └── __tests__/                    70 unit tests
│
├── infra/
│   ├── docker-compose.yml                PostgreSQL 16 + pgvector
│   └── init.sql                          CREATE EXTENSION vector
│
└── docs/
    ├── concepts.md                       AI concepts for beginners (incl. hybrid search, HyDE, etc.)
    ├── pipeline-walkthrough.md           Step-by-step code trace
    ├── design-patterns.md                All patterns with full explanations
    └── architecture.md                   This file
```

---

## 3. Package Dependency Graph

```
apps/web ──────────────────────────────────────────────────────────┐
    │                                                               │
    ├── @nimbus/rag-core ──────────────── @nimbus/config            │
    │       │                                  ▲                   │
    │       └── @nimbus/db ──────────── @nimbus/config              │
    │                                                               │
    └── @nimbus/db ──────────────────── @nimbus/config              │
                                                                    │
@nimbus/config (no internal deps) ◀─────────────────────────────────┘
```

**Rules:**
- `@nimbus/config` — shared types + constants, zero business logic, imported by everything
- `@nimbus/rag-core` — calls `@nimbus/db` only through the orchestration layer (`pipeline.ts`), never inside individual stage modules (Hexagonal Architecture)
- `@nimbus/rag-core` does NOT import Next.js, Express, or any HTTP framework

---

## 4. Document Ingestion Pipeline

**Trigger:** POST `/api/documents` awaits ingestion, then returns 201 with `status: "indexed"`. Reindex awaits ingestion and returns 200 with that status. The upload limit is 4 MiB. Sources: [`upload:28,114–122`](../apps/web/app/api/documents/route.ts#L28), [`reindex:90–97`](../apps/web/app/api/documents/[id]/reindex/route.ts#L90-L97).

### Standard ingestion (FixedSizeChunker)

```
Input: documentId, fileBytes (Buffer), mimeType
         │
         ▼  updateDocumentStatus('processing')
         │
         ▼  parseDocument(bytes, mimeType)        [parsers.ts]
         │  text/plain → identity
         │  text/markdown → strip YAML frontmatter
         │  application/pdf → pdf-parse text extraction
         │  output: string
         ▼
         │  FixedSizeChunker.chunk(text, documentId)  [chunker.ts]
         │  512-token BPE windows, 64-token overlap
         │  output: Chunk[] — each with id, documentId, content, chunkIndex
         ▼
         │  OpenAIEmbedder.embedBatch(contents)    [embedder.ts]
         │  Single API call for all chunks
         │  L2-normalises each vector (puts on unit hypersphere)
         │  output: number[][] — one 1536-dim vector per chunk
         ▼
         │  insertChunks(chunkRows)                [repository.ts]
         │  Bulk INSERT: { content, chunk_index, embedding }
         ▼
         │  updateDocumentStatus('indexed')
         │
Output: Result<{ documentId, chunksCreated }>
```

### Parent-Child ingestion (ParentChildChunker)

When `ParentChildChunker` is used (SEL-144), two granularities are produced in one pass:

```
text
  │
  ▼  ParentChildChunker.chunk(text, documentId)
  │
  ├── Parent chunks (1024 tokens, no overlap) — stored with embedding = null
  │   parentChunkId = null (these ARE the parents)
  │
  └── Child chunks (256 tokens, 32-token overlap) — embedded and indexed for ANN
      parentChunkId → parent chunk FK

insertChunks([...parents, ...children])
  └─ embedder only runs on child chunks (those without parentChunkId)
```

At query time, retrieved child chunks are expanded to their parent before generation — giving the LLM full context, not just the small match window.

---

## 5. Query Pipeline (Standard)

**Trigger:** POST `/api/chat`

```
Input: query (string), conversationId?, collectionId?, useHyde?, useDecomposition?
         │
         ▼  Load/create conversation + build history
         │
         ▼  [useHyde=false] embed(query)         OR
         │  [useHyde=true]  HyDEExpander.expand(query)
         │     └── Groq: generate hypothetical answer
         │     └── embed(hypothetical answer)    [hyde.ts]
         │  output: number[] — 1536-dim query vector
         ▼
         │  HybridRetriever.retrieve(vector, { topK, queryText, collectionId })
         │                                                     [hybrid-retriever.ts]
         │  Dense leg:  findSimilarChunks(vector, topK*3)  — pgvector HNSW
         │  Sparse leg: findChunksByFullText(queryText, topK*3) — ts_rank BM25
         │  Merge: Reciprocal Rank Fusion (RRF, K=60) in-memory
         │         chunks in both lists get additive score boost
         │         score += 1 / (60 + rank + 1)
         │  output: RetrievedChunk[] — up to topK results, sorted by RRF score
         ▼
         │  RetrievalOrderReranker.rerank(query, chunks)         [reranker.ts]
         │  Keep incoming order and scores; no position bonus
         │  Slice to RERANKED_TOP_K (default 5)
         ▼
         │  [useParentChild=true] expand child chunks → parent chunks
         │     getParentChunks(parentIds)                   [repository.ts]
         │     Dedup by parentChunkId; pass parent content to LLM
         ▼
         │  getDocumentsByIds(uniqueDocIds)  → build CitationSource[]
         ▼
         │  GroqGenerator.generate(query, topChunks, { history })  [generator.ts]
         │  Messages: [system: context, ...history, user: query]
         │  stream: true → ReadableStream
         ▼
         │  appendCitationsToStream(stream, citations)      [pipeline.ts]
         │  Appends terminal SSE event: data: {"_type":"citations","sources":[...]}\n\n
         │
Output: Result<QueryResult>
           .stream   — SSE ReadableStream piped to HTTP response
           .topChunks — used for LLM-as-judge evaluation (async, after stream)
```

### Stream completion side effects

The chat route awaits persistence and optional evaluation in `TransformStream.flush()` before the response stream closes. These are within the stream lifetime, rather than detached background work. Evaluation runs only when a query-log ID, answer text and Groq key exist. Source: [`chat:141–171`](../apps/web/app/api/chat/route.ts#L141-L171). The side effects are:

1. **Persist assistant message** to `messages` table
2. **LLM-as-judge evaluation** — `LLMEvaluator.evaluate(query, answer, chunks)` calls Groq with temperature=0, returns `{ faithfulness, relevance }` scores in [0,1]. Scores are written to `query_logs` for the analytics dashboard.

---

## 6. Advanced Retrieval Modes

Three optional flags on `queryPipeline` (and `decomposedQueryPipeline`) change retrieval behaviour. All are backward compatible — default values preserve the standard pipeline.

### HyDE (Hypothetical Document Embeddings) — `useHyde: true`

```
Standard: embed(query) → query vector
HyDE:     Groq("write a 2-3 sentence answer to: {query}") → hypothetical answer
          embed(hypothetical answer) → better-positioned vector

Why it helps: Query vectors live in "question space"; document chunks live in "answer space".
The hypothetical answer bridges that gap — its vector lands closer to real relevant chunks.
Best for: Abstract questions, indirect queries, anything where the question vocabulary
          differs from the answer vocabulary.
Cost: +1 Groq call (~200-400ms latency)
```

### Parent-Child Retrieval — `useParentChild: true`

```
Requires: documents ingested with ParentChildChunker
          (child chunks have parentChunkId set)

Standard: retrieve chunks → send to LLM (may be only 256 tokens of context)
P-C:      retrieve child chunks (precise match, small window)
          → expand to parent chunks (full 1024-token context window)
          → send parent content to LLM

Why it helps: Small chunks give precise semantic matches; large parent chunks give
              the LLM full surrounding context for better generation.
Best for: Dense technical documents where precise matching + full context both matter.
Cost: +1 batch DB lookup (getParentChunks, typically <5ms)
```

### Query Decomposition — `useDecomposition: true`

Routes through `decomposedQueryPipeline()` instead of `queryPipeline()`:

```
complex query
    │
    ▼  QueryDecomposer.decompose(query)     [decomposer.ts]
    │  Groq("break into 1-4 sub-questions") → ["sub-q1", "sub-q2", "sub-q3"]
    │  Fallback: original query if parse fails
    │
    ▼  Promise.all(subQueries.map(sq => embed + retrieve + rerank))
    │  Each sub-query runs the full retrieval stack independently
    │
    ▼  Merge + dedup chunks by chunk ID
    │  Sort by score desc, slice to RERANKED_TOP_K × 2
    │
    ▼  GroqGenerator.generate(originalQuery, mergedChunks, { history })
    │  Final answer uses original query — not the sub-queries
    │
    ▼  Sub-queries persisted to query_decompositions table (async)

Why it helps: A single retrieval pass can only retrieve chunks relevant to one "angle"
              of the question. Fan-out retrieval covers multiple document sections.
Best for: Comparative questions ("compare Q3 and Q4"), multi-part questions,
          temporal questions ("how did X change over time?").
Cost: +1 Groq call (decomposition) + N extra retrieval round-trips
```

---

## 7. Latency Budget

Target: **800ms end-to-end from request to first streamed token** (standard pipeline)

| Stage | Budget | Monitoring |
|---|---|---|
| Query Embedding | 50ms | `console.time('[embedder]')` |
| HyDE Expansion (optional) | +300ms | `console.time('[pipeline] hyde expand')` |
| Dense ANN Search | 20ms | `console.warn` if `> LATENCY_BUDGET.VECTOR_SEARCH` |
| BM25 Full-text Search | 15ms | runs in parallel with dense |
| RRF Fusion (in-memory) | <1ms | — |
| Reranking | 30ms | `console.warn` if `> LATENCY_BUDGET.RERANKING` |
| Parent expansion (optional) | ~5ms | — |
| LLM First Token | 600ms | `console.warn` if TTFT `> LATENCY_BUDGET.LLM_FIRST_TOKEN` |
| Overhead | 100ms | Next.js handler + JSON + DB writes |
| **Total (standard)** | **800ms** | `console.warn` if `e2e > LATENCY_BUDGET.TOTAL` |

Latency budgets defined in `packages/config/src/constants.ts`.

---

## 8. Database Schema

### `documents`

```sql
CREATE TYPE document_status AS ENUM ('pending', 'processing', 'indexed', 'failed');

CREATE TABLE documents (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  filename      TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  status        document_status NOT NULL DEFAULT 'pending',
  error_message TEXT,
  raw_content   BYTEA,              -- stored for re-indexing without re-upload
  created_at    TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMP NOT NULL DEFAULT NOW()
);
```

### `chunks`

```sql
CREATE TABLE chunks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id      UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  content          TEXT NOT NULL,
  chunk_index      INTEGER NOT NULL,
  embedding        vector(1536),          -- null for parent chunks (no ANN index)
  parent_chunk_id  UUID,                  -- null for standard/parent; set for child chunks
  created_at       TIMESTAMP NOT NULL DEFAULT NOW()
);

-- HNSW index for cosine similarity ANN search (O(log n))
CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops);

-- GIN index for BM25 full-text search (optional but recommended at scale)
-- CREATE INDEX ON chunks USING gin(to_tsvector('english', content));
```

### `conversations` and `messages`

```sql
CREATE TABLE conversations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title      TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE messages (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL,    -- 'user' | 'assistant'
  content         TEXT NOT NULL,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);
```

### `collections` and `document_collections`

```sql
CREATE TABLE collections (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL,
  description TEXT,
  created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE document_collections (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  collection_id UUID NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  document_id   UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  added_at      TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE (collection_id, document_id)   -- one document per collection at most once
);
```

### `query_logs`

```sql
CREATE TABLE query_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  collection_id   UUID REFERENCES collections(id) ON DELETE SET NULL,
  query           TEXT NOT NULL,
  answer          TEXT,             -- filled after stream completes
  latency_ms      INTEGER,
  chunk_count     INTEGER,
  citation_count  INTEGER,
  faithfulness    REAL,             -- LLM-as-judge score [0,1], -1 = eval failed
  relevance       REAL,             -- LLM-as-judge score [0,1], -1 = eval failed
  model           TEXT,
  created_at      TIMESTAMP NOT NULL DEFAULT NOW()
);
```

### `query_decompositions`

```sql
CREATE TABLE query_decompositions (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  query_log_id   UUID REFERENCES query_logs(id) ON DELETE CASCADE,
  sub_query      TEXT NOT NULL,
  sub_query_index INTEGER NOT NULL,
  created_at     TIMESTAMP NOT NULL DEFAULT NOW()
);
```

### Entity Relationship

```
documents ──────────────────────────────── chunks
  id (PK) ──┐                               id (PK)
             │ 1:many                        document_id (FK) → documents.id
             └──────────────────────────────  parent_chunk_id (self-FK, nullable)
                                              embedding ← HNSW index

documents ──────────────────────────────── document_collections ─── collections
  id (PK) ──────────────────────────────── document_id               id (PK)
                                           collection_id ────────────

conversations ────────────────────────── messages
  id (PK) ──────────────────────────────  conversation_id (FK)

query_logs ──────────────────────────── query_decompositions
  id (PK) ──────────────────────────────  query_log_id (FK)
  conversation_id (nullable FK)
  collection_id (nullable FK)
```

---

## 9. API Routes Reference

### Documents

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/documents` | Upload file (multipart), max 4 MiB; 201 indexed after ingestion |
| `GET` | `/api/documents` | List all documents with status |
| `GET` | `/api/documents/:id` | Document detail + chunk count |
| `DELETE` | `/api/documents/:id` | Delete document + cascade chunks; 204 |
| `POST` | `/api/documents/:id/reindex` | Delete chunks + re-ingest from stored `raw_content`; 200 indexed on completion |

Sources for upload/reindex: [`upload:28,114–122`](../apps/web/app/api/documents/route.ts#L28), [`reindex:79–97`](../apps/web/app/api/documents/[id]/reindex/route.ts#L79-L97).

### Chat

A stream failure after HTTP headers sends terminal `event: error` with `code: "STREAM_INTERRUPTED"`, without `[DONE]`. Source: [`chat:175–183`](../apps/web/app/api/chat/route.ts#L175-L183).

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/chat` | RAG query → SSE stream + conversation persistence + evaluation |

Request body:
```json
{
  "query": "string (1-2000 chars, required)",
  "conversationId": "uuid (optional)",
  "collectionId": "uuid (optional) — scope retrieval to this collection",
  "useHyde": "boolean (optional) — enable HyDE retrieval",
  "useDecomposition": "boolean (optional) — enable query decomposition"
}
```

Response headers: `X-Pipeline-Latency-Ms`, `X-Conversation-Id`

### Conversations

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/conversations` | List all conversations (newest first) |
| `GET` | `/api/conversations/:id` | Conversation with all messages |

### Collections

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/collections` | List all collections |
| `POST` | `/api/collections` | Create a collection |
| `GET` | `/api/collections/:id` | Collection detail + member documents |
| `PATCH` | `/api/collections/:id` | Update name/description |
| `DELETE` | `/api/collections/:id` | Delete collection (cascade memberships) |
| `POST` | `/api/collections/:id/documents` | Add document to collection (idempotent) |
| `DELETE` | `/api/collections/:id/documents` | Remove document from collection |

### Analytics

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/analytics` | Query stats: latency percentiles, quality scores, daily volume, top docs |

---

## 10. Design Patterns Quick Reference

| Pattern | File(s) | Description |
|---|---|---|
| **Result Monad** | `packages/config/src/types.ts` | `{ ok: true; value: T } \| { ok: false; error: E }` — no raw throws |
| **Strategy** | `packages/rag-core/src/interfaces.ts` | 5 interfaces for 5 stages — swap Groq for Anthropic in one line |
| **Repository** | `packages/db/src/repository.ts` | All SQL in one file — 30+ typed functions |
| **Railway-Oriented** | `packages/rag-core/src/pipeline.ts` | `if (!result.ok) return fail(...)` — short-circuit on failure |
| **Hexagonal Architecture** | All of `packages/rag-core` | Zero DB/HTTP imports — purely domain logic |
| **Lazy Singleton via Proxy** | `packages/db/src/client.ts` | `createClient()` deferred until first property access |
| **Fail Fast** | `packages/config/src/env.ts` | Zod validation at startup — crash with clear error on misconfiguration |
| **Await within request** | [`apps/web/app/api/documents/route.ts:114–122`](../apps/web/app/api/documents/route.ts#L114-L122) | Await ingestion; 201 indexed on success |
| **TransformStream Interception** | `apps/web/app/api/chat/route.ts` | Intercepts SSE bytes mid-flight to accumulate assistant text for DB |
| **Schema-First Types** | `packages/db/src/schema.ts` | Types derived from Drizzle schema with `$inferSelect`/`$inferInsert` |
| **RRF Fusion** | `packages/rag-core/src/hybrid-retriever.ts` | Merges dense + sparse rank lists: `score += 1/(K + rank + 1)` |
| **LLM-as-Judge** | `packages/rag-core/src/evaluator.ts` | Temperature=0 Groq call → JSON `{faithfulness, relevance}` scores |

Full explanations: [docs/design-patterns.md](design-patterns.md)

---

## 11. Infrastructure

### `infra/docker-compose.yml`

| Service | Port | Purpose |
|---|---|---|
| `postgres` | 5432 | PostgreSQL 16 with pgvector extension |
| `adminer` | 8080 | Web-based database browser (`http://localhost:8080`) |

### Running the database

```bash
cd infra
docker-compose up -d      # start in background
pnpm db:push              # apply schema to the running database
docker-compose down       # stop (data persisted in Docker volume)
docker-compose down -v    # stop AND delete all data (start fresh)
```

### Optional performance index

After `db:push`, create a GIN index for BM25 full-text search (recommended for >10,000 chunks):

```sql
CREATE INDEX ON chunks USING gin(to_tsvector('english', content));
```

---

## 12. Environment Variables Reference

Defined and validated in `packages/config/src/env.ts`:

| Variable | Required | Example | Description |
|---|---|---|---|
| `DATABASE_URL` | Yes | `postgresql://nimbus:nimbus@localhost:5432/nimbus_db` | PostgreSQL connection string |
| `OPENAI_API_KEY` | Yes | `sk-proj-...` | For `text-embedding-3-small` |
| `GROQ_API_KEY` | Yes | `gsk_...` | For `llama-3.3-70b-versatile` (chat + evaluation + HyDE + decomposition) |
| `NODE_ENV` | No | `development` | Enables `console.time` profiling |
| `NEXT_PUBLIC_APP_URL` | No | `http://localhost:3000` | Full public URL |
| `SKIP_ENV_VALIDATION` | No | `1` | Bypass Zod validation (vitest, CI) |

All variables set in `.env.local` (never committed). Copy from `.env.example`.
