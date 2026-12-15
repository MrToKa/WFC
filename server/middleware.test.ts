// @vitest-environment node

import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), verifyAccessToken: vi.fn() }));
vi.mock('./db.js', () => ({ pool: { query: mocks.query } }));
vi.mock('./auth.js', () => ({ verifyAccessToken: mocks.verifyAccessToken }));

import { authenticate, requireAdmin, requireProjectAccess } from './middleware.js';

const responseStub = () => {
  const response = { status: vi.fn(), json: vi.fn() };
  response.status.mockReturnValue(response);
  return response as unknown as Response;
};

beforeEach(() => vi.clearAllMocks());

describe('authenticate', () => {
  it.each(['', 'Basic signed-token', 'signed-token', 'Bearer token extra', 'Bearer '])(
    'rejects a missing or malformed bearer header: %s',
    (header) => {
      const response = responseStub();
      const next = vi.fn();
      authenticate({ header: () => header } as unknown as Request, response, next);
      expect(response.status).toHaveBeenCalledWith(401);
      expect(mocks.verifyAccessToken).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    },
  );

  it('accepts a bearer scheme case-insensitively and authenticates its token', () => {
    mocks.verifyAccessToken.mockReturnValue({ sub: 'user-id', email: 'user@example.com' });
    const request = { header: () => 'bearer signed-token' } as unknown as Request;
    const response = responseStub();
    const next = vi.fn();

    authenticate(request, response, next);

    expect(mocks.verifyAccessToken).toHaveBeenCalledWith('signed-token');
    expect(request.userId).toBe('user-id');
    expect(next).toHaveBeenCalledOnce();
    expect(response.status).not.toHaveBeenCalled();
  });
});

