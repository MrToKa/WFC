import type { Pool } from 'pg';

export const EQUIPMENT_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS equipment_suppliers (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
    name_key TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, name_key)
  );
  CREATE TABLE IF NOT EXISTS equipment_supplier_changes (
    operation_id UUID PRIMARY KEY,
    project_id UUID NOT NULL,
    supplier_id UUID NOT NULL,
    actor_id UUID NOT NULL,
    actor_name TEXT NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    previous JSONB,
    current_value JSONB NOT NULL,
    FOREIGN KEY (project_id, supplier_id) REFERENCES equipment_suppliers(project_id, id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS equipment_components (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    tag_key TEXT NOT NULL,
    PRIMARY KEY (project_id, id),
    UNIQUE (project_id, tag_key)
  );
  CREATE TABLE IF NOT EXISTS equipment_counters (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    last_number INTEGER NOT NULL CHECK (last_number > 0),
    PRIMARY KEY (project_id, category)
  );
  CREATE TABLE IF NOT EXISTS equipment_items (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    component_id UUID NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('panels','instruments','consumers','buttons','others')),
    number INTEGER NOT NULL CHECK (number > 0),
    tag TEXT NOT NULL CHECK (tag <> ''),
    order_no TEXT NOT NULL CHECK (order_no <> ''),
    order_key TEXT NOT NULL,
    element TEXT,
    element_key TEXT NOT NULL,
    supplier_id UUID NOT NULL,
    attributes JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(attributes) = 'object'),
    archived BOOLEAN NOT NULL DEFAULT FALSE,
    version INTEGER NOT NULL CHECK (version > 0),
    PRIMARY KEY (project_id, id),
    FOREIGN KEY (project_id, component_id) REFERENCES equipment_components(project_id,id),
    FOREIGN KEY (project_id, supplier_id) REFERENCES equipment_suppliers(project_id,id),
    UNIQUE (project_id, category, number),
    -- Two confirmed peers may exchange codes in a single transaction.
    active_element TEXT GENERATED ALWAYS AS (CASE WHEN NOT archived THEN element_key END) STORED,
    UNIQUE (project_id, component_id, order_key, active_element) DEFERRABLE INITIALLY DEFERRED
  );
  CREATE INDEX IF NOT EXISTS equipment_items_supplier ON equipment_items(project_id, supplier_id);
  CREATE INDEX IF NOT EXISTS equipment_items_order ON equipment_items(project_id, order_key);
  -- An immutable version is also the single change-log entry for that edit.
  CREATE TABLE IF NOT EXISTS equipment_item_versions (
    project_id UUID NOT NULL,
    item_id UUID NOT NULL,
    version INTEGER NOT NULL,
    operation_id UUID NOT NULL,
    actor_id UUID NOT NULL,
    actor_name TEXT NOT NULL,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    previous JSONB,
    snapshot JSONB NOT NULL,
    PRIMARY KEY (project_id, item_id, version),
    FOREIGN KEY (project_id, item_id) REFERENCES equipment_items(project_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS equipment_versions_by_time
    ON equipment_item_versions(project_id, changed_at DESC);
  CREATE TABLE IF NOT EXISTS equipment_element_confirmations (
    project_id UUID NOT NULL,
    item_id UUID NOT NULL,
    version INTEGER NOT NULL,
    operation_id UUID NOT NULL,
    actor_id UUID NOT NULL,
    confirmed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (project_id, operation_id, item_id),
    FOREIGN KEY (project_id, item_id, version)
      REFERENCES equipment_item_versions(project_id, item_id, version) ON DELETE CASCADE
  );
`;

export async function initializeEquipmentSchema(pool: Pool): Promise<void> {
  await pool.query(EQUIPMENT_SCHEMA_SQL);
}
