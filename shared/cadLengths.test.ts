import { describe, expect, it } from 'vitest';
import { effectiveStraightLengthMm, getInstanceCadPorts, normalizeCutLengthMm, resolveStraightCutSource, supportsStraightCut } from './cadLengths';
import { STRAIGHT_SOURCES } from './cadStraightSources';
import { FITTING_SOURCES } from './cadFittingSources';

const filename = 'RMTA30_HYXAL_6000mm.step';
const sha256 = 'a'.repeat(64);
const metadata = (length = 6000) => ({ units: 'mm', boundsMm: { min: [-172, 0, 0], max: [172, 150, length] } });
const context = (length = 6000) => ({ componentKind: 'straight', meshMetadata: metadata(length) });

describe('measured straight stock', () => {
  it('supports HYXAL and arbitrary filenames from measured straight metadata', () => {
    expect(supportsStraightCut(filename, sha256, context())).toBe(true);
    expect(resolveStraightCutSource(filename, sha256, context())).toEqual({ filename, sha256, widthMm: 344, heightMm: 150, lengthMm: 6000, centerXmm: 0, centerYmm: 75 });
    expect(supportsStraightCut('custom.step', sha256, context(3000))).toBe(true);
    expect(supportsStraightCut(filename, sha256)).toBe(false);
  });

  it('uses the measured stock length for normalization and ports', () => {
    expect(normalizeCutLengthMm(3000, 3000)).toBeNull();
    expect(normalizeCutLengthMm(2500, 3000)).toBe(2500);
    expect(() => normalizeCutLengthMm(3001, 3000)).toThrow('between 1 and 3000');
    expect(effectiveStraightLengthMm(null, 3000)).toBe(3000);
    const stockPorts = getInstanceCadPorts(filename, sha256, null, context(3000));
    expect(stockPorts.map(port => port.local.position)).toEqual([{ x: 0, y: 75, z: 0 }, { x: 0, y: 75, z: 3000 }]);
    const ports = getInstanceCadPorts(filename, sha256, 1250.5, context(3000));
    expect(ports[1].local.position.z).toBe(1250.5);
    expect(ports[1].profile).toBe('150x344');
    expect(() => getInstanceCadPorts(filename, sha256, 4000, context(3000))).toThrow();
  });

  it.each(['bend', 'tee', 'reducer', 'connector', 'accessory', 'other'])('never cuts a %s even with recognized bytes', componentKind => {
    const source = STRAIGHT_SOURCES[0];
    expect(supportsStraightCut(source.filename, source.sha256, { componentKind, meshMetadata: metadata() })).toBe(false);
    expect(getInstanceCadPorts(source.filename, source.sha256, null, { componentKind, meshMetadata: metadata() })).toEqual([]);
  });

  it.each([
    null, {}, { units: 'm', boundsMm: metadata().boundsMm },
    { units: 'mm', boundsMm: { min: [-172, 0, 10], max: [172, 150, 6000] } },
    { units: 'mm', boundsMm: { min: [-172, 0, 0], max: [172, 150, Infinity] } },
    { units: 'mm', boundsMm: { min: [-172, 0, 0], max: [172, 150, 0.5] } },
    { units: 'mm', boundsMm: { min: [-172, 0, 0], max: [172, 0, 6000] } },
    { units: 'mm', boundsMm: { min: [172, 0, 0], max: [-172, 150, 6000] } },
    { units: 'mm', boundsMm: { min: [-172, 0], max: [172, 150, 6000] } },
    { units: 'mm', boundsMm: { min: [-172, 0, 0], max: [172, 150, 1e9 + 1] } },
  ])('rejects malformed/unsupported metadata %j', meshMetadata => {
    expect(supportsStraightCut(filename, sha256, { componentKind: 'straight', meshMetadata })).toBe(false);
  });

  it('retains known-source compatibility when metadata is absent', () => {
    const source = STRAIGHT_SOURCES[0];
    expect(resolveStraightCutSource(source.filename, source.sha256)).toBe(source);
    expect(resolveStraightCutSource(source.filename, source.sha256, { componentKind: 'straight' })).toBe(source);
    expect(resolveStraightCutSource(source.filename, source.sha256, { componentKind: 'straight', meshMetadata: {} })).toBeUndefined();
    expect(getInstanceCadPorts(source.filename, source.sha256, 1000)[1].local.position.z).toBe(1000);
  });

  it('keeps fitting connectors without granting length changes', () => {
    const fitting = FITTING_SOURCES[0];
    expect(getInstanceCadPorts(fitting.filename, fitting.sha256, null, { componentKind: 'tee' })).toEqual(fitting.ports);
    expect(getInstanceCadPorts(fitting.filename, fitting.sha256, null, { componentKind: 'straight' })).toEqual(fitting.ports);
    expect(getInstanceCadPorts(fitting.filename, fitting.sha256, 1000, { componentKind: 'tee' })).toEqual([]);
  });
});
