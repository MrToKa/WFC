import { captureInstallationMaterial } from '../services/cableMaterialSnapshotService.js';
import { respondToMutationError, getMutationRevision, beginVersionedMutation, readMutationHeaders } from '../services/mutationService.js';
import { withTransaction } from '../utils/transaction.js';
import { scopeContext } from '../services/progress/scope.js';
import {
  resolveChangeOrderCatalogSnapshot,
  CatalogMaterialNotFoundError,
} from '../services/changeOrderCatalogService.js';
import {
  readCableTypeSnapshot,
  recordCableTypeChanges,
} from '../services/cableTypeChangeLogService.js';
import { randomUUID } from 'crypto';
import path from 'node:path';
import type { Request, Response } from 'express';
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { uploadExcelFile } from '../utils/excelUpload.js';
import type { PoolClient } from 'pg';
import * as XLSX from 'xlsx';
import { pool } from '../db.js';
import {
  mapCableTypeDefaultMaterialRow,
  type CableTypeDefaultMaterialRow,
} from '../models/cableTypeDefaultMaterial.js';
import { mapCableTypeRow, toNumberOrNull } from '../models/cableType.js';
import type { CableTypeRow } from '../models/cableType.js';
import { mapMaterialCableTypeRow, type MaterialCableTypeRow } from '../models/materialCableType.js';
import { authenticate, requireProjectEdit, requireProjectExport } from '../middleware.js';
import { ensureProjectExists } from '../services/projectService.js';
import {
  excelImportError,
  getExcelRowNumber,
  readExcelImportRows,
  validateExcelImport,
} from '../utils/excelImport.js';
import { snapshotStandardMaterialsToProjectCableType } from '../services/projectCableTypeSnapshotService.js';
import { buildNamedCatalogLookup, findNamedCatalogMatch } from '../utils/catalogNameMatching.js';
import { cablePurposeInputSchema } from '../../shared/routingCablePurposes.js';
import {
  createCableTypeDefaultMaterialSchema,
  createCableTypeSchema,
  updateCableTypeDefaultMaterialSchema,
  updateCableTypeSchema,
} from '../validators.js';

const CABLE_EXCEL_HEADERS = {
  name: 'Type',
  purpose: 'Purpose',
  diameter: 'Diameter [mm]',
  weight: 'Weight [kg/m]',
} as const;

const CABLE_TYPE_DEFAULT_MATERIAL_EXCEL_HEADERS = {
  material: 'Material',
  quantity: 'Quantity',
  unit: 'Unit',
  remarks: 'Remarks',
} as const;

