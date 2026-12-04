import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { PathFinderError } from './errors.js';
import type { AcceptedRows } from './acceptedBaselineRows.js';
import { readPendingPreparation } from './bulkPreparation.js';
import { canonicalJson, collectDependenciesForVersion, createTransactionDependencyReadCollector, hash, hasSyntheticProof,
  type TransactionDependencyReadCollector } from './dependencies.js';
import type { PathFinderRepository } from './repository.js';
import { defaultOptions, type createJobSchema, type BarrierDependencySnapshot, type DependencySnapshot, type JobPrincipal } from './jobContracts.js';
import { designLengthCompatibilityIssue,routeCompatibilityIssue,proposalRoutingPreferences } from './jobContracts.js';
import { assertLoginNotExpired, principalTransaction } from './auth.js';
import { requalifyAutomaticEndpointBindingsInTransaction } from './endpointBindingRequalification.js';
import { recoverCrossModelEndpointsInTransaction } from './crossModelEndpointRecovery.js';
import { isGrantPrincipal, grantProvenance, type OperationPrincipal } from './operationAuthority.js';
import { requireVersionedCalculationScope } from './routingScope.js';
import { collectDependencyBatchInTransaction, type DependencyBatch } from './dependencyBatch.js';
import { RECALCULATION_LIMITS, recalculationReasonSchema } from '../../shared/pathfinderRecalculation.js';
import { pauseRecalculationForJob, readRecalculationJobAuthority, requireEnrollmentAuthority, type RecalculationJobAdapter } from './recalculationRepository.js';
import { BARRIER_WRITE_UNVERIFIED_MESSAGE, readBarrierWriteEvidence, requireBarrierWriteEvidence, requireCurrentBarrierWriteScope } from './barrierWrites.js';
import { persistRevisionAdmission, prefetchAcceptedBaselines, verifyRevisionResultForProposal } from './revisionResultRepository.js';
import { isAutomaticEndpointCalculationPoint } from './endpointCalculationProvenance.js';
import { readProposalApplicability } from './proposalApplicability.js';
import { cancelLocationImpactForJob } from './locationImpactRepository.js';
import { readCurrentBarrierAdmissionIntent } from './barrierCalculationScope.js';
import { barrierHistoricalUnavailableMessage, isExpectedBarrierCurrentnessError } from './barrierCurrentness.js';
import { appendAutomaticPairMandatesInTransaction } from './automaticPairMandates.js';
import { automaticPairStatuses, retainedCableRouteSchema } from '../../shared/pathfinderAutomaticPair.js';
import { BULK_CALCULATION_SUBMISSION_LIMITS } from '../../shared/pathfinderCalculationSubmission.js';

type Row = Record<string,any>;
// The full admission history is separately paginated by Cable revision results.
// Keep the frequently refreshed state preview small: every returned proposal
// still performs the complete live dependency and authority validation below.
const RECENT_PROPOSAL_PREVIEW_LIMIT = 5;
const jobAutomaticUpdateSchema = z.object({ status: z.enum(automaticPairStatuses), receiptId: z.string().uuid().nullable(),
  reasonCode: recalculationReasonSchema.nullable() }).strict()
  .refine(value => ['written', 'already-written'].includes(value.status) === (value.receiptId !== null));
