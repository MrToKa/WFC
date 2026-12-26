import { revisionInput, type RevisionPreview } from './equipmentRevisions.js';
import { z } from 'zod';
import {
  equipmentCategories,
  equipmentKey,
  type EquipmentCategory,
  type EquipmentItem,
} from './equipment.js';

export const fieldSchema = z.object({
  id: z.string().uuid(),
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[^\x00-\x1f]+$/),
  type: z.enum(['text', 'number', 'date']),
  active: z.boolean(),
});
export type ClientField = z.infer<typeof fieldSchema>;
export const columnRequest = z.object({
  category: z.enum(equipmentCategories),
  version: z.number().int().nonnegative(),
  fields: z.array(fieldSchema).max(16300),
});
export type ColumnConfig = {
  version: number;
  fields: ClientField[];
  counts?: Record<string, number>;
  history?: { version: number; actor: string; at: string; fields: ClientField[] }[];
};
export const sheetNames: Record<EquipmentCategory, string> = {
  panels: 'Panels',
  instruments: 'Instruments',
  consumers: 'Consumers',
  buttons: 'Buttons',
  others: 'Others',
};
const revisions = { listRevision: 'List revision', revision: 'Revision' };
const specific: Record<EquipmentCategory, Record<string, string>> = {
  panels: { equipmentType: 'Panel type', supplyType: 'Supply' },
  instruments: {
    ...revisions,
    ref: 'Instrument ref',
    function: 'Function',
    measuringPoint: 'Measuring point',
    designation: 'Designation',
    rangeFrom: 'Range from',
    rangeTo: 'Range to',
    unit: 'Unit',
    pid: 'P&ID',
    count: 'Process connection count',
    reason: 'Exception reason',
    connected: 'Connected to process',
  },
  consumers: {
    ...revisions,
    supplyPanel: 'Supply panel',
    voltage: 'Voltage [V]',
    power: 'Power [kW]',
    ratedCurrent: 'Rated current [A]',
    supplyType: 'Supply type',
  },
  buttons: { function: 'Function', servedTag: 'Related equipment tag' },
  others: { equipmentType: 'Equipment type' },
};
export function headers(category: EquipmentCategory): Record<string, string> {
  return {
    number: 'No.',
    tag: 'Tag',
    orderNo: 'Order No.',
    element: 'Element',
    assembly: 'Assembly',
    assemblyCode: 'Assembly code',
    mountedOnTag: 'Mounted on',
    mountedOnId: 'Mounted on ID',
    description: 'Description',
    supplierName: 'Supplied by',
    installedBy: 'Installed by',
    installedDate: 'Installed date',
    effectiveFrom: 'Effective from',
    area: 'Area / Unit',
    location: 'Installation location',
    manufacturer: 'Manufacturer',
    model: 'Model / Type',
    partNo: 'Part No.',
    sourceDocument: 'Source document',
    sourceRevision: 'Source revision',
    remarks: 'Remarks',
    ...specific[category],
    id: 'Equipment ID',
    version: 'Record version',
  };
}
export const pointHeaders = {
  ref: 'Instrument ref',
  code: 'Point code',
  tag: 'Point tag',
  description: 'Description',
  installedBy: 'Installed by',
  installedDate: 'Installed date',
  effectiveFrom: 'Effective from',
  pid: 'P&ID',
  note: 'Remarks',
  parent: 'Equipment ID',
  id: 'Point ID',
};
export function validateValue(field: ClientField, value: string) {
  if (!value) return;
  if (field.type === 'number' && !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value))
    throw new Error(field.name + ': expected a number');
  if (field.type === 'date' && !z.string().date().safeParse(value).success)
    throw new Error(field.name + ': expected a calendar date');
}
export type Scope = {
  cables?: string;
  q?: string;
  supplier?: string;
  support?: string;
  kind?: string;
};
export function inScope(
  item: EquipmentItem,
  scope: Scope,
  fields: ClientField[],
  counts?: import('./equipmentCables.js').CableCounts,
) {
  const count = counts?.[item.id];
  if (scope.cables === 'none' && count?.total) return false;
  if (scope.cables === 'review' && !count?.review) return false;
  const { q, supplier, support, kind } = scope;
  if (
    (supplier && supplier !== item.supplierName && supplier !== item.supplierId) ||
    (kind && kind !== item.equipmentType) ||
    (support && (support === 'none' ? !!item.mountedOnId : item.mountedOnId !== support))
  )
    return false;
  if (!q?.trim()) return true;
  const key = equipmentKey(q);
  return [
    ...Object.keys(headers(item.category))
      .filter((k) => !['version', 'id', 'mountedOnId'].includes(k))
      .map((k) => item[k as keyof EquipmentItem]),
    ...fields.filter((f) => f.active).map((f) => item.clientValues?.[f.id]),
  ].some((v) => equipmentKey(String(v ?? '')).includes(key));
}
export const importOptions = z.object({
  revision: revisionInput.optional(),
  supplierId: z.string().uuid().optional(),
  supplierName: z.string().trim().min(1).max(500).optional(),
  effectiveFrom: z.string().date().optional(),
  choices: z.record(z.string(), z.string().max(500)).default({}),
});
export type ImportOptions = z.infer<typeof importOptions>;
export type ReviewChoice = {
  key: string;
  label: string;
  options?: [string, string][];
  type?: 'date' | 'text' | 'check';
  value?: string;
};
export type ReviewRow = {
  row: number;
  tag: string;
  status: 'New' | 'Updated' | 'Unchanged' | 'Needs review' | 'Errors';
  changes: string[];
  choices: ReviewChoice[];
  id?: string;
};
export type ImportReview = {
  publication?: RevisionPreview;
  rows: ReviewRow[];
  messages: string[];
  token?: string;
  committed?: boolean;
};
