import OpenAI from 'openai';
import { EMBEDDING_DIM, encodeStreamEvent } from '@nimbus/config';
import type { Result, RetrievedChunk } from '@nimbus/config';
import type { Embedder, Generator, GeneratorOptions } from './interfaces';

export const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001';
export function normalizeGeminiVector(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== EMBEDDING_DIM || value.some(n => typeof n !== 'number' || !Number.isFinite(n))) throw new Error('Invalid embedding');
  const norm = Math.hypot(...value);
  if (!Number.isFinite(norm) || norm === 0) throw new Error('Invalid embedding norm');
  return value.map(n => n / norm);
}

export class GeminiEmbedder implements Embedder {
  constructor(private readonly deadline = Date.now() + 45000) {}
  private async request(texts: string[], batch: boolean): Promise<number[][]> {
    if (texts.some(t => !t.trim())) throw new Error('Empty embedding input');
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = this.deadline - Date.now();
      if (remaining <= 0) throw new Error('Ingestion deadline exceeded');
      const request = (text: string) => ({ model: 'models/' + GEMINI_EMBEDDING_MODEL, content: { parts: [{ text }] }, taskType: batch ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY', outputDimensionality: EMBEDDING_DIM });
      const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_EMBEDDING_MODEL + (batch ? ':batchEmbedContents' : ':embedContent'), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env['GEMINI_API_KEY'] ?? '' },
        body: JSON.stringify(batch ? { requests: texts.map(request) } : request(texts[0]!)),
        signal: AbortSignal.timeout(Math.min(20000, remaining)),
      });
      if (response.status === 429 && attempt === 0) {
        const delay = Number(response.headers.get('retry-after') ?? '1') * 1000;
        if (!Number.isFinite(delay) || delay < 0 || delay > 2000 || Date.now() + delay >= this.deadline) throw new Error('Embedding quota unavailable');
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }
      if (!response.ok) throw new Error('Embedding service unavailable');
      const data = await response.json() as { embedding?: { values?: unknown }; embeddings?: Array<{ values?: unknown }> };
      const values = batch ? data.embeddings : [data.embedding];
      if (!values || values.length !== texts.length) throw new Error('Embedding count mismatch');
      return values.map(item => normalizeGeminiVector(item?.values));
    }
    throw new Error('Embedding retries exhausted');
  }
  async embed(text: string): Promise<Result<number[]>> {
    try { return { ok: true, value: (await this.request([text], false))[0]! }; }
    catch (cause) { return { ok: false, error: { code: 'EMBEDDER_API_ERROR', message: 'Gemini embedding failed', cause } }; }
  }
  async embedBatch(texts: string[]): Promise<Result<number[][]>> {
    try {
      const vectors: number[][] = [];
      for (let i = 0; i < texts.length; i += 10) vectors.push(...await this.request(texts.slice(i, i + 10), true));
      return { ok: true, value: vectors };
    } catch (cause) { return { ok: false, error: { code: 'EMBEDDER_API_ERROR', message: 'Gemini batch embedding failed', cause } }; }
  }
}

export class GeminiGenerator implements Generator {
  async generate(query: string, chunks: RetrievedChunk[], options?: GeneratorOptions): Promise<Result<ReadableStream>> {
    try {
      const client = new OpenAI({ apiKey: process.env['GEMINI_API_KEY'], baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/', timeout: 20000, maxRetries: 0 });
      const context = chunks.map((c, i) => `[Context ${i + 1}]\n${c.content}`).join('\n\n---\n\n');
      const stream = await client.chat.completions.create({ model: process.env['GEMINI_MODEL'] ?? 'gemini-3.5-flash-lite',
        messages: [{ role: 'system', content: 'Answer using only the provided context. If the answer is absent, say you do not have enough information.\n\nCONTEXT:\n' + context }, ...(options?.history ?? []), { role: 'user', content: query }],
        stream: true, max_tokens: options?.maxTokens ?? 1024, temperature: options?.temperature ?? 0.1 });
      return { ok: true, value: new ReadableStream<Uint8Array>({
        async start(controller) {
          try { for await (const chunk of stream) { const text = chunk.choices[0]?.delta?.content; if (text) controller.enqueue(encodeStreamEvent({ type: 'delta', text })); } controller.close(); }
          catch (error) { controller.error(error); }
        }, cancel() { stream.controller.abort(); },
      }) };
    } catch (cause) { return { ok: false, error: { code: 'GENERATOR_API_ERROR', message: 'Gemini generation failed', cause } }; }
  }
}
