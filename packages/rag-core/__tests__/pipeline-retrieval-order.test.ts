import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Result, RetrievedChunk } from '@nimbus/config';
import type { ChunkRow } from '@nimbus/db';
import type { Embedder, Generator } from '../src/interfaces';

const mocks = vi.hoisted(() => ({
  dense: vi.fn(), sparse: vi.fn(), parents: vi.fn(), documents: vi.fn(),
  decompose: vi.fn(),
}));

vi.mock('@nimbus/db', () => ({
  findSimilarChunks: mocks.dense,
  findChunksByFullText: mocks.sparse,
  getParentChunks: mocks.parents,
  getDocumentsByIds: mocks.documents,
  updateDocumentStatus: vi.fn(),
  publishDocumentChunks: vi.fn(),
  createQueryDecomposition: vi.fn(),
}));
vi.mock('../src/decomposer', () => ({
  QueryDecomposer: class { decompose = mocks.decompose; },
}));

// Block provider-owned transports, including SDKs that do not use global fetch.
vi.mock('openai', () => ({ default: class {
  constructor() { throw new Error('Real OpenAI client forbidden in ranking regression'); }
} }));
vi.mock('groq-sdk', () => ({ default: class {
  constructor() { throw new Error('Real Groq client forbidden in ranking regression'); }
} }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class {
  constructor() { throw new Error('Real Anthropic client forbidden in ranking regression'); }
} }));

import { decomposedQueryPipeline, queryPipeline } from '../src/pipeline';

const embedding = [0.1, 0.2, 0.3];
const collectionId = 'test-collection';
const fakeEmbedder: Embedder = {
  embed: async () => ({ ok: true, value: embedding }),
  embedBatch: async (texts) => ({ ok: true, value: texts.map(() => embedding) }),
};

function row(id: string, chunkIndex: number): ChunkRow & { score: number } {
  return {
    id, documentId: `doc-${id}`, content: `content-${id}`, chunkIndex,
    parentChunkId: id === 'deep' ? 'parent-deep' : null,
    embedding: null, createdAt: new Date('2026-01-01T00:00:00Z'), score: 0.9,
  };
}

const deep = row('deep', 50);
// Six early distractors can evict the deep match from a five-chunk context
// under the old 30% position prior, despite each having weaker retrieval rank.
const denseRows = [deep, ...Array.from({ length: 6 }, (_, i) => row(`early-${i}`, 0))];

function recordingGenerator() {
  const contexts: RetrievedChunk[][] = [];
  const generator: Generator = {
    async generate(_query, context): Promise<Result<ReadableStream>> {
      contexts.push(context);
      return { ok: true, value: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"answer"}\n\n'));
          controller.close();
        },
      }) };
    },
  };
  return { generator, contexts };
}

async function expectDeepContext(
  result: Awaited<ReturnType<typeof queryPipeline>>,
  contexts: RetrievedChunk[][],
  expectedScore: number,
) {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.code);
  const body = await new Response(result.value.stream).text();
  expect(body).toContain('"type":"delta","text":"answer"');
  expect(contexts).toHaveLength(1);
  expect(contexts[0]!.map((c) => c.id)).toEqual([
    'deep', 'early-0', 'early-1', 'early-2', 'early-3',
  ]);
  expect(result.value.topChunks).toEqual(contexts[0]);
  expect(contexts[0]![0]).toMatchObject({
    id: 'deep', documentId: deep.documentId, content: deep.content,
    chunkIndex: 50, parentChunkId: 'parent-deep', score: expectedScore,
  });
  expect(mocks.parents).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
}

describe('default pipelines preserve hybrid retrieval order', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Global fetch forbidden in ranking regression'); }));
    mocks.dense.mockResolvedValue({ ok: true, value: denseRows });
    mocks.sparse.mockResolvedValue({ ok: true, value: [deep] });
    mocks.documents.mockResolvedValue({ ok: true, value: [] });
    mocks.decompose.mockResolvedValue({
      ok: true, value: { subQueries: ['part one', 'part two'], originalQuery: 'question' },
    });
  });

  afterEach(() => { vi.unstubAllGlobals(); });

  it('keeps a dual-leg deep match ahead of six early single-leg distractors', async () => {
    const { generator, contexts } = recordingGenerator();
    const result = await queryPipeline('question', { embedder: fakeEmbedder, generator, collectionId });

    await expectDeepContext(result, contexts, 2 / 61);
    expect(mocks.dense).toHaveBeenCalledWith(embedding, 30, undefined, collectionId);
    expect(mocks.sparse).toHaveBeenCalledWith('question', 30, collectionId);
  });

  it.each(['empty', 'failure'])('keeps dense rank one when the sparse leg returns $0', async (outcome) => {
    mocks.sparse.mockResolvedValue(outcome === 'empty'
      ? { ok: true, value: [] }
      : { ok: false, error: { code: 'TEST_SPARSE_FAILURE', message: 'invented failure' } });
    const { generator, contexts } = recordingGenerator();
    const result = await queryPipeline('question', { embedder: fakeEmbedder, generator, collectionId });

    await expectDeepContext(result, contexts, 1 / 61);
    expect(mocks.dense).toHaveBeenCalledWith(embedding, 30, undefined, collectionId);
    expect(mocks.sparse).toHaveBeenCalledWith('question', 30, collectionId);
  });

  it('uses the same default policy in decomposed retrieval and retains raw scores after merge', async () => {
    const { generator, contexts } = recordingGenerator();
    const result = await decomposedQueryPipeline('question', {
      embedder: fakeEmbedder, generator, collectionId,
    });

    await expectDeepContext(result, contexts, 2 / 61);
    expect(mocks.dense).toHaveBeenCalledTimes(2);
    expect(mocks.sparse).toHaveBeenCalledWith('part one', 30, collectionId);
    expect(mocks.sparse).toHaveBeenCalledWith('part two', 30, collectionId);
  });
});
