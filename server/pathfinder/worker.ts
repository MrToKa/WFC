import { randomUUID } from 'node:crypto';
import type { Client, Pool, PoolClient } from 'pg';
import { setTimeout as delay } from 'node:timers/promises';
import { createConfiguredEngineExecutor, type EngineExecutor } from './engineSession.js';
import { createCalculationPhaseTimings, type CalculationPhase } from './calculationPhaseTimings.js';
import { collectDependenciesForVersion, geometryHash, hash, verifiedDesignOnlyChange } from './dependencies.js';
import { readSnapshot } from './storage.js';
import { engineResponseSchema, type DependencySnapshot, type EngineResponse } from './jobContracts.js';
import type { PathFinderJobs } from './jobs.js';
import { PathFinderError } from './errors.js';
import { operationTransaction, isGrantPrincipal } from './operationAuthority.js';
import { acquireGrantJobExecution, GrantJobClaimOutcomeUnknownError, type GrantJobExecution } from './grantWorkerAuthority.js';
import { retainGrantWorkerRecovery } from './grantWorkerRecovery.js';
import { requireCalculationGrant } from './calculationAuthority.js';
import { collectLookupDependencies, type LookupDependencies } from './lookups.js';
import { engineProjectSettings } from './settings.js';
import { collectPreviewDependencies, previewEngineRequest, requirePreviewEngineStrategy, type PreviewDependencies } from './previews.js';
import { requireVersionedCalculationScope } from './routingScope.js';
import { readRecalculationJobAuthority, requireEnrollmentAuthority } from './recalculationRepository.js';
import { calculationEngineIdentity, barrierCalculationEngineIdentity, mixedBarrierCalculationEngineIdentity } from './calculationEngineIdentity.js';
import { supportedBarrierExecutionSchema, type AnyBarrierRuntimeContext } from '../../shared/pathfinderBarrierSupported.js';
import { claimCalculationSlice, finishCalculationSlice, nextCalculationItem } from './workerScheduling.js';
import { createPreparationEngineLane } from './preparationEngineLane.js';
import type { EngineInvocation } from './engineSession.js';
import type { CalculationEngineIdentity } from '../../shared/pathfinderEngineIdentity.js';
import { requireCalculationLengthLedger } from './lengthLedger.js';
import { readRevisionBaseline, sealRevisionResult, verifyRevisionResultForProposal } from './revisionResultRepository.js';
import { DIRECT_SECONDARY_POLICY, directSecondaryDecisionSchema } from '../../shared/pathfinderDirectSecondary.js';
import { directSecondaryPolicyForScope, requireDirectSecondaryStrategy } from './directSecondaryStrategy.js';
import { requireBarrierEngineStrategy } from './barrierStrategy.js';
import { isExpectedBarrierCurrentnessError } from './barrierCurrentness.js';
import { publishAutoLength } from './autoLengthStore.js';
import { requireCurrentBarrierWriteScope } from './barrierWrites.js';
import { createVerifiedSameEndpointReuse, readVerifiedSameEndpointCurrent, type VerifiedSameEndpointReuse } from './verifiedSameEndpointReuse.js';
import { readEndpointBundlePlan, type BundleRoute } from './cableRouteBundles.js';
import { withEndpointBundle, bundleRouteMatches, bundleReview } from './bundleRoutingPolicy.js';
import { createCapacityBatchCache, type CapacityBatchCache } from './capacityBatchCache.js';
import { readTrayCapacityRouting, type TrayCapacityRoutingContext } from './trayCapacityRouting.js';
import { executeCapacityRouting, capacityExclusionHint, rememberCapacityExclusions, withNativeRoutingQuery, withTraySelectionInputs, isParallelPowerCalculation } from './capacityRoutingExecution.js';
import { sameEndpointComputationKey } from './sameEndpointCalculationReuse.js';
import { isCapacityNoPathResult } from './capacityClearWrite.js';
import { isPermittedCablePurposeRoute } from '../../shared/routingCablePurposes.js';
import { routingEngineCategory } from '../../shared/pathfinderCableEligibility.js';
import { blockedEquipmentSides, readEquipmentCentreCandidates, probeEquipmentCentreFallback, appendEquipmentCentreProbe,
  retireCentreSupersededJob, type CentreFallbackProbe } from './equipmentCentreFallback.js';
import { matchesBulkEquipmentCentreAdmission } from './equipmentCentreAdmission.js';
import { endpointCalculationPoint } from './endpointCalculationProvenance.js';
export const nextAutomaticCursor = (rows:Array<{project_id:string}>):string|null => rows.length===5 ? rows.at(-1)!.project_id : null;
/** Successful geometry follows the same capacity settlement rule everywhere.
 * Unknown drawing/category data stays a diagnostic warning; only an assessed
 * blocked route prevents publication or a verified centre source assignment. */
export function calculatedRouteCapacityBlocked(assessment:Pick<ReturnType<TrayCapacityRoutingContext['evaluate']>,'blockedRouteCodes'>):boolean{
  return assessment.blockedRouteCodes.length>0;
}

type Row = Record<string,any>;
/** A failed join is an ownership failure, never a normal per-cable engine result. */
function unconfirmedEngineJoin(error:unknown):boolean {
  return error!==null&&typeof error==='object'&&(error as {code?:unknown}).code==='ENGINE_SESSION_REAP_FAILED';
}
function implementationRestartRequired(error:unknown):boolean {
  return error!==null&&typeof error==='object'&&(error as {code?:unknown}).code==='ENGINE_IMPLEMENTATION_RESTART_REQUIRED';
}
/** Purpose-aware snapshots retain the original MTO but need an internal engine
 * class when that optional reporting field is empty or custom. Historical
 * snapshots keep their exact category and strategy interpretation. */
function cableEngineCategory(dependencies:DependencySnapshot):string|null {
  const mto=dependencies.cableInputs.mto;
  return 'cablePurposeRouting' in dependencies && dependencies.cablePurposeRouting
    && !['MV','LV','Control','Instrumentation'].includes(mto??'') ? routingEngineCategory(mto) : mto;
}
/** The admitted engine identity, never route text or mutable UI, selects the strategy. */
export function cableDirectSecondaryPolicy(dependencies:DependencySnapshot):typeof DIRECT_SECONDARY_POLICY|null {
  if(dependencies.schemaVersion==='pathfinder.dependencies.v8')return ['LV','Control','Instrumentation'].includes(cableEngineCategory(dependencies)??'')?DIRECT_SECONDARY_POLICY:null;
  return directSecondaryPolicyForScope({category:cableEngineCategory(dependencies),engineIdentity:'engineIdentity' in dependencies?dependencies.engineIdentity:null});
}
function requireCablePurposeRoute(response:EngineResponse,dependencies:DependencySnapshot):void {
  const permission='cablePurposeRouting' in dependencies?dependencies.cablePurposeRouting:undefined;
  if(permission&&response.route&&(response.route.routeText!==response.route.routeCodes.join('')
    ||!isPermittedCablePurposeRoute(response.route.routeCodes,permission.allowedRouteCodes)))
    throw new PathFinderError('ENGINE_CABLE_PURPOSE_INVALID',502,'The calculated route contains a tray that is not permitted for this cable Purpose.');
}
/** A legacy failure may occur before geometry exists; successful opt-in may never silently become legacy. */
export function requireCableEngineStrategy(response:EngineResponse,dependencies:DependencySnapshot):void {
  requireCablePurposeRoute(response,dependencies);
  if(dependencies.schemaVersion==='pathfinder.dependencies.v8')return requireBarrierEngineStrategy(response,{context:dependencies.barriers,
    ...(dependencies.barriers.schemaVersion==='wfc.pf.barrier-runtime.v2'?{qualification:dependencies.barrierQualification}:{}),
    category:cableEngineCategory(dependencies),fromPoint:dependencies.from.point,toPoint:dependencies.to.point});
  requireDirectSecondaryStrategy(response,{category:cableEngineCategory(dependencies),fromPoint:dependencies.from.point,toPoint:dependencies.to.point,
    engineIdentity:'engineIdentity' in dependencies?dependencies.engineIdentity:null});
}
/** A changed admission is an explicit worker refusal with no computed route or
 * geometric proof. Both exact lanes must remain valid on this error path. */
