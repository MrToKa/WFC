import { getAalborgPocPorts, type PocPort } from './cadPocPorts.js';
import { getStraightSource, type StraightSource } from './cadStraightSources.js';

export const STRAIGHT_SOURCE_LENGTH_MM = 6000;
export const STRAIGHT_SOURCE_SHA256 = 'd381a3f4a09559e99119e3e591137f73780d16bf832019f93b20627adc5609cd';

export type StraightCutContext = { componentKind?: string | null; meshMetadata?: unknown };

/** Measured stock uses local Z, with its original start face at Z=0. */
export function resolveStraightCutSource(filename: string, sha256: string, context?: StraightCutContext): StraightSource | undefined {
  if (context?.componentKind != null && context.componentKind !== 'straight') return undefined;
  const known = getStraightSource(filename, sha256);
  if (context?.meshMetadata == null) return known;
  if (context.componentKind !== 'straight') return undefined;
  const metadata = context.meshMetadata;
  if (typeof metadata !== 'object' || metadata === null || !('units' in metadata) || metadata.units !== 'mm' || !('boundsMm' in metadata)) return undefined;
  const bounds = metadata.boundsMm;
  if (typeof bounds !== 'object' || bounds === null || !('min' in bounds) || !('max' in bounds)) return undefined;
  const { min, max } = bounds;
  if (!Array.isArray(min) || !Array.isArray(max) || min.length !== 3 || max.length !== 3 ||
      ![...min, ...max].every(value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e9) ||
      min.some((value, index) => value >= max[index]) || Math.abs(min[2]) > 0.001 || max[2] < 1) return undefined;
  return {
    filename, sha256,
    widthMm: Number((max[0] - min[0]).toFixed(6)), heightMm: Number((max[1] - min[1]).toFixed(6)), lengthMm: max[2],
    centerXmm: (min[0] + max[0]) / 2, centerYmm: (min[1] + max[1]) / 2,
  };
}

export function supportsStraightCut(filename: string, sha256: string, context?: StraightCutContext): boolean {
  return resolveStraightCutSource(filename, sha256, context) !== undefined;
}

export function normalizeCutLengthMm(value: number | null | undefined, stockLengthMm = STRAIGHT_SOURCE_LENGTH_MM): number | null {
  if (!Number.isFinite(stockLengthMm) || stockLengthMm < 1 || stockLengthMm > 1e9) throw new Error('Invalid original STEP length.');
  if (value === undefined || value === null || value === stockLengthMm) return null;
  if (!Number.isFinite(value) || value < 1 || value > stockLengthMm) throw new Error(`Length must be between 1 and ${stockLengthMm} mm.`);
  return value;
}

export function effectiveStraightLengthMm(lengthMm?: number | null, stockLengthMm = STRAIGHT_SOURCE_LENGTH_MM): number {
  return normalizeCutLengthMm(lengthMm, stockLengthMm) ?? stockLengthMm;
}

export function getInstanceCadPorts(filename: string, sha256: string, lengthMm?: number | null, context?: StraightCutContext): readonly PocPort[] {
  const source = resolveStraightCutSource(filename, sha256, context);
  if (!source) {
    if (lengthMm != null || getStraightSource(filename, sha256)) return [];
    return getAalborgPocPorts(filename, sha256);
  }
  const length = effectiveStraightLengthMm(lengthMm, source.lengthMm);
  const profile = `${source.heightMm}x${source.widthMm}`;
  return [
    { id: 'start', label: 'Start end-face (Z=0)', profile,
      local: { position: { x: source.centerXmm, y: source.centerYmm, z: 0 }, rotation: { x: 0, y: 1, z: 0, w: 0 } } },
    { id: 'end', label: `End end-face (Z=${length})`, profile,
      local: { position: { x: source.centerXmm, y: source.centerYmm, z: length }, rotation: { x: 0, y: 0, z: 0, w: 1 } } },
  ];
}
