import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { equipmentKey as key } from '../../shared/equipment.js';
import type {
  Target,
  Match,
  End,
  Connections,
  CableAction,
  CableSection,
} from '../../shared/equipmentCables.js';
import { readCableRoutingViews } from '../pathfinder/cableRoutingControlRepository.js';
import { EquipmentError, readEquipment, type Write } from './equipmentService.js';
type Reader = Pick<PoolClient, 'query'>;
type Ends = { id: string; from_location: string | null; to_location: string | null };
type Link = { role: End | 'Related'; basis: string; item_id: string; cable_id: string };
type Member = Target & { archived: boolean };
function group<T>(rows: T[], get: (r: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = get(row);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(row);
  }
  return map;
}
const digest = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
export async function resolveConnections(
  db: Reader,
  project: string,
  cables: Ends[],
): Promise<Connections[]> {
  if (!cables.length) return [];
  const members = (
    await db.query<Member>(
      `SELECT id,number,category,tag,order_no AS "orderNo",element,attributes->>'description' AS description,archived FROM equipment_items WHERE project_id=$1 ORDER BY id`,
      [project],
    )
  ).rows;
  const byId = new Map(members.map((i) => [i.id, i]));
  const tags = group(
    members.filter((i) => !i.archived),
    (i) => key(i.tag),
  );
  const locations = (
    await db.query<{
      id: string;
      name: string;
      revision: string;
      alias: string;
      item_id: string | null;
    }>(
      `
 SELECT l.id,l.name,l.revision,a.normalized_alias AS alias,e.item_id FROM pf_locations l
 LEFT JOIN pf_location_aliases a ON a.project_id=l.project_id AND a.location_id=l.id
 LEFT JOIN equipment_locations e ON e.project_id=l.project_id AND e.location_id=l.id
 WHERE l.project_id=$1 ORDER BY l.id,a.normalized_alias,e.item_id`,
      [project],
    )
  ).rows;
  const names = group(
    locations.flatMap((l) =>
      Array.from(new Set([key(l.name), l.alias].filter(Boolean)), (name) => ({
        ...l,
        lookup: name,
      })),
    ),
    (l) => l.lookup,
  );
  const links = group(
    (
      await db.query<Link>(
        'SELECT * FROM equipment_cable_links WHERE project_id=$1 AND cable_id=ANY($2::uuid[]) ORDER BY item_id',
        [project, cables.map((c) => c.id)],
      )
    ).rows,
    (l) => l.cable_id,
  );
  return cables.map((c) => {
    const saved = links.get(c.id) ?? [];
    function resolve(end: End, text: string): Match {
      const name = key(text);
      const hits = name ? (names.get(name) ?? []) : [];
      const candidates = new Map<string, Match['candidates'][number]>();
      for (const i of tags.get(name) ?? []) candidates.set(i.id, { ...i, basis: 'Tag' });
      for (const l of hits) {
        const item = l.item_id && byId.get(l.item_id);
        if (!item || item.archived) continue;
        const old = candidates.get(item.id);
        const basis = 'Location · ' + l.name;
        if (!old?.basis.includes(basis))
          candidates.set(item.id, { ...item, basis: old ? old.basis + ' + ' + basis : basis });
      }
      const list = [...candidates.values()];
      const assignment = saved.find((l) => l.role === end);
      const target = assignment && byId.get(assignment.item_id);
      const basis = digest([
        project,
        c.id,
        end,
        text,
        hits,
        list.map((i) => [i.id, i.tag, i.category, i.element, i.orderNo]),
      ]);
      const valid =
        target && !target.archived && assignment?.basis === basis && candidates.has(target.id);
      const kind = valid
        ? 'Confirmed'
        : assignment
          ? 'Review'
          : !list.length
            ? 'Unmatched'
            : list.length === 1
              ? 'Direct'
              : new Set(list.map((i) => key(i.tag))).size === 1
                ? 'Shared tag'
                : 'Conflict';
      return {
        text,
        kind,
        basis,
        candidates: list,
        token: digest([basis, assignment]),
        confirmed: valid ? target : undefined,
        stale: valid ? undefined : target,
      };
    }
    return {
      id: c.id,
      From: resolve('From', c.from_location ?? ''),
      To: resolve('To', c.to_location ?? ''),
      related: saved.flatMap((l) => {
        const item = byId.get(l.item_id);
        return l.role === 'Related' && item && !item.archived ? [{ ...item, reason: l.basis }] : [];
      }),
    };
  });
}
export async function scopedCables<T extends Ends>(
  db: Reader,
  project: string,
  itemId: string,
  cables: T[],
) {
  const item = await readEquipment(db, project, itemId);
  if (item.archived) return [];
  const matches = await resolveConnections(db, project, cables);
  return matches.flatMap((connection, index) => {
    const ends = (['From', 'To'] as const).filter((end) => {
      const m = connection[end];
      return m.confirmed ? m.confirmed.id === itemId : m.candidates.some((i) => i.id === itemId);
    });
    const related = connection.related.find((i) => i.id === itemId);
    if (!ends.length && !related) return [];
    const labels = [...new Set(ends.map((end) => connection[end].kind))];
    const relation = [ends.join(' + '), ...labels, related ? 'Related' : '']
      .filter(Boolean)
      .join(' · ');
    return [{ cable: cables[index], connection, relation, reason: related?.reason ?? '' }];
  });
}
export async function cableSection(
  db: Reader,
  project: string,
  itemId: string,
  edit: boolean,
): Promise<CableSection> {
  const cables = (
    await db.query(
      `SELECT c.id,c.cable_id,c.tag,c.from_location,c.to_location,c.routing,c.design_length,c.install_length,t.name FROM cables c JOIN cable_types t ON t.project_id=c.project_id AND t.id=c.cable_type_id WHERE c.project_id=$1 ORDER BY c.cable_id`,
      [project],
    )
  ).rows;
  const scoped = await scopedCables(db, project, itemId, cables);
  const routes = await readCableRoutingViews(
    db,
    project,
    scoped.map((s) => s.cable.id),
  );
  const rows = scoped.map(({ cable: c, connection, relation, reason }) => {
    const view = routes.get(c.id);
    return {
      ...connection,
      relation,
      reason,
      cableId: c.cable_id,
      tag: c.tag,
      typeName: c.name,
      routing: c.routing,
      designLength: c.design_length,
      installLength: c.install_length,
      status: c.routing?.trim() ? 'Saved route' : 'No saved route',
      diagnostics: view?.routingDiagnostics ?? [],
    };
  });
  const locations = (
    await db.query(
      'SELECT l.id,l.name,e.item_id IS NOT NULL AS linked FROM pf_locations l LEFT JOIN equipment_locations e ON e.project_id=l.project_id AND e.location_id=l.id AND e.item_id=$2 WHERE l.project_id=$1 AND ($3 OR e.item_id IS NOT NULL) ORDER BY l.name',
      [project, itemId, edit],
    )
  ).rows;
  const history = (
    await db.query(
      'SELECT actor,at,action FROM equipment_link_history WHERE project_id=$1 AND item_id=$2 ORDER BY at DESC',
      [project, itemId],
    )
  ).rows;
  return {
    rows,
    locations,
    history,
    choices: edit
      ? cables.map((c) => ({
          id: c.id,
          label:
            '#' +
            c.cable_id +
            ' · ' +
            (c.tag ?? '') +
            ' · ' +
            (c.from_location ?? '—') +
            ' → ' +
            (c.to_location ?? '—'),
        }))
      : [],
  };
}
export async function changeLink(ctx: Write, input: CableAction) {
  const { db, projectId: p, actorName, actorId, operationId } = ctx;
  const item = await readEquipment(db, p, input.itemId);
  if (item.archived && !input.remove)
    throw new EquipmentError(409, 'Restore this equipment first.');
  const log = async (id: string, action: string) =>
    db.query(
      'INSERT INTO equipment_link_history(project_id,item_id,operation_id,actor_id,actor,action) VALUES($1,$2,$3,$4,$5,$6)',
      [p, id, operationId, actorId, actorName, action],
    );
  if (input.kind === 'location') {
    const location = (
      await db.query('SELECT name FROM pf_locations WHERE project_id=$1 AND id=$2 FOR SHARE', [
        p,
        input.locationId,
      ])
    ).rows[0];
    if (!location) throw new EquipmentError(404, 'Project location not found.');
    const result = await db.query(
      input.remove
        ? 'DELETE FROM equipment_locations WHERE project_id=$1 AND item_id=$2 AND location_id=$3'
        : 'INSERT INTO equipment_locations(project_id,item_id,location_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [p, item.id, input.locationId],
    );
    if (result.rowCount)
      await log(
        item.id,
        (input.remove ? 'Unlinked location · ' : 'Linked location · ') + location.name,
      );
    return { ok: true };
  }
  const cable = (
    await db.query(
      'SELECT id,cable_id,tag,from_location,to_location FROM cables WHERE project_id=$1 AND id=$2 FOR UPDATE',
      [p, input.cableId],
    )
  ).rows[0];
  if (!cable) throw new EquipmentError(404, 'Cable not found.');
  const label = '#' + cable.cable_id + ' ' + (cable.tag ?? '');
  let role: string, basis: string;
  let change: string;
  if (input.kind === 'confirm') {
    const match = (await resolveConnections(db, p, [cable]))[0][input.end];
    const previous = match.confirmed ?? match.stale;
    if (
      match.token !== input.token ||
      (input.remove ? previous?.id !== item.id : !match.candidates.some((i) => i.id === item.id))
    )
      throw new EquipmentError(409, 'Endpoint or candidates changed. Refresh the links.');
    change = input.remove ? 'Released' : 'Confirmed';
    role = input.end;
    basis = match.basis;
    if (previous && previous.id !== item.id)
      await log(
        previous.id,
        label + ' · ' + role + ' reassigned to ' + item.tag + ' ' + item.orderNo,
      );
    await db.query(
      'DELETE FROM equipment_cable_links WHERE project_id=$1 AND cable_id=$2 AND role=$3',
      [p, cable.id, role],
    );
  } else {
    role = 'Related';
    basis = input.reason;
    if (!input.remove && !basis) throw new EquipmentError(400, 'Enter a reason for this link.');
    const old = await db.query(
      "DELETE FROM equipment_cable_links WHERE project_id=$1 AND cable_id=$2 AND item_id=$3 AND role='Related' RETURNING basis",
      [p, cable.id, item.id],
    );
    if (input.remove && !old.rowCount) throw new EquipmentError(409, 'Link already removed.');
    change = (old.rowCount ? old.rows[0].basis + ' → ' : '') + (input.remove ? 'Removed' : basis);
  }
  if (!input.remove)
    await db.query(
      'INSERT INTO equipment_cable_links(project_id,item_id,cable_id,role,basis) VALUES($1,$2,$3,$4,$5)',
      [p, item.id, cable.id, role, basis],
    );
  await log(item.id, label + ' · ' + role + ' · ' + change);
  return { ok: true };
}

export async function cableCounts(db: Reader, project: string, ids: string[]) {
  const counts: import('../../shared/equipmentCables.js').CableCounts = Object.fromEntries(
    ids.map((id) => [id, { total: 0, review: false }]),
  );
  if (!ids.length) return counts;
  const cables = await db.query(
    'SELECT id,from_location,to_location FROM cables WHERE project_id=$1',
    [project],
  );
  for (const c of await resolveConnections(db, project, cables.rows)) {
    const found = new Set(c.related.map((i) => i.id));
    for (const m of [c.From, c.To]) {
      for (const i of m.confirmed ? [m.confirmed] : m.candidates) {
        found.add(i.id);
        if (counts[i.id] && !m.confirmed && m.kind !== 'Direct') counts[i.id].review = true;
      }
    }
    for (const id of found) if (counts[id]) counts[id].total++;
  }
  return counts;
}
