# Pipeline Walkthrough

> A step-by-step trace of what happens in the code when a user uploads a document and asks a question. Every file and line number cited is in the actual codebase.

---

## Part 1: Uploading a Document

Let's trace what happens when a user drops a PDF onto the upload zone and clicks "Upload."

### Step 1.1 — The browser: `UploadZone` validates and POSTs

**File:** [`apps/web/app/components/upload-zone.tsx`](../apps/web/app/components/upload-zone.tsx)

Before sending anything, `UploadZone` calls `uploadMime(file)`: it rejects empty files and files larger than 4 MiB, and maps PDF, Markdown and TXT extensions to MIME types. These are UX guards; the server validates independently. Sources: [`upload-zone:28–38`](../apps/web/app/components/upload-zone.tsx#L28-L38), [`chat-stream:72–78`](../apps/web/app/components/chat-stream.ts#L72-L78).

Then it sends a `multipart/form-data` POST:

```typescript
const form = new FormData();
form.append('file', file);
const res = await fetch('/api/documents', { method: 'POST', body: form });
```

The browser state machine transitions: `idle → uploading → success/error`.

---

### Step 1.2 — The API route: validate, create, await ingestion

**File:** [`apps/web/app/api/documents/route.ts`](../apps/web/app/api/documents/route.ts)

**1. Parse and re-validate the upload (never trust the client):**

```typescript
const file = formData.get('file');
if (!(file instanceof File)) return 400; // missing field

if (file.size > MAX_FILE_SIZE_BYTES) return 413;  // too large

const mimeValidation = z.enum(SUPPORTED_MIME_TYPES).safeParse(file.type);
if (!mimeValidation.success) return 415;  // unsupported type
```

**2. Create the document record immediately:**

```typescript
const docResult = await createDocument({ filename, mimeType, status: 'pending' });
```

This writes one row to the `documents` table with `status = 'pending'`. Raw bytes are stored in the `raw_content` (BYTEA) column for later re-indexing without re-upload.

**3. Await ingestion before responding:**

```typescript
// Condensed from documents/route.ts:114–122; failure paths omitted here.
const result = await ingestDocument(document.id, buffer, mimeType);
if (!result.ok) return runtimeError(result.error.code);
return NextResponse.json(
  { documentId: document.id, filename: document.filename, status: 'indexed' },
  { status: 201 },
);
```

Upload success means indexing finished; reindex likewise returns 200 indexed after completion. Both routes declare `maxDuration = 60`; an abrupt termination can leave `processing`, which reindex refuses with 409. Sources: [`upload:23,114–122`](../apps/web/app/api/documents/route.ts#L23), [`reindex:33,57–62,90–97`](../apps/web/app/api/documents/[id]/reindex/route.ts#L33).

---

### Step 1.3 — The ingestion pipeline starts

**File:** [`packages/rag-core/src/pipeline.ts`](../packages/rag-core/src/pipeline.ts)

`ingestDocument(documentId, content, mimeType)` is the orchestrator. It wires together other modules in sequence using Railway-Oriented Programming:

```
Start ──→ Parse ──→ Chunk ──→ Embed ──→ Insert ──→ Mark Indexed
                                │
                    Error anywhere? ──→ Mark Failed ──→ Done
```

---

### Step 1.4 — Parsing the file

**File:** [`packages/rag-core/src/parsers.ts`](../packages/rag-core/src/parsers.ts)

The parser routes by MIME type:

```typescript
switch (mimeType) {
  case 'text/plain':    return parsePlainText(content);   // identity transform
  case 'text/markdown': return parseMarkdown(content);    // strip YAML frontmatter
  case 'application/pdf': return await parsePDF(content); // pdf-parse extraction
}
```

For Markdown, the frontmatter block is stripped:

```typescript
const stripped = raw.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
```

**Output:** A plain UTF-8 string — the document's text content.

---

### Step 1.5 — Chunking the text

**File:** [`packages/rag-core/src/chunker.ts`](../packages/rag-core/src/chunker.ts)

**Standard: `FixedSizeChunker.chunk(text, documentId)`**

```typescript
const tokens = encode(text);  // tokenize with gpt-tokenizer (BPE vocabulary)
const step = maxTokens - overlap;  // 512 - 64 = 448

for (let start = 0; start < tokens.length; start += step) {
  const windowTokens = tokens.slice(start, start + maxTokens); // 512-token window
  const content = decode(windowTokens);
  resultChunks.push({ id: crypto.randomUUID(), documentId, content, chunkIndex, parentChunkId: null });
}
```

**Parent-Child: `ParentChildChunker.chunk(text, documentId)` (optional)**

Used when `useParentChild: true` is passed to `queryPipeline`. Produces two chunk sizes in a single pass:

```typescript
// Pass 1: parent chunks (1024 tokens, no overlap)
for (let start = 0; start < tokens.length; start += parentSize) {
  parents.push({ id: crypto.randomUUID(), ..., parentChunkId: null });
}

// Pass 2: for each parent's span, create child chunks (256 tokens, 32-token overlap)
for (const parent of parents) {
  for (let start = parentStart; start < parentEnd; start += (childSize - childOverlap)) {
    children.push({ ..., parentChunkId: parent.id });
  }
}

return ok([...parents, ...children]);
```

**Output:** `Chunk[]` — with `parentChunkId` set for child chunks (null for standard/parent chunks).

---

### Step 1.6 — Embedding the chunks

**File:** [`packages/rag-core/src/embedder.ts`](../packages/rag-core/src/embedder.ts)

For standard ingestion, all chunks are embedded. For parent-child ingestion, **only child chunks are embedded** — parents are stored with `embedding = null` and never searched directly:

```typescript
// pipeline.ts — for parent-child: only embed the children
const chunksThatNeedEmbedding = chunks.filter((c) => !c.parentChunkId);

const embedResult = await embedder.embedBatch(chunksThatNeedEmbedding.map((c) => c.content));
```

`embedBatch` makes a **single API call** for all texts. Each raw vector is L2-normalised (placed on the unit hypersphere) so cosine similarity = dot product.

**Output:** `number[][]` — one 1536-dim vector per embedded chunk.

---

### Step 1.7 — Storing chunks in pgvector

**File:** [`packages/db/src/repository.ts`](../packages/db/src/repository.ts)

The pipeline attaches embeddings to chunk rows, then bulk-inserts:

```typescript
// pipeline.ts — merge embeddings back into chunk objects
const chunkRows = chunks.map((chunk) => ({
  documentId: chunk.documentId,
  content: chunk.content,
  chunkIndex: chunk.chunkIndex,
  parentChunkId: chunk.parentChunkId ?? null,
  embedding: /* the matching vector, or null for parent-only chunks */,
}));

// repository.ts — bulk INSERT
const rows = await db.insert(chunks).values(chunkRows).returning();
```

**Output:** Rows in the `chunks` table. Children have `parent_chunk_id` set; parents have `embedding = NULL`.

---

### Step 1.8 — Mark as indexed

```typescript
await updateDocumentStatus(documentId, 'indexed');
```

The `DocumentList` component polls `GET /api/documents` every 3 seconds while any document is `pending` or `processing`. Once `indexed` appears, the spinner resolves to a green status indicator.

---

## Part 2: Asking a Question

The user types "What were Q3 revenues?" and hits Enter.

### Step 2.1 — The browser: `ChatWindow` sends the query

**File:** [`apps/web/app/components/chat-window.tsx`](../apps/web/app/components/chat-window.tsx)

```typescript
const reqBody: { query: string; conversationId?: string; collectionId?: string; useHyde?: boolean; useDecomposition?: boolean } = { query: text };
if (conversationId) reqBody.conversationId = conversationId;
if (collectionId) reqBody.collectionId = collectionId;
if (useHyde) reqBody.useHyde = true;
if (useDecomposition) reqBody.useDecomposition = true;

const res = await fetch('/api/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(reqBody),
});

const reader = res.body.getReader();
```

Two messages appear immediately: the user's message and an empty assistant message with `isStreaming: true` (blinking cursor).

---

### Step 2.2 — The API route: validate, orchestrate, wrap with TransformStream

**File:** [`apps/web/app/api/chat/route.ts`](../apps/web/app/api/chat/route.ts)

```typescript
const validation = chatRequestSchema.safeParse(body);
// chatRequestSchema = z.object({
//   query: z.string().min(1).max(2000),
//   conversationId: z.string().uuid().optional(),
//   collectionId: z.string().uuid().optional(),
//   useHyde: z.boolean().optional(),
//   useDecomposition: z.boolean().optional(),
// })

const { query, conversationId, collectionId, useHyde, useDecomposition } = validation.data;

const pipelineResult = useDecomposition
  ? await decomposedQueryPipeline(query, { conversationId, collectionId, useHyde })
  : await queryPipeline(query, { conversationId, collectionId, useHyde });
```

**TransformStream interception** — the route wraps the pipeline stream to intercept tokens for DB persistence and evaluation, without adding any latency:

```typescript
let fullAnswer = '';
const interceptor = new TransformStream({
  transform(chunk, controller) {
    // capture text tokens in fullAnswer buffer, pass bytes through unchanged
    controller.enqueue(chunk);
  },
  flush() {
    // After stream closes: persist assistant message + run evaluation asynchronously
    void (async () => {
      await createMessage({ conversationId: activeConvId, role: 'assistant', content: fullAnswer });
      const evalResult = await evaluator.evaluate(query, fullAnswer, topChunks);
      await updateQueryLog(queryLogId, { faithfulness: evalResult.faithfulness, relevance: evalResult.relevance });
    })();
  },
});

return new Response(pipelineResult.stream.pipeThrough(interceptor), {
  headers: {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'X-Pipeline-Latency-Ms': String(latencyMs),
    'X-Conversation-Id': activeConvId,
  },
});
```

---

### Step 2.3 — [Optional] HyDE: embed a hypothetical answer

**File:** [`packages/rag-core/src/hyde.ts`](../packages/rag-core/src/hyde.ts)

When `useHyde: true`, this step runs **instead of** `embedder.embed(query)`:

```typescript
const hydeExpander = new HyDEExpander({ numHypotheses: 1 }, embedder);
const queryVectorResult = await hydeExpander.expand(query);
```

Inside `HyDEExpander.expand()`:

```typescript
// 1. Generate a hypothetical answer
const hypotheticals = await this.generateHypotheses(query, this.numHypotheses);
// Groq prompt: "Write a 2-3 sentence answer to the following question..."
// Returns: ["Q3 revenue was approximately $4.2M, representing a 12% increase..."]

// 2. Embed the hypothetical (not the original query)
if (this.numHypotheses === 1) {
  return embedder.embed(hypotheticals[0]);
}

// 3. With numHypotheses > 1: embed all, then average (centroid)
const batchResult = await embedder.embedBatch(hypotheticals);
const centroid = hypotheticals.map((_, dim) =>
  batchResult.value.reduce((sum, vec) => sum + vec[dim], 0) / hypotheticals.length
);
return ok(centroid);
```

**Why it works:** The hypothetical answer vector lands in "answer space" rather than "question space" — much closer to the real document chunks that answer the question.

---

### Step 2.4 — Hybrid Retrieval: Dense + BM25 + RRF

**File:** [`packages/rag-core/src/hybrid-retriever.ts`](../packages/rag-core/src/hybrid-retriever.ts)

`HybridRetriever.retrieve(queryVector, { topK, queryText, collectionId })` runs two searches in parallel:

```typescript
const [denseResult, sparseResult] = await Promise.all([
  findSimilarChunks(queryVector, topK * 3, undefined, collectionId),   // pgvector HNSW
  findChunksByFullText(queryText, topK * 3, collectionId),             // PostgreSQL BM25
]);
```

**Dense leg** (pgvector HNSW):
```sql
SELECT id, content, chunk_index, parent_chunk_id,
       (1 - (embedding <=> '[0.23, -0.11, ...]'::vector))::float8 AS score
FROM chunks
WHERE embedding IS NOT NULL   -- exclude parent-only chunks
  AND document_id IN (         -- optional: scope to collection
      SELECT document_id FROM document_collections WHERE collection_id = $collectionId
  )
ORDER BY embedding <=> '[0.23, -0.11, ...]'::vector ASC
LIMIT 30;
```

**Sparse leg** (BM25 via PostgreSQL full-text search):
```sql
SELECT id, content, chunk_index, parent_chunk_id,
       ts_rank(to_tsvector('english', content), plainto_tsquery('english', $query))::float8 AS score
FROM chunks
WHERE to_tsvector('english', content) @@ plainto_tsquery('english', $query)
LIMIT 30;
```

**RRF Fusion** (in-memory, after both results arrive):
```typescript
const K = 60;
const rrfScores = new Map<string, number>();

for (const list of [denseChunks, sparseChunks]) {
  list.forEach((chunk, rank) => {
    const prev = rrfScores.get(chunk.id) ?? 0;
    rrfScores.set(chunk.id, prev + 1 / (K + rank + 1));
  });
}
// A chunk appearing in both lists gets additive score — "double confirmed"
```

**Output:** Up to `topK` chunks sorted by RRF score — semantic matches + keyword matches combined.

---

### Step 2.5 — Rerank to top 5

**File:** [`packages/rag-core/src/reranker.ts`](../packages/rag-core/src/reranker.ts)

`RetrievalOrderReranker.rerank(query, chunks)` preserves the retriever's order and scores. The pipeline then selects the first `RERANKED_TOP_K` chunks (default 5). No model or position bonus is applied at this stage.

Raw RRF scores are relative ranking signals, not cosine similarities or probabilities. For example, a chunk ranked first in both retrieval lists has score `2/61`, while a chunk ranked first in only one list has score `1/61`. Their position inside the source document does not change that ordering.

The older `HeuristicReranker` remains available through explicit injection for compatible cosine-score experiments. Its `0.7 × score + 0.3 × positionBonus` formula must not be applied to raw RRF values: the position bonus can evict stronger retrieval matches. The default preserves the existing retrieval signal instead of inventing a calibration or claiming a measured quality gain.

If retrieval or reranking leaves no chunks, the ordinary pipeline returns `PIPELINE_NO_CHUNKS` without document-name lookup or answer generation. Decomposition also rejects successful-empty final context; if no context survives and any sub-query stage failed, that error propagates instead. The HTTP route returns 422 with upload/selection guidance for successful-empty processing and keeps unrelated failures at 500. Upstream embedding, HyDE or decomposition calls may already have occurred.

---

### Step 2.6 — [Optional] Expand child chunks to parent chunks

**File:** [`packages/rag-core/src/pipeline.ts`](../packages/rag-core/src/pipeline.ts)

When `useParentChild: true` and some retrieved chunks have a `parentChunkId`:

```typescript
const childChunks = rerankedChunks.filter((c) => c.parentChunkId);
const parentIds = [...new Set(childChunks.map((c) => c.parentChunkId!))];

const parentResult = await getParentChunks(parentIds);
const parentMap = new Map(parentResult.value.map((p) => [p.id, p]));

// Replace child chunks with their parents in the final result
const expanded: RetrievedChunk[] = rerankedChunks.map((chunk) => {
  if (!chunk.parentChunkId) return chunk;  // not a child — keep as-is
  const parent = parentMap.get(chunk.parentChunkId)!;
  return {
    id: parent.id, documentId: parent.documentId, content: parent.content,
    chunkIndex: parent.chunkIndex, embedding: parent.embedding ?? undefined,
    parentChunkId: parent.parentChunkId, score: chunk.score,
  };
});

// Deduplicate: multiple children from same parent → one parent entry
const seen = new Set<string>();
const deduped = expanded.filter((c) => {
  if (seen.has(c.id)) return false;
  seen.add(c.id);
  return true;
});
```

**Effect:** The LLM receives 1024-token context windows instead of 256-token snippets, providing much better surrounding context for generation.

---

### Step 2.7 — Load conversation history + build citations

**File:** [`packages/rag-core/src/pipeline.ts`](../packages/rag-core/src/pipeline.ts)

If a `conversationId` was provided, the pipeline loads prior messages:

```typescript
const messagesResult = await getMessagesByConversationId(conversationId);
const history = messagesResult.value.map((m) => ({
  role: m.role as 'user' | 'assistant',
  content: m.content,
}));
```

These are passed to `GroqGenerator` as context — enabling the LLM to answer follow-up questions referencing prior turns.

The unique document IDs are looked up to build citation metadata:

```typescript
const uniqueDocIds = [...new Set(topChunks.map((c) => c.documentId))];
const docsResult = await getDocumentsByIds(uniqueDocIds);
const citations: CitationSource[] = topChunks.map((chunk) => ({
  documentId: chunk.documentId,
  filename: docsResult.value.find((d) => d.id === chunk.documentId)?.filename ?? '',
  chunkIndex: chunk.chunkIndex,
  score: chunk.score,
}));
```

---

### Step 2.8 — Generate the answer (streaming)

**File:** [`packages/rag-core/src/generator.ts`](../packages/rag-core/src/generator.ts)

`GroqGenerator.generate(query, top5Chunks, { history })` builds the message array:

```typescript
const messages = [
  {
    role: 'system',
    content: `You are a helpful assistant. Answer using ONLY the provided context.
If the answer is not in the context, say "I don't have enough information."

CONTEXT:
${chunks.map((c, i) => `[Context ${i + 1}]\n${c.content}`).join('\n\n---\n\n')}`,
  },
  // Previous conversation messages interleaved
  ...history.map((m) => ({ role: m.role, content: m.content })),
  { role: 'user', content: query },
];

const stream = await this.client.chat.completions.create({
  model: 'llama-3.3-70b-versatile',
  messages,
  stream: true,
  temperature: 0.3,
});

const readableStream = new ReadableStream({
  async start(controller) {
    for await (const chunk of stream) {
      const text = chunk.choices[0]?.delta?.content ?? '';
      if (text) controller.enqueue(encoder.encode(`data: ${text}\n\n`));
    }
    controller.enqueue(encoder.encode('data: [DONE]\n\n'));
    controller.close();
  },
});
```

---

### Step 2.9 — Append citations to stream

**File:** [`packages/rag-core/src/pipeline.ts`](../packages/rag-core/src/pipeline.ts)

After the Groq stream closes, a terminal SSE event is appended with the citation metadata:

```typescript
function appendCitationsToStream(
  stream: ReadableStream,
  citations: CitationSource[]
): ReadableStream {
  return new ReadableStream({
    async start(controller) {
      // Relay all tokens from the original stream
      for await (const chunk of stream) {
        controller.enqueue(chunk);
      }
      // Then append the citations event
      const citationEvent = JSON.stringify({ _type: 'citations', sources: citations });
      controller.enqueue(encoder.encode(`data: ${citationEvent}\n\n`));
      controller.close();
    },
  });
}
```

---

### Step 2.10 — The browser reads the stream

**File:** [`apps/web/app/components/chat-window.tsx`](../apps/web/app/components/chat-window.tsx)

```typescript
const reader = res.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
let pendingCitations: CitationSource[] | undefined;

while (true) {
  const { done, value } = await reader.read();
  if (done) break;

  buffer += decoder.decode(value, { stream: true });  // handle multi-byte UTF-8
  const lines = buffer.split('\n');
  buffer = lines.pop() ?? '';

  for (const line of lines) {
    if (!line.startsWith('data: ')) continue;
    const data = line.slice(6);
    if (data === '[DONE]') continue;

    // Detect terminal citations event
    if (data.startsWith('{')) {
      const parsed = JSON.parse(data);
      if (parsed._type === 'citations') {
        pendingCitations = parsed.sources;
      }
      continue;
    }

    // Regular token — append to assistant message
    setMessages((prev) =>
      prev.map((m) => m.id === assistantId ? { ...m, content: m.content + data } : m)
    );
  }
}

// Attach citations to completed message
if (pendingCitations) {
  setMessages((prev) =>
    prev.map((m) => m.id === assistantId ? { ...m, citations: pendingCitations } : m)
  );
}
```

Citation chips render below each completed assistant message, deduplicated by `documentId`.

---

A failed stream can instead terminate with `event: error` and `code: "STREAM_INTERRUPTED"`, without `[DONE]`; the client preserves partial text and shows retry guidance. Sources: [`chat:175–183`](../apps/web/app/api/chat/route.ts#L175-L183), [`client:379–410`](../apps/web/app/components/chat-window.tsx#L379-L410).

### Step 2.11 — Stream completion: persist + evaluate

After upstream tokens finish, `TransformStream.flush()` awaits persistence and optional evaluation before the response stream closes. Tokens already forwarded remain available, but completion can wait for these side effects. Evaluation requires a query-log ID, answer text and Groq key. Source: [`chat:141–171`](../apps/web/app/api/chat/route.ts#L141-L171).

The following snippets illustrate the side effects; the route uses the guards and score filtering shown in the source link above.

**1. Persist assistant message:**
```typescript
await createMessage({ conversationId: activeConvId, role: 'assistant', content: fullAnswer });
```

**2. LLM-as-Judge evaluation:**

**File:** [`packages/rag-core/src/evaluator.ts`](../packages/rag-core/src/evaluator.ts)

```typescript
const evalResult = await evaluator.evaluate(query, fullAnswer, topChunks);
// Groq call at temperature=0: "Rate faithfulness [0-1] and relevance [0-1] as JSON"
// Returns: { faithfulness: 0.92, relevance: 0.88 }
// Returns: { faithfulness: -1, relevance: -1 } on failure (sentinel)

await updateQueryLog(queryLogId, {
  faithfulness: evalResult.faithfulness,
  relevance: evalResult.relevance,
  answer: fullAnswer,
});
```

These scores feed the Analytics dashboard at `GET /api/analytics`.

---

## Part 3: Query Decomposition (Alternative Pipeline)

When the user enables the "Decompose" toggle and sends a complex multi-part question, the request routes through `decomposedQueryPipeline()` instead of `queryPipeline()`.

### Step 3.1 — Decompose the query

**File:** [`packages/rag-core/src/decomposer.ts`](../packages/rag-core/src/decomposer.ts)

```typescript
const decompResult = await decomposer.decompose(query);
// query: "How did revenue and headcount change between 2022 and 2024?"
//
// decompResult.value.subQueries: [
//   "revenue 2022",
//   "revenue 2024",
//   "headcount 2022",
//   "headcount 2024"
// ]
```

The Groq prompt returns a JSON array. If the response can't be parsed, `subQueries` falls back to `[query]` — a graceful no-op that preserves correct behaviour.

---

### Step 3.2 — Fan-out retrieval

```typescript
const retrievalResults = await Promise.all(
  subQueries.map(async (subQuery) => {
    const vecResult = await embedder.embed(subQuery);
    const chunks = await hybridRetriever.retrieve(vecResult.value, { topK, queryText: subQuery, collectionId });
    const reranked = await reranker.rerank(subQuery, chunks.value);
    return reranked.value;
  })
);
```

Each sub-query independently runs the full embed → hybrid retrieve → rerank stack in parallel. A 4-sub-query decomposition runs 4 parallel retrieval passes, covering 4 different "angles" of the document corpus.

---

### Step 3.3 — Merge and deduplicate

```typescript
const allChunks = retrievalResults.flat();

// Deduplicate by chunk ID — keep the highest score for each
const seen = new Map<string, RetrievedChunk>();
for (const chunk of allChunks) {
  const existing = seen.get(chunk.id);
  if (!existing || chunk.score > existing.score) {
    seen.set(chunk.id, chunk);
  }
}

const mergedChunks = [...seen.values()]
  .sort((a, b) => b.score - a.score)
  .slice(0, RERANKED_TOP_K * 2);  // allow slightly more context for complex questions
```

---

### Step 3.4 — Single generation with original query

```typescript
// Uses the ORIGINAL query, not the sub-queries
const streamResult = await generator.generate(originalQuery, mergedChunks, { history });
```

The LLM receives all retrieved chunks (from across sub-query passes) but is asked to answer the user's original question — synthesis over a broader evidence set.

---

### Step 3.5 — Persist sub-queries (async)

```typescript
// Fire-and-forget: record sub-queries for debugging/analytics
void Promise.all(
  subQueries.map((sq, i) =>
    createQueryDecomposition({ queryLogId, subQuery: sq, subQueryIndex: i })
  )
);
```

Sub-queries are stored in the `query_decompositions` table linked to the `query_logs` row.

---

## The Full Request Lifecycle

```
Browser                    Next.js Server               External APIs
  │                              │                           │
  │──POST /api/chat──────────────▶                           │
  │                              │──[HyDE: generate hyp.]──▶│ Groq
  │                              │◀──hypothetical answer─────│
  │                              │                           │
  │                              │──embed(query/hyp.)───────▶│ OpenAI
  │                              │◀──1536-dim vector─────────│
  │                              │                           │
  │                              │──pgvector HNSW ───────────┐
  │                              │──PostgreSQL BM25──────────┤ Postgres
  │                              │◀──dense + sparse chunks───┘
  │                              │  RRF fusion (in-process)
  │                              │  RetrievalOrderReranker (preserves RRF order)
  │                              │  [expand parents if P-C]
  │                              │                           │
  │                              │──Groq streaming──────────▶│ Groq
  │◀──SSE stream starts──────────│◀──token by token──────────│
  │◀──"Based on the report..."───│◀──"Based on..."───────────│
  │  ...streaming tokens...      │  ...                       │
  │◀──{"_type":"citations"...}───│◀──(stream close)──────────│
  │◀──[DONE]─────────────────────│                           │
  │                              │                           │
  │  [tokens delivered]          │──persist message──────────┐
  │                              │──LLM-as-judge evaluate───▶│ Groq (awaited in flush)
  │                              │◀──{faithfulness,relevance}│
  │                              │──update query_logs────────┘ Postgres

Total: ~700-800ms to first token (standard pipeline)
       +300ms with HyDE | +300ms with decomposition
```
