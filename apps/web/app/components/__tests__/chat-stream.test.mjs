import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatStreamParser, conversationMarkdown, uploadMime } from '../chat-stream.ts';
const source = { documentId: 'doc-1', filename: 'Resume.md', chunkIndex: 2, score: 0.78 };
const frame = value => 'data: ' + JSON.stringify(value) + '\n\n';

test('round trips protocol-shaped multiline JSON Unicode and whitespace at every byte boundary', () => {
  const text = 'first\nsecond\n\ndata: [DONE]\n{"value":1} 🪁  ';
  const bytes = new TextEncoder().encode(frame({type:'delta', text}) + frame({type:'citations',sources:[source]}) + frame({type:'done'}));
  for (let split=0; split<=bytes.length; split++) {
    const parser=new ChatStreamParser(), decoder=new TextDecoder();
    const events=[...parser.feed(decoder.decode(bytes.slice(0,split),{stream:true})),...parser.feed(decoder.decode(bytes.slice(split),{stream:true})),...parser.feed(decoder.decode(),true)];
    assert.equal(events.filter(e=>e.type==='text').map(e=>e.text).join(''),text);
    assert.deepEqual(events.find(e=>e.type==='citations').sources,[source]);
    assert.equal(parser.done,true);
  }
});

test('errors are terminal and provider payloads remain private', () => {
  const parser=new ChatStreamParser();
  const events=parser.feed(frame({type:'delta',text:'partial'})+frame({type:'error',code:'SECRET',message:'PRIVATE'})+frame({type:'done'}),true);
  assert.equal(parser.done,false);
  assert.equal(events[0].text,'partial');
  assert.match(events[1].message,/interrupted/);
  assert.doesNotMatch(JSON.stringify(events),/SECRET|PRIVATE/);
});

test('clean EOF and truncated completion do not imply success', () => {
  for(const tail of ['', 'data: {"type":"done"}']) {
    const parser=new ChatStreamParser();
    parser.feed(frame({type:'delta',text:'partial'})+tail,true);
    assert.equal(parser.done,false);
  }
});

test('malformed frames fail closed and malformed source entries are filtered', () => {
  const parser=new ChatStreamParser();
  assert.deepEqual(parser.feed(frame({type:'citations',sources:[null,{},source]})),[{type:'citations',sources:[source]}]);
  assert.equal(parser.feed('data: not-json\n\n')[0].type,'error');
  parser.feed(frame({type:'done'}));
  assert.equal(parser.done,false);
});

test('terminal completion ignores later data; CRLF is supported', () => {
  const parser=new ChatStreamParser();
  const events=parser.feed((frame({type:'delta',text:'hello'})+frame({type:'done'})+frame({type:'delta',text:'late'})).replaceAll('\n','\r\n'),true);
  assert.deepEqual(events,[{type:'text',text:'hello'}]);
  assert.equal(parser.done,true);
});

test('normalizes common browser MIME gaps and rejects empty, oversized or unsupported files', () => {
  assert.equal(uploadMime({ name: 'RESUME.MD', type: '', size: 10 }), 'text/markdown');
  assert.equal(uploadMime({ name: 'resume.pdf', type: 'application/octet-stream', size: 4 * 1024 * 1024 }), 'application/pdf');
  assert.equal(uploadMime({ name: 'notes.txt', type: 'text/plain', size: 1 }), 'text/plain');
  for (const file of [{ name: 'x.md', size: 0 }, { name: 'x.md', size: 4 * 1024 * 1024 + 1 }, { name: 'x.exe', size: 1 }]) {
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
