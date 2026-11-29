import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isGvlStage4RecoveryCandidate, prepareGvlStage4Recovery } from './gvlStage4Recovery';
import { fetchPathFinderJob, fetchPathFinderState, PathFinderApiError, submitAllPathFinderCalculations } from './pathfinder';
import { fetchPathFinderCableWorkflowDetail } from './pathfinderCableWorkflow';
import { fetchLocationImpactProgress } from './pathfinderLocationImpacts';
import { validateGvlStage4Pack } from './gvlStage4';
vi.mock('./gvlStage4',()=>({validateGvlStage4Pack:vi.fn()}));
vi.mock('./pathfinder',async load=>({...await load<typeof import('./pathfinder')>(),
  fetchPathFinderJob:vi.fn(),fetchPathFinderState:vi.fn(),submitAllPathFinderCalculations:vi.fn()}));
vi.mock('./pathfinderCableWorkflow',()=>({fetchPathFinderCableWorkflowDetail:vi.fn()}));
vi.mock('./pathfinderLocationImpacts',()=>({fetchLocationImpactProgress:vi.fn()}));
const id=(n:number)=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
const project=id(9999),model=id(9998),actor=id(9997),session={projectId:project,accountId:actor,token:'test'};
const scope={modelVersionId:model,selectionRevision:'2',contentFingerprint:'a'.repeat(64)};
const locations=Array.from({length:279},(_,i)=>({name:'L'+i,location:id(9000+i),impact:id(7000+i),job:null,current:true}));
const rows=Array.from({length:886},(_,i)=>({cable_id:id(i+1),impact_id:locations[i%279].impact,job_id:null, latest:true as const,
  eligible:true,job_state:null,job_failure:null,job_updated_at:null,impact_expires_at:'2026-11-20T22:42:00.000Z',item_state:null,item_status:null,proposal_id:null,proposal_status:null,response_status:null,
  pair_state:null,pair_reason:null,admission_refusal:null,dispatch_status:'awaiting-authority',dispatch_reasons:['LOCATION_IMPACT_AUTHORITY_EXPIRED'],
  cable_revision:'1',control_revision:'1',manual_protected:i!==0,execution_locked:false,started_execution:false}));
const report={project,modelVersionId:model,actorId:actor,registryRevision:'17',runFullySettled:true,exactPlannedLocations:true,
  exactPlannedAffectedCables:true,currentScope:true,savedLocations:279,currentSavedHeads:279,finalOwnedTargets:886,locations,finalCableOutcomes:rows};
