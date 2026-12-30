import { cableDetails, cableFields, equipmentDetails, equipmentFields } from './workDetails.js';
import { writeMtoSheet } from './mtoSheet.js';
import { filterLabel, issueLabel, type IssueStamp } from '../../../shared/progressIssues.js';
import { finished } from 'node:stream/promises';
import type { Writable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import ExcelJS from 'exceljs';
import { metrics, type Metric } from '../../../shared/cableReport.js';
import { equipmentMeasures, type EquipmentReportRow } from '../../../shared/equipmentReport.js';
import { isOwnInstaller } from '../../../shared/equipmentProgress.js';
import { cableStages } from '../../../shared/progressReport.js';
import { cableNames, equipmentNames, rulesVersion } from '../../../shared/progressPreview.js';
import type { Preview } from './preview.js';

type Value = string | number | boolean | Date | null | undefined;
const date = (day?: string | null) => (day ? new Date(day + 'T00:00:00Z') : null);
const cableUnit = (key: Metric) =>
  key === 'pulledMetres'
    ? 'm'
    : ['connectedFrom', 'connectedTo', 'terminatedEnds'].includes(key)
      ? 'ends'
      : 'cables';
const units = {
  installation: 'units',
  process: 'units',
  members: 'members',
  physical: 'points',
  points: 'points',
};
function equipmentObject(row: EquipmentReportRow) {
  return row.assemblyCode && (row.metric === 'installation' || row.metric === 'process')
    ? row.assemblyCode
    : row.members[0].tag;
}

function* summary({ project, preview, cables, equipment }: Preview, issue?: IssueStamp) {
  const { period, query, timeZone, generatedAt, dataVersion } = preview;
  const filters = filterLabel(query);
  function metadata(section: NonNullable<typeof cables | typeof equipment>) {
    return [
      project.number,
      project.name,
      query.period,
      date(period.from),
      date(period.to),
      timeZone,
      filters,
      new Date(generatedAt),
      rulesVersion,
      date(section.coverage.verifiedFrom),
      section.coverage.opening,
      section.coverage.closing,
      section.reconciled,
      section.warnings.join(' '),
      dataVersion,
      preview.projectId,
      date(period.opening),
      period.groupBy,
      'added' in section.totals ? section.totals.added : null,
      'removed' in section.totals ? section.totals.removed : null,
      ...(issue
        ? [
            issueLabel(issue),
            issue.author,
            new Date(issue.issuedAt),
            issue.scheduled ? 'Scheduled' : 'Manual',
          ]
        : []),
    ];
  }
  if (cables) {
    const t = cables.totals;
    for (const k of metrics) {
      const rate = t.completion[k];
      yield [
        'Cables',
        cableNames[k],
        cableUnit(k),
        t.opening[k],
        k === 'cables' ? null : t.work[k],
        t.changes[k],
        t.closing[k],
        rate?.scope,
        rate?.remaining,
        rate?.fraction,
        null,
        rate ? t.opening.cables * (k === 'terminatedEnds' ? 2 : 1) : null,
        rate ? t.changes.cables * (k === 'terminatedEnds' ? 2 : 1) : null,
        t.changeCount,
        t.issueCount,
        ...metadata(cables),
      ];
    }
  }
  if (equipment) {
    const t = equipment.totals;
    for (const k of equipmentMeasures) {
      const { done, total, partial } = t.closing[k];
      yield [
        'Equipment',
        equipmentNames[k],
        units[k],
        t.opening[k].done,
        t.work[k],
        t.changes[k],
        done,
        total,
        total - done,
        equipment.coverage.closing && total ? done / total : null,
        partial,
        t.opening[k].total,
        t.scopeChanges[k],
        t.changeCount,
        t.closing.clarify.total,
        ...metadata(equipment),
      ];
    }
  }
}
function* breakdown({ preview, cables, equipment }: Preview) {
  const group = preview.period.groupBy;
  for (const b of cables?.breakdown ?? [])
    for (const k of metrics)
      yield [
        date(b.from),
        date(b.to),
        group,
        'Cables',
        cableNames[k],
        cableUnit(k),
        k === 'cables' ? null : b.work[k],
        b.changes[k],
        b.closing[k],
        b.closing.cables * (k === 'terminatedEnds' ? 2 : 1),
        null,
        null,
      ];
  for (const b of equipment?.breakdown ?? [])
    for (const k of equipmentMeasures)
      yield [
        date(b.from),
        date(b.to),
        group,
        'Equipment',
        equipmentNames[k],
        units[k],
        b.work[k],
        b.changes[k],
        b.closing[k].done,
        b.closing[k].total,
        b.scopeChanges[k],
        b.closing[k].partial,
      ];
}
function* cables({ cableRows }: Preview) {
  for (const r of cableRows!.inventory) {
    const d = r.dates;
    yield [
      r.number,
      r.tag,
      r.mto,
      r.typeName,
      r.fromLocation,
      r.toLocation,
      date(d.pulled),
      date(d.connectedFrom),
      date(d.connectedTo),
      date(d.tested),
      r.installLength,
      ...cableStages.map((k) => r.stages.includes(k)),
      r.inClosingScope,
      r.revision,
      r.id,
    ];
  }
}
function* equipment({ equipmentRows }: Preview, points: boolean) {
  for (const r of equipmentRows!.inventory.values()) {
    if (points !== (r.metric === 'physical')) continue;
    const m = r.members[0];
    const unit = r.assemblyId ?? m.id;
    if (points) {
      const p = m.points[0];
      yield [
        m.tag,
        p.code,
        p.tag,
        p.installedBy,
        date(p.installedDate),
        isOwnInstaller(p.installedBy),
        r.inClosingScope,
        r.assemblyCode,
        unit,
        m.id,
        p.id,
      ];
    } else {
      yield [
        m.number,
        m.tag,
        m.category,
        m.orderNo,
        m.element,
        m.installedBy,
        date(m.installedDate),
        r.assemblyCode,
        r.installation?.state,
        date(r.installation?.date),
        r.process?.state,
        date(r.process?.date),
        r.inClosingScope,
        unit,
        r.assemblyId,
        m.id,
      ];
    }
  }
}
function* cableWork(data: Preview) {
  for (const r of cableDetails(data.cableRows!.activity)) {
    const f = cableFields(r);
    yield [
      date(r.day),
      r.number,
      f.tag,
      f.measure,
      r.quantity,
      f.mto,
      r.typeName,
      f.scope,
      f.route,
      date(r.dates.pulled),
      r.installLength,
      date(r.dates.connectedFrom),
      date(r.dates.connectedTo),
      date(r.dates.tested),
    ];
  }
}
function* equipmentWork(data: Preview) {
  for (const r of equipmentDetails(data.equipmentRows!.activity)) {
    const f = equipmentFields(r);
    yield [
      date(r.day),
      f.measure,
      f.unit,
      f.category,
      f.state,
      date(r.date),
      f.members,
      f.points,
      f.scope,
    ];
  }
}
function* activity({ cableRows, equipmentRows }: Preview) {
  for (const r of cableRows?.activity ?? []) {
    const k = r.operation as Metric;
    yield [
      date(r.day),
      'Cables',
      cableNames[k],
      r.tag,
      k === 'connectedFrom' ? 'FROM' : k === 'connectedTo' ? 'TO' : null,
      1,
      cableUnit(k),
      k === 'bothEnds' ? 'Derived' : 'Physical',
      r.inClosingScope,
      k === 'pulled' ? r.installLength : null,
      null,
      null,
      r.id,
    ];
  }
  for (const r of equipmentRows?.activity ?? []) {
    const k = r.metric;
    if (k === 'clarify' || k === 'points') continue;
    const m = r.members[0],
      p = k === 'physical' ? m.points[0] : undefined;
    const installer = p?.installedBy ?? (k === 'members' ? m.installedBy : undefined);
    yield [
      date(r.day),
      'Equipment',
      equipmentNames[k],
      equipmentObject(r),
      p?.code,
      1,
      units[k],
      installer !== undefined ? 'Physical' : 'Derived',
      r.inClosingScope,
      null,
      installer,
      installer !== undefined ? isOwnInstaller(installer) : null,
      r.id,
      r.assemblyId,
    ];
  }
}
function* changes({ cableRows, equipmentRows }: Preview) {
  for (const r of cableRows?.changes ?? [])
    yield [
      date(r.day),
      'Cables',
      r.tag,
      r.operation,
      r.reason,
      r.quantity,
      r.effects?.cables,
      r.inClosingScope,
      r.id,
      null,
      ...metrics.map((k) => r.effects?.[k]),
    ];
  for (const r of equipmentRows?.changes ?? [])
    yield [
      date(r.day),
      'Equipment',
      equipmentObject(r),
      equipmentNames[r.metric],
      r.change?.reason,
      r.change?.done,
      r.change?.total,
      r.inClosingScope,
      r.id,
      r.assemblyId,
    ];
}
function* issues({ cableRows, equipmentRows }: Preview) {
  for (const r of cableRows?.issues ?? [])
    yield [
      'Cables',
      r.tag,
      r.reason,
      date(r.day),
      cableNames[r.metric],
      r.check,
      r.inClosingScope,
      r.id,
    ];
  for (const r of equipmentRows?.issues ?? [])
    yield [
      'Equipment',
      r.members[0].tag,
      r.members[0].reasons.join(', '),
      date(r.day),
      'Process connections',
      'Check required points and installation dates',
      r.inClosingScope,
      r.id,
    ];
}

// Commit each row once. Only scalar values reach ExcelJS, never formula or
// hyperlink objects, even for an imported tag beginning with an equals sign.
export async function writeWorkbook(
  data: Preview,
  stream: Writable,
  signal: AbortSignal,
  issue?: IssueStamp,
) {
  signal.throwIfAborted();
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream,
    useStyles: true,
    useSharedStrings: false,
  });
  async function sheet(name: string, headers: string[], rows: Iterable<Value[]>) {
    signal.throwIfAborted();
    const tab = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    tab.columns = headers.map((h) => ({
      width:
        h === 'Data version'
          ? 68
          : h.includes('ID') || h === 'UUID'
            ? 40
            : [
                  'Warnings',
                  'Reason',
                  'Check',
                  'Filters',
                  'Member · installer · date',
                  'Process points',
                ].includes(h)
              ? 55
              : ['Tag', 'Object', 'Measure', 'Operation', 'Instrument', 'Project'].includes(h)
                ? 32
                : Math.max(h.length + 5, 18),
    }));
    const head = tab.addRow(headers);
    head.height = 24;
    head.eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF164B67' } };
      cell.alignment = { vertical: 'middle' };
    });
    head.commit();
    let count = 1;
    for (const values of rows) {
      if (++count > 1048576) throw Error('Worksheet row limit exceeded');
      const row = tab.addRow(
        values.map((value) =>
          typeof value === 'string' ? value.slice(0, 32767) : (value ?? null),
        ),
      );
      row.eachCell((cell, i) => {
        const h = headers[i - 1];
        if (name.endsWith(' details') && typeof cell.value === 'string') {
          cell.alignment = { wrapText: true, vertical: 'top' };
          const lines = cell.value
            .split('\n')
            .reduce(
              (n, line) =>
                n + Math.max(1, Math.ceil(line.length / ((tab.getColumn(i).width ?? 18) - 3))),
              0,
            );
          row.height = Math.min(400, Math.max(row.height || 18, lines * 16));
        }
        if (cell.value instanceof Date)
          cell.numFmt =
            h === 'Generated UTC' || h === 'Issued UTC' ? 'yyyy-mm-dd hh:mm:ss' : 'yyyy-mm-dd';
        else if (h === 'Complete') cell.numFmt = '0.0%';
        else if (typeof cell.value === 'string') cell.numFmt = '@';
      });
      row.commit();
      if (count % 128 === 0) {
        await setImmediate();
        signal.throwIfAborted();
      }
    }
    tab.autoFilter = { from: { row: 1, column: 1 }, to: { row: count, column: headers.length } };
    tab.commit();
  }
  const matrix = data.cables?.weeklyMto ?? data.equipment?.weekly;
  if (matrix) {
    const { project, preview } = data;
    const warnings = data.cables?.warnings ?? data.equipment?.warnings ?? [];
    const { period, query } = preview;
    const label = issue
      ? [issueLabel(issue), issue.author, issue.issuedAt].join(' · ')
      : 'Working copy · ' + preview.generatedAt;
    await writeMtoSheet(
      book,
      matrix,
      [
        project.number,
        project.name,
        'Detailed weekly report',
        matrix.week,
        period.from + ' – ' + period.to,
        label,
      ].join('   ·   '),
      [preview.timeZone, 'Filters · ' + filterLabel(query), ...warnings].join('   ·   '),
      rulesVersion + '   ·   Data version   ' + preview.dataVersion,
      signal,
    );
    await Promise.race([book.commit(), finished(stream, { readable: false, cleanup: true })]);
    return;
  }
  await sheet(
    'Summary',
    [
      'Domain',
      'Measure',
      'Unit',
      'Opening',
      'Work',
      'Changes',
      'Closing',
      'Scope',
      'Remaining',
      'Complete',
      'Partial',
      'Opening scope',
      'Scope change',
      'Change rows',
      'To clarify',
      'Project no.',
      'Project',
      'Period',
      'From',
      'To',
      'Time zone',
      'Filters',
      'Generated UTC',
      'Rules',
      'Verified from',
      'Opening covered',
      'Closing covered',
      'Reconciled',
      'Warnings',
      'Data version',
      'Project ID',
      'Opening date',
      'Group by',
      'Cables added',
      'Cables removed',
      ...(issue ? ['Issued report', 'Issued by', 'Issued UTC', 'Source'] : []),
    ],
    summary(data, issue),
  );
  await sheet(
    'Breakdown',
    [
      'From',
      'To',
      'Group',
      'Domain',
      'Measure',
      'Unit',
      'Work',
      'Changes',
      'Closing',
      'Scope',
      'Scope change',
      'Partial',
    ],
    breakdown(data),
  );
  if (data.cableRows)
    await sheet(
      'Cable details',
      [
        'Day',
        'No.',
        'Tag',
        'Item',
        'Qty',
        'MTO',
        'Type',
        'In closing scope',
        'FROM → TO',
        'Pulled',
        'Length (m)',
        'FROM date',
        'TO date',
        'Tested',
      ],
      cableWork(data),
    );
  if (data.equipmentRows)
    await sheet(
      'Equipment details',
      [
        'Day',
        'Measure',
        'Unit',
        'Category',
        'State',
        'Completed',
        'Member · installer · date',
        'Process points',
        'In closing scope',
      ],
      equipmentWork(data),
    );
  if (data.cableRows)
    await sheet(
      'Cables',
      [
        'Number',
        'Tag',
        'MTO',
        'Type',
        'FROM',
        'TO',
        'Pull date',
        'FROM date',
        'TO date',
        'Test date',
        'Length (m)',
        ...cableStages.map((k) => 'Work · ' + cableNames[k]),
        'In closing scope',
        'Revision',
        'UUID',
      ],
      cables(data),
    );
  if (data.equipmentRows) {
    await sheet(
      'Equipment',
      [
        'Number',
        'Tag',
        'Category',
        'Order No.',
        'Element',
        'Installer',
        'Installed',
        'Assembly',
        'Unit installation',
        'Unit installed',
        'Unit process',
        'Unit connected',
        'In closing scope',
        'Unit ID',
        'Assembly ID',
        'Equipment ID',
      ],
      equipment(data, false),
    );
    await sheet(
      'Process points',
      [
        'Instrument',
        'Code',
        'Tag',
        'Installer',
        'Connected',
        'Our scope',
        'In closing scope',
        'Assembly',
        'Unit ID',
        'Equipment ID',
        'Point ID',
      ],
      equipment(data, true),
    );
  }
  await sheet(
    'Activity',
    [
      'Date',
      'Domain',
      'Operation',
      'Object',
      'Side / point',
      'Quantity',
      'Unit',
      'Kind',
      'In closing scope',
      'Length (m)',
      'Installer',
      'Our scope',
      'Object ID',
      'Assembly ID',
    ],
    activity(data),
  );
  await sheet(
    'Changes',
    [
      'Date',
      'Domain',
      'Object',
      'Transition / measure',
      'Reason',
      'Done change',
      'Scope change',
      'In closing scope',
      'Object ID',
      'Assembly ID',
      ...metrics.map((k) => 'Δ ' + cableNames[k]),
    ],
    changes(data),
  );
  await sheet(
    'To clarify',
    ['Domain', 'Object', 'Reason', 'Date', 'Measure', 'Check', 'In closing scope', 'Object ID'],
    issues(data),
  );
  signal.throwIfAborted();
  await Promise.race([book.commit(), finished(stream, { readable: false, cleanup: true })]);
}
