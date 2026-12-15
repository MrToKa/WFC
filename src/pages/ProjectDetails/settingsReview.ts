import type { DetailsTabProps } from './DetailsTab';
import { CABLE_CATEGORY_CONFIG, CABLE_CATEGORY_ORDER } from './hooks/cableLayoutDefaults';
import { formatDecimalInputValue } from '../ProjectDetails.utils';

type Value = string | boolean | number | undefined | null;
export type SettingChange = { group: string; label: string; before: string; after: string };

export const displayValue = (value: Value) => {
  if (value == null || value === '') return 'Not specified';
  if (typeof value === 'boolean') return value ? 'Enabled' : 'Disabled';
  return String(value);
};

const rangesText = (values: { min: string | number; max: string | number }[] | undefined) =>
  values?.map(({ min, max }) => `${min === '' ? '?' : min}–${max === '' ? '?' : max}`).join(', ') || 'Default ranges';

export function settingsReview({
  isAdmin, settings = true, project, numericFields, supportDistanceOverrides,
  cableSpacingField: spacing, cableCategoryCards, customBundleRanges,
}: DetailsTabProps) {
  const changes: SettingChange[] = [];
  if (!isAdmin || !settings) return changes;
  const compare = (group: string, label: string, previous: Value, next: Value) => {
    const before = displayValue(previous);
    const after = displayValue(next);
    if (before !== after) changes.push({ group, label, before, after });
  };
  for (const field of numericFields) {
    const value = project[field.field];
    compare(field.field, field.label + (field.unit ? ` [${field.unit}]` : ''),
      value == null ? null : formatDecimalInputValue(value, field.decimals), field.input);
  }
  for (const row of supportDistanceOverrides) {
    const group = 'support:' + row.trayType;
    compare(group, `${row.trayType} distance [m]`,
      row.currentDistance == null ? null : formatDecimalInputValue(row.currentDistance, 1), row.input);
    const currentId = project.supportDistanceOverrides[row.trayType]?.supportId ?? null;
    if (currentId !== row.selectedSupportId) {
      compare(group, `${row.trayType} support`,
        currentId ? `${row.currentSupportType ?? 'Unavailable'} (${currentId})` : 'Default',
        row.selectedSupportId ? `${row.selectedSupportLabel} (${row.selectedSupportId})` : 'Default');
    }
  }
  compare('spacing', spacing.label, spacing.currentValue, spacing.input);
  compare('spacing', 'Minimum free space [%]', spacing.minFreeSpaceCurrent, spacing.minFreeSpaceInput);
  compare('spacing', 'Maximum free space [%]', spacing.maxFreeSpaceCurrent, spacing.maxFreeSpaceInput);
  for (const card of cableCategoryCards) {
    const field = (name: string, before: Value, after: Value) =>
      compare(card.key, card.label + ' · ' + name, before, after);
    field('Rows', card.displayMaxRows, card.inputMaxRows);
    field('Columns', card.displayMaxColumns, card.inputMaxColumns);
    field('Bundle spacing', card.displayBundleSpacing, card.inputBundleSpacing);
    if (card.showTrefoil) field('Trefoil', card.displayTrefoil, card.inputTrefoil);
    if (card.allowTrefoilSpacing) field('Trefoil spacing', card.displayTrefoilSpacing, card.inputTrefoilSpacing);
    if (card.allowPhaseRotation) field('Phase rotation', card.displayPhaseRotation, card.inputPhaseRotation);
  }
  if (customBundleRanges.hasChanges) {
    for (const key of CABLE_CATEGORY_ORDER) {
      compare('ranges', CABLE_CATEGORY_CONFIG[key].label + ' · Ranges',
        rangesText(project.cableLayout?.customBundleRanges?.[key]), rangesText(customBundleRanges.formState[key]));
    }
  }
  return changes;
}
