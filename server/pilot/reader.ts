import type { Pool } from 'pg';
import type { PilotConfig } from '../authorization/pilot.js';

// READ ONLY is a session setting. Independently validate the login's effective
// privileges (including PUBLIC and column grants) before opening the listener.
export async function assertPilotReader(pool: Pool, config: PilotConfig) {
  const auth = config.authentication;
  if (auth.mode !== 'entra') throw Error('Expected corporate reader');
  const { rows } = await pool.query(`
    WITH relations AS (
      SELECT c.oid,c.relkind,c.relowner,c.reloptions,
        n.nspname='wfc_pilot' AND c.relname IN ('scope','members','sheet') AS allowed
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast')
        AND c.relkind IN ('r','p','v','m','f','S')
    )
    SELECT current_user='wfc_pilot_reader' AND session_user=current_user
      AND current_setting('transaction_read_only')='on'
      AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
      AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_auth_members WHERE member=r.oid)
      AND NOT has_database_privilege(current_database(),'CREATE,TEMP')
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE has_schema_privilege(oid,'CREATE'))
      AND NOT EXISTS (SELECT 1 FROM relations WHERE relowner=r.oid OR
        CASE WHEN relkind='S' THEN has_sequence_privilege(oid,'SELECT,UPDATE,USAGE')
        ELSE has_table_privilege(oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
          OR has_any_column_privilege(oid,'INSERT,UPDATE,REFERENCES')
          OR (NOT allowed AND has_any_column_privilege(oid,'SELECT'))
          OR (allowed AND has_any_column_privilege(oid,'SELECT WITH GRANT OPTION'))
        END)
      AND (SELECT count(*) FROM relations WHERE allowed AND relkind='v'
        AND 'security_barrier=true'=ANY(reloptions) AND has_table_privilege(oid,'SELECT'))=2
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prosecdef
          AND has_function_privilege(p.oid,'EXECUTE'))
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_largeobject_metadata lo
          WHERE lo.lomowner=r.oid OR EXISTS(SELECT 1 FROM aclexplode(lo.lomacl) acl WHERE acl.grantee IN (0,r.oid)))
      AS ok FROM pg_catalog.pg_roles r WHERE rolname=current_user`);
  if (!rows[0]?.ok) throw Error('Pilot reader privileges rejected');
  const scope = await pool.query(scopeQuery(config));
  if (scope.rowCount !== 1) throw Error('Pilot database scope does not match configuration');
}

// Reuse the same comparison at startup and when authorizing each operation.
// An old process must not approve fresh sessions after a policy rollout.
export function scopeQuery(config: PilotConfig, offset = 0) {
  const auth = config.authentication;
  if (auth.mode !== 'entra') throw Error('Expected corporate reader');
  const values = [
    config.projectId,
    auth.tenantId,
    config.userIds,
    config.fields,
    config.startsAt,
    config.endsAt,
  ];
  const [project, tenant, participants, fields, start, end] = values.map(
    (_, i) => '$' + (offset + i + 1),
  );
  return {
    text: `SELECT 1 FROM wfc_pilot.scope WHERE project_id=${project} AND tenant_id=${tenant}
    AND participants=${participants}::uuid[] AND fields=${fields}::text[]
    AND starts_ms=${start} AND ends_ms=${end}`,
    values,
  };
}
