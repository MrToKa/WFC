import { captureTrayMaterialSnapshot, sameTraySelection } from '../services/projectCatalogSnapshotService.js';
import { respondToMutationError } from '../services/mutationService.js';
import { rememberMeasurements } from '../services/trayOverview.js';
import type { PoolClient } from 'pg';
import { randomUUID } from 'crypto';
import path from 'node:path';
import type { Request, Response } from 'express';
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { uploadExcelFile } from '../utils/excelUpload.js';
import * as XLSX from 'xlsx';
import { pool } from '../db.js';
import { mapTrayRow } from '../models/tray.js';
import type { TrayRow } from '../models/tray.js';
import { mapProjectRow } from '../models/project.js';
import { drawingAccessTransaction } from '../pathfinder/drawingAccess.js';
import { readProjectDrawingFreeSpace } from '../pathfinder/drawingSnapshots.js';
import { requestPrincipal, principalTransaction, requireCurrentLogin } from '../pathfinder/auth.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { projectDrawingMetricsSchema } from '../../shared/trayDrawingSnapshot.js';
import { authenticate, requireProjectEdit, requireProjectExport } from '../middleware.js';
import { ensureProjectExists } from '../services/projectService.js';
import { recordTrayChanges } from '../services/trayChangeLogService.js';
import { synchronizeSubstituteTrayProfile } from '../cadDesign/substituteTrayProfile.js';
import { PublicationError } from '../cadDesign/routePublication.js';
import { readCurrentTrayAutoLength, TrayAutoLengthError } from '../services/trayAutoLengthService.js';
import { readTrayAutoLengthCaptureContext } from '../services/trayAutoLengthCaptureService.js';
import { getPathFinderRuntime } from '../pathfinder/runtime.js';
import { canonicalPurposeJson } from '../../shared/pathfinderPurposePolicy.js';
import {
  excelImportError,
  getExcelRowNumber,
  parseExcelNumber,
  readExcelImportRows,
  validateExcelImport,
} from '../utils/excelImport.js';
import { createTraySchema, updateTraySchema } from '../validators.js';


const TRAY_EXCEL_HEADERS = {
  name: 'Name',
  type: 'Type',
  purpose: 'Purpose',
  width: 'Width [mm]',
  height: 'Height [mm]',
  length: 'Length [mm]',
  freeSpace: 'Cable tray free space [%]',
} as const;

const normalizeOptionalString = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const sanitizeFileSegment = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';

const toNumberOrNull = (value: string | number | null): number | null => {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  let normalized = value.trim();

  if (normalized === '') {
    return null;
  }

  normalized = normalized.replace(/\s*(mm|m)$/i, '').trim();
  normalized = normalized.replace(/\s+/g, '');

  if (normalized.includes(',') && normalized.includes('.')) {
    if (normalized.lastIndexOf(',') > normalized.lastIndexOf('.')) {
      normalized = normalized.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = normalized.replace(/,/g, '');
    }
  } else if (normalized.includes(',')) {
    normalized = normalized.replace(',', '.');
  }

  return parseExcelNumber(normalized);
};

const selectTraysQuery = `
  SELECT
    id,
    project_id,
    name,
    tray_type,
    material_snapshot,
    purpose,
    width_mm,
    height_mm,
    length_mm,
    length_source,
    length_calculation,
    include_grounding_cable,
    grounding_cable_type_id,
    use_trefoil_clamps,
    trefoil_clamp_spacing_mm,
    change_log,
    created_at,
    updated_at
  FROM trays
`;

type TrayImportRequest = Request & {
  params: {
    projectId?: string;
  };
  file?: {
    buffer: Buffer;
    originalname?: string;
  };
};

type TrayExportBody = {
  freeSpaceByTrayId?: Record<string, unknown>;
};

const traysRouter = Router({ mergeParams: true });

traysRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  const { projectId } = req.params;

  if (!projectId) {
    res.status(400).json({ error: 'Project ID is required' });
    return;
  }

  try {
    if (req.query.drawingMetrics === '1') {
      const metrics = await drawingAccessTransaction(pool, projectId, requestPrincipal(req), async client => projectDrawingMetricsSchema.parse(await readProjectDrawingFreeSpace(client, projectId)));
      rememberMeasurements(metrics);
      res.setHeader('Cache-Control', 'private, no-store'); res.json(metrics); return;
    }
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const result = await pool.query<TrayRow>(
      `
        ${selectTraysQuery}
        WHERE project_id = $1
        ORDER BY name ASC;
      `,
      [projectId],
    );

    res.json({ trays: result.rows.map(mapTrayRow) });
  } catch (error) {
    console.error('List trays error', error);
    res.status(500).json({ error: 'Failed to fetch trays' });
  }
});

