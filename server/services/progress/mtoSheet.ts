import {
  weeklyLabels,
  weeklyText,
  equipmentRule,
  equipmentBalance,
  type WeeklyGrid,
} from '../../../shared/weeklyEquipment.js';
import type ExcelJS from 'exceljs';
import { setImmediate } from 'node:timers/promises';
import { mtoRule, mtoValues, mtoHeaders } from '../../../shared/weeklyMto.js';

const navy = 'FF163957';
const white = 'FFFFFFFF';

export async function writeMtoSheet(
  book: ExcelJS.stream.xlsx.WorkbookWriter,
  report: WeeklyGrid,
  title: string,
  subtitle: string,
  version: string,
  signal: AbortSignal,
) {
  const equipment = 'equipment' in report;
  const sheet = book.addWorksheet(equipment ? 'Weekly equipment' : 'Detailed weekly report', {
    views: [{ state: 'frozen', xSplit: 4, ySplit: 4, showGridLines: false }],
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToHeight: 0,
      fitToWidth: 1,
      printTitlesRow: '1:4',
    },
  });
  sheet.columns = [38, 21, 21, 16, 8, 13, 16, ...report.days.map(() => 16), 14, 13, 14, 34].map(
    (width) => ({ width }),
  );
  function style(cell: ExcelJS.Cell, background: string, bold = false, color = navy) {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: background } };
    cell.font = { name: 'Calibri', size: 11, bold, color: { argb: color } };
    cell.alignment = { vertical: 'middle', wrapText: true };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FFD2DDE5' } } };
  }
  function banner(text: string, background: string, color: string) {
    const row = sheet.addRow([text]);
    sheet.mergeCells(row.number, 1, row.number, 18);
    row.height = 24 * Math.max(1, Math.ceil(text.length / 240));
    style(row.getCell(1), background, true, color);
    row.commit();
  }
  banner(title, navy, white);
  banner(subtitle, 'FFE8F1FB', navy);
  banner(
    equipment
      ? equipmentRule + ' ' + equipmentBalance
      : mtoRule + '   ·   Previous + Week + Scope Δ = To date. Metres include known lengths only.',
    'FFF2F6FA',
    navy,
  );
  const headers = [
    ...weeklyLabels(report).slice(0, 3),
    equipment ? 'Remaining' : 'Activity',
    'Unit',
    ...mtoHeaders(report),
    'Notes',
  ];
  const header = sheet.addRow(headers);
  header.height = 32;
  header.eachCell((cell, i) => {
    const bg = i === 7 ? 'FF94CE62' : i >= 8 && i <= 14 ? 'FFFFEB48' : i === 15 ? 'FF96D8EE' : navy;
    style(cell, bg, true, bg === navy ? white : navy);
    if (i >= 8 && i <= 14) {
      cell.value = new Date(report.days[i - 8] + 'T00:00:00Z');
      cell.numFmt = 'ddd dd-mm-yy';
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    }
  });
  header.commit();
  for (const item of report.rows) {
    const pulling = 'activity' in item && item.activity === 'Pulling';
    const row = sheet.addRow([
      ...weeklyText(item).slice(0, 3),
      ...('metric' in item
        ? [item.plan - item.closing, weeklyText(item)[3]]
        : [item.activity, pulling ? 'm' : 'pcs']),
      ...mtoValues(item),
      item.note,
    ]);
    const lines = Math.max(
      1,
      Math.ceil(weeklyText(item)[0].length / 32),
      Math.ceil(weeklyText(item)[2].length / 17),
      Math.ceil(item.note.length / 28),
    );
    row.height = Math.min(400, lines * 16 + 5);
    row.eachCell({ includeEmpty: true }, (cell, i) => {
      const bg =
        item.level === 'total'
          ? navy
          : item.level === 'subtotal'
            ? 'FFDCEAF4'
            : i === 7
              ? 'FFD4EFBB'
              : i >= 8 && i <= 14
                ? pulling
                  ? 'FFFFF36B'
                  : 'FFFFF9B8'
                : i === 15
                  ? 'FFB8E3F3'
                  : i === 17
                    ? 'FFE5F3FA'
                    : white;
      style(cell, bg, item.level !== 'type' || i === 15 || i === 17, bg === navy ? white : navy);
      if (i >= 6 && i <= 17) {
        cell.numFmt = equipment || pulling ? '#,##0' : '#,##0.0';
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      }
    });
    row.commit();
    if (row.number % 128 === 0) {
      await setImmediate();
      signal.throwIfAborted();
    }
  }
  if (!report.rows.length)
    banner(
      equipment ? 'No equipment matches these filters.' : 'No cables match these filters.',
      'FFF2F6FA',
      navy,
    );
  banner(version, 'FFE8F1FB', navy);
  sheet.commit();
}
