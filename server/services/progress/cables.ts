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
  onHold?: boolean;
};

export const groups = {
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
    onHold: 0,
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
      onHold: !!cable.onHold,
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

export type ProgressCable = BaselineCable & { archived?: boolean } & Pick<
    CableProgressRow,
    'id' | 'number' | 'tag' | 'revision' | 'fromLocation' | 'toLocation'
  >;

export async function readProgressCables(db: Pick<Pool, 'query'>, projectId: string, asOf: string) {
  // Read coverage, membership and facts in the same statement. An empty project
  // still returns its coverage. Before verification keep the provisional P01 view.
  const { rows } = await db.query<ProgressCable & { verifiedFrom: string | null }>(
    `WITH coverage AS (
       SELECT p.id,b.verified_from FROM projects p LEFT JOIN project_cable_scope_baselines b
         ON b.project_id=p.id WHERE p.id=$1
     ), register AS (
       SELECT c.*,false AS archived FROM cables c WHERE project_id=$1
       UNION ALL
       SELECT c.*,true FROM project_cable_archives a
         CROSS JOIN LATERAL jsonb_populate_record(NULL::cables,a.snapshot) c
       WHERE a.project_id=$1 AND a.removed_on>$2::date
     ), scoped AS (
       SELECT c.id,c.cable_id AS number,c.tag,c.revision,c.from_location AS "fromLocation",
              c.to_location AS "toLocation",c.archived,coalesce(s.status='onHold',false) AS "onHold",
              CASE WHEN s.event_id IS NULL THEN c.mto ELSE s.mto END AS mto,
              c.install_length,c.pull_date,c.connected_from,c.connected_to,c.tested,c.routing,c.remarks
       FROM register c CROSS JOIN coverage b
       LEFT JOIN project_cable_scope_periods s ON s.project_id=$1 AND s.cable_uuid=c.id
         AND s.valid_from<=$2::date AND (s.valid_until IS NULL OR s.valid_until>$2::date)
       WHERE s.status IN ('active','onHold') OR
         (s.event_id IS NULL AND (b.verified_from IS NULL OR b.verified_from>$2::date))
     )
     SELECT to_char(b.verified_from,'YYYY-MM-DD') AS "verifiedFrom",s.id,s.number,s.tag,s.revision,
            s."fromLocation",s."toLocation",s.archived,s."onHold",${progressFields}
     FROM coverage b LEFT JOIN scoped s ON true`,
    [projectId, asOf],
  );
  if (!rows.length) return undefined;
  return { verifiedFrom: rows[0].verifiedFrom, cables: rows[0].id ? rows : [] };
}

export function cableProgress(
  projectId: string,
  rows: ProgressCable[],
  query: ProgressQuery,
  timeZone: string,
  today: string,
  verifiedFrom: string | null = null,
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
      archived: !!cable.archived,
      onHold: !!cable.onHold,
      dates,
    });
  });
  const report: CableProgressReport = {
    projectId,
    timeZone,
    query,
    verifiedFrom,
    coverage:
      asOf === today ? 'current' : verifiedFrom && asOf >= verifiedFrom ? 'verified' : 'incomplete',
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
