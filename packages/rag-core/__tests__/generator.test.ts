import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GroqGenerator, AnthropicGenerator } from '../src/generator';
import type { RetrievedChunk, ConversationMessage } from '@nimbus/config';

// ── Mock groq-sdk ────────────────────────────────────────────────────────────
vi.mock('groq-sdk', () => {
  const mockCreate = vi.fn();
  return {
    default: vi.fn().mockImplementation(() => ({
      chat: { completions: { create: mockCreate } },
    })),
    __mockCreate: mockCreate,
  };
});

// ── Mock @anthropic-ai/sdk ───────────────────────────────────────────────────
vi.mock('@anthropic-ai/sdk', () => {
  const mockMessagesCreate = vi.fn();
  return {
    default: vi.fn().mockImplementation(() => ({
      messages: { create: mockMessagesCreate },
    })),
    __mockMessagesCreate: mockMessagesCreate,
  };
});

async function getGroqMock() {
  const mod = await import('groq-sdk');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (mod as any).__mockCreate as ReturnType<typeof vi.fn>;
}

async function getAnthropicMock() {
  const mod = await import('@anthropic-ai/sdk');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (mod as any).__mockMessagesCreate as ReturnType<typeof vi.fn>;
}

function makeChunk(content: string): RetrievedChunk {
  return { id: 'c1', documentId: 'd1', content, chunkIndex: 0, score: 0.9 };
}

/** Build async iterable simulating a Groq streaming response */
function makeGroqStream(texts: string[]) {
  return {
    [Symbol.asyncIterator]: async function* () {
      for (const text of texts) {
        yield { choices: [{ delta: { content: text } }] };
      }
    },
  };
}

/** Build async iterable simulating Anthropic content_block_delta events */
function makeAnthropicStream(texts: string[]) {
  return {
    [Symbol.asyncIterator]: async function* () {
      for (const text of texts) {
        yield { type: 'content_block_delta', delta: { type: 'text_delta', text } };
      }
      // Anthropic also emits other event types; ensure they're ignored gracefully
      yield { type: 'message_delta', delta: { stop_reason: 'end_turn' } };
    },
  };
}

async function readStream(stream: ReadableStream): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const parts: string[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(decoder.decode(value));
  }
  return parts.join('');
}

// ── GroqGenerator ────────────────────────────────────────────────────────────

describe('GroqGenerator', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('generate() returns Result<ReadableStream> with ok: true on success', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce(makeGroqStream(['Hello', ' world']));

    const generator = new GroqGenerator();
    const result = await generator.generate('test query', [makeChunk('some context')]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toBeInstanceOf(ReadableStream);
  });

  it('generate() streams SSE-formatted tokens ending with [DONE]', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce(makeGroqStream(['Hi', '!']));

    const generator = new GroqGenerator();
    const result = await generator.generate('query', [makeChunk('context')]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const output = await readStream(result.value);
    expect(output).toContain('data: {"type":"delta","text":"Hi"}\n\n');
    expect(output).toContain('data: {"type":"delta","text":"!"}\n\n');
    expect(output).not.toContain('data: {"type":"done"}\n\n');
  });

  it('generate() returns Result.error when Groq API throws', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockRejectedValueOnce(new Error('API key invalid'));

    const generator = new GroqGenerator();
    const result = await generator.generate('query', [makeChunk('context')]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('GENERATOR_API_ERROR');
  });

  it('generate() injects history as structured messages array', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce(makeGroqStream(['Answered']));

    const history: ConversationMessage[] = [
      { role: 'user', content: 'prior question' },
      { role: 'assistant', content: 'prior answer' },
    ];

    const generator = new GroqGenerator();
    await generator.generate('follow-up', [makeChunk('context')], { history });

    expect(mockCreate).toHaveBeenCalledOnce();
    const callArgs = mockCreate.mock.calls[0]![0] as { messages: Array<{ role: string; content: string }> };
    const roles = callArgs.messages.map((m) => m.role);

    // system (RAG context) → user (prior) → assistant (prior) → user (current)
    expect(roles).toEqual(['system', 'user', 'assistant', 'user']);
    expect(callArgs.messages[3]?.content).toBe('follow-up');
  });

  it('generate() without history sends system + user only', async () => {
    const mockCreate = await getGroqMock();
    mockCreate.mockResolvedValueOnce(makeGroqStream(['Done']));

    await new GroqGenerator().generate('new question', [makeChunk('ctx')]);

    const callArgs = mockCreate.mock.calls[0]![0] as { messages: Array<{ role: string }> };
    expect(callArgs.messages.map((m) => m.role)).toEqual(['system', 'user']);
  });
});

