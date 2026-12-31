import { describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ groq: vi.fn(), anthropic: vi.fn(), gemini: vi.fn() }));
vi.mock('groq-sdk', () => ({ default: class { chat = { completions: { create: mocks.groq } }; } }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create: mocks.anthropic }; } }));
vi.mock('openai', () => ({ default: class { chat = { completions: { create: mocks.gemini } }; } }));
import { GroqGenerator, AnthropicGenerator } from '../src/generator';
import { GeminiGenerator } from '../src/gemini';

describe('provider stream cancellation', () => {
  it.each([
    ['Groq', () => new GroqGenerator(), mocks.groq],
    ['Anthropic', () => new AnthropicGenerator(), mocks.anthropic],
    ['Gemini', () => new GeminiGenerator(), mocks.gemini],
  ] as const)('%s aborts a provider blocked awaiting its next event', async (_name, factory, create) => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'synthetic');
    let release!: (result: IteratorResult<never>) => void;
    const pending = new Promise<IteratorResult<never>>(resolve => { release = resolve; });
    const abort = vi.fn(() => release({ done: true, value: undefined }));
    create.mockResolvedValue({ controller: { abort }, [Symbol.asyncIterator]: () => ({ next: () => pending }) });
    try {
      const result = await factory().generate('invented question', []);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Expected stream');
      const cancelled = result.value.cancel();
      // The provider has not produced an event. Cancellation must reach its SDK
      // before that awaited event, rather than depending on provider progress.
      expect(abort).toHaveBeenCalledOnce();
      await cancelled;
    } finally { release({ done: true, value: undefined }); vi.unstubAllEnvs(); }
  });
});
