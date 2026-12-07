/**
 * @module generator
 * @description GroqGenerator — streams LLM responses via Groq's chat completion API.
 *
 * PATTERN: Strategy — implements the Generator interface. An AnthropicGenerator
 * or OpenAIGenerator would be drop-in swaps with identical signatures.
 *
 * [INTERVIEW ANCHOR] SSE (Server-Sent Events) format: `data: <text>\n\n`.
 * Each event is one chunk of streamed LLM output. The client reads it with
 * `response.body.getReader()` (Web Streams API). Unlike WebSockets, SSE is:
 *   - Unidirectional (server → client only)
 *   - HTTP/1.1 compatible (no upgrade required)
 *   - Automatically reconnecting (the browser EventSource API handles reconnects)
 * This makes it the correct choice for LLM chat streaming.
 *
 * [INTERVIEW ANCHOR] `Cache-Control: no-cache` is critical on SSE responses.
 * Without it, intermediary proxies may buffer the full response before forwarding
 * to the client — the most common production SSE bug.
 *
 * [INTERVIEW ANCHOR] Multi-turn conversation history is injected as a Groq messages
 * array (not a concatenated string). This preserves turn-taking boundary signals that
 * the model was trained to recognize. The RAG context lives in a system message so it
 * is always present regardless of how many history turns are included.
 */

import Groq from 'groq-sdk';
import Anthropic from '@anthropic-ai/sdk';
import { GROQ_CHAT_MODEL, ANTHROPIC_CHAT_MODEL, LATENCY_BUDGET } from '@nimbus/config';
import type { Result, RetrievedChunk, ConversationMessage } from '@nimbus/config';
import type { Generator, GeneratorOptions } from './interfaces';

type GroqMessage = { role: 'system' | 'user' | 'assistant'; content: string };

/**
 * Build the Groq chat messages array.
 *
 * Structure:
 *   [system: RAG instructions + context]
 *   [...history: prior user/assistant turns]
 *   [user: current query]
 *
 * Separating context into a system message ensures it is always visible to the
 * model regardless of how many history turns fill the context window.
 *
 * [INTERVIEW ANCHOR] Constraining to "ONLY the context provided" reduces hallucination.
 * The model cannot fill gaps with parametric knowledge — it must say
 * "I don't have enough information" when context is absent. This is the core
 * value proposition of RAG over vanilla LLM chat.
 */
function buildMessages(
  query: string,
  chunks: RetrievedChunk[],
  history: ConversationMessage[],
): GroqMessage[] {
  const context = chunks
    .map((c, i) => `[Context ${i + 1}]\n${c.content}`)
    .join('\n\n---\n\n');

  const systemContent = `You are a helpful assistant. Answer questions using ONLY the context provided below. If the answer is not in the context, say "I don't have enough information to answer that."

CONTEXT:
${context}`;

  return [
    { role: 'system', content: systemContent },
    ...history.map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: query },
  ];
}

export class GroqGenerator implements Generator {
  private readonly client: Groq;

  constructor() {
    // API key is read from process.env.GROQ_API_KEY automatically by the SDK
    this.client = new Groq({ timeout: 20000, maxRetries: 0 });
  }

  /**
   * Stream an LLM response given a query, reranked context chunks, and optional history.
   *
   * Converts Groq's async iterable response into a Web Streams API ReadableStream
   * using SSE format. The stream is piped directly to a Next.js Route Handler
   * Response — no intermediate buffering.
   *
   * @param query - Original user query
   * @param context - Reranked chunks to inject as LLM context
   * @param options - Model, temperature, max_tokens, history overrides
   * @returns Result<ReadableStream> — SSE-encoded stream; ok: false on API error
   */
  async generate(
    query: string,
    context: RetrievedChunk[],
    options?: GeneratorOptions,
  ): Promise<Result<ReadableStream>> {
    if (process.env['NODE_ENV'] === 'development') console.time('[generator] groq stream first-token');
    const start = Date.now();

    try {
      const history: ConversationMessage[] = options?.history ?? [];
      const msgs = buildMessages(query, context, history);

      const stream = await this.client.chat.completions.create({
        model: options?.model ?? GROQ_CHAT_MODEL,
        messages: msgs,
        stream: true,
        max_tokens: options?.maxTokens ?? 1024,
        temperature: options?.temperature ?? 0.1,
      });

      const encoder = new TextEncoder();
      let firstTokenLogged = false;

      const readableStream = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of stream) {
              const text = chunk.choices[0]?.delta?.content ?? '';
              if (text) {
                if (!firstTokenLogged && process.env['NODE_ENV'] === 'development') {
                  const ttft = Date.now() - start;
                  console.timeEnd('[generator] groq stream first-token');
                  if (ttft > LATENCY_BUDGET.LLM_FIRST_TOKEN) {
                    console.warn(`[generator] ⚠️ First token in ${ttft}ms — budget is ${LATENCY_BUDGET.LLM_FIRST_TOKEN}ms`);
                  }
                  firstTokenLogged = true;
                }
                controller.enqueue(encoder.encode(`data: ${text}\n\n`));
              }
            }
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
      });

      return { ok: true, value: readableStream };
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'GENERATOR_API_ERROR', message: 'Groq chat completion failed', cause },
      };
    }
  }
}

