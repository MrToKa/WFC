import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { equipmentCategories, parseEquipmentInput } from '../../shared/equipment.js';
import { pool } from '../db.js';
import { requireProjectEdit } from '../middleware.js';
import {
  beginEquipmentWrite,
  EquipmentError,
  equipmentHistory,
  listEquipment,
  readEquipment,
  saveEquipment,
  saveSupplier,
} from '../services/equipmentService.js';
import { withTransaction } from '../utils/transaction.js';

export const equipmentRouter = Router({ mergeParams: true });
const uuid = z.string().uuid();
const category = z.enum(equipmentCategories).optional();
const filters = z.object({
  category,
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
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\u0000-\u001F\u007F]+$/),
  })
  .strict();

function endpoint(run: (req: Request) => Promise<unknown>, status = 200): RequestHandler {
  return async (req, res) => {
    try {
      res.status(status).json(await run(req));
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
  '/',
  endpoint(async (req) => {
    const { category, search, archived } = filters.parse(req.query);
    const data = await listEquipment(pool, req.params.projectId, {
      category,
      search,
      archived: archived === 'true',
    });
    return { ...data, canEdit: !!req.canEditProject };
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
          confirmations: req.body.confirmations,
        }),
      );
    }, status),
  );
}
