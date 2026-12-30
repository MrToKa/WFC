import { weeklyEquipment } from './weeklyEquipment.js';
import { createHash } from 'node:crypto';
import {
  equipmentMeasures,
  equipmentReportQuery,
  type EquipmentBalance,
  type EquipmentReport,
  type EquipmentReportQuery,
  type EquipmentDetailsQuery,
  type EquipmentReportDetails,
  type EquipmentReportRow,
  type EquipmentQuantities,
} from '../../../shared/equipmentReport.js';
import { type Period, periodBuckets, PeriodError } from '../../../shared/reportPeriod.js';
import type { DashboardRow } from '../../../shared/equipmentDashboard.js';
import { isOwnInstaller } from '../../../shared/equipmentProgress.js';
import { visitDashboardRows, type Member } from '../equipmentDashboard.js';
import { historyEvents, historyMember, type ItemHistory } from './equipmentHistory.js';

type Entry = DashboardRow & Pick<EquipmentReportRow, 'metric'>;
type Frame = Map<string, Entry>;
const measures = [...equipmentMeasures, 'clarify'] as const;
function amounts(): EquipmentQuantities {
  return { installation: 0, process: 0, points: 0, physical: 0, members: 0 };
}
function counts(): EquipmentBalance {
  return Object.fromEntries(
    measures.map((k) => [k, { total: 0, done: 0, partial: 0 }]),
  ) as EquipmentBalance;
}
function apply(balance: EquipmentBalance, frame: Frame, sign: number) {
  for (const entry of frame.values()) {
    const n = balance[entry.metric];
    n.total += sign;
    if (entry.state === 'Complete') n.done += sign;
    if (entry.state === 'Partial') n.partial += sign;
  }
}

// Unit readiness uses all required own operations. Filtering the physical work
// must never let a single member complete an otherwise partial assembly.
function frame(members: Member[], query: EquipmentReportQuery) {
  const entries: Frame = new Map();
  const matches = (name: string) =>
    !query.installer || isOwnInstaller(name) === (query.installer === 'Us');
  function add(metric: Entry['metric'], row: DashboardRow) {
    entries.set(metric + ':' + row.id, { ...row, metric });
  }
  visitDashboardRows(members, (metric, row) => {
    const m = row.members[0];
    if (metric === 'physical') {
      if (!matches(m.points[0].installedBy)) return;
    } else if (metric === 'clarify') {
      if (!matches(m.installedBy) && !m.points.some((p) => matches(p.installedBy))) return;
    } else if (query.installer === 'Others') return;
    add(metric, row);
  });
  for (const m of members)
    if (matches(m.installedBy)) {
      add('members', {
        id: m.id,
        assemblyId: m.assemblyId,
        assemblyCode: m.assemblyCode,
        members: [m],
        work: { done: m.installedDate ? 1 : 0, total: 1 },
        date: m.installedDate,
        state: m.installedDate ? 'Complete' : 'Waiting',
      });
    }
  return entries;
}
function visibleMember(item: ItemHistory, day: string, q: EquipmentReportQuery) {
  const m = historyMember(item, day);
  return m && (!q.category || q.category === m.category) ? m : undefined;
}
function snapshot(items: ItemHistory[], day: string, q: EquipmentReportQuery) {
  return frame(
    items.flatMap((item) => visibleMember(item, day, q) ?? []),
    q,
  );
}

// Keep only the active members. For a transfer recompute both the old and new
// assemblies together, retaining the IDs of physical points across the move.
function timeline(items: ItemHistory[], opening: string, q: EquipmentReportQuery) {
  const groups = new Map<string, Map<string, Member>>();
  const unit = new Map<string, string>();
  function insert(m: Member) {
    const id = m.assemblyId ?? m.id;
    unit.set(m.id, id);
    if (!groups.has(id)) groups.set(id, new Map());
    groups.get(id)!.set(m.id, m);
  }
  for (const item of items) {
    const m = visibleMember(item, opening, q);
    if (m) insert(m);
  }
  return (day: string, changed: Set<ItemHistory>) => {
    const affected = new Set<string>();
    const next: Member[] = [];
    for (const item of changed) {
      const old = unit.get(item.id);
      if (old) affected.add(old);
      const m = visibleMember(item, day, q);
      if (m) {
        affected.add(m.assemblyId ?? m.id);
        next.push(m);
      }
    }
    function collect() {
      const members: Member[] = [];
      for (const id of affected) groups.get(id)?.forEach((m) => members.push(m));
      return frame(members, q);
    }
    const before = collect();
    for (const item of changed) {
      const old = unit.get(item.id);
      if (old) groups.get(old)?.delete(item.id);
      unit.delete(item.id);
    }
    next.forEach(insert);
    return { before, after: collect() };
  };
}

