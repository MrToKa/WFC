import type { Workbook } from 'exceljs';
import type { PilotReport } from './report';
import { label, scopeLabels } from './reportLabels';

type Cell = string | number | null | undefined;
type Column = [heading: string, width: number];

function addSheet(workbook: Workbook, name: string, columns: Column[], rows: Cell[][], filter = false) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns.map(([header, width]) => ({
    header, width, style: { alignment: { vertical: 'top', wrapText: true } },
  }));
  sheet.addRows(rows);
  const header = sheet.getRow(1);
  header.height = 30;
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF174A70' } };
  header.alignment = { vertical: 'middle', wrapText: true };
  if (filter) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: sheet.rowCount, column: columns.length },
    };
  }
  return sheet;
}

function formatDocuments(documents: PilotReport['unresolved'][number]['documents'] = []) {
  return documents.map(({ source, page }) => page === null ? source : `${source} · p. ${page}`).join('\n');
}

export async function buildPilotReportWorkbook(report: PilotReport) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  const { summary, quality } = report;
  const metricColumns: Column[] = [['Metric', 42], ['Value', 72]];
  addSheet(workbook, 'Summary', metricColumns, [
    ['Reconciliation status', scopeLabels[report.scopeStatus]],
    ['Data as of (ISO 8601)', report.capturedAt],
    ['Model', report.modelLabel],
    ['Project (ID)', report.projectId],
    ['Total locations', summary.locations],
    ['Assigned locations', summary.assigned],
    ['Preserved locations', summary.preserved],
    ['Other valid project assignments', summary.otherReady],
    ['Locations to review', summary.unresolved],
    ['Total cables', summary.cables],
    ['Routed cables', summary.routed],
    ['Unrouted cables', summary.unrouted],
    ['Protected manual routes', summary.manualProtected],
    ['Changed tags', summary.changedTags],
  ]);

  const checks = addSheet(workbook, 'Checks and costs', metricColumns, quality ? [
    ['Data as of (ISO 8601)', quality.capturedAt],
    ['Model version (ID)', quality.modelVersionId],
    ['Pages analyzed', quality.pagesAnalyzed],
    ['Total pages', quality.pagesTotal],
    ['Locations checked', quality.locationsChecked],
    ['Confirmed assignments', quality.verifiedBindings],
    ['Locations to review', quality.reviewLocations],
    ['Successful automatic checks', quality.checksPassed],
    ['Total automatic checks', quality.checksTotal],
    ['Requests to OpenAI', quality.apiAttempts],
    ['Estimated cost (USD)', quality.estimatedUsd],
    ['Limit (USD)', quality.ceilingUsd],
    ['Reuse rate', quality.cacheHitRate ?? 'No data'],
  ] : [['Status', 'No checks or cost data have been published.']]);
  if (typeof quality?.cacheHitRate === 'number') {
    checks.getCell(checks.rowCount, 2).numFmt = '0.0%';
  }

  addSheet(workbook, 'Locations to review', [
    ['Location', 32], ['Status', 24], ['Reason', 45], ['Next action', 52],
    ['Cables and endpoints', 42], ['Conflicting loops', 28], ['Model candidates', 45],
    ['Documents', 50], ['Location (ID)', 38],
  ], report.unresolved.map(item => [
    item.name, label(item.status), label(item.reason), item.nextAction,
    item.cables.map(cable => `${cable.tag || cable.id} (${cable.side})`).join('\n'),
    item.conflictingCableLoops?.join('\n'),
    item.candidates.map(candidate => [candidate.tag, candidate.objectIds.join(', ')].filter(Boolean).join(' · ')).join('\n'),
    formatDocuments(item.documents), item.locationId,
  ]), true);

  addSheet(workbook, 'Cables to review', [
    ['Cable', 28], ['From', 30], ['To', 30], ['Reason', 48], ['Latest job status', 26],
    ['Latest job message', 50], ['Latest job (ID)', 38], ['Cable (ID)', 38],
  ], report.routingBlocked.map(cable => [
    cable.tag || cable.id, cable.from, cable.to, label(cable.reason), cable.latestJobStatus,
    cable.latestJobMessage, cable.latestJobId, cable.id,
  ]), true);

  addSheet(workbook, 'Assignment history', [
    ['Location', 30], ['Status', 24], ['Equipment tag', 28], ['Evidence', 45],
    ['Documents', 50], ['Model objects (ID)', 28], ['Location (ID)', 38], ['Assignment (ID)', 38],
    ['Confirmation (ID)', 38], ['Routing impact (ID)', 38], ['Submission status', 28],
    ['Routing job status', 28], ['Routing job (ID)', 38],
  ], (report.audit ?? report.assigned).map(item => [
    item.name, label(item.status), item.equipmentTag, label(item.evidence), formatDocuments(item.documents),
    item.objectIds.join(', '), item.locationId, item.bindingId, item.receiptId, item.impactId,
    item.dispatchStatus, item.jobStatus, item.jobId,
  ]), true);

  return workbook;
}

export async function downloadPilotReport(report: PilotReport, targetDocument: Document) {
  const workbook = await buildPilotReportWorkbook(report);
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const anchor = targetDocument.createElement('a');
  const timestamp = new Date(report.capturedAt).toISOString().slice(0, 19).replaceAll(':', '-');
  anchor.download = `GVL244-pilot-report-${timestamp}Z.xlsx`;
  anchor.hidden = true;
  const urlApi = URL;
  const url = urlApi.createObjectURL(blob);
  anchor.href = url;
  try {
    targetDocument.body.append(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => urlApi.revokeObjectURL(url), 1000);
  }
}
