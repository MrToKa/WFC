import type { Pool } from 'pg';
import {
  cableFilters,
  type CableProgressReport,
  type CableProgressRow,
  type ProgressQuery,
  type CableFilter,
} from '../../../shared/progressReport.js';
import type { CableExecutionFacts } from '../../../shared/cableRoutingControl.js';
import { CABLE_MTO_VALUES, type CableMtoValue } from '../../models/cable.js';

export type BaselineCable = CableExecutionFacts & {
  mto: CableMtoValue | null;
  cancellationHint: boolean;
  holdHint: boolean;
};

const groups = {
  MV: 'Electrical',
  LV: 'Electrical',
  Control: 'Control',
  Instrumentation: 'Instrument',
  Unclassified: 'Unclassified',
} as const satisfies Record<CableMtoValue | 'Unclassified', string>;

const dateFields = ['pullDate', 'connectedFrom', 'connectedTo', 'tested'] as const;

// Dates are calendar days (YYYY-MM-DD), independent of when the edit was recorded.
export function cableMilestones(cable: CableExecutionFacts, asOf?: string) {
  const visible = (day: string | null) => (day && (!asOf || day <= asOf) ? day : null);
  const pullDate = visible(cable.pullDate);
  const connectedFrom = visible(cable.connectedFrom);
  const connectedTo = visible(cable.connectedTo);
  const tested = visible(cable.tested);
  const bothEnds =
    connectedFrom && connectedTo
      ? connectedFrom > connectedTo
        ? connectedFrom
        : connectedTo
      : null;
  return { pulled: pullDate, connectedFrom, connectedTo, bothEnds, tested };
}

function counts() {
  return { cables: 0, pulled: 0, connectedFrom: 0, connectedTo: 0, bothEnds: 0, tested: 0 };
}

// Input is one row per cables.id from a single project's current register.
// A missing date and a future date both mean incomplete, but need different follow-up.
function summarize<T extends BaselineCable>(
  rows: T[],
  today: string,
  visit?: (cable: T, dates: CableProgressRow['dates'], flags: Record<CableFilter, boolean>) => void,
) {
  const total = counts();
  const byMto = Object.fromEntries(
    [...CABLE_MTO_VALUES, 'Unclassified'].map((mto) => [mto, counts()]),
  );
  const byGroup = {
    Electrical: counts(),
    Control: counts(),
    Instrument: counts(),
    Unclassified: counts(),
  };
  const missing = { pullDate: 0, connectedFrom: 0, connectedTo: 0, tested: 0 };
  const future = { ...missing };
  const filters = {
    onlyFrom: 0,
    onlyTo: 0,
    neither: 0,
    pulledWithoutBoth: 0,
    awaitingTest: 0,
    testBeforeBothEnds: 0,
    pulledWithoutLength: 0,
    cancellationHint: 0,
    holdHint: 0,
  };
  let pulledMetres: number | null = null;
  let earliestWork: string | null = null;
  for (const cable of rows) {
    const dates = cableMilestones(cable, today);
    for (const field of dateFields) {
      const day = cable[field];
      if (!day) missing[field]++;
      else if (day > today) future[field]++;
      else if (!earliestWork || day < earliestWork) earliestWork = day;
    }
    const mto = cable.mto ?? 'Unclassified';
    for (const group of [total, byMto[mto], byGroup[groups[mto]]]) {
      group.cables++;
      if (dates.pulled) group.pulled++;
      if (dates.connectedFrom) group.connectedFrom++;
      if (dates.connectedTo) group.connectedTo++;
      if (dates.bothEnds) group.bothEnds++;
      if (dates.tested) group.tested++;
    }
    const { pulled, connectedFrom, connectedTo, bothEnds, tested } = dates;
    const flags: Record<CableFilter, boolean> = {
      onlyFrom: !!connectedFrom && !connectedTo,
      onlyTo: !!connectedTo && !connectedFrom,
      neither: !connectedFrom && !connectedTo,
      pulledWithoutBoth: !!pulled && !bothEnds,
      awaitingTest: !!bothEnds && !tested,
      testBeforeBothEnds: !!tested && (!bothEnds || tested < bothEnds),
      pulledWithoutLength: !!pulled && cable.installLength === null,
      cancellationHint: cable.cancellationHint,
      holdHint: cable.holdHint,
    };
    if (pulled && cable.installLength !== null)
      pulledMetres = (pulledMetres ?? 0) + cable.installLength;
    for (const key of cableFilters) if (flags[key]) filters[key]++;
    visit?.(cable, dates, flags);
  }
  return { total, byMto, byGroup, missing, future, filters, pulledMetres, earliestWork };
}