const normalizeOptionalString = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const sanitizeFileSegment = (value: string | null | undefined): string =>
  (typeof value === 'string' ? value.trim() : '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';

const advanceDefaultRevision = async (client: PoolClient, cableTypeId: string) => {
  await client.query(
    `INSERT INTO mutation_revisions(resource_type, resource_id, revision) VALUES ('default-materials', $1, 1)
     ON CONFLICT (resource_type, resource_id) DO UPDATE SET revision = mutation_revisions.revision + 1`,
    [cableTypeId],
  );
};

type DefaultChange = { status: number; body: Record<string, unknown> };

// Call after locking the cable type so older clients and versioned writes serialize together.
async function startDefaultChange(client: PoolClient, req: Request, cableTypeId: string) {
  if (!req.headers?.['if-match'] && !req.headers?.['idempotency-key']) return null;
  return beginVersionedMutation<DefaultChange>(client, {
    resourceType: 'default-materials',
    resourceId: cableTypeId,
    actorId: req.userId!,
    ...readMutationHeaders(req),
    request: { method: req.method, params: req.params, body: req.body ?? null },
  });
}

async function finishDefaultChange(
  client: PoolClient,
  cableTypeId: string,
  mutation: Awaited<ReturnType<typeof startDefaultChange>>,
  response: DefaultChange,
) {
  if (!mutation) return advanceDefaultRevision(client, cableTypeId);
  await mutation.complete(response, await listCableTypeDefaultMaterials(client, cableTypeId));
}

const selectCableTypesQuery = `
  SELECT
    id,
    project_id,
    name,
    purpose,
    diameter_mm,
    weight_kg_per_m,
    source_material_cable_type_id,
    material_snapshot,
    change_log,
    created_at,
    updated_at
  FROM cable_types
`;

const selectCableTypeDefaultMaterialsQuery = `
  SELECT
    id,
    cable_type_id,
    name,
    quantity,
    unit,
    remarks,
    source_kind,
    source_master_material_id,
    source_standard_material_assignment_ids,
    current_material_id, material_snapshot, inherited_override,
    created_at,
    updated_at
  FROM cable_type_default_materials
`;

type MaterialCableTypeMatchRow = {
  id: string;
  name: string;
  purpose: string | null;
  material: string | null;
  description: string | null;
  manufacturer: string | null;
  part_no: string | null;
  remarks: string | null;
  diameter_mm: string | number | null;
  weight_kg_per_m: string | number | null;
};

type ProjectCableTypeNameRow = {
  id: string;
  name: string;
  source_material_cable_type_id: string | null;
};

type Queryable = Pick<PoolClient, 'query'>;

const selectMaterialCableTypesForProjectQuery = `
  SELECT
    id,
    name,
    purpose,
    material,
    description,
    manufacturer,
    part_no,
    remarks,
    diameter_mm,
    weight_kg_per_m
  FROM (SELECT * FROM material_cable_types WHERE obsolete_at IS NULL) active_types
`;

const selectMaterialCableTypeDetailsForProjectQuery = `
  SELECT
    id,
    name,
    purpose,
    material,
    description,
    manufacturer,
    part_no,
    remarks,
    diameter_mm,
    weight_kg_per_m,
    unit_price,
    minimum_order_quantity,
    order_measurement,
    packaging,
    source,
    created_at,
    updated_at
  FROM (SELECT * FROM material_cable_types WHERE obsolete_at IS NULL) active_types
`;

const createMaterialCableTypeNotFoundPayload = (name: string) => ({
  fieldErrors: {
    name: [`Cable type "${name}" was not found in materials.`],
  },
});

const findMaterialCableTypeByName = async (
  queryable: Queryable,
  name: string,
  sourceMaterialCableTypeId?: string,
): Promise<MaterialCableTypeMatchRow | null> => {
  if (sourceMaterialCableTypeId) {
    const exactResult = await queryable.query<MaterialCableTypeMatchRow>(
      `${selectMaterialCableTypesForProjectQuery} WHERE id = $1 LIMIT 1`,
      [sourceMaterialCableTypeId],
    );
    return exactResult.rows[0] ?? null;
  }
  const result = await queryable.query<MaterialCableTypeMatchRow>(
    `
      ${selectMaterialCableTypesForProjectQuery}
      ORDER BY name ASC;
    `,
  );

  return findNamedCatalogMatch(
    buildNamedCatalogLookup<MaterialCableTypeMatchRow>(result.rows),
    name,
  );
};

const findMaterialCableTypesByKeys = async (
  queryable: Queryable,
  keys: string[],
): Promise<Map<string, MaterialCableTypeMatchRow>> => {
  if (keys.length === 0) {
    return new Map<string, MaterialCableTypeMatchRow>();
  }

  const result = await queryable.query<MaterialCableTypeMatchRow>(
    `
      ${selectMaterialCableTypesForProjectQuery}
      ORDER BY name ASC;
    `,
  );

  const materialCableTypeLookup = buildNamedCatalogLookup<MaterialCableTypeMatchRow>(result.rows);
  const materialCableTypes = new Map<string, MaterialCableTypeMatchRow>();

  for (const key of keys) {
    const materialCableType = findNamedCatalogMatch(materialCableTypeLookup, key);

    if (materialCableType) {
      materialCableTypes.set(key, materialCableType);
    }
  }

  return materialCableTypes;
};

const findProjectCableTypeById = async (
  queryable: Queryable,
  projectId: string,
  cableTypeId: string,
): Promise<CableTypeRow | null> => {
  const result = await queryable.query<CableTypeRow>(
    `
      ${selectCableTypesQuery}
      WHERE project_id = $1
        AND id = $2
      LIMIT 1;
    `,
    [projectId, cableTypeId],
  );

  return result.rows[0] ?? null;
};

const findMaterialCableTypeDetailsByName = async (
  queryable: Queryable,
  name: string,
  sourceMaterialCableTypeId?: string | null,
): Promise<MaterialCableTypeRow | null> => {
  if (sourceMaterialCableTypeId) {
    const exactResult = await queryable.query<MaterialCableTypeRow>(
      `${selectMaterialCableTypeDetailsForProjectQuery} WHERE id = $1 LIMIT 1`,
      [sourceMaterialCableTypeId],
    );
    if (exactResult.rows[0]) return exactResult.rows[0];
  }
  const result = await queryable.query<MaterialCableTypeRow>(
    `
      ${selectMaterialCableTypeDetailsForProjectQuery}
      ORDER BY created_at ASC;
    `,
  );

  return findNamedCatalogMatch(buildNamedCatalogLookup<MaterialCableTypeRow>(result.rows), name);
};

const listCableTypeDefaultMaterials = async (
  queryable: Queryable,
  cableTypeId: string,
): Promise<CableTypeDefaultMaterialRow[]> => {
  const result = await queryable.query<CableTypeDefaultMaterialRow>(
    `
      ${selectCableTypeDefaultMaterialsQuery}
      WHERE cable_type_id = $1
      ORDER BY lower(name) ASC, created_at ASC;
    `,
    [cableTypeId],
  );

  return result.rows;
};

const cableTypesRouter = Router({ mergeParams: true });

cableTypesRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  const { projectId } = req.params;

  if (!projectId) {
    res.status(400).json({ error: 'Project ID is required' });
    return;
  }

  try {
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const result = await pool.query<CableTypeRow>(
      `
          ${selectCableTypesQuery}
          WHERE project_id = $1
          ORDER BY name ASC;
        `,
      [projectId],
    );

    res.json({ cableTypes: result.rows.map(mapCableTypeRow) });
  } catch (error) {
    console.error('List cable types error', error);
    res.status(500).json({ error: 'Failed to fetch cable types' });
  }
});

