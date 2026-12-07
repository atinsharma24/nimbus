/**
 * @module retriever
 * @description PgVectorRetriever — finds semantically similar chunks using pgvector ANN search.
 *
 * PATTERN: Strategy — implements the Retriever interface. A HybridRetriever
 * (dense + BM25 keyword) would be a drop-in upgrade with no changes to pipeline.ts.
 *
 * [INTERVIEW ANCHOR] HNSW (Hierarchical Navigable Small World) is a graph-based
 * approximate nearest-neighbor algorithm. It builds a multi-layer graph where each
 * layer is a progressively sparser approximation of the data distribution. Search
 * starts at the top (coarsest) layer and greedily descends, narrowing candidates.
 * Result: O(log n) average lookup — same asymptotic complexity as a balanced BST,
 * but in high-dimensional vector space. IVFFlat is an alternative but requires a
 * training pass over existing data, making it unsuitable for a dynamic document store.
 *
 * [HEXAGONAL ARCHITECTURE] Zero Drizzle/SQL imports here — all DB access goes
 * through @nimbus/db. This makes the retriever unit-testable without a real database.
 */

import { findSimilarChunks } from '@nimbus/db';
import { DEFAULT_TOP_K, LATENCY_BUDGET } from '@nimbus/config';
import type { Result, RetrievedChunk } from '@nimbus/config';
import type { Retriever, RetrievalOptions } from './interfaces';

export class PgVectorRetriever implements Retriever {
  /**
   * Retrieve the top-K most semantically similar chunks for a query embedding.
   *
   * Calls findSimilarChunks from the repository — which issues the pgvector
   * cosine distance query via the <=> operator on the HNSW index.
   *
   * @param queryEmbedding - L2-normalised float vector (same dim as stored embeddings)
   * @param options - topK count and optional minimum score filter
   * @returns Result<RetrievedChunk[]> — ranked by similarity score, descending
   */
  async retrieve(
    queryEmbedding: number[],
    options?: Partial<RetrievalOptions>,
  ): Promise<Result<RetrievedChunk[]>> {
    const topK = options?.topK ?? DEFAULT_TOP_K;
    const minScore = options?.minScore;

    // Budget: 20ms. Consistently over budget → check HNSW index exists, tune ef_search.
    if (process.env['NODE_ENV'] === 'development') console.time('[retriever] pgvector ANN');
    const start = Date.now();

    try {
      const dbResult = await findSimilarChunks(queryEmbedding, topK, minScore, options?.collectionId);

      if (!dbResult.ok) return dbResult;

      const elapsedMs = Date.now() - start;
      if (elapsedMs > LATENCY_BUDGET.VECTOR_SEARCH) {
        console.warn(`[retriever] ⚠️ ANN search took ${elapsedMs}ms — budget is ${LATENCY_BUDGET.VECTOR_SEARCH}ms`);
      }

      // Map ChunkRow+score → RetrievedChunk (same shape, just asserting the interface)
      const retrieved: RetrievedChunk[] = dbResult.value.map((row) => ({
        id: row.id,
        documentId: row.documentId,
        content: row.content,
        chunkIndex: row.chunkIndex,
        embedding: row.embedding ?? undefined,
        // Must be preserved: queryPipeline's parent-child expansion keys off this field.
        parentChunkId: row.parentChunkId ?? null,
        score: row.score,
      }));

      // Sort descending by score (pgvector returns ASC by distance = ASC by score too,
      // but being explicit here makes the contract clear to readers)
      retrieved.sort((a, b) => b.score - a.score);

      return { ok: true, value: retrieved };
    } catch (cause) {
      return { ok: false, error: { code: 'RETRIEVER_ERROR', message: 'PgVectorRetriever.retrieve failed', cause } };
    } finally {
      if (process.env['NODE_ENV'] === 'development') console.timeEnd('[retriever] pgvector ANN');
    }
  }
}
