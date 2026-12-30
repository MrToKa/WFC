import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  Assignment,
  DocumentChoice,
  EquipmentDocument,
  Source,
} from '../../shared/equipmentDocuments.js';
import { EquipmentError, type Write } from './equipmentService.js';
type Reader = Pick<PoolClient, 'query'>;
type Upload = Omit<DocumentChoice, 'upload'> & { object_key: string; content_type: string | null };
const token = (row: Upload) =>
  createHash('sha256')
    .update(JSON.stringify([row.id, row.object_key, row.number, row.current]))
    .digest('hex');
const conflict = () =>
  new EquipmentError(409, 'Equipment or file changed. Refresh and review the selection again.');
function tables(source: Source) {
  return source === 'Documents'
    ? { files: 'template_files', versions: 'template_file_versions', fk: 'template_id' }
    : { files: 'project_files', versions: 'project_file_versions', fk: 'project_file_id' };
}
// Both libraries move the previous object key into their history on replacement.
// It remains stable even when the file is renamed or regenerated.
async function uploads(db: Reader, p: string, source: Source, ids?: string[]) {
  const { files, versions, fk } = tables(source);
  return (
    await db.query<Upload>(
      `WITH selected AS (SELECT * FROM ${files} WHERE ${source === 'Files' ? 'project_id=$1' : '$1::uuid IS NOT NULL'} AND ($2::uuid[] IS NULL OR id=ANY($2)))
 SELECT f.id,f.file_name AS name,f.object_key,f.content_type,true AS current,
  1+coalesce((SELECT max(v.version_number) FROM ${versions} v WHERE v.${fk}=f.id),0) AS number FROM selected f
 UNION ALL SELECT f.id,v.file_name,v.object_key,v.content_type,false,v.version_number FROM selected f JOIN ${versions} v ON v.${fk}=f.id
 ORDER BY name,id,number DESC`,
      [p, ids ?? null],
    )
  ).rows;
}
export async function catalog(db: Reader, p: string, source: Source): Promise<DocumentChoice[]> {
  return (await uploads(db, p, source)).map((r) => ({
    id: r.id,
    name: r.name,
    current: r.current,
    number: r.number,
    upload: token(r),
  }));
}
export async function assign(ctx: Write, input: Assignment) {
  const { db, projectId: p } = ctx;
  const ids = input.targets.map((t) => t.id);
  const targets = await db.query(
    `SELECT id,version FROM equipment_items WHERE project_id=$1 AND NOT archived AND
 CASE WHEN $3::uuid IS NULL THEN id=ANY($2::uuid[]) ELSE component_id=(SELECT component_id FROM equipment_items WHERE project_id=$1 AND id=$3 AND NOT archived) END FOR SHARE`,
    [p, ids, input.componentOf ?? null],
  );
  const versions = new Map(targets.rows.map((r) => [r.id, r.version]));
  if (
    versions.size !== ids.length ||
    new Set(ids).size !== ids.length ||
    input.targets.some((t) => versions.get(t.id) !== t.version)
  )
    throw conflict();
  const { files, fk } = tables(input.source);
  const fileIds = input.files.map((f) => f.id);
  // Use the same lock order as replacement and removal. Read versions after waiting.
  const locked = await db.query(
    `SELECT id FROM ${files} WHERE id=ANY($1::uuid[]) ${input.source === 'Files' ? 'AND project_id=$2' : ''} ORDER BY id FOR SHARE`,
    input.source === 'Files' ? [fileIds, p] : [fileIds],
  );
  if (locked.rows.length !== fileIds.length) throw new EquipmentError(404, 'File not available.');
  const choices = await uploads(db, p, input.source, fileIds);
  for (const file of input.files) {
    const choice = choices.find((r) => r.id === file.id && token(r) === file.upload);
    if (!choice || (!choice.current && file.mode === 'Latest')) throw conflict();
    await db.query(
      `WITH added AS (
 INSERT INTO equipment_documents(id,project_id,item_id,${fk},fixed_key,document_type,sheet,revision,note,operation_id,actor_id)
 SELECT gen_random_uuid(),$1,item,$2,$3,$4,$5,$6,$7,$8,$9 FROM unnest($10::uuid[]) item RETURNING *)
 INSERT INTO equipment_document_changes(project_id,operation_id,actor_id,action,assignment)
 SELECT project_id,operation_id,actor_id,'assign',to_jsonb(added) FROM added`,
      [
        p,
        file.id,
        file.mode === 'Latest' ? null : choice.object_key,
        input.type,
        input.sheet,
        input.revision,
        input.note,
        ctx.operationId,
        ctx.actorId,
        ids,
      ],
    );
  }
  return { assigned: ids.length * fileIds.length };
}
export async function unassign(ctx: Write, item: string, id: string) {
  const result = await ctx.db.query(
    `WITH removed AS (DELETE FROM equipment_documents WHERE project_id=$1 AND item_id=$2 AND id=$3 RETURNING *)
 INSERT INTO equipment_document_changes(project_id,operation_id,actor_id,action,assignment) SELECT project_id,$4,$5,'unassign',to_jsonb(removed) FROM removed`,
    [ctx.projectId, item, id, ctx.operationId, ctx.actorId],
  );
  if (!result.rowCount) throw new EquipmentError(404, 'Assignment not found.');
  return { removed: true };
}
export async function assigned(db: Reader, p: string, item: string, id?: string) {
  const links = (
    await db.query(
      `SELECT * FROM equipment_documents WHERE project_id=$1 AND item_id=$2 AND ($3::uuid IS NULL OR id=$3) ORDER BY assigned_at,id`,
      [p, item, id ?? null],
    )
  ).rows;
  const result: { document: EquipmentDocument; upload: Upload }[] = [];
  for (const source of ['Documents', 'Files'] as const) {
    const { fk } = tables(source);
    const selected = links.filter((l) => l[fk]);
    if (!selected.length) continue;
    const choices = await uploads(
      db,
      p,
      source,
      selected.map((l) => l[fk]),
    );
    for (const l of selected) {
      const upload = choices.find(
        (r) => r.id === l[fk] && (l.fixed_key === null ? r.current : r.object_key === l.fixed_key),
      );
      if (!upload) throw new EquipmentError(404, 'Assigned version unavailable.');
      result.push({
        document: {
          id: l.id,
          source,
          name: upload.name,
          number: upload.number,
          current: upload.current,
          mode: l.fixed_key === null ? 'Latest' : 'Fixed version',
          type: l.document_type,
          revision: l.revision,
          sheet: l.sheet,
          note: l.note,
        },
        upload,
      });
    }
  }
  return result;
}

