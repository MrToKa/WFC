import type { Pool } from 'pg';

// The project owns the evidence. Neither a cable nor a type FK may cascade into it.
export async function initializeCableScope(db: Pool) {
  await db.query(`
    CREATE TABLE IF NOT EXISTS project_cable_scope_events (
      event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      cable_uuid uuid NOT NULL,
      effective_on date NOT NULL,
      status text NOT NULL CHECK (status IN ('active','onHold','cancelled','removed')),
      mto text CHECK (mto IN ('MV','LV','Control','Instrumentation')),
      reason text NOT NULL CHECK (btrim(reason) <> ''),
      source text NOT NULL,
      actor_id uuid,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE INDEX IF NOT EXISTS cable_scope_timeline
      ON project_cable_scope_events(project_id,cable_uuid,effective_on DESC,event_id DESC);
    CREATE TABLE IF NOT EXISTS project_cable_scope_baselines (
      project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      verified_from date NOT NULL,
      revision text NOT NULL CHECK (btrim(revision) <> ''),
      previous_event_id bigint NOT NULL,
      actor_id uuid NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
    CREATE TABLE IF NOT EXISTS project_cable_archives (
      project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      cable_uuid uuid NOT NULL,
      removed_on date NOT NULL,
      snapshot jsonb NOT NULL,
      versions jsonb NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      actor_id uuid,
      PRIMARY KEY(project_id,cable_uuid)
    );

    -- Keep every edit for audit, including same-day reversals. Exactly one final
    -- state per day plus LEAD makes [from,until) nonempty and disjoint by construction.
    CREATE OR REPLACE VIEW project_cable_scope_periods AS
    SELECT d.*, lead(valid_from) OVER (PARTITION BY project_id,cable_uuid ORDER BY valid_from) AS valid_until
    FROM (
      SELECT DISTINCT ON (e.project_id,e.cable_uuid,e.effective_on)
        e.project_id,e.cable_uuid,e.effective_on AS valid_from,e.status,e.mto,
        e.reason,e.source,e.actor_id,e.recorded_at,e.event_id
      FROM project_cable_scope_events e
      LEFT JOIN project_cable_scope_baselines b ON b.project_id=e.project_id
      WHERE e.event_id > coalesce(b.previous_event_id,0)
      ORDER BY e.project_id,e.cable_uuid,e.effective_on,e.event_id DESC
    ) d;

    CREATE OR REPLACE FUNCTION capture_cable_scope() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE
      item cables%ROWTYPE;
      day date;
      actor uuid := nullif(current_setting('wfc.scope_actor',true),'')::uuid;
      origin text := coalesce(nullif(current_setting('wfc.scope_source',true),''),'database');
      next_status text := 'active';
      why text;
    BEGIN
      IF TG_OP='UPDATE' AND NEW.mto IS NOT DISTINCT FROM OLD.mto THEN RETURN NEW; END IF;
      IF TG_OP='DELETE' THEN item := OLD; ELSE item := NEW; END IF;
      -- A project deletion owns its own cascade. Serialize all other changes
      -- against the exclusive project lock taken when confirming a revision.
      PERFORM 1 FROM projects WHERE id=item.project_id FOR KEY SHARE;
      IF NOT FOUND THEN RETURN item; END IF;
      day := (transaction_timestamp() AT TIME ZONE coalesce(nullif(current_setting('wfc.scope_zone',true),''),'UTC'))::date;
      IF TG_OP='DELETE' THEN
        INSERT INTO project_cable_archives(project_id,cable_uuid,removed_on,snapshot,versions,actor_id)
        VALUES(item.project_id,item.id,day,to_jsonb(item),
          COALESCE((SELECT jsonb_agg(to_jsonb(v) ORDER BY v.version_number)
                    FROM cable_versions v WHERE v.cable_id=item.id),'[]'::jsonb),actor);
        next_status := 'removed';
        why := 'Cable removed';
      ELSIF TG_OP='INSERT' THEN
        IF EXISTS(SELECT 1 FROM project_cable_archives WHERE project_id=item.project_id AND cable_uuid=item.id)
          THEN RAISE EXCEPTION 'Cannot reuse an archived cable UUID'; END IF;
        why := 'Cable added';
      ELSE
        SELECT status INTO next_status FROM project_cable_scope_events
        WHERE project_id=item.project_id AND cable_uuid=item.id
        ORDER BY event_id DESC LIMIT 1;
        why := 'MTO changed';
      END IF;
      INSERT INTO project_cable_scope_events(project_id,cable_uuid,effective_on,status,mto,reason,source,actor_id)
      VALUES(item.project_id,item.id,day,coalesce(next_status,'active'),item.mto,why,origin,actor);
      RETURN item;
    END $$;
    CREATE OR REPLACE TRIGGER cable_scope_change AFTER INSERT OR UPDATE OF mto ON cables
      FOR EACH ROW EXECUTE FUNCTION capture_cable_scope();
    CREATE OR REPLACE TRIGGER cable_scope_archive BEFORE DELETE ON cables
      FOR EACH ROW EXECUTE FUNCTION capture_cable_scope();
  `);
}
