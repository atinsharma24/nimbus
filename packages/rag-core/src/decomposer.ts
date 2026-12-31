/**
 * @module decomposer
 * @description QueryDecomposer — breaks complex multi-hop questions into atomic sub-queries.
 *
 * MOTIVATION (SEL-145):
 *   A user question like "Compare Q3 and Q4 revenue and explain the drivers" requires
 *   facts from multiple sections of a document corpus. A single retrieval pass returns
 *   the most semantically similar chunk to the whole question — it can only answer ONE
 *   angle well. Three focused retrievals answer three angles correctly.
 *
 * HOW IT WORKS:
 *   1. Send the original query to the LLM with a decomposition prompt
 *   2. The LLM returns a JSON array of 2–4 atomic sub-queries
 *   3. Each sub-query is independently processed by the full queryPipeline
 *   4. Retrieved chunks are merged and deduplicated by chunk ID
 *   5. The LLM synthesizes a final answer using the combined context
 *
 * [INTERVIEW ANCHOR] This is "multi-query retrieval" or "query fan-out", popularised
 * by LangChain's MultiQueryRetriever. The technique is most valuable for:
 *   - Comparative questions ("compare X and Y")
 *   - Multi-part questions ("what is A and how does it affect B?")
 *   - Temporal questions ("how did X change from Q1 to Q3?")
 *
 * When decomposition is unnecessary (simple factoid query), the LLM should return
 * a single-element array — overhead is just one extra LLM call (~200ms).
 *
 * TRADEOFFS:
 *   PRO: Dramatically better on multi-hop reasoning tasks
 *   CON: Adds 1 LLM call + N retrieval round-trips (N = number of sub-queries)
 *   CON: If the LLM decomposes incorrectly, quality drops
 *   MITIGATION: temperature=0, strict JSON schema, fallback to original query on parse error
 */

import Groq from 'groq-sdk';
import { GROQ_CHAT_MODEL } from '@nimbus/config';
import type { Result } from '@nimbus/config';

export interface DecompositionResult {
  /** Original query as provided by the user */
  originalQuery: string;
  /** Atomic sub-queries (1–4). Length 1 means no decomposition needed. */
  subQueries: string[];
}

export class QueryDecomposer {
  private readonly client: Groq;
  private readonly model: string;

  constructor(model?: string) {
    this.client = new Groq({ timeout: 20000, maxRetries: 0 });
    this.model = model ?? GROQ_CHAT_MODEL;
  }

  /**
   * Decompose a complex query into 1–4 atomic sub-queries.
   *
   * Returns the original query as a single-element array on:
   *   - Simple factoid questions (LLM decides no decomposition needed)
   *   - Any parse/API failure (graceful fallback — caller is unaffected)
   *
   * @param query - The original user query
   * @returns Result<DecompositionResult> — always ok:true (falls back on error)
   */
  async decompose(query: string): Promise<Result<DecompositionResult>> {
    try {
      const prompt = `You are a query decomposition assistant. Break the following question into 1–4 atomic sub-questions that together fully answer the original question. If the question is simple and self-contained, return it as a single-element array unchanged.

Return ONLY a JSON array of strings. No explanation, no markdown, just the array.

Question: ${query}`;

      const response = await this.client.chat.completions.create({
        model: this.model,
        messages: [{ role: 'user', content: prompt }],
        temperature: 0,
        max_tokens: 512,
        stream: false,
      });

      const raw = response.choices[0]?.message?.content ?? '';
      const cleaned = raw
        .replace(/```json\s*/g, '')
        .replace(/```\s*/g, '')
        .trim();

      const parsed = JSON.parse(cleaned) as unknown;

      if (
        !Array.isArray(parsed) ||
        parsed.length === 0 ||
        !parsed.every((s): s is string => typeof s === 'string')
      ) {
        return { ok: true, value: { originalQuery: query, subQueries: [query] } };
      }

      const subQueries = parsed.slice(0, 4).filter((s) => s.trim().length > 0);
      return {
        ok: true,
        value: { originalQuery: query, subQueries: subQueries.length > 0 ? subQueries : [query] },
      };
    } catch {
      // Graceful fallback: treat the original query as the only sub-query
      return { ok: true, value: { originalQuery: query, subQueries: [query] } };
    }
  }
}
