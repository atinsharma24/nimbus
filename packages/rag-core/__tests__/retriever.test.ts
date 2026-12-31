import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PgVectorRetriever } from '../src/retriever';
import type { ChunkRow } from '@nimbus/db';

// Mock @nimbus/db so no real DB connection is needed.
// [INTERVIEW ANCHOR] Mocking the repository (not Drizzle internals) respects the
// Hexagonal Architecture boundary — the retriever depends on an abstraction (@nimbus/db),
// so the test swaps the real DB for a mock at that same boundary.
vi.mock('@nimbus/db', () => ({
  findSimilarChunks: vi.fn(),
}));

import { findSimilarChunks } from '@nimbus/db';
const mockFindSimilarChunks = vi.mocked(findSimilarChunks);

type ChunkWithScore = ChunkRow & { score: number };

function makeChunkRow(overrides: Partial<ChunkWithScore> = {}): ChunkWithScore {
  return {
    id: 'chunk-1',
    documentId: 'doc-1',
    content: 'Test chunk content',
    chunkIndex: 0,
    embedding: null,
    parentChunkId: null,
    createdAt: new Date(),
    score: 0.85,
    ...overrides,
  };
}

const MOCK_EMBEDDING = Array.from({ length: 1536 }, () => 0.01);

describe('PgVectorRetriever', () => {
  // resetAllMocks (not clearAllMocks) also drains unconsumed mockResolvedValueOnce queues,
  // so a value queued for a leg that a test never calls cannot leak into the next test.
  beforeEach(() => { vi.resetAllMocks(); });

  it('retrieve() calls findSimilarChunks with the correct topK', async () => {
    mockFindSimilarChunks.mockResolvedValueOnce({ ok: true, value: [] });

    const retriever = new PgVectorRetriever();
    await retriever.retrieve(MOCK_EMBEDDING, { topK: 5 });

    // collectionId is the 4th arg — undefined when not provided
    expect(mockFindSimilarChunks).toHaveBeenCalledWith(MOCK_EMBEDDING, 5, undefined, undefined);
  });

  it('retrieve() passes minScore through to findSimilarChunks', async () => {
    mockFindSimilarChunks.mockResolvedValueOnce({ ok: true, value: [] });

    const retriever = new PgVectorRetriever();
    await retriever.retrieve(MOCK_EMBEDDING, { topK: 10, minScore: 0.7 });

    expect(mockFindSimilarChunks).toHaveBeenCalledWith(MOCK_EMBEDDING, 10, 0.7, undefined);
  });

  it('retrieve() passes collectionId through to findSimilarChunks', async () => {
    mockFindSimilarChunks.mockResolvedValueOnce({ ok: true, value: [] });

    const retriever = new PgVectorRetriever();
    await retriever.retrieve(MOCK_EMBEDDING, { topK: 5, collectionId: 'col-123' });

    expect(mockFindSimilarChunks).toHaveBeenCalledWith(MOCK_EMBEDDING, 5, undefined, 'col-123');
  });

  it('retrieve() returns Result<RetrievedChunk[]> on success', async () => {
    const chunks = [makeChunkRow({ score: 0.9 }), makeChunkRow({ id: 'chunk-2', score: 0.75 })];
    mockFindSimilarChunks.mockResolvedValueOnce({ ok: true, value: chunks });

    const retriever = new PgVectorRetriever();
    const result = await retriever.retrieve(MOCK_EMBEDDING, { topK: 5 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
  });

  it('retrieve() returns chunks sorted by score descending', async () => {
    const chunks = [
      makeChunkRow({ id: 'c1', score: 0.6 }),
      makeChunkRow({ id: 'c2', score: 0.95 }),
      makeChunkRow({ id: 'c3', score: 0.8 }),
    ];
    mockFindSimilarChunks.mockResolvedValueOnce({ ok: true, value: chunks });

    const retriever = new PgVectorRetriever();
    const result = await retriever.retrieve(MOCK_EMBEDDING, { topK: 3 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const scores = result.value.map((c) => c.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it('retrieve() preserves parentChunkId (required for parent-child expansion)', async () => {
    mockFindSimilarChunks.mockResolvedValueOnce({
      ok: true,
      value: [
        makeChunkRow({ id: 'child', parentChunkId: 'parent-1', score: 0.9 }),
        makeChunkRow({ id: 'standalone', score: 0.8 }),
      ],
    });

    const result = await new PgVectorRetriever().retrieve(MOCK_EMBEDDING, { topK: 5 });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.find((c) => c.id === 'child')?.parentChunkId).toBe('parent-1');
    expect(result.value.find((c) => c.id === 'standalone')?.parentChunkId).toBeNull();
  });

  it('retrieve() propagates DB error as Result.error', async () => {
    mockFindSimilarChunks.mockResolvedValueOnce({
      ok: false,
      error: { code: 'DB_ERROR', message: 'connection refused' },
    });

    const retriever = new PgVectorRetriever();
    const result = await retriever.retrieve(MOCK_EMBEDDING, { topK: 5 });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('DB_ERROR');
  });
});
