import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Connections, EndLocation } from '../../shared/equipmentCables.js';
import {
  endpointBindingSchema,
  normalizeEndpointLocation as key,
} from '../../shared/pathfinderEndpointBindings.js';
import { canonicalPurposeJson } from '../../shared/pathfinderPurposePolicy.js';

type Head = {
  location_id: string;
  revision: string;
  binding_id: string | null;
  record: unknown;
  record_sha256: string;
  actor: string | null;
  legacy: boolean;
  proposal: boolean;
};
type Model = { id: string; fingerprint: string };
const review = (reason: string): EndLocation => ({ status: 'Needs review', reason });
const none = (reason: string): EndLocation => ({ status: 'Unassigned', reason });

export function classifyLocation(
  project: string,
  model: Model,
  head: Head,
): EndLocation | undefined {
  if (!head.binding_id) {
    if (head.proposal) return review('Unconfirmed location proposal');
    if (head.legacy) return review('Legacy point with unknown origin');
    return;
  }
  const parsed = endpointBindingSchema.safeParse(head.record);
  if (!parsed.success) return review('Incomplete location evidence');
  const { contentSha256, ...b } = parsed.data;
  if (
    b.id !== head.binding_id ||
    b.projectId !== project ||
    b.locationId !== head.location_id ||
    contentSha256 !== head.record_sha256 ||
    createHash('sha256').update(canonicalPurposeJson(b)).digest('hex') !== contentSha256
  )
    return review('Location evidence cannot be verified');
  if (
    b.modelVersionId !== model.id ||
    (b.autoMatchEvidence && b.autoMatchEvidence.current.contentFingerprint !== model.fingerprint) ||
    (b.sameModelReuse && b.sameModelReuse.contentFingerprint !== model.fingerprint)
  )
    return review(
      head.proposal ? 'Unconfirmed proposal for the active model' : 'Model revision changed',
    );
  if (b.locationRevision !== head.revision) return review('Location revision changed');
  if (b.status !== 'confirmed') return review('Location is ' + b.status);
  const focus = { modelId: model.id, point: b.pointProjectMetres };
  if (b.autoMatchEvidence)
    return {
      ...focus,
      status: 'Recognized',
      reason:
        'Automatic model match · approximate ' +
        (b.centreFallbackEvidence ? 'centre' : 'bottom centre') +
        ' point',
    };

  if (!b.confirmedBy || !b.confirmedAt) return review('Missing confirmation history');
  return {
    ...focus,
    status: 'Verified',
    reason: 'Manually confirmed location',
    actor: head.actor || b.confirmedBy,
    at: b.confirmedAt,
  };
}

// Only cable location evidence can supply a marker. Equipment links are independent.
export async function addEndLocations(
  db: Pick<PoolClient, 'query'>,
  project: string,
  rows: Connections[],
) {
  if (!rows.length) return rows;
  const model = (
    await db.query<Model>(
      `SELECT v.id,v.content_fingerprint AS fingerprint FROM project_model_selections s JOIN model_versions v ON v.project_id=s.project_id AND v.id=s.active_model_version_id WHERE s.project_id=$1 AND v.state='ready' AND v.health='healthy'`,
      [project],
    )
  ).rows[0];
  const names = new Set(rows.flatMap((r) => [key(r.From.text), key(r.To.text)]).filter(Boolean));
  const locations = new Map<string, EndLocation>();
  const changed = new Map<string, { From: boolean; To: boolean }>();
  if (model && names.size) {
    const heads = await db.query<Head & { normalized_alias: string }>(
      `SELECT a.normalized_alias,l.id AS location_id,l.revision::text,h.binding_id,r.record,r.record_sha256,
 COALESCE(NULLIF(trim(concat_ws(' ',u.first_name,u.last_name)),''),u.email) AS actor,
 EXISTS(SELECT 1 FROM pf_location_bindings o WHERE o.project_id=l.project_id AND o.location_id=l.id AND o.model_version_id=$3::uuid) AS legacy,
 EXISTS(SELECT 1 FROM pf_endpoint_migration_decisions d WHERE d.project_id=l.project_id AND d.location_id=l.id AND d.source_binding_id=h.binding_id AND d.record#>>'{target,modelVersionId}'=$3::text AND d.record#>>'{evaluation,status}'='suggested') AS proposal
 FROM pf_location_aliases a JOIN pf_locations l ON l.project_id=a.project_id AND l.id=a.location_id
 LEFT JOIN pf_endpoint_binding_heads h ON h.project_id=l.project_id AND h.location_id=l.id
 LEFT JOIN pf_endpoint_binding_revisions r ON r.project_id=l.project_id AND r.location_id=l.id AND r.id=h.binding_id
 LEFT JOIN users u ON u.id=CASE WHEN (r.record->>'confirmedBy') ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN (r.record->>'confirmedBy')::uuid END
 WHERE a.project_id=$1 AND a.normalized_alias=ANY($2::text[])`,
      [project, [...names], model.id],
    );
    for (const head of heads.rows) {
      const status = classifyLocation(project, model, head);
      if (status) locations.set(head.normalized_alias, status);
    }
    const missing = [...names].filter((n) => !locations.has(n));
    if (missing.length) {
      const results = await db.query(
        `SELECT DISTINCT ON (upper(btrim(result->>'name'))) result->>'name' AS name,result->>'status' AS status
 FROM pf_endpoint_binding_commands c CROSS JOIN LATERAL jsonb_array_elements(c.receipt->'results') result
 WHERE project_id=$1 AND kind='confirm' AND request->>'schemaVersion'='wfc.pf.model-location-match-owner.v1'
 AND receipt->>'schemaVersion'='wfc.pf.model-location-match-receipt.v1'
 AND request#>>'{command,current,modelVersionId}'=$2 AND request#>>'{command,current,contentFingerprint}'=$3
 AND upper(btrim(result->>'name'))=ANY($4::text[])
 ORDER BY upper(btrim(result->>'name')),created_at DESC,actor_id DESC,idempotency_key DESC`,
        [project, model.id, model.fingerprint, missing],
      );
      for (const r of results.rows)
        locations.set(
          key(r.name),
          r.status === 'missing'
            ? none('No match after model search')
            : review(
                r.status === 'ambiguous'
                  ? 'Multiple model candidates'
                  : 'No valid current assignment',
              ),
        );
      const history = await db.query(
        `SELECT c.id,bool_or(v.from_location IS DISTINCT FROM c.from_location) AS "From",bool_or(v.to_location IS DISTINCT FROM c.to_location) AS "To"
 FROM cables c JOIN cable_versions v ON c.id=v.cable_id WHERE c.project_id=$1 AND c.id=ANY($2::uuid[]) GROUP BY c.id`,
        [project, rows.map((r) => r.id)],
      );
      for (const r of history.rows) changed.set(r.id, r);
    }
  }
  for (const row of rows)
    for (const end of ['From', 'To'] as const) {
      const match = row[end],
        name = key(match.text);
      match.location = !name
        ? none('Empty endpoint')
        : !model
          ? none('No ready active model')
          : (locations.get(name) ??
            (changed.get(row.id)?.[end]
              ? review('Endpoint changed. Check the new location.')
              : none('Tag not yet searched')));
    }
  return rows;
}
