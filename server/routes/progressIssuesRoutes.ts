import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  archiveScope,
  issueLabel,
  issueRequest,
  type IssuedReport,
  type ProgressSchedule,
} from '../../shared/progressIssues.js';
import { PeriodError } from '../../shared/reportPeriod.js';
import { pool } from '../db.js';
import { requireProjectEdit, requireProjectExport } from '../middleware.js';
import { withTransaction } from '../utils/transaction.js';
import { IssueError, issueColumns, issueReport } from '../services/progress/issues.js';
import { scheduleReport } from '../services/progress/schedules.js';

export const progressIssuesRouter = Router({ mergeParams: true });
function handle(action: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response) => {
    try {
      await action(req, res);
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof IssueError) res.status(error.status).json({ error: error.message });
      else if (error instanceof PeriodError) res.status(400).json({ error: error.message });
      else if (error instanceof z.ZodError)
        res.status(400).json({ error: 'Invalid progress report request.' });
      else if (
        error instanceof Error &&
        'code' in error &&
        ['23505', '40001'].includes(String(error.code))
      )
        res.status(409).json({ error: 'A report changed concurrently. Please retry.' });
      else res.status(500).json({ error: 'The report archive is unavailable.' });
    }
  };
}
const archiveQuery = z
  .object({ scope: archiveScope, layout: z.literal('mto').optional() })
  .strict();
const listQuery = archiveQuery
  .extend({ page: z.coerce.number().int().min(1).max(1000000).default(1) })
  .strict();
progressIssuesRouter.get(
  '/issues',
  requireProjectExport,
  handle(async (req, res) => {
    const { projectId } = req.params;
    const { scope, layout, page } = listQuery.parse(req.query);
    const { rows } = await pool.query<IssuedReport>(
      `SELECT ${issueColumns} FROM progress_issues WHERE project_id=$1 AND scope=$2
    AND (query->>'layout') IS NOT DISTINCT FROM $3::text ORDER BY issued_at DESC,id LIMIT 11 OFFSET $4`,
      [projectId, scope, layout ?? null, (page - 1) * 10],
    );
    const schedules = req.canEditProject
      ? (
          await pool.query<ProgressSchedule>(
            `
    SELECT id,query,author,to_char(next_on,'YYYY-MM-DD') AS "nextOn",last_error AS error
    FROM progress_schedules WHERE project_id=$1 AND scope=$2 AND (query->>'layout') IS NOT DISTINCT FROM $3::text ORDER BY next_on,id`,
            [projectId, scope, layout ?? null],
          )
        ).rows
      : [];
    res.json({ projectId, scope, issues: rows.slice(0, 10), more: rows.length > 10, schedules });
  }),
);

progressIssuesRouter.get(
  '/issues/:id/:file',
  requireProjectExport,
  handle(async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const file = z.enum(['pdf', 'xlsx']).parse(req.params.file);
    const { scope, layout } = archiveQuery.parse(req.query);
    const {
      rows: [result],
    } = await pool.query(
      `SELECT number,revision,${file} AS content FROM progress_issues
    WHERE project_id=$1 AND id=$2 AND scope=$3 AND (query->>'layout') IS NOT DISTINCT FROM $4::text`,
      [req.params.projectId, id, scope, layout ?? null],
    );
    if (!result) throw new IssueError(404, 'Issued report not found.');
    res
      .attachment(`WFC-${issueLabel(result)}-${layout ? 'detailed-weekly' : scope}.${file}`)
      .send(result.content);
  }),
);

progressIssuesRouter.post(
  '/issues',
  requireProjectEdit,
  handle(async (req, res) => {
    const { query, dataVersion } = issueRequest.parse(req.body);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const { issue, created } = await withTransaction(async (db) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      return issueReport(db, req.params.projectId, req.userId!, query, {
        dataVersion,
        signal: controller.signal,
      });
    });
    res.status(created ? 201 : 200).json({ issue, created });
  }),
);

progressIssuesRouter.post(
  '/schedules',
  requireProjectEdit,
  handle(async (req, res) => {
    const { query } = issueRequest.pick({ query: true }).parse(req.body);
    res.status(201).json(await scheduleReport(req.params.projectId, req.userId!, query));
  }),
);
progressIssuesRouter.delete(
  '/schedules/:id',
  requireProjectEdit,
  handle(async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const result = await pool.query(
      'DELETE FROM progress_schedules WHERE project_id=$1 AND id=$2',
      [req.params.projectId, id],
    );
    if (!result.rowCount) throw new IssueError(404, 'Schedule not found.');
    res.sendStatus(204);
  }),
);
