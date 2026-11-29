import type { EngineInvocation } from './engineSession.js';
import { PathFinderError } from './errors.js';
import type { BundleRoute } from './cableRouteBundles.js';

export function bundleRouteMatches(rule:BundleRoute | undefined,codes:readonly string[] = []):boolean {
  return !rule || rule.kind === 'free' || (rule.kind === 'required' && rule.routeCodes.length === codes.length
    && rule.routeCodes.every((code,index) => code === codes[index]));
}
export function bundleReview():never {
  throw new PathFinderError('BUNDLE_ROUTE_REVIEW_REQUIRED',409,'The endpoint bundle has conflicting routes or its common path cannot be used. Review the bundle.');
}
export function withEndpointBundle(request:EngineInvocation,rule:BundleRoute | undefined):EngineInvocation {
  if (request.operation !== 'calculate' || !rule || rule.kind === 'free') return request;
  if (rule.kind === 'conflict') return bundleReview();
  return {...request,preferredBundleRouteCodes:rule.routeCodes};
}
