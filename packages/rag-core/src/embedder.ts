/**
 * @module embedder
 * @description OpenAIEmbedder — converts text into L2-normalised float vectors.
 *
 * PATTERN: Strategy — implements the Embedder interface. An OllamaEmbedder
 * or CohereEmbedder would be drop-in replacements with identical signatures.
 *
 * [INTERVIEW ANCHOR] Embedding is a learned mapping from text → a dense float vector.
 * Semantically similar texts land near each other in vector space (low cosine distance).
 * That's what makes "What is the capital of France?" and "Tell me about Paris" retrieve
 * the same chunks — they map to geometrically close points even though they share no words.
 *
 * Model: text-embedding-3-small (1536-dim). Cost: ~$0.02 / 1M tokens.
 */

import OpenAI from 'openai';
import { OPENAI_EMBEDDING_MODEL, EMBEDDING_DIM } from '@nimbus/config';
import type { Result } from '@nimbus/config';
import type { Embedder } from './interfaces';

/**
 * L2-normalise a vector so it lies on the unit hypersphere.
 *
 * [INTERVIEW ANCHOR] After normalisation, cosine similarity = dot product (no division needed).
 * pgvector computes cosine distance as 1 − dot(a, b) for unit vectors, which is a single
 * BLAS operation — much faster than the full cosine formula on unnormalised vectors.
 */
function l2Normalize(vec: number[]): number[] {
  const magnitude = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0));
  return magnitude === 0 ? vec : vec.map((v) => v / magnitude);
}

export class OpenAIEmbedder implements Embedder {
  private readonly client: OpenAI;

  constructor(private readonly model: string = OPENAI_EMBEDDING_MODEL) {
    // API key is read from process.env.OPENAI_API_KEY automatically by the SDK
    this.client = new OpenAI({ timeout: 20000, maxRetries: 0 });
  }

  /**
   * Embed a single text string into an L2-normalised float vector.
   *
   * @param text - The text to embed (a chunk or a user query)
   * @returns Result<number[]> — vector of length EMBEDDING_DIM (1536)
   */
  async embed(text: string): Promise<Result<number[]>> {
    if (process.env['NODE_ENV'] === 'development') console.time('[embedder] OpenAIEmbedder.embed');
    try {
      if (!text || text.trim().length === 0) {
        return { ok: false, error: { code: 'EMBEDDER_EMPTY_INPUT', message: 'Cannot embed empty text' } };
      }

      const response = await this.client.embeddings.create({
        model: this.model,
        input: text,
      });

      const raw = response.data[0]?.embedding;
      if (!raw) {
        return { ok: false, error: { code: 'EMBEDDER_NO_DATA', message: 'OpenAI returned no embedding data' } };
      }

      if (raw.length !== EMBEDDING_DIM) {
        return {
          ok: false,
          error: {
            code: 'EMBEDDER_DIM_MISMATCH',
            message: `Expected ${EMBEDDING_DIM}-dim vector, got ${raw.length}`,
          },
        };
      }

      return { ok: true, value: l2Normalize(raw) };
    } catch (cause) {
      return { ok: false, error: { code: 'EMBEDDER_API_ERROR', message: 'OpenAI embeddings API call failed', cause } };
    } finally {
      if (process.env['NODE_ENV'] === 'development') console.timeEnd('[embedder] OpenAIEmbedder.embed');
    }
  }

  /**
   * Batch-embed multiple texts in a single API call.
   * More efficient than calling embed() in a loop — OpenAI processes the batch server-side.
   *
   * [INTERVIEW ANCHOR] Batching is critical at indexing time: a 100-page PDF produces
   * ~200 chunks. One batch call vs. 200 serial calls = ~10× lower latency + lower cost.
   *
   * @param texts - Strings to embed
   * @returns Result<number[][]> — one L2-normalised vector per input text, in order
   */
  async embedBatch(texts: string[]): Promise<Result<number[][]>> {
    if (process.env['NODE_ENV'] === 'development') console.time('[embedder] OpenAIEmbedder.embedBatch');
    try {
      if (texts.length === 0) return { ok: true, value: [] };

      const response = await this.client.embeddings.create({
        model: this.model,
        input: texts,
      });

      // Response data is ordered by index field, not necessarily insertion order
      const sorted = response.data.sort((a, b) => a.index - b.index);
      const vectors = sorted.map((item) => l2Normalize(item.embedding));

      return { ok: true, value: vectors };
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'EMBEDDER_API_ERROR', message: 'OpenAI embedBatch API call failed', cause },
      };
    } finally {
      if (process.env['NODE_ENV'] === 'development') console.timeEnd('[embedder] OpenAIEmbedder.embedBatch');
    }
  }
}
