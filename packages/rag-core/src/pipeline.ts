/**
 * @module pipeline
 * @description Orchestrators that wire together every RAG pipeline stage.
 *
 * Exported functions:
 *   ingestDocument         — parse → chunk → embed → index (ingestion)
 *   queryPipeline          — [HyDE?] embed → hybrid retrieve → rerank → generate
 *   decomposedQueryPipeline — decompose → fan-out queryPipeline → synthesize (Day 14)
 *
 * PATTERN: Railway-Oriented Programming — each step returns Result<T>.
 * Failure anywhere short-circuits the rest and propagates the error.
 *
 * [INTERVIEW ANCHOR] queryPipeline now returns `{ stream, topChunks }`.
 * topChunks is needed by the chat route for:
 *   1. Building citation metadata (SEL-138)
 *   2. LLM-as-judge evaluation — the evaluator needs the context to score faithfulness
 * Returning both together keeps the pipeline as a single coherent unit.
 */

import {
  updateDocumentStatus,
  publishDocumentChunks,
  getDocumentsByIds,
  getParentChunks,
  createQueryDecomposition,
} from '@nimbus/db';
import { LATENCY_BUDGET, DEFAULT_TOP_K, RERANKED_TOP_K, encodeStreamEvent } from '@nimbus/config';
import type { Result, AppError, CitationSource, ConversationMessage, RetrievedChunk } from '@nimbus/config';

import { FixedSizeChunker, ParentChildChunker } from './chunker';
import { OpenAIEmbedder } from './embedder';
import { GeminiEmbedder, GeminiGenerator } from './gemini';
import { encode } from 'gpt-tokenizer';
import { HybridRetriever } from './hybrid-retriever';
import { RetrievalOrderReranker } from './reranker';
import { GroqGenerator, AnthropicGenerator } from './generator';
import { HyDEExpander } from './hyde';
import { QueryDecomposer } from './decomposer';
import { parseDocument } from './parsers';
import type { Chunker, Embedder, Retriever, Reranker, Generator } from './interfaces';

/**
 * Factory: pick the active LLM generator based on AI_PROVIDER env var.
 * Embeddings use Gemini in Gemini mode and OpenAI for the other providers.
 *
 * [INTERVIEW ANCHOR] The provider abstraction means adding a third provider
 * (Gemini, Mistral, local Ollama) is just a new class + one case here.
 */
function createGenerator(): Generator {
  const provider = process.env['AI_PROVIDER'] ?? 'gemini';
  if (provider === 'gemini') return new GeminiGenerator();
  if (provider === 'anthropic') {
    console.info('[pipeline] Active LLM provider: anthropic');
    return new AnthropicGenerator();
  }
  console.info('[pipeline] Active LLM provider: groq (llama-3.3-70b-versatile)');
  return new GroqGenerator();
}

// =====================================================================
// Ingestion pipeline
// =====================================================================

interface IngestOptions {
  chunker?: Chunker;
  embedder?: Embedder;
}

interface IngestResult {
  documentId: string;
  chunksCreated: number;
}

/**
 * Full document ingestion pipeline: parse → chunk → embed → index.
 *
 * Steps:
 *  1. updateDocumentStatus → processing
 *  2. parseDocument(content, mimeType) → plain text
 *  3. chunker.chunk(text, documentId) → Chunk[]
 *  4. embedder.embedBatch(chunk contents) → number[][]
 *  5. Attach embeddings to chunks
 *  6. insertChunks(embeddedChunks) → ChunkRow[]
 *  7. updateDocumentStatus → indexed
 */
