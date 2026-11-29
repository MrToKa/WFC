import type { PoolClient } from 'pg';
import { endpointBindingSchema } from '../../shared/pathfinderEndpointBindings.js';
import { hash } from './dependencies.js';
import { endpointCalculationPoint } from './endpointCalculationProvenance.js';
import type { DependencySnapshot } from './jobContracts.js';
import { RETAINED_PROPOSAL_BYTES } from './retainedProposalLimits.js';

/** An explicit bulk job can use centres it has itself verified and saved.
 * Every other input still has to match the original immutable admission. */
export async function matchesBulkEquipmentCentreAdmission(client: PoolClient, jobId: string,
  admitted: DependencySnapshot, effective: DependencySnapshot): Promise<boolean> {
  if (admitted.schemaVersion !== 'pathfinder.dependencies.v8' || effective.schemaVersion !== 'pathfinder.dependencies.v8') return false;
  if (hash({ ...effective, from: admitted.from, to: admitted.to }) !== hash(admitted)) return false;
  const changed = (['from', 'to'] as const).filter(side => hash(effective[side]) !== hash(admitted[side]));
  if (!changed.length) return false;
  for (const side of changed) {
    const before = admitted[side], after = effective[side];
    if (!('bindingId' in before) || !('bindingId' in after) || before.locationId !== after.locationId) return false;
    const row = (await client.query<{ record: unknown; record_sha256: string }>(`/* centre-fallback:admitted-transition */
      SELECT record,record_sha256 FROM pf_endpoint_binding_revisions
      WHERE project_id=$1 AND location_id=$2 AND id=$3 AND octet_length(record::text)<=65536`,
    [admitted.projectId, before.locationId, after.bindingId])).rows[0];
    const parsed = endpointBindingSchema.safeParse(row?.record);
    if (!parsed.success) return false;
    const { contentSha256, ...body } = parsed.data, evidence = parsed.data.centreFallbackEvidence;
    if (contentSha256 !== row.record_sha256 || hash(body) !== contentSha256
      || parsed.data.projectId !== admitted.projectId || parsed.data.status !== 'confirmed'
      || parsed.data.derivation !== 'matched-model-centre-fallback.v1' || parsed.data.supersedesBindingId !== before.bindingId
      || evidence?.sourceBindingId !== before.bindingId || evidence.sourceBindingSha256 !== before.bindingContentSha256
      || evidence.sourceJobId !== jobId || hash(endpointCalculationPoint(parsed.data)) !== hash(after)) return false;
  }
  return true;
}

export async function readBulkEquipmentCentreAdmission(client: PoolClient, jobId: string, effective: DependencySnapshot,
  expectedAdmissionHash?: string): Promise<boolean> {
  const admitted = (await client.query<{ dependencies: DependencySnapshot }>(`/* centre-fallback:bulk-admission */
    SELECT i.dependencies FROM pf_job_items i JOIN pf_jobs j ON j.project_id=i.project_id AND j.id=i.job_id
    WHERE i.project_id=$1 AND i.job_id=$2 AND i.cable_id=$3 AND j.bulk_submission_sha256 IS NOT NULL
      AND octet_length(i.dependencies::text)<=${RETAINED_PROPOSAL_BYTES}`,
  [effective.projectId, jobId, effective.cableId])).rows[0]?.dependencies;
  return Boolean(admitted && (!expectedAdmissionHash || hash(admitted) === expectedAdmissionHash)
    && await matchesBulkEquipmentCentreAdmission(client, jobId, admitted, effective));
}
