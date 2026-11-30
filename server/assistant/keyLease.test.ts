// @vitest-environment node
import express from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ query: vi.fn(), secret: 'test-service-token'.repeat(3) }));
vi.mock('../db.js', () => ({ pool: { query: fixture.query } }));
vi.mock('node:fs/promises', async (original) => ({
  ...(await original<typeof import('node:fs/promises')>()),
  readFile: async () => fixture.secret,
}));
import { checkAssistantKey } from './keyLease.js';

it('requires service authentication and a matching current owner and envelope before each paid call', async () => {
  const app = express();
  app.post('/check', checkAssistantKey);
  const http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const owner = randomUUID(),
    hash = randomBytes(32);
  const check = (token: string, id = owner, fingerprint = hash.toString('hex')) =>
    fetch('http://127.0.0.1:' + (http.address() as AddressInfo).port + '/check', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'X-WFC-Key-Owner': id,
        'X-WFC-Key-Fingerprint': fingerprint,
      },
    });
  try {
    expect((await check('incorrect')).status).toBe(403);
    expect((await check(fixture.secret, owner, 'bad')).status).toBe(403);
    expect(fixture.query).not.toHaveBeenCalled();
    fixture.query.mockResolvedValueOnce({ rows: [{}] }).mockResolvedValueOnce({ rows: [] });
    expect((await check(fixture.secret)).status).toBe(204);
    expect(fixture.query).toHaveBeenCalledWith(expect.stringContaining('sha256(sealed_key)'), [
      owner,
      hash,
    ]);
    expect((await check(fixture.secret)).status).toBe(403);
    fixture.query.mockRejectedValueOnce(Error('offline'));
    expect((await check(fixture.secret)).status).toBe(503);
  } finally {
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
});
