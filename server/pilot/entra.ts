import { entraHttp } from './identityHttp.js';
import * as oidc from 'openid-client';
import { randomBytes } from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { EntraSettings } from '../authorization/pilot.js';

const transactionCookie = '__Host-wfc-oidc';
export const sessionCookie = '__Host-wfc-pilot';
export const sessionOptions = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' } as const;
const transactionOptions = { ...sessionOptions, sameSite: 'none' } as const;
const pendingLifetime = 3 * 60_000;

export function cookie(req: Request, name: string) {
  const values = (req.header('cookie') ?? '')
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.startsWith(name + '='));
  const value = values.length === 1 ? values[0].slice(name.length + 1) : '';
  return /^[a-f0-9]{64}$/.test(value) ? value : '';
}

type Transaction = {
  generation: string | undefined;
  userId: string;
  state: string;
  nonce: string;
  verifier: string;
  expiresAt: number;
};
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const claimsSchema = z.object({
  tid: uuid,
  oid: uuid,
  ver: z.literal('2.0'),
  acct: z.union([z.literal('0'), z.literal(0)]),
  idp: z.string().optional(),
  groups: z.array(uuid),
  acrs: z.array(z.string()),
  exp: z.number().int(),
  iat: z.number().int(),
  azp: z.string().optional(),
  aud: z.string(),
  hasgroups: z.never().optional(),
  _claim_names: z.never().optional(),
});
export function verifiedEmployee(input: unknown, settings: EntraSettings) {
  const claims = claimsSchema.parse(input);
  const now = Date.now() / 1000;
  if (
    claims.tid !== settings.tenantId ||
    claims.aud !== settings.clientId ||
    (claims.azp !== undefined && claims.azp !== settings.clientId) ||
    (claims.idp !== undefined &&
      ![
        `https://sts.windows.net/${settings.tenantId}/`,
        `https://login.microsoftonline.com/${settings.tenantId}/v2.0`,
      ].includes(claims.idp)) ||
    !claims.groups.includes(settings.groupId) ||
    !claims.acrs.includes(settings.authContext) ||
    claims.exp <= now ||
    claims.iat > now + 30 ||
    claims.iat < now - 300
  )
    throw Error('Pilot identity rejected');
  return { tenantId: claims.tid, objectId: claims.oid, expiresAt: claims.exp * 1000 };
}

export function createEntra(settings: EntraSettings, secret: string, transport?: oidc.CustomFetch) {
  if (!secret.trim()) throw Error('Missing WFC_PILOT_ENTRA_SECRET');
  const base = 'https://login.microsoftonline.com/' + settings.tenantId;
  const callback = settings.origin + '/api/auth/callback';
  const client = new oidc.Configuration(
    {
      issuer: base + '/v2.0',
      authorization_endpoint: base + '/oauth2/v2.0/authorize',
      token_endpoint: base + '/oauth2/v2.0/token',
      jwks_uri: base + '/discovery/v2.0/keys',
    },
    settings.clientId,
    { client_secret: secret, id_token_signed_response_alg: 'RS256' },
  );
  client.timeout = 8;
  client[oidc.customFetch] = entraHttp(settings, secret, transport);
  oidc.enableNonRepudiationChecks(client);
  const pending = new Map<string, Transaction>();
  return {
    async start(res: Response, userId: string, generation: string | undefined) {
      const now = Date.now();
      for (const [key, item] of pending) if (item.expiresAt <= now) pending.delete(key);
      if (pending.size >= 256) {
        res.sendStatus(429);
        return;
      }
      const key = randomBytes(32).toString('hex');
      const tx = {
        generation,
        userId,
        state: oidc.randomState(),
        nonce: oidc.randomNonce(),
        verifier: oidc.randomPKCECodeVerifier(),
        expiresAt: now + pendingLifetime,
      };
      pending.set(key, tx);
      const url = oidc.buildAuthorizationUrl(client, {
        redirect_uri: callback,
        response_type: 'code',
        response_mode: 'form_post',
        scope: 'openid profile',
        state: tx.state,
        nonce: tx.nonce,
        code_challenge_method: 'S256',
        code_challenge: await oidc.calculatePKCECodeChallenge(tx.verifier),
        claims: JSON.stringify({
          id_token: {
            acrs: { essential: true, value: settings.authContext },
            acct: { essential: true },
          },
        }),
      });
      res.cookie(transactionCookie, key, { ...transactionOptions, maxAge: pendingLifetime });
      res.redirect(303, url.href);
    },
    async finish(req: Request, res: Response, userId: string) {
      const key = cookie(req, transactionCookie);
      const tx = pending.get(key);
      pending.delete(key);
      res.clearCookie(transactionCookie, transactionOptions);
      if (
        !tx ||
        tx.userId !== userId ||
        tx.expiresAt <= Date.now() ||
        !req.is('application/x-www-form-urlencoded')
      )
        throw Error('No active sign-in');
      const body = z.record(z.string()).parse(req.body);
      if (!body.code || body.error || body.state !== tx.state) throw Error('Invalid sign-in');
      const result = await oidc.authorizationCodeGrant(
        client,
        new Request(callback, {
          method: 'POST',
          body: new URLSearchParams(body),
        }),
        { pkceCodeVerifier: tx.verifier, expectedState: tx.state, expectedNonce: tx.nonce },
      );
      if (tx.expiresAt <= Date.now()) throw Error('Sign-in expired');
      return { ...verifiedEmployee(result.claims(), settings), generation: tx.generation };
    },
  };
}
