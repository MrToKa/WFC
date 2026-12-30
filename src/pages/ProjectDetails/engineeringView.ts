import { useState, useCallback, useLayoutEffect, type SetStateAction } from 'react';
import { locationStatuses } from '../../../shared/equipmentCables';
import { z } from 'zod';
import type { Cable } from '@/api/client';
import {
  capacity,
  classifyCable,
  cableMetrics,
  trayMetrics,
} from '../../../shared/projectOverview';
export { capacity };
import { cableRoutingPresentation } from '@/components/pathfinder/CableRoutingValue';
import { obstacleTextParts } from '@/components/pathfinder/ObstacleModelLink';

export const cableFilters = [
  'All cables',
  'Needs review',
  'Routed',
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
export const stateSchema = z.object({
  page: z.number().int().positive(),
  size: z.number().int().min(1).max(500),
  query: z.string(),
  criteria: z.string(),
  quick: z.string(),
  endpointStatus: z.union([z.literal(''), z.enum(locationStatuses)]).optional(),
  endpointSide: z.enum(['From', 'To', 'Either']).optional(),
  selection: z.string().nullable(),
  sort: z.array(z.object({ id: z.string(), desc: z.boolean() })).max(30),
});
type State = z.infer<typeof stateSchema>;
export function overviewFilter(tab: string, metric: string | null): Partial<State> | null {
  const labels: Record<string, string> | null =
    tab === 'cable-list' ? cableMetrics : tab === 'trays' ? trayMetrics : null;
  if (!metric || !labels || !Object.hasOwn(labels, metric)) return null;
  return {
    endpointStatus: '',
    quick: labels[metric],
    query: '',
    criteria: 'all',
    page: 1,
    selection: null,
  };
}
type Sort = State['sort'];
export type GridView<T = unknown> = State & {
  allRows?: T[];
  selectionEpoch?: number;
  restoreView?: (patch: Partial<State>) => void;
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
    return {
      ...state,
      scope,
      selectionEpoch: 0,
      quick: filters.includes(state.quick) ? state.quick : filters[0],
    };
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
  const restoreView = useCallback((patch: Partial<State>) => {
    setView((old) => ({
      ...old,
      ...patch,
      page: 1,
      selection: null,
      selectionEpoch: old.selectionEpoch + 1,
    }));
  }, []);
  return { view, change, setPage, restoreView };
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
  if (filter === 'With obstacles')
    return obstacleTextParts(c.remarks ?? '', true).some((p) => p.dbId !== undefined);
  if (filter === 'Manual') return !!cableRoutingPresentation(c).control.manualRouting?.trim();
  const key = (Object.keys(cableMetrics) as (keyof typeof cableMetrics)[]).find(
    (k) => cableMetrics[k] === filter,
  );
  return !key || key === 'all' || classifyCable(c)[key];
}

export type TrayCapacity = ReturnType<typeof capacity>;
export function pageOf(rows: { id: string }[], id: string | null, size: number) {
  if (!id) return 0;
  const index = rows.findIndex((row) => row.id === id);
  return index < 0 ? 0 : Math.floor(index / size) + 1;
}
