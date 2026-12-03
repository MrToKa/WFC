import type { PoolClient } from 'pg';
import {mapCableRow,type CableWithTypeRow,type PublicCable} from '../models/cable.js';
import { executionRoutingReasons } from '../../shared/cableRoutingControl.js';
import { normalizeLocation } from './matching.js';
import { readBundleEndpoints, readBundleEndpointVersion, type BundleEndpoint } from './bundleEndpointRows.js';
import type { CapacityCatalog } from './capacityCatalog.js';

export type BundleRoute = { kind:'free' } | { kind:'required'; routeCodes:string[] } | { kind:'conflict' };
type Pair = Readonly<{key:string; reverse:boolean}>;
type Endpoint = BundleEndpoint;
type CableGrouping = Pick<PublicCable, 'id' | 'mto' | 'purpose' | 'fromLocation' | 'toLocation'>;
type Aliases = Map<string, Endpoint | null>;
type BundleIndex = { pairs: ReadonlyMap<string, Pair>; positions: ReadonlyMap<string, readonly number[]> };
type GroupSnapshot = { projectId: string; cables: CableGrouping[]; names: string[]; aliases: Aliases; index: BundleIndex; version: string | null };
export type BundlePairCache = { current?: GroupSnapshot };
export const createBundlePairCache = (): BundlePairCache => ({});
export type BundlePlanCache = { catalog: CapacityCatalog; pairs: BundlePairCache };
// Retain a single bounded project snapshot per owner. The database can still
// route larger projects via the ordinary uncached path.
const MAX_CACHE_ROWS = 10000;
const MAX_CACHE_CHARACTERS = 2 * 1024 * 1024;
function sameGrouping(left: CableGrouping, right: CableGrouping) {
  return left.id === right.id && left.fromLocation === right.fromLocation && left.toLocation === right.toLocation
    && left.mto === right.mto && left.purpose === right.purpose;
}
function sameAliases(left: Aliases, right: Aliases) {
  if (left.size !== right.size) return false;
  for (const [name, row] of left) {
    const other = right.get(name);
    if (other === undefined || row?.location_id !== other?.location_id || row?.object_key !== other?.object_key) return false;
  }
  return true;
}
type StoredRoute = {cable_id:string;automatic_from_job:boolean;execution_locked:boolean;manual_protected:boolean;
  execution_routing:string|null;manual_routing:string|null;automatic_routing:string|null;job_routing:string|null};

// Equipment identity is scoped to the current model and preparation. A fixed-world
// point alone has no equipment identity; a confirmed model selection may supply one.
export async function readBundleIndex(client: PoolClient, projectId: string, cables: PublicCable[], cache?: BundlePairCache): Promise<BundleIndex> {
  const previous = cache?.current;
  const sameCables = previous?.projectId === projectId && previous.cables.length === cables.length
    && cables.every((cable, i) => sameGrouping(cable, previous.cables[i]));
  const names = sameCables ? previous.names : [...new Set(cables.flatMap(c => [c.fromLocation, c.toLocation])
    .filter((name): name is string => !!name).map(normalizeLocation))];
  if (sameCables && previous.version && await readBundleEndpointVersion(client,projectId) === previous.version) {
    return previous.index;
  }
  const {rows,version} = await readBundleEndpoints(client,projectId,names,!!cache && cables.length <= MAX_CACHE_ROWS);
  const aliases=new Map<string,Endpoint|null>();
  for(const row of rows) aliases.set(row.normalized_alias,aliases.has(row.normalized_alias)?null:row);
  if (sameCables && sameAliases(aliases, previous.aliases)) {
    if (cache) cache.current = {...previous,version};
    return previous.index;
  }
  const endpoint=(name:string|null)=>{
    if(!name) return null;
    const key=normalizeLocation(name),row=aliases.get(key);
    if(!key||row===null) return null;
    const location=row?'location:'+row.location_id:'tag:'+key;
    return {physical:row?.object_key?'model:'+row.object_key:location,location};
  };
  const pairs = new Map<string, Pair>(), positions = new Map<string, number[]>();
  for (const [position, cable] of cables.entries()) {
    const start=endpoint(cable.fromLocation),end=endpoint(cable.toLocation);
    if(!start||!end||cable.mto==='MV') continue;
    const purpose=cable.purpose?.trim()??'';
    const nativeClass=cable.mto??(['CONTROL','INSTRUMENTATION'].includes(purpose.toUpperCase())?'Control':'LV');
    if(!cable.mto&&!purpose) continue;
    // Distinct logical terminals on one item are not interchangeable with every
    // other possible loop on that item. Keep the actual pair in that case.
    const sameObject=start.physical===end.physical,from=sameObject?start.location:start.physical,to=sameObject?end.location:end.physical;
    const reverse=from>to;
    const key = JSON.stringify([nativeClass, purpose, reverse ? to : from, reverse ? from : to]);
    pairs.set(cable.id, {key, reverse});
    const members = positions.get(key);
    if (members) members.push(position);
    else positions.set(key, [position]);
  }
  const index = {pairs, positions};
  if (cache) {
    cache.current = undefined;
    if (cables.length <= MAX_CACHE_ROWS && rows.length <= MAX_CACHE_ROWS) {
      let characters = 0;
      for (const row of rows) characters += row.normalized_alias.length + row.location_id.length + (row.object_key?.length ?? 0);
      for (const c of cables) {
        characters += c.id.length + (c.fromLocation?.length ?? 0) + (c.toLocation?.length ?? 0)
          + (c.purpose?.length ?? 0) + (pairs.get(c.id)?.key.length ?? 0);
      }
      if (characters <= MAX_CACHE_CHARACTERS) {
        cache.current = {projectId, names, aliases, index, version,
          cables: cables.map(({id,mto,purpose,fromLocation,toLocation}) => ({id,mto,purpose,fromLocation,toLocation}))};
      }
    }
  }
  return index;
}

