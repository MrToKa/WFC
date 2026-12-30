import { z } from 'zod';
import { equipmentCategories } from './equipment.js';
import { dashboardStates, type DashboardRow, type ProgressCount } from './equipmentDashboard.js';
import { periodFields, detailFields, type ReportHeader, type Range } from './reportPeriod.js';

export const equipmentMeasures = [
  'installation',
  'process',
  'points',
  'physical',
  'members',
] as const;
export type EquipmentMeasure = (typeof equipmentMeasures)[number];
export const equipmentReportQuery = z
  .object({
    scope: z.literal('equipment'),
    ...periodFields,
    layout: z.literal('mto').optional(),
    category: z.enum(equipmentCategories).optional(),
    installer: z.enum(['Us', 'Others']).optional(),
  })
  .strict();
export const equipmentDetailsQuery = equipmentReportQuery
  .extend({
    domain: z.literal('equipment').default('equipment'),
    ...detailFields,
    metric: z.enum(equipmentMeasures).optional(),
    state: z.enum(dashboardStates).optional(),
  })
  .refine((q) => {
    if (q.bucket && !['work', 'closing', 'changes'].includes(q.segment)) return false;
    if (
      q.state &&
      (!['opening', 'closing', 'remaining'].includes(q.segment) ||
        (q.segment === 'remaining' && q.state === 'Complete'))
    )
      return false;
    if (q.segment === 'issues') return !q.metric;
    return !!q.metric || q.segment === 'work' || q.segment === 'changes';
  });
export type EquipmentReportQuery = z.infer<typeof equipmentReportQuery>;
export type EquipmentDetailsQuery = z.infer<typeof equipmentDetailsQuery>;
export type EquipmentBalance = Record<
  EquipmentMeasure | 'clarify',
  ProgressCount & { partial: number }
>;
export type EquipmentQuantities = Record<EquipmentMeasure, number>;
export type EquipmentTotals = {
  opening: EquipmentBalance;
  closing: EquipmentBalance;
  work: EquipmentQuantities;
  changes: EquipmentQuantities;
  scopeChanges: EquipmentQuantities;
  changeCount: number;
};
export type EquipmentReport = ReportHeader & {
  weekly?: import('./weeklyEquipment.js').WeeklyEquipment;
  query: EquipmentReportQuery;
  totals: EquipmentTotals;
  breakdown: (Range & Pick<EquipmentTotals, 'closing' | 'work' | 'changes' | 'scopeChanges'>)[];
  coverage: { verifiedFrom: string | null; opening: boolean; closing: boolean };
  reconciled: boolean;
  warnings: string[];
};
export type EquipmentReportRow = DashboardRow & {
  metric: EquipmentMeasure | 'clarify';
  day: string;
  inClosingScope: boolean;
  change?: { reason: string; done: number; total: number };
};
export type EquipmentReportDetails = ReportHeader & {
  query: EquipmentDetailsQuery;
  count: number;
  pages: number;
  rows: EquipmentReportRow[];
};
