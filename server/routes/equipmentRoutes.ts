import { dashboardQuery } from '../../shared/equipmentDashboard.js';
import { equipmentDashboard } from '../services/equipmentDashboard.js';
import {
  getObjectStream,
  getProjectBucket,
  getTemplateBucket,
} from '../services/objectStorageService.js';
import { assignDocuments, documentSource } from '../../shared/equipmentDocuments.js';
import { assign, assigned, catalog, unassign } from '../services/equipmentDocuments.js';
import { addEndLocations } from '../services/cableEndLocations.js';
import { modelCommand } from '../../shared/equipmentModel.js';
import { inventory, saveModel } from '../services/equipmentModel.js';
import { cableAction } from '../../shared/equipmentCables.js';
import {
  cableCounts,
  resolveConnections,
  cableSection,
  changeLink,
} from '../services/equipmentCables.js';
import { Router, type Request, type Response, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  assemblyRequest,
  mountDecision,
  rackAssignment,
  equipmentCategories,
  parseEquipmentInput,
} from '../../shared/equipment.js';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { isRack } from '../../shared/equipment.js';
import { columnRequest, importOptions, inScope } from '../../shared/equipmentExcel.js';
import { columns, saveColumns } from '../services/equipmentColumns.js';
import { equipmentBook, rackBook } from '../services/equipmentWorkbook.js';
import { importEquipment } from '../services/equipmentImport.js';
import { revisionTab, revisionInput } from '../../shared/equipmentRevisions.js';
import { previewRevision, publish, revisions, snapshot } from '../services/equipmentRevisions.js';
import { pool } from '../db.js';
import { requireProjectEdit, requireProjectExport } from '../middleware.js';
import {
  beginEquipmentWrite,
  assignRack,
  EquipmentError,
  equipmentHistory,
  listEquipment,
  readEquipment,
  saveAssembly,
  saveEquipment,
  saveSupplier,
} from '../services/equipmentService.js';
import { withTransaction } from '../utils/transaction.js';

export const equipmentRouter = Router({ mergeParams: true });
const uuid = z.string().uuid();
const category = z.enum(equipmentCategories).optional();
const filters = z.object({
  category,
  fieldsFor: category,
  directory: z.literal('true').optional(),
  search: z
    .string()
    .trim()
    .max(500)
    .refine((value) => !value.includes('\0'))
    .optional(),
  archived: z.enum(['true', 'false']).optional(),
});
const supplier = z
  .object({
    own: z.boolean().optional(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\u0000-\u001F\u007F]+$/),
  })
  .strict();

const streamed = Symbol('streamed');
function endpoint(
  run: (req: Request, res: Response) => Promise<unknown>,
  status = 200,
): RequestHandler {
  return async (req, res) => {
    try {
      const result = await run(req, res);
      if (result === streamed) return;
      if (result instanceof ExcelJS.Workbook) {
        const bytes = await result.xlsx.writeBuffer();
        res
          .attachment((req.query.rackId ? 'Rack-instruments' : result.worksheets[0].name) + '.xlsx')
          .send(Buffer.from(bytes));
        return;
      }
      res.status(status).json(result);
    } catch (error) {
      let failure: EquipmentError;
      if (error instanceof EquipmentError) failure = error;
      else if (error instanceof z.ZodError)
        failure = new EquipmentError(400, error.issues[0].message);
      else if ((error as { code?: string })?.code === '23505')
        failure = new EquipmentError(
          409,
          'This name or identifier already exists in this project.',
        );
      else {
        console.error('Equipment request failed', error);
        failure = new EquipmentError(500, 'Could not complete the equipment request.');
      }
      res
        .status(failure.status)
        .json({ error: failure.message, message: failure.message, peers: failure.peers });
    }
  };
}

