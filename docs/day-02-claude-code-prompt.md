# Project Nimbus — Codebase Analysis & Day 02 Claude Code Prompt

---

## CODEBASE ANALYSIS (Read Before Acting)

### What Is Already 100% Complete

Everything through Day 01 is done. Do NOT re-implement or re-verify any of this.

**`packages/config/src/`** — fully implemented:
- `types.ts` — `Result<T>` monad (`{ ok: true; value: T } | { ok: false; error: AppError }`), `AppError`, `Chunk`, `RetrievedChunk`, `Document`, `Query`
- `constants.ts` — `EMBEDDING_DIM = 1536`, `OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small'`, `GROQ_CHAT_MODEL`, `MAX_CHUNK_SIZE`, `CHUNK_OVERLAP`, `DEFAULT_TOP_K`, `RERANKED_TOP_K`, `LATENCY_BUDGET`
- `env.ts` — Zod `safeParse` with `SKIP_ENV_VALIDATION` + Edge Runtime guard; validates `GROQ_API_KEY`, `OPENAI_API_KEY`, `DATABASE_URL`, `NODE_ENV`, `NEXT_PUBLIC_APP_URL`
- `index.ts` — barrel export of all three

**`packages/db/src/`** — schema and client done, repository missing:
- `schema.ts` ✅ — `vector(1536)`, `documentStatusEnum`, `documents`, `chunks`, all four `$inferSelect`/`$inferInsert` types
- `client.ts` ✅ — `globalThis._nimbusDb` singleton guard, `prepare: false` for pgvector, re-exports schema
- `index.ts` ✅ — exports `db` + schema
- `drizzle.config.ts` ✅ — loads `.env.local` from project root, correct `dialect: 'postgresql'`
- **`repository.ts` — DOES NOT EXIST. This is your only task today.**

**`packages/rag-core/src/`** — interfaces done, all implementations missing:
- `interfaces.ts` ✅ — Strategy interfaces: `Chunker`, `Embedder`, `Retriever`, `Reranker`, `Generator`
- `index.ts` ✅ — exports interfaces, stubs commented out
- `vitest.config.ts` ✅ — loads `.env.local`, `environment: 'node'`
- `__tests__/placeholder.test.ts` ✅ — wiring check
- `__tests__/smoke.test.ts` ✅ — OpenAI dimension verification

**`infra/`** — both files present and correct:
- `docker-compose.yml` ✅ — `pgvector/pgvector:pg16`, mounts `./init.sql`, healthcheck
- `init.sql` ✅ — `CREATE EXTENSION IF NOT EXISTS vector`

**`apps/web/`** — scaffold only, no business logic:
- `package.json` ✅ — imports `@nimbus/config`, `@nimbus/db`, `@nimbus/rag-core`
- `app/layout.tsx` ✅, `app/page.tsx` (default Next.js, will be replaced Day 08)

**`pnpm-lock.yaml`** — fully resolved, all deps installed.

---

### Critical Type Contract — Read This Before Writing Any Code

The `Result<T>` type in `packages/config/src/types.ts` is:

```typescript
type Result<T, E extends AppError = AppError> =
  | { ok: true; value: T }
  | { ok: false; error: E }
```

**This is `ok`/`value`, NOT `success`/`data`.** Every function you write must use this exact shape. Do not deviate.

The `AppError` interface is:
```typescript
interface AppError {
  code: string;
  message: string;
  cause?: unknown;
}
```

Use `code` values in SCREAMING_SNAKE_CASE (e.g., `'DB_INSERT_FAILED'`, `'DOCUMENT_NOT_FOUND'`).

---

### What Comes After Day 02 (for context only — do NOT implement today)

