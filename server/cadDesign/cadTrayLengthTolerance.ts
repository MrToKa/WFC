/** Tolerance for comparing the engineering length in Trays with its CAD route.
 * Connector positions, overlap checks and catalogue identity have their own rules. */
export const CAD_TRAY_LENGTH_TOLERANCE_MM = 25;

function positiveMillimetres(value: unknown): number {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return NaN;
  const length = Number(value);
  return Number.isFinite(length) && length > 0 ? length : NaN;
}

export function cadTrayLengthsMatch(left: unknown, right: unknown): boolean {
  return Math.abs(positiveMillimetres(left) - positiveMillimetres(right)) <= CAD_TRAY_LENGTH_TOLERANCE_MM;
}
