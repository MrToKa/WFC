import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { z } from 'zod';
import { scopeStatuses } from '../../shared/cableScope.js';
import { progressDay, siteDay } from '../../shared/progressReport.js';
import { CABLE_MTO_VALUES } from '../models/cable.js';
import { progressTimeZone } from '../services/progress/calendar.js';

const uuid = z.string().uuid().toLowerCase();
const period = z
  .object({
    from: progressDay,
    status: z.enum([...scopeStatuses, 'removed']),
    mto: z.enum(CABLE_MTO_VALUES).nullable(),
  })
  .strict();
// Optional evidence for cables lost before the archival trigger existed.
const historicalFacts = z
  .object({
    revision: z.string().nullable(),
    from_location: z.string().nullable(),
    to_location: z.string().nullable(),
    install_length: z.number().int().nonnegative().max(2147483647).nullable(),
    pull_date: progressDay.nullable(),
    connected_from: progressDay.nullable(),
    connected_to: progressDay.nullable(),
    tested: progressDay.nullable(),
  })
  .strict();
const entry = z
  .object({
    id: uuid,
    number: z.number().int().positive().max(2147483647),
    tag: z.string().nullable(),
    periods: z.array(period).min(1),
    archive: historicalFacts.optional(),
  })
  .strict();
const revision = z
  .object({
    projectId: uuid,
    verifiedFrom: progressDay,
    revision: z.string().trim().min(1).max(200),
    actorId: uuid,
    cables: z.array(entry),
  })
  .strict();

class ReviewError extends Error {}
type RegisterRow = {
  id: string;
  number: number;
  tag: string | null;
  mto: string | null;
  removed: string | null;
  sameDayRemoval: boolean;
  periods: z.infer<typeof period>[];
};

async function register(db: PoolClient, id: string) {
  const {
    rows: [project],
  } = await db.query(
    `SELECT p.id,b.verified_from,(SELECT coalesce(max(event_id),0)::text
      FROM project_cable_scope_events WHERE project_id=p.id) AS checkpoint
     FROM projects p LEFT JOIN project_cable_scope_baselines b ON b.project_id=p.id WHERE p.id=$1`,
    [id],
  );
  if (!project) throw new ReviewError('Unknown project');
  if (project.verified_from) throw new ReviewError('A verified baseline already exists');
  const { rows } = await db.query<RegisterRow>(
    `WITH inventory AS (
       SELECT id,cable_id AS number,tag,mto,NULL::date AS removed,updated_at FROM cables WHERE project_id=$1
       UNION ALL
       SELECT cable_uuid,(snapshot->>'cable_id')::int,snapshot->>'tag',snapshot->>'mto',removed_on,recorded_at
       FROM project_cable_archives WHERE project_id=$1
     ), periods AS (
       SELECT cable_uuid,jsonb_agg(jsonb_build_object('from',to_char(valid_from,'YYYY-MM-DD'),
          'status',status,'mto',mto) ORDER BY valid_from) AS periods
       FROM project_cable_scope_periods WHERE project_id=$1 GROUP BY cable_uuid
     )
     SELECT i.id,i.number,i.tag,i.mto,extract(epoch from i.updated_at) AS modified,to_char(i.removed,'YYYY-MM-DD') AS removed,
       (i.removed IS NOT NULL AND jsonb_array_length(p.periods)=1 AND EXISTS (
         SELECT 1 FROM project_cable_scope_events e WHERE e.project_id=$1 AND e.cable_uuid=i.id
           AND e.effective_on=i.removed AND e.status='active'
       )) AS "sameDayRemoval",
       coalesce(p.periods,'[]') AS periods FROM inventory i
     LEFT JOIN periods p ON p.cable_uuid=i.id ORDER BY i.id`,
    [id],
  );
  return { checkpoint: project.checkpoint, rows };
}

export async function scopeTemplate(db: PoolClient, projectId: string) {
  const { rows } = await register(db, uuid.parse(projectId));
  return {
    projectId,
    verifiedFrom: null,
    revision: '',
    actorId: null,
    cables: rows.map(({ id, number, tag, mto, periods, sameDayRemoval }) => ({
      id,
      number,
      tag,
      // A removal trigger on a legacy cable proves only the end of its life.
      periods:
        periods.length && (periods[0].status !== 'removed' || sameDayRemoval)
          ? periods
          : [{ from: null, status: 'active', mto }, ...periods],
    })),
  };
}

