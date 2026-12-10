import { beforeEach, describe, expect, it, vi } from 'vitest';
const io = vi.hoisted(() => ({ getDocumentRawContent: vi.fn(), getDocumentById: vi.fn(), updateDocumentStatus: vi.fn(), deleteChunksByDocumentId: vi.fn(), claimDocumentReindex: vi.fn(), ingestDocument: vi.fn() }));
vi.mock('@nimbus/db', () => ({ getDocumentRawContent: io.getDocumentRawContent, getDocumentById: io.getDocumentById, updateDocumentStatus: io.updateDocumentStatus, deleteChunksByDocumentId: io.deleteChunksByDocumentId, claimDocumentReindex: io.claimDocumentReindex }));
vi.mock('@nimbus/rag-core', () => ({ ingestDocument: io.ingestDocument }));
import { POST } from '../../../apps/web/app/api/documents/[id]/reindex/route';
const request = () => POST(new Request('http://localhost/api/documents/invented/reindex', { method: 'POST' }) as Parameters<typeof POST>[0], { params: Promise.resolve({ id: 'invented' }) });
beforeEach(() => {
  vi.resetAllMocks();
  io.getDocumentById.mockResolvedValue({ ok: true, value: { status: 'failed' } });
  io.getDocumentRawContent.mockResolvedValue({ ok: true, value: { rawContent: Buffer.from('Invented document'), mimeType: 'text/plain' } });
  io.claimDocumentReindex.mockResolvedValue({ ok: true, value: true });
  io.deleteChunksByDocumentId.mockResolvedValue({ ok: true, value: undefined });
  io.updateDocumentStatus.mockResolvedValue({ ok: true, value: {} });
  io.ingestDocument.mockResolvedValue({ ok: true, value: {} });
});
describe('retry ingestion boundary', () => {
  it('does not delete chunks when another request wins the claim', async () => {
    io.claimDocumentReindex.mockResolvedValue({ ok: true, value: false });
    expect((await request()).status).toBe(409);
    expect(io.deleteChunksByDocumentId).not.toHaveBeenCalled();
    expect(io.ingestDocument).not.toHaveBeenCalled();
  });
  it('waits for completion before returning indexed', async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'indexed' });
    expect(io.ingestDocument).toHaveBeenCalledWith('invented', Buffer.from('Invented document'), 'text/plain');
  });
  it('releases a failed deletion claim into retryable failed status', async () => {
    io.deleteChunksByDocumentId.mockResolvedValue({ ok: false, error: { code: 'DB_ERROR' } });
    expect((await request()).status).toBe(500);
    expect(io.updateDocumentStatus).toHaveBeenCalledWith('invented', 'failed', expect.any(String));
    expect(io.ingestDocument).not.toHaveBeenCalled();
  });
});
