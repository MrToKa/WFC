import { z } from 'zod';
import { equipmentCategories, type EquipmentCategory } from './equipment.js';
export const dashboardMetrics = [
  'installation',
  'process',
  'points',
  'physical',
  'clarify',
] as const;
export type DashboardMetric = (typeof dashboardMetrics)[number];
export const dashboardStates = ['Complete', 'Partial', 'Waiting'] as const;
export const dashboardQuery = z
  .object({
    asOf: z
      .string()
      .date()
      .refine((day) => !day.startsWith('0000-')),
    metric: z.enum(dashboardMetrics).optional(),
    category: z.enum(equipmentCategories).optional(),
    state: z.enum([...dashboardStates, 'Remaining']).optional(),
    page: z.coerce.number().int().positive().default(1),
  })
  .strict();
export type DashboardQuery = z.infer<typeof dashboardQuery>;
export type ProgressCount = { done: number; total: number };
export type DashboardCounts = Record<DashboardMetric, ProgressCount>;
export type DashboardPoint = {
  id: string;
  code: string;
  tag?: string;
  installedBy: string;
  installedDate?: string;
};
export type DashboardMember = {
  id: string;
  category: EquipmentCategory;
  number: number;
  tag: string;
  orderNo: string;
  element?: string;
  supplierName: string;
  installedBy: string;
  installedDate?: string;
  points: DashboardPoint[];
  reasons: string[];
};
export type DashboardRow = {
  id: string;
  assemblyCode?: string;
  assemblyId?: string;
  members: DashboardMember[];
  state: (typeof dashboardStates)[number];
  work: ProgressCount;
  date?: string;
};
export type EquipmentDashboard = {
  projectId: string;
  asOf: string;
  total: DashboardCounts;
  categories: Record<EquipmentCategory, DashboardCounts>;
  list?: { rows: DashboardRow[]; page: number; count: number; pages: number };
};
