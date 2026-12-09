// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cadPocPortSeeds } from './pocPortSeed.js';
import { initializeCadDesignSchema } from './schema.js';
import { initializeCadRouteGroupsSchema } from './routeGroupsSchema.js';
import { initializeCadRouteTransitionsSchema } from './routeTransitionsSchema.js';
import { startCadRouteRevision } from './routeRevisionDraft.js';
import { withCadRouteDesignTransaction } from './routeGroupsRoutes.js';
import { replaceCadInstance } from './instanceReplacement.js';

const mocks = vi.hoisted(() => ({ connect: vi.fn(), convert: vi.fn() }));
vi.mock('../middleware.js', () => ({ requireProjectEdit: vi.fn() }));
vi.mock('./routePublication.js', () => ({ MAX_CAD_TRANSITION_GAP_MM: 300, PublicationError: class extends Error {} }));
vi.mock('./routeTrayExports.js', () => ({ synchronizeCadTrayExportsAfterTransfer: vi.fn() }));
vi.mock('../db.js', () => ({ pool: { connect: mocks.connect } }));
vi.mock('./converter.js', () => ({ convertStepToMesh: mocks.convert }));
vi.mock('./stepAssemblyClient.js', () => ({ readBoundedSource: async () => Buffer.from('fixture') }));
const postgres = process.env.WFC_CAD_REPLACEMENT_POSTGRES_TESTS === '1' ? describe : describe.skip;
const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
const container = `wfc-cad-replacement-test-${randomUUID()}`;
const [project, version, design, route, section, before, after, stock, replacement, tray] = Array.from({ length: 10 }, () => randomUUID());
const model = (length: number, x: number) => ({ units: 'mm', boundsMm: { min: [x, 0, 0], max: [x + 300, 60, length] } });
const hash = 'a'.repeat(64);
let pool: Pool;
let started = false;

async function part(id: string, brand: string, length: number, x: number) {
  const component = randomUUID(), asset = randomUUID(), metadata = model(length, x);
  await pool.query("INSERT INTO material_components VALUES($1,'straight')", [component]);
  await pool.query('INSERT INTO material_component_cad_assets(id,component_id) VALUES($1,$2)', [asset, component]);
  await pool.query(`INSERT INTO cad_catalog_items(id,project_id,manufacturer,part_number,family,original_filename,source_sha256,
    source_object_key,source_bytes,mesh_object_key,mesh_metadata,conversion_status,material_component_cad_asset_id)
    VALUES($1,$2,$3,'tray','family','stock.step',$4,'fixture',20,'mesh',$5,'ready',$6)`, [id, project, brand, hash, metadata, asset]);
  for (const port of cadPocPortSeeds('stock.step', hash, { componentKind: 'straight', meshMetadata: metadata }))
    await pool.query(`INSERT INTO cad_catalog_ports(id,project_id,catalog_item_id,name,port_type,local_transform)
      VALUES($1,$2,$3,$4,$5,$6)`, [randomUUID(), project, id, port.name, port.portType, port.localTransform]);
}
const replace = (id: string = section, requestedRoute: string = route) => withCadRouteDesignTransaction(project, design, client =>
  replaceCadInstance(client, project, design, id, { catalogItemId: replacement, expectedRevision: 1, expectedRouteId: requestedRoute }));