export async function ingestDocument(
  documentId: string,
  content: Buffer | string,
  mimeType: string,
  options?: IngestOptions,
): Promise<Result<IngestResult>> {
  const deadline = Date.now() + 45000;
  const chunker = options?.chunker ?? new FixedSizeChunker();
  const embedder = options?.embedder ?? ((process.env['AI_PROVIDER'] ?? 'gemini') === 'gemini' ? new GeminiEmbedder(deadline) : new OpenAIEmbedder());

  if (process.env['NODE_ENV'] === 'development') console.time('[pipeline] ingestDocument');

  async function fail(error: AppError): Promise<Result<IngestResult>> {
    await updateDocumentStatus(documentId, 'failed', 'Indexing failed. Check readiness, provider access and retry.');
    return { ok: false, error };
  }

  const processing = await updateDocumentStatus(documentId, 'processing');
  if (!processing.ok) return processing;

  const parseResult = await parseDocument(content, mimeType);
  if (!parseResult.ok) {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[pipeline] ingestDocument');
    return fail(parseResult.error);
  }

  if (encode(parseResult.value).length > 8192) return fail({ code: 'INGESTION_TOO_LARGE', message: 'Demo documents are limited to 8192 tokenizer tokens. Split the document.' });
  const chunkResult = chunker.chunk(parseResult.value, documentId);
  if (!chunkResult.ok) {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[pipeline] ingestDocument');
    return fail(chunkResult.error);
  }
  const chunks = chunkResult.value;

  // Separate parent chunks (no embedding needed) from child/standard chunks (must be embedded)
  // ParentChildChunker marks child chunks with parentChunkId; standard chunkers produce no parents.
  const parentOnlyChunks = chunks.filter((c) => c.parentChunkId === null && chunks.some((other) => other.parentChunkId === c.id));

  const chunksThatNeedEmbedding = chunks.filter((c) => !parentOnlyChunks.includes(c));

  const embedResult = await embedder.embedBatch(chunksThatNeedEmbedding.map((c) => c.content));
  if (!embedResult.ok) {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[pipeline] ingestDocument');
    return fail(embedResult.error);
  }

  // Build rows: parent chunks get null embedding, child/standard chunks get their embedding
  const embeddingMap = new Map(chunksThatNeedEmbedding.map((c, i) => [c.id, embedResult.value[i] ?? []]));

  const chunkRows = chunks.map((chunk) => ({
    id: chunk.id,
    documentId: chunk.documentId,
    content: chunk.content,
    chunkIndex: chunk.chunkIndex,
    parentChunkId: chunk.parentChunkId ?? null,
    embedding: parentOnlyChunks.some((p) => p.id === chunk.id) ? null : (embeddingMap.get(chunk.id) ?? null),
  }));

  if (Date.now() >= deadline) return fail({ code: 'INGESTION_TIMEOUT', message: 'Ingestion deadline exceeded' });
  const insertResult = await publishDocumentChunks(documentId, chunkRows);
  if (!insertResult.ok) {
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[pipeline] ingestDocument');
    return fail(insertResult.error);
  }


  if (process.env['NODE_ENV'] === 'development') console.timeEnd('[pipeline] ingestDocument');

  return { ok: true, value: { documentId, chunksCreated: chunksThatNeedEmbedding.length } };
}

// =====================================================================
// Query pipeline
// =====================================================================

interface QueryOptions {
  embedder?: Embedder;
  retriever?: Retriever;
  reranker?: Reranker;
  generator?: Generator;
  topK?: number;
  history?: ConversationMessage[];
  /** Scope retrieval to a specific document collection */
  collectionId?: string;
  /**
   * When true, embed a LLM-generated hypothetical answer instead of the raw query.
   * HyDE (Gao et al. 2022) improves recall for abstract/indirect questions by
   * shifting the query vector from question-space into answer-space.
   * Adds ~200–400ms latency for the extra LLM call.
   */
  useHyde?: boolean;
  /** Number of hypothetical documents to average for the HyDE embedding. Default 1. */
  hydeNumHypotheses?: number;
  /**
   * When true, expand retrieved child chunks to their parent chunks before generation.
   * Requires documents to have been ingested with ParentChildChunker.
   * Chunks without a parentChunkId are passed through unchanged.
   */
  useParentChild?: boolean;
}

/**
 * Returned by queryPipeline — stream for SSE response, topChunks for evaluation.
 * The chat route uses both: stream → HTTP body, topChunks → LLM-as-judge input.
 */
export interface QueryResult {
  stream: ReadableStream;
  topChunks: RetrievedChunk[];
}

/**
 * Wrap an inner ReadableStream with a trailing citations SSE event.
 * Emits typed citations before the terminal done event.
 */