cableTypesRouter.post(
  '/',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
    } catch (error) {
      console.error('Verify project for cable type create error', error);
      res.status(500).json({ error: 'Failed to verify project' });
      return;
    }

    const parseResult = createCableTypeSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const { name, sourceMaterialCableTypeId } = parseResult.data;
    let client: PoolClient | undefined;

    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const materialCableType = await findMaterialCableTypeByName(
        client,
        name,
        sourceMaterialCableTypeId,
      );

      if (!materialCableType) {
        await client.query('ROLLBACK');
        res.status(400).json({
          error: createMaterialCableTypeNotFoundPayload(name.trim()),
        });
        return;
      }

      if (!cablePurposeInputSchema.safeParse(materialCableType.purpose ?? null).success) {
        await client.query('ROLLBACK');
        res.status(400).json({error:'The selected material cable type has an invalid Purpose. Correct its Purpose in Materials before copying it to the project.'});
        return;
      }

      const duplicateResult = await client.query<{ id: string }>(
        `
          SELECT id
          FROM cable_types
          WHERE project_id = $1
            AND lower(name) = lower($2)
          LIMIT 1;
        `,
        [projectId, materialCableType.name],
      );

      if ((duplicateResult.rowCount ?? 0) > 0) {
        await client.query('ROLLBACK');
        res.status(409).json({
          error: 'A cable type with this name already exists for the project',
        });
        return;
      }

      const result = await client.query<CableTypeRow>(
        `
          INSERT INTO cable_types (
            id,
            project_id,
            name,
            purpose,
            material,
            description,
            manufacturer,
            part_no,
            remarks,
            diameter_mm,
            weight_kg_per_m,
            source_material_cable_type_id
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          RETURNING
            id,
            project_id,
            name,
            purpose,
            material,
            description,
            manufacturer,
            part_no,
            remarks,
            diameter_mm,
            weight_kg_per_m,
            source_material_cable_type_id,
            created_at,
            updated_at;
        `,
        [
          randomUUID(),
          projectId,
          materialCableType.name,
          normalizeOptionalString(cablePurposeInputSchema.parse(materialCableType.purpose ?? null)),
          normalizeOptionalString(materialCableType.material ?? null),
          normalizeOptionalString(materialCableType.description ?? null),
          normalizeOptionalString(materialCableType.manufacturer ?? null),
          normalizeOptionalString(materialCableType.part_no ?? null),
          normalizeOptionalString(materialCableType.remarks ?? null),
          toNumberOrNull(materialCableType.diameter_mm),
          toNumberOrNull(materialCableType.weight_kg_per_m),
          materialCableType.id,
        ],
      );

      await snapshotStandardMaterialsToProjectCableType(
        client,
        result.rows[0].id,
        materialCableType.id,
        { replaceInherited: false },
      );
      const entry = await recordCableTypeChanges(
        client,
        projectId,
        result.rows[0].id,
        req.userId!,
        null,
      );
      if (entry) result.rows[0].change_log = [entry];
      await client.query('COMMIT');
      res.status(201).json({ cableType: mapCableTypeRow(result.rows[0]) });
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      if (respondToMutationError(error, res)) return;
      console.error('Create cable type error', error);
      res.status(500).json({ error: 'Failed to create cable type' });
    } finally {
      client?.release();
    }
  },
);

cableTypesRouter.patch(
  '/:cableTypeId',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableTypeId } = req.params;

    if (!projectId || !cableTypeId) {
      res.status(400).json({ error: 'Project ID and cable type ID are required' });
      return;
    }

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
    } catch (error) {
      console.error('Verify project for cable type update error', error);
      res.status(500).json({ error: 'Failed to verify project' });
      return;
    }

    const parseResult = updateCableTypeSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const { name, sourceMaterialCableTypeId } = parseResult.data;
    let client: PoolClient | undefined;

    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const before = await readCableTypeSnapshot(client, projectId, cableTypeId);
      const existingCableTypeResult = await client.query<ProjectCableTypeNameRow>(
        `
          SELECT id, name, source_material_cable_type_id
          FROM cable_types
          WHERE id = $1
            AND project_id = $2
          LIMIT 1;
        `,
        [cableTypeId, projectId],
      );

      const existingCableType = existingCableTypeResult.rows[0];

      if (!existingCableType) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable type not found' });
        return;
      }

      const materialCableTypeName = name?.trim() || existingCableType.name;
      if (before?.cableType.material_snapshot && (
        sourceMaterialCableTypeId
          ? sourceMaterialCableTypeId === existingCableType.source_material_cable_type_id
          : materialCableTypeName === existingCableType.name
      )) {
        await client.query('COMMIT');
        res.json({ cableType: mapCableTypeRow(before.cableType), changeLogEntry: null });
        return;
      }
      const materialCableType = await findMaterialCableTypeByName(
        client,
        materialCableTypeName,
        sourceMaterialCableTypeId,
      );

      if (!materialCableType) {
        await client.query('ROLLBACK');
        res.status(400).json({
          error: createMaterialCableTypeNotFoundPayload(materialCableTypeName),
        });
        return;
      }

      if (!cablePurposeInputSchema.safeParse(materialCableType.purpose ?? null).success) {
        await client.query('ROLLBACK');
        res.status(400).json({error:'The selected material cable type has an invalid Purpose. Correct its Purpose in Materials before copying it to the project.'});
        return;
      }

      const duplicateResult = await client.query<{ id: string }>(
        `
          SELECT id
          FROM cable_types
          WHERE project_id = $1
            AND lower(name) = lower($2)
            AND id <> $3
          LIMIT 1;
        `,
        [projectId, materialCableType.name, cableTypeId],
      );

      if ((duplicateResult.rowCount ?? 0) > 0) {
        await client.query('ROLLBACK');
        res.status(409).json({
          error: 'A cable type with this name already exists for the project',
        });
        return;
      }

      const result = await client.query<CableTypeRow>(
        `
          UPDATE cable_types
          SET
            name = $1,
            purpose = $2,
            material = $3,
            description = $4,
            manufacturer = $5,
            part_no = $6,
            remarks = $7,
            diameter_mm = $8,
            weight_kg_per_m = $9,
            source_material_cable_type_id = $10,
            updated_at = NOW()
          WHERE id = $11
            AND project_id = $12
          RETURNING
            id,
            project_id,
            name,
            purpose,
            material,
            description,
            manufacturer,
            part_no,
            remarks,
            diameter_mm,
            weight_kg_per_m,
            source_material_cable_type_id,
            created_at,
            updated_at;
        `,
        [
          materialCableType.name,
          normalizeOptionalString(cablePurposeInputSchema.parse(materialCableType.purpose ?? null)),
          normalizeOptionalString(materialCableType.material ?? null),
          normalizeOptionalString(materialCableType.description ?? null),
          normalizeOptionalString(materialCableType.manufacturer ?? null),
          normalizeOptionalString(materialCableType.part_no ?? null),
          normalizeOptionalString(materialCableType.remarks ?? null),
          toNumberOrNull(materialCableType.diameter_mm),
          toNumberOrNull(materialCableType.weight_kg_per_m),
          materialCableType.id,
          cableTypeId,
          projectId,
        ],
      );

      const cableType = result.rows[0];

      if (!cableType) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable type not found' });
        return;
      }

      if (existingCableType.source_material_cable_type_id !== materialCableType.id) {
        await advanceDefaultRevision(client, cableTypeId);
        await snapshotStandardMaterialsToProjectCableType(
          client,
          cableTypeId,
          materialCableType.id,
          { replaceInherited: true },
        );
      }
      const entry = await recordCableTypeChanges(
        client,
        projectId,
        cableTypeId,
        req.userId!,
        before,
      );
      cableType.change_log = [...(before?.cableType.change_log ?? []), ...(entry ? [entry] : [])];
      await client.query('COMMIT');
      res.json({ cableType: mapCableTypeRow(cableType) });
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      if (respondToMutationError(error, res)) return;
      console.error('Update cable type error', error);
      res.status(500).json({ error: 'Failed to update cable type' });
    } finally {
      client?.release();
    }
  },
);

