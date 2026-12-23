import { z } from 'zod';
import type { EquipmentItem } from './equipment.js';
import type { ColumnConfig } from './equipmentExcel.js';
export const revisionTab = z.enum(['instruments', 'consumers']);
export const revisionInput = z.object({
  code: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^\x00-\x1f]+$/),
  date: z.string().date(),
  comment: z
    .string()
    .trim()
    .max(2000)
    .regex(/^[^\x00]*$/)
    .optional(),
  fileId: z.string().uuid().optional(),
});
export type RevisionInput = z.infer<typeof revisionInput>;
export type Revision = RevisionInput & {
  id: string;
  actor: string;
  at: string;
  fileName?: string;
  count: number;
};
export type Snapshot = { config: ColumnConfig; items: EquipmentItem[]; archived: string[] };
export type RevisionPreview = {
  current: Snapshot;
  previous?: Snapshot;
  latest?: Revision;
  token: string;
};
