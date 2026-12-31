import { describe, expect, it } from 'vitest';
import { runtimeError } from '../../../apps/web/lib/server/runtime-error';

describe('allowlisted indexing recovery guidance', () => {
  it('maps extracted-token rejection to an actionable 413', async () => {
    const response = runtimeError('INGESTION_TOO_LARGE');
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      code: 'DOCUMENT_TOO_LARGE',
      error: 'Document exceeds the 8,192-token extracted-text limit. Split it into smaller documents and upload again.',
    });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('maps the ingestion deadline to safe timeout recovery guidance', async () => {
    const response = runtimeError('INGESTION_TIMEOUT');
    expect(response.status).toBe(504);
    const body = await response.json();
    expect(body.code).toBe('PROCESSING_TIMEOUT');
    expect(body.error).toMatch(/smaller readable TXT or Markdown/);
    expect(body.error).toMatch(/connectivity and retry/);
  });
  it('never includes an unrecognised code or provider body in public text', async () => {
    const response = runtimeError('PRIVATE PROVIDER BODY secret-token');
    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(/PRIVATE|secret-token/);
  });
});
