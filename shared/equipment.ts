import { z } from 'zod';
import { normalizeEndpointLocation } from './pathfinderEndpointBindings.js';

export const equipmentCategories = [
  'panels',
  'instruments',
  'consumers',
  'buttons',
  'others',
] as const;
export type EquipmentCategory = (typeof equipmentCategories)[number];
export const equipmentKey = normalizeEndpointLocation;

const text = (limit = 500) =>
  z
    .string()
    .trim()
    .max(limit)
    .refine((value) => !value.includes('\0'), 'Invalid character');
const required = text().refine((value) => value.length > 0, 'Required');
const optional = text().optional();
const decimal = z
  .string()
  .trim()
  .regex(/^(?:[+-]?(?:\d+(?:\.\d+)?|\.\d+))?$/, 'Enter a decimal number')
  .max(40)
  .optional();
const inputSchema = z.object({
  category: z.enum(equipmentCategories),
  tag: required,
  orderNo: required,
  supplierId: z.string().uuid(),
  archived: z.boolean().optional(),
  element: optional,
  description: text(4000).optional(),
  manufacturer: optional,
  model: optional,
  partNo: optional,
  area: optional,
  location: optional,
  sourceDocument: optional,
  sourceRevision: optional,
  remarks: text(4000).optional(),
  equipmentType: optional,
  function: optional,
  servedTag: optional,
  measuringPoint: optional,
  designation: optional,
  rangeFrom: decimal,
  rangeTo: decimal,
  unit: optional,
  pid: optional,
  supplyPanel: optional,
  supplyType: optional,
  voltage: decimal,
  power: decimal,
  ratedCurrent: decimal,
});

export type EquipmentInput = z.infer<typeof inputSchema>;
export interface EquipmentItem extends EquipmentInput {
  id: string;
  projectId: string;
  supplierName: string;
  number: number;
  version: number;
  archived: boolean;
}
export interface EquipmentSupplier {
  id: string;
  name: string;
  active: boolean;
}
export interface EquipmentChange {
  version: number;
  changedAt: string;
  changedBy: string;
  before: EquipmentItem | null;
  after: EquipmentItem;
}
export interface EquipmentConfirmation {
  id: string | null;
  version: number | null;
  element: string;
  confirmed: boolean;
}

export function parseEquipmentInput(raw: unknown): EquipmentInput {
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`${issue.path.join('.') || 'Equipment'}: ${issue.message}`);
  }
  // Keep optional fields sparse so clearing a field and submitting an untouched
  // blank form produce the same version snapshot.
  const result = parsed.data;
  for (const key of Object.keys(result) as (keyof EquipmentInput)[]) {
    if (result[key] === '' || result[key] === undefined) delete result[key];
  }
  return result;
}

const confirmationSchema = z.object({
  id: z.string().nullable(),
  version: z.number().int().positive().nullable(),
  element: required,
  confirmed: z.literal(true),
});

// The caller locks the matching active rows before checking the reviewed set.
// The submitted item always has a null key, including on edit and restore.
export function resolveEquipmentCollision(
  input: EquipmentInput,
  peers: EquipmentItem[],
  confirmations: unknown,
): EquipmentConfirmation[] | null {
  if (!peers.length)
    return confirmations == null || (Array.isArray(confirmations) && !confirmations.length)
      ? []
      : null;
  if (!Array.isArray(confirmations) || confirmations.length !== peers.length + 1) return null;
  const rows = z.array(confirmationSchema).safeParse(confirmations);
  if (!rows.success) return null;
  const expected = new Map<string | null, number | null>([[null, null]]);
  for (const peer of peers) {
    if (
      peer.archived ||
      equipmentKey(peer.tag) !== equipmentKey(input.tag) ||
      equipmentKey(peer.orderNo) !== equipmentKey(input.orderNo)
    )
      return null;
    expected.set(peer.id, peer.version);
  }
  const elements = new Set<string>();
  for (const row of rows.data) {
    const key = equipmentKey(row.element);
    if (expected.get(row.id) !== row.version || elements.has(key)) return null;
    expected.delete(row.id);
    elements.add(key);
  }
  return expected.size === 0 ? rows.data : null;
}
