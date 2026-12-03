import type { PoolClient } from 'pg';

export type BundleEndpoint = {normalized_alias: string; location_id: string; object_key: string | null};

// Materialize the JSON fields once per confirmation, before joining them to
// current bindings. A nested-loop JSON predicate repeatedly detoasts receipts.
const endpointSql = `/* endpoint-bundle:endpoints */
WITH current_bindings AS MATERIALIZED (
  SELECT r.id,r.location_id,r.model_version_id,r.aggregate_id,r.record,r.object_revision_id,r.record_sha256,r.project_id
  FROM pf_endpoint_binding_heads h JOIN pf_endpoint_binding_revisions r
    ON (r.project_id,r.location_id,r.id,r.binding_revision)=(h.project_id,h.location_id,h.binding_id,h.binding_revision)
  WHERE h.project_id=$1
), heads AS MATERIALIZED (
  SELECT r.id,r.location_id,r.model_version_id,r.aggregate_id,r.record,r.object_revision_id,r.record_sha256
  FROM current_bindings r
  JOIN pf_locations l ON (l.project_id,l.id)=(r.project_id,r.location_id)
  JOIN project_model_selections s ON s.project_id=r.project_id AND s.active_model_version_id=r.model_version_id
  JOIN model_versions m ON (m.project_id,m.id)=(r.project_id,r.model_version_id) AND m.state='ready' AND m.health='healthy'
  JOIN pf_project_preparations prep ON (prep.project_id,prep.current_aggregate_id)=(r.project_id,r.aggregate_id)
    AND prep.current_artifact_id::text=r.record->>'artifactId'
  WHERE r.record->>'status'='confirmed' AND r.record->>'locationRevision'=l.revision::text
    AND r.record->>'contentSha256'=r.record_sha256 AND r.record->>'id'=r.id::text
), commands AS MATERIALIZED (
  SELECT c.receipt#>>'{receipt,binding,binding,id}' AS binding_id,
    c.receipt#>>'{receipt,locationId}' AS location_id,
    c.receipt#>>'{receipt,binding,binding,contentSha256}' AS binding_sha,
    c.request#>>'{command,expectedCurrent,modelVersionId}' AS model_id,
    c.request#>>'{command,expectedCurrent,aggregateId}' AS aggregate_id,
    c.request#>>'{command,selection,mode}' AS mode,
    c.request#>'{command,selection,pointProjectMetres}' AS point,
    c.request#>>'{command,selection,displaySdkObjectId}' AS display_id,
    c.request#>>'{command,selection,sdkObjectId}' AS sdk_id,
    c.created_at,c.actor_id,c.idempotency_key
  FROM pf_endpoint_binding_commands c
  WHERE c.project_id=$1 AND c.kind='confirm' AND c.request->>'schemaVersion'='wfc.pf.cable-endpoint-command-owner.v1'
    AND c.receipt->>'status'='saved'
), selections AS MATERIALIZED (
  SELECT DISTINCT ON (h.id) h.id,
    CASE WHEN c.mode='fixed-world' AND h.record->>'mode'='fixed-world' AND c.point=h.record->'pointProjectMetres'
           THEN c.display_id
         WHEN c.mode='object-derived' AND h.record->>'mode'='object-derived' THEN c.sdk_id END AS sdk
  FROM commands c JOIN heads h ON c.binding_id=h.id::text AND c.location_id=h.location_id::text
    AND c.binding_sha=h.record_sha256 AND c.model_id=h.model_version_id::text AND c.aggregate_id=h.aggregate_id::text
  ORDER BY h.id,c.created_at DESC,c.actor_id DESC,c.idempotency_key DESC
)
SELECT a.normalized_alias,a.location_id,CASE
  WHEN coalesce(p.sdk,h.record#>>'{autoMatchEvidence,sdkObjectId}') ~ '^[1-9][0-9]{0,9}$'
    THEN concat(h.model_version_id,':',h.aggregate_id,':sdk:',coalesce(p.sdk,h.record#>>'{autoMatchEvidence,sdkObjectId}'))
  WHEN h.object_revision_id IS NOT NULL AND h.record->>'mode'='object-derived'
    THEN concat(h.model_version_id,':',h.aggregate_id,':object:',h.object_revision_id) END AS object_key
FROM pf_location_aliases a LEFT JOIN heads h ON h.location_id=a.location_id LEFT JOIN selections p ON p.id=h.id
WHERE a.project_id=$1 AND a.normalized_alias=ANY($2::text[])`;

// Keep exactly the row versions visible to THIS statement. Include all project
// confirmations, even discarded/older ones, because any edit could change which
// receipt wins. Only binding revisions referenced by a current head can qualify.
// Physical tuple identity distinguishes repeated updates within one transaction;
// relation file identity covers table rewrites. An oversized scope always falls
// back to the full lookup. The manifest consists entirely of fixed-format system
// columns, not user data, and only its SHA-256 leaves the database.
const dependencies = [
  ['pf_location_aliases', ''],
  ['pf_locations', ''],
  ['pf_endpoint_binding_heads', ''],
  ['pf_endpoint_binding_revisions', 'AND EXISTS (SELECT 1 FROM pf_endpoint_binding_heads h WHERE h.project_id=e.project_id AND h.binding_id=e.id)'],
  ['pf_endpoint_binding_commands', "AND e.kind='confirm'"],
  ['project_model_selections', ''],
  ['model_versions', ''],
  ['pf_project_preparations', ''],
];
const manifest = dependencies.map(([table, filter]) =>
  `SELECT e.tableoid AS rel,e.ctid AS slot,e.xmin AS xid FROM ${table} e WHERE e.project_id=$1 ${filter}`).join(' UNION ALL ');
const versionSql = `SELECT CASE WHEN count(*)<=32768 THEN
    encode(sha256(convert_to(coalesce(string_agg(
      rel::text||'/'||pg_relation_filenode(rel)::text||'/'||slot::text||'/'||xid::text,
      ';' ORDER BY rel,slot),''),'UTF8')),'hex') END AS version
  FROM (SELECT * FROM (${manifest}) all_versions LIMIT 32769) bounded`;

export async function readBundleEndpointVersion(client: PoolClient, projectId: string): Promise<string | null> {
  const { rows } = await client.query<{version: string | null}>(
    '/* endpoint-bundle:version */ ' + versionSql, [projectId]);
  return rows[0].version;
}

export async function readBundleEndpoints(client: PoolClient, projectId: string, names: string[], captureVersion: boolean) {
  if (!captureVersion) {
    const { rows } = await client.query<BundleEndpoint>(endpointSql, [projectId, names]);
    return { rows, version: null };
  }
  // The token accompanies the projection, including the empty projection, in
  // the very same MVCC snapshot. A concurrent change cannot give stale rows a
  // newer token between statements.
  const sql = `/* endpoint-bundle:endpoints */ SELECT e.*,NULL::text AS version FROM (${endpointSql}) e
    UNION ALL SELECT NULL::text,NULL::uuid,NULL::text,(${versionSql})`;
  const result = await client.query<
    BundleEndpoint | {normalized_alias: null; location_id: null; object_key: null; version: string | null}
  >(sql, [projectId,names]);
  let version: string | null = null;
  const rows: BundleEndpoint[] = [];
  for (const row of result.rows) {
    if (row.normalized_alias === null) version = row.version;
    else rows.push({normalized_alias:row.normalized_alias, location_id:row.location_id, object_key:row.object_key});
  }
  return { rows, version };
}
