import { createHash, randomUUID } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { UserRole } from './models/user.js';

const ref = z
  .string()
  .regex(/^[0-9a-f]{64}$/)
  .nullable();
const role = z.enum(['basic', 'technician', 'engineer', 'admin']).nullable();
export const journalRecord = z
  .object({
    event: z.enum(['pilot.access', 'wfc.access']),
    environment: z.enum(['production', 'test', 'development', 'unknown']),
    utc: z.string().datetime(),
    requestId: z.string().uuid(),
    ray: z
      .string()
      .regex(/^[0-9a-f]{16,32}(?:-[A-Z]{3})?$/)
      .optional(),
    access: z.enum(['allow', 'deny']).nullable(),
    operation: z.enum([
      'page',
      'asset',
      'session',
      'sign-in',
      'callback',
      'sign-out',
      'local-sign-in',
      'unknown',
      'cables.read',
      'export',
      'role.change',
      'projects.change',
      'login',
      'register',
      'project',
      'api',
    ]),
    actor: ref,
    login: ref,
    project: ref,
    target: ref,
    previousRole: role,
    newRole: role,
    changeRef: ref,
    decision: z.enum(['allow', 'deny', 'error', 'aborted']),
    reason: z.enum([
      'ok',
      'edge',
      'credentials',
      'policy',
      'invalid',
      'limited',
      'failure',
      'closed',
    ]),
    status: z.number().int().min(100).max(599),
  })
  .strict();
export type JournalRecord = z.infer<typeof journalRecord>;
type Context = {
  access: JournalRecord['access'];
  actor?: string;
  login?: string;
  change?: { previous?: UserRole; current: UserRole; ref?: string };
  commit?: () => void;
};
const contexts = new WeakMap<Request, Context>();

// The log reference is never accepted as a login, bearer credential or cookie.
export function reference(id?: string) {
  return typeof id === 'string' && id
    ? createHash('sha256')
        .update('wfc.audit.v1:' + id.toLowerCase())
        .digest('hex')
    : null;
}
export function identify(req: Request, actor: string, login?: string) {
  const context = contexts.get(req);
  if (context) {
    context.actor = actor;
    context.login = login;
  }
}
export function committedRole(
  req: Request,
  previous: UserRole | undefined,
  current: UserRole,
  ref?: string,
) {
  const context = contexts.get(req);
  if (!context) return;
  context.change = { previous, current, ref };
  context.commit?.();
}
export const scopeRecord = z
  .object({
    event: z.literal('pilot.scope'),
    utc: z.string().datetime(),
    requestId: z.string().uuid(),
    actor: ref,
    project: ref,
    operation: z.enum(['apply', 'suspend', 'resume']),
  })
  .strict();

function operation(
  path: string,
  method: string,
  project?: string,
  admin?: string,
): JournalRecord['operation'] {
  if (admin && method === 'PUT')
    return admin.toLowerCase() === 'role' ? 'role.change' : 'projects.change';
  if (/^\/api\/auth\/login\/?$/i.test(path)) return 'login';
  if (/^\/api\/auth\/register\/?$/i.test(path)) return 'register';
  if (!project) return 'api';
  return /\/cables\/?$/i.test(path) ? 'cables.read' : 'project';
}

function outcome(
  status: number,
  closed: boolean,
  edgeDenied: boolean,
  badLogin: boolean,
): Pick<JournalRecord, 'decision' | 'reason'> {
  if (closed) return { decision: 'aborted', reason: 'closed' };
  if (edgeDenied) return { decision: 'deny', reason: 'edge' };
  if (status >= 500) return { decision: 'error', reason: 'failure' };
  if (badLogin || status === 401) return { decision: 'deny', reason: 'credentials' };
  if (status === 403) return { decision: 'deny', reason: 'policy' };
  if (status === 429) return { decision: 'deny', reason: 'limited' };
  if (status >= 400) return { decision: 'deny', reason: 'invalid' };
  return { decision: 'allow', reason: 'ok' };
}

export function observe(
  req: Request,
  res: Response,
  pilot?: { operation: JournalRecord['operation']; ray?: string },
) {
  const path = req.path;
  const project = /^\/api\/projects\/([^/]+)(?:\/|$)/i.exec(path)?.[1];
  const admin = /^\/api\/admin\/users\/([^/]+)\/(role|projects)\/?$/i.exec(path);
  const op = /\/export(?:\/|$)/i.test(path)
    ? 'export'
    : (pilot?.operation ?? operation(path, req.method, project, admin?.[2]));
  const context: Context = { access: pilot ? 'deny' : null };
  contexts.set(req, context);
  const requestId = randomUUID();
  res.set('X-WFC-Request-Id', requestId);
  let emitted = false;
  function record(closed: boolean, committed = false) {
    // A client disconnect cannot hide a role update committed afterwards.
    if (emitted && !committed) return;
    emitted = true;
    const status = committed ? 200 : closed ? 499 : res.statusCode;
    const badLogin = op === 'callback' && res.getHeader('location') === '/?denied';
    const { decision, reason } = outcome(status, closed, context.access === 'deny', badLogin);
    const env = process.env.NODE_ENV;
    const entry: JournalRecord = {
      event: pilot ? 'pilot.access' : 'wfc.access',
      utc: new Date().toISOString(),
      environment:
        env === 'production' || env === 'development' || env === 'test' ? env : 'unknown',
      requestId,
      ray: pilot?.ray,
      access: context.access,
      operation: op,
      actor: reference(context.actor ?? req.userId),
      login: reference(context.login ?? req.loginId),
      project: reference(project),
      target: reference(admin?.[1]),
      previousRole: context.change?.previous ?? null,
      newRole: context.change?.current ?? null,
      changeRef: reference(context.change?.ref),
      decision,
      reason,
      status,
    };
    console.info(JSON.stringify(entry));
  }
  context.commit = () => record(false, true);
  res.once('finish', () => record(false));
  res.once('close', () => {
    if (!res.writableFinished) record(true);
  });
  return context;
}

export const standardJournal: RequestHandler = (req, res, next) => {
  if (/^\/api\//i.test(req.path)) observe(req, res);
  next();
};
