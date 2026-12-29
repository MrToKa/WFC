import { canGlobal, canProject, projectScope } from './authorization/policy.js';
import { projectOperation } from './authorization/routes.js';
import type { NextFunction, Request, Response } from 'express';
import { verifyAccessToken } from './auth.js';
import { pool } from './db.js';
import { resolveUserRole, type UserRow } from './models/user.js';
import { z } from 'zod';

export type AuthenticatedRequest = Request;

export function authenticate(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const authHeader = req.header('authorization') ?? '';
  const token = /^Bearer\s+(\S+)$/i.exec(authHeader.trim())?.[1];

  if (!token) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const payload = verifyAccessToken(token);
    req.userId = payload.sub;
    req.userEmail = payload.email;
    req.loginId =
      typeof payload.jti === 'string' && z.string().uuid().safeParse(payload.jti).success
        ? payload.jti
        : undefined;
    req.loginExpiresAt =
      typeof payload.exp === 'number' && Number.isSafeInteger(payload.exp)
        ? payload.exp * 1000
        : undefined;
    // Nested routers must preserve permissions already resolved from the database.
    if (!req.role) req.isAdmin = payload.isAdmin === true;
    next();
  } catch (error) {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  try {
    const result = await pool.query<{ is_admin: boolean }>(
      `SELECT is_admin FROM users WHERE id = $1`,
      [req.userId],
    );

    const isAdmin = result.rows[0]?.is_admin ?? false;

    if (!canGlobal(resolveUserRole({ is_admin: isAdmin }), 'admin.manage')) {
      res.status(403).json({ error: 'Admin access required' });
      return;
    }

    req.isAdmin = true;
    req.role = 'admin';
    next();
  } catch (error) {
    console.error('Admin check failed', error);
    res.status(500).json({ error: 'Failed to verify admin access' });
  }
}

// Resolve permissions from the current account, never from a potentially stale JWT role.
export async function loadCurrentUserRole(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.userId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  try {
    const result = await pool.query<Pick<UserRow, 'is_admin' | 'role'>>(
      'SELECT is_admin, role FROM users WHERE id = $1',
      [req.userId],
    );
    if (!result.rows[0]) {
      res.status(401).json({ error: 'Account no longer exists' });
      return;
    }
    req.isAdmin = result.rows[0].is_admin;
    req.role = resolveUserRole(result.rows[0]);
    next();
  } catch (error) {
    console.error('Account access check failed', error);
    res.status(500).json({ error: 'Failed to verify account access' });
  }
}

// Collection routes have no project ID. The next mount checks every project operation.
export function requireProjectReadOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.path !== '/') return next();
  if (
    (['GET', 'HEAD'].includes(req.method) && canGlobal(req.role, 'projects.list')) ||
    (req.method === 'POST' && canGlobal(req.role, 'projects.create'))
  )
    return next();
  res.status(403).json({ error: 'This role has read-only project access' });
}

export async function requireProjectExport(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const grant = req.projectGrant;
  await loadCurrentUserRole(req, res, () => {
    if (
      grant &&
      req.role &&
      ['cables.export', 'reports.generate', 'trays.export', 'cableTypes.export'].includes(
        grant.permission,
      ) &&
      grant.userId === req.userId &&
      grant.projectId === req.params.projectId &&
      canProject({ ...grant, role: req.role }, grant.permission)
    )
      next();
    else
      res
        .status(403)
        .json({ error: 'Export requires administrator, Engineer or Technician access' });
  });
}

export function requireProjectEdit(req: Request, res: Response, next: NextFunction): void {
  if (req.canEditProject) next();
  else res.status(403).json({ error: 'Project editing permission required' });
}

export async function requireCatalogAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  await loadCurrentUserRole(req, res, () => {
    const operation = ['GET', 'HEAD'].includes(req.method) ? 'catalog.read' : 'catalog.write';
    if (canGlobal(req.role, operation)) next();
    else res.status(403).json({ error: 'Catalog changes require administrator access' });
  });
}

export async function requireProjectAccess(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  req.canEditProject = false;
  req.projectGrant = undefined;
  const { projectId } = req.params;
  const { userId, role } = req;
  if (!userId) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (!z.string().uuid().safeParse(projectId).success) {
    res.status(400).json({ error: 'Invalid project ID' });
    return;
  }
  const permission = projectOperation(req.method, req.path, req.query?.view);
  if (
    !role ||
    (role === 'admin' && req.isAdmin !== true) ||
    !permission ||
    projectScope(role, permission) === 'deny'
  ) {
    res.status(403).json({ error: 'This action or project section requires administrator access' });
    return;
  }
  try {
    const assigned =
      role !== 'admin' &&
      (
        await pool.query(
          'SELECT 1 FROM user_project_access WHERE user_id = $1 AND project_id = $2',
          [userId, projectId],
        )
      ).rows.length > 0;
    const grant = { userId, role, projectId, assigned, permission };
    if (!canProject(grant, permission)) {
      res.status(403).json({
        error:
          role === 'engineer'
            ? 'Project editing permission required'
            : 'Project access required. Contact an administrator to request access.',
      });
      return;
    }
    req.projectGrant = grant;
    req.canEditProject = canProject(grant, 'projects.update');
    next();
  } catch (error) {
    console.error('Project access check failed', error);
    res.status(500).json({ error: 'Failed to verify project access' });
  }
}
