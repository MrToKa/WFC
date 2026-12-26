import { progressIssuesRouter } from './progressIssuesRoutes.js';
import { progressEnabled } from '../services/progress/rollout.js';
import { scopeContext } from '../services/progress/scope.js';
import { projectTrayPurposesRouter } from './projectTrayPurposesRoutes.js';
import { equipmentRouter } from './equipmentRoutes.js';
import { progressOverview, cableScope, progressReport } from './progressRoutes.js';
import { progressTimeZone } from '../services/progress/calendar.js';
import { projectOverview } from './projectOverview.js';
import { serveGvlPilotReport } from './gvlPilotReport.js';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { Router } from 'express';
import type { PoolClient } from 'pg';
import { pool } from '../db.js';
import { mapProjectRow } from '../models/project.js';
import type { ProjectRow } from '../models/project.js';
import {
  authenticate,
  requireAdmin,
  requireProjectEdit,
  requireProjectExport,
  loadCurrentUserRole,
  requireProjectAccess,
  requireProjectReadOnly,
} from '../middleware.js';
import { clearProjectDataSchema, createProjectSchema, updateProjectSchema } from '../validators.js';
import { ensureProjectExists } from '../services/projectService.js';
import { recordProjectChanges } from '../services/projectChangeLogService.js';
import { withTransaction } from '../utils/transaction.js';
import { cableTypesRouter } from './cableTypesRoutes.js';
import { cablesRouter } from './cablesRoutes.js';
import { roxtecEntriesRouter } from './roxtecEntriesRoutes.js';
import { traysRouter } from './traysRoutes.js';
import { assistantRouter } from '../assistant/routes.js';
import { projectFilesRouter } from './projectFilesRoutes.js';
import { changeOrdersRouter, internalNcrsRouter } from './changeOrdersRoutes.js';
import { projectTrayDataRouter } from './projectTrayDataRoutes.js';
import { modelRegistryRouter } from './modelRegistryRoutes.js';
import { pathfinderRouter } from './pathfinderRoutes.js';
import { cadDesignRouter } from '../cadDesign/routes.js';
import { cadDesignEnabled } from '../cadDesign/configuration.js';

function progressSettings(id: string) {
  return { progressEnabled: progressEnabled(id), progressTimeZone: progressTimeZone(id) };
}

const projectsRouter = Router();
projectsRouter.use(authenticate, loadCurrentUserRole, requireProjectReadOnly);
projectsRouter.use('/:projectId', requireProjectAccess);
projectsRouter.get('/:projectId/overview', projectOverview);
projectsRouter.use('/:projectId/progress', (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store');
  if (progressEnabled(req.params.projectId)) next();
  else res.status(404).json({ error: 'Progress reports are disabled for this project.' });
});
projectsRouter.use('/:projectId/progress', progressIssuesRouter);
projectsRouter.get('/:projectId/progress/export.pdf', requireProjectExport, progressReport('pdf'));
projectsRouter.get('/:projectId/progress/overview', progressOverview);
projectsRouter.get('/:projectId/progress/report', progressReport('report'));
projectsRouter.get('/:projectId/progress/export.xlsx', requireProjectExport, progressReport('export'));
projectsRouter.get('/:projectId/progress/details', progressReport('details'));
projectsRouter.get('/:projectId/progress/cables/:cableId/scope', cableScope);
projectsRouter.patch('/:projectId/progress/cables/:cableId/scope', requireProjectEdit, cableScope);
projectsRouter.get('/:projectId/gvl-stage5/report', requireAdmin, serveGvlPilotReport);
const INVALID_TRAY_TEMPLATE_FILE = 'INVALID_TRAY_TEMPLATE_FILE';

type NormalizedSupportOverrides = Record<
  string,
  {
    distance: number | null;
    supportId: string | null;
  }
>;

type NormalizedTrayPurposeTemplates = Record<
  string,
  {
    fileId: string;
  }
>;

