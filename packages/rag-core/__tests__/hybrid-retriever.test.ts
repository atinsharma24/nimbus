import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HybridRetriever } from '../src/hybrid-retriever';
import type { ChunkRow } from '@nimbus/db';

vi.mock('@nimbus/db', () => ({
  findSimilarChunks: vi.fn(),
  findChunksByFullText: vi.fn(),
}));

import { findSimilarChunks, findChunksByFullText } from '@nimbus/db';
const mockDense = vi.mocked(findSimilarChunks);
const mockSparse = vi.mocked(findChunksByFullText);

type ScoredChunk = ChunkRow & { score: number };
const EMBEDDING = Array.from({ length: 1536 }, () => 0.01);

function makeChunk(id: string, score = 0.8): ScoredChunk {
  return {
    id, documentId: 'doc-1', content: `Content of ${id}`,
    chunkIndex: 0, embedding: null, parentChunkId: null, createdAt: new Date(), score,
  };
}

describe('HybridRetriever', () => {
  // resetAllMocks (not clearAllMocks) also drains unconsumed mockResolvedValueOnce queues,
  // so a value queued for a leg that a test never calls cannot leak into the next test.
  beforeEach(() => { vi.resetAllMocks(); });

  it('calls both dense and sparse legs', async () => {
    mockDense.mockResolvedValueOnce({ ok: true, value: [makeChunk('c1', 0.9)] });
    mockSparse.mockResolvedValueOnce({ ok: true, value: [makeChunk('c1', 0.8)] });

    const retriever = new HybridRetriever();
    await retriever.retrieve(EMBEDDING, { topK: 5, queryText: 'test query' });

    expect(mockDense).toHaveBeenCalledOnce();
    expect(mockSparse).toHaveBeenCalledOnce();
  });

  it('returns ok: false when dense leg fails', async () => {
    mockDense.mockResolvedValueOnce({ ok: false, error: { code: 'DB_ERROR', message: 'fail' } });
    mockSparse.mockResolvedValueOnce({ ok: true, value: [] });

    const retriever = new HybridRetriever();
    const result = await retriever.retrieve(EMBEDDING, { topK: 5 });

    expect(result.ok).toBe(false);
  });

  it('boosts RRF score for chunks appearing in both dense and sparse results', async () => {
    // c1 appears in both lists → higher combined RRF score
    // c2 appears only in dense, c3 only in sparse
    mockDense.mockResolvedValueOnce({ ok: true, value: [makeChunk('c1'), makeChunk('c2')] });
    mockSparse.mockResolvedValueOnce({ ok: true, value: [makeChunk('c1'), makeChunk('c3')] });

    const retriever = new HybridRetriever();
    const result = await retriever.retrieve(EMBEDDING, { topK: 3, queryText: 'test' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // c1 should rank first (appeared in both lists)
    expect(result.value[0]?.id).toBe('c1');
  });

  it('works without queryText — falls back to dense-only', async () => {
    mockDense.mockResolvedValueOnce({ ok: true, value: [makeChunk('c1', 0.9)] });

    const retriever = new HybridRetriever();
    const result = await retriever.retrieve(EMBEDDING, { topK: 5 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0]?.id).toBe('c1');
    // Sparse leg not called when no queryText
    expect(mockSparse).not.toHaveBeenCalled();
  });

  it('respects collectionId by passing it to both DB functions', async () => {
    mockDense.mockResolvedValueOnce({ ok: true, value: [] });
    mockSparse.mockResolvedValueOnce({ ok: true, value: [] });

    const retriever = new HybridRetriever();
    await retriever.retrieve(EMBEDDING, { topK: 5, queryText: 'test', collectionId: 'col-abc' });

    expect(mockDense).toHaveBeenCalledWith(EMBEDDING, expect.any(Number), undefined, 'col-abc');
    expect(mockSparse).toHaveBeenCalledWith('test', expect.any(Number), 'col-abc');
  });

  it('preserves parentChunkId from both legs (required for parent-child expansion)', async () => {
    mockDense.mockResolvedValueOnce({
      ok: true,
      value: [{ ...makeChunk('child-dense'), parentChunkId: 'parent-1' }, makeChunk('standalone')],
    });
    mockSparse.mockResolvedValueOnce({
      ok: true,
      value: [{ ...makeChunk('child-sparse'), parentChunkId: 'parent-2' }],
    });

    const result = await new HybridRetriever().retrieve(EMBEDDING, { topK: 5, queryText: 'q' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byId = new Map(result.value.map((c) => [c.id, c]));
    expect(byId.get('child-dense')?.parentChunkId).toBe('parent-1');
    expect(byId.get('child-sparse')?.parentChunkId).toBe('parent-2');
    expect(byId.get('standalone')?.parentChunkId).toBeNull();
  });

  it('returns at most topK results', async () => {
    const denseChunks = Array.from({ length: 15 }, (_, i) => makeChunk(`d${i}`, 0.9 - i * 0.01));
    const sparseChunks = Array.from({ length: 10 }, (_, i) => makeChunk(`s${i}`, 0.7 - i * 0.01));
    mockDense.mockResolvedValueOnce({ ok: true, value: denseChunks });
    mockSparse.mockResolvedValueOnce({ ok: true, value: sparseChunks });

    const retriever = new HybridRetriever();
    const result = await retriever.retrieve(EMBEDDING, { topK: 5, queryText: 'query' });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.length).toBeLessThanOrEqual(5);
  });
});
