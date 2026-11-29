import { z } from 'zod';
import { recoveryJournal } from './gvlStage5RecoveryJournal';
import { canonicalPurposeJson, policyRevisionSchema as revision, policyUuidSchema as uuid } from '../../shared/pathfinderPurposePolicy';
import { AUTOMATIC_PAIR_POLICY } from '../../shared/pathfinderAutomaticPair';
import { digestSha256 } from '../utils/sha256';
import { validateGvlStage4Pack, type GvlStage4Pack } from './gvlStage4';
import { fetchPathFinderCableWorkflowDetail } from './pathfinderCableWorkflow';
import { fetchLocationImpactProgress } from './pathfinderLocationImpacts';
import { request as requestWfc } from './http';
import type { Cable } from './types';
import { executionRoutingReasons } from '../../shared/cableRoutingControl';
import { bulkCalculationRequestSchema, fetchPathFinderJob, fetchPathFinderState, PathFinderApiError, submitAllPathFinderCalculations, type PathFinderJob } from './pathfinder';

const reportSchema = z.object({
  project:uuid, modelVersionId:uuid, actorId:uuid, registryRevision:revision, runFullySettled:z.literal(true),
  exactPlannedLocations:z.literal(true), exactPlannedAffectedCables:z.literal(true), currentScope:z.literal(true),
  savedLocations:z.literal(279), currentSavedHeads:z.literal(279), finalOwnedTargets:z.literal(886),
  locations:z.array(z.object({ name:z.string(),location:uuid,current:z.literal(true),impact:uuid,job:uuid.nullable() })).length(279),
  finalCableOutcomes:z.array(z.object({
    cable_id:uuid,impact_id:uuid,latest:z.literal(true),eligible:z.boolean(),job_id:uuid.nullable(),
    job_state:z.string().nullable(),job_failure:z.string().nullable(),job_updated_at:z.string().datetime().nullable(),
    impact_expires_at:z.string().datetime(),item_state:z.string().nullable(),item_status:z.string().nullable(),
    proposal_id:uuid.nullable(),proposal_status:z.string().nullable(),response_status:z.string().nullable(),
    pair_state:z.string().nullable(),pair_reason:z.string().nullable(),admission_refusal:z.string().nullable(),
    pair_receipt_id:uuid.nullable().optional(),route_success:z.boolean().nullable().optional(),
    dispatch_status:z.string(),dispatch_reasons:z.array(z.string()),cable_revision:revision,control_revision:revision.nullable(),
    manual_protected:z.boolean().nullable(),execution_locked:z.boolean().nullable(),started_execution:z.boolean(),
  })).length(886),
});
type Report = z.infer<typeof reportSchema>;
type Target = Report['finalCableOutcomes'][number];
type Session = {projectId:string; accountId:string; token:string; signal?:AbortSignal};
export type GvlRecoveryMode='unfinished'|'expired-pair';
const expiredPairOrigins=[
  {cable:'47e68ec4-603a-4002-8dd1-7b011bb96024',impact:'787b09d2-269b-44f8-90a0-ac56f2f50203',
    job:'42683c6f-32e2-4ce5-bcdc-f5a0973d693e',proposal:'e29863e5-4503-44e1-b1ba-68a84e162cb3'},
  {cable:'b0979edb-3821-4a10-8911-fa8e7d0b9a7e',impact:'aedc2296-c865-4b32-be49-08135e88b1bb',
    job:'89b93606-c8c7-417a-9d4f-85be199bc571',proposal:'b9cea9ff-5a92-42b5-ad26-68f425afa4f1'},
] as const;
export function isGvlExpiredPairCandidate(row:Target) {
  return expiredPairOrigins.some(id=>id.cable===row.cable_id && id.impact===row.impact_id && id.job===row.job_id && id.proposal===row.proposal_id)
    && row.eligible && row.latest && row.route_success===true && row.item_state==='complete' && row.item_status==='calculated'
    && row.response_status==='calculated' && row.proposal_status==='calculated' && row.pair_state==='authority-expired'
    && row.pair_reason==='AUTOMATIC_PAIR_AUTHORITY_EXPIRED' && row.pair_receipt_id===null && row.job_state==='failed'
    && row.job_failure==='LOCATION_IMPACT_AUTHORITY_EXPIRED' && row.job_updated_at!==null
    && Date.parse(row.job_updated_at)>=Date.parse(row.impact_expires_at) && row.admission_refusal===null
    && row.cable_revision==='1' && row.control_revision==='1' && row.manual_protected===false
    && row.execution_locked===false && !row.started_execution;
}
const temporary = new Set(['LOCATION_IMPACT_AUTHORITY_EXPIRED','LOCATION_IMPACT_COLLECTION_DEADLINE',
  'RECALCULATION_COLLECTION_DEADLINE','SCHEDULER_DATABASE_BUSY','ENDPOINT_DATABASE_BUSY']);