traysRouter.get(
  '/template',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    try {
      const projectRow = await ensureProjectExists(projectId);

      if (!projectRow) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      const project = mapProjectRow(projectRow);

      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Trays', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });

      const columns = [
        { name: TRAY_EXCEL_HEADERS.name, key: 'name', width: 30 },
        { name: TRAY_EXCEL_HEADERS.type, key: 'type', width: 24 },
        { name: TRAY_EXCEL_HEADERS.purpose, key: 'purpose', width: 36 },
        { name: TRAY_EXCEL_HEADERS.length, key: 'length', width: 18 },
      ] as const;

      const table = worksheet.addTable({
        name: 'Trays',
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
        rows: [Array(columns.length).fill('')],
      });

      table.commit();

      columns.forEach((column, index) => {
        const excelColumn = worksheet.getColumn(index + 1);
        excelColumn.width = column.width;

        if (column.key === 'length') {
          excelColumn.numFmt = '#,##0.000';
        }
      });

      const buffer = await workbook.xlsx.writeBuffer();

      const projectSegment = sanitizeFileSegment(project.projectNumber);
      const fileName = `${projectSegment}-trays-template.xlsx`;

      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      res.send(Buffer.from(buffer));
    } catch (error) {
      console.error('Generate trays template error', error);
      res.status(500).json({ error: 'Failed to generate template' });
    }
  },
);

traysRouter.post(
  '/export',
  authenticate,
  requireProjectExport,
  async (
    req: Request<{ projectId?: string }, unknown, TrayExportBody>,
    res: Response,
  ): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    try {
      const exported = await drawingAccessTransaction(pool, projectId, requestPrincipal(req), async client => {
      const computed = projectDrawingMetricsSchema.parse(await readProjectDrawingFreeSpace(client, projectId));
      const { project, trays, freeSpaceByTrayId } = computed;
      // Legacy client free-space maps never override the server's computed layout.
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Trays', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });

      const columns = [
        { name: TRAY_EXCEL_HEADERS.name, key: 'name', width: 30 },
        { name: TRAY_EXCEL_HEADERS.type, key: 'type', width: 24 },
        { name: TRAY_EXCEL_HEADERS.purpose, key: 'purpose', width: 36 },
        { name: TRAY_EXCEL_HEADERS.width, key: 'width', width: 18 },
        { name: TRAY_EXCEL_HEADERS.height, key: 'height', width: 18 },
        { name: TRAY_EXCEL_HEADERS.length, key: 'length', width: 18 },
        { name: TRAY_EXCEL_HEADERS.freeSpace, key: 'freeSpace', width: 24 },
      ] as const;

      const rows = trays.map((tray) => {
        const freeSpacePercent = freeSpaceByTrayId[tray.id];
        const roundedFreeSpace =
          typeof freeSpacePercent === 'number' && Number.isFinite(freeSpacePercent)
            ? Math.round(freeSpacePercent * 100) / 100
            : null;

        return [
          tray.name,
          tray.type ?? '',
          tray.purpose ?? '',
          tray.widthMm ?? '',
          tray.heightMm ?? '',
          tray.lengthMm ?? '',
          roundedFreeSpace ?? '',
        ];
      });

      const table = worksheet.addTable({
        name: 'Trays',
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
        rows: rows.length > 0 ? rows : [['', '', '', '', '', '', '']],
      });

      table.commit();

      columns.forEach((column, index) => {
        const excelColumn = worksheet.getColumn(index + 1);
        excelColumn.width = column.width;

        if (column.key === 'width' || column.key === 'height') {
          excelColumn.numFmt = '#,##0.00';
        } else if (column.key === 'length') {
          excelColumn.numFmt = '#,##0.000';
        } else if (column.key === 'freeSpace') {
          excelColumn.numFmt = '0.00" %"';
        }
      });

      const proof = workbook.addWorksheet('Drawing provenance');
      proof.addRow(['Layout algorithm', computed.layoutAlgorithmVersion]);
      proof.addRow(['Catalog revision', computed.revisions.catalogRevision]);
      proof.addRow(['Drawing policy revision', computed.revisions.drawingPolicyRevision]);
      proof.addRow(['Drawing input revision', computed.revisions.drawingInputRevision]);
      proof.addRow(['Tray ID', 'Layout SHA256', 'Input SHA256', 'State']);
      for (const row of computed.provenance) proof.addRow([row.trayId, row.layoutSha256, row.inputSha256, row.state]);
      const buffer = await workbook.xlsx.writeBuffer();

      const projectSegment = sanitizeFileSegment(project.projectNumber);
      const fileName = `${projectSegment}-trays.xlsx`;

      return { buffer: Buffer.from(buffer), fileName };
      });
      const { buffer, fileName } = exported;
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

      res.send(Buffer.from(buffer));
    } catch (error) {
      console.error('Export trays error', error);
      res.status(error instanceof PathFinderError ? error.status : 500).json({ error: error instanceof PathFinderError ? error.message : 'Failed to export trays', ...(error instanceof PathFinderError ? { code: error.code } : {}) });
    }
  },
);

