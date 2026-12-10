/**
 * @module evaluator
 * @description LLMEvaluator — automated RAG quality scoring using LLM-as-judge.
 *
 * Implements two evaluation metrics after each query completes:
 *
 *   faithfulness: are all claims in the answer grounded in the retrieved context?
 *   relevance:    does the answer actually address the question asked?
 *
 * [INTERVIEW ANCHOR] LLM-as-judge is the current industry standard for
 * automated RAG evaluation because:
 *   1. Human annotation is expensive and slow
 *   2. Exact-match metrics (ROUGE, BLEU) miss paraphrase and semantic equivalence
 *   3. A strong LLM judge (same family as the generator) correlates well with
 *      human judgements at 70-90% agreement (Zheng et al., 2023 — MT-Bench)
 *
 * Trade-offs:
 *   - Adds ~300-500ms latency and ~500 tokens per evaluation
 *   - Run fire-and-forget after streaming completes to avoid blocking the user
 *   - Judge and generator use the same model family (potential self-serving bias)
 *     — in production, use a different/stronger model as judge
 *
 * [PATTERN] This runs as a fire-and-forget side effect from the chat route's
 * TransformStream.flush() callback — after the client has received the full
 * answer. Scores are written to query_logs for the analytics dashboard.
 */

import Groq from 'groq-sdk';
import { GROQ_CHAT_MODEL } from '@nimbus/config';
import type { RetrievedChunk } from '@nimbus/config';

export interface EvaluationScores {
  faithfulness: number;
  relevance: number;
}

export class LLMEvaluator {
  private readonly client: Groq;

  constructor() {
    this.client = new Groq({ timeout: 20000, maxRetries: 0 });
  }

  /**
   * Score an answer against the query and retrieved context.
   *
   * Both metrics are scored in a single LLM call to minimise API roundtrips.
   * The prompt asks for JSON output, which is then parsed and validated.
   *
   * @param query - Original user question
   * @param answer - Full assistant response (after streaming completes)
   * @param context - Retrieved chunks that were injected as context
   * @returns EvaluationScores — faithfulness and relevance in [0, 1]
   *          Falls back to { faithfulness: -1, relevance: -1 } on error
   */
  async evaluate(
    query: string,
    answer: string,
    context: RetrievedChunk[],
  ): Promise<EvaluationScores> {
    const contextText = context
      .map((c, i) => `[Context ${i + 1}]\n${c.content}`)
      .join('\n\n---\n\n');

    const prompt = `You are an expert RAG evaluation judge. Score the ANSWER to the QUESTION using the provided CONTEXT.

Return ONLY a JSON object with two fields — no explanation, no markdown:
{"faithfulness": <float 0-1>, "relevance": <float 0-1>}

Scoring rubric:
- faithfulness (0-1): Are ALL claims in the answer directly supported by the context?
  1.0 = every claim is in the context; 0.0 = answer contradicts or ignores context entirely;
  0.5 = partially grounded, some unsupported claims
- relevance (0-1): Does the answer directly address the question?
  1.0 = fully answers what was asked; 0.0 = evasive or off-topic;
  0.5 = partially addresses the question

QUESTION: ${query}

CONTEXT:
${contextText}

ANSWER: ${answer}`;

    try {
      const response = await this.client.chat.completions.create({
        model: GROQ_CHAT_MODEL,
        messages: [{ role: 'user', content: prompt }],
        stream: false,
        max_tokens: 64,
        temperature: 0, // deterministic scoring
      });

      const raw = response.choices[0]?.message?.content ?? '';

      // Strip any markdown code fences the model might add despite instructions
      const json = raw.replace(/```(?:json)?/g, '').trim();
      const parsed = JSON.parse(json) as { faithfulness?: unknown; relevance?: unknown };

      const faithfulness = typeof parsed.faithfulness === 'number'
        ? Math.max(0, Math.min(1, parsed.faithfulness))
        : -1;
      const relevance = typeof parsed.relevance === 'number'
        ? Math.max(0, Math.min(1, parsed.relevance))
        : -1;

      if (process.env['NODE_ENV'] === 'development') {
        console.info(`[evaluator] faithfulness=${faithfulness.toFixed(2)} relevance=${relevance.toFixed(2)}`);
      }

      return { faithfulness, relevance };
    } catch (err) {
      // Evaluation is best-effort — never let it break the main flow
      if (process.env['NODE_ENV'] === 'development') {
        console.warn('[evaluator] evaluation failed (non-fatal):', err);
      }
      return { faithfulness: -1, relevance: -1 };
    }
  }
}