describe('GVL244 stage 4 recovery scope',()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    localStorage.clear();
    vi.mocked(validateGvlStage4Pack).mockResolvedValue({projectId:project,current:scope,resultsSha256:'c'.repeat(64),
      affectedCableIds:rows.map(r=>r.cable_id),eligibleCableIds:rows.slice(0,807).map(r=>r.cable_id),
      rows:locations.map(r=>({locationId:r.location,name:r.name})),preferences:{secondaryDistanceMeters:2,preferVerticalApproach:true,
        barrierRouting:{schemaVersion:'wfc.pf.barrier-admission-intent.v1',scope:{...scope,projectId:project,coordinateFrame:'canonical-world-metres',captureFrameId:id(9996),captureFrameSha256:'b'.repeat(64)},
          expectedRegistryRevision:'0',expectedSnapshot:null,drillThroughWalls:true}}} as never);
    vi.mocked(fetchPathFinderState).mockResolvedValue({activeModel:scope,registryRevision:'17',settings:{connectionGap:'2'}} as never);
    vi.mocked(fetchLocationImpactProgress).mockResolvedValue({impact:{jobId:null,status:'awaiting-authority',current:scope,
      reasonCodes:['LOCATION_IMPACT_AUTHORITY_EXPIRED']}} as never);
    vi.mocked(fetchPathFinderCableWorkflowDetail).mockResolvedValue({row:{cable:{cableWriteRevision:'1'},from:{pointAvailable:true},to:{pointAvailable:true},
      calculation:{jobId:null,outcome:'not-evaluated'}}} as never);
    vi.mocked(fetchPathFinderJob).mockRejectedValue(new PathFinderApiError('JOB_NOT_FOUND',404));
  });
  it('selects temporary admission failures, not geometric outcomes or protected work',()=>{
    const item=rows[0];expect(isGvlStage4RecoveryCandidate(item)).toBe(true);
    for(const change of [{manual_protected:true},{control_revision:null},{execution_locked:true},{started_execution:true},{item_state:'blocked'},
      {proposal_id:id(3),proposal_status:'stale',item_status:'stale',response_status:'no_path'},
      {pair_state:'review-required'},{dispatch_reasons:['ADMIN_REQUIRED']}])expect(isGvlStage4RecoveryCandidate({...item,...change})).toBe(false);
  });
  it('refuses partial runs and stale model state before submission',async()=>{
    await expect(prepareGvlStage4Recovery(session,{}, {...report,runFullySettled:false})).rejects.toThrow();
    vi.mocked(fetchPathFinderState).mockResolvedValue({activeModel:{...scope,selectionRevision:'3'},registryRevision:'17'} as never);
    await expect(prepareGvlStage4Recovery(session,{},report)).rejects.toThrow(/model/i);
    expect(submitAllPathFinderCalculations).not.toHaveBeenCalled();
  });
  it('requires an expired original authority for a generic top-level failure',()=>{
    const failed={...rows[0],job_id:id(3),job_state:'failed',item_state:'waiting',
      job_failure:'The recalculation request is unavailable or changed. Retain an uncertain command and refresh its context.'};
    expect(isGvlStage4RecoveryCandidate({...failed,job_updated_at:'2026-11-20T22:41:59.000Z'})).toBe(false);
    expect(isGvlStage4RecoveryCandidate({...failed,job_updated_at:'2026-11-20T22:42:01.000Z'})).toBe(true);
    expect(isGvlStage4RecoveryCandidate({...failed,item_state:'blocked',job_updated_at:'2026-11-20T22:42:01.000Z'})).toBe(false);
  });
  it.each([
    ['running','calculating','The recalculation request is unavailable or changed. Retain an uncertain command and refresh its context.'],
    ['waiting','ready','LOCATION_IMPACT_AUTHORITY_EXPIRED'],
  ])('recovers a %s item after its original job expired without publishing a proposal',async(itemState,itemStatus,jobFailure)=>{
    const cableId=rows[0].cable_id, impactId=rows[0].impact_id, jobId=id(4422);
    const expiry='2026-11-20T22:25:01.250Z';
    const audit={...report,locations:locations.map(s=>s.impact===impactId?{...s,job:jobId}:s),
      finalCableOutcomes:rows.map(s=>s.impact_id!==impactId?s:{...s,job_id:jobId,job_state:'failed',job_failure:jobFailure,
        job_updated_at:'2026-11-20T22:25:01.688Z',impact_expires_at:expiry,item_state:itemState,item_status:itemStatus,
        pair_state:'refused',pair_reason:'AUTOMATIC_PAIR_NO_CURRENT_RESULT',dispatch_status:'enrolled',dispatch_reasons:['LOCATIONS_REQUIRED']})};
    vi.mocked(fetchLocationImpactProgress).mockResolvedValue({impact:{jobId,status:'awaiting-authority',current:scope,authorityExpiresAt:expiry,
      reasonCodes:['LOCATIONS_REQUIRED','LOCATION_IMPACT_AUTHORITY_EXPIRED']}} as never);
    vi.mocked(fetchPathFinderJob).mockResolvedValue({status:'failed',failure:jobFailure,cancelRequested:false,
      items:[{cableId,status:itemStatus,state:itemState,automaticUpdate:{status:'refused',reasonCode:'AUTOMATIC_PAIR_NO_CURRENT_RESULT',receiptId:null}}]} as never);
    vi.mocked(fetchPathFinderCableWorkflowDetail).mockResolvedValue({row:{cable:{cableWriteRevision:'1'},
      from:{pointAvailable:true},to:{pointAvailable:true},calculation:{jobId,jobStatus:'failed',itemState,
        outcome:'not-evaluated',proposalId:null,acceptedMatchesCurrent:false,automaticUpdate:{status:'refused'}}}} as never);
    const ticket=await prepareGvlStage4Recovery(session,{},audit);
    expect(ticket?.preview.jobs[0].cableIds).toEqual([cableId]);
    expect(submitAllPathFinderCalculations).not.toHaveBeenCalled();
  });
  it('resumes the original keyed submission after a lost ACK and a page restart advances the cable revision',async()=>{
    const first=await prepareGvlStage4Recovery(session,{},report);
    const jobId=first!.preview.jobs[0].jobId;
    vi.mocked(submitAllPathFinderCalculations).mockResolvedValueOnce({kind:'unknown',code:'NETWORK_LOST'});
    await expect(first!.submit()).rejects.toThrow('uncertain');
    const sent=vi.mocked(submitAllPathFinderCalculations).mock.calls[0][2];
    vi.mocked(fetchPathFinderCableWorkflowDetail).mockClear().mockResolvedValue({row:{cable:{cableWriteRevision:'2'},from:{pointAvailable:true},to:{pointAvailable:true},calculation:{savedExactDisplay:true}}} as never);
    vi.mocked(fetchPathFinderJob).mockResolvedValue({items:[{cableId:id(1)}]} as never);
    const resumed=await prepareGvlStage4Recovery(session,{},report);
    expect(resumed?.resuming).toBe(true);
    expect(resumed?.preview).toEqual(first!.preview);
    expect(vi.mocked(submitAllPathFinderCalculations)).toHaveBeenCalledTimes(1);
    vi.mocked(submitAllPathFinderCalculations).mockResolvedValueOnce({kind:'acknowledged',jobId,duplicate:true,registryRevision:'17'});
    await resumed!.submit();
    expect(vi.mocked(submitAllPathFinderCalculations).mock.calls[1][2]).toEqual(sent);
    expect(fetchPathFinderCableWorkflowDetail).not.toHaveBeenCalled();
    await expect(prepareGvlStage4Recovery({...session,accountId:id(99)}, {}, report)).rejects.toThrow('different owners');
    localStorage.clear();
    expect(await prepareGvlStage4Recovery(session,{},report)).toBeNull();
    expect(submitAllPathFinderCalculations).toHaveBeenCalledTimes(2);
  });
  it('keeps the pending identifier and refuses a fresh write if an unaccepted job lost its eligible cable',async()=>{
    const first=await prepareGvlStage4Recovery(session,{},report);
    vi.mocked(submitAllPathFinderCalculations).mockResolvedValueOnce({kind:'unknown',code:'NETWORK_LOST'});
    await expect(first!.submit()).rejects.toThrow('uncertain');
    vi.mocked(fetchPathFinderCableWorkflowDetail).mockResolvedValue({row:{cable:{cableWriteRevision:'2'},from:{pointAvailable:false},to:{pointAvailable:true},calculation:{}}} as never);
    const next=await prepareGvlStage4Recovery(session,{},report);
    await expect(next!.submit()).rejects.toThrow('candidates changed');
    expect(submitAllPathFinderCalculations).toHaveBeenCalledTimes(1);
    vi.mocked(fetchPathFinderJob).mockRejectedValue(new PathFinderApiError('ADMIN_REQUIRED',403));
    await expect(next!.submit()).rejects.toThrow();
    expect(submitAllPathFinderCalculations).toHaveBeenCalledTimes(1);
  });
  it('omits a cable if its opposite end is no longer ready or a no-path result already exists',async()=>{
    for(const change of [{to:{pointAvailable:false}},{calculation:{jobId: id(20),outcome:'no-path'}}]){
      vi.mocked(fetchPathFinderCableWorkflowDetail).mockResolvedValueOnce({row:{cable:{cableWriteRevision:'1'},
        from:{pointAvailable:true},to:{pointAvailable:true},calculation:{jobId:null,outcome:'not-evaluated'},...change}} as never);
      expect(await prepareGvlStage4Recovery(session,{},report)).toBe(null);
    }
    expect(submitAllPathFinderCalculations).not.toHaveBeenCalled();
  });
  it('builds a stable key and submits the exact allowlisted subset only on request',async()=>{
    const ticket=await prepareGvlStage4Recovery(session,{},report);
    expect(ticket?.preview.jobs[0].cableIds).toEqual([id(1)]);expect(submitAllPathFinderCalculations).not.toHaveBeenCalled();
    const again=await prepareGvlStage4Recovery(session,{},report);expect(ticket?.preview).toEqual(again?.preview);
    const jobId=ticket!.preview.jobs[0].jobId;
    vi.mocked(submitAllPathFinderCalculations).mockResolvedValue({kind:'acknowledged',jobId,registryRevision:'17',duplicate:false});
    const ack=await ticket!.submit();
    expect(ack.jobs[0].jobId).toBe(jobId);
    expect(submitAllPathFinderCalculations).toHaveBeenCalledWith(project,'test',expect.objectContaining({cableIds:[id(1)],submissionId:jobId,force:true}),expect.anything());
    vi.mocked(fetchPathFinderJob).mockResolvedValue({items:[{cableId:id(1)}]} as never);
    expect(await ticket!.submit()).toEqual(ack);
    expect(vi.mocked(submitAllPathFinderCalculations).mock.calls[1][2]).toEqual(vi.mocked(submitAllPathFinderCalculations).mock.calls[0][2]);
  });
});