traysRouter.get('/:trayId/auto-length/capture-context', requireProjectEdit, async (req: Request, res: Response): Promise<void> => {
  try {
    const { projectId, trayId } = req.params;
    const context = await principalTransaction(pool, projectId, requestPrincipal(req), client => readTrayAutoLengthCaptureContext(client, projectId, trayId));
    res.setHeader('Cache-Control', 'private, no-store'); res.json({ context });
  } catch (error) {
    if (error instanceof TrayAutoLengthError || error instanceof PathFinderError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
    res.status(500).json({ error: 'The tray assignment could not be read. Try Auto-length again.' });
  }
});

traysRouter.post('/:trayId/auto-length/capture', requireProjectEdit, async (req: Request, res: Response): Promise<void> => {
  const controller = new AbortController(), abort = () => controller.abort(), timer = setTimeout(abort, 140000);
  req.once('aborted', abort);
  try {
    const { projectId, trayId } = req.params, who = requestPrincipal(req);
    await principalTransaction(pool, projectId, who, async () => undefined);
    const authorize = async (client: PoolClient) => {
      if (!(await client.query('SELECT id FROM projects WHERE id=$1 FOR NO KEY UPDATE', [projectId])).rows.length) throw new PathFinderError('PROJECT_NOT_FOUND', 404);
      const user = (await client.query<{ is_admin: boolean }>('SELECT is_admin FROM users WHERE id=$1 FOR SHARE', [who.userId])).rows[0];
      if (!user?.is_admin) throw new PathFinderError('ADMIN_REQUIRED', 403);
      await requireCurrentLogin(client, who);
    };
    const autoLength = await getPathFinderRuntime().trayAutoLengths.capture(projectId, trayId, req.body, authorize, controller.signal);
    res.setHeader('Cache-Control', 'private, no-store'); res.json({ autoLength });
  } catch (error) {
    if (error instanceof TrayAutoLengthError || error instanceof PathFinderError) { res.status(error.status).json({ error: error.message, code: error.code }); return; }
    res.status(controller.signal.aborted ? 503 : 500).json({ error: 'The tray measurement could not finish. Its previous length was kept. Try Auto-length again.', code: 'TRAY_AUTO_LENGTH_CAPTURE_FAILED' });
  } finally { clearTimeout(timer); req.removeListener('aborted', abort); }
});

traysRouter.get('/:trayId/auto-length', async (req: Request, res: Response): Promise<void> => {
  const { projectId, trayId } = req.params;
  if (!projectId || !trayId) {
    res.status(400).json({ error: 'Project ID and tray ID are required' });
    return;
  }
  try {
    if (!await ensureProjectExists(projectId)) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const tray = await pool.query('SELECT id FROM trays WHERE project_id = $1 AND id = $2', [projectId, trayId]);
    if (!tray.rows[0]) {
      res.status(404).json({ error: 'Tray not found' });
      return;
    }
    const autoLength = await readCurrentTrayAutoLength(pool, projectId, trayId);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ autoLength });
  } catch (error) {
    if (error instanceof TrayAutoLengthError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    console.error('Calculate tray length error', error);
    res.status(500).json({ error: 'The automatic tray length could not be read. Try again.' });
  }
});

