// Evidence index for the isolated pilot. No code path publishes a route or grants access.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePilot } from '../../server/authorization/pilot.ts';
import { checkRevision } from './r07-release.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const cases = read(new URL('./r10-cases.json', import.meta.url));
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rows = (names, make) => Object.fromEntries(names.map((name) => [name, make()]));
const scope = 'basic-one-project-cable-list-read-only';
const controls = [
  'hostAndDataApproved',
  'namedGroupProjectAndTerm',
  'approvedResponseFields',
  'allOtherFunctionsDenied',
  'testDataIsolated',
  'identityAndJournal',
  'noHighOrCriticalRisk',
  'residualRiskDecisions',
  'releasePinned',
  'rollbackVerified',
  'offHostRestoreByDeputy',
  'liveAlerts',
  'incidentContacts',
  'independentRetest',
];
const parity = ['addresses', 'audiences', 'groups', 'networks', 'roles', 'versions'];
const dependencies = ['T01', 'T04', 'T06', 'T09', 'T12', 'T18'];
const transitions = ['update', 'restart', 'rollback'];
const measures = ['T16', 'T17', 'T24', 'RPO', 'RTO'];
const decision = () => ({ met: null, proof: null });
const observation = () => ({ status: 'Непроверено', proof: null, review: null });
export function template(candidate = null) {
  return {
    version: 1,
    scope,
    candidate,
    configurationProof: null,
    comparison: rows(parity, () => ({ matchedOrApproved: null, proof: null })),
    requirements: rows(controls, decision),
    timing: rows(measures, () => ({ limitMs: null, observedMs: null, proof: null })),
    tests: rows(
      cases.map((row) => row.id),
      observation,
    ),
    after: rows(transitions, () => rows(dependencies, decision)),
  };
}

function requireRule(value) {
  if (!value) throw Error('Invalid R10 input');
}

// The expected revision and R07 receipt are supplied independently of the dossier.
export function bind(approved, receipt, current, raw, now = Date.now(), port = '5184') {
  requireRule(typeof approved === 'string' && current.version === 1 && current.dirty === false);
  checkRevision(approved, current.head, current.dirty);
  requireRule(isDeepStrictEqual(receipt, current));
  requireRule(typeof port === 'string' && /^[1-9][0-9]{0,4}$/.test(port) && Number(port) <= 65535);
  const config = parsePilot(raw);
  requireRule(config.authentication.mode === 'entra' && config.endsAt > now);
  return {
    commit: approved,
    release: hash(current),
    configuration: hash({ config, port }),
    criteria: hash(cases),
  };
}

function exact(input, model) {
  requireRule(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).length === Object.keys(model).length,
  );
  for (const [key, value] of Object.entries(model)) {
    requireRule(Object.hasOwn(input, key));
    if (value && typeof value === 'object') exact(input[key], value);
  }
}
function proof(code) {
  if (code === null) return false;
  requireRule(typeof code === 'string' && /^E[1-9][0-9]{0,5}$/.test(code));
  return true;
}
export function assess(input, candidate) {
  requireRule(
    candidate &&
      /^[a-f0-9]{40}$/.test(candidate.commit) &&
      [candidate.release, candidate.configuration].every((x) => /^[a-f0-9]{64}$/.test(x)) &&
      candidate.criteria === hash(cases),
  );
  exact(input, template(candidate));
  requireRule(
    input.version === 1 && input.scope === scope && isDeepStrictEqual(input.candidate, candidate),
  );
  const failed = new Set(),
    missing = new Set(),
    excluded = [];
  if (!proof(input.configurationProof)) missing.add('configurationProof');
  function check(name, value, ref) {
    requireRule(value === null || typeof value === 'boolean');
    if (value === false) failed.add(name);
    if (!proof(ref) || value === null) missing.add(name);
  }
  for (const [name, row] of Object.entries(input.comparison))
    check('comparison.' + name, row.matchedOrApproved, row.proof);
  for (const [name, row] of Object.entries(input.requirements))
    check('requirements.' + name, row.met, row.proof);
  for (const [name, row] of Object.entries(input.timing)) {
    const { limitMs, observedMs } = row;
    for (const n of [limitMs, observedMs])
      requireRule(n === null || (Number.isSafeInteger(n) && n >= 0));
    check(
      'timing.' + name,
      limitMs === null || observedMs === null ? null : observedMs <= limitMs,
      row.proof,
    );
  }
  for (const { id, priorFailure, canExclude } of cases) {
    const row = input.tests[id];
    const present = proof(row.proof),
      reviewed = proof(row.review);
    requireRule(!reviewed || row.proof !== row.review);
    if (!present) missing.add(id);
    switch (row.status) {
      case 'Успешно':
        if (priorFailure && !reviewed) missing.add(id);
        break;
      case 'Неприложимо':
        requireRule(canExclude);
        if (!reviewed) missing.add(id);
        if (present && reviewed) excluded.push(id);
        break;
      case 'Неуспешно':
      case 'Блокирано':
        failed.add(id);
        break;
      case 'Непроверено':
        missing.add(id);
        break;
      default:
        throw Error('Invalid status');
    }
  }
  // Aggregate T20 rows cannot substitute for any of the 18 individual retests.
  for (const step of transitions)
    for (const id of dependencies) {
      const row = input.after[step][id];
      check('after.' + step + '.' + id, row.met, row.proof);
    }
  return {
    stage: 'R10',
    accepted: false,
    scope,
    candidate,
    state: failed.size ? 'blocked' : missing.size ? 'incomplete' : 'needs-review',
    failed: [...failed],
    missing: [...missing],
    excluded,
  };
}

