// Operator audit for the local GVL244 stage 4 run. Reads immutable save receipts
// and their actual impact jobs from the application database in one RO snapshot.
// Get-Content -Encoding utf8 -Raw scripts/gvl-stage4-reconcile.mjs |
//   docker exec -i -w /app wfc-test-app-api-1 node --input-type=module - [--details]
import assert from 'node:assert/strict';
import pg from 'pg';
import { endpointBindingHash as digest } from './server/dist/server/pathfinder/endpointBindingRepository.js';
import { cableEndpointCommandSchema, cableEndpointReceiptSchema } from './server/dist/shared/pathfinderCableEndpoints.js';

const project = 'da667921-1f13-4c1d-9f87-063d127b98ce';
const model = '983ba43b-9b92-4db7-a0d2-d2cb0df24a7b';
const fingerprint = 'a1e9515ad28fb665676bed1d55dce82539a14f155003727fe83f43af00ae064f';
const prefix = 'GVL244 stage4 405440ad';
const expected = 279;
// Sorted sets from poc-gvl244/stage4/gvl244-stage4-input.json (stage 3 hash 405440ad...).
const expectedNamesHash = '2029a53887bb31f75e56ba8bd98e59e76327ad7fa4bf54369b03db9bf779b8e8';
const expectedAffectedHash = '88b87f89debe718f6ca6358c03bea291237beba5365bfa2009070025684e3ee9';
const expectedBothEndsHash = '474d05ea7b31bb08e1ff81b05614f36246f7f33fd1adf887cc5df712c309e08e';
const norm = text => text.normalize('NFC').trim().toUpperCase();
const countBy = (rows, pick) => rows.reduce((counts, row) => {
  const key = pick(row);
  if (key !== null && key !== undefined) counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}, {});
const unique = (rows, key) => new Set(rows.map(r => r[key]).filter(Boolean)).size;
const distinctCables = rows => unique(rows, 'cable_id');
const manualReasons = new Set(['ROUTING_MANUAL_PROTECTED', 'AUTOMATIC_PAIR_MANUAL_CLEAR', 'AUTOMATIC_PAIR_MANUAL_CHANGE']);
const ok = row => row.item_state === 'complete' && row.item_status === 'calculated'
  && row.proposal_status === 'calculated' && row.route_success === true;
const pairWritten = row => ['written','already-written'].includes(row.pair_state) && row.pair_receipt_id !== null;
const pairPending = row => ['pending','running','unknown'].includes(row.pair_state);

