import { bundleRouteMatches, bundleReview } from './bundleRoutingPolicy.js';
import { randomUUID } from 'node:crypto';
import { engineResponseSchema, isNativeRouteCode, MAX_CAPACITY_SEARCH_ATTEMPTS, MAX_ENGINE_INPUT_BYTES, MIN_ENGINE_TIMEOUT_MILLISECONDS,
  trayCapacityResultSchema, type DependencySnapshot, type EngineResponse } from './jobContracts.js';
import { TRAY_CAPACITY_TOLERANCE_PERCENTAGE_POINTS } from '../../shared/pathfinderTrayCapacity.js';
import type { EngineInvocation } from './engineSession.js';
import type { TrayCapacityRoutingContext } from './trayCapacityRouting.js';
import { fitsSourceCorridor, followsSourceCorridor, compareSharedPrefixes, sharedPrefixLength, sourceRoutePrefix, sourceCorridorExclusions, sourceCorridors,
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
  const {routeCostMultipliers:_weights,parallelPowerTrayOccupancies:_occupancies,preferredBundleRouteCodes:_bundle,excludedRouteCodes:_excluded,...base}=request;
  return {...base,timeoutMilliseconds:query.timeoutMilliseconds,
    ...(query.routeCostMultipliers.length?{routeCostMultipliers:query.routeCostMultipliers}:{}),
    ...(query.preferredBundleRouteCodes?{preferredBundleRouteCodes:query.preferredBundleRouteCodes}:{}),
    ...(query.parallelPowerTrayOccupancies?{parallelPowerTrayOccupancies:query.parallelPowerTrayOccupancies}:{}),
    ...(query.excludedRouteCodes.length?{excludedRouteCodes:query.excludedRouteCodes}:{})};
}

export const CAPACITY_SEARCH_LIMITS=Object.freeze({attempts:MAX_CAPACITY_SEARCH_ATTEMPTS,excludedRouteCodes:128});

