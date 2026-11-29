import type { PoolClient } from 'pg';
import {mapCableRow,type CableWithTypeRow,type PublicCable} from '../models/cable.js';
import { executionRoutingReasons } from '../../shared/cableRoutingControl.js';
import { normalizeLocation } from './matching.js';

export type BundleRoute = { kind:'free' } | { kind:'required'; routeCodes:string[] } | { kind:'conflict' };
type Pair = {key:string; reverse:boolean};
type Endpoint = {normalized_alias:string;location_id:string;object_key:string|null};
type StoredRoute = {cable_id:string;automatic_from_job:boolean;execution_locked:boolean;manual_protected:boolean;
  execution_routing:string|null;manual_routing:string|null;automatic_routing:string|null;job_routing:string|null};

// Equipment identity is scoped to the current model and preparation. A fixed-world
// point alone has no equipment identity; a confirmed model selection may supply one.
export async function readBundlePairs(client:PoolClient,projectId:string,cables:PublicCable[]):Promise<Map<string,Pair>> {
  const names=[...new Set(cables.flatMap(c=>[c.fromLocation,c.toLocation]).filter((name):name is string=>!!name).map(normalizeLocation))];
  const {rows}=await client.query<Endpoint>(`/* endpoint-bundle:endpoints */
    WITH heads AS MATERIALIZED (
      SELECT r.id,r.location_id,r.model_version_id,r.aggregate_id,r.record,r.object_revision_id,r.record_sha256
      FROM pf_endpoint_binding_heads h JOIN pf_endpoint_binding_revisions r
        ON (r.project_id,r.location_id,r.id,r.binding_revision)=(h.project_id,h.location_id,h.binding_id,h.binding_revision)
      JOIN pf_locations l ON (l.project_id,l.id)=(r.project_id,r.location_id)
      JOIN project_model_selections s ON s.project_id=r.project_id AND s.active_model_version_id=r.model_version_id
      JOIN model_versions m ON (m.project_id,m.id)=(r.project_id,r.model_version_id) AND m.state='ready' AND m.health='healthy'
      JOIN pf_project_preparations prep ON (prep.project_id,prep.current_aggregate_id)=(r.project_id,r.aggregate_id)
        AND prep.current_artifact_id::text=r.record->>'artifactId'
      WHERE h.project_id=$1 AND r.record->>'status'='confirmed' AND r.record->>'locationRevision'=l.revision::text
        AND r.record->>'contentSha256'=r.record_sha256 AND r.record->>'id'=r.id::text
    ), selections AS (
      SELECT DISTINCT ON (h.id) h.id,
        CASE WHEN c.request#>>'{command,selection,mode}'='fixed-world' AND h.record->>'mode'='fixed-world'
               AND c.request#>'{command,selection,pointProjectMetres}'=h.record->'pointProjectMetres'
               THEN c.request#>>'{command,selection,displaySdkObjectId}'
             WHEN c.request#>>'{command,selection,mode}'='object-derived' AND h.record->>'mode'='object-derived'
               THEN c.request#>>'{command,selection,sdkObjectId}' END AS sdk
      FROM pf_endpoint_binding_commands c JOIN heads h ON c.receipt#>>'{receipt,binding,binding,id}'=h.id::text
      WHERE c.project_id=$1 AND c.kind='confirm' AND c.request->>'schemaVersion'='wfc.pf.cable-endpoint-command-owner.v1'
        AND c.receipt->>'status'='saved' AND c.receipt#>>'{receipt,locationId}'=h.location_id::text
        AND c.receipt#>>'{receipt,binding,binding,contentSha256}'=h.record_sha256
        AND c.request#>>'{command,expectedCurrent,modelVersionId}'=h.model_version_id::text
        AND c.request#>>'{command,expectedCurrent,aggregateId}'=h.aggregate_id::text
      ORDER BY h.id,c.created_at DESC,c.actor_id DESC,c.idempotency_key DESC
    )
    SELECT a.normalized_alias,a.location_id,CASE
      WHEN coalesce(p.sdk,h.record#>>'{autoMatchEvidence,sdkObjectId}') ~ '^[1-9][0-9]{0,9}$'
        THEN concat(h.model_version_id,':',h.aggregate_id,':sdk:',coalesce(p.sdk,h.record#>>'{autoMatchEvidence,sdkObjectId}'))
      WHEN h.object_revision_id IS NOT NULL AND h.record->>'mode'='object-derived'
        THEN concat(h.model_version_id,':',h.aggregate_id,':object:',h.object_revision_id) END AS object_key
    FROM pf_location_aliases a LEFT JOIN heads h ON h.location_id=a.location_id LEFT JOIN selections p ON p.id=h.id
    WHERE a.project_id=$1 AND a.normalized_alias=ANY($2::text[])`,[projectId,names]);
  const aliases=new Map<string,Endpoint|null>();
  for(const row of rows) aliases.set(row.normalized_alias,aliases.has(row.normalized_alias)?null:row);
  const endpoint=(name:string|null)=>{
    if(!name) return null;
    const key=normalizeLocation(name),row=aliases.get(key);
    if(!key||row===null) return null;
    const location=row?'location:'+row.location_id:'tag:'+key;
    return {physical:row?.object_key?'model:'+row.object_key:location,location};
  };
  const pairs=new Map<string,Pair>();
  for(const cable of cables){
    const start=endpoint(cable.fromLocation),end=endpoint(cable.toLocation);
    if(!start||!end||cable.mto==='MV') continue;
    const purpose=cable.purpose?.trim()??'';
    const nativeClass=cable.mto??(['CONTROL','INSTRUMENTATION'].includes(purpose.toUpperCase())?'Control':'LV');
    if(!cable.mto&&!purpose) continue;
    // Distinct logical terminals on one item are not interchangeable with every
    // other possible loop on that item. Keep the actual pair in that case.
    const sameObject=start.physical===end.physical,from=sameObject?start.location:start.physical,to=sameObject?end.location:end.physical;
    const reverse=from>to;
    pairs.set(cable.id,{key:JSON.stringify([nativeClass,purpose,reverse?to:from,reverse?from:to]),reverse});
  }
  return pairs;
}

