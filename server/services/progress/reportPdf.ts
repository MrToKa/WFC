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
  const { period, query, timeZone } = preview;
  const label = stamp ? issueLabel(stamp) : 'CURRENT PREVIEW';
  const doc = new PDFDocument({
    size: 'A4',
    margin: 0,
    autoFirstPage: false,
    info: {
      Title: project.number + ' · Installation progress · ' + label,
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
    width = 527;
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
    doc.image(resolve('Template files', 'report-assets', 'acs-logo.png'), left, 30, { width: 119 });
    text(label, 290, 27, 271, 13, true, blue, true);
    text(
      (stamp?.scheduled ? 'Scheduled · ' : '') +
        (stamp?.issuedAt ?? preview.generatedAt).replace('T', ' ').slice(0, 16) +
        ' UTC',
      258,
      46,
      303,
      8,
      false,
      muted,
      true,
    );
    block(70, 2, blue);
    text(project.number + '   /   ' + project.name, left, 85, width, 11, true);
    text('Installation progress', left, 106, 335, 22, true);
    text(domain, left + 314, 110, 213, 17, true, blue, true);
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
    text('Page ' + ++page, 490, 795, 71, 8, true, ink, true);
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
  for (const section of [data.cables, data.equipment]) {
    if (!section) continue;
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
  }
  doc.end();
  return result;
}