const syncSupportDistances = async (
  client: PoolClient,
  projectId: string,
  overrides: NormalizedSupportOverrides,
): Promise<void> => {
  const entries = Object.entries(overrides)
    .map(([trayType, value]) => [trayType.trim(), value] as const)
    .filter(
      ([trayType, value]) =>
        trayType !== '' && (value.distance !== null || value.supportId !== null),
    );

  await client.query(`DELETE FROM project_support_distances WHERE project_id = $1;`, [projectId]);

  for (const [trayType, value] of entries) {
    await client.query(
      `
          INSERT INTO project_support_distances (
            project_id,
            tray_type,
            support_distance,
            support_id,
            created_at,
            updated_at
          )
          VALUES ($1, $2, $3, $4, NOW(), NOW())
          ON CONFLICT (project_id, tray_type)
          DO UPDATE
          SET
            support_distance = EXCLUDED.support_distance,
            support_id = EXCLUDED.support_id,
            updated_at = NOW();
        `,
      [projectId, trayType, value.distance, value.supportId],
    );
  }
};

const syncTrayPurposeTemplates = async (
  client: PoolClient,
  projectId: string,
  templates: NormalizedTrayPurposeTemplates,
): Promise<void> => {
  const entries = Object.entries(templates)
    .map(([purpose, value]) => [purpose.trim(), value] as const)
    .filter(([purpose]) => purpose !== '');

  await client.query(`DELETE FROM project_tray_purpose_templates WHERE project_id = $1;`, [
    projectId,
  ]);

  if (entries.length > 0) {
    const fileIds = Array.from(new Set(entries.map(([, value]) => value.fileId)));
    if (fileIds.length > 0) {
      const { rows } = await client.query<{ id: string }>(
        `
            SELECT id
            FROM project_files
            WHERE project_id = $1
              AND id = ANY($2::uuid[])
          `,
        [projectId, fileIds],
      );
      if (rows.length !== fileIds.length) {
        throw new Error(INVALID_TRAY_TEMPLATE_FILE);
      }
    }
  }

  for (const [purpose, value] of entries) {
    await client.query(
      `
          INSERT INTO project_tray_purpose_templates (
            project_id,
            tray_purpose,
            project_file_id,
            created_at,
            updated_at
          )
          VALUES ($1, $2, $3, NOW(), NOW())
          ON CONFLICT (project_id, tray_purpose)
          DO UPDATE
          SET
            project_file_id = EXCLUDED.project_file_id,
            updated_at = NOW();
        `,
      [projectId, purpose, value.fileId],
    );
  }
};

type SupportOverrideInput =
  | {
      distance?: unknown;
      supportId?: unknown;
    }
  | number
  | null
  | undefined;

type TrayPurposeTemplateInput =
  | {
      fileId?: unknown;
    }
  | string
  | null
  | undefined;

type CableBundleSpacingInput = '0' | '1D' | '2D';

type CableCategorySettingsInput =
  | {
      maxRows?: number | null;
      maxColumns?: number | null;
      bundleSpacing?: CableBundleSpacingInput | null;
      trefoil?: boolean | null;
      trefoilSpacingBetweenBundles?: boolean | null;
      applyPhaseRotation?: boolean | null;
    }
  | null
  | undefined;

type CustomBundleRangeInput = {
  id: string;
  min: number;
  max: number;
};

type CustomBundleRangesInput = {
  mv?: CustomBundleRangeInput[];
  power?: CustomBundleRangeInput[];
  vfd?: CustomBundleRangeInput[];
  control?: CustomBundleRangeInput[];
} | null;

type CableLayoutInput =
  | {
      cableSpacing?: number | null;
      considerBundleSpacingAsFree?: boolean | null;
      minFreeSpacePercent?: number | null;
      maxFreeSpacePercent?: number | null;
      autoRerouteForFreeSpace?: boolean;
      mv?: CableCategorySettingsInput;
      power?: CableCategorySettingsInput;
      vfd?: CableCategorySettingsInput;
      control?: CableCategorySettingsInput;
      customBundleRanges?: CustomBundleRangesInput;
    }
  | null
  | undefined;

type NormalizedCableCategorySettings = {
  maxRows: number | null;
  maxColumns: number | null;
  bundleSpacing: CableBundleSpacingInput | null;
  trefoil: boolean | null;
  trefoilSpacingBetweenBundles: boolean | null;
  applyPhaseRotation: boolean | null;
};

