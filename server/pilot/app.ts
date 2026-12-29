import { identify } from '../securityJournal.js';
import { pilotSecret } from './secrets.js';
import { pilotBoundary } from './operations.js';
import { accessBoundary, accessGrant } from './access.js';
import type { FetchImplementation } from 'jose';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import bcrypt from 'bcryptjs';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { pilotFields, type PilotSession } from '../../shared/cablePilot.js';
import { permitsPilot, type PilotConfig } from '../authorization/pilot.js';
import { loginSchema } from '../authorization/login.js';
import { cookie, createEntra, sessionCookie, sessionOptions } from './entra.js';
import type { CustomFetch } from 'openid-client';
import {
  assigned,
  cablePage,
  linkedActor,
  loginGeneration,
  pageContract,
  type PilotActor,
} from './repository.js';

const pageRequest = z
  .object({
    q: z
      .string()
      .max(120)
      .refine((value) => !/\p{Cc}/u.test(value))
      .transform((value) => value.trim())
      .default(''),
    sort: z.enum(pilotFields).default('cableId'),
    direction: z.enum(['asc', 'desc']).default('asc'),
    page: z
      .string()
      .regex(/^[1-9][0-9]{0,7}$/)
      .default('1')
      .transform(Number),
  })
  .strict();
const localLifetime = 15 * 60_000;
const enterpriseLifetime = 4 * 60_000;
const deny = (res: Response) => res.status(403).json({ error: 'Access denied' });

