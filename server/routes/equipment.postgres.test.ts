// @vitest-environment node
import { Readable, Writable } from 'node:stream';
import { execFileSync, spawnSync } from 'node:child_process';
import { initializeCableScope } from '../services/progress/scopeSchema.js';
import { scopeTemplate, seedScope } from '../operations/progressScope.js';
import { progressBaseline } from '../operations/progressBaseline.js';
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

  async function createProject(enabled = true) {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO projects(id,project_number,name,customer)
                      VALUES ($1,$2,'Equipment test','Fixture')`,
      [id, `EQ-${id}`],
    );
    if (enabled)
      vi.stubEnv(
        'WFC_PROGRESS_PROJECTS',
        [process.env.WFC_PROGRESS_PROJECTS, id].filter(Boolean).join(','),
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
    vi.stubEnv('WFC_PROGRESS_PROJECTS', '');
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
    const q = 'scope=equipment&period=custom&from=2026-04-28&to=2026-05-01';
    const result = await scopeRequest('progress/report?' + q);
    expect(result.status).toBe(200);
    const period = await result.json();
    for (const bucket of period.breakdown) {
      const dashboard = await on(bucket.to.slice(5));
      expect(bucket.closing).toMatchObject(dashboard.total);
    }
    expect(period).toMatchObject({
      reconciled: true,
      totals: {
        work: { installation: 1, process: 1, physical: 2, members: 2 },
        changes: { installation: 1, process: 1 },
        closing: { installation: { total: 2, done: 2 } },
      },
    });
    const book = await exported(q + '&dataVersion=' + period.dataVersion);
    const activity = book.getWorksheet('Activity')!;
    expect(activity.getColumn(8).values.filter((v) => v === 'Physical')).toHaveLength(4);
    expect(activity.getColumn(8).values.filter((v) => v === 'Derived')).toHaveLength(2);
    expect(book.getWorksheet('Equipment')!.rowCount).toBe(3);
    expect(book.getWorksheet('Changes')!.rowCount).toBe(1 + period.totals.changeCount);
    const details = await scopeRequest(
      'progress/details?' +
        q +
        '&segment=closing&metric=installation&state=Partial&bucket=2026-04-29&dataVersion=' +
        period.dataVersion,
    );
    expect(await details.json()).toMatchObject({
      count: 1,
      rows: [{ assemblyCode: 'PAIR', state: 'Partial', work: { done: 1, total: 2 } }],
    });
  });
  it('isolates versioned equipment report pages, assignments and scopes and preserves HP/LP responsibility', async () => {
    const hp = { id: randomUUID(), code: 'HP', installedBy: 'Us', installedDate: '2026-04-30' };
    const lp = {
      id: randomUUID(),
      code: 'LP',
      installedBy: 'Contractor',
      installedDate: '2026-05-02',
    };
    const payload = {
      ...input('PT'),
      installedBy: 'Us',
      effectiveFrom: '2026-04-01',
      installedDate: '2026-04-29',
      process: { status: 'required', points: [hp, lp] },
    };
    const created = await request('POST', '', payload);
    expect(created.status).toBe(201);
    const query = 'scope=equipment&period=custom&from=2026-04-30&to=2026-05-02';
    const summary = 'progress/report?' + query;
    const details = 'progress/details?' + query + '&segment=work&metric=physical&pageSize=1';
    for (const role of ['basic', 'technician'] as const) {
      expect((await scopeRequest(summary, 'GET', undefined, role)).status).toBe(403);
      await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES ($1,$2)', [
        accounts.get(role),
        project,
      ]);
      for (const path of [summary, details]) {
        expect((await scopeRequest(path, 'GET', undefined, role)).status).toBe(200);
        expect((await scopeRequest(path + '&scope=cables', 'GET', undefined, role)).status).toBe(
          403,
        );
        expect(
          (await scopeRequest(path.replace('equipment', 'cables'), 'GET', undefined, role)).status,
        ).toBe(403);
        expect(
          (await scopeRequest(path, 'GET', undefined, role, await createProject())).status,
        ).toBe(403);
      }
    }
    for (const invalid of ['&category=missing', '&mto=MV', '&installer=invalid'])
      expect((await scopeRequest(summary + invalid)).status).toBe(400);
    expect((await scopeRequest(details + '&domain=cables')).status).toBe(400);
    const report = await (await scopeRequest(summary, 'GET', undefined, 'engineer')).json();
    expect(report.totals.work).toMatchObject({ process: 1, points: 1, physical: 2 });
    expect(report.breakdown[2].work).toMatchObject({ process: 0, points: 0, physical: 1 });
    const versioned = details + '&dataVersion=' + report.dataVersion;
    for (const [index, point] of [hp, lp].entries()) {
      const page = await (await scopeRequest(versioned + '&page=' + (index + 1))).json();
      expect(page).toMatchObject({
        pages: 2,
        count: 2,
        rows: [{ day: point.installedDate, members: [{ points: [point] }] }],
      });
    }
    expect(await history(created.data.id)).toHaveLength(1);
    expect(
      (
        await request('PATCH', '/' + created.data.id, {
          ...payload,
          expectedVersion: 1,
          installedBy: 'Others',
          effectiveFrom: '2026-05-01',
        })
      ).status,
    ).toBe(200);
    expect((await scopeRequest(versioned)).status).toBe(409);
    const updated = await (await scopeRequest(summary)).json();
    expect(updated.totals.changes.installation).toBe(-1);
    expect(updated.totals.closing).toMatchObject(
      (await request('GET', '/progress?asOf=2026-05-02')).data.total,
    );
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
  it('audits a single current register without changing locked routes or counting versions as work', async () => {
    const id = await cable(1, 'PT', 'JB');
    await cable(2, 'PT', 'JB');
    await pool.query(
      `UPDATE cables SET mto='LV', pull_date='2026-01-13', install_length=74, design_length=76,
              connected_to='2026-05-26', connected_from='2026-07-02', tested='2026-08-06'
       WHERE id=$1`,
      [id],
    );
    await pool.query(
      `UPDATE cables SET routing='/CANCELED', remarks='On hold' WHERE project_id=$1 AND cable_id=2`,
      [project],
    );
    await pool.query(
      `INSERT INTO cable_versions (id,cable_id,version_number,change_type,change_source,cable_number,
                cable_type_id,cable_type_name,created_at)
       SELECT gen_random_uuid(),id,n,CASE WHEN n=1 THEN 'create' ELSE 'update' END,'import',
              cable_id,cable_type_id,'Type 1','2026-01-13 23:30:00+00'
       FROM cables CROSS JOIN generate_series(1,2) n WHERE id=$1`,
      [id],
    );
    await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
      accounts.get('technician'),
      project,
    ]);
    await create();
    const snapshot = async () =>
      (
        await pool.query(
          `SELECT c.routing, r.execution_locked, r.execution_routing, r.revision, v.*
       FROM cables c JOIN pf_cable_routing_controls r ON r.cable_id=c.id AND r.project_id=c.project_id
       JOIN cable_versions v ON v.cable_id=c.id WHERE c.id=$1 ORDER BY v.version_number`,
          [id],
        )
      ).rows;
    const before = await snapshot();
    expect(before[0]).toMatchObject({ execution_locked: true, execution_routing: 'TR-01' });
    const read = (projectId: string) => progressBaseline(pool, projectId, 'Europe/Copenhagen');
    const other = await createProject();
    expect(await read(other)).toMatchObject({
      assignments: [],
      cables: { total: { cables: 0 } },
      equipment: { history: { active: 0 } },
    });
    const result = await read(project);
    expect(result).toMatchObject({
      assignments: [{ role: 'technician', assigned: 1 }],
      cables: {
        total: { cables: 2, pulled: 1, bothEnds: 1, tested: 1 },
        byMto: { LV: { cables: 1 }, Unclassified: { cables: 1 } },
        review: { holdHint: 1, cancellationHint: 1 },
        pulledMetres: 74,
        history: {
          versions: 2,
          withoutVersions: 1,
          importVersions: 2,
          verifiedFrom: null,
          firstRecordedDay: '2026-01-14',
          differentDayFromUtc: 2,
        },
      },
      equipment: { history: { active: 1, versions: 1, verifiedFrom: null } },
    });
    expect(result.equipment.total).toEqual(
      (await request('GET', '/progress?asOf=' + result.today)).data.total,
    );
    const overview = (role: UserRole, query: string, id = project) =>
      fetch(origin + '/api/projects/' + id + '/progress/overview?' + query, {
        headers: { Authorization: 'Bearer ' + tokens.get(role) },
      });
    const details = 'asOf=2026-05-26&metric=connectedFrom&state=remaining&group=Electrical';
    const response = await overview('technician', details);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const data = await response.json();
    expect(data).toMatchObject({
      projectId: project,
      coverage: 'incomplete',
      total: { cables: 2, pulled: 1, connectedTo: 1, connectedFrom: 0, bothEnds: 0, tested: 0 },
      filters: { onlyTo: 1, neither: 1, cancellationHint: 1, holdHint: 1 },
      list: {
        count: 1,
        rows: [
          {
            id,
            number: 1,
            dates: {
              pulled: '2026-01-13',
              connectedTo: '2026-05-26',
              connectedFrom: null,
              bothEnds: null,
              tested: null,
            },
          },
        ],
      },
    });
    expect(JSON.stringify(data)).not.toContain('2026-07-02');
    expect((await overview('technician', details, other)).status).toBe(403);
    expect((await overview('basic', details)).status).toBe(403);
    await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
      accounts.get('basic'),
      project,
    ]);
    expect((await overview('basic', details)).status).toBe(200);
    expect((await overview('engineer', details, other)).status).toBe(200);
    expect((await overview('admin', details, randomUUID())).status).toBe(404);
    for (const invalid of [
      'asOf=2026-02-30',
      'asOf=9999-12-31',
      details + '&page=0',
      details + '&projectId=' + other,
      'asOf=2026-01-01&state=remaining',
    ]) {
      expect((await overview('admin', invalid)).status).toBe(400);
    }
    expect(await snapshot()).toEqual(before);
    await expect(read(randomUUID())).rejects.toThrow('UNKNOWN_PROJECT_OR_TIME_ZONE');
    await expect(progressBaseline(pool, project, 'not/a/zone')).rejects.toThrow(
      'UNKNOWN_PROJECT_OR_TIME_ZONE',
    );
  });

  async function scopeRequest(
    path: string,
    method = 'GET',
    body?: unknown,
    role: UserRole = 'admin',
    projectId = project,
  ) {
    return fetch(origin + '/api/projects/' + projectId + '/' + path, {
      method,
      headers: { Authorization: 'Bearer ' + tokens.get(role), 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
  }
  it('retains the chosen tray and support values when the catalog changes', async () => {
    const type = 'Tray ' + randomUUID();
    const supportId = randomUUID();
    await pool.query('INSERT INTO material_trays(id,tray_type,weight_kg_per_m) VALUES($1,$2,3)', [randomUUID(), type]);
    await pool.query('INSERT INTO material_supports(id,support_type,weight_kg) VALUES($1,$2,4)', [supportId, type]);
    const created = await scopeRequest('trays', 'POST', { name: 'TR-001', type });
    expect(created.status).toBe(201);
    const tray = (await created.json()).tray;
    expect(tray.materialSnapshot.material.weightKgPerM).toBe(3);
    const { syncProjectSupportSnapshots } = await import('../services/projectCatalogSnapshotService.js');
    const { withTransaction } = await import('../utils/transaction.js');
    const assign = (distance: number) => withTransaction(client =>
      syncProjectSupportSnapshots(client, project, { [type]: { distance, supportId } }),
    );
    await assign(2);
    await pool.query('UPDATE material_trays SET weight_kg_per_m=9 WHERE tray_type=$1', [type]);
    await pool.query('UPDATE material_supports SET weight_kg=10 WHERE id=$1', [supportId]);
    await assign(3);
    const updated = await scopeRequest('trays/' + tray.id, 'PATCH', { type, lengthMm: 5000 });
    expect(updated.status).toBe(200);
    expect((await updated.json()).tray.materialSnapshot.material.weightKgPerM).toBe(3);
    const { rows } = await pool.query(
      'SELECT support_snapshot FROM project_support_distances WHERE project_id=$1 AND tray_type=$2',
      [project, type],
    );
    expect(rows[0].support_snapshot.material.weightKg).toBe(4);
  });

  it('isolates default materials, rejects stale edits and replays a committed addition once', async () => {
    const id = await cable(1, 'PT', 'JB');
    const type = (await pool.query('SELECT cable_type_id FROM cables WHERE id=$1', [id])).rows[0].cable_type_id;
    const blocked = await scopeRequest('cable-types/' + type + '?onlyIfUnused=true', 'DELETE');
    expect(blocked.status).toBe(409);
    const sourceMaterialId = randomUUID();
    await pool.query(
      'INSERT INTO material_cable_installation_materials(id,type,manufacturer) VALUES($1,$2,$3)',
      [sourceMaterialId, 'Clamp ' + sourceMaterialId, 'Original'],
    );
    const add = (key: string) => fetch(
      origin + '/api/projects/' + project + '/cable-types/' + type + '/default-materials',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + tokens.get('admin'),
          'Content-Type': 'application/json',
          'If-Match': '0',
          'Idempotency-Key': key,
        },
        body: JSON.stringify({ sourceMaterialId }),
      },
    );
    const key = randomUUID();
    const first = await add(key);
    expect(first.status).toBe(201);
    const saved = await first.json();
    expect((await (await add(key)).json()).defaultMaterial.id).toBe(saved.defaultMaterial.id);
    expect((await add(randomUUID())).status).toBe(409);
    await pool.query("UPDATE material_cable_installation_materials SET manufacturer='New' WHERE id=$1", [sourceMaterialId]);
    const read = async () => (await (await scopeRequest('cables/' + id + '/details')).json()).cableMaterials;
    const materials = await read();
    expect(materials).toHaveLength(1);
    expect(materials[0].materialSnapshot.values.manufacturer).toBe('Original');
    expect(await read()).toEqual(materials);
    expect((await pool.query('SELECT 1 FROM cable_materials WHERE cable_id=$1', [id])).rowCount).toBe(0);
    const patch = await scopeRequest('cables/' + id + '/materials/' + materials[0].id, 'PATCH', { quantity: 3 });
    expect(patch.status).toBe(200);
    expect(await read()).toMatchObject([{ id: materials[0].id, quantity: 3, inheritedOverride: true }]);
  });

  async function progress(day: string, options = '') {
    const response = await scopeRequest('progress/overview?asOf=' + day + options);
    expect(response.status).toBe(200);
    return response.json();
  }
  const baseline = (cables: unknown[]) => ({
    projectId: project,
    verifiedFrom: '2026-04-01',
    revision: 'Checked R04',
    actorId: accounts.get('admin'),
    cables,
  });
  const initial = (id: string, number: number, from = '2026-04-01') => ({
    id,
    number,
    tag: 'W-' + number,
    periods: [{ from, status: 'active', mto: null }],
  });
  async function confirmScope(data: unknown) {
    const preview = await seedScope(pool, data);
    expect(preview.applied).toBe(false);
    return seedScope(pool, data, preview.digest);
  }
  async function exported(path: string, role: UserRole = 'admin') {
    const res = await scopeRequest('progress/export.xlsx?' + path, 'GET', undefined, role);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('.xlsx');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await res.arrayBuffer());
    for (const sheet of book.worksheets) {
      expect(sheet.autoFilter).toBeTruthy();
      expect(sheet.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
    }
    return book;
  }
  it('exports a dedicated weekly equipment matrix with dated work and totals', async () => {
    const created = await request('POST', '', {
      ...input(),
      installedBy: 'Us',
      effectiveFrom: '2026-04-01',
      installedDate: '2026-04-29',
    });
    expect(created.status).toBe(201);
    const query = { scope: 'equipment', period: 'weekly', layout: 'mto', anchor: '2026-04-29' };
    const q = new URLSearchParams(query);
    const report = await (await scopeRequest('progress/report?' + q)).json();
    expect(report.weekly.rows[0]).toMatchObject({ metric: 'installation', week: 1, closing: 1 });
    q.set('dataVersion', report.dataVersion);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await (await scopeRequest('progress/export.xlsx?' + q)).arrayBuffer());
    const sheet = book.getWorksheet('Weekly equipment')!;
    expect(sheet.getCell('J4').value).toEqual(new Date('2026-04-29'));
    expect(sheet.getCell('J5').value).toBe(1);
    expect(sheet.getCell('O5').value).toBe(1);
    expect(book.worksheets).toHaveLength(1);
    const pdf = await scopeRequest('progress/export.pdf?' + q);
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
  }, 30000);
  it('exports and issues a weekly MTO matrix with typed dates, quantities and versioned design lengths', async () => {
    const id = await cable(1, 'A', 'B');
    await pool.query(
      "UPDATE cables SET delivery='2JCP',design_length=90,pull_date='2026-08-10',install_length=74,connected_from='2026-08-13' WHERE id=$1",
      [id],
    );
    await confirmScope(baseline([initial(id, 1)]));
    const query = { scope: 'cables', period: 'weekly', anchor: '2026-08-10', layout: 'mto' };
    const q = new URLSearchParams(query);
    const get = async () => (await scopeRequest('progress/report?' + q)).json();
    const report = await get();
    expect(report.weeklyMto.rows[0]).toMatchObject({
      type: 'Type 1',
      delivery: '2JCP',
      plan: 90,
      week: 74,
    });
    expect(report.weeklyMto.rows.at(-1)).toMatchObject({ plan: 1, week: 0.5 });
    expect(
      (await scopeRequest('progress/report?' + q.toString().replace('weekly', 'monthly'))).status,
    ).toBe(400);
    const url = 'progress/export.xlsx?' + q + '&dataVersion=' + report.dataVersion;
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await (await scopeRequest(url)).arrayBuffer());
    const sheet = book.worksheets[0];
    expect(book.worksheets).toHaveLength(1);
    expect(sheet.name).toBe('Detailed weekly report');
    expect(sheet.getCell('H4').value).toEqual(new Date('2026-08-10'));
    expect(sheet.getCell('O5').value).toBe(74);
    expect(sheet.getCell('K8').value).toBe(0.5);
    const result = await scopeRequest('progress/issues', 'POST', {
      query,
      dataVersion: report.dataVersion,
    });
    expect(result.status).toBe(201);
    const { issue } = await result.json();
    const archive = async (layout: string) =>
      (await scopeRequest('progress/issues?scope=cables' + layout)).json();
    expect((await archive('')).issues).toHaveLength(0);
    expect((await archive('&layout=mto')).issues[0].id).toBe(issue.id);
    expect((await scopeRequest('progress/issues/' + issue.id + '/pdf?scope=cables')).status).toBe(
      404,
    );
    const pdf = await scopeRequest('progress/issues/' + issue.id + '/pdf?scope=cables&layout=mto');
    expect(pdf.headers.get('content-type')).toContain('application/pdf');
    await pool.query('UPDATE cables SET design_length=91 WHERE id=$1', [id]);
    expect((await scopeRequest(url)).status).toBe(409);
    expect((await get()).weeklyMto.rows[0].plan).toBe(91);
    const scheduled = await scopeRequest('progress/schedules', 'POST', { query });
    expect(scheduled.status).toBe(201);
    const { nextOn, id: jobId } = await scheduled.json();
    expect((await archive('')).schedules).toHaveLength(0);
    expect((await archive('&layout=mto')).schedules).toHaveLength(1);
    vi.stubEnv('WFC_PROGRESS_PROJECTS', '');
    const { runSchedules } = await import('../services/progress/schedules.js');
    await runSchedules(new Date(nextOn + 'T10:00:00Z'));
    const auto = (await archive('&layout=mto')).issues[0];
    expect(auto).toMatchObject({ scheduled: true, query: { layout: 'mto' } });
    expect((await archive('')).issues).toHaveLength(0);
    expect((await scopeRequest('progress/schedules/' + jobId, 'DELETE')).status).toBe(204);
  });
  it('locks issued progress files, rejects stale previews and preserves earlier revisions', async () => {
    const id = await cable(1, 'A', 'B');
    await pool.query("UPDATE cables SET pull_date='2026-04-29',install_length=74 WHERE id=$1", [
      id,
    ]);
    await confirmScope(baseline([initial(id, 1)]));
    const query = { scope: 'both', period: 'weekly', anchor: '2026-04-29' };
    const q = new URLSearchParams(query);
    const preview = async () =>
      (await (await scopeRequest('progress/report?' + q)).json()).dataVersion;
    const body = { query, dataVersion: await preview() };
    const endpoint = 'progress/issues';
    const current = 'progress/export.pdf?' + q + '&dataVersion=' + body.dataVersion;
    expect((await scopeRequest(current)).headers.get('content-type')).toContain('application/pdf');
    expect((await scopeRequest(endpoint, 'POST', body, 'engineer')).status).toBe(403);
    for (const role of ['engineer', 'basic', 'technician'] as const) {
      await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
        accounts.get(role),
        project,
      ]);
    }
    for (const role of ['technician', 'basic'] as const) {
      expect((await scopeRequest(endpoint, 'POST', body, role)).status).toBe(403);
      expect((await scopeRequest(endpoint + '?scope=both', 'GET', undefined, role)).status).toBe(
        403,
      );
    }
    const issued = await scopeRequest(endpoint, 'POST', body, 'engineer');
    expect(issued.status).toBe(201);
    const { issue } = await issued.json();
    expect(issue).toMatchObject({
      number: 1,
      revision: 1,
      author: 'engineer@equipment.invalid',
      scheduled: false,
      ...body,
    });
    const repeated = await scopeRequest(endpoint, 'POST', body);
    expect(repeated.status).toBe(200);
    expect((await repeated.json()).issue.id).toBe(issue.id);
    const path = endpoint + '/' + issue.id + '/';
    const pdf = path + 'pdf?scope=both';
    const excel = path + 'xlsx?scope=both';
    expect((await scopeRequest(pdf, 'GET', undefined, 'admin', await createProject())).status).toBe(
      404,
    );
    expect(
      (await scopeRequest(path + 'pdf?scope=equipment', 'GET', undefined, 'technician')).status,
    ).toBe(404);
    const bytes = async (path: string) =>
      Buffer.from(await (await scopeRequest(path)).arrayBuffer());
    const original = await bytes(pdf),
      workbook = await bytes(excel);
    expect(original.subarray(0, 5).toString()).toBe('%PDF-');
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(workbook.buffer);
    expect(JSON.stringify(book.worksheets[0].getSheetValues())).toContain('PR-0001-R01');
    expect(JSON.stringify(book.worksheets.map((s) => s.getSheetValues()))).toContain('W-1');
    await pool.query("UPDATE cables SET tag='CHANGED',pull_date='2026-05-10' WHERE id=$1", [id]);
    expect((await scopeRequest(current)).status).toBe(409);
    expect((await scopeRequest(endpoint, 'POST', body)).status).toBe(409);
    const second = await scopeRequest(endpoint, 'POST', { query, dataVersion: await preview() });
    expect((await second.json()).issue).toMatchObject({ number: 1, revision: 2 });
    const archive = await (await scopeRequest(endpoint + '?scope=both')).json();
    expect(archive.issues.map((row: { revision: number }) => row.revision)).toEqual([2, 1]);
    expect((await bytes(pdf)).equals(original)).toBe(true);
    expect((await bytes(excel)).equals(workbook)).toBe(true);
    const {
      rows: [saved],
    } = await pool.query('SELECT snapshot FROM progress_issues WHERE id=$1', [issue.id]);
    expect(saved.snapshot.preview.dataVersion).toBe(body.dataVersion);
    expect(saved.snapshot.rules.balance).toContain('Opening');
    expect(saved.snapshot.stamp.author).toBe('engineer@equipment.invalid');
    expect(saved.snapshot.equipmentRows.inventory).toEqual([]);
    expect(JSON.stringify(saved.snapshot.cableRows.inventory)).toContain('W-1');
    await expect(
      pool.query("UPDATE progress_issues SET author='other' WHERE id=$1", [issue.id]),
    ).rejects.toThrow('immutable');
    await expect(pool.query('DELETE FROM progress_issues WHERE id=$1', [issue.id])).rejects.toThrow(
      'immutable',
    );
  });

  it('blocks issued progress revisions when an opening balance cannot be reconciled', async () => {
    const id = await cable(1, 'A', 'B');
    await confirmScope(baseline([initial(id, 1, '2026-04-15')]));
    const query = { scope: 'cables', period: 'custom', from: '2026-03-28', to: '2026-04-03' };
    const report = await (
      await scopeRequest('progress/report?' + new URLSearchParams(query))
    ).json();
    expect(report.reconciled).toBe(false);
    const rejected = await scopeRequest('progress/issues', 'POST', {
      query,
      dataVersion: report.dataVersion,
    });
    expect(rejected.status).toBe(409);
    expect((await rejected.json()).error).toContain('reconciliation');
    expect((await (await scopeRequest('progress/issues?scope=cables')).json()).issues).toEqual([]);
  });

  it('runs scheduled progress reports only for enabled projects and authorized authors', async () => {
    const { runSchedules, schedulePeriod } = await import('../services/progress/schedules.js');
    const query = {
      scope: 'equipment',
      period: 'daily',
      anchor: '2026-04-29',
      installer: 'Us',
    } as const;
    expect(schedulePeriod({ ...query, period: 'weekly' }, '2026-12-31')).toMatchObject({
      previous: '2026-12-27',
      nextOn: '2027-01-04',
    });
    expect(schedulePeriod({ ...query, period: 'monthly' }, '2024-02-29')).toMatchObject({
      previous: '2024-01-31',
      nextOn: '2024-03-01',
    });
    const url = 'progress/schedules';
    const list = 'progress/issues?scope=equipment';
    for (const role of ['engineer', 'technician', 'basic'] as const) {
      await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
        accounts.get(role),
        project,
      ]);
    }
    expect(
      (
        await scopeRequest(url, 'POST', {
          query: { scope: 'equipment', period: 'custom', from: query.anchor, to: query.anchor },
        })
      ).status,
    ).toBe(400);
    expect((await scopeRequest(url, 'POST', { query }, 'technician')).status).toBe(403);
    const { id, nextOn } = await (await scopeRequest(url, 'POST', { query }, 'engineer')).json();
    expect(
      (await scopeRequest(url, 'POST', { query: { ...query, anchor: '2026-04-01' } })).status,
    ).toBe(409);
    const now = new Date(nextOn + 'T00:01:00Z');
    const read = async (role: UserRole = 'admin') =>
      (await scopeRequest(list, 'GET', undefined, role)).json();
    // The previous UTC noon is still the previous calendar day in Europe/Sofia.
    await runSchedules(new Date(+now - 12 * 60 * 60 * 1000));
    const enabled = process.env.WFC_PROGRESS_PROJECTS;
    vi.stubEnv('WFC_PROGRESS_PROJECTS', randomUUID());
    await runSchedules(now);
    vi.stubEnv('WFC_PROGRESS_PROJECTS', enabled);
    expect((await read()).issues).toHaveLength(0);
    await Promise.all([runSchedules(now), runSchedules(now)]);
    await runSchedules(now);
    const result = await read('technician');
    expect(result.schedules).toEqual([]);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({
      scheduled: true,
      from: new Date(+now - 86400000).toISOString().slice(0, 10),
      query: { installer: 'Us' },
    });
    const file = 'progress/issues/' + result.issues[0].id + '/pdf?scope=equipment';
    expect((await scopeRequest(file, 'GET', undefined, 'technician')).status).toBe(200);
    expect((await scopeRequest(file, 'GET', undefined, 'basic')).status).toBe(403);
    await pool.query('DELETE FROM user_project_access WHERE project_id=$1 AND user_id=$2', [
      project,
      accounts.get('engineer'),
    ]);
    await runSchedules(new Date(+now + 86400000));
    expect((await read()).schedules[0].error).toContain('permission');
    expect(
      (await scopeRequest(url + '/' + id, 'DELETE', undefined, 'admin', await createProject()))
        .status,
    ).toBe(404);
    expect((await scopeRequest(url + '/' + id, 'DELETE')).status).toBe(204);
    expect((await read()).issues).toHaveLength(1);
  });
  it('returns a review protocol instead of approving equal counts with divergent dates or tags', async () => {
    const id = await cable(1, 'A', 'B');
    await pool.query("UPDATE cables SET pull_date='2026-04-30',install_length=74 WHERE id=$1", [
      id,
    ]);
    await confirmScope(baseline([initial(id, 1)]));
    const input = {
      kind: 'test',
      source: '<b>reference</b>',
      projectId: project,
      timeZone: 'UTC',
      daily: '2026-04-30',
      weekly: '2026-04-30',
      monthly: '2026-04-30',
      custom: { from: '2026-04-29', to: '2026-05-01' },
      operations: [{ id, tag: '=W-2', day: '2026-04-29', operation: 'pulled', length: 76 }],
    };
    const run = (...flags: string[]) =>
      spawnSync(
        process.execPath,
        ['--import', 'tsx', 'server/operations/progressPilot.ts', '-', ...flags],
        { input: JSON.stringify(input), encoding: 'utf8', timeout: 15000 },
      );
    const result = run();
    expect(result.status).toBe(2);
    const report = JSON.parse(result.stdout);
    expect(report.status).toBe('REVIEW');
    expect(report.siteReview.signature).toBeNull();
    expect(report.periods[0].differences[0].reason).toBe('ONLY_WFC');
    expect(report.periods[1]).toMatchObject({
      actualCount: 1,
      manualCount: 1,
      matched: false,
      differences: [
        {
          reason: 'MISMATCH',
          manual: [{ id, tag: '=W-2', length: 76 }],
          wfc: [{ id, tag: 'W-1', length: 74 }],
        },
      ],
    });
    const md = run('--markdown');
    expect(md.status).toBe(2);
    expect(md.stdout).toContain('Има отклонения');
    expect(md.stdout).toContain('=W-2');
    expect(md.stdout).toContain('Причина и решение');
  }, 35000);
  it('rehearses the progress pilot on a restored copy with 10000 cables and 1003 equipment items', async () => {
    const first = await cable(1, 'PT', 'JB');
    // Keep an independent expected ledger. SQL only supplies identities, never
    // calculated work, dates or counters for the comparison.
    await pool.query(
      `INSERT INTO cables(id,project_id,cable_id,cable_type_id,tag)
      SELECT gen_random_uuid(),project_id,n,cable_type_id,'W-'||n
      FROM cables CROSS JOIN generate_series(2,10000) n WHERE id=$1`,
      [first],
    );
    await pool.query(
      `UPDATE cables SET pull_date='2026-04-28',install_length=74,
      connected_from=CASE WHEN cable_id<=5000 THEN DATE '2026-04-29' END,
      connected_to=CASE WHEN cable_id<=2500 THEN DATE '2026-04-30' END,
      tested=CASE WHEN cable_id<=1000 THEN DATE '2026-05-01' END WHERE project_id=$1`,
      [project],
    );
    await pool.query(
      `INSERT INTO cable_versions (id,cable_id,version_number,change_type,change_source,cable_number,cable_type_id,cable_type_name)
      SELECT gen_random_uuid(),id,1,'create','import',cable_id,cable_type_id,'Type 1' FROM cables WHERE id=$1`,
      [first],
    );
    const cables = (
      await pool.query(
        'SELECT id,cable_id AS number FROM cables WHERE project_id=$1 ORDER BY cable_id',
        [project],
      )
    ).rows;
    const operations: unknown[] = [];
    for (const { id, number } of cables) {
      const base = { id, tag: 'W-' + number };
      operations.push({ ...base, operation: 'pulled', day: '2026-04-28', length: 74 });
      if (number < 5001)
        operations.push({ ...base, operation: 'connectedFrom', day: '2026-04-29' });
      if (number < 2501) operations.push({ ...base, operation: 'connectedTo', day: '2026-04-30' });
      if (number < 1001) operations.push({ ...base, operation: 'tested', day: '2026-05-01' });
    }
    await pool.query(
      `INSERT INTO equipment_components(project_id,id,tag_key)
      SELECT $1,gen_random_uuid(),'m-'||n FROM generate_series(1,1000) n`,
      [project],
    );
    await pool.query(
      `INSERT INTO equipment_items(project_id,id,component_id,category,number,tag,order_no,order_key,element_key,version,installed_by,installed_date)
      SELECT $1,id,id,'consumers',substr(tag_key,3)::int,upper(tag_key),'A','a','',1,'Us','2026-04-27'
      FROM equipment_components WHERE project_id=$1`,
      [project],
    );
    const motors = await pool.query(
      `INSERT INTO equipment_item_versions(project_id,item_id,version,operation_id,actor_id,actor_name,changed_at,snapshot)
      SELECT project_id,id,1,gen_random_uuid(),$2,'Pilot','2026-04-01',
      jsonb_build_object('id',id,'projectId',project_id,'category',category,'number',number,'tag',tag,'orderNo',order_no,'supplierName','Test','installedBy',installed_by,'installedDate',installed_date,'effectiveFrom','2026-04-01','version',1,'archived',false)
      FROM equipment_items WHERE project_id=$1 RETURNING item_id AS id,snapshot->>'number' AS number`,
      [project, accounts.get('admin')],
    );
    for (const { id, number } of motors.rows)
      operations.push({
        id,
        tag: 'M-' + number,
        operation: 'members',
        day: '2026-04-27',
        installer: 'Us',
      });
    const instruments = [];
    for (const [tag, day] of [
      ['TE', '2026-04-29'],
      ['TT', '2026-04-30'],
      ['PT', '2026-04-29'],
    ]) {
      const points =
        tag === 'PT'
          ? [
              { id: randomUUID(), code: 'HP', installedBy: 'Us', installedDate: '2026-04-30' },
              { id: randomUUID(), code: 'LP', installedBy: 'Vendor', installedDate: '2026-05-02' },
            ]
          : [];
      const item = await request('POST', '', {
        ...input(tag),
        effectiveFrom: '2026-04-01',
        installedDate: day,
        installedBy: 'Us',
        process: points.length
          ? { status: 'required', points }
          : { status: 'na', reason: 'No process connection' },
      });
      expect(item.status, JSON.stringify(item.data)).toBe(201);
      const { id } = item.data;
      if (tag !== 'PT') instruments.push(item.data);
      operations.push({ id, tag, operation: 'members', day, installer: 'Us' });
      for (const point of points)
        operations.push({
          id,
          tag,
          operation: 'physical',
          day: point.installedDate,
          installer: point.installedBy,
          pointId: point.id,
          code: point.code,
        });
    }
    const group = await request('POST', '/assemblies', {
      category: 'instruments',
      code: 'PAIR',
      effective: '2026-04-10',
      members: instruments.map((i) => i.id),
      reviewed: instruments,
    });
    expect(group.status).toBe(200);
    const locked = async (db: Pool) =>
      (
        await db.query(
          `SELECT c.routing,r.execution_locked,r.execution_routing,r.revision,v.*
      FROM cables c JOIN pf_cable_routing_controls r ON r.cable_id=c.id AND r.project_id=c.project_id
      JOIN cable_versions v ON v.cable_id=c.id WHERE c.id=$1`,
          [first],
        )
      ).rows;
    const before = await locked(pool);
    expect(before[0]).toMatchObject({ execution_locked: true, execution_routing: 'TR-01' });
    // Only the disposable container owned by this test can be a restore target.
    const run = (...args: string[]) => docker('exec', container!, ...args);
    run('pg_dump', '-U', 'postgres', '-Fc', '-f', '/pilot.dump', 'equipment_test');
    run('createdb', '-U', 'postgres', 'pilot_copy');
    run('pg_restore', '-U', 'postgres', '--exit-on-error', '-d', 'pilot_copy', '/pilot.dump');
    const url = new URL(pool.options.connectionString!);
    url.pathname = '/pilot_copy';
    const { Pool: CopyPool } = await import('pg');
    const copy = new CopyPool({ connectionString: url.href });
    try {
      expect(await locked(copy)).toEqual(before);
      const counts = async (db: Pool) => {
        const audit = await progressBaseline(db, project, 'Europe/Copenhagen');
        return { cables: audit.cables.total, equipment: audit.equipment.total };
      };
      const current = await counts(pool);
      expect(await counts(copy)).toEqual(current);
      await initializeCableScope(copy);
      const revision = baseline(cables.map((c) => initial(c.id, c.number, '2026-03-01')));
      const plan = { ...revision, verifiedFrom: '2026-03-01' };
      const preview = await seedScope(copy, plan);
      expect((await seedScope(copy, plan, preview.digest)).applied).toBe(true);
      expect(await counts(copy)).toEqual(current);
      await copy.query('ANALYZE');
      const manual = {
        projectId: project,
        timeZone: 'Europe/Copenhagen',
        kind: 'test',
        source: 'P06 independent test ledger',
        daily: '2026-04-30',
        weekly: '2026-04-30',
        monthly: '2026-04-30',
        custom: { from: '2026-04-29', to: '2026-05-02' },
        operations,
      };
      const protocol = JSON.parse(
        execFileSync(
          process.execPath,
          ['--import', 'tsx', 'server/operations/progressPilot.ts', '-', '--explain'],
          {
            encoding: 'utf8',
            input: JSON.stringify(manual),
            env: { ...process.env, DATABASE_URL: url.href },
            timeout: 90000,
            maxBuffer: 16000000,
          },
        ),
      );
      expect(protocol.status).toBe('MATCH');
      expect(protocol.periods.map((p: { actualCount: number }) => p.actualCount)).toEqual([
        2502, 19505, 18504, 8505,
      ]);
      expect(protocol.periods[1].weekDays).toHaveLength(7);
      expect(protocol.periods[1].equipment.totals.work).toMatchObject({
        members: 1003,
        installation: 1002,
        physical: 2,
        points: 1,
        process: 1,
      });
      expect(protocol.periods[2].cables.totals.work.pulledMetres).toBe(740000);
      expect(protocol.plans.cables.rows).toBe(10000);
      expect(protocol.plans.equipment.rows).toBe(1003);
      expect(protocol.workbook.bytes).toBeGreaterThan(0);
      expect(await locked(copy)).toEqual(before);
      expect(await counts(copy)).toEqual(current);
      if (process.env.WFC_PILOT_EVIDENCE) {
        const { writeFile } = await import('node:fs/promises');
        await writeFile(
          process.env.WFC_PILOT_EVIDENCE,
          JSON.stringify(
            {
              ...protocol,
              checks: {
                restored: true,
                lockedRouteAndVersionUnchanged: true,
                baselineCountsUnchanged: true,
              },
              current,
            },
            null,
            2,
          ) + '\n',
          { flag: 'wx' },
        );
      }
    } finally {
      await copy.end();
    }
  }, 150000);
  it('scopes the pilot to assigned UUIDs and rolls back UI and API without disabling archive protection', async () => {
    const other = await createProject(false);
    const id = await cable(1, 'A', 'B');
    const settings = async (id: string) =>
      (await (await scopeRequest('?compact=1', 'GET', undefined, 'admin', id)).json()).project;
    expect((await settings(project)).progressEnabled).toBe(true);
    expect((await settings(other)).progressEnabled).toBe(false);
    const q = 'scope=both&period=daily&anchor=2026-04-29';
    const report = await (await scopeRequest('progress/report?' + q)).json();
    expect(report.dataVersion).toBeTruthy();
    expect(
      (await scopeRequest('progress/report?' + q, 'GET', undefined, 'admin', other)).status,
    ).toBe(404);
    vi.stubEnv('WFC_PROGRESS_PROJECTS', other);
    expect((await settings(project)).progressEnabled).toBe(false);
    for (const url of [
      'overview?asOf=2026-04-29',
      'report?' + q,
      'details?' + q + '&segment=work&domain=cables',
      'export.xlsx?' + q + '&dataVersion=' + report.dataVersion,
      'cables/' + id + '/scope',
    ])
      expect((await scopeRequest('progress/' + url)).status).toBe(404);
    expect((await scopeRequest('progress/cables/' + id + '/scope', 'PATCH', {})).status).toBe(404);
    expect((await request('GET', '/progress?asOf=2026-04-29')).status).toBe(200);
    expect((await scopeRequest('cables/' + id, 'DELETE')).ok).toBe(true);
    expect(
      (await pool.query('SELECT 1 FROM project_cable_archives WHERE cable_uuid=$1', [id])).rowCount,
    ).toBe(1);
    vi.stubEnv('WFC_PROGRESS_PROJECTS', other + ', ' + project.toUpperCase());
    expect((await scopeRequest('progress/report?' + q)).status).toBe(200);
  });
  it('rolls back a failed section without inventing zeros or granting a combined version', async () => {
    await cable(1, 'A', 'B');
    const history = await import('../services/progress/equipmentHistory.js');
    const spy = vi.spyOn(history, 'readEquipmentHistory').mockImplementationOnce(async (db) => {
      await db.query('SELECT 1 / 0');
      return undefined;
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const path = 'progress/report?scope=both&period=daily&anchor=2026-04-29';
      const report = await (await scopeRequest(path)).json();
      expect(report.cables.totals.closing.cables).toBe(1);
      expect(report.equipment).toBeUndefined();
      expect(report.dataVersion).toBeNull();
      const retry = await (await scopeRequest(path)).json();
      expect(retry.dataVersion).toBeTruthy();
      expect(retry.cables.dataVersion).toBe(report.cables.dataVersion);
    } finally {
      spy.mockRestore();
      log.mockRestore();
    }
  });
  it('reads past the cursor boundary, releases the snapshot and stops writing on cancellation', async () => {
    const first = await cable(1, 'A', 'B');
    await pool.query(
      `INSERT INTO cables(id,project_id,cable_id,cable_type_id,tag)
      SELECT gen_random_uuid(),project_id,n,cable_type_id,'W-'||n
      FROM cables CROSS JOIN generate_series(2,513) n WHERE id=$1`,
      [first],
    );
    const { loadPreview } = await import('../services/progress/preview.js');
    const { writeWorkbook } = await import('../services/progress/workbook.js');
    const ctrl = new AbortController();
    const { withTransaction } = await import('../utils/transaction.js');
    const result = await withTransaction(async (db) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      return loadPreview(
        db,
        project,
        { scope: 'cables', period: 'daily', anchor: '2026-04-29' },
        true,
        ctrl.signal,
      );
    });
    expect(result?.cableRows?.inventory).toHaveLength(513);
    expect(pool.idleCount).toBe(pool.totalCount);
    const sink = new Writable({
      write(_chunk, _encoding, done) {
        done();
      },
    });
    try {
      const writing = writeWorkbook(result!, sink, ctrl.signal);
      setImmediate(() => ctrl.abort());
      await expect(writing).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      sink.destroy();
    }
  });
  it('exports Both across all pages with typed dates, literal tags and independent counts bound to the preview', async () => {
    const first = await cable(1, 'PT', 'JB');
    await pool.query(
      `INSERT INTO cables(id,project_id,cable_id,cable_type_id,tag)
      SELECT gen_random_uuid(),project_id,n,cable_type_id,'W-'||n
      FROM cables CROSS JOIN generate_series(2,27) n WHERE id=$1`,
      [first],
    );
    const ids = (
      await pool.query('SELECT id,cable_id FROM cables WHERE project_id=$1 ORDER BY cable_id', [
        project,
      ])
    ).rows;
    await confirmScope(baseline(ids.map((r) => initial(r.id, r.cable_id))));
    await pool.query(
      `UPDATE cables SET tag=CASE WHEN cable_id=1 THEN '=H1+2' ELSE tag END,
       pull_date='2026-04-29',install_length=CASE WHEN cable_id<27 THEN 74 END,
       tested='2026-08-06',connected_from='2026-04-29',connected_to='2026-04-30' WHERE project_id=$1`,
      [project],
    );
    expect(
      (
        await request('POST', '', {
          ...input('PT'),
          installedBy: 'Us',
          effectiveFrom: '2026-04-01',
          installedDate: '2026-04-29',
          process: {
            status: 'required',
            points: [
              { id: randomUUID(), code: 'HP', installedBy: 'Us', installedDate: '2026-04-30' },
            ],
          },
        })
      ).status,
    ).toBe(201);
    const q =
      'scope=both&period=custom&from=2026-04-29&to=2026-04-30&category=instruments&status=active';
    const report = await (await scopeRequest('progress/report?' + q)).json();
    expect(report.cables.totals.work.pulled).toBe(27);
    expect(report.equipment.totals.work).toMatchObject({
      members: 1,
      installation: 1,
      process: 1,
      physical: 1,
      points: 1,
    });
    const params = q + '&dataVersion=' + report.dataVersion;
    const details = 'progress/details?' + params + '&segment=work';
    for (const invalid of ['', '&domain=equipment&metric=pulled', '&domain=cables&state=Complete'])
      expect((await scopeRequest(details + invalid)).status).toBe(400);
    const rows = [];
    for (const page of [1, 2]) {
      const result = await (
        await scopeRequest(details + '&domain=cables&metric=pulled&page=' + page)
      ).json();
      expect(result).toMatchObject({ pages: 2, count: 27, dataVersion: report.dataVersion });
      rows.push(...result.rows);
    }
    expect((await (await scopeRequest(details + '&domain=equipment')).json()).count).toBe(2);
    const book = await exported(params, 'engineer');
    expect(book.worksheets.map((s) => s.name)).toEqual([
      'Summary',
      'Breakdown',
      'Cable details',
      'Equipment details',
      'Cables',
      'Equipment',
      'Process points',
      'Activity',
      'Changes',
      'To clarify',
    ]);
    const cableDetails = book.getWorksheet('Cable details')!;
    expect(cableDetails.getColumn(4).values.filter((v) => v === 'Pulled')).toHaveLength(27);
    expect(cableDetails.getColumn(3).values).toContain('=H1+2');
    expect(book.getWorksheet('Equipment details')!.getColumn(2).values).toContain('Installation');
    const cables = book.getWorksheet('Cables')!;
    expect(cables.rowCount).toBe(28);
    expect(cables.getColumn(19).values.slice(2).sort()).toEqual(rows.map((r) => r.id).sort());
    const tag = cables.getColumn(2).values.indexOf('=H1+2');
    expect(cables.getRow(tag).getCell(2).type).toBe(ExcelJS.ValueType.String);
    expect(cables.getRow(tag).getCell(7).value).toEqual(new Date('2026-04-29'));
    expect(cables.getRow(tag).getCell(10).value).toBeNull();
    expect(cables.getRow(tag).getCell(11).value).toBe(74);
    const summary = book.getWorksheet('Summary')!;
    expect(summary.getCell('E3').value).toBe(report.cables.totals.work.pulled);
    expect(summary.getCell('J3').value).toBe(1);
    expect(
      book
        .getWorksheet('Activity')!
        .getColumn(8)
        .values.filter((v) => v === 'Physical'),
    ).toHaveLength(83);
    expect(book.getWorksheet('Equipment')!.rowCount).toBe(2);
    expect(book.getWorksheet('Process points')!.getCell('B2').value).toBe('HP');
    expect(book.getWorksheet('To clarify')!.rowCount).toBe(1 + report.cables.totals.issueCount);
    const url = 'progress/export.xlsx?' + params;
    for (const invalid of [
      q,
      q + '&dataVersion=bad',
      params + '&page=2',
      params + '&dataVersion=' + report.dataVersion,
    ])
      expect((await scopeRequest('progress/export.xlsx?' + invalid)).status).toBe(400);
    expect((await scopeRequest(url, 'GET', undefined, 'admin', await createProject())).status).toBe(
      409,
    );
    expect((await scopeRequest(url + '&installer=Us')).status).toBe(409);
    await request('POST', '', { ...input('PT2'), effectiveFrom: '2026-04-01' });
    expect((await scopeRequest(url)).status).toBe(409);
    expect((await scopeRequest(details + '&domain=cables')).status).toBe(409);
    const newer = await (await scopeRequest('progress/report?' + q)).json();
    await pool.query('UPDATE cables SET pull_date=null WHERE id=$1', [first]);
    expect((await scopeRequest(url.replace(report.dataVersion, newer.dataVersion))).status).toBe(
      409,
    );
  });
  it('enforces export roles, assignment and scope even on empty reports', async () => {
    const query = 'period=daily&anchor=2026-05-02&scope=equipment';
    const { dataVersion } = await (await scopeRequest('progress/report?' + query)).json();
    const params = query + '&dataVersion=' + dataVersion;
    const path = 'progress/export.xlsx?' + params;
    for (const role of ['basic', 'technician'] as const) {
      expect((await scopeRequest(path, 'GET', undefined, role)).status).toBe(403);
      await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES ($1,$2)', [
        accounts.get(role),
        project,
      ]);
      for (const invalid of [
        path + '&scope=both',
        path.replace('equipment', 'both'),
        path.replace('equipment', 'cables'),
        'progress/report?' + query.replace('equipment', 'both'),
        'progress/details?' + query.replace('equipment', 'both') + '&domain=equipment&segment=work',
      ])
        expect((await scopeRequest(invalid, 'GET', undefined, role)).status).toBe(403);
    }
    expect((await scopeRequest(path, 'GET', undefined, 'basic')).status).toBe(403);
    const book = await exported(params, 'technician');
    expect(book.getWorksheet('Cables')).toBeUndefined();
    expect(book.getWorksheet('Activity')!.rowCount).toBe(1);
  });
  it('serves versioned period reports with project access, stable detail pages and corrected work dates', async () => {
    const first = await cable(1, 'PT', 'JB'),
      second = await cable(2, 'PT', 'JB');
    await pool.query(
      "UPDATE cables SET pull_date='2026-04-30',install_length=74,connected_to='2026-05-01',tested='2026-08-06' WHERE project_id=$1",
      [project],
    );
    await confirmScope(baseline([initial(first, 1), initial(second, 2)]));
    const query = 'scope=cables&period=monthly&anchor=2026-05-01';
    const url = 'progress/report?' + query;
    const details = 'progress/details?' + query + '&segment=work&metric=connectedTo&pageSize=1';
    for (const role of ['basic', 'technician'] as const) {
      await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES ($1,$2)', [
        accounts.get(role),
        project,
      ]);
      for (const path of [url, details])
        expect((await scopeRequest(path, 'GET', undefined, role)).status).toBe(403);
    }
    for (const invalid of [
      '&from=2026-04-30',
      '&groupBy=month',
      '&scope=both',
      '&projectId=' + randomUUID(),
    ])
      expect((await scopeRequest(url + invalid)).status).toBe(400);
    expect((await scopeRequest(details + '&bucket=2026-06-05')).status).toBe(400);
    expect((await scopeRequest(details + '&pageSize=500')).status).toBe(400);
    const snapshot = async () =>
      (
        await pool.query(
          'SELECT c.*, (SELECT count(*) FROM cable_versions v WHERE v.cable_id=c.id) versions FROM cables c WHERE project_id=$1 ORDER BY id',
          [project],
        )
      ).rows;
    const before = await snapshot();
    const res = await scopeRequest(url, 'GET', undefined, 'engineer');
    expect(res.status).toBe(200);
    const report = await res.json();
    expect(report).toMatchObject({
      projectId: project,
      coverage: { opening: true, closing: true },
      totals: {
        opening: { pulled: 2, pulledMetres: 148 },
        work: { pulled: 0, connectedTo: 2 },
        closing: { tested: 0 },
      },
      reconciled: true,
    });
    const versioned = details + '&dataVersion=' + report.dataVersion;
    for (const [index, id] of [first, second].entries()) {
      const page = await scopeRequest(
        versioned + '&page=' + (index + 1),
        'GET',
        undefined,
        'engineer',
      );
      expect(await page.json()).toMatchObject({
        count: 2,
        pages: 2,
        rows: [{ id, day: '2026-05-01', dates: { tested: null }, typeName: 'Type ' + (index + 1) }],
      });
    }
    expect(
      (await (await scopeRequest(url + '&typeId=' + before[0].cable_type_id)).json()).totals.closing
        .cables,
    ).toBe(1);
    expect(await snapshot()).toEqual(before);
    expect(
      (await scopeRequest(versioned, 'GET', undefined, 'admin', await createProject())).status,
    ).toBe(409);
    for (let i = 0; i < 2; i++)
      await pool.query("UPDATE cables SET pull_date='2026-05-01' WHERE id=$1", [first]);
    expect((await scopeRequest(versioned)).status).toBe(409);
    expect((await (await scopeRequest(url)).json()).totals.work.pulled).toBe(1);
    expect(
      (await (await scopeRequest(url.replace('05-01', '04-01'))).json()).totals.work.pulled,
    ).toBe(1);
  });
  it('keeps period work and signed effects for a deleted cable and agrees with Overview on closing', async () => {
    const id = await cable(1, 'PT', 'JB');
    await pool.query("UPDATE cables SET pull_date='2026-05-04',install_length=74 WHERE id=$1", [
      id,
    ]);
    await confirmScope(baseline([initial(id, 1)]));
    expect((await scopeRequest('cables/' + id, 'DELETE')).ok).toBe(true);
    const day = (
      await pool.query(
        'SELECT removed_on::text AS day FROM project_cable_archives WHERE cable_uuid=$1',
        [id],
      )
    ).rows[0].day;
    const q = '?scope=cables&period=custom&from=2026-05-01&to=' + day;
    const report = await (await scopeRequest('progress/report' + q)).json();
    expect(report).toMatchObject({
      reconciled: true,
      totals: {
        opening: { cables: 1 },
        work: { pulled: 1 },
        changes: { pulled: -1, pulledMetres: -74 },
        closing: { cables: 0 },
      },
    });
    const book = await exported(q.slice(1) + '&dataVersion=' + report.dataVersion);
    expect(book.getWorksheet('Equipment')).toBeUndefined();
    expect(book.getWorksheet('Process points')).toBeUndefined();
    expect(book.getWorksheet('Cables')!.getCell('Q2').value).toBe(false);
    expect(book.getWorksheet('Activity')!.getCell('I2').value).toBe(false);
    expect(book.getWorksheet('Changes')!.rowCount).toBe(1 + report.totals.changeCount);
    expect(report.totals.closing).toMatchObject((await progress(day)).total);
    const details = await (await scopeRequest('progress/details' + q + '&segment=work')).json();
    expect(details.rows).toMatchObject([
      { id, archived: true, inClosingScope: false, operation: 'pulled', installLength: 74 },
    ]);
  });
  it('keeps the approved April denominator after twenty May additions and scopes cancellation, hold and reinstatement', async () => {
    const first = await cable(1, 'PT', 'JB');
    await pool.query("UPDATE cables SET pull_date='2026-04-08', install_length=74 WHERE id=$1", [
      first,
    ]);
    const items = [initial(first, 1)];
    for (let n = 2; n <= 21; n++) items.push(initial(await cable(n, 'A', 'B'), n, '2026-05-01'));
    const data = baseline(items);
    const preview = await seedScope(pool, data);
    expect(preview).toMatchObject({ opening: 1, closing: 21, applied: false });
    expect((await progress('2026-04-30')).coverage).toBe('incomplete');
    await expect(seedScope(pool, data, 'wrong')).rejects.toThrow('Preview changed');
    expect((await seedScope(pool, data, preview.digest)).applied).toBe(true);
    await expect(seedScope(pool, data)).rejects.toThrow('already exists');
    expect(await progress('2026-04-30')).toMatchObject({
      coverage: 'verified',
      total: { cables: 1, pulled: 1 },
    });
    expect((await progress('2026-03-31')).coverage).toBe('incomplete');
    expect((await progress('2026-05-01')).total.cables).toBe(21);
    const path = 'progress/cables/' + first + '/scope';
    const current = await (await scopeRequest(path)).json();
    const update = {
      expectedEvent: current.eventId,
      status: 'cancelled',
      reason: 'Change order 7',
      effectiveOn: '2026-05-02',
    };
    expect((await scopeRequest(path, 'PATCH', update, 'basic')).status).toBe(403);
    expect((await scopeRequest(path, 'PATCH', update, 'engineer')).status).toBe(403);
    expect((await scopeRequest(path, 'PATCH', update, 'admin', await createProject())).status).toBe(
      404,
    );
    expect((await scopeRequest(path, 'PATCH', { ...update, reason: ' ' })).status).toBe(400);
    const cancelled = await scopeRequest(path, 'PATCH', update);
    expect(cancelled.status).toBe(200);
    expect((await scopeRequest(path, 'PATCH', update)).status).toBe(409);
    expect((await progress('2026-05-02')).total).toMatchObject({ cables: 20, pulled: 0 });
    const held = await scopeRequest(path, 'PATCH', {
      ...update,
      expectedEvent: (await cancelled.json()).eventId,
      status: 'onHold',
      effectiveOn: '2026-05-04',
    });
    expect(held.status).toBe(200);
    expect(await progress('2026-05-04', '&filter=onHold')).toMatchObject({
      total: { cables: 21 },
      list: { count: 1, rows: [{ id: first, onHold: true }] },
    });
    const active = await scopeRequest(path, 'PATCH', {
      ...update,
      expectedEvent: (await held.json()).eventId,
      status: 'active',
      effectiveOn: '2026-05-05',
    });
    expect(active.status).toBe(200);
    expect((await progress('2026-05-05')).filters.onHold).toBe(0);
    expect((await progress('2026-04-30')).total.cables).toBe(1);
    expect(
      (await pool.query('SELECT routing FROM cables WHERE id=$1', [first])).rows[0].routing,
    ).toBe('TR-01');
  });

  it.each(['cable', 'type', 'clear'] as const)(
    'archives facts and versions atomically on %s removal',
    async (mode) => {
      const id = await cable(1, 'PT', 'JB');
      const type = (
        await pool.query(
          `UPDATE cables SET pull_date='2026-04-12',install_length=74 WHERE id=$1 RETURNING cable_type_id`,
          [id],
        )
      ).rows[0].cable_type_id;
      await pool.query(
        `INSERT INTO cable_versions (id,cable_id,version_number,change_type,change_source,cable_number,cable_type_id,cable_type_name)
      SELECT gen_random_uuid(),$1,n,'update','manual',1,$2,'Type 1' FROM generate_series(1,2) n`,
        [id, type],
      );
      await confirmScope(baseline([initial(id, 1)]));
      const db = await pool.connect();
      try {
        await db.query('BEGIN');
        await db.query('DELETE FROM cables WHERE id=$1', [id]);
        expect(
          (await db.query('SELECT 1 FROM project_cable_archives WHERE cable_uuid=$1', [id]))
            .rowCount,
        ).toBe(1);
        await db.query('ROLLBACK');
      } finally {
        db.release();
      }
      expect(
        (await pool.query('SELECT 1 FROM project_cable_archives WHERE cable_uuid=$1', [id]))
          .rowCount,
      ).toBe(0);
      const result =
        mode === 'clear'
          ? await scopeRequest('clear-data', 'POST', { cableTypes: true })
          : await scopeRequest(mode === 'type' ? 'cable-types/' + type : 'cables/' + id, 'DELETE');
      expect(result.ok).toBe(true);
      const archive = (
        await pool.query(
          `SELECT actor_id,versions,snapshot,removed_on::text AS day
      FROM project_cable_archives WHERE cable_uuid=$1`,
          [id],
        )
      ).rows[0];
      expect(archive.actor_id).toBe(accounts.get('admin'));
      expect(archive.versions.map((v: { version_number: number }) => v.version_number)).toEqual([
        1, 2,
      ]);
      expect(archive.snapshot.install_length).toBe(74);
      expect(
        (await pool.query('SELECT 1 FROM cable_versions WHERE cable_id=$1', [id])).rowCount,
      ).toBe(0);
      expect(await progress('2026-04-30', '&metric=pulled&state=completed')).toMatchObject({
        coverage: 'verified',
        total: { cables: 1, pulled: 1 },
        list: { count: 1, rows: [{ id, archived: true, dates: { pulled: '2026-04-12' } }] },
      });
      expect((await progress(archive.day)).total.cables).toBe(0);
      await pool.query('DELETE FROM projects WHERE id=$1', [project]);
      for (const table of [
        'project_cable_scope_events',
        'project_cable_archives',
        'project_cable_scope_baselines',
      ])
        expect(
          (await pool.query('SELECT 1 FROM ' + table + ' WHERE project_id=$1', [project])).rowCount,
        ).toBe(0);
    },
  );

  it('records Excel inserts only on commit and preserves a cancelled status through MTO changes and replays', async () => {
    const id = await cable(1, 'PT', 'JB');
    await confirmScope(baseline([initial(id, 1)]));
    await initializeCableScope(pool);
    async function upload(mto: string, preview = false) {
      const book = new ExcelJS.Workbook();
      book.addWorksheet('Cables').addRows([
        ['Cable Id', 'Type', 'Tag', 'MTO'],
        [2, 'Type 1', 'W-2', mto],
      ]);
      const body = new FormData();
      body.append(
        'file',
        new Blob([new Uint8Array(await book.xlsx.writeBuffer())], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        'scope.xlsx',
      );
      const result = await fetch(
        origin + '/api/projects/' + project + '/cables/import?preview=' + preview,
        {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + tokens.get('admin') },
          body,
        },
      );
      const data = await result.json();
      expect(result.status, JSON.stringify(data)).toBe(200);
      return data.summary;
    }
    const imports = async () =>
      (
        await pool.query(
          "SELECT * FROM project_cable_scope_events WHERE project_id=$1 AND source='import' ORDER BY event_id",
          [project],
        )
      ).rows;
    await upload('LV', true);
    expect(await imports()).toHaveLength(0);
    expect((await upload('LV')).inserted).toBe(1);
    expect((await upload('LV')).unchanged).toBe(1);
    const entries = await imports();
    expect(entries).toMatchObject([
      { actor_id: accounts.get('admin'), status: 'active', mto: 'LV' },
    ]);
    const path = 'progress/cables/' + entries[0].cable_uuid + '/scope';
    const current = await (await scopeRequest(path)).json();
    expect((await progress(current.today)).total.cables).toBe(2);
    expect((await progress('2026-04-30')).total.cables).toBe(1);
    expect(
      (
        await scopeRequest(path, 'PATCH', {
          status: 'cancelled',
          expectedEvent: current.eventId,
          effectiveOn: current.today,
          reason: 'Rev 3',
        })
      ).ok,
    ).toBe(true);
    expect((await upload('MV')).updated).toBe(1);
    expect(await imports()).toMatchObject([{ mto: 'LV' }, { mto: 'MV', status: 'cancelled' }]);
    expect((await progress(current.today)).total.cables).toBe(1);
    expect(
      (
        await pool.query(
          'SELECT status FROM project_cable_scope_periods WHERE project_id=$1 AND cable_uuid=$2',
          [project, entries[0].cable_uuid],
        )
      ).rows,
    ).toEqual([{ status: 'cancelled' }]);
  });

  it('starts a new history for copied register rows and deletes live project data with its project', async () => {
    const id = await cable(1, 'PT', 'JB');
    await confirmScope(baseline([initial(id, 1)]));
    const copy = await createProject(),
      type = randomUUID(),
      copyId = randomUUID();
    await pool.query("INSERT INTO cable_types(id,project_id,name) VALUES($1,$2,'Type 1')", [
      type,
      copy,
    ]);
    await pool.query(
      'INSERT INTO cables(id,project_id,cable_id,cable_type_id,tag) SELECT $1,$2,cable_id,$3,tag FROM cables WHERE id=$4',
      [copyId, copy, type, id],
    );
    const db = await pool.connect();
    try {
      const template = await scopeTemplate(db, copy);
      expect(template).toMatchObject({
        verifiedFrom: null,
        cables: [{ id: copyId, number: 1, periods: [{ status: 'active' }] }],
      });
      expect(template.cables[0].periods[0].from).not.toBe('2026-04-01');
    } finally {
      db.release();
    }
    const overview = await scopeRequest(
      'progress/overview?asOf=2026-04-30',
      'GET',
      undefined,
      'admin',
      copy,
    );
    expect(await overview.json()).toMatchObject({ coverage: 'incomplete', verifiedFrom: null });
    await pool.query('DELETE FROM projects WHERE id=$1', [copy]);
    expect(
      (await pool.query('SELECT 1 FROM project_cable_scope_events WHERE project_id=$1', [copy]))
        .rowCount,
    ).toBe(0);
    expect(await progress('2026-04-30')).toMatchObject({
      coverage: 'verified',
      total: { cables: 1 },
    });
  });

  it('requires a start for legacy removals and retains same-day removals without inventing a day in scope', async () => {
    const old = await cable(1, 'PT', 'JB');
    // Simulate the register before the capture trigger was installed.
    await pool.query(
      'DELETE FROM project_cable_scope_events WHERE project_id=$1 AND cable_uuid=$2',
      [project, old],
    );
    const addedToday = await cable(2, 'PT', 'JB');
    await pool.query('DELETE FROM cables WHERE project_id=$1', [project]);
    const db = await pool.connect();
    try {
      const { cables } = await scopeTemplate(db, project);
      const legacy = cables.find((c) => c.id === old)!;
      const transient = cables.find((c) => c.id === addedToday)!;
      expect(legacy.periods).toMatchObject([{ from: null }, { status: 'removed' }]);
      expect(transient.periods).toMatchObject([{ status: 'removed' }]);
      await expect(
        seedScope(pool, baseline([{ ...legacy, periods: legacy.periods.slice(1) }, transient])),
      ).rejects.toThrow('Missing scope before removal');
      const checked = { ...legacy, periods: [...initial(old, 1).periods, legacy.periods[1]] };
      await confirmScope(baseline([checked, transient]));
      expect((await progress('2026-04-30')).total.cables).toBe(1);
    } finally {
      db.release();
    }
  });

  it('verifies a complete revision, rejects stale previews and recovers a documented pre-migration archive', async () => {
    const id = await cable(1, 'PT', 'JB');
    const first = initial(id, 1);
    await expect(seedScope(pool, baseline([]))).rejects.toThrow('Missing UUID');
    await expect(seedScope(pool, baseline([first, first]))).rejects.toThrow('Duplicate');
    await expect(
      seedScope(pool, baseline([{ ...first, periods: [...first.periods, ...first.periods] }])),
    ).rejects.toThrow('period order');
    const recovered = {
      ...initial(randomUUID(), 2),
      periods: [...first.periods, { from: '2026-05-15', status: 'removed', mto: null }],
      archive: {
        revision: '01',
        from_location: 'A',
        to_location: 'B',
        install_length: 51,
        pull_date: '2026-04-23',
        connected_from: null,
        connected_to: null,
        tested: null,
      },
    };
    const data = baseline([first, recovered]);
    const preview = await seedScope(pool, data);
    await pool.query("UPDATE cables SET mto='MV' WHERE id=$1", [id]);
    await pool.query('UPDATE cables SET mto=NULL WHERE id=$1', [id]);
    await expect(seedScope(pool, data, preview.digest)).rejects.toThrow('Preview changed');
    await confirmScope(data);
    expect((await progress('2026-04-30')).total).toMatchObject({ cables: 2, pulled: 1 });
    expect((await progress('2026-05-15')).total).toMatchObject({ cables: 1, pulled: 0 });
    await pool.query("UPDATE cables SET mto='Control' WHERE id=$1", [id]);
    expect((await progress('2026-05-15')).groups.Unclassified.cables).toBe(1);
    const current = await (await scopeRequest('progress/cables/' + id + '/scope')).json();
    expect((await progress(current.today)).groups.Control.cables).toBe(1);
    expect(
      (
        await pool.query(
          `SELECT 1 FROM project_cable_scope_periods WHERE project_id=$1 AND valid_from>=valid_until`,
          [project],
        )
      ).rowCount,
    ).toBe(0);
  });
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
  it('imports free text without registering companies and explains new row numbers', async () => {
    const book = await workbook('template?category=panels');
    const sheet = book.worksheets[0];
    const names = { supplierName: 'KVT', installedBy: '2JCP' };
    fill(sheet, 2, {
      'No.': '1',
      Tag: '+FU10',
      'Order No.': 'TEST-10',
      'Supplied by': names.supplierName,
      'Installed by': names.installedBy,
    });
    const preview = (token?: string) =>
      book.xlsx.writeBuffer().then((bytes) => upload(bytes, token, {}, 'panels'));
    expect((await preview()).rows[0].changes.join(' ')).toContain('Clear No.');
    fill(sheet, 2, { 'No.': null });
    const bytes = await book.xlsx.writeBuffer();
    const plan = await upload(bytes, undefined, {}, 'panels');
    expect(plan.token).toBeTruthy();
    expect((await upload(bytes, plan.token, {}, 'panels')).committed).toBe(true);
    const item = (await request('GET', '?category=panels')).data.items[0];
    expect(item).toMatchObject(names);
    expect(item.supplierId).toBeUndefined();
  });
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