const normalizeSupportDistances = (
  distances: Record<string, SupportOverrideInput>,
): NormalizedSupportOverrides => {
  const parseNumeric = (value: unknown): number | null => {
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : null;
    }

    if (typeof value === 'string') {
      const normalized = value.trim().replace(',', '.');
      if (normalized === '') {
        return null;
      }
      const parsed = Number(normalized);
      return Number.isFinite(parsed) ? parsed : null;
    }

    return null;
  };

  return Object.entries(distances).reduce<NormalizedSupportOverrides>(
    (acc, [trayType, rawValue]) => {
      const normalizedTrayType = trayType.trim();
      if (normalizedTrayType === '') {
        return acc;
      }

      let distance: number | null = null;
      let supportId: string | null = null;

      if (
        rawValue !== null &&
        rawValue !== undefined &&
        typeof rawValue === 'object' &&
        !Array.isArray(rawValue)
      ) {
        const candidate = rawValue as {
          distance?: unknown;
          supportId?: unknown;
        };

        if (candidate.distance !== undefined) {
          distance = candidate.distance === null ? null : parseNumeric(candidate.distance);
        }

        if (candidate.supportId !== undefined) {
          if (
            candidate.supportId === null ||
            (typeof candidate.supportId === 'string' && candidate.supportId.trim() === '')
          ) {
            supportId = null;
          } else if (typeof candidate.supportId === 'string') {
            supportId = candidate.supportId.trim();
          }
        }
      } else {
        distance = parseNumeric(rawValue);
      }

      if (distance === null && supportId === null) {
        return acc;
      }

      acc[normalizedTrayType] = { distance, supportId };
      return acc;
    },
    {},
  );
};

const normalizeTrayPurposeTemplates = (
  templates: Record<string, TrayPurposeTemplateInput>,
): NormalizedTrayPurposeTemplates => {
  return Object.entries(templates).reduce<NormalizedTrayPurposeTemplates>(
    (acc, [purpose, rawValue]) => {
      const normalizedPurpose = purpose.trim();
      if (normalizedPurpose === '') {
        return acc;
      }

      let fileId: string | null = null;

      if (typeof rawValue === 'string') {
        const trimmed = rawValue.trim();
        fileId = trimmed === '' ? null : trimmed;
      } else if (
        rawValue !== null &&
        rawValue !== undefined &&
        typeof rawValue === 'object' &&
        !Array.isArray(rawValue) &&
        'fileId' in rawValue
      ) {
        const candidate = (rawValue as { fileId?: unknown }).fileId;
        if (typeof candidate === 'string') {
          const trimmed = candidate.trim();
          fileId = trimmed === '' ? null : trimmed;
        }
      }

      if (fileId) {
        acc[normalizedPurpose] = { fileId };
      }

      return acc;
    },
    {},
  );
};

const normalizeCableCategory = (
  settings: CableCategorySettingsInput,
): NormalizedCableCategorySettings | null => {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    return null;
  }

  const maxRows =
    settings.maxRows === undefined || settings.maxRows === null
      ? null
      : Number.isInteger(settings.maxRows)
        ? settings.maxRows
        : null;
  const maxColumns =
    settings.maxColumns === undefined || settings.maxColumns === null
      ? null
      : Number.isInteger(settings.maxColumns)
        ? settings.maxColumns
        : null;
  const bundleSpacing =
    settings.bundleSpacing === undefined ? null : (settings.bundleSpacing ?? null);
  const trefoil =
    settings.trefoil === undefined ? null : settings.trefoil === null ? null : settings.trefoil;
  const trefoilSpacingBetweenBundles =
    settings.trefoilSpacingBetweenBundles === undefined
      ? null
      : settings.trefoilSpacingBetweenBundles === null
        ? null
        : settings.trefoilSpacingBetweenBundles;
  const applyPhaseRotation =
    settings.applyPhaseRotation === undefined
      ? null
      : settings.applyPhaseRotation === null
        ? null
        : settings.applyPhaseRotation;

  if (
    maxRows === null &&
    maxColumns === null &&
    bundleSpacing === null &&
    trefoil === null &&
    trefoilSpacingBetweenBundles === null &&
    applyPhaseRotation === null
  ) {
    return null;
  }

  return {
    maxRows,
    maxColumns,
    bundleSpacing,
    trefoil,
    trefoilSpacingBetweenBundles,
    applyPhaseRotation,
  };
};

