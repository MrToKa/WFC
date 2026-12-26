import ExcelJS from 'exceljs';
import {
  equipmentKey,
  pointsOf,
  rackInstruments,
  type EquipmentCategory,
  type EquipmentItem,
} from '../../shared/equipment.js';
import {
  headers,
  pointHeaders,
  sheetNames,
  type ColumnConfig,
} from '../../shared/equipmentExcel.js';
import { processProgress } from '../../shared/equipmentProgress.js';
import { EquipmentError } from './equipmentError.js';
import { z } from 'zod';

function table(
  book: ExcelJS.Workbook,
  name: string,
  labels: Record<string, string>,
  rows: Record<string, unknown>[],
  types: Record<string, string> = {},
) {
  const sheet = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
  sheet.columns = Object.entries(labels).map(([key, header]) => ({
    header,
    key,
    width: Math.max(16, header.length + 4, key === 'id' || key === 'mountedOnId' ? 39 : 0),
    style: {
      numFmt: types[key] === 'number' ? 'General' : types[key] === 'date' ? 'yyyy-mm-dd' : '@',
    },
  }));
  for (const values of rows) {
    const row = sheet.addRow(
      Object.keys(labels).map((key) => {
        const v = values[key];
        if (v == null || v === '') return null;
        if (types[key] === 'date') return new Date(String(v) + 'T00:00:00Z');
        if (types[key] === 'number' && String(Number(v)) === v) return Number(v);
        return String(v);
      }),
    );
    row.alignment = { vertical: 'middle' };
  }
  const header = sheet.getRow(1);
  header.height = 24;
  header.eachCell((c) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF15485C' } };
  });
  sheet.autoFilter = { from: 'A1', to: { row: 1, column: Object.keys(labels).length } };
  return sheet;
}
export function equipmentBook(
  project: string,
  category: EquipmentCategory,
  config: ColumnConfig,
  items: EquipmentItem[],
) {
  const book = new ExcelJS.Workbook();
  const fields = config.fields.filter((f) => f.active);
  const labels = headers(category);
  const types: Record<string, string> = {
    installedDate: 'date',
    effectiveFrom: 'date',
    connected: 'date',
  };
  for (const field of fields) {
    labels[field.id] = field.name;
    types[field.id] = field.type;
  }
  const rows = items.map((i) => ({
    ...i,
    ...i.clientValues,
    ref: i.id,
    assembly: i.assemblyId ? 'Yes' : 'No',
    count:
      i.process?.status === 'na'
        ? 0
        : i.process?.status === 'required'
          ? i.process.points.length
          : '',
    reason: i.process?.status === 'na' ? i.process.reason : '',
    connected: processProgress(i.process).physical.date,
  }));
  const sheet = table(book, sheetNames[category], labels, rows, types);
  const list = (key: string, values: string[], custom = false) => {
    const col = sheet.getColumn(key).letter;
    // ExcelJS exposes range validation on the worksheet at runtime.
    (
      sheet as ExcelJS.Worksheet & {
        dataValidations: { add: (range: string, rule: ExcelJS.DataValidation) => void };
      }
    ).dataValidations.add(col + '2:' + col + '5001', {
      type: 'list',
      allowBlank: true,
      formulae: ['"' + values.join(',') + '"'],
      showErrorMessage: !custom,
    });
  };
  list('assembly', ['Yes', 'No']);
  if (category === 'others') list('equipmentType', ['Instrument Rack'], true);
  if (category === 'instruments')
    table(
      book,
      'Process connections',
      pointHeaders,
      items.flatMap((i) => pointsOf(i.process).map((p) => ({ ...p, ref: i.id, parent: i.id }))),
      types,
    );
  const info = book.addWorksheet('Instructions');
  info.getColumn(1).width = 110;
  for (const line of [
    sheetNames[category] + ' · WFC',
    'Use text for Tag, Order No. and identifiers. Keep leading zeros. Do not enter formulas.',
    'Dates: Excel dates, YYYY-MM-DD or DD.MM.YYYY. Leave optional cells blank to keep stored values.',
    'New rows: leave No., Equipment ID and Record version blank. Keep these fields on exported rows.',
    'Supplied by and Installed by accept free text, e.g. KVT and 2JCP. For new items, blank Installed by defaults to Others.',
    'Assembly: Yes requires a code. No removes membership. Mounted on accepts a unique tag or ID.',
    'Use WFC to clear fields or detach a support.',
    ...(category === 'instruments'
      ? [
          'Use a unique Instrument ref in both sheets. Blank count = to clarify. Zero requires an exception reason.',
          'Positive counts must match the Process connections sheet. Connected to process is calculated.',
        ]
      : []),
  ])
    info.addRow([line]);
  info.getRow(1).font = { size: 16, bold: true };
  const meta = book.addWorksheet('_WFC', { state: 'veryHidden' });
  meta.addRow(['WFC Equipment 1', project, category, config.version]);
  for (const f of fields) meta.addRow([f.id, f.name, f.type]);
  return book;
}
export function rackBook(project: string, rack: EquipmentItem, items: EquipmentItem[]) {
  const book = new ExcelJS.Workbook();
  const rows = rackInstruments(items, rack.id);
  const done = rows.filter((i) => i.installedDate).length;
  const summary = book.addWorksheet('Summary');
  summary.columns = [{ width: 24 }, { width: 50 }];
  summary.addRows([
    ['Project', project],
    ['Rack', rack.tag],
    ['No.', rack.number],
    ['Extracted', new Date().toISOString()],
    ['Total', rows.length],
    ['Installed', done],
    ['Remaining', rows.length - done],
    ['Progress', rows.length ? done / rows.length : null],
  ]);
  summary.getCell('B8').numFmt = '0%';
  table(
    book,
    'Instruments',
    {
      number: 'No.',
      tag: 'Tag',
      orderNo: 'Order No.',
      description: 'Description',
      installedBy: 'Installed by',
      installedDate: 'Installed date',
      status: 'Status',
    },
    rows.map((i) => ({ ...i, status: i.installedDate ? 'Installed' : 'Pending' })),
    { installedDate: 'date' },
  );
  return book;
}
export type SheetRow = {
  numberCell?: string;
  row: number;
  values: Record<string, string>;
  errors: string[];
};
function read(sheet: ExcelJS.Worksheet, labels: Record<string, string>, dates: Set<string>) {
  const byName = new Map(Object.entries(labels).map(([key, name]) => [equipmentKey(name), key]));
  const keys = new Map<number, string>();
  const used = new Set<string>();
  sheet.getRow(1).eachCell((cell, n) => {
    const key = byName.get(equipmentKey(cell.text));
    if (!key || used.has(key))
      throw new EquipmentError(400, 'Unknown or repeated column: ' + cell.text);
    used.add(key);
    keys.set(n, key);
  });
  const rows: SheetRow[] = [];
  sheet.eachRow((row, n) => {
    if (n === 1) return;
    const values: Record<string, string> = {};
    let numberCell: string | undefined;
    const errors: string[] = [];
    row.eachCell((cell, index) => {
      const key = keys.get(index);
      if (!key) {
        errors.push('Missing column heading at ' + cell.address);
        return;
      }
      if (key === 'number') numberCell = cell.address;
      const value = cell.value;
      if (cell.type === ExcelJS.ValueType.Formula || cell.type === ExcelJS.ValueType.Error) {
        errors.push(labels[key] + ': use a text cell, not a formula or error.');
        return;
      }
      let text = cell.text.trim();
      if (dates.has(key) && text) {
        if (value instanceof Date || typeof value === 'number') {
          const origin = sheet.workbook.properties.date1904
            ? Date.UTC(1904, 0, 1)
            : Date.UTC(1899, 11, 30);
          const date =
            value instanceof Date ? value : new Date(origin + Math.floor(value) * 86400000);
          text = Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
        } else text = text.replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, '$3-$2-$1');
        if (!z.string().date().safeParse(text).success)
          errors.push(labels[key] + ': invalid calendar date.');
      } else if (typeof value === 'number' && /^0+$/.test(cell.numFmt))
        text = text.padStart(cell.numFmt.length, '0');
      if (text) values[key] = text;
    });
    if (Object.keys(values).length || errors.length)
      rows.push({ row: n, values, errors, numberCell });
  });
  return rows;
}
export async function readBook(
  buffer: Buffer,
  project: string,
  category: EquipmentCategory,
  config: ColumnConfig,
) {
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(Uint8Array.from(buffer).buffer, { ignoreNodes: ['dataValidations'] });
  } catch {
    throw new EquipmentError(400, 'Invalid .xlsx workbook.');
  }
  const meta = book.getWorksheet('_WFC');
  if (meta?.getCell('A1').text !== 'WFC Equipment 1' || meta.getCell('B1').text !== project)
    throw new EquipmentError(400, 'Use a WFC template from this project.');
  const sheet = book.getWorksheet(sheetNames[category]);
  if (!sheet || meta.getCell('C1').text !== category)
    throw new EquipmentError(400, 'Wrong category. Open ' + meta.getCell('C1').text + ' instead.');
  const labels = headers(category);
  const dates = new Set(['installedDate', 'effectiveFrom', 'connected']);
  const messages: string[] = [];
  if (meta.getCell('D1').text !== String(config.version))
    messages.push('Template schema ' + meta.getCell('D1').text + ' → ' + config.version);
  const version = Number(meta.getCell('D1').text);
  const original =
    version === config.version
      ? config.fields
      : version === 0
        ? []
        : config.history?.find((h) => h.version === version)?.fields;
  if (!original)
    throw new EquipmentError(400, 'Unknown template schema version. Download a current template.');
  const mapped = new Set<string>();
  meta.eachRow((row, n) => {
    if (n === 1) return;
    const id = row.getCell(1).text,
      name = row.getCell(2).text;
    const definition = original.find((f) => f.id === id);
    if (
      !definition?.active ||
      definition.name !== name ||
      definition.type !== row.getCell(3).text ||
      mapped.has(id)
    )
      throw new EquipmentError(400, 'Invalid client column mapping: ' + name);
    mapped.add(id);
    const field = config.fields.find((f) => f.id === id);
    if (!field?.active || field.type !== row.getCell(3).text)
      throw new EquipmentError(
        400,
        name + ': unknown, archived or changed type. Review against a current template.',
      );
    if (name !== field.name) messages.push(name + ' → ' + field.name);
    if (field.type === 'date') dates.add(id);
    labels[id] = name;
  });
  const points = book.getWorksheet('Process connections');
  return {
    messages,
    rows: read(sheet, labels, dates),
    points: category === 'instruments' && points ? read(points, pointHeaders, dates) : undefined,
  };
}
