import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryDecomposer } from '../src/decomposer';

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

describe('QueryDecomposer', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('returns parsed sub-queries from a JSON array response', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: '["What was Q3 revenue?", "What was Q4 revenue?", "What drove the change?"]' } }],
    });

    const decomposer = new QueryDecomposer();
    const result = await decomposer.decompose('Compare Q3 and Q4 revenue and explain the drivers');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.subQueries).toHaveLength(3);
    expect(result.value.subQueries[0]).toBe('What was Q3 revenue?');
    expect(result.value.originalQuery).toBe('Compare Q3 and Q4 revenue and explain the drivers');
  });

  it('returns single-element array for simple queries (LLM says no decomposition needed)', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: '["What is the company revenue?"]' } }],
    });

    const decomposer = new QueryDecomposer();
    const result = await decomposer.decompose('What is the company revenue?');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.subQueries).toHaveLength(1);
  });

  it('falls back to original query on API failure (non-fatal)', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockRejectedValueOnce(new Error('rate limit'));

    const decomposer = new QueryDecomposer();
    const result = await decomposer.decompose('test query');

    expect(result.ok).toBe(true);  // always ok — fallback
    if (!result.ok) return;
    expect(result.value.subQueries).toEqual(['test query']);
  });

  it('falls back to original query on malformed JSON response', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'not json at all' } }],
    });

    const decomposer = new QueryDecomposer();
    const result = await decomposer.decompose('test query');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.subQueries).toEqual(['test query']);
  });

  it('strips markdown code fences from model response', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: '```json\n["What is A?", "What is B?"]\n```' } }],
    });

    const decomposer = new QueryDecomposer();
    const result = await decomposer.decompose('What is A and B?');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.subQueries).toHaveLength(2);
    expect(result.value.subQueries[0]).toBe('What is A?');
  });

  it('caps sub-queries at 4 even if LLM returns more', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: '["a", "b", "c", "d", "e", "f"]' } }],
    });

    const decomposer = new QueryDecomposer();
    const result = await decomposer.decompose('very complex multi-part question');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.subQueries.length).toBeLessThanOrEqual(4);
  });
});
