import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { File } from 'node:buffer';

const io = vi.hoisted(() => ({ createDocument: vi.fn(), documentsWithIndexedContent: vi.fn(), updateDocumentStatus: vi.fn(), ingestDocument: vi.fn() }));
vi.mock('@nimbus/db', () => ({ createDocument: io.createDocument, documentsWithIndexedContent: io.documentsWithIndexedContent, updateDocumentStatus: io.updateDocumentStatus }));
vi.mock('@nimbus/rag-core', () => ({ ingestDocument: io.ingestDocument }));
import { POST, GET } from '../../../apps/web/app/api/documents/route';

function upload(text = 'The invented Nimbus mascot is a blue kite.', type = 'text/plain') {
  const form = new FormData();
  form.append('file', new File([text], 'invented.txt', { type }) as unknown as Blob);
  return new Request('http://localhost/api/documents', { method: 'POST', body: form }) as Parameters<typeof POST>[0];
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('File', File);
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network forbidden'); }));
  io.createDocument.mockResolvedValue({ ok: true, value: { id: 'synthetic-id', filename: 'invented.txt' } });
  io.updateDocumentStatus.mockResolvedValue({ ok: true, value: {} });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('upload completion boundary', () => {
  it('keeps the request open until ingestion completes', async () => {
    let finish!: (value: unknown) => void;
    io.ingestDocument.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    let completed = false;
    const pending = POST(upload()).then(response => { completed = true; return response; });
    await vi.waitFor(() => expect(io.ingestDocument).toHaveBeenCalledOnce());
    expect(completed).toBe(false);
    finish({ ok: true, value: { documentId: 'synthetic-id' } });
    const response = await pending;
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ status: 'indexed', documentId: 'synthetic-id' });
    expect(fetch).not.toHaveBeenCalled();
  });
  it('returns redacted actionable provider failures', async () => {
    io.ingestDocument.mockResolvedValue({ ok: false, error: { code: 'EMBEDDER_API_ERROR', message: 'SECRET', cause: 'PRIVATE DOCUMENT' } });
    const response = await POST(upload());
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain('quota');
    expect(body).not.toMatch(/SECRET|PRIVATE DOCUMENT/);
  });
  it('marks an unexpected ingestion failure so retry remains possible', async () => {
    io.ingestDocument.mockRejectedValue(new Error('SECRET'));
    expect((await POST(upload())).status).toBe(503);
    expect(io.updateDocumentStatus).toHaveBeenCalledWith('synthetic-id', 'failed', expect.any(String));
  });
  it('rejects oversized and unsupported inputs before storing or embedding', async () => {
    expect((await POST(upload('invented', 'image/png'))).status).toBe(415);
    expect((await POST(upload('x'.repeat(4 * 1024 * 1024 + 1)))).status).toBe(413);
    expect(io.createDocument).not.toHaveBeenCalled();
    expect(io.ingestDocument).not.toHaveBeenCalled();
  });
  it('does not expose stored legacy error text', async () => {
    io.documentsWithIndexedContent.mockResolvedValue({ ok: true, value: [{ id: 'synthetic', filename: 'invented.txt', status: 'failed', errorMessage: 'SECRET', createdAt: new Date(0) }] });
    const body = await (await GET()).text();
    expect(body).toContain('Check readiness');
    expect(body).not.toContain('SECRET');
  });
});
