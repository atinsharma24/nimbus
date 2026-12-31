import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const probe = vi.hoisted(() => vi.fn());
vi.mock('@nimbus/db', () => ({ checkDatabaseReadiness: probe }));
import { GET as readiness } from '../../../apps/web/app/api/health/readiness/route';
import { GET as health } from '../../../apps/web/app/api/health/route';
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('DATABASE_URL', 'postgresql://synthetic:synthetic@localhost/invented');
  vi.stubEnv('OPENAI_API_KEY', 'synthetic');
  vi.stubEnv('GROQ_API_KEY', 'synthetic');
  vi.stubEnv('AI_PROVIDER', 'groq');
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network forbidden'); }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe('redacted operational endpoints', () => {
  it('liveness requires no database or provider access', async () => {
    expect(await health().json()).toEqual({ status: 'alive' });
    expect(probe).not.toHaveBeenCalled();
  });
  it('does not probe a misconfigured database', async () => {
    vi.stubEnv('DATABASE_URL', 'private-invalid-url');
    const response = await readiness();
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain('DATABASE_URL');
    expect(body).not.toContain('private-invalid-url');
    expect(probe).not.toHaveBeenCalled();
  });
  it.each(['ready', 'unavailable'])('reports database %s separately from unverified provider access', async database => {
    probe.mockResolvedValue(database);
    const response = await readiness();
    expect(response.status).toBe(database === 'ready' ? 200 : 503);
    expect(await response.json()).toMatchObject({ database, provider: 'not_probed' });
    expect(fetch).not.toHaveBeenCalled();
  });
});