cableTypesRouter.delete(
  '/:cableTypeId',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableTypeId } = req.params;

    if (!projectId || !cableTypeId) {
      res.status(400).json({ error: 'Project ID and cable type ID are required' });
      return;
    }

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
    } catch (error) {
      console.error('Verify project for cable type delete error', error);
      res.status(500).json({ error: 'Failed to verify project' });
      return;
    }

    try {
      const result = await withTransaction(async (client) => {
        await scopeContext(client, projectId, req.userId, 'delete-type');
        // Explicit bulk removal still archives cables through the scope triggers.
        if (req.query?.onlyIfUnused === 'true') {
          await client.query('SELECT id FROM cable_types WHERE id=$1 AND project_id=$2 FOR UPDATE', [cableTypeId, projectId]);
          const used = await client.query('SELECT 1 FROM cables WHERE cable_type_id=$1 LIMIT 1', [cableTypeId]);
          if (used.rowCount) return null;
        }
        return client.query(
          `
            DELETE FROM cable_types
            WHERE id = $1
              AND project_id = $2;
          `,
          [cableTypeId, projectId],
        );
      });

      if (!result) {
        res.status(409).json({ error: 'Reassign the cables using this type before deleting it.' });
        return;
      }
      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Cable type not found' });
        return;
      }

      res.status(204).send();
    } catch (error) {
      console.error('Delete cable type error', error);
      res.status(500).json({ error: 'Failed to delete cable type' });
    }
  },
);

