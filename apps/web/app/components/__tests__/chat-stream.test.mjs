import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatStreamParser, conversationMarkdown, uploadMime } from '../chat-stream.ts';

const source = { documentId: 'doc-1', filename: 'Resume.md', chunkIndex: 2, score: 0.78 };

test('preserves text, Unicode and citations across every byte boundary, including citations after DONE', () => {
  const bytes = new TextEncoder().encode(`data: Hello 👋\n\ndata: {not metadata}\n\ndata: [DONE]\n\ndata: ${JSON.stringify({ _type: 'citations', sources: [source] })}\n\n`);
  for (let split = 0; split <= bytes.length; split++) {
    const decoder = new TextDecoder();
    const parser = new ChatStreamParser();
    const events = [...parser.feed(decoder.decode(bytes.slice(0, split), { stream: true })), ...parser.feed(decoder.decode(bytes.slice(split), { stream: true })), ...parser.feed(decoder.decode(), true)];
    assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'Hello 👋{not metadata}');
    assert.deepEqual(events.find((e) => e.type === 'citations').sources, [source]);
    assert.equal(parser.done, true);
  }
});

test('preserves multiline tokens and ordinary JSON; consumes a final frame without delimiter', () => {
  const parser = new ChatStreamParser();
  assert.deepEqual(parser.feed('data: first\nsecond\n\ndata: {"value":1}\n\ndata: [DONE]', true), [
    { type: 'text', text: 'first\nsecond' }, { type: 'text', text: '{"value":1}' },
  ]);
  assert.equal(parser.done, true);
});

test('marks an EOF without DONE as incomplete and filters malformed citation entries', () => {
  const parser = new ChatStreamParser();
  assert.deepEqual(parser.feed(`data: ${JSON.stringify({ _type: 'citations', sources: [null, {}, source] })}\r\n\r\n`, true), [{ type: 'citations', sources: [source] }]);
  assert.equal(parser.done, false);
});

test('normalizes common browser MIME gaps and rejects empty, oversized or unsupported files', () => {
  assert.equal(uploadMime({ name: 'RESUME.MD', type: '', size: 10 }), 'text/markdown');
  assert.equal(uploadMime({ name: 'resume.pdf', type: 'application/octet-stream', size: 10 * 1024 * 1024 }), 'application/pdf');
  assert.equal(uploadMime({ name: 'notes.txt', type: 'text/plain', size: 1 }), 'text/plain');
  for (const file of [{ name: 'x.md', size: 0 }, { name: 'x.md', size: 10 * 1024 * 1024 + 1 }, { name: 'x.exe', size: 1 }]) {
    assert.throws(() => uploadMime({ ...file, type: '' }));
  }
});

test('exports actual turns, supplied sources, and interruption notices without confidence claims', () => {
  const result = conversationMarkdown([{ role: 'user', content: 'Question' }, { role: 'assistant', content: 'Partial answer', citations: [source], error: 'Connection lost' }]);
  assert.match(result, /## You\n\nQuestion/);
  assert.match(result, /## Nimbus\n\nPartial answer/);
  assert.match(result, /Response incomplete: Connection lost/);
  assert.match(result, /Resume.md \(chunk 3\)/);
  assert.doesNotMatch(result, /78%/);
  assert.equal(conversationMarkdown([]), '# Nimbus conversation\n\n\n');
});


test('keeps blank lines and whitespace-only tokens from the existing raw SSE protocol', () => {
  const parser = new ChatStreamParser();
  const events = [];
  for (const character of 'data: paragraph\n\ndata: \n\n\n\ndata: next\n\ndata: [DONE]\n\n') events.push(...parser.feed(character));
  events.push(...parser.feed('', true));
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), 'paragraph\n\nnext');
  assert.equal(parser.done, true);
});