| Day | Deliverable |
|-----|-------------|
| Day 03 | `chunker.ts` (FixedSizeChunker) + `embedder.ts` (OpenAIEmbedder) + unit tests |
| Day 04 | `retriever.ts` (PgVectorRetriever) + `reranker.ts` (HeuristicReranker) + unit tests |
| Day 05 | `generator.ts` (GroqGenerator) + `parsers.ts` (PDF/MD/TXT) + unit tests |
| Day 06 | `pipeline.ts` — ingestion + query orchestrators |
| Day 07 | `POST /api/documents`, `POST /api/chat` (SSE) route handlers |
| Day 08 | Upload UI + Chat UI + E2E latency verification |

---

## YOUR MISSION: Day 02 — Repository Layer

### Scope

Create exactly ONE file: **`packages/db/src/repository.ts`**

Update exactly ONE file: **`packages/db/src/index.ts`** (add repository exports)

Create exactly ONE documentation file: **`docs/implementation/day-02-repository.md`**

Make exactly TWO commits (detailed below).

Nothing else. Do not touch any other file.

---

## STEP 1 — Read These Files Before Writing Anything

```
packages/config/src/types.ts
packages/config/src/constants.ts
packages/db/src/schema.ts
packages/db/src/client.ts
packages/db/src/index.ts
docs/roadmap/day-02.md
.antigravity/rules.md
```

After reading, print a one-paragraph summary of what `repository.ts` must do, who calls it, and why it must never contain Drizzle queries in `rag-core`. This confirms you understood the architecture before writing code.

---

## STEP 2 — Implement `packages/db/src/repository.ts`

### 2a. File Header

The file must begin with:

```typescript
/**
 * @module repository
 * @description Single source of truth for all database access in Project Nimbus.
 *
 * PATTERN: Repository — provides a typed, collection-like interface over the DB.
 * Calling code (rag-core, API routes) never imports Drizzle or writes SQL.
 * This means the DB layer is replaceable without touching business logic.
 *
 * [INTERVIEW ANCHOR] The Repository Pattern (Eric Evans, Domain-Driven Design)
 * separates persistence concerns from domain logic. In interviews:
 * "I centralised all DB access in repository.ts so rag-core has zero DB imports —
 * every pipeline stage is unit-testable without a real Postgres instance."
 *
 * Error handling: every function returns Result<T>. Errors are NEVER thrown.
 * Latency: every function wraps its DB call with console.time in development.
 */
```

### 2b. Imports

```typescript
import { eq, sql } from 'drizzle-orm';
import { db, documents, chunks } from './index';
import type { Result, AppError } from '@nimbus/config';
import type { DocumentRow, NewDocumentRow, ChunkRow, NewChunkRow } from './schema';
```

### 2c. The Eight Functions (implement all of these exactly)

#### Function 1: `createDocument`

```typescript
/**
 * Insert a new document record into the documents table.
 *
 * PATTERN: Repository write — inserts and returns the full created row.
 * Status defaults to 'pending' (set in schema default).
 *
 * @param data - NewDocumentRow: { filename, mimeType, status? }
 * @returns Result<DocumentRow> — the full inserted row with generated id + timestamps
 *
 * [INTERVIEW ANCHOR] Returning the full row (not just the id) avoids a
 * follow-up SELECT. Drizzle's `.returning()` maps to `INSERT ... RETURNING *`
 * in PostgreSQL — a single round-trip.
 */
export async function createDocument(
  data: NewDocumentRow
): Promise<Result<DocumentRow>>
```

**Implementation notes:**
- Use `db.insert(documents).values(data).returning()`
- Return `rows[0]` if it exists, else `{ ok: false, error: { code: 'DB_INSERT_FAILED', ... } }`
- Wrap in `try/catch`; on catch: `{ ok: false, error: { code: 'DB_INSERT_FAILED', message: e.message, cause: e } }`
- Add `console.time('[repository] createDocument')` / `console.timeEnd(...)` gated on `process.env.NODE_ENV === 'development'`

---

#### Function 2: `getDocumentById`

```typescript
/**
 * Fetch a single document by its UUID primary key.
 *
 * @param id - UUID string
 * @returns Result<DocumentRow | null> — null when not found (not an error)
 *
 * [INTERVIEW ANCHOR] Returning null vs. returning an error is a deliberate
 * semantic choice: "not found" is a valid outcome, not an exception.
 * This maps to HTTP 404 at the route handler, not HTTP 500.
 */
export async function getDocumentById(
  id: string
): Promise<Result<DocumentRow | null>>
```

