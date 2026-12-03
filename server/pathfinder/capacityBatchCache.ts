import { createBundlePairCache } from './cableRouteBundles.js';
import { createCapacityCatalog } from './capacityCatalog.js';
import { TrayMembershipCache } from './trayMembershipCache.js';

export function createCapacityBatchCache() {
  return {
    catalog: createCapacityCatalog(),
    pairs: createBundlePairCache(),
    membership: new TrayMembershipCache(),
  };
}

export type CapacityBatchCache = ReturnType<typeof createCapacityBatchCache>;
