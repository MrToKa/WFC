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
vi.mock('./pageRequest.js', async original => ({
  ...await original<typeof import('./pageRequest.js')>(), requestPageAssistant: mocks.research,
}));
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
  const admin = { rows: [{ is_admin: true }] };
  mocks.query.mockResolvedValueOnce(admin).mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce(admin).mockResolvedValueOnce({}).mockResolvedValueOnce({ rows: [cable] });
  expect(await (await post('save', { materials: [cable] })).json()).toEqual({ added: [cable.name], existing: [] });
  expect(await (await post('save', { materials: [cable] })).json()).toEqual({ added: [], existing: [cable.name] });
  expect(mocks.insert).toHaveBeenCalledTimes(1);
  expect(mocks.insert).toHaveBeenCalledWith(expect.anything(), cable);
  expect(mocks.research).not.toHaveBeenCalled();
});

const types = ['NYY-J 5x2,5 RE', 'NYY-J 3x2,5 RE', 'NYY-J 5x1,5 RE', 'NYY-J 5x16 RM', 'NYY-J 5x10 RM'];
const importText = types.map((type, i) =>
  `Type (${i + 1}) - Cable type "${type}" was not found in this project. Add it to Cable Types first.`).join('\n');
const prompt = 'Провери в HELUKABEL и добави тези типове.\nValidation errors by reason\n' + importText;
const command = { action: 'add', names: types, manufacturer: 'HELUKABEL', requirements: '' };

it('runs the pasted import report and manufacturer instruction as one command', async () => {
  const products = types.map((name, i) => ({ ...cable, name, partNo: String(i), manufacturer: 'HELUKABEL GmbH' }));
  mocks.research.mockResolvedValueOnce({ answer: '', command: {
    ...command, names: types.map(name => name.replace('x', '×').replace(',', '.')),
  } }).mockResolvedValueOnce({ answer: 'Found', materials: products });
  mocks.lookup.mockResolvedValue({ rows: [] });
  mocks.query.mockResolvedValueOnce({ rows: [{ is_admin: true }] }).mockResolvedValue({ rows: [] });
  const response = await post('', { prompt });
  expect(response.status).toBe(201);
  expect(await response.json()).toMatchObject({ created: 5, report: { added: types, unresolved: [], materials: products } });
  const planInput = mocks.research.mock.calls[0][1] as string;
  expect(planInput).toContain('HELUKABEL');
  expect(planInput).not.toContain('Add it to Cable Types first');
  expect(JSON.parse(mocks.research.mock.calls[1][1])).toEqual({ names: types, manufacturer: 'HELUKABEL', requirements: '' });
  expect(mocks.insert).toHaveBeenCalledTimes(5);
});

it('reports a partial command using actual outcomes and excludes a different manufacturer', async () => {
  mocks.lookup.mockResolvedValue({ rows: [{ name: types[0], manufacturer: 'HELUKABEL' }, { name: types[1], manufacturer: 'Other' }] });
  mocks.research.mockResolvedValueOnce({ command, answer: '' }).mockResolvedValueOnce({
    answer: 'All five found', materials: [{ ...cable, name: types[2], manufacturer: 'HELUKABEL' }, { ...cable, name: types[3] }],
  });
  mocks.query.mockResolvedValueOnce({ rows: [{ is_admin: true }] }).mockResolvedValue({ rows: [] });
  const response = await post('', { prompt });
  expect(await response.json()).toMatchObject({ created: 1, report: {
    existing: [types[0]], conflicts: [types[1]], added: [types[2]], unresolved: types.slice(3),
  } });
  expect(mocks.insert).toHaveBeenCalledOnce();
});

it('returns research-only results and answers questions without writing', async () => {
  mocks.lookup.mockResolvedValue({ rows: [] });
  mocks.research.mockResolvedValueOnce({ command: { ...command, action: 'lookup' }, answer: '' })
    .mockResolvedValueOnce({ materials: [{ ...cable, name: types[0], manufacturer: 'HELUKABEL' }], answer: 'Found' })
    .mockResolvedValueOnce({ command: { ...command, action: 'answer', names: [] }, answer: 'Use Cable installation materials.' });
  const result = await post('', { prompt: 'Провери в HELUKABEL без запис.\n' + importText });
  expect(await result.json()).toMatchObject({ created: 0, report: { added: [], materials: [{ name: types[0] }] } });
  expect(await (await post('', { prompt: 'Where do installation accessories go?' })).json()).toEqual({
    created: 0, answer: 'Use Cable installation materials.',
  });
  expect(mocks.query).not.toHaveBeenCalled();
});

it('rejects unauthorized calls and validates the whole selection before writing', async () => {
  expect((await post('research', { names: [cable.name] }, false)).status).toBe(403);
  expect((await post('save', { materials: [cable] }, false)).status).toBe(403);
  expect((await post('save', { materials: [cable, { ...cable, diameterMm: 0 }] })).status).toBe(400);
  expect(mocks.query).not.toHaveBeenCalled();
  expect(mocks.research).not.toHaveBeenCalled();
});

it('resolves a follow-up against the selected cable chat and saves its verified result with the catalog write', async () => {
  const id = 'a55800a6-64ed-4c7c-aced-187f382f32db';
  const first = { number: 1, prompt: 'Add HELUKABEL cables.', reply: { answer: 'Which types?' } };
  mocks.lookup.mockResolvedValueOnce({ rows: [first] }).mockResolvedValueOnce({ rows: [] });
  const product = { ...cable, name: types[3], manufacturer: 'HELUKABEL' };
  mocks.research.mockResolvedValueOnce({ answer: '', command: { ...command, names: [product.name] } })
    .mockResolvedValueOnce({ materials: [product], answer: 'Match' });
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes('FROM users')) return { rows: [{ is_admin: true }] };
    return { rows: sql.includes('INSERT INTO material_assistant_turns') ? [{ updatedAt: '2026-11-30' }] : [] };
  });
  const res = await post('', { chat: { id, after: 1 }, prompt: product.name });
  expect(res.status).toBe(201);
  expect(await res.json()).toMatchObject({ chatId: id, report: { added: [product.name] } });
  expect(mocks.lookup.mock.calls[0][1]).toEqual(['admin', 'Cable types', id]);
  expect(mocks.research.mock.calls[0][5]).toEqual([{ prompt: first.prompt, result: first.reply.answer }]);
  expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO material_assistant_turns'),
    ['admin', 'Cable types', id, 2, product.name, expect.objectContaining({ created: 1 })]);
});

it('rejects missing and stale conversations before planning any writes', async () => {
  const chat = { id: 'a55800a6-64ed-4c7c-aced-187f382f32db', after: 1 };
  mocks.lookup.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [{ number: 2 }] });
  expect((await post('', { prompt: 'Continue', chat })).status).toBe(404);
  expect((await post('', { prompt: 'Continue', chat })).status).toBe(409);
  expect(mocks.research).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
});
