import { z } from 'zod';
import type { EquipmentItem } from './equipment.js';
export type Target = Pick<
  EquipmentItem,
  'id' | 'number' | 'category' | 'tag' | 'orderNo' | 'element' | 'description'
>;
export type End = 'From' | 'To';
export const locationStatuses = ['Recognized', 'Verified', 'Needs review', 'Unassigned'] as const;
export type LocationStatus = (typeof locationStatuses)[number];
export type EndLocation = {
  status: LocationStatus;
  reason: string;
  actor?: string;
  at?: string;
  modelId?: string;
  point?: [number, number, number];
};
export type Match = {
  location?: EndLocation;
  text: string;
  kind: 'Direct' | 'Shared tag' | 'Conflict' | 'Confirmed' | 'Unmatched' | 'Review';
  candidates: (Target & { basis: string })[];
  token: string;
  basis: string;
  confirmed?: Target;
  stale?: Target;
};
export type Connections = {
  id: string;
  From: Match;
  To: Match;
  related: (Target & { reason: string })[];
};
export type LinkedCable = Connections & {
  cableId: number;
  tag: string | null;
  typeName: string;
  routing: string | null;
  designLength: number | null;
  installLength: number | null;
  relation: string;
  reason: string;
  status: string;
  diagnostics: string[];
};
export type CableSection = {
  rows: LinkedCable[];
  choices: { id: string; label: string }[];
  locations: { id: string; name: string; linked: boolean }[];
  history: { actor: string; at: string; action: string }[];
};
const uuid = z.string().uuid();
export const cableAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('location'), itemId: uuid, locationId: uuid, remove: z.boolean() }),
  z.object({
    kind: z.literal('related'),
    itemId: uuid,
    cableId: uuid,
    reason: z
      .string()
      .trim()
      .max(500)
      .regex(/^[^\0]*$/),
    remove: z.boolean(),
  }),
  z.object({
    kind: z.literal('confirm'),
    itemId: uuid,
    cableId: uuid,
    end: z.enum(['From', 'To']),
    token: z.string().length(64),
    remove: z.boolean(),
  }),
]);
export type CableAction = z.infer<typeof cableAction>;
export type CableCounts = Record<string, { total: number; review: boolean }>;
