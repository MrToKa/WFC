// @vitest-environment node
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { materialsRouter } from '../routes/materialsRoutes.js';
import { materialComponentsRouter } from '../materialCad/routes.js';

const mocks = vi.hoisted(() => ({ ask: vi.fn(), query: vi.fn() }));
vi.mock('./pageRequest.js', async original => ({
  ...await original<typeof import('./pageRequest.js')>(), requestPageAssistant: mocks.ask,
}));
vi.mock('../services/materialAuditPool.js', () => ({
  materialAuditPool: { query: mocks.query },
  withMaterialTransaction: (run: (client: unknown) => unknown) => run({ query: mocks.query }),
}));
vi.mock('../middleware.js', async original => ({
  ...await original<typeof import('../middleware.js')>(),
  authenticate: ((req, _res, next) => { req.userId = 'admin'; next(); }) satisfies express.RequestHandler,
  requireAdmin: ((_req, _res, next) => next()) satisfies express.RequestHandler,
}));
vi.mock('./accountTransport.js', () => ({
  requireAssistantKey: ((_req, _res, next) => next()) satisfies express.RequestHandler,
}));

let server: Server;
beforeAll(async () => {
  server = express().use(express.json()).use('/components', materialComponentsRouter).use(materialsRouter).listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
});
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM users')) return { rows: [{ is_admin: true }] };
    if (sql.includes('SELECT id,manufacturer FROM material_product_families')) return { rows: [{ id: 'family', manufacturer: 'M' }] };
    return { rows: [] };
  });
});
it.each([
  ['trays', 'Trays', { type: 'T', orderNumber: '0001', widthMm: 120, weightKgPerM: 0.9 }, 'material_trays', '0001'],
  ['supports', 'Supports', { type: 'S', widthMm: 120, weightKg: 0.9 }, 'material_supports', 120],
  ['load-curves', 'Load curves', { name: 'Curve', points: [{ spanM: 3, loadKnPerM: 0.6 }] }, 'material_load_curve_points', 0.6],
  ['components', 'Components', { manufacturer: 'M', familyName: 'F', name: 'C', partNumber: '001', componentKind: 'bend' }, 'material_components', '001'],
] as const)('creates the native %s record from one command', async (path, label, material, table, value) => {
  mocks.ask.mockResolvedValue({ answer: 'OK', materials: [material] });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${path}/assistant`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'Add this item' }),
  });
  expect(res.status).toBe(201);
  expect(await res.json()).toMatchObject({ created: 1 });
  expect(mocks.ask).toHaveBeenCalledWith('admin', 'Add this item', '/materials', label, false, undefined);
  expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO ' + table), expect.arrayContaining([value]));
});
