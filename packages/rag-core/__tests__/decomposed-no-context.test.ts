import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppError, Result, RetrievedChunk } from '@nimbus/config';
import type { Embedder, Generator, Reranker, Retriever } from '../src/interfaces';

const mocks = vi.hoisted(() => ({
  decompose: vi.fn(), documents: vi.fn(),
}));

vi.mock('@nimbus/db', () => ({
  findSimilarChunks: vi.fn(),
  findChunksByFullText: vi.fn(),
  getParentChunks: vi.fn(),
  getDocumentsByIds: mocks.documents,
  updateDocumentStatus: vi.fn(),
  publishDocumentChunks: vi.fn(),
  createQueryDecomposition: vi.fn(),
}));
vi.mock('../src/decomposer', () => ({
  QueryDecomposer: class { decompose = mocks.decompose; },
}));

// SDKs may use private transports; fail before a real provider client exists.
vi.mock('openai', () => ({ default: class {
  constructor() { throw new Error('Real OpenAI client forbidden in decomposition test'); }
} }));
vi.mock('groq-sdk', () => ({ default: class {
  constructor() { throw new Error('Real Groq client forbidden in decomposition test'); }
} }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class {
  constructor() { throw new Error('Real Anthropic client forbidden in decomposition test'); }
} }));

import { decomposedQueryPipeline } from '../src/pipeline';

const chunk: RetrievedChunk = {
  id: 'chunk-1', documentId: 'document-1', content: 'Invented supporting text',
  chunkIndex: 2, parentChunkId: null, score: 1 / 61,
};
const embeddingFailure: Result<number[]> = {
  ok: false, error: { code: 'EMBEDDER_API_ERROR', message: 'Invented embedding outage' },
};
function chunkFailure(code: string): Result<RetrievedChunk[]> {
  return { ok: false, error: { code, message: `Invented ${code} outage` } };
}

function stages() {
  const embed = vi.fn<Parameters<Embedder['embed']>, ReturnType<Embedder['embed']>>()
    .mockResolvedValue({ ok: true, value: [0.1, 0.2, 0.3] });
  const retrieve = vi.fn<Parameters<Retriever['retrieve']>, ReturnType<Retriever['retrieve']>>()
    .mockResolvedValue({ ok: true, value: [] });
  const rerank = vi.fn<Parameters<Reranker['rerank']>, ReturnType<Reranker['rerank']>>()
    .mockImplementation(async (_query, chunks) => ({ ok: true, value: chunks }));
  const generate = vi.fn<Parameters<Generator['generate']>, ReturnType<Generator['generate']>>()
    .mockImplementation(async () => ({
      ok: true,
      value: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"available answer"}\n\n'));
          controller.close();
        },
      }),
    }));
  const embedder: Embedder = {
    embed,
    embedBatch: async () => { throw new Error('Batch embedding forbidden in query test'); },
  };
  const retriever: Retriever = { retrieve };
  const reranker: Reranker = { rerank };
  const generator: Generator = { generate };
  return { embed, retrieve, rerank, generate, options: { embedder, retriever, reranker, generator } };
}

function expectNoAnswer(fake: ReturnType<typeof stages>) {
  expect(mocks.documents).not.toHaveBeenCalled();
  expect(fake.generate).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
}

describe('decomposed retrieval distinguishes outages from empty results', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network forbidden in decomposition test'); }));
    mocks.decompose.mockResolvedValue({
      ok: true, value: { originalQuery: 'question', subQueries: ['part one', 'part two'] },
    });
    mocks.documents.mockResolvedValue({ ok: true, value: [] });
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it.each(['embedding', 'retrieval', 'reranking'] as const)(
    'returns the original %s failure when no branch supplies context',
    async (stage) => {
      const fake = stages();
      const failure = stage === 'embedding' ? embeddingFailure
        : chunkFailure(stage === 'retrieval' ? 'DB_QUERY_ERROR' : 'RERANKER_ERROR');
      if (stage === 'embedding') fake.embed.mockResolvedValue(embeddingFailure);
      else if (stage === 'retrieval') fake.retrieve.mockResolvedValue(failure as Result<RetrievedChunk[]>);
      else {
        fake.retrieve.mockResolvedValue({ ok: true, value: [chunk] });
        fake.rerank.mockResolvedValue(failure as Result<RetrievedChunk[]>);
      }

      const result = await decomposedQueryPipeline('question', fake.options);

      expect(result).toBe(failure);
      if (stage === 'embedding') expect(fake.retrieve).not.toHaveBeenCalled();
      if (stage !== 'reranking') expect(fake.rerank).not.toHaveBeenCalled();
      expectNoAnswer(fake);
    },
  );

  it('returns the 422-compatible no-chunks code only when all branches succeed empty', async () => {
    const fake = stages();

    const result = await decomposedQueryPipeline('question', fake.options);

    expect(result).toEqual({
      ok: false,
      error: { code: 'PIPELINE_NO_CHUNKS', message: 'Decomposed retrieval returned zero chunks' },
    });
    expect(fake.retrieve).toHaveBeenCalledTimes(2);
    expectNoAnswer(fake);
  });

  it('returns a failed branch rather than no-chunks when another branch succeeds empty', async () => {
    const fake = stages();
    fake.embed.mockImplementation(async (query) => query === 'part two'
      ? embeddingFailure : { ok: true, value: [0.1, 0.2, 0.3] });

    const result = await decomposedQueryPipeline('question', fake.options);

    expect(result).toBe(embeddingFailure);
    expect(fake.retrieve).toHaveBeenCalledOnce();
    expectNoAnswer(fake);
  });

  it('selects the first failure in query order even when a later failure finishes first', async () => {
    const fake = stages();
    const firstError: AppError = { code: 'FIRST_FAILURE', message: 'First query failed later' };
    const secondError: AppError = { code: 'SECOND_FAILURE', message: 'Second query failed first' };
    const completed: string[] = [];
    fake.embed.mockImplementation(async (query) => {
      if (query === 'part one') {
        await Promise.resolve();
        await Promise.resolve();
        completed.push('first');
        return { ok: false, error: firstError };
      }
      completed.push('second');
      return { ok: false, error: secondError };
    });

    const result = await decomposedQueryPipeline('question', fake.options);

    expect(completed).toEqual(['second', 'first']);
    expect(result).toEqual({ ok: false, error: firstError });
    expectNoAnswer(fake);
  });

  it('preserves generation from available context when another branch fails', async () => {
    const fake = stages();
    fake.embed.mockImplementation(async (query) => query === 'part two'
      ? embeddingFailure : { ok: true, value: [0.1, 0.2, 0.3] });
    fake.retrieve.mockResolvedValue({ ok: true, value: [chunk] });

    const result = await decomposedQueryPipeline('question', fake.options);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Partial successful context must remain usable');
    expect(result.value.topChunks).toEqual([chunk]);
    expect(fake.generate).toHaveBeenCalledWith('question', [chunk], { history: [] });
    expect(mocks.documents).toHaveBeenCalledWith(['document-1']);
    const body = await new Response(result.value.stream).text();
    expect(body).toContain('"type":"delta","text":"available answer"');
    expect(body).toContain('"type":"citations"');
    expect(fetch).not.toHaveBeenCalled();
  });
});
