import express, { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import { sealAccountKey } from '../../ai-assistant/lib/account-key.mjs';
import { pool } from '../db.js';
import { authenticate } from '../middleware.js';
import { isPrivateAccountKeyOrigin } from '../../shared/accountKeyTransport.js';

export const accountApiKeyRouter = Router();
const input = z
  .object({
    apiKey: z
      .string()
      .max(4010)
      .regex(/^sk-[!-~]{10,4000}$/),
  })
  .strict();

accountApiKeyRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, authenticate);

accountApiKeyRouter.use((req, res, next) => {
  const trustedHttpsProxy =
    process.env.WFC_VIEWER_TRUST_PROXY === 'true' && req.header('x-forwarded-proto') === 'https';
  if (
    req.secure ||
    trustedHttpsProxy ||
    ['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname)
  ) {
    next();
    return;
  }
  const allowedOrigin = process.env.WFC_ACCOUNT_KEY_HTTP_ORIGIN;
  const browserOrigin = req.get('origin');
  if (
    allowedOrigin &&
    isPrivateAccountKeyOrigin(allowedOrigin) &&
    allowedOrigin === 'http://' + req.get('host') &&
    (browserOrigin === allowedOrigin || (req.method === 'GET' && browserOrigin === undefined))
  ) {
    res.set('WFC-Account-Key-Transport', 'lan-http');
    next();
    return;
  }
  res.status(403).json({ error: 'Use HTTPS or localhost to manage API keys.' });
});

accountApiKeyRouter.get('/', async (req, res) => {
  try {
    const result = await pool.query('SELECT 1 FROM account_openai_keys WHERE user_id = $1', [
      req.userId,
    ]);
    res.json({ configured: result.rows.length > 0 });
  } catch {
    res.status(503).json({ error: 'Could not load API key status.' });
  }
});

accountApiKeyRouter.put('/', express.json({ limit: '8kb', inflate: false }), async (req, res) => {
  const parsed = input.safeParse(req.body);
  if (!parsed.success || !req.userId) {
    res.status(400).json({ error: 'Enter a valid OpenAI API key.' });
    return;
  }
  try {
    const sealed = await sealAccountKey(req.userId, parsed.data.apiKey);
    await pool.query(
      `INSERT INTO account_openai_keys (user_id, sealed_key) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET sealed_key = EXCLUDED.sealed_key`,
      [req.userId, sealed],
    );
    res.json({ configured: true });
  } catch {
    res
      .status(503)
      .json({ error: 'Secure key storage is unavailable. Contact your administrator.' });
  }
});

accountApiKeyRouter.delete('/', async (req, res) => {
  try {
    await pool.query('DELETE FROM account_openai_keys WHERE user_id = $1', [req.userId]);
    res.json({ configured: false });
  } catch {
    res.status(503).json({ error: 'Could not delete the API key.' });
  }
});

// Body-parser errors may contain the submitted body. Never forward or log them.
const invalidBody: ErrorRequestHandler = (_error, _req, res, _next) => {
  res.status(400).json({ error: 'Invalid API key request.' });
};
accountApiKeyRouter.use(invalidBody);