// A separate, single-process listener. No ordinary JWT, viewer cookie, internal
// service router or worker is registered here. Restarting it ends all sessions.
export function createPilotApp(
  pool: Pool,
  config: PilotConfig,
  assets?: string,
  transport?: CustomFetch,
  accessTransport?: FetchImplementation,
) {
  const auth = config.authentication;
  const secret = pilotSecret('WFC_PILOT_ENTRA_SECRET');
  if (auth.mode === 'local-test' && (secret !== undefined || process.env.NODE_ENV === 'production'))
    throw Error('Local pilot sign-in is only for isolated tests');
  const entra = auth.mode === 'entra' ? createEntra(auth, secret ?? '', transport) : null;
  const app = express();
  const responsePage = pageContract(config.fields);
  const activeReads = new Map<string, number>();
  const sessions = new Map<string, PilotActor & { expiresAt: number; trace: string }>();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('query parser', 'simple');
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; connect-src 'self'; worker-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
    });
    next();
  });
  if (auth.mode === 'entra') {
    app.use(accessBoundary(config, accessTransport));
    app.use((req, _res, next) => {
      const session = sessions.get(sessionKey(req));
      if (session && session.expiresAt > Date.now()) identify(req, session.userId, session.trace);
      next();
    });
  }
  app.use(pilotBoundary(auth));
  if (assets) {
    app.get('/', (_req, res) => res.sendFile(join(assets, 'index.html'), { cacheControl: false }));
    app.use(
      '/assets',
      express.static(join(assets, 'assets'), {
        index: false,
        redirect: false,
        cacheControl: false,
      }),
    );
  }
  function sessionKey(req: Request) {
    if (!entra) return req.header('authorization')?.match(/^Bearer ([0-9a-f]{64})$/i)?.[1] ?? '';
    const key = cookie(req, sessionCookie);
    const grant = accessGrant(req);
    return grant && sessions.get(key)?.userId === grant.userId ? key : '';
  }
  function publicSession(expiresAt: number): PilotSession {
    return { projectId: config.projectId, fields: config.fields, expiresAt };
  }
  function allowed(
    req: Request,
    key: string,
    session: PilotActor & { expiresAt: number },
    projectId: string,
  ) {
    const now = Date.now();
    return (
      (!entra || accessGrant(req)?.userId === session.userId) &&
      sessions.get(key) === session &&
      now < session.expiresAt &&
      permitsPilot(config, session.userId, projectId, now)
    );
  }
  async function issue(actor: PilotActor, validUntil = Infinity) {
    if (!(await assigned(pool, config, actor))) return;
    const now = Date.now();
    if (!permitsPilot(config, actor.userId, config.projectId, now)) return;
    const expiresAt = Math.min(
      config.endsAt,
      now + (entra ? enterpriseLifetime : localLifetime),
      validUntil,
    );
    if (expiresAt <= now) return;
    for (const [key, session] of sessions) {
      if (session.expiresAt <= now || session.userId === actor.userId) sessions.delete(key);
    }
    const token = randomBytes(32).toString('hex');
    sessions.set(token, { ...actor, expiresAt, trace: randomUUID() });
    return { token, expiresAt };
  }

  if (entra && auth.mode === 'entra') {
    app.get('/api/auth/entra', async (req, res) => {
      // Do not restore an earlier identity if a subsequent sign-in fails.
      sessions.delete(sessionKey(req));
      res.clearCookie(sessionCookie, sessionOptions);
      if (Date.now() < config.startsAt || Date.now() >= config.endsAt) {
        deny(res);
        return;
      }
      try {
        const edge = accessGrant(req);
        if (!edge) {
          deny(res);
          return;
        }
        const generation = await loginGeneration(pool, edge.userId, auth.tenantId);
        await entra.start(res, edge.userId, generation);
      } catch {
        res.sendStatus(503);
      }
    });
    app.post(
      '/api/auth/callback',
      express.urlencoded({ extended: false, limit: '12kb', parameterLimit: 16 }),
      async (req, res) => {
        try {
          const edge = accessGrant(req);
          if (!edge) {
            deny(res);
            return;
          }
          const employee = await entra.finish(req, res, edge.userId);
          const actor = await linkedActor(pool, employee.tenantId, employee.objectId);
          const value =
            actor &&
            actor.userId === edge.userId &&
            employee.generation &&
            employee.generation === actor.generation &&
            (await issue(actor, Math.min(employee.expiresAt, edge.expiresAt)));
          if (value) {
            identify(req, edge.userId, sessions.get(value.token)?.trace);
            sessions.delete(sessionKey(req));
            res.cookie(sessionCookie, value.token, {
              ...sessionOptions,
              maxAge: value.expiresAt - Date.now(),
            });
            res.redirect(303, '/');
            return;
          }
        } catch {
          /* No claims, codes, credentials or provider errors in logs or responses. */
        }
        res.redirect(303, '/?denied');
      },
    );
  } else {
    app.post('/api/auth/login', express.json({ limit: '4kb' }), async (req, res) => {
      const input = loginSchema.safeParse(req.body);
      if (!input.success) {
        res.sendStatus(400);
        return;
      }
      try {
        const {
          rows: [user],
        } = await pool.query<{ id: string; password_hash: string }>(
          'SELECT id, password_hash FROM users WHERE email = $1 AND id = ANY($2::uuid[])',
          [input.data.email.toLowerCase(), config.userIds],
        );
        const value =
          user &&
          (await bcrypt.compare(input.data.password, user.password_hash)) &&
          (await issue({ userId: user.id }));
        if (!value) {
          deny(res);
          return;
        }
        res.json({ ...publicSession(value.expiresAt), token: value.token });
      } catch {
        res.sendStatus(503);
      }
    });
  }

  app.get('/api/auth/session', async (req, res) => {
    const key = sessionKey(req);
    const session = sessions.get(key);
    try {
      if (
        session &&
        allowed(req, key, session, config.projectId) &&
        (await assigned(pool, config, session)) &&
        allowed(req, key, session, config.projectId)
      ) {
        res.json({ mode: auth.mode, session: publicSession(session.expiresAt) });
        return;
      }
      sessions.delete(key);
      res.json({ mode: auth.mode });
    } catch {
      res.sendStatus(503);
    }
  });

  app.post('/api/auth/logout', (req, res) => {
    if (auth.mode === 'entra') {
      if (req.header('origin') !== auth.origin || req.header('x-wfc-logout') !== '1') {
        deny(res);
        return;
      }
      res.clearCookie(sessionCookie, sessionOptions);
    }
    sessions.delete(sessionKey(req));
    res.sendStatus(204);
  });
  app.get('/api/projects/:projectId/cables', async (req, res) => {
    const key = sessionKey(req);
    const session = sessions.get(key);
    if (!session) {
      res.sendStatus(401);
      return;
    }
    if (!allowed(req, key, session, req.params.projectId)) {
      sessions.delete(key);
      deny(res);
      return;
    }
    const input = pageRequest.safeParse(req.query);
    if (!input.success || !config.fields.includes(input.data.sort)) {
      res.sendStatus(400);
      return;
    }
    const count = activeReads.get(session.userId) ?? 0;
    if (count >= 2) {
      res.set('Retry-After', '2').sendStatus(429);
      return;
    }
    activeReads.set(session.userId, count + 1);
    try {
      const page = await cablePage(pool, config, session, input.data);
      // A slow page can finish after a committed role/assignment change. Take
      // a fresh snapshot after the query, before sending even the total count.
      if (
        !page ||
        !allowed(req, key, session, req.params.projectId) ||
        !(await assigned(pool, config, session)) ||
        !allowed(req, key, session, req.params.projectId)
      ) {
        sessions.delete(key);
        deny(res);
        return;
      }
      res.json(responsePage.parse(page));
    } catch {
      res.sendStatus(503);
    } finally {
      const remaining = (activeReads.get(session.userId) ?? 1) - 1;
      if (remaining) activeReads.set(session.userId, remaining);
      else activeReads.delete(session.userId);
    }
  });
  app.use((_req, res) => {
    deny(res);
  });
  const errors: ErrorRequestHandler = (_error, _req, res, _next) => {
    res.sendStatus(400);
  };
  app.use(errors);
  return app;
}
