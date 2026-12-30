import type { PoolClient } from 'pg';
import { readRows } from './readRows.js';
import type { ScopeStatus } from '../../../shared/cableScope.js';
import type { ProgressCable } from './cables.js';
import { progressFields } from './cables.js';
import type { Range } from '../../../shared/reportPeriod.js';

export type Membership = {
  from: string;
  status: ScopeStatus | 'removed';
  mto: ProgressCable['mto'];
  reason: string;
};
export type ReportCable = ProgressCable & {
  designLength?: number | null;
  delivery?: string | null;
  typeId: string | null;
  typeName: string | null;
  periods: Membership[];
};
export type Register = { verifiedFrom: string | null; cables: ReportCable[] };

export const reportRegisterSql = `
    WITH history AS (
      SELECT cable_uuid,jsonb_agg(jsonb_build_object('from',to_char(valid_from,'YYYY-MM-DD'),
        'status',status,'mto',mto,'reason',reason) ORDER BY valid_from) AS periods
      FROM project_cable_scope_periods WHERE project_id=$1 AND valid_from<=$3::date
      GROUP BY cable_uuid
    ), inventory AS (
      SELECT c.*,false AS archived,NULL::text AS old_type FROM cables c WHERE project_id=$1
      UNION ALL
      SELECT c.*,true,a.versions->-1->>'cable_type_name' FROM project_cable_archives a
        CROSS JOIN LATERAL jsonb_populate_record(NULL::cables,a.snapshot) c
      WHERE a.project_id=$1 AND a.removed_on>=$2::date
    ), facts AS (
      SELECT id,cable_id AS number,tag,revision,delivery,design_length AS "designLength",from_location AS "fromLocation",
        to_location AS "toLocation",cable_type_id AS "typeId",archived,old_type,${progressFields}
      FROM inventory
    )
    SELECT f.*,to_char(b.verified_from,'YYYY-MM-DD') AS "verifiedFrom",
           coalesce(t.name,f.old_type) AS "typeName",coalesce(h.periods,'[]') AS periods
    FROM projects p LEFT JOIN project_cable_scope_baselines b ON b.project_id=p.id
    LEFT JOIN facts f ON true LEFT JOIN history h ON h.cable_uuid=f.id
    LEFT JOIN cable_types t ON t.project_id=p.id AND t.id=f."typeId"
    WHERE p.id=$1 ORDER BY f.id`;

// A single snapshot for the whole interval. Aggregate membership before joining
// to the facts, so neither version counts nor the number of days multiply rows.
export async function readReportRegister(
  db: PoolClient,
  signal: AbortSignal,
  projectId: string,
  range: Range,
): Promise<Register | undefined> {
  const rows = await readRows<ReportCable & { verifiedFrom: string | null }>(
    db,
    reportRegisterSql,
    [projectId, range.from, range.to],
    signal,
  );
  if (!rows.length) return undefined;
  return { verifiedFrom: rows[0].verifiedFrom, cables: rows[0].id ? rows : [] };
}
