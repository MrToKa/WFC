import { describe, expect, it } from 'vitest';
import type { TrayDrawingResponse } from '@/api/trayDrawing';
import { emptyRoutingControl } from '../../../shared/cableRoutingControl';
import { moveIssues, type MovePolicy } from './trayMovePolicy';

const cable = {
  id: 'c1',
  projectId: 'site',
  cableId: 1,
  cableTypeId: 'type',
  typeName: 'XL',
  purpose: 'Power',
  diameterMm: 10,
  weightKgPerM: 0.1,
  fromLocation: 'LS',
  toLocation: 'R',
  routing: '/B001',
  createdAt: '1',
  updatedAt: '1',
  installLength: null,
  pullDate: null,
  connectedFrom: null,
  connectedTo: null,
  tested: null,
};
const current = { ...cable, routingControl: emptyRoutingControl() };
const drawing = (id: string) =>
  ({
    snapshot: {
      projectId: 'site',
      projectTrayId: id,
      catalogRevision: '8',
      drawingInputRevision: '9',
      drawingPolicyRevision: '1',
      purposeKey: 'LV',
    },
    data: { tray: { id, name: id, projectId: 'site', purpose: 'LV' } },
  }) as TrayDrawingResponse;
const source = drawing('B001'),
  target = drawing('B002');
const permit = (allowedCategories: string[]): MovePolicy => ({
  projectId: 'site',
  catalogRevision: '8',
  rules: [{ purposeKey: 'LV', allowedCategories }],
});
const allowed = permit(['Power']);
describe('Tray simulation move permissions', () => {
  it('uses exact cable purpose, independently of MTO or drawing category', () => {
    expect(moveIssues(cable, source, target, current, allowed)).toEqual([]);
    const spaced = { ...current, purpose: ' Power ' };
    expect(moveIssues(spaced, source, target, spaced, allowed)).toEqual([]);
    for (const categories of [[], ['power'], ['LV'], ['Power feeder']]) {
      expect(moveIssues(cable, source, target, current, permit(categories))).toEqual([
        expect.stringContaining('does not permit'),
      ]);
    }
  });
  it('rejects missing permissions, stale rules and mismatched project or cable inputs', () => {
    for (const policy of [
      null,
      { ...allowed, rules: [] },
      { ...allowed, catalogRevision: '7' },
      { ...allowed, projectId: 'other' },
    ])
      expect(moveIssues(cable, source, target, current, policy)).not.toEqual([]);
    for (const row of [
      undefined,
      { ...current, routing: '/B003' },
      { ...current, diameterMm: 12 },
      { ...current, projectId: 'other' },
    ])
      expect(moveIssues(cable, source, target, row, allowed)).not.toEqual([]);
    for (const patch of [
      { drawingInputRevision: '10' },
      { projectId: 'other' },
      { purposeKey: 'MV' },
    ])
      expect(
        moveIssues(
          cable,
          source,
          { ...target, snapshot: { ...target.snapshot, ...patch } },
          current,
          allowed,
        ),
      ).not.toEqual([]);
  });
  it('respects manual and execution protection, including retained locks and missing projections', () => {
    const check = (patch: Partial<Parameters<typeof moveIssues>[3] & object>) =>
      moveIssues(cable, source, target, { ...current, ...patch }, allowed);
    expect(check({ routingControl: undefined })).toEqual([expect.stringContaining('protection')]);
    expect(check({ routingControl: { ...emptyRoutingControl(), manualProtected: true } })).toEqual([
      expect.stringContaining('manual'),
    ]);
    expect(check({ routingControl: { ...emptyRoutingControl(), manualRouting: '/B001' } })).toEqual(
      [],
    );
    for (const patch of [
      { routingControl: { ...emptyRoutingControl(), executionLocked: true } },
      { installLength: 12 },
      { pullDate: '2026-01-01' },
      { tested: '2026-01-01' },
      { connectedFrom: '2026-01-01' },
      { connectedTo: '2026-01-01' },
    ])
      expect(check(patch)).toEqual([expect.stringContaining('Execution')]);
  });
});
