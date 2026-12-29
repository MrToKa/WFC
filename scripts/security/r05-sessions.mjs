// Called only from the isolated R02/R03 fixture, with two HTTPS listeners.
import assert from 'node:assert/strict';
import { assertRevocationSchema } from '../../server/pilot/repository.ts';

async function rollback(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await work(client);
  } finally {
    try {
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  }
}

async function refused(response, status = 403) {
  assert.equal(response.status, status);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.doesNotMatch(await response.text(), /projectNumber|total|cables|cableId|tag/i);
}

export async function testSessions({
  pool,
  reader,
  config,
  id,
  login,
  enable,
  fetch,
  get,
  base,
  second,
  sheet,
}) {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'wfc_r02');
  const { projectId } = config;
  const other = (await pool.query('SELECT id FROM projects WHERE id <> $1 LIMIT 1', [projectId]))
    .rows[0].id;
  const add = (project) =>
    pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [id, project]);
  const remove = (project, db = pool) =>
    db.query('DELETE FROM user_project_access WHERE user_id=$1 AND project_id=$2', [id, project]);
  const read = (cookie) => get(base, sheet, cookie);
  const rotate = async () => {
    await enable(false);
    await enable(true);
  };
  await rollback(pool, async (client) => {
    await client.query(
      'ALTER TABLE user_project_access DISABLE TRIGGER wfc_pilot_assignment_changed',
    );
    await assert.rejects(assertRevocationSchema(client), /revocation triggers/);
  });
  await assertRevocationSchema(reader);
  const version = async (db) =>
    (await db.query('SELECT generation FROM wfc_pilot_identities WHERE user_id=$1', [id])).rows[0]
      .generation;
  const before = await version(pool);
  await rollback(pool, async (client) => {
    await client.query('UPDATE user_project_access SET project_id=$1 WHERE user_id=$2', [
      other,
      id,
    ]);
    const moved = await version(client);
    assert.notEqual(moved, before);
    await client.query('TRUNCATE user_project_access');
    assert.notEqual(await version(client), moved);
  });
  assert.equal(await version(pool), before);
  await login(
    'pending login after assignment restored',
    false,
    {},
    {
      beforeCallback: async () => {
        await remove(projectId);
        await add(projectId);
      },
    },
  );
  await login('pending login after disable and restore', false, {}, { beforeCallback: rotate });
  const first = await login('assignment session 1', true);
  const next = await login('assignment session 2', true, {}, { host: second });
  await rollback(pool, (client) => remove(projectId, client));
  await pool.query('UPDATE users SET role=role WHERE id=$1', [id]);
  // A change for an unrelated Basic account must not rotate this user's session.
  const unrelated = (await pool.query("SELECT id FROM users WHERE email='other@fixture.invalid'"))
    .rows[0].id;
  await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
    unrelated,
    other,
  ]);
  await pool.query('DELETE FROM user_project_access WHERE user_id=$1 AND project_id=$2', [
    unrelated,
    other,
  ]);
  assert.equal((await read(first)).status, 200);
  assert.equal((await get(second, sheet, next)).status, 200);
  const denials = [
    ...['POST', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE'].map((method) => [sheet, method]),
    [sheet + '/export', 'GET'],
    ['/api/auth/logout?x=1', 'POST'],
    ['/api/auth/session?x=1', 'GET'],
    [sheet, 'GET', { origin: 'https://other.invalid' }],
    [sheet, 'GET', { 'sec-fetch-site': 'same-site' }],
    [sheet + '?q=%00', 'GET', {}, 400],
    [sheet + '?q=' + '%20'.repeat(121), 'GET', {}, 400],
  ];
  for (const [path, method, headers, status] of denials) {
    await refused(
      await fetch(base + path, { method, headers: { cookie: first, ...headers } }),
      status,
    );
  }
  assert.equal((await read(first)).status, 200);
  const elapsed = (start) => Math.ceil(performance.now() - start);
  await remove(projectId);
  let start = performance.now();
  await refused(await read(first));
  const assignmentMs = elapsed(start);
  await add(projectId);
  await refused(await get(second, sheet, next));
  await refused(await get(second, sheet, next), 401);

  const role = await login('role change session 1', true);
  const roleOther = await login('role change session 2', true, {}, { host: second });
  await pool.query("UPDATE users SET role='engineer' WHERE id=$1", [id]);
  start = performance.now();
  await refused(await read(role));
  const roleMs = elapsed(start);
  await pool.query("UPDATE users SET role='basic' WHERE id=$1", [id]);
  await refused(await get(second, sheet, roleOther));
  const admin = await login('admin flag restored', true);
  await pool.query('UPDATE users SET is_admin=true WHERE id=$1', [id]);
  await pool.query('UPDATE users SET is_admin=false WHERE id=$1', [id]);
  await refused(await read(admin));
  const multiple = await login('second assignment removed', true);
  await add(other);
  await remove(other);
  await refused(await read(multiple));

  const a = await login('disable session 1', true);
  const b = await login('disable session 2', true, {}, { host: second });
  await enable(false);
  start = performance.now();
  await Promise.all([
    read(a).then((r) => refused(r)),
    get(second, sheet, b).then((r) => refused(r)),
  ]);
  const disabledBothMs = elapsed(start);
  await enable(true);
  await refused(await read(a), 401);
  await refused(await get(second, sheet, b), 401);
  assert.ok(assignmentMs <= 60000 && roleMs <= 60000 && disabledBothMs <= 300000);

  // Hold real, already materialized rows before returning them to Express.
  const slow = await login('in-flight reads', true);
  const ready = Promise.withResolvers(),
    resume = Promise.withResolvers();
  let held = 0;
  const query = reader.query;
  reader.query = async function (...args) {
    const result = await query.apply(this, args);
    if (typeof args[0] === 'string' && args[0].includes('WITH authorized AS MATERIALIZED')) {
      assert.ok(result.rows[0].cables.length > 0);
      if (++held === 2) ready.resolve();
      await resume.promise;
    }
    return result;
  };
  const timer = setTimeout(() => ready.reject(Error('Expected two pending reads')), 5000);
  const pending = Promise.all([read(slow), read(slow)]);
  try {
    await ready.promise;
    const busy = await Promise.race([
      read(slow),
      new Promise((_, reject) => setTimeout(() => reject(Error('Expected 429')), 3000).unref()),
    ]);
    assert.equal(busy.headers.get('retry-after'), '2');
    await refused(busy, 429);
    await rotate();
  } finally {
    clearTimeout(timer);
    reader.query = query;
    resume.resolve();
  }
  for (const response of await pending) await refused(response);
  const fresh = await login('fresh after revocation', true);
  assert.equal((await read(fresh)).status, 200);
  return {
    assignmentMs,
    roleMs,
    disabledBothMs,
    independentHttpInstances: 2,
    rollbackPreserved: true,
    reassignmentAndTruncateChecked: true,
    unrelatedChangeIgnored: true,
    disabledTriggerBlocked: true,
    staleLoginBlocked: true,
    restoredAccessRequiresNewLogin: true,
    requestDenials: denials.length,
    concurrentLimit: 2,
    pendingResponsesBlocked: held,
    slotsReleased: true,
  };
}
