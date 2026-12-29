import { scopeQuery } from './reader.js';
import { z } from 'zod';
import type { Pool, Client } from 'pg';
import { pilotPageSize, type PilotField, type PilotPage } from '../../shared/cablePilot.js';
import type { PilotConfig } from '../authorization/pilot.js';

// The access check and the result use the same PostgreSQL snapshot. A second
// assignment closes access even if the configured project is still assigned.
const authority = `
  SELECT p.project_number
  FROM users u
  JOIN user_project_access a ON a.user_id = u.id
  JOIN projects p ON p.id = a.project_id
  WHERE u.id = $1 AND p.id = $2 AND u.role = 'basic' AND u.is_admin IS FALSE
    AND NOT EXISTS (SELECT 1 FROM user_project_access other
                    WHERE other.user_id = u.id AND other.project_id <> p.id)`;

export type PilotActor = { userId: string; generation?: string };

export async function assertRevocationSchema(pool: Pool | Client) {
  const result = await pool.query(`
    SELECT count(*)::int AS installed FROM pg_catalog.pg_trigger
    WHERE tgenabled IN ('O','A') AND NOT tgisinternal AND (tgrelid,tgname) IN (
      ('public.users'::regclass,'wfc_pilot_role_changed'),
      ('public.user_project_access'::regclass,'wfc_pilot_assignment_changed'),
      ('public.user_project_access'::regclass,'wfc_pilot_assignments_cleared'),
      ('public.wfc_pilot_identities'::regclass,'wfc_pilot_identity_changed')
    )`);
  if (result.rows[0]?.installed !== 4)
    throw Error('Pilot revocation triggers missing or disabled. Apply server/pilot/identity.sql.');
}

export async function loginGeneration(pool: Pool, userId: string, tenantId: string) {
  const { rows } = await pool.query<{ generation: string }>(
    'SELECT generation FROM wfc_pilot.members WHERE user_id=$1 AND tenant_id=$2',
    [userId, tenantId],
  );
  return rows[0]?.generation;
}

export async function linkedActor(pool: Pool, tenantId: string, objectId: string) {
  const result = await pool.query<PilotActor>(
    'SELECT user_id AS "userId", generation FROM wfc_pilot.members WHERE tenant_id=$1 AND object_id=$2',
    [tenantId, objectId],
  );
  return result.rows[0];
}

// Re-enabling a disabled account never revives a session issued before the change.
function accessQuery(config: PilotConfig, actor: PilotActor, extra: (number | string)[] = []) {
  const params = [actor.userId, config.projectId, ...extra];
  if (config.authentication.mode === 'local-test') return { sql: authority, params };
  if (!actor.generation) throw Error('Missing employee binding');
  const idx = params.push(actor.generation);
  const scope = scopeQuery(config, params.length);
  return {
    sql: `SELECT project_number FROM wfc_pilot.members
      WHERE user_id=$1 AND project_id=$2 AND generation=$${idx} AND EXISTS (${scope.text})`,
    params: [...params, ...scope.values],
  };
}

export async function assigned(pool: Pool, config: PilotConfig, actor: PilotActor) {
  const { sql, params } = accessQuery(config, actor);
  return (await pool.query(sql, params)).rows.length === 1;
}

// All SQL identifiers come from this closed map. Neither the full project nor
// computed cable fields are ever loaded by the pilot process.
const localColumns: Record<PilotField, string> = {
  cableId: 'c.cable_id',
  revision: 'c.revision',
  tag: 'c.tag',
  typeName: 't.name',
  fromLocation: 'c.from_location',
  toLocation: 'c.to_location',
};

export type PageRequest = { page: number; sort: PilotField; direction: 'asc' | 'desc'; q: string };

// Keep the HTTP response closed even if a future SQL edit selects extra data.
export function pageContract(fields: PilotField[]) {
  const values = Object.fromEntries(
    fields.filter((field) => field !== 'cableId').map((field) => [field, z.string().nullable()]),
  );
  const row = z.object({ ...values, cableId: z.number().int() }).strict();
  return z
    .object({
      projectNumber: z.string(),
      total: z.number().int().nonnegative(),
      cables: z.array(row).max(pilotPageSize),
    })
    .strict();
}

export async function cablePage(
  pool: Pool,
  config: PilotConfig,
  actor: PilotActor,
  input: PageRequest,
) {
  const corporate = config.authentication.mode === 'entra';
  const columns = corporate ? { ...localColumns, typeName: 'c.type_name' } : localColumns;
  const source = corporate
    ? 'wfc_pilot.sheet c'
    : 'public.cables c LEFT JOIN public.cable_types t ON t.id = c.cable_type_id AND t.project_id = c.project_id';
  const projection = config.fields.map((key) => `${columns[key]} AS "${key}"`).join(', ');
  const search = config.fields
    .map((key) => `strpos(lower(${columns[key]}::text), lower($3)) > 0`)
    .join(' OR ');
  if (!config.fields.includes(input.sort)) throw Error('Invalid sort column');
  const order = [
    `"${input.sort}" ${input.direction === 'desc' ? 'DESC' : 'ASC'}`,
    ...config.fields.filter((key) => key !== input.sort).map((key) => `"${key}"`),
  ].join(', ');
  const { sql, params } = accessQuery(config, actor, [
    input.q,
    pilotPageSize,
    (input.page - 1) * pilotPageSize,
  ]);
  const result = await pool.query<PilotPage>(
    `
    WITH authorized AS MATERIALIZED (${sql}),
    filtered AS MATERIALIZED (
      SELECT ${projection}
      FROM ${source}
      WHERE c.project_id = $2 AND EXISTS (SELECT 1 FROM authorized)
        AND ($3 = '' OR ${search})
    )
    SELECT project_number AS "projectNumber",
      (SELECT count(*)::integer FROM filtered) AS total,
      COALESCE((SELECT json_agg(page_rows ORDER BY ${order}) FROM (
        SELECT * FROM filtered ORDER BY ${order} LIMIT $4 OFFSET $5
      ) page_rows), '[]'::json) AS cables
    FROM authorized`,
    params,
  );
  return result.rows[0];
}
