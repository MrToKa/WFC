import type { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authenticate, requireAdmin } from '../middleware.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { withMaterialTransaction } from '../services/materialAuditPool.js';
import { isMaterialIdentityConflict } from '../utils/materialIdentity.js';
import { createMaterialTrayInstallationMaterialSchema } from '../validators.js';
import { requireAssistantKey } from './accountTransport.js';
import { catalogMessage, openCatalogChat, saveCatalogReply } from './materialChat.js';
import { requestPageAssistant } from './pageRequest.js';

type MaterialInput = z.infer<typeof createMaterialTrayInstallationMaterialSchema>;
const sourceField = createMaterialTrayInstallationMaterialSchema.shape.source;
type InstallationTable = 'material_cable_installation_materials' | 'material_tray_installation_materials' |
  'material_instruments' | 'material_instrument_installation_materials';

export function registerMaterialAssistant(
  router: Router, catalog: string, insert: (client: PoolClient, data: MaterialInput) => Promise<unknown>,
  table: InstallationTable,
) {
  registerCatalogAssistant(router, catalog, '/assistant', createMaterialTrayInstallationMaterialSchema, async (client, data) => {
    // The catalog's manufacturer/SKU index handles complete identities. Match incomplete ones on retry as well.
    if (!data.manufacturer || !data.partNo) {
      const match = await client.query(
        `SELECT 1 FROM ${table} WHERE obsolete_at IS NULL AND LOWER(BTRIM(type)) = LOWER(BTRIM($1))
         AND ($2::text IS NULL OR LOWER(BTRIM(manufacturer)) = LOWER(BTRIM($2)))
         AND ($3::text IS NULL OR LOWER(BTRIM(part_no)) = LOWER(BTRIM($3))) LIMIT 1`,
        [data.type, data.manufacturer, data.partNo],
      );
      if (match.rows.length) return 'existing';
    }
    await insert(client, data);
  }, table);
}

export function registerCatalogAssistant<T>(
  router: Router, catalog: string, path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  insert: (client: PoolClient, data: T) => Promise<unknown>, lockTable?: InstallationTable,
) {
  router.post(path, authenticate, requireAdmin, requireAssistantKey, async (req, res) => {
    const parsed = catalogMessage.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid assistant request.' });
      return;
    }
    try {
      res.set('Cache-Control', 'no-store');
      const chat = await openCatalogChat(req.userId!, catalog, parsed.data.prompt, parsed.data.chat);
      const output = await requestPageAssistant(req.userId!, parsed.data.prompt, '/materials', catalog, false, chat?.history);
      const issues = [...(output.unresolved ?? [])];
      const verified = new Set(output.verifiedSources);
      const rows: { label: string; data: T; source?: string }[] = [];
      for (const [index, raw] of output.materials.entries()) {
        const record = z.record(z.unknown()).safeParse(raw);
        if (!record.success) { res.status(422).json({ error: `Invalid material at item ${index + 1}.` }); return; }
        const values = Object.fromEntries(Object.entries(record.data).filter(([, value]) => value != null));
        const label = String(values.type || values.name || `Item ${index + 1}`);
        const link = values.source;
        const source = typeof link === 'string' && sourceField.safeParse(link).success &&
          (verified.has(link) || parsed.data.prompt.includes(link) || chat?.history.some(turn => turn.prompt.includes(link))) ? link : undefined;
        delete values.source;
        if (catalog === 'Load curves') {
          delete values.manufacturer;
          if (source) values.description = [values.description, source].filter(Boolean).join('\n');
        } else if (catalog !== 'Components' && source) values.source = source;
        const validated = schema.safeParse(values);
        if (!validated.success) {
          res.status(422).json({ error: `${label}: ${validated.error.issues.map(issue => issue.path.join('.') + ' ' + issue.message).join(', ')}` });
          return;
        }
        rows.push({ label, data: validated.data, source });
      }
      const added: string[] = [], existing: string[] = [];
      const finish = (client?: PoolClient) => {
        const hasReport = rows.length > 0 || issues.length > 0;
        return saveCatalogReply(chat, { answer: hasReport ? '' : output.answer, created: added.length,
          ...(hasReport && { catalogReport: { added, existing, unresolved: issues,
            sources: rows.flatMap(row => row.source ? [{ label: row.label, url: row.source }] : []) } }) }, client);
      };
      const reply = rows.length
        ? await withMaterialTransaction(async client => {
          const actor = await client.query<{ is_admin: boolean }>('SELECT is_admin FROM users WHERE id = $1 FOR SHARE', [req.userId]);
          if (!actor.rows[0]?.is_admin) throw new PathFinderError('ASSISTANT_CATALOG_FORBIDDEN', 403, 'Catalog changes require administrator access.');
          if (lockTable) await client.query(`LOCK TABLE ${lockTable} IN SHARE ROW EXCLUSIVE MODE`);
          for (const row of rows) {
            await client.query('SAVEPOINT catalog_item');
            try {
              const result = await insert(client, row.data);
              (result === 'existing' ? existing : added).push(row.label);
            } catch (error) {
              if (!isMaterialIdentityConflict(error)) throw error;
              await client.query('ROLLBACK TO SAVEPOINT catalog_item');
              existing.push(row.label);
            }
            await client.query('RELEASE SAVEPOINT catalog_item');
          }
          return finish(client);
        }) : await finish();
      res.status(added.length ? 201 : 200).json(reply);
    } catch (error) {
      if (error instanceof PathFinderError) res.status(error.status).json({ error: error.message });
      else {
        console.error('Material assistant operation failed', error);
        res.status(500).json({ error: 'Material assistant operation failed.' });
      }
    }
  });
}
