import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const userId = randomUUID(),
  subject = randomUUID(),
  host = 'wfc-test.example.invalid',
  audience = '1'.repeat(64);
const config = {
  authentication: {
    mode: 'entra',
    access: { team: 'wfc-fixture', audience, bindings: [{ subject, userId }] },
    tenantId: randomUUID(),
    clientId: randomUUID(),
    groupId: randomUUID(),
    origin: 'https://' + host,
    authContext: 'c1',
  },
  userIds: [userId],
  projectId: randomUUID(),
  fields: ['cableId'],
  startsAt: '2026-01-01T10:00:00Z',
  endsAt: '2026-01-01T11:00:00Z',
};
function render(settings, port = '5184') {
  return execFileSync(process.execPath, ['--import', 'tsx', 'scripts/security/r04-ingress.mjs'], {
    env: {
      PATH: process.env.PATH,
      WFC_CABLE_PILOT: JSON.stringify(settings),
      WFC_PILOT_PORT: port,
    },
    stdio: 'pipe',
    encoding: 'utf8',
  });
}
test('generates only the single protected ingress and terminal deny rule', () => {
  const yaml = render(config);
  assert.deepEqual(JSON.parse(yaml), {
    ingress: [
      {
        hostname: host,
        service: 'https://127.0.0.1:5184',
        originRequest: {
          httpHostHeader: host,
          originServerName: host,
          noTLSVerify: false,
          access: { required: true, teamName: 'wfc-fixture', audTag: [audience] },
        },
      },
      { service: 'http_status:404' },
    ],
  });
  assert.equal(yaml.includes(userId) || yaml.includes(subject), false);
  assert.throws(() => render({ ...config, authentication: { mode: 'local-test' } }));
  assert.throws(() => render(config, '0'));
  assert.throws(() =>
    render({
      ...config,
      authentication: { ...config.authentication, origin: 'https://*.example.invalid' },
    }),
  );
});
test('cloudflared validates generated ingress and matches only the intended host', () => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'r04-ingress-'));
  try {
    const file = join(tmp.path, 'ingress.yml');
    writeFileSync(file, render(config));
    const cli = (...args) =>
      execFileSync(
        process.env.CLOUDFLARED_BIN || 'cloudflared',
        ['tunnel', '--config', file, 'ingress', ...args],
        { encoding: 'utf8', timeout: 10000 },
      );
    assert.match(cli('validate'), /\bOK\b/);
    for (const path of [
      '/',
      '/assets/main.js',
      '/api/auth/entra',
      '/api/auth/callback',
      '/api/projects/fixture/cables',
      '/health',
      '/viewer-runtime/',
    ])
      assert.match(cli('rule', 'https://' + host + path), /Matched rule #0\b/);
    for (const other of ['legacy.example.invalid', 'prod.example.invalid', 'files.' + host])
      assert.match(cli('rule', 'https://' + other + '/'), /Matched rule #1\b/);
  } finally {
    tmp.remove();
  }
});
