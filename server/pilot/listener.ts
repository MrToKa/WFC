import { privateFile } from './secrets.js';
import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer as http } from 'node:http';
import { createServer as https } from 'node:https';
import type { Express } from 'express';
import type { PilotConfig } from '../authorization/pilot.js';

export async function pilotListener(
  app: Express,
  config: PilotConfig,
  env: NodeJS.ProcessEnv = process.env,
) {
  const certPath = env.WFC_PILOT_TLS_CERT;
  const keyPath = env.WFC_PILOT_TLS_KEY;
  if (config.authentication.mode === 'local-test') {
    if (certPath !== undefined || keyPath !== undefined || env.NODE_ENV === 'production')
      throw Error('Local pilot cannot use corporate settings');
    return http(app);
  }
  if (!certPath || !keyPath)
    throw Error('Both WFC_PILOT_TLS_CERT and WFC_PILOT_TLS_KEY are required');
  const cert = await readFile(certPath);
  const key = privateFile(keyPath);
  const leaf = new X509Certificate(cert);
  const host = new URL(config.authentication.origin).hostname;
  if (
    !leaf.checkHost(host, { subject: 'never' }) ||
    Date.now() < leaf.validFromDate.getTime() ||
    Date.now() >= leaf.validToDate.getTime()
  )
    throw Error('Pilot certificate is invalid for this host or time');
  return https({ cert, key, minVersion: 'TLSv1.2' }, app);
}
