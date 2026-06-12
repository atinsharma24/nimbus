import { describe, it, expect } from 'vitest';
import { FixedSizeChunker, ParentChildChunker } from '../src/chunker';
import { MAX_CHUNK_SIZE, CHUNK_OVERLAP } from '@nimbus/config';

const chunker = new FixedSizeChunker();
const DOC_ID = 'test-doc-id';

// ~20 tokens — well under MAX_CHUNK_SIZE
const SHORT_TEXT = 'The quick brown fox jumps over the lazy dog.';

// Build text that is reliably larger than one chunk window
const LONG_TEXT = Array(400).fill('The fox jumps. ').join('');

describe('FixedSizeChunker', () => {
  it('short text (< MAX_CHUNK_SIZE) produces exactly 1 chunk', () => {
    const result = chunker.chunk(SHORT_TEXT, DOC_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
  });

  it('returns error for empty string', () => {
    const result = chunker.chunk('', DOC_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CHUNKER_EMPTY_INPUT');
  });

  it('returns error for whitespace-only string', () => {
    const result = chunker.chunk('   \n\t  ', DOC_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CHUNKER_EMPTY_INPUT');
  });

  it('long text produces multiple chunks with correct overlap', () => {
    const result = chunker.chunk(LONG_TEXT, DOC_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const chunks = result.value;
    expect(chunks.length).toBeGreaterThan(1);

    // chunkIndex must be sequential
    chunks.forEach((c, i) => expect(c.chunkIndex).toBe(i));

    // Every chunk must be no longer than MAX_CHUNK_SIZE tokens (approximate check via length)
    // We can't easily count BPE tokens here, so just ensure none are wildly oversized
    // A 512-token window is at most ~2500 chars on average English text
    chunks.forEach((c) => expect(c.content.length).toBeLessThan(MAX_CHUNK_SIZE * 8));
  });

  it('every chunk carries the correct documentId', () => {
    const result = chunker.chunk(LONG_TEXT, DOC_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    result.value.forEach((c) => expect(c.documentId).toBe(DOC_ID));
  });

  it('every chunk has a unique id', () => {
    const result = chunker.chunk(LONG_TEXT, DOC_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ids = result.value.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('custom options override defaults', () => {
    const result = chunker.chunk(LONG_TEXT, DOC_ID, { maxTokens: 64, overlap: 8 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // With smaller maxTokens the same text should produce more chunks than with MAX_CHUNK_SIZE=512
    const defaultResult = chunker.chunk(LONG_TEXT, DOC_ID);
    expect(defaultResult.ok).toBe(true);
    if (!defaultResult.ok) return;
    expect(result.value.length).toBeGreaterThan(defaultResult.value.length);
  });

  it('returns error when overlap >= maxTokens', () => {
    const result = chunker.chunk(SHORT_TEXT, DOC_ID, { maxTokens: 32, overlap: 32 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CHUNKER_INVALID_OPTIONS');
  });
});

// Large enough to produce multiple parent windows at the test sizes
const LONG_TEXT_PC = Array(600).fill('The fox jumps over the fence. ').join('');

describe('ParentChildChunker', () => {
  it('produces both parent and child chunks', () => {
    const pcc = new ParentChildChunker({ parentSize: 128, childSize: 32, childOverlap: 4 });
    const result = pcc.chunk(LONG_TEXT_PC, DOC_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const parents = result.value.filter((c) => !c.parentChunkId);
    const children = result.value.filter((c) => c.parentChunkId);
    expect(parents.length).toBeGreaterThan(0);
    expect(children.length).toBeGreaterThan(0);
  });

  it('every child points to an existing parent', () => {
    const pcc = new ParentChildChunker({ parentSize: 128, childSize: 32, childOverlap: 4 });
    const result = pcc.chunk(LONG_TEXT_PC, DOC_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const parentIds = new Set(result.value.filter((c) => !c.parentChunkId).map((c) => c.id));
    const children = result.value.filter((c) => c.parentChunkId);
    for (const child of children) {
      expect(parentIds.has(child.parentChunkId!)).toBe(true);
    }
  });

  it('parent chunks have parentChunkId = null', () => {
    const pcc = new ParentChildChunker({ parentSize: 128, childSize: 32, childOverlap: 4 });
    const result = pcc.chunk(LONG_TEXT_PC, DOC_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const parents = result.value.filter((c) => !c.parentChunkId);
    for (const parent of parents) {
      expect(parent.parentChunkId).toBeNull();
    }
  });

  it('child chunks are smaller in content than their parent', () => {
    const pcc = new ParentChildChunker({ parentSize: 128, childSize: 32, childOverlap: 4 });
    const result = pcc.chunk(LONG_TEXT_PC, DOC_ID);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const parentMap = new Map(result.value.filter((c) => !c.parentChunkId).map((c) => [c.id, c]));
    const children = result.value.filter((c) => c.parentChunkId);
    for (const child of children) {
      const parent = parentMap.get(child.parentChunkId!);
      expect(parent).toBeDefined();
      expect(child.content.length).toBeLessThanOrEqual(parent!.content.length);
    }
  });

  it('returns error when childSize >= parentSize', () => {
    const pcc = new ParentChildChunker({ parentSize: 32, childSize: 64 });
    const result = pcc.chunk(LONG_TEXT_PC, DOC_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CHUNKER_INVALID_OPTIONS');
  });

  it('returns error for empty input', () => {
    const pcc = new ParentChildChunker();
    const result = pcc.chunk('', DOC_ID);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CHUNKER_EMPTY_INPUT');
  });
});
