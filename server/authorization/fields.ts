import type { PublicCableWithAutoLength } from '../models/cable.js';
import { canProject, type ProjectAuthority } from './policy.js';

// Require explicit review whenever the public DTO changes. Unknown runtime fields
// (including those from database projections) never pass through the list endpoint.
const cableListFields = {
  id: true,
  projectId: true,
  cableId: true,
  revision: true,
  mto: true,
  tag: true,
  cableTypeId: true,
  typeName: true,
  purpose: true,
  diameterMm: true,
  weightKgPerM: true,
  fromLocation: true,
  toLocation: true,
  remarks: true,
  routing: true,
  delivery: true,
  designLength: true,
  installLength: true,
  pullDate: true,
  connectedFrom: true,
  connectedTo: true,
  tested: true,
  createdAt: true,
  updatedAt: true,
  autoCalculatedLength: true,
  autoLengthStatus: true,
  autoLengthCalculatedAt: true,
  autoLengthBarrierStatus: true,
  autoLengthMatchesLatestRequest: true,
  routingControl: true,
  routingControlRevision: true,
  cableWriteRevision: true,
  autoCalculatedRouting: true,
  autoRoutingStatus: true,
  autoRoutingCalculatedAt: true,
  manualRouteLength: true,
  manualRouteLengthStatus: true,
  routingDiagnostics: true,
} satisfies Record<keyof PublicCableWithAutoLength, boolean>;

const visibleFields = (Object.keys(cableListFields) as (keyof PublicCableWithAutoLength)[]).filter(
  (key) => cableListFields[key],
);

export function projectCableList(
  authority: ProjectAuthority | undefined,
  rows: PublicCableWithAutoLength[],
) {
  if (!authority || !canProject(authority, 'cables.read')) return [];
  const projectId = authority.projectId.toLowerCase();
  return rows.map((row) => {
    if (row.projectId.toLowerCase() !== projectId) throw Error('Cable outside authorized project');
    const result: Record<string, unknown> = {};
    for (const key of visibleFields) if (Object.hasOwn(row, key)) result[key] = row[key];
    return result;
  });
}
