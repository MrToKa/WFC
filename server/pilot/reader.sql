-- Executed in the owner's transaction by configureReader.ts, after identity.sql.
-- The operator provisions the dedicated LOGIN role separately.
CREATE SCHEMA IF NOT EXISTS wfc_pilot;
REVOKE ALL ON SCHEMA wfc_pilot FROM PUBLIC;

CREATE TABLE IF NOT EXISTS wfc_pilot.scope (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  participants uuid[] NOT NULL CHECK (cardinality(participants) > 0),
  fields text[] NOT NULL CHECK ('cableId' = ANY(fields)),
  starts_ms bigint NOT NULL,
  ends_ms bigint NOT NULL CHECK (ends_ms > starts_ms)
);

-- Evaluate exclusivity on the full assignment table. Filtering that table
-- by project first would hide a disqualifying second assignment.
CREATE OR REPLACE VIEW wfc_pilot.members WITH (security_barrier=true) AS
SELECT i.tenant_id, i.object_id, i.user_id, p.id AS project_id, p.project_number,
       i.generation::text || ':' || s.version::text AS generation
FROM wfc_pilot.scope s
JOIN public.projects p ON p.id=s.project_id
JOIN public.wfc_pilot_identities i ON i.tenant_id=s.tenant_id AND i.user_id=ANY(s.participants)
JOIN public.users u ON u.id=i.user_id
JOIN public.user_project_access a ON a.user_id=u.id AND a.project_id=s.project_id
WHERE i.enabled AND u.role='basic' AND u.is_admin IS FALSE
  AND NOT EXISTS (SELECT 1 FROM public.user_project_access other
                  WHERE other.user_id=u.id AND other.project_id<>s.project_id)
  AND extract(epoch FROM statement_timestamp())*1000 >= s.starts_ms
  AND extract(epoch FROM statement_timestamp())*1000 < s.ends_ms;

-- A reader cannot query the source tables, even for an approved project.
-- Disallowed attributes are always NULL, including for direct view reads.
CREATE OR REPLACE VIEW wfc_pilot.sheet WITH (security_barrier=true) AS
SELECT c.project_id, c.cable_id,
       CASE WHEN 'revision'=ANY(s.fields) THEN c.revision END AS revision,
       CASE WHEN 'tag'=ANY(s.fields) THEN c.tag END AS tag,
       CASE WHEN 'typeName'=ANY(s.fields) THEN t.name END AS type_name,
       CASE WHEN 'fromLocation'=ANY(s.fields) THEN c.from_location END AS from_location,
       CASE WHEN 'toLocation'=ANY(s.fields) THEN c.to_location END AS to_location
FROM wfc_pilot.scope s
JOIN public.cables c ON c.project_id=s.project_id
LEFT JOIN public.cable_types t ON 'typeName'=ANY(s.fields)
     AND t.id=c.cable_type_id AND t.project_id=c.project_id
WHERE EXISTS (SELECT 1 FROM wfc_pilot.members m WHERE m.project_id=s.project_id);

REVOKE ALL ON wfc_pilot.scope,wfc_pilot.members,wfc_pilot.sheet FROM PUBLIC;
GRANT USAGE ON SCHEMA wfc_pilot TO wfc_pilot_reader;
GRANT SELECT ON wfc_pilot.scope,wfc_pilot.members,wfc_pilot.sheet TO wfc_pilot_reader;
