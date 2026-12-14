import type { Pool, PoolClient } from 'pg';
import { createHash } from 'node:crypto';
import { getProjectBucket, getObjectStream } from './objectStorageService.js';
import { wordParagraphs } from './wordParagraphs.js';
import { definitions, type Override } from '../../shared/reportVariables.js';
import { checkReportTemplate } from '../../shared/checkReportTemplate.js';

const assigned = async (c: Pool | PoolClient) =>
  (
    await c.query<{
      id: string;
      object_key: string;
      file_name: string;
    }>(`SELECT DISTINCT f.id,f.object_key,f.file_name FROM project_tray_purpose_templates t
  JOIN project_files f ON f.project_id=t.project_id AND f.id=t.project_file_id ORDER BY f.id`)
  ).rows;

export async function assignmentHash(c: Pool | PoolClient) {
  return createHash('sha256')
    .update(JSON.stringify(await assigned(c)))
    .digest('hex');
}

// Never wait for object storage while holding the publication lock.
export async function inspectAssignments(
  pool: Pool,
  base: number,
  previous: Override[],
  next: Override[],
) {
  const files = await assigned(pool);
  const fingerprint = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  const oldFields = definitions(previous);
  const newFields = definitions(next);
  const index = (rows: typeof newFields) =>
    new Map(
      rows.flatMap((row) => [row.token, ...row.aliases].map((token) => [token, row] as const)),
    );
  const before = index(oldFields),
    after = index(newFields);
  const affected: string[] = [],
    blockers: string[] = [];
  for (const file of files) {
    const key = createHash('sha256').update(file.object_key).digest('hex');
    let tokens: string[] | undefined = (
      await pool.query(
        'SELECT tokens FROM variable_template_usage WHERE version_id=$1 AND file_hash=$2',
        [base, key],
      )
    ).rows[0]?.tokens;
    if (!tokens) {
      try {
        const stream = await getObjectStream(getProjectBucket(), file.object_key);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > 25 * 1024 * 1024) throw new Error('File too large.');
          chunks.push(chunk);
        }
        const bytes = Buffer.concat(chunks);
        const check = await checkReportTemplate(bytes, oldFields, wordParagraphs);
        // Collect unknown aliases as well. A new draft may resolve them.
        tokens = [
          ...new Set([
            ...check.occurrences.map((item) => item.token),
            ...check.errors.flatMap((error) => {
              const marker = error.split(' — unknown placeholder ')[1];
              return marker ? [marker] : [];
            }),
          ]),
        ];
        await pool.query(
          'INSERT INTO variable_template_usage(version_id,file_hash,tokens) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
          [base, key, tokens],
        );
      } catch {
        blockers.push(file.file_name + ' — cannot verify this assigned template.');
        continue;
      }
    }
    for (const token of tokens) {
      const from = before.get(token),
        to = after.get(token);
      if (from && from.id !== to?.id)
        blockers.push(file.file_name + ' — keep the mapping for ' + token);
      if (from?.id !== to?.id || from?.value !== to?.value)
        affected.push(file.file_name + ' · ' + token);
    }
  }
  return { fingerprint, affected, blockers };
}
