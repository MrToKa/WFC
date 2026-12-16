import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrayComparison } from '@/api/trayDrawing';
import { TRAY_DRAWING_ALGORITHM } from '../../../shared/trayDrawing';
import { DEFAULT_DRAWING_MODES } from '../../../shared/pathfinderDrawingPolicy';
import { emptyRoutingControl } from '../../../shared/cableRoutingControl';
import { eligibility, simulate, validateComparison } from './traySimulation';

function fixtures() {
  const cables = Array.from({ length: 8 }, (_, index) => ({
    id: 'c' + index,
    cableId: index + 1,
    projectId: 'site',
    cableTypeId: 't' + (index === 6 ? 2 : 1),
    typeName: index === 6 ? 'Signal' : 'Supply',
    purpose: index === 6 ? 'Control' : 'Power',
    diameterMm: 20,
    fromLocation: index === 7 ? 'NW' : 'LS',
    toLocation: 'Plant',
    routing: index === 7 ? '/B002' : '/B001',
    designLength: 110 + index,
    autoCalculatedLength: 100 + index,
    installLength: null,
    pullDate: null,
    connectedFrom: null,
    connectedTo: null,
    tested: null,
    updatedAt: '2026-01-01',
  }));
  return ['B001', 'B002', 'B003'].map((id) => {
    const trayCables = cables.filter((c) => c.routing === '/' + id);
    return {
      routingRevision: '3',
      allowedPurposes: ['Power'],
      controls: Object.fromEntries(trayCables.map((c) => [c.id, emptyRoutingControl()])),
      drawing: {
        snapshot: {
          projectTrayId: id,
          projectId: 'site',
          catalogRevision: '1',
          drawingPolicyRevision: '2',
          drawingInputRevision: '3',
          categoryModes: { ...DEFAULT_DRAWING_MODES },
          purposeKey: 'LV',
          layoutAlgorithmVersion: TRAY_DRAWING_ALGORITHM,
        },
        override: { value: null },
        data: {
          tray: { id, name: id, projectId: 'site', widthMm: 600, heightMm: 200, purpose: 'LV' },
          project: {
            id: 'site',
            cableLayout: {
              cableSpacing: 1,
              power: { maxRows: 4, trefoil: false },
              minFreeSpacePercent: 10,
              maxFreeSpacePercent: null,
            },
          },
          materialTrays: [],
          cables,
          trayCables,
        },
      },
    } as unknown as TrayComparison;
  });
}
afterEach(() => vi.restoreAllMocks());

describe('Read-only tray comparison', () => {
  it('recomputes LS power cable placement on two trays without writing routes, lengths or network data', () => {
    const entries = fixtures().slice(0, 2);
    const original = JSON.stringify(entries);
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('Unexpected request'));
    const store = vi.spyOn(Storage.prototype, 'setItem');
    const before = simulate(entries, []);
    const ids = entries[0].drawing.data.trayCables
      .filter((c) => c.fromLocation === 'LS' && c.purpose === 'Power')
      .map((c) => c.id);
    expect(ids).toHaveLength(6);
    const after = simulate(entries, [{ from: 0, to: 1, ids }], 2);
    expect(after.map((r) => r.blocked)).toEqual([false, false]);
    expect(after[0].members.map((c) => c.id)).toEqual(['c6']);
    expect(after[1].members.map((c) => c.id)).toEqual([...ids, 'c7']);
    expect(new Set(after[1].layout.placements.map((p) => p.yPx)).size).toBe(2);
    expect(after[0].value.free!).toBeGreaterThan(before[0].value.free!);
    expect(after[1].value.free!).toBeLessThan(before[1].value.free!);
    expect(JSON.stringify(entries)).toBe(original);
    expect(request).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
  });
  it('moves two batches across three trays, preserving order and emptying the second tray', () => {
    const entries = fixtures();
    const moves = [
      { from: 0, to: 2, ids: ['c3', 'c1'] },
      { from: 1, to: 2, ids: ['c7'] },
    ];
    const results = simulate(entries, moves, 2);
    expect(results[2].members.map((c) => c.id)).toEqual(['c1', 'c3', 'c7']);
    expect(results[1].value.percent).toBe(100);
    expect(results.flatMap((r) => r.members.map((c) => c.id)).sort()).toEqual(
      entries[0].drawing.data.cables.map((c) => c.id),
    );
    expect(eligibility(entries, 0, 1, moves).get('c1')?.join(' ')).toMatch(/already moved/i);
    entries[2].drawing.data.tray.widthMm = 25;
    const narrow = simulate(entries, moves, 2)[2];
    expect(narrow.blocked).toBe(true);
    expect(narrow.value.status).toBe('Over capacity');
  });
  it('rejects shared routes, protected or forbidden cables, and duplicate moves', () => {
    const entries = fixtures();
    const move = { from: 0, to: 1, ids: ['c0'] };
    expect(() => simulate(entries, [move, move])).toThrow(/twice/);
    expect(() => simulate(entries, [{ ...move, ids: ['missing'] }])).toThrow();
    expect(() => simulate(entries, [{ ...move, ids: ['c6'] }])).toThrow(/does not permit/);
    entries[0].controls.c0.manualProtected = true;
    expect(() => simulate(entries, [move])).toThrow(/protected/);
    entries[0].controls.c0.manualProtected = false;
    const shared = entries[0].drawing.data.trayCables[0];
    shared.routing = '/B001/B002';
    entries[1].drawing.data.trayCables.push(shared);
    expect(() => simulate(entries, [move])).toThrow(/double count/);
  });
  it('rejects different projects, stale revisions, repeated trays and invalid memberships', () => {
    const entries = fixtures();
    const [a, b] = entries;
    for (const group of [[a], [a, a], [...entries, b], [a, { ...b, routingRevision: '4' }]])
      expect(() => validateComparison(group)).toThrow();
    for (const patch of [
      { projectId: 'other' },
      { drawingInputRevision: '9' },
      { catalogRevision: '0' },
      { drawingPolicyRevision: '1' },
    ]) {
      const target = fixtures()[1];
      Object.assign(target.drawing.snapshot, patch);
      expect(() => simulate([a, target], [])).toThrow();
    }
    b.drawing.data.trayCables.push(b.drawing.data.trayCables[0]);
    expect(() => validateComparison(entries)).toThrow(/membership/);
  });
});
