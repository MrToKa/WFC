// Fixed local acceptance replay. No user-supplied database, hostname or accounts.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { register } from 'tsx/esm/api';
const local = '127.0.0.1';
for (const path of ['../../.env', '../../server/.env'])
  assert.ok(!existsSync(new URL(path, import.meta.url)));
const temp = mkdtempDisposableSync(join(tmpdir(), 'wfc-r02-'));
const cwd = temp.path,
  dir = join(cwd, 'db');
function pg(name, args, input) {
  const result = spawnSync(join(process.env.R02_PG_BIN || '', name), args, {
    cwd,
    input,
    encoding: 'utf8',
    timeout: 60000,
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      LANG: 'C',
      LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH,
    },
  });
  if (result.status !== 0) throw Error('Local ' + name + ' failed');
}
let started = false,
  pool,
  http,
  reader;
const observations = {};
try {
  const socket = createServer().listen(0, local);
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((done) => socket.close(done));
  pg('initdb', [
    '-D',
    dir,
    '--auth-local=peer',
    '--auth-host=scram-sha-256',
    '--no-locale',
    '--encoding=UTF8',
  ]);
  pg('pg_ctl', [
    '-D',
    dir,
    '-l',
    join(cwd, 'pg.log'),
    '-o',
    '-h ' + local + ' -k . -p ' + port + ' -c jit=off',
    '-w',
    'start',
  ]);
  started = true;
  const password = randomBytes(24).toString('hex');
  pg(
    'psql',
    ['-X', '-v', 'ON_ERROR_STOP=1', '-h', dir, '-p', String(port), '-d', 'postgres'],
    "CREATE ROLE fixture LOGIN PASSWORD '" + password + "'; CREATE DATABASE wfc_r02 OWNER fixture;",
  );
  const url = 'postgresql://fixture:' + password + '@' + local + ':' + port + '/wfc_r02';
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: url,
    JWT_SECRET: randomBytes(32).toString('hex'),
    MINIO_ENDPOINT: local,
    MINIO_PORT: '1',
    MINIO_ACCESS_KEY: 'fixture',
    MINIO_SECRET_KEY: 'fixture',
    WFC_CAD_DESIGN_ENABLED: 'false',
    API_USE_HTTPS: 'false',
  });
  register();
  const db = await import('../../server/db.ts');
  pool = db.pool;
  assert.ok(pool.options.connectionString === url);
  const query = async (q, args) => (await pool.query(q, args)).rows;
  assert.equal((await query('select current_database() as db'))[0].db, 'wfc_r02');
  await db.initializeDatabase();
  const { createPilotApp } = await import('../../server/pilot/app.ts');
  const { parsePilot } = await import('../../server/authorization/pilot.ts');
  const { hashPassword, signAccessToken } = await import('../../server/auth.ts');
  const { Pool } = await import('pg');
  const user = randomUUID(),
    outsider = randomUUID(),
    a = randomUUID(),
    b = randomUUID();
  const pass = randomBytes(20).toString('hex'),
    hash = await hashPassword(pass);
  const credentials = { email: 'member@fixture.invalid', password: pass };
  for (const [id, email] of [
    [user, credentials.email],
    [outsider, 'other@fixture.invalid'],
  ]) {
    await query("INSERT INTO users (id,email,password_hash,role) VALUES($1,$2,$3,'basic')", [
      id,
      email,
      hash,
    ]);
  }
  for (const [id, number] of [
    [a, 'A'],
    [b, 'B'],
  ]) {
    const type = randomUUID();
    await query(
      "INSERT INTO projects(id,project_number,name,customer) VALUES ($1,$2,'Hidden','Secret customer')",
      [id, number],
    );
    await query("INSERT INTO cable_types(id,project_id,name) VALUES($1,$2,'Power')", [type, id]);
    await query(
      `INSERT INTO cables(id,project_id,cable_id,cable_type_id,tag,remarks,from_location,to_location)
      SELECT gen_random_uuid(),$1,n,$2,$3::text||n,'private-note','Room-X','Room-Y' FROM generate_series(1,28) n`,
      [id, type, number],
    );
  }
  const assign = (p) =>
    query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [user, p]);
  const unassign = (p) =>
    query('DELETE FROM user_project_access WHERE user_id=$1 AND project_id=$2', [user, p]);
  const readerPassword = randomBytes(24).toString('hex');
  pg(
    'psql',
    ['-X', '-v', 'ON_ERROR_STOP=1', '-h', dir, '-p', String(port), '-d', 'wfc_r02'],
    `CREATE ROLE pilot_reader LOGIN PASSWORD '${readerPassword}';
    GRANT SELECT(id,email,password_hash,is_admin,role) ON users TO pilot_reader;
    GRANT SELECT(user_id,project_id) ON user_project_access TO pilot_reader;
    GRANT SELECT(id,project_number) ON projects TO pilot_reader;
    GRANT SELECT(id,project_id,name) ON cable_types TO pilot_reader;
    GRANT SELECT(project_id,cable_id,revision,tag,cable_type_id) ON cables TO pilot_reader;`,
  );
  reader = new Pool({
    connectionString:
      'postgresql://pilot_reader:' + readerPassword + '@' + local + ':' + port + '/wfc_r02',
    options: '-c default_transaction_read_only=on',
  });
  assert.equal(
    (await reader.query('SHOW transaction_read_only')).rows[0].transaction_read_only,
    'on',
  );
  const fields = ['cableId', 'revision', 'tag', 'typeName'];
  const settings = {
    authentication: { mode: 'local-test' },
    userIds: [user],
    projectId: a,
    startsAt: new Date(Date.now() - 60000).toISOString(),
    endsAt: new Date(Date.now() + 600000).toISOString(),
    fields,
  };
  const { createApp } = await import('../../server/app.ts');
  for (const name of [
    'WFC_CABLE_PILOT',
    'WFC_PILOT_DATABASE_URL',
    'WFC_PILOT_ENTRA_SECRET',
    'WFC_PILOT_TLS_CERT',
    'WFC_PILOT_TLS_KEY',
    'WFC_PILOT_OWNER_URL',
    'WFC_PILOT_OWNER_URL_FILE',
    'WFC_PILOT_DATABASE_URL_FILE',
    'WFC_PILOT_ENTRA_SECRET_FILE',
  ]) {
    process.env[name] = '';
    assert.throws(() => createApp(), /pilot:start/);
    delete process.env[name];
  }
  // Check the production entry point with only pilot configuration present.
  const entry = spawn(process.execPath, ['--import', 'tsx', 'server/pilot/index.ts'], {
    env: {
      PATH: process.env.PATH,
      WFC_PILOT_DATABASE_URL: reader.options.connectionString,
      WFC_PILOT_PORT: '0',
      WFC_CABLE_PILOT: JSON.stringify(settings),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(entry, 'exit');
  try {
    const [chunk] = await Promise.race([
      once(entry.stdout, 'data', { signal: AbortSignal.timeout(15000) }),
      exited.then(() => {
        throw Error('Pilot process stopped before listening');
      }),
    ]);
    const entryPort = /127\.0\.0\.1:(\d+)/.exec(chunk.toString())?.[1];
    assert.ok(entryPort && Number(entryPort) > 0);
    const origin = 'http://127.0.0.1:' + entryPort;
    assert.equal((await fetch(origin)).status, 200);
    assert.equal((await fetch(origin + '/api/projects')).status, 403);
  } finally {
    entry.kill();
    await exited;
  }
  const config = parsePilot(JSON.stringify(settings));
  const app = createPilotApp(reader, config, join(process.cwd(), 'pilot/dist'));
  http = app.listen(0, local);
  await once(http, 'listening');
  const base = 'http://' + local + ':' + http.address().port;
  const html = await (await fetch(base)).text();
  const asset = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  assert.ok(asset);
  assert.equal((await fetch(base + asset)).status, 200);
  let token;
  const path = '/api/projects/' + a + '/cables';
  const browser = process.env.R02_BROWSER === '1';
  async function check(name, route, status, method = 'GET', body) {
    const reply = await fetch(base + route, {
      method,
      headers: {
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
    });
    observations[name] = reply.status;
    assert.equal(reply.status, status, name);
    assert.ok(reply.headers.get('cache-control').includes('no-store'));
    assert.equal(reply.headers.get('content-disposition'), null);
    const raw = await reply.text();
    assert.doesNotMatch(
      raw,
      /private-note|Secret customer|Room-X|Room-Y|Hidden|password_hash|@fixture|B28/,
    );
    if (status === 200 && method !== 'HEAD') return JSON.parse(raw);
  }
  async function login(name, status = 200, body = credentials) {
    const session = await check(name, '/api/auth/login', status, 'POST', body);
    if (status === 200) {
      assert.deepEqual(Object.keys(session).sort(), ['expiresAt', 'fields', 'projectId', 'token']);
      assert.deepEqual(session.fields, fields);
      assert.equal(session.projectId, a);
      assert.ok(session.expiresAt <= config.endsAt);
      token = session.token;
    }
  }
  await check('anonymous', path, 401);
  token = signAccessToken(user, credentials.email, true).token;
  await check('ordinary WFC token', path, 401);
  await login('no assignment', 403);
  await assign(b);
  await login('only other project', 403);
  await assign(a);
  await login('two assignments', 403);
  await unassign(b);
  await query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [outsider, a]);
  await login('nonmember', 403, { ...credentials, email: 'other@fixture.invalid' });
  await login('wrong password', 403, { ...credentials, password: 'wrong' });
  if (browser) {
    const { testBrowser } = await import('./r02-browser.mjs');
    await testBrowser(
      base,
      credentials,
      () => unassign(a),
      () => assign(a),
    );
  }
  await login('allowed');
  const page = await check('first page', path, 200);
  assert.deepEqual(Object.keys(page).sort(), ['cables', 'projectNumber', 'total']);
  assert.equal(page.projectNumber, 'A');
  assert.equal(page.total, 28);
  assert.equal(page.cables.length, 25);
  for (const [index, c] of page.cables.entries()) {
    assert.deepEqual(c, {
      cableId: index + 1,
      revision: null,
      tag: 'A' + (index + 1),
      typeName: 'Power',
    });
  }
  assert.deepEqual(
    (await check('descending page', path + '?page=2&sort=cableId&direction=desc', 200)).cables.map(
      (c) => c.cableId,
    ),
    [3, 2, 1],
  );
  assert.equal((await check('visible search', path + '?q=a28', 200)).total, 1);
  assert.equal((await check('hidden search', path + '?q=private-note', 200)).total, 0);
  assert.equal((await check('hidden endpoint', path + '?q=Room-X', 200)).total, 0);
  assert.equal((await check('other data search', path + '?q=B28', 200)).total, 0);
  for (const q of [
    'sort=remarks',
    'sort=fromLocation',
    'sort=tag&sort=tag',
    'view=list',
    'page=0',
    'export=true',
    'ids=1',
  ]) {
    await check('invalid ' + q, path + '?' + q, 400);
  }
  for (const [method, route] of [
    ['GET', '/api/projects'],
    ['GET', '/api/projects/' + a],
    ['GET', path + '/export'],
    ['HEAD', path + '/export'],
    ['POST', path + '/import'],
    ['GET', path + '/1/details'],
    ['GET', path + '/1/versions'],
    ['PATCH', path + '/1'],
    ['DELETE', path + '/1'],
    ['POST', path],
    ['GET', '/api/users/me'],
    ['GET', '/api/users/me/openai-key'],
    ['POST', '/api/auth/register'],
    ['GET', '/api/admin/users'],
    ['POST', '/api/assistant/page'],
    ['GET', '/api/preparer'],
    ['GET', '/api/materials'],
    ['GET', '/api/variables'],
    ['GET', '/api/templates'],
    ['GET', '/api/operations'],
    ['GET', '/future-module'],
    ...[
      'trays',
      'cable-types',
      'files',
      'overview',
      'model-versions',
      'assistant',
      'cad-design/designs',
      'pathfinder/state',
      'change-orders',
      'internal-ncrs',
      'roxtec',
      'gvl-stage5/report',
    ].map((s) => ['GET', '/api/projects/' + a + '/' + s]),
  ])
    await check(method + ' ' + route.replace(a, 'A'), route, 403, method);
  const previous = token;
  await login('replacement login');
  const current = token;
  token = previous;
  await check('replaced session', path, 401);
  token = current;
  await check('project B', '/api/projects/' + b + '/cables', 403);
  await login('before second assignment');
  await assign(b);
  await check('added project', path, 403);
  await unassign(b);
  await check('session stays closed', path, 401);
  await login('before revoke');
  await unassign(a);
  await check('revoked', path, 403);
  await assign(a);
  await login('before role change');
  await query("UPDATE users SET role='engineer' WHERE id=$1", [user]);
  await check('role change', path, 403);
  await login('engineer blocked', 403);
  await query("UPDATE users SET role='basic',is_admin=true WHERE id=$1", [user]);
  await login('admin flag blocked', 403);
  await query('UPDATE users SET is_admin=false WHERE id=$1', [user]);
  await login('before logout');
  await check('logout', '/api/auth/logout', 204, 'POST');
  await check('after logout', path, 401);
  await login('before membership withdrawal');
  config.userIds = [];
  await check('membership withdrawn', path, 403);
  config.userIds = [user];
  await check('withdrawn session remains closed', path, 401);
  await login('before expiry');
  config.endsAt = Date.now();
  await check('expired', path, 403);
  await login('expired login', 403);
  assert.equal((await query('SELECT count(*)::int AS n FROM cables'))[0].n, 56);
  if (process.env.R03_ENTRA === '1') {
    await reader.end();
    const secret = randomBytes(24).toString('hex');
    pg(
      'psql',
      ['-X', '-v', 'ON_ERROR_STOP=1', '-h', dir, '-p', String(port), '-d', 'wfc_r02'],
      `CREATE ROLE wfc_pilot_reader LOGIN PASSWORD '${secret}';
        REVOKE TEMP ON DATABASE wfc_r02 FROM PUBLIC;`,
    );
    reader = new Pool({
      connectionString:
        'postgresql://wfc_pilot_reader:' + secret + '@' + local + ':' + port + '/wfc_r02',
      options: '-c default_transaction_read_only=on',
    });
  }
  function restorePilot() {
    // Only the disposable cluster's private Unix socket is used for pg tools.
    const host = ['-h', dir, '-p', String(port)];
    const archive = join(cwd, 'isolated.dump');
    pg('pg_dump', [...host, '-Fc', '-f', archive, 'wfc_r02']);
    pg(
      'psql',
      ['-X', '-v', 'ON_ERROR_STOP=1', ...host, '-d', 'postgres'],
      'CREATE DATABASE wfc_r09 OWNER fixture; REVOKE TEMP ON DATABASE wfc_r09 FROM PUBLIC;',
    );
    pg('pg_restore', [
      ...host,
      '--exit-on-error',
      '--single-transaction',
      '--no-owner',
      '--no-acl',
      '--role=fixture',
      '-d',
      'wfc_r09',
      archive,
    ]);
    const clone = (source) =>
      new Pool({
        connectionString: source.options.connectionString.replace(/wfc_r02$/, 'wfc_r09'),
        options: source.options.options,
      });
    return { owner: clone(pool), restored: clone(reader) };
  }
  const corporate =
    process.env.R03_ENTRA === '1'
      ? await (
          await import('./r03-entra.mjs')
        ).testEntra({ pool, reader, settings, browser, restorePilot })
      : undefined;
  if (corporate) {
    const { testStandardJournal } = await import('./r09-journal.mjs');
    corporate.standardJournal = await testStandardJournal(pool, a);
  }
  console.log(
    JSON.stringify(
      {
        stage: corporate ? 'R10' : 'R02',
        corporate,
        scope: 'local PostgreSQL fixtures',
        pilotApproved: false,
        readOnly: true,
        uiAssets: true,
        entryPoint: true,
        standardAppRejectsPilotConfig: true,
        browser,
        passed: Object.keys(observations).length,
        observations,
      },
      null,
      2,
    ),
  );
} finally {
  try {
    if (http) await new Promise((done) => http.close(done));
    if (reader) await reader.end();
    if (pool) await pool.end();
  } finally {
    if (started) pg('pg_ctl', ['-D', dir, '-m', 'fast', '-w', 'stop']);
    temp.remove();
  }
}