cableTypesRouter.post(
  '/import',
  authenticate,
  requireProjectEdit,
  uploadExcelFile,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
    } catch (error) {
      console.error('Verify project for cable type import error', error);
      res.status(500).json({ error: 'Failed to verify project' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'An .xlsx file is required' });
      return;
    }

    const extension = path.extname(req.file.originalname ?? '').toLowerCase();

    if (extension !== '.xlsx') {
      res.status(400).json({ error: 'Only .xlsx files are supported' });
      return;
    }

    let worksheet: XLSX.WorkSheet | null = null;

    try {
      const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
      const sheetName = workbook.SheetNames[0];

      if (!sheetName) {
        res.status(400).json({ error: 'The workbook does not contain any sheets' });
        return;
      }

      worksheet = workbook.Sheets[sheetName];
    } catch (error) {
      console.error('Read cable import workbook error', error);
      res.status(400).json({ error: 'Failed to read Excel workbook' });
      return;
    }

    const rows = readExcelImportRows(worksheet, []);

    const issues = validateExcelImport(worksheet, [
      { headers: [CABLE_EXCEL_HEADERS.name], required: true, maxLength: 200, unique: true },
    ]);

    if (issues.length > 0) {
      res.status(400).json(excelImportError(issues));
      return;
    }

    const summary = {
      inserted: 0,
      updated: 0,
      skipped: 0,
    };

    const prepared: Array<{
      rowNumber: number;
      key: string;
      name: string;
    }> = [];

    const seenKeys = new Set<string>();

    for (const [index, row] of rows.entries()) {
      const rawName = row[CABLE_EXCEL_HEADERS.name] as unknown;
      const name = typeof rawName === 'number' ? String(rawName) : String(rawName ?? '').trim();

      if (name === '') {
        summary.skipped += 1;
        continue;
      }

      const key = name.toLowerCase();

      if (seenKeys.has(key)) {
        summary.skipped += 1;
        continue;
      }

      seenKeys.add(key);

      prepared.push({
        rowNumber: getExcelRowNumber(row, index),
        key,
        name,
      });
    }

    if (prepared.length === 0) {
      try {
        const existing = await pool.query<CableTypeRow>(
          `
            ${selectCableTypesQuery}
            WHERE project_id = $1
            ORDER BY name ASC;
          `,
          [projectId],
        );

        res.json({
          summary,
          cableTypes: existing.rows.map(mapCableTypeRow),
        });
      } catch (error) {
        console.error('Fetch cable types after empty import error', error);
        res.status(500).json({
          error: 'No rows imported and failed to fetch existing cable types',
          summary,
        });
      }
      return;
    }

    let client: PoolClient | undefined;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      const materialCableTypes = await findMaterialCableTypesByKeys(
        client,
        prepared.map((row) => row.key),
      );

      const missingMaterialCableTypes = prepared
        .filter((row) => !materialCableTypes.has(row.key))
        .map((row) => ({
          row: row.rowNumber,
          column: CABLE_EXCEL_HEADERS.name,
          message: `Cable type "${row.name}" was not found in the material catalog. Add it to Materials first.`,
        }));

      if (missingMaterialCableTypes.length > 0) {
        await client.query('ROLLBACK');
        res.status(400).json(excelImportError(missingMaterialCableTypes));
        return;
      }

      // Different spellings may resolve to the same catalog entry. Reject these
      // before an insert can violate the project's unique cable type name.
      const seenMaterialIds = new Map<string, number>();
      for (const row of prepared) {
        const material = materialCableTypes.get(row.key)!;
        if (!cablePurposeInputSchema.safeParse(material.purpose ?? null).success) {
          issues.push({row:row.rowNumber,column:CABLE_EXCEL_HEADERS.purpose,message:`Material cable type "${material.name}" has an invalid Purpose. Correct it in Materials before importing.`});
        }
        const firstRow = seenMaterialIds.get(material.id);
        if (firstRow !== undefined) {
          issues.push({
            row: row.rowNumber,
            column: CABLE_EXCEL_HEADERS.name,
            message: `Cable type "${material.name}" is already present in row ${firstRow}.`,
          });
        } else {
          seenMaterialIds.set(material.id, row.rowNumber);
        }
        // Use the catalog's canonical name for existing-row lookup as well as
        // inserts, so an imported alias updates the existing project type.
        row.key = material.name.toLowerCase();
        materialCableTypes.set(row.key, material);
      }
      if (issues.length > 0) {
        await client.query('ROLLBACK');
        res.status(400).json(excelImportError(issues));
        return;
      }

      const existingResult =
        prepared.length > 0
          ? await client.query<CableTypeRow>(
              `
                ${selectCableTypesQuery}
                WHERE project_id = $1
                  AND lower(name) = ANY($2::text[]);
              `,
              [projectId, prepared.map((row) => row.key)],
            )
          : { rows: [] as CableTypeRow[] };

      const existingMap = new Map<string, CableTypeRow>();

      for (const existing of existingResult.rows) {
        existingMap.set(existing.name.toLowerCase(), existing);
      }

      for (const row of prepared) {
        const existing = existingMap.get(row.key);
        const materialCableType = materialCableTypes.get(row.key);

        if (!materialCableType) {
          continue;
        }

        if (existing) {
          const before = await readCableTypeSnapshot(client, projectId, existing.id);
          if (before?.cableType.material_snapshot && before.cableType.source_material_cable_type_id === materialCableType.id) {
            summary.skipped += 1;
            continue;
          }
          await client.query(
            `
              UPDATE cable_types
              SET
                purpose = $1,
                material = $2,
                description = $3,
                manufacturer = $4,
                part_no = $5,
                remarks = $6,
                diameter_mm = $7,
                weight_kg_per_m = $8,
                source_material_cable_type_id = $9,
                updated_at = NOW()
              WHERE id = $10;
            `,
            [
              normalizeOptionalString(cablePurposeInputSchema.parse(materialCableType.purpose ?? null)),
              normalizeOptionalString(materialCableType.material ?? null),
              normalizeOptionalString(materialCableType.description ?? null),
              normalizeOptionalString(materialCableType.manufacturer ?? null),
              normalizeOptionalString(materialCableType.part_no ?? null),
              normalizeOptionalString(materialCableType.remarks ?? null),
              toNumberOrNull(materialCableType.diameter_mm),
              toNumberOrNull(materialCableType.weight_kg_per_m),
              materialCableType.id,
              existing.id,
            ],
          );
          if (existing.source_material_cable_type_id !== materialCableType.id) {
            await advanceDefaultRevision(client, existing.id);
            await snapshotStandardMaterialsToProjectCableType(
              client,
              existing.id,
              materialCableType.id,
              { replaceInherited: true },
            );
          }
          await recordCableTypeChanges(client, projectId, existing.id, req.userId!, before);
          summary.updated += 1;
        } else {
          const cableTypeId = randomUUID();
          await client.query(
            `
              INSERT INTO cable_types (
                id,
                project_id,
                name,
                purpose,
                material,
                description,
                manufacturer,
                part_no,
                remarks,
                diameter_mm,
                weight_kg_per_m,
                source_material_cable_type_id
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12);
            `,
            [
              cableTypeId,
              projectId,
              materialCableType.name,
              normalizeOptionalString(cablePurposeInputSchema.parse(materialCableType.purpose ?? null)),
              normalizeOptionalString(materialCableType.material ?? null),
              normalizeOptionalString(materialCableType.description ?? null),
              normalizeOptionalString(materialCableType.manufacturer ?? null),
              normalizeOptionalString(materialCableType.part_no ?? null),
              normalizeOptionalString(materialCableType.remarks ?? null),
              toNumberOrNull(materialCableType.diameter_mm),
              toNumberOrNull(materialCableType.weight_kg_per_m),
              materialCableType.id,
            ],
          );
          await snapshotStandardMaterialsToProjectCableType(
            client,
            cableTypeId,
            materialCableType.id,
            { replaceInherited: false },
          );
          await recordCableTypeChanges(client, projectId, cableTypeId, req.userId!, null);
          summary.inserted += 1;
        }
      }

      await client.query('COMMIT');
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      if (respondToMutationError(error, res)) return;
      console.error('Import cable types error', error);
      res.status(500).json({ error: 'Failed to import cable types' });
      return;
    } finally {
      client?.release();
    }

    try {
      const refreshed = await pool.query<CableTypeRow>(
        `
          ${selectCableTypesQuery}
          WHERE project_id = $1
          ORDER BY name ASC;
        `,
        [projectId],
      );

      res.json({
        summary,
        cableTypes: refreshed.rows.map(mapCableTypeRow),
      });
    } catch (error) {
      console.error('Fetch cable types after import error', error);
      res.status(500).json({
        error: 'Cable types imported but failed to refresh list',
        summary,
      });
    }
  },
);

