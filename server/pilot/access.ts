import { accessHttp } from './identityHttp.js';
import { pilotOperation } from './operations.js';
import { observe } from '../securityJournal.js';
import { TLSSocket } from 'node:tls';
import type { Request, RequestHandler } from 'express';
import { createRemoteJWKSet, customFetch, jwtVerify, type FetchImplementation } from 'jose';
import type { AccessSettings, PilotConfig } from '../authorization/pilot.js';

type Grant = { userId: string; expiresAt: number };
const grants = new WeakMap<Request, Grant>();

export function accessGrant(req: Request) {
  const grant = grants.get(req);
  return grant && grant.expiresAt > Date.now() ? grant : undefined;
}

// Only the server configuration chooses an issuer and keys. No redirects,
// embedded keys, identity headers or cookies are used as trust anchors.
export function accessVerifier(settings: AccessSettings, transport?: FetchImplementation) {
  const issuer = 'https://' + settings.team + '.cloudflareaccess.com';
  const keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', issuer), {
    timeoutDuration: 4000,
    cacheMaxAge: 60_000,
    cooldownDuration: 60_000,
    [customFetch]: accessHttp(settings, transport),
  });
  const accounts = new Map(settings.bindings.map((row) => [row.subject, row.userId]));
  return async (token: string): Promise<Grant> => {
    const { payload, protectedHeader } = await jwtVerify(token, keys, {
      algorithms: ['RS256'],
      issuer,
      audience: settings.audience,
      requiredClaims: ['sub', 'iat', 'exp', 'type'],
    });
    const userId = payload.sub && accounts.get(payload.sub);
    const now = Date.now() / 1000;
    if (
      !userId ||
      !protectedHeader.kid ||
      payload.type !== 'app' ||
      payload.common_name ||
      !Array.isArray(payload.aud) ||
      payload.aud.length !== 1 ||
      !Number.isSafeInteger(payload.iat) ||
      payload.iat! > now ||
      !Number.isSafeInteger(payload.exp) ||
      payload.exp! <= now
    )
      throw Error('Invalid Access assertion');
    return { userId, expiresAt: payload.exp! * 1000 };
  };
}

function oneHeader(req: Request, name: string) {
  const values = req.headersDistinct[name];
  return values?.length === 1 ? values[0] : undefined;
}

// Mount first, including before public assets, the sign-in form and body parsers.
export function accessBoundary(
  config: PilotConfig,
  transport?: FetchImplementation,
): RequestHandler {
  const auth = config.authentication;
  if (auth.mode !== 'entra') throw Error('Missing Access settings');
  const host = new URL(auth.origin).hostname;
  const verify = accessVerifier(auth.access, transport);
  return async (req, res, next) => {
    const operation = pilotOperation(auth.mode, req.method, req.path);
    const ray = oneHeader(req, 'cf-ray');
    const correlation = ray && /^[0-9a-f]{16,32}(?:-[A-Z]{3})?$/.test(ray) ? ray : undefined;
    res.set({
      'Strict-Transport-Security': 'max-age=31536000',
      'CDN-Cache-Control': 'no-store',
      'Cloudflare-CDN-Cache-Control': 'no-store',
    });
    const journal = observe(req, res, { operation, ray: correlation });
    const assertion = oneHeader(req, 'cf-access-jwt-assertion');
    const socket = req.socket;
    if (
      !(socket instanceof TLSSocket) ||
      !socket.encrypted ||
      !('servername' in socket) ||
      socket.servername !== host ||
      oneHeader(req, 'host')?.toLowerCase() !== host ||
      !assertion ||
      Date.now() < config.startsAt ||
      Date.now() >= config.endsAt
    ) {
      res.sendStatus(403);
      return;
    }
    try {
      const grant = await verify(assertion);
      if (!config.userIds.includes(grant.userId) || Date.now() >= config.endsAt) {
        res.sendStatus(403);
        return;
      }
      grants.set(req, grant);
      journal.actor = grant.userId;
    } catch {
      res.sendStatus(403);
      return;
    }
    journal.access = 'allow';
    next();
  };
}
