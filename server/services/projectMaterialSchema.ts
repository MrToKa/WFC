import type { PoolClient } from 'pg';

const applyMaterialFoundations = async (client: Pick<PoolClient, 'query'>): Promise<void> => {
  await client.query(`
    ALTER TABLE cable_types ADD COLUMN material_snapshot JSONB;
    ALTER TABLE cable_type_default_materials
      ADD COLUMN current_material_id UUID REFERENCES material_cable_installation_materials(id) ON DELETE SET NULL,
      ADD COLUMN material_snapshot JSONB,
      ADD COLUMN inherited_override BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE cable_materials
      ADD COLUMN current_material_id UUID REFERENCES material_cable_installation_materials(id) ON DELETE SET NULL,
      ADD COLUMN material_snapshot JSONB,
      ADD COLUMN origin_kind TEXT CHECK (origin_kind IN ('catalog-inherited', 'project-added', 'cable-added')),
      ADD COLUMN inherited_override BOOLEAN NOT NULL DEFAULT FALSE;
  `);
  // Unknown legacy identity/snapshot/origin remains unknown. Never fill historical
  // copied attributes by reading today's catalog or guessing from display names.
  await client.query(`
    UPDATE cable_materials SET origin_kind = 'cable-added' WHERE source = 'manual';
    UPDATE cable_materials cm SET origin_kind = CASE
      WHEN dm.source_kind = 'manual' THEN 'project-added'
      WHEN dm.source_kind = 'standard-material' THEN 'catalog-inherited'
      ELSE NULL END,
      inherited_override = cm.name IS DISTINCT FROM dm.name
        OR cm.quantity IS DISTINCT FROM dm.quantity OR cm.unit IS DISTINCT FROM dm.unit
        OR cm.remarks IS DISTINCT FROM dm.remarks
    FROM cable_type_default_materials dm
    WHERE cm.source = 'default' AND cm.cable_type_default_material_id = dm.id;
  `);
  await client.query(`
    CREATE TABLE mutation_revisions (
      resource_type TEXT NOT NULL, resource_id UUID NOT NULL,
      revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
      PRIMARY KEY (resource_type, resource_id)
    );
    CREATE TABLE mutation_receipts (
      actor_id UUID NOT NULL, resource_type TEXT NOT NULL, resource_id UUID NOT NULL,
      idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL, result JSONB NOT NULL,
      revision BIGINT NOT NULL CHECK (revision >= 0), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (actor_id, resource_type, resource_id, idempotency_key)
    );
    CREATE TABLE mutation_history (
      resource_type TEXT NOT NULL, resource_id UUID NOT NULL,
      revision BIGINT NOT NULL CHECK (revision >= 0), actor_id UUID NOT NULL,
      snapshot JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (resource_type, resource_id, revision)
    );
  `);
};


const applyTraySupportSnapshots = async (client: Pick<PoolClient, 'query'>): Promise<void> => {
  // Existing physical values remain unchanged. Today's catalog cannot supply a
  // trustworthy historical snapshot for a legacy project, so no backfill runs.
  await client.query(`
    ALTER TABLE trays ADD COLUMN material_snapshot JSONB;
    ALTER TABLE project_support_distances ADD COLUMN support_snapshot JSONB;
  `);
};

export async function initializeProjectMaterialSnapshots(pool: import('pg').Pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('wfc:material-snapshots-v1'))");
    const { rows } = await client.query(
      "SELECT to_regclass('mutation_revisions') AS ledger",
    );
    if (!rows[0].ledger) {
      await applyMaterialFoundations(client);
      await applyTraySupportSnapshots(client);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
