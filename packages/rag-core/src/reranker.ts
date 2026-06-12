/**
 * @module reranker
 * @description HeuristicReranker — position-aware re-scoring of retrieved chunks.
 *
 * PATTERN: Strategy — implements the Reranker interface. CrossEncoderReranker
 * (neural, via @xenova/transformers) is a drop-in upgrade that would add ~150ms
 * but improve precision — documented as the upgrade path below.
 *
 * [INTERVIEW ANCHOR] Two-stage retrieval (ANN + rerank) is standard in production RAG.
 * Stage 1 (ANN retrieval): Fast but approximate — cosine similarity is a proxy for
 * relevance, not a guarantee. A chunk matching a query keyword might score lower than
 * an off-topic chunk from a popular section of the document.
 * Stage 2 (Reranker): Slower, more precise — applies a second scoring pass to fix
 * the ordering before the top-K chunks are sent to the LLM.
 * This is identical to how web search engines work: BM25 → Learning-to-Rank.
 *
 * Upgrade path to CrossEncoderReranker:
 *   Replace this class with one that calls a cross-encoder model (e.g.
 *   cross-encoder/ms-marco-MiniLM-L-6-v2 via @xenova/transformers). The model
 *   reads query + chunk together, so relevance scoring is bidirectional. Adds
 *   ~150ms latency (over the 30ms budget) — acceptable as an opt-in premium feature.
 */

import { LATENCY_BUDGET } from '@nimbus/config';
import type { Result, RetrievedChunk } from '@nimbus/config';
import type { Reranker } from './interfaces';

// Scoring weights — must sum to 1.0
const SIMILARITY_WEIGHT = 0.7;
const POSITION_WEIGHT = 0.3;

export class HeuristicReranker implements Reranker {
  /**
   * Re-score retrieved chunks using a weighted combination of:
   *   - Semantic similarity (from pgvector cosine distance, weight 0.7)
   *   - Inverse chunk position (earlier chunks score higher, weight 0.3)
   *
   * Formula: finalScore = (0.7 × similarityScore) + (0.3 × 1/(chunkIndex + 1))
   *
   * Rationale: The start of a document typically contains the abstract, executive
   * summary, or introduction — the highest-density information regions. Boosting
   * early chunks corrects for cases where a highly-similar but mid-document chunk
   * is less useful than a slightly-less-similar but introductory chunk.
   *
   * [INTERVIEW ANCHOR] The `query` parameter is accepted for interface compliance
   * but unused here — a CrossEncoderReranker would pass both query AND chunk text
   * to a bi-encoder model to get a relevance score that's aware of their interaction.
   *
   * @param query - Original query text (unused in heuristic implementation)
   * @param chunks - Chunks from the retrieval stage
   * @returns Result<RetrievedChunk[]> — reordered by finalScore descending
   */
  async rerank(
    _query: string,
    chunks: RetrievedChunk[],
  ): Promise<Result<RetrievedChunk[]>> {
    if (process.env['NODE_ENV'] === 'development') console.time('[reranker] HeuristicReranker.rerank');
    const start = Date.now();

    try {
      if (chunks.length === 0) return { ok: true, value: [] };

      const reranked = chunks
        .map((chunk) => {
          const positionBonus = 1 / (chunk.chunkIndex + 1);
          const finalScore =
            SIMILARITY_WEIGHT * chunk.score + POSITION_WEIGHT * positionBonus;
          return { ...chunk, score: finalScore };
        })
        .sort((a, b) => b.score - a.score);

      const elapsedMs = Date.now() - start;
      if (elapsedMs > LATENCY_BUDGET.RERANKING) {
        console.warn(`[reranker] ⚠️ Reranking took ${elapsedMs}ms — budget is ${LATENCY_BUDGET.RERANKING}ms`);
      }

      return { ok: true, value: reranked };
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'RERANKER_ERROR', message: 'HeuristicReranker.rerank failed', cause },
      };
    } finally {
      if (process.env['NODE_ENV'] === 'development') console.timeEnd('[reranker] HeuristicReranker.rerank');
    }
  }
}
