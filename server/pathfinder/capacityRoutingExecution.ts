import { randomUUID } from 'node:crypto';
import { engineResponseSchema, isNativeRouteCode, MAX_CAPACITY_SEARCH_ATTEMPTS, MAX_ENGINE_INPUT_BYTES, MIN_ENGINE_TIMEOUT_MILLISECONDS,
  trayCapacityResultSchema, type DependencySnapshot, type EngineResponse } from './jobContracts.js';
import { TRAY_CAPACITY_TOLERANCE_PERCENTAGE_POINTS } from '../../shared/pathfinderTrayCapacity.js';
import type { EngineInvocation } from './engineSession.js';
import type { TrayCapacityRoutingContext } from './trayCapacityRouting.js';
import { fitsSourceCorridor, followsSourceCorridor, physicalRouteCodes, sourceCorridorExclusions, sourceCorridors,
  SOURCE_CORRIDOR_LIMITS } from './sourceCorridors.js';
import { PathFinderError } from './errors.js';
import type { z } from 'zod';

export type NativeRoutingQuery=NonNullable<z.infer<typeof trayCapacityResultSchema>['query']>;
function fitOptionalTrayOccupancies(request:EngineInvocation):EngineInvocation {
  if (!Object.hasOwn(request,'parallelPowerTrayOccupancies') || Buffer.byteLength(JSON.stringify(request)) <= MAX_ENGINE_INPUT_BYTES) return request;
  const {parallelPowerTrayOccupancies:_optional,...baseline}=request;
  return baseline;
}
export function isParallelPowerCalculation(request:EngineInvocation,dependencies:DependencySnapshot):boolean {
  const purpose = 'cablePurposeRouting' in dependencies ? dependencies.cablePurposeRouting?.purpose.toUpperCase() : undefined;
  return request.operation === 'calculate' && request.category === 'LV' && !Object.hasOwn(request,'manualRouteConstraint')
    && (dependencies.cableInputs.mto === 'LV' || purpose === 'POWER' || purpose === 'LV');
}

export function withTraySelectionInputs(request:EngineInvocation,context:TrayCapacityRoutingContext|null,dependencies:DependencySnapshot):EngineInvocation {
  if (!context) return request;
  return fitOptionalTrayOccupancies({...request, ...(context.routeCostMultipliers.length ? {routeCostMultipliers:context.routeCostMultipliers} : {}),
    ...(context.parallelPowerTrayOccupancies.length && isParallelPowerCalculation(request,dependencies)
      ? {parallelPowerTrayOccupancies:context.parallelPowerTrayOccupancies} : {})});
}

export function withNativeRoutingQuery(request:EngineInvocation,query:NativeRoutingQuery):EngineInvocation{
  const {routeCostMultipliers:_weights,parallelPowerTrayOccupancies:_occupancies,excludedRouteCodes:_excluded,...base}=request;
  return {...base,timeoutMilliseconds:query.timeoutMilliseconds,
    ...(query.routeCostMultipliers.length?{routeCostMultipliers:query.routeCostMultipliers}:{}),
    ...(query.parallelPowerTrayOccupancies?{parallelPowerTrayOccupancies:query.parallelPowerTrayOccupancies}:{}),
    ...(query.excludedRouteCodes.length?{excludedRouteCodes:query.excludedRouteCodes}:{})};
}

export const CAPACITY_SEARCH_LIMITS=Object.freeze({attempts:MAX_CAPACITY_SEARCH_ATTEMPTS,excludedRouteCodes:128});

type Placement = ReturnType<TrayCapacityRoutingContext['evaluate']>;
type FittingCorridor = { adopted: number; fitsCohort: boolean; loads: number[]; length: number };
function scoreCorridor(assessment: Placement, adopted: number, fitsCohort: boolean, length: number): FittingCorridor | null {
  if (assessment.policyIssue || assessment.blockedRouteCodes.length || assessment.unavailableRouteCodes.length
    || !assessment.trays.length || !assessment.trays.every(fitsSourceCorridor)) return null;
  return { adopted, fitsCohort, loads: assessment.trays.map(tray => tray.occupancyPercent!).sort((a, b) => b - a), length };
}

function compareCorridors(a: FittingCorridor, b: FittingCorridor): number {
  // Keep assigning to a used corridor until a whole group can no longer fit.
  const affinity = b.adopted - a.adopted || Number(b.fitsCohort) - Number(a.fitsCohort);
  if (affinity) return affinity;
  for (let i = 0; i < Math.min(a.loads.length, b.loads.length); i++) {
    if (a.loads[i] !== b.loads[i]) return a.loads[i] - b.loads[i];
  }
  return a.loads.length - b.loads.length || a.length - b.length;
}