const originalAuthorityFailure = 'The recalculation request is unavailable or changed. Retain an uncertain command and refresh its context.';
const expiredBeforeFinalJob = (row:Target) => row.job_failure===originalAuthorityFailure && row.job_updated_at!==null &&
  Date.parse(row.job_updated_at)>=Date.parse(row.impact_expires_at);
const check = (value:unknown,message:string) => {if(!value) throw new Error('GVL244 recovery: '+message);};
async function hash(value:unknown) {
  const bytes=await digestSha256(new TextEncoder().encode(canonicalPurposeJson(value)));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
const norm = (s:string)=>s.normalize('NFC').trim().toUpperCase();
export function isGvlStage4RecoveryCandidate(row:Target) {
  if(!row.eligible || row.control_revision===null || row.manual_protected!==false || row.execution_locked!==false || row.started_execution
    || row.admission_refusal || row.pair_state==='review-required' || row.pair_state==='written' || row.pair_state==='already-written') return false;
  // A stale proposal can retain the original geometric outcome; no_path and
  // resource/geometry failures are never sent back to the engine by this path.
  if(row.proposal_id) return row.proposal_status==='stale' && row.item_status==='stale' && row.response_status==='calculated';
  if(row.proposal_status!==null || row.response_status!==null || row.item_state==='blocked') return false;
  if(!row.job_id) return ['awaiting-authority','failed','blocked'].includes(row.dispatch_status) &&
    row.dispatch_reasons.length>0 && row.dispatch_reasons.every(r=>temporary.has(r));
  return row.job_state==='failed' && (temporary.has(row.job_failure??'') || expiredBeforeFinalJob(row)) &&
    ['waiting','running'].includes(row.item_state??'');
}

function validateRun(pack:GvlStage4Pack, raw:unknown, session:Session, mode:GvlRecoveryMode) {
  const report=reportSchema.parse(raw);
  check(pack.projectId===session.projectId && report.project===session.projectId && report.actorId===session.accountId &&
    report.modelVersionId===pack.current.modelVersionId,'The audit and signed-in run have different owners or scopes.');
  const locations=new Map(pack.rows.map(r=>[r.locationId,r]));
  check(new Set(report.locations.map(r=>r.location)).size===279 && new Set(report.locations.map(r=>r.impact)).size===279 &&
    report.locations.every(s=>norm(locations.get(s.location)?.name??'')===norm(s.name)),'The complete approved set of saved heads is required.');
  const effects=new Map(report.locations.map(s=>[s.impact,s]));
  const affected=new Set(pack.affectedCableIds), ready=new Set(pack.eligibleCableIds);
  check(affected.size===886 && ready.size===807 && new Set(report.finalCableOutcomes.map(i=>i.cable_id)).size===886 &&
    report.finalCableOutcomes.every(i=>affected.has(i.cable_id) && effects.get(i.impact_id)?.job===i.job_id),
    'Every affected cable must have a current, run-owned impact.');
  const filter=mode==='expired-pair'?isGvlExpiredPairCandidate:isGvlStage4RecoveryCandidate;
  const candidates=report.finalCableOutcomes.filter(i=>ready.has(i.cable_id) && filter(i));
  if(mode==='expired-pair')check(candidates.length===2, 'The two original expired writes could not be authenticated.');
  return {report,candidates:candidates.sort((a,b)=>a.cable_id.localeCompare(b.cable_id))};
}

async function stateGuard(pack:GvlStage4Pack, report:Report, session:Session) {
  const state=await fetchPathFinderState(session.projectId,session.token,session.signal);
  check(state.activeModel.modelVersionId===pack.current.modelVersionId &&
    state.activeModel.contentFingerprint===pack.current.contentFingerprint && state.activeModel.selectionRevision===pack.current.selectionRevision &&
    state.registryRevision===report.registryRevision,'Current model or binding registry changed.');
  return state;
}

async function verifyLiveTargets(session:Session, pack:GvlStage4Pack, report:Report, candidates:Target[], mode:GvlRecoveryMode) {
  const jobs=new Map<string,PathFinderJob>();
  const seenImpacts=new Set<string>();
  const eligible:Target[]=[];
  const currentCableRows = new Map<string,Cable>();
  if(mode==='expired-pair' && candidates.length) {
    const query=new URLSearchParams({ids:candidates.map(c=>c.cable_id).join(',')});
    const {cables}=await requestWfc<{cables:Cable[]}>('/api/projects/'+pack.projectId+'/cables?'+query,{token:session.token});
    for(const cable of cables) {
      check(cable.projectId===pack.projectId && candidates.some(c=>c.cable_id===cable.id) && !currentCableRows.has(cable.id),'Cable ownership changed.');
      currentCableRows.set(cable.id,cable);
    }
  }
  for(const row of candidates){
    session.signal?.throwIfAborted();
    if(mode==='expired-pair') {
      const live=currentCableRows.get(row.cable_id), control=live?.routingControl;
      if(!live || !control || live.cableWriteRevision!==row.cable_revision || live.routingControlRevision!==row.control_revision
        || control.manualProtected || executionRoutingReasons(live,control.executionLocked).length || live.routing?.trim())continue;
    }
    if(!seenImpacts.has(row.impact_id)) {
      const {impact}=await fetchLocationImpactProgress(pack.projectId,session.token,session.accountId,row.impact_id,session.signal);
      check(impact.jobId===row.job_id && impact.current.contentFingerprint===pack.current.contentFingerprint &&
        impact.current.modelVersionId===pack.current.modelVersionId && !['pending','collecting','queued','running'].includes(impact.status),
        'The originating impact changed or has unfinished work.');
      if(!row.job_id) check(impact.reasonCodes.some(r=>temporary.has(r)),'A fresh read did not confirm the temporary admission failure.');
      if(expiredBeforeFinalJob(row)) check(impact.status==='awaiting-authority' &&
        impact.reasonCodes.includes('LOCATION_IMPACT_AUTHORITY_EXPIRED') && impact.authorityExpiresAt===row.impact_expires_at,
        'The original finite impact authority is not confirmed expired.');
      seenImpacts.add(row.impact_id);
    }
    if(row.job_id) {
      let job=jobs.get(row.job_id);
      if(!job) {job=await fetchPathFinderJob(pack.projectId,session.token,row.job_id,session.signal);jobs.set(row.job_id,job);}
      check(job.status===row.job_state && job.failure===row.job_failure && !job.cancelRequested,'Original job changed.');
      const item=job.items?.find(i=>i.cableId===row.cable_id);
      check(item && item.state===row.item_state && item.status===row.item_status &&
        (item.proposalId??null)===row.proposal_id,'Original cable result changed.');
      if(item?.retainedRoute==='manual' || item?.retainedRoute==='execution')continue;
      if(mode==='expired-pair' && (item?.retainedRoute==='saved' || item?.automaticUpdate?.status!=='authority-expired'
        || item.automaticUpdate.reasonCode!=='AUTOMATIC_PAIR_AUTHORITY_EXPIRED' || item.automaticUpdate.receiptId!==null))continue;
    }
    const detail=await fetchPathFinderCableWorkflowDetail(pack.projectId,session.token,row.cable_id,pack.preferences,session.signal);
    const cable=detail.row, calc=cable.calculation;
    if(cable.cable.cableWriteRevision!==row.cable_revision || cable.mto==='MV' || cable.savedManualRoute ||
      !cable.from.pointAvailable || !cable.to.pointAvailable || calc.acceptedMatchesCurrent || calc.savedExactDisplay ||
      ['queued','running','cancelled'].includes(calc.jobStatus??'') || calc.automaticUpdate?.status==='review-required')continue;
    if(mode==='expired-pair') {
      if(calc.jobId!==row.job_id || calc.proposalId!==row.proposal_id || calc.outcome!=='calculated'
        || calc.itemState!=='complete' || calc.automaticUpdate?.status!=='authority-expired'
        || calc.automaticUpdate.reasonCode!=='AUTOMATIC_PAIR_AUTHORITY_EXPIRED' || calc.automaticUpdate.receiptId!==null)continue;
    } else {
      if(!['not-evaluated','failed','stale'].includes(calc.outcome))continue;
      if(calc.jobId && (row.job_id!==calc.jobId || calc.proposalId!==row.proposal_id))continue;
    }
    eligible.push(row);
  }
  const state=await stateGuard(pack,report,session);
  return {eligible,state};
}

/** Called by the operator's signed-in WFC session after the normal location
 * impacts and writers have settled. No mutations during preparation. */
export async function prepareGvlStage4Recovery(session:Session, rawPack:unknown, rawAudit:unknown, mode:GvlRecoveryMode='unfinished') {
  const pack=await validateGvlStage4Pack(rawPack);
  const {report,candidates}=validateRun(pack,rawAudit,session,mode);
  const state=await stateGuard(pack,report,session);
  const journal=recoveryJournal(await hash({project:pack.projectId,actor:session.accountId,mode,report,results:pack.resultsSha256}));
  const previous=journal.read();
  // A committed job can already have advanced every cable revision by the time
  // a browser reopens. Reconstruct its identity from the original audited rows.
  const selected=previous?new Set(previous.cableIds):null;
  const eligible=selected ? candidates.filter(row=>selected.has(row.cable_id))
    : (await verifyLiveTargets(session,pack,report,candidates,mode)).eligible;
  if(previous)check(eligible.length===previous.cableIds.length,'The recorded job is outside the verified audit scope.');
  if(!eligible.length)return null;
  const ids=eligible.map(i=>i.cable_id);
  const basis={project:pack.projectId,model:pack.current,actor:session.accountId,registry:report.registryRevision,
    items:eligible.map(r=>[r.cable_id,r.cable_revision,r.control_revision,r.impact_id,r.job_id,r.proposal_id]),preferences:pack.preferences,
    connectionGap:state.settings.connectionGap};
  const h=await hash(basis);
  const submissionId=[h.slice(0,8),h.slice(8,12),'8'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');
  const request=bulkCalculationRequestSchema.parse({cableIds:ids, submissionId, expectedRegistryRevision:report.registryRevision,force:true,
    automaticPairPolicy:AUTOMATIC_PAIR_POLICY,options:{connectionToleranceMeters:Number(state.settings.connectionGap),sampleSpacingMeters:0.125,
      maxGraphNodes:200000,maxGraphConnections:1000000,...pack.preferences}});
  const requestSha256=await hash(request);
  const intent={jobId:submissionId,requestSha256,cableIds:ids};
  if(previous)check(previous.jobId===submissionId && previous.requestSha256===requestSha256 &&
    previous.cableIds.every((id,i)=>ids[i]===id),'The recorded request differs from the current model or project settings.');
  const ack={project:pack.projectId,modelVersionId:pack.current.modelVersionId,resultsSha256:pack.resultsSha256,
    jobs:[{jobId:submissionId,cableIds:[...ids],actorId:session.accountId,requestSha256,request:structuredClone(request)}]};
  // Keep the validated request private. An edited audit or changed client array
  // cannot expand it after the final read. The caller can persist ACK evidence.
  return {preview:structuredClone(ack),resuming:Boolean(previous),async submit(){
    // If a response was lost, check the same scoped job first, even if its run
    // already changed cable revisions. The source never issues an unkeyed retry.
    let alreadyExists=false;
    try {
      const prior=await fetchPathFinderJob(pack.projectId,session.token,submissionId,session.signal);
      check(prior.items?.length===ids.length && new Set(prior.items.map(i=>i.cableId)).size===ids.length && prior.items.every(i=>ids.includes(i.cableId)),
        'An existing submission has a different cable scope.');
      alreadyExists=true;
    } catch(error) {
      if(!(error instanceof PathFinderApiError && error.status===404 && error.code==='JOB_NOT_FOUND'))throw error;
    }
    if(!alreadyExists) {
      const frozen=await verifyLiveTargets(session,pack,report,candidates,mode);
      check(frozen.state.settings.connectionGap===state.settings.connectionGap &&
        frozen.eligible.length===ids.length && frozen.eligible.every((row,i)=>row.cable_id===ids[i]),'One or more recovery candidates changed; refresh the audit.');
    }
    // Replay against the authoritative bulk-submission receipt even when GET
    // found the ID. Only this keyed API verifies the initiating actor and full request hash.
    journal.retain(intent);
    const result=await submitAllPathFinderCalculations(pack.projectId,session.token,request,{signal:session.signal});
    check(result.kind==='acknowledged' && result.jobId===submissionId,
      result.kind==='unknown'?'The submission response is uncertain; reconcile this same submission ID.':'WFC did not acknowledge the scoped recovery.');
    return structuredClone(ack);
  }};
}
