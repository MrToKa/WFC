// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {executeCapacityRouting,withNativeRoutingQuery,withTraySelectionInputs} from './capacityRoutingExecution.js';
import {syntheticBarrierWriteInputs} from './barrierWriteFixtures.js';
import {MAX_ENGINE_INPUT_BYTES,type EngineResponse} from './jobContracts.js';
import type {TrayCapacityRoutingContext} from './trayCapacityRouting.js';
import type {EngineInvocation} from './engineSession.js';
import {countSourceLocations,leadsFromTo,sourceRoutePrefix} from './sourceCorridors.js';

const id='00000000-0000-4000-8000-000000000001';
const request={requestId:id,timeoutMilliseconds:120000,operation:'calculate'};
const route=(code:string):EngineResponse=>({schemaVersion:'pathfinder.model.response.v1',requestId:id,status:'calculated',engineeringAccepted:false,message:'Calculated.',
  route:{success:true,message:'Calculated.',routeText:code,routeCodes:[code],segmentIds:[code],pathPoints:[],lengthMeters:10,fromDistanceMeters:0,toDistanceMeters:0,
    fromRequiresSecondary:false,toRequiresSecondary:false,connectionGapCount:0,connectionGapLengthMeters:0},design:null});
const noPath:EngineResponse={schemaVersion:'pathfinder.model.response.v1',requestId:id,status:'no_path',engineeringAccepted:false,message:'No path.'};
function corridorRoute(codes: string[]): EngineResponse {
  const result = route(codes.join(''));
  return { ...result, route: { ...result.route!, routeCodes: codes, segmentIds: codes } };
}
function context(blocked:(codes:string[])=>string[]=()=>[],unknown=false):TrayCapacityRoutingContext{
  const evaluate=(codes:string[])=>({schemaVersion:'wfc.pf.tray-capacity-diagnostics.v1' as const,minimumFreeSpacePercent:30,effectiveMinimumFreeSpacePercent:27,
    tolerancePercentagePoints:3 as const,occupancySha256:'a'.repeat(64),groupCableCount:2,blockedRouteCodes:blocked(codes),unavailableRouteCodes:unknown?codes:[],trays:[]});
  return {policy:{enabled:true,minimumFreeSpacePercent:30,effectiveMinimumFreeSpacePercent:27,tolerancePercentagePoints:3},minimumFreeSpacePercent:30,effectiveMinimumFreeSpacePercent:27,
    tolerancePercentagePoints:3,occupancySha256:'a'.repeat(64),groupCableCount:2,groupCableIds:[id],groupKey:'group',
    restrictionEnabled:true,routeCostMultipliers:[],parallelPowerTrayOccupancies:[],sameToGroupKey:'to',sameToGroupCableIds:[id],preferredCorridors:[],settledSource:null,evaluate,
    score:codes=>({assessment:evaluate(codes),bottleneckOccupiedPercent:null,meanOccupiedPercent:null,knownTrayCount:0,unknownTrayCount:0,sharedSuffixRouteCodes:[]})};
}
const run=(extras:Partial<Parameters<typeof executeCapacityRouting>[0]>={})=>executeCapacityRouting({request,context:context(),execute:vi.fn(async()=>route('/A')),
  validate:vi.fn(),signal:new AbortController().signal,...extras});
