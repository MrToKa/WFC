import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import type { PublicCable } from '../models/cable.js';
import type { CapacityCatalog } from './capacityCatalog.js';
import { createBundlePairCache, readBundlePairs, readEndpointBundlePlan, type BundlePlanMode } from './cableRouteBundles.js';
import { requireCurrentBundleRoute } from './bundleWriteFence.js';
import type { EngineResponse } from './jobContracts.js';

const projectId = 'project', jobId = 'job', cableId = 'first';
const cable = (id: string, fromLocation: string, toLocation: string): PublicCable => ({
  id, fromLocation, toLocation, mto: 'Control', purpose: 'Signal', routing: null,
} as PublicCable);
const endpoint = (name: string, object: string) => ({
  normalized_alias: name, location_id: name, object_key: object,
});
function fixture(versions = false) {
  const cables = [cable(cableId, 'START', 'END'), cable('peer', 'END', 'OTHER START')];
  const endpoints = [endpoint('START','x'), endpoint('OTHER START','x'), endpoint('END','z')];
  const routes = new Map<string,string>();
  const jobRoutes = new Map<string,{ route:string; sealed:boolean }>();
  const query = vi.fn(async (sql: string) => {
    if (sql.includes('endpoint-bundle:version')) return {rows:[{version:JSON.stringify(endpoints)}]};
    if (sql.includes('endpoint-bundle:endpoints')) return { rows: [
      ...endpoints.map(row => ({...row})),
      ...(versions ? [{normalized_alias:null,location_id:null,object_key:null,version:JSON.stringify(endpoints)}] : []),
    ] };
    if (sql.includes('endpoint-bundle:routes')) return { rows: cables.map(c => ({
      cable_id: c.id, manual_protected: routes.has(c.id), manual_routing: routes.get(c.id) ?? null,
      job_routing: jobRoutes.get(c.id)?.route ?? null, job_routing_sealed: jobRoutes.get(c.id)?.sealed ?? false,
    })) };
    throw new Error('Unexpected query');
  });
  const client = {query} as unknown as PoolClient;
  const catalog = {read: async () => ({cables, cableRows: cables})} as unknown as CapacityCatalog;
  const cache = { catalog, pairs: createBundlePairCache() };
  const pairs = () => readBundlePairs(client, projectId, cables, cache.pairs);
  const plan = (mode?:BundlePlanMode) => readEndpointBundlePlan(client,{projectId,jobId,cableId},cache,mode);
  return {cables,endpoints,routes,jobRoutes,client,query,cache,pairs,plan};
}