**Implementation notes:**
- Use `db.select().from(documents).where(eq(documents.id, id)).limit(1)`
- Return `rows[0] ?? null` wrapped in `{ ok: true, value: ... }`

---

#### Function 3: `updateDocumentStatus`

```typescript
/**
 * Update a document's processing status and optionally set an error message.
 *
 * Called at each stage of the ingestion pipeline:
 *   pending → processing → indexed (success)
 *   pending → processing → failed  (error)
 *
 * @param id - Document UUID
 * @param status - One of: 'pending' | 'processing' | 'indexed' | 'failed'
 * @param errorMessage - Set when status = 'failed'; stores the pipeline error detail
 * @returns Result<DocumentRow> — the updated row
 *
 * PATTERN: Status Machine — the document moves through discrete states.
 * [INTERVIEW ANCHOR] This is a simplified state machine. In production you'd
 * add a transition guard to prevent illegal state changes (e.g., 'indexed' → 'pending').
 */
export async function updateDocumentStatus(
  id: string,
  status: DocumentRow['status'],
  errorMessage?: string
): Promise<Result<DocumentRow>>
```

**Implementation notes:**
- Use `db.update(documents).set({ status, errorMessage: errorMessage ?? null, updatedAt: new Date() }).where(eq(documents.id, id)).returning()`
- If no row returned: `{ ok: false, error: { code: 'DOCUMENT_NOT_FOUND', message: `Document ${id} not found` } }`

---

#### Function 4: `listDocuments`

```typescript
/**
 * Return all documents ordered by creation time (newest first).
 * Used by the document list UI component and GET /api/documents.
 *
 * @returns Result<DocumentRow[]> — may be empty array (not an error)
 */
export async function listDocuments(): Promise<Result<DocumentRow[]>>
```

**Implementation notes:**
- Use `db.select().from(documents).orderBy(sql`${documents.createdAt} DESC`)`
- Empty array is a valid `{ ok: true, value: [] }` — never an error

---

#### Function 5: `deleteDocument`

```typescript
/**
 * Delete a document and all its chunks (cascade delete via FK constraint).
 *
 * [INTERVIEW ANCHOR] The FK `onDelete: 'cascade'` on chunks.documentId means
 * Postgres atomically deletes all child chunks when the parent document is
 * deleted — no application-level loop needed. This is standard relational hygiene.
 *
 * @param id - Document UUID
 * @returns Result<void>
 */
export async function deleteDocument(id: string): Promise<Result<void>>
```

**Implementation notes:**
- Use `db.delete(documents).where(eq(documents.id, id))`
- Return `{ ok: true, value: undefined }`

---

#### Function 6: `insertChunks`

```typescript
/**
 * Batch-insert an array of chunks (with embeddings attached) into the chunks table.
 *
 * Called by the ingestion pipeline after the Embedder stage completes.
 * Each chunk must have embedding populated before this function is called.
 *
 * @param chunkData - Array of NewChunkRow (must include embedding)
 * @returns Result<ChunkRow[]> — the inserted rows with generated ids
 *
 * [INTERVIEW ANCHOR] Batch insert (`INSERT INTO chunks VALUES (...), (...), ...`)
 * is O(1) round trips regardless of chunk count vs O(n) for sequential inserts.
 * Postgres can insert ~10k rows/sec over a local connection — this is never the bottleneck.
 */
export async function insertChunks(
  chunkData: NewChunkRow[]
): Promise<Result<ChunkRow[]>>
```

**Implementation notes:**
- Guard: if `chunkData.length === 0` return `{ ok: true, value: [] }` immediately
- Use `db.insert(chunks).values(chunkData).returning()`

---

#### Function 7: `findSimilarChunks` — THE MOST IMPORTANT FUNCTION

