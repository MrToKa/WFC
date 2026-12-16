// @vitest-environment node
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import type { Response } from 'express';
import { createDrawingSnapshotRouter, sendDrawingError } from './drawingSnapshotRoutes.js';
import { PathFinderError } from './errors.js';
import { DRAWING_EXPORT_BODY_BYTES } from '../../shared/trayDrawingSnapshot.js';
const mocks = vi.hoisted(() => ({ access: vi.fn(), read: vi.fn(), save: vi.fn(), export: vi.fn(), state: vi.fn(), verify: vi.fn() }));
vi.mock('../auth.js', () => ({ verifyAccessToken: mocks.verify }));
vi.mock('./drawingAccess.js', () => ({ drawingAccessTransaction: mocks.access }));
vi.mock('./drawingSnapshots.js', () => ({ readTrayDrawingSnapshot: mocks.read, saveTrayDrawingSettings: mocks.save }));
vi.mock('./trayComparison.js', () => ({ readTrayComparison: async () => ({ preview: true }) }));
vi.mock('./drawingExports.js', () => ({ exportTrayDrawing: mocks.export }));
vi.mock('./policySchema.js', () => ({ readPurposePolicyState: mocks.state }));
const projectId = '99999999-9999-4999-8999-000000000001', trayId = '99999999-9999-4999-8999-000000000002', userId = '99999999-9999-4999-8999-000000000003', loginId = '99999999-9999-4999-8999-000000000004';
const revisions = { catalogRevision: '2', drawingPolicyRevision: '3', drawingInputRevision: '4' };
const authority = { role: 'engineer', isAdmin: false, canEdit: true };
beforeEach(() => { vi.resetAllMocks(); mocks.verify.mockReturnValue({ sub: userId, jti: loginId, exp: Math.floor(Date.now() / 1000) + 3600, isAdmin: true }); mocks.state.mockResolvedValue({ ...revisions, routingPolicyRevision: '17' }); mocks.access.mockImplementation(async (_pool, _project, _who, operation) => operation({}, authority)); mocks.read.mockResolvedValue({ synthetic: 'snapshot' }); mocks.save.mockResolvedValue({ synthetic: 'settings' }); mocks.export.mockResolvedValue({ synthetic: 'export' }); });
function request({ path = '/drawing-snapshot', method = 'GET', authorization = 'Bearer synthetic', length = null, type = 'application/json', query = {}, body }: { path?: string; method?: string; authorization?: string | null; length?: string | null; type?: string; query?: Record<string, string>; body?: string | Buffer } = {}) {
  const headers: Record<string, string> = { 'content-type': type }; if (authorization !== null) headers.authorization = authorization;
  const bytes = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (length !== null) headers['content-length'] = length; else if (bytes) headers['content-length'] = String(bytes.length);
  const req: any = bytes ? Readable.from([bytes]) : { on: vi.fn(), once: vi.fn(), read: vi.fn(() => { throw Error('Body must not be read'); }) };
  Object.assign(req, { url: path, originalUrl: path, baseUrl: '', path, method, params: { projectId, trayId }, query, headers, header: (key: string) => headers[key.toLowerCase()] });
  const res: any = { locals: {}, statusCode: 200, setHeader: vi.fn(), status(code: number) { this.statusCode = code; return this; }, json: vi.fn(), end: vi.fn() };
  const router = createDrawingSnapshotRouter({} as Pool);
  const run = () => new Promise<void>((resolve, reject) => { res.json.mockImplementation(() => { resolve(); return res; }); (router as any).handle(req, res, (error: unknown) => error ? reject(error) : resolve()); });
  return { req, res, run };
}
describe('ordinary drawing router authority and bounded transport without a listener', () => {
  it('serves comparison only via authenticated read with rollback and no persistent snapshot', async () => {
    const x = request({ path: '/drawing-comparison' });
    await x.run();
    expect(x.res.json).toHaveBeenCalledWith({ preview: true });
    expect(mocks.access.mock.calls[1][4]).toEqual({ rollback: true });
    expect(mocks.read).not.toHaveBeenCalled();
    const denied = request({path:'/drawing-comparison', authorization:null});
    await denied.run();
    expect(denied.res.statusCode).toBe(401);
    const write = request({path:'/drawing-comparison', method:'POST'});
    await write.run();
    expect(write.res.statusCode).toBe(405);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('current authorized reader gets the same server service through a second commit fence', async () => { const x = request(); await x.run(); expect(x.res.statusCode).toBe(200); expect(mocks.access).toHaveBeenCalledTimes(2); expect(mocks.access.mock.calls.every(call => call[1] === projectId && call[2].userId === userId)).toBe(true); expect(mocks.read).toHaveBeenCalledWith({}, projectId, trayId, authority); expect(x.res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store'); });
  it('unauthenticated oversize export is denied before account lookup or body listeners', async () => { const x = request({ path: '/drawing-export', method: 'POST', authorization: null, length: String(DRAWING_EXPORT_BODY_BYTES + 1) }); await x.run(); expect(x.res.statusCode).toBe(401); expect(x.res.json.mock.calls[0][0].currentRevisions).toBe(null); expect(mocks.access).not.toHaveBeenCalled(); expect(x.req.on).not.toHaveBeenCalled(); });
  it('current assignment denial precedes oversized declared export and reveals no revision', async () => { mocks.access.mockRejectedValue(new PathFinderError('DRAWING_ACCESS_REQUIRED', 403)); const x = request({ path: '/drawing-export', method: 'POST', length: String(DRAWING_EXPORT_BODY_BYTES + 1) }); await x.run(); expect(x.res.statusCode).toBe(403); expect(x.res.json.mock.calls[0][0].currentRevisions).toBe(null); expect(x.req.on).not.toHaveBeenCalled(); expect(mocks.export).not.toHaveBeenCalled(); });
  it.each([{ path: '/drawing-settings', method: 'PUT', length: '1048577' }, { path: '/drawing-export', method: 'POST', length: String(DRAWING_EXPORT_BODY_BYTES + 1) }, { path: '/drawing-export', method: 'POST', length: '01' }, { path: '/drawing-settings', method: 'PUT', length: '10\n' }])('rejects declared excessive/noncanonical input before buffering %j', async options => { const x = request(options); await x.run(); expect(x.res.statusCode).toBe(413); expect(x.res.json.mock.calls[0][0].currentRevisions).toEqual(revisions); expect(x.req.on).not.toHaveBeenCalled(); expect(mocks.access.mock.calls[0][4]).toEqual({ edit: true }); });
  it('refuses unsupported content type after current edit authority and before raw parsing', async () => { const x = request({ path: '/drawing-export', method: 'POST', type: 'text/plain', length: '0' }); await x.run(); expect(x.res.statusCode).toBe(415); expect(x.req.on).not.toHaveBeenCalled(); expect(mocks.export).not.toHaveBeenCalled(); });
  it('a valid settings request is duplicate-safe parsed in memory and repeats current edit authority', async () => { const value = { schemaVersion: 'pathfinder.tray-drawing-settings.write.v1', expectedDrawingInputRevision: '4', expectedRevision: '0', idempotencyKey: trayId, value: null }; const x = request({ path: '/drawing-settings', method: 'PUT', body: JSON.stringify(value) }); await x.run(); expect(x.res.statusCode).toBe(200); expect(mocks.access).toHaveBeenCalledTimes(2); expect(mocks.access.mock.calls.every(call => call[4].edit === true)).toBe(true); expect(mocks.save).toHaveBeenCalledWith({}, projectId, trayId, expect.objectContaining({ userId, loginId }), value, authority); });
  it('rejects decoded duplicate JSON keys before settings persistence', async () => { const x = request({ path: '/drawing-settings', method: 'PUT', body: '{"value":null,"\\u0076alue":null}' }); await x.run(); expect(x.res.statusCode).toBe(400); expect(mocks.save).not.toHaveBeenCalled(); });
  it('revocation after parsing still denies the operation and nulls old revision locals', async () => { mocks.access.mockImplementationOnce(async (_p, _id, _who, operation) => operation({}, authority)).mockRejectedValueOnce(new PathFinderError('DRAWING_ACCESS_REQUIRED', 403)); const x = request({ path: '/drawing-settings', method: 'PUT', body: JSON.stringify({ schemaVersion: 'pathfinder.tray-drawing-settings.write.v1', expectedDrawingInputRevision: '4', expectedRevision: '0', idempotencyKey: trayId, value: null }) }); await x.run(); expect(x.res.statusCode).toBe(403); expect(x.res.json.mock.calls[0][0].currentRevisions).toBe(null); expect(mocks.save).not.toHaveBeenCalled(); });
  it('does not intercept PF APIs or unrelated tray endpoints', async () => { const x = request({ path: '/pathfinder/jobs', authorization: null }); await x.run(); expect(mocks.verify).not.toHaveBeenCalled(); expect(mocks.access).not.toHaveBeenCalled(); expect(x.res.json).not.toHaveBeenCalled(); });
  it('JWT verifier failures never disclose raw details or current revisions', async () => { mocks.verify.mockImplementation(() => { throw Error('synthetic-private-detail'); }); const x = request(); await x.run(); expect(x.res.statusCode).toBe(401); expect(x.res.json.mock.calls[0][0].currentRevisions).toBe(null); expect(JSON.stringify(x.res.json.mock.calls)).not.toContain('synthetic-private-detail'); });
  it.each([400, 413, 415])('sanitizes parser status %s while retaining the correct HTTP class', status => { const x = request(); x.res.locals.drawingRevisions = revisions; sendDrawingError(x.res as Response, { status, message: 'synthetic-private-parser-detail' }); expect(x.res.statusCode).toBe(status); expect(x.res.json.mock.calls[0][0].currentRevisions).toEqual(revisions); expect(JSON.stringify(x.res.json.mock.calls)).not.toContain('synthetic-private-parser-detail'); });
});
