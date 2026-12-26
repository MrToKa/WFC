import { z } from 'zod';
import { previewSchema, type PreviewQuery } from './progressPreview.js';
import { detailFields } from './reportPeriod.js';

export const issueRequest = z
  .object({ query: previewSchema, dataVersion: detailFields.dataVersion.unwrap() })
  .strict();
export const archiveScope = z.enum(['cables', 'equipment', 'both']);
export type IssueStamp = {
  number: number;
  revision: number;
  author: string;
  issuedAt: string;
  scheduled: boolean;
};
export type IssuedReport = IssueStamp & {
  id: string;
  query: PreviewQuery;
  from: string;
  to: string;
  dataVersion: string;
};
export type ProgressSchedule = {
  id: string;
  query: PreviewQuery;
  nextOn: string;
  author: string;
  error: string | null;
};
export type IssueList = {
  projectId: string;
  scope: PreviewQuery['scope'];
  issues: IssuedReport[];
  more: boolean;
  schedules: ProgressSchedule[];
};
export function issueLabel(issue: Pick<IssueStamp, 'number' | 'revision'>) {
  return (
    'PR-' + String(issue.number).padStart(4, '0') + '-R' + String(issue.revision).padStart(2, '0')
  );
}
export function filterLabel(query: PreviewQuery) {
  return (
    Object.entries(query)
      .filter(
        ([key, value]) =>
          value !== undefined &&
          !['layout', 'scope', 'period', 'anchor', 'groupBy', 'from', 'to'].includes(key),
      )
      .map(([key, v]) => key + ' = ' + v)
      .join(', ') || 'All'
  );
}
