import { getInstanceCadPorts, type StraightCutContext } from '../../shared/cadLengths.js';

/** Straight anchors follow measured stock; fitting anchors retain verified identities. */
export function cadPocPortSeeds(filename: string, sha256: string, context?: StraightCutContext) {
  return getInstanceCadPorts(filename, sha256, null, context).map(port => ({
    name: port.id,
    portType: `cable-ladder-${port.profile}`,
    localTransform: port.local,
  }));
}
