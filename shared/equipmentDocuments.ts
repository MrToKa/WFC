import { z } from 'zod';
const uuid = z.string().uuid();
const field = (limit: number) =>
  z
    .string()
    .trim()
    .max(limit)
    .refine((v) => !v.includes('\0'));
export const documentSource = z.enum(['Documents', 'Files']);
export const assignDocuments = z
  .object({
    targets: z
      .array(z.object({ id: uuid, version: z.number().int().positive() }))
      .min(1)
      .max(1000),
    componentOf: uuid.optional(),
    source: documentSource,
    files: z
      .array(
        z
          .object({
            id: uuid,
            upload: z.string().regex(/^[a-f0-9]{64}$/),
            mode: z.enum(['Latest', 'Fixed version']),
          })
          .strict(),
      )
      .min(1)
      .max(50),
    type: field(100).refine(Boolean),
    sheet: field(100).default(''),
    revision: field(100).default(''),
    note: field(1000).default(''),
  })
  .strict();
export type Assignment = z.infer<typeof assignDocuments>;
export type Source = Assignment['source'];
export type DocumentChoice = {
  id: string;
  name: string;
  upload: string;
  number: number;
  current: boolean;
};
export type EquipmentDocument = {
  id: string;
  name: string;
  number: number;
  current: boolean;
  source: Source;
  mode: Assignment['files'][number]['mode'];
  type: string;
  sheet: string;
  revision: string;
  note: string;
};
