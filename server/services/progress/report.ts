import { weeklyMto } from './weeklyMto.js';
import { createHash } from 'node:crypto';
import {
  metrics,
  reportQuery,
  type Amounts,
  type Metric,
  type Effects,
  type DetailRow,
  type ReportQuery,
  type DetailsQuery,
  type CableReport,
  type CableReportDetails,
} from '../../../shared/cableReport.js';
import { addDays, PeriodError, periodBuckets, type Period } from '../../../shared/reportPeriod.js';
import { cableStages, type CableStage } from '../../../shared/progressReport.js';
import { cableMilestones, groups } from './cables.js';
import type { Membership, Register, ReportCable } from './reportData.js';

function zero(): Effects {
  return {
    cables: 0,
    pulled: 0,
    pulledMetres: 0,
    missingLengths: 0,
    connectedFrom: 0,
    connectedTo: 0,
    terminatedEnds: 0,
    bothEnds: 0,
    tested: 0,
  };
}
function quantities(counts: Effects): Amounts {
  return {
    ...counts,
    pulledMetres:
      counts.pulled > 0 && counts.missingLengths === counts.pulled ? null : counts.pulledMetres,
  };
}
function add(sum: Effects, delta: Effects) {
  for (const key of metrics) sum[key] += delta[key];
}
function operation(stage: CableStage, length: number | null) {
  const value = zero();
  value[stage] = 1;
  if (stage === 'connectedFrom' || stage === 'connectedTo') value.terminatedEnds = 1;
  if (stage === 'pulled') {
    if (length === null) value.missingLengths = 1;
    else value.pulledMetres = length;
  }
  return value;
}
function snapshot(cable: ReportCable, day: string) {
  const result = zero();
  result.cables = 1;
  const dates = cableMilestones(cable, day);
  for (const stage of cableStages)
    if (dates[stage]) add(result, operation(stage, cable.installLength));
  return result;
}

function membership(cable: ReportCable, day: string, verifiedFrom: string | null) {
  // Match Overview's provisional register before the first reliable day.
  let lo = 0,
    hi = cable.periods.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cable.periods[mid].from <= day) lo = mid + 1;
    else hi = mid;
  }
  if (lo) return cable.periods[lo - 1];
  if (!verifiedFrom || day < verifiedFrom) return { status: 'active' as const, mto: cable.mto };
  return undefined;
}
type State = Pick<Membership, 'status' | 'mto'> | undefined;
function included(state: State, q: ReportQuery) {
  return (
    !!state &&
    (state.status === 'active' || state.status === 'onHold') &&
    (!q.status || state.status === q.status) &&
    (!q.mto || q.mto === state.mto || q.mto === groups[state.mto ?? 'Unclassified'])
  );
}
function label(state: State) {
  return state ? state.status + ' · ' + (state.mto ?? 'Unclassified') : 'Outside scope';
}
export type CableExport = {
  inventory: (DetailRow & { stages: CableStage[] })[];
  activity: DetailRow[];
  changes: DetailRow[];
  issues: (DetailRow & { metric: Metric; check: string })[];
};

