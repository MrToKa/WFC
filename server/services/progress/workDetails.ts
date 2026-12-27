import { metrics, type DetailRow, type Metric } from '../../../shared/cableReport.js';
import { equipmentMeasures, type EquipmentReportRow } from '../../../shared/equipmentReport.js';
import { cableNames, equipmentNames } from '../../../shared/progressPreview.js';

export function cableDetails(rows: DetailRow[]) {
  return [...rows].sort(
    (a, b) =>
      metrics.indexOf(a.operation as Metric) - metrics.indexOf(b.operation as Metric) ||
      a.day.localeCompare(b.day) ||
      a.number - b.number,
  );
}
const equipmentOrder = [...equipmentMeasures, 'clarify'];
export function equipmentDetails(rows: EquipmentReportRow[]) {
  return [...rows].sort(
    (a, b) =>
      equipmentOrder.indexOf(a.metric) - equipmentOrder.indexOf(b.metric) ||
      a.day.localeCompare(b.day) ||
      a.members[0].number - b.members[0].number,
  );
}
export function cableFields(r: DetailRow) {
  return {
    measure: cableNames[r.operation as Metric],
    tag: (r.tag || 'Cable #' + r.number) + (r.archived ? ' · Archived' : ''),
    route: (r.fromLocation ?? '—') + ' → ' + (r.toLocation ?? '—'),
    scope: r.inClosingScope ? 'Yes' : 'No',
    mto: r.mto ?? 'Unclassified',
  };
}
export function equipmentFields(r: EquipmentReportRow) {
  const first = r.members[0];
  return {
    measure: equipmentNames[r.metric],
    unit: r.assemblyCode ? 'Assembly ' + r.assemblyCode : first.tag,
    category: first.category[0].toUpperCase() + first.category.slice(1),
    state: r.state + ' · ' + r.work.done + '/' + r.work.total,
    members: r.members
      .map((m) =>
        [m.tag, m.orderNo, m.element, m.installedBy, m.installedDate ?? 'Pending']
          .filter(Boolean)
          .join(' · '),
      )
      .join('\n'),
    points: r.members
      .flatMap((m) =>
        m.points.map((p) =>
          [
            r.members.length > 1 ? m.tag : null,
            p.code,
            p.tag,
            p.installedBy,
            p.installedDate ?? 'Pending',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      )
      .join('\n'),
    scope: r.inClosingScope ? 'Yes' : 'No',
  };
}