export function bundleCodes(input:string|string[]):string[]|null {
  const parts=Array.isArray(input)?input:input.trim().replace(/^\/+/, '').split('/');
  if(!parts.length||parts.length>102)return null;
  const codes=parts.map(part=>'/'+part.trim().replace(/^\/+/, '').toUpperCase());
  return codes.every((code,i)=>code.length<=256 && /^\/[A-Z0-9][A-Z0-9_.-]*$/.test(code)
    && (code!=='/SECONDARY'||i===0||i===codes.length-1))?codes:null;
}

export async function readBundleRoute(client:PoolClient,projectId:string,jobId:string,cableId:string,
  group:PublicCable[],pairs:Map<string,Pair>):Promise<BundleRoute> {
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
export async function readEndpointBundlePlan(client:PoolClient,input:{projectId:string;jobId:string;cableId:string}):
  Promise<{bundleRoute:BundleRoute;groupCableIds:string[]}> {
  const {projectId,jobId,cableId}=input;
  const {rows}=await client.query<CableWithTypeRow>(`/* endpoint-bundle:cables */ SELECT c.*,ct.name AS type_name,
    ct.purpose AS type_purpose,ct.diameter_mm AS type_diameter_mm,ct.weight_kg_per_m AS type_weight_kg_per_m
    FROM cables c JOIN cable_types ct ON (ct.project_id,ct.id)=(c.project_id,c.cable_type_id)
    WHERE c.project_id=$1 ORDER BY c.cable_id,c.id LIMIT 100001`,[projectId]);
  if(rows.length>100000)return {bundleRoute:{kind:'conflict'},groupCableIds:[cableId]};
  const cables=rows.map(mapCableRow),pairs=await readBundlePairs(client,projectId,cables),key=pairs.get(cableId)?.key;
  if(!key)return {bundleRoute:{kind:'free'},groupCableIds:[cableId]};
  const group=cables.filter(c=>pairs.get(c.id)?.key===key);
  return {bundleRoute:await readBundleRoute(client,projectId,jobId,cableId,group,pairs),groupCableIds:group.map(c=>c.id)};
}