cableTypesRouter.get(
  '/:cableTypeId/details',
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableTypeId } = req.params;

    if (!projectId || !cableTypeId) {
      res.status(400).json({ error: 'Project ID and cable type ID are required' });
      return;
    }

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const cableType = await findProjectCableTypeById(pool, projectId, cableTypeId);

      if (!cableType) {
        res.status(404).json({ error: 'Cable type not found' });
        return;
      }

      const mutationRevision = await getMutationRevision(pool, 'default-materials', cableTypeId);
      const [materialCableType, defaultMaterials, cableCountResult] = await Promise.all([
        cableType.material_snapshot ?? findMaterialCableTypeDetailsByName(
          pool,
          cableType.name,
          cableType.source_material_cable_type_id,
        ),
        listCableTypeDefaultMaterials(pool, cableTypeId),
        pool.query<{ count: number }>(
          `
            SELECT COUNT(*)::int AS count
            FROM cables
            WHERE project_id = $1
              AND cable_type_id = $2;
          `,
          [projectId, cableTypeId],
        ),
      ]);

      res.json({
        cableType: mapCableTypeRow(cableType),
        materialCableType: materialCableType ? mapMaterialCableTypeRow(materialCableType) : null,
        defaultMaterials: defaultMaterials.map(mapCableTypeDefaultMaterialRow),
        cableCount: cableCountResult.rows[0]?.count ?? 0,
        mutationRevision,
      });
    } catch (error) {
      console.error('Fetch cable type details error', error);
      res.status(500).json({ error: 'Failed to fetch cable type details' });
    }
  },
);

cableTypesRouter.post(
  '/:cableTypeId/default-materials',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableTypeId } = req.params;

    if (!projectId || !cableTypeId) {
      res.status(400).json({ error: 'Project ID and cable type ID are required' });
      return;
    }

    const parseResult = createCableTypeDefaultMaterialSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    let client: PoolClient | undefined;
    let committed = false;
    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      client = await pool.connect();
      await client.query('BEGIN');
      const before = await readCableTypeSnapshot(client, projectId, cableTypeId);
      if (!before) {
        res.status(404).json({ error: 'Cable type not found' });
        return;
      }

      const mutation = await startDefaultChange(client, req, cableTypeId);
      if (mutation?.replay) {
        res.status(mutation.replay.value.status).json(mutation.replay.value.body);
        return;
      }

      const { sourceMaterialId } = parseResult.data;
      const catalogRow = (await client.query(
        'SELECT * FROM material_cable_installation_materials WHERE id = $1 AND obsolete_at IS NULL FOR SHARE',
        [sourceMaterialId],
      )).rows[0];
      if (!catalogRow) throw new CatalogMaterialNotFoundError();
      const material = await resolveChangeOrderCatalogSnapshot(
        client,
        'cable-installation-material',
        sourceMaterialId,
      );

      const result = await client.query<CableTypeDefaultMaterialRow>(
        `
          INSERT INTO cable_type_default_materials (
            id,
            cable_type_id,
            name,
            quantity,
            unit,
            remarks,
            source_kind,
            source_master_material_id, current_material_id, material_snapshot
          )
          VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7, $7, $8)
          RETURNING
            id,
            cable_type_id,
            name,
            quantity,
            unit,
            remarks,
            source_kind,
            source_master_material_id,
            source_standard_material_assignment_ids,
            current_material_id, material_snapshot, inherited_override,
            created_at,
            updated_at;
        `,
        [
          randomUUID(),
          cableTypeId,
          material.descriptionEn,
          1,
          material.unit === 'meters' ? 'meters' : 'pcs',
          null,
          sourceMaterialId,
          captureInstallationMaterial(catalogRow),
        ],
      );

      const changeLogEntry = await recordCableTypeChanges(
        client,
        projectId,
        cableTypeId,
        req.userId!,
        before,
      );
      const body = {
        defaultMaterial: mapCableTypeDefaultMaterialRow(result.rows[0]),
        changeLogEntry,
      };
      const status = 201;
      await finishDefaultChange(client, cableTypeId, mutation, { status, body });
      await client.query('COMMIT');
      committed = true;
      res.status(status).json(body);
    } catch (error) {
      if (respondToMutationError(error, res)) return;
      if (error instanceof CatalogMaterialNotFoundError) {
        res
          .status(400)
          .json({ error: 'The selected material is no longer available in the catalog.' });
        return;
      }
      console.error('Create cable type default material error', error);
      res.status(500).json({ error: 'Failed to create default material' });
    } finally {
      if (client) {
        if (!committed) await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    }
  },
);

