import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HyDEExpander } from '../src/hyde';
import type { Result } from '@nimbus/config';

// Mock Groq so no real API calls are made
vi.mock('groq-sdk', () => {
  const mockCreate = vi.fn();
  return {
    default: vi.fn().mockImplementation(() => ({
      chat: { completions: { create: mockCreate } },
    })),
    __mockCreate: mockCreate,
  };
});

async function getGroqMock() {
  const mod = await import('groq-sdk');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (mod as any).__mockCreate as ReturnType<typeof vi.fn>;
}

// Stub embedder — returns a fixed 3-dim vector for test simplicity
function makeEmbedder(vector = [0.1, 0.2, 0.3]) {
  return {
    embed: vi.fn().mockResolvedValue({ ok: true, value: vector } satisfies Result<number[]>),
    embedBatch: vi.fn().mockResolvedValue({ ok: true, value: [vector] } satisfies Result<number[][]>),
  };
}

describe('HyDEExpander', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('calls Groq to generate a hypothetical answer and embeds it', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'The acquisition poses three key risks.' } }],
    });
    const embedder = makeEmbedder();

    const expander = new HyDEExpander({}, embedder);
    const result = await expander.expand('What are the acquisition risks?');

    expect(result.ok).toBe(true);
    // Groq was called to generate a hypothesis
    expect(mockCreate).toHaveBeenCalledOnce();
    // The hypothesis text was embedded (not the original query)
    expect(embedder.embed).toHaveBeenCalledWith('The acquisition poses three key risks.');
  });

  it('returns the embedding vector on success', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'Hypothetical answer text.' } }],
    });
    const vec = [0.5, 0.6, 0.7];
    const embedder = makeEmbedder(vec);

    const expander = new HyDEExpander({}, embedder);
    const result = await expander.expand('test query');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(vec);
  });

  it('returns error when Groq call fails', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockRejectedValueOnce(new Error('rate limit'));
    const embedder = makeEmbedder();

    const expander = new HyDEExpander({}, embedder);
    const result = await expander.expand('test query');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('HYDE_GENERATION_ERROR');
  });

  it('returns error when embed call fails', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'Hypothetical.' } }],
    });
    const embedder = {
      embed: vi.fn().mockResolvedValue({ ok: false, error: { code: 'EMBED_ERROR', message: 'fail' } }),
      embedBatch: vi.fn(),
    };

    const expander = new HyDEExpander({}, embedder);
    const result = await expander.expand('test query');

    expect(result.ok).toBe(false);
  });

  it('averages embeddings when numHypotheses > 1', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'Hypothesis one.\n---\nHypothesis two.' } }],
    });
    const embedder = {
      embed: vi.fn(),
      embedBatch: vi.fn().mockResolvedValue({
        ok: true,
        value: [[1, 0, 0], [0, 1, 0]],
      }),
    };

    const expander = new HyDEExpander({ numHypotheses: 2 }, embedder);
    const result = await expander.expand('test query');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Average of [1,0,0] and [0,1,0] = [0.5, 0.5, 0]
    expect(result.value[0]).toBeCloseTo(0.5);
    expect(result.value[1]).toBeCloseTo(0.5);
    expect(result.value[2]).toBeCloseTo(0);
    // embedBatch used (not embed) for multi-hypothesis
    expect(embedder.embedBatch).toHaveBeenCalledOnce();
    expect(embedder.embed).not.toHaveBeenCalled();
  });
});
