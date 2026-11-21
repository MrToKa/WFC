import { describe, expect, it, vi } from 'vitest';
import { computeTrayDrawing, parseTrayDrawingLayout, replayTrayDrawing, classifyDrawingCategory, defaultCategoryLayoutConfig,
  determineCableDiameterGroup, type DrawingCable, type TrayDrawingInput, type CategoryKey, type CategoryModes } from './index.js';
import { createRecordingCanvas, validateDrawingCommands } from './recording.js';

const cable = (id: number, purpose: string, diameterMm = 20): DrawingCable => ({ id: `cable-${id}`, cableId: id, purpose, diameterMm, fromLocation: 'A', toLocation: 'B' });
const modes = (value: Partial<CategoryModes> = {}): CategoryModes => ({ mv: 'use-default', power: 'use-default', vfd: 'use-default', control: 'use-default', ...value });
function input(cables: DrawingCable[], categoryModes = modes(), options: Partial<TrayDrawingInput> = {}): TrayDrawingInput {
  const cableBundles: NonNullable<TrayDrawingInput['cableBundles']> = {};
  for (const item of cables) {
    const category = classifyDrawingCategory(item.purpose)!;
    const key = determineCableDiameterGroup(item.diameterMm);
    ((cableBundles[category] ??= {})[key] ??= []).push(item);
  }
  return { tray: { name: 'Synthetic tray', widthMm: 600, heightMm: 150 }, cablesOnTray: cables, cableBundles, canvasScale: 1, spacingMm: 1,
    layoutConfig: defaultCategoryLayoutConfig(1), options: { categoryModes }, ...options };
}
const byId = (result: ReturnType<typeof computeTrayDrawing>, id: number) => result.placements.find(placement => placement.cableId === `cable-${id}`)!;
function dividers(result: ReturnType<typeof computeTrayDrawing>) {
  let width = 1;
  return result.commands.filter(command => {
    if (command.op === 'set' && command.key === 'lineWidth') width = command.value as number;
    return command.op === 'lineTo' && width === 2;
  });
}

