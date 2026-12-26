import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  equipmentKey as key,
  parseEquipmentInput,
  pointsOf,
  type EquipmentCategory,
  type EquipmentItem,
  type Process,
} from '../../shared/equipment.js';
import {
  headers,
  type ImportOptions,
  type ImportReview,
  type ReviewRow,
  type ReviewChoice,
} from '../../shared/equipmentExcel.js';
import { previewRevision, publish, revisions } from './equipmentRevisions.js';
import { revisionTab } from '../../shared/equipmentRevisions.js';
import { installationProgress } from '../../shared/equipmentProgress.js';
import { readBook, type SheetRow } from './equipmentWorkbook.js';
import { columns, mergeValues } from './equipmentColumns.js';
import { EquipmentError, listEquipment, saveVersion, type Write } from './equipmentService.js';

type Entry = {
  review: ReviewRow;
  old?: EquipmentItem;
  item: EquipmentItem;
  values: Record<string, string>;
  confirmed?: boolean;
};
const pair = (i: EquipmentItem) => JSON.stringify([key(i.tag), key(i.orderNo)]);
const label = (i: EquipmentItem) =>
  [i.category, i.number ? '#' + i.number : 'new', i.tag, i.orderNo, i.element, i.description]
    .filter(Boolean)
    .join(' · ');
