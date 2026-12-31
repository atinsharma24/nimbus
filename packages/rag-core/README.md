# @nimbus/rag-core

> The RAG pipeline implementations. This is the heart of the system — all AI logic lives here. It calls the `@nimbus/db` repository package and has no direct SQL/Drizzle queries or HTTP framework imports. Tests replace repository and provider boundaries with mocks or injected fakes.

---

## What this package contains

| File | What it does |
|---|---|
| [`src/interfaces.ts`](src/interfaces.ts) | Strategy interfaces: `Chunker`, `Embedder`, `Retriever`, `Reranker`, `Generator` |
| [`src/parsers.ts`](src/parsers.ts) | MIME-routed file parsers: PDF → text, Markdown → text (strips frontmatter), plain text → identity |
| [`src/chunker.ts`](src/chunker.ts) | `FixedSizeChunker` (512-token BPE windows, 64-token overlap) + `ParentChildChunker` (1024-token parents, 256-token children) |
| [`src/embedder.ts`](src/embedder.ts) | `OpenAIEmbedder` — text-embedding-3-small, 1536-dim, L2-normalised |
| [`src/retriever.ts`](src/retriever.ts) | `PgVectorRetriever` — dense cosine similarity search via HNSW index |
| [`src/hybrid-retriever.ts`](src/hybrid-retriever.ts) | `HybridRetriever` — dense ANN + BM25 full-text merged with Reciprocal Rank Fusion |
| [`src/reranker.ts`](src/reranker.ts) | `RetrievalOrderReranker` — preserves retrieval order/scores by default; optional `HeuristicReranker` for compatible cosine scores |
| [`src/generator.ts`](src/generator.ts) | `GroqGenerator` — llama-3.3-70b-versatile streaming via Web Streams API, multi-turn history |
| [`src/evaluator.ts`](src/evaluator.ts) | `LLMEvaluator` — LLM-as-judge for faithfulness + relevance scoring [0,1] |
| [`src/hyde.ts`](src/hyde.ts) | `HyDEExpander` — Hypothetical Document Embeddings (Gao et al. 2022) |
| [`src/decomposer.ts`](src/decomposer.ts) | `QueryDecomposer` — multi-hop sub-query fan-out with graceful fallback |
| [`src/pipeline.ts`](src/pipeline.ts) | `ingestDocument()`, `queryPipeline()`, `decomposedQueryPipeline()` — orchestrators wiring all stages |
| [`src/index.ts`](src/index.ts) | Public barrel export |

---

## Pipelines

### Ingestion: `ingestDocument(documentId, content, mimeType)`

Called by the POST `/api/documents` route after creating the document record. Runs in the background after the API returns 202.

#### Standard ingestion (FixedSizeChunker)

```
fileBytes
    │
    ▼ parsers.ts — parse by MIME type
plainText (string)
    │
    ▼ chunker.ts — FixedSizeChunker
Chunk[] (512-token segments, 64-token overlap)
    │
    ▼ embedder.ts — OpenAIEmbedder.embedBatch()
number[][] (one 1536-dim vector per chunk, L2-normalised)
    │
    ▼ @nimbus/db — insertChunks()
ChunkRow[] (stored in PostgreSQL with HNSW index)
```

#### Parent-Child ingestion (ParentChildChunker)

```
fileBytes
    │
    ▼ parsers.ts
plainText
    │
    ▼ chunker.ts — ParentChildChunker
    │   Parent chunks (1024 tok, no overlap) — embedding = null, for LLM context
    │   Child chunks (256 tok, 32-tok overlap) — parentChunkId → parent, to be embedded
    │
    ▼ embedder.ts — embed only child chunks
    │
    ▼ insertChunks([...parents, ...children])
```

On success: sets document status to `indexed`.
On any failure: sets document status to `failed` with the error message.

---

### Query: `queryPipeline(query, options)`

Called by the POST `/api/chat` route.

```
query string
    │
    ├── [useHyde=false] embedder.embed(query)
    └── [useHyde=true]  HyDEExpander.expand(query)
                           → Groq: generate hypothetical answer
                           → embedder.embed(hypothetical)
    │
    ▼ number[] — 1536-dim query vector
    │
    ▼ HybridRetriever.retrieve(vector, { topK, queryText, collectionId })
    │   Dense:  findSimilarChunks (pgvector HNSW)
    │   Sparse: findChunksByFullText (PostgreSQL ts_rank)
    │   Merge:  Reciprocal Rank Fusion (K=60, in-memory)
    │
    ▼ RetrievedChunk[] (up to topK fused results)
    │
    ▼ RetrievalOrderReranker.rerank(query, chunks)
    │   Keep retrieval order and exact scores; no position bonus
    │   Slice to top 5
    │
    ├── [useParentChild=false] pass chunks as-is
    └── [useParentChild=true]  expand child chunks → parent chunks
                               getParentChunks([parentIds])
                               dedup by parentChunkId
    │
    ▼ getDocumentsByIds(uniqueDocIds) → CitationSource[]
    │
    ▼ GroqGenerator.generate(query, topChunks, { history })
    │   System: [context chunks] + [conversation history]
    │   stream: true → ReadableStream (SSE tokens)
    │
    ▼ appendCitationsToStream(stream, citations)
      Final SSE event: {"_type":"citations","sources":[...]}
```

