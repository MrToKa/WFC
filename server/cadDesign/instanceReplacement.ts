import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { MATE_OPPOSING_FACE } from '../../shared/cadPocPorts.js';
import { planCadSectionReplacement, replacementSectionPorts, type ReplacementPart } from '../../shared/cadSectionReplacement.js';
import { getStraightSource } from '../../shared/cadStraightSources.js';
import { composeTransform, connectorAlignmentIsValid, type RigidTransform } from '../../shared/cadTransforms.js';
import { requireProjectEdit } from '../middleware.js';
import { convertStepToMesh } from './converter.js';
import { withCadRouteDesignTransaction } from './routeGroupsRoutes.js';
import { MAX_CAD_TRANSITION_GAP_MM } from './routePublication.js';
import { readBoundedSource } from './stepAssemblyClient.js';

const uuid = z.string().uuid().toLowerCase();
const inputSchema = z.object({
  catalogItemId: uuid,
  expectedRevision: z.number().int().positive(),
  expectedRouteId: uuid.nullable(),
}).strict();

type Placement = {
  id: string; catalog_item_id: string; revision: number; cut_length_mm: number | null;
  x_mm: number; y_mm: number; z_mm: number; qx: number; qy: number; qz: number; qw: number;
};
type Port = { id: string; name: string; portType: string; localTransform: RigidTransform };
type Part = Omit<ReplacementPart, 'ports'> & { id: string; sourceKey: string; ports: Port[] };
type Link = {
  id: string; physical: boolean; source_instance_id: string; source_name: string;
  target_instance_id: string; target_name: string; created_at: string;
};
type PhysicalMate = { link: Link; source: Placement; sourcePort: Port; target: Placement; targetPort: Port };

class ReplacementError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) { super(message); }
}
function fail(code: string, message: string, status = 409): never { throw new ReplacementError(code, message, status); }
const incompatible = (): never => fail('CAD_REPLACEMENT_CONNECTION_INCOMPATIBLE',
  'The replacement cannot keep a saved connection. Choose a compatible part or disconnect it first.');
const world = (row: Placement): RigidTransform => ({
  position: { x: row.x_mm, y: row.y_mm, z: row.z_mm }, rotation: { x: row.qx, y: row.qy, z: row.qz, w: row.qw },
});

async function readParts(client: PoolClient, projectId: string, ids: string[]) {
  const { rows } = await client.query<Part>(`SELECT c.id,c.original_filename AS "originalFilename",c.source_sha256 AS "sourceSha256",
    c.mesh_metadata AS "meshMetadata",p.component_kind AS "componentKind",c.source_object_key AS "sourceKey",
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'portType',s.port_type,'localTransform',s.local_transform))
      FROM cad_catalog_ports s WHERE s.project_id=c.project_id AND s.catalog_item_id=c.id),'[]'::jsonb) AS ports
    FROM cad_catalog_items c LEFT JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
    LEFT JOIN material_components p ON p.id=a.component_id WHERE c.project_id=$1 AND c.id=ANY($2::uuid[]) FOR SHARE OF c`,
  [projectId, ids]);
  return new Map(rows.map(part => [part.id, part]));
}

async function readLinks(client: PoolClient, projectId: string, designId: string, instanceId: string) {
  return (await client.query<Link>(`SELECT c.id,true AS physical,c.source_instance_id,s.name AS source_name,
    c.target_instance_id,t.name AS target_name,c.created_at::text FROM cad_design_connections c
    JOIN cad_catalog_ports s ON s.id=c.source_port_id JOIN cad_catalog_ports t ON t.id=c.target_port_id
    WHERE c.project_id=$1 AND c.design_id=$2 AND $3 IN (c.source_instance_id,c.target_instance_id)
    UNION ALL SELECT id,false,source_instance_id,source_port_name,target_instance_id,target_port_name,created_at::text
    FROM cad_route_transition_links WHERE project_id=$1 AND design_id=$2 AND $3 IN (source_instance_id,target_instance_id)
    ORDER BY physical DESC,id`, [projectId, designId, instanceId])).rows;
}

function instancePort(part: Part, row: Placement, name: string) {
  const frame = replacementSectionPorts(part, row.cut_length_mm).find(port => port.name === name);
  if (!frame) return incompatible();
  const stored = part.ports.find(port => port.name === name);
  return { frame: frame.localTransform, type: frame.portType ?? stored?.portType, stored };
}

