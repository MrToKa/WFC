// @vitest-environment node

import type { Request, Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock('../db.js', () => ({ pool: database }));
vi.mock('../services/objectStorageService.js', () => ({}));

import { projectsRouter } from './projectsRoutes.js';

const projectId = '00000000-0000-4000-8000-000000000001';
const fileId = '00000000-0000-4000-8000-000000000002';
const projectRow = {
  id: projectId,
  project_number: 'P-001',
  name: 'Updated project',
  customer: 'Customer',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

type Handler = (req: Request, res: Response) => Promise<void>;
type Layer = {
  route?: { path: string; methods: Record<string, boolean>; stack: { handle: Handler }[] };
};

const handlerFor = (method: string, path: string): Handler => {
  const layers = (projectsRouter as unknown as { stack: Layer[] }).stack;
  const route = layers.find(
    (layer) => layer.route?.path === path && layer.route.methods[method],
  )?.route;
  const handler = route?.stack.at(-1)?.handle;
  if (!handler) throw new Error(`Missing ${method} ${path}`);
  return handler;
};

const responseStub = () => {
  const response = { status: vi.fn(), json: vi.fn(), setHeader: vi.fn() };
  response.status.mockReturnValue(response);
  return response as unknown as Response;
};

const client = { query: vi.fn(), release: vi.fn() };
let statements: string[];

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  statements = [];
  database.connect.mockResolvedValue(client);
  client.query.mockImplementation(async (sqlValue: string) => {
    const sql = sqlValue.trim();
    statements.push(sql);
    if (/SELECT\s+id\s+FROM project_files/.test(sql)) {
      return { rowCount: 0, rows: [] };
    }
    return { rowCount: 1, rows: [projectRow] };
  });
});

afterEach(() => vi.restoreAllMocks());

describe('project directory', () => {
  it('omits full history only for an explicitly compact project read', async () => {
    database.query.mockResolvedValue({ rows: [projectRow] });
    for (const compact of ['1', undefined]) {
      const request = { params: { projectId }, query: { compact } } as unknown as Request;
      const response = responseStub();
      await handlerFor('get', '/:projectId')(request, response);
      expect(response.json).toHaveBeenCalledWith({
        project: expect.objectContaining({ id: projectId, canEdit: false, trayPurposeTemplates: {} }),
      });
    }
    expect(database.query.mock.calls[0][0]).not.toContain('p.change_log');
    expect(database.query.mock.calls[1][0]).toContain('p.change_log');
  });

  it('reads active model status and edit rights with the same project access query', async () => {
    database.query.mockResolvedValue({
      rows: [
        { ...projectRow, model_status: 'ready', can_edit: true },
        { ...projectRow, id: fileId, model_status: 'unavailable', can_edit: false },
      ],
    });
    const response = responseStub();
    await handlerFor('get', '/')({ userId: 'engineer-id', role: 'engineer' } as unknown as Request, response);
    expect(database.query).toHaveBeenCalledOnce();
    const [sql, args] = database.query.mock.calls[0];
    expect(args).toEqual([false, 'engineer-id', true]);
    expect(sql).toContain('LEFT JOIN project_model_selections selection ON selection.project_id = p.id');
    expect(sql).toContain('model.project_id = p.id AND model.id = selection.active_model_version_id');
    expect(sql).toContain("WHEN selection.active_model_version_id IS NULL THEN 'not-selected'");
    expect(sql).toContain("model.state = 'ready' AND model.health = 'healthy'");
    expect(sql).toContain('access.project_id = p.id AND access.user_id = $2');
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(response.json).toHaveBeenCalledWith({ projects: [
      expect.objectContaining({ id: projectId, modelStatus: 'ready', canEdit: true }),
      expect.objectContaining({ id: fileId, modelStatus: 'unavailable', canEdit: false }),
    ] });
  });
});

