import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  mkdtempDisposableSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { inspectLock, inspectBundle, inspectWorkflow, checkRevision } from './r07-release.mjs';

const deps = { dependencies: { demo: '1.0.0' } };
const entry = {
  resolved: 'https://registry.npmjs.org/demo/-/demo-1.0.0.tgz',
  integrity: 'sha512-' + 'a'.repeat(86) + '==',
};
const lock = (item = entry) => ({
  lockfileVersion: 3,
  packages: { '': deps, 'node_modules/demo': item },
});
test('rejects dependency drift and incomplete lockfiles', () => {
  assert.equal(inspectLock(deps, lock()).total, 1);
  assert.throws(() => inspectLock({}, lock()));
  assert.throws(() => inspectLock(deps, { lockfileVersion: 3, packages: { '': deps } }));
});
for (const change of [
  { resolved: 'https://other.invalid/demo.tgz' },
  { link: true },
  { integrity: null },
  { integrity: 'sha512-short' },
]) {
  test('rejects lock change ' + JSON.stringify(change), () =>
    assert.throws(() => inspectLock(deps, lock({ ...entry, ...change }))),
  );
}
const pinned = {
  uses: 'actions/checkout@' + 'a'.repeat(40),
  with: { 'persist-credentials': false },
};
const workflow = (step) => ({
  permissions: { contents: 'read' },
  on: { pull_request: null },
  jobs: { run: { steps: [step] } },
});
test('workflow requires pins and read-only access', () => {
  assert.equal(inspectWorkflow(workflow(pinned)), 1);
  for (const step of [
    { ...pinned, uses: 'actions/checkout@v4' },
    { ...pinned, with: {} },
  ])
    assert.throws(() => inspectWorkflow(workflow(step)));
  assert.throws(() => inspectWorkflow({ ...workflow(pinned), permissions: 'write-all' }));
  assert.throws(() => inspectWorkflow({ ...workflow(pinned), on: { pull_request_target: null } }));
});
test('refuses mismatched, partial and uncommitted sources', () => {
  const head = 'b'.repeat(40);
  checkRevision(head, head, false);
  for (const value of ['main', head.slice(0, 8), 'a'.repeat(40)])
    assert.throws(() => checkRevision(value, head, false));
  assert.throws(() => checkRevision(head, head, true));
});
function bundle(dir) {
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(
    join(dir, 'index.html'),
    '<script src="/assets/app.js"></script><link href="/assets/app.css">',
  );
  writeFileSync(join(dir, 'assets/app.js'), 'hello');
  writeFileSync(join(dir, 'assets/app.css'), 'body {}');
}
test('rejects credential markers, extra files and unreferenced assets', () => {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'wfc-r07-'));
  try {
    bundle(temp.path);
    assert.equal(Object.keys(inspectBundle(temp.path)).length, 3);
    for (const [name, value] of [
      ['app.js', 'WFC_PILOT_ENTRA_SECRET'],
      ['old.js', 'unexpected'],
      ['app.js.map', '{}'],
    ]) {
      writeFileSync(join(temp.path, 'assets', name), value);
      assert.throws(() => inspectBundle(temp.path));
      bundle(temp.path);
    }
  } finally {
    temp.remove();
  }
});
test('clean checkout verifies an external receipt and detects a changed web artifact', () => {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'wfc-r07-release-'));
  try {
    const cwd = temp.path;
    const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const script = 'scripts/security/r07-release.mjs';
    const cli = (...args) =>
      spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
    for (const file of [
      script,
      '.github/workflows/release-controls.yml',
      'Dockerfile',
      'docker/pathfinder.Dockerfile',
      'package.json',
      'package-lock.json',
      'docker/pathfinder-producer/package.json',
      'docker/pathfinder-producer/package-lock.json',
    ]) {
      mkdirSync(resolve(cwd, file, '..'), { recursive: true });
      copyFileSync(file, join(cwd, file));
    }
    writeFileSync(join(cwd, '.gitignore'), 'node_modules\npilot/dist/\n');
    symlinkSync(resolve('node_modules'), join(cwd, 'node_modules'), 'junction');
    bundle(join(cwd, 'pilot/dist'));
    git('init', '--quiet');
    git('add', '.');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      'test',
    );
    const revision = git('rev-parse', 'HEAD');
    const receipt = cli('--receipt', revision);
    assert.equal(receipt.status, 0, receipt.stderr);
    writeFileSync(join(cwd, '.git/receipt.json'), receipt.stdout);
    const verify = () => cli('--verify', revision, '.git/receipt.json').status;
    assert.equal(verify(), 0);
    writeFileSync(join(cwd, 'pilot/dist/assets/app.js'), 'changed');
    assert.equal(verify(), 1);
    bundle(join(cwd, 'pilot/dist'));
    writeFileSync(join(cwd, 'new-file'), 'unreviewed');
    assert.equal(verify(), 1);
  } finally {
    temp.remove();
  }
});

test('actual Compose keeps the selected binding, network and persistent volumes', () => {
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    WFC_HTTP_BIND_ADDRESS: '127.0.0.1',
    WFC_HTTP_PORT: '5182',
    WFC_CAD_CONVERTER_TOKEN: 'synthetic-fixture-only'.repeat(2),
    DATABASE_URL: 'postgres://127.0.0.1:1/fixture',
    JWT_SECRET: 'fixture',
    MINIO_ENDPOINT: 'fixture.invalid',
    MINIO_ACCESS_KEY: 'fixture',
    MINIO_SECRET_KEY: 'fixture',
  };
  const output = execFileSync(
    'docker',
    [
      'compose',
      '--project-name',
      'wfc-app',
      '--file',
      'docker-compose.app.yml',
      'config',
      '--format',
      'json',
    ],
    { encoding: 'utf8', env },
  );
  const plan = JSON.parse(output);
  const ports = plan.services.frontend.ports;
  assert.equal(ports.length, 1);
  assert.equal(ports[0].published, '5182');
  assert.equal(ports[0].host_ip, '127.0.0.1');
  assert.equal(ports[0].target, 80);
  assert.equal(plan.networks.application.name, 'wfc-app_application');
  const volumes = Object.fromEntries(
    plan.services.backend.volumes.map((v) => [v.target, plan.volumes[v.source].name]),
  );
  assert.equal(volumes['/var/lib/wfc/pathfinder'], 'wfc-app_pathfinder-data');
  assert.equal(volumes['/var/lib/wfc/model-imports'], 'wfc-app_model-imports');
});
