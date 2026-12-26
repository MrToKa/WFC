import {
  equipmentReportQuery,
  equipmentDetailsQuery,
  type EquipmentReport,
  type EquipmentReportDetails,
  type EquipmentReportQuery,
  type EquipmentDetailsQuery,
} from '../../shared/equipmentReport';
import {
  reportQuery,
  detailsQuery,
  type ReportQuery,
  type DetailsQuery,
  type CableReport,
  type CableReportDetails,
} from '../../shared/cableReport';
import { downloadFile, request } from './http';
import {
  bothQuery,
  bothDetailsQuery,
  sectionQueries,
  type BothDetailsQuery,
  type BothQuery,
  type BothReport,
  type PreviewQuery,
} from '../../shared/progressPreview';
import {
  progressQuery,
  type CableProgressReport,
  type ProgressQuery,
} from '../../shared/progressReport';

export async function fetchCableProgress(
  projectId: string,
  token: string,
  query: ProgressQuery,
  signal: AbortSignal,
) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const report = await request<CableProgressReport>(
    '/api/projects/' + projectId + '/progress/overview?' + params,
    { token, signal },
  );
  if (
    projectId !== report.projectId ||
    JSON.stringify(progressQuery.parse(report.query)) !== JSON.stringify(progressQuery.parse(query))
  )
    throw Error('Mismatched cable progress');
  return report;
}

export type PeriodQuery =
  | BothQuery
  | BothDetailsQuery
  | ReportQuery
  | DetailsQuery
  | EquipmentReportQuery
  | EquipmentDetailsQuery;
export type PeriodResponse<T extends PeriodQuery> = T extends BothDetailsQuery
  ? EquipmentReportDetails | CableReportDetails
  : T extends BothQuery
    ? BothReport
    : T extends EquipmentDetailsQuery
      ? EquipmentReportDetails
      : T extends EquipmentReportQuery
        ? EquipmentReport
        : T extends DetailsQuery
          ? CableReportDetails
          : CableReport;
export async function fetchPeriod<T extends PeriodQuery>(
  projectId: string,
  token: string,
  query: T,
  signal: AbortSignal,
) {
  const details = 'segment' in query;
  const schema =
    query.scope === 'both'
      ? details
        ? bothDetailsQuery
        : bothQuery
      : query.scope === 'equipment'
        ? details
          ? equipmentDetailsQuery
          : equipmentReportQuery
        : details
          ? detailsQuery
          : reportQuery;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const response = await request<PeriodResponse<T>>(
    '/api/projects/' + projectId + '/progress/' + (details ? 'details' : 'report') + '?' + params,
    { token, signal },
  );
  if (
    response.projectId !== projectId ||
    JSON.stringify(schema.parse(response.query)) !== JSON.stringify(schema.parse(query)) ||
    ('dataVersion' in query && query.dataVersion && response.dataVersion !== query.dataVersion)
  )
    throw Error('Mismatched report');
  if (query.scope === 'both') {
    const sections = sectionQueries(query);
    if ('domain' in query) {
      // The tables use the same domain-specific query shape in all scopes.
      response.query = sections[query.domain];
    } else {
      const both = response as BothReport;
      for (const key of ['cables', 'equipment'] as const) {
        const part = both[key];
        if (
          part &&
          (part.projectId !== projectId ||
            part.timeZone !== both.timeZone ||
            part.period.from !== both.period.from ||
            part.period.to !== both.period.to ||
            JSON.stringify(
              (key === 'cables' ? reportQuery : equipmentReportQuery).parse(part.query),
            ) !== JSON.stringify(sections[key]))
        )
          throw Error('Mismatched report section');
      }
      if ((!both.cables || !both.equipment) && both.dataVersion) throw Error('Incomplete report');
    }
  }
  return response;
}

export function exportPeriod(
  projectId: string,
  token: string,
  query: PreviewQuery,
  dataVersion: string,
  signal: AbortSignal,
  format: 'xlsx' | 'pdf' = 'xlsx',
) {
  const params = new URLSearchParams({ dataVersion });
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, value);
  return downloadFile(
    '/api/projects/' + projectId + '/progress/export.' + format + '?' + params,
    token,
    'Could not export the report.',
    signal,
  );
}