describe('requireAdmin', () => {
  it.each([
    '/api/projects/project-id?returnTo=/cables',
    '/api/admin/users?returnTo=/api/projects/project-id/cables',
    '/api/projects/project-id/cables',
  ])('checks database permissions regardless of URL contents: %s', async (originalUrl) => {
    mocks.query.mockResolvedValue({ rows: [{ is_admin: false }] });
    const request = { userId: 'user-id', isAdmin: true, originalUrl } as Request;
    const response = responseStub();
    const next = vi.fn();

    await requireAdmin(request, response, next);

    expect(mocks.query).toHaveBeenCalledWith(expect.any(String), ['user-id']);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated requests even when a URL contains a cable route', async () => {
    const response = responseStub();
    const next = vi.fn();
    await requireAdmin(
      { originalUrl: '/api/projects/project-id/cables' } as Request,
      response,
      next,
    );
    expect(response.status).toHaveBeenCalledWith(401);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('allows a current database administrator', async () => {
    mocks.query.mockResolvedValue({ rows: [{ is_admin: true }] });
    const request = { userId: 'admin-id', isAdmin: false } as Request;
    const response = responseStub();
    const next = vi.fn();

    await requireAdmin(request, response, next);

    expect(request.isAdmin).toBe(true);
    expect(next).toHaveBeenCalledOnce();
    expect(response.status).not.toHaveBeenCalled();
  });
});

describe('overview read access', () => {
  it.each([
    ['basic', true, 'GET', true], ['technician', true, 'GET', true],
    ['basic', false, 'GET', false], ['technician', false, 'GET', false],
    ['engineer', false, 'GET', true], ['basic', true, 'POST', false],
  ] as const)('checks %s assignment %s for %s', async (role, assigned, method, allowed) => {
    mocks.query.mockResolvedValue({ rows: assigned ? [{ exists: 1 }] : [] });
    const res = responseStub(), next = vi.fn();
    const params = { projectId: '00000000-0000-4000-8000-000000000001' };
    await requireProjectAccess({ userId: 'reader', role, params, method, path: '/overview' } as unknown as Request, res, next);
    expect(next).toHaveBeenCalledTimes(allowed ? 1 : 0);
    if (!allowed) expect(res.status).toHaveBeenCalledWith(403);
  });
});

describe('tray Auto-length read access', () => {
  const projectId = '00000000-0000-4000-8000-000000000001';
  const trayId = '00000000-0000-4000-8000-000000000002';
  it.each(['basic', 'technician', 'engineer'] as const)('permits an assigned %s to preview the tray length', async (role) => {
    mocks.query.mockResolvedValue({ rows: [{ exists: 1 }] });
    const res = responseStub(), next = vi.fn();
    await requireProjectAccess({ userId: 'reader', role, params: { projectId }, method: 'GET', path: `/trays/${trayId}/auto-length` } as unknown as Request, res, next);
    expect(next).toHaveBeenCalledOnce();
    expect(res.status).not.toHaveBeenCalled();
  });
  it('still rejects a preview from an unassigned project', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    const res = responseStub(), next = vi.fn();
    await requireProjectAccess({ userId: 'reader', role: 'basic', params: { projectId }, method: 'GET', path: `/trays/${trayId}/auto-length` } as unknown as Request, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });
  it('does not extend the read exception to writes or other tray actions', async () => {
    mocks.query.mockResolvedValue({ rows: [{ exists: 1 }] });
    for (const [method, path] of [['POST', `/trays/${trayId}/auto-length`], ['GET', `/trays/${trayId}/auto-length-extra`]]) {
      const res = responseStub(), next = vi.fn();
      await requireProjectAccess({ userId: 'reader', role: 'basic', params: { projectId }, method, path } as unknown as Request, res, next);
      expect(res.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
  });
});

describe('project tray purpose catalog access', () => {
  const projectId = '00000000-0000-4000-8000-000000000001';
  it.each(['basic', 'technician', 'engineer'] as const)('allows assigned %s catalog reads', async role => {
    mocks.query.mockResolvedValue({ rows: [{ exists: 1 }] });
    const res = responseStub(), next = vi.fn();
    await requireProjectAccess({ userId: 'reader', role, params: { projectId }, method: 'GET', path: '/tray-purposes' } as unknown as Request, res, next);
    expect(next).toHaveBeenCalledOnce();
  });
  it('does not grant catalog writes to a basic reader', async () => {
    mocks.query.mockResolvedValue({ rows: [{ exists: 1 }] });
    for (const method of ['POST', 'PATCH', 'DELETE']) {
      const res = responseStub(), next = vi.fn();
      await requireProjectAccess({ userId: 'reader', role: 'basic', params: { projectId }, method, path: '/tray-purposes' } as unknown as Request, res, next);
      expect(res.status).toHaveBeenCalledWith(403); expect(next).not.toHaveBeenCalled();
    }
  });
});

describe('CAD designer project assignment permissions', () => {
  const projectId = '00000000-0000-4000-8000-000000000001';
  const baseRequest = { userId: 'engineer', role: 'engineer', params: { projectId }, method: 'GET', path: '/cad-design/catalog' };

  it('does not allow an engineer to read another project CAD catalogue', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    const response = responseStub(), next = vi.fn();
    await requireProjectAccess(baseRequest as unknown as Request, response, next);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('allows an explicitly assigned engineer to read the CAD catalogue', async () => {
    mocks.query.mockResolvedValue({ rows: [{ assigned: 1 }] });
    const response = responseStub(), next = vi.fn();
    await requireProjectAccess(baseRequest as unknown as Request, response, next);
    expect(next).toHaveBeenCalledOnce();
    expect(response.status).not.toHaveBeenCalled();
  });

  it('denies an unassigned engineer the CAD materials export', async () => {
    mocks.query.mockResolvedValue({ rows: [] });
    const response = responseStub(), next = vi.fn();
    await requireProjectAccess({ ...baseRequest, path: '/cad-design/designs/00000000-0000-4000-8000-000000000099/materials.csv' } as unknown as Request, response, next);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('denies basic/technician CAD read even if project-assigned', async () => {
    mocks.query.mockResolvedValue({ rows: [{ assigned: 1 }] });
    for (const role of ['basic', 'technician'] as const) {
      const response = responseStub(), next = vi.fn();
      await requireProjectAccess({ ...baseRequest, role } as unknown as Request, response, next);
      expect(response.status).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
  });
});
