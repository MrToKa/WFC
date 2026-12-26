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
export function cableMilestones(cable: CableExecutionFacts) {
  const { pullDate, connectedFrom, connectedTo, tested } = cable;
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
export function cableBaseline(rows: BaselineCable[], today: string) {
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
  const review = {
    cancellationHint: 0,
    holdHint: 0,
    testBeforeBothEnds: 0,
    pulledWithoutLength: 0,
  };
  let pulledMetres: number | null = null;
  let earliestWork: string | null = null;
  for (const cable of rows) {
    const dates = cableMilestones(cable);
    for (const field of dateFields) {
      const day = cable[field];
      if (!day) missing[field]++;
      else if (day > today) future[field]++;
      else if (!earliestWork || day < earliestWork) earliestWork = day;
    }
    const mto = cable.mto ?? 'Unclassified';
    for (const group of [total, byMto[mto], byGroup[groups[mto]]]) {
      group.cables++;
      if (dates.pulled && dates.pulled <= today) group.pulled++;
      if (dates.connectedFrom && dates.connectedFrom <= today) group.connectedFrom++;
      if (dates.connectedTo && dates.connectedTo <= today) group.connectedTo++;
      if (dates.bothEnds && dates.bothEnds <= today) group.bothEnds++;
      if (dates.tested && dates.tested <= today) group.tested++;
    }
    if (dates.pulled && dates.pulled <= today) {
      if (cable.installLength === null) review.pulledWithoutLength++;
      else pulledMetres = (pulledMetres ?? 0) + cable.installLength;
    }
    if (dates.tested && dates.tested <= today && (!dates.bothEnds || dates.tested < dates.bothEnds))
      review.testBeforeBothEnds++;
    if (cable.cancellationHint) review.cancellationHint++;
    if (cable.holdHint) review.holdHint++;
  }
  return { total, byMto, byGroup, missing, future, review, pulledMetres, earliestWork };
}
