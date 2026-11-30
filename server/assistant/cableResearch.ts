import type { Response, Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticate, requireAdmin } from '../middleware.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { materialAuditPool, withMaterialTransaction } from '../services/materialAuditPool.js';
import { materialIdentityPredicate } from '../utils/materialIdentity.js';
import { createMaterialCableTypeSchema } from '../validators.js';
import { requireAssistantKey } from './accountTransport.js';
import { requestPageAssistant } from './pageRequest.js';

const name = createMaterialCableTypeSchema.shape.name;
const lookup = z.object({ names: z.array(name).min(1).max(25) }).strict();
const candidate = createMaterialCableTypeSchema.pick({
  name: true, purpose: true, manufacturer: true, partNo: true, diameterMm: true,
  weightKgPerM: true, source: true,
}).extend({
  manufacturer: z.string().trim().min(1).max(2000),
  source: z.string().max(2000).url().regex(/^https?:\/\//),
  diameterMm: z.number().positive().max(1_000_000),
  weightKgPerM: z.number().positive().max(1_000_000).nullable(),
});
const selection = z.object({ materials: z.array(candidate).min(1).max(25) }).strict();
const key = (value: string) => value.trim().toLowerCase();

function reportError(res: Response, error: unknown) {
  if (error instanceof PathFinderError) {
    res.status(error.status).json({ error: error.message });
  } else {
    console.error('Cable catalog assistant operation failed', error);
    res.status(500).json({ error: 'Cable catalog operation failed.' });
  }
}

export function registerCableResearch(router: Router, insert: (
  client: PoolClient, data: z.infer<typeof createMaterialCableTypeSchema>,
) => Promise<unknown>) {
  router.post('/assistant/research', authenticate, requireAdmin, requireAssistantKey, async (req, res) => {
    const parsed = lookup.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter 1 to 25 cable designations of up to 200 characters each.' });
      return;
    }
    try {
      const requested = new Map(parsed.data.names.map(value => [key(value), value]));
      const { rows } = await materialAuditPool.query<{ name: string }>(
        'SELECT name FROM material_cable_types WHERE obsolete_at IS NULL AND LOWER(BTRIM(name)) = ANY($1::text[])',
        [[...requested.keys()]],
      );
      const present = new Set(rows.map(row => key(row.name)));
      const existing = [...requested.values()].filter(value => present.has(key(value)));
      const missing = [...requested.values()].filter(value => !present.has(key(value)));
      const result = missing.length
        ? await requestPageAssistant(req.userId!, JSON.stringify(missing), '/materials', 'cable-types')
        : { answer: '', materials: [] };
      const matches = result.materials.map(row => candidate.safeParse(row))
        .flatMap(row => row.success ? [row.data] : []);
      // Multiple candidate rows for one designation require further disambiguation.
      const materials = missing.flatMap(value => {
        const options = matches.filter(row => row.name === value);
        return options.length === 1 ? options : [];
      });
      const unresolved = missing.filter(value => !materials.some(row => row.name === value));
      res.set('Cache-Control', 'no-store').json({ materials, existing, unresolved, answer: result.answer });
    } catch (error) {
      reportError(res, error);
    }
  });

  router.post('/assistant/save', authenticate, requireAdmin, async (req, res) => {
    const parsed = selection.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid cable selection.' });
      return;
    }
    try {
      const result = await withMaterialTransaction(async client => {
        // Keep the duplicate check and insertion atomic with other catalog writers.
        await client.query('LOCK TABLE material_cable_types IN SHARE ROW EXCLUSIVE MODE');
        const added: string[] = [];
        const existing: string[] = [];
        for (const cable of parsed.data.materials) {
          const found = await client.query(
            `SELECT 1 FROM material_cable_types WHERE (${materialIdentityPredicate})
             OR (obsolete_at IS NULL AND LOWER(BTRIM(name)) = LOWER(BTRIM($3))) LIMIT 1`,
            [cable.manufacturer, cable.partNo, cable.name],
          );
          if (found.rowCount) existing.push(cable.name);
          else {
            await insert(client, cable);
            added.push(cable.name);
          }
        }
        return { added, existing };
      });
      res.status(result.added.length ? 201 : 200).json(result);
    } catch (error) {
      reportError(res, error);
    }
  });
}
