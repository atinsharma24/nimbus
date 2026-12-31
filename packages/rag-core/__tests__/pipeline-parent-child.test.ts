/**
 * Regression test: queryPipeline({ useParentChild: true }) with the default
 * HybridRetriever must expand retrieved child chunks to their parent chunk.
 *
 * Previously HybridRetriever dropped `parentChunkId` when mapping DB rows, so the
 * expansion step never saw any child chunks and silently sent the small child
 * text to the LLM instead of the parent context window.
 *
 * Fully deterministic: @nimbus/db is mocked, and the embedder and generator are
 * injected fakes, so no network or database access happens.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RetrievedChunk, Result } from '@nimbus/config';
import type { Embedder, Generator } from '../src/interfaces';

vi.mock('@nimbus/db', () => ({
  findSimilarChunks: vi.fn(),
  findChunksByFullText: vi.fn(),
  getParentChunks: vi.fn(),
  getDocumentsByIds: vi.fn(),
  updateDocumentStatus: vi.fn(),
  publishDocumentChunks: vi.fn(),
  createQueryDecomposition: vi.fn(),
}));

import {
  findSimilarChunks,
  findChunksByFullText,
  getParentChunks,
  getDocumentsByIds,
} from '@nimbus/db';
import { queryPipeline } from '../src/pipeline';
import { HybridRetriever } from '../src/hybrid-retriever';
import { HeuristicReranker } from '../src/reranker';

const mockDense = vi.mocked(findSimilarChunks);
const mockSparse = vi.mocked(findChunksByFullText);
const mockParents = vi.mocked(getParentChunks);
const mockDocs = vi.mocked(getDocumentsByIds);

const fakeEmbedder: Embedder = {
  embed: async () => ({ ok: true, value: [0.1, 0.2, 0.3] }),
  embedBatch: async (texts) => ({ ok: true, value: texts.map(() => [0.1, 0.2, 0.3]) }),
};

function makeRecordingGenerator() {
  const calls: RetrievedChunk[][] = [];
  const generator: Generator = {
    async generate(_query, context): Promise<Result<ReadableStream>> {
      calls.push(context);
      return {
        ok: true,
        value: new ReadableStream({
          start(c) {
            c.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"ok"}\n\n'));
            c.close();
          },
        }),
      };
    },
  };
  return { generator, calls };
}

const createdAt = new Date('2026-01-01T00:00:00Z');

describe('queryPipeline parent-child expansion with HybridRetriever', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDense.mockResolvedValue({
      ok: true,
      value: [
        {
          id: 'child-1', documentId: 'doc-1', content: 'small child text',
          chunkIndex: 1, parentChunkId: 'parent-1', embedding: null, createdAt, score: 0.9,
        },
      ],
    });
    mockSparse.mockResolvedValue({ ok: true, value: [] });
    mockParents.mockResolvedValue({
      ok: true,
      value: [
        {
          id: 'parent-1', documentId: 'doc-1', content: 'large parent context window',
          chunkIndex: 0, parentChunkId: null, embedding: null, createdAt,
        },
      ],
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    mockDocs.mockResolvedValue({ ok: true, value: [{ id: 'doc-1', filename: 'report.pdf' }] as any });
  });

  it('replaces child chunks with their parent before generation', async () => {
    const { generator, calls } = makeRecordingGenerator();

    const result = await queryPipeline('q', {
      embedder: fakeEmbedder,
      retriever: new HybridRetriever(),
      reranker: new HeuristicReranker(),
      generator,
      useParentChild: true,
    });

    expect(result.ok).toBe(true);
    expect(mockParents).toHaveBeenCalledWith(['parent-1']);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.map((c) => c.id)).toEqual(['parent-1']);
    expect(calls[0]![0]!.content).toBe('large parent context window');
  });

  it('leaves child chunks untouched when useParentChild is false', async () => {
    const { generator, calls } = makeRecordingGenerator();

    await queryPipeline('q', {
      embedder: fakeEmbedder,
      retriever: new HybridRetriever(),
      reranker: new HeuristicReranker(),
      generator,
    });

    expect(mockParents).not.toHaveBeenCalled();
    expect(calls[0]!.map((c) => c.id)).toEqual(['child-1']);
  });
});
