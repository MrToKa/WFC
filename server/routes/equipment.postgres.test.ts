// @vitest-environment node
import { Readable } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { installationProgress } from '../../shared/equipmentProgress.js';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import ExcelJS from 'exceljs';
import express from 'express';
import { Pool } from 'pg';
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
    const { authenticate, requireCatalogAccess } = await import('../middleware.js');
    const { templateFilesRouter } = await import('./templateFilesRoutes.js');
    app.use('/api/templates', authenticate, requireCatalogAccess, templateFilesRouter);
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
  it('keeps point scope independent, validates corrections and logs dates once', async () => {
    await request('PATCH', '/suppliers/' + supplierId, { name: 'ACS', own: true });
    const item = await create();
    expect(item.installedBy).toBe('Us');
    const hp = { id: randomUUID(), code: 'HP', installedBy: 'Us', installedDate: '2026-04-30' };
    const lp = { id: randomUUID(), code: 'LP', installedBy: 'Others' };
    const edit = (version: number, points: unknown[], correction = false) =>
      request('PATCH', '/' + item.id, {
        ...input(),
        installedBy: 'Others',
        expectedVersion: version,
        process: { status: 'required', points },
        correction,
      });
    expect((await edit(1, [hp, { ...lp, code: 'hp' }])).status).toBe(400);
    expect((await edit(1, [hp, lp])).data).toMatchObject({
      installedBy: 'Others',
      version: 2,
      process: {
        points: [
          { ...hp, version: 1 },
          { ...lp, version: 1 },
        ],
      },
    });
    expect((await edit(2, [hp, lp])).data.version).toBe(2);
    expect((await edit(2, [lp])).status).toBe(400);
    expect(
      (await edit(2, [{ ...hp, installedDate: '2026-05-01' }, lp])).data.process.points[0].version,
    ).toBe(2);
    expect((await edit(3, [lp], true)).data.version).toBe(4);
    expect(await history(item.id)).toHaveLength(4);
  });

  it('counts installations, our connections and physical points independently on the selected day', async () => {
    const day = '2026-04-30';
    const base = { installedBy: 'Us', effectiveFrom: '2026-04-01' };
    const add = async (tag: string, category: string, extra = {}) => {
      const saved = await request('POST', '', { ...input(tag), category, ...base, ...extra });
      expect(saved.status).toBe(201);
      return saved.data;
    };
    await add('P', 'panels', { installedDate: day });
    await add('B', 'buttons');
    for (let i = 0; i < 5; i++) await add('C' + i, 'consumers', { installedBy: 'Others' });
    const points = [
      { id: randomUUID(), code: 'HP', installedBy: 'Us', installedDate: day },
      { id: randomUUID(), code: 'LP', installedBy: 'Others', installedDate: '2026-05-02' },
    ];
    const instrument = await add('T', 'instruments', {
      installedDate: day,
      process: { status: 'required', points },
    });
    const url = '/progress?asOf=' + day;
    const report = (await request('GET', url + '&metric=process')).data;
    expect(report.total).toMatchObject({
      installation: { done: 2, total: 3 },
      process: { done: 1, total: 1 },
      points: { done: 1, total: 1 },
      physical: { done: 1, total: 2 },
      clarify: { total: 0 },
    });
    expect(report.categories.consumers.installation.total).toBe(0);
    expect(report.list.rows).toHaveLength(1);
    expect(report.list.rows[0]).toMatchObject({ date: day, members: [{ id: instrument.id }] });
    expect(
      (await request('GET', url + '&metric=installation&category=buttons&state=Waiting')).data.list
        .count,
    ).toBe(1);
    expect((await request('GET', '/progress?asOf=2026-05-02')).data.total.physical.done).toBe(2);
    expect((await request('GET', '/progress?asOf=2026-02-30')).status).toBe(400);
    expect((await request('GET', url, undefined, 'basic')).status).toBe(403);
    await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
      accounts.get('basic'),
      project,
    ]);
    expect((await request('GET', url, undefined, 'basic')).data.total).toEqual(report.total);
    expect(
      (await request('GET', url, undefined, 'admin', await createProject())).data.total.installation
        .total,
    ).toBe(0);
    const changed = await request('PATCH', '/' + instrument.id, {
      ...input('T'),
      expectedVersion: 1,
      ...base,
      installedDate: day,
      process: {
        status: 'required',
        points: [
          points[0],
          { ...points[1], installedBy: 'Us', effectiveFrom: '2026-04-30' },
          { id: randomUUID(), code: 'Extra', installedBy: 'Us', effectiveFrom: '2026-05-03' },
        ],
      },
    });
    expect(changed.status).toBe(200);
    const updated = (await request('GET', url + '&metric=points')).data;
    expect(updated.total.points).toEqual({ done: 1, total: 2 });
    expect(updated.total.process).toEqual({ done: 0, total: 1 });
    expect(updated.list.count).toBe(2);
    expect((await request('GET', '/progress?asOf=2026-05-03')).data.total.points.total).toBe(3);
  });
  it('does not backdate an added point to the original equipment installation', async () => {
    const day = '2000-01-01';
    const base = { ...input('Late'), installedBy: 'Us', installedDate: day, effectiveFrom: day };
    const item = (await request('POST', '', base)).data;
    const update = await request('PATCH', '/' + item.id, {
      ...base,
      expectedVersion: 1,
      process: {
        status: 'required',
        points: [{ id: randomUUID(), code: 'Later', installedBy: 'Us' }],
      },
    });
    expect(update.status).toBe(200);
    const from = update.data.process.points[0].effectiveFrom;
    expect(from > day).toBe(true);
    expect((await request('GET', '/progress?asOf=' + day)).data.total.points.total).toBe(0);
    expect((await request('GET', '/progress?asOf=' + from)).data.total.points.total).toBe(1);
  });
  it('replays assembly formation, completion and dissolution with inclusive work dates', async () => {
    const add = async (tag: string, installedDate: string) =>
      (
        await request('POST', '', {
          ...input(tag),
          installedDate,
          installedBy: 'Us',
          effectiveFrom: '2026-04-01',
          process: {
            status: 'required',
            points: [{ id: randomUUID(), code: tag, installedBy: 'Us', installedDate }],
          },
        })
      ).data;
    const items = [await add('TE', '2026-04-29'), await add('TT', '2026-04-30')];
    const group = await request('POST', '/assemblies', {
      category: 'instruments',
      code: 'PAIR',
      effective: '2026-04-29',
      members: items.map((i) => i.id),
      reviewed: items,
    });
    expect(group.status).toBe(200);
    const dissolve = await request('POST', '/assemblies', {
      category: 'instruments',
      code: 'PAIR',
      effective: '2026-05-01',
      members: [],
      reviewed: group.data,
    });
    expect(dissolve.status).toBe(200);
    const on = async (day: string) =>
      (await request('GET', '/progress?metric=installation&asOf=2026-' + day)).data;
    expect((await on('04-28')).total.installation.total).toBe(2);
    const partial = await on('04-29');
    expect(partial.total).toMatchObject({
      installation: { done: 0, total: 1 },
      process: { done: 0, total: 1 },
      points: { done: 1, total: 2 },
    });
    expect(partial.list.rows[0]).toMatchObject({
      assemblyCode: 'PAIR',
      state: 'Partial',
      work: { done: 1, total: 2 },
    });
    expect(partial.list.rows[0].members).toHaveLength(2);
    expect((await on('04-30')).list.rows[0].date).toBe('2026-04-30');
    expect((await on('05-01')).total.installation).toEqual({ done: 2, total: 2 });
  });
  it('reviews both sides of transfers, preserving dated membership and versions', async () => {
    const a = await create('TE'),
      b = await create('TT'),
      c = await create('PT');
    const group = (
      code: string,
      items: EquipmentItem[],
      reviewed = items,
      effective = '2026-04-29',
    ) =>
      request('POST', '/assemblies', {
        category: 'instruments',
        code,
        members: items.map((i) => i.id),
        reviewed,
        effective,
      });
    expect((await group('ASM', [a])).status).toBe(400);
    const first = await group('ASM', [a, b]);
    expect(first.data).toHaveLength(2);
    const [te, tt] = first.data;
    expect(te.assemblyId).toBe(tt.assemblyId);
    expect((await group('ASM2', [te, c])).status).toBe(409);
    expect((await group('ASM2', [te, c], [te, tt, c], '2026-04-28')).status).toBe(400);
    const transfer = await group('ASM2', [te, c], [te, tt, c], '2026-04-30');
    expect(transfer.data[1].assemblyId).toBeUndefined();
    const pair = transfer.data.filter((i: EquipmentItem) => i.assemblyId);
    expect(pair).toHaveLength(2);
    expect((await group('ASM2', [], pair, '2026-05-01')).data).toHaveLength(2);
    expect(
      (
        await pool.query(
          'SELECT * FROM equipment_assembly_members WHERE project_id=$1 AND valid_until IS NOT NULL',
          [project],
        )
      ).rowCount,
    ).toBe(4);
  });

  it('counts two confirmed elements once and preserves membership on date corrections', async () => {
    const data = { ...input(), installedBy: 'Us', installedDate: '2026-04-29', element: 'TE' };
    const te = (await request('POST', '', data)).data;
    const tt = await request('POST', '', {
      ...data,
      element: 'TT',
      installedDate: '2026-04-30',
      confirmations: [
        { id: te.id, version: te.version, element: 'TE', confirmed: true },
        { id: null, version: null, element: 'TT', confirmed: true },
      ],
    });
    expect(tt.status).toBe(201);
    const reviewed = (await request('GET', '')).data.items as EquipmentItem[];
    const proposal = {
      category: 'instruments',
      code: 'ASM-01',
      effective: '2026-04-29',
      members: reviewed.map((i) => i.id),
      reviewed,
    };
    expect(
      (await request('POST', '/assemblies', proposal, 'admin', await createProject())).status,
    ).toBe(400);
    expect((await request('POST', '/assemblies', proposal)).status).toBe(200);
    const rows = (await request('GET', '')).data.items as EquipmentItem[];
    expect(installationProgress(rows, '2026-04-29')).toEqual({
      done: 0,
      total: 1,
      date: undefined,
    });
    expect(installationProgress(rows, '2026-04-30')).toEqual({
      done: 1,
      total: 1,
      date: '2026-04-30',
    });
    const change = { ...data, expectedVersion: rows[0].version };
    expect((await request('PATCH', '/' + te.id, { ...change, archived: true })).status).toBe(409);
    const corrected = await request('PATCH', '/' + te.id, { ...change, installedDate: null });
    expect(corrected.data.assemblyId).toBe(rows[1].assemblyId);
    expect(installationProgress((await request('GET', '')).data.items).done).toBe(0);
  });
  async function rack(tag = 'IR01'): Promise<EquipmentItem> {
    const result = await request('POST', '', {
      ...input(tag),
      category: 'others',
      equipmentType: 'Instrument Rack',
    });
    expect(result.status).toBe(201);
    return result.data;
  }
  function changeMount(
    item: EquipmentItem,
    mountedOnId: string | null,
    extra: Record<string, unknown> = {},
  ) {
    return request('PATCH', '/' + item.id, {
      ...item,
      expectedVersion: item.version,
      mountedOnId,
      ...extra,
    });
  }
  it('protects the project graph, including concurrent edits, archives and cross-project references', async () => {
    const a = await rack(),
      b = await create('B');
    expect((await changeMount(a, a.id)).status).toBe(400);
    const other = await createProject();
    const vendor = await request('POST', '/suppliers', { name: 'Vendor' }, 'admin', other);
    const foreign = await request(
      'POST',
      '',
      { ...input(), supplierId: vendor.data.id },
      'admin',
      other,
    );
    expect((await changeMount(a, foreign.data.id)).status).toBe(400);
    const results = await Promise.all([changeMount(a, b.id), changeMount(b, a.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    const [child, support] =
      results[0].status === 200 ? [results[0].data, b] : [results[1].data, a];
    expect((await changeMount(support, null, { archived: true })).status).toBe(409);
    const detached = await changeMount(child, null);
    expect(detached.data.mountedOnId).toBeUndefined();
    expect((await changeMount(support, null, { archived: true })).status).toBe(200);
    expect((await changeMount(detached.data, support.id)).status).toBe(400);
  });
  it('audits direct mounts and requires a consistent date decision for every move', async () => {
    const a = await rack(),
      b = await rack('IR02');
    const item = (
      await request('POST', '', { ...input(), mountedOnId: a.id, installedDate: '2026-05-12' })
    ).data;
    expect(item.mountedOnTag).toBe(a.tag);
    expect((await changeMount(item, b.id)).status).toBe(400);
    expect(
      (await changeMount(item, b.id, { mountDecision: 'keep', installedDate: null })).status,
    ).toBe(400);
    const moved = await changeMount(item, b.id, {
      mountDecision: 'correct',
      installedDate: '2026-05-13',
    });
    expect(moved.data).toMatchObject({ mountedOnId: b.id, installedDate: '2026-05-13' });
    const detached = await changeMount(moved.data, null, {
      mountDecision: 'clear',
      installedDate: null,
    });
    expect(detached.data.installedDate).toBeUndefined();
    expect((await history(item.id)).find((h) => h.version === 2)).toMatchObject({
      before: { mountedOnTag: 'IR01' },
      after: { mountedOnTag: 'IR02' },
    });
  });
  it('assigns instruments atomically and leaves the rack date untouched', async () => {
    const target = await rack(),
      a = await create('PT-101');
    const b = (
      await request('POST', '', {
        ...input('TT-103'),
        installedBy: 'Others',
        installedDate: '2026-05-13',
      })
    ).data;
    const batch = (version: number, decision?: string) =>
      request('POST', '/rack-assignments', {
        rackId: target.id,
        version: target.version,
        changes: [
          { id: a.id, version: a.version, attach: true },
          { id: b.id, version, attach: true, decision },
        ],
      });
    expect((await batch(b.version)).status).toBe(400);
    expect((await batch(2, 'keep')).status).toBe(409);
    expect(await history(a.id)).toHaveLength(1);
    expect((await batch(1, 'keep')).status).toBe(200);
    const directory = (await request('GET', '?category=others&directory=true')).data.directory;
    expect(directory.filter((i: EquipmentItem) => i.mountedOnId === target.id)).toHaveLength(2);
    expect((await request('GET', '/' + target.id)).data.installedDate).toBeUndefined();
    expect((await request('GET', '/' + a.id)).data.installedDate).toBeUndefined();
    expect((await request('GET', '/' + b.id)).data.installedDate).toBe('2026-05-13');
    const result = await request('POST', '/rack-assignments', {
      rackId: target.id,
      version: 1,
      changes: [{ id: b.id, version: 2, attach: false, decision: 'clear', installedDate: null }],
    });
    expect(result.status).toBe(200);
    expect(result.data[0].mountedOnId).toBeUndefined();
    expect(result.data[0].installedDate).toBeUndefined();
  });
  it('scopes equipment downloads by project, assignment and version across replacements and revocation', async () => {
    const storage = await import('../services/objectStorageService.js');
    const stream = vi
      .spyOn(storage, 'getObjectStream')
      .mockImplementation(async (_bucket, key) => Readable.from([key]));
    const remove = vi.spyOn(storage, 'deleteObject').mockResolvedValue(undefined);
    try {
      const first = await create('TT1'),
        second = await create('TT2');
      const tech = accounts.get('technician');
      for (const role of ['technician', 'basic', 'engineer'] as const)
        await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
          accounts.get(role),
          project,
        ]);
      const file = randomUUID(),
        local = randomUUID(),
        foreign = randomUUID(),
        other = await createProject(),
        arch = randomUUID();
      await pool.query(
        "INSERT INTO template_files(id,file_name,object_key) VALUES($1,'Manual.pdf','original')",
        [file],
      );
      await pool.query(
        "INSERT INTO project_files(id,project_id,file_name,object_key) VALUES($1,$2,'A.pdf','drawing'),($3,$4,'B.pdf','other')",
        [local, project, foreign, other],
      );
      const base = '/api/projects/' + project,
        root = base + '/equipment';
      const raw = (url: string, role: UserRole = 'technician', method = 'GET') =>
        fetch(origin + url, { method, headers: { Authorization: 'Bearer ' + tokens.get(role) } });
      const list = '/' + first.id + '/documents';
      expect((await raw('/api/templates')).status).toBe(403);
      expect((await raw('/api/templates/' + file + '/download')).status).toBe(403);
      expect(
        (await request('GET', '/documents?source=Documents', undefined, 'technician')).status,
      ).toBe(403);
      expect((await request('GET', list, undefined, 'basic')).status).toBe(403);
      const catalog = async (source: string) =>
        (await request('GET', '/documents?source=' + source, undefined, 'engineer')).data;
      const manual = (await catalog('Documents')).find((f: { id: string }) => f.id === file);
      const files = await catalog('Files');
      expect(files.map((f: { id: string }) => f.id)).toEqual([local]);
      const body = {
        targets: [first, second].map(({ id, version }) => ({ id, version })),
        source: 'Documents',
        type: 'Manual',
        files: [{ id: file, mode: 'Fixed version', upload: manual.upload }],
      };
      expect((await request('POST', '/documents', body, 'technician')).status).toBe(403);
      expect(
        (
          await request('POST', '/documents', {
            ...body,
            source: 'Files',
            files: [{ id: foreign, mode: 'Latest', upload: files[0].upload }],
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await request('POST', '/documents', {
            ...body,
            targets: [body.targets[0], { id: second.id, version: 99 }],
          })
        ).status,
      ).toBe(409);
      expect((await request('GET', list)).data).toEqual([]);
      expect((await request('POST', '/documents', body, 'engineer')).data).toEqual({ assigned: 2 });
      const fixed = (await request('GET', list, undefined, 'technician')).data[0];
      const url = root + list + '/' + fixed.id + '/download';
      expect(await (await raw(url)).text()).toBe('original');
      expect((await raw(url + '?versionId=' + arch)).status).toBe(400);
      expect((await raw(url.replace(first.id, second.id))).status).toBe(404);
      expect((await raw(url.replace(project, other))).status).toBe(403);
      expect((await raw(url.replace(fixed.id, randomUUID()))).status).toBe(404);
      expect((await raw('/api/templates/' + file, 'admin', 'DELETE')).status).toBe(409);
      await pool.query(
        "INSERT INTO template_file_versions(id,template_id,version_number,file_name,object_key) VALUES($1,$2,1,'Manual.pdf','original')",
        [arch, file],
      );
      await pool.query("UPDATE template_files SET object_key='latest' WHERE id=$1", [file]);
      expect((await request('GET', list)).data[0]).toMatchObject({ current: false, number: 1 });
      expect(await (await raw(url)).text()).toBe('original');
      expect(
        (await raw('/api/templates/' + file + '/versions/' + arch, 'admin', 'DELETE')).status,
      ).toBe(409);
      expect(remove).not.toHaveBeenCalled();
      const current = (await catalog('Documents')).find(
        (f: { current: boolean; id: string }) => f.current && f.id === file,
      );
      expect(
        (
          await request('POST', '/documents', {
            ...body,
            files: [{ id: file, mode: 'Latest', upload: current.upload }],
          })
        ).status,
      ).toBe(201);
      await pool.query("UPDATE template_files SET object_key='next' WHERE id=$1", [file]);
      const latest = (await request('GET', list)).data.find(
        (d: { mode: string }) => d.mode === 'Latest',
      );
      expect(await (await raw(root + list + '/' + latest.id + '/download')).text()).toBe('next');
      expect((await raw(root + list + '/' + fixed.id, 'engineer', 'DELETE')).status).toBe(200);
      expect((await raw(url)).status).toBe(404);
      expect(
        (
          await request('POST', '/documents', {
            ...body,
            source: 'Files',
            targets: [body.targets[0]],
            files: [{ id: local, mode: 'Fixed version', upload: files[0].upload }],
          })
        ).status,
      ).toBe(201);
      const drawing = (await request('GET', list)).data.find(
        (d: { source: string }) => d.source === 'Files',
      );
      const localUrl = root + list + '/' + drawing.id;
      expect(await (await raw(localUrl + '/download')).text()).toBe('drawing');
      expect((await raw(base + '/files/' + local, 'admin', 'DELETE')).status).toBe(409);
      expect((await raw(localUrl, 'admin', 'DELETE')).status).toBe(200);
      expect((await raw(localUrl + '/download')).status).toBe(404);
      expect(await (await raw(base + '/files/' + local + '/download')).text()).toBe('drawing');
      await pool.query('DELETE FROM user_project_access WHERE project_id=$1 AND user_id=$2', [
        project,
        tech,
      ]);
      expect((await raw(root + list + '/' + latest.id + '/download')).status).toBe(403);
    } finally {
      stream.mockRestore();
      remove.mockRestore();
    }
  });
  it('serializes a project file deletion against assignment without deleting assigned content', async () => {
    const storage = await import('../services/objectStorageService.js');
    const remove = vi.spyOn(storage, 'deleteObject').mockResolvedValue(undefined);
    try {
      const item = await create('Race'),
        file = randomUUID();
      await pool.query(
        "INSERT INTO project_files(id,project_id,file_name,object_key) VALUES($1,$2,'Race.pdf','race')",
        [file, project],
      );
      const choice = (await request('GET', '/documents?source=Files')).data[0];
      const [save, deletion] = await Promise.all([
        request('POST', '/documents', {
          targets: [{ id: item.id, version: item.version }],
          source: 'Files',
          type: 'Drawing',
          files: [{ id: file, mode: 'Fixed version', upload: choice.upload }],
        }),
        fetch(origin + '/api/projects/' + project + '/files/' + file, {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + tokens.get('admin') },
        }),
      ]);
      if (save.status === 201) {
        expect(deletion.status).toBe(409);
        expect(remove).not.toHaveBeenCalled();
      } else {
        expect(save.status).toBe(404);
        expect(deletion.status).toBe(204);
        expect(remove).toHaveBeenCalledOnce();
      }
    } finally {
      remove.mockRestore();
    }
  });
  it('retains the selected generated drawing after replacement and releases its archive only after unassignment', async () => {
    const storage = await import('../services/objectStorageService.js');
    const remove = vi.spyOn(storage, 'deleteObject').mockResolvedValue(undefined);
    try {
      const item = await create('Drawing'),
        file = randomUUID(),
        archive = randomUUID();
      await pool.query(
        "INSERT INTO project_files(id,project_id,file_name,object_key) VALUES($1,$2,'Generated.pdf','v1')",
        [file, project],
      );
      await pool.query('INSERT INTO pf_drawing_generated_files(file_id,project_id) VALUES($1,$2)', [
        file,
        project,
      ]);
      const choice = (await request('GET', '/documents?source=Files')).data[0];
      const body = {
        targets: [{ id: item.id, version: item.version }],
        source: 'Files',
        type: 'Drawing',
        files: [{ id: file, mode: 'Fixed version', upload: choice.upload }],
      };
      expect((await request('POST', '/documents', body)).status).toBe(201);
      await pool.query(
        `INSERT INTO project_file_versions(id,project_file_id,version_number,file_name,object_key) SELECT $2,id,1,file_name,object_key FROM project_files WHERE id=$1`,
        [file, archive],
      );
      await pool.query("UPDATE project_files SET object_key='v2' WHERE id=$1", [file]);
      expect((await request('POST', '/documents', { ...body, type: 'Stale' })).status).toBe(409);
      const list = '/' + item.id + '/documents';
      const fixed = (await request('GET', list)).data[0];
      expect(fixed).toMatchObject({ current: false, number: 1, mode: 'Fixed version' });
      const del = (path: string) =>
        fetch(origin + '/api/projects/' + project + path, {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + tokens.get('admin') },
        });
      const version = '/files/' + file + '/versions/' + archive;
      expect((await del(version)).status).toBe(409);
      expect(remove).not.toHaveBeenCalled();
      expect((await del('/equipment' + list + '/' + fixed.id)).status).toBe(200);
      expect((await del(version)).status).toBe(204);
      expect(remove).toHaveBeenCalledWith(expect.any(String), 'v1');
    } finally {
      remove.mockRestore();
    }
  });
  async function activeModel(letter: string) {
    const model = randomUUID(),
      pkg = randomUUID(),
      job = randomUUID(),
      report = randomUUID(),
      hash = letter.repeat(64),
      actor = accounts.get('admin');
    const manifest = {
      source: {},
      packageId: pkg,
      label: 'Demo',
      contentFingerprint: hash,
      supportProfile: 'svf-local-7.130.0-v1',
    };
    await pool.query(
      "INSERT INTO model_package_identities VALUES($1,$2,$3,$2,1,'observed-local-file')",
      [pkg, hash, manifest.supportProfile],
    );
    await pool.query(
      "INSERT INTO model_import_jobs(id,project_id,requested_by,idempotency_key,archive_sha256,expected_bytes,owner_token,state) VALUES($1,$2,$3,$4,$5,1,$6,'publishing')",
      [job, project, actor, randomUUID(), hash, randomUUID()],
    );
    await pool.query(
      'INSERT INTO model_validation_reports(id,report,storage_readback) VALUES($1,$2,$3)',
      [
        report,
        {
          reportSchemaVersion: 1,
          status: 'PASS',
          operation: 'verify',
          checks: Object.fromEntries(
            [
              'portableManifest',
              'safeArchive',
              'rawInventory',
              'fingerprint',
              'supportedProfile',
              'nestedReferences',
            ].map((k) => [k, 'PASS']),
          ),
          package: { packageId: pkg },
          manifest,
          contentFingerprint: hash,
          resourceCount: 1,
          totalRawBytes: 1,
        },
        {
          status: 'PASS',
          algorithm: 'SHA-256',
          resourceCount: 1,
          totalBytes: 1,
          verifiedAt: new Date().toISOString(),
        },
      ],
    );
    await pool.query(
      `INSERT INTO model_versions(id,project_id,package_id,content_fingerprint,label,source,schema_version,support_profile,format,sdk_version,entrypoint,prepared_at,imported_at,imported_by,state,health,resource_count,total_bytes,validation_report_id,manifest,storage_prefix,owner_import_id) VALUES($1,$2,$3,$4,'Demo','{}',1,$5,'svf','7.130.0','resources/output/0/0.svf',now(),now(),$6,'ready','healthy',1,1,$7,$8,$9,$10)`,
      [
        model,
        project,
        pkg,
        hash,
        manifest.supportProfile,
        actor,
        report,
        manifest,
        'projects/' + project + '/versions/' + model + '/',
        job,
      ],
    );
    await pool.query(
      'UPDATE project_model_selections SET active_model_version_id=$2,selection_revision=selection_revision+1 WHERE project_id=$1',
      [project, model],
    );
  }
  it('matches equipment without cables, protects manual choices and rechecks identity in a new model', async () => {
    const get = async () => (await request('GET', '/model')).data;
    expect((await get()).scope).toBeNull();
    const first = await create('TT');
    await request('POST', '', { ...input('tt'), orderNo: 'B' });
    await activeModel('a');
    const { scope, groups, cables } = await get();
    expect(cables).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0].items).toHaveLength(2);
    const { componentId, revision } = groups[0];
    const object = {
      objectId: 10,
      name: 'TT',
      objectIdentity: { guid: randomUUID(), sourceFile: 'cad/a.dwg' },
    };
    const scan = (model: unknown, objects: unknown[]) =>
      request('POST', '/model', {
        mode: 'scan',
        scope: model,
        groups: [{ componentId, revision, objects }],
      });
    expect((await scan(scope, [object])).status).toBe(200);
    const prior = (await get()).groups[0].links[0];
    const verify = {
      mode: 'verify',
      scope,
      componentId,
      revision,
      itemId: null,
      object,
      expected: prior.version,
    };
    expect((await request('POST', '/model', verify)).status).toBe(200);
    expect((await request('POST', '/model', verify)).status).toBe(409);
    expect(
      (await request('POST', '/model', { ...verify, itemId: first.id, expected: null })).status,
    ).toBe(200);
    await scan(scope, [{ name: 'other', objectId: 11 }]);
    expect((await get()).groups[0].links[0].verified).toBe(true);
    await activeModel('b');
    expect((await scan(scope, [object])).status).toBe(409);
    const current = await get();
    await scan(current.scope, [
      { ...object, objectIdentity: { ...object.objectIdentity, sourceFile: 'cad/b.dwg' } },
    ]);
    expect((await get()).groups[0].links[0].current).toBe(false);
    await scan(current.scope, [{ ...object, objectId: 55 }]);
    for (const link of (await get()).groups[0].links)
      expect(link).toMatchObject({ verified: true, current: true, objects: [{ objectId: 55 }] });
    await request('PATCH', '/' + first.id, { ...input('NEW'), expectedVersion: first.version });
    expect((await scan(current.scope, [object])).status).toBe(409);
  });
  async function cable(n: number, from: string, to: string) {
    const type = randomUUID(),
      id = randomUUID();
    await pool.query('INSERT INTO cable_types(id,project_id,name) VALUES($1,$2,$3)', [
      type,
      project,
      'Type ' + n,
    ]);
    await pool.query(
      'INSERT INTO cables(id,project_id,cable_id,cable_type_id,tag,from_location,to_location,routing) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [id, project, n, type, 'W-' + n, from, to, n === 1 ? 'TR-01' : null],
    );
    return id;
  }
  const section = async (id: string) => (await request('GET', '/cables?itemId=' + id)).data;
  const ends = async (id: string) => (await request('GET', '/cables?ids=' + id)).data[0];
  it('keeps equipment links independent of model and reports each cable end separately', async () => {
    const id = await cable(1, 'PT', 'JB');
    const item = await create('PT');
    expect((await ends(id)).From).toMatchObject({
      kind: 'Direct',
      candidates: [{ id: item.id }],
      location: { status: 'Unassigned', reason: 'No ready active model' },
    });
    await activeModel('c');
    const { scope } = (await request('GET', '/model')).data;
    expect((await ends(id)).To.location.reason).toBe('Tag not yet searched');
    await pool.query(
      `INSERT INTO pf_endpoint_binding_commands(project_id,actor_id,idempotency_key,kind,request_sha256,request,receipt) VALUES($1,$2,$3,'confirm',$4,$5,$6)`,
      [
        project,
        accounts.get('admin'),
        randomUUID(),
        'a'.repeat(64),
        { schemaVersion: 'wfc.pf.model-location-match-owner.v1', command: { current: scope } },
        {
          schemaVersion: 'wfc.pf.model-location-match-receipt.v1',
          results: [
            { name: 'pt', status: 'ambiguous' },
            { name: 'JB', status: 'missing' },
          ],
        },
      ],
    );
    const result = await ends(id);
    expect(result.From.location.status).toBe('Needs review');
    expect(result.To.location.reason).toBe('No match after model search');
    await pool.query(
      `INSERT INTO cable_versions(id,cable_id,version_number,change_type,change_source,cable_number,cable_type_id,cable_type_name,from_location,to_location)
       SELECT $2,id,1,'create','manual',cable_id,cable_type_id,'Type 1',from_location,to_location FROM cables WHERE id=$1`,
      [id, randomUUID()],
    );
    await pool.query("UPDATE cables SET from_location='NEW' WHERE id=$1", [id]);
    const changed = await ends(id);
    expect(changed.From.location).toMatchObject({
      status: 'Needs review',
      reason: expect.stringContaining('changed'),
    });
    expect(changed.To.location).toEqual(result.To.location);
    await pool.query("UPDATE cables SET from_location='' WHERE id=$1", [id]);
    expect((await ends(id)).From.location.reason).toBe('Empty endpoint');
    await activeModel('d');
    expect((await ends(id)).To.location.reason).toBe('Tag not yet searched');
  });
  const cableExport = (id: string, role: UserRole = 'admin') =>
    fetch(
      origin +
        '/api/projects/' +
        project +
        '/cables/export?equipmentId=' +
        id +
        '&columns=tag&filter=NO_MATCH',
      { headers: { Authorization: 'Bearer ' + tokens.get(role) } },
    );
  it('deduplicates both ends and exports full cable scope, including related and unrouted cables', async () => {
    const first = await cable(1, ' pt-101 ', 'JB');
    const item = await create('PT-101');
    const second = await cable(2, 'JB', 'PLC');
    await cable(3, 'PS', 'PT-101');
    await cable(4, 'PT-101', 'PT-101');
    await cable(5, 'PT-101A', 'PLC');
    const related = {
      kind: 'related',
      itemId: item.id,
      cableId: second,
      reason: 'via JB',
      remove: false,
    };
    expect((await request('POST', '/cables', { ...related, reason: '' })).status).toBe(400);
    expect((await request('POST', '/cables', related)).status).toBe(200);
    expect((await ends(first)).From.kind).toBe('Direct');
    expect((await ends(second)).related[0]).toMatchObject({ id: item.id, reason: 'via JB' });
    const data = await section(item.id);
    expect(data.rows).toHaveLength(4);
    expect(data.rows[3].relation).toContain('From + To');
    expect(data.rows[1].status).toBe('No saved route');
    const out = await cableExport(item.id);
    expect(out.status).toBe(200);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await out.arrayBuffer());
    const sheet = book.worksheets[0];
    expect(sheet.rowCount).toBe(5);
    expect(sheet.getRow(1).values).toEqual(
      expect.arrayContaining(['Relation', 'Via / Reason', 'Routing', 'Connected To']),
    );
    expect(sheet.getRow(3).values).toContain('via JB');
    expect(sheet.getRow(5).values).toContain('From + To · Direct');
    expect((await cableExport(randomUUID())).status).toBe(404);
    await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES ($1,$2)', [
      accounts.get('basic'),
      project,
    ]);
    expect((await request('GET', '/cables?ids=' + first, undefined, 'basic')).status).toBe(200);
    expect((await request('POST', '/cables', related, 'basic')).status).toBe(403);
    expect((await cableExport(item.id, 'basic')).status).toBe(403);
    expect((await request('POST', '/cables', { ...related, remove: true })).status).toBe(200);
    expect((await section(item.id)).rows).toHaveLength(3);
  }, 30000);
  it('rechecks shared tags, conflicting aliases and confirmed ends independently', async () => {
    const a = await create('PT');
    const id = await cable(1, 'PT', 'ALIAS');
    const initial = await ends(id);
    const b = (await request('POST', '', { ...input('PT'), orderNo: 'B' })).data;
    const shared = await ends(id);
    expect(shared.From.kind).toBe('Shared tag');
    const counts = async () =>
      (await request('GET', '?category=instruments&directory=true')).data.cableCounts;
    expect((await counts())[a.id]).toEqual({ total: 1, review: true });
    const action = {
      kind: 'confirm',
      end: 'From',
      cableId: id,
      itemId: b.id,
      remove: false,
      token: shared.From.token,
    };
    expect(
      (await request('POST', '/cables', { ...action, token: initial.From.token })).status,
    ).toBe(409);
    expect((await request('POST', '/cables', action)).status).toBe(200);
    expect((await section(a.id)).rows).toHaveLength(0);
    expect((await counts())[a.id]).toEqual({ total: 0, review: false });
    expect((await counts())[b.id]).toEqual({ total: 1, review: false });
    expect((await workbook('export?category=instruments&cables=none')).worksheets[0].rowCount).toBe(
      2,
    );
    expect((await section(b.id)).rows[0].From.confirmed.id).toBe(b.id);
    const locationId = randomUUID();
    await pool.query(
      "INSERT INTO pf_locations(id,project_id,name,created_by) VALUES($1,$2,'Entry',$3)",
      [locationId, project, accounts.get('admin')],
    );
    await pool.query(
      "INSERT INTO pf_location_aliases(project_id,location_id,normalized_alias,display_alias) VALUES($1,$2,'ALIAS','Alias')",
      [project, locationId],
    );
    expect(
      (
        await request('POST', '/cables', {
          kind: 'location',
          locationId,
          itemId: a.id,
          remove: false,
        })
      ).status,
    ).toBe(200);
    expect((await ends(id)).To.candidates[0].id).toBe(a.id);
    expect((await ends(id)).From.kind).toBe('Confirmed');
    await create('ALIAS');
    expect((await ends(id)).To.kind).toBe('Conflict');
    await pool.query("UPDATE cables SET from_location='Changed' WHERE id=$1", [id]);
    expect((await ends(id)).From.kind).toBe('Review');
    expect((await section(b.id)).rows).toHaveLength(0);
    expect(
      (await request('GET', '/cables?itemId=' + a.id, undefined, 'admin', await createProject()))
        .status,
    ).toBe(404);
  });
  async function workbook(path: string, role: UserRole = 'admin') {
    const res = await fetch(origin + '/api/projects/' + project + '/equipment/' + path, {
      headers: { Authorization: 'Bearer ' + tokens.get(role) },
    });
    if (res.status !== 200) throw Error(res.status + ' ' + (await res.text()));
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await res.arrayBuffer(), { ignoreNodes: ['dataValidations'] });
    return book;
  }
  function fill(sheet: ExcelJS.Worksheet, n: number, values: Record<string, ExcelJS.CellValue>) {
    sheet.getRow(1).eachCell((cell, index) => {
      if (Object.hasOwn(values, cell.text))
        sheet.getRow(n).getCell(index).value = values[cell.text];
    });
  }
  async function upload(
    bytes: ArrayBuffer,
    token?: string,
    options: unknown = {},
    category = 'instruments',
  ) {
    const data = new FormData();
    data.append('file', new Blob([bytes]), 'Instruments.xlsx');
    data.append('category', category);
    data.append('options', JSON.stringify(options));
    if (token) data.append('token', token);
    const res = await fetch(
      origin + '/api/projects/' + project + '/equipment/import/' + (token ? 'commit' : 'preview'),
      { method: 'POST', headers: { Authorization: 'Bearer ' + tokens.get('admin') }, body: data },
    );
    return { status: res.status, ...(await res.json()) };
  }
  it('freezes published rows, supports and fields, rejects stale publication and replays safely', async () => {
    const category = 'instruments',
      date = '2026-06-01',
      id = randomUUID();
    const configure = (version: number, name: string) =>
      request('POST', '/columns', {
        category,
        version,
        fields: [{ id, name, active: true, type: 'text' }],
      });
    const preview = async (tab = category) =>
      (await request('POST', '/revisions/preview', { category: tab })).data;
    const publish = (code: string, token: string, tab = category) =>
      request('POST', '/revisions', { category: tab, code, date, token });
    const ir = await rack(),
      ir2 = await rack('IR02');
    await configure(0, 'Area code');
    const stale = await preview();
    for (let n = 1; n < 12; n++) await create('TT-' + n);
    const data = { ...input(), mountedOnId: ir.id, clientValues: { [id]: '001' } };
    const row = (await request('POST', '', data)).data;
    expect(row.number).toBe(12);
    expect((await publish('04', stale.token)).status).toBe(409);
    const draft = await preview();
    const [a, b] = await Promise.all([publish('04', draft.token), publish('04', draft.token)]);
    expect(a.status).toBe(200);
    expect(b.data).toEqual(a.data);
    expect((await publish('05', draft.token)).status).toBe(409);
    const other = await publish('08', (await preview('consumers')).token, 'consumers');
    expect(other.data.code).toBe('08');
    const next = await preview();
    await configure(1, 'Unit code');
    expect((await publish('05', next.token)).status).toBe(409);
    expect(
      (
        await request('PATCH', '/' + row.id, {
          ...data,
          orderNo: '266DRH-B',
          mountedOnId: ir2.id,
          expectedVersion: 1,
        })
      ).status,
    ).toBe(200);
    const updated = await preview();
    expect(updated.previous.items[11]).toMatchObject({
      id: row.id,
      version: 1,
      mountedOnTag: 'IR01',
    });
    expect((await publish('04', updated.token)).status).toBe(409);
    const second = await publish('05', updated.token);
    expect(second.status).toBe(200);
    const path = '/revisions?category=instruments';
    expect((await request('GET', path)).data.map((r: { code: string }) => r.code)).toEqual([
      '05',
      '04',
    ]);
    await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES ($1,$2)', [
      accounts.get('basic'),
      project,
    ]);
    expect((await request('GET', path + '&id=' + a.data.id, undefined, 'basic')).status).toBe(200);
    expect((await request('POST', '/revisions/preview', { category }, 'basic')).status).toBe(403);
    expect(
      (await request('GET', path + '&id=' + a.data.id, undefined, 'admin', await createProject()))
        .status,
    ).toBe(404);
    expect((await request('GET', path + '&id=' + other.data.id)).status).toBe(404);
    for (const [rev, name, mount, version, order] of [
      [a.data, 'Area code', 'IR01', '1', '266DRH'],
      [second.data, 'Unit code', 'IR02', '2', '266DRH-B'],
    ] as const) {
      const url = 'export?category=instruments&q=NO_MATCH&revisionId=' + rev.id;
      await expect(workbook(url, 'basic')).rejects.toThrow('403');
      const sheet = (await workbook(url)).worksheets[0];
      const values: Record<string, string> = {};
      sheet.getRow(1).eachCell((cell, n) => (values[cell.text] = sheet.getRow(13).getCell(n).text));
      expect(values).toMatchObject({
        [name]: '001',
        'Mounted on': mount,
        'List revision': rev.code,
        'Equipment ID': row.id,
        'Record version': version,
        'Order No.': order,
      });
    }
    expect(await history(row.id)).toHaveLength(2);
  }, 30000);
  it('validates Files references in the publishing project and retains the original name', async () => {
    const category = 'consumers',
      fileId = randomUUID();
    const {
      data: { token },
    } = await request('POST', '/revisions/preview', { category });
    const body = { category, token, fileId, code: '08', date: '2026-03-01', comment: 'Issued' };
    const other = await createProject();
    await pool.query(
      "INSERT INTO project_files(id,project_id,object_key,file_name) VALUES($1,$2,'test','Source.xlsx')",
      [fileId, other],
    );
    expect((await request('POST', '/revisions', body)).status).toBe(400);
    await pool.query('UPDATE project_files SET project_id=$2 WHERE id=$1', [fileId, project]);
    expect((await request('POST', '/revisions', body)).status).toBe(200);
    await pool.query("UPDATE project_files SET file_name='Other.xlsx' WHERE id=$1", [fileId]);
    expect((await request('GET', '/revisions?category=consumers')).data[0]).toMatchObject({
      fileId,
      fileName: 'Source.xlsx',
      comment: 'Issued',
    });
  });
  it('reviews omitted rows and commits the import and issue atomically', async () => {
    const missing = await create('MISSING');
    const book = await workbook('template?category=instruments');
    fill(book.worksheets[0], 2, { Tag: 'NEW', 'Order No.': '012' });
    const bytes = await book.xlsx.writeBuffer();
    const options = {
      supplierId,
      revision: { code: '04', date: '2026-06-01' },
      choices: {} as Record<string, string>,
    };
    const preview = () => upload(bytes, undefined, options);
    expect((await preview()).token).toBeUndefined();
    options.choices['missing' + missing.id] = 'keep';
    expect((await preview()).publication.current.items).toHaveLength(2);
    options.choices['missing' + missing.id] = 'archive';
    const draft = await preview();
    expect(draft.publication.current.items).toHaveLength(1);
    expect((await request('GET', '')).data.items[0].tag).toBe('MISSING');
    const commit = () => upload(bytes, draft.token, options);
    expect((await commit()).committed).toBe(true);
    expect((await commit()).committed).toBe(true);
    expect((await request('GET', '')).data.items[0].tag).toBe('NEW');
    expect((await request('GET', '/revisions?category=instruments')).data).toHaveLength(1);
    fill(book.worksheets[0], 2, { Tag: 'OTHER' });
    const changed = await book.xlsx.writeBuffer();
    const current = (await request('GET', '')).data.items[0];
    expect((await history(current.id))[0].source).toBe('Excel');
    options.choices['missing' + current.id] = 'archive';
    const conflict = await upload(changed, undefined, options);
    expect(conflict.token).toBeTruthy();
    expect((await upload(changed, conflict.token, options)).status).toBe(409);
    expect((await request('GET', '')).data.items.map((i: EquipmentItem) => i.tag)).toEqual(['NEW']);
  }, 30000);
  it('round trips a renamed column, text identifiers, points, versions and replay', async () => {
    const id = randomUUID();
    const field = { id, name: 'Client ID', active: true, type: 'text' };
    const configure = (version: number, patch: object) =>
      request('POST', '/columns', {
        category: 'instruments',
        version,
        fields: [{ ...field, ...patch }],
      });
    expect((await configure(0, { name: ' Tag ' })).status).toBe(400);
    expect((await configure(0, {})).status).toBe(200);
    expect((await request('GET', '?category=consumers')).data.config.fields).toHaveLength(0);
    const book = await workbook('template?category=instruments');
    fill(book.worksheets[0], 2, {
      Tag: '=U1=BT01',
      'Order No.': '00120',
      'Client ID': '0005',
      'Instrument ref': 'I1',
      'Process connection count': 2,
      'Supplied by': 'ACS',
    });
    const sheet = book.getWorksheet('Process connections')!;
    fill(sheet, 2, {
      'Instrument ref': 'I1',
      'Point code': 'HP',
      'Installed by': 'Us',
      'Installed date': '30.04.2026',
    });
    fill(sheet, 3, {
      'Instrument ref': 'I1',
      'Point code': 'LP',
      'Installed by': 'Others',
      'Installed date': new Date('2026-05-02'),
    });
    const bytes = await book.xlsx.writeBuffer();
    expect((await configure(1, { name: 'Unit code' })).status).toBe(200);
    const preview = await upload(bytes);
    expect(preview.messages).toContain('Client ID → Unit code');
    expect(preview.rows[0]).toMatchObject({ status: 'New' });
    expect((await request('GET', '')).data.items).toHaveLength(0);
    const saved = await upload(bytes, preview.token);
    expect(saved.committed).toBe(true);
    expect(await upload(bytes, preview.token)).toEqual(saved);
    expect((await upload(bytes, preview.token, { supplierId })).status).toBe(409);
    const item = (await request('GET', '')).data.items[0];
    expect(item).toMatchObject({
      version: 1,
      number: 1,
      tag: '=U1=BT01',
      orderNo: '00120',
      clientValues: { [id]: '0005' },
      process: {
        points: [
          { code: 'HP', installedDate: '2026-04-30' },
          { code: 'LP', installedDate: '2026-05-02' },
        ],
      },
    });
    const exportBook = await workbook('export?category=instruments');
    const same = await upload(await exportBook.xlsx.writeBuffer());
    expect(same.rows[0]).toMatchObject({ status: 'Unchanged' });
    fill(exportBook.worksheets[0], 2, { 'Order No.': '01-A' });
    const edit = await exportBook.xlsx.writeBuffer();
    const plan = await upload(edit);
    expect(plan.rows[0].status).toBe('Updated');
    expect((await upload(edit, plan.token)).committed).toBe(true);
    expect((await request('GET', '/' + item.id)).data).toMatchObject({
      version: 2,
      number: 1,
      id: item.id,
      orderNo: '01-A',
    });
    expect((await configure(2, { type: 'date' })).status).toBe(400);
    expect((await configure(2, { active: false })).data.counts[id]).toBe(1);
    expect((await upload(bytes)).status).toBe(400);
    expect((await configure(3, {})).data.counts[id]).toBe(1);
  }, 30000);
  it('rejects stale reviews, cycles, bad formulas and wrong tabs before writing', async () => {
    const book = await workbook('template?category=instruments');
    const s = book.worksheets[0];
    fill(s, 2, { Tag: 'A', 'Order No.': '01', 'Mounted on': 'B' });
    fill(s, 3, { Tag: 'B', 'Order No.': '02', 'Mounted on': 'A' });
    const options = { supplierId };
    const review = () => book.xlsx.writeBuffer().then((b) => upload(b, undefined, options));
    expect((await review()).token).toBeUndefined();
    fill(s, 3, { 'Mounted on': null, Tag: { formula: '1+1', result: 2 } });
    expect((await review()).token).toBeUndefined();
    fill(s, 3, { Tag: 'B' });
    const bytes = await book.xlsx.writeBuffer();
    expect((await upload(bytes, undefined, options, 'panels')).status).toBe(400);
    const preview = await upload(bytes, undefined, options);
    expect(preview.token).toBeTruthy();
    await create('C');
    expect((await upload(bytes, preview.token, options)).status).toBe(409);
    expect((await request('GET', '')).data.items).toHaveLength(1);
  }, 30000);
  it('exports all direct rack instruments despite a filter and gates downloads by role', async () => {
    const ir = await rack();
    for (let n = 0; n < 5; n++)
      await request('POST', '', {
        ...input('PT-' + n),
        mountedOnId: ir.id,
        installedDate: n === 4 ? null : '2026-05-12',
      });
    for (const role of ['basic', 'technician'] as const)
      await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES ($1,$2)', [
        accounts.get(role),
        project,
      ]);
    const path = 'export?category=instruments&rackId=' + ir.id + '&q=PT-4';
    await expect(workbook(path, 'basic')).rejects.toThrow('403');
    const out = await workbook(path, 'technician');
    expect(out.getWorksheet('Instruments')!.rowCount).toBe(6);
    expect(out.worksheets[0].getCell('B8').value).toBe(0.8);
    expect((await workbook('export?category=instruments&q=PT-4')).worksheets[0].rowCount).toBe(2);
  }, 30000);
  it('requires individual element confirmations and one assembly review, then reimports unchanged', async () => {
    const target = await rack();
    const book = await workbook('template?category=instruments');
    for (const [index, element] of ['TE', 'TT'].entries())
      fill(book.worksheets[0], index + 2, {
        Tag: 'PT',
        'Order No.': '001',
        Element: element,
        Assembly: 'Yes',
        'Assembly code': 'ASM-01',
        'Mounted on': target.tag,
        'Installed by': 'Us',
      });
    const bytes = await book.xlsx.writeBuffer();
    const incomplete = await upload(bytes, undefined, {
      supplierId,
      choices: { element2: 'TE', element3: 'TT', confirm2: 'yes', assembly: 'yes' },
    });
    expect(incomplete.token).toBeUndefined();
    expect(incomplete.rows[1].status).toBe('Needs review');
    const opts = {
      supplierId,
      choices: {
        element2: 'TE',
        element3: 'TT',
        confirm2: 'yes',
        confirm3: 'yes',
        assembly: 'yes',
      },
    };
    const preview = await upload(bytes, undefined, opts);
    expect(preview.token).toBeTruthy();
    expect((await upload(bytes, preview.token, opts)).committed).toBe(true);
    const list = (await request('GET', '?category=instruments')).data.items;
    expect(list).toHaveLength(2);
    expect(list[0].assemblyId).toBeTruthy();
    expect(list[0].assemblyId).toBe(list[1].assemblyId);
    expect(list[0].mountedOnId).toBe(target.id);
    expect(list[0].version).toBe(1);
    const repeat = await upload(bytes, undefined, { supplierId });
    expect(repeat.rows.map((r: { status: string }) => r.status)).toEqual([
      'Unchanged',
      'Unchanged',
    ]);
    expect((await upload(bytes, repeat.token, { supplierId })).committed).toBe(true);
    expect(await history(list[0].id)).toHaveLength(1);
  }, 30000);
  it('keeps values by ID across column reordering and blocks unknown IDs or stale schema writes', async () => {
    const fields = ['Client ID', 'Loop drawing', 'Package'].map((name) => ({
      id: randomUUID(),
      type: 'text',
      name,
      active: true,
    }));
    await request('POST', '/columns', { category: 'instruments', version: 0, fields });
    const values = { [fields[0].id]: '00017', [fields[2].id]: '01-A' };
    const item = (await request('POST', '', { ...input(), clientValues: values, schemaVersion: 1 }))
      .data;
    const book = await workbook('export?category=instruments');
    const sheet = book.worksheets[0];
    const last = sheet.columnCount;
    for (const n of [1, 2]) {
      const row = sheet.getRow(n);
      const left = row.getCell(last - 2),
        right = row.getCell(last);
      [left.value, right.value] = [right.value, left.value];
    }
    expect((await upload(await book.xlsx.writeBuffer())).rows[0].status).toBe('Unchanged');
    expect(
      (await request('PATCH', '/' + item.id, { ...item, expectedVersion: 1, schemaVersion: 0 }))
        .status,
    ).toBe(409);
    expect(
      (await request('POST', '', { ...input('X'), category: 'consumers', clientValues: values }))
        .status,
    ).toBe(400);
    const other = await createProject();
    const res = await fetch(
      origin + '/api/projects/' + other + '/equipment/template?category=instruments',
      { headers: { Authorization: 'Bearer ' + tokens.get('admin') } },
    );
    expect((await upload(await res.arrayBuffer())).status).toBe(400);
  }, 30000);

  it.each([
    ['panels', 'Panel type', 'MCC', 'equipmentType'],
    ['buttons', 'Related equipment tag', '+DB01', 'servedTag'],
    ['consumers', 'Revision', '04', 'revision'],
    ['others', 'Equipment type', 'Instrument Rack', 'equipmentType'],
  ])(
    'round trips the %s template without modifying other tabs',
    async (category, header, value, property) => {
      const book = await workbook('template?category=' + category);
      expect(book.getWorksheet('Process connections')).toBeUndefined();
      fill(book.worksheets[0], 2, { Tag: '=A01', 'Order No.': '0012', [header]: value });
      const bytes = await book.xlsx.writeBuffer();
      const plan = await upload(bytes, undefined, { supplierId }, category);
      expect(plan.rows[0].status).toBe('New');
      expect((await upload(bytes, plan.token, { supplierId }, category)).committed).toBe(true);
      const list = (await request('GET', '?category=' + category)).data;
      expect(list.items[0]).toMatchObject({
        [property]: value,
        number: 1,
        tag: '=A01',
        orderNo: '0012',
      });
      const out = await workbook('export?category=' + category);
      expect(
        (await upload(await out.xlsx.writeBuffer(), undefined, {}, category)).rows[0].status,
      ).toBe('Unchanged');
    },
    30000,
  );
  it('rejects altered field mappings and invalid calendar cells', async () => {
    const fields = ['Unit', 'Area code'].map((name) => ({
      name,
      id: randomUUID(),
      type: 'text',
      active: true,
    }));
    fields[0].name = 'Client tag';
    expect(
      (await request('POST', '/columns', { category: 'instruments', version: 0, fields })).status,
    ).toBe(200);
    const book = await workbook('template?category=instruments');
    fill(book.worksheets[0], 2, {
      Tag: 'A',
      'Order No.': '01',
      'Installed date': '31.02.2026',
      'Client tag': 'ABC',
    });
    const preview = await upload(await book.xlsx.writeBuffer(), undefined, { supplierId });
    expect(preview.rows[0].status).toBe('Errors');
    expect(preview.rows[0].changes[0]).toContain('Installed date');
    book.getWorksheet('_WFC')!.getCell('A2').value = fields[1].id;
    expect((await upload(await book.xlsx.writeBuffer())).status).toBe(400);
  }, 30000);
  // Only restore into new databases owned by the disposable suite container.
  async function restoreCopy(name: 'equipment_restore' | 'legacy_restore', exclude: string[] = []) {
    const id = container;
    if (!id) throw Error('Missing PostgreSQL container');
    const pg = (...args: string[]) => docker('exec', id, ...args);
    const archive = '/tmp/' + name + '.dump';
    pg('pg_dump', '-U', 'postgres', '-Fc', ...exclude, '-f', archive, 'equipment_test');
    pg('createdb', '-U', 'postgres', name);
    pg('pg_restore', '-U', 'postgres', '--exit-on-error', '-d', name, archive);
    const url = new URL(pool.options.connectionString!);
    url.pathname = '/' + name;
    return new Pool({ connectionString: url.toString() });
  }

  it('adds an empty registry to a project with an existing cable and preserves its route', async () => {
    const { initializeEquipmentSchema } = await import('../services/equipmentSchema.js');
    const id = await cable(1, 'PT-101', 'JB');
    const restored = await restoreCopy('legacy_restore', ['--exclude-table=public.equipment_*']);
    try {
      expect(
        (await restored.query("SELECT to_regclass('equipment_items') AS items")).rows[0].items,
      ).toBeNull();
      await initializeEquipmentSchema(restored);
      await initializeEquipmentSchema(restored);
      expect((await restored.query('SELECT * FROM equipment_items')).rowCount).toBe(0);
      expect(
        (
          await restored.query(
            'SELECT from_location,to_location,routing FROM cables WHERE project_id=$1 AND id=$2',
            [project, id],
          )
        ).rows,
      ).toEqual([{ from_location: 'PT-101', to_location: 'JB', routing: 'TR-01' }]);
    } finally {
      await restored.end();
    }
  }, 60000);

  it('restores a populated registry, issued list and fixed document before repeating migration', async () => {
    const { initializeEquipmentSchema } = await import('../services/equipmentSchema.js');
    const { snapshot } = await import('../services/equipmentRevisions.js');
    const { listEquipment } = await import('../services/equipmentService.js');
    const category = 'instruments';
    const field = randomUUID();
    expect(
      (
        await request('POST', '/columns', {
          category,
          version: 0,
          fields: [{ id: field, name: 'Area', active: true, type: 'text' }],
        })
      ).status,
    ).toBe(200);
    const items: EquipmentItem[] = [];
    for (const tag of ['TE', 'TT']) {
      const result = await request('POST', '', {
        ...input(tag),
        effectiveFrom: '2026-04-01',
        installedBy: 'Us',
        clientValues: { [field]: '001' },
      });
      expect(result.status).toBe(201);
      items.push(result.data);
    }
    const group = await request('POST', '/assemblies', {
      category,
      code: 'PAIR',
      effective: '2026-04-29',
      members: items.map((i) => i.id),
      reviewed: items,
    });
    expect(group.status).toBe(200);
    const draft = await request('POST', '/revisions/preview', { category });
    const issue = await request('POST', '/revisions', {
      category,
      code: '04',
      date: '2026-05-01',
      token: draft.data.token,
    });
    expect(issue.status).toBe(200);
    const file = randomUUID();
    await pool.query(
      "INSERT INTO template_files(id,file_name,object_key) VALUES($1,'Restore-manual.pdf','fixed-manual')",
      [file],
    );
    const manual = (await request('GET', '/documents?source=Documents')).data.find(
      (f: { id: string }) => f.id === file,
    );
    expect(
      (
        await request('POST', '/documents', {
          targets: group.data.map(({ id, version }: EquipmentItem) => ({ id, version })),
          source: 'Documents',
          type: 'Manual',
          files: [{ id: file, mode: 'Fixed version', upload: manual.upload }],
        })
      ).data,
    ).toEqual({ assigned: 2 });

    const cableId = await cable(1, 'JB', 'PLC');
    expect(
      (
        await request('POST', '/cables', {
          kind: 'related',
          itemId: items[0].id,
          cableId,
          reason: 'via JB',
          remove: false,
        })
      ).status,
    ).toBe(200);
    const read = async (db: Pool) => ({
      registry: await listEquipment(db, project, { category }),
      issued: await snapshot(db, project, category, issue.data.id),
      versions: (
        await db.query(
          'SELECT * FROM equipment_item_versions WHERE project_id=$1 ORDER BY item_id,version',
          [project],
        )
      ).rows,
      assignments: (
        await db.query('SELECT * FROM equipment_documents WHERE project_id=$1 ORDER BY item_id', [
          project,
        ])
      ).rows,
    });
    const before = await read(pool);
    expect(before.versions).toHaveLength(4);
    expect(before.assignments).toHaveLength(2);
    expect(before.issued.items).toHaveLength(2);
    for (const item of before.issued.items)
      expect(item).toMatchObject({
        version: 2,
        assemblyId: expect.any(String),
        clientValues: { [field]: '001' },
      });

    const restored = await restoreCopy('equipment_restore');
    try {
      expect((await restored.query('SELECT current_database() AS name')).rows[0].name).toBe(
        'equipment_restore',
      );
      await initializeEquipmentSchema(restored);
      await initializeEquipmentSchema(restored);
      expect(await read(restored)).toEqual(before);
      const links = async () =>
        (await restored.query('SELECT * FROM equipment_cable_links WHERE project_id=$1', [project]))
          .rowCount;
      expect(await links()).toBe(1);
      await restored.query('DELETE FROM cables WHERE project_id=$1', [project]);
      expect(await links()).toBe(0);
      expect(await read(restored)).toEqual(before);
      await restored.query('DELETE FROM projects WHERE id=$1', [project]);
      expect(
        (await restored.query('SELECT * FROM equipment_documents WHERE project_id=$1', [project]))
          .rowCount,
      ).toBe(0);
      expect(
        (await restored.query('SELECT * FROM template_files WHERE id=$1', [file])).rowCount,
      ).toBe(1);
    } finally {
      await restored.end();
    }
  }, 60000);

  it('retains the first and last of 4097 equipment names across model scans without cables', async () => {
    await activeModel('a');
    await pool.query(
      `WITH components AS (
      INSERT INTO equipment_components(project_id,id,tag_key)
      SELECT $1,gen_random_uuid(),'EQ-'||n FROM generate_series(1,4097) n RETURNING *
    ) INSERT INTO equipment_items(project_id,id,component_id,category,number,tag,order_no,order_key,element_key,supplier_id,version)
      SELECT project_id,gen_random_uuid(),id,'instruments',split_part(tag_key,'-',2)::int,tag_key,'001','001','',$2,1 FROM components`,
      [project, supplierId],
    );
    const list = (await request('GET', '?category=instruments')).data.items;
    expect(list).toHaveLength(4097);
    expect(list[0].tag).toBe('EQ-1');
    expect(list.at(-1).tag).toBe('EQ-4097');
    const { scope, groups } = (await request('GET', '/model')).data;
    expect(groups).toHaveLength(4097);
    for (const objectId of [1, 4097]) {
      const name = 'EQ-' + objectId;
      const { componentId, revision } = groups.find((g: { names: string[] }) =>
        g.names.includes(name),
      );
      expect(
        (
          await request('POST', '/model', {
            mode: 'scan',
            scope,
            groups: [{ componentId, revision, objects: [{ objectId, name }] }],
          })
        ).status,
      ).toBe(200);
    }
    const reopened = (await request('GET', '/model')).data.groups;
    for (const n of [1, 4097])
      expect(
        reopened.find((g: { names: string[] }) => g.names.includes('EQ-' + n)).links,
      ).toHaveLength(1);
  }, 30000);
});
