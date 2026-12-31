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
import { runtimeError } from '../../../lib/server/runtime-error';
import { ChatStreamParser } from '../../components/chat-stream';
export const runtime = 'nodejs';
export const maxDuration = 60;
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
  try { return await handleChat(request); }
  catch { return runtimeError('CHAT_RUNTIME_FAILED'); }
}

async function handleChat(request: NextRequest): Promise<Response> {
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
    if (!msgsResult.ok) return runtimeError('DB_HISTORY_FAILED');
    history = msgsResult.value.map((m) => ({ role: m.role, content: m.content }));
  } else {
    const title = query.slice(0, 60) + (query.length > 60 ? '…' : '');
    const newConvResult = await createConversation({ title });
    if (!newConvResult.ok) return NextResponse.json({ error: 'Failed to create conversation' }, { status: 500 });
    conversationId = newConvResult.value.id;
  }

  // 3. Persist user message immediately
  const savedUser = await createMessage({ conversationId, role: 'user', content: query });
  if (!savedUser.ok) return runtimeError('DB_MESSAGE_FAILED');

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
    console.error('[api/chat] queryPipeline failed:');
    return NextResponse.json({ error: 'Failed to process query' }, { status: 500, headers: { 'X-Nimbus-Action': 'Check /api/health/readiness, provider model access and quota before retrying.' } });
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
    model: process.env['AI_PROVIDER'] === 'anthropic' ? (process.env['ANTHROPIC_MODEL'] ?? 'claude-sonnet-4-6') : GROQ_CHAT_MODEL,
  });
  const logId = logResult.ok ? logResult.value.id : null;

  // 6. TransformStream: pass bytes through to client, accumulate for DB persistence
  let assistantContent = '';
  let streamFailed = false;
  const decoder = new TextDecoder();
  const parser = new ChatStreamParser();
  const collectText = (text: string, end = false) => {
    for (const event of parser.feed(text, end)) {
      if (event.type === 'text') assistantContent += event.text;
      if (event.type === 'error') streamFailed = true;
    }
  };

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      collectText(decoder.decode(chunk, { stream: true }));
      controller.enqueue(chunk);
    },
    async flush() {
      collectText(decoder.decode(), true);
      if (streamFailed || !parser.done) return;

      // Persist assistant message
      if (assistantContent) {
        await createMessage({ conversationId, role: 'assistant', content: assistantContent });
      }
      await updateConversationTimestamp(conversationId);

      // Keep persistence and optional evaluation within the response stream lifetime.
      if (logId && assistantContent) {
        await updateQueryLog(logId, { answer: assistantContent });
        if (process.env['GROQ_API_KEY']) {
          try {
            const scores = await new LLMEvaluator().evaluate(query, assistantContent, topChunks);
            await updateQueryLog(logId, {
              faithfulness: scores.faithfulness >= 0 ? scores.faithfulness : undefined,
              relevance: scores.relevance >= 0 ? scores.relevance : undefined,
            });
          } catch {
            console.error('[api/chat] evaluation side-effect failed (non-fatal)');
          }
        }
      }
    },
  });

  void stream.pipeTo(writable, { preventAbort: true }).catch(async () => {
    // HTTP status is already sent. Send a redacted terminal SSE error, not a false [DONE].
    streamFailed = true;
    const writer = writable.getWriter();
    try {
      await writer.write(new TextEncoder().encode('event: error\ndata: {"code":"STREAM_INTERRUPTED","error":"Answer interrupted. Check provider access and retry."}\n\n'));
      await writer.close();
    } finally { writer.releaseLock(); }
  }).catch(() => { /* Client disconnected; no raw provider error is logged. */ });

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Pipeline-Latency-Ms': String(latencyMs),
      'X-Conversation-Id': conversationId,
    },
  });
}
