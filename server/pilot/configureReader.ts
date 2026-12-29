import { randomUUID } from 'node:crypto';
import { reference, scopeRecord } from '../securityJournal.js';
import { scopeQuery } from './reader.js';
import { assertIsolatedEnvironment } from './isolation.js';
import { pilotSecret } from './secrets.js';
// Operator-only entry point. Never imported by the HTTP listener.
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { parsePilot } from '../authorization/pilot.js';
import { assertRevocationSchema } from './repository.js';

async function configure() {
  assertIsolatedEnvironment();
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || !['--suspend', '--resume'].includes(args[0])))
    throw Error('Unknown command');
  const config = parsePilot(process.env.WFC_CABLE_PILOT);
  const auth = config.authentication;
  const connectionString = pilotSecret('WFC_PILOT_OWNER_URL');
  if (
    auth.mode !== 'entra' ||
    !connectionString ||
    !/^postgres(ql)?:\/\//.test(connectionString) ||
    connectionString === process.env.DATABASE_URL ||
    [
      'WFC_PILOT_DATABASE_URL',
      'WFC_PILOT_DATABASE_URL_FILE',
      'WFC_PILOT_ENTRA_SECRET',
      'WFC_PILOT_ENTRA_SECRET_FILE',
    ].some((name) => process.env[name] !== undefined)
  )
    throw Error('Expected isolated pilot owner and corporate configuration');
  const sql = await readFile(new URL('./reader.sql', import.meta.url), 'utf8');
  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15000,
  });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path=pg_catalog,public,pg_temp');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('wfc_pilot.scope'))");
    const check = await client.query(`
      SELECT session_user AS actor, current_user <> 'wfc_pilot_reader' AND NOT EXISTS (
        SELECT 1 FROM pg_namespace WHERE nspname='wfc_pilot'
          AND nspowner<>current_user::regrole
      ) AS ok`);
    if (!check.rows[0].ok) throw Error('Incorrect schema owner');
    const committed = async (operation: 'apply' | 'suspend' | 'resume') => {
      const entry = scopeRecord.parse({
        event: 'pilot.scope',
        operation,
        actor: reference(check.rows[0].actor),
        project: reference(config.projectId),
        requestId: randomUUID(),
        utc: new Date().toISOString(),
      });
      await client.query('COMMIT');
      console.info(JSON.stringify(entry));
    };
    if (args[0] === '--suspend') {
      const scope = scopeQuery(config);
      const match = await client.query({ ...scope, text: scope.text + ' FOR UPDATE' });
      if (match.rowCount !== 1) throw Error('Pilot configuration mismatch');
      await client.query('DELETE FROM wfc_pilot.scope WHERE singleton');
      await committed('suspend');
      return;
    }
    await assertRevocationSchema(client);
    // A previously configured but empty scope is an incident stop. A
    // routine reconfiguration (including a retry) must never undo it.
    const exists = (
      await client.query("SELECT to_regclass('wfc_pilot.scope') IS NOT NULL AS installed")
    ).rows[0].installed;
    const suspended =
      exists && (await client.query('SELECT 1 FROM wfc_pilot.scope FOR UPDATE')).rowCount === 0;
    if (suspended !== (args[0] === '--resume')) throw Error('Pilot suspension state mismatch');
    await client.query(sql);
    await client.query(
      `
      INSERT INTO wfc_pilot.scope(project_id,tenant_id,participants,fields,starts_ms,ends_ms)
      VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT (singleton) DO UPDATE SET
        project_id=excluded.project_id,tenant_id=excluded.tenant_id,
        participants=excluded.participants,fields=excluded.fields,
        starts_ms=excluded.starts_ms,ends_ms=excluded.ends_ms,
        version=gen_random_uuid()`,
      [
        config.projectId,
        auth.tenantId,
        config.userIds,
        config.fields,
        config.startsAt,
        config.endsAt,
      ],
    );
    await committed(suspended ? 'resume' : 'apply');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    await client.end();
  }
}

configure().catch(() => {
  console.error(
    'Pilot database configuration failed. Check the owner, reader role, project, identity migration and configuration.',
  );
  process.exitCode = 1;
});
