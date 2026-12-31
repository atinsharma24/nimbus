/**
 * @module reranker
 * @description Retrieval-order preservation and optional cosine-position reranking.
 *
 * Both implementations use the Reranker strategy interface. The default preserves
 * the retriever's ranking signal; the optional heuristic applies a position prior
 * only when its caller deliberately supplies compatible cosine scores.
 * A future model-based reranker would need its own quality and latency evaluation.
 */

import { LATENCY_BUDGET } from '@nimbus/config';
import type { Result, RetrievedChunk } from '@nimbus/config';
import type { Reranker } from './interfaces';

// Scoring weights — must sum to 1.0
const SIMILARITY_WEIGHT = 0.7;
const POSITION_WEIGHT = 0.3;

/**
 * Preserve the retriever's order and exact scores without imposing another scale.
 * HybridRetriever's raw RRF score is a relative rank signal, not cosine similarity
 * or a relevance probability. This stage adds no semantic reranking or position prior.
 */
export class RetrievalOrderReranker implements Reranker {
  async rerank(
    _query: string,
    chunks: RetrievedChunk[],
  ): Promise<Result<RetrievedChunk[]>> {
    return { ok: true, value: [...chunks] };
  }
}

/**
 * Optional experiment for callers explicitly supplying compatible cosine scores.
 * Its position prior is not compatible with raw RRF scores; no score-kind inference
 * or normalization is performed here.
 */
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
