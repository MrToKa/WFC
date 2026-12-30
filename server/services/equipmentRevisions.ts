import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { equipmentKey } from '../../shared/equipment.js';
import {
  revisionTab,
  type Revision,
  type RevisionInput,
  type Snapshot,
  type RevisionPreview,
} from '../../shared/equipmentRevisions.js';
import { columns } from './equipmentColumns.js';
import { EquipmentError, listEquipment, type Write } from './equipmentService.js';
type Reader = Pick<PoolClient, 'query'>;
export async function revisions(db: Reader, project: string, category: string) {
  const { rows } = await db.query<{ metadata: Revision }>(
    'SELECT metadata FROM equipment_list_revisions WHERE project_id=$1 AND category=$2 ORDER BY sequence DESC',
    [project, category],
  );
  return rows.map((r) => r.metadata);
}
export async function snapshot(
  db: Reader,
  project: string,
  category: string,
  id: string,
): Promise<Snapshot & { revision: Revision }> {
  const { rows } = await db.query(
    `SELECT config,archived,metadata AS revision FROM equipment_list_revisions WHERE project_id=$1 AND category=$2 AND id=$3`,
    [project, category, id],
  );
  if (!rows.length) throw new EquipmentError(404, 'List revision not found.');
  const entries = await db.query(
    "SELECT snapshot FROM equipment_list_revision_items WHERE project_id=$1 AND revision_id=$2 ORDER BY (snapshot->>'number')::int",
    [project, id],
  );
  return { ...rows[0], items: entries.rows.map((r) => r.snapshot) };
}
export async function previewRevision(ctx: Write, tab: string): Promise<RevisionPreview> {
  const category = revisionTab.parse(tab);
  const { db, projectId, actorId } = ctx;
  const [latest] = await revisions(db, projectId, category);
  const { items } = await listEquipment(db, projectId, { category });
  const archived = (
    await db.query(
      'SELECT id FROM equipment_items WHERE project_id=$1 AND category=$2 AND archived ORDER BY id',
      [projectId, category],
    )
  ).rows.map((r) => r.id);
  const current = { items, archived, config: await columns(db, projectId, category) };
  const token = createHash('sha256')
    .update(JSON.stringify([projectId, actorId, category, latest?.id, current]))
    .digest('hex');
  return {
    current,
    latest,
    token,
    previous: latest ? await snapshot(db, projectId, category, latest.id) : undefined,
  };
}
export async function publish(
  ctx: Write,
  tab: string,
  input: RevisionInput,
  token: string,
  imported = false,
) {
  const category = revisionTab.parse(tab);
  const { db, projectId, actorId, actorName, operationId: id } = ctx;
  const prior = await db.query(
    'SELECT metadata,category FROM equipment_list_revisions WHERE project_id=$1 AND actor_id=$2 AND token=$3',
    [projectId, actorId, token],
  );
  if (prior.rows.length) {
    const saved: Revision = prior.rows[0].metadata;
    if (
      imported ||
      category !== prior.rows[0].category ||
      saved.code !== input.code ||
      saved.date !== input.date ||
      saved.comment !== input.comment ||
      saved.fileId !== input.fileId
    )
      throw new EquipmentError(409, 'This preview was already published. Preview again.');
    return saved;
  }
  const { current, token: expected } = await previewRevision(ctx, category);
  if (!imported && token !== expected)
    throw new EquipmentError(
      409,
      'List or latest revision changed. Review the updated comparison.',
    );
  let fileName;
  if (input.fileId) {
    const file = await db.query(
      'SELECT file_name FROM project_files WHERE project_id=$1 AND id=$2 FOR SHARE',
      [projectId, input.fileId],
    );
    if (!file.rows.length) throw new EquipmentError(400, 'Choose a source file from this project.');
    fileName = file.rows[0].file_name;
  }
  const metadata: Revision = {
    ...input,
    fileName,
    id,
    actor: actorName,
    at: new Date().toISOString(),
    count: current.items.length,
  };
  const saved = await db.query(
    `INSERT INTO equipment_list_revisions(project_id,id,category,code_key,metadata,config,archived,actor_id,token)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(project_id,category,code_key) DO NOTHING`,
    [
      projectId,
      id,
      category,
      equipmentKey(input.code),
      metadata,
      current.config,
      current.archived,
      actorId,
      token,
    ],
  );
  if (!saved.rowCount) throw new EquipmentError(409, 'Revision code already exists in this list.');
  await db.query(
    `INSERT INTO equipment_list_revision_items(project_id,revision_id,item_id,version,snapshot)
 SELECT $1,$2,(item->>'id')::uuid,(item->>'version')::int,item FROM jsonb_array_elements($3::jsonb) item`,
    [projectId, id, JSON.stringify(current.items)],
  );
  return metadata;
}
