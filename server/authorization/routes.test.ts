// @vitest-environment node
import { it, expect, vi } from 'vitest';
import type { Request, Response } from 'express';
import { projectOperation } from './routes.js';
const query = vi.hoisted(() => vi.fn());
vi.mock('../db.js', () => ({ pool: { query } }));
import { projectsRouter } from '../routes/projectsRoutes.js';
import { requireProjectAccess, requireProjectExport } from '../middleware.js';
const id = '00000000-0000-4000-8000-000000000001';
type Layer = {
  handle?: { stack?: Layer[] };
  regexp: RegExp;
  route?: { path: string; methods: Record<string, boolean> };
};
// Enumerate the actual Express 4 stack, including routes registered in loops and subrouters.
it('has an operation for each mounted project endpoint', () => {
  const checked = new Set<string>();
  function walk(stack: Layer[], prefix: string) {
    for (const layer of stack) {
      if (layer.route) {
        const { path, methods } = layer.route;
        if (!prefix && path === '/') continue;
        const relative =
          (prefix + path)
            .replace(/^\/:projectId/, '')
            .replace(/:(?:roxtecId|index)\b/g, '1')
            .replace(/:\w+/g, id) || '/';
        for (const verb of Object.keys(methods)) {
          const method = verb.toUpperCase();
          expect(projectOperation(method, relative), method + ' ' + relative).toBeDefined();
          checked.add(method + ' ' + relative);
        }
      } else if (layer.handle?.stack) {
        const name = layer.regexp.source.match(/\\\/([a-z-]+)\b/)?.[1];
        walk(layer.handle.stack, prefix + (name ? '/' + name : ''));
      }
    }
  }
  walk(projectsRouter.stack as unknown as Layer[], '');
  expect(checked.size).toBeGreaterThan(110);
});
it.each([
  ['GET', '/cables/export', undefined, 'cables.export'],
  ['HEAD', '/Cables/Export/', 'LIST', 'cables.export'],
  ['GET', '/cables/export', 'change-tracker', 'cables.export'],
  ['GET', '/cables/export', 'report', 'reports.generate'],
  ['GET', '/cables/export', ['list'], 'reports.generate'],
  ['GET', '/cables/export', { invalid: true }, 'reports.generate'],
  ['POST', '/trays/export', undefined, 'trays.export'],
  ['GET', '/trays/export', undefined, undefined],
  ['POST', '/overview', undefined, undefined],
  ['GET', '/future-section', undefined, undefined],
  ['GET', '/cables/extra/versions', undefined, undefined],
  ['PATCH', '/cables/import', undefined, undefined],
  ['GET', '/cad-design/designs/' + id + '/materialsXcsv', undefined, undefined],
] as const)('maps only exact operations for %s %s', (method, path, view, expected) => {
  expect(projectOperation(method, path, view)).toBe(expected);
});
function response() {
  return { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
}
it.each(['admin', 'engineer', 'basic', 'technician'])(
  'denies an unmapped route for %s before querying assignments',
  async (role) => {
    query.mockReset();
    const next = vi.fn(),
      res = response();
    const req = {
      userId: id,
      role,
      isAdmin: role === 'admin',
      canEditProject: true,
      params: { projectId: id },
      method: 'POST',
      path: '/new-module',
    } as unknown as Request;
    await requireProjectAccess(req, res, next);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect(req.canEditProject).toBe(false);
  },
);
it('does not reuse another project grant or a read decision as an export authorization', async () => {
  query.mockReset().mockResolvedValue({ rows: [{ role: 'technician', is_admin: false }] });
  for (const grant of [
    { projectId: 'other', permission: 'trays.export' },
    { projectId: id, permission: 'trays.read' },
  ]) {
    const req = {
      userId: id,
      params: { projectId: id },
      projectGrant: { ...grant, userId: id, role: 'technician', assigned: true },
    } as unknown as Request;
    const next = vi.fn(),
      res = response();
    await requireProjectExport(req, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
  }
});
