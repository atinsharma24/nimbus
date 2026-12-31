import { describe, expect, it } from 'vitest';
import type { RetrievedChunk } from '@nimbus/config';
import { RetrievalOrderReranker } from '../src/reranker';

const reranker = new RetrievalOrderReranker();

function chunk(id: string, score: number, chunkIndex = 0): RetrievedChunk {
  return {
    id, documentId: `doc-${id}`, content: `content-${id}`, chunkIndex,
    parentChunkId: `parent-${id}`, embedding: [0.1, 0.2], score,
  };
}

describe('RetrievalOrderReranker', () => {
  it('returns a separate empty array for empty input', async () => {
    const input: RetrievedChunk[] = [];
    const result = await reranker.rerank('question', input);
    expect(result).toEqual({ ok: true, value: [] });
    if (result.ok) expect(result.value).not.toBe(input);
  });

  it('preserves singleton metadata and exact raw RRF score', async () => {
    const original = chunk('deep', 2 / 61, 50);
    const input = [original];
    const result = await reranker.rerank('question', input);
    expect(result).toEqual({ ok: true, value: input });
    if (!result.ok) return;
    expect(result.value).not.toBe(input);
    expect(result.value[0]).toBe(original);
    expect(result.value[0]!.score).toBe(2 / 61);
  });

  it('preserves supplied order, ties and scores without inferring a score scale', async () => {
    // Deliberately unsorted: this policy preserves its caller's order, not a new sort.
    const input = [chunk('a', 1 / 70), chunk('b', 2 / 61, 50), chunk('c', 2 / 61)];
    const result = await reranker.rerank('question', input);
    expect(result).toEqual({ ok: true, value: input });
    if (!result.ok) return;
    expect(result.value.map((c) => c.id)).toEqual(['a', 'b', 'c']);
    expect(result.value.map((c) => c.score)).toEqual([1 / 70, 2 / 61, 2 / 61]);
  });

  it('does not mutate a frozen input array or its chunk objects', async () => {
    const input = [chunk('deep', 1 / 61, 50), chunk('early', 1 / 62)];
    for (const item of input) Object.freeze(item);
    Object.freeze(input);
    const result = await reranker.rerank('question', input);
    expect(result).toEqual({ ok: true, value: input });
    if (!result.ok) return;
    result.value.reverse();
    expect(input.map((c) => c.id)).toEqual(['deep', 'early']);
    expect(input[0]!.score).toBe(1 / 61);
    expect(input[0]!.parentChunkId).toBe('parent-deep');
  });
});
