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
  ALTER TABLE equipment_suppliers ADD COLUMN IF NOT EXISTS own BOOLEAN NOT NULL DEFAULT FALSE;
  CREATE UNIQUE INDEX IF NOT EXISTS equipment_one_own_supplier ON equipment_suppliers(project_id) WHERE own;
  ALTER TABLE equipment_items ADD COLUMN IF NOT EXISTS mounted_on_equipment_id UUID
    CHECK (mounted_on_equipment_id <> id);
  DO $$ BEGIN
    IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='equipment_items'::regclass AND conname='equipment_support_fk') THEN
      ALTER TABLE equipment_items ADD CONSTRAINT equipment_support_fk
        FOREIGN KEY(project_id,mounted_on_equipment_id) REFERENCES equipment_items(project_id,id);
    END IF;
  END $$;
  CREATE INDEX IF NOT EXISTS equipment_by_support ON equipment_items(project_id,mounted_on_equipment_id)
    WHERE mounted_on_equipment_id IS NOT NULL;
  ALTER TABLE equipment_items ADD COLUMN IF NOT EXISTS installed_date DATE;
  ALTER TABLE equipment_items ADD COLUMN IF NOT EXISTS installed_by TEXT NOT NULL DEFAULT 'Others';
  ALTER TABLE equipment_items DROP CONSTRAINT IF EXISTS equipment_items_installed_by_check;
  ALTER TABLE equipment_items ALTER COLUMN supplier_id DROP NOT NULL;
  ALTER TABLE equipment_items ADD COLUMN IF NOT EXISTS supplier_name TEXT;
  CREATE TABLE IF NOT EXISTS equipment_process_points (
    project_id UUID NOT NULL, item_id UUID NOT NULL, id UUID NOT NULL,
    code_key TEXT NOT NULL, position INTEGER NOT NULL, version INTEGER NOT NULL CHECK(version>0),
    installed_date DATE, details JSONB NOT NULL,
    PRIMARY KEY(project_id,id), UNIQUE(project_id,item_id,code_key),
    FOREIGN KEY(project_id,item_id) REFERENCES equipment_items(project_id,id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS equipment_assemblies (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id UUID NOT NULL, category TEXT NOT NULL, code TEXT NOT NULL, code_key TEXT NOT NULL,
    PRIMARY KEY(project_id,id), UNIQUE(project_id,category,code_key)
  );
  CREATE TABLE IF NOT EXISTS equipment_assembly_members (
    project_id UUID NOT NULL, item_id UUID NOT NULL, assembly_id UUID NOT NULL,
    valid_from DATE NOT NULL, valid_until DATE CHECK(valid_until>=valid_from),
    operation_id UUID NOT NULL,
    PRIMARY KEY(project_id,item_id,operation_id),
    FOREIGN KEY(project_id,item_id) REFERENCES equipment_items(project_id,id) ON DELETE CASCADE,
    FOREIGN KEY(project_id,assembly_id) REFERENCES equipment_assemblies(project_id,id) ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS equipment_current_membership
    ON equipment_assembly_members(project_id,item_id) WHERE valid_until IS NULL;
  CREATE TABLE IF NOT EXISTS equipment_field_definitions (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    category TEXT NOT NULL, version INTEGER NOT NULL, fields JSONB NOT NULL,
    actor_id UUID NOT NULL, actor_name TEXT NOT NULL, changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(project_id,category,version)
  );
  CREATE TABLE IF NOT EXISTS equipment_field_values (
    project_id UUID NOT NULL,item_id UUID NOT NULL,field_id UUID NOT NULL,value TEXT NOT NULL,
    PRIMARY KEY(project_id,item_id,field_id),
    FOREIGN KEY(project_id,item_id) REFERENCES equipment_items(project_id,id) ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS equipment_cable_identity ON cables(project_id,id);
  CREATE TABLE IF NOT EXISTS equipment_model_links (
    project_id UUID NOT NULL,component_id UUID NOT NULL,item_id UUID,model_id UUID NOT NULL,
    revision TEXT NOT NULL,objects JSONB NOT NULL,verified BOOLEAN NOT NULL,review BOOLEAN NOT NULL,
    actor_id UUID NOT NULL,actor TEXT NOT NULL,at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    id BIGSERIAL PRIMARY KEY,
    FOREIGN KEY(project_id,component_id) REFERENCES equipment_components(project_id,id) ON DELETE CASCADE,
    FOREIGN KEY(project_id,item_id) REFERENCES equipment_items(project_id,id) ON DELETE CASCADE,
    FOREIGN KEY(project_id,model_id) REFERENCES model_versions(project_id,id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS equipment_model_lookup ON equipment_model_links(project_id,component_id,item_id,id DESC);
  CREATE TABLE IF NOT EXISTS equipment_locations (
    project_id UUID NOT NULL,item_id UUID NOT NULL,location_id UUID NOT NULL,
    PRIMARY KEY(project_id,item_id,location_id),
    FOREIGN KEY(project_id,item_id) REFERENCES equipment_items(project_id,id) ON DELETE CASCADE,
    FOREIGN KEY(project_id,location_id) REFERENCES pf_locations(project_id,id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS equipment_cable_links (
    project_id UUID NOT NULL,item_id UUID NOT NULL,cable_id UUID NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('From','To','Related')), basis TEXT NOT NULL,
    PRIMARY KEY(project_id,cable_id,role,item_id),
    FOREIGN KEY(project_id,item_id) REFERENCES equipment_items(project_id,id) ON DELETE CASCADE,
    FOREIGN KEY(project_id,cable_id) REFERENCES cables(project_id,id) ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS equipment_single_end ON equipment_cable_links(project_id,cable_id,role) WHERE role<>'Related';
  CREATE INDEX IF NOT EXISTS equipment_links_by_item ON equipment_cable_links(project_id,item_id);
  CREATE TABLE IF NOT EXISTS equipment_link_history (
    project_id UUID NOT NULL,item_id UUID NOT NULL,operation_id UUID NOT NULL,
    actor_id UUID NOT NULL,actor TEXT NOT NULL,at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),action TEXT NOT NULL,
    PRIMARY KEY(project_id,item_id,operation_id),
    FOREIGN KEY(project_id,item_id) REFERENCES equipment_items(project_id,id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS equipment_list_revisions (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id UUID NOT NULL, category TEXT NOT NULL CHECK(category IN ('instruments','consumers')),
    sequence BIGSERIAL, code_key TEXT NOT NULL, metadata JSONB NOT NULL, config JSONB NOT NULL,
    archived UUID[] NOT NULL, actor_id UUID NOT NULL, token TEXT NOT NULL,
    PRIMARY KEY(project_id,id), UNIQUE(project_id,category,code_key), UNIQUE(project_id,actor_id,token)
  );
  CREATE TABLE IF NOT EXISTS equipment_list_revision_items (
    project_id UUID NOT NULL,revision_id UUID NOT NULL,item_id UUID NOT NULL,
    version INTEGER NOT NULL,snapshot JSONB NOT NULL,
    PRIMARY KEY(project_id,revision_id,item_id),
    FOREIGN KEY(project_id,revision_id) REFERENCES equipment_list_revisions(project_id,id) ON DELETE CASCADE,
    FOREIGN KEY(project_id,item_id,version) REFERENCES equipment_item_versions(project_id,item_id,version) ON DELETE CASCADE
  );
  CREATE UNIQUE INDEX IF NOT EXISTS equipment_project_files_key ON project_files(project_id,id);
  CREATE TABLE IF NOT EXISTS equipment_documents (
    id UUID PRIMARY KEY,project_id UUID NOT NULL,item_id UUID NOT NULL,
    template_id UUID REFERENCES template_files(id),project_file_id UUID,
    fixed_key TEXT, document_type TEXT NOT NULL,sheet TEXT NOT NULL,revision TEXT NOT NULL,note TEXT NOT NULL,
    operation_id UUID NOT NULL,actor_id UUID NOT NULL,assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (num_nonnulls(template_id,project_file_id)=1),
    FOREIGN KEY(project_id,item_id) REFERENCES equipment_items(project_id,id) ON DELETE CASCADE,
    FOREIGN KEY(project_id,project_file_id) REFERENCES project_files(project_id,id) DEFERRABLE INITIALLY DEFERRED
  );
  CREATE UNIQUE INDEX IF NOT EXISTS equipment_documents_unique ON equipment_documents(project_id,item_id,coalesce(template_id,project_file_id),coalesce(fixed_key,''),document_type,sheet);
  CREATE INDEX IF NOT EXISTS equipment_documents_global ON equipment_documents(template_id);
  CREATE INDEX IF NOT EXISTS equipment_documents_local ON equipment_documents(project_file_id);
  CREATE TABLE IF NOT EXISTS equipment_document_changes (
    id BIGSERIAL PRIMARY KEY,project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    operation_id UUID NOT NULL,actor_id UUID NOT NULL,changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    action TEXT NOT NULL,assignment JSONB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS equipment_import_receipts (
    project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    actor_id UUID NOT NULL, token TEXT NOT NULL, operation_id UUID NOT NULL,
    result JSONB NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(project_id,actor_id,token)
  );
  CREATE INDEX IF NOT EXISTS equipment_import_by_operation ON equipment_import_receipts(project_id,operation_id);
`;

export async function initializeEquipmentSchema(pool: Pool): Promise<void> {
  await pool.query(EQUIPMENT_SCHEMA_SQL);
}