type Placement = ReturnType<TrayCapacityRoutingContext['evaluate']>;
type EndpointApproaches = Pick<NonNullable<EngineResponse['route']>, 'fromDistanceMeters' | 'toDistanceMeters'>;
function lengthensApproach(route: EndpointApproaches, baseline: EndpointApproaches, tolerance: number): boolean {
  return route.fromDistanceMeters > baseline.fromDistanceMeters + tolerance
    || route.toDistanceMeters > baseline.toDistanceMeters + tolerance;
}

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
  const approachTolerance = (input.request.options as { connectionToleranceMeters?: number } | undefined)?.connectionToleranceMeters ?? 0;
  let firstApproaches: EndpointApproaches | undefined;
  const finish=(value:EngineResponse,outcome:z.infer<typeof trayCapacityResultSchema>['outcome'],message?:string)=>({
    request,response:engineResponseSchema.parse({...value,...(message?{message}:{}),trayCapacity:trayCapacityResultSchema.parse({
      ...assessment,restrictionEnabled:restricted,outcome,attempts,excludedRouteCodes:[...excluded].sort(),query:{
        timeoutMilliseconds:request.timeoutMilliseconds,excludedRouteCodes:[...excluded].sort(),
        routeCostMultipliers:Array.isArray(request.routeCostMultipliers)?request.routeCostMultipliers:[],
        ...(context.bundleRoute?{bundlePolicy:'same-endpoint-pair-v1'}:{}),
        ...(Object.hasOwn(request,'preferredBundleRouteCodes')?{preferredBundleRouteCodes:request.preferredBundleRouteCodes}:{}),
        ...(Object.hasOwn(request,'parallelPowerTrayOccupancies')?{parallelPowerTrayOccupancies:request.parallelPowerTrayOccupancies}:{})}})})});
  const refusal=(status:'resource_limit'|'model_needs_review', outcome:'search-limit'|'approach-limit', reasonCode:string, message:string)=>{
    if(!response)throw new Error('Capacity search requires a native observation.');
    if(response.schemaVersion==='pathfinder.model.response.v3'){
      const b=response.barriers;
      return finish({schemaVersion:response.schemaVersion,requestId:response.requestId,status,engineeringAccepted:false,message,
        barriers:{...b,proof:null,directSecondary:null,connectors:{from:null,to:null},qualification:null,
          diagnostics:{status:'unavailable',reasonCode,searchComplete:false,candidatesTruncated:true,
            pairAttempts:0,collisionQueries:0,work:'0',plannerAttempts:0,straightPairAttempts:0,localEdgeChecks:0,localPhaseUsed:false,straightPhaseTruncated:false}}},outcome);
    }
    return finish({schemaVersion:'pathfinder.model.response.v1',requestId:response.requestId,status,engineeringAccepted:false,message},outcome);
  };
  const unavailable=()=>refusal('resource_limit','search-limit','TRAY_CAPACITY_SEARCH_LIMIT',
    'The capacity search limit was reached. No route was assigned; other cables continue calculating.');
  const preferSourceCorridor = async (baseline: EngineResponse) => {
    const plan = context.sourceCorridorPlan;
    if (!plan || context.bundleRoute?.kind === 'required' || !baseline.route?.success || request.operation !== 'calculate'
      || Object.hasOwn(request, 'manualRouteConstraint')) return;
    const directedCodes = (routeCodes: string[]) => sourceRoutePrefix(routeCodes, plan.reversed);
    const codes = directedCodes(baseline.route.routeCodes);
    const options = sourceCorridors(plan, codes);
    if (!codes.length) return;
    const current = options.find(option => followsSourceCorridor(codes, option.prefix));
    const largestAdopted = Math.max(0, ...options.map(option => option.adopted));
    const fitsCohort = (prefix: string[]) => largestAdopted === 0 && plan.fitsRemainingCohort(prefix);
    const optionScore = (capacity: Placement, option: typeof options[number], length: number) => {
      const score = scoreCorridor(capacity, option.adopted, fitsCohort(option.prefix), length);
      if (score && !largestAdopted && plan.projectedOccupancy) {
        score.loads = capacity.trays.map(tray => (option.prefix.includes(tray.routeCode)
          ? plan.projectedOccupancy!(tray.routeCode) : null) ?? tray.occupancyPercent!).sort((a, b) => b - a);
      }
      return score;
    };
    let bestScore = current ? optionScore(assessment, current, baseline.route.lengthMeters) : null;
    const { parallelPowerTrayOccupancies: _parallel, ...base } = request;
    let selection: { value: EngineResponse; query: EngineInvocation; capacity: Placement } | undefined;
    const seen = new Set<string>();
    let deadlineReached = false;
    const trial = async (avoid: string[], penalize?: string) => {
      const exclusions = [...new Set([...excluded, ...avoid])].sort();
      const key = JSON.stringify([exclusions, penalize]);
      if (exclusions.length > CAPACITY_SEARCH_LIMITS.excludedRouteCodes || seen.has(key)) return null;
      const remaining = Math.floor(input.request.timeoutMilliseconds - (performance.now() - started));
      if (deadlineReached || remaining < MIN_ENGINE_TIMEOUT_MILLISECONDS || attempts >= CAPACITY_SEARCH_LIMITS.attempts
        || seen.size >= SOURCE_CORRIDOR_LIMITS.nativeTrials) return null;
      signal.throwIfAborted();
      const weights = penalize ? context.routeCostMultipliers.map(row =>
        row.routeCode === penalize ? { ...row, multiplier: 1000 } : row) : undefined;
      if (penalize && !weights?.some(row => row.routeCode === penalize)) return null;
      const query = { ...base, ...(weights ? { routeCostMultipliers: weights } : {}), requestId: randomUUID(), timeoutMilliseconds: remaining, excludedRouteCodes: exclusions };
      if (Buffer.byteLength(JSON.stringify(query)) > MAX_ENGINE_INPUT_BYTES) return null;
      seen.add(key);
      attempts++;
      let value: EngineResponse;
      try { value = await input.execute(query, signal); }
      catch (cause) {
        signal.throwIfAborted();
        if (cause instanceof PathFinderError && cause.code === 'ENGINE_DEADLINE') {
          deadlineReached = true;
          return null;
        }
        throw cause;
      }
      input.validate(value);
      if (value.status !== 'calculated' || !value.route?.success) return null;
      // Sharing a corridor must preserve both equipment approaches.
      if (lengthensApproach(value.route, baseline.route!, approachTolerance)) return null;
      return { value, query, capacity: context.evaluate(value.route.routeCodes) };
    };
    for (const option of options.sort((a, b) => b.adopted - a.adopted)) {
      if (option === current || (bestScore && option.adopted < bestScore.adopted)) continue;
      const avoid = sourceCorridorExclusions(codes, option.prefix, options);
      if (!avoid.length || option.prefix.some(code => excluded.has(code))) continue;
      const candidate = await trial(avoid);
      if (!candidate) continue;
      const { value, capacity } = candidate;
      const actual = directedCodes(value.route!.routeCodes);
      if (!followsSourceCorridor(actual, option.prefix)) continue;
      const score = optionScore(capacity, option, value.route!.lengthMeters);
      if (score && (!bestScore || compareCorridors(score, bestScore) < 0)) {
        bestScore = score;
        selection = candidate;
      }
    }
    // Different destinations can branch without ever meeting on another tray.
    // Preserve a selected fixed feeder while extending the shared source prefix.
    let chosen = selection ? directedCodes(selection.value.route!.routeCodes) : codes;
    const fixed = plan.paths.filter(path => path.kind === 'fixed');
    const adopted = plan.paths.filter(path => path.kind === 'adopted');
    const fixedOption = options.find(option => followsSourceCorridor(chosen, option.prefix)
      && fixed.some(path => followsSourceCorridor(path.codes, option.prefix)));
    const guides = adopted.length ? adopted : options.length > 1 ? [] : fixed;
    const profile = (route: string[]) => guides.map(path => sharedPrefixLength(route, path.codes)).sort((a, b) => a - b);
    let shared = profile(chosen);
    while (guides.length && seen.size < SOURCE_CORRIDOR_LIMITS.nativeTrials) {
      const divergences = new Set(guides.flatMap(path => {
        const at = sharedPrefixLength(chosen, path.codes);
        return at < chosen.length && at < path.codes.length ? [chosen[at]] : [];
      }));
      let improved = false;
      for (const code of divergences) {
        // A divergent tray can still be needed later to reach the destination.
        for (const hard of [true, false]) {
          const retained = (selection?.query.excludedRouteCodes as string[] | undefined) ?? [];
          const candidate = await trial(hard ? [...retained, code] : retained, hard ? undefined : code);
          if (!candidate) continue;
          const actual = directedCodes(candidate.value.route!.routeCodes);
          if (fixedOption && !followsSourceCorridor(actual, fixedOption.prefix)) continue;
          const next = profile(actual);
          if (compareSharedPrefixes(next, shared) <= 0) continue;
          const placement = candidate.capacity;
          if (placement.policyIssue || placement.blockedRouteCodes.length || placement.unavailableRouteCodes.length
            || !placement.trays.length) continue;
          // In advisory mode an overfull common exit contributes the same load
          // to both routes. It must not hide a feasible choice between feeders.
          const incumbent = selection?.capacity ?? assessment;
          if (placement.trays.some(tray => !fitsSourceCorridor(tray) && (restricted || tray.occupancyPercent == null
            || !incumbent.trays.some(other => other.routeCode === tray.routeCode && other.occupancyPercent === tray.occupancyPercent)))) continue;
          selection = candidate;
          chosen = actual;
          shared = next;
          improved = true;
          break;
        }
        if (improved) break;
      }
      if (!improved) break;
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
    if(context.bundleRoute?.kind==='conflict' || (context.bundleRoute?.kind==='required' && (response.status!=='calculated' || !bundleRouteMatches(context.bundleRoute,response.route?.routeCodes)))) bundleReview();
    if(response.status!=='calculated'||!response.route?.success){
      return finish(response,restricted&&excluded.size?'no-capacity':'no-path',restricted&&excluded.size&&response.status==='no_path'
        ?`No alternative route meets the project minimum free space with the ${TRAY_CAPACITY_TOLERANCE_PERCENTAGE_POINTS} percentage point tolerance. This cable remains unrouted; other cables continue calculating.`:undefined);
    }
    firstApproaches ??= response.route;
    assessment=context.evaluate(response.route.routeCodes);
    if(restricted && assessment.blockedRouteCodes.length && context.bundleRoute?.kind==='required') bundleReview();
    if(!restricted||!assessment.blockedRouteCodes.length){
      if (lengthensApproach(response.route, firstApproaches, approachTolerance))
        return refusal('model_needs_review','approach-limit','TRAY_CAPACITY_APPROACH_LIMIT',
          'The capacity reroute would make the From or To approach too long. Review tray capacity near the cable endpoints.');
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