export function unavailableBarrierEngineResponse(requestId:string,context:AnyBarrierRuntimeContext,reasonCode:string):EngineResponse {
  const mixed=context.schemaVersion==='wfc.pf.barrier-runtime.v2';
  return {schemaVersion:'pathfinder.model.response.v3',requestId,status:'invalid_request',engineeringAccepted:false,
    message:'The admitted barrier scope changed or became unavailable before dispatch. No route was calculated. Refresh barriers and calculate again.',
    barriers:supportedBarrierExecutionSchema.parse({schemaVersion:mixed?'wfc.pf.barrier-execution.v2':'wfc.pf.barrier-execution.v1',
      ...(mixed?{engineeringAccepted:false,ownTerminalExemptionsSupported:false,authority:'none'}:{}),
      context,proof:null,directSecondary:null,diagnostics:{status:'unavailable',reasonCode,searchComplete:false,candidatesTruncated:false,
        pairAttempts:0,collisionQueries:0,work:'0',plannerAttempts:0,straightPairAttempts:0,localEdgeChecks:0,localPhaseUsed:false,straightPhaseTruncated:false},
      connectors:{from:null,to:null},qualification:null})};
}
function retainedStrategyCompatible(response:EngineResponse,dependencies:DependencySnapshot):boolean {
  try {requireCableEngineStrategy(response,dependencies);return response.status==='calculated'&&response.route?.success===true;}
  catch{return false;}
}
/** Only C# calculates geometry/design; this projection retains the exact admitted strategy evidence. */
export function buildCableEngineRequest(dependencies:DependencySnapshot,requestId:string,timeoutMilliseconds:number,retained?:EngineResponse):EngineInvocation {
  const purposeRouting = 'cablePurposeRouting' in dependencies ? dependencies.cablePurposeRouting : undefined;
  const purposePermissions = purposeRouting ? { allowedPurposeRouteCodes:purposeRouting.allowedRouteCodes } : {};
  const overlay = dependencies.routing.cadOverlay ? {cadOverlay:dependencies.routing.cadOverlay} : {};
  if(dependencies.schemaVersion==='pathfinder.dependencies.v8'){
    if(retained)throw new PathFinderError('ENGINE_RETAINED_GEOMETRY_INVALID',502,'Protected routing requires a fresh complete route and barrier proof.');
    const {barrierRouting:_intent,...numericOptions}=dependencies.options;
    return {schemaVersion:'pathfinder.model.runner.v2',requestId,operation:'calculate',projectId:dependencies.projectId,
      modelVersionId:dependencies.model.id,snapshotId:dependencies.artifact.id,snapshotSha256:dependencies.artifact.sha256,
      timeoutMilliseconds,includeLengthLedger:true,barriers:dependencies.barriers,...purposePermissions,...overlay,
      ...(cableDirectSecondaryPolicy(dependencies)?{directSecondaryPolicy:DIRECT_SECONDARY_POLICY}:{}),
      category:cableEngineCategory(dependencies),from:{x:dependencies.from.point[0],y:dependencies.from.point[1],z:dependencies.from.point[2]},
      to:{x:dependencies.to.point[0],y:dependencies.to.point[1],z:dependencies.to.point[2]},options:numericOptions,
      projectSettings:engineProjectSettings(dependencies.settings)};
  }
  const policy=cableDirectSecondaryPolicy(dependencies),route=retained?.route;
  if(retained&&!retainedStrategyCompatible(retained,dependencies))throw new PathFinderError('ENGINE_RETAINED_GEOMETRY_INVALID',502,'The retained calculation strategy is unavailable or incompatible; calculate a fresh route.');
  return {schemaVersion:'pathfinder.model.runner.v1',requestId,operation:route?'design':'calculate',projectId:dependencies.projectId,
    modelVersionId:dependencies.model.id,snapshotId:dependencies.artifact.id,snapshotSha256:dependencies.artifact.sha256,timeoutMilliseconds,includeLengthLedger:true,...overlay,
    ...(policy?{directSecondaryPolicy:policy}:{}),
    ...(route?{route:{success:true,lengthMeters:route.lengthMeters,fromDistanceMeters:route.fromDistanceMeters,toDistanceMeters:route.toDistanceMeters,
      fromRequiresSecondary:route.fromRequiresSecondary,toRequiresSecondary:route.toRequiresSecondary,
      ...(policy&&retained&&'directSecondary' in retained?{directSecondary:retained.directSecondary}:{})},...(policy?{category:cableEngineCategory(dependencies)}:{})}
      :{...purposePermissions,category:cableEngineCategory(dependencies),from:{x:dependencies.from.point[0],y:dependencies.from.point[1],z:dependencies.from.point[2]},
        to:{x:dependencies.to.point[0],y:dependencies.to.point[1],z:dependencies.to.point[2]},options:dependencies.options}),
    projectSettings:engineProjectSettings(dependencies.settings)};
}
/** Reused geometry keeps its original diagnostics; category comes from the immutable calculation inputs. */
export function mergeRetainedGeometryResponse(response:EngineResponse,retained:EngineResponse,frozenCategory:string|null):EngineResponse {
  const effectiveCategory=frozenCategory==='Instrumentation' ? 'Control' : frozenCategory;
  if (!effectiveCategory || !['MV','LV','Control'].includes(effectiveCategory) || !retained.route?.success
    || retained.effectiveCategory!=null && retained.effectiveCategory!==effectiveCategory)
    throw new PathFinderError('ENGINE_RETAINED_GEOMETRY_INVALID',502,'The retained geometry metadata does not match the original calculation inputs.');
  if(retained.schemaVersion==='pathfinder.model.response.v2'){
    // An early C# settings/boundary failure has no decision; retain that honest failure.
    if(response.status!=='calculated')return response;
    const previous=directSecondaryDecisionSchema.safeParse('directSecondary' in retained?retained.directSecondary:undefined);
    const current=directSecondaryDecisionSchema.safeParse('directSecondary' in response?response.directSecondary:undefined);
    if(response.schemaVersion!=='pathfinder.model.response.v2'||response.effectiveCategory!==effectiveCategory||!previous.success||!current.success||hash(previous.data)!==hash(current.data))
      throw new PathFinderError('ENGINE_RETAINED_GEOMETRY_INVALID',502,'The retained direct SECONDARY decision changed during the design-only calculation.');
  }else if(response.schemaVersion!=='pathfinder.model.response.v1'||'directSecondary' in response&&response.directSecondary!==undefined)
    throw new PathFinderError('ENGINE_RETAINED_GEOMETRY_INVALID',502,'A historical retained route cannot acquire a new calculation strategy.');
  return {...response,route:retained.route,effectiveCategory,prepared:retained.prepared ?? response.prepared};
}
/** Compare the latest result; a geometry-key search must not skip intervening input changes. */
export async function readRetainedDesignGeometry(client:Pick<PoolClient,'query'>,projectId:string,cableId:string,dependencies:DependencySnapshot):Promise<EngineResponse|undefined>{
  const previous=(await client.query<Row>(`SELECT result,dependencies,status FROM pf_proposals WHERE project_id=$1 AND cable_id=$2
    ORDER BY created_at DESC,id DESC LIMIT 1`,[projectId,cableId])).rows[0];
  return previous?.status==='calculated'&&previous.result?.route?.success===true&&verifiedDesignOnlyChange(dependencies,previous.dependencies)
    &&retainedStrategyCompatible(previous.result as EngineResponse,dependencies)
    ? previous.result as EngineResponse : undefined;
}
async function fencedJob(client:PoolClient,job:Row):Promise<void> {
  const current = (await client.query<Row>('SELECT * FROM pf_jobs WHERE project_id=$1 AND id=$2 FOR UPDATE',[job.project_id,job.id])).rows[0];
  if (!current || current.owner_token !== job.owner_token || current.state !== 'running' || current.cancel_requested || new Date(current.lease_until).getTime() <= Date.now()) throw new PathFinderError('JOB_FENCED',409);
}
/** A newer endpoint assignment supersedes just its overlapping cable item. */
export async function retireSupersededCableItem(client:PoolClient,job:Row,cableId:string):Promise<boolean>{
  const authority=await readRecalculationJobAuthority(client,{projectId:job.project_id,jobId:job.id,cableId,lock:true});
  if(!authority.enrolled||authority.valid)return false;
  if(authority.code!=='LOCATION_IMPACT_TARGET_SUPERSEDED')throw new PathFinderError(authority.code,409);
  const changed=await client.query(`UPDATE pf_job_items SET state='blocked',status='stale',message='A newer shared location assignment superseded this cable calculation.'
    WHERE project_id=$1 AND job_id=$2 AND cable_id=$3 AND state IN('waiting','running') RETURNING cable_id`,[job.project_id,job.id,cableId]);
  if(changed.rows.length)await client.query('UPDATE pf_jobs SET completed=completed+1,updated_at=NOW() WHERE id=$1 AND owner_token=$2',[job.id,job.owner_token]);
  return true;
}
async function executeJob(pool:Pool,job:Row,stopping:AbortSignal,ownedEngine:EngineExecutor,reuse:VerifiedSameEndpointReuse,capacityCache?:CapacityBatchCache,onResultCommitted?:()=>void):Promise<void> {
  const timing=createCalculationPhaseTimings(job.id);
  const engine:EngineExecutor={execute:(request,signal)=>timing.measure('native',()=>ownedEngine.execute(request,signal)),close:()=>ownedEngine.close()};
  const snapshot=(id:string,expectedHash:string)=>timing.measure('snapshot-read',()=>readSnapshot(id,expectedHash));
  let timingOutcome:'completed'|'deferred'|'failed'='completed';
  const controller = new AbortController(),signal = AbortSignal.any([stopping,controller.signal]);
  let execution:GrantJobExecution;
  try {
    execution=await timing.measure('authority',()=>acquireGrantJobExecution(pool,job as Parameters<typeof acquireGrantJobExecution>[1],signal));
  } catch(error) {
    if(error instanceof GrantJobClaimOutcomeUnknownError)await retainGrantWorkerRecovery(error.privateRecovery);
    const deferred=error instanceof PathFinderError&&['CALCULATION_GRANT_LEASE_BUSY','CALCULATION_GRANT_DATABASE_BUSY','SCHEDULER_DATABASE_BUSY','CALCULATION_GRANT_COMMIT_OUTCOME_UNKNOWN'].includes(error.code);
    await pool.query(`UPDATE pf_jobs SET state=CASE WHEN cancel_requested THEN 'cancelled' WHEN $3 THEN 'queued' ELSE 'failed' END,
      not_before=CASE WHEN $3 THEN clock_timestamp()+interval '5 seconds' ELSE NULL END,owner_token=NULL,lease_until=NULL,
      failure=$4,updated_at=clock_timestamp() WHERE id=$1 AND owner_token=$2 AND state='running'`,
      [job.id,job.owner_token,deferred,error instanceof PathFinderError?error.message:'Calculation authority could not be confirmed.']);
    timing.finish(deferred?'deferred':'failed');return;
  }
  const authorized=<T>(work:(client:PoolClient)=>Promise<T>,phase:CalculationPhase='admission')=>timing.measure(phase,()=>operationTransaction(pool,job.project_id,execution.principal,'calculate',work,signal));
  let joinConfirmed=true,heartbeatBusy = false;
  const finishExecution=async()=>{try{await execution.finish(joinConfirmed);}catch(error){timingOutcome='failed';throw error;}};
  const heartbeat = setInterval(() => {
    if (heartbeatBusy) return; heartbeatBusy = true;
    void pool.query(`UPDATE pf_jobs j SET lease_until=NOW()+INTERVAL '30 seconds',updated_at=NOW()
      WHERE j.id=$1 AND j.owner_token=$2 AND j.state='running' AND j.cancel_requested=false AND (j.login_expires_at>NOW() OR j.authority_kind='calculation-grant')
        AND EXISTS(SELECT 1 FROM users u WHERE u.id=j.requested_by AND u.is_admin=true)
        AND NOT EXISTS(SELECT 1 FROM viewer_login_bindings l WHERE l.login_id=j.login_id AND l.revoked_at IS NOT NULL)
      RETURNING j.id`,[job.id,job.owner_token]).then(async result => {
        if (!result.rows.length) {controller.abort();return;}
        if(isGrantPrincipal(execution.principal))await requireCalculationGrant(pool,execution.principal.authority,'calculate');
        const authority=await readRecalculationJobAuthority(pool,{projectId:job.project_id,jobId:job.id});
        if(authority.enrolled&&!authority.valid)controller.abort();
      }).catch(() => controller.abort()).finally(() => {heartbeatBusy = false;});
  },1000); heartbeat.unref();
  try {
    if (job.kind==='lookup') {
      const dependencies=job.diagnostic_input as LookupDependencies;
      await authorized(async client => {
        await fencedJob(client,job);
        if (hash(await collectLookupDependencies(client,job.project_id,dependencies))!==hash(dependencies)) throw new PathFinderError('LOOKUP_STALE',409,'The active model or artifact changed before lookup.');
      });
      await snapshot(dependencies.artifactId,dependencies.snapshotSha256);
      const response=await engine.execute({schemaVersion:'pathfinder.model.runner.v1',requestId:randomUUID(),operation:'lookup',projectId:job.project_id,
        modelVersionId:dependencies.modelVersionId,snapshotId:dependencies.artifactId,snapshotSha256:dependencies.snapshotSha256,timeoutMilliseconds:job.timeout_ms,
        routeText:dependencies.routeText,reverse:dependencies.reverse,options:dependencies.options},signal);
      signal.throwIfAborted();
      await snapshot(dependencies.artifactId,dependencies.snapshotSha256);
      await authorized(async client => {
        await fencedJob(client,job);let stale=false;
        try {stale=hash(await collectLookupDependencies(client,job.project_id,dependencies))!==hash(dependencies);} catch {stale=true;}
        await client.query(`INSERT INTO pf_lookup_results(project_id,job_id,dependencies,result,stale_at_completion) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(project_id,job_id) DO NOTHING`,[job.project_id,job.id,dependencies,response,stale]);
        await client.query('UPDATE pf_jobs SET completed=1,updated_at=NOW() WHERE id=$1 AND owner_token=$2',[job.id,job.owner_token]);
      });
    } else if (job.kind==='preview') {
      const dependencies=job.diagnostic_input as PreviewDependencies;
      await authorized(async client=>{
        await fencedJob(client,job);
        if (hash(await collectPreviewDependencies(client,job.project_id,dependencies.input))!==hash(dependencies))
          throw new PathFinderError('PREVIEW_STALE',409,'The model, locations or Project Details changed before this preview.');
      });
      await snapshot(dependencies.artifactId,dependencies.snapshotSha256);
      const response=await engine.execute(previewEngineRequest(dependencies,randomUUID(),job.timeout_ms),signal);
      requirePreviewEngineStrategy(response,dependencies);
      signal.throwIfAborted();
      await authorized(async client=>{
        await fencedJob(client,job);let stale=false;
        try {stale=hash(await collectPreviewDependencies(client,job.project_id,dependencies.input))!==hash(dependencies);} catch {stale=true;}
        await client.query(`INSERT INTO pf_lookup_results(project_id,job_id,dependencies,result,stale_at_completion) VALUES($1,$2,$3,$4,$5)
          ON CONFLICT(project_id,job_id) DO NOTHING`,[job.project_id,job.id,dependencies,response,stale]);
        await client.query('UPDATE pf_jobs SET completed=1,updated_at=NOW() WHERE id=$1 AND owner_token=$2',[job.id,job.owner_token]);
      });
    } else for (let quantum=0;quantum<1;quantum++) {
      signal.throwIfAborted();
      const explicitBulkJob = typeof job.bulk_submission_sha256 === 'string';
      const item = await authorized(async client => {
        await fencedJob(client,job);
        const value = await nextCalculationItem(client,{project_id:job.project_id,id:job.id,explicitBulk:explicitBulkJob});
        if(value&&['pathfinder.dependencies.v7','pathfinder.dependencies.v8'].includes(value.dependencies?.schemaVersion)&&await retireSupersededCableItem(client,job,value.cable_id))return {...value,superseded:true};
        if (value) await client.query("UPDATE pf_job_items SET state='running',status='calculating',message='Calculating with the independent PathFinder core.' WHERE project_id=$1 AND job_id=$2 AND cable_id=$3",[job.project_id,job.id,value.cable_id]);
        return value;
      });
      if (!item) break;
      if(item.superseded)continue;
      let dependencies = item.dependencies as DependencySnapshot;
      let response:EngineResponse,calculationMode = 'calculate',retained:Row|undefined,retainedResult:EngineResponse|undefined;
      let barrierUnavailableBeforeDispatch = false;
      const requestId = randomUUID();
      let computedRequest:EngineInvocation|undefined, computedResponse:EngineResponse|undefined, sourceToken:object|null=null;
      let sharedRequest:EngineInvocation|undefined, sharedResponse:EngineResponse|null=null;
      let sharedCurrent:ReturnType<typeof readVerifiedSameEndpointCurrent>=null;
      let capacity:TrayCapacityRoutingContext|null=null,capacityKey:string|null=null;
      let reusedBulkGroupRoute = false;
      const capacityHintKey=(value:TrayCapacityRoutingContext)=>hash({projectId:job.project_id,group:value.groupCableIds,occupancy:value.occupancySha256,
        policy:dependencies.settings.trayCapacity,balance:dependencies.settings.routingBalance,bundle:value.bundleRoute??null,model:dependencies.model,artifact:dependencies.artifact,options:dependencies.options});
      let bundle:BundleRoute|undefined;
      const weightedRequest=(request:EngineInvocation)=>withTraySelectionInputs(withEndpointBundle(request,bundle),capacity,dependencies);
      try {
        requireVersionedCalculationScope(dependencies);
        if(dependencies.settings.trayCapacity||dependencies.settings.routingBalance){
          capacity=await authorized(async client=>{await fencedJob(client,job);return readTrayCapacityRouting(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id,bundleRouting:Boolean(dependencies.settings.endpointBundling)},capacityCache,'calculation');});
          if(capacity){capacityKey=capacityHintKey(capacity);bundle=capacity.bundleRoute;}
        }
        if(dependencies.settings.endpointBundling && !bundle){
          bundle=await authorized(async client=>{await fencedJob(client,job);return (await readEndpointBundlePlan(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id},capacityCache,'calculation')).bundleRoute;});
        }
        sharedRequest=dependencies.schemaVersion==='pathfinder.dependencies.v8'?weightedRequest(buildCableEngineRequest(dependencies,requestId,job.timeout_ms)):undefined;
        let settledRequest=false,settledFailure:EngineResponse|undefined;
        if(capacity?.settledSource&&sharedRequest&&(!capacity.bundleRoute||capacity.bundleRoute.kind==='free')){
          const settled=capacity.settledSource,sourceDependencies=settled.dependencies as DependencySnapshot;
          const {calculationMode,...rawSource}=settled.result as Record<string,unknown>;
          const parsedSource=engineResponseSchema.safeParse(rawSource);
          if(calculationMode==='calculate'&&parsedSource.success&&parsedSource.data.trayCapacity?.query&&capacity.groupCableIds.includes(settled.cableId)){
            const query=parsedSource.data.trayCapacity.query;
            try{
              requireVersionedCalculationScope(sourceDependencies);
              if(capacity.sequentialRebalance && sourceDependencies.schemaVersion==='pathfinder.dependencies.v8'
                && (hash(sourceDependencies.from)!==hash(dependencies.from) || hash(sourceDependencies.to)!==hash(dependencies.to))){
                const rebound=await authorized(async client=>{
                  await fencedJob(client,job);
                  const current=await collectDependenciesForVersion(client,job.project_id,item.cable_id,dependencies.options,dependencies.schemaVersion,true);
                  return current.dependencies && await matchesBulkEquipmentCentreAdmission(client,job.id,dependencies,current.dependencies)
                    ? current.dependencies : null;
                });
                if(rebound){dependencies=rebound;sharedRequest=weightedRequest(buildCableEngineRequest(dependencies,requestId,job.timeout_ms));}
              }
              const targetRequest=withNativeRoutingQuery(sharedRequest,query);
              const sourceRequest=withNativeRoutingQuery(buildCableEngineRequest(sourceDependencies,parsedSource.data.requestId,query.timeoutMilliseconds),query);
              const key=sameEndpointComputationKey(dependencies,targetRequest);
              if(!query.preferredBundleRouteCodes && key&&key===sameEndpointComputationKey(sourceDependencies,sourceRequest)
                && isParallelPowerCalculation(targetRequest,dependencies)===isParallelPowerCalculation(sourceRequest,sourceDependencies)
                && (!query.parallelPowerTrayOccupancies || isParallelPowerCalculation(targetRequest,dependencies))){
                const noCapacity=sourceDependencies.schemaVersion==='pathfinder.dependencies.v8'
                  &&isCapacityNoPathResult(sourceDependencies,settled.result)
                  &&hash(query.excludedRouteCodes)===hash(parsedSource.data.trayCapacity.excludedRouteCodes);
                if(noCapacity){
                  const verified=await authorized(async client=>{
                    await fencedJob(client,job);
                    const seal=await verifyRevisionResultForProposal(client,{projectId:job.project_id,proposalId:settled.id,
                      dependencies:sourceDependencies,result:settled.result,proposalHash:settled.proposalHash});
                    if(!seal||seal.jobId!==job.id||seal.cableId!==settled.cableId)return false;
                    requireCableEngineStrategy(parsedSource.data,sourceDependencies);requireCalculationLengthLedger(parsedSource.data,sourceDependencies.settings);
                    return true;
                  });
                  if(verified){sharedRequest=targetRequest;settledRequest=true;settledFailure=parsedSource.data;}
                }else if(!reuse.find(dependencies,targetRequest)){
                  const token=await authorized(async client=>{
                    await fencedJob(client,job);
                    const seal=await verifyRevisionResultForProposal(client,{projectId:job.project_id,proposalId:settled.id,
                      dependencies:sourceDependencies,result:settled.result,proposalHash:settled.proposalHash});
                    if(!seal||seal.jobId!==job.id||seal.cableId!==settled.cableId)return null;
                    requireCableEngineStrategy(parsedSource.data,sourceDependencies);requireCalculationLengthLedger(parsedSource.data,sourceDependencies.settings);
                    return reuse.prepareSource(client,sourceDependencies,sourceRequest,parsedSource.data,signal);
                  });
                  if(token)reuse.commitSource(token);
                }
                if(!noCapacity&&reuse.find(dependencies,targetRequest)){sharedRequest=targetRequest;settledRequest=true;}
              }
            }catch(error){
              if(unconfirmedEngineJoin(error)||implementationRestartRequired(error))throw error;
              signal.throwIfAborted();
            }
          }
        }
        const hint=!capacity?.sequentialRebalance&&!settledRequest&&capacityKey?capacityExclusionHint(capacityKey):null;
        if(sharedRequest&&hint)sharedRequest={...sharedRequest,excludedRouteCodes:hint.codes,timeoutMilliseconds:hint.milliseconds};
        if (sharedRequest && explicitBulkJob &&
            !dependencies.settings.trayCapacity && !dependencies.settings.routingBalance && !reuse.find(dependencies, sharedRequest)) {
          const request = sharedRequest;
          const token = await authorized(async client => {
            await fencedJob(client, job);
            const previous = (await client.query<Row>(`SELECT id,dependencies,result,proposal_hash,status
              FROM pf_proposals WHERE project_id=$1 AND cable_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1`,
            [job.project_id, item.cable_id])).rows[0];
            if (previous?.status !== 'calculated' || hash(previous.dependencies) !== hash(dependencies) ||
                previous.result?.calculationMode !== 'calculate') return null;
            const {calculationMode: _mode, ...body} = previous.result;
            const parsed = engineResponseSchema.safeParse(body);
            if (!parsed.success || !parsed.data.route?.success || !parsed.data.design ||
                !bundleRouteMatches(bundle, parsed.data.route.routeCodes)) return null;
            const seal = await verifyRevisionResultForProposal(client, {projectId:job.project_id, proposalId:previous.id,
              dependencies, result:previous.result, proposalHash:previous.proposal_hash});
            if (seal?.cableId !== item.cable_id) return null;
            try {
              requireCableEngineStrategy(parsed.data, dependencies);
              requireCalculationLengthLedger(parsed.data, dependencies.settings);
            } catch (error) {
              if (!(error instanceof PathFinderError)) throw error;
              return null;
            }
            return reuse.prepareSource(client, dependencies, { ...request, requestId: parsed.data.requestId }, parsed.data, signal);
          });
          if (token) reuse.commitSource(token);
        }
        sharedResponse=sharedRequest&&(!capacity?.sequentialRebalance||settledRequest)?reuse.find(dependencies,sharedRequest):null;
        if(!sharedResponse&&sharedRequest&&hint)sharedRequest=weightedRequest(buildCableEngineRequest(dependencies,requestId,job.timeout_ms));
        let identity=sharedResponse?undefined:dependencies.schemaVersion==='pathfinder.dependencies.v8'
          ?await(dependencies.barriers.schemaVersion==='wfc.pf.barrier-runtime.v2'?mixedBarrierCalculationEngineIdentity({force:true}):barrierCalculationEngineIdentity({force:true}))
          :await calculationEngineIdentity({force:true});
        let supersededBeforeDispatch=false;
        await authorized(async client => {
          await fencedJob(client,job);
          if(['pathfinder.dependencies.v7','pathfinder.dependencies.v8'].includes(dependencies.schemaVersion)&&await retireSupersededCableItem(client,job,item.cable_id)){supersededBeforeDispatch=true;return;}
          if(sharedResponse&&sharedRequest)sharedCurrent=readVerifiedSameEndpointCurrent(await reuse.current(client,dependencies,sharedRequest,undefined,signal));
          if(!sharedCurrent&&!identity)identity=dependencies.schemaVersion==='pathfinder.dependencies.v8'
            ?await(dependencies.barriers.schemaVersion==='wfc.pf.barrier-runtime.v2'?mixedBarrierCalculationEngineIdentity({force:true}):barrierCalculationEngineIdentity({force:true}))
            :await calculationEngineIdentity({force:true});
          const current=sharedCurrent?.current??await collectDependenciesForVersion(client,job.project_id,item.cable_id,dependencies.options,dependencies.schemaVersion,true,identity);
          if (!current.dependencies || hash(current.dependencies)!==hash(dependencies)) {
            if (!explicitBulkJob || !current.dependencies
              || !await matchesBulkEquipmentCentreAdmission(client, job.id, dependencies, current.dependencies))
              throw new PathFinderError('PROPOSAL_STALE',409,'The tray catalog, routing permissions or another calculation input changed. Calculate a fresh proposal.');
            dependencies = current.dependencies;
            sharedCurrent = null;
            sharedResponse = null;
            settledRequest = false;
            settledFailure = undefined;
            sharedRequest = weightedRequest(buildCableEngineRequest(dependencies, requestId, job.timeout_ms));
          }
          await requireEnrollmentAuthority(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id});
        });
        if(supersededBeforeDispatch)continue;
        reusedBulkGroupRoute = Boolean(capacity?.sequentialRebalance && settledRequest && sharedResponse);
        if(settledFailure){
          // A bounded, sealed capacity refusal settles the entire exact pair for
          // this job. Other groups cannot split it by changing selection costs.
          response=settledFailure;
        }else if(sharedResponse&&(sharedCurrent||reusedBulkGroupRoute)){
          response=sharedResponse;
          // The sealed result already checked the route for the whole group.
          // The automatic writer still checks current capacity and this cable's edit protection.
          if(capacity&&sharedRequest&&!reusedBulkGroupRoute){
            const searched=await executeCapacityRouting({request:sharedRequest,initialResponse:sharedResponse,context:capacity,signal,
              execute:engine.execute.bind(engine),validate:value=>{requireCableEngineStrategy(value,dependencies);requireCalculationLengthLedger(value,dependencies.settings);}});
            response=searched.response;
            if(searched.request!==sharedRequest){computedRequest=searched.request;computedResponse=response;sharedCurrent=null;}
          }
        }
        else{
          await snapshot(dependencies.artifact.id,dependencies.artifact.sha256);
          retainedResult = dependencies.settings.endpointBundling||dependencies.settings.trayCapacity||dependencies.settings.routingBalance?undefined:await readRetainedDesignGeometry(pool,job.project_id,item.cable_id,dependencies);
          retained = retainedResult?.route;
          calculationMode = retained ? 'design' : 'calculate';
          const request=settledRequest&&sharedRequest?{...sharedRequest,requestId}:weightedRequest(buildCableEngineRequest(dependencies,requestId,job.timeout_ms,retainedResult));
          if(capacity){
            const searched=await executeCapacityRouting({request,context:capacity,signal,execute:engine.execute.bind(engine),
              validate:value=>{requireCableEngineStrategy(value,dependencies);requireCalculationLengthLedger(value,dependencies.settings);}});
            response=searched.response;computedRequest=searched.request;
          }else response = await engine.execute(request,signal);
          requireCableEngineStrategy(response,dependencies);
          if (retainedResult && retained) response = mergeRetainedGeometryResponse(response,retainedResult,cableEngineCategory(dependencies));
          requireCalculationLengthLedger(response,dependencies.settings);
          computedRequest??=request;computedResponse=response;
        }
        // A reusable response and a retained design merge cross the same output
        // boundary as a fresh native calculation before they can be published.
        if(!bundleRouteMatches(bundle,response.route?.routeCodes)) bundleReview();
        if(!reusedBulkGroupRoute)requireCableEngineStrategy(response,dependencies);
      } catch(error) {
        // Preserve this failure even when cancellation already aborted the signal.
        // A cancelled signal cannot certify that the owned process group joined.
        if(unconfirmedEngineJoin(error)||implementationRestartRequired(error))throw error;
        signal.throwIfAborted();
        const safe = error instanceof PathFinderError ? error.message : 'The private calculation engine failed.';
        if(dependencies.schemaVersion==='pathfinder.dependencies.v8'&&isExpectedBarrierCurrentnessError(error)){
          barrierUnavailableBeforeDispatch=true;
          // This is an honest worker admission refusal, not a C# route or a
          // legacy fallback. Retain the admitted context without any proof.
          response=unavailableBarrierEngineResponse(requestId,dependencies.barriers,error.code);
        }else {
          const failureStatus = error instanceof PathFinderError && error.code === 'BUNDLE_ROUTE_REVIEW_REQUIRED' ? 'model_needs_review'
            : error instanceof PathFinderError && error.code === 'ENGINE_DEADLINE' ? 'deadline_exceeded' : 'invalid_request';
          response = {schemaVersion:'pathfinder.model.response.v1',requestId,status:failureStatus,message:safe,engineeringAccepted:false};
        }
      }
      signal.throwIfAborted();
      let centreProbe:CentreFallbackProbe|null=null;
      let centreTrialAttempted=false;
      const blockedSides=blockedEquipmentSides(response);
      if(!isGrantPrincipal(execution.principal)&&blockedSides.length&&dependencies.schemaVersion==='pathfinder.dependencies.v8'){
        try{
          const candidates=await authorized(async client=>{
            await fencedJob(client,job);
            if(!explicitBulkJob){
              const authority=await readRecalculationJobAuthority(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id,lock:true});
              if(!authority.enrolled||!authority.valid)return [];
            }
            const current=await collectDependenciesForVersion(client,job.project_id,item.cable_id,dependencies.options,dependencies.schemaVersion,true);
            if(!current.dependencies||hash(current.dependencies)!==hash(dependencies))return [];
            return readEquipmentCentreCandidates(client,dependencies,blockedSides,signal);
          });
          centreProbe=await probeEquipmentCentreFallback({dependencies,failedResult:response,candidates,signal,
            request:(trial,id)=>weightedRequest(buildCableEngineRequest(trial,id,job.timeout_ms)),
            validate:(result,trial)=>{
              requireCableEngineStrategy(result,trial);
              requireCalculationLengthLedger(result,trial.settings);
              requireCablePurposeRoute(result,trial);
            },
            execute:async(request,trial)=>{
              centreTrialAttempted=true;
              if(!capacity)return {request,response:await engine.execute(request,signal)};
              return executeCapacityRouting({request,context:capacity,signal,execute:engine.execute.bind(engine),
                validate:value=>{requireCableEngineStrategy(value,trial);requireCalculationLengthLedger(value,trial.settings);}});
            }});
        }catch(error){
          if(unconfirmedEngineJoin(error)||implementationRestartRequired(error))throw error;
          signal.throwIfAborted();
          // A failed or unavailable probe never replaces the admitted failure or
          // saves a source point. Normal failure diagnostics remain available.
          centreProbe=null;
        }
      }
      const finalIdentity=sharedCurrent?undefined:dependencies.schemaVersion==='pathfinder.dependencies.v8'
        ?await(dependencies.barriers.schemaVersion==='wfc.pf.barrier-runtime.v2'?mixedBarrierCalculationEngineIdentity({force:true}):barrierCalculationEngineIdentity({force:true}))
        :await calculationEngineIdentity({force:true});
      let centreHeadsAppended=false;
      await authorized(async client => {
        await fencedJob(client,job);
        if(['pathfinder.dependencies.v7','pathfinder.dependencies.v8'].includes(dependencies.schemaVersion)&&await retireSupersededCableItem(client,job,item.cable_id))return;
        let current:Awaited<ReturnType<typeof collectDependenciesForVersion>>|null,barrierUnavailable=barrierUnavailableBeforeDispatch;
        try{
          if(sharedCurrent&&sharedRequest)sharedCurrent=readVerifiedSameEndpointCurrent(await reuse.current(client,dependencies,sharedRequest,undefined,signal));
          current=sharedCurrent?.current??await collectDependenciesForVersion(client,job.project_id,item.cable_id,dependencies.options,dependencies.schemaVersion,true,finalIdentity);
        }
        catch(error){
          if(dependencies.schemaVersion!=='pathfinder.dependencies.v8'||!isExpectedBarrierCurrentnessError(error))throw error;
          signal.throwIfAborted();current=null;barrierUnavailable=true;
        }
        const inputsStale=barrierUnavailable||!current?.dependencies||hash(current.dependencies)!==hash(dependencies);
        let capacityChanged=false;
        const noCapacity=dependencies.schemaVersion==='pathfinder.dependencies.v8'
          &&isCapacityNoPathResult(dependencies,{...response,calculationMode});
        if(!inputsStale&&!reusedBulkGroupRoute&&(dependencies.settings.trayCapacity||dependencies.settings.routingBalance)&&response.trayCapacity
          &&(response.status==='calculated'&&response.route?.success||noCapacity)){
          const latestCapacity=await readTrayCapacityRouting(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id,bundleRouting:Boolean(dependencies.settings.endpointBundling)},capacityCache,'calculation');
          if(!latestCapacity)capacityChanged=true;
          else{
            const checked=latestCapacity.evaluate(noCapacity?response.trayCapacity.excludedRouteCodes:response.route!.routeCodes);
            capacityChanged=noCapacity?Boolean(checked.policyIssue||checked.unavailableRouteCodes.length
              ||hash([...checked.blockedRouteCodes].sort())!==hash([...response.trayCapacity.excludedRouteCodes].sort())):calculatedRouteCapacityBlocked(checked);
            capacityChanged ||= !bundleRouteMatches(latestCapacity.bundleRoute,response.route?.routeCodes);
            if(!capacityChanged){
              const observation={...response.trayCapacity,...checked,outcome:noCapacity?'no-capacity' as const:checked.unavailableRouteCodes.length||checked.policyIssue?'unavailable' as const
                :!latestCapacity.policy.enabled?'balanced' as const:response.trayCapacity.excludedRouteCodes.length?'rerouted' as const:'fits' as const};
              response=engineResponseSchema.parse({...response,trayCapacity:observation});
              if(computedRequest)computedResponse=response;
              capacityKey=capacityHintKey(latestCapacity);
            }
          }
        }
        const stale=inputsStale||capacityChanged;
        await requireEnrollmentAuthority(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id});
        let centreSaved = false;
        if (!stale && explicitBulkJob && centreProbe && !isGrantPrincipal(execution.principal)
          && dependencies.schemaVersion === 'pathfinder.dependencies.v8') {
          const trial = centreProbe.trialResult;
          requireCablePurposeRoute(trial, dependencies);
          const latest = capacity ? await readTrayCapacityRouting(client, { projectId: job.project_id, jobId: job.id,
            cableId: item.cable_id },capacityCache) : null;
          const routeCodes = trial.route!.routeCodes;
          const checked = latest?.evaluate(routeCodes);
          if (!capacity || (checked && !calculatedRouteCapacityBlocked(checked))) {
            await requireCurrentBarrierWriteScope(client, dependencies, { signal });
            const bindings = await appendEquipmentCentreProbe(client, { projectId: job.project_id, jobId: job.id,
              cableId: item.cable_id, principal: execution.principal, probe: centreProbe, signal,
              finiteDeadline: execution.principal.loginExpiresAt, bulkAdmission: { ownerToken: job.owner_token, dependencies } });
            const from = bindings.get(dependencies.from.locationId), to = bindings.get(dependencies.to.locationId);
            const expected = { ...dependencies, from: from ? endpointCalculationPoint(from) : dependencies.from,
              to: to ? endpointCalculationPoint(to) : dependencies.to };
            const rebound = await collectDependenciesForVersion(client, job.project_id, item.cable_id,
              dependencies.options, dependencies.schemaVersion, true, finalIdentity);
            if (rebound.dependencies?.schemaVersion !== 'pathfinder.dependencies.v8' || hash(rebound.dependencies) !== hash(expected))
              throw new PathFinderError('PROPOSAL_STALE', 409, 'Calculation inputs changed while saving the equipment centre.');
            requireCableEngineStrategy(trial, rebound.dependencies);
            dependencies = rebound.dependencies;
            response = checked && trial.trayCapacity ? engineResponseSchema.parse({ ...trial,
              trayCapacity: { ...trial.trayCapacity, ...checked } }) : trial;
            calculationMode = 'calculate';
            computedRequest = centreProbe.trialRequest;
            computedResponse = response;
            centreSaved = true;
          }
        }
        const status = stale ? 'stale' : response.status, result = {...response,calculationMode};
        const centreTrialNote = centreSaved ? ' Calculated using the equipment bounding-box centre.'
          : !stale && explicitBulkJob && centreTrialAttempted
            ? ' The equipment bounding-box centre trial did not produce a route that could be saved.' : '';
        const baseline=await readRevisionBaseline(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id});
        if(!baseline)throw new PathFinderError('REVISION_BASELINE_REQUIRED',409,'Recalculate this historical job to record a current immutable cable baseline.');
        const proposalHash = hash({dependencies,result,baselineHash:baseline.baselineHash});
        const inserted=await client.query<{id:string}>(`INSERT INTO pf_proposals(id,project_id,job_id,cable_id,status,dependencies,dependency_hash,geometry_hash,result,proposal_hash)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(project_id,job_id,cable_id) DO NOTHING RETURNING id`,[randomUUID(),job.project_id,job.id,item.cable_id,status,dependencies,hash(dependencies),geometryHash(dependencies),result,proposalHash]);
        let exact={id:inserted.rows[0]?.id,dependencies,result,status,
          message:capacityChanged?'Tray occupancy changed during calculation. No new route was assigned; recalculate this cable.'
            :barrierUnavailable ? 'The registered barrier scope changed or became unavailable. This item is stale; refresh barriers and calculate again.'
            : stale ? 'Dependencies changed during calculation. Calculate a fresh proposal.' : response.message};
        let sealed;
        if(exact.id)sealed=await sealRevisionResult(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id,proposalId:exact.id,dependencyHash:hash(dependencies),result,dependencies});
        else{
          // A lost ACK may have committed the original immutable output. Verify
          // that exact output and seal; never attach fresh metadata to a replay.
          const existing=(await client.query<Row>('SELECT id,status,result,dependencies,proposal_hash FROM pf_proposals WHERE project_id=$1 AND job_id=$2 AND cable_id=$3',[job.project_id,job.id,item.cable_id])).rows[0];
          sealed=existing&&await verifyRevisionResultForProposal(client,{projectId:job.project_id,proposalId:existing.id,result:existing.result,dependencies:existing.dependencies,proposalHash:existing.proposal_hash});
          if(!sealed||sealed.baselineHash!==baseline.baselineHash||hash(existing.dependencies)!==hash(dependencies))throw new PathFinderError('REVISION_RESULT_CONFLICT',409,'The existing immutable calculation cannot be reconciled with its admission.');
          exact={id:existing.id,dependencies:existing.dependencies,result:existing.result,
            status:stale?'stale':existing.status,message:stale?exact.message:existing.result.message};
        }
        requireCablePurposeRoute(exact.result,exact.dependencies);
        const completed = await client.query(`UPDATE pf_job_items SET state='complete',status=$4,message=$5 WHERE project_id=$1 AND job_id=$2 AND cable_id=$3 AND state='running' RETURNING cable_id`,
        [job.project_id,job.id,item.cable_id,exact.status,exact.message+centreTrialNote]);
        if (completed.rows.length) await client.query('UPDATE pf_jobs SET completed=completed+1,updated_at=NOW() WHERE id=$1 AND owner_token=$2',[job.id,job.owner_token]);
        if(!stale&&exact.status==='calculated'&&exact.dependencies.schemaVersion==='pathfinder.dependencies.v8'){
          if(!exact.id||!sealed)throw new PathFinderError('AUTO_LENGTH_STORED_SOURCE_REQUIRED',409);
          await publishAutoLength(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id,proposalId:exact.id,
            dependencies:exact.dependencies,result:exact.result,seal:sealed});
          // Derived output gains no business-write authority, but its successful
          // source still retains the final physical scope and cancel fences.
          if(sharedCurrent){if(!await sharedCurrent.recheck(client,signal))throw new PathFinderError('PROPOSAL_STALE',409,'The shared calculation inputs changed before publication.');}
          else await requireCurrentBarrierWriteScope(client,exact.dependencies,{signal});
          await fencedJob(client,job);
        }
        await requireEnrollmentAuthority(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id});
        if(inserted.rows[0]?.id&&!stale&&exact.status==='calculated'&&computedRequest&&computedResponse)
          sourceToken=await reuse.prepareSource(client,dependencies,computedRequest,computedResponse,signal);
        // An explicit bulk submission can verify a candidate, but its Cable List
        // write mandate does not authorize changing a shared project location.
        if(centreProbe&&!explicitBulkJob&&!stale&&inserted.rows[0]?.id&&!isGrantPrincipal(execution.principal)&&dependencies.schemaVersion==='pathfinder.dependencies.v8'){
          // The failure above stays immutable. Successful probe geometry belongs
          // only to the machine receipt; new heads force normal fresh admission.
          if(capacity){
            const latest=await readTrayCapacityRouting(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id,bundleRouting:Boolean(dependencies.settings.endpointBundling)},capacityCache,'calculation');
            if(!latest)return;
            const checked=latest.evaluate(centreProbe.trialResult.route!.routeCodes);
            if(calculatedRouteCapacityBlocked(checked)||!bundleRouteMatches(latest.bundleRoute,centreProbe.trialResult.route!.routeCodes))return;
          }
          await requireCurrentBarrierWriteScope(client,dependencies,{signal});
          await fencedJob(client,job);
          await requireEnrollmentAuthority(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id});
          const finite=(await client.query<{expires_at:Date|string}>(`/* centre-fallback:finite-authority */ SELECT
            LEAST(e.authority_expires_at,s.authority_expires_at,j.login_expires_at) AS expires_at
            FROM pf_recalculation_enrollments e JOIN pf_recalculation_state s USING(project_id)
            JOIN pf_jobs j ON j.project_id=e.project_id AND j.id=e.job_id
            WHERE e.project_id=$1 AND e.job_id=$2 AND e.generation=s.desired_generation AND e.authority_epoch=s.authority_epoch
              AND s.enabled AND NOT s.paused FOR SHARE OF e,s,j`,[job.project_id,job.id])).rows[0];
          const finiteDeadline=finite?new Date(finite.expires_at).getTime():NaN;
          if(!Number.isFinite(finiteDeadline)||finiteDeadline<=Date.now())return;
          await appendEquipmentCentreProbe(client,{projectId:job.project_id,jobId:job.id,cableId:item.cable_id,
            principal:execution.principal,probe:centreProbe,finiteDeadline,signal});
          await retireCentreSupersededJob(client,{projectId:job.project_id,jobId:job.id,ownerToken:job.owner_token});
          if(Date.now()>=finiteDeadline)throw new PathFinderError('AUTOMATIC_AUTHORITY_EXPIRED',409);
          centreHeadsAppended=true;
        }
      },'settlement');
      onResultCommitted?.();
      // Already retired atomically with the heads; no post-commit race with the
      // heartbeat or the generation invalidated by our own successful mutation.
      if(centreHeadsAppended)return;
      // A lost COMMIT acknowledgement, cancellation, stale scope or failed
      // completion must not seed reusable work from an unconfirmed source.
      if(sourceToken&&!signal.aborted)reuse.commitSource(sourceToken);
      if(sourceToken&&!signal.aborted&&capacityKey&&computedRequest&&Array.isArray(computedRequest.excludedRouteCodes))
        rememberCapacityExclusions(capacityKey,computedRequest.excludedRouteCodes as string[],computedRequest.timeoutMilliseconds);
    }
    await authorized(async client => {
      await fencedJob(client,job);
      await requireEnrollmentAuthority(client,{projectId:job.project_id,jobId:job.id});
      await finishCalculationSlice(client,job);
      await requireEnrollmentAuthority(client,{projectId:job.project_id,jobId:job.id});
    });
  } catch(error) {
    timingOutcome='failed';
    // The executor wrapper has stopped the whole worker. Keep the owned job/lease
    // untouched until a later safe recovery; terminal state would claim a join.
    if(unconfirmedEngineJoin(error)){joinConfirmed=false;throw error;}
    if(implementationRestartRequired(error))throw error;
    // Reconcile from the committed item/proposal state on the next quantum.
    // A lost COMMIT ACK is neither a failed calculation nor permission to
    // replace an immutable proposal that may already have been published.
    const commitUnknown=error instanceof PathFinderError&&['CALCULATION_GRANT_COMMIT_OUTCOME_UNKNOWN','PATHFINDER_COMMIT_OUTCOME_UNKNOWN'].includes(error.code);
    await pool.query(`UPDATE pf_jobs SET state=CASE WHEN cancel_requested THEN 'cancelled' WHEN $3 THEN 'queued' ELSE 'failed' END,
      not_before=CASE WHEN $5 THEN clock_timestamp()+interval '5 seconds' ELSE NULL END,
      owner_token=NULL,lease_until=NULL,failure=CASE WHEN cancel_requested THEN 'Cancelled after the owned engine process stopped.' WHEN $3 AND NOT $5 THEN NULL ELSE $4 END,updated_at=NOW()
      WHERE id=$1 AND owner_token=$2 AND state='running'`,[job.id,job.owner_token,stopping.aborted||commitUnknown,error instanceof PathFinderError ? error.message : 'Calculation stopped or worker authority was revoked.',commitUnknown]).catch(() => undefined);
  } finally {clearInterval(heartbeat);try{await timing.measure('release',finishExecution);}finally{timing.finish(timingOutcome);}}
}

