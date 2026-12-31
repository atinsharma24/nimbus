import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Result, RetrievedChunk } from '@nimbus/config';
import type { Embedder, Generator, Reranker, Retriever } from '../src/interfaces';

vi.mock('@nimbus/db', () => ({
  findSimilarChunks: vi.fn(),
  findChunksByFullText: vi.fn(),
  getParentChunks: vi.fn(),
  getDocumentsByIds: vi.fn(),
  updateDocumentStatus: vi.fn(),
  publishDocumentChunks: vi.fn(),
  createQueryDecomposition: vi.fn(),
}));

// Fail before any SDK can access its private HTTP transport if an injected fake
// is accidentally bypassed. A global fetch stub alone cannot guard those SDKs.
vi.mock('openai', () => ({
  default: class {
    constructor() { throw new Error('Real OpenAI client forbidden in no-context test'); }
  },
}));
vi.mock('groq-sdk', () => ({
  default: class {
    constructor() { throw new Error('Real Groq client forbidden in no-context test'); }
  },
}));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor() { throw new Error('Real Anthropic client forbidden in no-context test'); }
  },
}));

import { getDocumentsByIds, getParentChunks } from '@nimbus/db';
import { queryPipeline } from '../src/pipeline';

const chunk: RetrievedChunk = {
  id: 'chunk-1',
  documentId: 'document-1',
  content: 'An invented document says Nimbus stores indexed text.',
  chunkIndex: 0,
  parentChunkId: null,
  score: 0.8,
};
const embedder: Embedder = {
  embed: async () => ({ ok: true, value: [0.1, 0.2, 0.3] }),
  embedBatch: async () => { throw new Error('Batch embedding is not part of a query'); },
};

function stages(retrieved: RetrievedChunk[], reranked: RetrievedChunk[]) {
  const retrieve = vi.fn(async (): Promise<Result<RetrievedChunk[]>> => ({
    ok: true, value: retrieved,
  }));
  const rerank = vi.fn(async (): Promise<Result<RetrievedChunk[]>> => ({
    ok: true, value: reranked,
  }));
  const generate = vi.fn(async (): Promise<Result<ReadableStream>> => ({
    ok: true,
    value: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"grounded answer"}\n\n'));
        controller.close();
      },
    }),
  }));
  const retriever: Retriever = { retrieve };
  const reranker: Reranker = { rerank };
  const generator: Generator = { generate };
  return { retriever, reranker, generator, retrieve, rerank, generate };
}

describe('queryPipeline requires document context', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', vi.fn(() => {
      throw new Error('Network access forbidden in no-context test');
    }));
    vi.mocked(getDocumentsByIds).mockResolvedValue({ ok: true, value: [] });
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it('stops before reranking, document lookup, and generation when retrieval is empty', async () => {
    const fake = stages([], [chunk]);

    const result = await queryPipeline('question', {
      embedder, retriever: fake.retriever, reranker: fake.reranker, generator: fake.generator,
      useParentChild: true,
    });

    expect(result).toEqual({
      ok: false,
      error: { code: 'PIPELINE_NO_CHUNKS', message: 'Retrieval returned zero chunks' },
    });
    expect(fake.retrieve).toHaveBeenCalledOnce();
    expect(fake.rerank).not.toHaveBeenCalled();
    expect(getParentChunks).not.toHaveBeenCalled();
    expect(getDocumentsByIds).not.toHaveBeenCalled();
    expect(fake.generate).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stops before document lookup and generation when reranking removes all matches', async () => {
    const fake = stages([chunk], []);

    const result = await queryPipeline('question', {
      embedder, retriever: fake.retriever, reranker: fake.reranker, generator: fake.generator,
    });

    expect(result).toEqual({
      ok: false,
      error: { code: 'PIPELINE_NO_CHUNKS', message: 'Reranking returned zero chunks' },
    });
    expect(fake.rerank).toHaveBeenCalledWith('question', [chunk]);
    expect(getParentChunks).not.toHaveBeenCalled();
    expect(getDocumentsByIds).not.toHaveBeenCalled();
    expect(fake.generate).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not construct a default provider when there is no context', async () => {
    const fake = stages([], []);

    const result = await queryPipeline('question', {
      embedder, retriever: fake.retriever, reranker: fake.reranker,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('PIPELINE_NO_CHUNKS');
    expect(getDocumentsByIds).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('still generates and streams citations when one usable chunk remains', async () => {
    const fake = stages([chunk], [chunk]);

    const result = await queryPipeline('question', {
      embedder, retriever: fake.retriever, reranker: fake.reranker, generator: fake.generator,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Expected a streamed answer for nonempty context');
    expect(getDocumentsByIds).toHaveBeenCalledWith(['document-1']);
    expect(fake.generate).toHaveBeenCalledWith('question', [chunk], { history: [] });
    expect(result.value.topChunks).toEqual([chunk]);
    const body = await new Response(result.value.stream).text();
    expect(body).toContain('data: {"type":"delta","text":"grounded answer"}\n\n');
    expect(body).toContain('"type":"citations"');
    expect(body).toContain('"documentId":"document-1"');
    expect(fetch).not.toHaveBeenCalled();
  });
});
