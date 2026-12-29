import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { assess, bind, cases, template, localResult } from './r10-readiness.mjs';

const userId = randomUUID();
const settings = {
  projectId: randomUUID(),
  userIds: [userId],
  fields: ['cableId'],
  startsAt: '2026-01-01T10:00:00Z',
  endsAt: '2026-01-01T11:00:00Z',
  authentication: {
    mode: 'entra',
    tenantId: randomUUID(),
    clientId: randomUUID(),
    groupId: randomUUID(),
    origin: 'https://wfc.example.test',
    authContext: 'c1',
    access: {
      team: 'test-wfc',
      audience: 'a'.repeat(64),
      bindings: [{ subject: randomUUID(), userId }],
    },
  },
};
const head = 'b'.repeat(40);
const receipt = { version: 1, head, dirty: false, assets: { 'index.html': 'fixture' } };
const raw = JSON.stringify(settings);
const now = Date.parse(settings.startsAt);
const current = bind(head, receipt, receipt, raw, now);
function sample() {
  const data = template(current);
  let i = 1;
  const ref = () => 'E' + i++;
  data.configurationProof = ref();
  for (const row of Object.values(data.tests))
    Object.assign(row, { status: 'Успешно', proof: ref(), review: ref() });
  for (const row of Object.values(data.timing))
    Object.assign(row, { limitMs: 10, observedMs: 10, proof: ref() });
  for (const row of Object.values(data.comparison))
    Object.assign(row, { matchedOrApproved: true, proof: ref() });
  for (const section of [data.requirements, ...Object.values(data.after)])
    for (const row of Object.values(section)) Object.assign(row, { met: true, proof: ref() });
  return data;
}
test('all 101 observations start empty and never inherit the old audit outcome', () => {
  const data = template(current);
  assert.equal(Object.keys(data.tests).length, 101);
  assert.equal(cases.length, 101);
  assert.equal(cases.filter((r) => r.priorFailure).length, 15);
  assert.deepEqual(
    [...new Set(cases.map((r) => r.id.split('.')[0]))],
    Array.from({ length: 24 }, (_, i) => 'T' + String(i + 1).padStart(2, '0')),
  );
  assert.ok(
    Object.values(data.tests).every((row) => row.status === 'Непроверено' && row.proof === null),
  );
  assert.equal(assess(data, current).state, 'incomplete');
  assert.throws(() => assess(template(), current));
  assert.throws(() => assess(template(), null));
});
test('clean approved revision, matching release and live corporate scope are mandatory', () => {
  assert.throws(() => bind('a'.repeat(40), receipt, receipt, raw, now));
  const dirty = { ...receipt, dirty: true };
  assert.throws(() => bind(head, dirty, dirty, raw, now));
  assert.throws(() => bind(head, receipt, { ...receipt, assets: {} }, raw, now));
  assert.throws(() => bind(head, receipt, receipt, raw, Date.parse(settings.endsAt)));
  assert.throws(() =>
    bind(
      head,
      receipt,
      receipt,
      JSON.stringify({ ...settings, authentication: { mode: 'local-test' } }),
      now,
    ),
  );
  for (const patch of [
    { projectId: randomUUID() },
    { fields: ['cableId', 'tag'] },
    { endsAt: '2026-01-01T12:00:00Z' },
    { authentication: { ...settings.authentication, groupId: randomUUID() } },
  ]) {
    const next = bind(head, receipt, receipt, JSON.stringify({ ...settings, ...patch }), now);
    assert.throws(() => assess(sample(), next));
  }
  assert.throws(() => assess(sample(), bind(head, receipt, receipt, raw, now, '5185')));
  assert.throws(() => bind(head, receipt, receipt, raw, now, '0'));
  assert.ok(!JSON.stringify(current).includes(userId));
});
test('even complete evidence has no approval authority', () => {
  const result = assess(sample(), current);
  assert.equal(result.state, 'needs-review');
  assert.equal(result.accepted, false);
  assert.deepEqual(result.failed, []);
  assert.deepEqual(result.missing, []);
});
test('prior failures and exclusions require a separate review', () => {
  for (const { id, priorFailure, canExclude } of cases) {
    const data = sample(),
      row = data.tests[id];
    if (priorFailure) {
      row.review = null;
      assert.deepEqual(assess(data, current).missing, [id]);
    }
    row.status = 'Неприложимо';
    if (!canExclude) {
      assert.throws(() => assess(data, current));
      continue;
    }
    row.review = row.proof;
    assert.throws(() => assess(data, current));
    row.review = null;
    assert.equal(assess(data, current).state, 'incomplete');
    row.review = 'E500001';
    assert.deepEqual(assess(data, current).excluded, [id]);
  }
});
test('each transition independently checks the six T20 dependencies', () => {
  for (const step of ['update', 'restart', 'rollback']) {
    const data = sample();
    assert.deepEqual(Object.keys(data.after[step]), ['T01', 'T04', 'T06', 'T09', 'T12', 'T18']);
    for (const id of Object.keys(data.after[step])) {
      const trial = sample();
      trial.after[step][id] = { met: false, proof: null };
      const result = assess(trial, current);
      assert.equal(result.state, 'blocked');
      assert.deepEqual(result.failed, ['after.' + step + '.' + id]);
      assert.deepEqual(result.missing, result.failed);
    }
  }
});
test('negative decisions and missing evidence cannot cancel one another', () => {
  const data = sample();
  data.requirements.liveAlerts.met = false;
  data.comparison.groups.proof = null;
  data.tests['T10.export'].status = 'Блокирано';
  data.tests['T24.author'].status = 'Неуспешно';
  const r = assess(data, current);
  assert.equal(r.state, 'blocked');
  assert.deepEqual(r.failed, ['requirements.liveAlerts', 'T10.export', 'T24.author']);
  assert.deepEqual(r.missing, ['comparison.groups']);
  assert.equal(r.accepted, false);
});
test('each time limit needs an actual observation and a controlled reference', () => {
  for (const id of Object.keys(sample().timing)) {
    const data = sample(),
      row = data.timing[id];
    row.observedMs = 11;
    assert.deepEqual(assess(data, current).failed, ['timing.' + id]);
    row.observedMs = 0;
    row.limitMs = null;
    assert.equal(assess(data, current).state, 'incomplete');
    for (const bad of [-1, '0', true, 1.3, 2 ** 53]) {
      row.limitMs = bad;
      assert.throws(() => assess(data, current));
    }
  }
});
test('rejects mixed scope, edits to the release, arbitrary text, missing and additional keys', () => {
  for (const change of [
    (d) => (d.scope = 'engineer'),
    (d) => (d.version = 2),
    (d) => (d.candidate = { ...current, release: 'f'.repeat(64) }),
    (d) => (d.configurationProof = 'free text'),
    (d) => (d.requirements.liveAlerts.met = 'true'),
    (d) => delete d.tests['T01.ui'],
    (d) => (d.tests['T10.read'].note = 'test'),
    (d) => (d.tests['T10.read'].status = 'ok'),
    (d) => (d.accepted = true),
    (d) => (d.after.update = []),
  ]) {
    const data = sample();
    change(data);
    assert.throws(() => assess(data, current));
  }
});
test('stale or partial replays never count for the current local run', () => {
  assert.throws(() => localResult({ stage: 'R09', corporate: {} }, receipt));
  assert.throws(() => localResult({ stage: 'R10', pilotApproved: true }, receipt));
});
