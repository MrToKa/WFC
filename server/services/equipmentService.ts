import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import {
  equipmentKey,
  resolveEquipmentCollision,
  type EquipmentCategory,
  type EquipmentChange,
  type EquipmentInput,
  type EquipmentItem,
  type EquipmentSupplier,
} from '../../shared/equipment.js';
import { resolveUserRole } from '../models/user.js';

type Reader = Pick<PoolClient, 'query'>;

export class EquipmentError extends Error {
  constructor(
    public status: number,
    message: string,
    public peers?: EquipmentItem[],
  ) {
    super(message);
  }
}

// Keep the original label on the item, with a project-scoped component for matching.
const selectItems = `
  SELECT i.attributes || jsonb_strip_nulls(jsonb_build_object(
    'id',i.id,'projectId',i.project_id,'number',i.number,'version',i.version,
    'tag',i.tag,'orderNo',i.order_no,'element',i.element,'category',i.category,
    'supplierId',s.id,'supplierName',s.name,'archived',i.archived
  )) AS item
  FROM equipment_items i
  JOIN equipment_suppliers s ON s.project_id=i.project_id AND s.id=i.supplier_id
  JOIN equipment_components c ON c.project_id=i.project_id AND c.id=i.component_id
  WHERE i.project_id=$1`;

export async function listEquipment(
  db: Reader,
  projectId: string,
  filters: {
    category?: EquipmentCategory;
    search?: string;
    archived?: boolean;
  },
) {
  const { rows } = await db.query<{ item: EquipmentItem }>(
    `${selectItems}
    AND i.archived=$2 AND ($3::text IS NULL OR i.category=$3)
    AND ($4::text='' OR strpos(upper(normalize(concat_ws(' ', i.number, i.tag, i.order_no,
      i.element, i.attributes->>'description', i.attributes->>'manufacturer', i.attributes->>'model',
      i.attributes->>'equipmentType', i.attributes->>'location', s.name))),upper($4))>0)
    ORDER BY i.category, i.number`,
    [
      projectId,
      filters.archived ?? false,
      filters.category ?? null,
      (filters.search ?? '').normalize('NFC').trim(),
    ],
  );
  const suppliers = await db.query<EquipmentSupplier>(
    'SELECT id, name, active FROM equipment_suppliers WHERE project_id=$1 ORDER BY name_key',
    [projectId],
  );
  return { items: rows.map((row) => row.item), suppliers: suppliers.rows };
}

export async function readEquipment(db: Reader, projectId: string, id: string) {
  const result = await db.query<{ item: EquipmentItem }>(`${selectItems} AND i.id=$2`, [
    projectId,
    id,
  ]);
  if (!result.rows.length)
    throw new EquipmentError(404, 'Equipment was not found in this project.');
  return result.rows[0].item;
}

export async function equipmentHistory(
  db: Reader,
  projectId: string,
  id?: string,
  category?: EquipmentCategory,
) {
  if (id) await readEquipment(db, projectId, id);
  const { rows } = await db.query<Omit<EquipmentChange, 'changedAt'> & { changedAt: Date }>(
    `
    SELECT version, changed_at AS "changedAt", actor_name AS "changedBy", previous AS "before", snapshot AS "after"
    FROM equipment_item_versions
    WHERE project_id=$1 AND ($2::uuid IS NULL OR item_id=$2)
      AND ($3::text IS NULL OR snapshot->>'category'=$3 OR previous->>'category'=$3)
    ORDER BY changed_at DESC, version DESC`,
    [projectId, id ?? null, category ?? null],
  );
  return rows.map((row) => ({ ...row, changedAt: row.changedAt.toISOString() }));
}

type Write = {
  db: PoolClient;
  projectId: string;
  actorId: string;
  actorName: string;
  operationId: string;
};

