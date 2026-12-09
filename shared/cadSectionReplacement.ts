import { effectiveStraightLengthMm, getInstanceCadPorts, normalizeCutLengthMm, resolveStraightCutSource } from './cadLengths.js';
import { getAalborgPocPorts } from './cadPocPorts.js';
import { getMeasuredFitting } from './cadMeasuredFittings.js';
import { getStraightSource } from './cadStraightSources.js';
import { composeTransform, invertTransform, type RigidTransform } from './cadTransforms.js';

type CatalogPort = { name: string; localTransform: RigidTransform; portType?: string };
export type ReplacementPart = {
  originalFilename: string;
  sourceSha256: string;
  componentKind: string | null;
  meshMetadata?: unknown;
  ports?: readonly CatalogPort[];
};

export function replacementSectionKind(part: Pick<ReplacementPart, 'originalFilename' | 'sourceSha256' | 'componentKind'>) {
  const measured = getMeasuredFitting(part.originalFilename, part.sourceSha256);
  if (measured) return measured.kind;
  if (part.componentKind) return part.componentKind;
  // Older placed parts can predate the material-component link.
  if (getStraightSource(part.originalFilename, part.sourceSha256)) return 'straight';
  const ports = getAalborgPocPorts(part.originalFilename, part.sourceSha256);
  if (ports.some(port => port.id === 'branch')) return 'tee';
  return ports.length === 2 ? 'bend' : null;
}

export function replacementSectionPorts(part: ReplacementPart, lengthMm: number | null): readonly CatalogPort[] {
  const measured = getMeasuredFitting(part.originalFilename, part.sourceSha256);
  if (measured && lengthMm != null) return [];
  if (!measured && lengthMm == null && part.ports?.length) return part.ports;
  const ports = measured?.ports ?? getInstanceCadPorts(part.originalFilename, part.sourceSha256, lengthMm,
    { ...part, componentKind: replacementSectionKind(part) });
  return ports.map(port => ({ name: port.id, localTransform: port.local, portType: `cable-ladder-${port.profile}` }));
}

export function planCadSectionReplacement(
  current: ReplacementPart, replacement: ReplacementPart, world: RigidTransform,
  cutLengthMm: number | null, anchorPortName?: string,
): { transform: RigidTransform; lengthMm: number | null } {
  const kind = replacementSectionKind(current);
  if (!kind || kind !== replacementSectionKind(replacement)) {
    throw new Error('Choose a replacement of the same component type as the installed section.');
  }
  let lengthMm: number | null = null;
  if (kind === 'straight') {
    const stock = (part: ReplacementPart) => resolveStraightCutSource(part.originalFilename, part.sourceSha256, { ...part, componentKind: kind });
    const oldStock = stock(current);
    const newStock = stock(replacement);
    if (!oldStock || !newStock) throw new Error('Both straight sections need a measured STEP stock length.');
    const installedLength = effectiveStraightLengthMm(cutLengthMm, oldStock.lengthMm);
    if (installedLength > newStock.lengthMm) {
      throw new Error(`The installed section is ${installedLength} mm long. Choose replacement stock at least that long.`);
    }
    lengthMm = normalizeCutLengthMm(installedLength, newStock.lengthMm);
  } else if (cutLengthMm != null) {
    throw new Error('Only a straight section can have an installed cut length.');
  }

  const oldPorts = replacementSectionPorts(current, cutLengthMm);
  const newPorts = replacementSectionPorts(replacement, lengthMm);
  const sharedNames = oldPorts.map(port => port.name).filter(name => newPorts.some(port => port.name === name));
  const anchor = anchorPortName ?? (sharedNames.includes('start') ? 'start' : sharedNames[0]);
  const oldPort = oldPorts.find(port => port.name === anchor);
  const newPort = newPorts.find(port => port.name === anchor);
  if (oldPort && newPort) {
    // Preserve the installed connector's world position, direction and roll,
    // even when the two STEP files were drawn in different local frames.
    const installedFrame = composeTransform(world, oldPort.localTransform);
    return { transform: composeTransform(installedFrame, invertTransform(newPort.localTransform)), lengthMm };
  }
  if (anchorPortName) throw new Error(`The replacement must have a matching ${anchor} connection frame.`);
  if (getMeasuredFitting(current.originalFilename, current.sourceSha256) ||
      getMeasuredFitting(replacement.originalFilename, replacement.sourceSha256)) {
    throw new Error('Choose a fitting with a matching measured connection frame to preserve its orientation.');
  }
  // Components without connector frames use their authored origin and axes.
  return { transform: world, lengthMm };
}