traysRouter.get('/:trayId', async (req: Request, res: Response): Promise<void> => {
  const { projectId, trayId } = req.params;

  if (!projectId || !trayId) {
    res.status(400).json({ error: 'Project ID and tray ID are required' });
    return;
  }

  try {
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const result = await pool.query<TrayRow>(
      `
          ${selectTraysQuery}
          WHERE id = $1
            AND project_id = $2;
        `,
      [trayId, projectId],
    );

    const tray = result.rows[0];

    if (!tray) {
      res.status(404).json({ error: 'Tray not found' });
      return;
    }

    res.json({ tray: mapTrayRow(tray) });
  } catch (error) {
    console.error('Fetch tray error', error);
    res.status(500).json({ error: 'Failed to fetch tray' });
  }
});

traysRouter.post(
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
      console.error('Verify project for tray create error', error);
      res.status(500).json({ error: 'Failed to verify project' });
      return;
    }

    const parseResult = createTraySchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const {
      name,
      type,
      purpose,
      widthMm,
      heightMm,
      lengthMm,
      useTrefoilClamps,
      trefoilClampSpacingMm,
    } = parseResult.data;

    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const result = await client.query<TrayRow>(
        `
          INSERT INTO trays (
            id,
            project_id,
            name,
            tray_type,
            purpose,
            width_mm,
            height_mm,
            length_mm,
            use_trefoil_clamps,
            trefoil_clamp_spacing_mm,
            material_snapshot
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          RETURNING
            id,
            project_id,
            name,
            tray_type,
            purpose,
            width_mm,
            height_mm,
            length_mm,
            length_source,
            length_calculation,
            include_grounding_cable,
            grounding_cable_type_id,
            use_trefoil_clamps,
            trefoil_clamp_spacing_mm,
            material_snapshot,
            created_at,
            updated_at;
        `,
        [
          randomUUID(),
          projectId,
          name.trim(),
          normalizeOptionalString(type ?? null),
          normalizeOptionalString(purpose ?? null),
          widthMm ?? null,
          heightMm ?? null,
          lengthMm ?? null,
          useTrefoilClamps ?? false,
          trefoilClampSpacingMm ?? 600,
          await captureTrayMaterialSnapshot(client, normalizeOptionalString(type ?? null)),
        ],
      );

      await recordTrayChanges(client, req.userId!, null, result.rows[0]);
      await client.query('COMMIT');
      res.status(201).json({ tray: mapTrayRow(result.rows[0]) });
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      if (respondToMutationError(error, res)) return;
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === '23505'
      ) {
        res.status(409).json({ error: 'A tray with this name already exists for the project' });
        return;
      }

      console.error('Create tray error', error);
      res.status(500).json({ error: 'Failed to create tray' });
    } finally {
      client?.release();
    }
  },
);