If retrieval or reranking leaves no chunks, `queryPipeline` returns `PIPELINE_NO_CHUNKS` before document metadata lookup or answer generation. The chat route maps the same condition from either query path to HTTP 422. This does not avoid upstream embedding, HyDE or decomposition calls.

**`QueryOptions`:**
```typescript
interface QueryOptions {
  topK?: number;             // default 10 candidates, 5 returned
  collectionId?: string;     // scope to a document collection
  conversationId?: string;   // load history for multi-turn
  useHyde?: boolean;         // enable HyDE query expansion
  hydeNumHypotheses?: number; // hypotheses to average (default 1)
  useParentChild?: boolean;  // expand child → parent chunks post-rerank
}
```

---

### Decomposed Query: `decomposedQueryPipeline(query, options)`

For complex multi-hop questions. Routes through a fan-out retrieval strategy:

Successful branches contribute context even if another branch fails. If no context survives, a branch failure is propagated before considering `PIPELINE_NO_CHUNKS`; only successful-empty processing receives that code. This keeps provider/database outages distinct from an empty document search.

```
query
    │
    ▼ QueryDecomposer.decompose(query)
    │   Groq → JSON array of 1-4 sub-queries
    │   Graceful fallback: [query] on any failure
    │
    ▼ Promise.all(subQueries.map(sq => embed + hybridRetrieve + rerank))
    │   Each sub-query runs the full retrieval stack independently
    │
    ▼ merge + dedup by chunk ID + sort by score desc
    │
    ▼ GroqGenerator.generate(originalQuery, mergedChunks, { history })
    │   Final answer uses the original query, not sub-queries
    │
    ▼ appendCitationsToStream(stream, citations)
    │
    ▼ [async] createQueryDecomposition records for each sub-query
```

---

## Pipeline stage interfaces

Every stage is defined as a TypeScript interface. Concrete implementations are injected at runtime:

```typescript
interface Chunker {
  chunk(text: string, documentId: string, options?): Result<Chunk[]>;
}

interface Embedder {
  embed(text: string): Promise<Result<number[]>>;
  embedBatch(texts: string[]): Promise<Result<number[][]>>;
}

interface Retriever {
  retrieve(queryEmbedding: number[], options?): Promise<Result<RetrievedChunk[]>>;
}

interface Reranker {
  rerank(query: string, chunks: RetrievedChunk[]): Promise<Result<RetrievedChunk[]>>;
}

interface Generator {
  generate(query: string, context: RetrievedChunk[], options?): Promise<Result<ReadableStream>>;
}
```

See [docs/design-patterns.md](../../docs/design-patterns.md) for the upgrade paths for each interface.

---

## Tests

```bash
pnpm test         # run 70 unit tests
pnpm typecheck    # TypeScript check
```

All tests use mocks for external services (OpenAI, Groq, @nimbus/db). No real API keys or database needed.

Test files in [`__tests__/`](__tests__/):

| File | What it tests | Count |
|---|---|---|
| `chunker.test.ts` | FixedSizeChunker (token counting, overlap, edge cases) + ParentChildChunker (parent/child structure, FK validity) | 14 |
| `embedder.test.ts` | L2 normalisation, dimension validation, batch ordering, empty input | 6 |
| `retriever.test.ts` | Score sorting, score threshold filtering, latency budget warning | 5 |
| `reranker.test.ts` | Position bonus formula, empty input, sort order | 5 |
| `generator.test.ts` | SSE format, `[DONE]` terminal event, API error handling, multi-turn history | 8 |
| `parsers.test.ts` | Each MIME type, frontmatter stripping, unsupported type error | 8 |
| `hyde.test.ts` | Groq call → embed; error on API failure; multi-hypothesis averaging | 5 |
| `decomposer.test.ts` | JSON parsing, single-element, fallback on failure, code-fence stripping, cap at 4 | 6 |
| `evaluator.test.ts` | Faithfulness/relevance parsing, -1 sentinel on failure, temperature=0 | 7 |
| `hybrid-retriever.test.ts` | RRF score formula, dedup, dense-only, sparse-only, collection filter | 6 |
