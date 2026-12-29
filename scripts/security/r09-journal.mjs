// The R02 fixture supplies the ordinary product's database after pilot testing.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { standardJournal, reference } from '../../server/securityJournal.ts';
import { collect } from './r09-monitor.mjs';
import { authRouter } from '../../server/routes/authRoutes.ts';
import { adminUsersRouter } from '../../server/routes/adminUserRoutes.ts';
import { projectsRouter } from '../../server/routes/projectsRoutes.ts';
import { hashPassword, signAccessToken, verifyAccessToken } from '../../server/auth.ts';

export async function testStandardJournal(pool, project) {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'wfc_r02');
  const admin = randomUUID(),
    engineer = randomUUID(),
    password = randomUUID(),
    changeId = randomUUID();
  const email = 'audit-employee@fixture.invalid';
  await pool.query(
    `INSERT INTO users (id,email,password_hash,is_admin,role)
    VALUES ($1,'audit-admin@fixture.invalid','unused',true,'admin'),($2,$3,$4,false,'engineer')`,
    [admin, engineer, email, await hashPassword(password)],
  );
  await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
    engineer,
    project,
  ]);
  const app = express();
  app.use(standardJournal);
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminUsersRouter);
  app.use('/api/projects', projectsRouter);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const raw = [],
    ids = [];
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'wfc-journal-'));
  const original = console.info;
  console.info = (line) => raw.push(line);
  try {
    const spoof = randomUUID();
    const call = async (method, path, status, token, body) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-wfc-request-id': spoof,
          ...(token ? { authorization: 'Bearer ' + token } : {}),
        },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      assert.equal(response.status, status);
      const id = response.headers.get('x-wfc-request-id');
      assert.ok(id && id !== spoof);
      ids.push(id);
      return response;
    };
    const { token } = await (
      await call('POST', 'auth/login', 200, undefined, { email, password })
    ).json();
    const sheet = 'projects/' + project + '/cables';
    const download = sheet + '/export?view=list';
    await (await call('GET', download, 200, token)).arrayBuffer();
    const adminToken = signAccessToken(admin, 'audit-admin@fixture.invalid', true).token;
    await (
      await call('PUT', 'admin/users/' + engineer + '/role', 200, adminToken, {
        role: 'basic',
        changeId,
      })
    ).text();
    await (await call('GET', download, 403, token)).text();
    await (await call('GET', sheet, 200, token)).text();
    await (
      await call('POST', 'auth/login', 401, undefined, { email, password: randomUUID() })
    ).text();
    const path = join(tmp.path, 'events');
    const alerts = [];
    await collect([raw.join('\n')], path, (a) => alerts.push(a.kind));
    const text = readFileSync(path, 'utf8');
    const sessionId = verifyAccessToken(token).jti;
    for (const secret of [
      admin,
      engineer,
      email,
      password,
      token,
      adminToken,
      sessionId,
      changeId,
      project,
      spoof,
      '?view',
      'fixture.invalid',
    ])
      assert.ok(!text.includes(secret));
    const rows = text
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).record);
    assert.deepEqual(
      rows.map((e) => e.requestId),
      ids,
    );
    assert.equal(new Set(ids).size, 6);
    assert.deepEqual(
      rows.map((e) => e.operation),
      ['login', 'export', 'role.change', 'export', 'cables.read', 'login'],
    );
    assert.deepEqual(
      rows.map((e) => e.decision),
      ['allow', 'allow', 'allow', 'deny', 'allow', 'deny'],
    );
    for (const i of [0, 1, 3, 4]) {
      assert.equal(rows[i].actor, reference(engineer));
      assert.equal(rows[i].login, reference(sessionId));
      if (i) assert.equal(rows[i].project, reference(project));
    }
    const change = rows[2];
    assert.equal(change.actor, reference(admin));
    assert.equal(change.target, reference(engineer));
    assert.equal(change.previousRole, 'engineer');
    assert.equal(change.newRole, 'basic');
    assert.equal(change.changeRef, reference(changeId));
    assert.equal(rows[5].actor, null);
    assert.deepEqual(alerts, ['accessChange']);
    return {
      persisted: rows.length,
      loginExportLinked: true,
      roleActorAndTarget: true,
      oldSessionExport: 403,
      assignedRead: 200,
      redaction: true,
    };
  } finally {
    console.info = original;
    await new Promise((resolve) => server.close(resolve));
    tmp.remove();
  }
}