```typescript
/**
 * Find the top-K chunks most semantically similar to a query embedding.
 *
 * Uses pgvector's cosine distance operator (<=>).
 * Returns chunks ordered by similarity score descending (most relevant first).
 *
 * PATTERN: Repository query — all vector math stays in SQL, not in JS.
 *
 * [INTERVIEW ANCHOR — CRITICAL FOR INTERVIEWS]
 *
 * The <=> operator is pgvector's COSINE DISTANCE (range [0, 2] for normalized vectors,
 * where 0 = identical). We convert to SIMILARITY by computing 1 - distance,
 * giving a score in [0, 1] where 1 = identical.
 *
 * For L2-normalized vectors (which our embedder produces), cosine similarity
 * equals the dot product. pgvector's HNSW index uses this for O(log n) ANN.
 *
 * Why raw SQL here and not Drizzle ORM syntax?
 * Drizzle does not yet have native pgvector operator support. We use the
 * `sql` tagged template from drizzle-orm, which safely parameterises the query.
 * This is the accepted community pattern as of 2025.
 *
 * @param queryEmbedding - L2-normalized float array of length EMBEDDING_DIM (1536)
 * @param topK - Maximum number of chunks to return (typically DEFAULT_TOP_K = 10)
 * @param minScore - Optional minimum similarity threshold [0, 1]. Default: 0 (no filter)
 * @returns Result<Array<ChunkRow & { score: number }>> — ranked by score descending
 */
export async function findSimilarChunks(
  queryEmbedding: number[],
  topK: number,
  minScore: number = 0
): Promise<Result<Array<ChunkRow & { score: number }>>>
```

**Implementation — exact SQL to use:**

```typescript
// Serialize embedding to pgvector wire format: "[0.1,0.2,...]"
const vectorStr = `[${queryEmbedding.join(',')}]`;

const rows = await db.execute(sql`
  SELECT
    id,
    document_id,
    content,
    chunk_index,
    embedding,
    created_at,
    1 - (embedding <=> ${vectorStr}::vector) AS score
  FROM chunks
  WHERE 1 - (embedding <=> ${vectorStr}::vector) >= ${minScore}
  ORDER BY embedding <=> ${vectorStr}::vector ASC
  LIMIT ${topK}
`);
```

**Post-processing:** Map the raw rows from `db.execute` into typed objects. The `score` comes back as a string from Postgres — parse it: `Number(row.score)`.

**Latency guard:** This function MUST have `console.time('[repository] findSimilarChunks')` / `console.timeEnd(...)`. Also log a warning if elapsed > 20ms (the budget from `LATENCY_BUDGET.VECTOR_SEARCH`):

```typescript
const elapsed = performance.now() - start;
if (process.env.NODE_ENV === 'development' && elapsed > LATENCY_BUDGET.VECTOR_SEARCH) {
  console.warn(`[repository] ⚠️ findSimilarChunks exceeded ${LATENCY_BUDGET.VECTOR_SEARCH}ms budget: ${elapsed.toFixed(1)}ms`);
}
```

---

#### Function 8: `deleteChunksByDocumentId`

```typescript
/**
 * Delete all chunks belonging to a specific document.
 *
 * Used to clear stale chunks before re-indexing a document.
 * (Alternative to deleteDocument when you want to keep the metadata row.)
 *
 * @param documentId - Parent document UUID
 * @returns Result<void>
 */
export async function deleteChunksByDocumentId(
  documentId: string
): Promise<Result<void>>
```

**Implementation notes:**
- Use `db.delete(chunks).where(eq(chunks.documentId, documentId))`

---

### 2d. Latency Helper (add at top of file, before the functions)

```typescript
/** Shared latency timer helper — dev-only, zero overhead in production */
function devTimer(label: string) {
  if (process.env['NODE_ENV'] !== 'development') return { end: () => {} };
  const start = performance.now();
  return {
    end: (budgetMs?: number) => {
      const elapsed = performance.now() - start;
      console.timeEnd(label);
      if (budgetMs && elapsed > budgetMs) {
        console.warn(`[repository] ⚠️ ${label} exceeded ${budgetMs}ms budget — actual: ${elapsed.toFixed(1)}ms`);
      }
    },
  };
}
```