export function cableBaseline(rows: BaselineCable[], today: string) {
  const {
    filters: { cancellationHint, holdHint, testBeforeBothEnds, pulledWithoutLength },
    ...summary
  } = summarize(rows, today);
  return {
    ...summary,
    review: { cancellationHint, holdHint, testBeforeBothEnds, pulledWithoutLength },
  };
}

export const progressFields = `mto, install_length AS "installLength",
              to_char(pull_date,'YYYY-MM-DD') AS "pullDate",
              to_char(connected_from,'YYYY-MM-DD') AS "connectedFrom",
              to_char(connected_to,'YYYY-MM-DD') AS "connectedTo",
              to_char(tested,'YYYY-MM-DD') AS tested,
              concat_ws(' ',routing,remarks) ~* '\\mcancell?ed\\M' AS "cancellationHint",
              concat_ws(' ',routing,remarks) ~* '\\mon[[:space:]]+hold\\M' AS "holdHint"`;

export type ProgressCable = BaselineCable &
  Pick<CableProgressRow, 'id' | 'number' | 'tag' | 'revision' | 'fromLocation' | 'toLocation'>;

export async function readProgressCables(db: Pick<Pool, 'query'>, projectId: string) {
  // One snapshot and one row per UUID, including when a cable has multiple versions.
  const { rows } = await db.query<ProgressCable>(
    `SELECT id, cable_id AS number, tag, revision, from_location AS "fromLocation",
            to_location AS "toLocation", ${progressFields}
     FROM cables WHERE project_id=$1`,
    [projectId],
  );
  return rows;
}

export function cableProgress(
  projectId: string,
  rows: ProgressCable[],
  query: ProgressQuery,
  timeZone: string,
  today: string,
): CableProgressReport {
  const { asOf, metric, state, group, filter } = query;
  const matches: CableProgressRow[] = [];
  const { total, byGroup, byMto, filters } = summarize(rows, asOf, (cable, dates, flags) => {
    if (!metric && !filter) return;
    const bucket = groups[cable.mto ?? 'Unclassified'];
    if (group && group !== bucket && group !== cable.mto) return;
    if (metric && Boolean(dates[metric]) !== (state === 'completed')) return;
    if (filter && !flags[filter]) return;
    const { id, number, tag, revision, fromLocation, toLocation, mto } = cable;
    matches.push({
      id,
      number,
      tag,
      revision,
      fromLocation,
      toLocation,
      mto,
      group: bucket,
      dates,
    });
  });
  const report: CableProgressReport = {
    projectId,
    timeZone,
    query,
    coverage: asOf === today ? 'current' : 'incomplete',
    total,
    groups: { ...byGroup, MV: byMto.MV, LV: byMto.LV },
    filters,
  };
  if (metric || filter) {
    matches.sort(
      (a, b) =>
        (metric ? (a.dates[metric] ?? '').localeCompare(b.dates[metric] ?? '') : 0) ||
        a.number - b.number ||
        a.id.localeCompare(b.id),
    );
    const pages = Math.max(1, Math.ceil(matches.length / 25));
    const page = Math.min(query.page, pages);
    report.list = {
      count: matches.length,
      page,
      pages,
      rows: matches.slice((page - 1) * 25, page * 25),
    };
  }
  return report;
}
