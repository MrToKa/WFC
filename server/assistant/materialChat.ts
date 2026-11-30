import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { CatalogChatContext, CatalogReply, CatalogTurn } from '../../shared/materialChat.js';
import { materialAuditPool } from '../services/materialAuditPool.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { pagePrompt } from './pageRequest.js';

const cursor = z.object({ id: z.string().uuid().optional(), after: z.number().int().nonnegative() }).strict();
export const catalogMessage = z.object({ prompt: pagePrompt, chat: cursor.optional() }).strict();

type Session = { owner: string; catalog: string; id: string; after: number; prompt: string; history: CatalogChatContext };
const changed = () => new PathFinderError('ASSISTANT_CHAT_CHANGED', 409, 'This chat has changed. Reopen it before sending.');

export async function openCatalogChat(owner: string, catalog: string, prompt: string, chat?: z.infer<typeof cursor>): Promise<Session | undefined> {
  if (!chat) return;
  const history: CatalogChatContext = [];
  if (chat.id) {
    const { rows } = await materialAuditPool.query<CatalogTurn>(
      'SELECT number, prompt, reply FROM material_assistant_turns WHERE owner_id=$1 AND catalog=$2 AND chat_id=$3 ORDER BY number DESC LIMIT 8',
      [owner, catalog, chat.id],
    );
    if (!rows.length) throw new PathFinderError('ASSISTANT_CHAT_MISSING', 404, 'Chat not found.');
    if (rows[0].number !== chat.after) throw changed();
    let remaining = 16000;
    for (const turn of rows) {
      // Prefer the newest complete exchange. Bound large reports before sending them to the worker.
      const result = turn.reply.answer || JSON.stringify(turn.reply.report ?? turn.reply.catalogReport ?? {});
      const excerpt = result.slice(0, Math.min(4000, remaining));
      const entry = { prompt: turn.prompt.slice(0, remaining - excerpt.length), result: excerpt };
      history.unshift(entry);
      remaining -= entry.prompt.length + entry.result.length;
      if (remaining <= 0) break;
    }
  } else if (chat.after !== 0) throw changed();
  return { owner, catalog, id: chat.id ?? randomUUID(), after: chat.after, prompt, history };
}

export async function saveCatalogReply(session: Session | undefined, reply: CatalogReply, client?: PoolClient) {
  if (!session) return reply;
  const { owner, catalog, id, after, prompt } = session;
  const db: Pick<typeof materialAuditPool, 'query'> = client ?? materialAuditPool;
  const result = await db.query(
    `INSERT INTO material_assistant_turns (owner_id,catalog,chat_id,number,prompt,reply)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING created_at AS "updatedAt"`,
    [owner, catalog, id, after + 1, prompt, reply],
  );
  if (!result.rows.length) throw changed();
  return { ...reply, chatId: id, updatedAt: result.rows[0].updatedAt };
}

export async function listCatalogChats(owner: string, catalog: string) {
  const { rows } = await materialAuditPool.query(
    `SELECT chat_id AS id, left(max(prompt) FILTER (WHERE number=1),120) AS title, max(created_at) AS "updatedAt"
     FROM material_assistant_turns WHERE owner_id=$1 AND catalog=$2 GROUP BY chat_id ORDER BY max(created_at) DESC, chat_id`,
    [owner, catalog],
  );
  return rows;
}

export async function readCatalogChat(owner: string, catalog: string, id: string) {
  const { rows } = await materialAuditPool.query<CatalogTurn>(
    'SELECT number, prompt, reply FROM material_assistant_turns WHERE owner_id=$1 AND catalog=$2 AND chat_id=$3 ORDER BY number',
    [owner, catalog, id],
  );
  return rows;
}
