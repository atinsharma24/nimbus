# @nimbus/config

> The shared foundation for the entire Nimbus monorepo. Every other package imports from here — nothing imports *into* here.

---

## What this package contains

| File | Contents |
|---|---|
| [`src/types.ts`](src/types.ts) | `Result<T>`, `AppError`, `Document`, `Chunk`, `RetrievedChunk`, `Query` |
| [`src/constants.ts`](src/constants.ts) | `EMBEDDING_DIM`, `MAX_CHUNK_SIZE`, `CHUNK_OVERLAP`, `GROQ_CHAT_MODEL`, `LATENCY_BUDGET` |
| [`src/env.ts`](src/env.ts) | Zod-validated environment schema — crashes at startup if any required var is missing |
| [`src/index.ts`](src/index.ts) | Barrel export — `import { ... } from '@nimbus/config'` |

---

## Key types

### `Result<T>` — the error monad

The most important type in the project. Every I/O-touching function returns this instead of throwing:

```typescript
type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

// Force callers to handle both branches:
const result = await embedder.embed(text);
if (!result.ok) return result;       // propagate error
const vector = result.value;         // TypeScript knows this is number[]
```

See [docs/design-patterns.md](../../docs/design-patterns.md#1-result-monad--explicit-error-handling) for a full explanation.

### Domain types

```typescript
// A user-uploaded document — one row in the documents table
interface Document {
  id: string;
  filename: string;
  mimeType: string;
  status: 'pending' | 'processing' | 'indexed' | 'failed';
  createdAt: string;
}

// A text segment after chunking — one row in the chunks table
interface Chunk {
  id: string;
  documentId: string;   // FK to parent Document
  content: string;      // the text (≤512 tokens)
  chunkIndex: number;   // position within parent document (0-based)
  embedding?: number[]; // 1536-dim vector, set after embedding stage
}

// A chunk returned from similarity search, with its relevance score
interface RetrievedChunk extends Chunk {
  score: number;  // cosine similarity [0, 1] — higher = more relevant
}
```

---

## Constants

```typescript
EMBEDDING_DIM = 1536           // OpenAI text-embedding-3-small vector dimension
OPENAI_EMBEDDING_MODEL         // 'text-embedding-3-small'
MAX_CHUNK_SIZE = 512           // tokens per chunk
CHUNK_OVERLAP = 64             // overlapping tokens between adjacent chunks
GROQ_CHAT_MODEL                // 'llama-3.3-70b-versatile'
DEFAULT_TOP_K = 10             // ANN retrieval candidates
RERANKED_TOP_K = 5             // chunks passed to the LLM after reranking

LATENCY_BUDGET = {
  QUERY_EMBEDDING: 50,         // ms
  VECTOR_SEARCH: 20,           // ms
  RERANKING: 30,               // ms
  LLM_FIRST_TOKEN: 600,        // ms
  TOTAL: 800,                  // ms — E2E SLA
}
```

If you change `EMBEDDING_DIM`, you must also update the `vector(1536)` column in `packages/db/src/schema.ts` and re-embed all documents.

---

## Environment validation

`env.ts` validates all required environment variables at startup via Zod. If any variable is missing, the process throws immediately with a clear error:

```
[nimbus/config] Invalid environment variables:
{
  "OPENAI_API_KEY": ["Required"],
  "DATABASE_URL": ["Required"]
}
```

The escape hatches for non-production contexts:
- `SKIP_ENV_VALIDATION=1` — used in vitest setup to bypass validation in unit tests
- `NEXT_PHASE=phase-production-build` — set automatically by `next build`, skips validation so CI builds succeed without live credentials
