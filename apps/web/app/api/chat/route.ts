/**
 * @module api/chat
 * @description HTTP boundary for the query pipeline — streams LLM responses as SSE.
 *
 * POST /api/chat — validate → load/create conversation → hybrid RAG → SSE stream
 *
 * [INTERVIEW ANCHOR] This route does four things beyond simple request handling:
 *   1. Conversation lifecycle: create or load conversation, save user + assistant turns
 *   2. Pipeline orchestration: calls queryPipeline which now returns { stream, topChunks }
 *   3. Query logging: createQueryLog before streaming, updateQueryLog after flush
 *   4. Evaluation: fire-and-forget LLM-as-judge scoring after stream completes
 *
 * The TransformStream is the central mechanism: it passes all bytes through
 * unchanged to the client while accumulating text for DB persistence in the flush().
 * This means the client sees real-time tokens with zero added latency from DB I/O.
 */

import { NextRequest, NextResponse } from 'next/server';
export const dynamic = 'force-dynamic';

import { z } from 'zod';
import { queryPipeline, decomposedQueryPipeline, LLMEvaluator } from '@nimbus/rag-core';
import { GROQ_CHAT_MODEL } from '@nimbus/config';
import {
  createConversation,
  getConversationById,
  getMessagesByConversationId,
  createMessage,
  updateConversationTimestamp,
  createQueryLog,
  updateQueryLog,
} from '@nimbus/db';
import type { ConversationMessage } from '@nimbus/config';

const chatRequestSchema = z.object({
  query: z.string().min(1).max(2000),
  conversationId: z.string().uuid().optional(),
  collectionId: z.string().uuid().optional(),
  /** Enable HyDE — embed a hypothetical answer instead of the raw query */
  useHyde: z.boolean().optional(),
  /** Enable query decomposition — break complex queries into sub-queries */
  useDecomposition: z.boolean().optional(),
  /** Expand retrieved child chunks to their parent chunks (non-decomposed path only) */
  useParentChild: z.boolean().optional(),
});

export async function POST(request: NextRequest): Promise<Response> {
  // 1. Parse and validate
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const validation = chatRequestSchema.safeParse(body);
  if (!validation.success) {
    return NextResponse.json({ error: validation.error.flatten().fieldErrors }, { status: 400 });
  }

  const { query, conversationId: incomingConvId, collectionId, useHyde, useDecomposition, useParentChild } = validation.data;

  // 2. Load or create conversation + build history
  let conversationId: string;
  let history: ConversationMessage[] = [];

  if (incomingConvId) {
    const convResult = await getConversationById(incomingConvId);
    if (!convResult.ok) return NextResponse.json({ error: 'Failed to load conversation' }, { status: 500 });
    if (!convResult.value) return NextResponse.json({ error: 'Conversation not found' }, { status: 404 });
    conversationId = incomingConvId;
    const msgsResult = await getMessagesByConversationId(conversationId);
    if (msgsResult.ok) history = msgsResult.value.map((m) => ({ role: m.role, content: m.content }));
  } else {
    const title = query.slice(0, 60) + (query.length > 60 ? '…' : '');
    const newConvResult = await createConversation({ title });
    if (!newConvResult.ok) return NextResponse.json({ error: 'Failed to create conversation' }, { status: 500 });
    conversationId = newConvResult.value.id;
  }

  // 3. Persist user message immediately
  await createMessage({ conversationId, role: 'user', content: query });

  // 4. Run the hybrid RAG query pipeline
  const start = Date.now();
  // Note: decomposedQueryPipeline receives queryLogId AFTER we create the log (step 5).
  // For decomposition, we pass queryLogId as undefined here and fire sub-query persistence
  // separately after log creation. This avoids a chicken-and-egg dependency.
  const result = useDecomposition
    ? await decomposedQueryPipeline(query, { history, collectionId, useHyde: useHyde ?? false })
    : await queryPipeline(query, {
        history,
        collectionId,
        useHyde: useHyde ?? false,
        useParentChild: useParentChild ?? false,
      });
  const latencyMs = Date.now() - start;

  if (!result.ok) {
    if (result.error.code === 'PIPELINE_NO_CHUNKS') {
      return NextResponse.json({
        error: 'No matching document content was found. Upload or select a processed document and try again.',
      }, { status: 422 });
    }
    console.error('[api/chat] queryPipeline failed:', result.error);
    return NextResponse.json({ error: 'Failed to process query' }, { status: 500 });
  }

  const { stream, topChunks } = result.value;

  // 5. Create query log with pre-stream metadata
  const logResult = await createQueryLog({
    conversationId,
    collectionId: collectionId ?? null,
    query,
    latencyMs,
    chunkCount: topChunks.length,
    citationCount: Array.from(new Set(topChunks.map((c) => c.documentId))).length,
    model: GROQ_CHAT_MODEL,
  });
  const logId = logResult.ok ? logResult.value.id : null;

  // 6. TransformStream: pass bytes through to client, accumulate for DB persistence
  let accumulated = '';
  const decoder = new TextDecoder();

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      accumulated += decoder.decode(chunk, { stream: true });
      controller.enqueue(chunk);
    },
    async flush() {
      // Extract plain text from SSE lines (skip [DONE] and citations JSON)
      const assistantContent = accumulated
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .filter((d) => d !== '[DONE]' && !d.startsWith('{'))
        .join('');

      // Persist assistant message
      if (assistantContent) {
        await createMessage({ conversationId, role: 'assistant', content: assistantContent });
      }
      await updateConversationTimestamp(conversationId);

      // Fire-and-forget: LLM-as-judge evaluation
      // [INTERVIEW ANCHOR] Evaluation runs AFTER the stream closes so it never adds
      // latency to the user's streaming experience. The scores are written to query_logs
      // and appear in the analytics dashboard on the next page load.
      if (logId && assistantContent) {
        void (async () => {
          try {
            const evaluator = new LLMEvaluator();
            const scores = await evaluator.evaluate(query, assistantContent, topChunks);
            await updateQueryLog(logId, {
              answer: assistantContent,
              faithfulness: scores.faithfulness >= 0 ? scores.faithfulness : undefined,
              relevance: scores.relevance >= 0 ? scores.relevance : undefined,
            });
          } catch (err) {
            console.error('[api/chat] evaluation side-effect failed (non-fatal):', err);
          }
        })();
      }
    },
  });

  void stream.pipeTo(writable);

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Pipeline-Latency-Ms': String(latencyMs),
      'X-Conversation-Id': conversationId,
    },
  });
}
