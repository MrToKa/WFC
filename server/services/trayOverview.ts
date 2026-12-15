import type { z } from 'zod';
import type { projectDrawingMetricsSchema } from '../../shared/trayDrawingSnapshot.js';
import { capacity, type OverviewData } from '../../shared/projectOverview.js';

type Drawing = z.infer<typeof projectDrawingMetricsSchema>;
type Measurements = Pick<Drawing, 'revisions' | 'provenance' | 'freeSpaceByTrayId'> & {
  project: {
    id: string;
    cableLayout: Pick<Drawing['project']['cableLayout'], 'minFreeSpacePercent' | 'maxFreeSpacePercent'>;
  };
  trays: (Parameters<typeof capacity>[0] & { id: string })[];
};
type Counts = OverviewData['trays'];
type Revisions = Measurements['revisions'];
// Only retain totals from completed, authorized Trays reads. A cache miss must
// never start drawing work or turn an unknown count into a zero.
const summaries = new Map<string, { revisions: Revisions; counts: Counts }>();

export function rememberMeasurements(metrics: Measurements) {
  const { project, trays, revisions, provenance, freeSpaceByTrayId } = metrics;
  const { minFreeSpacePercent: min, maxFreeSpacePercent: max } = project.cableLayout;
  const widths = new Map(provenance.map((item) => [item.trayId, item.widths]));
  let measured = 0,
    below = 0,
    over = 0;
  for (const tray of trays) {
    const { status } = capacity(tray, freeSpaceByTrayId[tray.id], widths.get(tray.id), min, max);
    if (status === 'No data' || status === 'Not verified') continue;
    measured++;
    if (status === 'Below reserve') below++;
    if (status === 'Over capacity') over++;
  }
  summaries.delete(project.id);
  if (summaries.size >= 256) summaries.delete(summaries.keys().next().value!);
  summaries.set(project.id, {
    revisions,
    counts: {
      trays: trays.length,
      measured,
      below: measured && min !== null ? below : null,
      over: measured ? over : null,
      measuredAt: new Date().toISOString(),
    },
  });
}

export function trayCounts(projectId: string, trays: number, current: Revisions): Counts {
  const saved = summaries.get(projectId);
  if (
    saved &&
    saved.counts.trays === trays &&
    saved.revisions.catalogRevision === current.catalogRevision &&
    saved.revisions.drawingInputRevision === current.drawingInputRevision &&
    saved.revisions.drawingPolicyRevision === current.drawingPolicyRevision
  )
    return saved.counts;
  return { trays, measured: 0, below: null, over: null, measuredAt: null };
}
