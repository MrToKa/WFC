import { z } from 'zod';

export const cableStages = [
  'pulled',
  'connectedFrom',
  'connectedTo',
  'bothEnds',
  'tested',
] as const;
export type CableStage = (typeof cableStages)[number];
export const cableGroups = [
  'Electrical',
  'MV',
  'LV',
  'Control',
  'Instrument',
  'Unclassified',
] as const;
export type CableGroup = (typeof cableGroups)[number];
export const remainingFilters = [
  'onHold',
  'onlyFrom',
  'onlyTo',
  'neither',
  'pulledWithoutBoth',
  'awaitingTest',
] as const;
export const reviewFilters = [
  'testBeforeBothEnds',
  'pulledWithoutLength',
  'cancellationHint',
  'holdHint',
] as const;
export const cableFilters = [...remainingFilters, ...reviewFilters] as const;
export type CableFilter = (typeof cableFilters)[number];

export const progressDay = z
  .string()
  .date()
  .refine((day) => !day.startsWith('0000-'));
export function siteDay(timeZone: string, now = new Date()) {
  return now.toLocaleDateString('sv-SE', { timeZone });
}

export const progressQuery = z
  .object({
    asOf: progressDay,
    metric: z.enum(cableStages).optional(),
    state: z.enum(['completed', 'remaining']).optional(),
    group: z.enum(cableGroups).optional(),
    filter: z.enum(cableFilters).optional(),
    page: z.coerce.number().int().positive().safe().default(1),
  })
  .strict()
  .refine(
    (q) =>
      Boolean(q.metric) === Boolean(q.state) &&
      (q.metric || q.filter || (!q.group && q.page === 1)),
    'Select a stage and status or a work filter for details.',
  );
export type ProgressQuery = z.infer<typeof progressQuery>;
export type CableCounts = Record<CableStage | 'cables', number>;
export type CableProgressRow = {
  archived: boolean;
  onHold: boolean;
  id: string;
  number: number;
  tag: string | null;
  revision: string | null;
  fromLocation: string | null;
  toLocation: string | null;
  mto: string | null;
  group: CableGroup;
  dates: Record<CableStage, string | null>;
};
export type CableProgressReport = {
  projectId: string;
  query: ProgressQuery;
  timeZone: string;
  coverage: 'current' | 'verified' | 'incomplete';
  verifiedFrom: string | null;
  total: CableCounts;
  groups: Record<CableGroup, CableCounts>;
  filters: Record<CableFilter, number>;
  list?: { count: number; page: number; pages: number; rows: CableProgressRow[] };
};