cableTypesRouter.patch(
  '/:cableTypeId/default-materials/:defaultMaterialId',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableTypeId, defaultMaterialId } = req.params;

    if (!projectId || !cableTypeId || !defaultMaterialId) {
      res.status(400).json({
        error: 'Project ID, cable type ID, and default material ID are required',
      });
      return;
    }

    const parseResult = updateCableTypeDefaultMaterialSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    let client: PoolClient | undefined;
    let committed = false;
    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      client = await pool.connect();
      await client.query('BEGIN');
      const before = await readCableTypeSnapshot(client, projectId, cableTypeId);
      if (!before) {
        res.status(404).json({ error: 'Cable type not found' });
        return;
      }

      const mutation = await startDefaultChange(client, req, cableTypeId);
      if (mutation?.replay) {
        res.status(mutation.replay.value.status).json(mutation.replay.value.body);
        return;
      }

      const { quantity, unit, remarks } = parseResult.data;

      const fields: string[] = [];
      const values: Array<string | number | null> = [];
      let index = 1;

      if (quantity !== undefined) {
        fields.push(`quantity = $${index++}`);
        values.push(quantity ?? null);
      }

      if (unit !== undefined) {
        fields.push(`unit = $${index++}`);
        values.push(normalizeOptionalString(unit ?? null));
      }

      if (remarks !== undefined) {
        fields.push(`remarks = $${index++}`);
        values.push(normalizeOptionalString(remarks ?? null));
      }

      fields.push("inherited_override = (source_kind IS NOT DISTINCT FROM 'standard-material')", 'updated_at = NOW()');

      const result = await client.query<CableTypeDefaultMaterialRow>(
        `
          UPDATE cable_type_default_materials
          SET ${fields.join(', ')}
          WHERE id = $${index}
            AND cable_type_id = $${index + 1}
          RETURNING
            id,
            cable_type_id,
            name,
            quantity,
            unit,
            remarks,
            source_kind,
            source_master_material_id,
            source_standard_material_assignment_ids,
            current_material_id, material_snapshot, inherited_override,
            created_at,
            updated_at;
        `,
        [...values, defaultMaterialId, cableTypeId],
      );

      const defaultMaterial = result.rows[0];

      if (!defaultMaterial) {
        res.status(404).json({ error: 'Default material not found' });
        return;
      }

      const changeLogEntry = await recordCableTypeChanges(
        client,
        projectId,
        cableTypeId,
        req.userId!,
        before,
      );
      const body = {
        defaultMaterial: mapCableTypeDefaultMaterialRow(defaultMaterial),
        changeLogEntry,
      };
      const status = 200;
      await finishDefaultChange(client, cableTypeId, mutation, { status, body });
      await client.query('COMMIT');
      committed = true;
      res.status(status).json(body);
    } catch (error) {
      if (respondToMutationError(error, res)) return;
      console.error('Update cable type default material error', error);
      res.status(500).json({ error: 'Failed to update default material' });
    } finally {
      if (client) {
        if (!committed) await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    }
  },
);

cableTypesRouter.delete(
  '/:cableTypeId/default-materials/:defaultMaterialId',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableTypeId, defaultMaterialId } = req.params;

    if (!projectId || !cableTypeId || !defaultMaterialId) {
      res.status(400).json({
        error: 'Project ID, cable type ID, and default material ID are required',
      });
      return;
    }

    let client: PoolClient | undefined;
    let committed = false;
    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      client = await pool.connect();
      await client.query('BEGIN');
      const before = await readCableTypeSnapshot(client, projectId, cableTypeId);
      if (!before) {
        res.status(404).json({ error: 'Cable type not found' });
        return;
      }

      const mutation = await startDefaultChange(client, req, cableTypeId);
      if (mutation?.replay) {
        res.status(mutation.replay.value.status).json(mutation.replay.value.body);
        return;
      }

      const result = await client.query(
        `
          DELETE FROM cable_type_default_materials
          WHERE id = $1
            AND cable_type_id = $2;
        `,
        [defaultMaterialId, cableTypeId],
      );

      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Default material not found' });
        return;
      }

      const changeLogEntry = await recordCableTypeChanges(
        client,
        projectId,
        cableTypeId,
        req.userId!,
        before,
      );
      const body = { changeLogEntry };
      const status = 200;
      await finishDefaultChange(client, cableTypeId, mutation, { status, body });
      await client.query('COMMIT');
      committed = true;
      res.status(status).json(body);
    } catch (error) {
      if (respondToMutationError(error, res)) return;
      console.error('Delete cable type default material error', error);
      res.status(500).json({ error: 'Failed to delete default material' });
    } finally {
      if (client) {
        if (!committed) await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    }
  },
);

