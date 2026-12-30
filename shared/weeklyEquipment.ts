import type { EquipmentMeasure } from './equipmentReport.js';
import type { EquipmentCategory } from './equipment.js';
import { equipmentNames } from './progressPreview.js';
import type { MtoRow, WeeklyMto } from './weeklyMto.js';

export type EquipmentWeekRow = Pick<MtoRow, 'level' | 'days' | 'changes' | 'note'> & {
  plan: number;
  opening: number;
  closing: number;
  week: number;
  partial: number;
  category: EquipmentCategory | 'total';
  metric: EquipmentMeasure;
  installer: string;
};
export type WeeklyEquipment = Omit<WeeklyMto, 'rows'> & {
  equipment: true;
  rows: EquipmentWeekRow[];
};
export type WeeklyGrid = WeeklyEquipment | WeeklyMto;
export const equipmentRule =
  'Plan is closing scope. Units count assemblies once. Members and points count individually.';
export const equipmentBalance =
  'Previous + Week + Scope Δ = To date. Scope Δ adjusts completed work for changes in scope.';
export function weeklyLabels(report: WeeklyGrid) {
  return 'equipment' in report
    ? ['Activity', 'Category', 'Installer', 'Unit']
    : ['Cable type', 'MTO', 'Delivery', 'Activity'];
}
export function weeklyText(row: EquipmentWeekRow | MtoRow) {
  if ('metric' in row) {
    const { metric, category } = row;
    const unit =
      metric === 'members'
        ? 'Members'
        : metric === 'points' || metric === 'physical'
          ? 'Points'
          : 'Units';
    return [
      equipmentNames[metric],
      category === 'total' ? 'Total' : category[0].toUpperCase() + category.slice(1),
      row.installer,
      unit,
    ];
  }
  return [
    row.type,
    row.mto,
    row.delivery,
    row.activity === 'Pulling' ? 'Pulling · m' : 'Connection · pcs',
  ];
}
