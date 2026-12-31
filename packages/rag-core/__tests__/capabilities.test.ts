import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../../../apps/web/app/api/capabilities/route';
afterEach(() => { vi.unstubAllEnvs(); });
describe('safe runtime capabilities', () => {
  it('exposes Gemini modes without provider credentials or unsupported features', async () => {
    vi.stubEnv('AI_PROVIDER', 'gemini');
    vi.stubEnv('GEMINI_API_KEY', 'private-synthetic-provider-key');
    vi.stubEnv('GROQ_API_KEY', 'private-synthetic-other-key');
    const response = await GET();
    const body = await response.json();
    expect(body.provider).toBe('gemini');
    expect(body.embeddingDimensions).toBe(1536);
    expect(body.features).toEqual({ hyde: false, decomposition: false, parentChild: false, evaluation: false });
    expect(JSON.stringify(body)).not.toContain('private-synthetic');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
  it('enables only available Groq-backed optional modes', async () => {
    vi.stubEnv('AI_PROVIDER', 'anthropic');
    vi.stubEnv('GROQ_API_KEY', '');
    expect((await (await GET()).json()).features.hyde).toBe(false);
    vi.stubEnv('GROQ_API_KEY', 'synthetic');
    const body = await (await GET()).json();
    expect(body.features).toEqual({ hyde: true, decomposition: true, parentChild: false, evaluation: true });
  });
});