function assignments(entry: Entry) {
  const values = new Map<string, string>();
  for (const m of entry.members) {
    if (entry.metric === 'members' || entry.metric === 'installation')
      values.set(m.id, m.installedBy);
    else for (const point of m.points) values.set(m.id + ':' + point.id, point.installedBy);
  }
  return values;
}
function changeReason(before?: Entry, after?: Entry) {
  if (!before) return 'Entered scope';
  if (!after) return 'Left scope';
  const reasons: string[] = [];
  if (before.assemblyId !== after.assemblyId)
    reasons.push(
      'Assembly · ' +
        (before.assemblyCode ?? 'Standalone') +
        ' → ' +
        (after.assemblyCode ?? 'Standalone'),
    );
  if (before.members[0].category !== after.members[0].category)
    reasons.push('Category · ' + before.members[0].category + ' → ' + after.members[0].category);
  const old = assignments(before),
    next = assignments(after);
  if (old.size !== next.size || [...old.keys()].some((id) => !next.has(id)))
    reasons.push('Membership changed');
  for (const [id, owner] of old) {
    const current = next.get(id);
    if (current && owner !== current) reasons.push('Installer · ' + owner + ' → ' + current);
  }
  return reasons.length ? [...new Set(reasons)].join(', ') : undefined;
}

export type EquipmentExport = {
  inventory: Map<string, EquipmentReportRow & { installation?: Entry; process?: Entry }>;
  activity: EquipmentReportRow[];
  changes: EquipmentReportRow[];
  issues: EquipmentReportRow[];
};

