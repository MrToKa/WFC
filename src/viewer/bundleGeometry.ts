import type { PathFinderCable } from '@/api/pathfinder';
import type { CanonicalPoint } from '../../viewer-runtime/protocol.mjs';

export function bundleLocations(cables: readonly PathFinderCable[]) {
  const locations = new Map<string, { key: string; name: string; cables: PathFinderCable[] }>();
  for (const cable of cables) {
    const seen = new Set<string>();
    for (const endpoint of [cable.fromLocation, cable.toLocation]) {
      const name = endpoint?.normalize('NFC').trim();
      if (!name) continue;
      const key = name.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const group = locations.get(key) ?? { key, name, cables: [] };
      group.cables.push(cable);
      locations.set(key, group);
    }
  }
  return [...locations.values()].sort((a, b) => b.cables.length - a.cables.length || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

type Span = [CanonicalPoint, CanonicalPoint, string];

export function bundleSegments(routes: { cableId: string; lines: CanonicalPoint[][] }[]) {
  const groups = new Map<string, { axis: number; intervals: Span[] }>();
  for (const { cableId, lines } of routes) for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      let a = line[i - 1], b = line[i];
      const delta = b.map((v, k) => v - a[k]);
      const axis = delta.reduce((best, v, k) => Math.abs(v) > Math.abs(delta[best]) ? k : best, 0);
      if (!delta[axis]) continue;
      if (b[axis] < a[axis]) [a, b] = [b, a];
      const slope = delta.map(v => v / delta[axis]);
      const intercept = a.map((v, k) => v - a[axis] * slope[k]);
      // Round floating-point noise well below the precision of the model.
      const key = [axis, ...slope.map(v => Math.round(v * 1e12)), ...intercept.map(v => Math.round(v * 1e8))].join('/');
      const group = groups.get(key) ?? { axis, intervals: [] };
      group.intervals.push([a, b, cableId]);
      groups.set(key, group);
    }
  }
  const points: CanonicalPoint[] = [], cableIds: string[][] = [];
  for (const { axis, intervals } of groups.values()) {
    const changes = intervals.flatMap(([a, b, id]) => [
      { point: a, id, delta: 1 }, { point: b, id, delta: -1 },
    ]).sort((a, b) => a.point[axis] - b.point[axis]);
    const active = new Map<string, number>();
    let previous = changes[0].point, lastMembership: string | null = null;
    for (let i = 0; i < changes.length;) {
      const point = changes[i].point;
      if (point[axis] > previous[axis]) {
        const ids = [...active.keys()].sort(), membership = JSON.stringify(ids);
        if (!ids.length) lastMembership = null;
        else if (membership === lastMembership) points[points.length - 1] = point;
        else { points.push(previous, point); cableIds.push(ids); lastMembership = membership; }
      }
      while (i < changes.length && changes[i].point[axis] === point[axis]) {
        const { id, delta } = changes[i++];
        const count = (active.get(id) ?? 0) + delta;
        if (count) active.set(id, count); else active.delete(id);
      }
      previous = point;
    }
  }
  return { points, cableIds };
}
