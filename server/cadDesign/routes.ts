import { ordinaryComponentCondition } from '../materialCad/owners.js';
import { randomUUID } from 'node:crypto';
import { csvCell } from './stepFileValidation.js';
import { cadPocPortSeeds } from './pocPortSeed.js';
import { connectorAlignmentIsValid, type RigidTransform } from '../../shared/cadTransforms.js';
import { MATE_OPPOSING_FACE } from '../../shared/cadPocPorts.js';
import { getInstanceCadPorts, normalizeCutLengthMm, resolveStraightCutSource, supportsStraightCut } from '../../shared/cadLengths.js';
import { getStraightSource } from '../../shared/cadStraightSources.js';
import { convertStepToMesh } from './converter.js';
import { readBoundedSource } from './stepAssemblyClient.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { pool } from '../db.js';
import { requireProjectEdit } from '../middleware.js';
import { getObjectStream, getProjectBucket } from '../services/objectStorageService.js';
import { MAX_STEP_ASSEMBLY_PARTS } from '../../shared/cadExportLimits.js';
import { assertCadExportCurrent, cadAssemblyParts, cadSectionProperties, cadExportFilename, cadMaterialRows, CadExportError, parseCadExportScope, readCadExportSnapshot, type CadExportSnapshot } from './scopedExports.js';
import { cadRouteGroupsRouter } from './routeGroupsRoutes.js';
import { cadReplacementRouter } from './instanceReplacement.js';
import { cadAnchorTranslationRouter } from './anchorTranslation.js';
import { cadRoutePublicationRouter } from './routePublication.js';
import { cadRouteAlignmentRouter } from './routeAlignment.js';
import { cadRouteAutoConnectionsRouter } from './routeAutoConnections.js';
import { cadRouteTrayExportsRouter } from './routeTrayExports.js';
import { cadNetworkPreparationRouter } from './networkPreparation.js';
import { cadRouteRevisionPublicationRouter } from './routeRevisionPublication.js';

export const cadDesignRouter = Router({ mergeParams: true });
cadDesignRouter.use(cadRouteGroupsRouter);
cadDesignRouter.use(cadAnchorTranslationRouter);
cadDesignRouter.use(cadReplacementRouter);
cadDesignRouter.use(cadRoutePublicationRouter);
cadDesignRouter.use(cadRouteAlignmentRouter);
cadDesignRouter.use(cadRouteAutoConnectionsRouter);
cadDesignRouter.use(cadRouteTrayExportsRouter);
cadDesignRouter.use(cadNetworkPreparationRouter);
cadDesignRouter.use(cadRouteRevisionPublicationRouter);

const uuid = z.string().uuid();
const catalogueInput = z.object({ assetId: uuid }).strict();
const position = z.object({
  x: z.number().finite().min(-1e9).max(1e9),
  y: z.number().finite().min(-1e9).max(1e9),
  z: z.number().finite().min(-1e9).max(1e9),
}).strict();
const quaternion = z.object({
  x: z.number().finite().min(-1).max(1),
  y: z.number().finite().min(-1).max(1),
  z: z.number().finite().min(-1).max(1),
  w: z.number().finite().min(-1).max(1),
}).strict().refine(q => {
  const n = q.x*q.x + q.y*q.y + q.z*q.z + q.w*q.w;
  return Math.abs(n - 1) <= 1e-6;
}, 'Rotation must be a unit quaternion.');
const transform = z.object({ positionMm: position, rotation: quaternion }).strict();
const designInput = z.object({
  modelVersionId: uuid,
  name: z.string().trim().min(1).max(160),
}).strict();
const instanceInput = z.object({
  catalogItemId: uuid,
  transform,
  lengthMm: z.number().finite().min(1).max(1e9).nullable().optional(),
}).strict();
const updateInput = z.object({
  expectedRevision: z.number().int().positive(),
  transform,
  lengthMm: z.number().finite().min(1).max(1e9).nullable().optional(),
}).strict();
const deleteInput = z.object({ expectedRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }).strict();

type CadRequest = Request<{projectId: string; catalogItemId?: string; designId?: string; instanceId?: string; connectionId?: string}>;

// Express 4 does not automatically forward rejected async handler promises.
const safe = (handler: (req: CadRequest, res: Response) => Promise<void>) =>
  (req: CadRequest, res: Response, next: NextFunction): void => {
    void handler(req, res).catch((error: unknown) => {
      const code = (error as { code?: string })?.code;
      if (code === '23503' || code === '23001') { res.status(409).json({ code: 'CAD_INSTANCE_GROUPED', error: 'Remove the component from its saved route before deleting it.' }); return; }
      if (code === '23514') { res.status(409).json({ code: 'CAD_INSTANCE_LOCKED', error: 'Withdraw the published route or disconnect the component before changing it.' }); return; }
      if (code === '40P01' || code === '40001') { res.status(409).json({ code: 'CAD_DESIGN_CONFLICT', error: 'The design changed concurrently. Refresh and retry.' }); return; }
      next(error);
    });
  };

const failure = (res: Response, status: number, code: string): void => {
  res.status(status).json({ code });
};