// Older project pins may predate the verified ports for this exact STEP revision.
async function ensureMatePorts(client: PoolClient, projectId: string, instanceId: string, part: Part, links: Link[]) {
  const names = new Set(links.filter(link => link.physical)
    .map(link => link.source_instance_id === instanceId ? link.source_name : link.target_name));
  for (const port of replacementSectionPorts({ ...part, ports: undefined }, null)) {
    if (!names.has(port.name) || !port.portType || part.ports.some(stored => stored.name === port.name)) continue;
    await client.query(`INSERT INTO cad_catalog_ports(id,project_id,catalog_item_id,name,port_type,local_transform)
      VALUES(gen_random_uuid(),$1,$2,$3,$4,$5) ON CONFLICT(catalog_item_id,name) DO NOTHING`,
    [projectId, part.id, port.name, port.portType, port.localTransform]);
    const stored = await client.query<Port>(`SELECT id,name,port_type AS "portType",local_transform AS "localTransform"
      FROM cad_catalog_ports WHERE project_id=$1 AND catalog_item_id=$2 AND name=$3`, [projectId, part.id, port.name]);
    part.ports.push(stored.rows[0]);
  }
}

function checkLinks(links: Link[], placements: Map<string, Placement>, parts: Map<string, Part>) {
  const physical: PhysicalMate[] = [];
  for (const link of links) {
    const source = placements.get(link.source_instance_id)!, target = placements.get(link.target_instance_id)!;
    const sourcePort = instancePort(parts.get(source.catalog_item_id)!, source, link.source_name);
    const targetPort = instancePort(parts.get(target.catalog_item_id)!, target, link.target_name);
    if (link.physical) {
      if (!sourcePort.stored || !targetPort.stored || sourcePort.type !== targetPort.type ||
          sourcePort.stored.portType !== targetPort.stored.portType || !connectorAlignmentIsValid(
        world(source), sourcePort.frame, world(target), targetPort.frame, MATE_OPPOSING_FACE)) return incompatible();
      physical.push({ link, source, sourcePort: sourcePort.stored, target, targetPort: targetPort.stored });
    } else {
      const a = composeTransform(world(source), sourcePort.frame).position;
      const b = composeTransform(world(target), targetPort.frame).position;
      if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > MAX_CAD_TRANSITION_GAP_MM + 1e-6) return incompatible();
    }
  }
  return physical;
}