// ── AnthropicGenerator ───────────────────────────────────────────────────────

describe('AnthropicGenerator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env['ANTHROPIC_API_KEY'] = 'test-key';
  });

  it('generate() returns Result<ReadableStream> with ok: true on success', async () => {
    const mockCreate = await getAnthropicMock();
    mockCreate.mockResolvedValueOnce(makeAnthropicStream(['Hello', ' Claude']));

    const generator = new AnthropicGenerator();
    const result = await generator.generate('test query', [makeChunk('context')]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toBeInstanceOf(ReadableStream);
  });

  it('generate() streams SSE-formatted tokens ending with [DONE]', async () => {
    const mockCreate = await getAnthropicMock();
    mockCreate.mockResolvedValueOnce(makeAnthropicStream(['Hi', '!']));

    const generator = new AnthropicGenerator();
    const result = await generator.generate('query', [makeChunk('ctx')]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const output = await readStream(result.value);
    expect(output).toContain('data: {"type":"delta","text":"Hi"}\n\n');
    expect(output).toContain('data: {"type":"delta","text":"!"}\n\n');
    expect(output).not.toContain('data: {"type":"done"}\n\n');
  });

  it('generate() ignores non-text-delta Anthropic events', async () => {
    const mockCreate = await getAnthropicMock();
    mockCreate.mockResolvedValueOnce(makeAnthropicStream(['Token']));

    const result = await new AnthropicGenerator().generate('q', [makeChunk('c')]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const output = await readStream(result.value);
    // message_delta event from mock should not appear in output
    expect(output).not.toContain('message_delta');
    expect(output).toContain('data: {"type":"delta","text":"Token"}\n\n');
  });

  it('generate() passes system prompt as top-level param, not in messages array', async () => {
    const mockCreate = await getAnthropicMock();
    mockCreate.mockResolvedValueOnce(makeAnthropicStream(['OK']));

    await new AnthropicGenerator().generate('q', [makeChunk('c')]);

    expect(mockCreate).toHaveBeenCalledOnce();
    const callArgs = mockCreate.mock.calls[0]![0] as {
      system: string;
      messages: Array<{ role: string }>;
    };

    // system must be a top-level string, not in messages array
    expect(typeof callArgs.system).toBe('string');
    expect(callArgs.system).toContain('CONTEXT:');
    // messages array contains only user/assistant turns (no system role)
    const roles = callArgs.messages.map((m) => m.role);
    expect(roles).not.toContain('system');
    expect(roles[roles.length - 1]).toBe('user');
  });

  it('generate() injects history before current query', async () => {
    const mockCreate = await getAnthropicMock();
    mockCreate.mockResolvedValueOnce(makeAnthropicStream(['Answer']));

    const history: ConversationMessage[] = [
      { role: 'user', content: 'prior question' },
      { role: 'assistant', content: 'prior answer' },
    ];

    await new AnthropicGenerator().generate('follow-up', [makeChunk('c')], { history });

    const callArgs = mockCreate.mock.calls[0]![0] as { messages: Array<{ role: string; content: string }> };
    expect(callArgs.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(callArgs.messages[2]?.content).toBe('follow-up');
  });

  it('generate() returns error when ANTHROPIC_API_KEY is missing', async () => {
    delete process.env['ANTHROPIC_API_KEY'];

    const generator = new AnthropicGenerator();
    const result = await generator.generate('q', [makeChunk('c')]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('GENERATOR_MISSING_KEY');
  });

  it('generate() returns Result.error when Anthropic API throws', async () => {
    const mockCreate = await getAnthropicMock();
    mockCreate.mockRejectedValueOnce(new Error('rate limit'));

    const generator = new AnthropicGenerator();
    const result = await generator.generate('q', [makeChunk('c')]);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('GENERATOR_API_ERROR');
  });
});
