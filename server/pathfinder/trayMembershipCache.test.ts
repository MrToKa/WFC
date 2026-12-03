// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { drawingRoutingContainsTray } from '../../shared/trayDrawingInputs.js';
import { TrayMembershipCache } from './trayMembershipCache.js';

type Cable = { id: string; routing: string | null; diameter: number };
const placement = (...cables: Cable[]) => new Map(cables.map(cable => [cable.id, cable]));
const empty = new Set<string>();

describe('job-scoped effective tray memberships', () => {
  it('reconciles changed, removed, and rolled-back routes while keeping earlier snapshots readable', () => {
    const cache = new TrayMembershipCache();
    const a = { id: 'a', routing: '/ T1 /t1/ T2 /', diameter: 10 };
    const b = { id: 'b', routing: '/t2', diameter: 12 };
    const first = placement(a, b), readFirst = cache.snapshot(first, empty, empty);
    const moved = { ...a, routing: '/T3' }, c = { id: 'c', routing: null, diameter: 4 };
    const next = placement(moved, c), readNext = cache.snapshot(next, empty, empty);
    const reverted = cache.snapshot(first, empty, empty);
    for (const [source, snapshot] of [[first, readFirst], [next, readNext], [first, reverted]] as const) {
      for (const name of ['', 't1', ' T2 ', '/T2', 'T3']) {
        expect(snapshot(name)).toEqual([...source.values()].filter(cable => drawingRoutingContainsTray(cable.routing, name)));
      }
    }
  });

  it('reads current cable facts and excludes only replaceable members of the active group', () => {
    const cache = new TrayMembershipCache(), group = new Set(['a', 'b']);
    const first = placement(...['a','b','c'].map(id => ({ id, routing: '/T1', diameter: 1 })));
    const readFirst = cache.snapshot(first, group, new Set(['a', 'c']));
    const resized = { id: 'b', routing: '/T1', diameter: 30 };
    const second = placement(first.get('a')!, resized, first.get('c')!);
    const readSecond = cache.snapshot(second, new Set(['c']), new Set(['a','c']));
    expect(readFirst('T1').map(cable => [cable.id,cable.diameter])).toEqual([['b',1],['c',1]]);
    expect(readSecond('T1')).toEqual([first.get('a'),resized]);
  });

  it('keeps exact membership when oversized input falls back outside the retained index', () => {
    const cache = new TrayMembershipCache();
    const small = placement({ id: 'a', routing: '/T1', diameter: 1 });
    const readSmall = cache.snapshot(small, empty, empty);
    const long = { id: 'a', routing: 'x'.repeat(2 * 1024 * 1024) + '/T2', diameter: 2 };
    const readBig = cache.snapshot(placement(long), empty, empty);
    expect(readBig('T2')).toEqual([long]);
    expect(readBig('T1')).toEqual([]);
    expect(readSmall('T1')).toEqual([small.get('a')]);
    expect(cache.snapshot(small, empty, empty)('T2')).toEqual([]);
  });
});
