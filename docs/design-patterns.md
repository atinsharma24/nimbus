# Design Patterns

> Every significant design decision in Project Nimbus was deliberate. This document explains each pattern used — what it is, why it was chosen, and exactly where you can see it in the code.

---

## Table of Contents

1. [Result Monad — explicit error handling](#1-result-monad--explicit-error-handling)
2. [Strategy Pattern — swappable pipeline stages](#2-strategy-pattern--swappable-pipeline-stages)
3. [Repository Pattern — all SQL in one place](#3-repository-pattern--all-sql-in-one-place)
4. [Railway-Oriented Programming — short-circuit on failure](#4-railway-oriented-programming--short-circuit-on-failure)
5. [Hexagonal Architecture — business logic with no framework imports](#5-hexagonal-architecture--business-logic-with-no-framework-imports)
6. [Lazy Singleton via Proxy — safe DB connection pooling](#6-lazy-singleton-via-proxy--safe-db-connection-pooling)
7. [Fail Fast — Zod environment validation](#7-fail-fast--zod-environment-validation)
8. [Fire-and-Forget — async background tasks](#8-fire-and-forget--async-background-tasks)

---

## 1. Result Monad — explicit error handling

**Files:** [`packages/config/src/types.ts`](../packages/config/src/types.ts) | All repository and pipeline functions

### The problem with `throw`

In JavaScript/TypeScript, any function can throw at any time. The type system doesn't tell you what exceptions a function might throw. This means:

```typescript
// What happens if this throws? You might not even know it can.
const vector = await embedder.embed(text);
// Somewhere in the stack, an uncaught promise rejection crashes the request
```

You end up wrapping everything in `try/catch` — but callers often forget, and when they do, errors silently bubble up and crash things unexpectedly.

### The Result type

A `Result<T>` is either a success (`ok: true, value: T`) or a failure (`ok: false, error: AppError`). The caller is *forced* to check `ok` before accessing `value`:

```typescript
// packages/config/src/types.ts
type Result<T, E extends AppError = AppError> =
  | { ok: true; value: T }
  | { ok: false; error: E };
```

Usage in the codebase:

```typescript
// packages/rag-core/src/embedder.ts
async embed(text: string): Promise<Result<number[]>> {
  try {
    const response = await this.client.embeddings.create({ ... });
    return { ok: true, value: l2Normalize(response.data[0].embedding) };
  } catch (cause) {
    return { ok: false, error: { code: 'EMBEDDER_API_ERROR', message: '...', cause } };
  }
}

// packages/rag-core/src/pipeline.ts — caller must handle both branches
const embedResult = await embedder.embed(query);
if (!embedResult.ok) return embedResult;        // failure: propagate up
const vector = embedResult.value;               // success: TypeScript now knows this is number[]
```

TypeScript's discriminated union narrows the type: inside the `if (!embedResult.ok)` branch, TypeScript knows `embedResult.error` is defined. Outside it, `embedResult.value` is defined. You can't access `.value` without first checking `.ok`.

### Comparison to other languages

This is the same concept as:
- **Rust:** `Result<T, E>` with `?` operator for propagation
- **Haskell:** `Either Left Right` monad
- **Go:** `value, err := fn()` with `if err != nil` idiom

The key difference from Go: TypeScript's discriminated union means the compiler enforces the check. In Go, `if err != nil` is a convention; you can ignore the error. With `Result<T>`, accessing `.value` on the union type without first checking `.ok` is a TypeScript compile error.

### AppError structure

```typescript
interface AppError {
  code: string;    // machine-readable: 'EMBEDDER_API_ERROR', 'DB_NOT_FOUND', etc.
  message: string; // human-readable: for logs and debugging
  cause?: unknown; // original error, if wrapping a caught exception
}
```

The `code` field enables programmatic error handling (e.g., show a different UI message for `'UNSUPPORTED_MIME_TYPE'` vs `'DB_ERROR'`). The `cause` field preserves the original stack trace for debugging.

---

## 2. Strategy Pattern — swappable pipeline stages

**File:** [`packages/rag-core/src/interfaces.ts`](../packages/rag-core/src/interfaces.ts) | All `rag-core/src/*.ts` implementations

### The Gang of Four definition

The Strategy Pattern defines a *family of algorithms*, encapsulates each one, and makes them interchangeable. Clients use the interface, not the concrete implementation.

### Why this matters for RAG

AI infrastructure changes fast. The best open-source embedding model this year might not be the best next year. The cheapest LLM provider changes monthly. If your code is tightly coupled to specific implementations, every model swap requires rewriting your orchestration logic.

With Strategy, swapping is a one-line change:

```typescript
// Currently:
const embedder: Embedder = new OpenAIEmbedder();

// To switch to a local Ollama model:
// const embedder: Embedder = new OllamaEmbedder();  // same interface, different impl

// To switch to Cohere:
// const embedder: Embedder = new CohereEmbedder();
```

The orchestrator (`pipeline.ts`) doesn't change at all — it only calls `embedder.embed()` and `embedder.embedBatch()`.

### The five interfaces

```typescript
// packages/rag-core/src/interfaces.ts

interface Chunker {
  chunk(text: string, documentId: string, options?: Partial<ChunkOptions>): Result<Chunk[]>;
}

interface Embedder {
  embed(text: string): Promise<Result<number[]>>;
  embedBatch(texts: string[]): Promise<Result<number[][]>>;
}

interface Retriever {
  retrieve(queryEmbedding: number[], options?: Partial<RetrievalOptions>): Promise<Result<RetrievedChunk[]>>;
}

interface Reranker {
  rerank(query: string, chunks: RetrievedChunk[]): Promise<Result<RetrievedChunk[]>>;
}

interface Generator {
  generate(query: string, context: RetrievedChunk[], options?: GeneratorOptions): Promise<Result<ReadableStream>>;
}
```

Current implementations and their upgrade paths:

| Interface | Current | Upgrade Path |
|---|---|---|
| `Chunker` | `FixedSizeChunker` (512 tokens, 64 overlap) | `SentenceChunker` (split at sentence boundaries) |
| `Embedder` | `OpenAIEmbedder` (text-embedding-3-small) | `OllamaEmbedder` (nomic-embed-text, local) |
| `Retriever` | `PgVectorRetriever` (dense only) | `HybridRetriever` (dense + BM25 keyword) |
| `Reranker` | `HeuristicReranker` (position-weighted) | `CrossEncoderReranker` (neural, via @xenova/transformers) |
| `Generator` | `GroqGenerator` (llama-3.3-70b) | `AnthropicGenerator` or `OpenAIGenerator` |

### Dependency injection for tests

The Strategy pattern also makes testing clean. `pipeline.ts` accepts optional component instances:

```typescript
export async function ingestDocument(
  documentId: string,
  content: Buffer | string,
  mimeType: string,
  options?: {
    chunker?: Chunker;
    embedder?: Embedder;
  }
)
```

In tests, you inject mock implementations without any real API calls:

```typescript
// packages/rag-core/__tests__/pipeline.test.ts
const mockEmbedder: Embedder = {
  embed: vi.fn().mockResolvedValue({ ok: true, value: new Array(1536).fill(0.1) }),
  embedBatch: vi.fn().mockResolvedValue({ ok: true, value: [new Array(1536).fill(0.1)] }),
};

await ingestDocument(docId, content, 'text/plain', { embedder: mockEmbedder });
// No real API calls — test runs in milliseconds
```

---

## 3. Repository Pattern — all SQL in one place

**File:** [`packages/db/src/repository.ts`](../packages/db/src/repository.ts)

### The idea

All database access is centralised in one file. No SQL, no Drizzle imports, no raw queries appear anywhere else in the application — only in this file.

Callers see clean, typed function signatures:

```typescript
// What callers see and call:
const result = await createDocument({ filename, mimeType, status: 'pending' });
const result = await findSimilarChunks(queryEmbedding, 10, 0.7);
const result = await updateDocumentStatus(id, 'indexed');

// What those functions actually do (hidden from callers):
await db.insert(documents).values(data).returning();
await db.execute(sql`SELECT ... ORDER BY embedding <=> $1 LIMIT $2`);
await db.update(documents).set({ status }).where(eq(documents.id, id)).returning();
```

### Why this matters

1. **Testability:** To test `pipeline.ts` without a real database, you only need to mock one module (`@nimbus/db`). Without the Repository pattern, you'd have Drizzle imports scattered across many files — each one would need mocking.

2. **Maintainability:** If the database changes (PostgreSQL → MySQL, Drizzle → Prisma), only `repository.ts` changes. The rest of the application is untouched.

3. **Type safety:** Repository functions return typed results based on the Drizzle schema. Callers never deal with raw database rows.

### The eight repository functions

```typescript
// Document operations
createDocument(data: NewDocumentRow): Promise<Result<DocumentRow>>
getDocumentById(id: string): Promise<Result<DocumentRow | null>>
updateDocumentStatus(id, status, errorMessage?): Promise<Result<DocumentRow>>
listDocuments(): Promise<Result<DocumentRow[]>>
deleteDocument(id: string): Promise<Result<void>>

// Chunk operations
insertChunks(chunkRows: NewChunkRow[]): Promise<Result<ChunkRow[]>>
findSimilarChunks(embedding, topK, minScore?): Promise<Result<Array<ChunkRow & { score: number }>>>
deleteChunksByDocumentId(documentId: string): Promise<Result<void>>
```

The naming follows domain language (`createDocument`, `findSimilarChunks`) not ORM language (`db.insert`, `db.query`).

---

## 4. Railway-Oriented Programming — short-circuit on failure

**File:** [`packages/rag-core/src/pipeline.ts`](../packages/rag-core/src/pipeline.ts)

### The railway metaphor

Imagine a train on two parallel tracks:
- **Happy track:** The train moves forward through each station (pipeline step)
- **Error track:** If any station has a problem, the train switches to the error track and bypasses all remaining stations

In code terms: each step returns `Result<T>`. If the result is an error, all subsequent steps are skipped. The error propagates to the top.

### The alternative: callback hell / nested ifs

Without Railway-Oriented Programming, error handling in a multi-step pipeline looks like this:

```typescript
// Without ROP — pyramid of doom
const parseResult = parseDocument(content, mimeType);
if (parseResult.ok) {
  const chunkResult = chunker.chunk(parseResult.value, documentId);
  if (chunkResult.ok) {
    const embedResult = await embedder.embedBatch(...);
    if (embedResult.ok) {
      const insertResult = await insertChunks(...);
      if (insertResult.ok) {
        await updateDocumentStatus(documentId, 'indexed');
        return { ok: true, value: { documentId, chunksCreated: chunks.length } };
      } else {
        await updateDocumentStatus(documentId, 'failed', insertResult.error.message);
        return insertResult;
      }
    } else {
      await updateDocumentStatus(documentId, 'failed', embedResult.error.message);
      return embedResult;
    }
  } else {
    // ...
  }
}
```

This nesting grows linearly with each step and becomes unreadable.

### With Railway-Oriented Programming

```typescript
// packages/rag-core/src/pipeline.ts — clean, linear, reads top-to-bottom

async function fail(error: AppError): Promise<Result<IngestResult>> {
  await updateDocumentStatus(documentId, 'failed', error.message);
  return { ok: false, error };
}

// Step 2: Parse
const parseResult = await parseDocument(content, mimeType);
if (!parseResult.ok) return fail(parseResult.error);  // ← switches to error track

// Step 3: Chunk (only reached if parse succeeded)
const chunkResult = chunker.chunk(parseResult.value, documentId);
if (!chunkResult.ok) return fail(chunkResult.error);  // ← switches to error track

// Step 4: Embed (only reached if chunk succeeded)
const embedResult = await embedder.embedBatch(chunks.map((c) => c.content));
if (!embedResult.ok) return fail(embedResult.error);  // ← switches to error track

// ... each step only runs if ALL previous steps succeeded
```

The pattern is: check `!result.ok`, return early on failure. The happy path reads as a linear sequence of steps. The `fail()` helper centralises the "update status to failed" side effect.

---

## 5. Hexagonal Architecture — business logic with no framework imports

**Files:** All `packages/rag-core/src/*.ts` files

### The "hexagonal" idea

Hexagonal Architecture (also called Ports and Adapters) separates business logic from infrastructure concerns. The core of the application should work regardless of whether you're using PostgreSQL or SQLite, Next.js or Express, OpenAI or Ollama.

In Nimbus, `packages/rag-core` is the **core** (domain logic). It has zero imports from:
- `packages/db` (Drizzle ORM, SQL)
- `next/server` (HTTP)
- Any external service SDK directly (it calls through interfaces)

The **adapters** (infrastructure) live in `packages/db` and `apps/web`. They implement the ports (interfaces) and connect the core to the real world.

### Why this matters for testing

```
Without Hexagonal Architecture:
  To test pipeline.ts → need real PostgreSQL + real OpenAI API key + real Groq API key

With Hexagonal Architecture:
  To test pipeline.ts → inject mock implementations of Chunker, Embedder, Retriever, etc.
  Tests run in milliseconds with no external services
```

### Dependency direction

```
apps/web
  └── imports packages/rag-core  (uses the core)
  └── imports packages/db        (uses the DB adapter)

packages/rag-core
  └── imports packages/config    (shared types only)
  └── DOES NOT import packages/db

packages/db
  └── imports packages/config    (shared types only)
  └── DOES NOT import packages/rag-core
```

`packages/config` is the only module that everything imports — it contains shared types and constants with no business logic.

---

## 6. Lazy Singleton via Proxy — safe DB connection pooling

**File:** [`packages/db/src/client.ts`](../packages/db/src/client.ts)

### The two problems this solves

**Problem 1 — Connection pool exhaustion in development:**  
Next.js uses webpack HMR (Hot Module Replacement): every time you save a file, it re-evaluates the affected module. Without safeguards, saving `client.ts` 10 times would open 10 new PostgreSQL connection pools — each consuming connections from Postgres's 100-connection limit. After enough saves, new connections start failing.

**Problem 2 — Build-time crash:**  
`next build` evaluates every route module to extract metadata (exports, segment config). If `client.ts` calls `new postgres(DATABASE_URL)` at module load time, `next build` in a CI environment (where `DATABASE_URL` is not set) throws immediately.

### The solution: globalThis singleton + Proxy lazy init

```typescript
// packages/db/src/client.ts

// Singleton container on globalThis — survives webpack HMR module re-evaluation
const globalForDb = globalThis as unknown as { _nimbusDb?: DrizzleDb };

// Proxy delays createClient() until the first actual property access (e.g., db.insert)
export const db = new Proxy({} as DrizzleDb, {
  get(_target, prop, receiver) {
    if (!globalForDb._nimbusDb) {
      globalForDb._nimbusDb = createClient();  // called once, then cached on globalThis
    }
    return Reflect.get(globalForDb._nimbusDb, prop, receiver);
  },
});
```

**How the Proxy solves the build problem:**  
During `next build`, Next.js imports `client.ts` to check its exports. The `db` const is set to a Proxy. The Proxy's `get` trap is never triggered — Next.js only reads the module's exports list, not the actual `db.insert` or `db.query` properties. So `createClient()` is never called, and `DATABASE_URL` is never checked.

At server startup (or first request in dev), a route handler calls `db.insert(...)`. That accesses `db.insert` on the Proxy, which triggers the `get` trap, which calls `createClient()` for the first time. `DATABASE_URL` must be set by this point.

**How globalThis solves the HMR problem:**  
On every HMR module reload, the `db` const is set to a new Proxy. But the Proxy reads from `globalForDb._nimbusDb` — which is stored on `globalThis`, not on the module. `globalThis` persists across module reloads in the same Node.js process. So the second time the Proxy's `get` trap runs, `globalForDb._nimbusDb` is already set — it returns the existing pool instead of creating a new one.

---

## 7. Fail Fast — Zod environment validation

**File:** [`packages/config/src/env.ts`](../packages/config/src/env.ts)

### The "Fail Fast" principle

A system that fails immediately with a clear error message is better than one that silently continues with invalid configuration and fails mysteriously 10 minutes later during a live demo.

Nimbus validates all required environment variables at application startup (not at first use) using a Zod schema:

```typescript
// packages/config/src/env.ts
const envSchema = z.object({
  GROQ_API_KEY:   z.string().min(1, 'GROQ_API_KEY is required'),
  OPENAI_API_KEY: z.string().min(1, 'OPENAI_API_KEY is required'),
  DATABASE_URL:   z.string().url('DATABASE_URL must be a valid PostgreSQL connection URL'),
  NODE_ENV:       z.enum(['development', 'production', 'test']).default('development'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('[nimbus/config] Invalid environment variables:');
  console.error(JSON.stringify(parsed.error.flatten().fieldErrors, null, 2));
  throw new Error('[nimbus/config] Invalid environment variables — see above for details.');
}

export const env = parsed.data;
```

If `OPENAI_API_KEY` is missing, you see this immediately at startup — not when the first user uploads a document at 2pm:

```
[nimbus/config] Invalid environment variables:
{
  "OPENAI_API_KEY": ["Required"]
}
Error: [nimbus/config] Invalid environment variables — see above for details.
```

### The build-time escape hatch

`next build` must succeed even without live credentials (in CI, secrets are only available at runtime). Two conditions skip validation:

```typescript
const isBuildPhase = process.env['NEXT_PHASE'] === 'phase-production-build';
const skipValidation = process.env['SKIP_ENV_VALIDATION'] === '1' || isBuildPhase;
```

- `NEXT_PHASE` is set automatically by Next.js during `next build` — no manual configuration needed
- `SKIP_ENV_VALIDATION=1` is used in unit test setup (see `packages/rag-core/vitest.config.ts`)

This preserves the Fail Fast guarantee at runtime while making CI-friendly builds possible.

---

## 8. Fire-and-Forget — async background tasks

**File:** [`apps/web/app/api/documents/route.ts`](../apps/web/app/api/documents/route.ts)

### The problem

Document ingestion (parsing → chunking → embedding → storing) takes 5-30 seconds for a typical PDF. The browser cannot wait that long for an HTTP response — it would appear to hang.

The naive solution is to return a 201 Created only after ingestion completes. The better solution is **fire-and-forget**: return 202 Accepted immediately, run ingestion in the background.

### The pattern

```typescript
// apps/web/app/api/documents/route.ts

// Step 1: Create the DB record (fast, ~5ms)
const docResult = await createDocument({ filename, mimeType, status: 'pending' });

// Step 2: Start ingestion without awaiting it
void (async () => {
  try {
    await ingestDocument(document.id, buffer, mimeType);
  } catch (err) {
    console.error(`[api/documents] Background ingestion error:`, err);
  }
})();

// Step 3: Return 202 immediately (ingestion is still running)
return NextResponse.json({ documentId: document.id, status: 'pending' }, { status: 202 });
```

The `void` keyword satisfies ESLint's `no-floating-promises` rule — it explicitly marks the unawaited promise as intentional. Without `void`, ESLint would flag it as a potential bug (you're dropping a promise that might reject).

### How the browser tracks progress

Since the server responded with `status: 'pending'`, the browser needs to poll to find out when ingestion finishes. The `DocumentList` component polls `GET /api/documents` every 3 seconds:

```typescript
// apps/web/app/components/document-list.tsx
useEffect(() => {
  const hasActiveProcessing = documents.some(
    (d) => d.status === 'pending' || d.status === 'processing',
  );
  if (!hasActiveProcessing) return;  // no polling if nothing is in-progress

  const interval = setInterval(fetchDocuments, 3000);
  return () => clearInterval(interval);  // cleanup when component unmounts
}, [documents, fetchDocuments]);
```

The poll only runs while there are pending/processing documents. Once all documents reach `indexed` or `failed`, polling stops to avoid unnecessary network requests.

### The production upgrade

For a real production system, the upgrade path would be **WebSockets or webhook callbacks** — the server pushes a notification when ingestion completes instead of the client polling. This reduces latency from "up to 3 seconds after completion" to "immediately". But for a portfolio project, polling is simpler to implement and perfectly functional.

---

## 9. TransformStream Interception — accumulate without blocking

### The problem

After a RAG query, two things need to happen with the generated text:
1. Stream tokens to the browser as they arrive (low latency)
2. Persist the full assistant message to PostgreSQL after streaming completes

The naive approach — buffer everything, persist, *then* stream — would add hundreds of milliseconds of delay visible to the user.

### The pattern

Wrap the Groq stream in a `TransformStream` that intercepts bytes mid-flight:

```typescript
// apps/web/app/api/chat/route.ts
let fullAnswer = '';
const encoder = new TextEncoder();

const interceptor = new TransformStream<Uint8Array, Uint8Array>({
  transform(chunk, controller) {
    // Decode, capture text tokens, re-encode and pass through
    const text = new TextDecoder().decode(chunk);
    // Extract token text from "data: <token>\n\n" lines
    for (const line of text.split('\n')) {
      if (line.startsWith('data: ') && !line.includes('[DONE]') && !line.startsWith('data: {')) {
        fullAnswer += line.slice(6);
      }
    }
    controller.enqueue(chunk);  // pass through unchanged
  },
  flush(controller) {
    // Called after stream closes — fire-and-forget DB write + evaluation
    void (async () => {
      await createMessage({ conversationId, role: 'assistant', content: fullAnswer });
      const evalResult = await evaluator.evaluate(query, fullAnswer, topChunks);
      await updateQueryLog(queryLogId, evalResult);
    })();
    controller.terminate();
  },
});

// Pipe: groqStream → interceptor → HTTP response
return groqStream.pipeThrough(interceptor);
```

The key insight: `controller.enqueue(chunk)` passes each byte to the HTTP response *immediately* — zero buffering delay. The `flush()` callback fires only after the stream is fully consumed, making it the right hook for post-stream side-effects.

---

## 10. Reciprocal Rank Fusion — provider-agnostic result merging

### The problem

Hybrid retrieval produces two ranked lists (dense ANN results and BM25 full-text results) with incompatible score scales. Dense similarity is in [−1, 1]; `ts_rank` is in [0, ∞). You can't directly add or average them.

### The pattern

RRF (Reciprocal Rank Fusion) ignores scores entirely and only uses rank positions:

```typescript
// packages/rag-core/src/hybrid-retriever.ts
const K = 60;  // dampening constant

function rrf(lists: RetrievedChunk[][]): RetrievedChunk[] {
  const scores = new Map<string, number>();

  for (const list of lists) {
    list.forEach((chunk, rank) => {
      const prev = scores.get(chunk.id) ?? 0;
      scores.set(chunk.id, prev + 1 / (K + rank + 1));
    });
  }

  // Build final list with merged scores
  const merged = [...new Set(lists.flat().map((c) => c.id))].map((id) => {
    const chunk = lists.flat().find((c) => c.id === id)!;
    return { ...chunk, score: scores.get(id)! };
  });

  return merged.sort((a, b) => b.score - a.score);
}
```

**Why K=60?** Empirically determined to work well across many IR benchmarks. K dampens the winner-take-all effect — without it, the #1 result in either list would dominate. With K=60, position 1 gives score 1/61 ≈ 0.016 vs position 10 giving 1/70 ≈ 0.014 — a 15% difference, not 10x.

---

## 11. Decorator — HyDE wrapping the Embedder

### The problem

HyDE transforms a query before embedding, but the rest of the pipeline (`HybridRetriever`, `PgVectorRetriever`) expects a plain `number[]` query vector. We don't want to change the retriever interfaces just for HyDE.

### The pattern

HyDE acts as a **Decorator** over the embedding step — it produces the same `number[]` output as `embedder.embed()` but with a different internal process:

```typescript
// packages/rag-core/src/pipeline.ts

// Standard path:
const queryVectorResult = await embedder.embed(query);

// HyDE path — same output type, different implementation:
const hydeExpander = new HyDEExpander({ numHypotheses: 1 }, embedder);
const queryVectorResult = await hydeExpander.expand(query);
// Both return Result<number[]> — the rest of the pipeline is identical
```

`HyDEExpander` wraps the `Embedder` it receives via constructor injection. It calls Groq first, then delegates to the injected embedder. The pipeline only switches one line; everything downstream is unchanged.

This is the Open-Closed Principle in action: the pipeline is open for extension (new embedding strategies) without modification.

---

## 12. Graceful Fallback — always return ok:true

### The problem

`QueryDecomposer` calls an external API (Groq) and parses LLM-generated JSON — both of which can fail in production. If decomposition failure propagates as `ok: false`, the entire chat request fails just because a quality-of-life feature errored.

### The pattern

The decomposer is designed to **always succeed** with a sensible default:

```typescript
// packages/rag-core/src/decomposer.ts
async decompose(query: string): Promise<Result<DecompositionResult>> {
  try {
    const response = await groq.chat.completions.create({ ... });
    const parsed = JSON.parse(stripCodeFences(response.choices[0]?.message?.content ?? ''));
    if (!Array.isArray(parsed) || parsed.length === 0) {
      // Not valid — fall back to original query
      return ok({ originalQuery: query, subQueries: [query] });
    }
    return ok({ originalQuery: query, subQueries: parsed.slice(0, 4) });
  } catch {
    // API failure, JSON parse error — fall back silently
    return ok({ originalQuery: query, subQueries: [query] });
  }
}
```

With `subQueries: [query]`, `decomposedQueryPipeline` runs exactly one sub-query (the original), making decomposition a transparent no-op. The user never sees a failure — they just don't get the fan-out benefit.

This pattern is appropriate for **non-critical enhancements** where degraded functionality is far better than a hard failure.

---

## Pattern Summary

| Pattern | Problem Solved | Key Files |
|---|---|---|
| Result Monad | Silent error swallowing, unclear control flow | `packages/config/src/types.ts` + all I/O functions |
| Strategy | Tight coupling to specific AI providers | `packages/rag-core/src/interfaces.ts` |
| Repository | SQL scattered across the codebase | `packages/db/src/repository.ts` |
| Railway-Oriented | Nested error handling pyramids | `packages/rag-core/src/pipeline.ts` |
| Hexagonal Architecture | Untestable business logic | All of `packages/rag-core` |
| Lazy Singleton via Proxy | DB connection pool exhaustion, build failures | `packages/db/src/client.ts` |
| Fail Fast | Silent misconfiguration at runtime | `packages/config/src/env.ts` |
| Fire-and-Forget | Slow HTTP responses for async work | `apps/web/app/api/documents/route.ts` |
| TransformStream Interception | Accumulating streamed content without buffering delay | `apps/web/app/api/chat/route.ts` |
| Reciprocal Rank Fusion | Incompatible score scales from heterogeneous retrievers | `packages/rag-core/src/hybrid-retriever.ts` |
| Decorator (HyDE) | Changing query embedding without touching retriever interfaces | `packages/rag-core/src/hyde.ts` + `pipeline.ts` |
| Graceful Fallback | Non-critical features failing entire request chains | `packages/rag-core/src/decomposer.ts` |
