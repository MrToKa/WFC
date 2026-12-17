// Run with TEST_CATALOG_DATABASE_URL set to a disposable database, node --import tsx scripts/test-report-catalog.mjs
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import pg from 'pg';

if (!process.env.TEST_CATALOG_DATABASE_URL) throw new Error('Provide a dedicated test database.');
const uri = new URL(process.env.TEST_CATALOG_DATABASE_URL);
const schema = 'catalog_test_' + randomUUID().replaceAll('-', '');
const setup = new pg.Pool({ connectionString: uri.href });
uri.searchParams.set('options', '-c search_path=' + schema);
Object.assign(process.env, {
  DATABASE_URL: uri.href,
  JWT_SECRET: randomUUID(),
  MINIO_ACCESS_KEY: 'test',
  MINIO_SECRET_KEY: randomUUID(),
});
const { resolverRevision } = await import('../shared/reportVariables.ts');
const { pool } = await import('../server/db.ts');
const { initializeReportCatalog } = await import('../server/services/reportCatalog.ts');
const { reportVariablesRouter } = await import('../server/routes/reportVariables.ts');
const { authenticate } = await import('../server/middleware.ts');
const { signAccessToken } = await import('../server/auth.ts');
const app = express();
app.use(express.json());
app.use('/api/variables', authenticate, reportVariablesRouter(pool));
const server = app.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  await setup.query('CREATE SCHEMA ' + schema);
  assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema);
  await pool.query('CREATE TABLE users(id uuid primary key,email text,is_admin boolean,role text)');
  await pool.query(
    'CREATE TABLE project_files(id uuid, project_id uuid, object_key text, file_name text); CREATE TABLE project_tray_purpose_templates(project_file_id uuid, project_id uuid)',
  );
  await initializeReportCatalog(pool);
  await initializeReportCatalog(pool);
  const users = {};
  for (const role of ['admin', 'secondAdmin', 'engineer', 'basic', 'technician']) {
    const id = randomUUID();
    await pool.query('INSERT INTO users VALUES($1,$2,$3,$4)', [
      id,
      role,
      role === 'admin' || role === 'secondAdmin',
      role,
    ]);
    users[role] = signAccessToken(id, role, true).token;
  }
  const call = async (path = '', body, role = 'admin', method = body ? 'POST' : 'GET') => {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/variables' + path, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + users[role] },
      body: JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };
  const initial = await call('', undefined, 'engineer');
  assert.equal(initial.version, 1);
  assert.equal(initial.resolverRevision, resolverRevision);
  assert.equal((await call('', undefined, 'technician')).status, 403);
  assert.equal((await call('', undefined, 'basic')).status, 403);
  assert.equal((await call('/drafts', {}, 'engineer')).status, 403);
  const changes = [
    {
      id: 'custom:company',
      aliases: [],
      constant: { name: 'Company', token: '{{COMPANY}}', value: 'Example' },
    },
  ];
  const body = { base: 1, changes };
  // Repeated import previews cannot create a draft or replace the published catalog.
  const preview = (input) => call('/import/preview', { changes: input });
  assert.deepEqual((await preview(changes)).changes, changes);
  assert.deepEqual((await preview(changes)).changes, changes);
  assert.equal((await preview([changes[0], changes[0]])).status, 422);
  assert.equal((await preview([{ id: 'broken' }])).status, 400);
  assert.deepEqual(await call('', undefined, 'engineer'), initial);
  assert.equal(
    (await pool.query('SELECT count(*)::int AS n FROM variable_catalog_versions')).rows[0].n,
    1,
  );
  assert.equal(
    (
      await call('/drafts', {
        base: 1,
        changes: [{ id: 'tray-details:width', aliases: ['{{trayname}}'] }],
      })
    ).status,
    422,
  );
  const a = await call('/drafts', body),
    b = await call('/drafts', body, 'secondAdmin');
  assert.equal(a.status, 200);
  assert.equal(
    (await call('/drafts/' + a.version, { ...body, revision: 7 }, 'admin', 'PATCH')).status,
    409,
  );
  const publish = (d, role) =>
    call(
      '/drafts/' + d.version + '/publish',
      { base: 1, revision: 1, reason: 'Test release' },
      role,
    );
  const results = await Promise.all([publish(a, 'admin'), publish(b, 'secondAdmin')]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const saved = await call('', undefined, 'engineer');
  assert.deepEqual(saved.changes, changes);
  const restored = await call('/versions/1/restore', { base: saved.version });
  assert.deepEqual(restored.changes, []);
  const fileId = randomUUID(),
    projectId = randomUUID();
  await pool.query("INSERT INTO project_files VALUES ($1,$2,'test-key','report.docx')", [
    fileId,
    projectId,
  ]);
  await pool.query('INSERT INTO project_tray_purpose_templates VALUES ($1,$2)', [
    fileId,
    projectId,
  ]);
  await pool.query('INSERT INTO variable_template_usage VALUES ($1,$2,$3)', [
    saved.version,
    createHash('sha256').update('test-key').digest('hex'),
    ['{{COMPANY}}'],
  ]);
  const validation = await call('/drafts/' + restored.version + '/validate', {
    base: saved.version,
    revision: 1,
  });
  assert.equal(validation.impact.blockers.length, 1);
  assert.equal(
    (
      await call('/drafts/' + restored.version + '/publish', {
        base: saved.version,
        revision: 1,
        reason: 'In use',
      })
    ).status,
    409,
  );
  await pool.query('DELETE FROM project_tray_purpose_templates WHERE project_file_id=$1', [fileId]);
  assert.equal((await call('')).version, saved.version);
  assert.equal(
    (
      await call('/drafts/' + restored.version + '/publish', {
        base: saved.version,
        revision: 1,
        reason: 'Rollback',
      })
    ).status,
    200,
  );
  const history = await call('/versions');
  assert.equal(history.status, 200);
  assert.equal(history[0].version, restored.version);
  assert.equal(history[0].reason, 'Rollback');
  assert.equal(Object.values(history).filter((item) => item.active).length, 1);
  assert.equal(
    Object.values(history).find((item) => item.version === saved.version).reason,
    'Test release',
  );
  assert.equal((await call('')).version, restored.version);
  assert.equal(
    (await pool.query('SELECT count(*)::int AS n FROM variable_tokens WHERE version_id=1')).rows[0]
      .n,
    158,
  );
  // Simulate an existing installation with a published custom constant.
  await pool.query(
    'UPDATE variable_catalog_versions SET resolver_revision = 1, changes = $1 WHERE active',
    [JSON.stringify(changes)],
  );
  await initializeReportCatalog(pool);
  const upgraded = await call('');
  assert.equal(upgraded.resolverRevision, resolverRevision);
  assert.equal(upgraded.base, restored.version);
  assert.deepEqual(upgraded.changes, changes);
  await initializeReportCatalog(pool);
  assert.equal((await call('')).version, upgraded.version);
  console.log(
    'Passed catalog schema, authorization, conflicts, concurrent publish, history and restore.',
  );
} finally {
  server.close();
  await pool.end();
  await setup.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
  await setup.end();
}
