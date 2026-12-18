// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import express from 'express';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EquipmentItem, EquipmentChange } from '../../shared/equipment.js';
import type { UserRole } from '../models/user.js';

// WFC_EQUIPMENT_POSTGRES=1 npx vitest run server/routes/equipment.postgres.test.ts
// Own a fresh container instead of relying on the developer's application database.
describe.skipIf(process.env.WFC_EQUIPMENT_POSTGRES !== '1')('Equipment HTTP and PostgreSQL', () => {
  const docker = (...args: string[]) =>
    execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
  let container: string | undefined;
  let pool: Pool;
  let server: Server | undefined;
  let origin: string;
  const tokens = new Map<UserRole, string>();
  const accounts = new Map<UserRole, string>();
  let project: string;
  let supplierId: string;

  beforeAll(async () => {
    const secret = randomUUID();
    container = docker(
      'run',
      '-d',
      '--rm',
      '-p',
      '127.0.0.1::5432',
      '-e',
      `POSTGRES_PASSWORD=${secret}`,
      '-e',
      'POSTGRES_DB=equipment_test',
      'postgres:16-alpine',
    );
    const address = docker('port', container, '5432/tcp');
    expect(address).toMatch(/^127\.0\.0\.1:\d+$/);
    for (let attempt = 0; ; attempt++) {
      try {
        docker(
          'exec',
          container,
          'pg_isready',
          '-h',
          '127.0.0.1',
          '-U',
          'postgres',
          '-d',
          'equipment_test',
        );
        break;
      } catch (error) {
        if (attempt >= 40) throw error;
        await sleep(250);
      }
    }

    const url = `postgresql://postgres:${secret}@${address}/equipment_test`;
    vi.stubEnv('DATABASE_URL', url);
    vi.stubEnv('JWT_SECRET', randomUUID());
    vi.stubEnv('MINIO_ACCESS_KEY', 'equipment-test');
    vi.stubEnv('MINIO_SECRET_KEY', 'equipment-test');
    const db = await import('../db.js');
    expect(db.pool.options.connectionString).toBe(url);
    pool = db.pool;
    await db.initializeDatabase();
    const { signAccessToken } = await import('../auth.js');
    for (const role of ['admin', 'engineer', 'technician', 'basic'] as const) {
      const id = randomUUID();
      const email = `${role}@equipment.invalid`;
      await pool.query(
        `INSERT INTO users (id,email,password_hash,is_admin,role)
         VALUES ($1,$2,'unused',$3,$4)`,
        [id, email, role === 'admin', role],
      );
      accounts.set(role, id);
      tokens.set(role, signAccessToken(id, email, role === 'admin').token);
    }

    const { projectsRouter } = await import('./projectsRoutes.js');
    const app = express();
    app.use(express.json());
    app.use('/api/projects', projectsRouter);
    await new Promise<void>((resolve, reject) => {
      server = app.listen(0, '127.0.0.1', resolve);
      server.once('error', reject);
    });
    const listener = server?.address();
    if (!listener || typeof listener === 'string') throw Error('Missing test listener');
    origin = `http://127.0.0.1:${listener.port}`;
  }, 120000);

  afterAll(async () => {
    try {
      server?.closeAllConnections();
      server?.close();
      await pool?.end();
    } finally {
      vi.unstubAllEnvs();
      if (container && /^[a-f0-9]{64}$/.test(container)) docker('rm', '-f', container);
    }
  }, 40000);

  async function createProject() {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO projects(id,project_number,name,customer)
                      VALUES ($1,$2,'Equipment test','Fixture')`,
      [id, `EQ-${id}`],
    );
    return id;
  }

  async function request(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
    role: UserRole | null = 'admin',
    projectId = project,
  ) {
    const response = await fetch(`${origin}/api/projects/${projectId}/equipment${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(role && { Authorization: `Bearer ${tokens.get(role)}` }),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  }

  beforeEach(async () => {
    project = await createProject();
    const supplier = await request('POST', '/suppliers', { name: 'ACS' });
    expect(supplier.status).toBe(201);
    supplierId = supplier.data.id;
  });

  const input = (tag = 'PT-101') => ({
    category: 'instruments',
    tag,
    orderNo: '266DRH',
    supplierId,
  });
  async function create(tag?: string): Promise<EquipmentItem> {
    const result = await request('POST', '', input(tag));
    expect(result.status).toBe(201);
    return result.data;
  }
  async function history(id: string): Promise<EquipmentChange[]> {
    const result = await request('GET', `/${id}/history`);
    expect(result.status).toBe(200);
    return result.data;
  }

  it('numbers each category per project and handles concurrent allocation without reusing archived numbers', async () => {
    for (const category of ['panels', 'buttons', 'consumers', 'others']) {
      const result = await request('POST', '', { ...input(category), category });
      expect(result.data).toMatchObject({ category, number: 1 });
    }
    const first = await create();
    expect(first.number).toBe(1);
    const archived = await request('PATCH', `/${first.id}`, {
      ...input(),
      expectedVersion: first.version,
      archived: true,
    });
    expect(archived.data).toMatchObject({ number: 1, archived: true });
    expect((await request('GET', '?category=instruments')).data.items).toEqual([]);
    expect((await request('GET', '?archived=true')).data.items).toMatchObject([{ id: first.id }]);
    const next = await Promise.all(['PT-103', 'PT-104', 'PT-105'].map(create));
    expect(next.map((item) => item.number).sort()).toEqual([2, 3, 4]);
    const restored = await request('PATCH', `/${first.id}`, {
      ...input(),
      expectedVersion: archived.data.version,
      archived: false,
    });
    expect(restored.data).toMatchObject({ number: 1, archived: false });
    const other = await createProject();
    const supplier = await request('POST', '/suppliers', { name: 'ACS' }, 'admin', other);
    const item = await request(
      'POST',
      '',
      { ...input(), supplierId: supplier.data.id },
      'admin',
      other,
    );
    expect(item.data).toMatchObject({ number: 1, projectId: other });
    expect((await request('GET', `/${first.id}`, undefined, 'admin', other)).status).toBe(404);
    expect((await request('GET', `/${first.id}/history`, undefined, 'admin', other)).status).toBe(
      404,
    );
    const foreign = await request('POST', '', input('PT-107'), 'admin', other);
    expect(foreign.status).toBe(400);
    const foreignEdit = await request(
      'PATCH',
      `/${first.id}`,
      { ...input('PT-108'), supplierId: supplier.data.id, expectedVersion: restored.data.version },
      'admin',
      other,
    );
    expect(foreignEdit.status).toBe(404);
    expect((await request('GET', `/${first.id}`)).data.tag).toBe(first.tag);
  });

  it('keeps supplier labels in snapshots and excludes inactive suppliers from new assignments', async () => {
    for (const invalid of [
      { tag: ' ' },
      { orderNo: '' },
      { supplierId: null },
      { category: 'racks' },
    ]) {
      expect((await request('POST', '', { ...input(), ...invalid })).status).toBe(400);
    }
    const item = await create();
    expect(item.number).toBe(1);
    expect((await request('POST', '/suppliers', { name: ' acs ' })).status).toBe(409);
    const rename = await request('PATCH', `/suppliers/${supplierId}`, {
      name: 'ACS Electrical',
      active: false,
    });
    expect(rename.data).toMatchObject({ id: supplierId, name: 'ACS Electrical', active: false });
    const unchanged = await request('PATCH', `/suppliers/${supplierId}`, {
      name: 'ACS Electrical',
    });
    expect(unchanged.data).toEqual(rename.data);
    const log = await pool.query(
      'SELECT 1 FROM equipment_supplier_changes WHERE project_id=$1 AND supplier_id=$2',
      [project, supplierId],
    );
    expect(log.rowCount).toBe(2);
    expect((await request('GET', `/${item.id}`)).data.supplierName).toBe('ACS Electrical');
    expect((await history(item.id))[0].after.supplierName).toBe('ACS');
    expect((await request('POST', '', input('PT-102'))).status).toBe(400);
    const update = await request('PATCH', `/${item.id}`, {
      ...input(),
      expectedVersion: item.version,
      description: 'Existing installation',
    });
    expect(update.status).toBe(200);
  });

  it('records a category transfer in both logs and assigns a number from the destination', async () => {
    const first = await create();
    await request('POST', '', { ...input('P-101'), category: 'panels' });
    const move = await request('PATCH', `/${first.id}`, {
      ...input(),
      category: 'panels',
      expectedVersion: first.version,
    });
    expect(move.data).toMatchObject({ id: first.id, number: 2, category: 'panels' });
    const change = {
      before: { id: first.id, category: 'instruments', number: 1 },
      after: { id: first.id, category: 'panels', number: 2 },
    };
    const from = await request('GET', '/history?category=instruments');
    const to = await request('GET', '/history?category=panels');
    expect(from.data).toMatchObject([change, { before: null, after: { id: first.id } }]);
    expect(to.data).toMatchObject([change, { before: null, after: { tag: 'P-101' } }]);
    expect((await request('GET', '/history?category=others')).data).toEqual([]);
    expect((await create('PT-102')).number).toBe(2);
  });

  it('serializes competing creates and rechecks collisions on restore', async () => {
    const competing = await Promise.all([
      request('POST', '', input()),
      request('POST', '', input()),
    ]);
    expect(competing.map(({ status }) => status).sort()).toEqual([201, 409]);
    const first = competing.find(({ status }) => status === 201)!.data;
    const archived = await request('PATCH', `/${first.id}`, {
      ...input(),
      archived: true,
      expectedVersion: first.version,
    });
    const stale = await request('POST', '', {
      ...input(),
      confirmations: [
        { id: first.id, version: first.version, confirmed: true, element: 'TE' },
        { id: null, version: null, confirmed: true, element: 'TT' },
      ],
    });
    expect(stale.status).toBe(409);
    const second = await create();
    expect(second.number).toBe(2);
    const restore = await request('PATCH', `/${first.id}`, {
      ...input(),
      archived: false,
      expectedVersion: archived.data.version,
    });
    expect(restore.status).toBe(409);
    expect(restore.data.peers).toMatchObject([{ id: second.id }]);
    expect((await request('GET', `/${first.id}`)).data.archived).toBe(true);
    expect(await history(first.id)).toHaveLength(2);
  });

  it.each(['instruments', 'consumers'])(
    'keeps ID, number and one change per real edit to %s',
    async (category) => {
      const data = { ...input(), category };
      const { data: item } = await request('POST', '', data);
      const edit = { ...data, orderNo: '00120', expectedVersion: item.version };
      const result = await request('PATCH', `/${item.id}`, edit);
      expect(result.data).toMatchObject({ id: item.id, number: 1, orderNo: '00120', version: 2 });
      expect((await request('PATCH', `/${item.id}`, { ...edit, orderNo: 'stale' })).status).toBe(
        409,
      );
      const noop = await request('PATCH', `/${item.id}`, { ...edit, expectedVersion: 2 });
      expect(noop.data.version).toBe(2);
      const entries = await history(item.id);
      expect(entries).toHaveLength(2);
      expect(entries.find((entry) => entry.version === 2)).toMatchObject({
        before: { orderNo: '266DRH' },
        after: { orderNo: '00120' },
        changedBy: expect.any(String),
        changedAt: expect.any(String),
      });
      expect((await request('GET', '?search=00120')).data.items).toMatchObject([{ id: item.id }]);
      expect((await request('GET', '?search=266DRH')).data.items).toEqual([]);
    },
  );

  it('requires both row confirmations, rejects stale peers, and commits the two elements atomically', async () => {
    const first = await create();
    const second = { ...input(' pt-101 '), orderNo: '266drh', element: 'TT' };
    const candidate = { id: null, version: null, confirmed: true, element: 'TT' };
    const peer = { id: first.id, version: first.version, confirmed: true, element: 'TE' };
    for (const confirmations of [
      [],
      [candidate],
      [peer],
      [peer, { ...candidate, element: 'te' }],
    ]) {
      const conflict = await request('POST', '', { ...second, confirmations });
      expect(conflict.status).toBe(409);
      expect(conflict.data.peers).toMatchObject([{ id: first.id }]);
    }
    expect(await history(first.id)).toHaveLength(1);
    const changed = await request('PATCH', `/${first.id}`, {
      ...input(),
      description: 'Updated',
      expectedVersion: first.version,
    });
    expect(changed.data.version).toBe(2);
    const stale = await request('POST', '', { ...second, confirmations: [peer, candidate] });
    expect(stale.status).toBe(409);
    const result = await request('POST', '', {
      ...second,
      confirmations: [{ ...peer, version: 2 }, candidate],
    });
    expect(result.data).toMatchObject({ number: 2, element: 'TT' });
    expect((await request('GET', `/${first.id}`)).data).toMatchObject({
      element: 'TE',
      version: 3,
    });
    expect(await history(first.id)).toHaveLength(3);
    expect(await history(result.data.id)).toHaveLength(1);
  });

  it('scopes read access to authorized users and checks write permission on the server', async () => {
    const item = await create();
    expect((await request('GET', '', undefined, null)).status).toBe(401);
    for (const role of ['basic', 'technician', 'engineer'] as const) {
      if (role !== 'engineer') {
        expect((await request('GET', '', undefined, role)).status).toBe(403);
      } else {
        expect((await request('GET', '', undefined, role)).data.canEdit).toBe(false);
        expect((await request('POST', '', input('PT-102'), role)).status).toBe(403);
      }
      await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES ($1,$2)', [
        accounts.get(role),
        project,
      ]);
      const list = await request('GET', '', undefined, role);
      expect(list.data).toMatchObject({ canEdit: role === 'engineer', items: [{ id: item.id }] });
      for (const path of [`/${item.id}`, `/${item.id}/history`, '/history?category=instruments']) {
        expect((await request('GET', path, undefined, role)).status).toBe(200);
      }
      const other = await createProject();
      expect((await request('POST', '/suppliers', { name: 'Forbidden' }, role, other)).status).toBe(
        403,
      );
      expect((await request('POST', '', input('PT-102'), role)).status).toBe(
        role === 'engineer' ? 201 : 403,
      );
    }
  });
});