Use this in each function:
```typescript
const timer = devTimer('[repository] createDocument');
// ... function body ...
timer.end();
```

---

## STEP 3 — Update `packages/db/src/index.ts`

Add the repository exports:

```typescript
export { db } from './client';
export * from './schema';
export * from './repository'; // ← ADD THIS
```

---

## STEP 4 — Create `docs/implementation/day-02-repository.md`

This file must explain the repository to Atin in plain English, as if you are a senior engineer writing onboarding documentation. It must cover ALL of the following sections, in order:

### Required Sections in the Documentation File

**1. What Problem Does This Solve?**
Explain why having raw Drizzle queries scattered across pipeline files would be bad. Explain what the Repository Pattern buys us (testability, replaceability, separation of concerns). Be concrete — give an example of the problem.

**2. The Pattern: Repository**
Define the Repository Pattern in 2–3 sentences. Name it explicitly. Explain where it comes from (Eric Evans / DDD). Show a before/after code comparison: messy inline Drizzle query in `embedder.ts` vs clean repository function call.

**3. File Structure and Responsibility Split**
Explain why `repository.ts` is in `packages/db` and not in `packages/rag-core`. Draw the dependency diagram in ASCII:
```
rag-core pipeline stages
      ↓ calls
packages/db/repository.ts
      ↓ uses
packages/db/client.ts (Drizzle instance)
      ↓ connects to
PostgreSQL 16 + pgvector
```

**4. The Result<T> Contract**
Explain the Result monad. Show exact TypeScript examples. Explain why we use `ok`/`value` instead of try/catch. Compare to Go's `value, error` return convention. Show how a caller consumes a Result:
```typescript
const result = await createDocument({ filename: 'doc.pdf', mimeType: 'application/pdf', status: 'pending' });
if (!result.ok) {
  console.error(result.error.code, result.error.message);
  return result; // propagate up
}
// result.value is DocumentRow — TypeScript knows this is safe
console.log(result.value.id);
```