export function jobDto(row:Row) {
  return {id:row.id,projectId:row.project_id,kind:row.kind ?? 'calculate',status:row.state,total:row.total,completed:row.completed,
    cancelRequested:row.cancel_requested,failure:row.failure,attempts:row.attempts,createdAt:row.created_at,updatedAt:row.updated_at};
}
export async function proposalDto(client:PoolClient,row:Row,detail:boolean,readCurrent?:TransactionDependencyReadCollector) {
  const dependencies = row.dependencies as DependencySnapshot;
  let current:Awaited<ReturnType<typeof collectDependenciesForVersion>>|null;
  let unavailable: 'cable' | 'barriers' | 'cad-network' | null = null;
  try {current=await (readCurrent ? readCurrent(row.cable_id,dependencies.options,dependencies.schemaVersion)
    : collectDependenciesForVersion(client,row.project_id,row.cable_id,dependencies.options,dependencies.schemaVersion));}
  catch(error){
    // Readability is independent from current applicability. Only explicit
    // missing-cable/network/barrier-currentness refusals become stale history here;
    // authority, implementation and unknown failures still refuse the request.
    if(error instanceof PathFinderError&&error.code==='CABLE_NOT_FOUND'){current=null;unavailable='cable';}
    else if(error instanceof PathFinderError&&error.status===409&&['CAD_ROUTE_BASE_CHANGED','CAD_ROUTE_CATALOG_CHANGED'].includes(error.code)){
      current=null;unavailable='cad-network';
    }
    else if(dependencies.schemaVersion==='pathfinder.dependencies.v8'&&isExpectedBarrierCurrentnessError(error)){current=null;unavailable='barriers';}
    else throw error;
  }
  const enrollment=await readRecalculationJobAuthority(client,{projectId:row.project_id,jobId:row.job_id,cableId:row.cable_id});
  const stale = current===null || !current.dependencies || hash(current.dependencies) !== row.dependency_hash || enrollment.enrolled&&!enrollment.valid;
  const synthetic = await hasSyntheticProof(client,dependencies);
  const result = row.result, route = result.route;
  const revisionResult=await verifyRevisionResultForProposal(client,{projectId:row.project_id,proposalId:row.id,result,dependencies,proposalHash:row.proposal_hash});
  const applicability=await readProposalApplicability(client,{projectId:row.project_id,jobId:row.job_id,cableId:row.cable_id,
    proposalId:row.id,dependencyHash:row.dependency_hash,dependencyVersion:dependencies.schemaVersion,
    jobState:row.job_state,cancelRequested:row.cancel_requested,seal:revisionResult});
  const routingPreferences=proposalRoutingPreferences(dependencies.options);
  let endpointIssue: string | null = null;
  try { requireVersionedCalculationScope(dependencies); }
  catch (error) { endpointIssue = error instanceof PathFinderError ? error.message : 'Calculate and review a fresh proposal against current dependencies.'; }
  const barrierEvidence=readBarrierWriteEvidence(dependencies,result);
  const compatibilityIssue = (barrierEvidence?null:BARRIER_WRITE_UNVERIFIED_MESSAGE) ?? endpointIssue ?? (route ? routeCompatibilityIssue(route.routeText) : null)
    ?? (result.design != null ? designLengthCompatibilityIssue(result.design.designLengthMeters) : null)
    ?? (routingPreferences ? null : 'The original calculation preferences are unavailable. Calculate and review a fresh proposal.')
    ?? (revisionResult ? null : 'The immutable cable baseline and exact length components are unavailable for this historical result. Calculate a fresh proposal.');
  return {schemaVersion:'wfc.pf.proposal.v2',id:row.id,projectId:row.project_id,jobId:row.job_id,cableId:row.cable_id,status:row.status,
    proposalHash:row.proposal_hash,cableWriteRevision:dependencies.cableWriteRevision,stale,synthetic,engineeringAccepted:synthetic,
    acceptanceScope:synthetic ? 'local-synthetic-fixture' : 'manual-review',canApply:!stale && !compatibilityIssue && row.status === 'calculated' && route?.success===true && result.design != null && applicability.applicable,
    itemApplicability:applicability.evidence,
    compatibilityIssue,routingPreferences,
    message:unavailable==='cable' ? 'The cable no longer exists. This historical result remains available for inspection and cannot be applied.'
      : unavailable==='cad-network' ? 'The published CAD routes no longer match the current prepared network or tray catalog. This historical result remains available for inspection and cannot be applied. Withdraw and republish the affected CAD routes, then calculate again.'
      : unavailable==='barriers' ? barrierHistoricalUnavailableMessage : stale ? 'Dependencies changed. Calculate a fresh proposal.' : result.message,
    engineeringMessage:synthetic ? 'Synthetic local demonstration only.' : (dependencies.schemaVersion === 'pathfinder.dependencies.v6'||dependencies.schemaVersion === 'pathfinder.dependencies.v7'||dependencies.schemaVersion==='pathfinder.dependencies.v8')&&(isAutomaticEndpointCalculationPoint(dependencies.from)||isAutomaticEndpointCalculationPoint(dependencies.to))
      ? 'Automatic model endpoint candidates use approximate bounding-box anchors. Review their positions, route and length before explicit Apply. These endpoints have not been manually confirmed. Native engineering parity has not been performed.'
      : 'Manual review and explicit Apply are required for this exact proposal. Native engineering parity has not been performed.',
    design:result.design ?? null,lengthLedger:result.lengthLedger??null,
    ...(result.directSecondary ? { directSecondary: result.directSecondary } : {}),
    ...(result.schemaVersion==='pathfinder.model.response.v3'?{barriers:result.barriers,
      ...(result.barriers.directSecondary?.mode==='direct-secondary'?{directSecondary:result.barriers.directSecondary.distanceDecision}:{})}:{}),
    revisionResultHash:revisionResult?.revisionResultSha256??null,revisionBaselineHash:revisionResult?.baselineHash??null,
    ...(detail?{revisionResult}:{}),route:route ? {...route,pathPoints:undefined,...(detail ? {points:route.pathPoints.map((point:Row) => [point.x,point.y,point.z]),objectIds:[...new Set(route.segmentIds as string[])]} : {})} : null,
    calculationMode:result.calculationMode,
    provenance:{dependencyVersion:dependencies.schemaVersion,dependencyHash:row.dependency_hash,
      engineIdentity:['pathfinder.dependencies.v5','pathfinder.dependencies.v6','pathfinder.dependencies.v7','pathfinder.dependencies.v8'].includes(dependencies.schemaVersion)?('engineIdentity' in dependencies?dependencies.engineIdentity:null):null,
      ...(dependencies.schemaVersion==='pathfinder.dependencies.v6'||dependencies.schemaVersion==='pathfinder.dependencies.v7'||dependencies.schemaVersion==='pathfinder.dependencies.v8'?{endpointSources:{
        from:isAutomaticEndpointCalculationPoint(dependencies.from)?'automatic-model-candidate':'confirmed-shared-location',
        to:isAutomaticEndpointCalculationPoint(dependencies.to)?'automatic-model-candidate':'confirmed-shared-location',
      }}:{}),
      automatic:enrollment.enrolled?{generation:enrollment.generation,authorityEpoch:enrollment.authorityEpoch,current:enrollment.valid,reasonCode:enrollment.code}:null},
    ...(detail ? {dependencies,prepared:result.prepared ?? null,effectiveCategory:result.effectiveCategory ?? null} : {}),createdAt:row.created_at};
}