function appendCitationsToStream(
  inner: ReadableStream,
  sources: CitationSource[],
): ReadableStream {
  const reader = inner.getReader();
  const encoder = new TextEncoder();

  return new ReadableStream({
    async start(controller) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
        }
        controller.enqueue(encodeStreamEvent({ type: 'citations', sources }));
        controller.enqueue(encodeStreamEvent({ type: 'done' }));
        controller.close();
      } catch (error) { controller.error(error); }
    },
    cancel() {
      void reader.cancel();
    },
  });
}

/**
 * Full query pipeline: embed → hybrid retrieve → rerank → generate → append citations.
 *
 * Steps:
 *  1. embedder.embed(query) → number[]
 *  2. retriever.retrieve(embedding, { topK, queryText, collectionId }) → RetrievedChunk[]
 *     Uses HybridRetriever by default (dense + BM25 + RRF)
 *  3. reranker.rerank(query, chunks) → top-5 reordered chunks
 *  4. Fetch document filenames → build CitationSource[]
 *  5. generator.generate(query, topChunks, { history }) → ReadableStream
 *  6. Wrap stream to append citations terminal SSE event
 *
 * @returns Result<QueryResult> — { stream, topChunks }
 *   stream: SSE-formatted ReadableStream, piped to HTTP response
 *   topChunks: used by chat route for LLM-as-judge evaluation
 */
export async function queryPipeline(
  query: string,
  options?: QueryOptions,
): Promise<Result<QueryResult>> {
  const embedder = options?.embedder ?? ((process.env['AI_PROVIDER'] ?? 'gemini') === 'gemini' ? new GeminiEmbedder() : new OpenAIEmbedder());
  const retriever = options?.retriever ?? new HybridRetriever();
  const reranker = options?.reranker ?? new RetrievalOrderReranker();
  const topK = options?.topK ?? DEFAULT_TOP_K;
  const history = options?.history ?? [];
  const collectionId = options?.collectionId;
  const useHyde = options?.useHyde ?? false;
  const useParentChild = options?.useParentChild ?? false;

  const e2eStart = Date.now();
  if (process.env['NODE_ENV'] === 'development') console.time('[pipeline] queryPipeline E2E');

  // Step 1: Embed the query (or a HyDE hypothetical answer if useHyde is set)
  let embedResult: Awaited<ReturnType<Embedder['embed']>>;
  if (useHyde) {
    if (process.env['NODE_ENV'] === 'development') console.time('[pipeline] hyde expand');
    const hyde = new HyDEExpander({ numHypotheses: options?.hydeNumHypotheses ?? 1 }, embedder);
    embedResult = await hyde.expand(query);
    if (process.env['NODE_ENV'] === 'development') console.timeEnd('[pipeline] hyde expand');
  } else {
    embedResult = await embedder.embed(query);
  }
  if (!embedResult.ok) return embedResult;

  // Step 2: Hybrid retrieve (dense + BM25 + RRF, scoped to collection if set)
  const retrieveResult = await retriever.retrieve(embedResult.value, {
    topK,
    queryText: query,
    collectionId,
  });
  if (!retrieveResult.ok) return retrieveResult;
  if (retrieveResult.value.length === 0) {
    return {
      ok: false,
      error: { code: 'PIPELINE_NO_CHUNKS', message: 'Retrieval returned zero chunks' },
    };
  }

  // Step 3: Preserve retrieval rank by default, then select RERANKED_TOP_K chunks.
  const rerankedAll = await reranker.rerank(query, retrieveResult.value);
  if (!rerankedAll.ok) return rerankedAll;
  let topChunks = rerankedAll.value.slice(0, RERANKED_TOP_K);
  if (topChunks.length === 0) {
    return {
      ok: false,
      error: { code: 'PIPELINE_NO_CHUNKS', message: 'Reranking returned zero chunks' },
    };
  }

  // Step 3b: Parent-child expansion — replace child chunks with their parent chunks.
  // [INTERVIEW ANCHOR] Only child chunks (parentChunkId != null) are expanded.
  // Standard chunks (parentChunkId == null) pass through unchanged.
  // Multiple children with the same parent collapse to one parent (dedup).
  if (useParentChild) {
    const parentIds = Array.from(
      new Set(topChunks.filter((c) => c.parentChunkId).map((c) => c.parentChunkId!)),
    );
    if (parentIds.length > 0) {
      const parentResult = await getParentChunks(parentIds);
      if (parentResult.ok && parentResult.value.length > 0) {
        const parentMap = new Map(parentResult.value.map((p) => [p.id, p]));
        const seenParents = new Set<string>();
        const expanded: import('@nimbus/config').RetrievedChunk[] = [];
        for (const chunk of topChunks) {
          if (chunk.parentChunkId && parentMap.has(chunk.parentChunkId)) {
            if (!seenParents.has(chunk.parentChunkId)) {
              seenParents.add(chunk.parentChunkId);
              const parent = parentMap.get(chunk.parentChunkId)!;
              expanded.push({
                id: parent.id, documentId: parent.documentId, content: parent.content,
                chunkIndex: parent.chunkIndex, embedding: parent.embedding ?? undefined,
                parentChunkId: parent.parentChunkId,
                score: chunk.score,
              });
            }
          } else {
            expanded.push(chunk);
          }
        }
        topChunks = expanded;
      }
    }
  }

  // Step 4: Fetch document filenames for citation metadata
  const uniqueDocIds = Array.from(new Set(topChunks.map((c) => c.documentId)));
  const docsResult = await getDocumentsByIds(uniqueDocIds);
  const docNameMap = new Map<string, string>();
  if (docsResult.ok) {
    for (const doc of docsResult.value) docNameMap.set(doc.id, doc.filename);
  }
  const citations: CitationSource[] = topChunks.map((c) => ({
    documentId: c.documentId,
    filename: docNameMap.get(c.documentId) ?? 'Unknown document',
    chunkIndex: c.chunkIndex,
    score: c.score,
  }));

  // Step 5: Generate streaming LLM response with conversation history
  // Do not construct a provider client until usable document context exists.
  const generator = options?.generator ?? createGenerator();
  const generateResult = await generator.generate(query, topChunks, { history });
  if (!generateResult.ok) return generateResult;

  const e2eMs = Date.now() - e2eStart;
  if (process.env['NODE_ENV'] === 'development') console.timeEnd('[pipeline] queryPipeline E2E');
  if (e2eMs > LATENCY_BUDGET.TOTAL) {
    console.warn(`[pipeline] ⚠️ E2E latency ${e2eMs}ms exceeds ${LATENCY_BUDGET.TOTAL}ms budget`);
  }

  // Step 6: Append citations terminal event to the generator stream
  const stream = appendCitationsToStream(generateResult.value, citations);

  return { ok: true, value: { stream, topChunks } };
}