function indexBy(items: EquipmentItem[], getKey: (item: EquipmentItem) => string) {
  const groups = new Map<string, EquipmentItem[]>();
  for (const item of items) {
    const k = getKey(item);
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return groups;
}
function fail(row: ReviewRow, message: string) {
  row.status = 'Errors';
  row.changes.push(message);
}
function choose(opts: ImportOptions, row: ReviewRow, c: ReviewChoice) {
  row.choices.push(c);
  const value = opts.choices[c.key]?.trim();
  if (
    value &&
    (!c.options || c.options.some(([id]) => id === value)) &&
    (c.type !== 'check' || value === 'yes')
  )
    return value;
  if (row.status !== 'Errors') row.status = 'Needs review';
}
function processRows(
  rows: SheetRow[] | undefined,
  v: Record<string, string>,
  old: EquipmentItem | undefined,
  installer: string,
  effective: string,
  today: string,
  override?: string,
): Process | undefined {
  const previous = pointsOf(old?.process);
  if (!v.count && !rows?.length) return old?.process;
  if (!v.count || !/^\d+$/.test(v.count))
    throw Error('Process connection count: enter a whole number.');
  const count = Number(v.count);
  if (!rows && previous.length === count && count > 0) return old?.process;
  if (count !== (rows?.length ?? 0))
    throw Error('Process connection count does not match Process connections.');
  if (!count)
    return {
      status: 'na',
      reason: v.reason ?? (old?.process?.status === 'na' ? old.process.reason : ''),
    };
  return {
    status: 'required',
    points: rows!.map(({ values: p, row, errors }) => {
      if (errors.length || !p.code)
        throw Error(
          'Process connections ' + row + ': ' + (errors.join(', ') || 'Point code required'),
        );
      const prior = previous.find((point) =>
        p.id ? point.id === p.id : key(point.code) === key(p.code),
      );
      if (p.id && !prior)
        throw Error('Process connections ' + row + ': unknown Point ID for this instrument.');
      return {
        ...prior,
        id: prior?.id ?? randomUUID(),
        code: p.code,
        ...Object.fromEntries(
          ['tag', 'description', 'pid', 'note', 'installedDate']
            .filter((k) => p[k])
            .map((k) => [k, p[k]]),
        ),
        installedBy: p.installedBy ?? prior?.installedBy ?? installer,
        effectiveFrom:
          p.effectiveFrom ??
          (prior && (!p.installedBy || prior.installedBy === p.installedBy)
            ? prior.effectiveFrom
            : undefined) ??
          override ??
          (!old
            ? effective
            : !prior && p.installedDate && p.installedDate < today
              ? p.installedDate
              : today),
      };
    }),
  };
}

// Resolve every reference before writing. Parents must precede newly mounted
// children, even when the spreadsheet lists the children first.
function ordered(entries: Entry[], items: Map<string, EquipmentItem>) {
  const result: Entry[] = [];
  const done = new Set<string>();
  const changed = new Map(entries.map((e) => [e.item.id, e]));
  for (const entry of entries) {
    const path = new Set<string>();
    let node: EquipmentItem | undefined = entry.item;
    while (node && !done.has(node.id)) {
      if (path.has(node.id)) {
        fail(entry.review, 'Mounted on: cycle in the resulting project.');
        break;
      }
      path.add(node.id);
      node = node.mountedOnId ? items.get(node.mountedOnId) : undefined;
    }
    for (const id of [...path].reverse()) {
      done.add(id);
      const e = changed.get(id);
      if (e) result.push(e);
    }
  }
  return result;
}
function describe(entry: Entry, names: Record<string, string>) {
  const { old, item, review } = entry;
  if (!old) review.changes.push(label(item));
  for (const k of Object.keys({ ...old, ...item }) as (keyof EquipmentItem)[]) {
    if (
      [
        'id',
        'version',
        'number',
        'projectId',
        'supplierId',
        'assemblyId',
        'clientValues',
        'process',
        'archived',
        'category',
      ].includes(k)
    )
      continue;
    if (old?.[k] !== item[k])
      review.changes.push((names[k] ?? k) + ': ' + (old?.[k] ?? '—') + ' → ' + (item[k] ?? '—'));
  }
  for (const [id, value] of Object.entries(item.clientValues ?? {}))
    if (old?.clientValues?.[id] !== value)
      review.changes.push(names[id] + ': ' + (old?.clientValues?.[id] ?? '—') + ' → ' + value);
  const points = (p?: Process) =>
    p?.status === 'na'
      ? 'N/A ' + p.reason
      : pointsOf(p)
          .map((t) =>
            [
              t.code,
              t.tag,
              t.description,
              t.installedBy,
              t.installedDate,
              t.pid,
              t.note,
              t.effectiveFrom,
            ]
              .filter(Boolean)
              .join(' · '),
          )
          .join(', ') || 'To clarify';
  if (!isDeepStrictEqual(old?.process, item.process))
    review.changes.push(
      'Process connections: ' + points(old?.process) + ' → ' + points(item.process),
    );
  if (review.status === 'Updated' && isDeepStrictEqual(item, old)) review.status = 'Unchanged';
}

export async function importEquipment(
  ctx: Write,
  category: EquipmentCategory,
  buffer: Buffer,
  options: ImportOptions,
  commitToken?: string,
): Promise<ImportReview> {
  const { db, projectId, actorId, operationId } = ctx;
  const requestId = createHash('sha256')
    .update(buffer)
    .update(JSON.stringify([category, options]))
    .digest('hex');
  if (commitToken) {
    const receipt = await db.query(
      'SELECT result FROM equipment_import_receipts WHERE project_id=$1 AND actor_id=$2 AND token=$3',
      [projectId, actorId, commitToken],
    );
    if (receipt.rows.length) {
      const prior = receipt.rows[0].result;
      if (prior.requestId !== requestId)
        throw new EquipmentError(409, 'This receipt belongs to a different workbook or review.');
      return prior.review;
    }
  }
  const latest = options.revision
    ? (await revisions(db, projectId, revisionTab.parse(category)))[0]
    : undefined;
  const config = await columns(db, projectId, category, true);
  const { items, suppliers } = await listEquipment(db, projectId, {});
  const today = new Date().toISOString().slice(0, 10);
  const token = createHash('sha256')
    .update(requestId)
    .update(
      JSON.stringify([
        projectId,
        actorId,
        category,
        config.version,
        latest?.id,
        items.map((i) => [i.id, i.version]),
        suppliers,
        options,
        today,
      ]),
    )
    .digest('hex');
  if (commitToken && commitToken !== token)
    throw new EquipmentError(409, 'Project, file or review changed. Preview again.');
  const book = await readBook(buffer, projectId, category, config);
  if (!book.rows.length) throw new EquipmentError(400, 'No equipment rows found.');
  const result: ImportReview = { rows: [], messages: book.messages };
  const entries: Entry[] = [];
  const names = headers(category);
  for (const f of config.fields) names[f.id] = f.name;
  const byId = new Map(items.map((item) => [item.id, item]));
  const byTag = indexBy(items, (i) => key(i.tag));
  const used = new Set<string>();
  const refs = new Map<string, SheetRow[]>();
  const pointsByRow = new Map<number, SheetRow[]>();
  for (const row of book.rows) {
    for (const ref of new Set([row.values.ref, row.values.id].filter(Boolean))) {
      const matches = refs.get(ref) ?? [];
      matches.push(row);
      refs.set(ref, matches);
    }
  }
  for (const point of book.points ?? []) {
    const p = point.values;
    const ref = refs.get(p.ref || p.parent);
    if (ref?.length !== 1 || (p.parent && ref[0].values.id !== p.parent)) {
      result.rows.push({
        row: point.row,
        tag: 'Process connections',
        status: 'Errors',
        changes: ['Instrument ref or Equipment ID is missing, ambiguous or inconsistent.'],
        choices: [],
      });
      continue;
    }
    const list = pointsByRow.get(ref[0].row) ?? [];
    list.push(point);
    pointsByRow.set(ref[0].row, list);
  }
  for (const { row, values: v, errors, numberCell } of book.rows) {
    const review: ReviewRow = { row, tag: v.tag ?? '', status: 'New', changes: [], choices: [] };
    result.rows.push(review);
    try {
      if (errors.length) throw Error(errors.join(', '));
      if (!v.tag || !v.orderNo) throw Error('Tag and Order No. are required.');
      if (v.ref && refs.get(v.ref)?.length !== 1) throw Error('Instrument ref must be unique.');
      const same = byTag.get(key(v.tag)) ?? [];
      let old: EquipmentItem | undefined;
      if (v.id) {
        old = byId.get(v.id);
        if (!old || old.category !== category)
          throw Error('Equipment ID is not active in this project and category.');
        if (String(old.version) !== v.version) throw Error('Record version is missing or stale.');
      } else {
        if (v.version) throw Error('Record version requires Equipment ID.');
        const matches = same.filter(
          (i) =>
            key(i.orderNo) === key(v.orderNo) &&
            (!v.element || key(i.element ?? '') === key(v.element)),
        );
        if (matches.length === 1 && matches[0].category === category) old = matches[0];
        else if (same.length) {
          const selected = choose(options, review, {
            key: 'target' + row,
            label: 'Existing tag · update or add',
            options: [
              ['new', 'New element'],
              ...same
                .filter((i) => i.category === category)
                .map((i): [string, string] => [i.id, label(i)]),
            ],
          });
          if (!selected) continue;
          old = same.find((i) => i.id === selected);
        }
      }
      if (v.number && v.number !== String(old?.number ?? ''))
        throw Error(
          old
            ? `Cell ${numberCell}: No. ${v.number} does not match the selected equipment (expected ${old.number}). Use the original exported No.`
            : `Cell ${numberCell}: Clear No. (${v.number}) for new equipment. Leave No., Equipment ID and Record version blank.`,
        );
      if (old && used.has(old.id)) throw Error('Duplicate row for the same Equipment ID.');
      if (old) {
        used.add(old.id);
        review.status = 'Updated';
        review.id = old.id;
      }
      const fallback = options.supplierId
        ? suppliers.find((s) => s.id === options.supplierId && s.active)
        : undefined;
      const supplierName =
        v.supplierName?.trim() || old?.supplierName || options.supplierName || fallback?.name;
      if (!supplierName)
        throw Error('Enter text in Supplied by or provide a default during review.');
      const installer = v.installedBy?.trim() || old?.installedBy || 'Others';
      const pointRows = pointsByRow.get(row);
      const effective =
        v.effectiveFrom ??
        options.effectiveFrom ??
        (old && old.installedBy !== installer ? today : old?.effectiveFrom) ??
        [today, v.installedDate, ...(pointRows ?? []).map((p) => p.values.installedDate)]
          .filter(Boolean)
          .sort()[0];
      const process =
        category === 'instruments'
          ? processRows(
              book.points ? (pointRows ?? []) : undefined,
              v,
              old,
              installer,
              effective,
              today,
              options.effectiveFrom,
            )
          : undefined;
      if (
        pointsOf(old?.process).some(
          (p) => p.installedDate && !pointsOf(process).some((n) => n.id === p.id),
        )
      )
        choose(options, review, {
          key: 'remove' + row,
          type: 'check',
          label: 'Confirm removal of completed points',
        });
      const clientValues = mergeValues(
        config.fields,
        Object.fromEntries(config.fields.filter((f) => v[f.id]).map((f) => [f.id, v[f.id]])),
        old,
      );
      const data = parseEquipmentInput({
        ...old,
        ...v,
        category,
        process,
        supplierId: old?.supplierName === supplierName ? old.supplierId : undefined,
        supplierName,
        installedBy: installer,
        effectiveFrom: effective,
        clientValues,
      });
      const item: EquipmentItem = {
        ...old,
        ...data,
        projectId,
        id: old?.id ?? randomUUID(),
        number: old?.number ?? 0,
        version: old?.version ?? 0,
        archived: false,
        supplierName,
      };
      if (!data.supplierId) delete item.supplierId;
      if (v.assemblyCode && (v.assemblyCode.length > 500 || v.assemblyCode.includes('\0')))
        throw Error('Invalid Assembly code.');
      if (v.assembly && !/^(yes|no)$/i.test(v.assembly)) throw Error('Assembly must be Yes or No.');
      if (v.assemblyCode && key(v.assembly ?? '') !== 'YES')
        throw Error('Assembly code requires Assembly = Yes.');
      if (key(v.assembly ?? '') === 'YES' && !v.assemblyCode)
        throw Error('Assembly code is required.');
      if (v.assembly) {
        if (v.assemblyCode) item.assemblyCode = v.assemblyCode;
        else delete item.assemblyCode;
      }
      entries.push({ old, item, review, values: v });
    } catch (e) {
      fail(review, (e as Error).message);
    }
  }
  const archive: EquipmentItem[] = [];
  if (options.revision) {
    const included = new Set(entries.map((e) => e.item.id));
    for (const i of items) {
      if (i.category !== category || included.has(i.id)) continue;
      const row: ReviewRow = {
        row: 0,
        id: i.id,
        tag: i.tag,
        status: 'Unchanged',
        changes: ['Missing from workbook · ' + label(i)],
        choices: [],
      };
      result.rows.push(row);
      const choice = choose(options, row, {
        key: 'missing' + i.id,
        label: 'Missing position',
        options: [
          ['keep', 'Keep'],
          ['archive', 'Archive'],
        ],
      });
      if (choice === 'archive') {
        if (i.assemblyId) fail(row, 'Remove this position from its assembly before archiving.');
        else {
          archive.push(i);
          row.status = 'Updated';
          row.changes.push('Archive');
        }
      }
    }
  }
  const final = new Map(items.map((i) => [i.id, i]));
  for (const e of entries) final.set(e.item.id, e.item);
  const all = [...final.values()];
  const finalTags = indexBy(all, (i) => key(i.tag));
  const byEntry = new Map(entries.map((e) => [e.item.id, e]));
  const finalPairs = indexBy(all, pair);
  for (const { item, old, values: v, review: r } of entries) {
    if (!v.mountedOnId && !v.mountedOnTag) {
      if (item.mountedOnId) item.mountedOnTag = final.get(item.mountedOnId)?.tag;
      continue;
    }
    const support = final.get(v.mountedOnId);
    const matches = v.mountedOnId
      ? support
        ? [support]
        : []
      : (finalTags.get(key(v.mountedOnTag)) ?? []);
    if (!matches.length || (v.mountedOnTag && key(matches[0].tag) !== key(v.mountedOnTag))) {
      fail(r, 'Mounted on: unknown support or conflicting ID and tag.');
      continue;
    }
    const ref = (i: EquipmentItem) => (i.number ? i.id : 'row' + byEntry.get(i.id)!.review.row);
    const selected =
      matches.length === 1
        ? matches[0]
        : matches.find((i) => ref(i) === options.choices['mount' + r.row]);
    if (matches.length > 1)
      choose(options, r, {
        key: 'mount' + r.row,
        label: 'Mounted on · choose support',
        options: matches.map((i) => [ref(i), label(i)]),
      });
    if (!selected) continue;
    item.mountedOnId = selected.id;
    item.mountedOnTag = selected.tag;
    if (old?.installedDate && old.mountedOnId !== selected.id) {
      const decision = choose(options, r, {
        key: 'date' + r.row,
        label: 'Installation date on new support',
        options: [
          ['keep', 'Keep ' + old.installedDate],
          ['clear', 'Clear for reinstallation'],
          ...(v.installedDate && v.installedDate !== old.installedDate
            ? [['correct', 'Correct to ' + v.installedDate] as [string, string]]
            : []),
        ],
      });
      if (decision === 'keep') item.installedDate = old.installedDate;
      if (decision === 'clear') delete item.installedDate;
    }
  }
  // Pull affected peers into the same review, including existing members outside the file.
  function include(i: EquipmentItem) {
    const found = byEntry.get(i.id);
    if (found) return found;
    const review: ReviewRow = {
      row: 0,
      id: i.id,
      tag: i.tag,
      status: 'Updated',
      choices: [],
      changes: ['Existing ' + label(i)],
    };
    const entry: Entry = { old: i, item: { ...i }, review, values: {} };
    entries.push(entry);
    byEntry.set(i.id, entry);
    final.set(i.id, entry.item);
    result.rows.push(review);
    return entry;
  }
  const conflicts = new Set(
    entries
      .filter(
        (e) =>
          !e.old ||
          pair(e.old) !== pair(e.item) ||
          key(e.old.element ?? '') !== key(e.item.element ?? ''),
      )
      .map((e) => pair(e.item)),
  );
  for (const identity of conflicts) {
    const group = finalPairs.get(identity) ?? [];
    if (group.length < 2) continue;
    const codes = new Set<string>();
    for (const i of group) {
      const e = include(i);
      const suffix = e.review.row || i.id;
      const code = choose(options, e.review, {
        key: 'element' + suffix,
        label: 'Element · ' + label(i),
        type: 'text',
        value: i.element,
      });
      choose(options, e.review, {
        key: 'confirm' + suffix,
        label: 'Confirm ' + label(i),
        type: 'check',
      });
      if (code) {
        if (codes.has(key(code)) || code.includes('\0'))
          fail(e.review, 'Element codes must be distinct.');
        codes.add(key(code));
        e.item.element = code;
      }
      e.confirmed = true;
    }
  }
  const groups = new Set<string>();
  for (const e of entries) {
    const before = key(e.old?.assemblyCode ?? ''),
      after = key(e.item.assemblyCode ?? '');
    if (before !== after) {
      if (before) groups.add(before);
      if (after) groups.add(after);
    } else if (e.old?.assemblyCode) e.item.assemblyCode = e.old.assemblyCode;
  }
  if (groups.size) {
    const affected = all.filter(
      (i) =>
        i.category === category &&
        (groups.has(key(i.assemblyCode ?? '')) ||
          groups.has(key(byId.get(i.id)?.assemblyCode ?? ''))),
    );
    const members = affected.map(include);
    for (const code of groups) {
      const group = members.filter((e) => key(e.item.assemblyCode ?? '') === code);
      const prior = items.find(
        (i) => i.category === category && key(i.assemblyCode ?? '') === code,
      );
      if (group.length === 1) {
        if (!prior || group[0].old?.assemblyId !== prior.assemblyId)
          fail(group[0].review, 'Assembly requires at least two members.');
        else delete group[0].item.assemblyCode;
      } else if (group.length) {
        const id = prior?.assemblyId ?? randomUUID();
        for (const e of group) {
          e.item.assemblyId = id;
          e.item.assemblyCode = prior?.assemblyCode ?? group[0].item.assemblyCode;
        }
      }
    }
    for (const e of members) {
      if (!e.item.assemblyCode) delete e.item.assemblyId;
      if (e.old?.assemblyId !== e.item.assemblyId) e.item.assemblyEffective = today;
    }
    const counts = (rows: EquipmentItem[]) => {
      const p = installationProgress(rows);
      return p.done + '/' + p.total;
    };
    const summary =
      'Assembly · Us ' +
      counts(members.flatMap((e) => (e.old ? [e.old] : []))) +
      ' → ' +
      counts(members.map((e) => e.item)) +
      ' · ' +
      members.map((e) => e.item.tag + ' → ' + (e.item.assemblyCode ?? 'Standalone')).join(', ');
    choose(options, members[0].review, { key: 'assembly', type: 'check', label: summary });
  }
  const order = ordered(entries, final);
  for (const e of entries) describe(e, names);
  const ready = !result.rows.some((r) => r.status === 'Needs review' || r.status === 'Errors');
  if (!commitToken && (!options.revision || !ready)) {
    if (ready) result.token = token;
    return result;
  }
  if (!ready) throw new EquipmentError(409, 'Resolve all review items first.');
  // Exercise the same constraints and number allocation for a complete-list preview.
  if (!commitToken) await db.query('SAVEPOINT revision_preview');
  for (const e of order) {
    const { id, number, version, supplierName, projectId: _project, ...fields } = e.item;
    const membership = e.old?.assemblyId !== fields.assemblyId;
    if (membership && fields.assemblyCode) {
      const code = fields.assemblyCode;
      const assembly = await db.query(
        `INSERT INTO equipment_assemblies(project_id,id,category,code,code_key)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(project_id,category,code_key) DO UPDATE SET code=equipment_assemblies.code RETURNING id,code`,
        [projectId, fields.assemblyId, category, code, key(code)],
      );
      fields.assemblyId = assembly.rows[0].id;
      fields.assemblyCode = assembly.rows[0].code;
    }
    const saved = await saveVersion(ctx, fields, supplierName, e.old ?? null, id);
    e.review.id = saved.id;
    if (membership) {
      await db.query(
        'UPDATE equipment_assembly_members SET valid_until=$3 WHERE project_id=$1 AND item_id=$2 AND valid_until IS NULL',
        [projectId, id, today],
      );
      if (fields.assemblyId)
        await db.query(
          'INSERT INTO equipment_assembly_members(project_id,item_id,assembly_id,valid_from,operation_id) VALUES($1,$2,$3,$4,$5)',
          [projectId, id, fields.assemblyId, today, operationId],
        );
    }
    if (e.confirmed)
      await db.query(
        'INSERT INTO equipment_element_confirmations(project_id,item_id,version,operation_id,actor_id) VALUES($1,$2,$3,$4,$5)',
        [projectId, id, saved.version, operationId, actorId],
      );
  }
  if (options.revision) {
    const ids = archive.map((i) => i.id);
    const links = await db.query(
      'SELECT 1 FROM equipment_items WHERE project_id=$1 AND mounted_on_equipment_id=ANY($2::uuid[]) AND NOT archived AND NOT (id=ANY($2::uuid[])) LIMIT 1',
      [projectId, ids],
    );
    if (links.rowCount)
      throw new EquipmentError(409, 'Detach active equipment before archiving a support.');
    for (const i of archive) {
      const { id, number, version, supplierName, projectId: _project, ...fields } = i;
      await saveVersion(ctx, { ...fields, archived: true }, supplierName, i, id);
    }
    if (!commitToken) {
      result.publication = await previewRevision(ctx, category);
      await db.query('ROLLBACK TO SAVEPOINT revision_preview');
      result.token = token;
      return result;
    }
    await publish(ctx, category, options.revision, 'import:' + token, true);
  }
  result.committed = true;
  await db.query(
    'INSERT INTO equipment_import_receipts(project_id,actor_id,token,operation_id,result) VALUES($1,$2,$3,$4,$5)',
    [projectId, actorId, token, operationId, { requestId, review: result }],
  );
  return result;
}
