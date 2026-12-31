import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchJson } from '../frontend-request.ts';

test('reads the real response body without caching', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/documents');
    assert.equal(options.cache, 'no-store');
    return Response.json({ documents: [] });
  });
  assert.deepEqual(await fetchJson('/api/documents'), { documents: [] });
});

test('HTTP failures reject instead of becoming empty data', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Unavailable', { status: 503 }));
  await assert.rejects(fetchJson('/api/documents'), /503/);
});

test('invalid JSON and network failures reject', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response('not JSON'));
  await assert.rejects(fetchJson('/api/conversations'), SyntaxError);
  mock.mock.mockImplementation(async () => { throw new TypeError('Network unavailable'); });
  await assert.rejects(fetchJson('/api/conversations'), /Network unavailable/);
});

function waitForAbort(_url, { signal }) {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) reject(new DOMException('Aborted', 'AbortError'));
    else signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  });
}

test('caller cancellation stops a pending history request', async (t) => {
  t.mock.method(globalThis, 'fetch', waitForAbort);
  const controller = new AbortController();
  const pending = fetchJson('/api/conversations/old', controller.signal);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});

test('hung requests time out so the UI can offer retry', async (t) => {
  t.mock.method(globalThis, 'fetch', waitForAbort);
  await assert.rejects(fetchJson('/api/analytics', undefined, 5), { name: 'AbortError' });
});
