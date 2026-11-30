import type { Response, Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import type { CableCatalogCommandResult } from '../../shared/cableCatalogCommand.js';
import { authenticate, requireAdmin } from '../middleware.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { materialAuditPool, withMaterialTransaction } from '../services/materialAuditPool.js';
import { materialIdentityPredicate } from '../utils/materialIdentity.js';
import { createMaterialCableTypeSchema } from '../validators.js';
import { requireAssistantKey } from './accountTransport.js';
import { catalogMessage, openCatalogChat, saveCatalogReply } from './materialChat.js';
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
const designationKey = (value: string) => key(value).normalize('NFKC')
  .replace(/[×х]/gu, 'x').replace(/(\d),(?=\d)/g, '$1.').replace(/\s+/gu, '');

function reportError(res: Response, error: unknown) {
  if (error instanceof PathFinderError) {
    res.status(error.status).json({ error: error.message });
  } else {
    console.error('Cable catalog assistant operation failed', error);
    res.status(500).json({ error: 'Cable catalog operation failed.' });
  }
}

function sameBrand(actual: string | null, requested: string | null) {
  if (!requested) return true;
  const brand = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    .replace(/\s+(?:gmbh|ltd|inc|llc)$/u, '');
  return !!actual && brand(actual) === brand(requested);
}

async function research(owner: string, names: string[], manufacturer: string | null = null, requirements = '') {
  const requested = new Map(names.map(value => [key(value), value]));
  const { rows } = await materialAuditPool.query<{ name: string; manufacturer: string | null }>(
    'SELECT name, manufacturer FROM material_cable_types WHERE obsolete_at IS NULL AND LOWER(BTRIM(name)) = ANY($1::text[])',
    [[...requested.keys()]],
  );
  const present = new Set(rows.map(row => key(row.name)));
  const existing = [...requested.values()].filter(value => present.has(key(value)));
  const conflicts = manufacturer ? existing.filter(value => !rows.some(row =>
    key(row.name) === key(value) && sameBrand(row.manufacturer, manufacturer))) : [];
  const missing = [...requested.values()].filter(value => !present.has(key(value)));
  const specification = manufacturer || requirements ? { names: missing, manufacturer, requirements } : missing;
  const result = missing.length
    ? await requestPageAssistant(owner, JSON.stringify(specification), '/materials', 'cable-types')
    : { answer: '', materials: [] };
  const matches = result.materials.map(row => candidate.safeParse(row))
    .flatMap(row => row.success && sameBrand(row.data.manufacturer, manufacturer) ? [row.data] : []);
  // Multiple candidate rows for one designation require further disambiguation.
  const materials = missing.flatMap(value => {
    const options = matches.filter(row => row.name === value);
    return options.length === 1 ? options : [];
  });
  const unresolved = missing.filter(value => !materials.some(row => row.name === value));
  return { materials, existing: existing.filter(value => !conflicts.includes(value)), conflicts, unresolved, answer: result.answer };
}

export function registerCableResearch(router: Router, insert: (
  client: PoolClient, data: z.infer<typeof createMaterialCableTypeSchema>,
) => Promise<unknown>) {
  async function save(client: PoolClient, owner: string, materials: z.infer<typeof candidate>[], manufacturer: string | null = null) {
    const actor = await client.query<{ is_admin: boolean }>('SELECT is_admin FROM users WHERE id = $1 FOR SHARE', [owner]);
    if (!actor.rows[0]?.is_admin) throw new PathFinderError('ASSISTANT_CATALOG_FORBIDDEN', 403, 'Catalog changes require administrator access.');
    // Keep the duplicate check and insertion atomic with other catalog writers.
    await client.query('LOCK TABLE material_cable_types IN SHARE ROW EXCLUSIVE MODE');
    const added: string[] = [];
    const existing: string[] = [];
    const conflicts: string[] = [];
    for (const cable of materials) {
      const found = await client.query<{ name: string; manufacturer: string | null }>(
        `SELECT name, manufacturer FROM material_cable_types WHERE (${materialIdentityPredicate})
         OR (obsolete_at IS NULL AND LOWER(BTRIM(name)) = LOWER(BTRIM($3)))`,
        [cable.manufacturer, cable.partNo, cable.name],
      );
      if (found.rows.some(row => key(row.name) === key(cable.name) && sameBrand(row.manufacturer, manufacturer))) existing.push(cable.name);
      else if (found.rows.length) conflicts.push(cable.name);
      else {
        await insert(client, cable);
        added.push(cable.name);
      }
    }
    return { added, existing, conflicts };
  }

  router.post('/assistant', authenticate, requireAdmin, requireAssistantKey, async (req, res) => {
    const parsed = catalogMessage.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a cable catalog request of up to 12000 characters.' });
      return;
    }
    // The import dialog includes a remediation instruction on every line. Those lines are data.
    const reportNames = new Set<string>();
    const prompt = parsed.data.prompt
      .replace(/(?:Type\s*\(\d+\)\s*[-–]\s*)?Cable type "([^"\r\n]+)" was not found in this project\. Add it to Cable Types first\./gi, (_, value: string) => {
        reportNames.add(value);
        return JSON.stringify(value);
      })
      .replace(/^\s*Validation errors by reason\s*$/gim, '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Include a command or cable designations.' });
      return;
    }
    try {
      res.set('Cache-Control', 'no-store');
      const owner = req.userId!;
      const chat = await openCatalogChat(owner, 'Cable types', parsed.data.prompt, parsed.data.chat);
      const { answer, command } = await requestPageAssistant(owner, prompt, '/materials', 'cable-type-command', false, chat?.history);
      if (!command) throw new PathFinderError('ASSISTANT_REQUEST_FAILED', 502, 'Assistant could not interpret the cable command.');
      if (command.action === 'answer' || !command.names.length) {
        res.json(await saveCatalogReply(chat, { answer, created: 0 }));
        return;
      }
      const referenceText = [prompt, ...(chat?.history.map(turn => turn.prompt + '\n' + turn.result) ?? [])].join('\n');
      const names = [...new Set(command.names.map(value => {
        if (prompt.includes(value)) return value;
        const matches = [...reportNames].filter(name => designationKey(name) === designationKey(value));
        return matches.length === 1 ? matches[0] : value;
      }))];
      if (!lookup.safeParse({ names }).success || names.some(value => !referenceText.includes(value)) ||
          (command.manufacturer && !key(referenceText).includes(key(command.manufacturer)))) {
        res.status(422).json({ error: 'Could not identify the exact requested cable designations or manufacturer. Include up to 25 types.' });
        return;
      }
      const lookupResult = await research(owner, names, command.manufacturer, command.requirements);
      const write = command.action === 'add';
      const finish = async (client?: PoolClient) => {
        const saved = client ? await save(client, owner, lookupResult.materials, command.manufacturer)
          : { added: [], existing: [], conflicts: [] };
        const report: CableCatalogCommandResult = {
          added: saved.added, existing: [...lookupResult.existing, ...saved.existing],
          conflicts: [...lookupResult.conflicts, ...saved.conflicts], unresolved: lookupResult.unresolved,
          materials: lookupResult.materials.filter(row => !write || saved.added.includes(row.name)),
        };
        return saveCatalogReply(chat, { answer: '', created: saved.added.length, report }, client);
      };
      const reply = write && lookupResult.materials.length ? await withMaterialTransaction(finish) : await finish();
      res.status(reply.created ? 201 : 200).json(reply);
    } catch (error) {
      reportError(res, error);
    }
  });

  router.post('/assistant/research', authenticate, requireAdmin, requireAssistantKey, async (req, res) => {
    const parsed = lookup.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter 1 to 25 cable designations of up to 200 characters each.' });
      return;
    }
    try {
      const { materials, existing, unresolved, answer } = await research(req.userId!, parsed.data.names);
      res.set('Cache-Control', 'no-store').json({ materials, existing, unresolved, answer });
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
      const { added, existing, conflicts } = await withMaterialTransaction(client => save(client, req.userId!, parsed.data.materials));
      const result = { added, existing: [...existing, ...conflicts] };
      res.status(result.added.length ? 201 : 200).json(result);
    } catch (error) {
      reportError(res, error);
    }
  });
}
