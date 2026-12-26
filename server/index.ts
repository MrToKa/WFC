import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import { initializeAssistant, startAssistantJobs } from './assistant/jobs.js';
import { createApp } from './app.js';
import { config } from './config.js';
import { initializeDatabase } from './db.js';
import { initializeCadDesignSchema } from './cadDesign/schema.js';
import { initializeCadRouteGroupsSchema } from './cadDesign/routeGroupsSchema.js';
import { initializeCadRouteTransitionsSchema } from './cadDesign/routeTransitionsSchema.js';
import { initializeCadRouteTrayExportsSchema } from './cadDesign/routeTrayExportsSchema.js';
import { initializeCadNetworkPreparationSchema } from './cadDesign/networkPreparationSchema.js';
import { initializeCadAutomaticConnectivity } from './cadDesign/automaticConnectivity.js';
import { initializeMaterialTrayCadSchema } from './materialCad/schema.js';
import { pool } from './db.js';
import { initializeObjectStorage } from './services/objectStorageService.js';
import { initializeModelRegistry, stopModelRegistry } from './modelRegistry/runtime.js';
import { stopViewerSessions } from './viewerSessions/runtime.js';
import { viewerHttpPolicy } from './viewerSessions/http.js';
import { initializePathFinderRuntime, stopPathFinderRuntime } from './pathfinder/runtime.js';
import { assertCadConfiguration, cadDesignEnabled } from './cadDesign/configuration.js';
import { startProgressSchedules } from './services/progress/schedules.js';

const app = createApp();
if (viewerHttpPolicy().allowInsecureLanHttp) {
  console.warn('WFC viewer LAN HTTP mode is enabled: login credentials, session cookies and model data are transmitted without TLS. Restrict access using the host firewall.');
}
function startListening(server: http.Server | https.Server, protocol: string): void {
  // Suppress Node's automatic 100 Continue until project edit authorization and durable acceptance.
  server.on('checkContinue', (req, res) => {
    // Match raw encoded parameter aliases too: Express decodes :projectId after routing.
    let pathname: string;
    try { pathname = new URL(req.url ?? '/', 'http://wfc.invalid').pathname; }
    catch { res.writeHead(400); res.end(); return; }
    if (!/^\/api\/projects\/[^/]+\/model-imports\/?$/i.test(pathname) || req.method !== 'POST') res.writeContinue();
    app(req, res);
  });
  server.requestTimeout = 900_000;
  let shuttingDown = false;
  let stopSchedules: (() => Promise<void>) | undefined;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Stop ordinary admission immediately, but keep the exact private cleanup
    // transport reachable until the managed host confirms its physical join.
    app.set('wfcShuttingDown', true);
    const deadline = setTimeout(() => process.exit(1), 120_000);
    deadline.unref();
    void Promise.allSettled([stopSchedules?.(),stopViewerSessions(),stopModelRegistry(),stopPathFinderRuntime()])
      .then(results => {server.close();process.exit(results.some(result => result.status === 'rejected') ? 1 : 0);});
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  server.listen(config.port, config.host, () => {
    if (!shuttingDown) stopSchedules = startProgressSchedules();
    console.log(`API listening on ${protocol}://${config.host}:${config.port}`);
  });
}

const startServer = async (): Promise<void> => {
  try {
    // Fail before any ordinary WFC schema/storage initialization can write.
    assertCadConfiguration(process.env);
    await initializeDatabase();
    await initializeObjectStorage();
    await initializeModelRegistry();
    // Additive CAD/Materials migrations use this application's existing database.
    if (cadDesignEnabled()) {
      await initializeMaterialTrayCadSchema(pool);
      await initializeCadDesignSchema(pool);
      await initializeCadRouteGroupsSchema(pool);
      await initializeCadRouteTransitionsSchema(pool);
      await initializeCadRouteTrayExportsSchema(pool);
      await initializeCadNetworkPreparationSchema(pool);
      await initializeCadAutomaticConnectivity(pool);
    }
    await initializePathFinderRuntime();
    await initializeAssistant();
    startAssistantJobs();
    if (config.https.enabled) {
      const resolvePath = (value: string): string =>
        path.isAbsolute(value) ? value : path.resolve(process.cwd(), value);

      const keyPath = config.https.keyPath;
      const certPath = config.https.certPath;

      if (!keyPath || !certPath) {
        throw new Error(
          'HTTPS certificate paths are not configured but HTTPS is enabled'
        );
      }

      const [key, cert, ca] = await Promise.all([
        fs.readFile(resolvePath(keyPath)),
        fs.readFile(resolvePath(certPath)),
        config.https.caPath
          ? fs.readFile(resolvePath(config.https.caPath))
          : Promise.resolve<Buffer | undefined>(undefined)
      ]);

      const tlsOptions: https.ServerOptions = {
        key,
        cert
      };

      if (ca) {
        tlsOptions.ca = ca;
      }

      if (config.https.passphrase) {
        tlsOptions.passphrase = config.https.passphrase;
      }

      const server = https.createServer(tlsOptions, app);

      startListening(server, 'https');
      return;
    }

    startListening(http.createServer(app), 'http');
  } catch (error) {
    console.error('Failed to start server', error);
    process.exit(1);
  }
};

void startServer();
