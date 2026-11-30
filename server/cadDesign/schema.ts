import type { Pool } from 'pg';
import { STRAIGHT_SOURCES } from '../../shared/cadStraightSources.js';
import { FITTING_SOURCES } from '../../shared/cadFittingSources.js';
import { cadPocPortSeeds } from './pocPortSeed.js';

const sqlLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;

/**
 * Additive CAD tables. The original model registry, model resources and WFC project
 * records remain untouched. Called after initializeModelRegistry(), when
 * model_versions and project_model_selections already exist.
 */
export async function initializeCadDesignSchema(pool: Pool): Promise<void> {
  const verifiedSources = STRAIGHT_SOURCES.map(source =>
    `(${sqlLiteral(source.filename.toUpperCase())},${sqlLiteral(source.sha256)})`,
  ).join(',\n');
  const portSources = [
    ...STRAIGHT_SOURCES.map(source => ({ ...source, fitting: false })),
    ...FITTING_SOURCES.map(source => ({ ...source, fitting: true })),
  ];
  const verifiedPorts = portSources.flatMap(source =>
    cadPocPortSeeds(source.filename, source.sha256).map(port =>
      `(${sqlLiteral(source.filename.toUpperCase())},${sqlLiteral(source.sha256)},${sqlLiteral(port.name)},${sqlLiteral(port.portType)},${sqlLiteral(JSON.stringify(port.localTransform))}::jsonb,${source.fitting})`,
    ),
  ).join(',\n');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS cad_catalog_items (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      manufacturer TEXT NOT NULL CHECK (length(trim(manufacturer)) BETWEEN 1 AND 200),
      part_number TEXT NOT NULL CHECK (length(trim(part_number)) BETWEEN 1 AND 200),
      family TEXT NOT NULL CHECK (length(trim(family)) BETWEEN 1 AND 240),
      original_filename TEXT NOT NULL,
      source_sha256 TEXT NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
      source_object_key TEXT NOT NULL,
      source_bytes BIGINT NOT NULL CHECK (source_bytes BETWEEN 1 AND 52428800),
      mesh_object_key TEXT,
      mesh_metadata JSONB,
      conversion_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (conversion_status IN ('pending', 'ready', 'failed')),
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      material_tray_cad_asset_id UUID REFERENCES material_tray_cad_assets(id) ON DELETE RESTRICT,
      material_component_cad_asset_id UUID REFERENCES material_component_cad_assets(id) ON DELETE RESTRICT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (conversion_status <> 'ready' OR (mesh_object_key IS NOT NULL AND mesh_metadata IS NOT NULL)),
      UNIQUE (project_id, id)
    );

    -- CREATE TABLE IF NOT EXISTS does not migrate an existing PoC database.
    -- Install columns before indexes, preserving all old project instances.
    ALTER TABLE cad_catalog_items ADD COLUMN IF NOT EXISTS material_tray_cad_asset_id
      UUID REFERENCES material_tray_cad_assets(id) ON DELETE RESTRICT;
    ALTER TABLE cad_catalog_items ADD COLUMN IF NOT EXISTS material_component_cad_asset_id
      UUID REFERENCES material_component_cad_assets(id) ON DELETE RESTRICT;
    ALTER TABLE cad_catalog_items DROP CONSTRAINT IF EXISTS cad_catalog_items_manufacturer_check;
    ALTER TABLE cad_catalog_items ADD CONSTRAINT cad_catalog_items_manufacturer_check
      CHECK (length(trim(manufacturer)) BETWEEN 1 AND 200);
    ALTER TABLE cad_catalog_items DROP CONSTRAINT IF EXISTS cad_catalog_items_part_number_check;
    ALTER TABLE cad_catalog_items ADD CONSTRAINT cad_catalog_items_part_number_check
      CHECK (length(trim(part_number)) BETWEEN 1 AND 200);
    ALTER TABLE cad_catalog_items DROP CONSTRAINT IF EXISTS cad_catalog_items_family_check;
    ALTER TABLE cad_catalog_items ADD CONSTRAINT cad_catalog_items_family_check
      CHECK (length(trim(family)) BETWEEN 1 AND 240);
    UPDATE cad_catalog_items c SET material_component_cad_asset_id=c.material_tray_cad_asset_id
      WHERE c.material_component_cad_asset_id IS NULL AND c.material_tray_cad_asset_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM material_component_cad_assets a WHERE a.id=c.material_tray_cad_asset_id);

    -- Distinct SKUs may intentionally share CAD bytes. Global revision references
    -- also share source keys between projects; byte identity is not SKU identity.
    ALTER TABLE cad_catalog_items DROP CONSTRAINT IF EXISTS cad_catalog_items_source_object_key_key;
    ALTER TABLE cad_catalog_items DROP CONSTRAINT IF EXISTS cad_catalog_items_project_id_source_sha256_key;
    CREATE UNIQUE INDEX IF NOT EXISTS cad_catalog_legacy_project_source
      ON cad_catalog_items(project_id,source_sha256) WHERE material_component_cad_asset_id IS NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS cad_catalog_project_material_asset
      ON cad_catalog_items(project_id,material_tray_cad_asset_id)
      WHERE material_tray_cad_asset_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS cad_catalog_project_component_asset
      ON cad_catalog_items(project_id,material_component_cad_asset_id)
      WHERE material_component_cad_asset_id IS NOT NULL;

    -- A pin can never be retargeted to a newer product revision. New revisions
    -- create new references and placements; existing designs retain their source.
    CREATE OR REPLACE FUNCTION cad_keep_catalog_reference_immutable() RETURNS TRIGGER
    LANGUAGE plpgsql AS $cad$
    BEGIN
      IF OLD.material_component_cad_asset_id IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'A Materials CAD revision reference is immutable' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END;
    $cad$;
    DROP TRIGGER IF EXISTS cad_catalog_immutable_reference ON cad_catalog_items;
    CREATE TRIGGER cad_catalog_immutable_reference BEFORE UPDATE ON cad_catalog_items
      FOR EACH ROW EXECUTE FUNCTION cad_keep_catalog_reference_immutable();

    CREATE TABLE IF NOT EXISTS cad_designs (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      model_version_id UUID NOT NULL,
      name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 160),
      status TEXT NOT NULL DEFAULT 'proposed'
        CHECK (status IN ('proposed','approved','archived')),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (project_id, model_version_id),
      UNIQUE (project_id, id),
      FOREIGN KEY (project_id, model_version_id)
        REFERENCES model_versions(project_id, id)
    );

    CREATE TABLE IF NOT EXISTS cad_design_instances (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL,
      design_id UUID NOT NULL,
      catalog_item_id UUID NOT NULL,
      x_mm DOUBLE PRECISION NOT NULL CHECK (x_mm BETWEEN -1000000000 AND 1000000000),
      y_mm DOUBLE PRECISION NOT NULL CHECK (y_mm BETWEEN -1000000000 AND 1000000000),
      z_mm DOUBLE PRECISION NOT NULL CHECK (z_mm BETWEEN -1000000000 AND 1000000000),
      qx DOUBLE PRECISION NOT NULL CHECK (qx BETWEEN -1 AND 1),
      qy DOUBLE PRECISION NOT NULL CHECK (qy BETWEEN -1 AND 1),
      qz DOUBLE PRECISION NOT NULL CHECK (qz BETWEEN -1 AND 1),
      qw DOUBLE PRECISION NOT NULL CHECK (qw BETWEEN -1 AND 1),
      cut_length_mm DOUBLE PRECISION CHECK (cut_length_mm BETWEEN 1 AND 1000000000),
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (project_id, id),
      UNIQUE (project_id, design_id, id, catalog_item_id),
      FOREIGN KEY (project_id, design_id) REFERENCES cad_designs(project_id, id) ON DELETE CASCADE,
      FOREIGN KEY (project_id, catalog_item_id) REFERENCES cad_catalog_items(project_id, id),
      CONSTRAINT cad_unit_quaternion CHECK (
        qx*qx + qy*qy + qz*qz + qw*qw BETWEEN 0.999999 AND 1.000001
      )
    );

    ALTER TABLE cad_design_instances ADD COLUMN IF NOT EXISTS cut_length_mm
      DOUBLE PRECISION CHECK (cut_length_mm BETWEEN 1 AND 1000000000);

    ALTER TABLE cad_design_instances DROP CONSTRAINT IF EXISTS cad_design_instances_cut_length_mm_check;
    ALTER TABLE cad_design_instances ADD CONSTRAINT cad_design_instances_cut_length_mm_check
      CHECK (cut_length_mm BETWEEN 1 AND 1000000000);

    -- Conversion metadata belongs to the immutable pinned source. Invalid metadata
    -- yields no cutting capability, including malformed JSON and nonfinite numbers.
    CREATE OR REPLACE FUNCTION cad_straight_stock_length(metadata JSONB) RETURNS DOUBLE PRECISION
    LANGUAGE plpgsql IMMUTABLE AS $cad$
    DECLARE lo DOUBLE PRECISION[]; hi DOUBLE PRECISION[]; axis INTEGER;
    BEGIN
      IF metadata->>'units' IS DISTINCT FROM 'mm'
        OR jsonb_typeof(metadata->'boundsMm'->'min') IS DISTINCT FROM 'array'
        OR jsonb_typeof(metadata->'boundsMm'->'max') IS DISTINCT FROM 'array'
        OR jsonb_array_length(metadata->'boundsMm'->'min')<>3
        OR jsonb_array_length(metadata->'boundsMm'->'max')<>3 THEN RETURN NULL; END IF;
      FOR axis IN 0..2 LOOP
        IF jsonb_typeof(metadata->'boundsMm'->'min'->axis) IS DISTINCT FROM 'number'
          OR jsonb_typeof(metadata->'boundsMm'->'max'->axis) IS DISTINCT FROM 'number' THEN RETURN NULL; END IF;
        lo[axis+1]:=(metadata->'boundsMm'->'min'->>axis)::DOUBLE PRECISION;
        hi[axis+1]:=(metadata->'boundsMm'->'max'->>axis)::DOUBLE PRECISION;
        IF NOT (lo[axis+1] BETWEEN -1000000000 AND 1000000000)
          OR NOT (hi[axis+1] BETWEEN -1000000000 AND 1000000000)
          OR hi[axis+1]<=lo[axis+1] THEN RETURN NULL; END IF;
      END LOOP;
      IF abs(lo[3])>0.001 OR hi[3]<1 THEN RETURN NULL; END IF;
      RETURN hi[3];
    EXCEPTION WHEN OTHERS THEN RETURN NULL;
    END;
    $cad$;

    -- A cut is a proposal parameter, never a mutation of the manufacturer asset.
    CREATE OR REPLACE FUNCTION cad_validate_instance_cut() RETURNS TRIGGER
    LANGUAGE plpgsql AS $cad$
    BEGIN
      IF NEW.cut_length_mm IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM cad_catalog_items c
          JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
          JOIN material_components p ON p.id=a.component_id
        WHERE c.project_id=NEW.project_id AND c.id=NEW.catalog_item_id
          AND p.component_kind='straight'
          AND NEW.cut_length_mm <= COALESCE(
            CASE WHEN c.mesh_metadata IS NULL AND (upper(trim(c.original_filename)),c.source_sha256) IN (VALUES ${verifiedSources}) THEN 6000 END,
            cad_straight_stock_length(c.mesh_metadata))
      ) THEN
        RAISE EXCEPTION 'Cut length is unsupported for this CAD component' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END;
    $cad$;
    DROP TRIGGER IF EXISTS cad_validate_instance_cut ON cad_design_instances;
    CREATE TRIGGER cad_validate_instance_cut BEFORE INSERT OR UPDATE OF cut_length_mm,catalog_item_id
      ON cad_design_instances FOR EACH ROW EXECUTE FUNCTION cad_validate_instance_cut();

    CREATE INDEX IF NOT EXISTS cad_design_instances_design_idx
      ON cad_design_instances(project_id, design_id, created_at, id);

    CREATE TABLE IF NOT EXISTS cad_catalog_ports (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL,
      catalog_item_id UUID NOT NULL,
      name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
      port_type TEXT NOT NULL CHECK (length(trim(port_type)) BETWEEN 1 AND 80),
      local_transform JSONB NOT NULL CHECK (jsonb_typeof(local_transform) = 'object'),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (catalog_item_id, name),
      UNIQUE (project_id, catalog_item_id, id),
      FOREIGN KEY (project_id, catalog_item_id) REFERENCES cad_catalog_items(project_id, id) ON DELETE CASCADE
    );

    -- Existing catalog references may predate support for their measured source.
    -- Add missing anchors without replacing IDs referenced by saved connections.
    INSERT INTO cad_catalog_ports(id,project_id,catalog_item_id,name,port_type,local_transform)
      SELECT gen_random_uuid(),c.project_id,c.id,s.name,s.port_type,s.local_transform
      FROM cad_catalog_items c
      JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
      JOIN material_components p ON p.id=a.component_id
      JOIN (VALUES ${verifiedPorts})
        AS s(filename,sha256,name,port_type,local_transform,fitting)
        ON upper(trim(c.original_filename))=s.filename AND c.source_sha256=s.sha256
        AND (p.component_kind='straight' OR s.fitting)
        AND (s.fitting OR c.mesh_metadata IS NULL OR cad_straight_stock_length(c.mesh_metadata) IS NOT NULL)
      ON CONFLICT (catalog_item_id,name) DO NOTHING;

    -- Add measured stock anchors for all straight catalogue references. Known
    -- manufacturer frames above win, and existing saved port IDs remain stable.
    INSERT INTO cad_catalog_ports(id,project_id,catalog_item_id,name,port_type,local_transform)
      SELECT gen_random_uuid(),c.project_id,c.id,port.name,
        'cable-ladder-' || round(((c.mesh_metadata->'boundsMm'->'max'->>1)::DOUBLE PRECISION-
          (c.mesh_metadata->'boundsMm'->'min'->>1)::DOUBLE PRECISION)::NUMERIC,6)::DOUBLE PRECISION::TEXT || 'x' ||
          round(((c.mesh_metadata->'boundsMm'->'max'->>0)::DOUBLE PRECISION-
          (c.mesh_metadata->'boundsMm'->'min'->>0)::DOUBLE PRECISION)::NUMERIC,6)::DOUBLE PRECISION::TEXT,
        jsonb_build_object('position',jsonb_build_object(
          'x',((c.mesh_metadata->'boundsMm'->'max'->>0)::DOUBLE PRECISION+
            (c.mesh_metadata->'boundsMm'->'min'->>0)::DOUBLE PRECISION)/2,
          'y',((c.mesh_metadata->'boundsMm'->'max'->>1)::DOUBLE PRECISION+
            (c.mesh_metadata->'boundsMm'->'min'->>1)::DOUBLE PRECISION)/2,
          'z',CASE WHEN port.name='start' THEN 0 ELSE cad_straight_stock_length(c.mesh_metadata) END),
          'rotation',CASE WHEN port.name='start' THEN '{"x":0,"y":1,"z":0,"w":0}'::JSONB
            ELSE '{"x":0,"y":0,"z":0,"w":1}'::JSONB END)
      FROM cad_catalog_items c
      JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
      JOIN material_components p ON p.id=a.component_id
      CROSS JOIN (VALUES ('start'),('end')) AS port(name)
      WHERE p.component_kind='straight' AND cad_straight_stock_length(c.mesh_metadata) IS NOT NULL
      ON CONFLICT (catalog_item_id,name) DO NOTHING;

    CREATE TABLE IF NOT EXISTS cad_design_connections (
      id UUID PRIMARY KEY,
      project_id UUID NOT NULL,
      design_id UUID NOT NULL,
      source_instance_id UUID NOT NULL,
      source_catalog_item_id UUID NOT NULL,
      source_port_id UUID NOT NULL,
      target_instance_id UUID NOT NULL,
      target_catalog_item_id UUID NOT NULL,
      target_port_id UUID NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      CHECK (source_instance_id <> target_instance_id),
      UNIQUE (project_id, source_instance_id, source_port_id),
      UNIQUE (project_id, target_instance_id, target_port_id),
      FOREIGN KEY (project_id, design_id) REFERENCES cad_designs(project_id, id) ON DELETE CASCADE,
      FOREIGN KEY (project_id, design_id, source_instance_id, source_catalog_item_id)
        REFERENCES cad_design_instances(project_id, design_id, id, catalog_item_id) ON DELETE CASCADE,
      FOREIGN KEY (project_id, design_id, target_instance_id, target_catalog_item_id)
        REFERENCES cad_design_instances(project_id, design_id, id, catalog_item_id) ON DELETE CASCADE,
      FOREIGN KEY (project_id, source_catalog_item_id, source_port_id)
        REFERENCES cad_catalog_ports(project_id, catalog_item_id, id),
      FOREIGN KEY (project_id, target_catalog_item_id, target_port_id)
        REFERENCES cad_catalog_ports(project_id, catalog_item_id, id)
    );

    -- A saved relationship cannot silently become geometrically invalid.
    -- Client must explicitly disconnect the component before moving it.
    CREATE OR REPLACE FUNCTION cad_reject_connected_instance_move() RETURNS TRIGGER
    LANGUAGE plpgsql AS $cad$
    BEGIN
      IF (OLD.x_mm,OLD.y_mm,OLD.z_mm,OLD.qx,OLD.qy,OLD.qz,OLD.qw,OLD.cut_length_mm)
          IS DISTINCT FROM
         (NEW.x_mm,NEW.y_mm,NEW.z_mm,NEW.qx,NEW.qy,NEW.qz,NEW.qw,NEW.cut_length_mm)
         AND EXISTS (
           SELECT 1 FROM cad_design_connections c
            WHERE c.project_id=OLD.project_id AND c.design_id=OLD.design_id
              AND (c.source_instance_id=OLD.id OR c.target_instance_id=OLD.id)
         )
      THEN
        RAISE EXCEPTION 'Disconnect CAD ports before moving the component'
          USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END;
    $cad$;

    DROP TRIGGER IF EXISTS cad_block_move_of_connected_instance ON cad_design_instances;
    CREATE TRIGGER cad_block_move_of_connected_instance
      BEFORE UPDATE OF x_mm,y_mm,z_mm,qx,qy,qz,qw,cut_length_mm ON cad_design_instances
      FOR EACH ROW EXECUTE FUNCTION cad_reject_connected_instance_move();

    -- The client must not pick a CAD revision number. Every persisted placement
    -- or connection advances the export proposal revision atomically.
    CREATE OR REPLACE FUNCTION cad_touch_design_revision() RETURNS TRIGGER
    LANGUAGE plpgsql AS $cad$
    DECLARE v_project UUID; v_design UUID;
    BEGIN
      IF TG_OP = 'DELETE' THEN v_project := OLD.project_id; v_design := OLD.design_id;
      ELSE v_project := NEW.project_id; v_design := NEW.design_id; END IF;
      UPDATE cad_designs SET revision=revision+1, updated_at=now()
        WHERE project_id=v_project AND id=v_design;
      RETURN NULL;
    END;
    $cad$;

    DROP TRIGGER IF EXISTS cad_instance_revision_trigger ON cad_design_instances;
    CREATE TRIGGER cad_instance_revision_trigger
      AFTER INSERT OR UPDATE OR DELETE ON cad_design_instances
      FOR EACH ROW EXECUTE FUNCTION cad_touch_design_revision();

    DROP TRIGGER IF EXISTS cad_connection_revision_trigger ON cad_design_connections;
    CREATE TRIGGER cad_connection_revision_trigger
      AFTER INSERT OR UPDATE OR DELETE ON cad_design_connections
      FOR EACH ROW EXECUTE FUNCTION cad_touch_design_revision();
  `);
}
