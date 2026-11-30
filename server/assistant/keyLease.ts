import type { RequestHandler } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { pool } from '../db.js';

const digest = (value: string) => createHash('sha256').update(value).digest();

// Private worker callback. A replacement or deletion invalidates the next provider call.
export const checkAssistantKey: RequestHandler = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const secret = (await readFile('/run/secrets/assistant-token', 'utf8')).trim();
    const owner = req.header('x-wfc-key-owner');
    const fingerprint = req.header('x-wfc-key-fingerprint') || '';
    if (
      secret.length < 32 ||
      !timingSafeEqual(digest(req.header('authorization') || ''), digest('Bearer ' + secret)) ||
      !z.string().uuid().safeParse(owner).success ||
      !/^[a-f0-9]{64}$/.test(fingerprint)
    ) {
      res.sendStatus(403);
      return;
    }
    const { rows } = await pool.query(
      'SELECT 1 FROM account_openai_keys WHERE user_id = $1 AND sha256(sealed_key) = $2',
      [owner, Buffer.from(fingerprint, 'hex')],
    );
    res.sendStatus(rows.length ? 204 : 403);
  } catch {
    res.sendStatus(503);
  }
};
