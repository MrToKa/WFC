import { describe, expect, it } from 'vitest';
import { getInstanceCadPorts } from './cadLengths';
import { planCadSectionReplacement, replacementSectionKind, replacementSectionPorts, type ReplacementPart } from './cadSectionReplacement';
import { STRAIGHT_SOURCES } from './cadStraightSources';
import { composeTransform, IDENTITY_TRANSFORM, normalizeQuaternion, type RigidTransform } from './cadTransforms';

const world: RigidTransform = {
  position: { x: 7600, y: -8920.5, z: 12400 },
  rotation: normalizeQuaternion({ x: 1, y: 3, z: -2, w: 0.1 }),
};
const straight = (name: string, length: number, x: number, y: number): ReplacementPart => ({
  originalFilename: name, sourceSha256: name, componentKind: 'straight',
  meshMetadata: { units: 'mm', boundsMm: { min: [x, y, 0], max: [x + 300, y + 100, length] } },
});
const first = straight('first.step', 3000, 0, 0);
const second = straight('second.step', 6000, -150, 100);

function expectSameFrame(a: RigidTransform, b: RigidTransform) {
  for (const axis of ['x', 'y', 'z'] as const) expect(a.position[axis]).toBeCloseTo(b.position[axis], 8);
  const q = a.rotation, r = b.rotation;
  expect(Math.abs(q.x * r.x + q.y * r.y + q.z * r.z + q.w * r.w)).toBeCloseTo(1, 10);
}

describe('installed CAD section replacement', () => {
  it.each([null, 2450.75])('preserves both world end frames and installed length for cut %s', cut => {
    const planned = planCadSectionReplacement(first, second, world, cut);
    expect(planned.lengthMm).toBe(cut ?? 3000);
    const ports = (part: ReplacementPart, length: number | null) =>
      getInstanceCadPorts(part.originalFilename, part.sourceSha256, length, part);
    const oldEnds = ports(first, cut);
    const newEnds = ports(second, planned.lengthMm);
    for (let i = 0; i < oldEnds.length; i++) {
      expectSameFrame(composeTransform(world, oldEnds[i].local), composeTransform(planned.transform, newEnds[i].local));
    }
  });

  it('uses the full replacement STEP when it exactly matches the installed cut', () => {
    expect(planCadSectionReplacement(second, first, world, 3000).lengthMm).toBeNull();
  });

  it('recognizes full-length placements of legacy verified straight parts', () => {
    const old = STRAIGHT_SOURCES[0];
    expect(planCadSectionReplacement({ originalFilename: old.filename, sourceSha256: old.sha256, componentKind: null },
      second, world, null).lengthMm).toBeNull();
  });

  it('orients a Rowa-Moser bend in a Niedax bend placement even when the catalog labels both straight', () => {
    const niedax = { ...first, originalFilename: 'NDX_KLBK_60-303_MED_214.step',
      sourceSha256: '7a5cf4947a9ea5fa213ceef84ba952fe2a9a63dee752f0c23a598320802c0014' };
    const rowa = { ...second, originalFilename: 'RMTK39_HYXAL.step',
      sourceSha256: 'c87343a6ed88d529cb5edae44e5a9e10bbc3c2c751fc2fd3b469ae181b143baa',
      meshMetadata: { units: 'mm', boundsMm: { min: [-172, 0, 0], max: [703, 150, 875] } },
      ports: [{ name: 'start', localTransform: IDENTITY_TRANSFORM }] };
    expect(replacementSectionKind(rowa)).toBe('bend');
    expect(() => planCadSectionReplacement(first, rowa, world, null)).toThrow('same component type');
    const planned = planCadSectionReplacement(niedax, rowa, world, null);
    expect(planned.lengthMm).toBeNull();
    const [oldStart, oldEnd] = replacementSectionPorts(niedax, null);
    const [newStart, newEnd] = replacementSectionPorts(rowa, null);
    expect(newStart.localTransform.position).toEqual({ x: 0, y: 75, z: 0 });
    expect(newEnd.localTransform.position).toEqual({ x: 703, y: 75, z: 703 });
    expect(newEnd.portType).toBe('cable-ladder-150x344');
    expectSameFrame(composeTransform(world, oldStart.localTransform), composeTransform(planned.transform, newStart.localTransform));
    const exitRotation = composeTransform(world, oldEnd.localTransform).rotation;
    expectSameFrame({ position: world.position, rotation: exitRotation },
      { position: world.position, rotation: composeTransform(planned.transform, newEnd.localTransform).rotation });
  });

  it.each([
    ['RMTKVI39_HYXAL.step', 'e77d05fa3e6ff543e5867ee1851d651ec002a53fdb25853d16c827cbf26d80f2', 'climb'],
    ['RMTKVO39_HYXAL.step', '7b512e2364f82cfa7d41ea45958ecd1a41db570aadbe427f2427ebbb2f69430c', 'drop'],
    ['RMTT30_HYXAL.step', 'bfefa61cbb91530064603410078ca5aeb1a42a8b993ad1b39f3e2277790243e9', 'tee'],
  ])('recognizes the fitting shape of %s in legacy imported catalogs', (originalFilename, sourceSha256, kind) => {
    const shape = { ...second, originalFilename, sourceSha256 };
    expect(replacementSectionKind(shape)).toBe(kind);
    expect(replacementSectionPorts(shape, 200)).toEqual([]);
    expect(() => planCadSectionReplacement(shape, shape, world, 200)).toThrow('straight section');
  });

  it('refuses stock shorter than the installed section and unmeasurable stock', () => {
    expect(() => planCadSectionReplacement(second, first, world, 3001)).toThrow('3001 mm');
    expect(() => planCadSectionReplacement(first, { ...second, meshMetadata: {} }, world, null)).toThrow('measured');
  });

  it('aligns the connected fitting port including roll across different authored axes', () => {
    const oldLocal = { position: { x: -180, y: 12, z: 70 }, rotation: normalizeQuaternion({ x: 2, y: 1, z: 5, w: 1 }) };
    const newLocal = { position: { x: 90, y: 140, z: -180 }, rotation: normalizeQuaternion({ x: 0, y: -1, z: 3, w: 2 }) };
    const fitting = (frame: RigidTransform) => ({ ...first, componentKind: 'tee',
      ports: [{ name: 'start', localTransform: IDENTITY_TRANSFORM }, { name: 'branch', localTransform: frame }] });
    const planned = planCadSectionReplacement(fitting(oldLocal), fitting(newLocal), world, null, 'branch');
    expectSameFrame(composeTransform(world, oldLocal), composeTransform(planned.transform, newLocal));
    expect(planned.lengthMm).toBeNull();
  });

  it('keeps the authored pose for a loose fitting without measured ports and rejects a missing connected frame', () => {
    const bend = { ...first, componentKind: 'bend' };
    const other = { ...second, componentKind: 'bend' };
    expect(planCadSectionReplacement(bend, other, world, null).transform).toEqual(world);
    expect(() => planCadSectionReplacement(bend, other, world, null, 'end')).toThrow('end connection frame');
    expect(() => planCadSectionReplacement(bend, second, world, null)).toThrow('same component type');
  });
});
