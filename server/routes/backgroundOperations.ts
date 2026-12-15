import type { RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { issuePageSize } from '../../shared/backgroundOperations.js';
import {
  requestPrincipal,
  requireCurrentLogin,
  assertLoginNotExpired,
} from '../pathfinder/auth.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { transaction } from '../pathfinder/transactions.js';

const uuid = z.string().uuid();
const query = z.union([
  z.object({ projectId: uuid.optional() }).strict(),
  z.object({ projectId: uuid, jobId: uuid, after: uuid.optional() }).strict(),
]);

// Same job membership, dispatch decisions and retained-route exception as jobs.get
// and backgroundCalculationCounts. Never load dependencies, proposals or geometry.
const itemRows = `
  SELECT i.cable_id,i.status,i.state,i.message,c.tag,c.cable_id AS number,
    COALESCE(d.status, CASE WHEN a.reason_code IS NOT NULL THEN 'review-required' END) AS outcome,
    CASE WHEN d.status IS NULL THEN a.reason_code ELSE d.reason_code END AS reason,
    d.receipt_id,d.updated_at,
    COALESCE(i.status='calculated' AND rc.manual_protected AND rc.manual_routing=c.routing AND NULLIF(btrim(c.routing),'') IS NOT NULL,false) AS manual,
    (i.state IN ('complete','blocked','failed','cancelled') AND i.status<>'calculated') AS blocked
  FROM pf_job_items i
  LEFT JOIN pf_automatic_pair_dispatch d USING(project_id,job_id,cable_id)
  LEFT JOIN pf_automatic_pair_admission_decisions a USING(project_id,job_id,cable_id)
  LEFT JOIN cables c ON c.project_id=i.project_id AND c.id=i.cable_id
  LEFT JOIN pf_cable_routing_controls rc ON rc.project_id=i.project_id AND rc.cable_id=i.cable_id`;
const problem = `blocked OR (status='calculated' AND
  (outcome IS NULL OR outcome IN ('refused','review-required','authority-expired','stale','unknown')))`;

// Keep the preparation ID across submission. A completed calculation can still
// have automatic writes in flight. Scope the aggregation to the visible jobs.
export const operationsSql = `
WITH writing AS (
  SELECT project_id,job_id,bool_or(status<>'unknown') AS confirmed
  FROM pf_automatic_pair_dispatch WHERE status IN ('pending','running','unknown')
  GROUP BY project_id,job_id
), candidates AS MATERIALIZED (
  SELECT j.id,j.project_id, j.state, j.cancel_requested, j.failure,
    CASE WHEN e.job_id IS NOT NULL THEN 'automatic' WHEN b.filtered THEN 'filtered' ELSE 'all' END AS scope,
    COALESCE(b.created_at,j.created_at) AS started,j.updated_at,j.completed,j.total,NULL::int AS prepared,
    (j.state IN ('queued','running') OR (w.job_id IS NOT NULL AND (w.confirmed OR NOT j.cancel_requested))) AS active
  FROM pf_jobs j
  LEFT JOIN pf_recalculation_enrollments e ON e.project_id=j.project_id AND e.job_id=j.id
  LEFT JOIN pf_bulk_preparations b ON b.project_id=j.project_id AND b.id=j.id AND b.request_sha256=j.bulk_submission_sha256
  LEFT JOIN writing w ON w.project_id=j.project_id AND w.job_id=j.id
  WHERE j.kind='calculate' AND (j.bulk_submission_sha256 IS NOT NULL OR e.job_id IS NOT NULL)
  UNION ALL
  SELECT b.id,b.project_id,b.state,b.state='cancelled',b.failure,
    CASE WHEN COALESCE(b.filtered,b.request ? 'cableIds',false) THEN 'filtered' ELSE 'all' END,
    b.created_at,b.updated_at,0,b.total,b.prepared,b.state IN ('waiting','preparing')
  FROM pf_bulk_preparations b WHERE b.state<>'submitted'
), visible AS (
  (SELECT * FROM candidates WHERE active ORDER BY (project_id=$1::uuid) DESC,started DESC,id DESC LIMIT 8)
  UNION
  (SELECT * FROM candidates WHERE NOT active AND project_id=$1 ORDER BY started DESC,id DESC LIMIT 1)
  UNION
  (SELECT * FROM candidates WHERE NOT active ORDER BY started DESC,id DESC LIMIT 3)
)
SELECT v.id,v.project_id AS "projectId",p.project_number AS "projectNumber",v.scope,v.state AS status,
  v.active,v.cancel_requested AS "cancelRequested",v.failure,v.started AS "startedAt",
  CASE WHEN NOT v.active THEN greatest(v.updated_at,stats.last_write) END AS "finishedAt",
  v.completed AS processed,v.total,v.prepared,
  stats.calculated,stats.saved,stats.saving,stats.review,stats.blocked,stats.unchanged,
  stats.issues AS "issueCount",stats.items=v.total AS "hasAllItems",
  (SELECT count(*)::int FROM candidates WHERE active) AS "activeCount",
  (SELECT count(*)::int FROM candidates WHERE active AND project_id=$1) AS "projectActiveCount"
FROM visible v JOIN projects p ON p.id=v.project_id
CROSS JOIN LATERAL (
  SELECT count(*)::int AS items,max(updated_at) AS last_write,
    count(*) FILTER(WHERE status='calculated')::int AS calculated,
    count(*) FILTER(WHERE outcome IN ('written','already-written') AND receipt_id IS NOT NULL)::int AS saved,
    count(*) FILTER(WHERE status='calculated' AND outcome IN ('pending','running'))::int AS saving,
    count(*) FILTER(WHERE outcome='review-required' AND NOT manual)::int AS review,
    count(*) FILTER(WHERE blocked)::int AS blocked,
    count(*) FILTER(WHERE outcome='unchanged')::int AS unchanged,
    count(*) FILTER(WHERE ${problem})::int AS issues
  FROM (${itemRows} WHERE i.project_id=v.project_id AND i.job_id=v.id) items
) stats ORDER BY v.active DESC,v.started DESC,v.id DESC`;

export const issuesSql = `
  SELECT cable_id AS id,COALESCE(NULLIF(btrim(tag),''),'Cable '||number::text,cable_id::text) AS tag,
    CASE WHEN blocked THEN COALESCE(NULLIF(btrim(message),''),'Calculation could not be completed')
      WHEN reason='ROUTING_MANUAL_PROTECTED' THEN 'Protected manual route'
      WHEN reason='ROUTING_EXECUTION_PROTECTED' THEN 'Execution-protected route'
      WHEN outcome='review-required' THEN 'Review required before saving'
      WHEN outcome='stale' THEN 'Inputs changed before saving'
      WHEN outcome='authority-expired' THEN 'Permission to save automatically expired'
      WHEN outcome='unknown' THEN 'Save outcome is unconfirmed'
      WHEN outcome='refused' THEN 'Automatic save refused'
      ELSE 'No automatic save was scheduled' END AS reason,
    CASE WHEN blocked THEN status ELSE reason END AS code
  FROM (${itemRows}
    WHERE i.project_id=$1 AND i.job_id=$2 AND ($3::uuid IS NULL OR i.cable_id>$3)
      AND EXISTS(SELECT 1 FROM pf_jobs j LEFT JOIN pf_recalculation_enrollments e
        ON e.project_id=j.project_id AND e.job_id=j.id
        WHERE j.project_id=i.project_id AND j.id=i.job_id AND j.kind='calculate'
          AND (j.bulk_submission_sha256 IS NOT NULL OR e.job_id IS NOT NULL))
  ) items WHERE ${problem} ORDER BY cable_id LIMIT $4`;

// This global feed is restricted to current Path Finder administrators who
// already have project-wide visibility. It does not create calculation grants.
export function backgroundOperations(pool: Pool): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const parsed = query.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid operations query' });
      return;
    }
    try {
      const who = requestPrincipal(req);
      const data = await transaction(pool, async (client) => {
        const user = await client.query('SELECT is_admin FROM users WHERE id=$1 FOR SHARE', [
          who.userId,
        ]);
        if (user.rows[0]?.is_admin !== true) throw new PathFinderError('ADMIN_REQUIRED', 403);
        await requireCurrentLogin(client, who);
        const scope = parsed.data;
        if ('jobId' in scope) {
          const { rows } = await client.query(issuesSql, [
            scope.projectId,
            scope.jobId,
            scope.after ?? null,
            issuePageSize + 1,
          ]);
          assertLoginNotExpired(who);
          return {
            projectId: scope.projectId,
            jobId: scope.jobId,
            issues: rows.slice(0, issuePageSize),
            more: rows.length > issuePageSize,
          };
        }
        const { rows } = await client.query(operationsSql, [scope.projectId ?? null]);
        assertLoginNotExpired(who);
        const { activeCount = 0, projectActiveCount = 0 } = rows[0] ?? {};
        return {
          activeCount,
          projectActiveCount,
          jobs: rows.map(({ activeCount, projectActiveCount, ...job }) => job),
        };
      });
      res.json(data);
    } catch (error) {
      res
        .status(error instanceof PathFinderError ? error.status : 500)
        .json({ error: 'Cannot read background operations.' });
    }
  };
}
