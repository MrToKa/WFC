import { z } from 'zod';
import { progressDay } from './progressReport.js';

export const periodFields = {
  period: z.enum(['daily', 'weekly', 'monthly', 'custom']),
  anchor: progressDay.optional(),
  from: progressDay.optional(),
  to: progressDay.optional(),
  groupBy: z.enum(['day', 'week', 'month']).optional(),
};
const periodInput = z.object(periodFields);
export type PeriodInput = z.infer<typeof periodInput>;
export type Range = { from: string; to: string };
export type Period = Range & {
  opening: string;
  today: string;
  groupBy: NonNullable<PeriodInput['groupBy']>;
  clipped: boolean;
  previous: PeriodInput | null;
  next: PeriodInput | null;
};

export class PeriodError extends Error {}

// UTC arithmetic is only used on calendar dates. The caller supplies the site's today.
function date(day: string) {
  return new Date(day + 'T00:00:00Z');
}
function iso(d: Date) {
  return d.toISOString().slice(0, 10);
}
export function addDays(day: string, days: number) {
  const d = date(day);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}
function startOfWeek(day: string) {
  return addDays(day, -((date(day).getUTCDay() + 6) % 7));
}
function lastOfMonth(day: string) {
  const d = date(day);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return iso(d);
}

export function reportPeriod(input: PeriodInput, today: string): Period {
  const { period, anchor, groupBy = period === 'monthly' ? 'week' : 'day' } = input;
  let from: string, to: string;
  if (period === 'custom') {
    if (anchor || !input.from || !input.to)
      throw new PeriodError('Select both dates for a custom range.');
    from = input.from;
    to = input.to;
  } else {
    if (!anchor || input.from || input.to)
      throw new PeriodError('Select an anchor date for this period.');
    if (groupBy === 'month' || (groupBy === 'week' && period !== 'monthly'))
      throw new PeriodError('Select a valid breakdown for this period.');
    from =
      period === 'weekly'
        ? startOfWeek(anchor)
        : period === 'monthly'
          ? anchor.slice(0, 7) + '-01'
          : anchor;
    to = period === 'weekly' ? addDays(from, 6) : period === 'monthly' ? lastOfMonth(from) : anchor;
  }
  if (from > today) throw new PeriodError('The selected period is entirely in the future.');
  if (to < from) throw new PeriodError('The end date must be on or after the start date.');
  if (from <= '0001-01-01') throw new PeriodError('Select a period with a valid opening day.');
  const opening = addDays(from, -1);
  function adjacent(direction: 1 | -1): PeriodInput | null {
    const pivot = direction === 1 ? addDays(to, 1) : opening;
    if (pivot > today || !progressDay.safeParse(pivot).success) return null;
    if (period !== 'custom') return { period, anchor: pivot, groupBy };
    const offset = direction * ((date(to).getTime() - date(from).getTime()) / 86400000 + 1);
    const start = addDays(from, offset),
      end = addDays(to, offset);
    if (
      !progressDay.safeParse(start).success ||
      !progressDay.safeParse(end).success ||
      start <= '0001-01-01'
    )
      return null;
    return { period, from: start, to: end, groupBy };
  }
  return {
    from,
    to: to > today ? today : to,
    opening,
    today,
    groupBy,
    clipped: to > today,
    previous: adjacent(-1),
    next: adjacent(1),
  };
}

export function periodBuckets({ from, to, groupBy }: Period): Range[] {
  const buckets: Range[] = [];
  while (from <= to) {
    if (buckets.length >= 5000)
      throw new PeriodError('Use a shorter range or a coarser breakdown (maximum 5,000 rows).');
    const end =
      groupBy === 'day'
        ? from
        : groupBy === 'week'
          ? addDays(startOfWeek(from), 6)
          : lastOfMonth(from);
    buckets.push({ from, to: end > to ? to : end });
    from = addDays(end, 1);
  }
  return buckets;
}

export const segments = ['opening', 'work', 'changes', 'closing', 'remaining', 'issues'] as const;
export type Segment = (typeof segments)[number];
export type ReportHeader = {
  projectId: string;
  timeZone: string;
  generatedAt: string;
  dataVersion: string;
  period: Period;
};

export const detailFields = {
  segment: z.enum(segments),
  bucket: progressDay.optional(),
  page: z.coerce.number().int().positive().safe().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  dataVersion: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
};
