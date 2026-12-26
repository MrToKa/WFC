import { mtoRule } from '../../../shared/weeklyMto.js';
import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import type { PoolClient } from 'pg';
import type { IssuedReport, IssueStamp } from '../../../shared/progressIssues.js';
import { previewSchema, rulesVersion, type PreviewQuery } from '../../../shared/progressPreview.js';
import { loadPreview } from './preview.js';
import { reportPdf } from './reportPdf.js';
import { writeWorkbook } from './workbook.js';
import { progressTimeZone } from './calendar.js';
import { siteDay } from '../../../shared/progressReport.js';

export class IssueError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const issueColumns = `id,number,revision,author,issued_at AS "issuedAt",schedule_id IS NOT NULL AS scheduled,
  query,to_char(period_from,'YYYY-MM-DD') AS "from",to_char(period_to,'YYYY-MM-DD') AS "to",data_version AS "dataVersion"`;

export async function resolveIssuer(db: PoolClient, projectId: string, userId: string) {
  const {
    rows: [account],
  } = await db.query<{ author: string }>(
    `
    SELECT coalesce(nullif(trim(concat_ws(' ',first_name,last_name)),''),email) AS author
    FROM users u WHERE u.id=$2 AND (u.is_admin OR (u.role='engineer' AND EXISTS (
      SELECT 1 FROM user_project_access WHERE project_id=$1 AND user_id=u.id)))`,
    [projectId, userId],
  );
  if (!account) throw new IssueError(403, 'The author no longer has project editing permission.');
  return account.author;
}

type Source = { dataVersion: string; signal: AbortSignal } | { scheduleId: string; now: Date };

// The caller owns a repeatable-read transaction. The per-project lock also
// serializes manual requests against workers on other API instances.
export async function issueReport(
  db: PoolClient,
  projectId: string,
  userId: string,
  query: PreviewQuery,
  source: Source,
) {
  const {
    rows: [lock],
  } = await db.query('SELECT pg_try_advisory_xact_lock(7107,hashtext($1)) AS acquired', [
    projectId.toLowerCase(),
  ]);
  if (!lock.acquired) throw new IssueError(409, 'Another report is being issued. Please retry.');
  const author = await resolveIssuer(db, projectId, userId);
  const scheduled = 'scheduleId' in source;
  const signal = scheduled ? new AbortController().signal : source.signal;
  const now = scheduled ? source.now : new Date();
  const zone = progressTimeZone(projectId);
  const data = await loadPreview(db, projectId, query, true, signal, zone, siteDay(zone, now));
  if (!data) throw new IssueError(404, 'Project not found.');
  const { period, dataVersion } = data.preview;
  if (!scheduled && dataVersion !== source.dataVersion)
    throw new IssueError(409, 'The register changed. Refresh the report.');
  if (
    !dataVersion ||
    (query.scope !== 'equipment' && !data.cables?.reconciled) ||
    (query.scope !== 'cables' && !data.equipment?.reconciled)
  )
    throw new IssueError(409, 'Resolve the reconciliation differences before issuing this report.');

  // Alternate anchors within a calendar period refer to the same series.
  const series = createHash('sha256')
    .update(
      JSON.stringify(
        previewSchema.parse({
          ...query,
          anchor: query.period === 'custom' ? undefined : period.from,
          groupBy: period.groupBy,
        }),
      ),
    )
    .digest('hex');
  const {
    rows: [last],
  } = await db.query<IssuedReport>(
    `SELECT ${issueColumns} FROM progress_issues
    WHERE project_id=$1 AND series=$2 ORDER BY revision DESC LIMIT 1`,
    [projectId, series],
  );
  if (last?.dataVersion === dataVersion) return { issue: last, created: false };
  const number =
    last?.number ??
    (
      await db.query(
        'SELECT coalesce(max(number),0)+1 AS n FROM progress_issues WHERE project_id=$1',
        [projectId],
      )
    ).rows[0].n;
  const stamp: IssueStamp = {
    number,
    revision: (last?.revision ?? 0) + 1,
    author,
    issuedAt: now.toISOString(),
    scheduled,
  };
  const chunks: Buffer[] = [];
  const sink = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(Buffer.from(chunk));
      done();
    },
  });
  await writeWorkbook(data, sink, signal, stamp);
  const pdf = await reportPdf(data, signal, stamp);
  signal.throwIfAborted();
  const snapshot = JSON.stringify(
    {
      project: data.project,
      preview: data.preview,
      cableRows: data.cableRows,
      equipmentRows: data.equipmentRows,
      rulesVersion,
      stamp,
      authorId: userId,
      rules: {
        weeklyMto: data.cables?.weeklyMto && mtoRule,
        calendar: 'Inclusive site dates, ISO weeks, opening at the end of the preceding day.',
        balance: 'Opening + work + documented changes = closing. Operations use effective dates.',
        cables:
          data.cables &&
          'Active and on-hold periods by default. Both ends on second termination. Known pulled lengths only. Tested records a test, not its outcome.',
        equipment:
          data.equipment &&
          'Our installers include Us and 2JCP. Readiness on the last required member or point. Physical installations and connections count individually.',
      },
    },
    (_key, value) => (value instanceof Map ? [...value.values()] : value),
  );
  const {
    rows: [issue],
  } = await db.query<IssuedReport>(
    `INSERT INTO progress_issues
    (project_id,number,revision,series,scope,query,period_from,period_to,data_version,rules,
    author_id,author,issued_at,schedule_id,snapshot,pdf,xlsx)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING ${issueColumns}`,
    [
      projectId,
      number,
      stamp.revision,
      series,
      query.scope,
      query,
      period.from,
      period.to,
      dataVersion,
      rulesVersion,
      userId,
      author,
      now,
      scheduled ? source.scheduleId : null,
      snapshot,
      pdf,
      Buffer.concat(chunks),
    ],
  );
  signal.throwIfAborted();
  return { issue, created: true };
}