export async function readBundlePairs(client: PoolClient, projectId: string, cables: PublicCable[], cache?: BundlePairCache): Promise<ReadonlyMap<string,Pair>> {
  return (await readBundleIndex(client, projectId, cables, cache)).pairs;
}

export function bundleCodes(input:string|string[]):string[]|null {
  const parts=Array.isArray(input)?input:input.trim().replace(/^\/+/, '').split('/');
  if(!parts.length||parts.length>102)return null;
  const codes=parts.map(part=>'/'+part.trim().replace(/^\/+/, '').toUpperCase());
  return codes.every((code,i)=>code.length<=256 && /^\/[A-Z0-9][A-Z0-9_.-]*$/.test(code)
    && (code!=='/SECONDARY'||i===0||i===codes.length-1))?codes:null;
}

export async function readBundleRoute(client:PoolClient,projectId:string,jobId:string,cableId:string,
  group:PublicCable[],pairs:ReadonlyMap<string,Pair>):Promise<BundleRoute> {
  const target=pairs.get(cableId);
  if(!target||group.length<2)return {kind:'free'};
  const {rows}=await client.query<StoredRoute>(`/* endpoint-bundle:routes */ SELECT c.id AS cable_id,
    coalesce(p.job_id=$2,false) AS automatic_from_job,
    coalesce(k.execution_locked,false) AS execution_locked,coalesce(k.manual_protected,false) AS manual_protected,
    k.execution_routing,k.manual_routing,
    CASE WHEN i.state='complete' AND i.status='calculated' AND jp.status='calculated'
      AND jp.result#>>'{route,success}'='true' AND jp.result->>'calculationMode'='calculate'
      AND jp.dependencies#>>'{model,id}'=ms.active_model_version_id::text
      AND jp.dependencies#>>'{cableInputs,fromLocation}' IS NOT DISTINCT FROM c.from_location
      AND jp.dependencies#>>'{cableInputs,toLocation}' IS NOT DISTINCT FROM c.to_location
      AND jp.dependencies#>>'{cableInputs,mto}' IS NOT DISTINCT FROM c.mto::text
      AND jp.dependencies#>>'{cableInputs,cableTypeId}'=c.cable_type_id::text
      AND octet_length(jp.result#>>'{route,routeText}')<=65536 THEN jp.result#>>'{route,routeText}' END AS job_routing,
    CASE WHEN p.status='calculated' AND p.result#>>'{route,success}'='true' AND p.result->>'calculationMode'='calculate'
      AND p.result#>>'{route,routeText}'=s.record#>>'{summary,routeText}' AND p.proposal_hash=s.record->>'proposalHash'
      AND p.dependencies#>>'{model,id}'=ms.active_model_version_id::text
      AND p.dependencies#>>'{cableInputs,fromLocation}' IS NOT DISTINCT FROM c.from_location
      AND p.dependencies#>>'{cableInputs,toLocation}' IS NOT DISTINCT FROM c.to_location
      AND p.dependencies#>>'{cableInputs,mto}' IS NOT DISTINCT FROM c.mto::text
      AND p.dependencies#>>'{cableInputs,cableTypeId}'=c.cable_type_id::text
      AND octet_length(p.result#>>'{route,routeText}')<=65536 THEN p.result#>>'{route,routeText}' END AS automatic_routing
    FROM cables c LEFT JOIN pf_job_items i ON i.project_id=c.project_id AND i.job_id=$2 AND i.cable_id=c.id
    LEFT JOIN pf_proposals jp ON (jp.project_id,jp.job_id,jp.cable_id)=(i.project_id,i.job_id,i.cable_id)
    LEFT JOIN pf_cable_routing_controls k ON k.project_id=c.project_id AND k.cable_id=c.id
    LEFT JOIN pf_auto_lengths a ON a.project_id=c.project_id AND a.cable_id=c.id
    LEFT JOIN pf_proposals p ON (p.project_id,p.cable_id,p.id)=(a.project_id,a.cable_id,a.proposal_id)
    LEFT JOIN pf_revision_results s ON (s.project_id,s.cable_id,s.proposal_id)=(a.project_id,a.cable_id,a.proposal_id)
    LEFT JOIN project_model_selections ms ON ms.project_id=c.project_id
    WHERE c.project_id=$1 AND c.id=ANY($3::uuid[])`,[projectId,jobId,group.map(c=>c.id)]);
  const inputs=new Map(rows.map(row=>[row.cable_id,row])),required=new Map<string,string[]>();
  for(const cable of group){
    const state=inputs.get(cable.id);
    if(!state)return {kind:'conflict'};
    const locked=executionRoutingReasons(cable,state.execution_locked).length>0;
    const fixed=locked||state.manual_protected;
    // A current item's own draft cannot establish its required route. Its
    // existing business route, previous-job output and protected routes still
    // participate in consensus, including when the entire group is queued.
    const stored=state.automatic_from_job?cable.routing:state.automatic_routing??cable.routing;
    const paths=fixed?[state.execution_locked?state.execution_routing:state.manual_protected?state.manual_routing:stored]
      :[stored,cable.id===cableId?null:state.job_routing];
    for(const path of paths){
      if(!path)continue;
      const codes=bundleCodes(path);
      if(!codes)return {kind:'conflict'};
      if(pairs.get(cable.id)!.reverse!==target.reverse)codes.reverse();
      required.set(JSON.stringify(codes),codes);
    }
  }
  if(required.size>1)return {kind:'conflict'};
  return required.size===1?{kind:'required',routeCodes:[...required.values()][0]}:{kind:'free'};
}

