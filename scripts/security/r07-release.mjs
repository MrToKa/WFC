// Local, offline controls. This receipt is evidence for an independent reviewer,
// never a substitute for approval, an image signature or an advisory report.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (file) => readFileSync(join(root, file), 'utf8');
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16000000 });
function requireRule(value, message) {
  if (!value) throw Error(message);
}

export function inspectLock(pkg, lock) {
  requireRule(lock.lockfileVersion === 3 && lock.packages?.[''], 'Expected npm lock v3');
  for (const field of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    requireRule(
      isDeepStrictEqual(pkg[field] ?? {}, lock.packages[''][field] ?? {}),
      'Dependency declarations differ',
    );
  }
  for (const name of Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.optionalDependencies,
  }))
    requireRule(Object.hasOwn(lock.packages, 'node_modules/' + name), 'Direct dependency missing');
  let total = 0,
    deprecated = 0;
  for (const [path, item] of Object.entries(lock.packages)) {
    if (!path) continue;
    requireRule(
      /^https:\/\/registry\.npmjs\.org\/[a-z\d_@./+-]+\.tgz$/i.test(item.resolved) &&
        !item.link &&
        /^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity),
      'Unapproved package source or integrity',
    );
    total++;
    if (item.deprecated) deprecated++;
  }
  return { total, deprecated };
}

export function inspectWorkflow(workflow) {
  requireRule(
    isDeepStrictEqual(workflow.permissions, { contents: 'read' }) &&
      !Object.hasOwn(workflow.on ?? {}, 'pull_request_target'),
    'Workflow privilege change',
  );
  let count = 0;
  for (const job of Object.values(workflow.jobs)) {
    requireRule(!job.permissions, 'Unexpected job permission override');
    for (const step of [job, ...(job.steps ?? [])]) {
      if (!step.uses) continue;
      requireRule(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/.test(step.uses), 'Unpinned action');
      if (step.uses.startsWith('actions/checkout@'))
        requireRule(step.with?.['persist-credentials'] === false, 'Persisted checkout credentials');
      count++;
    }
  }
  return count;
}

export function inspectBundle(dir) {
  const files = {};
  function visit(path) {
    const target = join(dir, path);
    const stat = lstatSync(target);
    if (stat.isDirectory() && (path === '' || path === 'assets')) {
      for (const name of readdirSync(target).sort()) visit(path ? path + '/' + name : name);
      return;
    }
    requireRule(
      stat.isFile() && /^(index\.html|assets\/[\w-]+\.(js|css))$/.test(path),
      'Unexpected pilot build entry',
    );
    const bytes = readFileSync(target);
    requireRule(
      !/-----BEGIN [A-Z ]*PRIVATE KEY-----|WFC_PILOT_(DATABASE_URL|OWNER_URL|ENTRA_SECRET)|postgres(?:ql)?:\/\//i.test(
        bytes.toString(),
      ),
      'Restricted material in web bundle',
    );
    files[path] = sha(bytes);
  }
  visit('');
  const html = readFileSync(join(dir, 'index.html'), 'utf8');
  for (const ext of ['.js', '.css']) {
    const assets = Object.keys(files).filter((name) => name.endsWith(ext));
    requireRule(
      assets.length > 0 && assets.every((name) => html.includes('"/' + name + '"')),
      'Missing or stale asset',
    );
  }
  return files;
}

export function checkRevision(approved, head, dirty) {
  requireRule(
    /^[a-f0-9]{40}$/.test(approved) && approved === head && !dirty,
    'Expected a clean checkout of the exact approved revision',
  );
}

async function run([mode, approved, receipt, ...rest]) {
  requireRule(
    ['--locks', '--check', '--receipt', '--verify'].includes(mode) && !rest.length,
    'Invalid release operation',
  );
  const paths = git('ls-files', '--cached', '--others', '--exclude-standard', '-z')
    .split('\0')
    .filter(Boolean);
  const locks = {};
  for (const file of paths) {
    requireRule(
      !/(^|\/)(?:\.env(?:\.(?!example$).*)?|\.npmrc|[^/]+\.(?:pfx|p12|key|pem))$/i.test(file),
      'Private configuration in source',
    );
    if (!/(^|\/)package\.json$/.test(file)) continue;
    const pkg = JSON.parse(read(file));
    const lockPath = file.replace(/package\.json$/, 'package-lock.json');
    if (!paths.includes(lockPath)) {
      requireRule(
        !Object.keys({
          ...pkg.dependencies,
          ...pkg.devDependencies,
          ...pkg.optionalDependencies,
          ...pkg.peerDependencies,
        }).length,
        'Package without lock',
      );
      continue;
    }
    const raw = read(lockPath);
    locks[lockPath] = { sha256: sha(raw), ...inspectLock(pkg, JSON.parse(raw)) };
  }
  requireRule(
    locks['package-lock.json'] && locks['docker/pathfinder-producer/package-lock.json'],
    'Required lock missing',
  );
  if (mode === '--locks') return { locks };
  const { default: yaml } = await import('js-yaml');
  const workflows = paths.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f));
  requireRule(
    workflows.includes('.github/workflows/release-controls.yml'),
    'Missing release workflow',
  );
  const actions = workflows.reduce((n, f) => n + inspectWorkflow(yaml.load(read(f))), 0);
  const dotnet = {};
  for (const file of ['Dockerfile', 'docker/pathfinder.Dockerfile']) {
    const refs = read(file).match(/^FROM mcr\.microsoft\.com\/dotnet\/\S+/gm) ?? [];
    requireRule(
      refs.length === 2 &&
        ['sdk', 'runtime'].every((kind) =>
          refs.some(
            (ref) =>
              ref.includes('/dotnet/' + kind + ':10.0-') && /@sha256:[a-f0-9]{64}$/.test(ref),
          ),
        ),
      'Unpinned or unsupported PathFinder build',
    );
    dotnet[file] = refs;
  }
  const dirty = !!git('status', '--porcelain', '--untracked-files=all');
  const head = git('rev-parse', 'HEAD').trim();
  if (mode !== '--check') checkRevision(approved, head, dirty);
  const result = {
    version: 1,
    head,
    dirty,
    locks,
    workflows: workflows.length,
    actions,
    dotnet,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    assets: inspectBundle(join(root, 'pilot/dist')),
  };
  if (mode === '--verify') {
    requireRule(
      isDeepStrictEqual(result, JSON.parse(readFileSync(receipt, 'utf8'))),
      'Release receipt mismatch',
    );
    return { verified: true, head };
  }
  return result;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2))
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch(() => {
      console.error(
        'Release checks failed. Check source, dependencies, workflows, revision and pilot build.',
      );
      process.exitCode = 1;
    });
}
