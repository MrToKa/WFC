// Reconcile exact keys from a private restored database against a MinIO volume copy.
import { access, realpath, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import pg from 'pg';
const root = await realpath(process.argv[2]);
const key = (await readFile(join(root, 'key'), 'utf8')).trim();
assert.match(key, /^[a-f0-9]{32}$/);
const port = Number(process.env.P14_PORT || 61743);
assert(Number.isInteger(port) && port >= 49152 && port <= 65535);
const db = new pg.Client({
  host: '127.0.0.1',
  port,
  user: 'p14',
  database: 'postgres',
  password: key,
});
await db.connect();
try {
  const {
    rows: [info],
  } = await db.query('SHOW data_directory');
  assert.equal(await realpath(info.data_directory), await realpath(join(root, 'pgdata')));
  const results = [];
  for (const table of [
    'project_files',
    'project_file_versions',
    'template_files',
    'template_file_versions',
  ]) {
    const bucket = table.startsWith('project') ? 'wfc-project-files' : 'wfc-template-files';
    const { rows } = await db.query('SELECT id,object_key FROM ' + table + ' ORDER BY id');
    const absent = [];
    for (const { id, object_key } of rows) {
      assert(
        !object_key.includes('..') && !/[\\:]/.test(object_key) && !object_key.startsWith('/'),
      );
      try {
        await access(join(root, 'minio', bucket, object_key, 'xl.meta'));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        absent.push(id);
      }
    }
    results.push({ table, total: rows.length, absent });
    console.log(table, rows.length, 'references,', absent.length, 'absent');
  }
  await writeFile(join(root, 'storage.json'), JSON.stringify(results, null, 2));
  if (results.some((r) => r.absent.length)) process.exitCode = 1;
} finally {
  await db.end();
}