async function audit(client) {
  const read = async (sql, parameters) => (await client.query(sql, parameters)).rows;
  const [scope] = await read(`SELECT s.active_model_version_id AS id,s.selection_revision::text AS revision,
    m.content_fingerprint AS fingerprint FROM project_model_selections s JOIN model_versions m
    ON m.project_id=s.project_id AND m.id=s.active_model_version_id WHERE s.project_id=$1`, [project]);
  const commandRows = await read(`SELECT c.actor_id,c.idempotency_key,c.kind,c.request_sha256,c.request,c.receipt,
    i.id AS impact_id,i.actor_id AS impact_actor,i.idempotency_key AS impact_key,i.command_sha256,i.record_sha256,i.record,
    h.binding_id AS current_head,rv.record_sha256 AS binding_sha,d.status AS dispatch,d.reason_codes,e.job_id,j.state AS job_state
    FROM pf_endpoint_binding_commands c
    LEFT JOIN pf_location_impacts i ON i.project_id=c.project_id AND i.id::text=c.receipt#>>'{receipt,locationImpact,id}'
    LEFT JOIN pf_endpoint_binding_revisions rv ON rv.project_id=c.project_id AND rv.id::text=c.receipt#>>'{receipt,binding,binding,id}'
    LEFT JOIN pf_endpoint_binding_heads h ON h.project_id=c.project_id AND h.location_id=rv.location_id
    LEFT JOIN pf_location_impact_dispatch d ON d.project_id=i.project_id AND d.impact_id=i.id
    LEFT JOIN pf_location_impact_enrollments e ON e.project_id=i.project_id AND e.impact_id=i.id
    LEFT JOIN pf_jobs j ON j.project_id=e.project_id AND j.id=e.job_id
    WHERE c.project_id=$1 AND left(c.request#>>'{command,reason}',length($2))=$2
    ORDER BY c.created_at,c.idempotency_key`, [project,prefix]);
  const saves = [];
  let closed = 0;
  for (const row of commandRows) {
    const owner = row.request, command = cableEndpointCommandSchema.parse(owner.command);
    assert.equal(row.kind, 'confirm');
    assert.equal(owner.schemaVersion, 'wfc.pf.cable-endpoint-command-owner.v1');
    assert.equal(command.schemaVersion, 'wfc.pf.cable-endpoint-command.v4');
    assert.equal(command.expectedCurrent.modelVersionId, model);
    assert.equal(command.expectedCurrent.contentFingerprint, fingerprint);
    assert.equal(command.idempotencyKey, row.idempotency_key);
    assert.equal(digest(owner), row.request_sha256);
    assert.equal(row.receipt.schemaVersion, 'wfc.pf.cable-endpoint-stored.v1');
    if (row.receipt.status === 'closed') { closed++; continue; }
    assert.equal(row.receipt.status, 'saved');
    const receipt = cableEndpointReceiptSchema.parse(row.receipt.receipt), binding = receipt.binding.binding;
    assert.equal(receipt.projectId, project);
    assert.equal(receipt.actorId, row.actor_id);
    assert.equal(receipt.actorId, row.impact_actor);
    assert.equal(receipt.idempotencyKey, row.idempotency_key);
    assert.equal(receipt.idempotencyKey,row.impact_key);
    assert.equal(receipt.commandSha256, digest(command));
    assert.equal(receipt.commandSha256, row.command_sha256);
    assert.equal(receipt.expectedContextSha256, command.expectedContextSha256);
    assert.equal(receipt.expectedCableWriteRevision, command.expectedCableWriteRevision);
    assert.equal(receipt.cableId, owner.cableId);
    assert.equal(receipt.end, owner.end);
    assert.equal(norm(receipt.logicalName), norm(command.expectedLogicalName));
    assert.equal(receipt.locationImpact?.id, row.impact_id);
    assert.equal(binding.modelVersionId, model);
    assert.equal(binding.status, 'confirmed');
    assert.equal(binding.contentSha256, row.binding_sha);
    assert.equal(row.record?.bindingId, binding.id);
    assert.equal(row.record.bindingContentSha256, binding.contentSha256);
    assert.equal(row.record.locationId, receipt.locationId);
    assert.equal(row.record.originCableId, receipt.cableId);
    assert.equal(row.record.current.contentFingerprint, fingerprint);
    assert.equal(row.record.current.modelVersionId, model);
    assert.equal(row.record.id, row.impact_id);
    const {contentSha256, ...impactBody} = row.record;
    assert.equal(digest(impactBody), contentSha256);
    assert.equal(row.record_sha256, contentSha256);
    assert.ok(row.dispatch);
    saves.push({name:receipt.logicalName, location:receipt.locationId, current:row.current_head===binding.id,
      impact:row.impact_id, job:row.job_id, dispatch:row.dispatch, jobState:row.job_state,
      reasons:row.reason_codes??[], affected:receipt.impact.cableIds});
  }
  assert.ok(unique(commandRows, 'actor_id') <= 1, 'Multiple initiators matched the run marker');
  assert.equal(unique(saves,'impact'),saves.length);
  assert.equal(unique(saves,'location'),saves.length);
  assert.ok(saves.length <= expected);
  const impactIds = saves.map(s=>s.impact), jobIds = saves.map(s=>s.job).filter(Boolean);
  const items = await read(`SELECT i.impact_id,i.cable_id,i.eligible,t.impact_id=i.impact_id AND t.generation=i.generation AS latest,
    e.job_id,j.state AS job_state,j.failure AS job_failure,j.updated_at AS job_updated_at,
    (imp.record->>'authorityExpiresAt') AS impact_expires_at,x.state AS item_state,x.status AS item_status,
    x.message AS item_message,p.result->>'message' AS engine_message,p.result->>'errorCode' AS engine_error_code,
    d.status AS dispatch_status,d.reason_codes AS dispatch_reasons,
    c.cable_write_revision::text AS cable_revision,rc.revision::text AS control_revision,
    rc.manual_protected,rc.execution_locked,
    (COALESCE(c.install_length,0)>0 OR c.pull_date IS NOT NULL OR c.connected_from IS NOT NULL OR c.connected_to IS NOT NULL OR c.tested IS NOT NULL) AS started_execution,
    p.id AS proposal_id,p.status AS proposal_status,p.result#>'{route,success}'='true'::jsonb AS route_success,
    p.result->>'calculationMode' AS calculation_mode,p.result->>'status' AS response_status,
    a.status AS pair_state,a.reason_code AS pair_reason,a.receipt_id AS pair_receipt_id,
    n.reason_code AS admission_refusal
    FROM pf_location_impact_items i
    JOIN pf_location_impacts imp ON imp.project_id=i.project_id AND imp.id=i.impact_id
    JOIN cables c ON c.project_id=i.project_id AND c.id=i.cable_id
    LEFT JOIN pf_cable_routing_controls rc ON rc.project_id=i.project_id AND rc.cable_id=i.cable_id
    LEFT JOIN pf_location_impact_dispatch d ON d.project_id=i.project_id AND d.impact_id=i.impact_id
    LEFT JOIN pf_location_impact_targets t ON t.project_id=i.project_id AND t.cable_id=i.cable_id
    LEFT JOIN pf_location_impact_enrollments e ON e.project_id=i.project_id AND e.impact_id=i.impact_id
    LEFT JOIN pf_jobs j ON j.project_id=e.project_id AND j.id=e.job_id
    LEFT JOIN pf_job_items x ON x.project_id=e.project_id AND x.job_id=e.job_id AND x.cable_id=i.cable_id
    LEFT JOIN pf_proposals p ON p.project_id=x.project_id AND p.job_id=x.job_id AND p.cable_id=x.cable_id
    LEFT JOIN pf_automatic_pair_dispatch a ON a.project_id=x.project_id AND a.job_id=x.job_id AND a.cable_id=x.cable_id
    LEFT JOIN pf_automatic_pair_admission_decisions n ON n.project_id=x.project_id AND n.job_id=x.job_id AND n.cable_id=x.cable_id
    WHERE i.project_id=$1 AND i.impact_id=ANY($2::uuid[]) ORDER BY i.cable_id,i.generation`, [project,impactIds]);
  const latest = items.filter(i=>i.latest);
  const finalHeads = saves.filter(s=>s.current).length;
  assert.equal(latest.length,distinctCables(latest));
  const affected = new Set(saves.flatMap(s=>s.affected));
  const exactLocations = digest(saves.map(s=>norm(s.name)).sort())===expectedNamesHash;
  const exactAffected = digest([...affected].sort())===expectedAffectedHash;
  const allPlannedBothEndsSuccessful = digest(latest.filter(ok).map(i=>i.cable_id).sort())===expectedBothEndsHash;
  const liveImpacts = saves.filter(s=>['pending','collecting'].includes(s.dispatch)).length;
  const liveJobs = saves.filter(s=>['queued','running'].includes(s.jobState)).length;
  const livePairs = items.filter(pairPending);
  const settled = saves.length>0 && !liveImpacts && !liveJobs && !livePairs.length;
  const currentScope = scope?.id===model && scope?.revision==='2' && scope?.fingerprint===fingerprint;
  const report = {
    snapshotAt:new Date().toISOString(), project, modelVersionId:model, actorId:commandRows[0]?.actor_id??null,
    registryRevision:(await read('SELECT registry_revision::text AS rev FROM pf_project_state WHERE project_id=$1',[project]))[0]?.rev,
    currentScope, expectedLocations:expected, savedLocations:saves.length,
    expectedAffected:886, expectedBothEnds:807, exactPlannedLocations:exactLocations, exactPlannedAffectedCables:exactAffected,
    allPlannedBothEndsSuccessful,
    missingReceipts:expected-saves.length, closedCommands:closed, currentSavedHeads:finalHeads,
    affectedCables:affected.size, eligibleImpactMembers:distinctCables(items.filter(i=>i.eligible)),
    distinctImpacts:impactIds.length, dispatchStates:countBy(saves,s=>s.dispatch), dispatchReasons:countBy(saves.flatMap(s=>s.reasons),r=>r),
    distinctJobs:new Set(jobIds).size, jobStates:countBy(saves,s=>s.jobState),
    distinctCablesWithEngineResult:distinctCables(items.filter(i=>i.proposal_id)),
    distinctSuccessfulAtAnyPoint:distinctCables(items.filter(ok)),
    finalOwnedTargets:latest.length, finalCablesWithEngineResult:latest.filter(i=>i.proposal_id).length,
    successfulFinalRoutes:latest.filter(ok).length, finalEngineOutcomes:countBy(latest,i=>i.proposal_status),
    finalEngineCalculationModes:countBy(latest,i=>i.calculation_mode),
    finalItemOutcomes:countBy(latest,i=>i.item_status),
    finalRoutedWithoutPersistedPair:latest.filter(i=>ok(i)&&!pairWritten(i)).length,
    finalPairsWritten:latest.filter(pairWritten).length, distinctPairsWrittenAtAnyPoint:distinctCables(items.filter(pairWritten)),
    finalExplicitManualPreserved:latest.filter(i=>manualReasons.has(i.admission_refusal??i.pair_reason)).length,
    finalPairStates:countBy(latest,i=>i.pair_state), finalPairReasons:countBy(latest,i=>i.admission_refusal??i.pair_reason),
    liveImpacts,liveJobs,livePairs:livePairs.length,affectedWorkSettled:settled,
    runFullySettled:exactLocations && exactAffected && finalHeads===expected && currentScope && settled,
  };
  if (process.argv.includes('--details')) {
    report.locations=saves.map(({affected,...s})=>({...s,affectedCables:affected.length}));
    report.finalCableOutcomes=latest;
  }
  return report;
}
const client = new pg.Client({connectionString:process.env.DATABASE_URL, connectionTimeoutMillis:5000});
try {
  await client.connect();
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await client.query("SET LOCAL statement_timeout='30s'");
  console.log(JSON.stringify(await audit(client),null,2));
} finally {
  await client.query('ROLLBACK').catch(()=>{});
  await client.end();
}
