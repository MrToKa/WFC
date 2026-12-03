import type { PoolClient } from 'pg';
import { bundleRouteMatches } from './bundleRoutingPolicy.js';
import { PathFinderError } from './errors.js';
import type { EngineResponse } from './jobContracts.js';
import { readEndpointBundlePlan, type BundlePlanCache } from './cableRouteBundles.js';

/** Runs inside the same project-locked transaction as the route write. */
export async function requireCurrentBundleRoute(client:PoolClient, projectId:string, jobId:string, cableId:string, result:EngineResponse,cache?:BundlePlanCache) {
  const plan = await readEndpointBundlePlan(client,{projectId,jobId,cableId},cache);
  if (!bundleRouteMatches(plan.bundleRoute,result.route?.routeCodes))
    throw new PathFinderError('BUNDLE_ROUTE_REVIEW_REQUIRED',409,'The common route for this endpoint pair changed. Recalculate the bundle.');
}