/** Individual cable commits can never move a whole established bundle
 * atomically. A singleton job and a batch therefore use the same consensus. */
export async function readEndpointBundlePlan(client:PoolClient,input:{projectId:string;jobId:string;cableId:string},cache?:BundlePlanCache):
  Promise<{bundleRoute:BundleRoute;groupCableIds:string[]}> {
  const {projectId,jobId,cableId}=input;
  const current=cache ? await cache.catalog.read(client,projectId) : undefined;
  const rows=current?.cableRows ?? (await client.query<CableWithTypeRow>(`/* endpoint-bundle:cables */ SELECT c.*,ct.name AS type_name,
    ct.purpose AS type_purpose,ct.diameter_mm AS type_diameter_mm,ct.weight_kg_per_m AS type_weight_kg_per_m
    FROM cables c JOIN cable_types ct ON (ct.project_id,ct.id)=(c.project_id,c.cable_type_id)
    WHERE c.project_id=$1 ORDER BY c.cable_id,c.id LIMIT 100001`,[projectId])).rows;
  if(rows.length>100000)return {bundleRoute:{kind:'conflict'},groupCableIds:[cableId]};
  const cables=current?.cables ?? rows.map(mapCableRow);
  const {pairs,positions}=await readBundleIndex(client,projectId,cables,cache?.pairs),key=pairs.get(cableId)?.key;
  if(!key)return {bundleRoute:{kind:'free'},groupCableIds:[cableId]};
  const group=positions.get(key)!.map(index=>cables[index]);
  return {bundleRoute:await readBundleRoute(client,projectId,jobId,cableId,group,pairs),groupCableIds:group.map(c=>c.id)};
}