// =====================================================================
// Decomposed query pipeline (Day 14 — SEL-145)
// =====================================================================

interface DecomposedQueryOptions extends QueryOptions {
  /** ID of the query log entry — used to persist sub-queries for tracing */
  queryLogId?: string;
}

/**
 * Multi-hop query pipeline via query decomposition.
 *
 * Steps:
 *  1. QueryDecomposer.decompose(query) → subQueries[]
 *  2. Run queryPipeline in parallel for each sub-query
 *  3. Merge and deduplicate retrieved chunks by chunk ID
 *  4. Pass merged context to LLM with original query for final synthesis
 *  5. Persist sub-queries to query_decompositions table (if queryLogId provided)
 *
 * [INTERVIEW ANCHOR] "Fan-out retrieval": each sub-query independently activates
 * different regions of the document corpus. The final synthesis step sees all
 * retrieved context, giving the LLM everything it needs for multi-hop answers.
 *
 * Falls back gracefully: if decomposition returns a single sub-query (simple question),
 * this function behaves identically to queryPipeline.
 */
export async function decomposedQueryPipeline(
  query: string,
  options?: DecomposedQueryOptions,
): Promise<Result<QueryResult>> {
  const generator = options?.generator ?? createGenerator();

  // Step 1: Decompose
  const decomposer = new QueryDecomposer();
  const decompResult = await decomposer.decompose(query);
  const subQueries = decompResult.ok ? decompResult.value.subQueries : [query];

  if (process.env['NODE_ENV'] === 'development') {
    console.log(`[pipeline] decomposed into ${subQueries.length} sub-queries:`, subQueries);
  }

  // Step 2: Fan-out — run retrieval (only, no generation) for each sub-query in parallel
  // We reuse the existing pipeline stages: embed → retrieve → rerank per sub-query
  // Then merge all chunks and generate once with the original query.
  const embedder = options?.embedder ?? ((process.env['AI_PROVIDER'] ?? 'gemini') === 'gemini' ? new GeminiEmbedder() : new OpenAIEmbedder());
  const retriever = options?.retriever ?? new HybridRetriever();
  const reranker = options?.reranker ?? new RetrievalOrderReranker();
  const topK = options?.topK ?? DEFAULT_TOP_K;
  const collectionId = options?.collectionId;
  const useHyde = options?.useHyde ?? false;
  const history = options?.history ?? [];

  const subResults = await Promise.all(
    subQueries.map(async (sq): Promise<Result<RetrievedChunk[]>> => {
      let embedResult: Awaited<ReturnType<Embedder['embed']>>;
      if (useHyde) {
        const hyde = new HyDEExpander({}, embedder);
        embedResult = await hyde.expand(sq);
      } else {
        embedResult = await embedder.embed(sq);
      }
      if (!embedResult.ok) return embedResult;

      const retrieveResult = await retriever.retrieve(embedResult.value, {
        topK, queryText: sq, collectionId,
      });
      if (!retrieveResult.ok) return retrieveResult;

      const rerankedResult = await reranker.rerank(sq, retrieveResult.value);
      if (!rerankedResult.ok) return rerankedResult;
      return { ok: true, value: rerankedResult.value.slice(0, RERANKED_TOP_K) };
    }),
  );

  // Step 3: Merge + deduplicate chunks across all sub-queries by chunk ID
  const seen = new Set<string>();
  const mergedChunks: RetrievedChunk[] = [];
  for (const result of subResults) {
    if (!result.ok) continue;
    for (const chunk of result.value) {
      if (!seen.has(chunk.id)) {
        seen.add(chunk.id);
        mergedChunks.push(chunk);
      }
    }
  }

  // Re-sort merged chunks by score descending, cap at RERANKED_TOP_K * 2
  const topChunks = mergedChunks
    .sort((a, b) => b.score - a.score)
    .slice(0, RERANKED_TOP_K * 2);

  if (topChunks.length === 0) {
    // Promise.all preserves query order, so report the first failed branch
    // deterministically rather than mislabelling an outage as empty search.
    const failure = subResults.find((result) => !result.ok);
    if (failure && !failure.ok) return failure;
    return {
      ok: false,
      error: { code: 'PIPELINE_NO_CHUNKS', message: 'Decomposed retrieval returned zero chunks' },
    };
  }

  // Step 4: Build citations
  const uniqueDocIds = Array.from(new Set(topChunks.map((c) => c.documentId)));
  const docsResult = await getDocumentsByIds(uniqueDocIds);
  const docNameMap = new Map<string, string>();
  if (docsResult.ok) {
    for (const doc of docsResult.value) docNameMap.set(doc.id, doc.filename);
  }
  const citations: CitationSource[] = topChunks.map((c) => ({
    documentId: c.documentId,
    filename: docNameMap.get(c.documentId) ?? 'Unknown document',
    chunkIndex: c.chunkIndex,
    score: c.score,
  }));

  // Step 5: Generate final answer with original (not decomposed) query
  const generateResult = await generator.generate(query, topChunks, { history });
  if (!generateResult.ok) return generateResult;

  // Step 6 (async, non-blocking): persist sub-queries for evaluation tracing
  if (options?.queryLogId) {
    const logId = options.queryLogId;
    void (async () => {
      for (let i = 0; i < subQueries.length; i++) {
        await createQueryDecomposition({
          queryLogId: logId,
          subQuery: subQueries[i]!,
          subQueryIndex: i,
        });
      }
    })();
  }

  const stream = appendCitationsToStream(generateResult.value, citations);
  return { ok: true, value: { stream, topChunks } };
}
