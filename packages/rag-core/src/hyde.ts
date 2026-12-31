/**
 * @module hyde
 * @description HyDE — Hypothetical Document Embeddings.
 *
 * CONCEPT: Standard RAG embeds the raw user query and searches for similar chunks.
 * This works poorly for abstract questions ("What are the acquisition risks?") because:
 *   - The query vector lives in "question space"
 *   - Document chunks live in "answer space"
 *   - These regions of embedding space can be far apart even for relevant content
 *
 * HyDE fixes this by asking an LLM to write a short *hypothetical answer* to the
 * query, then embedding THAT instead of the raw query. Since the hypothetical answer
 * uses the same vocabulary and phrasing as real document chunks, it lands in
 * answer space — much closer to relevant content.
 *
 * [INTERVIEW ANCHOR] Introduced by Gao et al. (2022) "Precise Zero-Shot Dense
 * Retrieval without Relevance Labels". The key insight: "generate then retrieve"
 * outperforms "retrieve then generate" in zero-shot settings because the LLM's
 * prior knowledge fills in the vocabulary gap between question and answer.
 *
 * PATTERN: Decorator over the standard embed-then-retrieve flow.
 *   Normal:  query → embed(query) → retrieve
 *   HyDE:    query → LLM(query) → hypothetical answer → embed(answer) → retrieve
 *
 * The class produces an embedding; the retriever API is unchanged.
 *
 * TRADEOFFS:
 *   PRO: Better recall for abstract/indirect queries
 *   CON: Adds one LLM call before retrieval (~200–400ms extra)
 *   CON: If the LLM halluccinates wrong domain terms, precision may drop
 *   MITIGATION: Temperature=0 for deterministic output; short answer (3 sentences)
 *               reduces risk of hallucinated vocabulary
 */

import Groq from 'groq-sdk';
import { GROQ_CHAT_MODEL } from '@nimbus/config';
import type { Result } from '@nimbus/config';
import type { Embedder } from './interfaces';
import { OpenAIEmbedder } from './embedder';

export interface HyDEOptions {
  /** LLM model to use for hypothesis generation (default: GROQ_CHAT_MODEL) */
  model?: string;
  /**
   * Number of hypothetical documents to generate.
   * Averaging their embeddings can improve recall further (Gao et al. Section 4.2).
   * Default: 1 (single hypothesis, fastest)
   */
  numHypotheses?: number;
}

export class HyDEExpander {
  private readonly client: Groq;
  private readonly embedder: Embedder;
  private readonly model: string;
  private readonly numHypotheses: number;

  constructor(options?: HyDEOptions, embedder?: Embedder) {
    this.client = new Groq({ timeout: 20000, maxRetries: 0 });
    this.embedder = embedder ?? new OpenAIEmbedder();
    this.model = options?.model ?? GROQ_CHAT_MODEL;
    this.numHypotheses = options?.numHypotheses ?? 1;
  }

  /**
   * Generate a hypothetical answer to the query and return its embedding.
   *
   * When numHypotheses > 1, embeddings are averaged — the centroid of multiple
   * hypothetical answers is a more stable point in embedding space.
   *
   * @param query - The original user query
   * @returns Result<number[]> — embedding of the hypothetical answer(s)
   */
  async expand(query: string): Promise<Result<number[]>> {
    try {
      const hypotheses = await this.generateHypotheses(query, this.numHypotheses);

      if (this.numHypotheses === 1) {
        return this.embedder.embed(hypotheses[0]!);
      }

      // Embed all hypotheses in a single batch call
      const batchResult = await this.embedder.embedBatch(hypotheses);
      if (!batchResult.ok) return batchResult;

      // Average the embeddings: centroid of n hypotheses
      const dim = batchResult.value[0]!.length;
      const centroid = new Array<number>(dim).fill(0);
      for (const vec of batchResult.value) {
        for (let i = 0; i < dim; i++) centroid[i]! += vec[i]!;
      }
      const n = batchResult.value.length;
      return { ok: true, value: centroid.map((v) => v / n) };
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'HYDE_GENERATION_ERROR', message: 'Failed to generate hypothetical document', cause },
      };
    }
  }

  private async generateHypotheses(query: string, count: number): Promise<string[]> {
    const prompt = count === 1
      ? `Write a concise 2-3 sentence passage that directly answers this question. Write only the passage, no preamble:\n\n${query}`
      : `Write ${count} different concise 2-3 sentence passages that each directly answer this question from different angles. Separate each passage with "---":\n\n${query}`;

    const response = await this.client.chat.completions.create({
      model: this.model,
      messages: [{ role: 'user', content: prompt }],
      temperature: 0,
      max_tokens: 256 * count,
      stream: false,
    });

    const text = response.choices[0]?.message?.content ?? '';

    if (count === 1) return [text.trim()];

    const parts = text.split('---').map((s) => s.trim()).filter(Boolean);
    return parts.length >= count ? parts.slice(0, count) : [text.trim()];
  }
}
