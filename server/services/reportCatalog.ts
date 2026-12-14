import type { Pool, PoolClient } from 'pg';
import {
  definitions,
  type Catalog,
  type Override,
  resolverRevision,
} from '../../shared/reportVariables.js';

const schema = `
CREATE TABLE IF NOT EXISTS variable_catalog_versions(
  version integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  base integer REFERENCES variable_catalog_versions(version),
  revision integer NOT NULL DEFAULT 1,
  owner_id uuid, published_at timestamptz, active boolean NOT NULL DEFAULT false,
  resolver_revision integer NOT NULL, changes jsonb NOT NULL,
  CHECK (NOT active OR published_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_catalog ON variable_catalog_versions(active) WHERE active;
CREATE TABLE IF NOT EXISTS variable_template_usage(
  version_id integer NOT NULL REFERENCES variable_catalog_versions(version),
  file_hash text NOT NULL, tokens text[] NOT NULL,
  PRIMARY KEY(version_id,file_hash)
);
CREATE TABLE IF NOT EXISTS variable_definitions(
  version_id integer NOT NULL REFERENCES variable_catalog_versions(version),
  variable_id text NOT NULL, definition jsonb NOT NULL,
  PRIMARY KEY(version_id,variable_id)
);
CREATE TABLE IF NOT EXISTS variable_tokens(
  version_id integer NOT NULL, variable_id text NOT NULL, token text NOT NULL, is_primary boolean NOT NULL,
  FOREIGN KEY(version_id,variable_id) REFERENCES variable_definitions ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS unique_catalog_token ON variable_tokens(version_id,upper(token));
CREATE UNIQUE INDEX IF NOT EXISTS unique_primary_token ON variable_tokens(version_id,variable_id) WHERE is_primary;
CREATE TABLE IF NOT EXISTS variable_audit(
  version_id integer NOT NULL REFERENCES variable_catalog_versions(version),
  revision integer NOT NULL, actor_id uuid, reason text NOT NULL, changes jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(version_id,revision)
);
`;

export async function catalogTransaction<T>(pool: Pool, run: (client: PoolClient) => Promise<T>) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT pg_advisory_xact_lock(hashtext('report-catalog-v1'))");
    const result = await run(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

export async function storeDefinitions(c: PoolClient, version: number, changes: Override[]) {
  const rows = definitions(changes);
  await c.query('DELETE FROM variable_definitions WHERE version_id=$1', [version]);
  await c.query(
    `INSERT INTO variable_definitions SELECT $1,d->>'id',d FROM jsonb_array_elements($2::jsonb) d`,
    [version, JSON.stringify(rows)],
  );
  await c.query(
    `INSERT INTO variable_tokens
    SELECT version_id,variable_id,definition->>'token',true FROM variable_definitions WHERE version_id=$1
    UNION ALL SELECT version_id,variable_id,alias,false FROM variable_definitions,
    LATERAL jsonb_array_elements_text(definition->'aliases') alias WHERE version_id=$1`,
    [version],
  );
}

export async function initializeReportCatalog(pool: Pool) {
  await catalogTransaction(pool, async (c) => {
    await c.query(schema);
    const current = (await c.query('SELECT * FROM variable_catalog_versions WHERE active')).rows[0];
    if (current?.resolver_revision === resolverRevision) return;
    if (current?.resolver_revision > resolverRevision)
      throw new Error('Unsupported report catalog revision.');
    const changes = current?.changes ?? [];
    await c.query('UPDATE variable_catalog_versions SET active=false WHERE active');
    const {
      rows: [row],
    } = await c.query<Catalog>(
      `INSERT INTO variable_catalog_versions(base,published_at,active,resolver_revision,changes)
      VALUES($1,now(),true,$2,$3) RETURNING version`,
      [current?.version ?? null, resolverRevision, JSON.stringify(changes)],
    );
    await storeDefinitions(c, row.version, changes);
    await c.query(
      "INSERT INTO variable_audit(version_id,revision,reason,changes) VALUES($1,1,'System definitions',$2)",
      [row.version, JSON.stringify(changes)],
    );
  });
}

export async function activeCatalog(c: Pool | PoolClient) {
  const {
    rows: [catalog],
  } = await c.query<Catalog>(
    'SELECT version,revision,base,changes FROM variable_catalog_versions WHERE active',
  );
  return catalog;
}
