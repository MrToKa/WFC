import { equipmentCategories } from '../../../shared/equipment.js';
import {
  equipmentMeasures,
  type EquipmentReportQuery,
  type EquipmentReportRow,
} from '../../../shared/equipmentReport.js';
import { addDays, type Period } from '../../../shared/reportPeriod.js';
import { calendarWeek } from '../../../shared/weeklyMto.js';
import type { EquipmentWeekRow, WeeklyEquipment } from '../../../shared/weeklyEquipment.js';

type Entry = Pick<EquipmentReportRow, 'metric' | 'members' | 'state'>;
export function weeklyEquipment(period: Period, query: EquipmentReportQuery) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(period.from, i));
  const groups = new Map<string, EquipmentWeekRow>();
  function add(entry: Entry, stage: 'opening' | 'closing' | 'work', day?: string) {
    const metric = entry.metric;
    if (metric === 'clarify') return;
    for (const category of [entry.members[0].category, 'total'] as const) {
      const key = metric + category;
      let row = groups.get(key);
      if (!row) {
        row = {
          category,
          metric,
          installer:
            metric === 'physical' || metric === 'members' ? (query.installer ?? 'All') : 'Us',
          level: category === 'total' ? 'total' : 'type',
          plan: 0,
          partial: 0,
          opening: 0,
          closing: 0,
          week: 0,
          changes: 0,
          days: days.map((d) => (d > period.to ? null : 0)),
          note: '',
        };
        groups.set(key, row);
      }
      if (stage === 'work' && day) {
        const index = days.indexOf(day);
        row.days[index] = (row.days[index] ?? 0) + 1;
        row.week++;
      } else if (stage === 'closing') {
        row.plan++;
        if (entry.state === 'Partial') row.partial++;
        if (entry.state === 'Complete') row.closing++;
      } else if (entry.state === 'Complete') row.opening++;
    }
  }
  function finish(): WeeklyEquipment {
    const rows: EquipmentWeekRow[] = [];
    for (const metric of equipmentMeasures) {
      for (const category of [...equipmentCategories, 'total']) {
        const row = groups.get(metric + category);
        if (!row) continue;
        row.changes = row.closing - row.opening - row.week;
        if (row.partial) row.note = row.partial + ' partial';
        rows.push(row);
      }
    }
    return {
      equipment: true,
      week: calendarWeek(period.from),
      previous: calendarWeek(addDays(period.from, -7)),
      days,
      rows,
    };
  }
  return { add, finish };
}
