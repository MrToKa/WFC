import {describe,it,expect,vi} from 'vitest';
import type {PoolClient} from 'pg';
import {createRecalculationRepository,recalculationTransaction,readRecalculationJobAuthority,requireEnrollmentAuthority} from './recalculationRepository.js';
import {recalculationFixture,RECALCULATION_FIXTURE as f} from './recalculationFixtures.js';
import {AUTOMATIC_PAIR_POLICY} from '../../shared/pathfinderAutomaticPair.js';
import {assignAutomaticModelLocationsInTransaction} from './automaticModelLocationAssignment.js';

vi.mock('./automaticModelLocationAssignment.js',()=>({assignAutomaticModelLocationsInTransaction:vi.fn()}));

const enable={schemaVersion:'wfc.pf.recalculation-command.v1' as const,action:'enable' as const,expectedControlRevision:'1',idempotencyKey:f.key,reason:'Synthetic current-login authorization',preferences:{secondaryDistanceMeters:2,preferVerticalApproach:true},timeoutMilliseconds:60000};
async function sessionClaim(x:ReturnType<typeof recalculationFixture>,repository:ReturnType<typeof createRecalculationRepository>){
  const receipt=await repository.command(f.projectId,x.who,{...enable,schemaVersion:'wfc.pf.recalculation-command.v2',
    automaticPairPolicy:AUTOMATIC_PAIR_POLICY,runUntil:'login-expiry'});
  const claim={...x.claim,generation:receipt.context.desiredGeneration,controlRevision:receipt.context.controlRevision,
    authorityEpoch:receipt.automaticPairAuthorization!.authorityEpoch,automaticPairAuthorization:receipt.automaticPairAuthorization};
  Object.assign(x.db.claim!,{generation:claim.generation,control_revision:claim.controlRevision,authority_epoch:claim.authorityEpoch});
  return claim;
}
describe('durable recalculation command and generation repository (synthetic SQL)',()=>{
  it('requires explicit grant disable before a finite-login producer can be enabled',async()=>{const x=recalculationFixture();x.db.grantEnabled=true;await expect(createRecalculationRepository(x.pool,x.adapter).command(f.projectId,x.who,enable)).rejects.toMatchObject({code:'CALCULATION_GRANT_DISABLE_REQUIRED'});expect(x.db.commands.size).toBe(0);expect(x.db.events).toEqual([]);});
  it('valid same-preferences enable is a semantic no-op and exact historical replay precedes CAS',async()=>{
    const x=recalculationFixture(),r=createRecalculationRepository(x.pool,x.adapter),first=await r.command(f.projectId,x.who,enable);expect(first.context.controlRevision).toBe('1');expect(x.db.events).toEqual([]);
    x.db.state.control_revision='8';const duplicate=await r.command(f.projectId,x.who,enable);expect(duplicate.duplicate).toBe(true);expect(duplicate.context.controlRevision).toBe('1');expect(x.db.state.control_revision).toBe('8');
  });
  it('same key different payload refuses before a new mutation',async()=>{const x=recalculationFixture(),r=createRecalculationRepository(x.pool,x.adapter);await r.command(f.projectId,x.who,enable);await expect(r.command(f.projectId,x.who,{...enable,reason:'changed'})).rejects.toMatchObject({code:'RECALCULATION_IDEMPOTENCY_CONFLICT'});expect(x.db.state.control_revision).toBe('1');});
  it('new command CAS conflict refuses rather than arming the latest state',async()=>{const x=recalculationFixture();x.db.state.control_revision='2';await expect(createRecalculationRepository(x.pool,x.adapter).command(f.projectId,x.who,enable)).rejects.toMatchObject({code:'RECALCULATION_CONTROL_CONFLICT'});expect(x.db.commands.size).toBe(0);});
  it.each([1, 72])('bounds a newly enabled finite calculation under a %i-hour login', async loginHours => {
    vi.useFakeTimers();
    try {
      const now=Date.now(), hour=60 * 60_000, x=recalculationFixture();
      x.who.loginExpiresAt = now + loginHours * hour;
      x.db.state.enabled=false;
      const receipt=await createRecalculationRepository(x.pool,x.adapter).command(f.projectId,x.who,enable);
      expect(receipt.context).toMatchObject({enabled:true, controlRevision:'2'});
      expect(x.db.state.authority_epoch).toBe('2');
      expect(new Date(x.db.state.authority_expires_at).getTime()).toBe(now + Math.min(loginHours,48) * hour);
      expect(x.db.events).toEqual(['AUTOMATIC_ENABLED']);
    } finally { vi.useRealTimers(); }
  });
  it('retry is explicit and does not reuse the current generation',async()=>{const x=recalculationFixture();await createRecalculationRepository(x.pool,x.adapter).command(f.projectId,x.who,{schemaVersion:enable.schemaVersion,action:'retry',expectedControlRevision:'1',idempotencyKey:f.key,reason:'Explicit retry'});expect(x.db.state.desired_generation).toBe('3');expect(x.db.state.authority_epoch).toBe('2');});
  it('disable clears durable pause and invalidates the old epoch without changing engineering generation',async()=>{const x=recalculationFixture();x.db.state.paused=true;const value=await createRecalculationRepository(x.pool,x.adapter).command(f.projectId,x.who,{schemaVersion:enable.schemaVersion,action:'disable',expectedControlRevision:'1',idempotencyKey:f.key,reason:'Explicit disable'});expect(value.context).toMatchObject({enabled:false,paused:false,status:'disabled',desiredGeneration:'2'});expect(x.db.state.authority_epoch).toBe('2');});
  it('duplicate still checks current role before revealing a stored receipt',async()=>{const x=recalculationFixture(),r=createRecalculationRepository(x.pool,x.adapter);await r.command(f.projectId,x.who,enable);x.db.authority=false;await expect(r.command(f.projectId,x.who,enable)).rejects.toMatchObject({code:'ADMIN_REQUIRED'});});
  it('does not disclose project existence before current admin authority',async()=>{const x=recalculationFixture();x.db.authority=false;x.db.projectExists=false;await expect(createRecalculationRepository(x.pool,x.adapter).context(f.projectId,x.who)).rejects.toMatchObject({code:'ADMIN_REQUIRED'});});
  it('reads committed status with a compatible project lock while commands keep the write mutex',async()=>{
    const x=recalculationFixture(),repository=createRecalculationRepository(x.pool,x.adapter);
    await repository.context(f.projectId,x.who);
    expect(x.db.queries.slice(0,4)).toEqual(['BEGIN','SET TRANSACTION ISOLATION LEVEL REPEATABLE READ',
      "SET LOCAL lock_timeout='3000ms';SET LOCAL statement_timeout='15000ms';SET LOCAL idle_in_transaction_session_timeout='30000ms'",
      'SELECT id FROM projects WHERE id=$1 FOR KEY SHARE']);
    expect(x.db.queries).toContain('SELECT is_admin FROM users WHERE id=$1 FOR SHARE');
    expect(x.db.queries).toContain('SELECT user_id,expires_at,revoked_at FROM viewer_login_bindings WHERE login_id=$1 FOR SHARE');
    x.db.queries.length=0;
    await repository.command(f.projectId,x.who,enable);
    expect(x.db.queries).toContain('SELECT id FROM projects WHERE id=$1 FOR NO KEY UPDATE');
    expect(x.db.queries).not.toContain('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  });
  it('reports a status snapshot invalidated by concurrent authority changes as retryable database busy',async()=>{
    const x=recalculationFixture(),query=x.query.getMockImplementation()!;
    x.query.mockImplementation((sql,values)=>{
      if(sql==='SELECT is_admin FROM users WHERE id=$1 FOR SHARE')throw Object.assign(new Error('snapshot changed'),{code:'40001'});
      return query(sql,values);
    });
    await expect(createRecalculationRepository(x.pool,x.adapter).context(f.projectId,x.who)).rejects.toMatchObject({code:'RECALCULATION_DATABASE_BUSY',status:503});
    expect(x.db.queries.at(-1)).toBe('ROLLBACK');
  });
  it.each([
    {state:{paused:true},expected:'paused'},
    {state:{authority_expires_at:new Date(0).toISOString()},expected:'awaiting_authority'},
    {state:{enabled:false},expected:'disabled'},
    {state:{engine_unavailable_code:'ENGINE_IDENTITY_UNAVAILABLE'},expected:'blocked'},
  ])('retains current-generation completed progress while status remains $expected',async({state,expected})=>{
    const x=recalculationFixture();Object.assign(x.db.state,{enrolled_generation:'2',current_job_id:f.jobId,completed:0,total:3,ready_cables:3,blocked_cables:0},state);x.db.jobs.set(f.jobId,{state:'complete',cancel_requested:false,completed:3,total:3});
    const value=await createRecalculationRepository(x.pool,x.adapter).context(f.projectId,x.who);expect(value).toMatchObject({status:expected,completed:3,total:3,readyCables:3,blockedCables:0});
    expect(x.db.enrollments.size).toBe(0);expect(x.db.events).toEqual([]);
  });
  it('does not report an earlier generation completed job as progress for newer desired work',async()=>{
    const x=recalculationFixture();Object.assign(x.db.state,{desired_generation:'3',enrolled_generation:'2',current_job_id:f.jobId,completed:3,total:3,ready_cables:3,blocked_cables:0,status:'debouncing'});x.db.jobs.set(f.jobId,{state:'complete',cancel_requested:false,completed:3,total:3});
    const value=await createRecalculationRepository(x.pool,x.adapter).context(f.projectId,x.who);expect(value).toMatchObject({status:'debouncing',desiredGeneration:'3',enrolledGeneration:'2',completed:0,total:0,readyCables:0,blockedCables:0});
    expect(x.db.queries.some(sql=>sql.startsWith('SELECT state,cancel_requested'))).toBe(false);
  });
  it('takes scheduler guard only after the root bulk collector and atomically links the generation',async()=>{const x=recalculationFixture(),sequence:string[]=[];const original=x.adapter.createInTransaction;x.adapter.createInTransaction=async(c,input)=>{sequence.push('bulk-locks');const value=await original(c,{...input,beforeInsert:async()=>{sequence.push('guard');await input.beforeInsert();}});sequence.push('insert');return value;};const result=await createRecalculationRepository(x.pool,x.adapter).enrollClaim(x.claim);expect(sequence).toEqual(['bulk-locks','guard','insert']);expect(result.status).toBe('enrolled');expect(x.db.enrollments.size).toBe(1);expect(x.db.state.enrolled_generation).toBe('2');});
  it('commits newly found locations before starting a calculation generation',async()=>{
    const x=recalculationFixture(),repository=createRecalculationRepository(x.pool,x.adapter);
    const claim=await sessionClaim(x,repository);
    vi.mocked(assignAutomaticModelLocationsInTransaction).mockImplementationOnce(async()=>{
      x.db.state.desired_generation=(BigInt(claim.generation)+1n).toString();
      return 1;
    });
    expect(await repository.enrollClaim(claim)).toMatchObject({status:'superseded',jobId:null});
    expect(x.adapter.createInTransaction).not.toHaveBeenCalled();
    expect(x.db.enrollments.size).toBe(0);
    expect(x.db.state.desired_generation).not.toBe(claim.generation);
  });
  it('checks for From/To assignments before collecting the session-bound calculation scope',async()=>{
    const x=recalculationFixture(),repository=createRecalculationRepository(x.pool,x.adapter);
    const claim=await sessionClaim(x,repository);
    const assignment=vi.mocked(assignAutomaticModelLocationsInTransaction);
    assignment.mockClear().mockResolvedValueOnce(0);
    expect(await repository.enrollClaim(claim)).toMatchObject({status:'enrolled',jobId:f.jobId});
    expect(assignment).toHaveBeenCalledWith(x.client,f.projectId,x.who,expect.any(AbortSignal),expect.any(Function));
    expect(assignment.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(x.adapter.createInTransaction).mock.invocationCallOrder[0]);
  });
  it('lost acknowledgement retry sees the exact enrollment rather than calling the collector again',async()=>{const x=recalculationFixture(),r=createRecalculationRepository(x.pool,x.adapter);await r.enrollClaim(x.claim);const second=await r.enrollClaim(x.claim);expect(second).toMatchObject({status:'duplicate',jobId:f.jobId});expect(x.adapter.createInTransaction).toHaveBeenCalledTimes(1);});
  it('new generation during collection refuses the old job before insertion',async()=>{const x=recalculationFixture();x.adapter.createInTransaction=async(_c,input)=>{x.db.state.desired_generation='3';await input.beforeInsert();throw new Error('unreachable');};expect(await createRecalculationRepository(x.pool,x.adapter).enrollClaim(x.claim)).toMatchObject({status:'superseded'});expect(x.db.jobs.size).toBe(0);expect(x.db.enrollments.size).toBe(0);});
  it('foreign claim owner refuses even with the same generation',async()=>{const x=recalculationFixture();x.db.claim!.owner_token=f.actorId;await expect(createRecalculationRepository(x.pool,x.adapter).enrollClaim(x.claim)).rejects.toMatchObject({code:'RECALCULATION_CLAIM_FENCED'});expect(x.db.enrollments.size).toBe(0);});
  it('root adapter cannot omit its final generation guard',async()=>{const x=recalculationFixture();x.adapter.createInTransaction=async()=>({jobId:null,inputSha256:'a'.repeat(64),duplicate:false,total:3,readyCables:0,blockedCables:3,reasonCodes:['LOCATIONS_REQUIRED']});await expect(createRecalculationRepository(x.pool,x.adapter).enrollClaim(x.claim)).rejects.toMatchObject({code:'RECALCULATION_ADAPTER_GUARD_MISSING'});expect(x.db.enrollments.size).toBe(0);});
  it('all-blocked generation is durable without creating a complete empty-result job',async()=>{const x=recalculationFixture();x.adapter.createInTransaction=async(_c,input)=>{await input.beforeInsert();return {jobId:null,inputSha256:'a'.repeat(64),duplicate:false,total:3,readyCables:0,blockedCables:3,reasonCodes:['LOCATIONS_REQUIRED']};};const result=await createRecalculationRepository(x.pool,x.adapter).enrollClaim(x.claim);expect(result.status).toBe('blocked');expect(x.db.jobs.size).toBe(0);expect(x.db.state).toMatchObject({status:'blocked',enrolled_generation:'2',blocked_cables:3});});
  it('rejects invalid union counts and rolls back the callback job',async()=>{const x=recalculationFixture(),original=x.adapter.createInTransaction;x.adapter.createInTransaction=async(c,input)=>({...await original(c,input),total:2});await expect(createRecalculationRepository(x.pool,x.adapter).enrollClaim(x.claim)).rejects.toMatchObject({code:'RECALCULATION_ADAPTER_RESULT_INVALID'});expect(x.db.jobs.size).toBe(0);expect(x.db.enrollments.size).toBe(0);});
  it('aborted collection cannot publish a generation',async()=>{const x=recalculationFixture(),controller=new AbortController();controller.abort();await expect(createRecalculationRepository(x.pool,x.adapter).enrollClaim(x.claim,controller.signal)).rejects.toBeDefined();expect(x.db.enrollments.size).toBe(0);});
  it('discards the SQL connection when rollback acknowledgement fails',async()=>{const x=recalculationFixture();x.db.rollbackFails=true;await expect(recalculationTransaction(x.pool,f.projectId,x.who,async()=>{throw new Error('synthetic');})).rejects.toThrow('synthetic');expect(x.release).toHaveBeenCalledWith(true);});
  it('unknown COMMIT is reported without silently reusing the connection',async()=>{const x=recalculationFixture();x.db.commitLost=true;await expect(recalculationTransaction(x.pool,f.projectId,x.who,async()=>42)).rejects.toMatchObject({code:'RECALCULATION_COMMIT_OUTCOME_UNKNOWN'});expect(x.release).toHaveBeenCalledWith(true);});
});

describe('enrolled job live authority (one bounded caller-client read)',()=>{
  function client(overrides:Record<string,unknown>={}){const loginExpiry=new Date(Date.now()+120000);const row={authority_kind:'current-login',generation:'2',authority_epoch:'1',actor_id:f.actorId,login_id:f.loginId,authority_expires_at:new Date(Date.now()+60000),desired_generation:'2',current_epoch:'1',enabled:true,paused:false,current_actor:f.actorId,current_login:f.loginId,current_expiry:new Date(Date.now()+60000),requested_by:f.actorId,job_login:f.loginId,login_expires_at:loginExpiry,is_admin:true,login_user:f.actorId,expires_at:loginExpiry,revoked_at:null,...overrides};const query=vi.fn(async(sql:string,_values?:unknown[])=>({rows:sql.startsWith('SELECT impact_id FROM pf_location_impact_enrollments')?[]:sql.startsWith('SELECT is_admin FROM users')?[{is_admin:row.is_admin}]:sql.startsWith('SELECT user_id,expires_at')?[{user_id:row.login_user,expires_at:row.expires_at,revoked_at:row.revoked_at}]:[row]}));return {query,c:{query} as unknown as PoolClient};}
  it('manual jobs with no enrollment retain the normal principal path',async()=>{const c={query:vi.fn(async(sql:string)=>({rows:sql.startsWith('SELECT authority_kind')?[{authority_kind:'current-login'}]:[]}))} as unknown as PoolClient;expect(await readRecalculationJobAuthority(c,{projectId:f.projectId,jobId:f.jobId})).toEqual({enrolled:false});await expect(requireEnrollmentAuthority(c,{projectId:f.projectId,jobId:f.jobId})).resolves.toBeUndefined();});
  it('current exact enrollment is valid without heartbeat row locks',async()=>{const x=client();expect(await readRecalculationJobAuthority(x.c,{projectId:f.projectId,jobId:f.jobId})).toMatchObject({enrolled:true,valid:true});expect(x.query.mock.calls[0][0]).not.toContain('FOR SHARE');});
  it('locks the exact original user and login before scheduler state even for a different reviewing principal',async()=>{const x=client();await requireEnrollmentAuthority(x.c,{projectId:f.projectId,jobId:f.jobId});const statements=x.query.mock.calls.map(call=>call[0]);const original=statements.findIndex(sql=>sql.startsWith('SELECT actor_id,login_id'));expect(original).toBeGreaterThanOrEqual(0);expect(statements[original+1]).toBe('SELECT is_admin FROM users WHERE id=$1 FOR SHARE');expect(statements[original+2]).toBe('SELECT user_id,expires_at,revoked_at FROM viewer_login_bindings WHERE login_id=$1 FOR SHARE');expect(statements[original+3]).toContain('FOR SHARE OF e,s,j');expect(x.query.mock.calls[original+1][1]).toEqual([f.actorId]);expect(x.query.mock.calls[original+2][1]).toEqual([f.loginId]);});
  it.each([{desired_generation:'3'},{current_epoch:'2'},{paused:true},{enabled:false},{is_admin:false},{revoked_at:new Date()},{current_expiry:new Date(0)},{job_login:f.key},{engine_unavailable_code:'ENGINE_IDENTITY_UNAVAILABLE'}])('refuses changed enrollment or authority %j',async overrides=>{const x=client(overrides);expect(await readRecalculationJobAuthority(x.c,{projectId:f.projectId,jobId:f.jobId})).toMatchObject({enrolled:true,valid:false});await expect(requireEnrollmentAuthority(x.c,{projectId:f.projectId,jobId:f.jobId})).rejects.toBeDefined();});
});
