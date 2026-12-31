/** Offline production HTTP check. Starts only loopback servers with synthetic credentials.
 * Requires pnpm build first. Does not inherit database/provider environment variables.
 */
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';

const children = [];
const password = 'synthetic-password-for-tests-only';
const authorization = `Basic ${Buffer.from(`demo:${password}`).toString('base64')}`;

async function start(port, settings = {}) {
  const child = spawn(process.execPath, [
    'apps/web/node_modules/next/dist/bin/next', 'start', 'apps/web',
    '--hostname', '127.0.0.1', '--port', String(port),
  ], { cwd: process.cwd(), env: { PATH: process.env.PATH, NODE_ENV: 'production', ...settings }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  // Server output is retained only to diagnose startup; never inherited credentials.
  let output = '';
  child.stdout.on('data', data => { output += data.toString(); });
  child.stderr.on('data', data => { output += data.toString(); });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Local server failed: ${output}`);
    try { if ((await fetch(`${base}/api/health`)).status === 200) return base; } catch { /* not yet listening */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Local server startup timed out');
}

try {
  const closed = await start(3107);
  const publicHealth = await fetch(`${closed}/api/health`);
  assert.deepEqual(await publicHealth.json(), { status: 'alive' });
  for (const path of ['/', '/api/documents', '/api/chat', '/api/health/readiness']) {
    assert.equal((await fetch(`${closed}${path}`)).status, 503, `unconfigured ${path}`);
  }
  console.log('PASS: public liveness and production fail-closed without demo settings');
  const configured = await start(3108, { NIMBUS_DEMO_USER: 'demo', NIMBUS_DEMO_PASSWORD: password });
  for (const path of ['/', '/api/documents', '/api/documents/invented', '/api/conversations', '/api/collections', '/api/analytics', '/api/chat', '/api/health/readiness']) {
    const response = await fetch(`${configured}${path}`);
    assert.equal(response.status, 401, `anonymous ${path}`);
    assert.match(response.headers.get('www-authenticate'), /Basic/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  console.log('PASS: anonymous page, document, conversation, collection, analytics, chat and readiness requests rejected');
  const notReady = await fetch(`${configured}/api/health/readiness`, { headers: { authorization } });
  assert.equal(notReady.status, 503);
  const readiness = await notReady.json();
  assert.equal(readiness.database, 'not_checked');
  assert.equal(readiness.provider, 'not_probed');
  assert.ok(readiness.issues.includes('DATABASE_URL'));
  const blocked = await fetch(`${configured}/api/chat`, {
    method: 'POST', headers: { authorization, origin: 'https://invented-cross-origin.test' }, body: '{}',
  });
  assert.equal(blocked.status, 403);
  const sameOrigin = await fetch(`${configured}/api/chat`, {
    method: 'POST', headers: { authorization, origin: configured }, body: '{}',
  });
  assert.notEqual(sameOrigin.status, 403);
  const api = await fetch(`${configured}/api/documents`, { headers: { authorization } });
  assert.equal(api.status, 503);
  assert.equal((await api.json()).code, 'CONFIGURATION_REQUIRED');
  console.log('PASS: authenticated redacted config/readiness errors and cross-origin write rejection; no DB/provider configured');
} finally {
  await Promise.all(children.map(async child => {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited;
    }
  }));
}