describe('endpoint grouping across bulk items', () => {
  it('skips the binding projection on a matching version and rereads it after a change or rollback', async () => {
    const f = fixture(true);
    const first = await f.pairs();
    expect(await f.pairs()).toBe(first);
    expect(f.query.mock.calls.filter(([sql]) => sql.includes('endpoint-bundle:endpoints'))).toHaveLength(1);
    f.endpoints[1].object_key = 'another-equipment';
    expect((await f.plan()).groupCableIds).toEqual([cableId]);
    f.endpoints[1].object_key = 'x';
    expect((await f.plan()).groupCableIds).toEqual([cableId,'peer']);
    expect(f.query.mock.calls.filter(([sql]) => sql.includes('endpoint-bundle:endpoints'))).toHaveLength(3);
  });
  it('reuses the index across fresh matching rows and always reads current consensus in the cable direction', async () => {
    const f = fixture();
    const original = await f.pairs();
    f.endpoints.reverse();
    f.cables[0] = {...f.cables[0],tag:'different'};
    expect(await f.pairs()).toBe(original);
    expect(original.get(cableId)?.reverse).not.toBe(original.get('peer')?.reverse);
    expect((await f.plan()).bundleRoute).toEqual({kind:'free'});
    f.routes.set('peer','/T2/T1');
    expect(await f.plan()).toEqual({groupCableIds:[cableId,'peer'],bundleRoute:{kind:'required',routeCodes:['/T1','/T2']}});
    const result = {route:{routeCodes:['/T1','/T2']}} as EngineResponse;
    await requireCurrentBundleRoute(f.client,projectId,jobId,cableId,result,f.cache);
    f.routes.set('peer','/T3');
    await expect(requireCurrentBundleRoute(f.client,projectId,jobId,cableId,result,f.cache))
      .rejects.toMatchObject({code:'BUNDLE_ROUTE_REVIEW_REQUIRED'});
  });

  it('plans fresh from sealed same-job peers while checking saved routes on write', async () => {
    const f = fixture();
    f.cables[0].routing = '/OLD-START/OLD-END';
    f.cables[1].routing = '/OLD-END/OLD-START';
    const fresh = { kind:'required', routeCodes:['/NEW-START','/NEW-END'] };

    expect((await f.plan('calculation')).bundleRoute).toEqual({kind:'free'});
    expect((await f.plan()).bundleRoute).toEqual({ kind:'required', routeCodes:['/OLD-START','/OLD-END'] });
    f.jobRoutes.set(cableId, { route:'/SELF', sealed:true });
    f.jobRoutes.set('peer', { route:'/NEW-END/NEW-START', sealed:false });
    expect((await f.plan('calculation')).bundleRoute).toEqual({kind:'free'});
    f.jobRoutes.set('peer', { route:'/NEW-END/NEW-START', sealed:true });
    expect((await f.plan('calculation')).bundleRoute).toEqual(fresh);
    expect((await f.plan()).bundleRoute).toEqual({ kind:'required', routeCodes:['/OLD-START','/OLD-END'] });
    f.cables[1].routing = '/NEW-END/NEW-START';
    expect((await f.plan()).bundleRoute).toEqual(fresh);

    f.routes.set('peer','/MANUAL-END/MANUAL-START');
    expect((await f.plan('calculation')).bundleRoute).toEqual({ kind:'required', routeCodes:['/MANUAL-START','/MANUAL-END'] });
    f.routes.set(cableId, '/PROTECTED');
    expect((await f.plan('calculation')).bundleRoute).toEqual({kind:'conflict'});
    expect((await f.plan()).bundleRoute).toEqual({kind:'conflict'});
  });

  it('restores grouping on rollback and detects an ambiguous alias and changed equipment identity', async () => {
    const f = fixture();
    expect((await f.plan()).groupCableIds).toEqual([cableId,'peer']);
    f.endpoints[1].object_key = 'another-equipment';
    expect((await f.plan()).groupCableIds).toEqual([cableId]);
    f.endpoints[1].object_key = 'x';
    expect((await f.plan()).groupCableIds).toEqual([cableId,'peer']);
    f.endpoints.push({...f.endpoints[1],location_id:'second-location'});
    expect((await f.plan()).groupCableIds).toEqual([cableId]);
    f.endpoints.pop();
    expect((await f.plan()).groupCableIds).toEqual([cableId,'peer']);
  });

  it('reindexes membership, order, cable purpose, and endpoint changes without mutating earlier results', async () => {
    const f = fixture();
    const previous = await f.pairs();
    f.cables.reverse();
    expect((await f.plan()).groupCableIds).toEqual(['peer',cableId]);
    f.cables[0].purpose = 'different';
    expect((await f.plan()).groupCableIds).toEqual([cableId]);
    f.cables[0].purpose = 'Signal';
    f.cables[0].toLocation = 'unassigned';
    expect((await f.plan()).groupCableIds).toEqual([cableId]);
    f.cables.shift();
    f.cables.push(cable('third','END','START'));
    expect((await f.plan()).groupCableIds).toEqual([cableId,'third']);
    expect([...previous.keys()]).toEqual([cableId,'peer']);
  });

  it('does not retain an oversized project and still computes a smaller selection after it', async () => {
    const f = fixture();
    const original = await f.pairs();
    const many = Array.from({length:10001}, (_,i) => cable('item'+i,'END','START'));
    expect((await readBundlePairs(f.client,projectId,many,f.cache.pairs)).size).toBe(10001);
    expect(f.cache.pairs.current).toBeUndefined();
    const long = Array.from({length:6000}, (_,i) => cable('item'+i,'A'.repeat(200)+i,'B'.repeat(200)+i));
    expect((await readBundlePairs(f.client,projectId,long,f.cache.pairs)).size).toBe(6000);
    expect(f.cache.pairs.current).toBeUndefined();
    const partial = await readBundlePairs(f.client,projectId,f.cables.slice(0,1),f.cache.pairs);
    expect([...partial.keys()]).toEqual([cableId]);
    expect(await f.pairs()).toEqual(original);
    expect(await readBundlePairs(f.client,projectId,[])).toEqual(new Map());
  });
});
