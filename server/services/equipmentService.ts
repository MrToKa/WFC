import { planAssembly } from '../../shared/equipmentProgress.js';
import { pointsOf, type AssemblyRequest } from '../../shared/equipment.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { PoolClient } from 'pg';
import {
  isRack,
  type MountDecision,
  type RackAssignment,
  type MountOption,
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

import { EquipmentError } from './equipmentError.js';
export { EquipmentError } from './equipmentError.js';
import { columns, mergeValues } from './equipmentColumns.js';
// Keep the original label on the item, with a project-scoped component for matching.
const selectItems = `
  SELECT i.attributes || jsonb_strip_nulls(jsonb_build_object(
    'clientValues',(SELECT jsonb_object_agg(v.field_id,v.value) FROM equipment_field_values v WHERE v.project_id=i.project_id AND v.item_id=i.id),
    'mountedOnId',i.mounted_on_equipment_id,'mountedOnTag',support.tag,
    'installedBy',i.installed_by,'installedDate',to_char(i.installed_date,'YYYY-MM-DD'),
    'process',CASE WHEN i.attributes->'process'->>'status'='required' THEN
      jsonb_build_object('status','required','points',(SELECT jsonb_agg(p.details || jsonb_build_object(
        'id',p.id,'version',p.version,'installedDate',to_char(p.installed_date,'YYYY-MM-DD')) ORDER BY p.position)
        FROM equipment_process_points p WHERE p.project_id=i.project_id AND p.item_id=i.id))
      ELSE i.attributes->'process' END,
    'id',i.id,'projectId',i.project_id,'number',i.number,'version',i.version,
    'tag',i.tag,'orderNo',i.order_no,'element',i.element,'category',i.category,
    'supplierId',s.id,'supplierName',COALESCE(i.supplier_name,s.name),'archived',i.archived
  )) AS item
  FROM equipment_items i
  LEFT JOIN equipment_items support ON support.project_id=i.project_id AND support.id=i.mounted_on_equipment_id
  LEFT JOIN equipment_suppliers s ON s.project_id=i.project_id AND s.id=i.supplier_id
  JOIN equipment_components c ON c.project_id=i.project_id AND c.id=i.component_id
  WHERE i.project_id=$1`;

export async function listEquipment(
  db: Reader,
  projectId: string,
  filters: {
    category?: EquipmentCategory;
    search?: string;
    directory?: boolean;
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
    'SELECT id, name, active, own FROM equipment_suppliers WHERE project_id=$1 ORDER BY name_key',
    [projectId],
  );
  const directory = filters.directory
    ? (
        await db.query<MountOption>(
          `
    SELECT id,category,number,tag,attributes->>'description' AS description,
      mounted_on_equipment_id AS "mountedOnId",to_char(installed_date,'YYYY-MM-DD') AS "installedDate",archived
    FROM equipment_items WHERE project_id=$1 AND NOT archived ORDER BY category,number`,
          [projectId],
        )
      ).rows
    : undefined;
  return { directory, items: rows.map((row) => row.item), suppliers: suppliers.rows };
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
    SELECT version, changed_at AS "changedAt", actor_name AS "changedBy", previous AS "before", snapshot AS "after",
      CASE WHEN EXISTS(SELECT FROM equipment_import_receipts r WHERE r.project_id=v.project_id AND r.operation_id=v.operation_id)
        THEN 'Excel' ELSE 'WFC' END AS source
    FROM equipment_item_versions v
    WHERE project_id=$1 AND ($2::uuid IS NULL OR item_id=$2)
      AND ($3::text IS NULL OR snapshot->>'category'=$3 OR previous->>'category'=$3)
    ORDER BY changed_at DESC, version DESC`,
    [projectId, id ?? null, category ?? null],
  );
  return rows.map((row) => ({ ...row, changedAt: row.changedAt.toISOString() }));
}

export type Write = {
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
      'SELECT id, name, active, own FROM equipment_suppliers WHERE project_id=$1 AND id=$2',
      [projectId, id],
    )
  ).rows[0];
}

export async function saveSupplier(
  context: Write,
  input: { name: string; active?: boolean; own?: boolean },
  id?: string,
) {
  const { db, projectId, operationId, actorId, actorName } = context;
  const previous = id ? await supplierById(db, projectId, id) : null;
  if (id && !previous) throw new EquipmentError(404, 'Supplier not found.');
  const supplier: EquipmentSupplier = {
    id: previous?.id ?? randomUUID(),
    name: input.name,
    active: input.active ?? previous?.active ?? true,
    own: input.own ?? previous?.own ?? false,
  };
  if (supplier.own && !supplier.active)
    throw new EquipmentError(400, 'Our company must be active.');
  if (isDeepStrictEqual(supplier, previous)) return supplier;
  await db.query(
    `
    INSERT INTO equipment_suppliers(project_id, id, name, name_key, active,own) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(project_id, id) DO UPDATE SET name=EXCLUDED.name, name_key=EXCLUDED.name_key, active=EXCLUDED.active,own=EXCLUDED.own`,
    [
      projectId,
      supplier.id,
      supplier.name,
      equipmentKey(supplier.name),
      supplier.active,
      supplier.own,
    ],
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

export async function saveVersion(
  context: Write,
  input: EquipmentInput & { mountedOnTag?: string },
  supplierName: string,
  previous: EquipmentItem | null,
  newId?: string,
) {
  const { db, projectId, operationId, actorId, actorName } = context;
  const {
    category,
    supplierId,
    supplierName: _supplierName,
    tag,
    orderNo,
    element,
    archived = false,
    installedDate,
    installedBy,
    process,
    mountedOnId,
    mountedOnTag: _supportTag,
    clientValues,
    ...attributes
  } = input;
  const item: EquipmentItem = {
    ...input,
    archived,
    projectId,
    supplierName,
    id: previous?.id ?? newId ?? randomUUID(),
    number:
      previous?.category === category
        ? previous.number
        : await allocateNumber(db, projectId, category),
    version: previous?.version ?? 0,
  };
  if (!supplierId) delete item.supplierId;
  const points = pointsOf(process);
  if (process?.status === 'required') {
    const prior = new Map(pointsOf(previous?.process).map((p) => [p.id, p]));
    item.process = {
      status: 'required',
      points: points.map((p) => {
        const old = prior.get(p.id);
        const next = { ...p, version: old?.version ?? 0 };
        if (!isDeepStrictEqual(next, old)) next.version++;
        return next;
      }),
    };
  }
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
      element,element_key,supplier_id,attributes,archived,version,installed_by,installed_date,mounted_on_equipment_id,supplier_name)
    SELECT $1,$2,c.id,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18 FROM equipment_components c
      WHERE c.project_id=$1 AND c.tag_key=$3
    ON CONFLICT(project_id,id) DO UPDATE SET
      component_id=EXCLUDED.component_id, category=EXCLUDED.category, number=EXCLUDED.number,
      tag=EXCLUDED.tag, order_no=EXCLUDED.order_no, order_key=EXCLUDED.order_key,
      element=EXCLUDED.element, element_key=EXCLUDED.element_key, supplier_id=EXCLUDED.supplier_id,
      supplier_name=EXCLUDED.supplier_name,
      mounted_on_equipment_id=EXCLUDED.mounted_on_equipment_id,installed_by=EXCLUDED.installed_by, installed_date=EXCLUDED.installed_date, attributes=EXCLUDED.attributes, archived=EXCLUDED.archived, version=EXCLUDED.version`,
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
      { ...attributes, process: process?.status === 'required' ? { status: 'required' } : process },
      archived,
      item.version,
      installedBy ?? 'Others',
      installedDate ?? null,
      mountedOnId ?? null,
      supplierId ? null : supplierName,
    ],
  );
  if (!isDeepStrictEqual(previous?.clientValues, clientValues)) {
    await db.query('DELETE FROM equipment_field_values WHERE project_id=$1 AND item_id=$2', [
      projectId,
      item.id,
    ]);
    if (clientValues)
      await db.query(
        'INSERT INTO equipment_field_values(project_id,item_id,field_id,value) SELECT $1,$2,key::uuid,value FROM jsonb_each_text($3::jsonb)',
        [projectId, item.id, clientValues],
      );
  }
  if (!isDeepStrictEqual(item.process, previous?.process)) {
    await db.query('DELETE FROM equipment_process_points WHERE project_id=$1 AND item_id=$2', [
      projectId,
      item.id,
    ]);
    for (const [index, { id, version, installedDate: date, ...details }] of pointsOf(
      item.process,
    ).entries()) {
      await db.query(
        `INSERT INTO equipment_process_points(project_id,item_id,id,code_key,position,version,installed_date,details)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [projectId, item.id, id, equipmentKey(details.code), index, version, date ?? null, details],
      );
    }
  }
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
    correction?: boolean;
    mountDecision?: MountDecision;
    schemaVersion?: number;
  },
) {
  const { db, projectId, actorId, operationId } = context;
  const previous = options.id ? await readEquipment(db, projectId, options.id) : null;
  if (previous && options.expectedVersion !== previous.version)
    throw new EquipmentError(
      409,
      'This equipment has changed. Refresh and review the current version.',
    );
  const supplier =
    input.supplierId && !input.supplierName
      ? await supplierById(db, projectId, input.supplierId)
      : undefined;
  if (
    input.supplierId &&
    !input.supplierName &&
    (!supplier || (!supplier.active && previous?.supplierId !== supplier.id))
  )
    throw new EquipmentError(400, 'Enter a supplier name in Supplied by.');
  const supplierName = input.supplierName ?? supplier?.name;
  if (!supplierName) throw new EquipmentError(400, 'Supplied by is required.');
  if (previous?.assemblyId && (input.archived || previous.category !== input.category))
    throw new EquipmentError(409, 'Remove the item from its assembly first.');
  const process =
    input.process ?? (input.category === 'instruments' ? previous?.process : undefined);
  if (
    !options.correction &&
    pointsOf(previous?.process).some(
      (p) => p.installedDate && !pointsOf(process).some((n) => n.id === p.id),
    )
  )
    throw new EquipmentError(400, 'Confirm correction to remove a completed point.');
  // The effective date belongs to the responsibility in this version. A date
  // correction alone must not silently restart an existing assignment.
  const today = new Date().toISOString().slice(0, 10);
  const installedBy =
    input.installedBy ?? previous?.installedBy ?? (supplier?.own ? 'Us' : 'Others');
  const earliest = [today, input.installedDate, ...pointsOf(process).map((p) => p.installedDate)]
    .filter((d): d is string => !!d)
    .sort()[0];
  const effectiveFrom =
    input.effectiveFrom ??
    (previous?.installedBy === installedBy ? previous.effectiveFrom : undefined) ??
    (previous ? today : earliest);
  const oldPoints = new Map(pointsOf(previous?.process).map((p) => [p.id, p]));
  for (const point of pointsOf(process)) {
    const old = oldPoints.get(point.id);
    point.effectiveFrom ??=
      (old?.installedBy === point.installedBy ? old.effectiveFrom : undefined) ??
      (!previous
        ? effectiveFrom
        : !old && point.installedDate && point.installedDate < today
          ? point.installedDate
          : today);
  }
  const mount = await resolveMount(context, previous, input, options.mountDecision);
  const config = await columns(db, projectId, input.category);
  if (options.schemaVersion !== undefined && config.version !== options.schemaVersion)
    throw new EquipmentError(409, 'Client columns changed. Refresh first.');
  if (
    previous?.clientValues &&
    previous.category !== input.category &&
    input.clientValues === undefined
  )
    throw new EquipmentError(400, 'Map the client values before changing category.');
  const clientValues = mergeValues(
    config.fields,
    input.clientValues,
    previous?.category === input.category ? previous : null,
  );
  const candidate = {
    ...(previous?.assemblyEffective ? { assemblyEffective: previous.assemblyEffective } : {}),
    ...(previous?.assemblyId
      ? { assemblyId: previous.assemblyId, assemblyCode: previous.assemblyCode }
      : {}),
    ...input,
    ...mount,
    clientValues,
    installedBy,
    effectiveFrom,
    installedDate:
      input.installedDate === undefined ? previous?.installedDate : input.installedDate,
    process,
    supplierId: supplier?.id,
    archived: input.archived ?? previous?.archived ?? false,
  };
  if (!candidate.clientValues) delete candidate.clientValues;
  if (!candidate.mountedOnId) delete candidate.mountedOnId;
  if (!candidate.installedDate) delete candidate.installedDate;
  if (!candidate.process) delete candidate.process;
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
  if (!confirmed.length) return saveVersion(context, candidate, supplierName, previous);

  const codes = new Map(confirmed.map((row) => [row.id, row.element]));
  const items: EquipmentItem[] = [];
  for (const peer of peers) {
    const element = codes.get(peer.id)!;
    const { id, projectId: _project, number, version, supplierName, ...fields } = peer;
    items.push(await saveVersion(context, { ...fields, element }, supplierName, peer));
  }
  candidate.element = codes.get(null)!;
  const item = await saveVersion(context, candidate, supplierName, previous);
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

export async function saveAssembly(context: Write, input: AssemblyRequest) {
  const { db, projectId, operationId } = context;
  const { category, code, effective, members, reviewed } = input;
  const { items } = await listEquipment(db, projectId, { category });
  let plan;
  try {
    plan = planAssembly(items, code, members);
  } catch (e) {
    throw new EquipmentError(400, (e as Error).message);
  }
  const { affected, after } = plan;
  const versions = new Map(reviewed.map((r) => [r.id, r.version]));
  if (affected.length !== reviewed.length || affected.some((i) => versions.get(i.id) !== i.version))
    throw new EquipmentError(409, 'Membership changed. Refresh and review all affected items.');
  if (
    affected.some((i) => i.assemblyEffective && effective < i.assemblyEffective) ||
    (await db.query('SELECT $1::date>CURRENT_DATE AS future', [effective])).rows[0].future
  )
    throw new EquipmentError(400, 'Use a date from the latest membership change through today.');
  const target = members.length
    ? (
        await db.query(
          `INSERT INTO equipment_assemblies(project_id,id,category,code,code_key)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(project_id,category,code_key) DO UPDATE SET code=equipment_assemblies.code RETURNING id,code`,
          [projectId, randomUUID(), category, code, equipmentKey(code)],
        )
      ).rows[0]
    : null;
  const changed = [];
  for (const [index, row] of after.entries()) {
    const previous = affected[index];
    if (row.assemblyId === previous.assemblyId) continue;
    await db.query(
      'UPDATE equipment_assembly_members SET valid_until=$3 WHERE project_id=$1 AND item_id=$2 AND valid_until IS NULL',
      [projectId, row.id, effective],
    );
    const { id, projectId: _project, number, version, supplierName, ...fields } = row;
    if (row.assemblyId) {
      fields.assemblyId = target.id;
      fields.assemblyCode = target.code;
      await db.query(
        `INSERT INTO equipment_assembly_members(project_id,item_id,assembly_id,valid_from,operation_id) VALUES($1,$2,$3,$4,$5)`,
        [projectId, id, target.id, effective, operationId],
      );
    } else {
      delete fields.assemblyId;
      delete fields.assemblyCode;
    }
    fields.assemblyEffective = effective;
    changed.push(await saveVersion(context, fields, supplierName, previous));
  }
  return changed;
}

// beginEquipmentWrite serializes all graph changes on the same project, including
// two concurrent writes to different rows which together would close a cycle.
async function resolveMount(
  context: Write,
  previous: EquipmentItem | null,
  input: EquipmentInput,
  decision?: MountDecision,
) {
  const { db, projectId } = context;
  const id =
    input.mountedOnId === undefined ? previous?.mountedOnId : input.mountedOnId?.toLowerCase();
  const changed = (previous?.mountedOnId ?? null) !== (id ?? null);
  const installedDate =
    input.installedDate === undefined ? previous?.installedDate : input.installedDate;
  if (changed && previous?.installedDate) {
    const valid =
      decision === 'keep'
        ? installedDate === previous.installedDate
        : decision === 'clear'
          ? installedDate === null
          : decision === 'correct' && !!installedDate && installedDate !== previous.installedDate;
    if (!valid)
      throw new EquipmentError(
        400,
        'Confirm whether to keep, correct or clear the installation date.',
      );
  }
  if (previous && input.archived && !previous.archived) {
    const links = await db.query(
      'SELECT 1 FROM equipment_items WHERE project_id=$1 AND mounted_on_equipment_id=$2 AND NOT archived LIMIT 1',
      [projectId, previous.id],
    );
    if (links.rowCount)
      throw new EquipmentError(
        409,
        'Reassign or detach active equipment before archiving this support.',
      );
  }
  if (!id) return {};
  if (!changed && !previous?.archived)
    return { mountedOnId: id, mountedOnTag: previous?.mountedOnTag };
  const { rows } = await db.query(
    `WITH RECURSIVE chain AS (
   SELECT id,mounted_on_equipment_id,tag,archived FROM equipment_items WHERE project_id=$1 AND id=$2
   UNION
   SELECT i.id,i.mounted_on_equipment_id,i.tag,i.archived FROM equipment_items i
     JOIN chain c ON i.id=c.mounted_on_equipment_id WHERE i.project_id=$1
 ) SELECT tag,archived,EXISTS(SELECT FROM chain WHERE id=$3::uuid) AS cycle FROM chain WHERE id=$2`,
    [projectId, id, previous?.id ?? null],
  );
  if (!rows.length || rows[0].archived)
    throw new EquipmentError(400, 'Choose an active support in this project.');
  if (rows[0].cycle) throw new EquipmentError(400, 'Mounted on cannot create a cycle.');
  return { mountedOnId: id, mountedOnTag: rows[0].tag as string };
}

export async function assignRack(context: Write, input: RackAssignment) {
  const { db, projectId } = context;
  const rack = await readEquipment(db, projectId, input.rackId);
  if (!isRack(rack) || rack.archived || rack.version !== input.version)
    throw new EquipmentError(409, 'Refresh and select an active Instrument Rack.');
  const saved: EquipmentItem[] = [];
  for (const change of input.changes) {
    const item = await readEquipment(db, projectId, change.id);
    if (
      item.category !== 'instruments' ||
      item.archived ||
      item.version !== change.version ||
      change.attach === (item.mountedOnId === rack.id)
    )
      throw new EquipmentError(409, 'Refresh and review the selected instruments.');
    if (!item.installedDate && change.installedDate)
      throw new EquipmentError(400, 'Assignment cannot install an instrument.');
    const {
      id,
      projectId: _project,
      number,
      version,
      supplierName,
      mountedOnTag: _tag,
      ...fields
    } = item;
    const next: EquipmentInput = {
      ...fields,
      mountedOnId: change.attach ? rack.id : null,
      installedDate: change.installedDate === undefined ? item.installedDate : change.installedDate,
    };
    const mount = await resolveMount(context, item, next, change.decision);
    if (!next.installedDate) delete next.installedDate;
    if (!next.mountedOnId) delete next.mountedOnId;
    saved.push(await saveVersion(context, { ...next, ...mount }, supplierName, item));
  }
  return saved;
}