/** One DB advisory-lock owner serializes .NET/cache access across backend processes. */
export function createPathFinderWorker(pool:Pool,_jobs:PathFinderJobs,engineFactory:()=>EngineExecutor=createConfiguredEngineExecutor,
  identityReader:(options?:{force?:boolean})=>Promise<CalculationEngineIdentity>=barrierCalculationEngineIdentity,
  sharedReuse?:VerifiedSameEndpointReuse,onResultCommitted?:()=>void) {
  const controller = new AbortController(); let work:Promise<void>|undefined,fatalStop:unknown,unavailableCode:string|undefined;
  const preparation = createPreparationEngineLane();
  const manualRouting = createPreparationEngineLane(true);
  return {
    start():void {
      if (work) return;
      preparation.activate();
      manualRouting.activate();
      work = (async () => {
        while (!controller.signal.aborted) {
          let owner:PoolClient|undefined,releaseOwner=true,discardOwner=false;
          const lost = ():void => {discardOwner=true;unavailableCode??='WORKER_OWNER_CONNECTION_LOST';controller.abort();};
          async function release():Promise<void> {
            if (!owner || !releaseOwner) return;
            if (discardOwner) {
              // pg-pool installs its idle error listener during release. Finish
              // the damaged transport first, while repeated errors are still
              // handled by this owner, then discard instead of pooling it.
              // Keep the handler on this terminal, never-reused client.
              // pg-pool returns the concrete pg Client; its PoolClient typing
              // omits end(). Refuse unknown implementations rather than losing
              // the transport-error handler during an unsafe pool handoff.
              const terminal=owner as PoolClient & Partial<Pick<Client,'end'>>;
              try {
                if(typeof terminal.end!=='function')throw new Error('Missing terminal client close.');
                await terminal.end();
              } catch {
                controller.abort();releaseOwner=false;
                fatalStop=new PathFinderError('WORKER_OWNER_CLOSE_FAILED',500,'The PathFinder worker database owner could not be closed safely.');
                return;
              }
              owner.release(true);
            } else {
              owner.release();
              owner.off('error',lost);
            }
            owner=undefined;
          }
          try {
            owner = await pool.connect();
            // A checked-out pg client has no pool idle error handler. Subscribe
            // before the lock query, and keep handling transport errors until
            // the lane has joined and the client is safely returned/discarded.
            owner.on('error',lost);
            let locked;
            try {locked = await owner.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtext('wfc-pathfinder-engine-worker-v1')) AS locked");}
            catch(error) {discardOwner=true;throw error;}
            if (!locked.rows[0]?.locked) {await release(); await delay(5000,undefined,{signal:controller.signal}); continue;}
            let engine:EngineExecutor|undefined;
            const reuse=sharedReuse??createVerifiedSameEndpointReuse({request:buildCableEngineRequest});
            try {
              if (!controller.signal.aborted) {
                const loadedIdentity:CalculationEngineIdentity=await identityReader({force:true});
                if(!controller.signal.aborted){
                  const owned=engineFactory();
                  engine={close:()=>owned.close(),execute:async(request,signal)=>{
                    const current=await identityReader({force:true});
                    if(current.contentSha256!==loadedIdentity.contentSha256){
                      unavailableCode='ENGINE_IMPLEMENTATION_RESTART_REQUIRED';
                      const error=new PathFinderError(unavailableCode,503,'The loaded calculation implementation changed. Restart the owned backend before calculating.');
                      controller.abort(error);throw error;
                    }
                    try{return await owned.execute(request,signal);}
                    catch(error){
                      if(unconfirmedEngineJoin(error)){
                        fatalStop??=error;controller.abort(error);
                      }
                      throw error;
                    }
                  }};
                }
              }
              let batch: { jobId: string; projectId: string; cache: CapacityBatchCache } | undefined;
              let preparationLast=false;
              while (!controller.signal.aborted) {
                if (!preparationLast && await preparation.runNext(engine!,controller.signal)) {preparationLast=true;continue;}
                if (!preparationLast && await manualRouting.runNext(engine!,controller.signal)) {preparationLast=true;continue;}
                preparationLast=false;
                const job = await claimCalculationSlice(pool);
                if (job) {
                  if (typeof job.bulk_submission_sha256 !== 'string') batch = undefined;
                  else if (!batch || batch.jobId !== job.id || batch.projectId !== job.project_id) {
                    batch = { jobId: job.id, projectId: job.project_id, cache: createCapacityBatchCache() };
                  }
                  await executeJob(pool,job,controller.signal,engine!,reuse,batch?.cache,onResultCommitted);
                } else {
                  batch = undefined;
                  await delay(1000,undefined,{signal:controller.signal});
                }
              }
            } finally {
              reuse.clear();
              try {await engine?.close();}
              catch(error) {
                // An unreaped lane must not start another owner or return its locked
                // connection to the pool. Quarantine until the backend terminates.
                controller.abort();releaseOwner=false;fatalStop??=error;
              }
              if(releaseOwner&&!discardOwner)await owner.query("SELECT pg_advisory_unlock(hashtext('wfc-pathfinder-engine-worker-v1'))").catch(() => {discardOwner=true;});
            }
          } catch(error) {if (!controller.signal.aborted) {console.error('PathFinder worker temporarily unavailable.'); await delay(5000,undefined,{signal:controller.signal}).catch(() => undefined);}}
          finally {await release();}
        }
      })().finally(() => {preparation.close();manualRouting.close();});
    },
    executePreparation(request:EngineInvocation,signal:AbortSignal):Promise<EngineResponse> {
      if (!work || controller.signal.aborted) return Promise.reject(new PathFinderError('PREPARATION_WORKER_UNAVAILABLE',503));
      return preparation.enqueue(request,signal);
    },
    executeManualRoute(request:EngineInvocation,signal:AbortSignal):Promise<EngineResponse> {
      if (!work || controller.signal.aborted) return Promise.reject(new PathFinderError('PREPARATION_WORKER_UNAVAILABLE',503));
      return manualRouting.enqueue(request,signal);
    },
    get failureCode():string|null {
      if(!fatalStop)return unavailableCode??null;
      const code=(fatalStop as {code?:unknown}).code;
      return typeof code==='string'&&/^[A-Z][A-Z0-9_]{0,95}$/.test(code)?code:'WORKER_FATAL';
    },
    async stop():Promise<void> {controller.abort();preparation.close();manualRouting.close(); await work;if(fatalStop)throw fatalStop;},
  };
}
