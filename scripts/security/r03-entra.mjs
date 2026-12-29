import { retestScope } from './r10-retest.mjs';
import { testRecovery } from './r09-recovery.mjs';
import { testIntegrations } from './r08-integrations.mjs';
import { configureReader, testStorage } from './r06-storage.mjs';
// Runs only inside the disposable PostgreSQL fixture from r02-pilot.mjs.
// All ID tokens are signed by ephemeral test keys. No network calls to Microsoft.
import { randomUUID, generateKeyPairSync, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { testSessions } from './r05-sessions.mjs';
import { testGateway } from './r04-origin.mjs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { createPilotApp } from '../../server/pilot/app.ts';
import { parsePilot } from '../../server/authorization/pilot.ts';

export async function testEntra({ pool, reader, settings, browser, restorePilot }) {
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, 'wfc_r02');
  const sql = await readFile(new URL('../../server/pilot/identity.sql', import.meta.url), 'utf8');
  await pool.query(sql);
  await pool.query(sql);

  const tenantId = randomUUID(),
    objectId = randomUUID(),
    clientId = randomUUID(),
    groupId = randomUUID();
  const provision = async () =>
    (await pool.query('SELECT wfc_pilot_provision($1,$2) AS id', [tenantId, objectId])).rows[0].id;
  const [id, duplicate] = await Promise.all([provision(), provision()]);
  assert.equal(id, duplicate);
  assert.deepEqual((await pool.query('SELECT role,is_admin FROM users WHERE id=$1', [id])).rows, [
    { role: 'basic', is_admin: false },
  ]);
  assert.equal(
    (await pool.query('SELECT 1 FROM user_project_access WHERE user_id=$1', [id])).rowCount,
    0,
  );
  await assert.rejects(
    pool.query('UPDATE wfc_pilot_identities SET object_id=$1 WHERE user_id=$2', [randomUUID(), id]),
    /Immutable/,
  );
  const enable = (enabled) =>
    pool.query('UPDATE wfc_pilot_identities SET enabled=$1 WHERE user_id=$2', [enabled, id]);
  const origin = 'https://pilot.example.test';
  const gateway = testGateway(id);
  const authentication = {
    access: gateway.settings,
    mode: 'entra',
    tenantId,
    clientId,
    groupId,
    origin,
    authContext: 'c1',
  };
  const config = parsePilot(
    JSON.stringify({ ...settings, userIds: [id, gateway.otherId], authentication }),
  );
  const secret = randomUUID();
  process.env.WFC_PILOT_ENTRA_SECRET = secret;
  const issuer = 'https://login.microsoftonline.com/' + tenantId;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const keys = [
    { ...publicKey.export({ format: 'jwk' }), kid: 'fixture', use: 'sig', alg: 'RS256' },
  ];
  let pending;
  let exchanges = 0;
  let identityCalls = 0;
  const accessTransport = (...args) => {
    identityCalls++;
    return gateway.keyTransport(...args);
  };
  const transport = async (url, options) => {
    identityCalls++;
    if (String(url) === issuer + '/discovery/v2.0/keys') return Response.json({ keys });
    assert.equal(String(url), issuer + '/oauth2/v2.0/token');
    const params = new URLSearchParams(options.body);
    assert.equal(params.get('client_secret'), secret);
    assert.equal(params.get('client_id'), clientId);
    assert.equal(params.get('code'), pending.code);
    assert.equal(params.get('redirect_uri'), origin + '/api/auth/callback');
    assert.equal(
      createHash('sha256').update(params.get('code_verifier')).digest('base64url'),
      pending.challenge,
    );
    exchanges++;
    const claims = {
      iss: issuer + '/v2.0',
      aud: clientId,
      sub: 'opaque-subject',
      exp: Math.floor(Date.now() / 1000) + 600,
      tid: tenantId,
      oid: objectId,
      ver: '2.0',
      acct: '0',
      groups: [groupId],
      acrs: ['c1'],
      nonce: pending.nonce,
      email: 'member@fixture.invalid',
      ...pending.changes,
    };
    const id_token = jwt.sign(claims, pending.wrongKey ? otherKey : privateKey, {
      algorithm: 'RS256',
      keyid: 'fixture',
    });
    return Response.json({
      access_token: 'unused',
      token_type: 'Bearer',
      expires_in: 600,
      id_token,
    });
  };
  const fetch = gateway.send;
  const listen = (database = reader, policy = config) =>
    gateway.listen(
      createPilotApp(database, policy, resolve('pilot/dist'), transport, accessTransport),
      policy,
    );
  const outcomes = [];
  try {
    const { apply, results } = await configureReader(pool, reader, config);
    await gateway.startup(config, reader.options.connectionString);
    const base = await listen(),
      second = await listen();
    const sheet = '/api/projects/' + settings.projectId + '/cables';
    await gateway.controls(base, sheet);
    const get = (host, path, cookie = '') =>
      fetch(host + path, { headers: { cookie }, redirect: 'manual' });
    const setCookie = (response, name) =>
      response.headers.getSetCookie().find((s) => s.startsWith(name + '='));
    function begin(target, changes = {}, wrongKey = false) {
      const url = new URL(target),
        params = url.searchParams;
      assert.equal(url.origin + url.pathname, issuer + '/oauth2/v2.0/authorize');
      assert.deepEqual([...params.keys()].sort(), [
        'claims',
        'client_id',
        'code_challenge',
        'code_challenge_method',
        'nonce',
        'redirect_uri',
        'response_mode',
        'response_type',
        'scope',
        'state',
      ]);
      assert.equal(params.get('client_id'), clientId);
      assert.equal(params.get('scope'), 'openid profile');
      assert.equal(params.get('response_type'), 'code');
      assert.equal(params.get('code_challenge_method'), 'S256');
      assert.equal(params.get('response_mode'), 'form_post');
      assert.equal(params.get('redirect_uri'), origin + '/api/auth/callback');
      assert.ok(JSON.parse(params.get('claims')).id_token.acrs.essential);
      pending = {
        code: randomUUID(),
        nonce: params.get('nonce'),
        challenge: params.get('code_challenge'),
        changes,
        wrongKey,
      };
      return { code: pending.code, state: params.get('state') };
    }
    const callback = (host, cookie, body, token) =>
      fetch(
        host + '/api/auth/callback',
        {
          method: 'POST',
          headers: { cookie },
          body: new URLSearchParams(body),
          redirect: 'manual',
        },
        token,
      );
    async function login(label, allowed, changes = {}, opts = {}) {
      const host = opts.host ?? base;
      const response = await fetch(host + '/api/auth/entra', {}, opts.startToken);
      assert.equal(response.status, 303);
      const body = begin(response.headers.get('location'), changes, opts.wrongKey);
      const flow = setCookie(response, '__Host-wfc-oidc');
      assert.ok(
        flow.includes('HttpOnly') && flow.includes('Secure') && flow.includes('SameSite=None'),
      );
      const cookie = opts.noCookie ? '' : flow.split(';')[0];
      if (opts.wrongState) body.state = randomUUID();
      await opts.beforeCallback?.();
      const result = await callback(host, cookie, body, opts.finishToken);
      assert.equal(result.status, 303, label);
      assert.equal(result.headers.get('location'), allowed ? '/' : '/?denied', label);
      const session = setCookie(result, '__Host-wfc-pilot');
      assert.equal(Boolean(session), allowed, label);
      outcomes.push(label);
      if (!allowed) return;
      assert.ok(
        session.includes('HttpOnly') &&
          session.includes('Secure') &&
          session.includes('SameSite=Lax'),
      );
      assert.equal((await callback(host, cookie, body)).headers.get('location'), '/?denied');
      return session.split(';')[0];
    }
    const path = '/api/auth/session';
    assert.deepEqual(await (await get(base, path)).json(), { mode: 'entra' });
    assert.equal((await fetch(base + '/api/auth/login', { method: 'POST' })).status, 403);
    assert.equal((await fetch(base + '/api/auth/register', { method: 'POST' })).status, 403);
    await login('disabled by default', false);
    await enable(true);
    await login('no project', false);
    await pool.query('INSERT INTO user_project_access(user_id,project_id) VALUES($1,$2)', [
      id,
      settings.projectId,
    ]);
    await login(
      'Access subject changed during sign-in',
      false,
      {},
      { finishToken: gateway.otherToken },
    );
    await login(
      'Access and Entra profiles differ',
      false,
      {},
      { startToken: gateway.otherToken, finishToken: gateway.otherToken },
    );
    const good = await login('approved employee', true);
    assert.equal(
      (await fetch(base + sheet, { headers: { cookie: good } }, gateway.otherToken)).status,
      401,
    );
    assert.equal((await fetch(base + sheet, { headers: { cookie: good } }, null)).status, 403);
    const metadata = await (await get(base, path, good)).json();
    assert.equal(metadata.session.projectId, settings.projectId);
    assert.ok(!('token' in metadata.session));
    assert.ok(metadata.session.expiresAt <= Date.now() + 240000);
    assert.equal((await get(base, sheet, good)).status, 200);
    const before = exchanges;
    await login('wrong state', false, {}, { wrongState: true });
    await login('missing browser binding', false, {}, { noCookie: true });
    assert.equal(exchanges, before);
    await login('untrusted signature', false, {}, { wrongKey: true });
    for (const [label, changes] of [
      ['guest', { acct: '1' }],
      ['unknown account type', { acct: undefined }],
      ['external identity', { idp: 'live.com' }],
      ['other tenant', { tid: randomUUID() }],
      ['other application', { aud: randomUUID() }],
      ['other issuer', { iss: issuer + '/other' }],
      ['missing group', { groups: [] }],
      ['incomplete membership', { hasgroups: true }],
      ['missing MFA context', { acrs: [] }],
      ['wrong context', { acrs: ['c2'] }],
      ['new oid same email', { oid: randomUUID() }],
      ['wrong nonce', { nonce: randomUUID() }],
      ['expired token', { exp: 1 }],
      ['future token', { nbf: Math.floor(Date.now() / 1000) + 900 }],
    ])
      await login(label, false, changes);
    const first = await login('renamed email', true, { email: 'renamed@fixture.invalid' });
    assert.equal((await get(base, sheet, good)).status, 401);
    const another = await login('independent HTTPS instance', true, {}, { host: second });
    assert.equal((await get(second, sheet, another)).status, 200);
    await enable(false);
    assert.equal((await get(base, sheet, first)).status, 403);
    await login('disabled after login', false);
    await enable(true);
    assert.equal((await get(second, sheet, another)).status, 403);
    const end = await login('restored with fresh session', true);
    const logout = (headers) =>
      fetch(base + '/api/auth/logout', { method: 'POST', headers: { cookie: end, ...headers } });
    assert.equal((await logout({ origin: 'https://other.invalid' })).status, 403);
    assert.equal((await get(base, sheet, end)).status, 200);
    assert.equal((await logout({ origin, 'x-wfc-logout': '1' })).status, 204);
    assert.equal((await get(base, sheet, end)).status, 401);
    const sessions = await testSessions({
      pool,
      reader,
      config,
      id,
      login,
      enable,
      fetch,
      get,
      base,
      second,
      sheet,
    });
    const storage = await testStorage({
      pool,
      reader,
      config,
      base,
      fetch,
      login,
      second,
      cookie: await login('storage controls', true),
      sheet,
      apply,
    });
    const integrations = await testIntegrations({
      pool,
      reader,
      config,
      id,
      base,
      sheet,
      fetch,
      cookie: await login('isolated integrations', true),
      countIdentity: () => identityCalls,
    });
    const recovery = await testRecovery({
      pool,
      reader,
      config,
      id,
      apply,
      login,
      listen,
      base,
      second,
      sheet,
      fetch,
      get,
      gateway,
      restorePilot,
      sql,
    });
    const finalScope = await retestScope({
      pool,
      reader,
      config,
      id,
      login,
      listen,
      apply,
      base,
      fetch,
      gateway,
    });
    if (browser) {
      const { testCorporateBrowser } = await import('./r02-browser.mjs');
      await testCorporateBrowser(base, origin, begin, enable, fetch);
    }
    return {
      finalScope,
      recovery,
      integrations,
      storage: { ...results, ...storage },
      sessions,
      outcomes,
      edgeDenials: gateway.checks,
      transportTLS: true,
      productionEntryPointTLS: true,
      signedExchanges: exchanges,
      browser,
      revocationAcrossInstances: true,
      localLoginBlocked: true,
      identityProvisioning: true,
    };
  } finally {
    delete process.env.WFC_PILOT_ENTRA_SECRET;
    await gateway.stop();
  }
}
