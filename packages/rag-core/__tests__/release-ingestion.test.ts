import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Embedder, Chunker } from '../src/interfaces';

vi.mock('@nimbus/db', () => ({ updateDocumentStatus: vi.fn(), insertChunks: vi.fn() }));
vi.mock('openai', () => ({ default: class { constructor() { throw new Error('Network client forbidden'); } } }));
vi.mock('groq-sdk', () => ({ default: class { constructor() { throw new Error('Network client forbidden'); } } }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { constructor() { throw new Error('Network client forbidden'); } } }));
import { updateDocumentStatus, insertChunks } from '@nimbus/db';
import { ingestDocument } from '../src/pipeline';

const embedder: Embedder = { embed: vi.fn(), embedBatch: vi.fn(async texts => ({ ok: true as const, value: texts.map(() => [1, 0, 0]) })) };
const parent = { id: 'parent-synthetic', documentId: 'doc-synthetic', content: 'Synthetic parent context', chunkIndex: 0, parentChunkId: null };
const child = { id: 'child-synthetic', documentId: 'doc-synthetic', content: 'Synthetic child context', chunkIndex: 1, parentChunkId: parent.id };
const chunker: Chunker = { chunk: () => ({ ok: true, value: [parent, child] }) };
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(updateDocumentStatus).mockResolvedValue({ ok: true, value: {} } as Awaited<ReturnType<typeof updateDocumentStatus>>);
  vi.mocked(insertChunks).mockResolvedValue({ ok: true, value: [] });
});

describe('ingestion persistence', () => {
  it('embeds children and preserves chunk IDs required for parent expansion', async () => {
    expect((await ingestDocument('doc-synthetic', 'Invented text', 'text/plain', { embedder, chunker })).ok).toBe(true);
    expect(embedder.embedBatch).toHaveBeenCalledWith([child.content]);
    expect(insertChunks).toHaveBeenCalledWith([
      { ...parent, embedding: null }, { ...child, embedding: [1, 0, 0] },
    ]);
    expect(updateDocumentStatus).toHaveBeenLastCalledWith('doc-synthetic', 'indexed');
  });
  it('stops before paid embedding when status persistence fails', async () => {
    vi.mocked(updateDocumentStatus).mockResolvedValue({ ok: false, error: { code: 'DB_ERROR', message: 'invented failure' } });
    expect((await ingestDocument('doc-synthetic', 'Invented text', 'text/plain', { embedder, chunker })).ok).toBe(false);
    expect(embedder.embedBatch).not.toHaveBeenCalled();
    expect(insertChunks).not.toHaveBeenCalled();
  });
  it('does not report success when the final indexed status cannot be stored', async () => {
    vi.mocked(updateDocumentStatus).mockResolvedValueOnce({ ok: true, value: {} } as Awaited<ReturnType<typeof updateDocumentStatus>>)
      .mockResolvedValueOnce({ ok: false, error: { code: 'DB_ERROR', message: 'invented failure' } });
    expect((await ingestDocument('doc-synthetic', 'Invented text', 'text/plain', { embedder, chunker })).ok).toBe(false);
  });
});
