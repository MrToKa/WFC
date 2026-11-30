// @vitest-environment node
import express from 'express';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { openAccountKey } from '../../ai-assistant/lib/account-key.mjs';

// Run against a disposable PostgreSQL database using WFC_ACCOUNT_KEY_TEST_DATABASE_URL.
const connectionString = process.env.WFC_ACCOUNT_KEY_TEST_DATABASE_URL;
it.skipIf(!connectionString)(
  'isolates account keys, protects ciphertext, and revokes access after deletion',
  async () => {
    const schema = 'account_test_' + randomUUID().replaceAll('-', '');
    const db = new Pool({ connectionString, options: '-c search_path=' + schema });
    const dir = await mkdtemp(join(tmpdir(), 'wfc-key-test-'));
    const master = join(dir, 'encryption');
    vi.stubEnv('WFC_ACCOUNT_KEY_FILE', master);
    vi.stubEnv('DATABASE_URL', connectionString!);
    vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('MINIO_ACCESS_KEY', 'test');
    vi.stubEnv('MINIO_SECRET_KEY', 'test-only');
    vi.doMock('../db.js', () => ({ pool: db }));
    const { accountApiKeyRouter } = await import('./accountApiKey.js');
    const { signAccessToken } = await import('../auth.js');
    const { analyzeForAccount, requireAssistantKey } = await import(
      '../assistant/accountTransport.js'
    );
    const app = express();
    const { authenticate } = await import('../middleware.js');
    app.use('/settings', accountApiKeyRouter);
    app.get('/assistant', authenticate, requireAssistantKey, (_req, res) => res.sendStatus(204));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const owner = randomUUID(),
      other = randomUUID();
    const token = (id: string) => signAccessToken(id, 'test@localhost', false).token;
    const send = (who: string, method = 'GET', body?: string, path = '/settings') =>
      fetch(origin + path, {
        method,
        body,
        headers: { Authorization: 'Bearer ' + token(who), 'Content-Type': 'application/json' },
      });
    const value = 'sk-test-' + randomUUID(),
      replaced = 'sk-test-' + randomUUID();
    const put = (key: string) => send(owner, 'PUT', JSON.stringify({ apiKey: key }));

    try {
      await db.query('CREATE SCHEMA ' + schema);
      await db.query('CREATE TABLE users (id UUID PRIMARY KEY)');
      await db.query(
        'CREATE TABLE account_openai_keys (user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, sealed_key BYTEA NOT NULL)',
      );
      await db.query('INSERT INTO users VALUES ($1), ($2)', [owner, other]);
      expect((await fetch(origin + '/settings')).status).toBe(401);
      expect((await send(owner, 'GET', undefined, '/assistant')).status).toBe(403);
      expect((await put(value)).status).toBe(503);
      await writeFile(master, randomBytes(32).toString('base64'));
      const malformed = await send(owner, 'PUT', '{"apiKey":"' + value);
      expect(malformed.status).toBe(400);
      expect(await malformed.text()).not.toContain(value);
      const saved = await put(value);
      expect(saved.headers.get('cache-control')).toBe('no-store');
      expect(await saved.json()).toEqual({ configured: true });
      expect(await (await send(owner)).json()).toEqual({ configured: true });
      expect(await (await send(other)).json()).toEqual({ configured: false });
      expect((await send(other, 'GET', undefined, '/assistant')).status).toBe(403);
      await send(other, 'DELETE');
      const load = async () =>
        (await db.query('SELECT sealed_key FROM account_openai_keys WHERE user_id=$1', [owner]))
          .rows[0].sealed_key as Buffer;
      const sealed = await load();
      expect(sealed.includes(Buffer.from(value))).toBe(false);
      expect(await openAccountKey(owner, sealed)).toBe(value);
      await expect(openAccountKey(other, sealed)).rejects.toThrow();
      const tampered = Buffer.from(sealed);
      tampered[tampered.length - 1] ^= 1;
      await expect(openAccountKey(owner, tampered)).rejects.toThrow();
      await put(replaced);
      expect(await openAccountKey(owner, await load())).toBe(replaced);
      expect((await send(owner, 'GET', undefined, '/assistant')).status).toBe(204);
      expect(await (await send(owner, 'DELETE')).json()).toEqual({ configured: false });
      expect((await send(owner, 'GET', undefined, '/assistant')).status).toBe(403);
      await expect(analyzeForAccount(owner, new URL(origin), 'test', {})).rejects.toMatchObject({
        status: 403,
      });
      expect(await (await send(owner, 'DELETE')).json()).toEqual({ configured: false });
      await put(value);
      await db.query('DELETE FROM users WHERE id=$1', [owner]);
      expect((await db.query('SELECT 1 FROM account_openai_keys')).rowCount).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
      await db.end();
      await rm(dir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
);
