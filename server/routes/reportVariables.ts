import { canGlobal } from '../authorization/policy.js';
import { inspectAssignments, assignmentHash } from '../services/reportTemplateImpact.js';
import { wordParagraphs } from '../services/wordParagraphs.js';
import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { activeCatalog, catalogTransaction, storeDefinitions } from '../services/reportCatalog.js';
import {
  definitions,
  overridesSchema,
  resolverRevision,
  type Catalog,
} from '../../shared/reportVariables.js';
import { checkReportTemplate } from '../../shared/checkReportTemplate.js';
import { getObjectStream, getTemplateBucket } from '../services/objectStorageService.js';
import { loadCurrentUserRole, requireCatalogAccess } from '../middleware.js';

class Problem extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
const version = z.number().int().positive();
function endpoint(run: (req: Request, res: Response) => Promise<unknown>) {
  return (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-cache');
    void run(req, res)
      .then((data) => res.json(data))
      .catch((error) => {
        if (error instanceof Problem) res.status(error.status).json({ error: error.message });
        else if (error instanceof z.ZodError)
          res.status(400).json({ error: error.issues[0].message });
        else {
          console.error('Report catalog request failed', error);
          res.status(500).json({ error: 'Report catalog unavailable.' });
        }
      });
  };
}
function validate(input: unknown) {
  const changes = overridesSchema.parse(input);
  try {
    definitions(changes);
  } catch (error) {
    throw new Problem(422, (error as Error).message);
  }
  return changes;
}
export function reportVariablesRouter(pool: Pool) {
  const router = Router();
  router.post(
    '/template-check',
    loadCurrentUserRole,
    endpoint(async (req) => {
      if (!canGlobal(req.role, 'catalog.read'))
        throw new Problem(403, 'Catalog access required.');
      const { templateId, uploadedAt, catalogVersion } = z
        .object({
          templateId: z.string().uuid(),
          uploadedAt: z.string().datetime(),
          catalogVersion: version,
        })
        .strict()
        .parse(req.body);
      const catalog = await activeCatalog(pool);
      const {
        rows: [file],
      } = await pool.query(
        'SELECT file_name,object_key,uploaded_at FROM template_files WHERE id=$1',
        [templateId],
      );
      if (!file || !file.file_name.toLowerCase().endsWith('.docx'))
        throw new Problem(404, 'Word template not found.');
      if (
        catalog.version !== catalogVersion ||
        new Date(file.uploaded_at).toISOString() !== uploadedAt
      )
        throw new Problem(409, 'Refresh the catalog and template.');
      const stream = await getObjectStream(getTemplateBucket(), file.object_key);
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const part of stream) {
        size += part.length;
        if (size > 25 * 1024 * 1024) throw new Problem(413, 'Template too large.');
        chunks.push(part);
      }
      try {
        return await checkReportTemplate(
          Buffer.concat(chunks),
          definitions(catalog.changes),
          wordParagraphs,
        );
      } catch {
        throw new Problem(422, 'Unable to read this Word template.');
      }
    }),
  );
  router.use(requireCatalogAccess);
  router.get(
    '/',
    endpoint(async (_req, res) => {
      const catalog = await activeCatalog(pool);
      res.set('ETag', '"catalog-' + catalog.version + '-' + resolverRevision + '"');
      return { ...catalog, resolverRevision };
    }),
  );
  router.get(
    '/versions',
    endpoint(
      async (req) =>
        (
          await pool.query(
            `SELECT v.version,v.base,v.revision,v.published_at AS "publishedAt",v.active,a.reason,v.changes,
      coalesce(u.email,'System') AS author
      FROM variable_catalog_versions v JOIN variable_audit a USING(revision)
      LEFT JOIN users u ON u.id=a.actor_id
      WHERE a.version_id=v.version AND (v.published_at IS NOT NULL OR v.owner_id=$1)
      ORDER BY a.created_at DESC`,
            [req.userId],
          )
        ).rows,
    ),
  );
  router.post(
    '/import/preview',
    endpoint(async (req) => ({ changes: validate(req.body.changes) })),
  );

  const mutate = (action: 'create' | 'restore' | 'edit' | 'validate' | 'publish') =>
    endpoint(async (req) => {
      const creating = action === 'create' || action === 'restore';
      const target = action === 'create' ? null : version.parse(Number(req.params.id));
      const expected = version.parse(req.body?.base);
      const expectedRevision = creating ? null : version.parse(req.body?.revision);
      const reason =
        action === 'publish' ? z.string().trim().min(1).max(500).parse(req.body.reason) : action;
      let impact: Awaited<ReturnType<typeof inspectAssignments>> | undefined;
      if (action === 'validate' || action === 'publish') {
        const candidate = (
          await pool.query(
            'SELECT changes FROM variable_catalog_versions WHERE version=$1 AND revision=$2 AND owner_id=$3 AND published_at IS NULL AND base=$4',
            [target, expectedRevision, req.userId, expected],
          )
        ).rows[0];
        const live = await activeCatalog(pool);
        if (!candidate || live.version !== expected)
          throw new Problem(409, 'Draft or catalog changed. Review History.');
        impact = await inspectAssignments(pool, expected, live.changes, candidate.changes);
        if (action === 'publish' && impact.blockers.length)
          throw new Problem(409, impact.blockers.slice(0, 5).join(' · '));
      }
      return catalogTransaction(pool, async (c) => {
        const current = await activeCatalog(c);
        if (current.version !== expected)
          throw new Problem(
            409,
            'Catalog changed. Compare your changes with version ' + current.version + '.',
          );
        const source = target
          ? (
              await c.query('SELECT * FROM variable_catalog_versions WHERE version=$1 FOR UPDATE', [
                target,
              ])
            ).rows[0]
          : null;
        if (target && !source) throw new Problem(404, 'Version not found.');
        if (action === 'restore' && !source.published_at)
          throw new Problem(400, 'Only published versions can be restored.');
        if (!creating) {
          if (source.owner_id !== req.userId)
            throw new Problem(403, 'Only the draft owner can edit this draft.');
          if (
            source.published_at ||
            source.base !== expected ||
            source.revision !== expectedRevision
          )
            throw new Problem(409, 'Draft changed. Open History to compare revisions.');
        }
        const changes = validate(
          action === 'restore' || action === 'publish' || action === 'validate'
            ? source.changes
            : req.body.changes,
        );
        if (action === 'validate')
          return { changes, base: expected, version: target, revision: expectedRevision, impact };
        if (action === 'publish' && impact) {
          await c.query('LOCK TABLE project_files,project_tray_purpose_templates IN SHARE MODE');
          if ((await assignmentHash(c)) !== impact.fingerprint)
            throw new Problem(409, 'Template assignments changed. Validate again.');
        }
        const published = action === 'publish';
        if (published)
          await c.query('UPDATE variable_catalog_versions SET active=false WHERE active');
        const saved = creating
          ? await c.query<Catalog>(
              `INSERT INTO variable_catalog_versions(base,owner_id,resolver_revision,changes)
          VALUES($1,$2,$3,$4) RETURNING version,base,revision,changes`,
              [expected, req.userId, resolverRevision, JSON.stringify(changes)],
            )
          : await c.query<Catalog>(
              `UPDATE variable_catalog_versions SET revision=revision+1,changes=$2,
          active=$3,published_at=CASE WHEN $3 THEN now() END WHERE version=$1 AND published_at IS NULL
          RETURNING version,base,revision,changes`,
              [target, JSON.stringify(changes), published],
            );
        const row = saved.rows[0];
        if (!published) await storeDefinitions(c, row.version, changes);
        await c.query(
          'INSERT INTO variable_audit(version_id,revision,actor_id,reason,changes) VALUES($1,$2,$3,$4,$5)',
          [
            row.version,
            row.revision,
            req.userId,
            action === 'restore' ? 'Restore v' + target : reason,
            JSON.stringify(changes),
          ],
        );
        return row;
      });
    });
  router.post('/drafts', mutate('create'));
  router.patch('/drafts/:id', mutate('edit'));
  router.post('/drafts/:id/validate', mutate('validate'));
  router.post('/drafts/:id/publish', mutate('publish'));
  router.post('/versions/:id/restore', mutate('restore'));
  return router;
}
