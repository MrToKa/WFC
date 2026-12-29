import type { Request, RequestHandler } from 'express';
import type { PilotConfig } from '../authorization/pilot.js';

type Mode = PilotConfig['authentication']['mode'];

// This is the entire pilot surface. An additional Express handler must also
// receive an explicit method, mode and path here before it can serve traffic.
export function pilotOperation(mode: Mode, method: string, path: string) {
  if (method === 'GET' || method === 'HEAD') {
    if (path === '/') return 'page';
    if (/^\/assets\/[A-Za-z0-9_-]+\.(?:css|js)$/.test(path)) return 'asset';
  }
  if (method === 'GET') {
    if (path === '/api/auth/session') return 'session';
    if (path === '/api/auth/entra' && mode === 'entra') return 'sign-in';
    if (/^\/api\/projects\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/cables$/.test(path))
      return 'cables.read';
  }
  if (method === 'POST') {
    if (path === '/api/auth/callback' && mode === 'entra') return 'callback';
    if (path === '/api/auth/login' && mode === 'local-test') return 'local-sign-in';
    if (path === '/api/auth/logout') return 'sign-out';
  }
  return 'unknown';
}

export function acceptsContext(req: Request, auth: PilotConfig['authentication']) {
  const operation = pilotOperation(auth.mode, req.method, req.path);
  if (operation === 'unknown') return false;
  if (operation === 'page' || operation === 'asset') return true;
  if (operation !== 'cables.read' && req.originalUrl.includes('?')) return false;
  // Entra form_post is intentionally cross-site. The callback also verifies
  // the single-use browser transaction, state, nonce, PKCE and Access binding.
  if (operation === 'callback') return true;
  const site = req.header('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  const origin = req.header('origin');
  if (auth.mode === 'entra' && origin !== undefined && origin !== auth.origin) return false;
  return true;
}

export function pilotBoundary(auth: PilotConfig['authentication']): RequestHandler {
  return (req, res, next) => {
    if (!acceptsContext(req, auth)) {
      res.sendStatus(403);
      return;
    }
    next();
  };
}
