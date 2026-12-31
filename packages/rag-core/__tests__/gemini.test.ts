import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiEmbedder, normalizeGeminiVector } from '../src/gemini';
const vector = () => [3, 4, ...Array(1534).fill(0)];
afterEach(() => { vi.unstubAllGlobals(); });
describe('Gemini embeddings', () => {
  it('normalizes valid vectors and rejects malformed/zero/nonfinite data', () => {
    expect(normalizeGeminiVector(vector()).slice(0, 2)).toEqual([0.6, 0.8]);
    for (const value of [[], Array(1536).fill(0), Array(1536).fill(NaN), Array(1536).fill('1')]) expect(() => normalizeGeminiVector(value)).toThrow();
  });
  it('sends query task type and a bounded abort signal', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ embedding: { values: vector() } })); vi.stubGlobal('fetch', fetcher);
    expect((await new GeminiEmbedder().embed('query')).ok).toBe(true);
    const init = fetcher.mock.calls[0]![1]; expect(JSON.parse(init.body).taskType).toBe('RETRIEVAL_QUERY'); expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it('batches documents by ten preserving order', async () => {
    const fetcher = vi.fn(async (_url, init) => { const body=JSON.parse(init.body); expect(body.requests.every((r: {taskType: string}) => r.taskType==='RETRIEVAL_DOCUMENT')).toBe(true); return Response.json({embeddings:body.requests.map(() => ({values:vector()}))}); }); vi.stubGlobal('fetch', fetcher);
    const result = await new GeminiEmbedder().embedBatch(Array(11).fill('document'));
    expect(result.ok && result.value.length).toBe(11); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('refuses oversized retry delays and expired deadlines', async () => {
    const fetcher=vi.fn().mockResolvedValue(new Response('',{status:429,headers:{'retry-after':'60'}})); vi.stubGlobal('fetch',fetcher);
    expect((await new GeminiEmbedder().embed('query')).ok).toBe(false); expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await new GeminiEmbedder(Date.now()-1).embed('query')).ok).toBe(false); expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('rejects missing batch results', async () => {
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json({embeddings:[]})));
    expect((await new GeminiEmbedder().embedBatch(['one'])).ok).toBe(false);
  });
});