describe('capacity-aware native search',()=>{
  it('counts each cable once per location and ranks a panel mentioned in both directions', () => {
    const rows: Array<[string, string]> = [
      ...Array.from({ length: 29 }, (_, index): [string, string] => ['X', 'X-' + index]),
      ...Array.from({ length: 25 }, (_, index): [string, string] => ['Y-' + index, 'Y']),
      ['X', 'X'], ['SINGLE', ''],
    ];
    const counts = countSourceLocations(rows);
    expect([counts.get('X'), counts.get('Y'), counts.get('SINGLE')]).toEqual([30, 25, 1]);
    expect(leadsFromTo('Y-0', 'Y', counts)).toBe(true);
    expect(leadsFromTo('X', 'Y', counts)).toBe(false);
    expect(leadsFromTo('X-0', 'Y-0', counts)).toBe(false);
  });
  const east = ['/FEEDER-EAST', '/TURN_EAST', '/MERGE.HEADER', '/DROP-OUT'];
  const west = ['/5LD04', '/TURN_WEST', '/MERGE.HEADER', '/DROP-OUT'];
  it('uses the ordered source prefix up to the first revisit in the direction of travel', () => {
    expect(sourceRoutePrefix('/SECONDARY/feeder-east/Turn_East/merge.header/SECONDARY', false)).toEqual(east.slice(0, -1));
    expect(sourceRoutePrefix('/feeder-east/turn_east/FEEDER-EAST/out', false)).toEqual(east.slice(0, 2));
    expect(sourceRoutePrefix('/feeder-east/turn_east/FEEDER-EAST/out', true)).toEqual(['/OUT', ...east.slice(0, 2)]);
  });
  function corridorCapacity(loads: Record<string, number>, adopted: string[] = [], reversed = false) {
    const placement = context();
    const evaluate = placement.evaluate;
    placement.evaluate = codes => ({ ...evaluate(codes), trays: codes.map(routeCode => ({
      routeCode, freeSpacePercent: Math.max(0, 100 - (loads[routeCode] ?? 10)),
      occupancyPercent: loads[routeCode] ?? 10, status: 'fits' as const,
    })) });
    placement.sourceCorridorPlan = { reversed, fitsRemainingCohort: () => true, paths: [
      { kind: 'fixed', codes: [...east.slice(0, 3), '/MANUAL-A'] },
      { kind: 'fixed', codes: [...west.slice(0, 3), '/MANUAL-B'] },
      ...(adopted.length ? [{ kind: 'adopted' as const, codes: adopted }] : []),
    ] };
    return placement;
  }
  it('prefers the branch with the lower whole-route peak when either fixed corridor can fit the remaining cohort', async () => {
    const placement = corridorCapacity({ '/FEEDER-EAST': 45, '/TURN_EAST': 95, '/5LD04': 64, '/TURN_WEST': 80 });
    const engine = vi.fn().mockResolvedValueOnce(corridorRoute(east)).mockResolvedValueOnce(corridorRoute(west));
    const result = await run({ context: placement, execute: engine });
    expect(result.response.route?.routeCodes).toEqual(west);
    expect(engine.mock.calls[1][0].excludedRouteCodes).toEqual(['/FEEDER-EAST', '/TURN_EAST']);
    expect(result.response.trayCapacity?.query?.excludedRouteCodes).toEqual(['/FEEDER-EAST', '/TURN_EAST']);
  });
  it('chooses a fitting projected cohort over a less occupied route for the first group', async () => {
    const placement = corridorCapacity({ '/FEEDER-EAST': 30, '/5LD04': 70 });
    placement.sourceCorridorPlan!.fitsRemainingCohort = prefix => prefix[0] === '/5LD04';
    const engine = vi.fn().mockResolvedValueOnce(corridorRoute(east)).mockResolvedValueOnce(corridorRoute(west));
    expect((await run({ context: placement, execute: engine })).response.route?.routeCodes).toEqual(west);
  });
  it('balances a whole panel against the worst tray of each eligible feeder pair', async () => {
    const placement = corridorCapacity({ '/FEEDER-EAST': 12, '/5LD04': 20 });
    const projected: Record<string, number> = {'/FEEDER-EAST': 22, '/TURN_EAST': 85, '/5LD04': 68, '/TURN_WEST': 55};
    placement.sourceCorridorPlan!.projectedOccupancy = code => projected[code] ?? 10;
    const engine = vi.fn().mockResolvedValueOnce(corridorRoute(east)).mockResolvedValueOnce(corridorRoute(west));
    expect((await run({context: placement, execute: engine})).response.route?.routeCodes).toEqual(west);
  });
  it('consolidates a new From/To group on the adopted branch, then splits when it is full', async () => {
    for (const occupancy of [88, 101]) {
      const placement = corridorCapacity({ '/FEEDER-EAST': occupancy, '/5LD04': 45 }, east);
      const engine = vi.fn().mockResolvedValue(noPath).mockResolvedValueOnce(corridorRoute(west)).mockResolvedValueOnce(corridorRoute(east));
      const result = await run({ context: placement, execute: engine });
      expect(result.response.route?.routeCodes).toEqual(occupancy <= 100 ? east : west);
    }
  });
  it('matches from the dominant To without reversing the published cable route', async () => {
    const placement = corridorCapacity({ '/FEEDER-EAST': 95, '/5LD04': 65 }, [], true);
    const oldOrder = [...east].reverse(), newOrder = [...west].reverse();
    const engine = vi.fn().mockResolvedValueOnce(corridorRoute(oldOrder)).mockResolvedValueOnce(corridorRoute(newOrder));
    expect((await run({ context: placement, execute: engine })).response.route?.routeCodes).toEqual(newOrder);
  });
  it('keeps extending a shared panel trunk across parallel pairs with no downstream merge', async () => {
    const placement = corridorCapacity({});
    placement.sourceCorridorPlan!.paths = [{ kind: 'adopted', codes: ['/B001','/B003','/BC012','/BC013'] }];
    const engine = vi.fn(async (query: EngineInvocation) => {
      const avoid = new Set(query.excludedRouteCodes as string[] ?? []);
      if (avoid.has('/B006')) return noPath;
      return corridorRoute([avoid.has('/B002') ? '/B001' : '/B002',
        avoid.has('/B004') ? '/B003' : '/B004', '/B006', '/BC005']);
    });
    const result = await run({context: placement, execute: engine});
    expect(result.response.route?.routeCodes).toEqual(['/B001','/B003','/B006','/BC005']);
    expect(result.response.trayCapacity?.query?.excludedRouteCodes).toEqual(['/B002','/B004']);
  });
  it('can keep a shared feeder when the initial tray is required later at the destination', async () => {
    const placement = corridorCapacity({});
    placement.sourceCorridorPlan!.paths = [{kind: 'adopted', codes: ['/FEEDER','/OTHER-END']}];
    placement.routeCostMultipliers = [{routeCode: '/DROP', multiplier: 1}];
    const engine = vi.fn(async (query: EngineInvocation) => {
      if ((query.excludedRouteCodes as string[] | undefined)?.includes('/DROP')) return noPath;
      return corridorRoute(query.routeCostMultipliers ? ['/FEEDER','/DROP'] : ['/DROP']);
    });
    const result = await run({context: placement, execute: engine});
    expect(result.response.route?.routeCodes).toEqual(['/FEEDER','/DROP']);
    expect(result.response.trayCapacity?.query?.routeCostMultipliers[0].routeCode).toBe('/DROP');
  });
  it('can share a fitting feeder even when both choices reach the same overfull exit in advisory mode', async () => {
    const placement = corridorCapacity({'/EXIT': 125});
    placement.policy.enabled = false;
    placement.sourceCorridorPlan!.paths = [{kind: 'adopted', codes: ['/PANEL-A','/OTHER-END']}];
    const engine = vi.fn().mockResolvedValue(noPath).mockResolvedValueOnce(corridorRoute(['/PANEL-B','/EXIT']))
      .mockResolvedValueOnce(corridorRoute(['/PANEL-A','/EXIT']));
    expect((await run({context: placement, execute: engine})).response.route?.routeCodes).toEqual(['/PANEL-A','/EXIT']);
  });
  it('does not lengthen the shared prefix by skipping the destination tray and jumping to the equipment', async () => {
    const placement = corridorCapacity({});
    placement.sourceCorridorPlan!.paths = [{kind: 'adopted', codes: ['/A','/COMMON','/OTHER-END']}];
    const baseline = corridorRoute(['/A','/EXIT']);
    const jump = corridorRoute(['/A','/COMMON','/SECONDARY']);
    Object.assign(jump.route!, {toRequiresSecondary: true, toDistanceMeters: 15});
    const engine = vi.fn().mockResolvedValueOnce(baseline).mockResolvedValueOnce(jump);
    expect((await run({context: placement, execute: engine})).response.route?.routeCodes).toEqual(['/A','/EXIT']);
  });
  it.each(['fromDistanceMeters', 'toDistanceMeters'] as const)('protects %s even below the secondary threshold', async (end) => {
    const placement = corridorCapacity({});
    placement.sourceCorridorPlan!.paths = [{kind: 'adopted', codes: ['/A','/COMMON','/OTHER-END']}];
    const baseline = corridorRoute(['/A','/EXIT']);
    const trial = corridorRoute(['/A','/COMMON','/EXIT']);
    trial.route![end] = 1.4;
    const engine = vi.fn().mockResolvedValue(baseline).mockResolvedValueOnce(baseline).mockResolvedValueOnce(trial);
    const result = await run({request: {...request, category: 'Control', options: {connectionToleranceMeters: 1.2}},
      context: placement, execute: engine});
    expect(engine).toHaveBeenCalledTimes(2);
    expect(result.response.route?.routeCodes).toEqual(['/A','/EXIT']);
  });
  it('does not accept an unrelated route merely because it includes the common tray tag', async () => {
    const placement = corridorCapacity({ '/FEEDER-EAST': 95, '/5LD04': 60 });
    const engine = vi.fn().mockResolvedValueOnce(corridorRoute(east))
      .mockResolvedValueOnce(corridorRoute(['/5LD04', '/OTHER', '/MERGE.HEADER', '/DROP-OUT']));
    expect((await run({ context: placement, execute: engine })).response.route?.routeCodes).toEqual(east);
  });
  it('can compare both protected corridors when the baseline arrives through a third feeder', async () => {
    const placement = corridorCapacity({ '/FEEDER-EAST': 95, '/5LD04': 60 });
    const engine = vi.fn().mockResolvedValueOnce(corridorRoute(['/THIRD', '/MERGE.HEADER', '/DROP-OUT']))
      .mockResolvedValueOnce(corridorRoute(east)).mockResolvedValueOnce(corridorRoute(west));
    const result = await run({ context: placement, execute: engine });
    expect(engine.mock.calls[1][0].excludedRouteCodes).toEqual(['/5LD04', '/THIRD', '/TURN_WEST']);
    expect(engine.mock.calls[2][0].excludedRouteCodes).toEqual(['/FEEDER-EAST', '/THIRD', '/TURN_EAST']);
    expect(result.response.route?.routeCodes).toEqual(west);
  });
  it('keeps a required endpoint route when another panel feeder fits better', async () => {
    const placement = corridorCapacity({ '/FEEDER-EAST': 95, '/5LD04': 20 });
    placement.bundleRoute = { kind: 'required', routeCodes: east };
    const engine = vi.fn().mockResolvedValueOnce(corridorRoute(east)).mockResolvedValueOnce(corridorRoute(west));
    const result = await run({ request: { ...request, preferredBundleRouteCodes: east }, context: placement, execute: engine });
    expect(result.response.route?.routeCodes).toEqual(east);
    expect(engine).toHaveBeenCalledTimes(1);
  });
  it('records the entire ordered bundle route and restores it for native replay',async()=>{
    const required={...context(),bundleRoute:{kind:'required' as const,routeCodes:['/A']}};
    const r=await run({request:{...request,preferredBundleRouteCodes:['/A']},context:required});
    const query=r.response.trayCapacity!.query!;
    expect(query.bundlePolicy).toBe('same-endpoint-pair-v1');
    expect(withNativeRoutingQuery(request,query).preferredBundleRouteCodes).toEqual(['/A']);
  });
  it('refuses a partial match, a mandatory capacity violation and a failed common route without clearing the current routing',async()=>{
    const required={...context(),bundleRoute:{kind:'required' as const,routeCodes:['/B','/A']}};
    for(const response of [route('/A'),noPath]){
      await expect(run({context:required,execute:vi.fn(async()=>response)})).rejects.toMatchObject({code:'BUNDLE_ROUTE_REVIEW_REQUIRED'});
    }
    await expect(run({context:{...context(c=>c),bundleRoute:{kind:'required',routeCodes:['/A']}}}))
      .rejects.toMatchObject({code:'BUNDLE_ROUTE_REVIEW_REQUIRED'});
  });
  it('retains independent cable Purpose permissions through capacity query restoration and retries',async()=>{
    const scoped={...request,allowedPurposeRouteCodes:['/A','/B']};
    expect(withNativeRoutingQuery(scoped,{timeoutMilliseconds:30000,excludedRouteCodes:['/A'],routeCostMultipliers:[]})
      .allowedPurposeRouteCodes).toEqual(['/A','/B']);
    const engine=vi.fn().mockResolvedValueOnce(route('/A')).mockResolvedValueOnce(route('/B'));
    await run({request:scoped,execute:engine,context:context(codes=>codes.includes('/A')?['/A']:[])});
    expect(engine.mock.calls[0][0].allowedPurposeRouteCodes).toEqual(['/A','/B']);
    expect(engine.mock.calls[1][0].allowedPurposeRouteCodes).toEqual(['/A','/B']);
    expect(engine.mock.calls[1][0].excludedRouteCodes).toEqual(['/A']);
  });
  it('accepts a fitting route without an additional native search',async()=>{
    const engine=vi.fn(async()=>route('/A')),result=await run({execute:engine});
    expect(engine).toHaveBeenCalledTimes(1);expect(result.response.route?.routeText).toBe('/A');expect(result.response.trayCapacity?.outcome).toBe('fits');
    expect(result.request).toBe(request);
  });
  it('excludes full sections and keeps the actual alternate native path',async()=>{
    const engine=vi.fn().mockResolvedValueOnce(route('/A')).mockResolvedValueOnce(route('/B'));
    const result=await run({execute:engine,context:context(codes=>codes.includes('/A')?['/A']:[])});
    expect(engine.mock.calls[1][0].excludedRouteCodes).toEqual(['/A']);expect(result.response.route?.routeText).toBe('/B');
    expect(result.response.trayCapacity).toMatchObject({outcome:'rerouted',attempts:2,excludedRouteCodes:['/A']});
  });
  it.each(['fromDistanceMeters', 'toDistanceMeters'] as const)('requires review rather than saving a long capacity reroute at %s', async (end) => {
    const alternate = route('/B');
    alternate.route![end] = 15;
    const engine = vi.fn().mockResolvedValueOnce(route('/A')).mockResolvedValueOnce(alternate);
    const result = await run({request: {...request, category: 'Control', options: {connectionToleranceMeters: 1.2}},
      execute: engine, context: context(codes => codes.includes('/A') ? ['/A'] : [])});
    expect(result.response).toMatchObject({status: 'model_needs_review', trayCapacity: {outcome: 'approach-limit', excludedRouteCodes: ['/A']}});
    expect(result.response.route).toBeUndefined();
  });
  it('leaves no route when no capacity-compliant alternative exists',async()=>{
    const engine=vi.fn().mockResolvedValueOnce(route('/A')).mockResolvedValueOnce(noPath);
    const result=await run({execute:engine,context:context(codes=>codes)});
    expect(result.response.status).toBe('no_path');expect(result.response.route).toBeUndefined();expect(result.response.design).toBeUndefined();
    expect(result.response.trayCapacity?.outcome).toBe('no-capacity');expect(result.response.message).toContain('remains unrouted');
  });
  it('keeps bounded search exhaustion unrouted instead of returning the last overfull candidate',async()=>{
    let index=0;const engine=vi.fn(async()=>route('/A'+index++));
    const result=await run({execute:engine,context:context(codes=>codes)});
    expect(engine).toHaveBeenCalledTimes(16);expect(result.response.status).toBe('resource_limit');expect(result.response.route).toBeUndefined();
    expect(result.response.trayCapacity?.outcome).toBe('search-limit');
  });
  it('reports unavailable capacity data without stopping a geometry-valid calculation',async()=>{
    const result=await run({context:context(()=>[],true)});expect(result.response.status).toBe('calculated');
    expect(result.response.trayCapacity?.outcome).toBe('unavailable');expect(result.response.message).toContain('could not be verified');
  });
  it('reuses an endpoint-group native computation without a second geometry search',async()=>{
    const engine=vi.fn(async()=>route('/B'));const result=await run({execute:engine,initialResponse:route('/A')});
    expect(engine).not.toHaveBeenCalled();expect(result.response.route?.routeText).toBe('/A');
  });
  it('keeps balancing weights with the exact native query while the restriction is off',async()=>{
    const placement=context(codes=>codes);placement.policy.enabled=false;placement.restrictionEnabled=false;
    const weights=[{routeCode:'/A',multiplier:6},{routeCode:'/B',multiplier:1.2}];
    const weighted={...request,routeCostMultipliers:weights};
    const engine=vi.fn(async(_request:EngineInvocation)=>route('/B'));
    const result=await run({request:weighted,context:placement,execute:engine});
    expect(engine).toHaveBeenCalledOnce();expect(engine.mock.calls[0][0]).toBe(weighted);
    expect(result.response.status).toBe('calculated');expect(result.response.route?.lengthMeters).toBe(10);
    expect(result.response.trayCapacity).toMatchObject({outcome:'balanced',restrictionEnabled:false,query:{routeCostMultipliers:weights,excludedRouteCodes:[],timeoutMilliseconds:120000}});
  });
  it('retains load costs on a capacity alternate and records the actual bounded query',async()=>{
    const weights=[{routeCode:'/A',multiplier:7},{routeCode:'/B',multiplier:2}];
    const projected=[{routeCode:'/A',occupiedPercent:130},{routeCode:'/B',occupiedPercent:0}];
    const engine=vi.fn().mockResolvedValueOnce(route('/A')).mockResolvedValueOnce(route('/B'));
    const result=await run({request:{...request,routeCostMultipliers:weights,parallelPowerTrayOccupancies:projected},context:context(codes=>codes.includes('/A')?codes:[]),execute:engine});
    expect(engine.mock.calls[1][0].routeCostMultipliers).toEqual(weights);
    expect(engine.mock.calls[1][0].parallelPowerTrayOccupancies).toEqual(projected);
    expect(result.response.trayCapacity?.query).toEqual({timeoutMilliseconds:result.request.timeoutMilliseconds,excludedRouteCodes:['/A'],routeCostMultipliers:weights,parallelPowerTrayOccupancies:projected});
  });
  it('reconstructs a settled group query without keeping newer candidate weights or exclusions',()=>{
    expect(withNativeRoutingQuery({...request,routeCostMultipliers:[{routeCode:'/NEW',multiplier:3}],parallelPowerTrayOccupancies:[{routeCode:'/NEW',occupiedPercent:5}],excludedRouteCodes:['/NEW']},
      {timeoutMilliseconds:32100,routeCostMultipliers:[{routeCode:'/OLD',multiplier:2}],excludedRouteCodes:[]}))
      .toEqual({...request,timeoutMilliseconds:32100,routeCostMultipliers:[{routeCode:'/OLD',multiplier:2}]});
  });
  it('uses measured occupancy only for automatic Power or LV cables',()=>{
    const deps=syntheticBarrierWriteInputs().dependencies, placement=context(), input={...request,category:'LV'};
    placement.parallelPowerTrayOccupancies=[{routeCode:'/A',occupiedPercent:0}];
    expect(withTraySelectionInputs(input,placement,deps).parallelPowerTrayOccupancies).toEqual(placement.parallelPowerTrayOccupancies);
    for(const other of [{...input,category:'Control'},{...input,operation:'design'},{...input,manualRouteConstraint:{}}]){
      expect(withTraySelectionInputs(other,placement,deps)).not.toHaveProperty('parallelPowerTrayOccupancies');
    }
    deps.cableInputs.mto=null;deps.cablePurposeRouting={purpose:'Power',allowedRouteCodes:['/A']};
    expect(withTraySelectionInputs(input,placement,deps).parallelPowerTrayOccupancies).toEqual(placement.parallelPowerTrayOccupancies);
    deps.cablePurposeRouting.purpose='Fieldbus';
    expect(withTraySelectionInputs(input,placement,deps)).not.toHaveProperty('parallelPowerTrayOccupancies');
  });
  it('preserves a fitting baseline when optional occupancy would exceed the native frame on admission or retry',async()=>{
    const deps=syntheticBarrierWriteInputs().dependencies, placement=context(codes=>codes.includes('/A')?codes:[]);
    const known=[{routeCode:'/A',occupiedPercent:102},{routeCode:'/B',occupiedPercent:13}];
    placement.routeCostMultipliers=[{routeCode:'/A',multiplier:6}];placement.parallelPowerTrayOccupancies=known;
    const permissions={...request,category:'LV',allowedPurposeRouteCodes:[]};
    const baseline={...permissions,routeCostMultipliers:placement.routeCostMultipliers};
    const withOccupancies={...baseline,parallelPowerTrayOccupancies:known};
    const padded=(template:EngineInvocation)=>{
      const bytes=MAX_ENGINE_INPUT_BYTES-Buffer.byteLength(JSON.stringify(template))+1;
      const count=Math.ceil(bytes/259), totalCodeLength=bytes-3*count;
      const allowedPurposeRouteCodes=Array.from({length:count},(_,index)=>{
        const length=Math.floor(totalCodeLength/count)+(index<totalCodeLength%count?1:0);
        return ('/T'+String(index).padStart(5,'0')).padEnd(length,'A');
      });
      return {...permissions,allowedPurposeRouteCodes};
    };
    const full=withTraySelectionInputs(padded(baseline),placement,deps);
    expect(Buffer.byteLength(JSON.stringify(full))).toBe(MAX_ENGINE_INPUT_BYTES);
    expect(full).not.toHaveProperty('parallelPowerTrayOccupancies');expect(full.routeCostMultipliers).toEqual(placement.routeCostMultipliers);
    const near=withTraySelectionInputs(padded(withOccupancies),placement,deps);
    expect(near.parallelPowerTrayOccupancies).toEqual(known);
    const engine=vi.fn().mockResolvedValueOnce(route('/A')).mockResolvedValueOnce(route('/B'));
    const result=await run({request:near,context:placement,execute:engine});
    expect(result.request.excludedRouteCodes).toEqual(['/A']);
    expect(result.request).not.toHaveProperty('parallelPowerTrayOccupancies');
    expect(result.response.trayCapacity?.query).not.toHaveProperty('parallelPowerTrayOccupancies');
    expect(withNativeRoutingQuery(near,result.response.trayCapacity!.query!)).not.toHaveProperty('parallelPowerTrayOccupancies');
  });
  it('honors cancellation before starting work',async()=>{
    const controller=new AbortController();controller.abort();const engine=vi.fn(async()=>route('/A'));
    await expect(run({execute:engine,signal:controller.signal})).rejects.toThrow();expect(engine).not.toHaveBeenCalled();
  });
});
