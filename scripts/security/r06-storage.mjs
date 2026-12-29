// Only called by r03-entra.mjs against the disposable R02 cluster.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { assertPilotReader } from '../../server/pilot/reader.ts';

const rowCount = async (reader) => (await reader.query('SELECT 1 FROM wfc_pilot.sheet')).rowCount;
const version = async (reader) =>
  (await reader.query('SELECT version FROM wfc_pilot.scope')).rows[0].version;

export async function configureReader(pool, reader, config) {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'wfc_r02');
  const forbidden = [
    'WFC_PILOT_OWNER_URL',
    'WFC_PILOT_OWNER_URL_FILE',
    'MINIO_ACCESS_KEY',
    'MINIO_SECRET_KEY',
  ];
  for (const name of forbidden) {
    const failure = spawnSync(process.execPath, ['--import', 'tsx', 'server/pilot/index.ts'], {
      timeout: 15000,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        [name]: 'fixture',
        WFC_CABLE_PILOT: JSON.stringify({
          ...config,
          startsAt: new Date(config.startsAt).toISOString(),
          endsAt: new Date(config.endsAt).toISOString(),
        }),
      },
    });
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /Remove operator and storage credentials/);
  }
  const apply = (c, command = [], owner = pool) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'server/pilot/configureReader.ts', ...command],
      {
        timeout: 20000,
        env: {
          PATH: process.env.PATH,
          WFC_PILOT_OWNER_URL: owner.options.connectionString,
          WFC_CABLE_PILOT: JSON.stringify({
            ...c,
            startsAt: new Date(c.startsAt).toISOString(),
            endsAt: new Date(c.endsAt).toISOString(),
          }),
        },
      },
    );
  assert.equal(apply(config).status, 0, 'apply scope');
  await assertPilotReader(reader, config);
  assert.equal(await rowCount(reader), 0, 'no authorized members');
  const initial = await version(reader);
  assert.equal(apply({ ...config, projectId: randomUUID() }).status, 1, 'missing project');
  assert.equal(await version(reader), initial, 'failed setup rolled back');
  assert.equal(apply(config).status, 0, 'repeat setup');
  assert.notEqual(await version(reader), initial);
  for (const changes of [
    { fields: ['cableId'] },
    { projectId: randomUUID() },
    { endsAt: config.endsAt - 1000 },
    { userIds: config.userIds.slice(1) },
  ]) {
    await assert.rejects(
      assertPilotReader(reader, { ...config, ...changes }),
      /scope does not match/,
    );
  }
  const grants = [
    ['SELECT (remarks) ON cables', 'wfc_pilot_reader'],
    ['SELECT ON project_files', 'PUBLIC'],
    ['UPDATE (tag) ON cables', 'wfc_pilot_reader'],
    ['CREATE ON SCHEMA public', 'wfc_pilot_reader'],
    ['TRUNCATE ON projects', 'wfc_pilot_reader'],
    ['EXECUTE ON FUNCTION wfc_pilot_revoke_changed_scope()', 'wfc_pilot_reader'],
  ];
  for (const [permission, role] of grants) {
    await pool.query('GRANT ' + permission + ' TO ' + role);
    try {
      await assert.rejects(assertPilotReader(reader, config), /privileges rejected/);
    } finally {
      await pool.query('REVOKE ' + permission + ' FROM ' + role);
    }
  }
  await assertPilotReader(reader, config);
  const restricted = [
    'SELECT email,password_hash FROM public.users',
    'SELECT generation FROM public.wfc_pilot_identities',
    'SELECT project_id FROM public.user_project_access',
    'SELECT project_number FROM public.projects',
    'SELECT cable_id FROM public.cables',
    'SELECT remarks,from_location FROM public.cables',
    'SELECT name FROM public.cable_types',
    ...[
      'project_files',
      'project_file_versions',
      'template_file_versions',
      'model_versions',
      'viewer_resource_sessions',
      'model_package_archives',
      'model_import_jobs',
    ].map((table) => 'SELECT * FROM public.' + table + ' LIMIT 0'),
    'UPDATE public.cables SET tag=tag WHERE false',
    'DELETE FROM wfc_pilot.scope WHERE false',
    'CREATE TEMP TABLE should_not_exist (id int)',
    'CREATE TABLE public.should_not_exist (id int)',
    'SELECT public.wfc_pilot_provision(gen_random_uuid(),gen_random_uuid())',
  ];
  // Check real grants separately from default_transaction_read_only.
  const connection = await reader.connect();
  try {
    for (const sql of restricted) {
      await connection.query('BEGIN READ WRITE');
      try {
        await assert.rejects(connection.query(sql), { code: '42501' }, sql);
      } finally {
        await connection.query('ROLLBACK');
      }
    }
  } finally {
    connection.release();
  }
  return {
    apply,
    results: {
      credentialStartupDenials: forbidden.length,
      permissionDenials: restricted.length,
      excessGrantsDetected: grants.length,
      mismatchedPoliciesRejected: 4,
      emptyWhenDisabled: true,
      repeatSetup: true,
      rollbackVerified: true,
    },
  };
}