const normalizeCableLayout = (layout: CableLayoutInput): Record<string, unknown> | null => {
  if (layout === null || layout === undefined) {
    return null;
  }

  if (typeof layout !== 'object' || Array.isArray(layout)) {
    return null;
  }

  const normalized: Record<string, unknown> = {};

  if ('autoRerouteForFreeSpace' in layout) {
    normalized.autoRerouteForFreeSpace = layout.autoRerouteForFreeSpace === true;
  }

  if ('cableSpacing' in layout) {
    const value = layout.cableSpacing;
    normalized.cableSpacing =
      value === null || value === undefined
        ? null
        : Number.isFinite(value)
          ? Math.round(value * 1000) / 1000
          : null;
  }

  if ('considerBundleSpacingAsFree' in layout) {
    const value = layout.considerBundleSpacingAsFree;
    normalized.considerBundleSpacingAsFree =
      value === null || value === undefined ? null : Boolean(value);
  }

  if ('minFreeSpacePercent' in layout) {
    const value = layout.minFreeSpacePercent;
    normalized.minFreeSpacePercent =
      value === null || value === undefined
        ? null
        : Number.isFinite(value)
          ? Math.min(100, Math.max(1, Math.round(value)))
          : null;
  }

  if ('maxFreeSpacePercent' in layout) {
    const value = layout.maxFreeSpacePercent;
    normalized.maxFreeSpacePercent =
      value === null || value === undefined
        ? null
        : Number.isFinite(value)
          ? Math.min(100, Math.max(1, Math.round(value)))
          : null;
  }

  const assignCategory = (
    key: 'mv' | 'power' | 'vfd' | 'control',
    value: CableCategorySettingsInput,
  ) => {
    const normalizedCategory = normalizeCableCategory(value);
    if (normalizedCategory) {
      normalized[key] = normalizedCategory;
    } else if (value !== undefined) {
      normalized[key] = null;
    }
  };

  if ('mv' in layout) {
    assignCategory('mv', layout.mv);
  }
  if ('power' in layout) {
    assignCategory('power', layout.power);
  }
  if ('vfd' in layout) {
    assignCategory('vfd', layout.vfd);
  }
  if ('control' in layout) {
    assignCategory('control', layout.control);
  }

  // Handle customBundleRanges
  if ('customBundleRanges' in layout) {
    const customRanges = layout.customBundleRanges;
    if (customRanges === null) {
      normalized.customBundleRanges = null;
    } else if (customRanges && typeof customRanges === 'object') {
      const normalizedRanges: Record<string, Array<{ id: string; min: number; max: number }>> = {};
      const validCategories = ['mv', 'power', 'vfd', 'control'] as const;
      let hasRanges = false;

      for (const category of validCategories) {
        const categoryRanges = customRanges[category];
        if (Array.isArray(categoryRanges) && categoryRanges.length > 0) {
          normalizedRanges[category] = categoryRanges
            .filter(
              (r): r is CustomBundleRangeInput =>
                r !== null &&
                typeof r === 'object' &&
                typeof r.id === 'string' &&
                typeof r.min === 'number' &&
                typeof r.max === 'number' &&
                r.max > r.min,
            )
            .map((r) => ({
              id: r.id,
              min: Math.round(r.min * 10) / 10,
              max: Math.round(r.max * 10) / 10,
            }));
          if (normalizedRanges[category].length > 0) {
            hasRanges = true;
          } else {
            delete normalizedRanges[category];
          }
        }
      }

      normalized.customBundleRanges = hasRanges ? normalizedRanges : null;
    }
  }

  return Object.keys(normalized).length > 0 ? normalized : null;
};

projectsRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await pool.query<ProjectRow & {
      can_edit: boolean;
      model_status: 'ready' | 'unavailable' | 'not-selected';
    }>(
      `
          SELECT
            p.id,
            p.project_number,
            p.name,
            p.customer,
            p.manager,
            p.description,
            p.secondary_tray_length,
            p.secondary_trigger_distance,
            p.connection_gap,
            p.support_distance,
            p.support_weight,
            p.tray_load_safety_factor,
            p.end_connection_length,
            p.additional_bending_percent,
            p.cable_layout_settings,
            COALESCE(
              (
                SELECT jsonb_object_agg(
                  d.tray_type,
                  jsonb_build_object(
                    'distance', d.support_distance,
                    'supportId', d.support_id,
                    'supportType', s.support_type
                  )
                )
                FROM project_support_distances d
                LEFT JOIN material_supports s ON s.id = d.support_id
                WHERE d.project_id = p.id
              ),
              '{}'::jsonb
            ) AS support_distances,
            p.created_at,
            p.updated_at,
            CASE
              WHEN selection.active_model_version_id IS NULL THEN 'not-selected'
              WHEN model.state = 'ready' AND model.health = 'healthy' THEN 'ready'
              ELSE 'unavailable'
            END AS model_status,
            ($1::boolean OR ($3::boolean AND EXISTS (
              SELECT 1 FROM user_project_access access
              WHERE access.project_id = p.id AND access.user_id = $2
            ))) AS can_edit
          FROM projects p
          LEFT JOIN project_model_selections selection ON selection.project_id = p.id
          LEFT JOIN model_versions model ON model.project_id = p.id AND model.id = selection.active_model_version_id
          WHERE $1::boolean OR $3::boolean OR EXISTS (
            SELECT 1 FROM user_project_access access
            WHERE access.project_id = p.id AND access.user_id = $2
          )
          ORDER BY p.created_at DESC;
        `,
      [req.isAdmin === true, req.userId, req.role === 'engineer'],
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ projects: result.rows.map((row) => ({
      ...mapProjectRow(row),
      canEdit: row.can_edit === true,
      modelStatus: row.model_status,
    })) });
  } catch (error) {
    console.error('List projects error', error);
    res.status(500).json({ error: 'Failed to fetch projects' });
  }
});

projectsRouter.get('/:projectId', async (req: Request, res: Response): Promise<void> => {
  const { projectId } = req.params;

  if (!projectId) {
    res.status(400).json({ error: 'Project ID is required' });
    return;
  }

  try {
    const project = req.query?.compact === '1'
      ? await ensureProjectExists(projectId, pool, { compact: true })
      : await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const visibleProject = mapProjectRow(project);
    if (!req.isAdmin && req.role !== 'engineer') visibleProject.trayPurposeTemplates = {};
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ project: { ...visibleProject, ...progressSettings(projectId), canEdit: req.canEditProject === true } });
  } catch (error) {
    console.error('Fetch project error', error);
    res.status(500).json({ error: 'Failed to fetch project details' });
  }
});

projectsRouter.post(
  '/',
  authenticate,
  requireAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const parseResult = createProjectSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const {
      projectNumber,
      name,
      customer,
      description,
      manager,
      secondaryTrayLength,
      connectionGap,
      supportDistance,
      supportWeight,
      trayLoadSafetyFactor,
      additionalBendingPercent,
      endConnectionLength,
      cableLayout,
      supportDistances,
      trayPurposeTemplates,
    } = parseResult.data;
    const projectId = randomUUID();
    const normalizedDescription = description === undefined ? undefined : description.trim();
    const normalizedManager = manager === undefined ? undefined : manager.trim();
    const normalizedCableLayout = normalizeCableLayout(cableLayout);

    try {
      const projectRow = await withTransaction(async (client) => {
        await client.query<{ id: string }>(
          `
          INSERT INTO projects (
            id,
            project_number,
            name,
            customer,
            manager,
            description,
            secondary_tray_length,
            connection_gap,
            support_distance,
            support_weight,
            tray_load_safety_factor,
            cable_layout_settings,
            additional_bending_percent,
            end_connection_length
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
          RETURNING id;
        `,
          [
            projectId,
            projectNumber.trim(),
            name.trim(),
            customer.trim(),
            normalizedManager === undefined || normalizedManager === '' ? null : normalizedManager,
            normalizedDescription === undefined || normalizedDescription === ''
              ? null
              : normalizedDescription,
            secondaryTrayLength ?? null,
            connectionGap ?? 1,
            supportDistance ?? null,
            supportWeight ?? null,
            trayLoadSafetyFactor ?? null,
            normalizedCableLayout,
            additionalBendingPercent ?? 10,
            endConnectionLength ?? 5,
          ],
        );

        if (supportDistances !== undefined) {
          await syncSupportDistances(
            client,
            projectId,
            normalizeSupportDistances(supportDistances),
          );
        }

        if (trayPurposeTemplates !== undefined) {
          await syncTrayPurposeTemplates(
            client,
            projectId,
            normalizeTrayPurposeTemplates(trayPurposeTemplates),
          );
        }

        const createdProject = await ensureProjectExists(projectId, client);
        if (!createdProject) {
          throw new Error('Created project could not be loaded');
        }
        return createdProject;
      });

      res.status(201).json({ project: { ...mapProjectRow(projectRow), ...progressSettings(projectRow.id), canEdit: true } });
    } catch (error) {
      if (error instanceof Error && error.message === INVALID_TRAY_TEMPLATE_FILE) {
        res.status(400).json({
          error: 'Tray report template must reference a file attached to this project.',
        });
        return;
      }

      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === '23505'
      ) {
        res.status(409).json({ error: 'Project number already in use' });
        return;
      }

      console.error('Create project error', error);
      res.status(500).json({ error: 'Failed to create project' });
    }
  },
);