// =============================================================
// AnthropicGenerator
// =============================================================

type AnthropicMessage = { role: 'user' | 'assistant'; content: string };

/**
 * Build the Anthropic messages array + system prompt.
 *
 * Key difference from Groq/OpenAI: the `system` field is a top-level parameter
 * on messages.create(), NOT embedded as a {role:'system'} message in the array.
 * Mixing system role into the messages array causes a 400 error from the API.
 *
 * [INTERVIEW ANCHOR] This is the most common provider-portability gotcha when
 * moving from OpenAI to Anthropic — the system prompt lives outside the messages
 * array in Anthropic's API, preserving clean user/assistant alternation.
 */
function buildAnthropicMessages(
  query: string,
  chunks: RetrievedChunk[],
  history: ConversationMessage[],
): { system: string; messages: AnthropicMessage[] } {
  const context = chunks
    .map((c, i) => `[Context ${i + 1}]\n${c.content}`)
    .join('\n\n---\n\n');

  const system = `You are a helpful assistant. Answer questions using ONLY the context provided below. If the answer is not in the context, say "I don't have enough information to answer that."

CONTEXT:
${context}`;

  const messages: AnthropicMessage[] = [
    ...history.map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: query },
  ];

  return { system, messages };
}

/**
 * AnthropicGenerator — streams LLM responses via Anthropic's messages API.
 *
 * PATTERN: Strategy — drop-in swap for GroqGenerator. The calling code in
 * pipeline.ts never knows which provider is active — it just calls generate().
 *
 * [INTERVIEW ANCHOR] Provider capability declaration: Anthropic has no embedding
 * API, so AnthropicGenerator handles ONLY generation. Embeddings always route
 * through OpenAIEmbedder regardless of AI_PROVIDER setting.
 *
 * [INTERVIEW ANCHOR] Anthropic's streaming events are `content_block_delta`
 * events with `delta.type === 'text_delta'`. This differs from OpenAI/Groq which
 * use `choices[0].delta.content`. The SSE output format to the client is identical
 * — the adapter pattern abstracts this difference completely.
 */
export class AnthropicGenerator implements Generator {
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(model?: string) {
    this.client = new Anthropic({ timeout: 20000, maxRetries: 0 });
    this.model = model ?? process.env['ANTHROPIC_MODEL'] ?? ANTHROPIC_CHAT_MODEL;
    console.info(`[AnthropicGenerator] Active model: ${this.model}`);
  }

  async generate(
    query: string,
    context: RetrievedChunk[],
    options?: GeneratorOptions,
  ): Promise<Result<ReadableStream>> {
    if (process.env['NODE_ENV'] === 'development') console.time('[generator] anthropic stream first-token');
    const start = Date.now();

    // Validate API key eagerly — prevents cryptic SDK errors downstream
    if (!process.env['ANTHROPIC_API_KEY']) {
      return {
        ok: false,
        error: {
          code: 'GENERATOR_MISSING_KEY',
          message: 'ANTHROPIC_API_KEY is not set. Set AI_PROVIDER=groq or add ANTHROPIC_API_KEY to your environment.',
        },
      };
    }

    try {
      const history: ConversationMessage[] = options?.history ?? [];
      const { system, messages } = buildAnthropicMessages(query, context, history);

      const stream = await this.client.messages.create({
        model: options?.model ?? this.model,
        system,
        messages,
        max_tokens: options?.maxTokens ?? 1024,
        temperature: options?.temperature ?? 0.1,
        stream: true,
      });

      const encoder = new TextEncoder();
      let firstTokenLogged = false;

      const readableStream = new ReadableStream({
        async start(controller) {
          try {
            for await (const event of stream) {
              if (
                event.type === 'content_block_delta' &&
                event.delta.type === 'text_delta'
              ) {
                const text = event.delta.text;
                if (text) {
                  if (!firstTokenLogged && process.env['NODE_ENV'] === 'development') {
                    const ttft = Date.now() - start;
                    console.timeEnd('[generator] anthropic stream first-token');
                    if (ttft > LATENCY_BUDGET.LLM_FIRST_TOKEN) {
                      console.warn(`[generator] ⚠️ First token in ${ttft}ms — budget is ${LATENCY_BUDGET.LLM_FIRST_TOKEN}ms`);
                    }
                    firstTokenLogged = true;
                  }
                  controller.enqueue(encoder.encode(`data: ${text}\n\n`));
                }
              }
            }
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          } catch (err) {
            controller.error(err);
          }
        },
      });

      return { ok: true, value: readableStream };
    } catch (cause) {
      return {
        ok: false,
        error: { code: 'GENERATOR_API_ERROR', message: 'Anthropic messages API call failed', cause },
      };
    }
  }
}