equipmentRouter.get(
  '/progress',
  endpoint((req, res) => {
    res.set('Cache-Control', 'private, no-store');
    return equipmentDashboard(pool, req.params.projectId, dashboardQuery.parse(req.query));
  }),
);
equipmentRouter.get(
  '/documents',
  requireProjectEdit,
  endpoint((req) => catalog(pool, req.params.projectId, documentSource.parse(req.query.source))),
);
equipmentRouter.post(
  '/documents',
  requireProjectEdit,
  endpoint((req) => {
    const input = assignDocuments.parse(req.body);
    return withTransaction(async (db) =>
      assign(await beginEquipmentWrite(db, req.params.projectId, req.userId!), input),
    );
  }, 201),
);
equipmentRouter.get(
  '/:id/documents',
  endpoint(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    return (await assigned(pool, req.params.projectId, uuid.parse(req.params.id))).map(
      (r) => r.document,
    );
  }),
);
equipmentRouter.delete(
  '/:id/documents/:assignmentId',
  requireProjectEdit,
  endpoint((req) =>
    withTransaction(async (db) =>
      unassign(
        await beginEquipmentWrite(db, req.params.projectId, req.userId!),
        uuid.parse(req.params.id),
        uuid.parse(req.params.assignmentId),
      ),
    ),
  ),
);
equipmentRouter.get(
  '/:id/documents/:assignmentId/download',
  endpoint(async (req, res) => {
    z.object({}).strict().parse(req.query);
    const link = (
      await assigned(
        pool,
        req.params.projectId,
        uuid.parse(req.params.id),
        uuid.parse(req.params.assignmentId),
      )
    )[0];
    if (!link) throw new EquipmentError(404, 'Assignment not found.');
    const stream = await getObjectStream(
      link.document.source === 'Files' ? getProjectBucket() : getTemplateBucket(),
      link.upload.object_key,
    );
    res.set({
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.attachment(link.document.name).type('application/octet-stream');
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return streamed;
  }),
);
equipmentRouter.get(
  '/',
  endpoint(async (req) => {
    const { category, search, archived, directory, fieldsFor } = filters.parse(req.query);
    const data = await listEquipment(pool, req.params.projectId, {
      category,
      search,
      archived: archived === 'true',
      directory: !!directory,
    });
    const tab = fieldsFor ?? category;
    return {
      ...data,
      cableCounts:
        directory && archived !== 'true'
          ? await cableCounts(
              pool,
              req.params.projectId,
              data.items.map((i) => i.id),
            )
          : undefined,
      config: tab ? await columns(pool, req.params.projectId, tab, true) : undefined,
      canExport: !!req.isAdmin || req.role === 'engineer' || req.role === 'technician',
      canEdit: !!req.canEditProject,
    };
  }),
);
equipmentRouter.post(
  '/columns',
  requireProjectEdit,
  endpoint(async (req) => {
    const input = columnRequest.parse(req.body);
    return withTransaction(async (db) =>
      saveColumns(await beginEquipmentWrite(db, req.params.projectId, req.userId!), input),
    );
  }),
);

equipmentRouter.get(
  '/revisions',
  endpoint(async (req) => {
    const tab = revisionTab.parse(req.query.category);
    const project = req.params.projectId;
    return req.query.id === undefined
      ? revisions(pool, project, tab)
      : snapshot(pool, project, tab, uuid.parse(req.query.id));
  }),
);
equipmentRouter.post(
  '/revisions/preview',
  requireProjectEdit,
  endpoint((req) =>
    withTransaction(async (db) =>
      previewRevision(
        await beginEquipmentWrite(db, req.params.projectId, req.userId!),
        revisionTab.parse(req.body.category),
      ),
    ),
  ),
);
equipmentRouter.post(
  '/revisions',
  requireProjectEdit,
  endpoint((req) =>
    withTransaction(async (db) =>
      publish(
        await beginEquipmentWrite(db, req.params.projectId, req.userId!),
        revisionTab.parse(req.body.category),
        revisionInput.parse(req.body),
        z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .parse(req.body.token),
      ),
    ),
  ),
);
equipmentRouter.get(
  '/cables',
  endpoint(async (req) => {
    const p = req.params.projectId;
    if (req.query.itemId !== undefined)
      return cableSection(pool, p, uuid.parse(req.query.itemId), !!req.canEditProject);
    const ids = z.array(uuid).min(1).max(500).parse(z.string().parse(req.query.ids).split(','));
    return withTransaction(async (db) => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
      const cables = await db.query(
        'SELECT id,from_location,to_location FROM cables WHERE project_id=$1 AND id=ANY($2::uuid[])',
        [p, ids],
      );
      return addEndLocations(db, p, await resolveConnections(db, p, cables.rows));
    });
  }),
);
equipmentRouter.post(
  '/cables',
  requireProjectEdit,
  endpoint((req) =>
    withTransaction(async (db) =>
      changeLink(
        await beginEquipmentWrite(db, req.params.projectId, req.userId!),
        cableAction.parse(req.body),
      ),
    ),
  ),
);
equipmentRouter.get(
  '/model',
  endpoint((req) => inventory(pool, req.params.projectId)),
);
equipmentRouter.post(
  '/model',
  requireProjectEdit,
  endpoint((req) => {
    const command = modelCommand.parse(req.body);
    if (command.mode === 'scan' && !req.isAdmin)
      throw new EquipmentError(403, 'Only a Locator administrator can run automatic matching.');
    return withTransaction(async (db) =>
      saveModel(await beginEquipmentWrite(db, req.params.projectId, req.userId!), command),
    );
  }),
);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 4 },
}).single('file');
for (const mode of ['preview', 'commit']) {
  equipmentRouter.post(
    '/import/' + mode,
    requireProjectEdit,
    endpoint(async (req, res) => {
      await new Promise<void>((resolve, reject) =>
        upload(req, res, (error) =>
          error
            ? reject(new EquipmentError(400, 'Upload one Excel workbook up to 5 MB.'))
            : resolve(),
        ),
      );
      if (!req.file?.buffer.length || !req.file.originalname.toLowerCase().endsWith('.xlsx'))
        throw new EquipmentError(400, 'Select a nonempty .xlsx workbook.');
      const category = z.enum(equipmentCategories).parse(req.body.category);
      const token =
        mode === 'commit'
          ? z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .parse(req.body.token)
          : undefined;
      let raw;
      try {
        raw = JSON.parse(req.body.options ?? '{}');
      } catch {
        throw new EquipmentError(400, 'Invalid import options.');
      }
      const opts = importOptions.parse(raw);
      const file = req.file.buffer;
      return withTransaction(async (db) =>
        importEquipment(
          await beginEquipmentWrite(db, req.params.projectId, req.userId!),
          category,
          file,
          opts,
          token,
        ),
      );
    }),
  );
}
equipmentRouter.get(
  ['/template', '/export'],
  requireProjectExport,
  endpoint(async (req) => {
    const projectId = req.params.projectId;
    const { category, rackId, revisionId, ...scope } = z
      .object({
        category: z.enum(equipmentCategories),
        rackId: uuid.optional(),
        revisionId: uuid.optional(),
        cables: z.enum(['', 'none', 'review']).optional(),
        q: z.string().optional(),
        kind: z.string().optional(),
        supplier: z.string().optional(),
        support: z.string().optional(),
      })
      .parse(req.query);
    const template = req.path.startsWith('/template');
    if (revisionId) {
      if (template || rackId) throw new EquipmentError(400, 'Choose revision export only.');
      const saved = await snapshot(pool, projectId, revisionTab.parse(category), revisionId);
      const book = equipmentBook(
        projectId,
        category,
        saved.config,
        saved.items.map((item) => ({ ...item, listRevision: saved.revision.code })),
      );
      book.subject = 'Rev. ' + saved.revision.code + ' · ' + saved.revision.date;
      return book;
    }
    const config = await columns(pool, projectId, category);
    if (rackId) {
      const rack = await readEquipment(pool, projectId, rackId);
      if (template || category !== 'instruments' || rack.archived || !isRack(rack))
        throw new EquipmentError(400, 'Choose an active Instrument Rack.');
      const { items } = await listEquipment(pool, projectId, { category });
      const project = (
        await pool.query('SELECT project_number,name FROM projects WHERE id=$1', [projectId])
      ).rows[0];
      return rackBook(project.project_number + ' · ' + project.name, rack, items);
    }
    const items = template ? [] : (await listEquipment(pool, projectId, { category })).items;
    const counts = scope.cables
      ? await cableCounts(
          pool,
          projectId,
          items.map((i) => i.id),
        )
      : undefined;
    const rows = items.filter((i) => inScope(i, scope, config.fields, counts));
    return equipmentBook(projectId, category, config, rows);
  }),
);

