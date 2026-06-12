import { describe, it, expect, vi, beforeEach } from 'vitest';
import { LLMEvaluator } from '../src/evaluator';
import type { RetrievedChunk } from '@nimbus/config';

vi.mock('groq-sdk', () => {
  const mockCreate = vi.fn();
  return {
    default: vi.fn().mockImplementation(() => ({
      chat: { completions: { create: mockCreate } },
    })),
    __mockCreate: mockCreate,
  };
});

async function getMockCreate() {
  const mod = await import('groq-sdk');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (mod as any).__mockCreate as ReturnType<typeof vi.fn>;
}

function makeChunk(content: string): RetrievedChunk {
  return { id: 'c1', documentId: 'd1', content, chunkIndex: 0, score: 0.9 };
}

describe('LLMEvaluator', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('returns parsed faithfulness and relevance scores', async () => {
    const mockCreate = await getMockCreate();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: '{"faithfulness": 0.9, "relevance": 0.8}' } }],
    });

    const evaluator = new LLMEvaluator();
    const scores = await evaluator.evaluate('test question', 'test answer', [makeChunk('context')]);

    expect(scores.faithfulness).toBeCloseTo(0.9);
    expect(scores.relevance).toBeCloseTo(0.8);
  });

  it('clamps scores to [0, 1] range', async () => {
    const mockCreate = await getMockCreate();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: '{"faithfulness": 1.5, "relevance": -0.2}' } }],
    });

    const evaluator = new LLMEvaluator();
    const scores = await evaluator.evaluate('q', 'a', [makeChunk('ctx')]);

    expect(scores.faithfulness).toBe(1);
    expect(scores.relevance).toBe(0);
  });

  it('returns -1 sentinel on API failure (non-fatal)', async () => {
    const mockCreate = await getMockCreate();
    mockCreate.mockRejectedValueOnce(new Error('rate limit'));

    const evaluator = new LLMEvaluator();
    const scores = await evaluator.evaluate('q', 'a', [makeChunk('ctx')]);

    expect(scores.faithfulness).toBe(-1);
    expect(scores.relevance).toBe(-1);
  });

  it('returns -1 sentinel on malformed JSON response', async () => {
    const mockCreate = await getMockCreate();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: 'not valid json' } }],
    });

    const evaluator = new LLMEvaluator();
    const scores = await evaluator.evaluate('q', 'a', [makeChunk('ctx')]);

    expect(scores.faithfulness).toBe(-1);
    expect(scores.relevance).toBe(-1);
  });

  it('strips markdown code fences from model response', async () => {
    const mockCreate = await getMockCreate();
    mockCreate.mockResolvedValueOnce({
      choices: [{ message: { content: '```json\n{"faithfulness": 0.7, "relevance": 0.6}\n```' } }],
    });

    const evaluator = new LLMEvaluator();
    const scores = await evaluator.evaluate('q', 'a', [makeChunk('ctx')]);

    expect(scores.faithfulness).toBeCloseTo(0.7);
    expect(scores.relevance).toBeCloseTo(0.6);
  });
});
