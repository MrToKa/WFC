import { journalRecord } from '../../server/securityJournal.ts';
// Disposable loopback TLS and an independent signing key. Never call a live tenant.
import { execFileSync, spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { pilotListener } from '../../server/pilot/listener.ts';

export function testGateway(userId) {
  const subject = randomUUID(),
    other = randomUUID(),
    otherId = randomUUID();
  const host = 'pilot.example.test';
  const team = 'pilot-fixture';
  const audience = 'a'.repeat(64);
  const settings = {
    team,
    audience,
    bindings: [
      { subject, userId },
      { subject: other, userId: otherId },
    ],
  };
  const issuer = 'https://' + team + '.cloudflareaccess.com';
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const now = Math.floor(Date.now() / 1000);
  const sign = (payload = {}) =>
    jwt.sign(
      {
        iss: issuer,
        aud: [audience],
        type: 'app',
        sub: subject,
        iat: now - 5,
        exp: now + 600,
        ...payload,
      },
      pair.privateKey,
      { algorithm: 'RS256', keyid: 'test' },
    );
  const valid = sign(),
    otherToken = sign({ sub: other });
  const keyTransport = async (url, options) => {
    assert.equal(String(url), issuer + '/cdn-cgi/access/certs');
    assert.equal(options.redirect, 'manual');
    return Response.json({
      keys: [
        { ...pair.publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig', alg: 'RS256' },
      ],
    });
  };
  const temp = mkdtempDisposableSync(join(tmpdir(), 'wfc-r04-'));
  const env = {
    WFC_PILOT_TLS_CERT: join(temp.path, 'cert.pem'),
    WFC_PILOT_TLS_KEY: join(temp.path, 'key.pem'),
  };
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=' + host,
      '-addext',
      'subjectAltName=DNS:' + host,
      '-keyout',
      env.WFC_PILOT_TLS_KEY,
      '-out',
      env.WFC_PILOT_TLS_CERT,
    ],
    { stdio: 'ignore' },
  );
  const ca = readFileSync(env.WFC_PILOT_TLS_CERT);
  const servers = [],
    events = [];
  const original = console.info;
  console.info = (line) => events.push(JSON.parse(line));
  // Launch the real entry point without a test transport. No assertion is
  // supplied, so the server must reject locally without querying an issuer.
  async function startup(config, connectionString) {
    const dbFile = join(temp.path, 'reader');
    const entraFile = join(temp.path, 'entra');
    writeFileSync(dbFile, connectionString, { mode: 0o600 });
    writeFileSync(entraFile, randomUUID(), { mode: 0o600 });
    const child = spawn(process.execPath, ['--import', 'tsx', 'server/pilot/index.ts'], {
      env: {
        PATH: process.env.PATH,
        ...env,
        NODE_ENV: 'production',
        WFC_PILOT_PORT: '0',
        WFC_PILOT_DATABASE_URL_FILE: dbFile,
        WFC_PILOT_ENTRA_SECRET_FILE: entraFile,
        WFC_CABLE_PILOT: JSON.stringify({
          ...config,
          startsAt: new Date(config.startsAt).toISOString(),
          endsAt: new Date(config.endsAt).toISOString(),
        }),
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const exited = once(child, 'exit');
    try {
      const [line] = await Promise.race([
        once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) }),
        exited.then(() => {
          throw Error('Pilot process failed to start');
        }),
      ]);
      const port = Number(/127\.0\.0\.1:(\d+)/.exec(line.toString())?.[1]);
      assert.ok(port > 0);
      await new Promise((ok, fail) => {
        const req = request(
          { hostname: '127.0.0.1', port, servername: host, ca, headers: { host }, agent: false },
          (res) => {
            res.resume();
            if (res.statusCode === 403) ok();
            else fail(Error('Unexpected response from the pilot process'));
          },
        );
        req.on('error', fail);
        req.end();
      });
      await assert.rejects(
        fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(4000) }),
        TypeError,
      );
    } finally {
      child.kill();
      await exited;
    }
  }
  async function listen(app, config) {
    await assert.rejects(pilotListener(app, config, {}), /required/);
    await assert.rejects(
      pilotListener(
        app,
        {
          ...config,
          authentication: { ...config.authentication, origin: 'https://other.invalid' },
        },
        env,
      ),
      /certificate/,
    );
    const server = await pilotListener(app, config, env);
    server.listen(0, '127.0.0.1');
    servers.push(server);
    await once(server, 'listening');
    assert.equal(server.address().address, '127.0.0.1');
    return 'https://127.0.0.1:' + server.address().port;
  }
  async function send(input, options = {}, token = valid, serverName = host) {
    const url = new URL(input);
    assert.ok(servers.some((s) => url.origin === 'https://127.0.0.1:' + s.address().port));
    const headers = { host, ...options.headers };
    if (token) headers['cf-access-jwt-assertion'] = token;
    let body = options.body;
    if (body instanceof URLSearchParams) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = body.toString();
    }
    return new Promise((ok, fail) => {
      const req = request(
        url,
        { method: options.method ?? 'GET', servername: serverName, ca, headers, agent: false },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('error', fail);
          res.on('end', () => {
            const h = new Headers();
            for (let i = 0; i < res.rawHeaders.length; i += 2)
              h.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
            ok(
              new Response([204, 304].includes(res.statusCode) ? null : Buffer.concat(chunks), {
                status: res.statusCode,
                headers: h,
              }),
            );
          });
        },
      );
      req.on('error', fail);
      req.end(body);
    });
  }
  const checks = [];
  async function logged(response) {
    // The local client may receive the last TLS record before the server's
    // finish event runs on this same event loop.
    for (let i = 0; i < 100; i++) {
      const event = events.find((e) => e.requestId === response.headers.get('x-wfc-request-id'));
      if (event) return event;
      await new Promise((done) => setTimeout(done, 5));
    }
    throw Error('Missing access decision');
  }
  async function denied(base, name, path, token, options = {}) {
    const result = await send(base + path, options, token);
    assert.equal(result.status, 403, name);
    assert.equal(await result.text(), 'Forbidden');
    assert.equal(result.headers.get('set-cookie'), null);
    assert.equal(result.headers.get('location'), null);
    assert.match(result.headers.get('cache-control'), /no-store/);
    const event = await logged(result);
    assert.equal(event?.decision, 'deny', name);
    if (name === 'cable list') assert.equal(event.operation, 'cables.read');
    if (name === '/api/projects/files') assert.equal(event.operation, 'unknown');
    checks.push(name);
  }
  async function controls(base, sheet) {
    await assert.rejects(send(base + '/', {}, valid, 'wrong.example.test'), {
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    for (const path of [
      '/',
      '/assets/main.js',
      '/api/auth/entra',
      '/api/auth/session',
      '/api/projects',
      sheet,
      '/health',
      '/viewer-runtime/',
      '/api/projects/files',
    ]) {
      await denied(base, path === sheet ? 'cable list' : path, path, null);
    }
    await denied(base, 'callback', '/api/auth/callback', null, { method: 'POST' });
    await denied(base, 'fake identity header', '/', null, {
      headers: {
        'cf-access-authenticated-user-email': 'user@example.test',
        'x-forwarded-proto': 'https',
      },
    });
    await denied(base, 'different host', '/', valid, {
      headers: { host: 'other.invalid', 'x-forwarded-host': host },
    });
    await denied(base, 'duplicate assertion', '/', [valid, valid]);
    await denied(base, 'expired', '/', sign({ exp: now - 1 }));
    await denied(base, 'wrong audience', '/', sign({ aud: ['b'.repeat(64)] }));
    await denied(base, 'unknown subject', '/', sign({ sub: randomUUID() }));
    const ok = await send(base + '/', { headers: { 'cf-ray': '1234567890abcdef-SOF' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cloudflare-cdn-cache-control'), 'no-store');
    const event = await logged(ok);
    assert.equal(event.decision, 'allow');
    assert.equal(event.operation, 'page');
    assert.equal(event.ray, '1234567890abcdef-SOF');
    const asset = (await ok.text()).match(/src="(\/assets\/[^"]+\.js)"/)[1];
    await denied(base, 'actual browser bundle', asset, null);
    assert.equal((await send(base + asset)).status, 200);
  }
  return {
    settings,
    otherId,
    otherToken,
    startup,
    listen,
    keyTransport,
    send,
    controls,
    checks,
    events,
    logged,
    async stop() {
      console.info = original;
      await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
      temp.remove();
      for (const event of events) {
        journalRecord.parse(event);
        assert.ok(!JSON.stringify(event).includes(subject));
        assert.ok(!JSON.stringify(event).includes('R08_SENTINEL'));
      }
    },
  };
}
