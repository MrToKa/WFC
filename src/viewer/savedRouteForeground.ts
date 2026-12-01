import type { PathFinderState } from '@/api/pathfinder';
import type { CableEndpointContext } from '@/api/pathfinderCableEndpoints';
import { isCanonicalPoint, type SavedRouteEndpoints } from '../../viewer-runtime/protocol.mjs';

export function savedRouteForeground(state: PathFinderState | null, projectId: string,
  cable: { id: string; cableWriteRevision: string; fromLocation: string | null; toLocation: string | null },
  endpoints: Partial<Record<'from' | 'to', CableEndpointContext | null>>) {
  const artifact = state?.artifacts[0];
  const endpointObjectIds = new Set<string>();
  const points: SavedRouteEndpoints = {};
  for (const end of ['from', 'to'] as const) {
    const context = endpoints[end], scope = context?.current, head = context?.head;
    const logicalName = end === 'from' ? cable.fromLocation : cable.toLocation;
    if (!context?.canBind || !scope || !head || !context.location || !artifact || !state
      || context.end !== end || context.projectId !== projectId || context.cableId !== cable.id
      || context.cableWriteRevision !== cable.cableWriteRevision || context.logicalKey !== logicalName?.normalize('NFC').trim().toUpperCase()
      || head.status !== 'confirmed' || head.locationRevision !== context.location.revision
      || scope.modelVersionId !== state.activeModel.modelVersionId || scope.selectionRevision !== state.activeModel.selectionRevision
      || scope.contentFingerprint !== state.activeModel.contentFingerprint || scope.artifactId !== artifact.id
      || scope.modelVersionId !== artifact.modelVersionId || scope.projectionSha256 !== artifact.snapshotSha256) continue;
    if (head.modelVersionId === scope.modelVersionId && head.artifactId === scope.artifactId
      && head.aggregateId === scope.aggregateId && head.captureFrameId === scope.captureFrameId
      && head.projectionSha256 === scope.projectionSha256 && isCanonicalPoint(head.pointProjectMetres))
      points[end] = [...head.pointProjectMetres];
    const display = context.reopenedObject ?? context.confirmedDisplaySelection;
    const ids = display?.sdkObjectIds ?? (display ? [display.sdkObjectId] : context.confirmedSelection ? [context.confirmedSelection.sdkObjectId] : []);
    for (const id of ids) endpointObjectIds.add(`dbid:${id}`);
  }
  return { points, endpointObjectIds };
}