function run(script, args = [], env = process.env) {
  const stdout = execFileSync(process.execPath, ['scripts/security/' + script, ...args], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: 2_000_000,
    timeout: 240000,
  });
  return JSON.parse(stdout.toString());
}
const inspect = () => run('r07-release.mjs', ['--check']);

export function localResult(replay, current) {
  const c = replay.corporate;
  requireRule(
    replay.stage === 'R10' &&
      replay.pilotApproved === false &&
      replay.readOnly === true &&
      replay.standardAppRejectsPilotConfig === true &&
      c.productionEntryPointTLS === true &&
      c.recovery.basicViewerSessionDenied === true &&
      c.recovery.oldSessionsFenced === true &&
      c.integrations.outboundAttempts === 0 &&
      c.integrations.withStoredKey >= 52 &&
      c.integrations.withoutKey >= 52 &&
      c.storage.fieldsMasked === true &&
      c.standardJournal.roleActorAndTarget === true &&
      c.standardJournal.oldSessionExport === 403 &&
      c.finalScope.allRowsUnchanged === true,
  );
  requireRule(
    isDeepStrictEqual(
      c.finalScope.directions.map((d) => d.label),
      ['A to B', 'B to A'],
    ),
  );
  for (const d of c.finalScope.directions)
    requireRule(
      d.rows === 28 &&
        d.denied >= 16 &&
        d.hiddenFilters >= 4 &&
        d.engineerDenied === true &&
        d.revoked === true,
    );
  return {
    stage: 'R10',
    scope,
    accepted: false,
    state: 'deferred',
    targetVerified: false,
    head: current.head,
    dirty: current.dirty,
    releaseCheck: hash(current),
    criteria: hash(cases),
    scenarios: new Set(cases.map((r) => r.id.split('.')[0])).size,
    checks: cases.length,
    requiresIndependentReview: cases.filter((r) => r.priorFailure).map((r) => r.id),
    localReplay: replay,
  };
}

function main([mode, approved, receiptFile, evidenceFile, ...more]) {
  requireRule(!more.length);
  if (mode === '--draft' && approved === undefined) return template();
  if (mode === '--local' && approved === undefined) {
    requireRule(process.env.WFC_CABLE_PILOT === undefined);
    const current = inspect();
    const replay = run('r02-pilot.mjs', [], { ...process.env, R03_ENTRA: '1' });
    requireRule(isDeepStrictEqual(current, inspect()));
    if (process.env.R02_BROWSER === '1')
      requireRule(replay.browser === true && replay.corporate.browser === true);
    return localResult(replay, current);
  }
  requireRule(
    approved &&
      receiptFile &&
      ((mode === '--prepare' && !evidenceFile) || (mode === '--check' && evidenceFile)),
  );
  const candidate = bind(
    approved,
    read(receiptFile),
    inspect(),
    process.env.WFC_CABLE_PILOT,
    Date.now(),
    process.env.WFC_PILOT_PORT,
  );
  return mode === '--prepare' ? template(candidate) : assess(read(evidenceFile), candidate);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = main(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    if (['blocked', 'incomplete'].includes(result.state)) process.exitCode = 1;
  } catch {
    console.error(
      'R10 failed. Check arguments, clean revision, R07 receipt, corporate pilot configuration, evidence and local tests.',
    );
    process.exitCode = 2;
  }
}
