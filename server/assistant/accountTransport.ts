import type { RequestHandler } from 'express';
import { pool } from '../db.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { analyzeDocument } from './workerTransport.js';

export const keyRequired = 'Add your personal OpenAI API key in Account overview to use Assistant.';

export const requireAssistantKey: RequestHandler = async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT 1 FROM account_openai_keys WHERE user_id = $1', [
      req.userId,
    ]);
    if (!rows.length) {
      res.status(403).json({ code: 'ASSISTANT_KEY_REQUIRED', error: keyRequired });
      return;
    }
  } catch {
    res.status(503).json({ error: 'Could not verify your personal API key.' });
    return;
  }
  next();
};

export async function analyzeForAccount(
  owner: string,
  endpoint: URL,
  secret: string,
  payload: object,
  timeoutMs?: number,
) {
  const result = await pool.query<{ sealed_key: Buffer }>(
    'SELECT sealed_key FROM account_openai_keys WHERE user_id = $1',
    [owner],
  );
  const row = result.rows[0];
  if (!row) throw new PathFinderError('ASSISTANT_KEY_REQUIRED', 403, keyRequired);
  return analyzeDocument(
    endpoint,
    secret,
    payload,
    { owner, sealedKey: row.sealed_key },
    timeoutMs,
  );
}