export async function seedScope(pool: Pool, input: unknown, approval?: string) {
  const plan = revision.parse(input);
  const { projectId, verifiedFrom, actorId } = plan;
  const today = siteDay(progressTimeZone(projectId));
  if (verifiedFrom > today) throw new ReviewError('Future coverage is not allowed');
  const db = await pool.connect();
  try {
    await db.query(
      approval === undefined ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN',
    );
    if (approval !== undefined)
      await db.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE', [projectId]);
    const current = await register(db, projectId);
    if (!(await db.query('SELECT 1 FROM users WHERE id=$1 AND is_admin', [actorId])).rowCount)
      throw new ReviewError('An administrator ID is required');
    const pending = new Map(current.rows.map((row) => [row.id, row]));
    const seen = new Set<string>();
    const events = [];
    const archives = [];
    const statusChanges = [];
    const finalStatuses = { active: 0, onHold: 0, cancelled: 0, removed: 0 };
    let opening = 0,
      closing = 0;
    for (const cable of plan.cables) {
      const { id, periods, archive } = cable;
      if (seen.has(id)) throw new ReviewError('Duplicate cable ' + id);
      seen.add(id);
      const row = pending.get(id);
      pending.delete(id);
      const last = periods[periods.length - 1];
      finalStatuses[last.status]++;
      if (row) {
        if (
          row.removed &&
          row.removed > verifiedFrom &&
          periods.length === 1 &&
          !row.sameDayRemoval
        )
          throw new ReviewError('Missing scope before removal for ' + id);
        const previousStatus = row.periods.at(-1)?.status ?? 'active';
        if (previousStatus !== last.status)
          statusChanges.push({ id, previousStatus, status: last.status });
        if (
          archive ||
          row.number !== cable.number ||
          row.tag !== cable.tag ||
          row.mto !== last.mto ||
          row.removed !== (last.status === 'removed' ? last.from : null)
        )
          throw new ReviewError('Register mismatch for ' + id);
      } else {
        if (!archive || last.status !== 'removed' || periods.length < 2)
          throw new ReviewError('Missing cable or archival evidence for ' + id);
        archives.push({
          id,
          removed: last.from,
          snapshot: {
            ...archive,
            id,
            project_id: projectId,
            cable_id: cable.number,
            tag: cable.tag,
            mto: last.mto,
          },
        });
      }
      let previous = '';
      for (const change of periods) {
        if (
          change.from <= previous ||
          change.from > today ||
          (change.status === 'removed' && change !== last)
        )
          throw new ReviewError('Invalid period order or removal date for ' + id);
        previous = change.from;
        events.push({ id, ...change });
      }
      const included = (p?: z.infer<typeof period>) =>
        p && (p.status === 'active' || p.status === 'onHold');
      if (included([...periods].reverse().find((p) => p.from <= verifiedFrom))) opening++;
      if (included(last)) closing++;
    }
    for (const row of pending.values()) {
      if (!row.removed || row.removed > verifiedFrom)
        throw new ReviewError('Missing UUID ' + row.id);
    }
    if (
      archives.length &&
      (
        await db.query(
          `SELECT 1 FROM cables WHERE id=ANY($1::uuid[]) UNION ALL
       SELECT 1 FROM project_cable_archives WHERE cable_uuid=ANY($1::uuid[]) LIMIT 1`,
          [archives.map((a) => a.id)],
        )
      ).rowCount
    )
      throw new ReviewError('Archived UUID already belongs to a register');

    const digest = createHash('sha256')
      .update(JSON.stringify({ plan, current, today }))
      .digest('hex');
    const preview = {
      projectId,
      revision: plan.revision,
      verifiedFrom,
      today,
      opening,
      closing,
      finalStatuses,
      statusChanges,
      events: events.length,
      recoveredArchives: archives.length,
      digest,
    };
    if (approval === undefined) {
      await db.query('ROLLBACK');
      return { ...preview, applied: false };
    }
    if (approval !== digest)
      throw new ReviewError('Preview changed. Review the current register again.');
    await db.query(
      `INSERT INTO project_cable_scope_baselines(project_id,verified_from,revision,previous_event_id,actor_id)
       VALUES($1,$2,$3,$4,$5)`,
      [projectId, verifiedFrom, plan.revision, current.checkpoint, actorId],
    );
    await db.query(
      `INSERT INTO project_cable_archives(project_id,cable_uuid,removed_on,snapshot,versions,actor_id)
       SELECT $1,id,removed,snapshot,'[]',$2 FROM jsonb_to_recordset($3) AS x(id uuid,removed date,snapshot jsonb)`,
      [projectId, actorId, JSON.stringify(archives)],
    );
    await db.query(
      `INSERT INTO project_cable_scope_events(project_id,cable_uuid,effective_on,status,mto,reason,source,actor_id)
       SELECT $1,id,"from",status,mto,$2,'baseline',$3 FROM jsonb_to_recordset($4)
         AS x(id uuid,"from" date,status text,mto text) ORDER BY id,"from"`,
      [projectId, plan.revision, actorId, JSON.stringify(events)],
    );
    await db.query('COMMIT');
    return { ...preview, applied: true };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

async function main(args: string[]) {
  const [action, file, digest] = args;
  if (
    !process.env.DATABASE_URL ||
    !['template', 'preview', 'apply'].includes(action) ||
    args.length !== (action === 'apply' ? 3 : 2) ||
    (action === 'apply' && !digest)
  )
    throw new ReviewError(
      'Set DATABASE_URL. Use template <project UUID>, preview <file> or apply <file> <digest>.',
    );
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
  });
  try {
    if (action === 'template') {
      const db = await pool.connect();
      try {
        console.log(JSON.stringify(await scopeTemplate(db, file), null, 2));
      } finally {
        db.release();
      }
    } else {
      const data = JSON.parse(await readFile(file, 'utf8'));
      console.log(JSON.stringify(await seedScope(pool, data, digest), null, 2));
    }
  } finally {
    await pool.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof ReviewError
        ? error.message
        : error instanceof z.ZodError
          ? error.issues.map((i) => i.path.join('.') + ' ' + i.message)
          : 'Unable to load scope. Check the revision file, database and installed schema.',
    );
    process.exitCode = 1;
  });
}
