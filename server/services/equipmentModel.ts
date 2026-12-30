import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  sameObject,
  type ModelCommand,
  type ModelGroup,
  type ModelInventory,
  type ModelLink,
  type ModelObject,
  type ModelScope,
} from '../../shared/equipmentModel.js';
import { EquipmentError, type Write } from './equipmentService.js';
type Reader = Pick<PoolClient, 'query'>;
const conflict = () =>
  new EquipmentError(
    409,
    'Model, equipment or assignment changed. Refresh and check the selection again.',
  );
export async function inventory(
  db: Reader,
  p: string,
  lock = false,
  components?: string[],
): Promise<ModelInventory> {
  const scope =
    (
      await db.query<ModelScope>(
        `SELECT v.id AS "modelVersionId",s.selection_revision::text AS "selectionRevision",v.content_fingerprint AS "contentFingerprint"
 FROM project_model_selections s JOIN model_versions v ON v.project_id=s.project_id AND v.id=s.active_model_version_id
 WHERE s.project_id=$1 AND v.state='ready' AND v.health='healthy' ${lock ? 'FOR SHARE OF s,v' : ''}`,
        [p],
      )
    ).rows[0] ?? null;
  if (!scope) return { scope, groups: [], cables: [] };
  const members = await db.query(
    `SELECT i.id,i.component_id,i.number,i.category,i.tag,i.order_no AS "orderNo",i.element,i.attributes->>'description' AS description,
 l.id AS location,l.name,l.revision,a.display_alias,
 CASE WHEN b.model_version_id=$2 AND b.record->>'status'='confirmed' THEN b.record->'pointProjectMetres' END AS point
 FROM equipment_items i LEFT JOIN equipment_locations e ON e.project_id=i.project_id AND e.item_id=i.id
 LEFT JOIN pf_locations l ON l.project_id=e.project_id AND l.id=e.location_id
 LEFT JOIN pf_location_aliases a ON a.project_id=l.project_id AND a.location_id=l.id
 LEFT JOIN pf_endpoint_binding_heads h ON h.project_id=l.project_id AND h.location_id=l.id
 LEFT JOIN pf_endpoint_binding_revisions b ON b.project_id=h.project_id AND b.id=h.binding_id
 WHERE i.project_id=$1 AND NOT i.archived AND ($3::uuid[] IS NULL OR i.component_id=ANY($3)) ORDER BY i.component_id,i.id,l.id,a.normalized_alias`,
    [p, scope.modelVersionId, components ?? null],
  );
  const groups = new Map<string, ModelGroup>();
  const hashes = new Map<string, ReturnType<typeof createHash>>();
  const points = new Map<string, Map<string, [number, number, number]>>();
  for (const {
    component_id: id,
    location,
    name,
    revision,
    display_alias,
    point,
    ...item
  } of members.rows) {
    if (!groups.has(id)) {
      groups.set(id, { componentId: id, revision: '', names: [], items: [], links: [] });
      hashes.set(id, createHash('sha256'));
      points.set(id, new Map());
    }
    const g = groups.get(id)!;
    if (g.items.at(-1)?.id !== item.id) g.items.push(item);
    for (const n of [item.tag, name, display_alias]) if (n && !g.names.includes(n)) g.names.push(n);
    if (point) points.get(id)!.set(location, point);
    hashes
      .get(id)!
      .update(
        JSON.stringify([item.id, item.tag, item.element, location, name, revision, display_alias]),
      );
  }
  for (const g of groups.values()) {
    g.revision = hashes.get(g.componentId)!.digest('hex');
    const locations = points.get(g.componentId)!;
    if (locations.size === 1) g.point = [...locations.values()][0];
  }
  const links = await db.query(
    `SELECT DISTINCT ON(component_id,item_id) component_id,item_id,model_id,revision,objects,verified,review,actor,at,id::text AS version FROM equipment_model_links WHERE project_id=$1 AND ($2::uuid[] IS NULL OR component_id=ANY($2)) ORDER BY component_id,item_id,equipment_model_links.id DESC`,
    [p, components ?? null],
  );
  for (const row of links.rows) {
    const g = groups.get(row.component_id);
    if (!g || (row.item_id && !g.items.some((i) => i.id === row.item_id))) continue;
    const reason =
      row.model_id !== scope.modelVersionId
        ? 'Model changed'
        : row.revision !== g.revision
          ? 'Tag, membership or aliases changed'
          : undefined;
    g.links.push({
      itemId: row.item_id,
      actor: row.actor,
      at: row.at,
      version: row.version,
      review: row.review,
      verified: row.verified,
      current: !reason,
      reason,
      objects: row.objects,
    });
  }
  const cables = components
    ? []
    : (
        await db.query(
          'SELECT id,cable_id AS number,from_location AS "from",to_location AS "to" FROM cables WHERE project_id=$1 ORDER BY cable_id',
          [p],
        )
      ).rows;
  return { scope, groups: [...groups.values()], cables };
}
export function resolveModelScan(group: ModelGroup, objects: ModelObject[]) {
  const writes: {
    itemId: string | null;
    objects: ModelObject[];
    verified: boolean;
    review?: boolean;
    prior?: ModelLink;
  }[] = [];
  const prior = group.links.find((l) => !l.itemId);
  for (const link of group.links) {
    if (link.current || link.reason !== 'Model changed' || link.objects.length !== 1) continue;
    const matches = objects.filter((o) => sameObject(o, link.objects[0]));
    if (matches.length === 1)
      writes.push({ itemId: link.itemId, objects: matches, verified: link.verified, prior: link });
  }
  if (!writes.some((w) => !w.itemId) && !prior?.verified) {
    // A different model cannot inherit an old local ID or an unrelated unique hit.
    const review =
      prior?.review ||
      (prior && !prior.current && prior.objects.length === 1 && prior.reason === 'Model changed');
    writes.push({ itemId: null, objects, verified: false, prior, review: !!review });
  }
  return writes;
}
export async function saveModel(ctx: Write, command: ModelCommand) {
  const { db, projectId: p } = ctx;
  const data = await inventory(
    db,
    p,
    true,
    command.mode === 'scan' ? command.groups.map((g) => g.componentId) : [command.componentId],
  );
  if (
    !data.scope ||
    data.scope.modelVersionId !== command.scope.modelVersionId ||
    data.scope.contentFingerprint !== command.scope.contentFingerprint ||
    data.scope.selectionRevision !== command.scope.selectionRevision
  )
    throw conflict();
  const groups = new Map(data.groups.map((g) => [g.componentId, g]));
  const values = [];
  for (const entry of command.mode === 'scan' ? command.groups : [command]) {
    const group = groups.get(entry.componentId);
    if (!group || group.revision !== entry.revision) throw conflict();
    if (command.mode === 'verify') {
      const prior = group.links.find((l) => l.itemId === command.itemId);
      if (
        (prior?.version ?? null) !== command.expected ||
        (command.itemId && !group.items.some((i) => i.id === command.itemId))
      )
        throw conflict();
      values.push({
        component: entry.componentId,
        item: command.itemId,
        objects: [command.object],
        verified: true,
        review: false,
      });
    } else if ('objects' in entry) {
      const unique = [...new Map(entry.objects.map((o) => [o.objectId, o])).values()];
      for (const result of resolveModelScan(group, unique)) {
        if (result.prior?.current && isDeepStrictEqual(result.prior.objects, result.objects))
          continue;
        values.push({
          component: entry.componentId,
          item: result.itemId,
          objects: result.objects,
          verified: result.verified,
          review: result.review ?? false,
        });
      }
    }
  }
  if (values.length)
    await db.query(
      `INSERT INTO equipment_model_links(project_id,component_id,item_id,model_id,revision,objects,verified,actor_id,actor,review)
 SELECT $1,r.component,r.item,$2,r.revision,r.objects,r.verified,$3,$4,r.review FROM jsonb_to_recordset($5::jsonb) AS r(component uuid,item uuid,revision text,objects jsonb,verified boolean,review boolean)`,
      [
        p,
        data.scope.modelVersionId,
        ctx.actorId,
        ctx.actorName,
        JSON.stringify(values.map((v) => ({ ...v, revision: groups.get(v.component)!.revision }))),
      ],
    );
  return { saved: values.length };
}
