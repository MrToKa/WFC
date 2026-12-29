// Disposable R02 database only. The standard assistant schema and routes are
// imported by this test fixture, never by the pilot listener.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { assertPilotReader } from '../../server/pilot/reader.ts';

const marker = 'R08_SENTINEL';

export async function testIntegrations({
  pool,
  reader,
  config,
  id,
  base,
  sheet,
  fetch,
  cookie,
  countIdentity,
}) {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'wfc_r02');
  const { initializeAssistant } = await import('../../server/assistant/jobs.ts');
  const { catalogEndpoints } = await import('../../server/assistant/catalogContext.ts');
  await initializeAssistant();
  const projects = (await pool.query('SELECT id FROM projects')).rows;
  assert.equal(projects.length, 2);
  assert.ok(projects.some((p) => p.id === config.projectId));
  const chat = randomUUID();
  await pool.query(
    "INSERT INTO material_assistant_turns(owner_id,catalog,chat_id,number,prompt,reply) VALUES($1,'Trays',$2,1,$3,$4)",
    [id, chat, marker, { answer: marker }],
  );
  const routes = [
    ['POST', '/api/assistant/page'],
    ['POST', '/internal/assistant/check-key'],
    ...['GET', 'PUT', 'DELETE'].map((method) => [method, '/api/users/me/openai-key']),
    ...['answer', 'analyze', 'model-decisions'].map((path) => ['POST', '/' + path]),
    // Reserved names only. These connectors do not exist in WFC.
    ...['mcp', 'warehouse', 'revit'].map((path) => ['POST', '/api/' + path]),
  ];
  for (const project of projects) {
    const job = randomUUID();
    await pool.query('INSERT INTO assistant_rules VALUES($1,$2,1)', [project.id, marker]);
    await pool.query(
      "INSERT INTO assistant_jobs(id,project_id,author,status,rules,rules_revision,instructions,scope,files,proposals) VALUES($1,$2,$3,'review',$4,1,$4,'{}',$5,$6)",
      [
        job,
        project.id,
        id,
        marker,
        JSON.stringify([
          { id: randomUUID(), name: marker, key: marker, taskDocument: true, versionId: null },
        ]),
        JSON.stringify([{ text: marker }]),
      ],
    );
    const root = '/api/projects/' + project.id + '/assistant';
    const detail = root + '/jobs/' + job;
    routes.push(
      ['GET', root],
      ['PUT', root + '/rules'],
      ['POST', root + '/jobs'],
      ['POST', detail + '/resume'],
      ['GET', detail + '/source/0'],
      ['POST', detail + '/apply'],
      ['POST', detail + '/recheck'],
    );
  }
  const catalogs = Object.keys(catalogEndpoints);
  assert.ok(catalogs.includes('trays'));
  for (const name of catalogs) {
    const root = '/api/materials/' + name + '/assistant';
    routes.push(
      ['GET', root + '/chats'],
      ['GET', root + '/chats/' + chat],
      ['POST', root + '/question'],
    );
  }
  const tables = [
    'assistant_jobs',
    'assistant_rules',
    'material_assistant_turns',
    'account_openai_keys',
  ];
  for (const table of tables) {
    await assert.rejects(reader.query('SELECT * FROM public.' + table + ' LIMIT 0'), {
      code: '42501',
    });
  }
  await pool.query('GRANT SELECT ON assistant_jobs TO wfc_pilot_reader');
  try {
    await assert.rejects(assertPilotReader(reader, config), /privileges rejected/);
  } finally {
    await pool.query('REVOKE SELECT ON assistant_jobs FROM wfc_pilot_reader');
  }
  await assertPilotReader(reader, config);
  const snapshot = () =>
    Promise.all(
      tables.map(
        async (table) => (await pool.query('SELECT * FROM ' + table + ' ORDER BY 1')).rows,
      ),
    );
  const headers = {
    cookie,
    origin: config.authentication.origin,
    'content-type': 'application/json',
  };
  let connections = 0,
    outboundAttempts = 0;
  const acquired = () => {
    connections++;
  };
  const sheetCheck = async () => {
    const response = await fetch(base + sheet, { headers });
    assert.equal(response.status, 200);
    assert.ok(!(await response.text()).includes(marker));
  };
  for (const stored of [false, true]) {
    if (stored)
      await pool.query('INSERT INTO account_openai_keys(user_id,sealed_key) VALUES($1,$2)', [
        id,
        Buffer.from(marker),
      ]);
    const before = await snapshot();
    assert.equal(before.at(-1).length, Number(stored));
    await sheetCheck();
    const calls = countIdentity();
    const original = globalThis.fetch;
    reader.on('acquire', acquired);
    pool.on('acquire', acquired);
    globalThis.fetch = async () => {
      outboundAttempts++;
      throw Error('Unexpected outbound request');
    };
    try {
      for (const [method, path] of routes) {
        const response = await fetch(base + path, {
          method,
          headers,
          body: ['POST', 'PUT'].includes(method)
            ? JSON.stringify({ prompt: marker, page: '/projects' })
            : undefined,
        });
        assert.equal(response.status, 403, method + ' ' + path);
        assert.equal(await response.text(), 'Forbidden');
        assert.equal(response.headers.has('location'), false);
        assert.equal(response.headers.has('set-cookie'), false);
        assert.match(response.headers.get('cache-control'), /no-store/);
        assert.match(response.headers.get('content-security-policy'), /connect-src 'self'/);
      }
    } finally {
      globalThis.fetch = original;
      reader.off('acquire', acquired);
      pool.off('acquire', acquired);
    }
    assert.equal(countIdentity(), calls);
    assert.equal(connections, 0);
    assert.equal(outboundAttempts, 0);
    assert.deepEqual(await snapshot(), before);
    await sheetCheck();
  }
  const settings = ['WFC_ASSISTANT_URL', 'WFC_ACCOUNT_KEY_FILE', 'OPENAI_API_KEY', 'WFC_MCP_URL'];
  for (const name of settings) {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'server/pilot/index.ts'], {
      timeout: 15000,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, [name]: marker },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Remove assistant and connector settings/);
    assert.ok(!result.stderr.includes(marker));
  }
  return {
    catalogs: catalogs.length,
    projects: projects.length,
    withoutKey: routes.length,
    withStoredKey: routes.length,
    deniedTableReads: tables.length,
    excessGrantDetected: true,
    unchangedTables: tables.length,
    blockedStartupSettings: settings.length,
    connections,
    outboundAttempts,
    extraIdentityCalls: 0,
  };
}
