// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { createCapacityCatalog, readFullCapacityCatalog } from './capacityCatalog.js';

const databaseUrl = process.env.WFC_CAPACITY_CATALOG_TEST_DATABASE_URL;
describe.skipIf(!databaseUrl)('capacity catalog PostgreSQL snapshots', () => {
  it('matches full reads through membership, ordering, type and control changes, concurrent views and rollback', async () => {
    const url = new URL(databaseUrl!);
    if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/wfc_capacity_catalog_test')
      throw new Error('Use a disposable local wfc_capacity_catalog_test database.');
    const pool = new Pool({ connectionString: databaseUrl });
    const writer = await pool.connect(), reader = await pool.connect();
    const schema = 'catalog_' + randomUUID().replaceAll('-', '');
    const [project, other, type, cable, tray, second] = Array.from({length: 6}, () => randomUUID());
    const cache = createCapacityCatalog();
    const compare = async (client = writer, projectId = project) => {
      const observed = await cache.read(client, projectId);
      expect(observed).toEqual(await readFullCapacityCatalog(client, projectId));
      return observed;
    };
    try {
      await writer.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema},pg_catalog;`);
      await reader.query(`SET search_path TO ${schema},pg_catalog;`);
      await writer.query(`CREATE TABLE cables (id uuid PRIMARY KEY, project_id uuid, cable_type_id uuid, cable_id int,
        cable_write_revision bigint, routing text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
        CREATE TABLE cable_types (id uuid PRIMARY KEY,project_id uuid,name text,purpose text,diameter_mm numeric,weight_kg_per_m numeric);
        CREATE TABLE pf_cable_routing_controls (project_id uuid,cable_id uuid,revision bigint,manual_protected boolean,
          execution_locked boolean,manual_routing text,execution_routing text,PRIMARY KEY(project_id,cable_id));
        CREATE TABLE trays (id uuid PRIMARY KEY,project_id uuid,name text,change_log jsonb,width_mm numeric,
          created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());`);
      await writer.query("INSERT INTO cable_types VALUES($1,$2,'A','Control',27.50,0.001)", [type, project]);
      await writer.query("INSERT INTO cables (id,project_id,cable_type_id,cable_id,cable_write_revision,routing) VALUES($1,$2,$3,1,1,'/A'),($4,$2,$3,2,1,'/B')", [cable, project, type, second]);
      await writer.query("INSERT INTO trays (id,project_id,name,change_log,width_mm) VALUES($1,$2,'Z','[]',25.50)", [tray, project]);
      const cold = await compare();
      const hot = await compare();
      expect(hot.cables[0]).toBe(cold.cables[0]);
      expect(hot.trayRows[0]).toBe(cold.trayRows[0]);
      await writer.query("UPDATE cable_types SET diameter_mm=1.25");
      const retyped = await compare();
      expect(retyped.cables[0].diameterMm).toBe(1.25);
      expect(retyped.cables[0]).not.toBe(hot.cables[0]);
      await writer.query("INSERT INTO pf_cable_routing_controls VALUES($1,$2,42,true,false,'/C',null)", [project,cable]);
      expect((await compare()).cableRows[0].effective_routing).toBe('/C');
      await writer.query("UPDATE cables SET cable_id=0 WHERE id=$1", [second]);
      expect((await compare()).cables[0].id).toBe(second);

      await writer.query('BEGIN');
      await writer.query("UPDATE trays SET name='uncommitted'");
      expect((await compare()).trays[0].name).toBe('uncommitted');
      await writer.query("UPDATE trays SET name='updated twice in one transaction'");
      expect((await compare()).trays[0].name).toBe('updated twice in one transaction');
      expect((await compare(reader)).trays[0].name).toBe('Z');
      await compare(writer); // Leave an uncommitted observation in the cache.
      await writer.query('ROLLBACK');
      expect((await compare()).trays[0].name).toBe('Z');
      await writer.query('DELETE FROM pf_cable_routing_controls');
      expect((await compare()).cableRows[1].effective_routing).toBe('/A');
      await writer.query('DELETE FROM cables WHERE id=$1', [cable]);
      expect((await compare()).cables).toHaveLength(1);
      expect((await compare(reader, other)).trays).toHaveLength(0);
      expect((await compare()).trays).toHaveLength(1);
      await writer.query("UPDATE trays SET change_log=jsonb_build_array(repeat('a',9*1024*1024)) WHERE id=$1", [tray]);
      const withHistory = await cache.read(reader, project);
      expect(withHistory.trayRows[0].change_log?.[0]).toHaveLength(9*1024*1024);
      const afterLargeHistory = await cache.read(reader, project);
      expect(afterLargeHistory.trays[0]).not.toBe(withHistory.trays[0]);
      expect(afterLargeHistory.cables[0]).not.toBe(withHistory.cables[0]);
      // The raw extra row is used to report overflow; it becomes a normal mapped row
      // if an earlier tray leaves the project between two reads.
      await writer.query(`INSERT INTO trays (id,project_id,name)
        SELECT md5(i::text)::uuid,$1,'T'||lpad(i::text,6,'0') FROM generate_series(0,100001) i`, [other]);
      const overflow = await cache.read(reader, other);
      expect(overflow.trayRows).toHaveLength(100001);
      expect(overflow.trayRows.at(-1)?.name).toBe('T100000');
      expect(overflow.trays).toHaveLength(100000);
      expect(overflow.trays.at(-1)?.name).toBe('T099999');
      await writer.query("DELETE FROM trays WHERE project_id=$1 AND name IN ('T000000','T000001')", [other]);
      const underLimit = await cache.read(reader, other);
      expect(underLimit.trayRows).toHaveLength(100000);
      expect(underLimit.trays.at(-2)?.name).toBe('T100000');
      expect(underLimit.trays.at(-1)?.name).toBe('T100001');
    } finally {
      await writer.query('ROLLBACK');
      await writer.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      writer.release(); reader.release(); await pool.end();
    }
  }, 60000);
});
