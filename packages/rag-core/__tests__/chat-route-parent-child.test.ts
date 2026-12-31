import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Exercise the real request validator and route while replacing every I/O boundary.
const mocks = vi.hoisted(() => ({
  queryPipeline: vi.fn(),
  decomposedQueryPipeline: vi.fn(),
  LLMEvaluator: vi.fn(),
  createConversation: vi.fn(),
  getConversationById: vi.fn(),
  getMessagesByConversationId: vi.fn(),
  createMessage: vi.fn(),
  updateConversationTimestamp: vi.fn(),
  createQueryLog: vi.fn(),
  updateQueryLog: vi.fn(),
}));

vi.mock('@nimbus/rag-core', () => ({
  queryPipeline: mocks.queryPipeline,
  decomposedQueryPipeline: mocks.decomposedQueryPipeline,
  LLMEvaluator: mocks.LLMEvaluator,
}));

vi.mock('@nimbus/db', () => ({
  createConversation: mocks.createConversation,
  getConversationById: mocks.getConversationById,
  getMessagesByConversationId: mocks.getMessagesByConversationId,
  createMessage: mocks.createMessage,
  updateConversationTimestamp: mocks.updateConversationTimestamp,
  createQueryLog: mocks.createQueryLog,
  updateQueryLog: mocks.updateQueryLog,
}));

// SDKs can use private HTTP transports rather than global fetch. If the real
// pipeline leaks through a module mock, fail before any SDK client can be used.
vi.mock('openai', () => ({
  default: class {
    constructor() { throw new Error('Real OpenAI client forbidden in route regression test'); }
  },
}));
vi.mock('groq-sdk', () => ({
  default: class {
    constructor() { throw new Error('Real Groq client forbidden in route regression test'); }
  },
}));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor() { throw new Error('Real Anthropic client forbidden in route regression test'); }
  },
}));

import { POST } from '../../../apps/web/app/api/chat/route';
import { ChatStreamParser } from '../../../apps/web/app/components/chat-stream';

const conversationId = '11111111-1111-4111-8111-111111111111';
const streamBody = 'data: {"type":"delta","text":"answer"}\n\ndata: {"type":"done"}\n\n';

function request(body: Record<string, unknown>): Parameters<typeof POST>[0] {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as Parameters<typeof POST>[0];
}

