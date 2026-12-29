// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { parsePilot, type EntraSettings } from '../authorization/pilot.js';
import { createPilotApp } from './app.js';
import { verifiedEmployee } from './entra.js';

const tenantId = randomUUID(),
  clientId = randomUUID(),
  groupId = randomUUID(),
  oid = randomUUID();
const userId = randomUUID();
const authentication = {
  mode: 'entra' as const,
  access: {
    team: 'test-team',
    audience: '1'.repeat(64),
    bindings: [{ subject: randomUUID(), userId }],
  } as EntraSettings['access'],
  tenantId,
  clientId,
  groupId,
  origin: 'https://wfc.example.test',
  authContext: 'c7',
};
const settings = {
  projectId: randomUUID(),
  userIds: [userId],
  startsAt: '2026-01-01T10:00:00Z',
  endsAt: '2026-01-01T11:00:00Z',
  fields: ['cableId'],
  authentication,
};
const now = Math.floor(Date.now() / 1000);
const claims = {
  tid: tenantId,
  oid,
  ver: '2.0',
  acct: 0,
  groups: [groupId],
  acrs: ['c7'],
  aud: clientId,
  iat: now,
  exp: now + 60,
};
describe('explicit authentication boundary', () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each([
    undefined,
    null,
    {},
    { mode: 'password' },
    { ...authentication, origin: 'http://localhost' },
    { ...authentication, origin: 'https://wfc.example.test/callback' },
    { ...authentication, origin: 'https://user@wfc.example.test' },
    { ...authentication, tenantId: 'common' },
    { ...authentication, authContext: '' },
    { ...authentication, secret: 'not allowed' },
    { mode: 'local-test', tenantId },
  ])(
    'does not silently enable passwords when mode is missing or invalid (%j)',
    (authentication) => {
      expect(() => parsePilot(JSON.stringify({ ...settings, authentication }))).toThrow(
        'WFC_CABLE_PILOT',
      );
    },
  );
  it('rejects a missing client secret and production password mode', () => {
    vi.stubEnv('WFC_PILOT_ENTRA_SECRET', undefined);
    expect(() => createPilotApp({} as Pool, parsePilot(JSON.stringify(settings)))).toThrow(
      'WFC_PILOT_ENTRA_SECRET',
    );
    vi.stubEnv('NODE_ENV', 'production');
    const config = parsePilot(
      JSON.stringify({ ...settings, authentication: { mode: 'local-test' } }),
    );
    expect(() => createPilotApp({} as Pool, config)).toThrow('isolated tests');
  });
  it('binds by immutable identifiers only', () => {
    expect(verifiedEmployee({ ...claims, email: 'new@example.test' }, authentication)).toEqual({
      tenantId,
      objectId: oid,
      expiresAt: claims.exp * 1000,
    });
  });
  it.each([
    { acct: '1' },
    { acct: undefined },
    { tid: randomUUID() },
    { oid: 'bad' },
    { azp: randomUUID() },
    { aud: [clientId] },
    { groups: [] },
    { hasgroups: true },
    { _claim_names: { groups: 'overage' } },
    { acrs: ['c1'] },
    { acrs: undefined },
    { idp: 'https://sts.windows.net/' + randomUUID() + '/' },
    { ver: '1.0' },
    { iat: now - 600 },
    { iat: now + 120 },
    { exp: now - 1 },
  ])('rejects insufficient identity evidence %j', (change) => {
    expect(() => verifiedEmployee({ ...claims, ...change }, authentication)).toThrow();
  });
});
