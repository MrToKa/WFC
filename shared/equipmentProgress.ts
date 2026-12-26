import { equipmentKey, pointsOf, type EquipmentItem, type Process } from './equipment.js';

export function isOwnInstaller(name?: string) {
  return /^(us|2jcp)$/i.test(name?.trim() ?? '');
}

type Work = { installedDate?: string | null; installedBy?: string };
export function completion(rows: Work[], asOf = '9999-12-31') {
  const dates = rows.flatMap((r) =>
    r.installedDate && r.installedDate <= asOf ? [r.installedDate] : [],
  );
  return {
    done: dates.length,
    total: rows.length,
    date: dates.length === rows.length ? dates.sort().at(-1) : undefined,
  };
}
export function processProgress(process?: Process, asOf?: string) {
  const points = pointsOf(process);
  return {
    physical: completion(points, asOf),
    ours: completion(
      points.filter((p) => isOwnInstaller(p.installedBy)),
      asOf,
    ),
  };
}
export function installationProgress(items: EquipmentItem[], asOf?: string) {
  const groups = new Map<string, EquipmentItem[]>();
  for (const item of items) {
    if (item.archived || !isOwnInstaller(item.installedBy)) continue;
    const key = item.assemblyId ?? item.id;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return completion(
    [...groups.values()].map((group) => ({ installedDate: completion(group, asOf).date })),
    asOf,
  );
}

// Replace the target's complete membership. A transfer that leaves a single
// member dissolves its source too, so both sides must be reviewed together.
export function planAssembly(items: EquipmentItem[], code: string, members: string[]) {
  const target = items.find(
    (i) => i.assemblyCode && equipmentKey(i.assemblyCode) === equipmentKey(code),
  );
  const ids = new Set(members);
  if (!code.trim() || ids.size !== members.length || ids.size === 1 || (!target && !ids.size))
    throw new Error('Choose a code and at least two members, or dissolve an existing assembly.');
  const sources = new Set<string>();
  for (const item of items) if (ids.has(item.id) && item.assemblyId) sources.add(item.assemblyId);
  if (target?.assemblyId) sources.add(target.assemblyId);
  const affected = items.filter(
    (i) => ids.has(i.id) || (i.assemblyId && sources.has(i.assemblyId)),
  );
  if (affected.filter((i) => ids.has(i.id)).length !== ids.size)
    throw new Error('Select active members from the same project and category.');
  const remaining = new Map<string, number>();
  for (const i of affected)
    if (i.assemblyId && !ids.has(i.id))
      remaining.set(i.assemblyId, (remaining.get(i.assemblyId) ?? 0) + 1);
  const after = affected.map((i) => {
    if (ids.has(i.id))
      return {
        ...i,
        assemblyId: target?.assemblyId ?? 'new',
        assemblyCode: target?.assemblyCode ?? code.trim(),
      };
    if (i.assemblyId === target?.assemblyId || (remaining.get(i.assemblyId!) ?? 0) < 2)
      return { ...i, assemblyId: undefined, assemblyCode: undefined };
    return i;
  });
  return { affected, after };
}
