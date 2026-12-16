import { it, expect, describe } from 'vitest';
import type { TrayDrawingResponse } from '@/api/trayDrawing';
import { DEFAULT_DRAWING_MODES } from '../../../shared/pathfinderDrawingPolicy';
import { scenarioLayout } from './trayScenarioLayout';

function fixture(count = 6, purpose = 'Control', diameterMm = 20): TrayDrawingResponse {
  const trayCables = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    projectId: 'one',
    cableId: i + 1,
    purpose,
    diameterMm,
    fromLocation: 'LS',
    toLocation: 'B',
    routing: '/B001',
    designLength: 77,
  }));
  return {
    snapshot: { categoryModes: DEFAULT_DRAWING_MODES },
    data: {
      tray: {
        name: 'B001',
        projectId: 'one',
        widthMm: 600,
        heightMm: 200,
        purpose: 'Mixed',
        useTrefoilClamps: false,
      },
      project: { cableLayout: { cableSpacing: 1, control: { maxRows: 6 } } },
      trayCables,
      cables: trayCables,
      materialTrays: [],
    },
    override: { value: null },
  } as unknown as TrayDrawingResponse;
}
describe('Scenario placement', () => {
  it('uses the original drawing engine, limits custom ranges and never changes inputs', () => {
    const snapshot = fixture();
    snapshot.override.value = {
      useCustom: true,
      categories: {},
      customBundleRanges: { control: [{ id: 'one', min: 10, max: 22, maxRows: 5 }] },
    };
    const saved = JSON.stringify(snapshot);
    const full = scenarioLayout(snapshot, snapshot.data.trayCables);
    const limited = scenarioLayout(snapshot, snapshot.data.trayCables, 2);
    expect(limited.blocked).toBe(false);
    expect(limited.layout.placements).toHaveLength(6);
    expect(new Set(limited.layout.placements.map((p) => p.yPx)).size).toBe(2);
    expect(limited.measurement!.occupiedWidthMm).toBeGreaterThan(full.measurement!.occupiedWidthMm);
    expect(JSON.stringify(snapshot)).toBe(saved);
  });
  it('keeps signed width and flags physical overflow after capping rows', () => {
    const snapshot = fixture();
    snapshot.data.tray.widthMm = 50;
    const result = scenarioLayout(snapshot, snapshot.data.trayCables, 2);
    expect(result.blocked).toBe(true);
    expect(result.measurement?.freeWidthMm).toBeLessThan(0);
    expect(result.diagnostics.join(' ')).toMatch(/width/);
  });
  it('reports an empty source tray as completely free', () => {
    const result = scenarioLayout(fixture(), []);
    expect(result.measurement).toEqual({
      occupiedWidthMm: 0,
      freeWidthMm: 600,
      freeWidthPercent: 100,
    });
    expect(result.blocked).toBe(false);
  });
  it('blocks insufficient height even at positive nominal free width', () => {
    const snapshot = fixture(1);
    snapshot.data.tray.heightMm = 28;
    const result = scenarioLayout(snapshot, snapshot.data.trayCables);
    expect(result.blocked).toBe(true);
    expect(result.diagnostics.join(' ')).toMatch(/height/);
  });
  it('checks enabled clamp height and clearance inside the same clamp', () => {
    const snapshot = fixture(3, 'MV');
    snapshot.data.tray.useTrefoilClamps = true;
    expect(scenarioLayout(snapshot, snapshot.data.trayCables).blocked).toBe(false);
    snapshot.data.tray.heightMm = 80;
    const result = scenarioLayout(snapshot, snapshot.data.trayCables);
    expect(result.blocked).toBe(true);
    expect(result.diagnostics.join(' ')).toMatch(/clamp/);
  });
  it('rejects duplicate IDs, foreign cables, bad data and invalid row limits', () => {
    const snapshot = fixture(1);
    const [c] = snapshot.data.trayCables;
    for (const result of [
      scenarioLayout(snapshot, [c, c]),
      scenarioLayout(snapshot, [{ ...c, projectId: 'other' }]),
      scenarioLayout(snapshot, [c], 0),
      scenarioLayout(snapshot, [{ ...c, diameterMm: -1 }]),
    ]) {
      expect(result.blocked).toBe(true);
      expect(result.measurement).toBeNull();
      expect(result.diagnostics.length).toBeGreaterThan(0);
    }
  });
  it('flags a two-layer trefoil when a single row is required', () => {
    const snapshot = fixture(3, 'MV');
    snapshot.data.tray.useTrefoilClamps = true;
    const result = scenarioLayout(snapshot, snapshot.data.trayCables, 1);
    expect(result.blocked).toBe(true);
    expect(result.diagnostics.join(' ')).toMatch(/test limit/);
  });
  it('blocks unsupported clamp diameters without substituting a generic clamp', () => {
    const snapshot = fixture(3, 'MV', 9);
    snapshot.data.tray.useTrefoilClamps = true;
    const result = scenarioLayout(snapshot, snapshot.data.trayCables);
    expect(result.blocked).toBe(true);
    expect(result.diagnostics.join(' ')).toMatch(/No matching trefoil clamp/);
  });
  it('retains the configured spacing between ordinary cable columns', () => {
    const snapshot = fixture(4);
    snapshot.data.project.cableLayout.cableSpacing = 4;
    const result = scenarioLayout(snapshot, snapshot.data.trayCables, 2);
    expect(result.blocked).toBe(false);
    expect(result.measurement?.occupiedWidthMm).toBeCloseTo(44);
  });
});
