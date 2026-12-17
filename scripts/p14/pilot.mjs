// Run only on an isolated local restore. See docs/p14-pilot.md.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile, realpath, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
const root = await realpath(process.argv[2]);
const key = (await readFile(join(root, 'key'), 'utf8')).trim();
assert.match(key, /^[a-f0-9]{32}$/);
const dir = await realpath(join(root, 'pgdata'));
const port = Number(process.env.P14_PORT || 61743);
assert(Number.isInteger(port) && port >= 49152 && port <= 65535);
Object.assign(process.env, {
  DATABASE_URL: 'postgresql://p14:' + key + '@127.0.0.1:' + port + '/postgres',
  JWT_SECRET: randomUUID(),
  MINIO_ACCESS_KEY: 'offline',
  MINIO_SECRET_KEY: randomUUID(),
  MINIO_ENDPOINT: '127.0.0.1',
  MINIO_PORT: '1',
  WFC_ASSISTANT_URL: '',
  PF_ROOT: join(root, 'pathfinder'),
  PF_ENGINE_DLL: '',
  WFC_CAD_DESIGN_ENABLED: 'false',
});
const { pool, initializeDatabase } = await import('../../server/db.ts');
const read = async (sql, params) => (await pool.query(sql, params)).rows;
const report = { checks: [], requests: [] };
let server, browser;
const accounts = [];
async function seals() {
  const summary = {};
  for (const [table, fields] of Object.entries({
    cables: 'id,project_id,tag,routing,design_length,install_length,cable_write_revision',
    trays: 'id,project_id,name,width_mm,height_mm,length_mm,length_source',
    pf_cable_routing_controls:
      'project_id,cable_id,manual_protected,execution_locked,manual_routing,execution_routing,revision',
    pf_drawing_exports: 'id,project_id,content_sha256,receipt,committed_at',
    pf_drawing_export_files: 'export_id,kind,file_id,object_key,content_sha256,size_bytes',
    project_files: 'id,project_id,object_key,file_name,size_bytes,uploaded_at',
    project_tray_purpose_templates: 'project_id,project_file_id',
    pf_jobs: 'id,project_id,state,total,completed,attempts',
    pf_apply_receipts: 'id,project_id,cable_id,proposal_id,payload_hash,applied_at',
    project_model_selections: '*',
    cad_route_groups: '*',
    cad_route_group_members: '*',
    cad_route_network_publication_history: '*',
  })) {
    const [row] = await read(
      "SELECT count(*)::int AS rows,md5(string_agg(h,'' ORDER BY h)) AS digest FROM (SELECT md5(row_to_json(t)::text) h FROM (SELECT " +
        fields +
        ' FROM ' +
        table +
        ') t) hashed',
    );
    summary[table] = row;
  }
  return summary;
}
try {
  const [db] = await read(
    "SELECT current_user AS role,current_setting('data_directory') AS dir,host(inet_server_addr()) AS host,current_database() AS name",
  );
  assert.equal(db.host, '127.0.0.1');
  assert.equal(db.role, 'p14');
  assert.equal(db.name, 'postgres');
  assert.equal(await realpath(db.dir), dir);
  const projects = await read(
    "SELECT id,project_number,(SELECT count(*) FROM cables c WHERE c.project_id=p.id) cables,(SELECT count(*) FROM trays t WHERE t.project_id=p.id) trays FROM projects p WHERE project_number='P240063' OR project_number LIKE 'P230039%' ORDER BY project_number DESC",
  );
  assert.equal(projects.length, 2);
  report.projects = projects.map(({ project_number, cables, trays }) => ({
    number: project_number,
    cables,
    trays,
  }));
  const before = await seals();
  const baseline = join(root, 'baseline.json');
  try {
    assert.deepEqual(before, JSON.parse(await readFile(baseline, 'utf8')));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    await writeFile(baseline, JSON.stringify(before, null, 2), { flag: 'wx' });
  }
  await initializeDatabase();
  const after = await seals();
  report.migrationDifferences = Object.keys(before).filter(
    (k) => !isDeepStrictEqual(before[k], after[k]),
  );
  assert.deepEqual(report.migrationDifferences, []);
  const files = await read(
    `SELECT f.object_key,f.id,EXISTS(SELECT 1 FROM pf_drawing_export_files x WHERE x.file_id=f.id AND x.object_key=f.object_key) AS confirmed, EXISTS(SELECT 1 FROM project_tray_purpose_templates t WHERE t.project_file_id=f.id) AS assigned FROM project_files f`,
  );
  report.missing = [];
  for (const { object_key, id, confirmed, assigned } of files) {
    assert(!object_key.includes('..') && object_key.startsWith('projects/'));
    try {
      await access(join(root, 'minio', 'wfc-project-files', object_key, 'xl.meta'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      report.missing.push({ id, confirmed, assigned });
    }
  }
  report.verifiedFileMetadata = files.length - report.missing.length;
  report.confirmed = [];
  for (const f of await read(
    'SELECT kind,object_key,size_bytes,content_sha256 FROM pf_drawing_export_files',
  )) {
    // The checked backup has only single-part, single-disk objects. Reject unknown layouts.
    assert(
      f.object_key.startsWith('projects/') &&
        !/[\\:]/.test(f.object_key) &&
        !f.object_key.includes('..'),
    );
    const directory = join(root, 'minio', 'wfc-project-files', f.object_key);
    const versions = (await readdir(directory)).filter((x) => x !== 'xl.meta');
    assert(versions.length <= 1);
    const raw = await readFile(
      versions.length ? join(directory, versions[0], 'part.1') : join(directory, 'xl.meta'),
    );
    const size = Number(f.size_bytes);
    assert(size > 0 && size <= raw.length);
    assert.equal(createHash('sha256').update(raw.subarray(-size)).digest('hex'), f.content_sha256);
    report.confirmed.push(f.kind);
  }
  const { createApp } = await import('../../server/app.ts');
  const { hashPassword } = await import('../../server/auth.ts');
  const app = express();
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.path !== '/api/auth/login') return res.sendStatus(405);
    next();
  });
  app.use(createApp());
  app.use('/api', (_, res) => res.sendStatus(404));
  app.use(express.static(resolve('dist')));
  app.get(/.*/, (_, res) => res.sendFile(resolve('dist/index.html')));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const password = randomUUID() + 'Aa1!',
    hash = await hashPassword(password);
  const sessions = [];
  for (const role of ['basic', 'engineer', 'admin']) {
    const id = randomUUID(),
      email = id + '@example.invalid';
    await pool.query(
      "INSERT INTO users (id,email,password_hash,is_admin,role,first_name,last_name) VALUES($1,$2,$3,$4,$5,'P14','Test')",
      [id, email, hash, role === 'admin', role],
    );
    accounts.push(id);
    if (role !== 'admin')
      await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
        id,
        projects[0].id,
      ]);
    const login = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    assert(token);
    const check = async (route, status, label) => {
      const start = performance.now();
      const res = await fetch(base + route, { headers: { Authorization: 'Bearer ' + token } });
      const body = await res.json();
      report.requests.push({
        role,
        label,
        status: res.status,
        ms: Math.round(performance.now() - start),
      });
      assert.equal(res.status, status, role + ' ' + label + ' HTTP ' + res.status);
      return body;
    };
    await check('/api/variables', role === 'basic' ? 403 : 200, 'catalog');
    for (const [i, p] of projects.entries()) {
      const prefix = '/api/projects/' + p.id,
        denied = role === 'basic' && i === 1;
      await check(prefix, denied ? 403 : 200, 'project ' + i);
      await check(prefix + '/overview', denied ? 403 : 200, 'overview ' + i);
      await check(prefix + '/files', role === 'basic' ? 403 : 200, 'files ' + i);
      await check(prefix + '/trays', denied ? 403 : 200, 'trays ' + i);
      await check(prefix + '/cables', denied ? 403 : 200, 'cables ' + i);
    }
    if (role !== 'basic') sessions.push({ role, token });
  }
  for (const { role, token } of sessions) {
    const { chromium } = createRequire(import.meta.url)('playwright-core');
    browser ??= await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true });
    const page = await browser.newPage({
      viewport: { width: 1366, height: 768 },
      serviceWorkers: 'block',
    });
    const faults = [];
    page.on('pageerror', (e) => {
      faults.push(e.name);
      console.log(e.name);
    });
    page.on('response', (r) => {
      if (r.status() >= 500) faults.push('HTTP ' + r.status());
    });
    await page.route('**/*', (r) =>
      new URL(r.request().url()).origin === base ? r.continue() : r.abort(),
    );
    await page.addInitScript((t) => localStorage.setItem('wfc_auth_token', t), token);
    const cold = performance.now();
    await page.goto(base + '/health', { timeout: 90000 });
    report.checks.push({ role, tab: 'cold health', ms: Math.round(performance.now() - cold) });
    for (const [i, p] of projects.entries()) {
      for (const [tab, selector] of [
        ['files', i ? 'table' : '[role=tabpanel]'],
        ['trays', 'table.eg-table'],
        ['cable-list', 'table.eg-table'],
      ]) {
        const start = performance.now();
        console.log('open', role, i, tab);
        await page.goto(base + '/projects/' + p.id + '?tab=' + tab, { waitUntil: 'commit' });
        await page
          .locator(selector)
          .first()
          .waitFor({ timeout: 20000 })
          .catch(async (e) => {
            console.log('unavailable', await page.title(), await page.locator('table').count());
            throw e;
          });
        report.checks.push({ role, project: i, tab, ms: Math.round(performance.now() - start) });
        if (i === 0 && tab !== 'files') {
          const item = tab === 'trays' ? 'BC044' : '-WG-57119';
          const filter = page.getByLabel(tab === 'trays' ? 'Filter trays' : 'Filter cables', {
            exact: true,
          });
          await filter.fill(item);
          await page.locator('table.eg-table tbody tr').filter({ hasText: item }).first().waitFor();
          await filter.fill('');
          report.checks.at(-1).found = item;
          if (tab === 'trays' && role === 'admin') {
            await page.getByRole('button', { name: 'Compare trays', exact: true }).click();
            const dlg = page.getByRole('dialog');
            const trays = await read(
              "SELECT name,id FROM trays WHERE project_id=$1 AND name IN ('B001','B002','BC044')",
              [p.id],
            );
            for (const [index, name] of ['B001', 'B002', 'BC044'].entries()) {
              await dlg
                .locator('select')
                .nth(index)
                .selectOption(trays.find((t) => t.name === name).id);
            }
            const cap = dlg.locator('input[type=number]');
            await cap.waitFor({ timeout: 30000 });
            await cap.fill('2');
            await dlg.getByRole('button', { name: 'Test row limit' }).click();
            await dlg
              .getByText(/Simulation .*Row cap 2/)
              .first()
              .waitFor();
            await dlg.getByRole('button', { name: 'Close', exact: true }).click();
            report.simulation = true;
          }
        }
      }
    }
    assert.deepEqual(faults, []);
    await page.close();
  }
  assert.deepEqual(await seals(), before);
  report.unchanged = Object.keys(before);
  console.log('HTTP and UI checks', report.requests.length, report.checks.length);
  assert.equal(report.missing.length, 0, 'Missing object metadata. Release blocked.');
} finally {
  await browser?.close();
  server?.close();
  for (const id of accounts) {
    await pool.query('DELETE FROM user_project_access WHERE user_id=$1', [id]);
    await pool.query('DELETE FROM users WHERE id=$1', [id]);
  }
  await writeFile(join(root, 'pilot-expanded.json'), JSON.stringify(report, null, 2));
  await pool.end();
}
