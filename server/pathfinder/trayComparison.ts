import type { PoolClient } from 'pg';
import type { DrawingAuthority } from './drawingAccess.js';
import { readTrayDrawingSnapshot } from './drawingSnapshots.js';
import { readPurposePolicyState } from './policySchema.js';
import { createCablePurposeRoutingReader } from './dependencies.js';
import { mapRoutingControl } from './cableRoutingControlRepository.js';
import { normalizeCatalogKey } from '../../shared/pathfinderPurposePolicy.js';
import { projectCablePurposes } from '../../shared/routingCablePurposes.js';
import { comparisonEnvelope } from '../../shared/trayComparison.js';
import { PathFinderError } from './errors.js';

// Under the existing drawing access and project locks. No PF authoring permission or
// network read is needed. Return only eligibility for this tray and its members.
export async function readTrayComparison(
  client: PoolClient,
  projectId: string,
  trayId: string,
  authority: DrawingAuthority,
) {
  const drawing = await readTrayDrawingSnapshot(client, projectId, trayId, authority, 'comparison');
  const { tray, trayCables, cableTypes } = drawing.data;
  const state = await readPurposePolicyState(client, projectId);
  const route = await createCablePurposeRoutingReader(client, projectId);
  const code =
    '/' +
    normalizeCatalogKey(tray.name)
      .replace(/^\/+|\/+$/g, '')
      .trim()
      .toUpperCase();
  const allowedPurposes = projectCablePurposes(cableTypes.map((t) => t.purpose)).filter((purpose) =>
    route(purpose)?.allowedRouteCodes.includes(code),
  );
  const result = await client.query(
    'SELECT cable_id, revision::text, manual_revision::text, manual_routing, manual_protected, execution_locked, execution_routing FROM pf_cable_routing_controls WHERE project_id=$1 AND cable_id=ANY($2::uuid[])',
    [projectId, trayCables.map((c) => c.id)],
  );
  const controls = Object.fromEntries(
    result.rows.map((row) => [row.cable_id, mapRoutingControl(row).control]),
  );
  const payload = comparisonEnvelope.parse({
    drawing,
    routingRevision: state.routingPolicyRevision,
    allowedPurposes,
    controls,
  });
  if (Buffer.byteLength(JSON.stringify(payload)) > 64 * 1024 * 1024)
    throw new PathFinderError('DRAWING_RESPONSE_LIMIT', 413);
  return payload;
}
