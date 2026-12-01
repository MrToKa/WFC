// @vitest-environment node
import express from 'express';
import { once } from 'node:events';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { accountApiKeyRouter } from './accountApiKey.js';

vi.mock('../db.js', () => ({ pool: { query: vi.fn(async () => ({ rows: [] })) } }));
vi.mock('../middleware.js', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

it('allows status and same-origin writes only for the configured private HTTP authority', async () => {
  const app = express();
  app.use('/key', accountApiKeyRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/key';
  const host = '192.168.10.8:5173';
  const origin = 'http://' + host;
  const request = (method: string, authority = host, source?: string) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const req = httpRequest(
        endpoint,
        { method, headers: { Host: authority, ...(source && { Origin: source }) } },
        (res) => {
          res.resume();
          resolve(res);
        },
      );
      req.on('error', reject);
      req.end();
    });
  try {
    vi.stubEnv('WFC_ACCOUNT_KEY_HTTP_ORIGIN', '');
    expect((await request('GET')).statusCode).toBe(403);
    vi.stubEnv('WFC_ACCOUNT_KEY_HTTP_ORIGIN', origin);
    const status = await request('GET');
    expect(status.statusCode).toBe(200);
    expect(status.headers['wfc-account-key-transport']).toBe('lan-http');
    expect((await request('DELETE', host, origin)).statusCode).toBe(200);
    expect((await request('PUT', host, origin)).statusCode).toBe(400); // Reaches input validation.
    expect((await request('DELETE')).statusCode).toBe(403);
    expect((await request('PUT', host, 'http://192.168.10.9')).statusCode).toBe(403);
    expect((await request('GET', '192.168.10.8:5181')).statusCode).toBe(403);
    vi.stubEnv('WFC_ACCOUNT_KEY_HTTP_ORIGIN', 'http://example.org');
    expect((await request('GET', 'example.org')).statusCode).toBe(403);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.unstubAllEnvs();
  }
});