describe('shared pure tray placement', () => {
  it('packs an exact endpoint pair together in existing equal-diameter slots, including reversed routes', () => {
    const items = ['/R/S/', '/R/T/', '/S/R/', '/R/S/', '/R/S/'].map((routing, i) => ({
      ...cable(i + 1, 'Control'), routing, cableTypeId: i === 3 ? 'other' : 'type',
      fromLocation: i === 2 ? 'B' : i === 4 ? null : 'A', toLocation: i === 2 ? 'A' : 'B',
    }));
    const result = computeTrayDrawing(input(items));
    const baseline = computeTrayDrawing(input(items.map(item => ({ ...item, routing: null }))));
    expect(result.placements.map(p => p.displayNumber)).toEqual([1, 3, 2, 4, 5]);
    expect(result.placements.map(p => [p.xPx, p.yPx])).toEqual(baseline.placements.map(p => [p.xPx, p.yPx]));
    expect(result.summary!.occupiedWidthWithoutBundleSpacingMm).toBe(baseline.summary!.occupiedWidthWithoutBundleSpacingMm);
  });
  it('keeps interleaved phase triplets on distinct routes in separate clamps', () => {
    const layoutConfig = defaultCategoryLayoutConfig(1);
    layoutConfig.power.trefoil = true;
    layoutConfig.power.applyPhaseRotation = true;
    const cables = Array.from({ length: 6 }, (_, i) => ({
      ...cable(i + 1, 'Power'), cableTypeId: 'type', routing: i % 2 ? '/R/T/' : '/R/S/',
    }));
    const result = computeTrayDrawing(input(cables, modes(), { layoutConfig }));
    expect(result.summary!.trefoilClamps?.map(group => group.cables.map(c => c.cableId))).toEqual([[1, 3, 5], [2, 4, 6]]);
  });
  it.each(['wfc-tray-placement-v2', 'wfc-tray-placement-v3'])('can replay saved layouts produced by %s', version => {
    const layout = computeTrayDrawing(input([cable(1, 'Control')]));
    expect(layout.algorithmVersion).toBe('wfc-tray-placement-v4');
    expect(parseTrayDrawingLayout({ ...layout, algorithmVersion: version }).algorithmVersion).toBe(version);
  });
  it('places every arbitrary purpose using its real diameter without electrical packing or metadata changes', () => {
    const cables = [cable(1, 'Power', 20), cable(2, 'Control', 12), cable(3, 'Plastic tubing', 6), cable(4, 'Instrumentation', 10)];
    const request = input(cables);
    const before = JSON.stringify(request);
    const result = computeTrayDrawing(request);
    expect(new Set(result.placements.map(value => value.cableId))).toEqual(new Set(cables.map(value => value.id)));
    expect(result.placements).toHaveLength(cables.length);
    expect(byId(result, 3)).toMatchObject({ category: 'generic', purposeKey: 'Plastic tubing', side: 'right', radiusPx: 3 });
    expect(byId(result, 4)).toMatchObject({ category: 'generic', purposeKey: 'Instrumentation', radiusPx: 5 });
    expect(result.summary!.occupiedWidthWithBundleSpacingMm).toBeGreaterThan(computeTrayDrawing(input(cables.slice(0, 2))).summary!.occupiedWidthWithBundleSpacingMm);
    expect(result.summary!.trefoilClamps).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(JSON.stringify(request)).toBe(before);
  });
  it('applies exact normalized purpose overrides before legacy family modes, including distinct generic purposes', () => {
    const cables = [cable(1, 'Power'), cable(2, 'UPS power'), cable(3, ' Plastic tubing ', 6), cable(4, 'plastic tubing', 6), cable(5, 'Cafe\u0301', 6)];
    const request = input(cables, modes({ power: 'right' }));
    request.options!.purposeModes = { Power: 'left', 'UPS power': 'use-default', 'Plastic tubing': 'left', 'plastic tubing': 'right', 'Caf\u00e9': 'left' };
    const result = computeTrayDrawing(request);
    expect(byId(result, 1).side).toBe('left');
    expect(byId(result, 2).side).toBe('left'); // Explicit default restores the family's native side.
    expect(byId(result, 3)).toMatchObject({ purposeKey: 'Plastic tubing', side: 'left' });
    expect(byId(result, 4)).toMatchObject({ purposeKey: 'plastic tubing', side: 'right' });
    expect(byId(result, 5)).toMatchObject({ purposeKey: 'Caf\u00e9', side: 'left' });
    expect(result.placements).toHaveLength(5);
  });
  it('keeps ordinary object-property names as valid business purposes', () => {
    const result = computeTrayDrawing(input([cable(1, 'toString', 6), cable(2, 'constructor', 6), cable(3, '__proto__', 6)]));
    expect(result.placements).toHaveLength(3);
    expect(result.placements.every(value => value.side === 'right')).toBe(true);
  });
  it('preserves explicit own-key side overrides for prototype-looking purpose names', () => {
    const request = input([cable(1, '__proto__', 6), cable(2, 'constructor', 6), cable(3, 'toString', 6)]);
    request.options!.purposeModes = JSON.parse('{"__proto__":"left","constructor":"left","toString":"right"}');
    const result = computeTrayDrawing(request);
    expect(byId(result, 1)).toMatchObject({ purposeKey: '__proto__', side: 'left' });
    expect(byId(result, 2)).toMatchObject({ purposeKey: 'constructor', side: 'left' });
    expect(byId(result, 3)).toMatchObject({ purposeKey: 'toString', side: 'right' });
  });
  it('retains signed database ordering IDs while producing positive schedule display numbers', () => {
    const result = computeTrayDrawing(input([cable(7, 'Power'), cable(-2, 'Power')]));
    expect(byId(result, -2).displayNumber).toBe(1);
    expect(byId(result, 7).displayNumber).toBe(2);
    expect(result.placements.map(value => value.cableId)).toEqual(['cable-7', 'cable--2']);
    expect(result.placements.every(value => value.displayNumber > 0)).toBe(true);
  });
  for (let mask = 0; mask < 16; mask++) {
    it(`preserves whole-input default sides for category mask ${mask}`, () => {
      const categories: CategoryKey[] = ['mv', 'power', 'vfd', 'control'];
      const cables = categories.flatMap((purpose, index) => mask & 1 << index ? [cable(index + 1, purpose)] : []);
      const result = computeTrayDrawing(input(cables));
      expect(result.placements).toHaveLength(cables.length);
      const hasMv = Boolean(mask & 1), hasPower = Boolean(mask & 2);
      for (const item of cables) {
        const category = classifyDrawingCategory(item.purpose);
        const expected = category === 'mv' ? 'left' : category === 'power' ? hasMv ? 'right' : 'left' : category === 'vfd' ? hasMv || hasPower ? 'right' : 'left' : 'right';
        expect(result.placements.find(value => value.cableId === item.id)?.side).toBe(expected);
      }
      const occupied = new Set(result.placements.map(value => value.side));
      expect(dividers(result)).toHaveLength(occupied.size === 2 ? 1 : 0);
      expect(result.commands.some(command => command.op === 'fillText' && command.args[0] === 'Too many cable types on the tray!')).toBe(false);
    });
  }
  it('freezes defaults before overriding MV rather than recalculating remaining cable defaults', () => {
    const result = computeTrayDrawing(input([cable(1, 'MV'), cable(2, 'Power'), cable(3, 'VFD')], modes({ mv: 'right' })));
    expect(result.placements.map(value => value.side)).toEqual(['right', 'right', 'right']);
    expect(dividers(result)).toHaveLength(0);
  });
  it.each(['left', 'right'] as const)('jointly packs compatible mixed categories on %s using full input order', side => {
    const config = defaultCategoryLayoutConfig(1); config.control.trefoil = true; // Ignored by the retained Control family.
    const result = computeTrayDrawing(input([cable(1, 'Control'), cable(2, 'Power'), cable(3, 'Control'), cable(4, 'Power')], modes({ power: side, control: side }), { layoutConfig: config }));
    expect(byId(result, 1).xPx).toBe(byId(result, 2).xPx);
    expect(Math.abs(byId(result, 1).yPx - byId(result, 2).yPx)).toBe(21);
    expect(byId(result, 3).xPx).toBe(byId(result, 4).xPx);
    expect(Math.abs(byId(result, 1).xPx - byId(result, 3).xPx)).toBe(21);
    expect(result.placements.map(value => value.category)).toEqual(['control', 'power', 'control', 'power']);
    expect(dividers(result)).toHaveLength(0);
  });
  it('does not pool hexadecimal, destination-grouped or vertical families merely because settings match', () => {
    const result = computeTrayDrawing(input([cable(1, 'Power', 42), cable(2, 'Control', 42), cable(3, 'VFD', 42)], modes({ power: 'right', control: 'right', vfd: 'right' })));
    expect(new Set(result.placements.map(value => value.xPx)).size).toBe(3);
  });
  it('does not pool different row overrides even when the other settings match', () => {
    const config = defaultCategoryLayoutConfig(1); config.power.bundleMaxRowsByKey = { '15.1-21': 1 };
    const result = computeTrayDrawing(input([cable(1, 'Power'), cable(2, 'Control')], modes({ power: 'left', control: 'left' }), { layoutConfig: config }));
    expect(byId(result, 1).xPx).not.toBe(byId(result, 2).xPx);
  });
  it('keeps MV grounding in a separate right default family and includes it in explicit MV override', () => {
    const cables = [cable(1, 'MV'), cable(2, 'Grounding'), cable(3, 'Power'), cable(4, 'Control')];
    const result = computeTrayDrawing(input(cables));
    expect(byId(result, 1).side).toBe('left'); expect(byId(result, 2).side).toBe('right');
    const ordered = result.placements.filter(p => p.side === 'right').sort((a, b) => a.xPx - b.xPx);
    for (let index = 1; index < ordered.length; index++) expect(ordered[index].xPx - ordered[index].radiusPx).toBeGreaterThanOrEqual(ordered[index - 1].xPx + ordered[index - 1].radiusPx);
    const moved = computeTrayDrawing(input(cables, modes({ mv: 'left' })));
    expect(byId(moved, 2).side).toBe('left'); expect(moved.summary?.trefoilClamps).toHaveLength(0);
  });
  it('reserves a partial right VFD column before a second incompatible profile', () => {
    const result = computeTrayDrawing(input([cable(1, 'MV', 8), cable(2, 'VFD', 20), cable(3, 'Control', 20)]));
    const vfd = byId(result, 2), control = byId(result, 3);
    expect(control.xPx + control.radiusPx).toBeLessThanOrEqual(vfd.xPx - vfd.radiusPx - 1);
  });
  it('excludes the central free gap from both occupancy measures', () => {
    const result = computeTrayDrawing(input([cable(1, 'Power'), cable(2, 'Control')]));
    expect(result.summary?.occupiedWidthWithBundleSpacingMm).toBe(40);
    expect(result.summary?.occupiedWidthWithoutBundleSpacingMm).toBe(40);
    expect(result.summary?.centralFreeGapMm).toBe(558);
    expect(dividers(result)).toHaveLength(1);
  });
  it('reports actual side overlap and cannot draw a divider over occupied cable envelopes', () => {
    const result = computeTrayDrawing(input([cable(1, 'Power'), cable(2, 'Control')], modes(), { tray: { name: 'Narrow', widthMm: 30, heightMm: 100 } }));
    expect(result.diagnostics.map(d => d.code)).toContain('DRAWING_OVERFLOW');
    expect(result.diagnostics.map(d => d.code)).toContain('DIVIDER_GAP_UNAVAILABLE');
    expect(dividers(result)).toHaveLength(0);
    expect(result.summary?.overflowMm).toBeGreaterThan(0);
  });
  it.each([false, true])('checks the selected clamp height only when clamps are installed: %s', useTrefoilClamps => {
    const layoutConfig = defaultCategoryLayoutConfig(1);
    layoutConfig.mv.trefoil = true;
    const result = computeTrayDrawing(input([cable(1, 'MV'), cable(2, 'MV'), cable(3, 'MV')], modes(), {
      tray: { name: 'MV tray', widthMm: 400, heightMm: 100 }, layoutConfig,
      options: { categoryModes: modes(), rungHeightMm: 15, useTrefoilClamps },
    }));
    // Catalogue recommendations remain available for both settings; only an installed
    // clamp adds its 92 mm envelope to the tray's 85 mm useful-height checks.
    expect(result.summary?.trefoilClamps).toHaveLength(1);
    expect(result.summary?.trefoilClamps?.[0].clamp).toMatchObject({ model: 'VRT+00', heightMm: 92 });
    expect(result.placements).toHaveLength(3);
    expect(result.diagnostics.some(d => d.code === 'CLAMP_HEIGHT_OVERFLOW')).toBe(useTrefoilClamps);
    expect(result.diagnostics.map(d => d.code)).not.toContain('DRAWING_HEIGHT_OVERFLOW');
  });
  it('still checks actual trefoil cable height when clamps are disabled', () => {
    const layoutConfig = defaultCategoryLayoutConfig(1);
    layoutConfig.mv.trefoil = true;
    const result = computeTrayDrawing(input([cable(1, 'MV'), cable(2, 'MV'), cable(3, 'MV')], modes(), {
      tray: { name: 'Shallow MV tray', widthMm: 400, heightMm: 30 }, layoutConfig,
      options: { categoryModes: modes(), rungHeightMm: 15, useTrefoilClamps: false },
    }));
    expect(result.diagnostics.map(d => d.code)).toContain('DRAWING_HEIGHT_OVERFLOW');
    expect(result.diagnostics.map(d => d.code)).not.toContain('CLAMP_HEIGHT_OVERFLOW');
  });
  it('keeps custom inclusive bounds distinct from rounded legacy labels', () => {
    const cables = [cable(1, 'Power', 8.05), cable(2, 'Control', 8.05)];
    const source = input(cables, modes({ control: 'left' }));
    source.options!.customRanges = { control: [{ id: 'custom', min: 8.1, max: 15 }] };
    expect(() => computeTrayDrawing(source)).toThrow('DRAWING_BUNDLE_RANGE_MISMATCH');
  });
  it('honors custom range maxRows without requiring a second row-override map', () => {
    const source = input([cable(1, 'Power'), cable(2, 'Power'), cable(3, 'Power')]);
    source.cableBundles = { power: { '19-21': source.cablesOnTray } };
    source.options!.customRanges = { power: [{ id: 'custom', min: 19, max: 21, maxRows: 1 }] };
    const result = computeTrayDrawing(source);
    expect(new Set(result.placements.map(p => p.yPx)).size).toBe(1);
  });
  it('does not synthesize a grounding conductor from tray weight settings', () => {
    expect(computeTrayDrawing(input([])).placements).toHaveLength(0);
  });
  it('is deterministic and pure across repeated server/browser DTO roundtrips', () => {
    const source = input([cable(1, 'Power'), cable(2, 'Control')]); const before = JSON.stringify(source);
    const first = computeTrayDrawing(source), second = computeTrayDrawing(JSON.parse(before));
    expect(second).toEqual(first); expect(JSON.stringify(source)).toBe(before);
    const target = createRecordingCanvas(); replayTrayDrawing(target.canvas, JSON.parse(JSON.stringify(first)));
    expect(target.commands).toEqual(first.commands); expect(target.canvas.width).toBe(first.widthPx);
  });
});

