/**
 * @module hybrid-retriever
 * @description HybridRetriever — combines dense (pgvector) + sparse (BM25) search
 * using Reciprocal Rank Fusion (RRF).
 *
 * PATTERN: Strategy — drop-in replacement for PgVectorRetriever. No changes
 * needed in pipeline.ts beyond swapping the retriever instance.
 *
 * [INTERVIEW ANCHOR] Why hybrid search?
 * Dense retrieval excels at semantic similarity ("tell me about quarterly performance")
 * but misses exact keyword matches ("EBITDA", "RFC-1918", a person's name).
 * Sparse retrieval catches exact matches but fails on paraphrase/synonym queries.
 * Combining both via Reciprocal Rank Fusion (RRF) gets the best of both worlds.
 *
 * [INTERVIEW ANCHOR] Reciprocal Rank Fusion formula:
 *   RRF_score(doc) = Σ 1 / (k + rank_i)   over all retrieval lists i
 * where k=60 is a smoothing constant that prevents the #1 result from dominating.
 * RRF was introduced by Cormack et al. (2009) and is now the standard fusion method
 * in production IR systems (Elasticsearch's hybrid search uses it, as does Cohere Rerank).
 *
 * [INTERVIEW ANCHOR] This runs TWO DB queries in parallel (dense + sparse), then
 * fuses in memory. Total overhead is ~max(dense_ms, sparse_ms) + negligible JS.
 * The alternative — a single SQL CTE — couples the fusion logic to the DB and
 * makes testing harder. In-memory fusion preserves the hexagonal boundary.
 *
 * [HEXAGONAL ARCHITECTURE] Only @nimbus/db imports here; no direct Drizzle/SQL.
 */

import { findSimilarChunks, findChunksByFullText } from '@nimbus/db';
import { DEFAULT_TOP_K, LATENCY_BUDGET } from '@nimbus/config';
import type { Result, RetrievedChunk } from '@nimbus/config';
import type { Retriever, RetrievalOptions } from './interfaces';

/**
 * RRF smoothing constant. k=60 is the empirically validated default from the
 * original RRF paper. Higher k → smaller bonus for top-ranked results.
 */
const RRF_K = 60;

export class HybridRetriever implements Retriever {
  /**
   * Retrieve chunks using hybrid dense+sparse search with RRF fusion.
   *
   * Fetches 3× topK candidates from each source to give RRF enough signal
   * to promote results that appear in both lists.
   *
   * @param queryEmbedding - L2-normalised float vector for the dense leg
   * @param options - topK, optional queryText (sparse leg), optional collectionId
   * @returns Result<RetrievedChunk[]> — fused and ranked, length = topK
   */
  async retrieve(
    queryEmbedding: number[],
    options?: Partial<RetrievalOptions>,
  ): Promise<Result<RetrievedChunk[]>> {
    const topK = options?.topK ?? DEFAULT_TOP_K;
    const candidateK = topK * 3; // fetch more candidates to give RRF room to fuse
    const collectionId = options?.collectionId;
    const queryText = options?.queryText;

    const start = Date.now();
    if (process.env['NODE_ENV'] === 'development') console.time('[hybrid-retriever] dense+sparse');

    // Run both legs in parallel to minimise wall-clock latency
    const [denseResult, sparseResult] = await Promise.all([
      findSimilarChunks(queryEmbedding, candidateK, options?.minScore, collectionId),
      queryText
        ? findChunksByFullText(queryText, candidateK, collectionId)
        : Promise.resolve({ ok: true as const, value: [] }),
    ]);

    if (!denseResult.ok) return denseResult;

    // RRF fusion — scores are accumulated in a Map keyed by chunk id
    const rrfMap = new Map<string, { chunk: typeof denseResult.value[0]; score: number }>();

    // Dense leg — ranked 0..candidateK-1 by cosine similarity (descending)
    denseResult.value.forEach((chunk, rank) => {
      const entry = rrfMap.get(chunk.id) ?? { chunk, score: 0 };
      entry.score += 1 / (RRF_K + rank + 1);
      rrfMap.set(chunk.id, entry);
    });

    // Sparse leg — ranked 0..candidateK-1 by ts_rank (descending)
    // If sparse failed gracefully (stopwords-only query), sparseResult.value = []
    if (sparseResult.ok) {
      sparseResult.value.forEach((chunk, rank) => {
        const existing = rrfMap.get(chunk.id);
        if (existing) {
          // Chunk appeared in both lists — boost its RRF score
          existing.score += 1 / (RRF_K + rank + 1);
        } else {
          rrfMap.set(chunk.id, { chunk, score: 1 / (RRF_K + rank + 1) });
        }
      });
    }

    // Sort by combined RRF score descending, return top K
    const results: RetrievedChunk[] = Array.from(rrfMap.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
      .map(({ chunk, score }) => ({
        id: chunk.id,
        documentId: chunk.documentId,
        content: chunk.content,
        chunkIndex: chunk.chunkIndex,
        embedding: chunk.embedding ?? undefined,
        // Must be preserved: queryPipeline's parent-child expansion keys off this field.
        parentChunkId: chunk.parentChunkId ?? null,
        score,
      }));

    const elapsedMs = Date.now() - start;
    if (process.env['NODE_ENV'] === 'development') {
      console.timeEnd('[hybrid-retriever] dense+sparse');
      if (elapsedMs > LATENCY_BUDGET.VECTOR_SEARCH * 2) {
        // Hybrid is allowed 2× the dense-only budget (two DB roundtrips)
        console.warn(`[hybrid-retriever] ⚠️ ${elapsedMs}ms — budget is ${LATENCY_BUDGET.VECTOR_SEARCH * 2}ms`);
      }
    }

    return { ok: true, value: results };
  }
}