/** This pass checks placement, never geometry or length. Every alternate path,
 * barrier check and design length still comes from the ordinary native engine. */
export async function executeCapacityRouting(input:{request:EngineInvocation;context:TrayCapacityRoutingContext;
  execute:(request:EngineInvocation,signal:AbortSignal)=>Promise<EngineResponse>;signal:AbortSignal;
  validate:(response:EngineResponse)=>void;initialResponse?:EngineResponse;
}):Promise<{response:EngineResponse;request:EngineInvocation}> {
  const {context,signal}=input,restricted=context.policy.enabled,started=performance.now(),excluded=new Set<string>(
    Array.isArray(input.request.excludedRouteCodes)?input.request.excludedRouteCodes as string[]:[]);
  let request=input.request,response:EngineResponse|undefined,assessment=context.evaluate([]),attempts=0;
  const finish=(value:EngineResponse,outcome:'balanced'|'fits'|'rerouted'|'unavailable'|'no-capacity'|'no-path'|'search-limit',message?:string)=>({
    request,response:engineResponseSchema.parse({...value,...(message?{message}:{}),trayCapacity:trayCapacityResultSchema.parse({
      ...assessment,restrictionEnabled:restricted,outcome,attempts,excludedRouteCodes:[...excluded].sort(),query:{
        timeoutMilliseconds:request.timeoutMilliseconds,excludedRouteCodes:[...excluded].sort(),
        routeCostMultipliers:Array.isArray(request.routeCostMultipliers)?request.routeCostMultipliers:[],
        ...(Object.hasOwn(request,'parallelPowerTrayOccupancies')?{parallelPowerTrayOccupancies:request.parallelPowerTrayOccupancies}:{})}})})});
  const unavailable=()=>{
    if(!response)throw new Error('Capacity search requires a native observation.');
    const message='The capacity search limit was reached. No route was assigned; other cables continue calculating.';
    if(response.schemaVersion==='pathfinder.model.response.v3'){
      const b=response.barriers;
      return finish({schemaVersion:response.schemaVersion,requestId:response.requestId,status:'resource_limit',engineeringAccepted:false,message,
        barriers:{...b,proof:null,directSecondary:null,connectors:{from:null,to:null},qualification:null,
          diagnostics:{status:'unavailable',reasonCode:'TRAY_CAPACITY_SEARCH_LIMIT',searchComplete:false,candidatesTruncated:true,
            pairAttempts:0,collisionQueries:0,work:'0',plannerAttempts:0,straightPairAttempts:0,localEdgeChecks:0,localPhaseUsed:false,straightPhaseTruncated:false}}},'search-limit');
    }
    return finish({schemaVersion:'pathfinder.model.response.v1',requestId:response.requestId,status:'resource_limit',engineeringAccepted:false,message},'search-limit');
  };
  const preferSourceCorridor = async (baseline: EngineResponse) => {
    const plan = context.sourceCorridorPlan;
    if (!plan || !baseline.route?.success || request.operation !== 'calculate'
      || Object.hasOwn(request, 'manualRouteConstraint')) return;
    const directedCodes = (routeCodes: string[]) => {
      const codes = physicalRouteCodes(routeCodes);
      return plan.reversed ? codes.reverse() : codes;
    };
    const codes = directedCodes(baseline.route.routeCodes);
    const options = sourceCorridors(plan, codes);
    if (!options.length) return;
    const current = options.find(option => followsSourceCorridor(codes, option.prefix));
    if (current && options.length === 1) return;
    const largestAdopted = Math.max(...options.map(option => option.adopted));
    const fitsCohort = (prefix: string[]) => largestAdopted === 0 && plan.fitsRemainingCohort(prefix);
    let bestScore = current ? scoreCorridor(assessment, current.adopted, fitsCohort(current.prefix), baseline.route.lengthMeters) : null;
    if (bestScore && bestScore.adopted > 0 && bestScore.adopted === largestAdopted
      && options.every(option => option === current || option.adopted < largestAdopted)) return;
    const { parallelPowerTrayOccupancies: _parallel, ...base } = request;
    let selection: { value: EngineResponse; query: EngineInvocation; capacity: Placement } | undefined;
    const seen = new Set<string>();
    for (const option of options.sort((a, b) => b.adopted - a.adopted)) {
      if (option === current || (bestScore && option.adopted < bestScore.adopted)) continue;
      const avoid = sourceCorridorExclusions(codes, option.prefix, options);
      if (!avoid.length || option.prefix.some(code => excluded.has(code))) continue;
      const exclusions = [...new Set([...excluded, ...avoid])].sort();
      const key = exclusions.join('');
      if (exclusions.length > CAPACITY_SEARCH_LIMITS.excludedRouteCodes || seen.has(key)) continue;
      const remaining = Math.floor(input.request.timeoutMilliseconds - (performance.now() - started));
      if (remaining < MIN_ENGINE_TIMEOUT_MILLISECONDS || attempts >= CAPACITY_SEARCH_LIMITS.attempts
        || seen.size >= SOURCE_CORRIDOR_LIMITS.nativeTrials) break;
      signal.throwIfAborted();
      const query = { ...base, requestId: randomUUID(), timeoutMilliseconds: remaining, excludedRouteCodes: exclusions };
      if (Buffer.byteLength(JSON.stringify(query)) > MAX_ENGINE_INPUT_BYTES) continue;
      seen.add(key);
      attempts++;
      let value: EngineResponse;
      try { value = await input.execute(query, signal); }
      catch (cause) {
        signal.throwIfAborted();
        if (cause instanceof PathFinderError && cause.code === 'ENGINE_DEADLINE') break;
        throw cause;
      }
      input.validate(value);
      if (value.status !== 'calculated' || !value.route?.success) continue;
      const actual = directedCodes(value.route.routeCodes);
      if (!followsSourceCorridor(actual, option.prefix)) continue;
      const capacity = context.evaluate(value.route.routeCodes);
      const score = scoreCorridor(capacity, option.adopted, fitsCohort(option.prefix), value.route.lengthMeters);
      if (score && (!bestScore || compareCorridors(score, bestScore) < 0)) {
        bestScore = score;
        selection = { value, query, capacity };
      }
    }
    if (!selection) return;
    response = selection.value;
    request = selection.query;
    assessment = selection.capacity;
    excluded.clear();
    for (const code of selection.query.excludedRouteCodes as string[]) excluded.add(code);
  };
  while(attempts<CAPACITY_SEARCH_LIMITS.attempts){
    signal.throwIfAborted();
    response=attempts===0&&input.initialResponse?input.initialResponse:await input.execute(request,signal);
    input.validate(response);attempts++;
    if(response.status!=='calculated'||!response.route?.success){
      return finish(response,restricted&&excluded.size?'no-capacity':'no-path',restricted&&excluded.size&&response.status==='no_path'
        ?`No alternative route meets the project minimum free space with the ${TRAY_CAPACITY_TOLERANCE_PERCENTAGE_POINTS} percentage point tolerance. This cable remains unrouted; other cables continue calculating.`:undefined);
    }
    assessment=context.evaluate(response.route.routeCodes);
    if(!restricted||!assessment.blockedRouteCodes.length){
      await preferSourceCorridor(response);
      const unknown=assessment.unavailableRouteCodes.length>0||assessment.policyIssue!==undefined;
      return finish(response!,unknown?'unavailable':!restricted?'balanced':excluded.size?'rerouted':'fits',unknown
        ?response!.message+' Tray capacity could not be verified for all route sections; check the tray dimensions and cable data.':undefined);
    }
    for(const code of assessment.blockedRouteCodes){if(!isNativeRouteCode(code))return unavailable();excluded.add(code);}
    const remaining=Math.floor(input.request.timeoutMilliseconds-(performance.now()-started));
    if(excluded.size>CAPACITY_SEARCH_LIMITS.excludedRouteCodes||remaining<MIN_ENGINE_TIMEOUT_MILLISECONDS||attempts>=CAPACITY_SEARCH_LIMITS.attempts)return unavailable();
    request=fitOptionalTrayOccupancies({...input.request,requestId:randomUUID(),timeoutMilliseconds:remaining,excludedRouteCodes:[...excluded].sort()});
  }
  return unavailable();
}

/** Finite hints locate an already verified native computation for endpoint copies.
 * The current complete placement observation is checked again before accepting it. */
const exclusionHints=new Map<string,{codes:string[];milliseconds:number;expires:number}>();
export function capacityExclusionHint(key:string):{codes:string[];milliseconds:number}|null{
  const entry=exclusionHints.get(key);if(!entry||entry.expires<Date.now()){exclusionHints.delete(key);return null;}
  return {codes:[...entry.codes],milliseconds:entry.milliseconds};
}
export function rememberCapacityExclusions(key:string,codes:string[],milliseconds:number):void{
  exclusionHints.delete(key);while(exclusionHints.size>=16)exclusionHints.delete(exclusionHints.keys().next().value!);
  if(codes.length&&codes.length<=4096)exclusionHints.set(key,{codes:[...codes],milliseconds,expires:Date.now()+300000});
}