describe('POST /api/chat parent-child option', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', vi.fn(() => {
      throw new Error('Global fetch access is forbidden in this route regression test');
    }));
    mocks.createConversation.mockResolvedValue({ ok: true, value: { id: conversationId } });
    mocks.createMessage.mockResolvedValue({ ok: true, value: {} });
    mocks.updateConversationTimestamp.mockResolvedValue({ ok: true, value: undefined });
    // A failed analytics log must not prevent streaming; it also avoids background evaluation.
    mocks.createQueryLog.mockResolvedValue({
      ok: false,
      error: { code: 'TEST_LOG_UNAVAILABLE', message: 'No analytics store in this test' },
    });
    mocks.queryPipeline.mockImplementation(async () => ({
      ok: true,
      value: {
        topChunks: [{
          id: 'chunk-1', documentId: 'document-1', content: 'Invented supporting context',
          chunkIndex: 0, parentChunkId: null, score: 0.8,
        }],
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(streamBody));
            controller.close();
          },
        }),
      },
    }));
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it.each([
    { name: 'enabled', body: { useParentChild: true }, expected: true },
    { name: 'disabled', body: { useParentChild: false }, expected: false },
    { name: 'omitted', body: {}, expected: false },
  ])('forwards the $name option through validation to the pipeline', async ({ body, expected }) => {
    const response = await POST(request({ query: 'question', ...body }));

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    expect(response.headers.get('X-Conversation-Id')).toBe(conversationId);
    // Drain the actual response so the route's TransformStream flush completes.
    expect(await response.text()).toBe(streamBody);
    expect(mocks.queryPipeline).toHaveBeenCalledOnce();
    expect(mocks.queryPipeline).toHaveBeenCalledWith('question', {
      history: [],
      collectionId: undefined,
      useHyde: false,
      useParentChild: expected,
    });
    expect(mocks.decomposedQueryPipeline).not.toHaveBeenCalled();
    expect(mocks.createMessage).toHaveBeenCalledWith({
      conversationId, role: 'assistant', content: 'answer',
    });
    expect(mocks.updateConversationTimestamp).toHaveBeenCalledWith(conversationId);
    expect(mocks.LLMEvaluator).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects a non-boolean option before any database or pipeline call', async () => {
    const response = await POST(request({ query: 'question', useParentChild: 'true' }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { useParentChild: [expect.any(String)] },
    });
    for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'ordinary', useDecomposition: false },
    { name: 'decomposed', useDecomposition: true },
  ])('returns 422 for empty context from the $name pipeline without success side effects', async ({ useDecomposition }) => {
    const failure = {
      ok: false,
      error: { code: 'PIPELINE_NO_CHUNKS', message: 'No retrieved context' },
    };
    mocks.queryPipeline.mockResolvedValue(failure);
    mocks.decomposedQueryPipeline.mockResolvedValue(failure);

    const response = await POST(request({ query: 'question', useDecomposition }));

    expect(response.status).toBe(422);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(response.headers.has('X-Pipeline-Latency-Ms')).toBe(false);
    expect(await response.json()).toEqual({
      error: 'No matching document content was found. Upload or select a processed document and try again.',
    });
    expect(mocks.queryPipeline).toHaveBeenCalledTimes(useDecomposition ? 0 : 1);
    expect(mocks.decomposedQueryPipeline).toHaveBeenCalledTimes(useDecomposition ? 1 : 0);
    // The requested user turn is retained, but no assistant answer is invented.
    expect(mocks.createMessage).toHaveBeenCalledOnce();
    expect(mocks.createMessage).toHaveBeenCalledWith({
      conversationId, role: 'user', content: 'question',
    });
    expect(mocks.createQueryLog).not.toHaveBeenCalled();
    expect(mocks.updateQueryLog).not.toHaveBeenCalled();
    expect(mocks.updateConversationTimestamp).not.toHaveBeenCalled();
    expect(mocks.LLMEvaluator).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'provider', code: 'GENERATOR_API_ERROR', useDecomposition: false },
    { name: 'database', code: 'DB_QUERY_ERROR', useDecomposition: true },
  ])('keeps unrelated $name failures at 500', async ({ code, useDecomposition }) => {
    const failure = { ok: false, error: { code, message: 'An unrelated failure' } };
    mocks.queryPipeline.mockResolvedValue(failure);
    mocks.decomposedQueryPipeline.mockResolvedValue(failure);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const response = await POST(request({ query: 'question', useDecomposition }));

      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'Failed to process query' });
      expect(mocks.createQueryLog).not.toHaveBeenCalled();
      expect(mocks.LLMEvaluator).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
    }
  });
  it('returns a redacted terminal SSE error when the provider fails midstream', async () => {
    mocks.queryPipeline.mockResolvedValue({ ok: true, value: {
      topChunks: [],
      stream: new ReadableStream({ start(controller) { controller.error(new Error('PRIVATE PROVIDER BODY')); } }),
    } });
    const response = await POST(request({ query: 'synthetic question' }));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('"type":"error"');
    expect(body).toContain('STREAM_INTERRUPTED');
    expect(body).not.toMatch(/PRIVATE PROVIDER BODY|\[DONE\]/);
    expect(mocks.createMessage).toHaveBeenCalledOnce();
    expect(mocks.updateConversationTimestamp).not.toHaveBeenCalled();
  });

  it('emits a redacted error instead of done when the assistant turn cannot be saved', async () => {
    mocks.createMessage.mockResolvedValueOnce({ ok: true, value: {} }).mockResolvedValueOnce({ ok: false, error: { code: 'DB_ERROR' } });
    const response = await POST(request({ query: 'synthetic question' }));
    const body = await response.text();
    expect(body).toContain('DB_MESSAGE_FAILED');
    expect(body).not.toContain('"type":"done"');
    expect(mocks.updateConversationTimestamp).not.toHaveBeenCalled();
  });

  it('does not call the provider if the user turn cannot be stored', async () => {
    mocks.createMessage.mockResolvedValue({ ok: false, error: { code: 'DB_ERROR' } });
    expect((await POST(request({ query: 'synthetic question' }))).status).toBe(503);
    expect(mocks.queryPipeline).not.toHaveBeenCalled();
  });

  it('does not persist a clean EOF without the completion marker as a finished answer', async () => {
    mocks.queryPipeline.mockResolvedValue({ ok: true, value: {
      topChunks: [],
      stream: new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"partial answer"}\n\n'));
        controller.close();
      } }),
    } });
    const response = await POST(request({ query: 'synthetic question' }));
    expect(await response.text()).toContain('STREAM_INTERRUPTED');
    expect(mocks.createMessage).toHaveBeenCalledOnce();
    expect(mocks.createMessage).toHaveBeenCalledWith({
      conversationId, role: 'user', content: 'synthetic question',
    });
    expect(mocks.updateConversationTimestamp).not.toHaveBeenCalled();
    expect(mocks.updateQueryLog).not.toHaveBeenCalled();
    expect(mocks.LLMEvaluator).not.toHaveBeenCalled();
  });

  it('persists the displayed multiline, JSON, whitespace and Unicode answer at every byte split', async () => {
    const expected = 'first\nsecond{"value":1}\n\n 🪁';
    const body = [
      { type: 'delta', text: 'first\nsecond' }, { type: 'delta', text: '{"value":1}' },
      { type: 'delta', text: '\n\n 🪁' }, { type: 'citations', sources: [] }, { type: 'done' },
    ].map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('');
    const bytes = new TextEncoder().encode(body);
    for (let split = 1; split < bytes.length; split++) {
      vi.clearAllMocks();
      mocks.queryPipeline.mockResolvedValue({ ok: true, value: {
        topChunks: [],
        stream: new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(bytes.slice(0, split));
          controller.enqueue(bytes.slice(split));
          controller.close();
        } }),
      } });
      const response = await POST(request({ query: 'synthetic question' }));
      const received = await response.text();
      expect(received).toBe(body);
      const frontend = new ChatStreamParser();
      const displayed = frontend.feed(received, true)
        .filter(event => event.type === 'text').map(event => event.text).join('');
      expect(displayed).toBe(expected);
      expect(mocks.createMessage).toHaveBeenCalledWith({
        conversationId, role: 'assistant', content: expected,
      });
    }
  });

  it('converts unexpected startup failures into redacted actionable errors', async () => {
    mocks.queryPipeline.mockRejectedValue(new Error('SECRET SDK CONFIG'));
    const response = await POST(request({ query: 'synthetic question' }));
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain('credentials');
    expect(body).not.toContain('SECRET SDK CONFIG');
  });

});