type Options = {
  output?: EquipmentExport;
  projectId: string;
  timeZone: string;
  period: Period;
  query: EquipmentReportQuery | EquipmentDetailsQuery;
};
export function buildEquipmentReport(
  items: ItemHistory[],
  { projectId, timeZone, period, query, output }: Options,
) {
  const filters = equipmentReportQuery.strip().parse(query);
  const detail = 'segment' in query ? query : undefined;
  if (filters.layout && filters.period !== 'weekly')
    throw new PeriodError('Select a week for the detailed report.');
  const buckets = periodBuckets(period);
  const selected = detail?.bucket ? buckets.find((b) => b.from === detail.bucket) : undefined;
  if (detail?.bucket && !selected)
    throw new PeriodError('Select a breakdown row within this period.');
  const version = createHash('sha256').update(
    JSON.stringify({ projectId, timeZone, period, filters }),
  );
  for (const item of items) version.update(JSON.stringify(item));
  const header = {
    projectId,
    timeZone,
    period,
    generatedAt: new Date().toISOString(),
    dataVersion: version.digest('hex'),
  };
  const first = snapshot(items, period.opening, filters);
  const last = snapshot(items, period.to, filters);
  const weekly = filters.layout && !detail ? weeklyEquipment(period, filters) : undefined;
  if (weekly) {
    for (const entry of first.values()) weekly.add(entry, 'opening');
    for (const entry of last.values()) weekly.add(entry, 'closing');
  }
  const opening = counts(),
    closing = counts();
  apply(opening, first, 1);
  apply(closing, last, 1);
  const rows: EquipmentReportRow[] = [];
  // Keep the latest matching snapshot of removed items and points as well.
  // Readiness belongs to the unit, physical work belongs to the member.
  function remember(entries: Frame, day: string) {
    if (!output) return;
    for (const [key, entry] of entries) {
      const row = { ...entry, day, inClosingScope: last.has(key) };
      if (entry.metric === 'members') {
        const unit = entry.assemblyId ?? entry.id;
        output.inventory.set(key, {
          ...row,
          installation: entries.get('installation:' + unit),
          process: entries.get('process:' + unit),
        });
      } else if (entry.metric === 'physical') output.inventory.set(key, row);
      else if (entry.metric === 'clarify' && entries === last) output.issues.push(row);
    }
  }
  remember(first, period.opening);
  function append(key: string, entry: Entry, day: string, change?: EquipmentReportRow['change']) {
    if (detail?.metric && detail.metric !== entry.metric) return;
    if (detail?.state && detail.state !== entry.state) return;
    if (selected && (day < selected.from || day > selected.to)) return;
    const row = { ...entry, day, change, inClosingScope: last.has(key) };
    if (output) (change ? output.changes : output.activity).push(row);
    else rows.push(row);
  }
  if (detail && detail.segment !== 'work' && detail.segment !== 'changes') {
    const day = detail.segment === 'opening' ? period.opening : (selected?.to ?? period.to);
    const entries =
      day === period.opening ? first : day === period.to ? last : snapshot(items, day, filters);
    for (const [key, entry] of entries) {
      if ((detail.segment === 'issues') !== (entry.metric === 'clarify')) continue;
      if (detail.segment === 'remaining' && entry.state === 'Complete') continue;
      append(key, entry, day);
    }
  }

  const update = timeline(items, period.opening, filters);
  const events = historyEvents(items, period.from, period.to);
  const running = structuredClone(opening);
  const totals = {
    opening,
    closing,
    work: amounts(),
    changes: amounts(),
    scopeChanges: amounts(),
    changeCount: 0,
  };
  let index = 0;
  const breakdown = buckets.map((range) => {
    const bucket = { ...range, work: amounts(), changes: amounts(), scopeChanges: amounts() };
    while (index < events.length && events[index][0] <= range.to) {
      const [day, changed] = events[index++];
      const { before, after } = update(day, changed);
      remember(after, day);
      apply(running, before, -1);
      apply(running, after, 1);
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const old = before.get(key),
          current = after.get(key);
        const row = current ?? old!;
        const metric = row.metric;
        if (metric === 'clarify') continue;
        // Apply the new responsibility and membership to work through yesterday
        // before crediting today's dates. Regrouping old work is never new work.
        const total = Number(!!current) - Number(!!old);
        const done = Number(!!current?.date && current.date < day) - Number(!!old?.date);
        const work = Number(current?.date === day);
        if (work) weekly?.add(row, 'work', day);
        const reason = changeReason(old, current);
        for (const target of [bucket, totals]) {
          target.work[metric] += work;
          target.changes[metric] += done;
          target.scopeChanges[metric] += total;
        }
        if (reason || done) {
          totals.changeCount++;
          if (output || detail?.segment === 'changes')
            append(key, row, day, { reason: reason ?? 'Completion date changed', done, total });
        }
        if (
          work &&
          (output ||
            (detail?.segment === 'work' &&
              (detail.metric || metric === 'members' || metric === 'physical')))
        )
          append(key, row, day);
      }
    }
    return { ...bucket, closing: structuredClone(running) };
  });
  remember(last, period.to);
  const reconciled = equipmentMeasures.every(
    (k) =>
      opening[k].done + totals.work[k] + totals.changes[k] === closing[k].done &&
      opening[k].total + totals.scopeChanges[k] === closing[k].total &&
      running[k].partial === closing[k].partial,
  );
  const warnings = [
    'Equipment history uses recorded versions and effective dates. Historical coverage has not been verified.',
  ];
  if (!reconciled)
    warnings.push(
      'The period does not reconcile with the closing register. Review the effective dates.',
    );
  const report: EquipmentReport = {
    weekly: weekly?.finish(),
    ...header,
    query: filters,
    coverage: { verifiedFrom: null, opening: false, closing: period.to === period.today },
    totals,
    breakdown,
    reconciled,
    warnings,
  };
  let details: EquipmentReportDetails | undefined;
  if (detail) {
    rows.sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        a.members[0].number - b.members[0].number ||
        a.id.localeCompare(b.id) ||
        a.metric.localeCompare(b.metric),
    );
    const offset = (detail.page - 1) * detail.pageSize;
    details = {
      ...header,
      query: detail,
      count: rows.length,
      pages: Math.max(1, Math.ceil(rows.length / detail.pageSize)),
      rows: rows.slice(offset, offset + detail.pageSize),
    };
  }
  return { report, details };
}
