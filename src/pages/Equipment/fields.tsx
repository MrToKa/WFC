import { Caption1 } from '@fluentui/react-components';
import type { EquipmentCategory, EquipmentInput, EquipmentItem } from '@/api/equipment';
import { useStyles } from './styles';

export const categoryLabels: Record<EquipmentCategory, string> = {
  panels: 'Panels',
  instruments: 'Instruments',
  consumers: 'Consumers',
  buttons: 'Buttons',
  others: 'Others',
};

export const fieldLabels = {
  number: 'No.',
  tag: 'Tag',
  orderNo: 'Order No.',
  element: 'Element',
  description: 'Description',
  supplierName: 'Supplied by',
  effectiveFrom: 'Effective from',
  installedBy: 'Installed by',
  installedDate: 'Installed date',
  mountedOnTag: 'Mounted on',
  assemblyCode: 'Assembly',
  assemblyEffective: 'Membership date',
  manufacturer: 'Manufacturer',
  model: 'Model / Type',
  partNo: 'Part No.',
  area: 'Area / Unit',
  location: 'Installation location',
  sourceDocument: 'Source document',
  sourceRevision: 'Source revision',
  listRevision: 'List revision',
  revision: 'Revision',
  remarks: 'Remarks',
  equipmentType: 'Equipment type',
  function: 'Function',
  measuringPoint: 'Measuring point',
  designation: 'Designation',
  servedTag: 'Controlled equipment tag',
  rangeFrom: 'Range from',
  rangeTo: 'Range to',
  unit: 'Unit',
  pid: 'P&ID',
  supplyPanel: 'Supply panel',
  supplyType: 'Supply type',
  voltage: 'Voltage [V]',
  power: 'Power [kW]',
  ratedCurrent: 'Rated current [A]',
} satisfies Partial<Record<keyof EquipmentItem, string>>;

export type FieldName = keyof typeof fieldLabels;
export type TextFieldName = Exclude<
  Extract<FieldName, keyof EquipmentInput>,
  'installedBy' | 'installedDate' | 'effectiveFrom'
>;
export const technicalFields: Record<EquipmentCategory, TextFieldName[]> = {
  panels: ['equipmentType', 'supplyType'],
  instruments: [
    'listRevision',
    'revision',
    'function',
    'measuringPoint',
    'designation',
    'rangeFrom',
    'rangeTo',
    'unit',
    'pid',
  ],
  consumers: [
    'listRevision',
    'revision',
    'supplyPanel',
    'supplyType',
    'voltage',
    'power',
    'ratedCurrent',
  ],
  buttons: ['function', 'servedTag'],
  others: ['equipmentType'],
};

export const labelFor = (key: FieldName, category: EquipmentCategory) =>
  key === 'equipmentType' && category === 'panels' ? 'Panel type' : fieldLabels[key];

export const basicFields: TextFieldName[] = [
  'tag',
  'orderNo',
  'element',
  'description',
  'location',
  'area',
];
export const sourceFields: TextFieldName[] = [
  'manufacturer',
  'model',
  'partNo',
  'sourceDocument',
  'sourceRevision',
  'remarks',
];
export const fieldsFor = (category: EquipmentCategory): TextFieldName[] => [
  ...basicFields,
  ...technicalFields[category],
  ...sourceFields,
];

export function asInput(item: EquipmentItem): EquipmentInput {
  const { category, supplierName, tag, orderNo, archived } = item;
  const input: EquipmentInput = {
    category,
    supplierName,
    tag,
    orderNo,
    archived,
    mountedOnId: item.mountedOnId,
    clientValues: item.clientValues,
    effectiveFrom: item.effectiveFrom,
    installedBy: item.installedBy,
    installedDate: item.installedDate,
    process: item.process,
  };
  for (const key of fieldsFor(category)) {
    const value = item[key];
    if (value !== undefined) input[key] = value;
  }
  return input;
}

export const hasVersions = (category: EquipmentCategory) =>
  category === 'instruments' || category === 'consumers';
export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : 'Unable to complete the request. Please try again.';

export function Properties({ item, compact = false }: { item: EquipmentItem; compact?: boolean }) {
  const styles = useStyles();
  const fields: FieldName[] = compact
    ? [
        'description',
        'location',
        'supplierName',
        'installedBy',
        'installedDate',
        'effectiveFrom',
        'assemblyCode',
        'assemblyEffective',
        ...technicalFields[item.category].filter((key) => item[key]),
      ]
    : [
        'number',
        'tag',
        'orderNo',
        'element',
        'description',
        'supplierName',
        'installedBy',
        'installedDate',
        'effectiveFrom',
        'assemblyCode',
        'assemblyEffective',
        'area',
        'location',
        ...technicalFields[item.category],
        ...sourceFields,
      ];
  return (
    <dl className={styles.grid}>
      {fields.map((key) => (
        <div
          key={key}
          className={key === 'remarks' || key === 'description' ? styles.span : undefined}
        >
          <dt>
            <Caption1 className={styles.muted}>{labelFor(key, item.category)}</Caption1>
          </dt>
          <dd className={styles.value}>{item[key] || '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