traysRouter.patch(
  '/:trayId',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, trayId } = req.params;

    if (!projectId || !trayId) {
      res.status(400).json({ error: 'Project ID and tray ID are required' });
      return;
    }

    const parseResult = updateTraySchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const {
      name,
      type,
      purpose,
      widthMm,
      heightMm,
      lengthMm,
      lengthSource,
      autoLengthReference,
      approvedManualLengthMm,
      includeGroundingCable,
      groundingCableTypeId,
      useTrefoilClamps,
      trefoilClampSpacingMm,
    } = parseResult.data;

    if (groundingCableTypeId !== undefined && groundingCableTypeId !== null) {
      try {
        const cableTypeResult = await pool.query(
          `
            SELECT project_id
            FROM cable_types
            WHERE id = $1;
          `,
          [groundingCableTypeId],
        );

        if (cableTypeResult.rowCount === 0 || cableTypeResult.rows[0]?.project_id !== projectId) {
          res.status(400).json({
            error: 'Grounding cable type does not belong to this project',
          });
          return;
        }
      } catch (error) {
        console.error('Validate grounding cable type error', error);
        res.status(500).json({ error: 'Failed to update tray' });
        return;
      }
    }

    if (name !== undefined) {
      try {
        const duplicate = await pool.query(
          `
            SELECT id
            FROM trays
            WHERE project_id = $1
              AND id <> $2
              AND lower(name) = lower($3);
          `,
          [projectId, trayId, name.trim()],
        );

        if ((duplicate.rowCount ?? 0) > 0) {
          res.status(409).json({ error: 'A tray with this name already exists for the project' });
          return;
        }
      } catch (error) {
        console.error('Duplicate tray name check error', error);
        res.status(500).json({ error: 'Failed to update tray' });
        return;
      }
    }

    const fields: string[] = [];
    const values: Array<string | number | boolean | null> = [];
    let index = 1;

    if (name !== undefined) {
      fields.push(`name = $${index++}`);
      values.push(name.trim());
    }
    if (type !== undefined) {
      fields.push(`tray_type = $${index++}`);
      values.push(normalizeOptionalString(type) ?? null);
    }
    if (purpose !== undefined) {
      fields.push(`purpose = $${index++}`);
      values.push(normalizeOptionalString(purpose) ?? null);
    }
    if (widthMm !== undefined) {
      fields.push(`width_mm = $${index++}`);
      values.push(widthMm ?? null);
    }
    if (heightMm !== undefined) {
      fields.push(`height_mm = $${index++}`);
      values.push(heightMm ?? null);
    }
    if (lengthMm !== undefined) {
      fields.push(`length_mm = $${index++}`);
      values.push(lengthMm ?? null);
    }
    if (includeGroundingCable !== undefined) {
      fields.push(`include_grounding_cable = $${index++}`);
      values.push(includeGroundingCable);
    }
    if (groundingCableTypeId !== undefined) {
      fields.push(`grounding_cable_type_id = $${index++}`);
      values.push(groundingCableTypeId);
    }
    if (useTrefoilClamps !== undefined) {
      fields.push(`use_trefoil_clamps = $${index++}`);
      values.push(useTrefoilClamps);
    }
    if (trefoilClampSpacingMm !== undefined) {
      fields.push(`trefoil_clamp_spacing_mm = $${index++}`);
      values.push(trefoilClampSpacingMm);
    }

    fields.push(`updated_at = NOW()`);

    let client: PoolClient | undefined;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const previous = await client.query<TrayRow>(
        'SELECT * FROM trays WHERE project_id = $1 AND id = $2 FOR UPDATE',
        [projectId, trayId],
      );
      if (!previous.rows[0]) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Tray not found' });
        return;
      }
      if (type !== undefined && !sameTraySelection(previous.rows[0].tray_type, type)) {
        const captured = await captureTrayMaterialSnapshot(client, normalizeOptionalString(type));
        fields.push(`material_snapshot = $${index++}::jsonb`);
        values.push(captured ? JSON.stringify(captured) : null);
      }
      if (lengthSource === 'auto') {
        const oldLengthMm = toNumberOrNull(previous.rows[0].length_mm);
        if (previous.rows[0].length_source !== 'auto' && oldLengthMm !== null && approvedManualLengthMm !== oldLengthMm) {
          await client.query('ROLLBACK');
          res.status(409).json({ error: 'Approve replacing the current manual length with Auto-length before saving. Refresh the tray if its manual length changed.', code: 'TRAY_MANUAL_LENGTH_APPROVAL_REQUIRED' });
          return;
        }
        const measured = await readCurrentTrayAutoLength(client, projectId, trayId);
        const { lengthMm: _measuredLength, elementCount: _elementCount, ...measuredReference } = measured;
        if (measured.lengthMm !== lengthMm || !autoLengthReference ||
          canonicalPurposeJson(measuredReference) !== canonicalPurposeJson(autoLengthReference)) {
          await client.query('ROLLBACK');
          res.status(409).json({ error: 'The model or tray geometry changed after the preview. Choose Auto-length again before saving.', code: 'TRAY_AUTO_LENGTH_STALE' });
          return;
        }
        fields.push(`length_source = $${index++}`, `length_calculation = $${index++}`);
        values.push('auto', JSON.stringify({ ...measured, calculatedAt: new Date().toISOString() }));
      } else if (lengthSource === 'manual' || (lengthMm !== undefined && lengthMm !== toNumberOrNull(previous.rows[0].length_mm))) {
        fields.push(`length_source = $${index++}`, `length_calculation = $${index++}`);
        values.push('manual', null);
      }
      const result = await client.query<TrayRow>(
        `
          UPDATE trays
          SET ${fields.join(', ')}
          WHERE id = $${index}
            AND project_id = $${index + 1}
          RETURNING
            id,
            project_id,
            name,
            tray_type,
            purpose,
            width_mm,
            height_mm,
            length_mm,
            length_source,
            length_calculation,
            include_grounding_cable,
            grounding_cable_type_id,
            use_trefoil_clamps,
            trefoil_clamp_spacing_mm,
            material_snapshot,
            change_log,
            created_at,
            updated_at;
        `,
        [...values, trayId, projectId],
      );

      const tray = result.rows[0];

      if (!tray) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Tray not found' });
        return;
      }

      await synchronizeSubstituteTrayProfile(client, previous.rows[0], tray, req.userId!);
      await recordTrayChanges(client, req.userId!, previous.rows[0], tray);
      await client.query('COMMIT');
      res.json({ tray: mapTrayRow(tray) });
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      if (respondToMutationError(error, res)) return;
      if (error instanceof TrayAutoLengthError || error instanceof PathFinderError) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      if (['40P01', '40001'].includes((error as { code?: string }).code ?? '')) {
        res.status(409).json({ error: 'The linked CAD route changed during the edit. Refresh and save again.' });
        return;
      }
      console.error('Update tray error', error);
      res.status(500).json({ error: 'Failed to update tray' });
    } finally {
      client?.release();
    }
  },
);

