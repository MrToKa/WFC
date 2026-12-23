import { z } from 'zod';
import { endpointModelMatchObjectIdentitySchema } from './pathfinderEndpointBindings.js';
import { equipmentKey } from './equipment.js';
import type { Target } from './equipmentCables.js';
export const modelScope = z.object({
  modelVersionId: z.string().uuid(),
  selectionRevision: z.string(),
  contentFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
export type ModelScope = z.infer<typeof modelScope>;
export const modelObject = z.object({
  objectId: z.number().int().nonnegative().max(2147483647),
  name: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine((name) => !name.includes('\0')),
  objectIdentity: endpointModelMatchObjectIdentitySchema.optional(),
});
export type ModelObject = z.infer<typeof modelObject>;
const target = z.object({ componentId: z.string().uuid(), revision: z.string().length(64) });
export const modelCommand = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('scan'),
    scope: modelScope,
    groups: z
      .array(target.extend({ objects: z.array(modelObject).max(4096) }))
      .min(1)
      .max(256),
  }),
  target.extend({
    mode: z.literal('verify'),
    scope: modelScope,
    itemId: z.string().uuid().nullable(),
    object: modelObject,
    expected: z.string().nullable(),
  }),
]);
export type ModelCommand = z.infer<typeof modelCommand>;
export type ModelLink = {
  version: string;
  review?: boolean;
  itemId: string | null;
  objects: ModelObject[];
  verified: boolean;
  actor: string;
  at: string;
  current: boolean;
  reason?: string;
};
export type ModelGroup = {
  componentId: string;
  revision: string;
  items: Target[];
  names: string[];
  links: ModelLink[];
  point?: [number, number, number];
};
export type ModelInventory = {
  scope: ModelScope | null;
  groups: ModelGroup[];
  cables: { id: string; number: number; from: string | null; to: string | null }[];
};
export function modelNames(data: ModelInventory) {
  const source = new Map<string, { name: string; equipment: boolean; cable: boolean }>();
  function add(value: string | null, kind: 'equipment' | 'cable') {
    const name = value?.normalize('NFC').trim();
    if (!name) return;
    const key = equipmentKey(name);
    const entry = source.get(key) ?? { name, equipment: false, cable: false };
    entry[kind] = true;
    source.set(key, entry);
  }
  for (const c of data.cables) {
    add(c.from, 'cable');
    add(c.to, 'cable');
  }
  for (const group of data.groups) for (const name of group.names) add(name, 'equipment');
  return [...source.values()];
}
export function sameObject(a: ModelObject, b: ModelObject) {
  return (
    !!a.objectIdentity &&
    a.objectIdentity.guid === b.objectIdentity?.guid &&
    a.objectIdentity.sourceFile === b.objectIdentity.sourceFile
  );
}
export function groupObjects(
  groups: ModelGroup[],
  objects: (ModelObject & { matchedNames: string[] })[],
) {
  const index = new Map<string, ModelObject[]>();
  for (const { matchedNames, objectId, name: label, objectIdentity } of objects)
    for (const name of matchedNames) {
      const k = equipmentKey(name);
      if (!index.has(k)) index.set(k, []);
      index.get(k)!.push({ objectId, name: label, objectIdentity });
    }
  return groups.map(({ componentId, revision, names }) => ({
    componentId,
    revision,
    objects: [
      ...new Map(
        names.flatMap((name) => index.get(equipmentKey(name)) ?? []).map((o) => [o.objectId, o]),
      ).values(),
    ],
  }));
}