**5. Function-by-Function Reference**
For EACH of the 8 functions, write:
- What it does (1 sentence)
- When it's called in the pipeline (e.g., "Called by `ingestDocument` orchestrator after the document record is created")
- The SQL it generates (approximate — doesn't need to be exact)
- Any gotchas or important behaviour

**6. The `findSimilarChunks` Deep Dive** (this section alone should be ~300 words)
- What `<=>` means in pgvector (cosine distance, not similarity)
- Why we compute `1 - distance` to get similarity
- Why we use raw `sql` template instead of Drizzle ORM methods
- What `::vector` cast does in PostgreSQL
- Why we L2-normalize embeddings before storing them (preview of what the Embedder will do)
- The HNSW index and why it makes this fast
- The latency budget (20ms) and what would happen if we removed the index

**7. Testing Strategy**
Explain how you would test this in isolation (mock the Drizzle `db` object, since we don't want a real DB in unit tests). Show a sketch of what a test for `createDocument` would look like using Vitest. Note: the actual test file is NOT written today — it comes when we have the full pipeline to test against.

**8. Commit Reference**
Document the exact two commits made for this day and what each changed.

**9. Interview Study Notes**
Write a bullet list of 5–8 things Atin should be able to explain from memory after studying this file. Example bullet: "The <=> operator is pgvector's cosine distance, not cosine similarity. I convert it with 1 - distance."

---

## STEP 5 — TypeScript Verification

Run these commands in order. Each must pass before moving to the next.

```bash
# 1. Type-check only the db package (fast feedback loop)
pnpm --filter @nimbus/db exec tsc --noEmit

# 2. Full monorepo typecheck
pnpm typecheck

# 3. Confirm the rag-core placeholder test still passes (smoke check)
pnpm test
```

If any command fails, fix the error before proceeding to commits. Do not commit code that fails typecheck.

---

## STEP 6 — Commits

Make exactly **two** atomic Git commits. Follow conventional commits format precisely.

### Commit 1: The Implementation

```
feat(db): implement repository layer with typed CRUD and vector search

Add packages/db/src/repository.ts with 8 typed functions that form the
sole database access layer for Project Nimbus.

Functions:
- createDocument / getDocumentById / updateDocumentStatus
- listDocuments / deleteDocument
- insertChunks / findSimilarChunks / deleteChunksByDocumentId

Key decisions:
- All functions return Result<T> — no raw throws in DB layer
- findSimilarChunks uses pgvector <=> cosine distance via sql template
- Latency guards warn when findSimilarChunks exceeds 20ms budget
- devTimer helper adds zero overhead in production (NODE_ENV guard)

PATTERN: Repository (Eric Evans / DDD)
[INTERVIEW ANCHOR] rag-core has zero DB imports — fully unit-testable
```

Stage: `packages/db/src/repository.ts` + `packages/db/src/index.ts`

### Commit 2: The Documentation

```
docs(db): add Day 02 repository implementation guide

Add docs/implementation/day-02-repository.md covering:
- Repository pattern motivation and structure
- Result<T> monad contract and caller examples
- Function-by-function reference with pipeline context
- findSimilarChunks deep dive (pgvector, cosine distance, HNSW)
- Testing strategy sketch
- Interview study notes
```

Stage: `docs/implementation/day-02-repository.md`

---

## OPERATING RULES (from .antigravity/rules.md — must follow)

- **Teach Before You Touch** (§3.1): print your architectural summary before writing any code
- **Atomic Changes** (§3.2): complete one file fully before the next
- **Result Monad** (§3.3): if ANY function violates `Result<T>`, fix it before committing
- **Latency Awareness** (§3.4): `findSimilarChunks` MUST have the latency guard
- **Schema Discipline** (§3.5): do not touch `schema.ts` — it is complete
- **Type Safety** (§3.6): no `any` anywhere; use `unknown` + type guard if needed
- **No Auto-Pilot** (§4.1): implement one function at a time, annotate each before moving on

---

## WHAT NOT TO DO

- Do NOT create `packages/rag-core/src/chunker.ts` — Day 03
- Do NOT create any API route handlers — Day 07
- Do NOT modify `schema.ts` — it is final
- Do NOT use `any` — use `unknown` and narrow, or use the Drizzle-inferred types
- Do NOT create a separate `AppError` class — use the `AppError` interface from `@nimbus/config`
- Do NOT use `throw` in the repository — use `Result<T>` exclusively
- Do NOT modify `packages/config/src/` — it is complete

---

## FINAL VERIFICATION CHECKLIST

Before calling this day done, confirm every item:

```
[ ] pnpm --filter @nimbus/db exec tsc --noEmit → zero errors
[ ] pnpm typecheck → zero errors across all packages
[ ] pnpm test → placeholder test + smoke test still pass
[ ] repository.ts has all 8 functions
[ ] Every function returns Result<T> (ok/value shape)
[ ] findSimilarChunks has the <=> operator and 1 - distance score
[ ] findSimilarChunks has the 20ms latency budget warning
[ ] devTimer helper exists and is used in all functions
[ ] Every function has a complete JSDoc block with @param and @returns
[ ] Every non-trivial concept has an [INTERVIEW ANCHOR] comment
[ ] packages/db/src/index.ts exports all repository functions
[ ] docs/implementation/day-02-repository.md exists with all 9 sections
[ ] Exactly 2 commits made with conventional commit format
[ ] No other files were modified
```

---

## AFTER THIS SESSION — What Day 03 Needs

When Day 02 is done and verified, Day 03 will implement `chunker.ts` and `embedder.ts`. The embedder will use `openai` (already in `packages/rag-core/package.json`) with `text-embedding-3-small`. It will L2-normalize every vector before returning it. The chunker will use `gpt-tokenizer` (already installed) to split text into 512-token windows with 64-token overlap.

Do not implement these today. This is informational context only.
