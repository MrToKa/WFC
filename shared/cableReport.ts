import { z } from 'zod';
import { cableGroups, cableStages, progressDay, type CableProgressRow } from './progressReport.js';
import { periodFields, type Period, type Range } from './reportPeriod.js';

export const metrics = [
  'cables',
  ...cableStages,
  'terminatedEnds',
  'pulledMetres',
  'missingLengths',
] as const;
export type Metric = (typeof metrics)[number];
export const segments = ['opening', 'work', 'changes', 'closing', 'remaining', 'issues'] as const;
export type Segment = (typeof segments)[number];
export const reportQuery = z
  .object({
    scope: z.literal('cables'),
    ...periodFields,
    mto: z.enum([...cableGroups, 'Instrumentation']).optional(),
    typeId: z.union([z.string().uuid().toLowerCase(), z.literal('unknown')]).optional(),
    status: z.enum(['active', 'onHold']).optional(),
  })
  .strict();
export const detailsQuery = reportQuery
  .extend({
    domain: z.literal('cables').default('cables'),
    segment: z.enum(segments),
    metric: z.enum(metrics).optional(),
    bucket: progressDay.optional(),
    page: z.coerce.number().int().positive().safe().default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
    dataVersion: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .refine((q) => {
    if (q.bucket && !['work', 'changes', 'closing'].includes(q.segment)) return false;
    if (q.segment === 'issues') return !q.metric;
    if (q.segment === 'remaining')
      return (
        !!q.metric &&
        q.metric !== 'cables' &&
        q.metric !== 'pulledMetres' &&
        q.metric !== 'missingLengths'
      );
    return !(q.segment === 'work' && q.metric === 'cables');
  });
export type ReportQuery = z.infer<typeof reportQuery>;
export type DetailsQuery = z.infer<typeof detailsQuery>;
export type Amounts = Record<Exclude<Metric, 'pulledMetres'>, number> & {
  pulledMetres: number | null;
};
export type Effects = Record<Metric, number>;
export type ReportHeader = {
  projectId: string;
  timeZone: string;
  generatedAt: string;
  dataVersion: string;
  period: Period;
};
export type CableReport = ReportHeader & {
  query: ReportQuery;
  coverage: { verifiedFrom: string | null; opening: boolean; closing: boolean };
  totals: {
    opening: Amounts;
    work: Amounts;
    changes: Effects;
    closing: Amounts;
    completion: Partial<
      Record<Metric, { scope: number; remaining: number; fraction: number | null }>
    >;
    added: number;
    removed: number;
    changeCount: number;
    issueCount: number;
  };
  breakdown: (Range & { work: Amounts; closing: Amounts; changes: Effects })[];
  types: { id: string; name: string }[];
  reconciled: boolean;
  warnings: string[];
};
export type DetailRow = Pick<
  CableProgressRow,
  | 'id'
  | 'number'
  | 'tag'
  | 'revision'
  | 'fromLocation'
  | 'toLocation'
  | 'archived'
  | 'dates'
  | 'mto'
> & {
  typeName: string | null;
  day: string;
  operation: string;
  quantity: number | null;
  inClosingScope: boolean;
  installLength: number | null;
  reason?: string;
  effects?: Effects;
};
export type CableReportDetails = ReportHeader & {
  query: DetailsQuery;
  count: number;
  pages: number;
  rows: DetailRow[];
};
