import type { PoolClient } from 'pg';
import { mapCableRow, type CableWithTypeRow } from '../models/cable.js';
import { mapTrayRow, type TrayRow } from '../models/tray.js';

const limit = 100000;
// This catalog lives longer than one item. Keep its ownership much smaller than the
// one-read project limit, especially for trays with large CAD change histories.
const retention = { rows: 8192, estimatedBytes: 32 * 1024 * 1024, retryMilliseconds: 60000 };
type CableRow = CableWithTypeRow & {
  cable_write_revision: string;
  control_revision: string | null;
  manual_protected: boolean | null;
  execution_locked: boolean | null;
  effective_routing: string | null;
};

const cableColumns = `c.*, c.cable_write_revision::text,
  ct.name AS type_name, ct.purpose AS type_purpose, ct.diameter_mm AS type_diameter_mm,
  ct.weight_kg_per_m AS type_weight_kg_per_m, k.revision::text AS control_revision,
  k.manual_protected, k.execution_locked,
  CASE WHEN k.execution_locked THEN k.execution_routing WHEN k.manual_protected THEN k.manual_routing
       ELSE c.routing END AS effective_routing`;
const cableJoins = `JOIN cable_types ct ON ct.id=c.cable_type_id AND ct.project_id=c.project_id
  LEFT JOIN pf_cable_routing_controls k ON k.project_id=c.project_id AND k.cable_id=c.id`;

export async function readFullCapacityCatalog(client: PoolClient, projectId: string) {
  const trayRows = (await client.query<TrayRow>(
    '/* tray-capacity:trays */ SELECT * FROM trays WHERE project_id=$1 ORDER BY name,id LIMIT 100001', [projectId])).rows;
  const cableRows = (await client.query<CableRow>(`/* tray-capacity:cables */
    SELECT ${cableColumns} FROM cables c ${cableJoins}
    WHERE c.project_id=$1 ORDER BY c.cable_id,c.id LIMIT 100001`, [projectId])).rows;
  return { cableRows, trayRows, cables: cableRows.slice(0, limit).map(mapCableRow), trays: trayRows.slice(0, limit).map(mapTrayRow) };
}
export type CapacityCatalog = { read: typeof readFullCapacityCatalog };

// xmin changes on committed updates from another transaction. ctid also distinguishes updates
// within one transaction. Include the relation file identity to invalidate after a table rewrite.
const version = (alias: string) =>
  `pg_relation_filenode(${alias}.tableoid)::text || '/' || ${alias}.xmin::text || '/' || ${alias}.ctid::text`;
// The manifest and the changed rows must be observed in the SAME PostgreSQL snapshot, even at
// READ COMMITTED. Keeping both CTEs narrow avoids detoasting full rows on a cache hit.
const deltaQuery = `/* tray-capacity:catalog-delta */
  WITH cable_versions AS MATERIALIZED (
    SELECT c.id,c.cable_id,
      c.id::text || ':' || ${version('c')} || ':' || ${version('ct')} || ':' ||
      coalesce(${version('k')},'-') AS token
    FROM cables c ${cableJoins} WHERE c.project_id=$1 ORDER BY c.cable_id,c.id LIMIT ${retention.rows + 1}
  ), tray_versions AS MATERIALIZED (
    SELECT t.id,t.name,t.id::text || ':' || ${version('t')} AS token
    FROM trays t WHERE t.project_id=$1 ORDER BY t.name,t.id LIMIT ${retention.rows + 1}
  ), eligible AS (
    SELECT (SELECT count(*) FROM cable_versions)+(SELECT count(*) FROM tray_versions) <= ${retention.rows} AS fits
  ), delta AS (
    SELECT CASE WHEN fits THEN ARRAY(SELECT token FROM cable_versions ORDER BY cable_id,id) END AS cable_order,
           CASE WHEN fits THEN ARRAY(SELECT token FROM tray_versions ORDER BY name,id) END AS tray_order,
           NULL::text AS cable_token,NULL::text AS tray_token,NULL::uuid AS cable_id,NULL::uuid AS tray_id
    FROM eligible
    UNION ALL
    SELECT NULL,NULL,v.token,NULL,v.id,NULL FROM cable_versions v
      WHERE (SELECT fits FROM eligible) AND NOT EXISTS (SELECT 1 FROM unnest($2::text[]) known(token) WHERE known.token=v.token)
    UNION ALL
    SELECT NULL,NULL,NULL,v.token,NULL,v.id FROM tray_versions v
      WHERE (SELECT fits FROM eligible) AND NOT EXISTS (SELECT 1 FROM unnest($3::text[]) known(token) WHERE known.token=v.token)
  )
  SELECT d.cable_order,d.tray_order,d.cable_token,d.tray_token,${cableColumns},
         NULL::boolean AS _capacity_tray_columns,t.*
  FROM delta d
  LEFT JOIN cables c ON c.project_id=$1 AND c.id=d.cable_id
  LEFT JOIN cable_types ct ON ct.project_id=c.project_id AND ct.id=c.cable_type_id
  LEFT JOIN pf_cable_routing_controls k ON k.project_id=c.project_id AND k.cable_id=c.id
  LEFT JOIN trays t ON t.project_id=$1 AND t.id=d.tray_id`;

