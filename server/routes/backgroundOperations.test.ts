// @vitest-environment node
import type { Request, Response } from 'express';
import type { Pool } from 'pg';
import { describe, it, expect, vi } from 'vitest';
import { backgroundOperations, operationsSql, issuesSql } from './backgroundOperations.js';
import { issuePageSize } from '../../shared/backgroundOperations.js';

const projectId = '00000000-0000-4000-8000-000000000001';
const jobId = '00000000-0000-4000-8000-000000000002';
const after = '00000000-0000-4000-8000-000000000003';

async function read(query: Record<string, string>, auth = 'admin') {
  const expires = Date.now() + 60000;
  const sql = vi.fn(async (statement: string, _values?: unknown[]) => {
    if (statement.includes('FROM users')) return { rows: [{ is_admin: auth !== 'member' }] };
    if (statement.includes('FROM viewer_login_bindings'))
      return {
        rows: [
          {
            user_id: 'user',
            expires_at: new Date(expires),
            revoked_at: auth === 'revoked' ? new Date() : null,
          },
        ],
      };
    if (statement === operationsSql)
      return { rows: [{ activeCount: 9, projectActiveCount: 1, id: jobId, projectId }] };
    if (statement === issuesSql)
      return { rows: Array.from({ length: issuePageSize + 1 }, (_, i) => ({ tag: 'Cable ' + i })) };
    if (
      ['BEGIN', 'COMMIT', 'ROLLBACK'].includes(statement) ||
      statement.startsWith('INSERT INTO viewer_login_bindings')
    )
      return { rows: [] };
    throw Error('Unexpected query');
  });
  const release = vi.fn();
  const connect = vi.fn(async () => ({ query: sql, release }));
  const req = {
    query,
    userId: 'user',
    loginId: auth === 'missing' ? undefined : 'authenticated',
    loginExpiresAt: expires,
  } as Request;
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
  await backgroundOperations({ connect } as unknown as Pool)(
    req,
    res as unknown as Response,
    vi.fn(),
  );
  expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  return { res, sql, connect, release };
}

describe('Background operation reads', () => {
  it.each([
    ['missing', 401],
    ['revoked', 401],
    ['member', 403],
  ] as const)('rejects %s access before reading counters', async (auth, status) => {
    const { sql, res } = await read({}, auth);
    expect(res.status).toHaveBeenCalledWith(status);
    expect(sql.mock.calls.some(([s]) => s === operationsSql || s === issuesSql)).toBe(false);
  });
  it('rejects unscoped job IDs, malformed cursors and client-supplied identity', async () => {
    const invalid: Record<string, string>[] = [
      { jobId },
      { jobId, projectId, after: 'bad' },
      { projectId, actorId: 'user' },
    ];
    for (const query of invalid) {
      const { res, connect } = await read(query);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(connect).not.toHaveBeenCalled();
    }
  });
  it('binds the project and reports total counts separately from the visible subset', async () => {
    const { res, sql, release } = await read({ projectId });
    expect(sql).toHaveBeenCalledWith(operationsSql, [projectId]);
    expect(res.json).toHaveBeenCalledWith({
      jobs: [{ projectId, id: jobId }],
      activeCount: 9,
      projectActiveCount: 1,
    });
    expect(release).toHaveBeenCalledOnce();
  });
  it('uses a bounded issue page scoped to project, job and cable cursor', async () => {
    const { res, sql } = await read({ projectId, jobId, after });
    expect(sql).toHaveBeenCalledWith(issuesSql, [projectId, jobId, after, issuePageSize + 1]);
    expect(res.json.mock.calls[0][0]).toMatchObject({ projectId, jobId, more: true });
    expect(res.json.mock.calls[0][0].issues).toHaveLength(issuePageSize);
  });
});
