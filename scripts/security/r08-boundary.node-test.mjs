// Follow static runtime imports (including literal dynamic imports), without
// executing the entry points. Package internals remain subject to R07.
import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

async function checkGraph(entry, sources, packages) {
  const { metafile } = await build({
    entryPoints: [entry],
    bundle: true,
    metafile: true,
    write: false,
    platform: entry.startsWith('src/') ? 'browser' : 'node',
    packages: 'external',
    format: 'esm',
    outdir: 'out',
  });
  assert.ok(metafile.inputs[entry]);
  for (const [path, file] of Object.entries(metafile.inputs)) {
    assert.ok(sources.includes(path), 'Review pilot source: ' + path);
    for (const dependency of file.imports) {
      if (dependency.external)
        assert.ok(
          packages.includes(dependency.path),
          'Review ' + path + ' import: ' + dependency.path,
        );
    }
  }
}

const shared = [
  'server/securityJournal.ts',
  'shared/cablePilot.ts',
  'server/authorization/policy.ts',
  'server/authorization/pilot.ts',
  'server/pilot/repository.ts',
  'server/pilot/reader.ts',
  'server/pilot/isolation.ts',
  'server/pilot/secrets.ts',
];
const common = ['node:fs', 'node:fs/promises', 'node:crypto', 'node:path', 'zod', 'pg'];
test('pilot listener has an independent runtime dependency graph', () =>
  checkGraph(
    'server/pilot/index.ts',
    [
      ...shared,
      'server/authorization/login.ts',
      ...['index', 'app', 'access', 'entra', 'identityHttp', 'operations', 'listener'].map(
        (name) => 'server/pilot/' + name + '.ts',
      ),
    ],
    [
      ...common,
      'node:http',
      'node:https',
      'node:tls',
      'bcryptjs',
      'express',
      'jose',
      'openid-client',
    ],
  ));
test('reader setup stays separate from the listener', () =>
  checkGraph(
    'server/pilot/configureReader.ts',
    [...shared, 'server/pilot/configureReader.ts'],
    common,
  ));
test('pilot client imports only the cable sheet and React', () =>
  checkGraph(
    'src/pilot/main.tsx',
    [
      'src/pilot/main.tsx',
      'src/pilot/CablePilot.tsx',
      'src/pilot/style.css',
      'shared/cablePilot.ts',
    ],
    ['react', 'react/jsx-runtime', 'react-dom/client'],
  ));
