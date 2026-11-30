import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sealAccountKey } from '../lib/account-key.mjs';
import { createProjectWorker } from '../project-worker.mjs';

test('only the active personal credential can reach OpenAI', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'worker-key-'));
  const originalFile = process.env.WFC_ACCOUNT_KEY_FILE;
  process.env.WFC_ACCOUNT_KEY_FILE = join(dir, 'master');
  await writeFile(process.env.WFC_ACCOUNT_KEY_FILE, randomBytes(32).toString('base64'));
  const owner = randomUUID(), service = randomBytes(32).toString('hex');
  const personal = 'sk-synthetic-' + randomUUID();
  const sealed = await sealAccountKey(owner, personal);
  const accepted = createHash('sha256').update(sealed).digest('hex');
  const send = globalThis.fetch;
  const providerCalls = [];
  let active = true;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/internal/assistant/check-key') {
      const h = new Headers(options.headers);
      const allowed = active && h.get('authorization') === 'Bearer ' + service &&
        h.get('x-wfc-key-owner') === owner && h.get('x-wfc-key-fingerprint') === accepted;
      return new Response(null, { status: allowed ? 204 : 403 });
    }
    assert.equal(String(url), 'https://api.openai.com/v1/responses');
    providerCalls.push(new Headers(options.headers).get('authorization'));
    return Response.json({ id: 'resp_test', status: 'completed', model: 'gpt-6.1-terra',
      output: [{ type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: JSON.stringify({ answer: 'ok', materials: [] }) }] }],
      usage: { input_tokens: 4, output_tokens: 4, total_tokens: 8 } });
  });
  const db = new DatabaseSync(':memory:');
  const worker = createProjectWorker({ secret: service, db });
  worker.listen(0, '127.0.0.1');
  await once(worker, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + worker.address().port;
    const headers = { Authorization: 'Bearer ' + service, 'x-wfc-key-owner': owner, 'x-wfc-sealed-key': sealed.toString('base64') };
    const call = (path, given = headers, data = { prompt: 'test', page: '/' }) =>
      send(origin + path, { method: 'POST', headers: given, body: JSON.stringify(data) });
    assert.equal((await call('/page-request')).status, 404);
    assert.equal((await call('/account/page-request', { Authorization: headers.Authorization })).status, 403);
    assert.equal((await call('/account/page-request', { ...headers, 'x-wfc-key-owner': randomUUID() })).status, 403);
    assert.deepEqual(providerCalls, []);
    const ok = await call('/account/page-request');
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { answer: 'ok', materials: [] });
    active = false;
    const denied = await call('/account/answer', headers, { project: 'p', job: 'j', instructions: 'test', context: {} });
    assert.notEqual(denied.status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attempts').get().n, 0);
    assert.deepEqual(providerCalls, ['Bearer ' + personal]);
  } finally {
    worker.closeAllConnections();
    await new Promise(resolve => worker.close(resolve));
    db.close();
    if (originalFile === undefined) delete process.env.WFC_ACCOUNT_KEY_FILE;
    else process.env.WFC_ACCOUNT_KEY_FILE = originalFile;
    await rm(dir, { recursive: true, force: true });
  }
});