describe('drawing DTO and bounded execution guards', () => {
  it('checks the bounded recorder deadline without waiting or mutating runtime state', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(100);
    try { const recorder = createRecordingCanvas(); now.mockReturnValue(5101); expect(() => recorder.context.beginPath()).toThrow('DRAWING_COMPUTE_DEADLINE'); }
    finally { now.mockRestore(); }
  });
  it.each([NaN, Infinity, -Infinity])('rejects nonfinite scale %s before placement', value => expect(() => computeTrayDrawing({ ...input([]), canvasScale: value })).toThrow());
  it('rejects duplicate, missing, moved and category-mismatched cable membership', () => {
    const source = input([cable(1, 'Power')]);
    expect(() => computeTrayDrawing({ ...source, cablesOnTray: [...source.cablesOnTray, ...source.cablesOnTray] })).toThrow('DRAWING_DUPLICATE_CABLE');
    expect(() => computeTrayDrawing({ ...source, cableBundles: {} })).toThrow('DRAWING_MEMBERSHIP_MISMATCH');
    expect(() => computeTrayDrawing({ ...source, cableBundles: { power: { '15.1-21': [{ ...source.cablesOnTray[0], fromLocation: 'moved' }] } } })).toThrow('DRAWING_MEMBERSHIP_MISMATCH');
    expect(() => computeTrayDrawing({ ...source, cableBundles: { control: { '15.1-21': source.cablesOnTray } } })).toThrow('DRAWING_CATEGORY_MISMATCH');
  });
  it('rejects unknown bundle labels, overlapping ranges, unbounded config and canvas output', () => {
    const source = input([cable(1, 'Power')]);
    expect(() => computeTrayDrawing({ ...source, cableBundles: { power: { pretend: source.cablesOnTray } } })).toThrow('DRAWING_BUNDLE_RANGE_UNKNOWN');
    expect(() => computeTrayDrawing({ ...source, options: { customRanges: { power: [{ id: 'a', min: 1, max: 10 }, { id: 'b', min: 10, max: 20 }] } } })).toThrow('DRAWING_CUSTOM_RANGE_OVERLAP');
    const config = defaultCategoryLayoutConfig(); config.power.maxRows = 1001;
    expect(() => computeTrayDrawing({ ...source, layoutConfig: config })).toThrow();
    expect(() => computeTrayDrawing({ ...source, tray: { name: 'Huge', widthMm: 100000, heightMm: 100000 } })).toThrow();
  });
  it('retains missing diameter fallback with an explicit diagnostic and missing dimensions state', () => {
    const result = computeTrayDrawing(input([cable(1, 'Power', 0)]));
    expect(result.diagnostics[0].code).toBe('CABLE_DIAMETER_DEFAULTED'); expect(result.placements[0].radiusPx).toBe(0.5);
    const missing = computeTrayDrawing(input([], modes(), { tray: { name: 'Missing', widthMm: null, heightMm: null } }));
    expect(missing.summary).toBeNull(); expect(missing.diagnostics[0].code).toBe('TRAY_DIMENSIONS_REQUIRED');
  });
  it('rejects unknown layout versions, nonfinite placements, arbitrary canvas ops/properties and unbalanced context', () => {
    const source = computeTrayDrawing(input([]));
    for (const change of [{ schemaVersion: 'legacy' }, { algorithmVersion: 'legacy' }, { commands: [{ op: 'drawImage', args: ['https://example.invalid'] }] }, { commands: [{ op: 'set', key: '__proto__', value: 'x' }] }, { commands: [{ op: 'restore', args: [] }] }, { placements: [{ cableId: 'a', displayNumber: 1, category: 'mv', side: 'left', xPx: Infinity, yPx: 0, radiusPx: 1 }] }]) expect(() => parseTrayDrawingLayout({ ...source, ...change })).toThrow();
    expect(() => validateDrawingCommands([{ op: 'save', args: [] }])).toThrow('DRAWING_STACK_INVALID');
    expect(() => validateDrawingCommands([{ op: 'arc', args: [0, 0, -1, 0, 6.28, false] }])).toThrow('DRAWING_NUMBER_INVALID');
  });
});
