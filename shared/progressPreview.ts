import { z } from 'zod';
import { reportQuery, detailsQuery, type CableReport } from './cableReport.js';
import {
  equipmentReportQuery,
  equipmentDetailsQuery,
  type EquipmentReport,
} from './equipmentReport.js';
import { detailFields, type ReportHeader } from './reportPeriod.js';

export const rulesVersion = 'WFC progress 1';
export const bothQuery = reportQuery.omit({ layout: true }).extend({
  scope: z.literal('both'),
  category: equipmentReportQuery.shape.category,
  installer: equipmentReportQuery.shape.installer,
});
export type BothQuery = z.infer<typeof bothQuery>;
export type PreviewQuery = BothQuery | CableReport['query'] | EquipmentReport['query'];
export type BothReport = Omit<ReportHeader, 'dataVersion'> & {
  query: BothQuery;
  cables?: CableReport;
  equipment?: EquipmentReport;
  dataVersion: string | null;
};

const combinedDetails = bothQuery.extend({
  domain: z.enum(['cables', 'equipment']),
  ...detailFields,
  metric: z.string().optional(),
  state: z.string().optional(),
});

// Forward only the chosen domain's filters. Its usual schema also checks
// metric, state and segment combinations, including bucket restrictions.
export function sectionQueries(q: BothQuery | z.infer<typeof combinedDetails>) {
  const cables = reportQuery.strip().parse({ ...q, scope: 'cables' });
  const equipment = equipmentReportQuery.strip().parse({ ...q, scope: 'equipment' });
  if (!('domain' in q)) return { cables, equipment };
  const { domain, segment, bucket, page, pageSize, dataVersion, metric, state } = q;
  const detail = {
    domain,
    segment,
    bucket,
    page,
    pageSize,
    dataVersion,
    metric,
    ...(state !== undefined && { state }),
  };
  return {
    cables: domain === 'cables' ? detailsQuery.parse({ ...cables, ...detail }) : cables,
    equipment:
      domain === 'equipment' ? equipmentDetailsQuery.parse({ ...equipment, ...detail }) : equipment,
  };
}
export const bothDetailsQuery = combinedDetails.refine((q) => {
  try {
    sectionQueries(q);
    return true;
  } catch {
    return false;
  }
});
export type BothDetailsQuery = z.infer<typeof bothDetailsQuery>;
export const previewSchema = z
  .union([reportQuery, equipmentReportQuery, bothQuery])
  .refine((q) => q.scope !== 'cables' || !q.layout || q.period === 'weekly');
export const detailSchema = z.union([detailsQuery, equipmentDetailsQuery, bothDetailsQuery]);

export const cableNames = {
  cables: 'Cable scope',
  pulled: 'Pulled',
  pulledMetres: 'Pulled length (m)',
  missingLengths: 'Pulls without length',
  connectedFrom: 'Connected FROM',
  connectedTo: 'Connected TO',
  terminatedEnds: 'Terminated ends',
  bothEnds: 'Both ends connected',
  tested: 'Tested',
};

export const equipmentNames = {
  installation: 'Installation',
  process: 'Process connections',
  points: 'Our process points',
  physical: 'Physical points',
  members: 'Member installations',
  clarify: 'To clarify',
};
