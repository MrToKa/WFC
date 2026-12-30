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
const installer = required;
const date = z
  .string()
  .date()
  .refine((v) => !v.startsWith('0000-'));
const point = z.object({
  id: z.string().uuid(),
  code: required,
  tag: optional,
  description: text(4000).optional(),
  effectiveFrom: date.optional(),
  installedBy: installer,
  installedDate: date.optional(),
  pid: optional,
  note: text(4000).optional(),
  version: z.number().int().positive().optional(),
});
export type ProcessPoint = z.infer<typeof point>;
const process = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }).strict(),
  z.object({ status: z.literal('na'), reason: required }).strict(),
  z.object({ status: z.literal('required'), points: z.array(point).min(1) }).strict(),
]);
export type Process = z.infer<typeof process>;
export function pointsOf(value?: Process) {
  return value?.status === 'required' ? value.points : [];
}
export const assemblyRequest = z.object({
  category: z.enum(equipmentCategories),
  code: required,
  effective: date,
  members: z.array(z.string().uuid()),
  reviewed: z.array(z.object({ id: z.string().uuid(), version: z.number().int().positive() })),
});
export type AssemblyRequest = z.infer<typeof assemblyRequest>;
export const mountDecision = z.enum(['keep', 'clear', 'correct']);
export type MountDecision = z.infer<typeof mountDecision>;
export const rackAssignment = z.object({
  rackId: z.string().uuid(),
  version: z.number().int().positive(),
  changes: z
    .array(
      z.object({
        id: z.string().uuid(),
        version: z.number().int().positive(),
        attach: z.boolean(),
        decision: mountDecision.optional(),
        installedDate: date.nullable().optional(),
      }),
    )
    .min(1)
    .refine(
      (rows) => new Set(rows.map((i) => i.id.toLowerCase())).size === rows.length,
      'Review each instrument only once.',
    ),
});
export type RackAssignment = z.infer<typeof rackAssignment>;
export type MountOption = Pick<
  EquipmentItem,
  | 'id'
  | 'number'
  | 'tag'
  | 'category'
  | 'description'
  | 'mountedOnId'
  | 'installedDate'
  | 'archived'
>;
export function isRack(item: EquipmentItem) {
  return (
    item.category === 'others' && item.equipmentType?.trim().toLowerCase() === 'instrument rack'
  );
}
export function rackInstruments<T extends MountOption>(items: T[], rackId: string) {
  return items.filter(
    (i) => !i.archived && i.category === 'instruments' && i.mountedOnId === rackId,
  );
}
const inputSchema = z.object({
  clientValues: z.record(z.string().uuid(), text(4000)).optional(),
  listRevision: optional,
  revision: optional,
  mountedOnId: z.string().uuid().nullable().optional(),
  category: z.enum(equipmentCategories),
  effectiveFrom: date.optional(),
  installedBy: installer.optional(),
  installedDate: date.nullable().optional(),
  process: process.optional(),
  tag: required,
  orderNo: required,
  supplierId: z.string().uuid().optional(),
  supplierName: required.optional(),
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
  mountedOnTag?: string;
  assemblyId?: string;
  assemblyCode?: string;
  assemblyEffective?: string;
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
  own?: boolean;
}
export interface EquipmentChange {
  source?: 'Excel' | 'WFC';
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
  if (result.process && result.category !== 'instruments')
    throw new Error('Only instruments have process connections.');
  const points = pointsOf(result.process);
  if (
    new Set(points.map((p) => equipmentKey(p.code))).size !== points.length ||
    new Set(points.map((p) => p.id)).size !== points.length
  )
    throw new Error('Each point needs a distinct code and ID.');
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
