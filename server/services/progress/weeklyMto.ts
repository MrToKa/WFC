import { addDays, type Period } from '../../../shared/reportPeriod.js';
import { calendarWeek, type WeeklyMto, type MtoRow } from '../../../shared/weeklyMto.js';
import type { Effects } from '../../../shared/cableReport.js';
import type { ReportCable } from './reportData.js';

function balance() {
  return { metres: 0, pulls: 0, missing: 0, connections: 0 };
}
function quantities() {
  return {
    count: 0,
    design: 0,
    unknown: 0,
    opening: balance(),
    closing: balance(),
    changes: balance(),
    days: Array.from({ length: 7 }, balance),
    week: balance(),
  };
}
type Quantities = ReturnType<typeof quantities>;
function accumulate(target: ReturnType<typeof balance>, facts: Effects, sign = 1) {
  target.metres += sign * facts.pulledMetres;
  target.pulls += sign * facts.pulled;
  target.missing += sign * facts.missingLengths;
  target.connections += (sign * facts.terminatedEnds) / 2;
}
type Group = { mto: string; delivery: string; type: string; values: Quantities };
type Mto = ReportCable['mto'] | undefined;

// Apply each fact to its type, MTO subtotal and report total in one pass.
// A change of MTO transfers prior work without repeating it on the transfer day.
export function weeklyMto(period: Period) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(period.from, i));
  const groups = new Map<string, Group>();
  const totals = new Map<string, Quantities>();
  const overall = quantities();
  function targets(cable: ReportCable, category: Mto) {
    const mto = category ?? 'Unclassified';
    const delivery = cable.delivery?.trim() || 'No delivery';
    const type =
      cable.typeName ??
      (cable.typeId ? 'Archived type ' + cable.typeId.slice(0, 8) : 'Unknown type');
    const key = JSON.stringify([mto, delivery.toLowerCase(), cable.typeId ?? type]);
    let group = groups.get(key);
    if (!group) {
      group = { mto, delivery, type, values: quantities() };
      groups.set(key, group);
    }
    let subtotal = totals.get(mto);
    if (!subtotal) {
      subtotal = quantities();
      totals.set(mto, subtotal);
    }
    return [group.values, subtotal, overall];
  }
  function finish(): WeeklyMto {
    const rows: MtoRow[] = [];
    const sorted = Array.from(groups.values()).sort(
      (a, b) =>
        a.mto.localeCompare(b.mto) ||
        a.delivery.localeCompare(b.delivery, undefined, { sensitivity: 'base' }) ||
        a.type.localeCompare(b.type, undefined, { numeric: true }),
    );
    for (const activity of ['Pulling', 'Connection'] as const) {
      const pulling = activity === 'Pulling';
      function append(group: Group, level: MtoRow['level']) {
        const { mto, delivery, type, values: v } = group;
        function amount(b: ReturnType<typeof balance>) {
          if (!pulling) return b.connections;
          return b.missing && b.missing === b.pulls ? null : b.metres;
        }
        const note = pulling
          ? [
              v.unknown && 'Missing design: ' + v.unknown,
              v.opening.missing && 'Missing opening lengths: ' + v.opening.missing,
              v.week.missing && 'Missing this week: ' + v.week.missing,
              v.closing.missing && 'Missing to date: ' + v.closing.missing,
            ]
              .filter(Boolean)
              .join(' · ')
          : '';
        rows.push({
          level,
          activity,
          mto,
          delivery,
          type,
          plan: pulling ? (v.unknown ? null : v.design) : v.count,
          opening: amount(v.opening),
          days: v.days.map((d, i) => (days[i] <= period.to ? amount(d) : null)),
          week: amount(v.week),
          changes: pulling ? v.changes.metres : v.changes.connections,
          closing: amount(v.closing),
          note,
        });
      }
      for (const [index, group] of sorted.entries()) {
        append(group, 'type');
        if (group.mto !== sorted[index + 1]?.mto)
          append(
            {
              mto: group.mto,
              delivery: '',
              type: group.mto + ' subtotal',
              values: totals.get(group.mto)!,
            },
            'subtotal',
          );
      }
      if (sorted.length) append({ mto: '', delivery: '', type: 'Total', values: overall }, 'total');
    }
    return {
      days,
      week: calendarWeek(period.from),
      previous: calendarWeek(addDays(period.from, -7)),
      rows,
    };
  }
  return {
    snapshot(cable: ReportCable, mto: Mto, when: 'opening' | 'closing', facts: Effects) {
      for (const v of targets(cable, mto)) {
        accumulate(v[when], facts);
        if (when === 'closing') {
          v.count++;
          if (cable.designLength == null) v.unknown++;
          else v.design += cable.designLength;
        }
      }
    },
    work(cable: ReportCable, mto: Mto, day: string, facts: Effects) {
      if (!facts.pulled && !facts.terminatedEnds) return;
      const i = days.indexOf(day);
      for (const v of targets(cable, mto)) {
        accumulate(v.days[i], facts);
        accumulate(v.week, facts);
      }
    },
    transfer(cable: ReportCable, mto: Mto, facts: Effects, sign: number) {
      for (const v of targets(cable, mto)) accumulate(v.changes, facts, sign);
    },
    finish,
  };
}
