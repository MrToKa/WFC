// @vitest-environment node
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessVerifier } from './access.js';
import { parsePilot, type AccessSettings } from '../authorization/pilot.js';

const subject = randomUUID(),
  userId = randomUUID(),
  team = 'test-wfc',
  audience = '1'.repeat(64);
const access: AccessSettings = { team, audience, bindings: [{ subject, userId }] };
const issuer = 'https://test-wfc.cloudflareaccess.com';
const authentication = {
  mode: 'entra',
  clientId: randomUUID(),
  tenantId: randomUUID(),
  groupId: randomUUID(),
  origin: 'https://wfc.example.test',
  authContext: 'c1',
  access,
};
const config = {
  authentication,
  userIds: [userId],
  projectId: randomUUID(),
  fields: ['cableId'],
  startsAt: '2026-01-01T10:00:00Z',
  endsAt: '2026-01-01T11:00:00Z',
};
const pair = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
const first = pair(),
  second = pair();
const now = Math.floor(Date.now() / 1000);
const key = (value = first, kid = 'first') => ({
  ...value.publicKey.export({ format: 'jwk' }),
  kid,
  use: 'sig',
  alg: 'RS256',
});
const sign = (
  claims: Record<string, unknown> = {},
  signer = first,
  kid: string | undefined = 'first',
) =>
  jwt.sign(
    Object.fromEntries(
      Object.entries({
        type: 'app',
        sub: subject,
        iss: issuer,
        aud: [audience],
        iat: now - 5,
        exp: now + 600,
        ...claims,
      }).filter(([, v]) => v !== undefined),
    ),
    signer.privateKey,
    { algorithm: 'RS256', keyid: kid },
  );
const transport = async () => Response.json({ keys: [key()] });
describe('pilot Access assertion', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it('only reads the team keys and returns the mapped account and deadline', async () => {
    const load = vi.fn(transport);
    const verify = accessVerifier(access, load);
    expect(await verify(sign())).toEqual({ userId, expiresAt: (now + 600) * 1000 });
    await verify(sign());
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(
      issuer + '/cdn-cgi/access/certs',
      expect.objectContaining({ redirect: 'manual' }),
    );
  });
  it.each([
    { aud: ['other'] },
    { aud: [audience, 'other'] },
    { aud: audience },
    { iss: issuer + '/' },
    { sub: '' },
    { sub: randomUUID() },
    { type: 'org' },
    { common_name: 'service-token' },
    { exp: now - 1 },
    { exp: undefined },
    { iat: now + 300 },
    { nbf: now + 300 },
  ])('denies claims %j', async (claims) => {
    await expect(accessVerifier(access, transport)(sign(claims))).rejects.toThrow();
  });
  it('requires an issuer key and a valid signature', async () => {
    const verify = accessVerifier(access, transport);
    for (const input of ['not-a-token', sign({}, second), sign({}, second, 'different')]) {
      await expect(verify(input)).rejects.toThrow();
    }
  });
  it('refuses stale keys when refresh fails, recovers on rotation and retires the old key', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const load = vi
      .fn(transport)
      .mockImplementationOnce(transport)
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockImplementation(async () => Response.json({ keys: [key(second, 'second')] }));
    const verify = accessVerifier(access, load);
    await verify(sign());
    vi.setSystemTime(Date.now() + 61000);
    await expect(verify(sign())).rejects.toThrow();
    expect((await verify(sign({}, second, 'second'))).userId).toBe(userId);
    await expect(verify(sign())).rejects.toThrow();
    expect(load).toHaveBeenCalledTimes(3);
  });
  it.each([
    undefined,
    { ...access, team: 'team.example.invalid' },
    { ...access, audience: 'other' },
    { ...access, bindings: [] },
    { ...access, bindings: [{ subject, userId: randomUUID() }] },
    {
      ...access,
      bindings: [
        { subject, userId },
        { subject, userId: randomUUID() },
      ],
    },
    {
      ...access,
      bindings: [
        { subject, userId },
        { subject: randomUUID(), userId },
      ],
    },
    { ...access, jwksUri: 'https://example.test/keys' },
  ])('rejects invalid trust configuration %j', (bad) => {
    expect(() =>
      parsePilot(JSON.stringify({ ...config, authentication: { ...authentication, access: bad } })),
    ).toThrow();
  });
});
