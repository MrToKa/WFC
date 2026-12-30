import {
  weeklyLabels,
  weeklyText,
  equipmentRule,
  equipmentBalance,
  type WeeklyGrid,
} from '../../../shared/weeklyEquipment.js';
import { cableDetails, cableFields, equipmentDetails, equipmentFields } from './workDetails.js';
import { mtoHeaders, mtoValues, mtoRule, type MtoRow } from '../../../shared/weeklyMto.js';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import PDFDocument from 'pdfkit';
import { metrics } from '../../../shared/cableReport.js';
import { equipmentMeasures } from '../../../shared/equipmentReport.js';
import { cableNames, equipmentNames, rulesVersion } from '../../../shared/progressPreview.js';
import { filterLabel, issueLabel, type IssueStamp } from '../../../shared/progressIssues.js';
import type { Preview } from './preview.js';

const require = createRequire(import.meta.url);
const ink = '#142F4A',
  blue = '#105B99',
  muted = '#465F76',
  pale = '#E9F3FB';
type Value = string | number | null | undefined;
const fmt = (n: Value) => (typeof n === 'number' ? n.toLocaleString('en-GB') : (n ?? '—'));
const pct = (n?: number | null) => (n == null ? '—' : (100 * n).toFixed(1) + '%');
const date = (day: string) => day.split('-').reverse().join('.');
const span = (from: string, to: string) =>
  from === to ? date(from) : date(from) + ' – ' + date(to);

