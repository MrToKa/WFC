import type { PoolClient } from 'pg';
import {
  equipmentCategories,
  pointsOf,
  type EquipmentItem,
  type ProcessPoint,
} from '../../shared/equipment.js';
import { completion, isOwnInstaller } from '../../shared/equipmentProgress.js';
import type {
  DashboardMember,
  DashboardRow,
  DashboardQuery,
  DashboardMetric,
  EquipmentDashboard,
  DashboardCounts,
} from '../../shared/equipmentDashboard.js';

export type EquipmentVersion = {
  day: string;
  snapshot: EquipmentItem;
  assemblyId?: string | null;
  assemblyCode?: string | null;
};
export type Member = DashboardMember & { assemblyId?: string; assemblyCode?: string };

// An assignment starts on its effective day. Work entered later is credited to
// its actual calendar date. Archiving and point removal close their scopes on
// the day of the edit, without removing earlier work from historical reports.
export function memberAt(
  versions: EquipmentVersion[],
  day: string,
  membership?: { id: string; code: string },
): Member | undefined {
  const first = versions[0];
  let identity = first.snapshot,
    archived = identity.archived,
    owner: EquipmentItem | undefined;
  let process = identity.process?.status;
  const points = new Map<string, ProcessPoint>();
  for (const [index, { snapshot: item, day: changed }] of versions.entries()) {
    const next = versions[index + 1]?.snapshot;
    const subsequent = new Map(pointsOf(next?.process).map((p) => [p.id, p]));
    const start = item.effectiveFrom ?? changed;
    if (changed <= day) {
      identity = item;
      archived = item.archived;
      process = item.process?.status;
      const kept = new Set(pointsOf(item.process).map((p) => p.id));
      for (const id of points.keys()) if (!kept.has(id)) points.delete(id);
    }
    // A correction of the start day for the same installer replaces the
    // earlier value. Only a change of installer creates a separate period.
    if ((!next || item.installedBy !== next.installedBy) && start <= day) owner = item;
    for (const p of pointsOf(item.process)) {
      if (subsequent.get(p.id)?.installedBy !== p.installedBy && (p.effectiveFrom ?? start) <= day)
        points.set(p.id, p);
    }
  }
  if (!owner || archived) return;
  const { id, number, category, tag, orderNo, element, supplierName } = identity;
  const installedDate =
    owner.installedDate && owner.installedDate <= day ? owner.installedDate : undefined;
  const reasons: string[] = [];
  if (category === 'instruments' && !points.size && (!process || process === 'pending'))
    reasons.push('Process connection count unknown');
  const active =
    category === 'instruments'
      ? [...points.values()].map((p) => {
          const date = p.installedDate && p.installedDate <= day ? p.installedDate : undefined;
          if (date && !installedDate)
            reasons.push(p.code + ' connected without an installation date');
          else if (date && installedDate && date < installedDate)
            reasons.push(p.code + ' connected before installation');
          return {
            id: p.id,
            code: p.code,
            tag: p.tag,
            installedBy: p.installedBy,
            installedDate: date,
          };
        })
      : [];
  return {
    id,
    number,
    category,
    tag,
    orderNo,
    element,
    supplierName,
    installedDate,
    installedBy: owner.installedBy ?? 'Others',
    points: active,
    reasons,
    assemblyId: membership?.id ?? first.assemblyId ?? undefined,
    assemblyCode: membership?.code ?? first.assemblyCode ?? undefined,
  };
}
function counts(): DashboardCounts {
  return {
    installation: { done: 0, total: 0 },
    process: { done: 0, total: 0 },
    points: { done: 0, total: 0 },
    physical: { done: 0, total: 0 },
    clarify: { done: 0, total: 0 },
  };
}
// Dashboard and period reports share the same counting units and completion rules.
export function visitDashboardRows(
  members: Member[],
  visit: (metric: DashboardMetric, row: DashboardRow) => void,
) {
  const groups = new Map<string, Member[]>();
  function record(
    metric: DashboardMetric,
    id: string,
    items: Member[],
    work: ReturnType<typeof completion>,
  ) {
    if (!work.total) return;
    const { assemblyCode, assemblyId } = items[0];
    const state = work.done === work.total ? 'Complete' : work.done ? 'Partial' : 'Waiting';
    visit(metric, {
      id,
      assemblyCode,
      assemblyId,
      members: items,
      state,
      work: { done: work.done, total: work.total },
      date: work.date,
    });
  }
  for (const item of members) {
    const id = item.assemblyId ?? item.id;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(item);
    if (item.reasons.length) record('clarify', item.id, [item], completion([{}]));
    for (const point of item.points) {
      const member = { ...item, points: [point] };
      const work = completion([point]);
      record('physical', item.id + ':' + point.id, [member], work);
      if (isOwnInstaller(point.installedBy))
        record('points', item.id + ':' + point.id, [member], work);
    }
  }
  for (const [id, items] of groups) {
    record(
      'installation',
      id,
      items,
      completion(items.filter((i) => isOwnInstaller(i.installedBy))),
    );
    record(
      'process',
      id,
      items,
      completion(items.flatMap((i) => i.points.filter((p) => isOwnInstaller(p.installedBy)))),
    );
  }
}
export function aggregate(
  projectId: string,
  query: DashboardQuery,
  members: Member[],
): EquipmentDashboard {
  const total = counts(),
    categories = Object.fromEntries(
      equipmentCategories.map((c) => [c, counts()]),
    ) as EquipmentDashboard['categories'];
  const results: DashboardRow[] = [];
  visitDashboardRows(members, (metric, row) => {
    const category = row.members[0].category;
    for (const counter of [total[metric], categories[category][metric]]) {
      counter.total++;
      if (row.state === 'Complete') counter.done++;
    }
    if (
      query.metric === metric &&
      (!query.category || category === query.category) &&
      (query.state === 'Remaining'
        ? row.state !== 'Complete'
        : !query.state || row.state === query.state)
    )
      results.push(row);
  });
  const count = results.length,
    pages = Math.max(1, Math.ceil(count / 25)),
    page = Math.min(query.page, pages);
  return {
    projectId,
    asOf: query.asOf,
    total,
    categories,
    list: query.metric
      ? { count, page, pages, rows: results.slice((page - 1) * 25, page * 25) }
      : undefined,
  };
}
export async function equipmentDashboard(
  db: Pick<PoolClient, 'query'>,
  project: string,
  query: DashboardQuery,
) {
  const { rows } = await db.query<EquipmentVersion>(
    `
 SELECT to_char(v.changed_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS day,v.snapshot-'clientValues' AS snapshot,
 m.assembly_id AS "assemblyId",a.code AS "assemblyCode"
 FROM equipment_item_versions v
 LEFT JOIN equipment_assembly_members m ON m.project_id=v.project_id AND m.item_id=v.item_id
 AND m.valid_from<=$2::date AND (m.valid_until IS NULL OR m.valid_until>$2::date)
 LEFT JOIN equipment_assemblies a ON a.project_id=m.project_id AND a.id=m.assembly_id
 WHERE v.project_id=$1 ORDER BY v.item_id,v.version`,
    [project, query.asOf],
  );
  const members: Member[] = [];
  for (let i = 0; i < rows.length; ) {
    let j = i + 1;
    while (j < rows.length && rows[j].snapshot.id === rows[i].snapshot.id) j++;
    const member = memberAt(rows.slice(i, j), query.asOf);
    if (member) members.push(member);
    i = j;
  }
  members.sort(
    (a, b) =>
      equipmentCategories.indexOf(a.category) - equipmentCategories.indexOf(b.category) ||
      a.number - b.number ||
      a.id.localeCompare(b.id),
  );
  return aggregate(project, query, members);
}
