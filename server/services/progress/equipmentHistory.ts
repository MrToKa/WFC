import type { PoolClient } from 'pg';
import { readRows } from './readRows.js';
import { pointsOf, type EquipmentItem } from '../../../shared/equipment.js';
import { memberAt, type Member, type EquipmentVersion } from '../equipmentDashboard.js';

type Membership = { id: string; code: string; from: string; until: string | null };
export type ItemHistory = {
  id: string;
  versions: Pick<EquipmentVersion, 'day' | 'snapshot'>[];
  memberships: Membership[];
};

export const equipmentHistorySql = `
    WITH history AS (
      SELECT item_id AS id,jsonb_agg(jsonb_build_object(
        'day',to_char(changed_at AT TIME ZONE 'UTC','YYYY-MM-DD'),
        'snapshot',snapshot-'clientValues') ORDER BY version) AS versions
      FROM equipment_item_versions WHERE project_id=$1 GROUP BY item_id
    ), periods AS (
      SELECT m.item_id,jsonb_agg(jsonb_build_object('id',m.assembly_id,'code',a.code,
        'from',to_char(m.valid_from,'YYYY-MM-DD'),'until',to_char(m.valid_until,'YYYY-MM-DD'))
        ORDER BY m.valid_from,m.operation_id) AS memberships
      FROM equipment_assembly_members m
      JOIN equipment_assemblies a ON a.project_id=m.project_id AND a.id=m.assembly_id
      WHERE m.project_id=$1 AND (m.valid_until IS NULL OR m.valid_until>m.valid_from)
      GROUP BY m.item_id
    )
    SELECT h.id,h.versions,coalesce(m.memberships,'[]') AS memberships
    FROM projects p LEFT JOIN history h ON true LEFT JOIN periods m ON m.item_id=h.id
    WHERE p.id=$1 ORDER BY h.id`;

// Load all versions, including corrections entered after the selected period.
// Aggregate the two timelines independently to avoid multiplying versions by memberships.
export async function readEquipmentHistory(db: PoolClient, signal: AbortSignal, projectId: string) {
  const rows = await readRows<ItemHistory>(db, equipmentHistorySql, [projectId], signal);
  if (!rows.length) return undefined;
  return rows[0].id ? rows : [];
}

export function historyMember(item: ItemHistory, day: string): Member | undefined {
  const group = item.memberships.find((m) => m.from <= day && (!m.until || m.until > day));
  return memberAt(item.versions, day, group);
}

export function historyEvents(items: ItemHistory[], from: string, to: string) {
  const events = new Map<string, Set<ItemHistory>>();
  for (const item of items) {
    function include(day?: string | null) {
      if (!day || day < from || day > to) return;
      if (!events.has(day)) events.set(day, new Set());
      events.get(day)!.add(item);
    }
    function dates(work: Pick<EquipmentItem, 'effectiveFrom' | 'installedDate'>) {
      include(work.effectiveFrom);
      include(work.installedDate);
    }
    for (const v of item.versions) {
      include(v.day);
      dates(v.snapshot);
      for (const point of pointsOf(v.snapshot.process)) dates(point);
    }
    for (const m of item.memberships) {
      include(m.from);
      include(m.until);
    }
  }
  return [...events.entries()].sort(([a], [b]) => a.localeCompare(b));
}