// Commit the guarded metadata removal before touching object storage.
export async function removeLibraryFile(
  db: PoolClient,
  source: Source,
  id: string,
  version?: string,
  project?: string,
  uploader?: string,
) {
  const { files, versions, fk } = tables(source);
  if (source === 'Documents') {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('wfc:project-snapshot-images'))");
  }
  const row = (
    await db.query(
      `SELECT object_key,uploaded_by FROM ${files} WHERE id=$1 ${source === 'Files' ? 'AND project_id=$2' : ''} FOR UPDATE`,
      source === 'Files' ? [id, project] : [id],
    )
  ).rows[0];
  if (!row) throw new EquipmentError(404, 'File not found.');
  if (uploader && row.uploaded_by !== uploader)
    throw new EquipmentError(403, 'Only the uploader or an editor can delete this file.');
  const history = await db.query(
    `SELECT object_key FROM ${versions} WHERE ${fk}=$1 AND ($2::uuid IS NULL OR id=$2) FOR UPDATE`,
    [id, version ?? null],
  );
  if (version && !history.rowCount) throw new EquipmentError(404, 'File version not found.');
  const keys = history.rows.map((r) => String(r.object_key));
  if (!version) keys.push(row.object_key);
  const used = await db.query(
    `SELECT 1 FROM equipment_documents WHERE ${fk}=$1 AND ($2::text IS NULL OR fixed_key=$2) LIMIT 1`,
    [id, version ? keys[0] : null],
  );
  if (used.rowCount)
    throw new EquipmentError(
      409,
      'This file is assigned to equipment. Unassign it before deleting.',
    );
  if (source === 'Documents') {
    const linked = await db.query(
      `SELECT 1 FROM trays WHERE material_snapshot->>'imageObjectKey' = ANY($1::text[])
       UNION ALL
       SELECT 1 FROM project_support_distances WHERE support_snapshot->>'imageObjectKey' = ANY($1::text[])
       LIMIT 1`,
      [keys],
    );
    if (linked.rowCount) throw new EquipmentError(409, 'This image is used by a project tray or support.');
  }
  if (version) await db.query(`DELETE FROM ${versions} WHERE ${fk}=$1 AND id=$2`, [id, version]);
  else await db.query(`DELETE FROM ${files} WHERE id=$1`, [id]);
  return keys;
}
