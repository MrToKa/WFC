// Final bidirectional check on the corporate HTTPS listener. Only R02's
// disposable PostgreSQL cluster and local identity providers are used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function retestScope({
  pool,
  reader,
  config,
  id,
  login,
  listen,
  apply,
  base,
  fetch,
  gateway,
}) {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'wfc_r02');
  const projects = (
    await pool.query('SELECT id,project_number AS name FROM projects ORDER BY project_number')
  ).rows;
  assert.deepEqual(
    projects.map((p) => p.name),
    ['A', 'B'],
  );
  assert.equal(projects[0].id, config.projectId);
  const snapshot = async () => (await pool.query('SELECT * FROM cables ORDER BY id')).rows;
  const before = await snapshot();
  const move = async (projectId) => {
    const change = await pool.query(
      'UPDATE user_project_access SET project_id=$1 WHERE user_id=$2',
      [projectId, id],
    );
    assert.equal(change.rowCount, 1);
    const policy = { ...config, projectId };
    assert.equal(apply(policy).status, 0);
    return policy;
  };
  const directions = [];
  for (const [index, project] of projects.entries()) {
    const other = projects[1 - index];
    const host = index === 0 ? base : await listen(reader, await move(project.id));
    const label = project.name + ' to ' + other.name;
    const root = '/api/projects/' + project.id;
    const sheet = root + '/cables';
    const foreign = '/api/projects/' + other.id;
    const cable = before.find((c) => c.project_id === project.id);
    const role = async (name) => pool.query('UPDATE users SET role=$1 WHERE id=$2', [name, id]);
    await role('engineer');
    await login('excluded Engineer ' + label, false, {}, { host });
    await role('basic');
    const cookie = await login('Basic final ' + label, true, {}, { host });
    const headers = { cookie, origin: config.authentication.origin };
    const read = async (query) => {
      const response = await fetch(host + sheet + query, { headers });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control'), /no-store/);
      const data = await response.json();
      assert.deepEqual(Object.keys(data).sort(), ['cables', 'projectNumber', 'total']);
      assert.equal(data.projectNumber, project.name);
      return data;
    };
    const first = await read(''),
      last = await read('?page=2');
    assert.equal(first.total, 28);
    assert.equal(last.total, 28);
    assert.deepEqual(
      [...first.cables, ...last.cables],
      Array.from({ length: 28 }, (_, i) => ({
        cableId: i + 1,
        revision: null,
        tag: project.name + (i + 1),
        typeName: 'Power',
      })),
    );
    for (const text of ['private-note', 'Secret customer', 'Room-X', other.name + '28']) {
      const hidden = await read('?q=' + encodeURIComponent(text));
      assert.equal(hidden.total, 0);
      assert.deepEqual(hidden.cables, []);
    }
    const checks = [
      ['GET', root],
      ['GET', root + '/overview'],
      ['GET', sheet + '/' + cable.id + '/versions'],
      ['PATCH', sheet + '/' + cable.id],
      ['GET', sheet + '/export?view=list'],
      ['POST', sheet + '/import'],
      ['GET', root + '/files'],
      ['POST', root + '/model-versions/' + randomUUID() + '/viewer-sessions'],
      ['POST', '/api/assistant/page'],
      ['GET', '/api/operations'],
      ['GET', '/api/admin/users'],
      ['GET', foreign + '/overview'],
      ['GET', foreign + '/cables/report-summary?criteria=tag&filter=' + other.name + '1'],
      ['GET', foreign + '/cables/export?view=list'],
      ['GET', foreign + '/files'],
      // A foreign cable read revokes the session. Exercise it last.
      ['GET', foreign + '/cables?q=' + other.name + '1'],
    ];
    for (const [method, path] of checks) {
      const response = await fetch(host + path, { method, headers });
      assert.equal(response.status, 403);
      assert.equal(response.headers.has('content-disposition'), false);
      assert.doesNotMatch(
        await response.text(),
        /customer|private-note|cables|projectNumber|total|tag/i,
      );
      const event = await gateway.logged(response);
      assert.equal(event.access, 'allow');
      assert.equal(event.decision, 'deny');
      assert.ok(event.login);
    }
    assert.equal((await fetch(host + sheet, { headers })).status, 401);
    directions.push({
      label,
      rows: 28,
      hiddenFilters: 4,
      denied: checks.length,
      engineerDenied: true,
      revoked: true,
    });
  }
  await move(config.projectId);
  assert.deepEqual(await snapshot(), before);
  return { directions, allRowsUnchanged: true };
}
