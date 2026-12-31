/**
 * @module types
 * @description Shared type contracts for the entire Nimbus monorepo.
 * All cross-package types are defined here and imported from @nimbus/config.
 * Never duplicate these definitions in other packages.
 */

// =============================================================
// PATTERN: Result Monad — explicit error handling without throw
// [INTERVIEW ANCHOR] This is the same concept as Rust's Result<T, E> type.
// It forces callers to handle both success and failure branches.
// =============================================================

/** Standardized error shape used across the entire system */
export interface AppError {
  /** Machine-readable error code for programmatic handling */
  code: string;
  /** Human-readable message for logs and debug output */
  message: string;
  /** Original error, if wrapping a thrown exception */
  cause?: unknown;
}

/**
 * Result<T, E> — the core error monad.
 * Every I/O-touching function returns this instead of throwing.
 *
 * @example
 * async function fetchDoc(id: string): Promise<Result<Document>> {
 *   const row = await db.query(...);
 *   if (!row) return { ok: false, error: { code: 'NOT_FOUND', message: `Doc ${id} not found` } };
 *   return { ok: true, value: row };
 * }
 */
export type Result<T, E extends AppError = AppError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

// =============================================================
// Domain types — Document and Chunk are the two core entities
// in the RAG pipeline. Everything else references these.
// =============================================================

/** Represents a user-uploaded source document before processing */
export interface Document {
  id: string;
  /** Original filename — e.g., "q4-report.pdf" */
  filename: string;
  /** MIME type — used to route to the correct FileParser */
  mimeType: string;
  /** ISO 8601 timestamp */
  createdAt: string;
  /** Processing status through the ingestion pipeline */
  status: 'pending' | 'processing' | 'indexed' | 'failed';
}

/**
 * A chunk is a sub-document segment after the Chunker stage.
 * Each chunk gets independently embedded and stored in pgvector.
 */
export interface Chunk {
  id: string;
  /** FK reference back to the parent Document */
  documentId: string;
  /** The actual text content that will be embedded */
  content: string;
  /**
   * Position index within the parent document.
   * Used for reconstructing context windows around retrieved chunks.
   */
  chunkIndex: number;
  /**
   * The embedding vector — stored in pgvector as vector(1536).
   * Undefined until the Embedder stage completes.
   * [INTERVIEW ANCHOR] This is an L2-normalized float array used for cosine similarity search.
   */
  embedding?: number[];
  /**
   * FK to a parent chunk with a larger context window (SEL-144 Parent-Child Retrieval).
   * Set only on child chunks produced by ParentChildChunker.
   * When present, the pipeline replaces this chunk with its parent before LLM generation.
   */
  parentChunkId?: string | null;
}

/** Query from the user, enriched after the QueryEmbedder stage */
export interface Query {
  text: string;
  /** Populated after embedding — same dimension as Chunk.embedding */
  embedding?: number[];
}

/** A chunk returned from retrieval, with a producer-specific ranking score. */
export interface RetrievedChunk extends Chunk {
  /**
   * Higher ranks first within the producing retrieval/scoring strategy.
   * HybridRetriever supplies raw RRF (a relative rank signal); PgVectorRetriever
   * supplies cosine similarity. Neither is a calibrated relevance probability.
   * Consumers must not assume these scales are interchangeable.
   */
  score: number;
}

// =============================================================
// Citation types — Day 10 (SEL-138): Source Citations
// Surfaces which documents contributed to each answer.
// =============================================================

/**
 * One cited source — attached to an assistant response to show provenance.
 * The pipeline appends these as a terminal SSE event after [DONE].
 *
 * [INTERVIEW ANCHOR] Citations close the explainability gap in RAG.
 * Users can verify answers against source documents, and the UI can
 * link directly to the originating file.
 */
export interface CitationSource {
  documentId: string;
  /** Human-readable filename (e.g., "q4-report.pdf") */
  filename: string;
  /** 0-based chunk position within the document — used for deep-link rendering */
  chunkIndex: number;
  /** Context chunk's ranking score, not a calibrated relevance probability. */
  score: number;
}

// =============================================================
// Conversation types — Day 11 (SEL-139): Conversation History
// Enables multi-turn chat by persisting prior turns in the DB.
// =============================================================

/**
 * A single message in a conversation history.
 * The role mirrors the Groq/OpenAI chat message format so history can be
 * passed directly to the LLM messages array without transformation.
 *
 * [INTERVIEW ANCHOR] Passing history as a messages array (not a concatenated string)
 * lets the model maintain proper turn-taking structure. Concatenation loses the
 * user/assistant boundary signals that the model was trained to recognize.
 */
export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Version 1 SSE payloads. Each data field is one JSON object. */
export type StreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'citations'; sources: CitationSource[] }
  | { type: 'done' }
  | { type: 'error'; code: string; message: string };
export function encodeStreamEvent(event: StreamEvent): Uint8Array {
  return new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n');
}