export async function reportPdf(data: Preview, signal: AbortSignal, stamp?: IssueStamp) {
  const { preview, project } = data;
  const wide = !!(data.cables?.weeklyMto || data.equipment?.weekly);
  const { period, query, timeZone } = preview;
  const label = stamp ? issueLabel(stamp) : 'CURRENT PREVIEW';
  const doc = new PDFDocument({
    size: wide ? 'A3' : 'A4',
    layout: wide ? 'landscape' : 'portrait',
    margin: 0,
    autoFirstPage: false,
    info: {
      Title:
        project.number +
        (wide ? ' · Detailed weekly report · ' : ' · Installation progress · ') +
        label,
      Author: stamp?.author ?? 'WFC',
    },
  });
  doc.registerFont('body', require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
  doc.registerFont('bold', require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf'));
  const chunks: Buffer[] = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  const left = 34,
    width = wide ? 1122 : 527;
  const extra = width - 527;
  let page = 0,
    y = 0;
  function text(
    value: Value,
    x: number,
    top: number,
    w: number,
    size = 9,
    bold = false,
    color = ink,
    right = false,
  ) {
    const line = fmt(value).replace(/[\r\n\t]/g, ' ');
    doc.font(bold ? 'bold' : 'body').fontSize(size);
    const fitted = Math.min(size, (size * w) / Math.max(1, doc.widthOfString(line)));
    doc
      .fontSize(Math.max(6, fitted))
      .fillColor(color)
      .text(line, x, top, {
        width: w,
        height: size * 1.5,
        ellipsis: true,
        align: right ? 'right' : 'left',
      });
  }
  function block(top: number, h: number, color: string) {
    doc.rect(left, top, width, h).fill(color);
  }
  function start(domain: string) {
    signal.throwIfAborted();
    doc.addPage();
    doc.image(resolve('public', '2jcp.png'), left, 24, { width: 119 });
    text(label, 290 + extra, 27, 271, 13, true, blue, true);
    text(
      (stamp?.scheduled ? 'Scheduled · ' : '') +
        (stamp?.issuedAt ?? preview.generatedAt).replace('T', ' ').slice(0, 16) +
        ' UTC',
      258 + extra,
      46,
      303,
      8,
      false,
      muted,
      true,
    );
    block(70, 2, blue);
    text(project.number + '   /   ' + project.name, left, 85, width, 11, true);
    text(wide ? 'Detailed weekly report' : 'Installation progress', left, 106, 335, 22, true);
    text(domain, left + 314 + extra, 110, 213, 17, true, blue, true);
    text(
      span(period.from, period.to) +
        '   ·   ' +
        query.period +
        (period.clipped ? ' through today' : '') +
        '   ·   ' +
        timeZone,
      left,
      141,
      width,
      10,
      true,
    );
    text('Filters   ' + filterLabel(query), left, 159, width, 9, false, muted);
    block(786, 1, '#C6D7E5');
    text(
      rulesVersion + '   /   ' + (stamp ? 'Issued by ' + stamp.author : 'Working copy'),
      left,
      795,
      456,
      8,
      true,
    );
    text('Page ' + ++page, 490 + extra, 795, 71, 8, true, ink, true);
    text('Data version   ' + preview.dataVersion, left, 810, width, 7, false, muted);
    y = 188;
  }
  function table(columns: string[], first: number, workIndex: number) {
    const step = (width - first) / (columns.length - 1);
    let count = 0;
    function draw(values: Value[], head = false) {
      const h = head ? 23 : 21;
      block(y, h, head ? ink : count++ % 2 ? '#F1F5F9' : '#FAFCFE');
      if (!head && workIndex > 0)
        doc.rect(left + first + step * (workIndex - 1), y, step, h).fill(pale);
      values.forEach((v, i) =>
        text(
          v,
          i ? left + first + (i - 1) * step + 2 : left + 6,
          y + 6,
          i ? step - 7 : first - 10,
          head ? 7.4 : 8,
          head || i === workIndex,
          head ? 'white' : i === workIndex ? blue : ink,
          i !== 0,
        ),
      );
      y += h;
    }
    draw(columns, true);
    return draw;
  }
  async function mtoPages(report: WeeklyGrid, warnings: string[]) {
    const headers = [...weeklyLabels(report), ...mtoHeaders(report)];
    const sizes = [189, 99, 102, 97, 62, 70, ...report.days.map(() => 47), 57, 55, 62];
    function line(values: Value[], level: MtoRow['level'] | 'header', note = '', height = 20) {
      let x = left;
      const head = level === 'header';
      const total = level === 'total';
      const bold = level !== 'type';
      const h = head ? 25 : height;
      values.forEach((value, i) => {
        const w = sizes[i];
        const shade =
          head || total
            ? ink
            : bold
              ? '#DCEAF4'
              : i === 5
                ? '#D8EFC5'
                : i >= 6 && i <= 12
                  ? '#FFF5A6'
                  : i === 13
                    ? '#BDE5F5'
                    : '#F3F7FA';
        doc.rect(x, y, w - 0.5, h - 0.5).fill(shade);
        if (level === 'type' && (i === 0 || i === 2)) {
          doc
            .font('body')
            .fontSize(8)
            .fillColor(ink)
            .text(fmt(value), x + 4, y + 5, { width: w - 8, height: h - 7, ellipsis: true });
        } else
          text(
            value,
            x + 4,
            y + (head ? 8 : 5),
            w - 8,
            head ? 7.5 : 8,
            bold || i === 13 || i === 15,
            head || total ? 'white' : ink,
            i >= 4,
          );
        x += w;
      });
      y += h;
      if (note) {
        text(note, left + 6, y + 2, width - 10, 8, false, '#854C00');
        y += 15;
      }
    }
    function begin() {
      start(report.week);
      text(
        'equipment' in report
          ? equipmentRule + ' ' + equipmentBalance
          : mtoRule + '   Previous + Week + Scope Δ = To date. Metres include known lengths only.',
        left,
        y,
        width,
        9,
        false,
        muted,
      );
      y += 19;
      for (const warning of warnings) {
        text(warning, left, y, width, 9, true, '#854C00');
        y += 17;
      }
      line(headers, 'header');
    }
    begin();
    if (!report.rows.length)
      text(
        'equipment' in report
          ? 'No equipment matches these filters.'
          : 'No cables match these filters.',
        left,
        y + 10,
        width,
      );
    for (const row of report.rows) {
      doc.font('body').fontSize(8);
      const height =
        row.level === 'type'
          ? Math.min(
              490,
              Math.max(
                20,
                Math.ceil(doc.heightOfString(weeklyText(row)[0], { width: sizes[0] - 8 })) + 10,
                Math.ceil(doc.heightOfString(weeklyText(row)[2], { width: sizes[2] - 8 })) + 10,
              ),
            )
          : 20;
      if (y + height + (row.note ? 15 : 0) > 774) {
        await setImmediate();
        begin();
      }
      line([...weeklyText(row), ...mtoValues(row)], row.level, row.note, height);
    }
  }
  async function workTables(domain: string) {
    const cable = domain === 'Cables';
    const rows = cable
      ? cableDetails(data.cableRows?.activity ?? [])
      : equipmentDetails(data.equipmentRows?.activity ?? []);
    const widths = cable ? [55, 109, 75, 92, 64, 65, 67] : [55, 89, 80, 141, 111, 51];
    const headers = cable
      ? [
          'Day / No.',
          'Tag / Type',
          'MTO / Qty',
          'FROM → TO',
          'Pulled / m',
          'FROM / TO',
          'Test / In scope',
        ]
      : [
          'Day',
          'Unit / Category',
          'State',
          'Member · installer · date',
          'Process points',
          'In scope',
        ];
    const day = (value?: string | null) => (value ? date(value) : '—');
    const counts = new Map<string, number>();
    for (const row of rows) {
      const key = 'operation' in row ? row.operation : row.metric;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    function heading(measure: string, count: number) {
      y += 12;
      text('Details  ·  Work  ·  ' + measure + ' (' + count + ')', left, y, width, 12, true);
      text('Scope at period close', left + width - 115, y + 4, 115, 8, false, muted, true);
      y += 22;
      block(y, 20, ink);
      let x = left;
      headers.forEach((value, i) => {
        text(value, x + 4, y + 5, widths[i] - 8, 7.5, true, '#FFFFFF');
        x += widths[i];
      });
      y += 20;
    }
    function wrap(value: string, i: number) {
      const lines: string[] = [];
      const available = widths[i] - 9;
      for (const paragraph of value.split('\n')) {
        let line = '';
        for (const word of paragraph.split(/\s+/)) {
          if (line && doc.widthOfString(line + ' ' + word) > available) {
            lines.push(line);
            line = '';
          }
          if (line) line += ' ';
          if (doc.widthOfString(word) <= available) line += word;
          else
            for (const char of word) {
              if (doc.widthOfString(line + char) > available) {
                lines.push(line);
                line = '';
              }
              line += char;
            }
        }
        lines.push(line);
      }
      return lines;
    }
    if (!rows.length) {
      if (y + 55 > 774) start(domain);
      text('Details', left, y + 12, width, 13, true);
      text('No work recorded for this period.', left, y + 35, width);
    }
    let previous = '';
    for (const [index, row] of rows.entries()) {
      let cells: string[], measure: string, key: string;
      if ('operation' in row) {
        const f = cableFields(row);
        key = row.operation;
        measure = f.measure;
        cells = [
          day(row.day) + '\n#' + row.number,
          f.tag + '\n' + (row.typeName ?? '—'),
          f.mto + '\nQty ' + fmt(row.quantity),
          f.route,
          day(row.dates.pulled) + '\n' + fmt(row.installLength),
          day(row.dates.connectedFrom) + '\n' + day(row.dates.connectedTo),
          day(row.dates.tested) + '\n' + f.scope,
        ];
      } else {
        const f = equipmentFields(row);
        key = row.metric;
        measure = f.measure;
        cells = [
          day(row.day),
          f.unit + '\n' + f.category,
          f.state + '\n' + day(row.date),
          f.members,
          f.points || '—',
          f.scope,
        ];
      }
      doc.font('body').fontSize(7.5);
      const columns = cells.map(wrap);
      const lines = Math.max(...columns.map((c) => c.length));
      let offset = 0;
      while (offset < lines) {
        let needsHeader = previous !== key;
        if (y + (needsHeader ? 54 : 0) + 8 + 10 * Math.min(lines - offset, 50) > 774) {
          await setImmediate();
          start(domain);
          needsHeader = true;
        }
        if (needsHeader) heading(measure, counts.get(key)!);
        previous = key;
        const take = Math.min(lines - offset, Math.floor((774 - y - 8) / 10));
        block(y, 8 + take * 10, index % 2 ? '#EFF5F9' : '#F9FBFD');
        let x = left;
        columns.forEach((column, i) => {
          column
            .slice(offset, offset + take)
            .forEach((line, j) => text(line, x + 4, y + 4 + j * 10, widths[i] - 8, 7.5));
          x += widths[i];
        });
        y += 8 + take * 10;
        offset += take;
      }
    }
  }

  for (const section of [data.cables, data.equipment]) {
    if (!section) continue;
    if ('weeklyMto' in section && section.weeklyMto) {
      await mtoPages(section.weeklyMto, section.warnings);
      continue;
    }
    if ('weekly' in section && section.weekly) {
      await mtoPages(section.weekly, section.warnings);
      continue;
    }
    const cable = 'types' in section;
    const domain = cable ? 'Cables' : 'Equipment';
    start(domain);
    const count = cable ? section.totals.issueCount : section.totals.closing.clarify.total;
    text('Summary', left, y, 150, 13, true);
    text(
      'Changes  ' + section.totals.changeCount + '     /     To clarify  ' + count,
      left + 156,
      y + 3,
      width - 156,
      9,
      true,
      blue,
      true,
    );
    y += 23;
    const row = table(
      ['Measure', 'Opening', 'Work', 'Changes', 'Closing', 'Scope', 'Remaining', 'Complete'],
      127,
      2,
    );
    if (cable) {
      const t = section.totals;
      for (const k of metrics) {
        const rate = t.completion[k];
        row([
          cableNames[k],
          t.opening[k],
          k === 'cables' ? null : t.work[k],
          t.changes[k],
          t.closing[k],
          rate?.scope,
          rate?.remaining,
          pct(rate?.fraction),
        ]);
      }
    } else {
      const t = section.totals;
      for (const k of equipmentMeasures) {
        const { done, total } = t.closing[k];
        const opening = t.opening[k];
        row([
          equipmentNames[k],
          opening.done + ' / ' + opening.total,
          t.work[k],
          t.changes[k] + ' / ' + t.scopeChanges[k],
          done,
          total,
          total - done,
          pct(section.coverage.closing && total ? done / total : null),
        ]);
      }
    }
    y += 8;
    text(
      cable
        ? 'Opening on ' + date(period.opening) + '   ·   Both ends marks the second termination.'
        : 'Opening and changes show completed / scope. Partial units are included in remaining.',
      left,
      y,
      width,
      8,
      false,
      muted,
    );
    y += 18;
    if (section.coverage.verifiedFrom) {
      text('Verified from ' + date(section.coverage.verifiedFrom), left, y, width, 8, true, blue);
      y += 17;
    }
    for (const warning of section.warnings) {
      doc.font('body').fontSize(8);
      const h = doc.heightOfString(warning, { width: width - 16 }) + 12;
      block(y, h, '#FFF1D6');
      doc.fillColor('#72420F').text(warning, left + 8, y + 6, { width: width - 16 });
      y += h + 4;
    }
    const columns = cable
      ? ['Period', 'Pulled', 'Metres', 'FROM', 'TO', 'Both ends', 'Tested', 'Scope Δ']
      : ['Period', 'Installation', 'Process', 'Our points', 'All points', 'Members'];
    function breakdown() {
      y += 10;
      text('Work by ' + period.groupBy, left, y, width, 13, true);
      y += 24;
      return table(columns, 132, -1);
    }
    let draw = breakdown();
    for (const b of section.breakdown) {
      if (y + 21 > 774) {
        await setImmediate();
        start(domain);
        draw = breakdown();
      }
      const range = span(b.from, b.to);
      const w = b.work;
      if ('pulled' in w && 'cables' in b.changes)
        draw([
          range,
          w.pulled,
          w.pulledMetres,
          w.connectedFrom,
          w.connectedTo,
          w.bothEnds,
          w.tested,
          b.changes.cables,
        ]);
      else if ('installation' in w) draw([range, ...equipmentMeasures.map((k) => w[k])]);
    }
    await workTables(domain);
  }
  doc.end();
  return result;
}
