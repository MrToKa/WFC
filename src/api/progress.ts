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