// Serialize the read/confirm/write cycle, including groups where no row exists yet.
// The caller owns the transaction. Recheck permissions after waiting on the project.
export async function beginEquipmentWrite(
  db: PoolClient,
  projectId: string,
  actorId: string,
): Promise<Write> {
  const project = await db.query('SELECT id FROM projects WHERE id=$1 FOR NO KEY UPDATE', [
    projectId,
  ]);
  if (!project.rows.length) throw new EquipmentError(404, 'Project not found.');
  const actor = (
    await db.query('SELECT email, is_admin, role FROM users WHERE id=$1 FOR SHARE', [actorId])
  ).rows[0];
  if (!actor) throw new EquipmentError(401, 'Please sign in again.');
  if (!actor.is_admin) {
    const access = await db.query(
      'SELECT user_id FROM user_project_access WHERE project_id=$1 AND user_id=$2 FOR SHARE',
      [projectId, actorId],
    );
    if (resolveUserRole(actor) !== 'engineer' || !access.rows.length)
      throw new EquipmentError(403, 'Project editing permission required.');
  }
  return {
    db,
    projectId: project.rows[0].id,
    actorId,
    actorName: actor.email,
    operationId: randomUUID(),
  };
}

async function supplierById(db: Reader, projectId: string, id: string) {
  return (
    await db.query<EquipmentSupplier>(
      'SELECT id, name, active FROM equipment_suppliers WHERE project_id=$1 AND id=$2',
      [projectId, id],
    )
  ).rows[0];
}

export async function saveSupplier(
  context: Write,
  input: { name: string; active?: boolean },
  id?: string,
) {
  const { db, projectId, operationId, actorId, actorName } = context;
  const previous = id ? await supplierById(db, projectId, id) : null;
  if (id && !previous) throw new EquipmentError(404, 'Supplier not found.');
  const supplier: EquipmentSupplier = {
    id: previous?.id ?? randomUUID(),
    name: input.name,
    active: input.active ?? previous?.active ?? true,
  };
  if (isDeepStrictEqual(supplier, previous)) return supplier;
  await db.query(
    `
    INSERT INTO equipment_suppliers(project_id, id, name, name_key, active) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(project_id, id) DO UPDATE SET name=EXCLUDED.name, name_key=EXCLUDED.name_key, active=EXCLUDED.active`,
    [projectId, supplier.id, supplier.name, equipmentKey(supplier.name), supplier.active],
  );
  await db.query(
    `
    INSERT INTO equipment_supplier_changes(project_id, supplier_id, operation_id, actor_id, actor_name, previous, current_value)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
    [projectId, supplier.id, operationId, actorId, actorName, previous, supplier],
  );
  return supplier;
}

async function allocateNumber(db: PoolClient, projectId: string, category: EquipmentCategory) {
  const { rows } = await db.query<{ last_number: number }>(
    `
    INSERT INTO equipment_counters(project_id, category, last_number) VALUES($1,$2,1)
    ON CONFLICT(project_id, category) DO UPDATE SET last_number=equipment_counters.last_number+1
    RETURNING last_number`,
    [projectId, category],
  );
  return rows[0].last_number;
}

async function saveVersion(
  context: Write,
  input: EquipmentInput,
  supplierName: string,
  previous: EquipmentItem | null,
) {
  const { db, projectId, operationId, actorId, actorName } = context;
  const { category, supplierId, tag, orderNo, element, archived = false, ...attributes } = input;
  const item: EquipmentItem = {
    ...input,
    archived,
    projectId,
    supplierName,
    id: previous?.id ?? randomUUID(),
    number:
      previous?.category === category
        ? previous.number
        : await allocateNumber(db, projectId, category),
    version: previous?.version ?? 0,
  };
  if (isDeepStrictEqual(item, previous)) return item;
  item.version++;
  const tagKey = equipmentKey(tag);
  await db.query(
    `
    INSERT INTO equipment_components(project_id,id,tag_key) VALUES($1,$2,$3)
    ON CONFLICT(project_id,tag_key) DO NOTHING`,
    [projectId, randomUUID(), tagKey],
  );
  await db.query(
    `
    INSERT INTO equipment_items(project_id,id,component_id,category,number,tag,order_no,order_key,
      element,element_key,supplier_id,attributes,archived,version)
    SELECT $1,$2,c.id,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14 FROM equipment_components c
      WHERE c.project_id=$1 AND c.tag_key=$3
    ON CONFLICT(project_id,id) DO UPDATE SET
      component_id=EXCLUDED.component_id, category=EXCLUDED.category, number=EXCLUDED.number,
      tag=EXCLUDED.tag, order_no=EXCLUDED.order_no, order_key=EXCLUDED.order_key,
      element=EXCLUDED.element, element_key=EXCLUDED.element_key, supplier_id=EXCLUDED.supplier_id,
      attributes=EXCLUDED.attributes, archived=EXCLUDED.archived, version=EXCLUDED.version`,
    [
      projectId,
      item.id,
      tagKey,
      category,
      item.number,
      tag,
      orderNo,
      equipmentKey(orderNo),
      element ?? null,
      equipmentKey(element ?? ''),
      supplierId,
      attributes,
      archived,
      item.version,
    ],
  );
  await db.query(
    `
    INSERT INTO equipment_item_versions(project_id,item_id,version,operation_id,actor_id,actor_name,previous,snapshot)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [projectId, item.id, item.version, operationId, actorId, actorName, previous, item],
  );
  return item;
}