cableTypesRouter.get(
  '/:cableTypeId/default-materials/export',
  authenticate,
  requireProjectExport,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableTypeId } = req.params;

    if (!projectId || !cableTypeId) {
      res.status(400).json({ error: 'Project ID and cable type ID are required' });
      return;
    }

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const cableType = await findProjectCableTypeById(pool, projectId, cableTypeId);

      if (!cableType) {
        res.status(404).json({ error: 'Cable type not found' });
        return;
      }

      const defaultMaterials = await listCableTypeDefaultMaterials(pool, cableTypeId);
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Default Materials', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });

      const columns = [
        { name: CABLE_TYPE_DEFAULT_MATERIAL_EXCEL_HEADERS.material, width: 36 },
        { name: CABLE_TYPE_DEFAULT_MATERIAL_EXCEL_HEADERS.quantity, width: 18 },
        { name: CABLE_TYPE_DEFAULT_MATERIAL_EXCEL_HEADERS.unit, width: 16 },
        { name: CABLE_TYPE_DEFAULT_MATERIAL_EXCEL_HEADERS.remarks, width: 40 },
      ] as const;

      const rows = defaultMaterials.map((row) => [
        row.name ?? '',
        row.quantity !== null && row.quantity !== '' ? Number(row.quantity) : '',
        row.unit ?? '',
        row.remarks ?? '',
      ]);

      const table = worksheet.addTable({
        name: 'CableTypeDefaultMaterials',
        ref: 'A1',
        headerRow: true,
        totalsRow: false,
        style: {
          theme: 'TableStyleLight8',
          showFirstColumn: false,
          showLastColumn: false,
          showRowStripes: true,
          showColumnStripes: true,
        },
        columns: columns.map((column) => ({
          name: column.name,
          filterButton: true,
        })),
        rows: rows.length > 0 ? rows : [['', '', '', '']],
      });

      table.commit();

      columns.forEach((column, index) => {
        worksheet.getColumn(index + 1).width = column.width;
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const fileName = 'CablesAdditionalDefaultMaterials.xlsx';

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      res.send(Buffer.from(buffer));
    } catch (error) {
      console.error('Export cable type default materials error', error);
      res.status(500).json({ error: 'Failed to export default materials' });
    }
  },
);

cableTypesRouter.get(
  '/template',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    try {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Cable Types', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });

      const columns = [
        { name: CABLE_EXCEL_HEADERS.name, key: 'type', width: 32 },
        { name: CABLE_EXCEL_HEADERS.purpose, key: 'purpose', width: 36 },
        { name: CABLE_EXCEL_HEADERS.diameter, key: 'diameter', width: 18 },
        { name: CABLE_EXCEL_HEADERS.weight, key: 'weight', width: 18 },
      ] as const;

      const table = worksheet.addTable({
        name: 'CableTypes',
        ref: 'A1',
        headerRow: true,
        totalsRow: false,
        style: {
          theme: 'TableStyleLight8',
          showFirstColumn: false,
          showLastColumn: false,
          showRowStripes: true,
          showColumnStripes: true,
        },
        columns: columns.map((column) => ({
          name: column.name,
          filterButton: true,
        })),
        rows: [['', '', '', '']],
      });

      table.commit();

      columns.forEach((column, index) => {
        worksheet.getColumn(index + 1).width = column.width;
        if (column.key === 'diameter') {
          worksheet.getColumn(index + 1).numFmt = '#,##0.00';
        }
        if (column.key === 'weight') {
          worksheet.getColumn(index + 1).numFmt = '#,##0.000';
        }
      });

      const buffer = await workbook.xlsx.writeBuffer();

      const fileName = 'cable-types-template.xlsx';

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      res.send(Buffer.from(buffer));
    } catch (error) {
      console.error('Generate cable types template error', error);
      res.status(500).json({ error: 'Failed to generate template' });
    }
  },
);

cableTypesRouter.get(
  '/export',
  authenticate,
  requireProjectExport,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const result = await pool.query<CableTypeRow>(
        `
          ${selectCableTypesQuery}
          WHERE project_id = $1
          ORDER BY name ASC;
        `,
        [projectId],
      );

      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Cable Types', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });

      const columns = [
        { name: CABLE_EXCEL_HEADERS.name, key: 'type', width: 32 },
        { name: CABLE_EXCEL_HEADERS.purpose, key: 'purpose', width: 36 },
        { name: CABLE_EXCEL_HEADERS.diameter, key: 'diameter', width: 18 },
        { name: CABLE_EXCEL_HEADERS.weight, key: 'weight', width: 18 },
      ] as const;

      const rows = result.rows.map((row: CableTypeRow) => [
        row.name ?? '',
        row.purpose ?? '',
        row.diameter_mm !== null && row.diameter_mm !== '' ? Number(row.diameter_mm) : '',
        row.weight_kg_per_m !== null && row.weight_kg_per_m !== ''
          ? Number(row.weight_kg_per_m)
          : '',
      ]);

      const table = worksheet.addTable({
        name: 'CableTypes',
        ref: 'A1',
        headerRow: true,
        totalsRow: false,
        style: {
          theme: 'TableStyleLight8',
          showFirstColumn: false,
          showLastColumn: false,
          showRowStripes: true,
          showColumnStripes: true,
        },
        columns: columns.map((column) => ({
          name: column.name,
          filterButton: true,
        })),
        rows: rows.length > 0 ? rows : [['', '', '', '']],
      });

      table.commit();

      columns.forEach((column, index) => {
        worksheet.getColumn(index + 1).width = column.width;
        if (column.key === 'diameter') {
          worksheet.getColumn(index + 1).numFmt = '#,##0.00';
        }
        if (column.key === 'weight') {
          worksheet.getColumn(index + 1).numFmt = '#,##0.000';
        }
      });

      const buffer = await workbook.xlsx.writeBuffer();

      const projectSegment = sanitizeFileSegment(project.project_number);
      const fileName = `${projectSegment}-cables.xlsx`;

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      res.send(Buffer.from(buffer));
    } catch (error) {
      console.error('Export cable types error', error);
      res.status(500).json({ error: 'Failed to export cable types' });
    }
  },
);

export { cableTypesRouter };
