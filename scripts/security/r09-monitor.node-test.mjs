import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync, statSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect, detector } from './r09-monitor.mjs';

const event = (patch = {}) => ({
  event: 'pilot.access',
  environment: 'test',
  utc: new Date().toISOString(),
  requestId: randomUUID(),
  operation: 'unknown',
  actor: 'a'.repeat(64),
  access: 'allow',
  login: null,
  project: null,
  target: null,
  previousRole: null,
  newRole: null,
  changeRef: null,
  decision: 'deny',
  reason: 'policy',
  status: 403,
  ...patch,
});
test('three distinct denials per source and actor, rolling minute and cooldown', () => {
  const detect = detector(),
    first = event();
  assert.deepEqual(detect(first, 0), []);
  assert.deepEqual(detect(first, 1), []);
  assert.deepEqual(detect(event({ actor: null }), 2), []);
  assert.deepEqual(detect(event({ access: 'deny' }), 3), []);
  assert.deepEqual(detect(event(), 4), []);
  assert.deepEqual(detect(event(), 5), ['repeatedDenial']);
  assert.deepEqual(detect(event(), 6), []);
  assert.deepEqual(detect(event(), 60005), ['repeatedDenial']);
  assert.deepEqual(detect(event(), 125000), []);
});
test('writes a private new segment with five classes of alerts, never overwriting', async () => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'wfc-r09-'));
  try {
    const path = join(tmp.path, 'log');
    const alerts = [];
    const values = [
      event({ operation: 'export' }),
      event(),
      event(),
      event({
        event: 'wfc.access',
        access: null,
        operation: 'role.change',
        decision: 'allow',
        reason: 'ok',
        status: 200,
      }),
      ...['backup.failed', 'tunnel.down'].map((event) => ({
        event,
        utc: new Date().toISOString(),
        requestId: randomUUID(),
      })),
    ];
    const data = values.map((v) => JSON.stringify(v)).join('\n');
    await collect([data.slice(0, 20), data.slice(20)], path, (a) => alerts.push(a.kind));
    assert.deepEqual(alerts, [
      'pilotExport',
      'repeatedDenial',
      'accessChange',
      'backupFailure',
      'tunnelDown',
    ]);
    assert.equal(statSync(path).mode & 0o077, 0);
    const before = readFileSync(path, 'utf8');
    assert.deepEqual(
      before
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).record),
      values,
    );
    await assert.rejects(collect([], path, () => {}));
    const alias = join(tmp.path, 'alias');
    symlinkSync(path, alias);
    await assert.rejects(collect([], alias, () => {}));
    assert.equal(readFileSync(path, 'utf8'), before);
  } finally {
    tmp.remove();
  }
});
test('rejects unknown fields, raw credentials, malformed lines and oversized input without copying it', async () => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'wfc-r09-'));
  try {
    for (const line of [
      JSON.stringify(event({ token: 'test' })),
      JSON.stringify(event({ actor: 'test@fixture.invalid' })),
      '{',
      'X'.repeat(4100),
    ]) {
      const path = join(tmp.path, randomUUID());
      await assert.rejects(collect([line], path, () => {}));
      assert.equal(statSync(path).size, 0);
    }
  } finally {
    tmp.remove();
  }
});
