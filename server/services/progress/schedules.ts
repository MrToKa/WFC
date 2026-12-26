import { previewSchema, type PreviewQuery } from '../../../shared/progressPreview.js';
import { reportPeriod, addDays } from '../../../shared/reportPeriod.js';
import { siteDay } from '../../../shared/progressReport.js';
import { pool } from '../../db.js';
import { withTransaction } from '../../utils/transaction.js';
import { progressTimeZone } from './calendar.js';
import { progressEnabled } from './rollout.js';
import { IssueError, issueReport, resolveIssuer } from './issues.js';

export function schedulePeriod(query: PreviewQuery, today: string) {
  if (query.period === 'custom')
    throw new IssueError(400, 'Choose daily, weekly or monthly reports.');
  const current = reportPeriod({ ...query, anchor: today }, '9999-12-31');
  return { previous: current.opening, nextOn: addDays(current.to, 1), groupBy: current.groupBy };
}

export async function scheduleReport(projectId: string, userId: string, query: PreviewQuery) {
  const today = siteDay(progressTimeZone(projectId));
  reportPeriod(query, today);
  const { nextOn, groupBy } = schedulePeriod(query, today);
  return withTransaction(async (db) => {
    const author = await resolveIssuer(db, projectId, userId);
    const result = await db.query(
      `INSERT INTO progress_schedules(project_id,author_id,author,scope,query,next_on)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(project_id,query) DO NOTHING RETURNING id`,
      [projectId, userId, author, query.scope, { ...query, anchor: undefined, groupBy }, nextOn],
    );
    if (!result.rowCount) throw new IssueError(409, 'This schedule already exists.');
    return { id: result.rows[0].id, nextOn };
  });
}

export async function runSchedules(now = new Date()) {
  if (!process.env.WFC_PROGRESS_PROJECTS?.trim()) return;
  const due = await pool.query<{ id: string; project_id: string; due: string }>(
    `
    SELECT id,project_id,to_char(next_on,'YYYY-MM-DD') AS due FROM progress_schedules
    WHERE next_on <= ($1::timestamptz AT TIME ZONE 'UTC')::date+1
      AND (retry_at IS NULL OR retry_at<=$1) ORDER BY next_on,id`,
    [now],
  );
  for (const { id, project_id: projectId, due: date } of due.rows) {
    if (!progressEnabled(projectId)) continue;
    const today = siteDay(progressTimeZone(projectId), now);
    if (date > today) continue;
    try {
      await withTransaction(async (db) => {
        await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        const {
          rows: [job],
        } = await db.query(
          `SELECT author_id,query FROM progress_schedules
          WHERE id=$1 AND next_on=$2 AND (retry_at IS NULL OR retry_at<=$3) FOR UPDATE SKIP LOCKED`,
          [id, date, now],
        );
        if (!job) return;
        // After downtime, issue only the most recent complete site period.
        const query = previewSchema.parse(job.query);
        const { previous, nextOn } = schedulePeriod(query, today);
        await issueReport(
          db,
          projectId,
          job.author_id,
          { ...query, anchor: previous },
          { scheduleId: id, now },
        );
        await db.query(
          'UPDATE progress_schedules SET next_on=$2,last_error=NULL,retry_at=NULL WHERE id=$1',
          [id, nextOn],
        );
      });
    } catch (error) {
      const reason =
        error instanceof IssueError
          ? error.message
          : 'Automatic issue failed. The server will retry.';
      await pool.query(
        `UPDATE progress_schedules SET last_error=$3,retry_at=$4::timestamptz+interval '30 minutes'
        WHERE id=$1 AND next_on=$2`,
        [id, date, reason, now],
      );
    }
  }
}

export function startProgressSchedules() {
  let running: Promise<void> | undefined;
  function tick() {
    if (!running)
      running = runSchedules()
        .catch(() => console.error('Progress schedule check failed'))
        .finally(() => {
          running = undefined;
        });
  }
  const timer = setInterval(tick, 5 * 60_000);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
