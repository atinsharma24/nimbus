# Core Concepts

A plain-English explanation of the AI and systems concepts used in Project Nimbus — designed for engineers comfortable with code but new to RAG and LLMs.

---

## Table of Contents

1. [RAG — Retrieval-Augmented Generation](#1-rag--retrieval-augmented-generation)
2. [Vector Embeddings](#2-vector-embeddings)
3. [Chunking Strategies](#3-chunking-strategies)
4. [Retrieval](#4-retrieval)
5. [Hybrid Search — Dense + Sparse + RRF](#5-hybrid-search--dense--sparse--rrf)
6. [Reranking](#6-reranking)
7. [Conversation History (Multi-Turn RAG)](#7-conversation-history-multi-turn-rag)
8. [Source Citations](#8-source-citations)
9. [Document Collections](#9-document-collections)
10. [HyDE — Hypothetical Document Embeddings](#10-hyde--hypothetical-document-embeddings)
11. [Parent-Child Retrieval](#11-parent-child-retrieval)
12. [Query Decomposition](#12-query-decomposition)
13. [LLM-as-Judge Evaluation](#13-llm-as-judge-evaluation)
14. [Streaming — SSE and ReadableStream](#14-streaming--sse-and-readablestream)
15. [The Result Monad](#15-the-result-monad)
16. [HNSW — Approximate Nearest Neighbour Search](#16-hnsw--approximate-nearest-neighbour-search)
17. [The Latency Budget](#17-the-latency-budget)

---

## 1. RAG — Retrieval-Augmented Generation

**Problem:** LLMs are frozen at their training cutoff and know nothing about your specific documents.

**Solution:** At query time, retrieve relevant passages from your own document store and feed them as context to the LLM. The LLM then generates an answer *from that context*, not from its weights.

```
Without RAG:
User: "What is the Q3 revenue?"
LLM: "I don't know — I wasn't trained on your financials."

With RAG:
User: "What is the Q3 revenue?"
System: [retrieves "Q3 revenue was $4.2M" from document]
LLM: "According to the document, Q3 revenue was $4.2M."
```

The critical constraint: the LLM is instructed to answer *only from the provided context*. This prevents hallucination about your specific domain.

**Two pipelines:**
- **Ingestion** — parse document → chunk text → embed → store in vector DB
- **Query** — embed query → retrieve chunks → rerank → generate with context

---

## 2. Vector Embeddings

An embedding converts text into a fixed-length array of numbers (a **vector**). Texts with similar meaning land *close together* in this high-dimensional space.

```
"The company earned $4.2M in Q3"  →  [0.12, -0.83, 0.04, ... ]  (1536 numbers)
"Q3 revenue was four point two million"  →  [0.11, -0.81, 0.05, ... ]  (similar!)
"The weather in Paris today"  →  [-0.73, 0.21, -0.44, ... ]  (very different)
```

**Nimbus uses:** OpenAI `text-embedding-3-small` — 1536-dimensional vectors, L2-normalised (unit hypersphere), cosine similarity.

**Cosine similarity** between two vectors measures the angle between them. After L2-normalisation, cosine similarity = dot product. Ranges −1 to 1; 1 = identical direction (most similar).

**Why L2-normalise?** When all vectors sit on a unit sphere, the nearest-neighbour search only needs to compare angles, not magnitudes. This makes HNSW indexing more accurate and the `<=>` operator in pgvector (cosine distance) work correctly.

---

## 3. Chunking Strategies

Documents are too long to fit in an LLM context window and too long to embed as a whole. Chunking splits them into segments that:
1. Fit in the context window for generation
2. Represent a coherent unit of meaning for embedding

### Fixed-Size Chunking (`FixedSizeChunker`)

```
Document text
     │
     ▼  Sliding window: 512 BPE tokens, 64-token overlap
     │
[Chunk 0: tokens 0-511] [Chunk 1: tokens 448-959] [Chunk 2: tokens 896-1407] ...
                 ▲_overlap_▲                ▲_overlap_▲
```

The **overlap** ensures that a sentence straddling two windows appears in both, so it's always retrievable.

**BPE tokens** (Byte-Pair Encoding) are how LLMs tokenise text. One token ≈ 0.75 words. A 512-token chunk is approximately 380 words.

### Parent-Child Chunking (`ParentChildChunker`)

*See [Section 11](#11-parent-child-retrieval) for full explanation.*

Small (256-token) **child chunks** are embedded and indexed. Each child knows which large (1024-token) **parent chunk** it came from. At query time, matches are made on child precision, then expanded to parent context for the LLM.

---

## 4. Retrieval

### Dense Retrieval (Vector Search)

Given the query vector, find the `K` most similar chunk vectors using approximate nearest-neighbour search (HNSW index in pgvector). This is called "dense" because every dimension of the 1536-d vector carries information.

**Works well for:** Semantic similarity (meaning-based matching, paraphrases, synonyms).

**Weakness:** Exact keyword matches are unreliable. "Q3 FY2024" might not match "third quarter of fiscal year 2024" in embedding space if the training distribution doesn't align.

### Sparse Retrieval (Full-Text Search / BM25)

PostgreSQL's built-in full-text search using `to_tsvector` and `ts_rank`. This is "sparse" in the sense that only matching words contribute to the score — all other dimensions are zero.

**BM25** (Best Match 25) is a classic information-retrieval scoring formula that accounts for:
- Term frequency within a document (TF)
- Inverse document frequency across all documents (IDF) — rare terms score higher
- Document length normalisation

**Works well for:** Exact keyword matches, product codes, proper nouns, technical jargon.

**Weakness:** Misses synonyms and paraphrases — "automobile" doesn't match "car".

---

## 5. Hybrid Search — Dense + Sparse + RRF

Hybrid search combines both retrieval legs, getting the best of both worlds.

### Reciprocal Rank Fusion (RRF)

After running both dense and sparse searches independently (returning ranked lists), RRF merges them without needing to know the raw scores — only rank positions matter.

```
For each chunk, for each list it appears in:
  score += 1 / (K + rank + 1)    where K = 60 (constant)
```

Why K=60? It was empirically found to work well. It dampens the impact of the top positions (prevents one very-high-ranked result from dominating) while still rewarding high ranks.

**Example:**

| Chunk | Dense rank | Sparse rank | RRF score |
|---|---|---|---|
| Chunk A | 1 | 3 | 1/61 + 1/63 = 0.0164 + 0.0159 = 0.0323 |
| Chunk B | 2 | 1 | 1/62 + 1/61 = 0.0161 + 0.0164 = 0.0325 |
| Chunk C | 5 | — | 1/65 = 0.0154 |

A chunk in both lists gets an additive boost — it's "double confirmed" as relevant.

### Implementation in Nimbus

`HybridRetriever` runs both legs in parallel (`Promise.all`), merges in-memory with RRF, and returns the top-N results. The dense and sparse legs each fetch `topK × 3` candidates to give RRF enough material.

---

## 6. Reranking

After retrieval (which prioritises recall — finding many potentially relevant chunks), reranking prioritises **precision** — putting the best chunks at the top.

Nimbus uses `HeuristicReranker`:

```
score = 0.7 × similarity_score + 0.3 × 1/(chunkIndex + 1)
```

This blends:
- **Semantic similarity** (how relevant the chunk is to the query)
- **Position bias** (earlier chunks in a document tend to contain summaries/introductions — often more useful)

After reranking, the top 5 chunks are passed to the LLM. Fewer chunks = faster generation + less hallucination from irrelevant context.

---

## 7. Conversation History (Multi-Turn RAG)

Standard RAG is stateless — each query is independent. Multi-turn RAG injects prior messages into the LLM prompt so the model can answer follow-up questions.

```
System: "Answer based only on this context: [chunks]"
User:   "What was Q3 revenue?"          ← message 1 (stored)
Asst:   "Q3 revenue was $4.2M."         ← message 2 (stored)
User:   "How does that compare to Q2?"  ← message 3 (new query)
Asst:   [generates answer using both context AND prior messages]
```

### Storage

Conversations and messages are persisted in PostgreSQL (`conversations` + `messages` tables). When a `conversationId` is provided to the chat API, the server loads all prior messages and passes them as `history` to `GroqGenerator`.

### Context window management

Groq's `llama-3.3-70b-versatile` has a 128k-token context window. For very long conversations, older messages would eventually push out the RAG context. The current implementation passes all messages — a production system would truncate at a max token count.

---

## 8. Source Citations

After the LLM answer streams to the client, the pipeline appends a final SSE event containing the source documents used:

```
data: Based on the report, Q3 revenue was $4.2M.\n\n
data: This represents a 12% increase over Q2.\n\n
data: {"_type":"citations","sources":[{"documentId":"...","filename":"Q3_report.pdf","chunkIndex":3,"score":0.92}]}\n\n
data: [DONE]\n\n
```

The client detects the `_type: "citations"` JSON event, extracts the sources, and renders them as clickable chips below the assistant message.

**Why append instead of interleave?** The LLM doesn't "know" which sources support which sentence. Appending at the end is correct — these are the chunks that informed the entire answer.

---

## 9. Document Collections

Collections are named groups of documents that let users scope queries to a subset of their knowledge base.

```
Collection: "Q4 2024 Reports"
  ├── q4_revenue.pdf
  ├── q4_ops_summary.pdf
  └── q4_board_deck.pdf

Collection: "Engineering Docs"
  ├── architecture.md
  └── api_reference.pdf
```

When a `collectionId` is passed to the chat API, `WHERE chunk.document_id IN (SELECT document_id FROM document_collections WHERE collection_id = ?)` is added to both the dense and sparse retrieval queries. This prevents answers from mixing information across unrelated document sets.

A document can belong to multiple collections. The `document_collections` table uses a `UNIQUE(collection_id, document_id)` constraint so the same document is never added to the same collection twice.

---

## 10. HyDE — Hypothetical Document Embeddings

*Gao et al., 2022 — "Precise Zero-Shot Dense Retrieval without Relevance Labels"*

### The Problem

Query vectors and document chunk vectors live in different "spaces". A question like *"How did revenue grow?"* looks very different in embedding space from a chunk saying *"Q3 revenue grew 12% YoY"* — even though they're semantically paired.

This semantic gap reduces recall, especially for abstract or indirect questions.

### The Solution

Instead of embedding the raw query, generate a **hypothetical answer** first, then embed that:

```
Standard:  embed("How did revenue grow?")        → query vector [far from answer chunks]
HyDE:      LLM("Write a 2-3 sentence answer to: How did revenue grow?")
           → "Revenue grew approximately 10-15% driven by..."  (hypothetical)
           → embed("Revenue grew approximately 10-15%...")     → vector [close to real answer chunks]
```

The hypothetical answer is wrong (the LLM is guessing), but its **embedding** lands in the same region of the vector space as real answers to that question. This dramatically improves recall for queries where vocabulary divergence is the bottleneck.

### Multi-Hypothesis Averaging

With `numHypotheses > 1`, the expander generates N hypothetical answers, embeds each one, and averages the vectors (centroid). This produces a more stable query representation — less sensitive to any single hallucinated detail.

```
hypothesis_1 vector + hypothesis_2 vector + hypothesis_3 vector
─────────────────────────────────────────────────────────────── = centroid vector
                              3
```

### When to Use HyDE

Good: Abstract questions, indirect queries, anything where question vocabulary ≠ answer vocabulary.

Poor: Keyword-heavy queries with exact technical terms, questions where BM25 already works well. (HyDE adds ~300ms latency per call.)

---

## 11. Parent-Child Retrieval

Also called "small-to-big retrieval" — a technique that separates the *indexing granularity* from the *generation context size*.

### The Precision-Context Tradeoff

| Chunk Size | ANN Precision | LLM Context |
|---|---|---|
| Small (128 tokens) | High — focused meaning, less noise | Low — often missing surrounding context |
| Large (1024 tokens) | Lower — too much noise in a single vector | High — full surrounding context |

Parent-child retrieval gets the best of both:

```
Ingestion:
  Document text
      │
      ├── Parent chunks (1024 tokens, no overlap) — stored with embedding = null
      │   These are for LLM context only — never searched directly.
      │
      └── Child chunks (256 tokens, 32-token overlap) — embedded + HNSW indexed
          parentChunkId → FK to parent chunk
          These are searched for precise matching.

Query time:
  embed(query)
      │
      ▼ HNSW ANN on child chunks → top-K child chunks (precise matches)
      │
      ▼ expand: getParentChunks([child.parentChunkId ...])
      │         dedup (multiple children may share one parent)
      │
      ▼ Send parent content to LLM (full 1024-token context)
```

### Why It Works

Each child chunk is a focused, noise-free unit for matching. The HNSW index finds the exact passage within a large document. But the LLM receives the full parent — the sentence before and after, the full paragraph — giving it the context needed to generate a complete, accurate answer.

---

## 12. Query Decomposition

Complex questions often require retrieving information from multiple parts of a document (or multiple documents). A single retrieval pass can only return chunks relevant to one "angle" of the question.

### Fan-Out Retrieval

```
Original: "How did Acme Corp's revenue and headcount change between 2022 and 2024?"

Decomposed into 3 sub-queries:
  [0] "Acme Corp revenue 2022"
  [1] "Acme Corp revenue 2024"
  [2] "Acme Corp headcount 2022 2024"

→ Run full pipeline for each sub-query in parallel
→ Merge all retrieved chunks, deduplicate by chunk ID
→ Single final generation: GroqGenerator(originalQuery, mergedChunks)
```

**Key insight:** The final generation uses the *original* query, not the sub-queries. The decomposition is purely a retrieval optimisation — the LLM sees the user's actual intent.

### Graceful Fallback

`QueryDecomposer` always returns `ok: true`. If the Groq call fails or returns unparseable JSON, the `subQueries` array falls back to `[originalQuery]`, making decomposition a no-op. The pipeline never fails because of the decomposer.

### When to Use Decomposition

Good: Multi-part questions, comparative questions ("compare X and Y"), temporal questions ("how did X change over time?"), questions spanning multiple document sections.

Poor: Simple factual lookups — decomposition adds latency (extra Groq call + parallel retrieval) for no benefit.

---

## 13. LLM-as-Judge Evaluation

How do you know if an RAG system is working well? Human evaluation doesn't scale. LLM-as-Judge uses another LLM call (at temperature=0 for determinism) to score each answer.

### Metrics

**Faithfulness** [0.0 to 1.0]: Is the answer supported by the provided context? Does it contain claims not in the source documents (hallucination)?

**Relevance** [0.0 to 1.0]: Does the answer address the user's question?

### Implementation in Nimbus

`LLMEvaluator.evaluate(query, answer, context)`:
1. Calls Groq with a structured prompt asking for JSON `{faithfulness: 0.0-1.0, relevance: 0.0-1.0}`
2. Temperature=0 — maximally deterministic
3. Returns `-1` as a sentinel if the call fails (never blocks the chat flow)
4. Scores stored in `query_logs` table

### Fire-and-Forget

Evaluation runs **after** the SSE stream closes — it never adds latency to the user's experience. From `apps/web/app/api/chat/route.ts`:

```typescript
// TransformStream.flush() fires after stream closes
void (async () => {
  await evaluator.evaluate(query, fullAnswer, topChunks);
  await updateQueryLog(queryLogId, { faithfulness, relevance });
})();
```

### Analytics Dashboard

The scores feed the `/api/analytics` endpoint, which returns daily averages displayed in `AnalyticsPanel` with charts for quality trends over time.

---

## 14. Streaming — SSE and ReadableStream

### Server-Sent Events (SSE)

SSE is a simple HTTP-based protocol for streaming text from server to client over a single long-lived connection. Each event is a line prefixed with `data: ` and terminated by two newlines:

```
HTTP/1.1 200 OK
Content-Type: text/event-stream

data: The first token \n\n
data: of the answer \n\n
data: {"_type":"citations","sources":[...]}\n\n
data: [DONE]\n\n
```

The browser receives each event immediately as it arrives. The Groq streaming API returns tokens in this format; Nimbus relays them directly to the client.

### TransformStream Interception

The Nimbus chat route wraps the Groq response stream in a `TransformStream`. This intercepts bytes mid-flight to:
1. Accumulate the full assistant text (for database persistence)
2. Pass tokens through unchanged to the HTTP response

```
Groq stream → TransformStream → HTTP response (to browser)
                    │
                    └── accumulates fullAnswer in buffer
                    └── flush(): persist message to DB + run evaluation
```

This avoids a second full streaming pass and adds zero latency.

### ReadableStream API

The `response.body.getReader()` method in the browser returns a `ReadableStreamDefaultReader`. The chat component calls `reader.read()` in a loop until `done === true`, decoding bytes and parsing SSE events manually.

---

## 15. The Result Monad

Every function that can fail returns `Result<T>` instead of throwing:

```typescript
type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };
```

**Why not just throw?**
- Thrown errors are invisible in type signatures — callers don't know what can fail
- `try/catch` blocks are easy to forget
- Result types make failure handling explicit and exhaustive

**Railway-Oriented Programming**: Pipeline stages chain like railway tracks. On success, flow continues straight. On failure (`ok: false`), the pipeline short-circuits:

```typescript
const parseResult = parseDocument(bytes, mimeType);
if (!parseResult.ok) return fail(parseResult.error);  // ← off-ramp

const chunkResult = chunker.chunk(parseResult.value, documentId);
if (!chunkResult.ok) return fail(chunkResult.error);  // ← off-ramp

// ... each stage only runs if all prior stages succeeded
```

---

## 16. HNSW — Approximate Nearest Neighbour Search

Finding the true nearest neighbour in 1536-dimensional space by exhaustive comparison is O(n × d) — with millions of chunks, that's too slow.

**HNSW** (Hierarchical Navigable Small World) builds a multi-layer graph:
- Top layers: long-range connections (fast rough navigation)
- Bottom layers: short-range connections (fine-grained local search)

Query time: start at the top layer, greedily navigate toward the query vector, drop to lower layers as you converge → typically O(log n).

**Trade-offs:** HNSW is *approximate* — it can miss the true nearest neighbour in rare cases. In practice, recall@10 is >95% for well-configured indexes. For RAG, this is acceptable — retrieving the 2nd most relevant chunk instead of the 1st has minimal impact on answer quality.

pgvector's HNSW implementation uses cosine distance (`vector_cosine_ops`) matching Nimbus's L2-normalised embeddings.

---

## 17. The Latency Budget

Nimbus targets **800ms** from request receipt to the **first streamed token** reaching the browser.

| Stage | Target | Technique |
|---|---|---|
| Embed query | 50ms | Single OpenAI API call |
| Dense search | 20ms | HNSW index (O(log n)) |
| Sparse search | 15ms | GIN index on tsvector |
| Dense + sparse | 20ms total | `Promise.all` — parallel |
| RRF fusion | <1ms | In-memory sort, ~15-30 items |
| Reranking | 30ms | Pure JS, no API call |
| LLM first token | 600ms | Groq is ~30% faster than OpenAI |
| Handler overhead | 100ms | Next.js, JSON, DB writes |

**Optional additions:**
- HyDE: +~300ms (one Groq call for hypothetical generation)
- Query decomposition: +~300ms (one Groq call) + parallel retrieval

All stages emit `console.warn` if they exceed their budget, making slow requests easy to spot in logs.
