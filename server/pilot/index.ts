import { assertIsolatedEnvironment } from './isolation.js';
import { pilotSecret } from './secrets.js';
import { assertPilotReader } from './reader.js';
import { assertRevocationSchema } from './repository.js';
import { pilotListener } from './listener.js';
import { access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { parsePilot } from '../authorization/pilot.js';
import { createPilotApp } from './app.js';

// Intentionally no defaults from the full WFC database or server/.env.
assertIsolatedEnvironment();
const config = parsePilot(process.env.WFC_CABLE_PILOT);
if (
  ['WFC_PILOT_OWNER_URL', 'WFC_PILOT_OWNER_URL_FILE', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY'].some(
    (name) => process.env[name] !== undefined,
  )
)
  throw Error('Remove operator and storage credentials from pilot environment');
const connectionString = pilotSecret('WFC_PILOT_DATABASE_URL');
if (
  !connectionString ||
  !/^postgres(ql)?:\/\//.test(connectionString) ||
  connectionString === process.env.DATABASE_URL
) {
  throw Error('A separate WFC_PILOT_DATABASE_URL is required');
}
async function start(url: string) {
  const assets = resolve('pilot/dist');
  await access(resolve(assets, 'index.html'));
  const pool = new Pool({
    connectionString: url,
    max: 5,
    statement_timeout: 8000,
    connectionTimeoutMillis: 5000,
    options: '-c default_transaction_read_only=on -c search_path=pg_catalog,public,pg_temp',
  });
  pool.on('error', () => console.error('Pilot database unavailable'));
  const result = await pool.query('SHOW transaction_read_only');
  if (result.rows[0]?.transaction_read_only !== 'on')
    throw Error('Pilot database must be read-only');
  if (config.authentication.mode === 'entra') {
    await assertRevocationSchema(pool);
    await assertPilotReader(pool, config);
  }
  const port = Number(
    process.env.WFC_PILOT_PORT ?? (config.authentication.mode === 'entra' ? 5184 : 4100),
  );
  const server = await pilotListener(createPilotApp(pool, config, assets), config);
  server.listen(port, '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string')
      console.log(`Cable pilot listening on 127.0.0.1:${address.port}`);
  });
  const stop = () => server.close(() => void pool.end());
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
start(connectionString).catch(() => {
  console.error('Pilot startup failed. Check database permissions, configuration, TLS and assets.');
  process.exitCode = 1;
});