equipmentRouter.get(
  '/history',
  endpoint((req) =>
    equipmentHistory(pool, req.params.projectId, undefined, category.parse(req.query.category)),
  ),
);
equipmentRouter.get(
  '/:id/history',
  endpoint((req) => equipmentHistory(pool, req.params.projectId, uuid.parse(req.params.id))),
);
equipmentRouter.get(
  '/:id',
  endpoint((req) => readEquipment(pool, req.params.projectId, uuid.parse(req.params.id))),
);

equipmentRouter.post(
  '/rack-assignments',
  requireProjectEdit,
  endpoint(async (req) => {
    const input = rackAssignment.parse(req.body);
    return withTransaction(async (db) =>
      assignRack(await beginEquipmentWrite(db, req.params.projectId, req.userId!), input),
    );
  }),
);
equipmentRouter.post(
  '/assemblies',
  requireProjectEdit,
  endpoint(async (req) => {
    const input = assemblyRequest.parse(req.body);
    return withTransaction(async (db) =>
      saveAssembly(await beginEquipmentWrite(db, req.params.projectId, req.userId!), input),
    );
  }),
);

for (const method of ['post', 'patch'] as const) {
  const creating = method === 'post';
  const status = creating ? 201 : 200;
  equipmentRouter[method](
    creating ? '/suppliers' : '/suppliers/:id',
    requireProjectEdit,
    endpoint(async (req) => {
      const id = creating ? undefined : uuid.parse(req.params.id);
      const input = (
        creating ? supplier : supplier.extend({ active: z.boolean().optional() })
      ).parse(req.body);
      return withTransaction(async (db) =>
        saveSupplier(await beginEquipmentWrite(db, req.params.projectId, req.userId!), input, id),
      );
    }, status),
  );
  equipmentRouter[method](
    creating ? '/' : '/:id',
    requireProjectEdit,
    endpoint(async (req) => {
      const id = creating ? undefined : uuid.parse(req.params.id);
      const expectedVersion = creating
        ? undefined
        : z.number().int().positive().parse(req.body?.expectedVersion);
      let input;
      try {
        input = parseEquipmentInput(req.body);
      } catch (error) {
        throw new EquipmentError(
          400,
          error instanceof Error ? error.message : 'Invalid equipment.',
        );
      }
      return withTransaction(async (db) =>
        saveEquipment(await beginEquipmentWrite(db, req.params.projectId, req.userId!), input, {
          id,
          expectedVersion,
          schemaVersion: z.number().int().nonnegative().optional().parse(req.body.schemaVersion),
          confirmations: req.body.confirmations,
          mountDecision: mountDecision.optional().parse(req.body.mountDecision),
          correction: req.body.correction === true,
        }),
      );
    }, status),
  );
}
