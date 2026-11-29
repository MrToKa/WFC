import { describe, expect, it } from 'vitest';
import { isGvlExpiredPairCandidate, isGvlStage4RecoveryCandidate } from '../../api/gvlStage4Recovery';

type Target = Parameters<typeof isGvlExpiredPairCandidate>[0];
const first:Target = {
  cable_id:'47e68ec4-603a-4002-8dd1-7b011bb96024',impact_id:'787b09d2-269b-44f8-90a0-ac56f2f50203',
  job_id:'42683c6f-32e2-4ce5-bcdc-f5a0973d693e',proposal_id:'e29863e5-4503-44e1-b1ba-68a84e162cb3',
  eligible:true,latest:true,route_success:true,item_state:'complete',item_status:'calculated',proposal_status:'calculated',
  response_status:'calculated',pair_state:'authority-expired',pair_reason:'AUTOMATIC_PAIR_AUTHORITY_EXPIRED',
  pair_receipt_id:null,job_state:'failed',job_failure:'LOCATION_IMPACT_AUTHORITY_EXPIRED',
  impact_expires_at:'2026-11-20T22:31:29.650Z',job_updated_at:'2026-11-20T22:32:10.709Z',
  admission_refusal:null,manual_protected:false,execution_locked:false,started_execution:false,control_revision:'1',
  cable_revision:'1',dispatch_status:'enrolled',dispatch_reasons:['LOCATIONS_REQUIRED'],
};
const second = {...first,cable_id:'b0979edb-3821-4a10-8911-fa8e7d0b9a7e',impact_id:'aedc2296-c865-4b32-be49-08135e88b1bb',
  job_id:'89b93606-c8c7-417a-9d4f-85be199bc571',proposal_id:'b9cea9ff-5a92-42b5-ad26-68f425afa4f1'};

describe('two expired automatic writes',()=>{
  it('requires exact cable/proposal/job/impact ownership and keeps these rows out of general recovery',()=>{
    for(const row of [first,second]) {
      expect(isGvlExpiredPairCandidate(row)).toBe(true);
      expect(isGvlStage4RecoveryCandidate(row)).toBe(false);
    }
    for(const key of ['cable_id','impact_id','proposal_id','job_id'] as const)
      expect(isGvlExpiredPairCandidate({...first,[key]:second[key]})).toBe(false);
  });
  it('refuses a written, changed, protected, incomplete or unsuccessful route',()=>{
    for(const change of [
      {pair_receipt_id:first.job_id}, {pair_state:'written'}, {pair_reason:'AUTOMATIC_PAIR_NO_CURRENT_RESULT'},
      {cable_revision:'2'}, {control_revision:'2'}, {execution_locked:true}, {manual_protected:true},
      {started_execution:true}, {response_status:'no_path'}, {route_success:false}, {admission_refusal:'ADMIN_REQUIRED'},
      {job_updated_at:'2026-11-20T20:00:00.000Z'}, {item_state:'waiting'},
    ]) expect(isGvlExpiredPairCandidate({...first,...change})).toBe(false);
  });
});