projectsRouter.patch(
  '/:projectId',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    const parseResult = updateProjectSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const {
      projectNumber,
      name,
      customer,
      description,
      manager,
      supportDistances,
      trayPurposeTemplates,
      cableLayout,
    } = parseResult.data;

    const fields: string[] = [];
    const values: Array<string | number | null | Record<string, unknown>> = [];
    let index = 1;

    if (projectNumber !== undefined) {
      fields.push(`project_number = $${index++}`);
      values.push(projectNumber.trim());
    }

    if (name !== undefined) {
      fields.push(`name = $${index++}`);
      values.push(name.trim());
    }

    if (customer !== undefined) {
      fields.push(`customer = $${index++}`);
      values.push(customer.trim());
    }

    if (manager !== undefined) {
      const normalized = manager.trim();
      fields.push(`manager = $${index++}`);
      values.push(normalized === '' ? null : normalized);
    }

    if (description !== undefined) {
      const normalized = description.trim();
      fields.push(`description = $${index++}`);
      values.push(normalized === '' ? null : normalized);
    }

    if (parseResult.data.secondaryTrayLength !== undefined) {
      fields.push(`secondary_tray_length = $${index++}`);
      values.push(parseResult.data.secondaryTrayLength);
    }

    if (parseResult.data.secondaryTriggerDistance !== undefined) {
      fields.push(`secondary_trigger_distance = $${index++}`);
      values.push(parseResult.data.secondaryTriggerDistance);
    }

    if (parseResult.data.connectionGap !== undefined) {
      fields.push(`connection_gap = $${index++}`);
      values.push(parseResult.data.connectionGap);
    }

    if (parseResult.data.supportDistance !== undefined) {
      fields.push(`support_distance = $${index++}`);
      values.push(parseResult.data.supportDistance);
    }

    if (parseResult.data.supportWeight !== undefined) {
      fields.push(`support_weight = $${index++}`);
      values.push(parseResult.data.supportWeight);
    }

    if (parseResult.data.additionalBendingPercent !== undefined) {
      fields.push('additional_bending_percent = $' + index++);
      values.push(parseResult.data.additionalBendingPercent);
    }

    if (parseResult.data.endConnectionLength !== undefined) {
      fields.push('end_connection_length = $' + index++);
      values.push(parseResult.data.endConnectionLength);
    }

    if (parseResult.data.trayLoadSafetyFactor !== undefined) {
      fields.push(`tray_load_safety_factor = $${index++}`);
      values.push(parseResult.data.trayLoadSafetyFactor);
    }

    if (parseResult.data.cableLayout !== undefined) {
      const normalizedCableLayout = normalizeCableLayout(cableLayout);
      fields.push(
        `cable_layout_settings = CASE WHEN $${index}::jsonb IS NULL THEN NULL ELSE COALESCE(cable_layout_settings, '{}'::jsonb) || $${index}::jsonb END`,
      );
      values.push(normalizedCableLayout);
      index += 1;
    }

    fields.push(`updated_at = NOW()`);

    try {
      const projectRow = await withTransaction(async (client) => {
        await client.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
        const before = await ensureProjectExists(projectId, client);
        if (!before) return null;
        const result = await client.query<{ id: string }>(
          `
          UPDATE projects
          SET ${fields.join(', ')}
          WHERE id = $${index}
          RETURNING id;
        `,
          [...values, projectId],
        );

        if (result.rowCount === 0) {
          return null;
        }

        if (supportDistances !== undefined) {
          await syncSupportDistances(
            client,
            projectId,
            normalizeSupportDistances(supportDistances),
          );
        }

        if (trayPurposeTemplates !== undefined) {
          await syncTrayPurposeTemplates(
            client,
            projectId,
            normalizeTrayPurposeTemplates(trayPurposeTemplates),
          );
        }

        const after = await ensureProjectExists(projectId, client);
        if (after) {
          const entry = await recordProjectChanges(client, projectId, req.userId!, mapProjectRow(before), mapProjectRow(after));
          if (entry) after.change_log = [...(after.change_log ?? []), entry];
        }
        return after;
      });

      if (!projectRow) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      res.json({ project: { ...mapProjectRow(projectRow), ...progressSettings(projectRow.id), canEdit: true } });
    } catch (error) {
      if (error instanceof Error && error.message === INVALID_TRAY_TEMPLATE_FILE) {
        res.status(400).json({
          error: 'Tray report template must reference a file attached to this project.',
        });
        return;
      }

      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error as { code?: string }).code === '23505'
      ) {
        res.status(409).json({ error: 'Project number already in use' });
        return;
      }

      console.error('Update project error', error);
      res.status(500).json({ error: 'Failed to update project' });
    }
  },
);

