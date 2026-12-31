import { afterEach, describe, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { authorizeDemo } from '../../../apps/web/lib/server/access';
import { proxy } from '../../../apps/web/proxy';
import { configurationIssues } from '../../config/src/env';

function nextRequest(url: string, init?: RequestInit): Parameters<typeof proxy>[0] {
  return Object.assign(new Request(url, init), { nextUrl: new URL(url) }) as Parameters<typeof proxy>[0];
}

const configured = {
  NODE_ENV: 'production', NIMBUS_DEMO_USER: 'demo',
  NIMBUS_DEMO_PASSWORD: 'synthetic-password-for-tests-only',
};
const runtimeConfig = { AI_PROVIDER: 'groq', DATABASE_URL: 'postgresql://fake:fake@localhost/invented', OPENAI_API_KEY: 'synthetic', GROQ_API_KEY: 'synthetic' };
const authorized = { Authorization: `Basic ${btoa(`demo:${configured.NIMBUS_DEMO_PASSWORD}`)}` };

// No real credentials, database clients or provider SDKs are loaded here.
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('private hosted demo boundary', () => {
  it('fails closed without settings and rejects incomplete or short settings', async () => {
    for (const env of [{ NODE_ENV: 'production' }, { VERCEL: '1' }, { ...configured, NIMBUS_DEMO_PASSWORD: 'short' }]) {
      expect(await authorizeDemo(new Request('https://demo.test/api/documents'), env)).toBe(503);
    }
  });
  it('rejects anonymous, malformed and incorrect credentials', async () => {
    vi.stubGlobal('crypto', webcrypto);
    for (const token of ['', 'Basic ###', `Basic ${btoa('demo:wrong')}`]) {
      expect(await authorizeDemo(new Request('https://demo.test/api/chat', { headers: { Authorization: token } }), configured)).toBe(401);
    }
  });
  it('accepts trusted credentials and blocks cross-site writes', async () => {
    vi.stubGlobal('crypto', webcrypto);
    expect(await authorizeDemo(new Request('https://demo.test/api/documents', { headers: authorized }), configured)).toBeNull();
    expect(await authorizeDemo(new Request('https://demo.test/api/chat', { method: 'POST', headers: { ...authorized, Origin: 'https://attacker.test' } }), configured)).toBe(403);
    expect(await authorizeDemo(new Request('https://demo.test/api/chat', { method: 'POST', headers: { ...authorized, Origin: 'https://demo.test' } }), configured)).toBeNull();
    expect(await authorizeDemo(new Request('http://localhost:3039/api/documents', { method: 'POST', headers: { ...authorized, Host: '127.0.0.1:3039', Origin: 'http://127.0.0.1:3039' } }), configured)).toBeNull();
    expect(await authorizeDemo(new Request('http://localhost:3039/api/documents', { method: 'POST', headers: { ...authorized, Host: '127.0.0.1:3039', Origin: 'http://localhost:3039' } }), configured)).toBe(403);
  });
  it('preserves unconfigured local development', async () => {
    expect(await authorizeDemo(new Request('http://localhost/api/chat'), { NODE_ENV: 'development' })).toBeNull();
  });
  it('protects all data surfaces before checking provider configuration', async () => {
    vi.stubGlobal('crypto', webcrypto);
    for (const [name, value] of Object.entries(configured)) vi.stubEnv(name, value);
    for (const path of ['/', '/api/documents', '/api/chat', '/api/analytics', '/api/conversations', '/api/collections', '/api/health/readiness']) {
      const response = await proxy(nextRequest(`https://demo.test${path}`));
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain('Basic');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect((await proxy(nextRequest('https://demo.test/api/health'))).status).toBe(200);
  });
  it('returns actionable configuration names without secret values after authentication', async () => {
    vi.stubGlobal('crypto', webcrypto);
    for (const [name, value] of Object.entries(configured)) vi.stubEnv(name, value);
    vi.stubEnv('DATABASE_URL', 'synthetic-invalid-secret-url');
    const response = await proxy(nextRequest('https://demo.test/api/documents', { headers: authorized }));
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).toContain('DATABASE_URL');
    expect(body).not.toContain('synthetic-invalid-secret-url');
  });
});

describe('configuration diagnostics', () => {
  it('requires OpenAI embeddings and PostgreSQL without returning input values', () => {
    expect(configurationIssues({ ...runtimeConfig, DATABASE_URL: 'https://invalid.test' })).toContain('DATABASE_URL');
    expect(configurationIssues({ ...runtimeConfig, OPENAI_API_KEY: '' })).toContain('OPENAI_API_KEY');
  });
  it('requires only the selected generation provider', () => {
    expect(configurationIssues({ ...runtimeConfig, AI_PROVIDER: 'anthropic', GROQ_API_KEY: '', ANTHROPIC_API_KEY: 'synthetic' })).toEqual([]);
    expect(configurationIssues({ ...runtimeConfig, AI_PROVIDER: 'anthropic' })).toContain('ANTHROPIC_API_KEY');
    expect(configurationIssues(runtimeConfig)).toEqual([]);
  });
});
