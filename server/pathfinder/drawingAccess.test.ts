// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { drawingAccessTransaction } from './drawingAccess.js';
import type { JobPrincipal } from './jobContracts.js';
const projectId = '11111111-1111-4111-8111-111111111111', userId = '22222222-2222-4222-8222-222222222222', loginId = '33333333-3333-4333-8333-333333333333';
function db({ role = 'basic', admin = false, assigned = true, project = true, account = true, revoked = false }: { role?: string; admin?: boolean; assigned?: boolean; project?: boolean; account?: boolean; revoked?: boolean } = {}) {
  const who: JobPrincipal = { userId, loginId, loginExpiresAt: Date.now() + 60000 }, calls: string[] = [];
  const query = vi.fn(async (sql: string) => { calls.push(sql); if (sql.startsWith('SELECT id FROM projects')) return { rows: project ? [{ id: projectId }] : [] }; if (sql.startsWith('SELECT is_admin,role')) return { rows: account ? [{ is_admin: admin, role }] : [] }; if (sql.startsWith('SELECT user_id,expires_at')) return { rows: [{ user_id: userId, expires_at: new Date(who.loginExpiresAt), revoked_at: revoked ? new Date() : null }] }; if (sql.startsWith('SELECT user_id FROM user_project_access')) return { rows: assigned ? [{ user_id: userId }] : [] }; return { rows: [] }; });
  const release = vi.fn(), pool = { connect: vi.fn(async () => ({ query, release })) } as unknown as Pool;
  return { who, calls, pool, release };
}
describe('ordinary project drawing authority through commit', () => {
  it('rolls back a successful comparison and returns the computed result', async () => {
    const x = db();
    expect(await drawingAccessTransaction(x.pool,projectId,x.who,async () => 'preview',{rollback:true})).toBe('preview');
    expect(x.calls.at(-1)).toBe('ROLLBACK');
    expect(x.calls).not.toContain('COMMIT');
    expect(x.release).toHaveBeenCalledOnce();
  });
  it.each(['basic', 'technician', 'engineer'])('allows an assigned %s reader and fences its assignment', async role => { const x = db({ role }), operation = vi.fn(async (_client, authority) => authority); const authority = await drawingAccessTransaction(x.pool, projectId, x.who, operation); expect(authority).toEqual({ role, isAdmin: false, canEdit: role === 'engineer' }); expect(x.calls.some(sql => sql.includes('user_project_access') && sql.endsWith('FOR SHARE'))).toBe(true); expect(x.calls.at(-1)).toBe('COMMIT'); expect(x.release).toHaveBeenCalledOnce(); });
  it('allows an unassigned Engineer read but denies its edit', async () => { const x = db({ role: 'engineer', assigned: false }); expect(await drawingAccessTransaction(x.pool, projectId, x.who, async (_c, authority) => authority.canEdit)).toBe(false); await expect(drawingAccessTransaction(x.pool, projectId, x.who, async () => true, { edit: true })).rejects.toMatchObject({ code: 'DRAWING_ACCESS_REQUIRED', status: 403 }); });
  it('allows true administrator edits without assignment and preserves project-first order', async () => { const x = db({ admin: true, assigned: false }); expect(await drawingAccessTransaction(x.pool, projectId, x.who, async (_c, authority) => authority, { edit: true })).toEqual({ role: 'admin', isAdmin: true, canEdit: true }); expect(x.calls[0]).toBe('BEGIN'); expect(x.calls[1]).toContain('FROM projects'); expect(x.calls[2]).toContain('FROM users'); expect(x.calls.some(sql => sql.includes('user_project_access'))).toBe(false); });
  it.each(['basic', 'technician'])('refuses %s edits even with an assignment', async role => { const x = db({ role }); await expect(drawingAccessTransaction(x.pool, projectId, x.who, async () => true, { edit: true })).rejects.toMatchObject({ status: 403 }); expect(x.calls.at(-1)).toBe('ROLLBACK'); });
  it('uses current is_admin instead of a role string or stale token claim', async () => { const x = db({ role: 'admin', admin: false }); expect(await drawingAccessTransaction(x.pool, projectId, x.who, async (_c, authority) => authority.role)).toBe('basic'); await expect(drawingAccessTransaction(x.pool, projectId, x.who, async () => true, { edit: true })).rejects.toMatchObject({ status: 403 }); });
  it('conceals project existence from an unassigned ordinary user', async () => { const x = db({ assigned: false, project: false }), operation = vi.fn(); await expect(drawingAccessTransaction(x.pool, projectId, x.who, operation)).rejects.toMatchObject({ code: 'DRAWING_ACCESS_REQUIRED', status: 403 }); expect(operation).not.toHaveBeenCalled(); });
  it('returns missing project only after reader authority', async () => { const x = db({ role: 'engineer', project: false }); await expect(drawingAccessTransaction(x.pool, projectId, x.who, async () => true)).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND', status: 404 }); });
  it.each([{ account: false }, { revoked: true }])('rejects removed account or revoked login before operation %j', async options => { const x = db(options), operation = vi.fn(); await expect(drawingAccessTransaction(x.pool, projectId, x.who, operation)).rejects.toMatchObject({ code: 'LOGIN_REVOKED', status: 401 }); expect(operation).not.toHaveBeenCalled(); expect(x.calls.at(-1)).toBe('ROLLBACK'); });
  it('refuses pre-expired login before acquiring a client', async () => { const x = db(); x.who.loginExpiresAt = Date.now() - 1; await expect(drawingAccessTransaction(x.pool, projectId, x.who, async () => true)).rejects.toMatchObject({ code: 'LOGIN_EXPIRED' }); expect(x.pool.connect).not.toHaveBeenCalled(); });
  it('rolls back operation or expiry failure and releases held authority', async () => { const x = db(); await expect(drawingAccessTransaction(x.pool, projectId, x.who, async () => { x.who.loginExpiresAt = Date.now() - 1; return true; })).rejects.toMatchObject({ code: 'LOGIN_EXPIRED' }); expect(x.calls.at(-1)).toBe('ROLLBACK'); expect(x.release).toHaveBeenCalledOnce(); });
});