traysRouter.delete(
  '/:trayId',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, trayId } = req.params;

    if (!projectId || !trayId) {
      res.status(400).json({ error: 'Project ID and tray ID are required' });
      return;
    }

    try {
      const result = await pool.query(
        `
          DELETE FROM trays
          WHERE id = $1
            AND project_id = $2;
        `,
        [trayId, projectId],
      );

      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Tray not found' });
        return;
      }

      res.status(204).send();
    } catch (error) {
      console.error('Delete tray error', error);
      res.status(500).json({ error: 'Failed to delete tray' });
    }
  },
);

traysRouter.post(
  '/import',
  authenticate,
  requireProjectEdit,
  uploadExcelFile,
  async (req: TrayImportRequest, res: Response): Promise<void> => {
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
      console.error('Verify project for tray import error', error);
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
      console.error('Read tray import workbook error', error);
      res.status(400).json({ error: 'Failed to read Excel workbook' });
      return;
    }

    const rows = readExcelImportRows(worksheet, [
      TRAY_EXCEL_HEADERS.width,
      TRAY_EXCEL_HEADERS.height,
      TRAY_EXCEL_HEADERS.length,
    ]);

    const issues = validateExcelImport(worksheet, [
      { headers: [TRAY_EXCEL_HEADERS.name], required: true, maxLength: 200, unique: true },
      { headers: [TRAY_EXCEL_HEADERS.type], maxLength: 500 },
      { headers: [TRAY_EXCEL_HEADERS.purpose], maxLength: 500 },
      // Numeric limits are checked below after the existing localized dimension parser.
      ...[TRAY_EXCEL_HEADERS.width, TRAY_EXCEL_HEADERS.height, TRAY_EXCEL_HEADERS.length].map(
        (header) => ({ headers: [header] }),
      ),
    ]);

    const summary = {
      inserted: 0,
      updated: 0,
      skipped: 0,
    };

    const prepared: Array<{
      key: string;
      name: string;
      type: string | null;
      typeKey: string | null;
      purpose: string | null;
      width: number | null;
      height: number | null;
      length: number | null;
    }> = [];

    const seenNames = new Set<string>();

    for (const [index, row] of rows.entries()) {
      const rawName = row[TRAY_EXCEL_HEADERS.name] as unknown;
      const name = typeof rawName === 'number' ? String(rawName) : String(rawName ?? '').trim();

      if (name === '') {
        summary.skipped += 1;
        continue;
      }

      const key = name.toLowerCase();

      if (seenNames.has(key)) {
        summary.skipped += 1;
        continue;
      }

      seenNames.add(key);

      const typeValue = normalizeOptionalString(String(row[TRAY_EXCEL_HEADERS.type] ?? ''));

      const dimension = (header: string): number | null => {
        const value = row[header];
        const parsed = toNumberOrNull(typeof value === 'number' ? value : String(value ?? ''));
        if (
          String(value ?? '').trim() !== '' &&
          (typeof value === 'boolean' || parsed === null || parsed < 0 || parsed > 1_000_000)
        ) {
          issues.push({
            row: getExcelRowNumber(row, index),
            column: header,
            message: 'Enter a valid number between 0 and 1000000.',
          });
        }
        return parsed;
      };

      prepared.push({
        key,
        name,
        type: typeValue,
        typeKey: typeValue ? typeValue.toLowerCase() : null,
        purpose: normalizeOptionalString(String(row[TRAY_EXCEL_HEADERS.purpose] ?? '')),
        width: dimension(TRAY_EXCEL_HEADERS.width),
        height: dimension(TRAY_EXCEL_HEADERS.height),
        length: dimension(TRAY_EXCEL_HEADERS.length),
      });
    }

    if (issues.length > 0) {
      res.status(400).json(excelImportError(issues));
      return;
    }

    if (prepared.length === 0) {
      try {
        const existing = await pool.query<TrayRow>(
          `
            ${selectTraysQuery}
            WHERE project_id = $1
            ORDER BY name ASC;
          `,
          [projectId],
        );

        res.json({
          summary,
          trays: existing.rows.map(mapTrayRow),
        });
      } catch (error) {
        console.error('Fetch trays after empty import error', error);
        res.status(500).json({
          error: 'No rows imported and failed to fetch existing trays',
          summary,
        });
      }
      return;
    }

    let client: PoolClient | undefined;

    try {
      client = await pool.connect();
      await client.query('BEGIN');

      const existingResult = await client.query<TrayRow>(
        `
          ${selectTraysQuery}
          WHERE project_id = $1
            AND lower(name) = ANY($2::text[])
          ORDER BY id FOR UPDATE;
        `,
        [projectId, prepared.map((row) => row.key)],
      );

      const existingMap = new Map<string, TrayRow>();

      for (const existing of existingResult.rows) {
        existingMap.set(existing.name.toLowerCase(), existing);
      }

      const capturedByType = new Map<string, Awaited<ReturnType<typeof captureTrayMaterialSnapshot>>>();
      for (const row of prepared) {
        const existing = existingMap.get(row.key);
        const unchanged = existing && sameTraySelection(existing.tray_type, row.type);
        if (!unchanged && row.typeKey && !capturedByType.has(row.typeKey)) {
          capturedByType.set(row.typeKey, await captureTrayMaterialSnapshot(client, row.type));
        }
        const captured = unchanged
          ? existing.material_snapshot ?? null
          : capturedByType.get(row.typeKey ?? '') ?? null;
        const widthMm = unchanged ? row.width ?? existing.width_mm : captured?.material.widthMm ?? row.width;
        const heightMm = unchanged ? row.height ?? existing.height_mm : captured?.material.heightMm ?? row.height;

        if (existing) {
          const updated = await client.query<TrayRow>(
            `
              UPDATE trays
              SET
                tray_type = $1,
                material_snapshot = $7,
                purpose = $2,
                width_mm = $3,
                height_mm = $4,
                length_mm = $5,
                length_source = 'manual',
                length_calculation = NULL,
                updated_at = NOW()
              WHERE id = $6
              RETURNING *;
            `,
            [row.type, row.purpose, widthMm, heightMm, row.length, existing.id, captured],
          );
          await synchronizeSubstituteTrayProfile(client, existing, updated.rows[0], req.userId!);
          await recordTrayChanges(client, req.userId!, existing, updated.rows[0]);
          summary.updated += 1;
        } else {
          const inserted = await client.query<TrayRow>(
            `
              INSERT INTO trays (
                id,
                project_id,
                name,
                tray_type,
                purpose,
                width_mm,
                height_mm,
                length_mm, material_snapshot
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
              RETURNING *;
            `,
            [
              randomUUID(),
              projectId,
              row.name,
              row.type,
              row.purpose,
              widthMm,
              heightMm,
              row.length,
              captured,
            ],
          );
          await recordTrayChanges(client, req.userId!, null, inserted.rows[0]);
          summary.inserted += 1;
        }
      }

      await client.query('COMMIT');
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      if (respondToMutationError(error, res)) return;
      console.error('Import trays error', error);
      if (error instanceof PathFinderError) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      res.status(500).json({ error: 'Failed to import trays' });
      return;
    } finally {
      client?.release();
    }

    try {
      const refreshed = await pool.query<TrayRow>(
        `
          ${selectTraysQuery}
          WHERE project_id = $1
          ORDER BY name ASC;
        `,
        [projectId],
      );

      res.json({
        summary,
        trays: refreshed.rows.map(mapTrayRow),
      });
    } catch (error) {
      console.error('Fetch trays after import error', error);
      res.status(500).json({
        error: 'Trays imported but failed to refresh list',
        summary,
      });
    }
  },
);

export { traysRouter };
