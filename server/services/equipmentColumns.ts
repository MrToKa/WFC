import type { PoolClient } from 'pg';
import { isDeepStrictEqual } from 'node:util';
import {
  equipmentKey,
  type EquipmentCategory,
  type EquipmentItem,
} from '../../shared/equipment.js';
import {
  headers,
  validateValue,
  type ClientField,
  type ColumnConfig,
} from '../../shared/equipmentExcel.js';
import type { Write } from './equipmentService.js';
import { EquipmentError } from './equipmentError.js';

type Reader = Pick<PoolClient, 'query'>;
export async function columns(
  db: Reader,
  project: string,
  category: EquipmentCategory,
  details = false,
): Promise<ColumnConfig> {
  const { rows } = await db.query<{
    version: number;
    fields: ClientField[];
    actor: string;
    at: string;
  }>(
    `SELECT version,fields,actor_name AS actor,changed_at AS at FROM equipment_field_definitions WHERE project_id=$1 AND category=$2 ORDER BY version DESC ${details ? '' : 'LIMIT 1'}`,
    [project, category],
  );
  const config: ColumnConfig = { version: rows[0]?.version ?? 0, fields: rows[0]?.fields ?? [] };
  if (details) {
    config.history = rows;
    config.counts = Object.fromEntries(
      (
        await db.query(
          `SELECT v.field_id,count(*)::int AS n FROM equipment_field_values v JOIN equipment_items i ON i.project_id=v.project_id AND i.id=v.item_id WHERE v.project_id=$1 AND i.category=$2 GROUP BY v.field_id`,
          [project, category],
        )
      ).rows.map((r) => [r.field_id, r.n]),
    );
  }
  return config;
}
export async function saveColumns(
  ctx: Write,
  input: { category: EquipmentCategory; version: number; fields: ClientField[] },
) {
  const { db, projectId, actorId, actorName } = ctx;
  const { category, fields, version } = input;
  const current = await columns(db, projectId, category);
  if (current.version !== version)
    throw new EquipmentError(409, 'Client columns changed. Refresh before editing.');
  const names = new Set(
    [
      ...Object.values(headers(category)),
      'Process',
      'Status',
      'Membership date',
      'Client columns',
      ...(category === 'buttons' ? ['Controlled equipment tag'] : []),
      ...(category === 'panels' ? ['Supply type'] : []),
    ].map(equipmentKey),
  );
  const ids = new Set(fields.map((f) => f.id));
  if (ids.size !== fields.length || current.fields.some((f) => !ids.has(f.id)))
    throw new EquipmentError(400, 'Keep each existing column once. Archive to hide it.');
  for (const field of fields) {
    const key = equipmentKey(field.name);
    if (names.has(key))
      throw new EquipmentError(400, 'Duplicate or reserved column: ' + field.name);
    names.add(key);
    const old = current.fields.find((f) => f.id === field.id);
    if (old && old.type !== field.type) {
      const { rows } = await db.query(
        `SELECT v.value FROM equipment_field_values v JOIN equipment_items i ON i.project_id=v.project_id AND i.id=v.item_id WHERE v.project_id=$1 AND v.field_id=$2 AND i.category=$3`,
        [projectId, field.id, category],
      );
      try {
        for (const r of rows) validateValue(field, r.value);
      } catch (e) {
        throw new EquipmentError(400, (e as Error).message);
      }
    }
  }
  if (!isDeepStrictEqual(fields, current.fields))
    await db.query(
      `INSERT INTO equipment_field_definitions(project_id,category,version,fields,actor_id,actor_name) VALUES($1,$2,$3,$4,$5,$6)`,
      [projectId, category, version + 1, JSON.stringify(fields), actorId, actorName],
    );
  return columns(db, projectId, category, true);
}
export function mergeValues(
  fields: ClientField[],
  values: Record<string, string> | undefined,
  previous?: EquipmentItem | null,
) {
  const result = { ...previous?.clientValues };
  for (const [id, value] of Object.entries(values ?? {})) {
    const field = fields.find((f) => f.id === id);
    if (!field || (!field.active && result[id] !== value))
      throw new EquipmentError(400, 'Unknown or archived client column. Refresh the list.');
    try {
      validateValue(field, value);
    } catch (e) {
      throw new EquipmentError(400, (e as Error).message);
    }
    if (value) result[id] = value;
    else delete result[id];
  }
  return Object.keys(result).length ? result : undefined;
}