export async function saveEquipment(
  context: Write,
  input: EquipmentInput,
  options: {
    id?: string;
    expectedVersion?: number;
    confirmations?: unknown;
  },
) {
  const { db, projectId, actorId, operationId } = context;
  const previous = options.id ? await readEquipment(db, projectId, options.id) : null;
  if (previous && options.expectedVersion !== previous.version)
    throw new EquipmentError(
      409,
      'This equipment has changed. Refresh and review the current version.',
    );
  const supplier = await supplierById(db, projectId, input.supplierId);
  if (!supplier || (!supplier.active && previous?.supplierId !== supplier.id))
    throw new EquipmentError(400, 'Choose an active supplier from this project.');
  const candidate = {
    ...input,
    supplierId: supplier.id,
    archived: input.archived ?? previous?.archived ?? false,
  };
  const needsReview =
    !candidate.archived &&
    (!previous ||
      previous.archived ||
      equipmentKey(previous.tag) !== equipmentKey(input.tag) ||
      equipmentKey(previous.orderNo) !== equipmentKey(input.orderNo) ||
      equipmentKey(previous.element ?? '') !== equipmentKey(input.element ?? ''));
  const peers = needsReview
    ? (
        await db.query<{ item: EquipmentItem }>(
          `${selectItems}
    AND NOT i.archived AND c.tag_key=$2 AND i.order_key=$3 AND i.id IS DISTINCT FROM $4::uuid
    ORDER BY i.category, i.number`,
          [projectId, equipmentKey(input.tag), equipmentKey(input.orderNo), previous?.id ?? null],
        )
      ).rows.map((row) => row.item)
    : [];
  const confirmed = resolveEquipmentCollision(candidate, peers, options.confirmations);
  if (!confirmed) {
    if (!peers.length)
      throw new EquipmentError(
        409,
        'The matching equipment has changed. Refresh and review again.',
      );
    throw new EquipmentError(409, 'Confirm a distinct Element for each matching item.', peers);
  }
  if (!confirmed.length) return saveVersion(context, candidate, supplier.name, previous);

  const codes = new Map(confirmed.map((row) => [row.id, row.element]));
  const items: EquipmentItem[] = [];
  for (const peer of peers) {
    const element = codes.get(peer.id)!;
    const { id, projectId: _project, number, version, supplierName, ...fields } = peer;
    items.push(await saveVersion(context, { ...fields, element }, supplierName, peer));
  }
  candidate.element = codes.get(null)!;
  const item = await saveVersion(context, candidate, supplier.name, previous);
  for (const row of [...items, item]) {
    await db.query(
      `
      INSERT INTO equipment_element_confirmations(project_id,item_id,version,operation_id,actor_id)
      VALUES($1,$2,$3,$4,$5)`,
      [projectId, row.id, row.version, operationId, actorId],
    );
  }
  return item;
}