cadDesignRouter.get('/catalog', safe(async (req: CadRequest, res: Response) => {
  const result = await pool.query(
    `SELECT id, manufacturer, part_number AS "partNumber", family,
            original_filename AS "originalFilename", source_sha256 AS "sourceSha256",
            source_bytes AS "sourceBytes", conversion_status AS "conversionStatus",
            mesh_metadata AS "meshMetadata",
            created_at AS "createdAt",
            material_component_cad_asset_id AS "materialAssetId",
            (SELECT revision FROM material_component_cad_assets a
              WHERE a.id=cad_catalog_items.material_component_cad_asset_id) AS "cadRevision",
            (SELECT p.component_kind FROM material_component_cad_assets a JOIN material_components p ON p.id=a.component_id
              WHERE a.id=cad_catalog_items.material_component_cad_asset_id) AS "componentKind"
     FROM cad_catalog_items WHERE project_id=$1 ORDER BY created_at, id`,
    [req.params.projectId],
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ items: result.rows });
}));

// A project stores an immutable reference to a Materials CAD revision. Product
// master data and source bytes can only be authored in the global Materials API.
cadDesignRouter.post('/catalog', requireProjectEdit, safe(async (req: CadRequest, res: Response) => {
  const parsed = catalogueInput.safeParse(req.body);
  if (!parsed.success) { failure(res, 400, 'MATERIAL_CAD_ASSET_REQUIRED'); return; }
  const projectId = req.params.projectId;
  const assetId = parsed.data.assetId;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const asset = await client.query<{
      original_filename: string; source_sha256: string; component_kind?: string; mesh_metadata?: unknown;
    }>(
      `SELECT a.original_filename,a.source_sha256,c.component_kind,a.mesh_metadata
         FROM material_component_cad_assets a
         JOIN material_components c ON c.id=a.component_id
         JOIN material_product_families f ON f.id=c.family_id
        WHERE a.id=$1 AND a.active AND ${ordinaryComponentCondition} FOR SHARE OF a`,
      [assetId],
    );
    if (!asset.rows[0]) {
      await client.query('ROLLBACK'); failure(res, 404, 'ACTIVE_MATERIAL_CAD_ASSET_NOT_FOUND'); return;
    }
    const id = randomUUID();
    const inserted = await client.query(
      `INSERT INTO cad_catalog_items
        (id,project_id,manufacturer,part_number,family,original_filename,
         source_sha256,source_object_key,source_bytes,created_by,mesh_object_key,
         mesh_metadata,conversion_status,material_component_cad_asset_id)
       SELECT $1,$2,f.manufacturer,c.part_number,f.name,a.original_filename,
              a.source_sha256,a.source_object_key,a.source_bytes,$4,a.mesh_object_key,
              a.mesh_metadata,'ready',a.id
         FROM material_component_cad_assets a
         JOIN material_components c ON c.id=a.component_id
         JOIN material_product_families f ON f.id=c.family_id
        WHERE a.id=$3 AND a.active AND ${ordinaryComponentCondition}
       ON CONFLICT (project_id,material_component_cad_asset_id)
         WHERE material_component_cad_asset_id IS NOT NULL DO NOTHING RETURNING id`,
      [id, projectId, assetId, req.userId ?? null],
    );
    if (inserted.rows[0]) {
      // Classified straights receive measured end-face anchors; fittings use verified frames.
      for (const port of cadPocPortSeeds(asset.rows[0].original_filename, asset.rows[0].source_sha256, { componentKind: asset.rows[0].component_kind, meshMetadata: asset.rows[0].mesh_metadata })) {
        await client.query(
          `INSERT INTO cad_catalog_ports
             (id,project_id,catalog_item_id,name,port_type,local_transform)
           VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
          [randomUUID(), projectId, id, port.name, port.portType, JSON.stringify(port.localTransform)],
        );
      }
      await client.query('COMMIT');
      res.status(201).json({ id, assetId, reused: false, conversionStatus: 'ready' });
      return;
    }
    const existing = await client.query(
      'SELECT id FROM cad_catalog_items WHERE project_id=$1 AND material_component_cad_asset_id=$2',
      [projectId, assetId],
    );
    await client.query('COMMIT');
    if (existing.rows[0]) res.json({ id: existing.rows[0].id, assetId, reused: true });
    else failure(res, 409, 'CATALOG_REFERENCE_CONFLICT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { client.release(); }
}));

cadDesignRouter.get('/catalog/:catalogItemId/mesh', safe(async (req: CadRequest, res: Response) => {
  if (!uuid.safeParse(req.params.catalogItemId).success) {
    failure(res, 400, 'INVALID_CATALOG_ITEM_ID'); return;
  }
  const result = await pool.query<{ mesh_object_key: string }>(
    `SELECT mesh_object_key FROM cad_catalog_items
       WHERE project_id=$1 AND id=$2 AND conversion_status='ready'
         AND mesh_object_key IS NOT NULL`,
    [req.params.projectId, req.params.catalogItemId],
  );
  const key = result.rows[0]?.mesh_object_key;
  if (!key) { failure(res, 404, 'CAD_MESH_NOT_READY'); return; }
  const stream = await getObjectStream(getProjectBucket(), key);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}));

cadDesignRouter.get('/designs', safe(async (req: CadRequest, res: Response) => {
  const result = await pool.query(
    `SELECT d.id, d.model_version_id AS "modelVersionId", d.name, d.status,
            d.revision, s.active_model_version_id=d.model_version_id AS "activeModel",
            d.created_at AS "createdAt", d.updated_at AS "updatedAt"
       FROM cad_designs d
       LEFT JOIN project_model_selections s ON s.project_id=d.project_id
      WHERE d.project_id=$1 ORDER BY d.created_at DESC LIMIT 50`,
    [req.params.projectId],
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ designs: result.rows });
}));

cadDesignRouter.post('/designs', requireProjectEdit, safe(async (req: CadRequest, res: Response) => {
  const parsed = designInput.safeParse(req.body);
  if (!parsed.success) { failure(res, 400, 'INVALID_CAD_DESIGN'); return; }
  const { projectId } = req.params;
  const id = randomUUID();
  const result = await pool.query(
    `INSERT INTO cad_designs(id,project_id,model_version_id,name,created_by)
       SELECT $1,$2,v.id,$4,$5
         FROM model_versions v
         JOIN project_model_selections s ON s.project_id=v.project_id
        WHERE v.project_id=$2 AND v.id=$3 AND s.active_model_version_id=v.id
          AND v.state='ready' AND v.health='healthy'
       ON CONFLICT (project_id,model_version_id) DO NOTHING
       RETURNING id`,
    [id, projectId, parsed.data.modelVersionId, parsed.data.name, req.userId ?? null],
  );
  if (result.rows[0]) { res.status(201).json({ id, created: true }); return; }
  const existing = await pool.query(
    `SELECT d.id FROM cad_designs d
       JOIN project_model_selections s ON s.project_id=d.project_id AND s.active_model_version_id=d.model_version_id
       JOIN model_versions v ON v.id=d.model_version_id AND v.project_id=d.project_id
      WHERE d.project_id=$1 AND d.model_version_id=$2 AND v.state='ready' AND v.health='healthy'`,
    [projectId, parsed.data.modelVersionId],
  );
  if (existing.rows[0]) res.status(200).json({ id: existing.rows[0].id, created: false });
  else failure(res, 409, 'ACTIVE_MODEL_REQUIRED');
}));

cadDesignRouter.get('/designs/:designId/instances', safe(async (req: CadRequest, res: Response) => {
  if (!uuid.safeParse(req.params.designId).success) {
    failure(res, 400, 'INVALID_DESIGN_ID'); return;
  }
  const result = await pool.query<{
    id:string;originalFilename:string;sourceSha256:string;manufacturer:string;partNumber:string;lengthMm:number|null;
    materialAssetId:string|null;cadRevision:number|null;componentKind:string|null;meshMetadata:unknown;
    _widthMm:number|null;_heightMm:number|null;_routeId:string|null;_routeName:string|null;_routePurpose:string|null;
    revisionDraftId:string|null;_createdAt:string;_position:string;
  }>(
    `WITH placements AS (
      SELECT i.id, i.catalog_item_id AS "catalogItemId", i.revision,
            i.x_mm AS "xMm", i.y_mm AS "yMm", i.z_mm AS "zMm",
            i.qx, i.qy, i.qz, i.qw, i.cut_length_mm AS "lengthMm",
            c.original_filename AS "originalFilename",c.source_sha256 AS "sourceSha256",
            c.manufacturer, c.part_number AS "partNumber", c.family,
            c.conversion_status AS "conversionStatus",c.mesh_metadata AS "meshMetadata",
            c.material_component_cad_asset_id AS "materialAssetId",
            a.revision AS "cadRevision", a.component_id AS "componentId",p.component_kind AS "componentKind",
            COALESCE(p.width_mm,t.width_mm) AS "_widthMm",COALESCE(p.height_mm,t.height_mm) AS "_heightMm",
            g.id AS "_routeId",COALESCE(parent.name,g.name) AS "_routeName",g.purpose AS "_routePurpose",
            COALESCE(ri.route_group_id,CASE WHEN g.revision_of_route_id IS NOT NULL THEN g.id END) AS "revisionDraftId",
            i.created_at AS "_createdAt",
            ROW_NUMBER() OVER (
              PARTITION BY COALESCE(ri.route_group_id,CASE WHEN g.revision_of_route_id IS NOT NULL THEN g.id END)
              ORDER BY i.created_at,i.id
            ) AS "_position"
       FROM cad_design_instances i
       JOIN cad_designs d ON d.project_id=i.project_id AND d.id=i.design_id
       JOIN cad_catalog_items c ON c.project_id=i.project_id AND c.id=i.catalog_item_id
       LEFT JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
       LEFT JOIN material_components p ON p.id=a.component_id
       LEFT JOIN material_trays t ON t.id=p.material_tray_id
       LEFT JOIN cad_route_group_members m ON m.project_id=i.project_id AND m.design_id=i.design_id AND m.instance_id=i.id
       LEFT JOIN cad_route_groups g ON g.project_id=m.project_id AND g.design_id=m.design_id AND g.id=m.route_group_id
       LEFT JOIN cad_route_groups parent ON parent.project_id=g.project_id AND parent.design_id=g.design_id AND parent.id=g.revision_of_route_id
       LEFT JOIN cad_route_revision_instances ri ON ri.project_id=i.project_id AND ri.design_id=i.design_id AND ri.instance_id=i.id
      WHERE i.project_id=$1 AND d.id=$2
    ) SELECT * FROM placements WHERE "_position"<=500 ORDER BY "_createdAt",id`,
    [req.params.projectId, req.params.designId],
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ instances: result.rows.map(({_widthMm,_heightMm,_routeId,_routeName,_routePurpose,_createdAt:_created,_position:_rank,...row})=>({
    ...row,...cadSectionProperties({id:row.id,component_kind:row.componentKind,original_filename:row.originalFilename,source_sha256:row.sourceSha256,
      cut_length_mm:row.lengthMm,mesh_metadata:row.meshMetadata,width_mm:_widthMm,height_mm:_heightMm,part_number:row.partNumber,manufacturer:row.manufacturer,
      material_asset_id:row.materialAssetId,cad_revision:row.cadRevision},
    _routeId&&_routeName?{id:_routeId,name:_routeName,purpose:_routePurpose}:null),
  })) });
}));

// Derived display geometry is tied to one scoped saved instance and its pinned source.
// It never overwrites the global manufacturer mesh or source STEP revision.
cadDesignRouter.get('/designs/:designId/instances/:instanceId/mesh', safe(async (req, res) => {
  if (![req.params.designId, req.params.instanceId].every(value => uuid.safeParse(value).success)) {
    failure(res, 400, 'INVALID_INSTANCE_ID'); return;
  }
  const result = await pool.query<{ cut_length_mm: number | null; original_filename: string; source_sha256: string;
    source_object_key: string; mesh_object_key: string; component_kind: string; mesh_metadata?: unknown }>(
    `SELECT i.cut_length_mm,c.original_filename,c.source_sha256,c.source_object_key,c.mesh_object_key,p.component_kind,c.mesh_metadata
       FROM cad_design_instances i
       JOIN cad_catalog_items c ON c.project_id=i.project_id AND c.id=i.catalog_item_id
       JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
       JOIN material_components p ON p.id=a.component_id
      WHERE i.project_id=$1 AND i.design_id=$2 AND i.id=$3 AND c.conversion_status='ready'`,
    [req.params.projectId,req.params.designId,req.params.instanceId],
  );
  const row = result.rows[0];
  if (!row) { failure(res, 404, 'INSTANCE_NOT_FOUND'); return; }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (row.cut_length_mm == null) {
    const stream = await getObjectStream(getProjectBucket(),row.mesh_object_key);
    stream.on('error', () => res.destroy()); stream.pipe(res); return;
  }
  if (row.component_kind !== 'straight' || !supportsStraightCut(row.original_filename,row.source_sha256,{componentKind:row.component_kind,meshMetadata:row.mesh_metadata})) {
    failure(res, 422, 'CUT_LENGTH_UNSUPPORTED'); return;
  }
  const source = await readBoundedSource(row.source_object_key);
  const converted = await convertStepToMesh(source,{ lengthMm: row.cut_length_mm });
  res.send(converted.bytes);
}));

cadDesignRouter.post('/designs/:designId/instances', requireProjectEdit, safe(async (req: CadRequest, res: Response) => {
  if (!uuid.safeParse(req.params.designId).success) {
    failure(res, 400, 'INVALID_DESIGN_ID'); return;
  }
  const parsed = instanceInput.safeParse(req.body);
  if (!parsed.success) { failure(res, 400, 'INVALID_INSTANCE'); return; }
  const { projectId, designId } = req.params;
  const { catalogItemId, transform: t } = parsed.data;
  let lengthMm: number | null = null;
  if (parsed.data.lengthMm != null) {
    const source = await pool.query<{ original_filename: string; source_sha256: string; component_kind: string; mesh_metadata?: unknown; source_object_key: string }>(
      `SELECT c.original_filename,c.source_sha256,p.component_kind,c.mesh_metadata,c.source_object_key FROM cad_catalog_items c
         JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
         JOIN material_components p ON p.id=a.component_id WHERE c.project_id=$1 AND c.id=$2`,
      [projectId,catalogItemId],
    );
    const part = source.rows[0];
    const stock = part && resolveStraightCutSource(part.original_filename,part.source_sha256,{componentKind:part.component_kind,meshMetadata:part.mesh_metadata});
    if (!stock) { failure(res, 422, 'CUT_LENGTH_UNSUPPORTED'); return; }
    try { lengthMm = normalizeCutLengthMm(parsed.data.lengthMm,stock.lengthMm); }
    catch { failure(res, 400, 'INVALID_CUT_LENGTH'); return; }
    // Validate an unknown manufacturer's actual B-Rep before persisting a cut.
    if (lengthMm != null && !getStraightSource(part.original_filename,part.source_sha256)) {
      try { await convertStepToMesh(await readBoundedSource(part.source_object_key),{lengthMm}); }
      catch { failure(res, 422, 'CUT_GEOMETRY_INVALID'); return; }
    }
  }
  const id = randomUUID();
  const result = await pool.query(
    `INSERT INTO cad_design_instances
      (id,project_id,design_id,catalog_item_id,x_mm,y_mm,z_mm,qx,qy,qz,qw,created_by,cut_length_mm)
     SELECT $1,d.project_id,d.id,c.id,$5,$6,$7,$8,$9,$10,$11,$12,$13
       FROM cad_designs d
       JOIN project_model_selections s ON s.project_id=d.project_id AND s.active_model_version_id=d.model_version_id
       JOIN model_versions v ON v.project_id=d.project_id AND v.id=d.model_version_id
       JOIN cad_catalog_items c ON c.project_id=d.project_id AND c.id=$4
      WHERE d.project_id=$2 AND d.id=$3 AND d.status='proposed'
        AND v.state='ready' AND v.health='healthy'
        AND c.conversion_status='ready' AND c.material_component_cad_asset_id IS NOT NULL
     RETURNING id, revision`,
    [id, projectId, designId, catalogItemId,
      t.positionMm.x, t.positionMm.y, t.positionMm.z,
      t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w,
      req.userId ?? null,lengthMm],
  );
  if (!result.rows[0]) { failure(res, 409, 'DESIGN_OR_MODEL_NOT_EDITABLE'); return; }
  res.status(201).json(result.rows[0]);
}));

cadDesignRouter.patch('/designs/:designId/instances/:instanceId', requireProjectEdit, safe(async (req: CadRequest, res: Response) => {
  if (!uuid.safeParse(req.params.designId).success || !uuid.safeParse(req.params.instanceId).success) {
    failure(res, 400, 'INVALID_INSTANCE_ID'); return;
  }
  const parsed = updateInput.safeParse(req.body);
  if (!parsed.success) { failure(res, 400, 'INVALID_INSTANCE'); return; }
  const t = parsed.data.transform;
  const hasLength = Object.hasOwn(parsed.data,'lengthMm');
  let lengthMm: number | null = null;
  if (parsed.data.lengthMm != null) {
    const source = await pool.query<{ original_filename: string; source_sha256: string; component_kind: string; mesh_metadata?: unknown; source_object_key: string }>(
      `SELECT c.original_filename,c.source_sha256,p.component_kind,c.mesh_metadata,c.source_object_key FROM cad_design_instances i
         JOIN cad_catalog_items c ON c.project_id=i.project_id AND c.id=i.catalog_item_id
         JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
         JOIN material_components p ON p.id=a.component_id WHERE i.project_id=$1 AND i.design_id=$2 AND i.id=$3`,
      [req.params.projectId,req.params.designId,req.params.instanceId],
    );
    const part = source.rows[0];
    const stock = part && resolveStraightCutSource(part.original_filename,part.source_sha256,{componentKind:part.component_kind,meshMetadata:part.mesh_metadata});
    if (!stock) { failure(res, 422, 'CUT_LENGTH_UNSUPPORTED'); return; }
    try { lengthMm = normalizeCutLengthMm(parsed.data.lengthMm,stock.lengthMm); }
    catch { failure(res, 400, 'INVALID_CUT_LENGTH'); return; }
    // Validate an unknown manufacturer's actual B-Rep before persisting a cut.
    if (lengthMm != null && !getStraightSource(part.original_filename,part.source_sha256)) {
      try { await convertStepToMesh(await readBoundedSource(part.source_object_key),{lengthMm}); }
      catch { failure(res, 422, 'CUT_GEOMETRY_INVALID'); return; }
    }
  }
  const result = await pool.query(
    `UPDATE cad_design_instances i
        SET x_mm=$5, y_mm=$6, z_mm=$7, qx=$8, qy=$9, qz=$10, qw=$11,
            cut_length_mm=CASE WHEN $12::boolean THEN $13::double precision ELSE i.cut_length_mm END,
            revision=i.revision+1, updated_at=now()
       FROM cad_designs d
       JOIN project_model_selections s ON s.project_id=d.project_id AND s.active_model_version_id=d.model_version_id
       JOIN model_versions v ON v.project_id=d.project_id AND v.id=d.model_version_id
      WHERE i.project_id=$1 AND i.design_id=$2 AND i.id=$3
        AND i.revision=$4 AND d.project_id=i.project_id AND d.id=i.design_id
        AND d.status='proposed' AND v.state='ready' AND v.health='healthy'
        AND NOT EXISTS (
          SELECT 1 FROM cad_design_connections cc
          WHERE cc.project_id=i.project_id AND cc.design_id=i.design_id
            AND (cc.source_instance_id=i.id OR cc.target_instance_id=i.id)
        )
    RETURNING i.id, i.revision`,
    [req.params.projectId, req.params.designId, req.params.instanceId,
      parsed.data.expectedRevision, t.positionMm.x, t.positionMm.y, t.positionMm.z,
      t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w,hasLength,lengthMm],
  );
  if (!result.rows[0]) { failure(res, 409, 'STALE_OR_INACTIVE_INSTANCE'); return; }
  res.json(result.rows[0]);
}));

cadDesignRouter.delete('/designs/:designId/instances/:instanceId', requireProjectEdit, safe(async (req: CadRequest, res: Response) => {
  const { projectId, designId, instanceId } = req.params;
  if (![projectId, designId, instanceId].every(value => uuid.safeParse(value).success)) {
    failure(res, 400, 'INVALID_INSTANCE_ID'); return;
  }
  const parsed = deleteInput.safeParse(req.body);
  if (!parsed.success) { failure(res, 400, 'INVALID_INSTANCE_REVISION'); return; }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Match the design-first ordering used by connector operations. Keep the
    // selected model healthy/active through the deletion transaction as well.
    const design = await client.query(
      `SELECT d.id FROM cad_designs d
         JOIN project_model_selections s ON s.project_id=d.project_id AND s.active_model_version_id=d.model_version_id
         JOIN model_versions v ON v.project_id=d.project_id AND v.id=d.model_version_id
        WHERE d.project_id=$1 AND d.id=$2 AND d.status='proposed'
          AND v.state='ready' AND v.health='healthy'
        FOR UPDATE OF d FOR SHARE OF s,v`,
      [projectId, designId],
    );
    if (!design.rows[0]) { await client.query('ROLLBACK'); failure(res, 409, 'INACTIVE_DESIGN'); return; }
    const current = await client.query<{ id: string; revision: number }>(
      'SELECT id,revision FROM cad_design_instances WHERE project_id=$1 AND design_id=$2 AND id=$3 FOR UPDATE',
      [projectId, designId, instanceId],
    );
    if (!current.rows[0]) { await client.query('ROLLBACK'); failure(res, 404, 'INSTANCE_NOT_FOUND'); return; }
    if (current.rows[0].revision !== parsed.data.expectedRevision) {
      await client.query('ROLLBACK'); failure(res, 409, 'STALE_INSTANCE'); return;
    }
    // Connector FKs cascade only relationships belonging to this instance.
    // Existing triggers advance the proposal revision within this transaction.
    // The Materials product, pinned CAD asset, project reference and source SVF
    // are intentionally retained for reuse by other instances/designs.
    const deleted = await client.query(
      'DELETE FROM cad_design_instances WHERE project_id=$1 AND design_id=$2 AND id=$3 AND revision=$4 RETURNING id',
      [projectId, designId, instanceId, parsed.data.expectedRevision],
    );
    if (!deleted.rows[0]) { await client.query('ROLLBACK'); failure(res, 409, 'STALE_INSTANCE'); return; }
    await client.query('COMMIT');
    res.status(204).send();
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const code = (error as { code?: string })?.code;
    // A simultaneous position edit takes an instance lock before its revision
    // trigger touches the design; PostgreSQL may resolve that inversion here.
    // Report a retryable conflict instead of implying that deletion succeeded.
    if (code === '40P01' || code === '40001') { failure(res, 409, 'CAD_DESIGN_CONFLICT'); return; }
    throw error;
  } finally { client.release(); }
}));

const safeCadExport=(work:(req:CadRequest,res:Response)=>Promise<void>)=>safe(async(req,res)=>{
  try{await work(req,res);}catch(error){
    if(error instanceof CadExportError){res.status(error.status).json({code:error.code,message:error.message});return;}
    throw error;
  }
});
function cadExportHeaders(res:Response,snapshot:CadExportSnapshot,format:'step'|'csv') {
  res.setHeader('Content-Type',format==='step'?'application/step':'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition',`attachment; filename="${cadExportFilename(snapshot,format)}"`);
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-WFC-Source-Model-Version',snapshot.modelVersionId);
  res.setHeader('X-WFC-Design-Revision',String(snapshot.designRevision));
  res.setHeader('X-WFC-Export-Scope',snapshot.route?'route':'proposal');
  if(snapshot.route){res.setHeader('X-WFC-Route-Id',snapshot.route.id);res.setHeader('X-WFC-Route-Revision',String(snapshot.route.revision));}
}
cadDesignRouter.get('/designs/:designId/materials.csv', safeCadExport(async (req: CadRequest, res: Response) => {
  if (!uuid.safeParse(req.params.designId).success) {
    failure(res, 400, 'INVALID_DESIGN_ID'); return;
  }
  const routeId=parseCadExportScope(req.query);
  const snapshot=await readCadExportSnapshot(pool,req.params.projectId,req.params.designId!,routeId);
  const lines = [
    ['Manufacturer','Part number','Family','Component type','CAD asset','CAD revision','Source SHA-256','Quantity','Length (mm)','Total length (m)'].map(csvCell).join(','),
    ...cadMaterialRows(snapshot.parts).map(({part,quantity,lengthMm}) => [part.manufacturer,part.part_number,part.family,part.component_kind ?? '',
      part.material_asset_id ?? '',part.cad_revision ?? '',part.source_sha256,quantity,
      lengthMm ?? '',lengthMm == null ? '' : Number((lengthMm * quantity / 1000).toFixed(6))].map(csvCell).join(',')),
  ];
  cadExportHeaders(res,snapshot,'csv');
  res.send('\uFEFF' + lines.join('\r\n') + '\r\n');
}));

cadDesignRouter.get('/designs/:designId/assembly.step', safeCadExport(async (req: CadRequest, res: Response) => {
  if (!uuid.safeParse(req.params.designId).success) {
    failure(res, 400, 'INVALID_DESIGN_ID'); return;
  }
  const routeId=parseCadExportScope(req.query);
  const snapshot=await readCadExportSnapshot(pool,req.params.projectId,req.params.designId!,routeId,MAX_STEP_ASSEMBLY_PARTS);
  const { exportStepAssembly } = await import('./stepAssemblyClient.js');
  const output = await exportStepAssembly(cadAssemblyParts(snapshot));
  // A client deliverable must be tied to one coherent saved design revision.
  // If another user edited the assembly during CAD generation, refuse the
  // stale export rather than returning misleading solids and metadata.
  await assertCadExportCurrent(pool,snapshot);
  cadExportHeaders(res,snapshot,'step');
  res.send(output);
}));


/** Saved CAD connection graph: only compatible port pairs physically coincident now. */
type PortRow = {
  instance_id: string;
  catalog_item_id: string;
  x_mm: number; y_mm: number; z_mm: number;
  qx: number; qy: number; qz: number; qw: number;
  port_id: string; port_type: string; local_transform: unknown;
  port_name: string; cut_length_mm: number | null;
  original_filename: string; source_sha256: string; component_kind?: string; mesh_metadata?: unknown;
};

const connectionInput = z.object({
  sourceInstanceId: uuid,
  sourcePortName: z.enum(['start', 'end', 'branch']),
  targetInstanceId: uuid,
  targetPortName: z.enum(['start', 'end', 'branch']),
}).strict().refine(value => value.sourceInstanceId !== value.targetInstanceId, 'Two different components are required.');

const localRigid = z.object({ position, rotation: quaternion }).strict();

function worldTransform(row: PortRow): RigidTransform {
  return {
    position: { x: row.x_mm, y: row.y_mm, z: row.z_mm },
    rotation: { x: row.qx, y: row.qy, z: row.qz, w: row.qw },
  };
}

function physicallySnapped(source: PortRow, target: PortRow): boolean {
  const local = (row: PortRow) => row.cut_length_mm == null ? row.local_transform :
    getInstanceCadPorts(row.original_filename,row.source_sha256,row.cut_length_mm,{componentKind:row.component_kind,meshMetadata:row.mesh_metadata}).find(port => port.id === row.port_name)?.local;
  const sourceLocal = localRigid.safeParse(local(source));
  const targetLocal = localRigid.safeParse(local(target));
  if (!sourceLocal.success || !targetLocal.success) return false;
  return connectorAlignmentIsValid(
    worldTransform(source), sourceLocal.data,
    worldTransform(target), targetLocal.data, MATE_OPPOSING_FACE,
  );
}

cadDesignRouter.get('/catalog/:catalogItemId/ports', safe(async (req: CadRequest, res: Response) => {
  if (!uuid.safeParse(req.params.catalogItemId).success) { failure(res, 400, 'INVALID_CATALOG_ITEM_ID'); return; }
  const rows = await pool.query(
    `SELECT id, name, port_type AS "portType", local_transform AS "localTransform"
       FROM cad_catalog_ports
      WHERE project_id=$1 AND catalog_item_id=$2 ORDER BY name`,
    [req.params.projectId, req.params.catalogItemId],
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ ports: rows.rows });
}));

cadDesignRouter.get('/designs/:designId/connections', safe(async (req: CadRequest, res: Response) => {
  if (!uuid.safeParse(req.params.designId).success) { failure(res, 400, 'INVALID_DESIGN_ID'); return; }
  const rows = await pool.query(
    `WITH draft_members AS (
      SELECT instance_id,route_group_id FROM cad_route_revision_instances WHERE project_id=$1 AND design_id=$2
      UNION
      SELECT m.instance_id,m.route_group_id FROM cad_route_group_members m
      JOIN cad_route_groups g ON g.project_id=m.project_id AND g.design_id=m.design_id AND g.id=m.route_group_id
      WHERE m.project_id=$1 AND m.design_id=$2 AND g.revision_of_route_id IS NOT NULL
    ), links AS (
      SELECT c.id, c.source_instance_id AS "sourceInstanceId",
            c.source_port_id AS "sourcePortId",
            c.target_instance_id AS "targetInstanceId",
            c.target_port_id AS "targetPortId", c.created_at AS "createdAt",
            ROW_NUMBER() OVER (
              PARTITION BY COALESCE(source.route_group_id,target.route_group_id)
              ORDER BY c.created_at,c.id
            ) AS position
       FROM cad_design_connections c
       LEFT JOIN draft_members source ON source.instance_id=c.source_instance_id
       LEFT JOIN draft_members target ON target.instance_id=c.target_instance_id
      WHERE c.project_id=$1 AND c.design_id=$2
    ) SELECT id,"sourceInstanceId","sourcePortId","targetInstanceId","targetPortId","createdAt"
      FROM links WHERE position<=500 ORDER BY "createdAt",id`,
    [req.params.projectId, req.params.designId],
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ connections: rows.rows });
}));

cadDesignRouter.post('/designs/:designId/connections', requireProjectEdit, safe(async (req: CadRequest, res: Response) => {
  const { projectId, designId } = req.params;
  if (!uuid.safeParse(designId).success) { failure(res, 400, 'INVALID_DESIGN_ID'); return; }
  const parsed = connectionInput.safeParse(req.body);
  if (!parsed.success) { failure(res, 400, 'INVALID_CONNECTION'); return; }
  const input = parsed.data;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock the owning design to serialize join operations for this assembly.
    const design = await client.query(
      `SELECT d.id FROM cad_designs d
        JOIN project_model_selections s ON s.project_id=d.project_id
           AND s.active_model_version_id=d.model_version_id
        JOIN model_versions v ON v.project_id=d.project_id AND v.id=d.model_version_id
        WHERE d.project_id=$1 AND d.id=$2 AND d.status='proposed'
          AND v.state='ready' AND v.health='healthy' FOR UPDATE OF d`,
      [projectId, designId],
    );
    if (!design.rows[0]) { await client.query('ROLLBACK'); failure(res, 409, 'INACTIVE_DESIGN'); return; }
    const queryPort = async (instanceId: string, portName: string): Promise<PortRow | undefined> => {
      const result = await client.query<PortRow>(
        `SELECT i.id AS instance_id, i.catalog_item_id,
                i.x_mm, i.y_mm, i.z_mm, i.qx, i.qy, i.qz, i.qw,
                p.id AS port_id, p.name AS port_name, p.port_type, p.local_transform,
                i.cut_length_mm, c.original_filename, c.source_sha256,c.mesh_metadata,component.component_kind
           FROM cad_design_instances i
           JOIN cad_catalog_items c ON c.project_id=i.project_id AND c.id=i.catalog_item_id
           LEFT JOIN material_component_cad_assets asset ON asset.id=c.material_component_cad_asset_id
           LEFT JOIN material_components component ON component.id=asset.component_id
           JOIN cad_catalog_ports p ON p.project_id=i.project_id
             AND p.catalog_item_id=i.catalog_item_id AND p.name=$4
          WHERE i.project_id=$1 AND i.design_id=$2 AND i.id=$3 FOR UPDATE OF i`,
        [projectId, designId, instanceId, portName],
      );
      return result.rows[0];
    };
    // Stable ID ordering avoids cross-request row lock inversion.
    const lookups = [
      [input.sourceInstanceId, input.sourcePortName],
      [input.targetInstanceId, input.targetPortName],
    ].sort((a, b) => a[0].localeCompare(b[0]));
    const found = new Map<string, PortRow>();
    for (const [instanceId, portName] of lookups) {
      const row = await queryPort(instanceId, portName);
      if (row) found.set(instanceId, row);
    }
    const source = found.get(input.sourceInstanceId);
    const target = found.get(input.targetInstanceId);
    if (!source || !target || source.port_type !== target.port_type ||
        !physicallySnapped(source, target)) {
      await client.query('ROLLBACK');
      failure(res, 409, 'INCOMPATIBLE_OR_UNALIGNED_PORTS'); return;
    }
    const occupied = await client.query<{ id: string; source_instance_id: string; source_port_id: string; target_instance_id: string; target_port_id: string }>(
      `SELECT id,source_instance_id,source_port_id,target_instance_id,target_port_id
         FROM cad_design_connections
        WHERE project_id=$1 AND design_id=$2 AND (
          (source_instance_id=$3 AND source_port_id=$4) OR
          (target_instance_id=$3 AND target_port_id=$4) OR
          (source_instance_id=$5 AND source_port_id=$6) OR
          (target_instance_id=$5 AND target_port_id=$6))`,
      [projectId, designId, source.instance_id, source.port_id, target.instance_id, target.port_id],
    );
    if (occupied.rows.length) {
      const match = occupied.rows.find(row =>
        row.source_instance_id === source.instance_id && row.source_port_id === source.port_id &&
        row.target_instance_id === target.instance_id && row.target_port_id === target.port_id);
      await client.query('COMMIT');
      if (occupied.rows.length === 1 && match) res.status(200).json({ id: match.id, reused: true });
      else failure(res, 409, 'CONNECTION_PORT_ALREADY_OCCUPIED');
      return;
    }
    const id = randomUUID();
    await client.query(
      `INSERT INTO cad_design_connections(
         id,project_id,design_id,
         source_instance_id,source_catalog_item_id,source_port_id,
         target_instance_id,target_catalog_item_id,target_port_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id, projectId, designId, source.instance_id, source.catalog_item_id, source.port_id,
        target.instance_id, target.catalog_item_id, target.port_id],
    );
    await client.query('COMMIT');
    res.status(201).json({ id, reused: false });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}));


cadDesignRouter.delete('/designs/:designId/connections/:connectionId', requireProjectEdit, safe(async (req: CadRequest, res: Response) => {
  const { projectId, designId, connectionId } = req.params;
  if (!uuid.safeParse(designId).success || !uuid.safeParse(connectionId).success) {
    failure(res, 400, 'INVALID_CONNECTION_ID'); return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const design = await client.query(
      `SELECT d.id FROM cad_designs d
         JOIN project_model_selections s ON s.project_id=d.project_id AND s.active_model_version_id=d.model_version_id
         JOIN model_versions v ON v.project_id=d.project_id AND v.id=d.model_version_id
        WHERE d.project_id=$1 AND d.id=$2 AND d.status='proposed'
          AND v.state='ready' AND v.health='healthy' FOR UPDATE OF d`,
      [projectId, designId],
    );
    if (!design.rows[0]) { await client.query('ROLLBACK'); failure(res, 409, 'INACTIVE_DESIGN'); return; }
    const removed = await client.query(
      'DELETE FROM cad_design_connections WHERE project_id=$1 AND design_id=$2 AND id=$3 RETURNING id',
      [projectId, designId, connectionId],
    );
    if (!removed.rows[0]) { await client.query('ROLLBACK'); failure(res, 404, 'CONNECTION_NOT_FOUND'); return; }
    await client.query('COMMIT');
    res.status(204).send();
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally { client.release(); }
}));