function batchHash(batch:DependencyBatch,timeout:number):string{
  // Keep the canonical digest of existing jobs without building a single string
  // containing the dependencies of every cable in a large submission.
  const digest = createHash('sha256').update('{"items":[');
  for (const [index, item] of batch.items.entries()) {
    if (index > 0) digest.update(',');
    digest.update(canonicalJson({id:item.id,dependencies:item.dependencies,status:item.status,cableWriteRevision:item.cable.cable_write_revision}));
  }
  return digest.update(`],"timeoutMilliseconds":${canonicalJson(timeout)}}`).digest('hex');
}
async function admissionModelRef(client:PoolClient,projectId:string){
  const row=(await client.query<{id:string;selectionRevision:string;contentFingerprint:string}>(`SELECT m.id,s.selection_revision::text AS "selectionRevision",m.content_fingerprint AS "contentFingerprint"
    FROM project_model_selections s JOIN model_versions m ON m.project_id=s.project_id AND m.id=s.active_model_version_id WHERE s.project_id=$1`,[projectId])).rows[0];
  return row??null;
}
type BulkSubmission = {id:string;sha256:string};

export type BulkPreparation = {
  chunk: number; cache?: AcceptedRows; signal?: AbortSignal; report(done: number, total: number, stage?: 'reading'|'validating'): Promise<void>;
  finish(client: PoolClient): Promise<void>;
};
export async function insertCalculationBatch(client:PoolClient,projectId:string,who:OperationPrincipal,batch:DependencyBatch,timeout:number,requestHash:string,bounds:{signal?:AbortSignal;deadline:number},admission:{kind:'manual'|'automatic'|'location-impact';generation:string|null;bulkSubmission?:BulkSubmission;preparation?:BulkPreparation}={kind:'manual',generation:null}):Promise<string>{
  const check=()=>{bounds.signal?.throwIfAborted();if(Date.now()>bounds.deadline)throw new PathFinderError('RECALCULATION_COLLECTION_DEADLINE',503);};check();
  const bulkSubmission=admission.bulkSubmission;
  const id=bulkSubmission?.id??randomUUID(),blocked=batch.items.filter(item=>!item.dependencies).length;
  await client.query(`INSERT INTO pf_jobs(id,project_id,requested_by,login_id,login_expires_at,state,total,completed,options,timeout_ms,request_hash,authority_kind,grant_provenance,bulk_submission_sha256,bulk_submission_registry_revision)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,[id,projectId,who.userId,who.loginId??null,isGrantPrincipal(who)?null:new Date(who.loginExpiresAt),blocked===batch.items.length?'complete':'queued',batch.items.length,blocked,batch.options,timeout,requestHash,isGrantPrincipal(who)?'calculation-grant':'current-login',isGrantPrincipal(who)?grantProvenance(who):null,bulkSubmission?.sha256??null,bulkSubmission?batch.registryRevision:null]);
  const itemChunkBytes = 8 * 1024 ** 2;
  let rows: string[] = [];
  let bytes = 2;
  const insertItems = async () => {
    check();
    await client.query(`INSERT INTO pf_job_items(project_id,job_id,cable_id,state,dependencies,status,message)
      SELECT $1::uuid,$2::uuid,x.cable_id,x.state,x.dependencies,x.status,x.message FROM jsonb_to_recordset($3::jsonb)
      AS x(cable_id uuid,state text,dependencies jsonb,status text,message text)`,[projectId,id,`[${rows.join(',')}]`]);
    rows = [];
    bytes = 2;
  };
  for (const item of batch.items) {
    const row = JSON.stringify({cable_id:item.id,state:item.dependencies?'waiting':'blocked',dependencies:item.dependencies,status:item.status,message:item.message});
    const rowBytes = Buffer.byteLength(row);
    if (rows.length && (rows.length === RECALCULATION_LIMITS.cableChunk || bytes + 1 + rowBytes > itemChunkBytes)) await insertItems();
    bytes += Number(rows.length > 0) + rowBytes;
    rows.push(row);
  }
  if (rows.length) await insertItems();
  check();
  await persistRevisionAdmission(client,{projectId,jobId:id,kind:admission.kind,generation:admission.generation,inputSha256:requestHash,items:batch.items,options:batch.options,modelRef:await admissionModelRef(client,projectId)},admission.preparation);
  return id;
}

/** Called only inside the scheduler's current-principal transaction; scheduler state locks LAST. */
export const createAutomaticJobInTransaction:RecalculationJobAdapter['createInTransaction']=async(client,input)=>{
  const continuous = input.automaticPairSource?.authorization.runUntil === 'login-expiry';
  const deadline = Math.min(input.deadline ?? Infinity, Date.now() + (continuous
    ? BULK_CALCULATION_SUBMISSION_LIMITS.admissionMilliseconds : RECALCULATION_LIMITS.collectionMilliseconds));
  const {barrierRouting:_previousIntent,...mathPreferences}=input.preferences;
  // Browser-closed work always derives the current publication with drilling off.
  // Historical or expired preferences cannot downgrade a fresh calculation.
  const options={...defaultOptions,...mathPreferences,
    barrierRouting:await readCurrentBarrierAdmissionIntent(client,input.projectId,false)};
  const batch=await collectDependencyBatchInTransaction(client,{projectId:input.projectId,options,signal:input.signal,deadline,
    dependencyVersion:'pathfinder.dependencies.v8', ...(continuous ? { continuous } : {}) });
  const inputSha256=batchHash(batch,input.timeoutMilliseconds),readyCables=batch.items.filter(item=>item.dependencies).length;
  const reasonCodes=[...new Set(batch.items.filter(item=>!item.dependencies).map(item=>item.status.toUpperCase()))].sort();
  input.signal.throwIfAborted();
  if(Date.now()>deadline)throw new PathFinderError('RECALCULATION_COLLECTION_DEADLINE',503);
  // Collection already owns all target cable FOR UPDATE locks and the caller
  // owns project/user/login. Acquire the remaining global installation guard
  // before the scheduler latch; mandate admission only reacquires these locks.
  if(input.automaticPairSource){
    if(isGrantPrincipal(input.principal))throw new PathFinderError('AUTOMATIC_PAIR_HUMAN_AUTHORITY_REQUIRED',403);
    await client.query('/* automatic-generation:installation-lock */ SELECT installation_epoch FROM pf_installation_state WHERE singleton=true FOR SHARE');
  }
  await input.beforeInsert();
  // beforeInsert has already validated this exact generation and owns the
  // scheduler latch. Every scope, including an all-blocked one, gets a baseline.
  const generation=(await client.query<{generation:string}>('SELECT desired_generation::text AS generation FROM pf_recalculation_state WHERE project_id=$1',[input.projectId])).rows[0]?.generation;
  if(generation===undefined)throw new PathFinderError('REVISION_GENERATION_REQUIRED',409);
  const jobId=readyCables?await insertCalculationBatch(client,input.projectId,input.principal,batch,input.timeoutMilliseconds,inputSha256,{signal:input.signal,deadline},{kind:'automatic',generation}):null;
  if(jobId&&input.automaticPairSource){
    if(isGrantPrincipal(input.principal)||input.automaticPairSource.generation!==generation)throw new PathFinderError('AUTOMATIC_OUTPUT_AUTHORITY_CHANGED',409);
    await appendAutomaticPairMandatesInTransaction(client,{projectId:input.projectId,jobId,principal:input.principal,
      policy:input.automaticPairSource.authorization.policy,requestSha256:inputSha256,source:input.automaticPairSource,
      items:batch.items.flatMap(item=>item.dependencies?[{cableId:item.id,cableWriteRevision:item.cable.cable_write_revision,dependencyHash:hash(item.dependencies)}]:[])
        .sort((a,b)=>a.cableId<b.cableId?-1:1)},()=>{input.signal.throwIfAborted();if(Date.now()>deadline)throw new PathFinderError('RECALCULATION_COLLECTION_DEADLINE',503);});
  }
  if(!jobId)await persistRevisionAdmission(client,{projectId:input.projectId,jobId:null,generation,kind:'automatic',inputSha256,items:batch.items,options:batch.options,modelRef:await admissionModelRef(client,input.projectId)});
  return{jobId,inputSha256,duplicate:false,readyCables,blockedCables:batch.items.length-readyCables,total:batch.items.length,reasonCodes};
};

/** Only call while holding the project mutex and current login authority. */
async function readBulkSubmission(client:PoolClient,projectId:string,accountId:string,submission:BulkSubmission) {
  const job=(await client.query<{requested_by:string;bulk_submission_sha256:string|null;registry_revision:string|null}>(`/* bulk-submission:by-id */
    SELECT requested_by,bulk_submission_sha256,bulk_submission_registry_revision::text AS registry_revision
    FROM pf_jobs WHERE project_id=$1 AND id=$2`,[projectId,submission.id])).rows[0];
  if(!job)return null;
  if(job.requested_by!==accountId||job.bulk_submission_sha256!==submission.sha256||job.registry_revision===null)
    throw new PathFinderError('BULK_SUBMISSION_CONFLICT',409,'This calculation submission ID already belongs to a different request.');
  return {jobId:submission.id,duplicate:true,registryRevision:job.registry_revision};
}

export function createPathFinderJobs(pool:Pool,registry:PathFinderRepository) {
  return {
    createInTransaction:createAutomaticJobInTransaction,
    async create(projectId:string,who:JobPrincipal,input:z.infer<typeof createJobSchema>,preparation?:BulkPreparation) {
      if(!input.options?.barrierRouting)throw new PathFinderError('BARRIER_ROUTING_INTENT_REQUIRED',409,
        'Refresh Path Finder and configure the current barriers, or explicitly enable drilling for this calculation.');
      const bulkSubmission = input.submissionId ? {id:input.submissionId,sha256:hash(input)} : undefined;
      const rethrowScopeError = (error:unknown):never => {
        if (bulkSubmission && input.cableIds && error instanceof PathFinderError && error.status === 404 && error.code === 'CABLE_NOT_FOUND')
          throw new PathFinderError('CABLE_NOT_FOUND',409,'The selected cable list changed. Refresh the filter and start the recalculation again.');
        throw error;
      };
      const legacyMatch = bulkSubmission ? null : await registry.match(projectId,who,input.expectedRegistryRevision,input.cableIds);
      if (preparation) {
        preparation.cache=await prefetchAcceptedBaselines(pool,projectId,who,input.cableIds,preparation.chunk,
          Date.now()+BULK_CALCULATION_SUBMISSION_LIMITS.preparationMilliseconds,
          (done,total)=>preparation.report(done,total,'reading'),preparation.signal);
        await preparation.report(0,0,'validating');
      }
      return principalTransaction(pool,projectId,who,async client => {
        if(bulkSubmission){
          const existing=await readBulkSubmission(client,projectId,who.userId,bulkSubmission);
          if(existing){await preparation?.finish(client);return existing;}
        }
        await client.query("SET LOCAL lock_timeout='3000ms';SET LOCAL statement_timeout='15000ms';SET LOCAL idle_in_transaction_session_timeout='30000ms'");
        const bulkDeadline=bulkSubmission ? Date.now()+BULK_CALCULATION_SUBMISSION_LIMITS.admissionMilliseconds : undefined;
        const checkBulkDeadline=()=>{preparation?.signal?.throwIfAborted();if(bulkDeadline!==undefined&&Date.now()>bulkDeadline)throw new PathFinderError('RECALCULATION_COLLECTION_DEADLINE',503);};
        // A keyed submission owns the project mutex from the receipt lookup
        // through matching and admission. A retry cannot observe a committed
        // registry change from its original invocation without its job receipt.
        const matched = legacyMatch ?? await registry.match(projectId,who,input.expectedRegistryRevision,input.cableIds,client,checkBulkDeadline).catch(rethrowScopeError);
        const revision = (await client.query<Row>('SELECT registry_revision::text FROM pf_project_state WHERE project_id=$1 FOR UPDATE',[projectId])).rows[0];
        if (revision.registry_revision !== matched.registryRevision) throw new PathFinderError('REGISTRY_CONFLICT',409);
        const deadline=bulkDeadline??Date.now()+RECALCULATION_LIMITS.collectionMilliseconds;
        if (input.force && input.automaticPairPolicy && (input.cableIds === undefined || bulkSubmission)) {
          // Freeze dependencies after checking retained endpoints. A filtered
          // submission only checks the shared locations used by its cables.
          checkBulkDeadline();
          const recovery = new AbortController();
          const recoverySignal = preparation?.signal ? AbortSignal.any([recovery.signal,preparation.signal]) : recovery.signal;
          const timer = setTimeout(() => recovery.abort(new PathFinderError('RECALCULATION_COLLECTION_DEADLINE',503)),
            Math.max(0,deadline-Date.now()));
          try {
            if (input.cableIds) {
              await requalifyAutomaticEndpointBindingsInTransaction(client,projectId,who,recoverySignal,{cableIds:input.cableIds});
            } else {
              await requalifyAutomaticEndpointBindingsInTransaction(client,projectId,who,recoverySignal);
              await recoverCrossModelEndpointsInTransaction(client,projectId,who,recoverySignal);
            }
          } finally { clearTimeout(timer); }
        }
        const batch=await collectDependencyBatchInTransaction(client,{projectId,options:input.options??{...defaultOptions},cableIds:input.cableIds,deadline,signal:preparation?.signal,
          // Explicit Recalculate rechecks saved routes as well as empty ones.
          // Continuous enrollment's historical exclusions never narrow this run.
          continuous:false,dependencyVersion:'pathfinder.dependencies.v8',bulkSubmission:bulkSubmission!==undefined}).catch(rethrowScopeError);
        const calculationSha256=batchHash(batch,input.timeoutMilliseconds??60000);
        // A write policy is exact request authority, never a mathematical input.
        // Historical requests without it retain their original hash and meaning.
        const requestHash=input.automaticPairPolicy ? hash({schemaVersion:'wfc.pf.automatic-pair-job-request.v1',
          automaticPairPolicy:input.automaticPairPolicy,options:batch.options,calculationSha256}) : calculationSha256;
        if (!input.force) {
          const latest=(await client.query<Row>("SELECT id,state,cancel_requested,request_hash FROM pf_jobs WHERE project_id=$1 AND kind='calculate' ORDER BY created_at DESC,id DESC LIMIT 1",[projectId])).rows[0];
          if (latest && (latest.state==='cancelled' || latest.cancel_requested || latest.state==='failed' && latest.request_hash===requestHash))
            return {jobId:latest.id,duplicate:true,paused:true,registryRevision:matched.registryRevision};
        }
        const existing = (await client.query<Row>(`SELECT id FROM pf_jobs WHERE project_id=$1 AND requested_by=$2 AND login_id=$3 AND request_hash=$4
          AND kind='calculate' AND state IN ('queued','running','complete') ORDER BY created_at DESC LIMIT 1`,[projectId,who.userId,who.loginId,requestHash])).rows[0];
        if (existing && !input.force) return {jobId:existing.id,duplicate:true,registryRevision:matched.registryRevision};
        checkBulkDeadline();
        if(Date.now()>deadline)throw new PathFinderError('RECALCULATION_COLLECTION_DEADLINE',503);
        const jobId=await insertCalculationBatch(client,projectId,who,batch,input.timeoutMilliseconds??60000,requestHash,{deadline,signal:preparation?.signal},
          {kind:'manual',generation:null,bulkSubmission,preparation});
        if(input.automaticPairPolicy&&batch.items.some(item=>item.dependencies))await appendAutomaticPairMandatesInTransaction(client,{projectId,jobId,principal:who,
          policy:input.automaticPairPolicy,requestSha256:requestHash,
          source:bulkSubmission ? {kind:'explicit-job',bulkSubmission:true} : {kind:'explicit-job'},
          items:batch.items.flatMap(item=>item.dependencies?[{cableId:item.id,cableWriteRevision:item.cable.cable_write_revision,
            dependencyHash:hash(item.dependencies)}]:[]).sort((a,b)=>a.cableId<b.cableId?-1:1)},()=>{if(Date.now()>deadline)throw new PathFinderError('RECALCULATION_COLLECTION_DEADLINE',503);});
        await preparation?.finish(client);
        return {jobId,duplicate:false,registryRevision:batch.registryRevision};
      },{persistedLogin:!!preparation});
    },
    async latestBulkSubmission(projectId:string,who:JobPrincipal) {
      return principalTransaction(pool,projectId,who,async client=>{
        const latest=(await client.query<{id:string;filtered:boolean;canStop:boolean}>(`
          SELECT id, filtered, can_stop AS "canStop" FROM (
            SELECT b.id, b.created_at, COALESCE(b.filtered, b.request ? 'cableIds', false) AS filtered,
              b.actor_id=$2 AS can_stop, b.state IN ('waiting','preparing') AS active
            FROM pf_bulk_preparations b WHERE b.project_id=$1 AND b.state<>'submitted'
            UNION ALL
            SELECT j.id, COALESCE(b.created_at, j.created_at), COALESCE(b.filtered, false), true,
              j.state IN ('queued','running') OR EXISTS (
                SELECT 1 FROM pf_automatic_pair_dispatch d WHERE d.project_id=j.project_id AND d.job_id=j.id
                  AND (d.status IN ('pending','running') OR (d.status='unknown' AND NOT j.cancel_requested))
              )
            FROM pf_jobs j LEFT JOIN pf_bulk_preparations b ON b.project_id=j.project_id AND b.id=j.id
              AND b.request_sha256=j.bulk_submission_sha256
            WHERE j.project_id=$1 AND j.kind='calculate' AND j.bulk_submission_sha256 IS NOT NULL
          ) bulk_jobs ORDER BY active DESC, created_at DESC, id DESC LIMIT 1`,[projectId,who.userId])).rows[0];
        return latest ?? null;
      },{sharedProject:true});
    },
    async legacyBulkSubmission(projectId:string,who:JobPrincipal) {
      return principalTransaction(pool,projectId,who,async client=>{
        // Old clients did not persist a correlation ID. Require retained proof
        // of explicit output authority and coverage of the current cable list.
        const job=(await client.query<{id:string}>(`/* bulk-submission:legacy */
          SELECT j.id FROM pf_jobs j
          JOIN pf_revision_admissions a ON a.project_id=j.project_id AND a.job_id=j.id
          WHERE j.project_id=$1 AND j.requested_by=$2 AND j.kind='calculate' AND j.bulk_submission_sha256 IS NULL
            AND a.kind='manual' AND j.total>1
            AND EXISTS(SELECT 1 FROM pf_automatic_pair_mandates m WHERE m.project_id=j.project_id AND m.job_id=j.id
              AND m.actor_id=j.requested_by AND m.login_id=j.login_id AND m.record#>>'{source,kind}'='explicit-job')
            AND EXISTS(SELECT 1 FROM cables c WHERE c.project_id=j.project_id)
            AND NOT EXISTS(SELECT 1 FROM cables c WHERE c.project_id=j.project_id AND NOT EXISTS(
              SELECT 1 FROM pf_job_items i WHERE i.project_id=j.project_id AND i.job_id=j.id AND i.cable_id=c.id))
          ORDER BY j.created_at DESC,j.id DESC LIMIT 1`,[projectId,who.userId])).rows[0];
        return {jobId:job?.id??null};
      });
    },
    async state(projectId:string,who:JobPrincipal) {
      return principalTransaction(pool,projectId,who,async client => {
        const jobs = await client.query<Row>('SELECT * FROM pf_jobs WHERE project_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100',[projectId]);
        const proposals = await client.query<Row>(`SELECT p.*,j.state AS job_state,j.cancel_requested FROM pf_proposals p JOIN pf_jobs j ON j.project_id=p.project_id AND j.id=p.job_id
          WHERE p.project_id=$1 ORDER BY p.created_at DESC,p.id DESC LIMIT ${RECENT_PROPOSAL_PREVIEW_LIMIT}`,[projectId]);
        const readCurrent = createTransactionDependencyReadCollector(client, projectId);
        const values = []; for (const proposal of proposals.rows) values.push(await proposalDto(client,proposal,false,readCurrent));
        return {jobs:jobs.rows.map(jobDto),proposals:values};
      });
    },
    async get(projectId:string,who:JobPrincipal,jobId:string) {
      return principalTransaction(pool,projectId,who,async client => {
        const row = (await client.query<Row>(`SELECT j.*, COALESCE(b.created_at, j.created_at) AS run_started_at
          FROM pf_jobs j LEFT JOIN pf_bulk_preparations b ON b.id=j.id AND b.project_id=j.project_id
            AND b.request_sha256=j.bulk_submission_sha256
          WHERE j.project_id=$1 AND j.id=$2`,[projectId,jobId])).rows[0];
        if (!row) {
          const preparation=await readPendingPreparation(client,projectId,null,jobId);
          if (preparation) return preparation;
          throw new PathFinderError('JOB_NOT_FOUND',404);
        }
        const items = await client.query<Row>(`/* job-output-items */ SELECT i.cable_id,i.state,i.status,i.message,p.id AS proposal_id,
          COALESCE(d.status,CASE WHEN a.reason_code IS NOT NULL THEN 'review-required' END) AS automatic_update_status,
          d.updated_at AS automatic_update_at,
          d.receipt_id AS automatic_update_receipt,CASE WHEN d.status IS NOT NULL THEN d.reason_code ELSE a.reason_code END AS automatic_update_reason,
          CASE WHEN c.id IS NULL OR d.status IN ('pending','running','written','already-written','unchanged') THEN NULL
            WHEN NULLIF(btrim(c.routing),'') IS NULL THEN 'none'
            WHEN rc.manual_protected AND rc.manual_routing=c.routing THEN 'manual'
            WHEN rc.execution_locked THEN 'execution'
            ELSE 'saved' END AS retained_route
          FROM pf_job_items i LEFT JOIN pf_automatic_pair_dispatch d ON d.project_id=i.project_id AND d.job_id=i.job_id AND d.cable_id=i.cable_id
          LEFT JOIN pf_automatic_pair_admission_decisions a ON a.project_id=i.project_id AND a.job_id=i.job_id AND a.cable_id=i.cable_id
          LEFT JOIN pf_proposals p ON p.project_id=i.project_id AND p.job_id=i.job_id AND p.cable_id=i.cable_id
          LEFT JOIN cables c ON i.status='calculated' AND c.project_id=i.project_id AND c.id=i.cable_id
          LEFT JOIN pf_cable_routing_controls rc ON rc.project_id=c.project_id AND rc.cable_id=c.id
          WHERE i.project_id=$1 AND i.job_id=$2 ORDER BY i.cable_id`,[projectId,jobId]);
        const terminal = ['complete','cancelled','failed'].includes(row.state);
        const writesPending = items.rows.some(item => ['pending','running'].includes(item.automatic_update_status)
          || (item.automatic_update_status === 'unknown' && !row.cancel_requested));
        const finishedAt = terminal && !writesPending
          ? items.rows.reduce<Date | string>((latest, item) => item.automatic_update_at &&
              new Date(item.automatic_update_at).getTime() > new Date(latest).getTime() ? item.automatic_update_at : latest, row.updated_at)
          : null;
        return {...jobDto(row),startedAt:row.run_started_at ?? row.created_at,finishedAt,items:items.rows.map(item => {
          const value = {cableId:item.cable_id,status:item.status,state:item.state,message:item.message,
            ...(item.proposal_id ? {proposalId:z.string().uuid().parse(item.proposal_id)} : {}),
            ...(item.retained_route ? {retainedRoute:retainedCableRouteSchema.parse(item.retained_route)} : {})};
          if (item.automatic_update_status == null) return value;
          const update = jobAutomaticUpdateSchema.safeParse({status:item.automatic_update_status,receiptId:item.automatic_update_receipt??null,reasonCode:item.automatic_update_reason??null});
          if (!update.success) throw new PathFinderError('JOB_AUTOMATIC_UPDATE_INVALID',500);
          return {...value,automaticUpdate:update.data};
        })};
      },{snapshot:true});
    },
    async cancel(projectId:string,who:JobPrincipal,jobId:string) {
      return principalTransaction(pool,projectId,who,async client => {
        const row = (await client.query<Row>(`UPDATE pf_jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,updated_at=NOW()
          WHERE project_id=$1 AND id=$2 RETURNING *`,[projectId,jobId])).rows[0];
        if (!row) throw new PathFinderError('JOB_NOT_FOUND',404);
        await pauseRecalculationForJob(client,{projectId,jobId});
        await cancelLocationImpactForJob(client,{projectId,jobId});
        return jobDto(row);
      });
    },
    async proposal(projectId:string,who:JobPrincipal,proposalId:string) {
      return principalTransaction(pool,projectId,who,async client => {
        const row = (await client.query<Row>(`SELECT p.*,j.state AS job_state,j.cancel_requested FROM pf_proposals p JOIN pf_jobs j ON j.project_id=p.project_id AND j.id=p.job_id WHERE p.project_id=$1 AND p.id=$2`,[projectId,proposalId])).rows[0];
        if (!row) throw new PathFinderError('PROPOSAL_NOT_FOUND',404);
        return proposalDto(client,row,true);
      });
    },
    async review(projectId:string,who:JobPrincipal,proposalId:string,expectedProposalHash:string) {
      return principalTransaction(pool,projectId,who,async client => {
        const row = (await client.query<Row>(`SELECT p.*,j.state AS job_state,j.cancel_requested FROM pf_proposals p JOIN pf_jobs j ON j.project_id=p.project_id AND j.id=p.job_id WHERE p.project_id=$1 AND p.id=$2 FOR SHARE OF p,j`,[projectId,proposalId])).rows[0];
        if (!row) throw new PathFinderError('PROPOSAL_NOT_FOUND',404);
        if (row.proposal_hash !== expectedProposalHash) throw new PathFinderError('PROPOSAL_HASH_CONFLICT',409);
        const frozen=row.dependencies as DependencySnapshot;
        requireBarrierWriteEvidence(frozen,row.result);
        const identity=await requireCurrentBarrierWriteScope(client,frozen as BarrierDependencySnapshot);
        const current=await collectDependenciesForVersion(client,projectId,row.cable_id,frozen.options,frozen.schemaVersion,true,identity);
        if(!current.dependencies||hash(current.dependencies)!==row.dependency_hash)throw new PathFinderError('PROPOSAL_STALE',409);
        await requireEnrollmentAuthority(client,{projectId,jobId:row.job_id,cableId:row.cable_id});
        const proposal = await proposalDto(client,row,true);
        if (proposal.stale) throw new PathFinderError('PROPOSAL_STALE',409);
        if (!proposal.canApply) throw new PathFinderError('PROPOSAL_NOT_APPLICABLE',409,'Only a complete applicable proposal can be confirmed for review.');
        const sealed=await verifyRevisionResultForProposal(client,{projectId,proposalId,result:row.result,dependencies:row.dependencies,proposalHash:row.proposal_hash});
        if(!sealed||!sealed.ledgerHash)throw new PathFinderError('REVISION_RESULT_REVIEW_REQUIRED',409);
        const reviewId = randomUUID(); await client.query(`INSERT INTO pf_reviews(id,project_id,proposal_id,actor_id,proposal_hash,validation_method,revision_result_sha256,review_login_id,review_dependency_sha256)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[reviewId,projectId,proposalId,who.userId,expectedProposalHash,proposal.synthetic?'synthetic-fixture':'manual-review',sealed.revisionResultSha256,who.loginId,sealed.dependencyHash]);
        await requireCurrentBarrierWriteScope(client,frozen as BarrierDependencySnapshot);
        await requireEnrollmentAuthority(client,{projectId,jobId:row.job_id,cableId:row.cable_id});
        assertLoginNotExpired(who);
        return {reviewId,proposal};
      });
    },
  };
}
export type PathFinderJobs = ReturnType<typeof createPathFinderJobs>;
