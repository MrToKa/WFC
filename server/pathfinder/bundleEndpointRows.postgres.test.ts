// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { readBundleEndpoints, readBundleEndpointVersion } from './bundleEndpointRows.js';

const databaseUrl = process.env.WFC_CAPACITY_CATALOG_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('endpoint grouping PostgreSQL snapshots', () => {
  it('covers every source table, command selection, rollback, and the manifest bound', async () => {
    const url = new URL(databaseUrl!);
    if (!['localhost','127.0.0.1'].includes(url.hostname) || url.pathname !== '/wfc_capacity_catalog_test')
      throw new Error('Use a disposable local wfc_capacity_catalog_test database.');
    const pool = new Pool({ connectionString:databaseUrl }), client = await pool.connect();
    const pid=randomUUID(), loc=randomUUID(), model=randomUUID(), agg=randomUUID(), binding=randomUUID(), artifact=randomUUID();
    try {
      await client.query(`CREATE TEMP TABLE pf_location_aliases (project_id uuid,location_id uuid,normalized_alias text);
        CREATE TEMP TABLE pf_locations (project_id uuid,id uuid,revision bigint);
        CREATE TEMP TABLE pf_endpoint_binding_heads (project_id uuid,location_id uuid,binding_id uuid,binding_revision bigint);
        CREATE TEMP TABLE pf_endpoint_binding_revisions (project_id uuid,location_id uuid,id uuid,binding_revision bigint,
           model_version_id uuid,aggregate_id uuid,record jsonb,object_revision_id uuid,record_sha256 text);
        CREATE TEMP TABLE project_model_selections (project_id uuid,active_model_version_id uuid);
        CREATE TEMP TABLE model_versions (project_id uuid,id uuid,state text,health text);
        CREATE TEMP TABLE pf_project_preparations (project_id uuid,current_aggregate_id uuid,current_artifact_id uuid);
        CREATE TEMP TABLE pf_endpoint_binding_commands (project_id uuid,kind text,request jsonb,receipt jsonb,created_at timestamptz,actor_id uuid,idempotency_key uuid);`);
      await client.query("INSERT INTO pf_location_aliases VALUES ($1,$2,'A')", [pid,loc]);
      await client.query('INSERT INTO pf_locations VALUES ($1,$2,1)', [pid,loc]);
      await client.query('INSERT INTO pf_endpoint_binding_heads VALUES ($1,$2,$3,1)', [pid,loc,binding]);
      const record={id:binding,status:'confirmed',locationRevision:'1',contentSha256:'hash',artifactId:artifact,mode:'object-derived',
        autoMatchEvidence:{sdkObjectId:'6'}};
      await client.query("INSERT INTO pf_endpoint_binding_revisions VALUES ($1,$2,$3,1,$4,$5,$6,NULL,'hash')", [pid,loc,binding,model,agg,record]);
      await client.query('INSERT INTO project_model_selections VALUES ($1,$2)', [pid,model]);
      await client.query("INSERT INTO model_versions VALUES ($1,$2,'ready','healthy')", [pid,model]);
      await client.query('INSERT INTO pf_project_preparations VALUES ($1,$2,$3)', [pid,agg,artifact]);
      const request={schemaVersion:'wfc.pf.cable-endpoint-command-owner.v1',command:{
        expectedCurrent:{modelVersionId:model,aggregateId:agg},selection:{mode:'object-derived',sdkObjectId:'9'}}};
      const receipt={status:'saved',receipt:{locationId:loc,binding:{binding:{id:binding,contentSha256:'hash'}}}};
      await client.query("INSERT INTO pf_endpoint_binding_commands VALUES($1,'confirm',$2,$3,now(),$4,$5)", [pid,request,receipt,randomUUID(),randomUUID()]);

      const cold=await readBundleEndpoints(client,pid,['A'],true);
      expect(cold.rows[0].object_key).toBe(`${model}:${agg}:sdk:9`);
      expect(cold.version).toMatch(/^[a-f0-9]{64}$/);
      expect(await readBundleEndpointVersion(client,pid)).toBe(cold.version);
      for (const table of ['pf_location_aliases','pf_locations','pf_endpoint_binding_heads','pf_endpoint_binding_revisions',
        'pf_endpoint_binding_commands','project_model_selections','model_versions','pf_project_preparations']) {
        await client.query('BEGIN');
        await client.query(`UPDATE ${table} SET project_id=project_id`);
        const once=await readBundleEndpointVersion(client,pid);
        expect(once).not.toBe(cold.version);
        await client.query(`UPDATE ${table} SET project_id=project_id`);
        expect(await readBundleEndpointVersion(client,pid)).not.toBe(once);
        await client.query('ROLLBACK');
        expect(await readBundleEndpointVersion(client,pid)).toBe(cold.version);
      }
      await client.query('BEGIN');
      await client.query("UPDATE pf_endpoint_binding_commands SET request=jsonb_set(request,'{command,selection,sdkObjectId}','\"10\"')");
      const changed=await readBundleEndpoints(client,pid,['A'],true);
      expect(changed.version).not.toBe(cold.version);
      expect(changed.rows[0].object_key).toBe(`${model}:${agg}:sdk:10`);
      await client.query('ROLLBACK');
      expect(await readBundleEndpoints(client,pid,['A'],true)).toEqual(cold);
      await client.query("INSERT INTO pf_location_aliases SELECT $1,$2,'OTHER' FROM generate_series(1,32769)",[pid,loc]);
      expect(await readBundleEndpointVersion(client,pid)).toBeNull();
      expect((await readBundleEndpoints(client,pid,['A'],true)).version).toBeNull();
    } finally { client.release(true); await pool.end(); }
  },30000);
});