type Entry<Row, Mapped> = { row: Row; estimatedBytes: number; mapped?: Mapped };
type Entries<Row, Mapped> = Map<string, Entry<Row, Mapped>>;
type ProjectCache = {
  projectId: string;
  cables: Entries<CableRow, ReturnType<typeof mapCableRow>>;
  trays: Entries<TrayRow, ReturnType<typeof mapTrayRow>>;
};

// Both projections use id, project_id, timestamps, etc. Preserve native pg type decoding and the
// original column names (including the final text override for cable_write_revision).
function record<Row>(names: string[], values: unknown[], start: number, end: number): Row {
  const row: Record<string, unknown> = {};
  for (let i = start; i < end; i++) row[names[i]] = values[i];
  return row as Row;
}

// Estimate the retained raw + mapped projections conservatively on changed rows only.
// Bound traversal for unusually large or deeply nested JSON without building another
// serialized copy. All inputs are native pg scalars, arrays, dates or parsed JSON.
function rowBytes(value: unknown, remaining: number, depth = 0): number {
  if (typeof value === 'string') return 32 + 2 * value.length;
  if (value === null || typeof value !== 'object') return 16;
  if (value instanceof Date) return 64;
  if (depth >= 24) return retention.estimatedBytes + 1;
  let bytes = 64;
  if (Array.isArray(value)) {
    for (const item of value) {
      bytes += 8 + rowBytes(item, remaining - bytes, depth + 1);
      if (bytes > remaining) break;
    }
  } else {
    const object = value as Record<string, unknown>;
    for (const key of Object.keys(object)) {
      bytes += 32 + key.length * 2 + rowBytes(object[key], remaining - bytes, depth + 1);
      if (bytes > remaining) break;
    }
  }
  return bytes;
}

function entry<Row>(row: Row, token: string) {
  return { row, estimatedBytes: 512 + 2 * token.length + 2 * rowBytes(row, retention.estimatedBytes / 2) };
}

function ordered<Row, Mapped>(tokens: string[], changed: Entries<Row, Mapped>, mapRow: (row: Row) => Mapped,
  previous?: Entries<Row, Mapped>) {
  const entries: Entries<Row, Mapped> = new Map(), rows: Row[] = [], mapped: Mapped[] = [];
  let estimatedBytes = 0;
  for (const token of tokens) {
    const entry = changed.get(token) ?? previous?.get(token);
    if (!entry) throw new Error('Missing row in capacity catalog snapshot.');
    entries.set(token, entry);
    estimatedBytes += entry.estimatedBytes;
    rows.push(entry.row);
    if (mapped.length < limit) mapped.push(entry.mapped ??= mapRow(entry.row));
  }
  return { entries, rows, mapped, estimatedBytes };
}

/** Scope one instance to one worker/database. An observation can be reused only when the caller's
 * own snapshot sees its exact tuple versions. This also handles rollback and older concurrent reads. */
export function createCapacityCatalog(): CapacityCatalog {
  let latest: ProjectCache | undefined;
  let bypass: { projectId: string; until: number } | undefined;
  function bypassProject(projectId: string) {
    latest = undefined;
    bypass = { projectId, until: Date.now() + retention.retryMilliseconds };
  }
  return {
    async read(client, projectId) {
      if (bypass?.projectId === projectId && bypass.until > Date.now()) return readFullCapacityCatalog(client, projectId);
      const previous = latest?.projectId === projectId ? latest : undefined;
      const result = await client.query<unknown[]>({ rowMode: 'array', text: deltaQuery,
        values: [projectId, previous ? [...previous.cables.keys()] : [], previous ? [...previous.trays.keys()] : []] });
      // An over-limit manifest has NULL orders and no row payloads. The ordinary reader
      // retains the original overflow sentinel and never maps it into a public record.
      if (result.rows.length === 1 && result.rows[0][0] === null && result.rows[0][1] === null) {
        bypassProject(projectId);
        return readFullCapacityCatalog(client, projectId);
      }
      const names = result.fields.map(field => field.name), split = names.indexOf('_capacity_tray_columns');
      const changedCables: ProjectCache['cables'] = new Map(), changedTrays: ProjectCache['trays'] = new Map();
      let cableOrder: string[] | undefined, trayOrder: string[] | undefined;
      for (const values of result.rows) {
        const [cableManifest, trayManifest, cableToken, trayToken] = values;
        if (typeof cableToken === 'string') {
          const row = record<CableRow>(names, values, 4, split);
          changedCables.set(cableToken, entry(row, cableToken));
        } else if (typeof trayToken === 'string') {
          const row = record<TrayRow>(names, values, split + 1, names.length);
          changedTrays.set(trayToken, entry(row, trayToken));
        } else {
          cableOrder = cableManifest as string[];
          trayOrder = trayManifest as string[];
        }
      }
      if (!cableOrder || !trayOrder) throw new Error('Missing capacity catalog manifest.');
      const cables = ordered(cableOrder, changedCables, mapCableRow, previous?.cables);
      const trays = ordered(trayOrder, changedTrays, mapTrayRow, previous?.trays);
      if (cables.estimatedBytes + trays.estimatedBytes > retention.estimatedBytes) bypassProject(projectId);
      else {
        bypass = undefined;
        latest = { projectId, cables: cables.entries, trays: trays.entries };
      }
      return { cableRows: cables.rows, trayRows: trays.rows, cables: cables.mapped, trays: trays.mapped };
    },
  };
}