projectsRouter.post(
  '/:projectId/clear-data',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    const parseResult = clearProjectDataSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const { cableTypes = false, cables = false, trays = false } = parseResult.data;

    let client: PoolClient | undefined;

    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await scopeContext(client, projectId, req.userId, 'clear');

      const projectResult = await client.query<{ id: string }>(
        `SELECT id FROM projects WHERE id = $1`,
        [projectId],
      );

      if (projectResult.rowCount === 0) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      let deletedCableTypes = 0;
      let deletedCables = 0;
      let deletedTrays = 0;

      if (trays) {
        const traysResult = await client.query(`DELETE FROM trays WHERE project_id = $1`, [
          projectId,
        ]);
        deletedTrays = traysResult.rowCount ?? 0;
      }

      if (cableTypes) {
        const [cablesCountResult, cableTypesCountResult] = await Promise.all([
          client.query<{ count: number }>(
            `SELECT COUNT(*)::int AS count FROM cables WHERE project_id = $1`,
            [projectId],
          ),
          client.query<{ count: number }>(
            `SELECT COUNT(*)::int AS count FROM cable_types WHERE project_id = $1`,
            [projectId],
          ),
        ]);

        deletedCables = cablesCountResult.rows[0]?.count ?? 0;
        deletedCableTypes = cableTypesCountResult.rows[0]?.count ?? 0;

        await client.query(`DELETE FROM cable_types WHERE project_id = $1`, [projectId]);
      } else if (cables) {
        const cablesResult = await client.query(`DELETE FROM cables WHERE project_id = $1`, [
          projectId,
        ]);
        deletedCables = cablesResult.rowCount ?? 0;
      }

      await client.query('COMMIT');
      res.json({
        deleted: {
          cableTypes: deletedCableTypes,
          cables: deletedCables,
          trays: deletedTrays,
        },
      });
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      console.error('Clear project data error', error);
      res.status(500).json({ error: 'Failed to clear project data' });
    } finally {
      client?.release();
    }
  },
);

projectsRouter.delete(
  '/:projectId',
  authenticate,
  requireProjectEdit,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    try {
      const result = await pool.query(`DELETE FROM projects WHERE id = $1 RETURNING id`, [
        projectId,
      ]);

      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      res.status(204).send();
    } catch (error) {
      console.error('Delete project error', error);
      res.status(500).json({ error: 'Failed to delete project' });
    }
  },
);

projectsRouter.use('/:projectId/cable-types', cableTypesRouter);
projectsRouter.use('/:projectId', modelRegistryRouter);
projectsRouter.use('/:projectId/pathfinder', pathfinderRouter);
// CAD uses the existing project authorization and selected model.
if (cadDesignEnabled()) {
  projectsRouter.use('/:projectId/cad-design', cadDesignRouter);
}
projectsRouter.use('/:projectId/cables', cablesRouter);
projectsRouter.use('/:projectId/roxtec', roxtecEntriesRouter);
projectsRouter.use('/:projectId/tray-purposes', projectTrayPurposesRouter);
projectsRouter.use('/:projectId/equipment', equipmentRouter);
projectsRouter.use('/:projectId/trays', traysRouter);
projectsRouter.use('/:projectId/tray-data', projectTrayDataRouter);
projectsRouter.use('/:projectId/assistant', assistantRouter);
projectsRouter.use('/:projectId/files', projectFilesRouter);
projectsRouter.use('/:projectId/change-orders', changeOrdersRouter);
projectsRouter.use('/:projectId/internal-ncrs', internalNcrsRouter);

export { projectsRouter };
