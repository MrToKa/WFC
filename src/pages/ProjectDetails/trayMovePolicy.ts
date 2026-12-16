import { z } from 'zod';
import type { RoutingPurposePolicy } from '@/api/pathfinderPolicies';
import type { TrayDrawingResponse } from '@/api/trayDrawing';
import {
  cableRoutingControlSchema,
  executionRoutingReasons,
  type CableRoutingControl,
} from '../../../shared/cableRoutingControl';
import { normalizeCatalogKey } from '../../../shared/pathfinderPurposePolicy';
import { normalizeCablePurpose, cablePurposeSchema } from '../../../shared/routingCablePurposes';

type DrawingCable = TrayDrawingResponse['data']['trayCables'][number];
const executionFacts = z.object({
  installLength: z.number().finite().nullable(),
  pullDate: z.string().nullable(),
  connectedFrom: z.string().nullable(),
  connectedTo: z.string().nullable(),
  tested: z.string().nullable(),
});
export type MovePolicy = Pick<RoutingPurposePolicy, 'projectId' | 'catalogRevision' | 'rules'>;
const drawingFields = [
  'id',
  'projectId',
  'cableId',
  'cableTypeId',
  'typeName',
  'purpose',
  'diameterMm',
  'weightKgPerM',
  'fromLocation',
  'toLocation',
  'routing',
  'updatedAt',
] as const;

/** The target rules must be the effective permissions for this specific tray.
 * Drawing categories group cables for placement only and never grant routing access. */
export function moveIssues(
  cable: DrawingCable,
  source: TrayDrawingResponse,
  target: TrayDrawingResponse,
  current: (DrawingCable & { routingControl?: CableRoutingControl }) | undefined,
  policy: MovePolicy | null,
): string[] {
  const { projectId } = source.snapshot;
  if (
    target.snapshot.projectId !== projectId ||
    cable.projectId !== projectId ||
    source.data.tray.projectId !== projectId ||
    target.data.tray.projectId !== projectId ||
    source.snapshot.projectTrayId !== source.data.tray.id ||
    target.snapshot.projectTrayId !== target.data.tray.id ||
    source.snapshot.catalogRevision !== target.snapshot.catalogRevision ||
    source.snapshot.drawingInputRevision !== target.snapshot.drawingInputRevision ||
    source.snapshot.drawingPolicyRevision !== target.snapshot.drawingPolicyRevision
  ) {
    return ['Drawings belong to different projects or revisions. Refresh the comparison.'];
  }
  if (!current || drawingFields.some((key) => cable[key] !== current[key])) {
    return ['Cable data no longer matches the drawing. Refresh the comparison.'];
  }
  const issues: string[] = [];
  const control = cableRoutingControlSchema.safeParse(current.routingControl);
  if (!control.success) issues.push('Routing protection could not be verified.');
  else if (control.data.manualProtected) issues.push('The manual route is protected.');
  const facts = executionFacts.safeParse(current);
  if (!facts.success) issues.push('Cable execution data could not be verified.');
  else if (executionRoutingReasons(facts.data, control.data?.executionLocked).length) {
    issues.push('Execution records or an execution lock protect this route.');
  }
  const purpose = normalizeCablePurpose(cable.purpose ?? '');
  const targetKey = normalizeCatalogKey(target.data.tray.purpose ?? '');
  if (!cablePurposeSchema.safeParse(purpose).success) {
    issues.push('The cable type needs a valid purpose.');
  } else if (!targetKey || targetKey !== target.snapshot.purposeKey) {
    issues.push('The destination tray purpose is missing or inconsistent.');
  } else if (
    !policy ||
    policy.projectId !== projectId ||
    policy.catalogRevision !== target.snapshot.catalogRevision
  ) {
    issues.push('Routing permissions are unavailable or out of date. Refresh the comparison.');
  } else {
    const rule = policy.rules.find((item) => item.purposeKey === targetKey);
    if (!rule) issues.push('No routing permission is configured for this tray purpose.');
    else if (!rule.allowedCategories.includes(purpose)) {
      issues.push(`${target.data.tray.name} does not permit cables with purpose “${purpose}”.`);
    }
  }
  return issues;
}
