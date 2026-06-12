import { describe, it, expect, vi, beforeEach } from 'vitest';
import { OpenAIEmbedder } from '../src/embedder';
import { EMBEDDING_DIM } from '@nimbus/config';

// Mock the OpenAI SDK so no real API calls are made in unit tests.
// [INTERVIEW ANCHOR] Mocking at the SDK boundary (not the network) keeps tests
// fast, deterministic, and free — no API credits consumed in CI.
vi.mock('openai', () => {
  const mockCreate = vi.fn();
  return {
    default: vi.fn().mockImplementation(() => ({
      embeddings: { create: mockCreate },
    })),
    __mockCreate: mockCreate,
  };
});

function makeEmbeddingResponse(vectors: number[][]) {
  return {
    data: vectors.map((embedding, index) => ({ embedding, index })),
    model: 'text-embedding-3-small',
    usage: { prompt_tokens: 10, total_tokens: 10 },
  };
}

function makeUnitVector(dim: number): number[] {
  // First basis vector: [1, 0, 0, ...] — already L2-normalised
  return Array.from({ length: dim }, (_, i) => (i === 0 ? 1 : 0));
}

async function getMockCreate() {
  const mod = await import('openai');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (mod as any).__mockCreate as ReturnType<typeof vi.fn>;
}

describe('OpenAIEmbedder', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('embed() returns Result<number[]> with ok: true on success', async () => {
    const mockCreate = await getMockCreate();
    const vector = makeUnitVector(EMBEDDING_DIM);
    mockCreate.mockResolvedValueOnce(makeEmbeddingResponse([vector]));

    const embedder = new OpenAIEmbedder();
    const result = await embedder.embed('hello world');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(EMBEDDING_DIM);
  });

  it('embed() returns an L2-normalised vector (magnitude ≈ 1.0)', async () => {
    const mockCreate = await getMockCreate();
    // Raw unnormalised vector — embedder must normalise it
    const rawVector = Array.from({ length: EMBEDDING_DIM }, (_, i) => i + 1);
    mockCreate.mockResolvedValueOnce(makeEmbeddingResponse([rawVector]));

    const embedder = new OpenAIEmbedder();
    const result = await embedder.embed('normalisation test');

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const magnitude = Math.sqrt(result.value.reduce((s, v) => s + v * v, 0));
    expect(magnitude).toBeCloseTo(1.0, 5);
  });

  it('embed() returns Result with ok: false when OpenAI throws', async () => {
    const mockCreate = await getMockCreate();
    mockCreate.mockRejectedValueOnce(new Error('API key invalid'));

    const embedder = new OpenAIEmbedder();
    const result = await embedder.embed('trigger error');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('EMBEDDER_API_ERROR');
  });

  it('embed() returns error for empty input without calling the API', async () => {
    const mockCreate = await getMockCreate();
    const embedder = new OpenAIEmbedder();
    const result = await embedder.embed('');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('EMBEDDER_EMPTY_INPUT');
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('embedBatch() returns Result<number[][]> with one vector per input', async () => {
    const mockCreate = await getMockCreate();
    const texts = ['alpha', 'beta', 'gamma'];
    const vectors = texts.map((_, i) =>
      Array.from({ length: EMBEDDING_DIM }, (__, j) => (j === i ? 1 : 0)),
    );
    mockCreate.mockResolvedValueOnce(makeEmbeddingResponse(vectors));

    const embedder = new OpenAIEmbedder();
    const result = await embedder.embedBatch(texts);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(texts.length);
    result.value.forEach((v) => expect(v).toHaveLength(EMBEDDING_DIM));
  });

  it('embedBatch() returns empty array for empty input without calling the API', async () => {
    const mockCreate = await getMockCreate();
    const embedder = new OpenAIEmbedder();
    const result = await embedder.embedBatch([]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(0);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('embedBatch() returns error when API throws', async () => {
    const mockCreate = await getMockCreate();
    mockCreate.mockRejectedValueOnce(new Error('rate limit'));

    const embedder = new OpenAIEmbedder();
    const result = await embedder.embedBatch(['a', 'b']);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('EMBEDDER_API_ERROR');
  });
});
