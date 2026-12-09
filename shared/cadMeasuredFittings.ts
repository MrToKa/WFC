import { measuredFittings, type BendPath } from './cadFittingMeasurements.js';
import type { PocPort } from './cadPocPorts.js';
import type { Vec3 } from './cadTransforms.js';

const s = Math.SQRT1_2;
const rotations = {
  '+z': { x: 0, y: 0, z: 0, w: 1 }, '-z': { x: 0, y: 1, z: 0, w: 0 },
  '+x': { x: 0, y: s, z: 0, w: s }, '-x': { x: 0, y: -s, z: 0, w: s },
  '+y': { x: -s, y: 0, z: 0, w: s }, '-y': { x: s, y: 0, z: 0, w: s },
};

const key = (name: string, sha: string) => `${name.trim().toUpperCase()}:${sha}`;
type MeasuredFitting = { kind: string; ports: readonly PocPort[]; bendPath?: BendPath; teeJunction?: Vec3 };
const bySource = new Map<string, MeasuredFitting>();
for (const { kind, sources, terminals, bendPath } of measuredFittings) {
  const ports: PocPort[] = terminals.map(([id, outward, profile, x, y, z]) => ({
    id, profile, label: `${id} end-face (${outward.toUpperCase()})`,
    local: { position: { x, y, z }, rotation: rotations[outward] },
  }));
  // The straight axes of the two opposed Z ends and the X branch meet
  // inside the clear corridor, checked against each source STEP solid.
  const teeJunction = kind === 'tee' && ports.length === 3
    ? { ...ports[0].local.position, z: ports[2].local.position.z } : undefined;
  for (const [filename, sha256] of sources) bySource.set(key(filename, sha256), { kind, ports, bendPath, teeJunction });
}

export function measuredBendCenterline(fitting: MeasuredFitting): Vec3[] {
  const { bendPath, ports } = fitting;
  if (!bendPath) throw new Error('No measured centerline for this bend.');
  const start = ports[0].local.position, end = ports[1].local.position;
  if (bendPath[0] === 'miter') {
    // The TA elbow uses a straight diagonal between two 45-degree miters.
    // Both corners lie on the midplane of the STEP's parallel diagonal rails.
    return [start, { ...start, z: bendPath[1] }, { ...end, x: bendPath[2] }, end];
  }
  // Fitted coaxial quarter-cylinder walls give the center and nominal
  // radius. Project the start and end axes onto the two tangent planes.
  const [, cx, cz] = bendPath;
  const startsAlongZ = ports[0].local.rotation.y === 0 || Math.abs(ports[0].local.rotation.y) === 1;
  const rx0 = startsAlongZ ? start.x - cx : 0, rz0 = startsAlongZ ? 0 : start.z - cz;
  const rx1 = startsAlongZ ? 0 : end.x - cx, rz1 = startsAlongZ ? end.z - cz : 0;
  const arc = Array.from({ length: 257 }, (_, i) => {
    const angle = i * Math.PI / 512;
    return { x: cx + rx0 * Math.cos(angle) + rx1 * Math.sin(angle), y: start.y,
      z: cz + rz0 * Math.cos(angle) + rz1 * Math.sin(angle) };
  });
  return [start, ...arc, end];
}

export function getMeasuredFitting(filename: string, sha256: string) {
  return bySource.get(key(filename, sha256));
}
