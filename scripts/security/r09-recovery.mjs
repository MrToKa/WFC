// Runs exclusively in the disposable R02 fixture, before the browser revocation test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assertPilotReader } from '../../server/pilot/reader.ts';
import { assertRevocationSchema } from '../../server/pilot/repository.ts';
import { detector } from './r09-monitor.mjs';
import { reference, scopeRecord } from '../../server/securityJournal.ts';

export async function testRecovery({
  pool,
  reader,
  config,
  id,
  apply,
  login,
  listen,
  base,
  second,
  sheet,
  fetch,
  get,
  gateway,
  restorePilot,
  sql,
}) {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'wfc_r02');
  const first = await login('incident A', true);
  const successful = gateway.events.findLast(
    (e) => e.operation === 'callback' && e.decision === 'allow',
  );
  assert.ok(successful.login && successful.actor === reference(id));
  const read = await get(base, sheet, first);
  assert.equal(read.status, 200);
  const readEvent = await gateway.logged(read);
  assert.equal(readEvent.login, successful.login);
  assert.equal(readEvent.project, reference(config.projectId));
  assert.notEqual(readEvent.requestId, successful.requestId);
  const prior = await login('incident B', true, {}, { host: second });
  const oldVersion = (await reader.query('SELECT version FROM wfc_pilot.scope')).rows[0].version;
  const snapshot = (await reader.query('SELECT * FROM wfc_pilot.sheet ORDER BY cable_id')).rows;
  assert.equal(snapshot.length, 28);
  const { owner, restored } = restorePilot();
  try {
    assert.equal((await owner.query('SELECT current_database() AS name')).rows[0].name, 'wfc_r09');
    assert.equal(apply({ ...config, projectId: randomUUID() }, ['--suspend']).status, 1);
    assert.equal((await get(base, sheet, first)).status, 200);
    function transition(action) {
      const result = apply(config, ['--' + action]);
      assert.equal(result.status, 0);
      const entry = scopeRecord.parse(JSON.parse(result.stdout.toString()));
      assert.equal(entry.operation, action);
      assert.equal(entry.actor, reference('fixture'));
      assert.equal(entry.project, reference(config.projectId));
      assert.deepEqual(detector()(entry), ['accessChange']);
    }
    transition('suspend');
    assert.equal((await reader.query('SELECT * FROM wfc_pilot.sheet')).rowCount, 0);
    assert.equal(apply(config).status, 1, 'no implicit reopening');
    await assert.rejects(assertPilotReader(reader, config), /scope does not match/);
    for (const [host, cookie] of [
      [base, first],
      [second, prior],
    ]) {
      const response = await get(host, sheet, cookie);
      assert.equal(response.status, 403);
      const event = await gateway.logged(response);
      assert.equal(event.access, 'allow');
      assert.equal(event.decision, 'deny');
    }
    await login('suspended sign-in', false);
    assert.equal(gateway.events.findLast((e) => e.operation === 'callback').decision, 'deny');
    transition('resume');
    assert.equal(apply(config, ['--resume']).status, 1);
    await assertPilotReader(reader, config);
    assert.notEqual(
      (await reader.query('SELECT version FROM wfc_pilot.scope')).rows[0].version,
      oldVersion,
    );
    assert.notEqual((await get(base, sheet, first)).status, 200);
    assert.notEqual((await get(second, sheet, prior)).status, 200);

    // A restore without ACLs is deliberately unusable until both policy scripts run.
    await assert.rejects(assertPilotReader(restored, config), /privileges rejected/);
    await owner.query(sql);
    assert.equal(apply(config, [], owner).status, 0);
    await assertRevocationSchema(restored);
    await assertPilotReader(restored, config);
    assert.notEqual(
      (await restored.query('SELECT version FROM wfc_pilot.scope')).rows[0].version,
      oldVersion,
    );
    assert.deepEqual(
      (await restored.query('SELECT * FROM wfc_pilot.sheet ORDER BY cable_id')).rows,
      snapshot,
    );
    await assert.rejects(restored.query('SELECT * FROM public.cables LIMIT 0'), { code: '42501' });
    const host = await listen(restored);
    assert.equal((await get(host, sheet, first)).status, 401);
    const cookie = await login('restored database fresh login', true, {}, { host });
    const result = await get(host, sheet, cookie);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).total, 28);
    const root = '/api/projects/' + config.projectId;
    const other = (await owner.query('SELECT id FROM projects WHERE id<>$1', [config.projectId]))
      .rows[0].id;
    const checks = [
      ['GET', sheet + '/export'],
      ['POST', root + '/model-versions/' + randomUUID() + '/viewer-sessions'],
      ['GET', root + '/files'],
      ['POST', '/api/assistant/page'],
      ['GET', '/api/security/journal'],
      ['GET', '/api/projects/' + other + '/cables'],
    ];
    for (const [method, path] of checks) {
      const response = await fetch(host + path, {
        method,
        headers: { cookie, origin: config.authentication.origin },
      });
      assert.equal(response.status, 403, path);
      const event = await gateway.logged(response);
      assert.equal(event.decision, 'deny');
      assert.equal(event.actor, reference(id));
      if (path.endsWith('/export')) assert.equal(event.operation, 'export');
    }
    assert.equal((await get(host, sheet, cookie)).status, 401);
    const fresh = await login('new login after out-of-scope project', true, {}, { host });
    assert.equal((await get(host, sheet, fresh)).status, 200);
    const detect = detector();
    const alerts = new Set(gateway.events.flatMap((e) => detect(e)));
    assert.ok(alerts.has('pilotExport') && alerts.has('repeatedDenial'));
    return {
      operatorLogged: true,
      pilotAlerts: [...alerts],
      twoInstancesStopped: true,
      implicitReopenRejected: true,
      oldSessionsFenced: true,
      aclOmissionDetected: true,
      restoredRows: snapshot.length,
      postRestoreDenials: checks.length,
      basicViewerSessionDenied: true,
      loginCorrelated: true,
    };
  } finally {
    await restored.end();
    await owner.end();
  }
}
