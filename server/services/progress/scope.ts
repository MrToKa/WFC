import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { CableScope, scopeChange } from '../../../shared/cableScope.js';
import { siteDay } from '../../../shared/progressReport.js';
import { progressTimeZone } from './calendar.js';

export async function scopeContext(
  db: PoolClient,
  project: string,
  actor: string | undefined,
  source: 'manual' | 'import' | 'delete' | 'delete-type' | 'clear',
) {
  await db.query(
    `SELECT set_config('wfc.scope_actor',$1,true),set_config('wfc.scope_source',$2,true),
            set_config('wfc.scope_zone',$3,true)`,
    [actor ?? '', source, progressTimeZone(project)],
  );
}

export async function readScope(
  db: Pick<PoolClient, 'query'>,
  projectId: string,
  cableId: string,
): Promise<CableScope | undefined> {
  const {
    rows: [row],
  } = await db.query(
    `SELECT coalesce(e.status,'active') AS status, coalesce(e.event_id,0)::text AS "eventId",
            to_char(e.effective_on,'YYYY-MM-DD') AS "effectiveOn",e.reason
     FROM cables c LEFT JOIN LATERAL (
       SELECT * FROM project_cable_scope_events WHERE project_id=c.project_id AND cable_uuid=c.id
       ORDER BY event_id DESC LIMIT 1
     ) e ON true WHERE c.project_id=$1 AND c.id=$2`,
    [projectId, cableId],
  );
  const timeZone = progressTimeZone(projectId);
  return row && { ...row, projectId, cableId, timeZone, today: siteDay(timeZone) };
}

export async function changeScope(
  db: PoolClient,
  projectId: string,
  cableId: string,
  actor: string,
  change: z.infer<typeof scopeChange>,
) {
  await db.query('SELECT id FROM projects WHERE id=$1 FOR NO KEY UPDATE', [projectId]);
  await db.query('SELECT id FROM cables WHERE project_id=$1 AND id=$2 FOR UPDATE', [
    projectId,
    cableId,
  ]);
  const current = await readScope(db, projectId, cableId);
  if (!current) return { status: 404, body: { error: 'Cable not found' } };
  if (current.eventId !== change.expectedEvent)
    return { status: 409, body: { error: 'Cable scope changed. Reload before saving.' } };
  if (
    change.effectiveOn > current.today ||
    (current.effectiveOn && change.effectiveOn < current.effectiveOn)
  )
    return {
      status: 400,
      body: { error: 'Choose a date from the latest scope change through today.' },
    };
  if (current.status === change.status) return { status: 200, body: current };
  await db.query(
    `INSERT INTO project_cable_scope_events(project_id,cable_uuid,effective_on,status,mto,reason,source,actor_id)
     SELECT project_id,id,$3,$4,mto,$5,'status',$6 FROM cables WHERE project_id=$1 AND id=$2`,
    [projectId, cableId, change.effectiveOn, change.status, change.reason, actor],
  );
  return { status: 200, body: await readScope(db, projectId, cableId) };
}
