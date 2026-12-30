import { addDays } from './reportPeriod.js';

export type MtoRow = {
  mto: string;
  delivery: string;
  type: string;
  activity: 'Pulling' | 'Connection';
  level: 'type' | 'subtotal' | 'total';
  plan: number | null;
  opening: number | null;
  days: (number | null)[];
  week: number | null;
  changes: number;
  closing: number | null;
  note: string;
};
export type WeeklyMto = {
  week: string;
  previous: string;
  days: string[];
  rows: MtoRow[];
};
export const mtoRule =
  'Plan from design lengths and cable count. Pulling uses installed metres. Each connected end counts as 0.5 pcs.';
export const mtoWeekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export function calendarWeek(monday: string) {
  const thursday = addDays(monday, 3);
  const year = thursday.slice(0, 4);
  const week = Math.floor((Date.parse(thursday) - Date.parse(year + '-01-01')) / 604800000) + 1;
  return 'CW' + String(week).padStart(2, '0') + ' · ' + year;
}
export function mtoValues(row: Omit<MtoRow, 'type' | 'mto' | 'delivery' | 'activity'>) {
  return [row.plan, row.opening, ...row.days, row.week, row.changes, row.closing];
}
export function mtoHeaders(report: Omit<WeeklyMto, 'rows'>) {
  return [
    'Plan',
    report.previous,
    ...report.days.map((d, i) => mtoWeekdays[i] + ' ' + d.slice(8) + '.' + d.slice(5, 7)),
    'Week',
    'Scope Δ',
    'To date',
  ];
}
