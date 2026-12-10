/**
 * @module interfaces
 * @description Strategy interfaces for each RAG pipeline stage.
 *
 * PATTERN: Strategy — defines a family of algorithms (chunking strategies,
 * embedding providers, retrieval methods) behind a common interface.
 * Concrete implementations are swappable without changing the calling code.
 *
 * [INTERVIEW ANCHOR] This is the Strategy Pattern from the Gang of Four.
 * In interviews: "I defined each pipeline stage as an interface so I can
 * swap Groq for a local model without touching the retrieval logic."
 *
 * Why interfaces and not abstract classes?
 * Interfaces have zero runtime cost — they're erased at compile time.
 * Abstract classes ship JavaScript. For pure type contracts, interfaces win.
 */

import type { Result, Chunk, RetrievedChunk } from '@nimbus/config';

// =============================================================
// Stage 1: Chunker
// Responsibility: Split a raw text document into overlapping segments
// =============================================================

export interface ChunkOptions {
  maxTokens: number;
  overlap: number;
}

/**
 * PATTERN: Strategy — Chunker interface.
 * Implementations: FixedSizeChunker, SentenceChunker, MarkdownChunker
 */
export interface Chunker {
  /**
   * Split raw text into chunks suitable for embedding.
   * @param text - Raw document text (post-parse)
   * @param documentId - Parent document ID for FK on each chunk
   * @param options - Chunking parameters (maxTokens, overlap)
   * @returns Result<Chunk[]> — never throws; errors surfaced in Result
   */
  chunk(
    text: string,
    documentId: string,
    options?: Partial<ChunkOptions>
  ): Result<Chunk[]>;
}

// =============================================================
// Stage 2: Embedder
// Responsibility: Convert text → high-dimensional float vector
// =============================================================

/**
 * PATTERN: Strategy — Embedder interface.
 * Implementations: GroqEmbedder, LocalEmbedder (via @xenova/transformers)
 *
 * [INTERVIEW ANCHOR] Embedding is a learned mapping from text to a vector space
 * where semantic similarity = geometric proximity (cosine distance).
 */
export interface Embedder {
  /**
   * Embed a single text string into a float vector.
   * @param text - The text to embed (typically a chunk or a query)
   * @returns Result<number[]> — the embedding vector; length = EMBEDDING_DIM
   */
  embed(text: string): Promise<Result<number[]>>;

  /**
   * Batch embed multiple texts — more efficient than calling embed() in a loop.
   * Default implementation calls embed() sequentially; providers may override
   * with a batch API call.
   */
  embedBatch(texts: string[]): Promise<Result<number[][]>>;
}

// =============================================================
// Stage 3: Retriever
// Responsibility: Given a query embedding, find the top-k most similar chunks
// =============================================================

export interface RetrievalOptions {
  topK: number;
  /** Minimum similarity score threshold [0, 1]. Chunks below this are discarded. */
  minScore?: number;
  /**
   * Plain-text query string for the sparse (BM25) leg of hybrid retrieval.
   * Required when using HybridRetriever; ignored by PgVectorRetriever.
   */
  queryText?: string;
  /**
   * Restrict retrieval to documents belonging to this collection UUID.
   * When absent, all indexed documents are searched.
   *
   * [INTERVIEW ANCHOR] Namespace isolation via JOIN filter — the HNSW index
   * is shared across all documents, but results are filtered post-ANN by
   * collection membership. Alternative: per-collection sub-indexes (faster
   * for very large collections, but operationally expensive).
   */
  collectionId?: string;
}

/**
 * PATTERN: Strategy — Retriever interface.
 * Implementations: PgVectorRetriever, HybridRetriever (dense + BM25)
 */
export interface Retriever {
  /**
   * Retrieve the top-k most semantically similar chunks for a given query embedding.
   * @param queryEmbedding - The embedded query vector
   * @param options - topK count and optional minimum score filter
   * @returns Result<RetrievedChunk[]> — ranked by the producer's score, descending
   */
  retrieve(
    queryEmbedding: number[],
    options?: Partial<RetrievalOptions>
  ): Promise<Result<RetrievedChunk[]>>;
}

// =============================================================
// Stage 4: Reranker
// Responsibility: Select the scoring/order policy before LLM context
// =============================================================

/**
 * PATTERN: Strategy — Reranker interface.
 * Implementations: RetrievalOrderReranker (preserves retrieval order and scores),
 * HeuristicReranker (optional position prior for compatible cosine-score callers).
 *
 * A model-based second pass can be introduced behind this interface. The current
 * default only preserves retrieval order; it does not run a semantic reranking model.
 */
export interface Reranker {
  /**
   * Apply the chosen ranking policy, which may preserve retrieval order and scores.
   * @param query - The original query text
   * @param chunks - Chunks from the retrieval stage
   * @returns Result<RetrievedChunk[]> — context candidates under the chosen policy
   */
  rerank(
    query: string,
    chunks: RetrievedChunk[]
  ): Promise<Result<RetrievedChunk[]>>;
}

// =============================================================
// Stage 5: Generator
// Responsibility: Build the prompt context and stream LLM response
// =============================================================

export interface GeneratorOptions {
  /** Maximum tokens for the LLM response */
  maxTokens?: number;
  temperature?: number;
  model?: string;
  /**
   * Prior conversation turns to inject before the current user message.
   * Enables multi-turn chat — each element maps directly to a Groq chat message.
   *
   * [INTERVIEW ANCHOR] Passing history as structured messages (not a concatenated string)
   * preserves turn-taking signals the model was trained to recognize. The context
   * window fills from the most recent turns first if history is long.
   */
  history?: import('@nimbus/config').ConversationMessage[];
}

// =============================================================
// HyDE options
// =============================================================

/**
 * Options for Hypothetical Document Embedding retrieval.
 *
 * [INTERVIEW ANCHOR] HyDE (Gao et al. 2022) shifts the query vector from
 * "question space" into "answer space" by embedding an LLM-generated
 * hypothetical answer instead of the raw query string.
 */
export interface HyDEQueryOptions {
  /**
   * When true, query embedding is replaced with the embedding of a
   * LLM-generated hypothetical answer (HyDE mode).
   * Default: false
   */
  useHyde?: boolean;
  /** Number of hypothetical documents to average (default 1). More = higher recall, more latency. */
  hydeNumHypotheses?: number;
}

/**
 * PATTERN: Strategy — Generator interface.
 * Implementations: GroqGenerator, AnthropicGenerator
 */
export interface Generator {
  /**
   * Stream an LLM response given a query and retrieved context chunks.
   * @param query - The original user query
   * @param context - Reranked chunks to inject as context
   * @param options - LLM generation parameters
   * @returns Result<ReadableStream> — SSE-compatible stream for Next.js Route Handlers
   */
  generate(
    query: string,
    context: RetrievedChunk[],
    options?: GeneratorOptions
  ): Promise<Result<ReadableStream>>;
}
