import { describe, it, expect } from 'vitest';
import { HeuristicReranker } from '../src/reranker';
import type { RetrievedChunk } from '@nimbus/config';

function makeChunk(overrides: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    id: 'chunk-1',
    documentId: 'doc-1',
    content: 'Test content',
    chunkIndex: 0,
    embedding: undefined,
    score: 0.8,
    ...overrides,
  };
}

const reranker = new HeuristicReranker();

describe('HeuristicReranker', () => {
  it('returns empty array for empty input', async () => {
    const result = await reranker.rerank('what is this?', []);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(0);
  });

  it('returns single chunk unchanged (score is rescaled but still present)', async () => {
    const chunk = makeChunk({ score: 0.9, chunkIndex: 0 });
    const result = await reranker.rerank('query', [chunk]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    expect(result.value[0]!.id).toBe(chunk.id);
  });

  it('chunks are sorted by finalScore descending', async () => {
    const chunks = [
      makeChunk({ id: 'a', score: 0.5, chunkIndex: 5 }),
      makeChunk({ id: 'b', score: 0.9, chunkIndex: 10 }),
      makeChunk({ id: 'c', score: 0.7, chunkIndex: 0 }),
    ];
    const result = await reranker.rerank('query', chunks);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const scores = result.value.map((c) => c.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it('high-score chunk at high chunkIndex scores lower than moderate-score chunk at chunkIndex 0', async () => {
    // finalScore = 0.7 × similarity + 0.3 × (1 / (chunkIndex + 1))
    // chunkA: 0.7 × 0.95 + 0.3 × (1/11) = 0.665 + 0.027 = 0.692
    // chunkB: 0.7 × 0.70 + 0.3 × (1/1)  = 0.490 + 0.300 = 0.790
    const chunkA = makeChunk({ id: 'high-sim', score: 0.95, chunkIndex: 10 });
    const chunkB = makeChunk({ id: 'first-chunk', score: 0.70, chunkIndex: 0 });

    const result = await reranker.rerank('query', [chunkA, chunkB]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value[0]!.id).toBe('first-chunk');
    expect(result.value[1]!.id).toBe('high-sim');
  });

  it('applies the correct scoring formula', async () => {
    const chunk = makeChunk({ score: 0.8, chunkIndex: 1 });
    // expected: 0.7 × 0.8 + 0.3 × (1/2) = 0.56 + 0.15 = 0.71
    const result = await reranker.rerank('query', [chunk]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0]!.score).toBeCloseTo(0.71, 5);
  });

  it('preserves all chunk fields except score', async () => {
    const chunk = makeChunk({ id: 'preserve-me', content: 'original content', chunkIndex: 2, score: 0.6 });
    const result = await reranker.rerank('query', [chunk]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0]!.id).toBe('preserve-me');
    expect(result.value[0]!.content).toBe('original content');
  });
});
