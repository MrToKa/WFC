import { pathToFileURL } from 'node:url';
import { Pool } from 'pg';
import { z } from 'zod';
import { equipmentDashboard } from '../services/equipmentDashboard.js';
import { cableBaseline, type BaselineCable } from '../services/progress/cables.js';

const parameters = z.tuple([z.string().uuid(), z.string().min(1)]);

// Operator-only diagnostic. Do not initialize the application or run schema migrations.
export async function progressBaseline(pool: Pool, projectId: string, timeZone: string) {
  parameters.parse([projectId, timeZone]);
  const db = await pool.connect();
  try {
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {
      rows: [site],
    } = await db.query<{ today: string; databaseTimeZone: string; postgres: string }>(
      `SELECT to_char(now() AT TIME ZONE tz.name, 'YYYY-MM-DD') AS today,
              current_setting('TimeZone') AS "databaseTimeZone",
              current_setting('server_version') AS postgres
       FROM projects p CROSS JOIN pg_timezone_names tz WHERE p.id=$1 AND tz.name=$2`,
      [projectId, timeZone],
    );
    if (!site) throw Error('UNKNOWN_PROJECT_OR_TIME_ZONE');

    // Keep DATEs as calendar strings even if the host uses a different time zone.
    // No joins to versions, materials or endpoints that could multiply cable counts.
    const { rows } = await db.query<BaselineCable>(
      `SELECT mto, install_length AS "installLength",
              to_char(pull_date,'YYYY-MM-DD') AS "pullDate",
              to_char(connected_from,'YYYY-MM-DD') AS "connectedFrom",
              to_char(connected_to,'YYYY-MM-DD') AS "connectedTo",
              to_char(tested,'YYYY-MM-DD') AS tested,
              concat_ws(' ',routing,remarks) ~* '\\mcancell?ed\\M' AS "cancellationHint",
              concat_ws(' ',routing,remarks) ~* '\\mon[[:space:]]+hold\\M' AS "holdHint"
       FROM cables WHERE project_id=$1`,
      [projectId],
    );
    const {
      rows: [history],
    } = await db.query(
      `SELECT count(DISTINCT c.id) FILTER (WHERE v.id IS NULL)::int AS "withoutVersions",
              count(v.id)::int AS versions,
              count(*) FILTER (WHERE v.change_source='import')::int AS "importVersions",
              to_char(min(v.created_at) AT TIME ZONE $2, 'YYYY-MM-DD') AS "firstRecordedDay",
              count(*) FILTER (WHERE (v.created_at AT TIME ZONE $2)::date <>
                                     (v.created_at AT TIME ZONE 'UTC')::date)::int AS "differentDayFromUtc"
       FROM cables c LEFT JOIN cable_versions v ON v.cable_id=c.id WHERE c.project_id=$1`,
      [projectId, timeZone],
    );
    const {
      rows: [equipmentHistory],
    } = await db.query(
      `SELECT count(DISTINCT i.id) FILTER (WHERE NOT i.archived)::int AS active,
              count(DISTINCT i.id) FILTER (WHERE i.archived)::int AS archived,
              count(DISTINCT i.id) FILTER (WHERE v.item_id IS NULL)::int AS "withoutVersions",
              count(v.item_id)::int AS versions,
              to_char(min(v.changed_at) AT TIME ZONE $2, 'YYYY-MM-DD') AS "firstRecordedDay",
              count(*) FILTER (WHERE (v.changed_at AT TIME ZONE $2)::date <>
                                     (v.changed_at AT TIME ZONE 'UTC')::date)::int AS "differentDayFromUtc"
       FROM equipment_items i LEFT JOIN equipment_item_versions v
         ON v.project_id=i.project_id AND v.item_id=i.id WHERE i.project_id=$1`,
      [projectId, timeZone],
    );
    const { total, categories } = await equipmentDashboard(db, projectId, {
      asOf: site.today,
      page: 1,
    });
    const { rows: assignments } = await db.query(
      `SELECT CASE WHEN u.is_admin THEN 'admin' ELSE u.role END AS role, count(*)::int AS assigned
       FROM user_project_access a JOIN users u ON u.id=a.user_id
       WHERE a.project_id=$1 GROUP BY 1 ORDER BY 1`,
      [projectId],
    );

    return {
      projectId,
      timeZone,
      ...site,
      assignments,
      cables: { ...cableBaseline(rows, site.today), history: { ...history, verifiedFrom: null } },
      equipment: { total, categories, history: { ...equipmentHistory, verifiedFrom: null } },
    };
  } finally {
    try {
      await db.query('ROLLBACK');
    } finally {
      db.release();
    }
  }
}

async function main(args: string[]) {
  const parsed = parameters.safeParse(args);
  if (!parsed.success || !process.env.DATABASE_URL) {
    console.error(
      'Set DATABASE_URL and run npm run progress:baseline -- <project UUID> <IANA time zone>',
    );
    process.exitCode = 1;
    return;
  }
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
  });
  try {
    console.log(JSON.stringify(await progressBaseline(pool, ...parsed.data), null, 2));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error.message === 'UNKNOWN_PROJECT_OR_TIME_ZONE'
        ? 'Unknown project or PostgreSQL time zone.'
        : 'Baseline failed. Check database connectivity, read access and the Equipment schema.',
    );
    process.exitCode = 1;
  });
}