postgres('replacing a section under the CAD database constraints', () => {
  beforeAll(async () => {
    docker(['run','--rm','--pull','never','-d','--name',container,'-p','127.0.0.1::5432','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16-alpine']);
    started = true;
    pool = new Pool({ host: '127.0.0.1', port: Number(docker(['port',container,'5432/tcp']).split(':').at(-1)), user: 'postgres', database: 'postgres' });
    for (let attempt = 0; ; attempt++) {
      try { await pool.query('SELECT 1'); break; } catch (error) { if (attempt === 99) throw error; await delay(100); }
    }
    await pool.query(`CREATE TABLE projects(id uuid PRIMARY KEY); CREATE TABLE users(id uuid PRIMARY KEY);
      CREATE TABLE model_versions(project_id uuid REFERENCES projects(id) ON DELETE CASCADE,id uuid,state text DEFAULT 'ready',health text DEFAULT 'healthy',UNIQUE(project_id,id));
      CREATE TABLE project_model_selections(project_id uuid REFERENCES projects(id) ON DELETE CASCADE,active_model_version_id uuid);
      CREATE TABLE material_components(id uuid PRIMARY KEY,component_kind text);
      CREATE TABLE material_component_cad_assets(id uuid PRIMARY KEY,component_id uuid REFERENCES material_components(id), active boolean DEFAULT true);
      CREATE TABLE material_tray_cad_assets(id uuid PRIMARY KEY); CREATE TABLE trays(id uuid PRIMARY KEY,project_id uuid REFERENCES projects(id) ON DELETE CASCADE,name text);`);
    await initializeCadDesignSchema(pool); await initializeCadRouteGroupsSchema(pool); await initializeCadRouteTransitionsSchema(pool);
    mocks.connect.mockImplementation(() => pool.connect());
  }, 30000);
  beforeEach(async () => {
    await pool.query('TRUNCATE projects,material_components CASCADE');
    mocks.convert.mockReset();
    await pool.query('INSERT INTO projects VALUES($1)', [project]);
    await pool.query('INSERT INTO model_versions(project_id,id) VALUES($1,$2)', [project, version]);
    await pool.query('INSERT INTO project_model_selections VALUES($1,$2)', [project, version]);
    await pool.query("INSERT INTO cad_designs(id,project_id,model_version_id,name) VALUES($1,$2,$3,'design')", [design, project, version]);
    await part(stock, 'Installed manufacturer', 3000, 0); await part(replacement, 'New manufacturer', 6000, 100);
    // Rotate 180 degrees about Z: a 100 mm local origin change must translate +100 in world X.
    for (const [id, z] of [[before, -3000], [section, 0], [after, 3010]] as const)
      await pool.query(`INSERT INTO cad_design_instances(id,project_id,design_id,catalog_item_id,x_mm,y_mm,z_mm,qx,qy,qz,qw)
        VALUES($1,$2,$3,$4,20,40,$5,0,0,1,0)`, [id, project, design, stock, z]);
    await pool.query("INSERT INTO cad_route_groups(id,project_id,design_id,name,tag,color,purpose) VALUES($1,$2,$3,'route','TEST','#00FF00','Power')", [route, project, design]);
    await pool.query('INSERT INTO cad_route_group_members SELECT $1,$2,$3,id FROM cad_design_instances', [project, design, route]);
    await pool.query(`INSERT INTO cad_design_connections(id,project_id,design_id,source_instance_id,source_catalog_item_id,source_port_id,target_instance_id,target_catalog_item_id,target_port_id)
      SELECT gen_random_uuid(),$1,$2,$3,$4,s.id,$5,$4,t.id FROM cad_catalog_ports s,cad_catalog_ports t
      WHERE s.catalog_item_id=$4 AND t.catalog_item_id=$4 AND s.name='end' AND t.name='start'`, [project, design, before, stock, section]);
    await pool.query(`INSERT INTO cad_route_transition_links(id,project_id,design_id,route_group_id,source_instance_id,source_port_name,target_instance_id,target_port_name)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,'end',$5,'start')`, [project, design, route, section, after]);
  });
  afterAll(async () => { if (pool) await pool.end(); if (started) docker(['rm','-f',container]); });
  it('rebinds the installed section and its physical mate, retaining the transition, membership, length and world frame', async () => {
    const link = (await pool.query('SELECT * FROM cad_design_connections')).rows[0];
    const transition = (await pool.query('SELECT * FROM cad_route_transition_links')).rows[0];
    const neighbors = () => pool.query('SELECT * FROM cad_design_instances WHERE id<>$1 ORDER BY id', [section]).then(r => r.rows);
    const previous = await neighbors();
    // Old project pins can be missing a connector now verified by the catalog.
    await pool.query("DELETE FROM cad_catalog_ports WHERE catalog_item_id=$1 AND name='start'", [replacement]);
    const result = await replace();
    expect(result).toMatchObject({ id: section, revision: 2, catalogItemId: replacement, lengthMm: 3000, positionMm: { x: 120, y: 40, z: 0 } });
    expect(Math.abs(result.rotation.z)).toBeCloseTo(1);
    expect(mocks.convert).toHaveBeenCalledWith(expect.anything(), { lengthMm: 3000 });
    const updatedLink = (await pool.query('SELECT * FROM cad_design_connections')).rows[0];
    expect(updatedLink).toEqual({ ...link, target_catalog_item_id: replacement, target_port_id: expect.any(String) });
    expect(updatedLink.target_port_id).not.toBe(link.target_port_id);
    expect((await pool.query('SELECT * FROM cad_route_transition_links')).rows).toEqual([transition]);
    expect(await neighbors()).toEqual(previous);
    expect((await pool.query('SELECT revision FROM cad_route_groups WHERE id=$1', [route])).rows[0].revision).toBe(2);
    await expect(replace()).rejects.toMatchObject({ code: 'STALE_CAD_INSTANCE' });
  });
  it('rejects invalid stock cutting before updating the section or connections', async () => {
    mocks.convert.mockRejectedValue(new Error('invalid STEP'));
    const snapshot = () => pool.query('SELECT to_jsonb(i) AS i,to_jsonb(c) AS c FROM cad_design_instances i,cad_design_connections c ORDER BY i.id').then(r => r.rows);
    const initial = await snapshot();
    await expect(replace()).rejects.toMatchObject({ code: 'CUT_GEOMETRY_INVALID' });
    expect(await snapshot()).toEqual(initial);
  });
  it('rolls back the catalog change and restores the original connection if rebinding fails', async () => {
    await pool.query(`CREATE FUNCTION reject_test_mate() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture failure during rebind'; END; $$;
      CREATE TRIGGER reject_test_mate BEFORE INSERT ON cad_design_connections FOR EACH ROW EXECUTE FUNCTION reject_test_mate()`);
    const snapshot = () => pool.query(`SELECT to_jsonb(i) AS section,to_jsonb(c) AS mate,d.revision AS design_revision
      FROM cad_design_instances i,cad_design_connections c,cad_designs d WHERE i.id=$1`, [section]).then(r => r.rows);
    try {
      const initial = await snapshot();
      await expect(replace()).rejects.toThrow('fixture failure during rebind');
      expect(await snapshot()).toEqual(initial);
    } finally { await pool.query('DROP TRIGGER reject_test_mate ON cad_design_connections; DROP FUNCTION reject_test_mate()'); }
  });
  it('keeps installed historical revisions readable while refusing retired replacement assets', async () => {
    const activate = (item: string, active: boolean) => pool.query(`UPDATE material_component_cad_assets SET active=$2
      WHERE id=(SELECT material_component_cad_asset_id FROM cad_catalog_items WHERE id=$1)`, [item, active]);
    await activate(stock, false); await activate(replacement, false);
    await expect(replace()).rejects.toMatchObject({ code: 'CAD_REPLACEMENT_UNAVAILABLE' });
    await activate(replacement, true);
    await expect(replace()).resolves.toMatchObject({ id: section, lengthMm: 3000 });
  });
  it('refuses a published member and replaces only its editable revision copy', async () => {
    await pool.query("INSERT INTO trays VALUES($1,$2,'published')", [tray, project]);
    await pool.query("UPDATE cad_route_groups SET status='published',publication='{}',project_tray_id=$1 WHERE id=$2", [tray, route]);
    await expect(replace()).rejects.toMatchObject({ code: 'CAD_ROUTE_PUBLISHED' });
    const draft = await withCadRouteDesignTransaction(project, design, client => startCadRouteRevision(client, project, design, route, 1, null));
    const clone = (await pool.query('SELECT instance_id FROM cad_route_revision_instances WHERE original_instance_id=$1 AND route_group_id=$2', [section, draft.id])).rows[0].instance_id;
    await expect(replace(clone, draft.id)).resolves.toMatchObject({ id: clone, catalogItemId: replacement, lengthMm: 3000 });
    expect((await pool.query('SELECT catalog_item_id,revision FROM cad_design_instances WHERE id=$1', [section])).rows[0]).toEqual({ catalog_item_id: stock, revision: 1 });
    const detached = (await pool.query('SELECT instance_id FROM cad_route_revision_instances WHERE original_instance_id=$1 AND route_group_id=$2', [before, draft.id])).rows[0].instance_id;
    await pool.query('DELETE FROM cad_route_group_members WHERE instance_id=$1', [detached]);
    await expect(replace(detached, draft.id)).rejects.toMatchObject({ code: 'CAD_REVISION_SECTION_DETACHED' });
  });
});
