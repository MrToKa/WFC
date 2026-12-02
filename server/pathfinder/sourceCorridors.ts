import { SECONDARY_ROUTE_CODE } from '../../shared/pathfinderDirectSecondary.js';
import { isTrayOverflowDiagnostic, TRAY_CAPACITY_FITS, TRAY_FULL_OCCUPANCY_PERCENT } from '../../shared/pathfinderTrayCapacity.js';
import { isNativeRouteCode } from './jobContracts.js';

// Bound advisory planning work independently of the native engine's search.
export const SOURCE_CORRIDOR_LIMITS = Object.freeze({
  pathsPerKind: 64,
  routeTextBytes: 64 * 1024,
  routeCodes: 256,
  nativeTrials: 3,
});

/** Planning inputs only. Native trials must prove the entire route before it is selected. */
export type SourcePath = { codes: string[]; kind: 'fixed' | 'adopted' };
export type SourceCorridorPlan = {
  paths: SourcePath[];
  reversed: boolean;
  fitsRemainingCohort: (prefix: string[]) => boolean;
  projectedOccupancy?: (code: string) => number | null;
};
export type SourceCorridor = { prefix: string[]; adopted: number };

export function countSourceLocations(endpoints: Iterable<readonly [string, string]>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [from, to] of endpoints) {
    if (from) counts.set(from, (counts.get(from) ?? 0) + 1);
    if (to && to !== from) counts.set(to, (counts.get(to) ?? 0) + 1);
  }
  return counts;
}

export const leadsFromTo = (from: string, to: string, counts: Map<string, number>): boolean =>
  (counts.get(to) ?? 0) > (counts.get(from) ?? 0);

export const fitsSourceCorridor = (tray: { status: string; occupancyPercent?: number | null; diagnosticCodes?: string[] }): boolean =>
  tray.status === TRAY_CAPACITY_FITS && typeof tray.occupancyPercent === 'number' && tray.occupancyPercent <= TRAY_FULL_OCCUPANCY_PERCENT
  && !tray.diagnosticCodes?.some(isTrayOverflowDiagnostic);
/** Only the unambiguous prefix can guide a new cable if an older route revisits a tray. */
export function sourceRoutePrefix(value: string | string[] | null, reversed: boolean): string[] {
  if (typeof value === 'string' && Buffer.byteLength(value) > SOURCE_CORRIDOR_LIMITS.routeTextBytes) return [];
  const parts = Array.isArray(value) ? value : value?.split('/') ?? [];
  const codes = parts.map(code => code.trim()).filter(Boolean)
    .map(code => '/' + code.replace(/^\/+/, '').toUpperCase());
  if (codes[0] === SECONDARY_ROUTE_CODE) codes.shift();
  if (codes.at(-1) === SECONDARY_ROUTE_CODE) codes.pop();
  if (codes.length > SOURCE_CORRIDOR_LIMITS.routeCodes || codes.some(code => !isNativeRouteCode(code) || code === SECONDARY_ROUTE_CODE)) return [];
  if (reversed) codes.reverse();
  const visited = new Set<string>();
  for (const code of codes) {
    if (visited.has(code)) break;
    visited.add(code);
  }
  return [...visited];
}

export function sharedPrefixLength(left: string[], right: string[]): number {
  let length = 0;
  while (length < left.length && length < right.length && left[length] === right[length]) length++;
  return length;
}

/** Maximise the prefix shared with every guide first, then with the remaining branches. */
export function compareSharedPrefixes(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export const followsSourceCorridor = (codes: string[], prefix: string[]): boolean =>
  prefix.length <= codes.length && prefix.every((code, index) => code === codes[index]);

/** A reconvergence may appear on more than one fixed path. Preserve each ordered
 * prefix instead of merging their codes or assigning a single parent to the tray. */
export function sourceCorridors(plan: SourceCorridorPlan, baseline: string[]): SourceCorridor[] {
  let firstFixed: SourceCorridor[] = [], firstAdopted: SourceCorridor[] = [];
  for (let index = baseline.length - 1; index >= 0; index--) {
    const anchor = baseline[index];
    const fixed = new Map<string, SourceCorridor>(), adopted = new Map<string, SourceCorridor>();
    for (const path of plan.paths) {
      const at = path.codes.indexOf(anchor);
      if (at < 0) continue;
      const prefix = path.codes.slice(0, at + 1);
      const key = prefix.join(''), map = path.kind === 'fixed' ? fixed : adopted;
      const count = map.get(key)?.adopted ?? 0;
      map.set(key, { prefix, adopted: path.kind === 'fixed' ? 0 : count + 1 });
    }
    for (const [key, corridor] of fixed) corridor.adopted = adopted.get(key)?.adopted ?? 0;
    if (fixed.size > 1) return [...fixed.values()];
    if (!firstFixed.length && fixed.size) firstFixed = [...fixed.values()];
    if (!firstAdopted.length && adopted.size) firstAdopted = [...adopted.values()];
  }
  return firstFixed.length ? firstFixed : firstAdopted;
}

/** Preserve the approved prefix and the shared continuation in the trial. A
 * returned route may still use another feeder, so inspect its order afterwards. */
export function sourceCorridorExclusions(baseline: string[], prefix: string[], options: SourceCorridor[]): string[] {
  const anchor = baseline.indexOf(prefix.at(-1)!);
  if (anchor < 0) return [];
  const retained = new Set([...prefix, ...baseline.slice(anchor)]);
  return [...baseline.slice(0, anchor), ...options.flatMap(option => option.prefix.slice(0, -1))]
    .filter(code => !retained.has(code));
}