export async function replaceCadInstance(client: PoolClient, projectId: string, designId: string, instanceId: string,
  input: z.infer<typeof inputSchema>) {
  const keys = [projectId, designId, instanceId];
  const links = await readLinks(client, projectId, designId, instanceId);
  const ids = [...new Set([instanceId, ...links.flatMap(link => [link.source_instance_id, link.target_instance_id])])];
  const { rows } = await client.query<Placement>(`SELECT id,catalog_item_id,revision,cut_length_mm,x_mm,y_mm,z_mm,qx,qy,qz,qw
    FROM cad_design_instances WHERE project_id=$1 AND design_id=$2 AND id=ANY($3::uuid[]) ORDER BY id FOR UPDATE`, [projectId, designId, ids]);
  const placements = new Map(rows.map(row => [row.id, row]));
  const current = placements.get(instanceId);
  if (!current) return fail('CAD_INSTANCE_NOT_FOUND', 'The selected section is no longer in this design.', 404);
  if (current.revision !== input.expectedRevision) return fail('STALE_CAD_INSTANCE', 'The section changed. Refresh and select it again.');
  const group = (await client.query<{ id: string; status: string }>(`SELECT g.id,g.status FROM cad_route_group_members m
    JOIN cad_route_groups g ON (g.project_id,g.design_id,g.id)=(m.project_id,m.design_id,m.route_group_id)
    WHERE m.project_id=$1 AND m.design_id=$2 AND m.instance_id=$3 FOR UPDATE OF g`, keys)).rows[0];
  if (!group) {
    const detached = await client.query(`SELECT 1 FROM cad_route_revision_instances r JOIN cad_route_groups g
      ON (g.project_id,g.design_id,g.id)=(r.project_id,r.design_id,r.route_group_id)
      WHERE r.project_id=$1 AND r.design_id=$2 AND r.instance_id=$3 FOR SHARE OF r,g`, keys);
    if (detached.rowCount) return fail('CAD_REVISION_SECTION_DETACHED', 'Add the section back to its revision draft before replacing it.');
  }
  if (input.expectedRouteId !== (group?.id ?? null))
    return fail('STALE_CAD_ROUTE', 'The section changed routes. Refresh and select it again.');
  if (group && group.status !== 'draft')
    return fail('CAD_ROUTE_PUBLISHED', 'Start a geometry revision of the published route and replace the section in the draft.');
  if (current.catalog_item_id === input.catalogItemId) return fail('CAD_REPLACEMENT_UNCHANGED', 'Choose a different catalog part.', 400);
  // Activating a newer Materials revision must serialize with selecting this target.
  // The installed section and its neighbors may legitimately use historical revisions.
  const available = await client.query(`SELECT a.id FROM cad_catalog_items c
    JOIN material_component_cad_assets a ON a.id=c.material_component_cad_asset_id
    JOIN material_components p ON p.id=a.component_id
    WHERE c.project_id=$1 AND c.id=$2 AND c.conversion_status='ready' AND a.active FOR SHARE OF c,a,p`, [projectId, input.catalogItemId]);
  if (!available.rowCount) return fail('CAD_REPLACEMENT_UNAVAILABLE', 'Choose an active, ready STEP revision from Materials.', 422);
  const parts = await readParts(client, projectId, [...rows.map(row => row.catalog_item_id), input.catalogItemId]);
  const old = parts.get(current.catalog_item_id)!, next = parts.get(input.catalogItemId)!;
  await ensureMatePorts(client, projectId, instanceId, next, links);
  const anchor = links[0] && (links[0].source_instance_id === instanceId ? links[0].source_name : links[0].target_name);
  let plan: ReturnType<typeof planCadSectionReplacement>;
  try { plan = planCadSectionReplacement(old, next, world(current), current.cut_length_mm, anchor); }
  catch (error) { return fail('CAD_REPLACEMENT_INCOMPATIBLE', error instanceof Error ? error.message : 'The section is incompatible.', 422); }
  const { position, rotation } = plan.transform;
  placements.set(instanceId, { ...current, catalog_item_id: next.id, cut_length_mm: plan.lengthMm,
    x_mm: position.x, y_mm: position.y, z_mm: position.z, qx: rotation.x, qy: rotation.y, qz: rotation.z, qw: rotation.w });
  const physical = checkLinks(links, placements, parts);
  if (plan.lengthMm !== null && !getStraightSource(next.originalFilename, next.sourceSha256)) {
    try { await convertStepToMesh(await readBoundedSource(next.sourceKey), { lengthMm: plan.lengthMm }); }
    catch { return fail('CUT_GEOMETRY_INVALID', 'The replacement STEP could not be cut to the installed length.', 422); }
  }

  // Physical FK endpoints pin the catalog revision. Rebind the same mates inside the design transaction.
  if (physical.length) await client.query('DELETE FROM cad_design_connections WHERE project_id=$1 AND design_id=$2 AND id=ANY($3::uuid[])',
    [projectId, designId, physical.map(mate => mate.link.id)]);
  const updated = await client.query<{ id: string; revision: number }>(`UPDATE cad_design_instances SET catalog_item_id=$4,cut_length_mm=$5,
    x_mm=$6,y_mm=$7,z_mm=$8,qx=$9,qy=$10,qz=$11,qw=$12,revision=revision+1,updated_at=now()
    WHERE project_id=$1 AND design_id=$2 AND id=$3 AND revision=$13 RETURNING id,revision`,
  [...keys, next.id, plan.lengthMm, position.x, position.y, position.z, rotation.x, rotation.y, rotation.z, rotation.w, input.expectedRevision]);
  if (!updated.rows[0]) return fail('STALE_CAD_INSTANCE', 'The section changed. Refresh and try again.');
  for (const { link, source, sourcePort, target, targetPort } of physical)
    await client.query(`INSERT INTO cad_design_connections(id,project_id,design_id,source_instance_id,source_catalog_item_id,source_port_id,
      target_instance_id,target_catalog_item_id,target_port_id,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [link.id, projectId, designId, source.id, source.catalog_item_id, sourcePort.id, target.id, target.catalog_item_id, targetPort.id, link.created_at]);
  if (group) await client.query('UPDATE cad_route_groups SET revision=revision+1,updated_at=now() WHERE project_id=$1 AND design_id=$2 AND id=$3',
    [projectId, designId, group.id]);
  return { ...updated.rows[0], catalogItemId: next.id, lengthMm: plan.lengthMm, positionMm: position, rotation };
}

export const cadReplacementRouter = Router({ mergeParams: true });
cadReplacementRouter.post('/designs/:designId/instances/:instanceId/replace', requireProjectEdit, (req, res, next) => {
  const { projectId, designId, instanceId } = req.params as Record<string, string>;
  const parsed = inputSchema.safeParse(req.body);
  if (![projectId, designId, instanceId].every(value => uuid.safeParse(value).success) || !parsed.success) {
    res.status(400).json({ code: 'INVALID_CAD_REPLACEMENT', message: 'Select a saved section and a replacement part.' }); return;
  }
  void withCadRouteDesignTransaction(projectId, designId, client => replaceCadInstance(client, projectId, designId, instanceId.toLowerCase(), parsed.data))
    .then(value => res.json(value)).catch((error: unknown) => {
      if (error instanceof ReplacementError) { res.status(error.status).json({ code: error.code, message: error.message }); return; }
      const code = (error as { code?: string }).code;
      if (code === 'INACTIVE_DESIGN') { res.status(409).json({ code, message: 'Choose an active, editable design.' }); return; }
      if (['40P01', '40001', '23503', '23505', '23514'].includes(code ?? '')) {
        res.status(409).json({ code: 'CAD_REPLACEMENT_CONFLICT', message: 'A connection or route is locked or has changed. Refresh and check its publication status.' }); return;
      }
      next(error);
    });
});
