import { useState, useCallback, useLayoutEffect, type SetStateAction } from 'react';
import { z } from 'zod';
import type { Cable, Tray } from '@/api/client';
import type { TrayMeasurements } from '@/api/trays';
import { cableRoutingPresentation } from '@/components/pathfinder/CableRoutingValue';
import { obstacleTextParts } from '@/components/pathfinder/ObstacleModelLink';

export const cableFilters = [
  'All cables',
  'Needs review',
  'Unrouted',
  'Protected',
  'Manual',
  'With obstacles',
  'Missing locations',
] as const;
export const trayFilters = [
  'All trays',
  'Over capacity',
  'Below reserve',
  'Above target',
  'Within target',
  'No target',
  'No data',
  'Not verified',
] as const;
const stateSchema = z.object({
  page: z.number().int().positive(),
  size: z.number().int().min(1).max(500),
  query: z.string(),
  criteria: z.string(),
  quick: z.string(),
  selection: z.string().nullable(),
  sort: z.array(z.object({ id: z.string(), desc: z.boolean() })).max(30),
});
type State = z.infer<typeof stateSchema>;
type Sort = State['sort'];
export type GridView = State & {
  scope: string;
  count: number;
  selectedPage: number;
  change: (patch: Partial<State>) => void;
};
export function readStored<T>(key: string, schema: z.ZodType<T>, fallback: T, local = false): T {
  if (!key) return fallback;
  try {
    const result = schema.safeParse(
      JSON.parse((local ? localStorage : sessionStorage).getItem(key) ?? 'null'),
    );
    return result.success ? result.data : fallback;
  } catch {
    return fallback;
  }
}
export function saveStored(key: string, value: unknown, local = false) {
  if (!key) return;
  try {
    (local ? localStorage : sessionStorage).setItem(key, JSON.stringify(value));
  } catch {
    /* Preferences are optional in restricted browsers. */
  }
}

export function useEngineeringView(
  account: string | undefined,
  project: string | undefined,
  table: 'cables' | 'trays',
  size: number,
) {
  const scope =
    account && project ? '2jcp.grid.v1.' + JSON.stringify([account, project, table]) : '';
  const filters: readonly string[] = table === 'cables' ? cableFilters : trayFilters;
  const initial = () => {
    const state = readStored<State>(scope, stateSchema, {
      page: 1,
      size,
      query: '',
      criteria: 'all',
      quick: filters[0],
      selection: null,
      sort: [],
    });
    return { ...state, scope, quick: filters.includes(state.quick) ? state.quick : filters[0] };
  };
  const [view, setView] = useState(initial);
  if (scope !== view.scope) setView(initial());
  useLayoutEffect(() => saveStored(view.scope, view), [view]);
  const change = useCallback(
    (patch: Partial<State>) => setView((old) => ({ ...old, ...patch })),
    [],
  );
  const setPage = useCallback(
    (value: SetStateAction<number>) =>
      setView((old) => ({ ...old, page: typeof value === 'function' ? value(old.page) : value })),
    [],
  );
  return { view, change, setPage };
}

export function orderBy<T extends { id: string }>(
  rows: T[],
  sort: Sort,
  get: (row: T, id: string) => unknown = (row, id) =>
    Object.hasOwn(row, id) ? row[id as keyof T] : null,
) {
  if (!sort.length) return rows;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return [...rows].sort((a, b) => {
    for (const { id, desc } of sort) {
      const left = get(a, id),
        right = get(b, id);
      if (left == null || right == null) {
        if (left == null && right == null) continue;
        return left == null ? 1 : -1;
      }
      const diff =
        typeof left === 'number' && typeof right === 'number'
          ? left - right
          : collator.compare(String(left), String(right));
      if (diff) return desc ? -diff : diff;
    }
    return a.id.localeCompare(b.id);
  });
}
export function matchesCable(c: Cable, filter: string) {
  switch (filter) {
    case 'All cables':
      return true;
    case 'Missing locations':
      return !c.fromLocation?.trim() || !c.toLocation?.trim();
    case 'Unrouted':
      return !c.routing?.trim();
    case 'With obstacles':
      return obstacleTextParts(c.remarks ?? '', true).some((p) => p.dbId !== undefined);
    case 'Needs review':
      return (
        cableRoutingPresentation(c).tone === 'warning' ||
        !c.routing?.trim() ||
        !c.fromLocation?.trim() ||
        !c.toLocation?.trim() ||
        !!c.routingDiagnostics?.length
      );
    case 'Manual':
      return !!cableRoutingPresentation(c).control.manualRouting?.trim();
    case 'Protected': {
      const control = cableRoutingPresentation(c).control;
      return control.manualProtected || control.executionLocked;
    }
    default:
      return true;
  }
}

export function capacity(
  tray: Tray,
  percent: number | null | undefined,
  widths: TrayMeasurements[string] | undefined,
  min: number | null,
  max: number | null,
) {
  const width = tray.widthMm;
  if (!width || width <= 0 || !tray.heightMm || tray.heightMm <= 0)
    return { status: 'No data', reason: 'Check the tray width and height in Details.' };
  if (percent == null || !Number.isFinite(percent))
    return {
      status: 'Not verified',
      reason:
        tray.purpose?.trim().toLowerCase() === 'type a (pink color) for mv cables'
          ? 'Excluded from project free-space calculations.'
          : 'Check the drawing and cable data in Details.',
    };
  const free = widths?.freeWidthMm ?? (percent * width) / 100;
  const reduction = min === null ? null : Math.max(0, (width * (min - percent)) / 100);
  const status =
    free < 0
      ? 'Over capacity'
      : min !== null && percent < min
        ? 'Below reserve'
        : max !== null && percent > max
          ? 'Above target'
          : min === null && max === null
            ? 'No target'
            : 'Within target';
  return {
    status,
    free,
    occupied: widths?.occupiedWidthMm,
    deficit: Math.max(0, -free),
    reduction,
    percent,
  };
}
export type TrayCapacity = ReturnType<typeof capacity>;
export function pageOf(rows: { id: string }[], id: string | null, size: number) {
  if (!id) return 0;
  const index = rows.findIndex((row) => row.id === id);
  return index < 0 ? 0 : Math.floor(index / size) + 1;
}
