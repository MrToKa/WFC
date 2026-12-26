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
import { request } from './http';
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

export type PeriodQuery = ReportQuery | DetailsQuery | EquipmentReportQuery | EquipmentDetailsQuery;
export type PeriodResponse<T extends PeriodQuery> = T extends EquipmentDetailsQuery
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
    query.scope === 'equipment'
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
  return response;
}