describe('project mutations', () => {
  it.each([true, false])('persists automatic free-space rerouting=%s through a partial layout merge', async flag => {
    const saved = { ...projectRow, cable_layout_settings: { autoRerouteForFreeSpace: flag, minFreeSpacePercent: 42, cableSpacing: 2 } };
    client.query.mockResolvedValue({ rowCount: 1, rows: [saved] });
    const response = responseStub();
    await handlerFor('patch', '/:projectId')({ params: { projectId }, body: { cableLayout: { autoRerouteForFreeSpace: flag } } } as unknown as Request, response);
    expect(response.status).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining("COALESCE(cable_layout_settings, '{}'::jsonb) ||"),
      [{ autoRerouteForFreeSpace: flag }, projectId]);
    expect(response.json).toHaveBeenCalledWith({ project: expect.objectContaining({ cableLayout: expect.objectContaining({
      autoRerouteForFreeSpace: flag, minFreeSpacePercent: 42, cableSpacing: 2,
    }) }) });
  });
  it('refuses string checkbox values before starting a project mutation', async () => {
    const response = responseStub();
    await handlerFor('patch', '/:projectId')({ params: { projectId }, body: { cableLayout: { autoRerouteForFreeSpace: 'true' } } } as unknown as Request, response);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(database.connect).not.toHaveBeenCalled();
  });
  it('persists a fractional connection gap and returns the authoritative value',async()=>{
    client.query.mockResolvedValue({rowCount:1,rows:[{...projectRow,connection_gap:'1.125'}]});
    const response=responseStub();
    await handlerFor('patch','/:projectId')({params:{projectId},body:{connectionGap:1.125}} as unknown as Request,response);
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('connection_gap = $1'),[1.125,projectId]);
    expect(response.json).toHaveBeenCalledWith({project:expect.objectContaining({connectionGap:1.125})});
  });
  it('creates a project with the explicit one-metre connection gap when omitted',async()=>{
    const response=responseStub();
    await handlerFor('post','/')({body:{projectNumber:'PF-DEFAULT',name:'Default gap',customer:'Local fixture'}} as unknown as Request,response);
    const insert=client.query.mock.calls.find(([sql])=>typeof sql==='string' && /INSERT INTO projects\s*\(/.test(sql));
    expect(insert).toBeDefined();expect(insert![1][7]).toBe(1);
    expect(response.json).toHaveBeenCalledWith({project:expect.objectContaining({connectionGap:1})});
  });
  it('persists cable length allowances and returns them after saving', async () => {
    const saved = { ...projectRow, additional_bending_percent: '12.5', end_connection_length: '0' };
    client.query.mockResolvedValue({ rowCount: 1, rows: [saved] });
    const response = responseStub();
    await handlerFor('patch', '/:projectId')(
      { params: { projectId }, body: { additionalBendingPercent: 12.5, endConnectionLength: 0 } } as unknown as Request,
      response,
    );
    expect(response.status).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('additional_bending_percent = $1, end_connection_length = $2'),
      [12.5, 0, projectId],
    );
    expect(response.json).toHaveBeenCalledWith({ project: expect.objectContaining({
      additionalBendingPercent: 12.5,
      endConnectionLength: 0,
    }) });
  });

  it('saves history with the authenticated author in the project transaction', async () => {
    let reads = 0;
    client.query.mockImplementation(async (sql: string) => {
      statements.push(sql.trim());
      if (sql.includes('FROM projects p')) {
        reads += 1;
        return { rowCount: 1, rows: [{ ...projectRow, name: reads === 1 ? 'Old name' : 'Updated project' }] };
      }
      if (sql.includes('FROM users')) return { rows: [{ name: 'Editor' }] };
      return { rowCount: 1, rows: [{ id: projectId }] };
    });
    const response = responseStub();
    await handlerFor('patch', '/:projectId')(
      { params: { projectId }, userId: 'actor-id', body: { name: 'Updated project' } } as unknown as Request,
      response,
    );
    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith({ project: expect.objectContaining({
      changeLog: [expect.objectContaining({ userId: 'actor-id', userName: 'Editor', changes: ['Name: Old name → Updated project'] })],
    }) });
    expect(statements[1]).toContain('FOR UPDATE');
    expect(statements.at(-2)).toContain('SET change_log = change_log');
    expect(statements.at(-1)).toBe('COMMIT');
  });
  it('stores the project SECONDARY trigger and logs the editor without the values', async () => {
    let distance = '2';
    client.query.mockImplementation(async (sql: string, params?: unknown[]) => {
      statements.push(sql.trim());
      if (sql.includes('FROM projects p')) {
        return { rowCount: 1, rows: [{ ...projectRow, secondary_trigger_distance: distance }] };
      }
      if (sql.includes('FROM users')) return { rows: [{ name: 'Editor' }] };
      if (sql.includes('secondary_trigger_distance = $1')) distance = String(params?.[0]);
      return { rowCount: 1, rows: [{ id: projectId }] };
    });
    const response = responseStub();
    await handlerFor('patch', '/:projectId')(
      { params: { projectId }, userId: 'actor-id', body: { secondaryTriggerDistance: 1.5 } } as unknown as Request,
      response,
    );
    expect(response.status).not.toHaveBeenCalled();
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('secondary_trigger_distance = $1'), [1.5, projectId]);
    expect(response.json).toHaveBeenCalledWith({ project: expect.objectContaining({
      secondaryTriggerDistance: 1.5,
      changeLog: [expect.objectContaining({
        userId: 'actor-id', userName: 'Editor', changes: ['SECONDARY trigger distance changed'],
      })],
    }) });
    expect(statements.at(-1)).toBe('COMMIT');
  });
  it('rolls back all project edits and support settings when a template belongs to another project', async () => {
    const response = responseStub();
    await handlerFor('patch', '/:projectId')(
      {
        params: { projectId },
        body: {
          name: 'Updated project',
          supportDistances: { Ladder: 2 },
          trayPurposeTemplates: { Power: { fileId } },
        },
      } as unknown as Request,
      response,
    );

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      error: 'Tray report template must reference a file attached to this project.',
    });
    expect(statements[0]).toBe('BEGIN');
    expect(statements.some((sql) => sql.startsWith('UPDATE projects'))).toBe(true);
    expect(statements.some((sql) => sql.startsWith('INSERT INTO project_support_distances'))).toBe(
      true,
    );
    expect(statements.at(-1)).toBe('ROLLBACK');
    expect(statements).not.toContain('COMMIT');
    expect(database.query).not.toHaveBeenCalled();
    expect(database.connect).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('commits a project update and reads its response on the same connection', async () => {
    const response = responseStub();
    await handlerFor('patch', '/:projectId')(
      { params: { projectId }, body: { name: 'Updated project' } } as unknown as Request,
      response,
    );

    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith({
      project: expect.objectContaining({ id: projectId, name: 'Updated project' }),
    });
    expect(statements[0]).toBe('BEGIN');
    expect(statements.at(-2)).toContain('FROM projects p');
    expect(statements.at(-1)).toBe('COMMIT');
    expect(database.query).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('rolls back a new project when its support settings cannot be saved', async () => {
    client.query.mockImplementation(async (sqlValue: string) => {
      const sql = sqlValue.trim();
      statements.push(sql);
      if (sql.startsWith('INSERT INTO project_support_distances')) {
        throw new Error('Invalid support reference');
      }
      return { rowCount: 1, rows: [projectRow] };
    });
    const response = responseStub();

    await handlerFor('post', '/')(
      {
        body: {
          projectNumber: 'P-001',
          name: 'New project',
          customer: 'Customer',
          supportDistances: { Ladder: 2 },
        },
      } as Request,
      response,
    );

    expect(response.status).toHaveBeenCalledWith(500);
    expect(statements.some((sql) => sql.startsWith('INSERT INTO projects'))).toBe(true);
    expect(statements.at(-1)).toBe('ROLLBACK');
    expect(statements).not.toContain('COMMIT');
    expect(database.query).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it('returns 404 without changing settings when the project is absent', async () => {
    client.query.mockResolvedValue({ rowCount: 0, rows: [] });
    const response = responseStub();
    await handlerFor('patch', '/:projectId')(
      { params: { projectId }, body: { supportDistances: {} } } as unknown as Request,
      response,
    );

    expect(response.status).toHaveBeenCalledWith(404);
    expect(client.query).not.toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM project_support_distances'),
      expect.anything(),
    );
    expect(client.release).toHaveBeenCalledOnce();
  });

  it.each([
    {
      method: 'post',
      path: '/',
      body: { projectNumber: 'P-001', name: 'Project', customer: 'Customer' },
    },
    { method: 'patch', path: '/:projectId', body: { name: 'Project' } },
  ])(
    'returns a JSON error if $method cannot acquire a connection',
    async ({ method, path, body }) => {
      database.connect.mockRejectedValue(new Error('Database unavailable'));
      const response = responseStub();
      await handlerFor(method, path)(
        { params: { projectId }, body } as unknown as Request,
        response,
      );
      expect(response.status).toHaveBeenCalledWith(500);
      expect(response.json).toHaveBeenCalledWith({ error: expect.any(String) });
    },
  );
});
