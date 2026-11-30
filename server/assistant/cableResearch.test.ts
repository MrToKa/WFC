import express, { Router, type RequestHandler } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerCableResearch } from './cableResearch.js';

const mocks = vi.hoisted(() => ({ lookup: vi.fn(), query: vi.fn(), research: vi.fn(), insert: vi.fn() }));
vi.mock('../services/materialAuditPool.js', () => ({
  materialAuditPool: { query: mocks.lookup },
  withMaterialTransaction: (run: (client: unknown) => unknown) => run({ query: mocks.query }),
}));
vi.mock('./pageRequest.js', () => ({ requestPageAssistant: mocks.research }));
vi.mock('./accountTransport.js', () => ({
  requireAssistantKey: ((_req, _res, next) => next()) satisfies RequestHandler,
}));
vi.mock('../middleware.js', () => ({
  authenticate: ((req, _res, next) => { req.userId = 'admin'; next(); }) satisfies RequestHandler,
  requireAdmin: ((req, res, next) => { if (req.header('Authorization')) next(); else res.sendStatus(403); }) satisfies RequestHandler,
}));

let server: Server;
const cable = { name: 'Cable B', manufacturer: 'Maker', partNo: '02', purpose: null,
  diameterMm: 10, weightKgPerM: 0.1, source: 'https://example.test/b' };

beforeEach(async () => {
  vi.resetAllMocks();
  const router = Router();
  registerCableResearch(router, mocks.insert);
  server = express().use(express.json(), router).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
});
afterEach(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });

async function post(path: string, data: object, admin = true) {
  const { port } = server.address() as AddressInfo;
  return fetch(`http://127.0.0.1:${port}/assistant/${path}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(admin ? { Authorization: 'test' } : {}) },
    body: JSON.stringify(data) });
}

it('researches only distinct missing names and leaves ambiguous or invalid products unresolved', async () => {
  mocks.lookup.mockResolvedValue({ rows: [{ name: 'Cable A' }] });
  mocks.research.mockResolvedValue({ answer: 'Done', materials: [cable, { ...cable, name: 'C', source: 'invalid' },
    { ...cable, name: 'D' }, { ...cable, name: 'D', partNo: '03' }, { ...cable, name: 'Unrequested' }] });
  const response = await post('research', { names: ['cable a', 'Cable B', 'Cable B', 'C', 'D'] });
  expect(await response.json()).toEqual({ materials: [cable], existing: ['cable a'], unresolved: ['C', 'D'], answer: 'Done' });
  expect(mocks.research).toHaveBeenCalledWith('admin', JSON.stringify(['Cable B', 'C', 'D']), '/materials', 'cable-types');
  expect(mocks.insert).not.toHaveBeenCalled();
});

it('skips the provider when all names already exist', async () => {
  mocks.lookup.mockResolvedValue({ rows: [{ name: cable.name }] });
  expect((await post('research', { names: [cable.name] })).status).toBe(200);
  expect(mocks.research).not.toHaveBeenCalled();
});

it('saves selected records and skips an identical retry', async () => {
  mocks.query.mockResolvedValueOnce({}).mockResolvedValueOnce({ rowCount: 0 })
    .mockResolvedValueOnce({}).mockResolvedValueOnce({ rowCount: 1 });
  expect(await (await post('save', { materials: [cable] })).json()).toEqual({ added: [cable.name], existing: [] });
  expect(await (await post('save', { materials: [cable] })).json()).toEqual({ added: [], existing: [cable.name] });
  expect(mocks.insert).toHaveBeenCalledTimes(1);
  expect(mocks.insert).toHaveBeenCalledWith(expect.anything(), cable);
  expect(mocks.research).not.toHaveBeenCalled();
});

it('rejects unauthorized calls and validates the whole selection before writing', async () => {
  expect((await post('research', { names: [cable.name] }, false)).status).toBe(403);
  expect((await post('save', { materials: [cable] }, false)).status).toBe(403);
  expect((await post('save', { materials: [cable, { ...cable, diameterMm: 0 }] })).status).toBe(400);
  expect(mocks.query).not.toHaveBeenCalled();
  expect(mocks.research).not.toHaveBeenCalled();
});