type Options = {
  output?: CableExport;
  projectId: string;
  timeZone: string;
  period: Period;
  query: ReportQuery | DetailsQuery;
};
export function buildCableReport(
  register: Register,
  { projectId, timeZone, period, query, output }: Options,
) {
  const { verifiedFrom, cables } = register;
  const { from, to, opening, today } = period;
  const detail = 'segment' in query ? query : undefined;
  const filters = reportQuery.strip().parse(query);
  if (filters.layout && filters.period !== 'weekly')
    throw new PeriodError('Select a week for MTO.');
  const mto = filters.layout && !detail ? weeklyMto(period) : undefined;
  const version = createHash('sha256').update(
    JSON.stringify({ projectId, timeZone, period, filters, verifiedFrom }),
  );
  for (const cable of cables) version.update(JSON.stringify(cable));
  const dataVersion = version.digest('hex');
  const header = {
    projectId,
    timeZone,
    period,
    dataVersion,
    generatedAt: new Date().toISOString(),
  };
  const coverage = {
    verifiedFrom,
    opening: !!verifiedFrom && opening >= verifiedFrom,
    closing: to === today || (!!verifiedFrom && to >= verifiedFrom),
  };
  const buckets = periodBuckets(period).map((range) => ({
    ...range,
    work: zero(),
    changes: zero(),
    boundary: zero(),
  }));
  function bucketAt(day: string) {
    let lo = 0,
      hi = buckets.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (day > buckets[mid].to) lo = mid + 1;
      else hi = mid;
    }
    return buckets[lo];
  }
  const selected = detail?.bucket ? buckets.find((b) => b.from === detail.bucket) : undefined;
  if (detail?.bucket && !selected)
    throw new PeriodError('Select a breakdown row within this period.');
  const end = selected?.to ?? to;
  const start = selected?.from ?? from;
  const rows: DetailRow[] = [];
  const types = new Map<string, string>();
  const initial = zero(),
    closing = zero(),
    changes = zero(),
    work = zero();
  let added = 0,
    removed = 0,
    changeCount = 0,
    issueCount = 0;
  const metric = detail?.metric;
  for (const cable of cables) {
    const typeId = cable.typeId ?? 'unknown';
    types.set(
      typeId,
      cable.typeName ?? (cable.typeId ? 'Archived type ' + typeId.slice(0, 8) : 'Unknown type'),
    );
    if (filters.typeId && filters.typeId !== typeId) continue;
    const at = (day: string) => membership(cable, day, verifiedFrom);
    const inClosingScope = included(at(to), filters);
    const dates = cableMilestones(cable, to);
    const stages: CableStage[] = [];
    const inOpeningScope = included(at(opening), filters);
    let visible = inClosingScope || inOpeningScope;
    function row(
      day: string,
      state: State,
      operation: string,
      quantity: number | null,
      reason?: string,
      effects?: Effects,
    ) {
      const {
        id,
        number,
        tag,
        revision,
        fromLocation,
        toLocation,
        archived,
        typeName,
        installLength,
      } = cable;
      const item: DetailRow = {
        id,
        number,
        tag,
        revision,
        fromLocation,
        toLocation,
        archived: !!archived,
        typeName,
        day,
        operation,
        quantity,
        inClosingScope,
        installLength,
        mto: state ? state.mto : cable.mto,
        dates: output
          ? dates
          : cableMilestones(cable, detail?.segment === 'opening' ? opening : end),
        reason,
        effects,
      };
      if (detail) rows.push(item);
      return item;
    }
    function issue(
      reason: string,
      day = to,
      metric: Metric = 'cables',
      check = 'Verify the scope and effective date',
    ) {
      issueCount++;
      if (output || detail?.segment === 'issues') {
        visible = true;
        const item = row(day, at(day), 'Review', null, reason);
        output?.issues.push({ ...item, metric, check });
      }
    }
    if (inOpeningScope) {
      const facts = snapshot(cable, opening);
      add(initial, facts);
      mto?.snapshot(cable, at(opening)?.mto, 'opening', facts);
    }
    if (inClosingScope) {
      const facts = snapshot(cable, to);
      add(closing, facts);
      mto?.snapshot(cable, at(to)?.mto, 'closing', facts);
      if (dates.tested && (!dates.bothEnds || dates.tested < dates.bothEnds))
        issue(
          'Test recorded before both ends',
          dates.tested,
          'tested',
          'Check both termination dates and test date',
        );
      if (dates.pulled && cable.installLength === null)
        issue(
          'Missing installation length',
          dates.pulled,
          'pulledMetres',
          'Confirm the installed length in metres',
        );
      if (cable.cancellationHint) issue('Possible cancellation');
      if (cable.holdHint && at(to)?.status !== 'onHold') issue('Possible hold');
    }
    if (detail && ['opening', 'closing', 'remaining'].includes(detail.segment)) {
      const day = detail.segment === 'opening' ? opening : end;
      const state = at(day);
      if (included(state, filters)) {
        const counts = snapshot(cable, day);
        const key = metric ?? 'cables';
        if (key === 'terminatedEnds') {
          for (const side of ['connectedFrom', 'connectedTo'] as const) {
            if (Boolean(counts[side]) !== (detail.segment === 'remaining'))
              row(day, state, side, 1);
          }
        } else if (key === 'pulledMetres') {
          if (counts.pulled) row(day, state, key, cable.installLength);
        } else if (Boolean(counts[key]) !== (detail.segment === 'remaining'))
          row(day, state, key, 1);
      }
    }

    // Only real membership transitions explain changes. Work on the transition
    // date belongs to the new state, so apply the effect to yesterday's facts.
    for (const next of cable.periods) {
      if (next.from < from || next.from > to) continue;
      const yesterday = addDays(next.from, -1);
      const before = at(yesterday);
      const was = included(before, filters),
        now = included(next, filters);
      if (!was && !now) continue;
      if (before?.status === next.status && before.mto === next.mto) continue;
      const effects = zero();
      if (was !== now || (mto && before?.mto !== next.mto)) {
        const facts = snapshot(cable, yesterday);
        if (was) mto?.transfer(cable, before?.mto, facts, -1);
        if (now) mto?.transfer(cable, next.mto, facts, 1);
        if (was !== now) {
          for (const k of metrics) effects[k] = now ? facts[k] : -facts[k];
          if (now) added++;
          else removed++;
        }
      }
      changeCount++;
      add(changes, effects);
      add(bucketAt(next.from).changes, effects);
      if (
        (output || detail?.segment === 'changes') &&
        next.from >= start &&
        next.from <= end &&
        (!metric || effects[metric] !== 0)
      ) {
        visible = true;
        const item = row(
          next.from,
          now ? next : before,
          label(before) + ' → ' + label(next),
          effects[metric ?? 'cables'],
          next.reason,
          effects,
        );
        output?.changes.push(item);
      }
    }
    // A provisional row can disappear at the first verified register. Keep the
    // boundary in running balances, never classify it as a cancellation.
    if (verifiedFrom && verifiedFrom >= from && verifiedFrom <= to && !at(verifiedFrom)) {
      const prior = addDays(verifiedFrom, -1);
      if (included(at(prior), filters)) {
        const amounts = snapshot(cable, prior);
        const boundary = bucketAt(verifiedFrom).boundary;
        for (const k of metrics) boundary[k] -= amounts[k];
      }
    }

    for (const stage of cableStages) {
      const day = dates[stage];
      if (!day || day < from) continue;
      const state = at(day);
      if (!included(state, filters)) {
        if (!filters.status && !filters.mto && stage !== 'bothEnds')
          issue(
            'Work outside scope · ' + stage,
            day,
            stage,
            'Verify the operation date against the scope history',
          );
        continue;
      }
      const delta = operation(stage, cable.installLength);
      if (output) {
        stages.push(stage);
        output.activity.push(row(day, state, stage, 1));
      }
      mto?.work(cable, state?.mto, day, delta);
      add(work, delta);
      add(bucketAt(day).work, delta);
      if (detail?.segment !== 'work' || day < start || day > end) continue;
      if (
        !metric
          ? stage !== 'bothEnds'
          : metric === 'pulledMetres'
            ? stage === 'pulled'
            : delta[metric] > 0
      )
        row(day, state, stage, metric === 'pulledMetres' ? cable.installLength : 1);
    }
    if (output && (visible || stages.length))
      output.inventory.push({ ...row(to, at(to), 'Inventory', 1), stages });
  }

  const running = { ...initial };
  const breakdown = buckets.map((b) => {
    add(running, b.boundary);
    add(running, b.changes);
    add(running, b.work);
    return {
      from: b.from,
      to: b.to,
      work: quantities(b.work),
      closing: quantities(running),
      changes: b.changes,
    };
  });
  const reconciled =
    metrics.every((k) => initial[k] + work[k] + changes[k] === closing[k]) &&
    initial.cables + added - removed === closing.cables;
  const warnings: string[] = [];
  if (!coverage.opening)
    warnings.push(
      'Incomplete history. Opening and work before verified coverage use available records only.',
    );
  if (!reconciled)
    warnings.push(
      'Opening, work and documented changes do not reconcile with closing. Review coverage and effective dates.',
    );
  if (work.missingLengths) warnings.push('Pulled metres include known installation lengths only.');
  const completion: CableReport['totals']['completion'] = {};
  for (const key of [...cableStages, 'terminatedEnds'] as const) {
    const scope = closing.cables * (key === 'terminatedEnds' ? 2 : 1);
    completion[key] = {
      scope,
      remaining: scope - closing[key],
      fraction: scope && coverage.closing ? closing[key] / scope : null,
    };
  }
  const report: CableReport = {
    ...header,
    query: filters,
    weeklyMto: mto?.finish(),
    coverage,
    reconciled,
    warnings,
    totals: {
      opening: quantities(initial),
      work: quantities(work),
      changes,
      closing: quantities(closing),
      completion,
      added,
      removed,
      changeCount,
      issueCount,
    },
    breakdown,
    types: Array.from(types, ([id, name]) => ({ id, name })).sort((a, b) =>
      a.name.localeCompare(b.name),
    ),
  };
  let details: CableReportDetails | undefined;
  if (detail) {
    rows.sort(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        a.number - b.number ||
        a.id.localeCompare(b.id) ||
        a.operation.localeCompare(b.operation),
    );
    const first = (detail.page - 1) * detail.pageSize;
    details = {
      ...header,
      query: detail,
      count: rows.length,
      pages: Math.max(1, Math.ceil(rows.length / detail.pageSize)),
      rows: rows.slice(first, first + detail.pageSize),
    };
  }
  return { report, details };
}