export async function testStorage({
  pool,
  reader,
  config,
  base,
  fetch,
  cookie,
  sheet,
  apply,
  login,
  second,
}) {
  const { projectId } = config;
  const { rows } = await reader.query('SELECT * FROM wfc_pilot.sheet');
  assert.equal(rows.length, 28);
  assert.ok(
    rows.every(
      (row) =>
        row.project_id === projectId &&
        row.tag.startsWith('A') &&
        row.from_location === null &&
        row.to_location === null &&
        row.type_name === 'Power',
    ),
  );
  assert.equal((await reader.query('SELECT 1 FROM wfc_pilot.members')).rowCount, 1);
  const other = (await pool.query('SELECT id FROM projects WHERE id<>$1 LIMIT 1', [projectId]))
    .rows[0].id;
  const storageState = async () =>
    (
      await pool.query(`
    SELECT (SELECT count(*) FROM viewer_resource_sessions) sessions,
           (SELECT count(*) FROM model_import_jobs) jobs,
           (SELECT count(*) FROM project_files) files,
           (SELECT count(*) FROM project_file_versions) versions,
           (SELECT count(*) FROM cables) cables`)
    ).rows[0];
  const before = await storageState();
  const denials = [];
  for (const project of [projectId, other]) {
    const root = '/api/projects/' + project;
    const model = root + '/model-versions/' + randomUUID();
    const start = model + '/viewer-sessions',
      viewer = start + '/' + randomUUID();
    const file = root + '/files/' + randomUUID();
    const routes = [
      ['model list', 'GET', root + '/model-versions'],
      ['create', 'POST', start],
      ['renew', 'POST', viewer + '/renew'],
      ['descriptor', 'GET', viewer + '/descriptor'],
      ['resource', 'GET', viewer + '/resources/model.svf'],
      ['metadata', 'HEAD', viewer + '/resources/model.svf'],
      ['properties', 'GET', viewer + '/resources/objects_attrs.json.gz'],
      ['bindings', 'GET', viewer + '/routing-bindings'],
      ['pathfinder', 'GET', viewer + '/pathfinder-authorization'],
      ['archive', 'GET', model + '/package'],
      ['import model', 'POST', root + '/model-imports'],
      ['file', 'GET', file + '/download'],
      ['versions', 'GET', file + '/versions'],
      ['old file', 'GET', file + '/versions/' + randomUUID() + '/download'],
      ['file upload', 'POST', root + '/files'],
      ['import', 'POST', root + '/cables/import'],
      ['export', 'GET', root + '/cables/export'],
    ];
    for (const [name, method, path] of routes) {
      const response = await fetch(base + path, {
        method,
        headers: { cookie, origin: config.authentication.origin, range: 'bytes=0-9' },
      });
      assert.equal(response.status, 403, name);
      for (const field of ['set-cookie', 'location', 'content-disposition', 'content-range'])
        assert.equal(response.headers.get(field), null);
      assert.match(response.headers.get('cache-control'), /no-store/);
      assert.equal(await response.text(), method === 'HEAD' ? '' : 'Forbidden');
      denials.push((project === projectId ? 'A ' : 'B ') + name);
    }
  }
  assert.deepEqual(await storageState(), before);
  const read = () => fetch(base + sheet, { headers: { cookie } });
  const allowed = await read();
  assert.equal(allowed.status, 200);
  const data = await allowed.json();
  assert.equal(data.total, 28);
  assert.deepEqual(Object.keys(data.cables[0]).sort(), [...config.fields].sort());
  assert.equal(apply({ ...config, fields: ['cableId'] }).status, 0);
  await login('old server with changed database scope', false, {}, { host: second });
  const reduced = (await reader.query('SELECT * FROM wfc_pilot.sheet')).rows;
  assert.equal(reduced.length, 28);
  assert.ok(
    reduced.every(
      (row) =>
        row.tag === null &&
        row.type_name === null &&
        row.from_location === null &&
        row.to_location === null,
    ),
  );
  assert.equal(apply(config).status, 0);
  assert.equal((await read()).status, 403, 'scope change and restoration require new sign-in');
  return {
    denials,
    onlyProjectA: true,
    fieldsMasked: true,
    scopeRotationVerified: true,
    staleServerLoginDenied: true,
    unchangedCounts: true,
  };
}
