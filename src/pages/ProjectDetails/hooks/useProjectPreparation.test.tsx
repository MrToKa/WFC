import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/api/pathfinderPreparation';
import { preparationFixture, preparationIds as ids } from '@/test/preparationFixtures';
import { useProjectPreparation } from './useProjectPreparation';
import { ViewerAccessError } from '@/viewer/sessionApi';
import type { usePathFinder } from './usePathFinder';
import {completedEvidenceFixture,geometryTraceFixture,geometryTraceRuntimeFixture} from '@/test/geometryTraceFixtures';
import {saveCaptureEvidence,createGeometryTrace,fetchGeometryTraces,fetchGeometryTraceManifest,fetchGeometryTraceRuntime,GeometryTraceApiError,
  type GeometryTraceManifest} from '@/api/pathfinderGeometryTrace';
import { bindCompletedCaptureEvidence } from '../../../../viewer-runtime/capture-evidence.mjs';
import type { PathFinderState } from '@/api/pathfinder';
import { PREPARATION_MATCHING_POLICY } from '../../../../viewer-runtime/preparation-input.mjs';
import { validateTrayIdentityRequest, type TrayIdentityRequest } from '../../../../viewer-runtime/tray-identity.mjs';
import type { PreparationDiscoveryPage, PreparationDiscoveryRequest } from '../../../../viewer-runtime/preparation-input.mjs';
import type { ProjectPreparationViewer } from './usePathFinder';
import * as discoveryCollection from './collectPreparationDiscovery';
import type { PreparationContext, PreparationDiscovery, PreparationSession } from '../../../../shared/pathfinderPreparation';
import { prepareAssignedCadNetwork, synchronizeAssignedCadTrays } from '@/api/cadNetworkPreparation';
type HumanPreparationSession = Extract<PreparationSession, {schemaVersion:'wfc.pf.preparation-session.v1'}>;
vi.mock('../../../../viewer-runtime/capture-evidence.mjs', async original => {
  const actual = await original<typeof import('../../../../viewer-runtime/capture-evidence.mjs')>();
  return { ...actual, bindCompletedCaptureEvidence: vi.fn(actual.bindCompletedCaptureEvidence) };
});
vi.mock('@/api/pathfinderGeometryTrace',async original=>({...await original<typeof import('@/api/pathfinderGeometryTrace')>(),saveCaptureEvidence:vi.fn(),createGeometryTrace:vi.fn(),fetchGeometryTraces:vi.fn(),fetchGeometryTraceManifest:vi.fn(),fetchGeometryTraceRuntime:vi.fn()}));
vi.mock('@/api/cadNetworkPreparation', () => ({ prepareAssignedCadNetwork: vi.fn(), synchronizeAssignedCadTrays: vi.fn() }));
vi.mock('@/api/pathfinderPreparation', async (original) => ({
  ...(await original<typeof api>()),
  fetchPreparationContext: vi.fn(),
  fetchPreparationIndex: vi.fn(),
  fetchPreparationSession: vi.fn(),
  createPreparation: vi.fn(),
  savePreparationResolution: vi.fn(),
  saveTrayMatches: vi.fn(),
  uploadPreparationPart: vi.fn(),
  mutatePreparation: vi.fn(),
}));
function setup() {
  const fixture = preparationFixture();
  vi.mocked(prepareAssignedCadNetwork).mockRejectedValue(new Error('Unexpected CAD network preparation'));
  vi.mocked(synchronizeAssignedCadTrays).mockResolvedValue({designId:ids.session,modelVersionId:fixture.context.scope.modelVersionId,synchronizedRoutes:0});
  vi.mocked(fetchGeometryTraceRuntime).mockResolvedValue(geometryTraceRuntimeFixture());
  vi.mocked(fetchGeometryTraces).mockImplementation(async (projectId, _token, offset = 0) => ({ schemaVersion: 'wfc.pf.geometry-trace-list.v1', projectId, offset, nextOffset: null, traces: [] }));
  vi.mocked(fetchGeometryTraceManifest).mockRejectedValue(new GeometryTraceApiError('GEOMETRY_TRACE_NOT_FOUND', 404, 'No trace', 'refused'));
  vi.mocked(createGeometryTrace).mockRejectedValue(new Error('Unexpected trace creation'));
  vi.mocked(api.fetchPreparationContext).mockResolvedValue(fixture.context);
  vi.mocked(api.fetchPreparationIndex).mockResolvedValue({
    schemaVersion: 'wfc.pf.preparation-index.v1',
    sessions: [
      {
        id: ids.session,
        state: 'planned',
        sessionRevision: '1',
        createdAt: fixture.session.createdAt,
        idempotencyKey: ids.login,
      },
    ],
  });
  vi.mocked(api.fetchPreparationSession).mockResolvedValue(fixture.session);
  vi.mocked(api.saveTrayMatches).mockResolvedValue({ schemaVersion: 'wfc.pf.preparation-tray-matches-receipt.v1',
    idempotencyKey: ids.login, commandSha256: 'd'.repeat(64),
    resolutionRevision: fixture.context.scope.resolutionRevision, results: [{ projectTrayId: ids.tray, status: 'assigned', rootObjectIds: ['dbid:1'] }],
    counts: { assigned: 1, kept: 0, missing: 0, ambiguous: 0 }, duplicate: false });
  const pf = {
    preparationAccess: {
      projectId: ids.project,
      loadedProjectId: ids.project,
      token: 'login',
      isAdmin: true,
    },
    preparationViewerGeneration: 1,
    viewerPhase: 'ready',
    cancelOperation: vi.fn(),
    refresh: vi.fn(),
    reloadViewer: vi.fn(),
    runProjectPreparation: vi.fn(async (_expected, operation) =>
      operation({
        assertCurrent: () => {},
        capture: vi.fn().mockResolvedValue({ snapshot: { synthetic: true },summary:{} }),
      }),
    ),
  } as unknown as ReturnType<typeof usePathFinder>;
  return { ...fixture, pf };
}
beforeEach(() => vi.clearAllMocks());
function withModel(pf: ReturnType<typeof usePathFinder>, scope: ReturnType<typeof preparationFixture>['context']['scope']) {
  const data: PathFinderState = { schemaVersion: 1, projectId: ids.project, registryRevision: scope.locationRegistryRevision,
    activeModel: { modelVersionId: scope.modelVersionId, selectionRevision: scope.selectionRevision, contentFingerprint: scope.contentFingerprint },
    settings: { revision: '1', connectionGap: '1', secondaryTrayLength: '7', endConnectionLength: '5', additionalBendingPercent: '10' },
    cables: [], locations: [], artifacts: [], jobs: [], proposals: [] };
  return { ...pf, data };
}
function withNetworkArtifact(pf: ReturnType<typeof usePathFinder>, context: PreparationContext) {
  const current = withModel(pf, context.scope), aggregate = context.currentAggregate;
  return { ...current, data: { ...current.data!, artifacts: aggregate ? [{ id: aggregate.artifactId, modelVersionId: aggregate.modelVersionId,
    snapshotSha256: aggregate.projection.sha256 } as PathFinderState['artifacts'][number]] : [] } };
}

function automaticSetup() {
  const fixture = setup();
  const store = { context: structuredClone(fixture.context), sessions: new Map<string, PreparationSession>(),
    traces: new Map<string, GeometryTraceManifest>(),
    runtime: geometryTraceRuntimeFixture(),
    skippedTrays: [] as Array<{projectTrayId:string;reason:'TRAY_ROOT_MISSING'|'TRAY_ROOT_AMBIGUOUS'}> };
  const discovery: PreparationDiscovery = {
    schemaVersion: 'wfc.pf.discovery-report.v1', modelVersionId: store.context.scope.modelVersionId,
    contentFingerprint: store.context.scope.contentFingerprint, selectionRevision: store.context.scope.selectionRevision,
    matchingPolicyVersion: PREPARATION_MATCHING_POLICY,
    visibilityScope: { schemaVersion: 'wfc.pf.sdk-display-visibility.v1', basis: 'sdk-display-before-pf-appearance', contentSha256: 'a'.repeat(64) },
    endpointScope: { schemaVersion: 'wfc.pf.endpoint-discovery-scope.v1', mode: 'not-requested' },
    complete: true, propertyScan: null, objects: fixture.session.plan.objectManifest,
    trays: [{ projectTrayId: ids.tray, candidateRootObjectIds: ['dbid:1'] }], endpointCandidates: [],
  };
  const discover = vi.spyOn(discoveryCollection, 'collectPreparationDiscovery').mockResolvedValue(discovery);
  const capture = vi.fn().mockResolvedValue({ snapshot: { synthetic: true }, summary: {} });
  vi.mocked(fixture.pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation({
    assertCurrent: () => {}, capture, discover: vi.fn(), readSelection: vi.fn(), readTrayRootSelection: vi.fn(),
    captureBarriers: vi.fn(), publishBarriers: vi.fn(),
  }));
  const makeSession = (id = crypto.randomUUID()): HumanPreparationSession => ({
    ...structuredClone(fixture.session), id, createdAt: new Date().toISOString(),
    plan: { ...structuredClone(fixture.session.plan), ...store.context.scope, id,
      requestedScope: { ...structuredClone(fixture.session.plan.requestedScope),
        scopeKind: 'server-requested-project-routing-only',
        endpointScope: { schemaVersion: 'wfc.pf.endpoint-discovery-scope.v1', mode: 'not-requested' },
        endpointNames: [...store.context.endpointNames], unresolvedTrayPolicy: 'skip', skippedTrays: [...store.skippedTrays],
        excludedProjectTrayIds: store.skippedTrays.map(tray => tray.projectTrayId),
      } },
  });
  vi.mocked(api.fetchPreparationContext).mockImplementation(async () => structuredClone(store.context));
  vi.mocked(api.fetchPreparationIndex).mockImplementation(async () => ({ schemaVersion: 'wfc.pf.preparation-index.v1',
    sessions: [...store.sessions.values()].reverse().map(session => ({ id: session.id, state: session.state,
      sessionRevision: session.sessionRevision, createdAt: session.createdAt, idempotencyKey: ids.login })) }));
  vi.mocked(api.fetchPreparationSession).mockImplementation(async (_project, _token, id) => {
    const session = store.sessions.get(id); if (!session) throw Error('Unknown fixture session'); return structuredClone(session);
  });
  const createKeys = new Map<string, string>();
  const create = vi.fn(async (_project: string, _token: string, input: api.PreparationCreate) => {
    const previous = createKeys.get(input.idempotencyKey); if (previous) return structuredClone(store.sessions.get(previous)!);
    const session = makeSession(); store.sessions.set(session.id, session); createKeys.set(input.idempotencyKey, session.id); return structuredClone(session);
  });
  vi.mocked(api.createPreparation).mockImplementation(create);
  const commitPart = (sessionId: string) => {
    const session = store.sessions.get(sessionId)!;
    if (session.schemaVersion !== 'wfc.pf.preparation-session.v1') throw Error('Expected a human fixture session');
    const committed = { ...structuredClone(fixture.committed), sessionId, sessionPlanSha256: session.plan.orderedPlanSha256 };
    store.sessions.set(sessionId, { ...session, state: 'collecting', sessionRevision: '2', parts: [committed],
      coverage: { expectedParts: 1, committedParts: 1, requestedScopeComplete: true, missingPartIds: [] } });
    return { schemaVersion: 'wfc.pf.preparation-part-receipt.v1' as const, part: committed, sessionRevision: '2', duplicate: false };
  };
  vi.mocked(api.uploadPreparationPart).mockImplementation(async (_project, _token, sessionId) => commitPart(sessionId));
  const publishSession = (session: PreparationSession) => {
    const aggregateId = crypto.randomUUID(), registryRevision = String(BigInt(store.context.scope.locationRegistryRevision) + 1n);
    const aggregate: NonNullable<PreparationContext['currentAggregate']> = {
      ...store.context.scope, schemaVersion: 'wfc.pf.geometry-aggregate.v1', id: aggregateId, projectId: ids.project, sessionId: session.id,
      artifactId: crypto.randomUUID(), geometryRevision: '1', sourceLocationRegistryRevision: session.plan.locationRegistryRevision,
      locationRegistryRevision: registryRevision, coordinateFrameId: session.plan.coordinateFrameId,
      orderedPlanSha256: session.plan.orderedPlanSha256, orderedScopeSha256: session.plan.requestedScope.scopeSha256,
      partReferences: session.plan.partPlan.map(part => ({ partId: part.partId, partIndex: part.partIndex, payloadSha256: fixture.committed.payloadSha256 })),
      projection: { schemaVersion: 'synthetic', payloadRef: crypto.randomUUID(), sha256: 'a'.repeat(64), bytes: 1 },
      traceIndex: { schemaVersion: 'synthetic', payloadRef: crypto.randomUUID(), sha256: 'b'.repeat(64), bytes: 1 },
      counts: { objects: 1, physicalLeaves: 1, fragments: 1, vertices: 3, triangles: 1 }, requestedScopeComplete: true,
      wholePlantGeometry: false, engineVersion: 'fixture', rulesVersion: 'fixture', diagnostics: [], engineeringAccepted: false,
      nativeParity: 'not-performed', publishedAt: new Date().toISOString(),
    };
    store.context = { ...store.context, scope: { ...store.context.scope, locationRegistryRevision: registryRevision }, currentAggregate: aggregate };
    store.sessions.set(session.id, { ...session, state: 'published', sessionRevision: '3', recovery: null, publishedAggregateId: aggregateId });
    return { schemaVersion: 'wfc.pf.preparation-publication.v1' as const, sessionId: session.id, aggregate, duplicate: false };
  };
  vi.mocked(api.mutatePreparation).mockImplementation(async (_project, _token, sessionId, operation) => {
    if (operation !== 'publish') throw Error('Unexpected fixture cancellation'); return publishSession(store.sessions.get(sessionId)!);
  });
  vi.mocked(api.savePreparationResolution).mockImplementation(async (_project, _token, input) => {
    const revision = String(BigInt(store.context.scope.resolutionRevision) + 1n);
    const resolution = { id: crypto.randomUUID(), projectTrayId: input.projectTrayId, mode: 'roots' as const,
      rootObjectIds: [...input.rootObjectIds], reason: input.reason, actorId: ids.actor, createdAt: new Date().toISOString(), scope: input.expected };
    store.context = { ...store.context, scope: { ...store.context.scope, resolutionRevision: revision },
      resolutions: [...store.context.resolutions.filter(saved => saved.projectTrayId !== input.projectTrayId), resolution] };
    return { schemaVersion: 'wfc.pf.preparation-resolution-receipt.v1', resolutionRevision: revision, resolution, duplicate: false };
  });
  vi.mocked(api.saveTrayMatches).mockImplementation(async (_project, _token, input) => {
    const results: api.PreparationTrayMatchesReceipt['results'] = input.matches.map(match => ({ projectTrayId: match.projectTrayId,
      rootObjectIds: [...match.rootObjectIds], status: store.context.resolutions.some(saved => saved.projectTrayId === match.projectTrayId)
        ? 'kept' : match.rootObjectIds.length === 1 ? 'assigned' : match.rootObjectIds.length ? 'ambiguous' : 'missing' }));
    const counts = { assigned: 0, kept: 0, missing: 0, ambiguous: 0 };
    for (const result of results) {
      counts[result.status]++;
      if (result.status === 'assigned') store.context.resolutions.push({ id: crypto.randomUUID(), projectTrayId: result.projectTrayId,
        mode: 'roots', rootObjectIds: [...result.rootObjectIds], reason: 'Automatically matched project tray', actorId: ids.actor,
        createdAt: new Date().toISOString(), scope: { ...input.expected } });
    }
    if (counts.assigned) store.context.scope.resolutionRevision = String(BigInt(store.context.scope.resolutionRevision) + BigInt(counts.assigned));
    return { schemaVersion: 'wfc.pf.preparation-tray-matches-receipt.v1', idempotencyKey: input.idempotencyKey, commandSha256: 'd'.repeat(64), resolutionRevision: store.context.scope.resolutionRevision, results, counts, duplicate: false };
  });
  const makeTrace = (aggregate = store.context.currentAggregate!): GeometryTraceManifest => ({
    ...structuredClone(geometryTraceFixture().manifest), id: crypto.randomUUID(), projectId: aggregate.projectId,
    aggregateId: aggregate.id, modelVersionId: aggregate.modelVersionId, sessionId: aggregate.sessionId,
    geometryRevision: aggregate.geometryRevision, captureFrameId: aggregate.coordinateFrameId,
    projection: { payloadRef: aggregate.projection.payloadRef, sha256: aggregate.projection.sha256, bytes: aggregate.projection.bytes },
    counts: { ...geometryTraceFixture().manifest.counts, objects: aggregate.counts.objects, segments: aggregate.counts.physicalLeaves },
    runtimeFingerprint: structuredClone(store.runtime.runtimeFingerprint),
  });
  vi.mocked(fetchGeometryTraceRuntime).mockImplementation(async () => structuredClone(store.runtime));
  vi.mocked(fetchGeometryTraces).mockImplementation(async (projectId, _token, offset = 0) => ({ schemaVersion: 'wfc.pf.geometry-trace-list.v1',
    projectId, offset, nextOffset: null, traces: [...store.traces.values()].map(({ id, projectId, modelVersionId, aggregateId, geometryRevision, derivationVersion, counts, contentSha256, createdAt }) =>
      ({ id, projectId, modelVersionId, aggregateId, geometryRevision, derivationVersion, counts, contentSha256, createdAt })) }));
  vi.mocked(fetchGeometryTraceManifest).mockImplementation(async (_project, _token, id) => {
    const manifest = [...store.traces.values()].find(trace => trace.id === id); if (!manifest) throw new GeometryTraceApiError('GEOMETRY_TRACE_NOT_FOUND', 404, 'No trace', 'refused');
    return structuredClone(manifest);
  });
  const traceKeys = new Map<string, string>();
  const createTrace = vi.fn(async (_project: string, _token: string, command: Parameters<typeof createGeometryTrace>[2]) => {
    const known = store.traces.get(command.aggregateId);
    if (known) { traceKeys.set(command.idempotencyKey, known.id); return { schemaVersion: 'wfc.pf.geometry-trace-receipt.v1' as const, trace: structuredClone(known), duplicate: true }; }
    const trace = makeTrace(); store.traces.set(trace.aggregateId, trace); traceKeys.set(command.idempotencyKey, trace.id);
    return { schemaVersion: 'wfc.pf.geometry-trace-receipt.v1' as const, trace: structuredClone(trace), duplicate: false };
  });
  vi.mocked(createGeometryTrace).mockImplementation(createTrace);
  return { ...fixture, store, makeSession, publishSession, capture, discover, discovery, create, commitPart, makeTrace, createTrace };
}
describe('project preparation lifecycle', () => {
  it('manual tray discovery does not read endpoint properties or ancestors even with project From/To names', async () => {
    const { pf, context } = setup();
    vi.mocked(api.fetchPreparationContext).mockResolvedValue({ ...context, endpointNames: ['TAG-1'] });
    const discover = vi.fn(async (request: PreparationDiscoveryRequest): Promise<PreparationDiscoveryPage> => ({
      schemaVersion: 'wfc.pf.viewer-discovery.v1', mode: request.mode, rootObjectId: request.rootObjectId,
      names: request.names, cursor: request.cursor, matchingPolicyVersion: PREPARATION_MATCHING_POLICY,
      visibilityScope: { schemaVersion: 'wfc.pf.sdk-display-visibility.v1', basis: 'sdk-display-before-pf-appearance', contentSha256: 'a'.repeat(64) },
      indexedObjectCount: 1, ...(request.includeProperties ? { includeProperties: true } : {}),
      propertyScan: request.includeProperties ? { attemptedObjectCount: 1, returnedObjectCount: 1, omittedObjectCount: 0, complete: true } : null, nextCursor: null, complete: true,
      objects: [{ objectId: 1, parentId: null, name: 'Tray 01', hasGeometry: true, isPhysicalLeaf: true, orderIndex: 0,
        matchedNames: request.mode === 'names' ? ['Tray 01'] : [] }],
    }));
    vi.mocked(pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation({ assertCurrent: vi.fn(), discover } as unknown as ProjectPreparationViewer));
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull()); await act(() => result.current.discover());
    expect(result.current.discovery?.complete).toBe(true);
    expect(discover.mock.calls.every(([request]) => request.mode === 'names' && request.includeProperties === true)).toBe(true);
    expect(result.current.discovery?.propertyScan).toBeNull();
    expect(result.current.notice).toContain('Tray matching finished');
    expect(api.saveTrayMatches).toHaveBeenCalledOnce(); expect(api.createPreparation).not.toHaveBeenCalled();
    expect(api.uploadPreparationPart).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('clears an earlier discovery on a failed new attempt, retains its precise last stage, and never freezes partial evidence', async () => {
    const { pf, context, session } = setup(); let fail = false;
    const io: ProjectPreparationViewer = { assertCurrent: () => {}, readSelection: vi.fn(), readTrayRootSelection: vi.fn(),
      capture: vi.fn(), captureBarriers: vi.fn(), publishBarriers: vi.fn(), discover: vi.fn(async (request: PreparationDiscoveryRequest): Promise<PreparationDiscoveryPage> => {
        if (fail && request.mode === 'names') throw Object.assign(new Error('No SDK detail'), { code: 'EXTRACTION_FAILED' });
        return { schemaVersion: 'wfc.pf.viewer-discovery.v1', mode: request.mode, rootObjectId: request.rootObjectId,
          names: request.names, cursor: request.cursor, matchingPolicyVersion: PREPARATION_MATCHING_POLICY,
          visibilityScope: { schemaVersion: 'wfc.pf.sdk-display-visibility.v1', basis: 'sdk-display-before-pf-appearance', contentSha256: 'a'.repeat(64) },
          indexedObjectCount: 1, ...(request.includeProperties ? { includeProperties: true } : {}),
          propertyScan: request.includeProperties ? { attemptedObjectCount: 1, returnedObjectCount: 1, omittedObjectCount: 0, complete: true } : null, nextCursor: null, complete: true,
          objects: [{ objectId: 1, parentId: null, name: 'Tray 01', hasGeometry: true, isPhysicalLeaf: true, orderIndex: 0,
            matchedNames: request.mode === 'names' ? ['Tray 01'] : [] }] };
      }) };
    vi.mocked(pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation(io));
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull()); await act(() => result.current.discover());
    expect(result.current.discovery?.complete).toBe(true); fail = true; await act(() => result.current.discover());
    expect(result.current.discovery).toBeNull(); expect(result.current.progress).toContain('Searching');
    expect(result.current.error).toContain('Tray-name discovery stopped');
    expect(result.current.error).toContain('EXTRACTION_FAILED'); expect(result.current.error).toContain('published network is unchanged');
    expect(result.current.error).not.toContain('safety limits'); expect(result.current.context).toEqual(context); expect(result.current.session).toEqual(session);
    expect(result.current.busy).toBe(false); expect(result.current.unknown).toBe(false);
    await act(() => result.current.freezePlan());
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.uploadPreparationPart).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('waits for model loading, checks again after reload and only exposes a persistent read error', async () => {
    const { pf } = setup();
    const loading = { ...pf, viewerPhase: 'loading' as const };
    const hook = renderHook(({ current }) => useProjectPreparation(current, true), { initialProps: { current: loading as typeof pf } });
    expect(api.fetchPreparationContext).not.toHaveBeenCalled();
    vi.mocked(api.fetchPreparationContext).mockRejectedValueOnce(new Error('Database deadline reached'));
    hook.rerender({ current: pf });
    await waitFor(() => expect(hook.result.current.error).toBe('Database deadline reached'));
    hook.rerender({ current: loading });
    expect(hook.result.current.error).toBeNull();
    expect(api.fetchPreparationContext).toHaveBeenCalledTimes(1);
    hook.rerender({ current: pf });
    expect(hook.result.current.error).toBeNull();
    await waitFor(() => expect(api.fetchPreparationContext).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(hook.result.current.busy).toBe(false));
    expect(hook.result.current.error).toBeNull();
    expect(api.createPreparation).not.toHaveBeenCalled();
    expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('defers cold hidden controls until first Routes activation, then refreshes saved controls on re-entry without 3D readiness', async () => {
    const { pf, context } = setup(), cold = { ...pf, viewerPhase: 'error' as const };
    const { result, rerender } = renderHook(({ active }) => useProjectPreparation(cold, active), { initialProps: { active: false } });
    expect(api.fetchPreparationContext).not.toHaveBeenCalled(); expect(api.fetchPreparationIndex).not.toHaveBeenCalled(); expect(api.fetchPreparationSession).not.toHaveBeenCalled();
    rerender({ active: true }); await waitFor(() => expect(result.current.context).toEqual(context));
    expect(api.fetchPreparationContext).toHaveBeenCalledTimes(1); expect(api.fetchPreparationIndex).toHaveBeenCalledTimes(1);
    rerender({ active: false }); expect(result.current.context).toEqual(context); expect(result.current.canMutate).toBe(false);
    rerender({ active: true }); await waitFor(() => expect(api.fetchPreparationContext).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.context).toEqual(context);
    await act(() => result.current.refresh()); expect(api.fetchPreparationContext).toHaveBeenCalledTimes(3); expect(pf.runProjectPreparation).not.toHaveBeenCalled();
  });
  it('permits explicit hidden refresh and does not repeat its reads on first activation', async () => {
    const { pf } = setup();
    const { result, rerender } = renderHook(({ active }) => useProjectPreparation(pf, active), { initialProps: { active: false } });
    await act(() => result.current.refresh()); expect(result.current.session?.id).toBe(ids.session);
    rerender({ active: true }); expect(api.fetchPreparationContext).toHaveBeenCalledTimes(1); expect(api.fetchPreparationIndex).toHaveBeenCalledTimes(1);
  });
  it('retains the durable exact reconciliation command across tool switches and retries without a ready viewer', async () => {
    const { pf, session } = setup(), command = { schemaVersion: 'wfc.pf.preparation-mutation.v1' as const, expectedSessionRevision: '2', idempotencyKey: ids.login, reason: 'Recover retained validation' };
    vi.mocked(api.fetchPreparationSession).mockResolvedValue({ ...session, state: 'validating', recovery: { command, actorId: ids.actor, loginId: ids.login, expiresAt: '2026-10-21T00:00:00Z' } });
    vi.mocked(api.mutatePreparation).mockRejectedValueOnce(new api.PreparationApiError('PREPARATION_VALIDATION_IN_PROGRESS', 503, 'Validation still running', 'unknown'));
    const cold = { ...pf, viewerPhase: 'error' as const };
    const { result, rerender } = renderHook(({ active }) => useProjectPreparation(cold, active), { initialProps: { active: false } });
    expect(api.fetchPreparationContext).not.toHaveBeenCalled(); rerender({ active: true }); await waitFor(() => expect(result.current.unknown).toBe(true));
    rerender({ active: false }); expect(result.current.publishPending).toBe(true); expect(result.current.unknown).toBe(true);
    await act(() => result.current.retry()); expect(vi.mocked(api.mutatePreparation).mock.calls[0][4]).toBe(command);
    rerender({ active: true }); expect(result.current.unknown).toBe(true); expect(api.fetchPreparationContext).toHaveBeenCalledTimes(1); expect(pf.runProjectPreparation).not.toHaveBeenCalled();
  });
  it('pauses protected collection on leaving Routes while retaining the frozen session for Resume', async () => {
    const { pf } = setup();
    vi.mocked(pf.runProjectPreparation).mockImplementation(async (_scope, operation, signal) => operation({ assertCurrent: () => {}, capture: () => new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(new DOMException('Paused', 'AbortError')), { once: true });
    }) } as never));
    const { result, rerender } = renderHook(({ active }) => useProjectPreparation(pf, active), { initialProps: { active: true } });
    await waitFor(() => expect(result.current.session).not.toBeNull()); let collecting!: Promise<void>;
    act(() => { collecting = result.current.collect(); }); await waitFor(() => expect(result.current.progress).toContain('Collecting part'));
    const reads = vi.mocked(api.fetchPreparationContext).mock.calls.length; rerender({ active: false }); await act(async () => { await collecting; });
    expect(result.current.session?.id).toBe(ids.session); expect(result.current.notice).toContain('Collection paused'); expect(result.current.unknown).toBe(false);
    expect(api.uploadPreparationPart).not.toHaveBeenCalled(); rerender({ active: true }); expect(result.current.session?.id).toBe(ids.session); expect(api.fetchPreparationContext).toHaveBeenCalledTimes(reads);
  });
  it('resets lazy initialization for a new login and refuses reads after access loss', async () => {
    const { pf } = setup();
    const { result, rerender } = renderHook(({ current, active }) => useProjectPreparation(current, active), { initialProps: { current: pf, active: false } });
    rerender({ current: { ...pf, preparationAccess: { ...pf.preparationAccess, token: 'next-login' } }, active: false });
    expect(api.fetchPreparationContext).not.toHaveBeenCalled();
    const next = { ...pf, preparationAccess: { ...pf.preparationAccess, token: 'next-login' } };
    rerender({ current: next, active: true }); await waitFor(() => expect(result.current.context).not.toBeNull());
    expect(api.fetchPreparationContext).toHaveBeenCalledWith(ids.project, 'next-login', expect.any(AbortSignal));
    rerender({ current: { ...next, preparationAccess: { ...next.preparationAccess, isAdmin: false } }, active: true });
    expect(result.current.enabled).toBe(false); expect(result.current.context).toBeNull(); await act(() => result.current.refresh()); expect(api.fetchPreparationContext).toHaveBeenCalledTimes(1);
  });
  it.each(['context', 'session'] as const)('fences a changed model after the awaited %s read without accepting old control evidence', async stage => {
    const { pf, context, session } = setup(), original = withModel(pf, context.scope);
    let finish!: () => void;
    if (stage === 'context') vi.mocked(api.fetchPreparationContext).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(context); }));
    else vi.mocked(api.fetchPreparationSession).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(session); }));
    const { result, rerender } = renderHook(({ current }) => useProjectPreparation(current, true), { initialProps: { current: original } });
    if (stage === 'session') await waitFor(() => expect(api.fetchPreparationSession).toHaveBeenCalled());
    rerender({ current: withModel(pf, { ...context.scope, modelVersionId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', selectionRevision: '99', contentFingerprint: 'f'.repeat(64) }) });
    await act(async () => { finish(); }); await waitFor(() => expect(result.current.conflict).toBe(true));
    expect(result.current.context).toBeNull(); expect(result.current.session).toBeNull(); expect(result.current.error).toContain('active model changed');
    expect(result.current.unknown).toBe(false); expect(result.current.canMutate).toBe(false);
  });
  it('keeps an exact unknown mutation through a locally stale display read until authoritative reconciliation', async () => {
    const { pf, context } = setup(), original = withModel(pf, context.scope);
    vi.mocked(api.savePreparationResolution).mockRejectedValueOnce(new TypeError('Lost acknowledgement'))
      .mockRejectedValueOnce(new api.PreparationApiError('PREPARATION_SCOPE_STALE', 409, 'Authoritative stale command refusal', 'refused'));
    const { result, rerender } = renderHook(({ current, active }) => useProjectPreparation(current, active), { initialProps: { current: original, active: true } });
    await waitFor(() => expect(result.current.context).not.toBeNull()); await act(() => result.current.resolve(ids.tray, 'exclude', [], 'Reviewed routing decision'));
    const command = vi.mocked(api.savePreparationResolution).mock.calls[0][2]; expect(result.current.unknown).toBe(true);
    const changed = withModel(pf, { ...context.scope, selectionRevision: '99' }); rerender({ current: changed, active: false });
    await act(() => result.current.refresh()); expect(result.current.conflict).toBe(true); expect(result.current.unknown).toBe(true);
    await act(() => result.current.retry()); expect(vi.mocked(api.savePreparationResolution).mock.calls[1][2]).toBe(command); expect(result.current.unknown).toBe(false);
    expect(result.current.conflict).toBe(true); expect(api.savePreparationResolution).toHaveBeenCalledTimes(2);
  });
  it('does not install old evidence commands after the login changes during hashing', async () => {
    const { pf, committed } = setup(), evidence = await completedEvidenceFixture();
    let finishHash!: (value: typeof evidence) => void;
    vi.mocked(bindCompletedCaptureEvidence).mockImplementationOnce(() => new Promise(resolve => { finishHash = resolve; }));
    vi.mocked(pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation({ assertCurrent: () => {}, capture: vi.fn().mockResolvedValue({ snapshot: { synthetic: true }, summary: { completedEvidence: evidence } }) } as never));
    vi.mocked(api.uploadPreparationPart).mockResolvedValue({ schemaVersion: 'wfc.pf.preparation-part-receipt.v1', part: committed, sessionRevision: '2', duplicate: false });
    vi.mocked(api.savePreparationResolution).mockResolvedValue({} as never);
    const { result, rerender } = renderHook(({ current }) => useProjectPreparation(current, true), { initialProps: { current: pf } });
    await waitFor(() => expect(result.current.session).not.toBeNull());
    let collecting!: Promise<void>;
    act(() => { collecting = result.current.collect(); });
    await waitFor(() => expect(finishHash).toBeTypeOf('function'));
    rerender({ current: { ...pf, preparationAccess: { ...pf.preparationAccess, token: 'next-login' } } });
    await waitFor(() => expect(result.current.session).not.toBeNull());
    await act(async () => { finishHash(evidence); await collecting; });
    expect(saveCaptureEvidence).not.toHaveBeenCalled();
    await act(() => result.current.resolve(ids.tray, 'reset', [], 'New login command'));
    expect(api.savePreparationResolution).toHaveBeenCalledOnce();
  });
  it('does not erase the new login exact pending command when an older write finishes late', async () => {
    const { pf } = setup();
    let finishOld!: (value: never) => void;
    vi.mocked(api.savePreparationResolution).mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; })).mockRejectedValueOnce(new TypeError('Lost new login acknowledgement')).mockResolvedValueOnce({} as never);
    const { result, rerender } = renderHook(({ current }) => useProjectPreparation(current, true), { initialProps: { current: pf } });
    await waitFor(() => expect(result.current.session).not.toBeNull());
    let oldWrite!: Promise<void>;
    act(() => { oldWrite = result.current.resolve(ids.tray, 'reset', [], 'Old login command'); });
    await waitFor(() => expect(api.savePreparationResolution).toHaveBeenCalledOnce());
    rerender({ current: { ...pf, preparationAccess: { ...pf.preparationAccess, token: 'next-login' } } });
    await waitFor(() => expect(result.current.session).not.toBeNull());
    await act(() => result.current.resolve(ids.tray, 'reset', [], 'New login command'));
    const pendingBody = vi.mocked(api.savePreparationResolution).mock.calls[1][2];
    expect(result.current.unknown).toBe(true);
    await act(async () => { finishOld({} as never); await oldWrite; });
    await act(() => result.current.retry());
    expect(api.savePreparationResolution).toHaveBeenCalledTimes(3);
    expect(vi.mocked(api.savePreparationResolution).mock.calls[2][2]).toBe(pendingBody);
    expect(result.current.unknown).toBe(false);
  });
  it('distinguishes extraction, part upload and evidence wait without reporting completion early', async () => {
    const { pf, session, committed } = setup(), evidence = await completedEvidenceFixture();
    let finishCapture!: (value: never) => void, finishUpload!: (value: never) => void, finishEvidence!: (value: never) => void;
    const capture = vi.fn(() => new Promise((resolve) => { finishCapture = resolve; }));
    vi.mocked(pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation({
      assertCurrent: () => {}, readSelection: vi.fn(), discover: vi.fn(), capture,
    } as never));
    vi.mocked(api.uploadPreparationPart).mockImplementation(() => new Promise((resolve) => { finishUpload = resolve; }));
    vi.mocked(saveCaptureEvidence).mockImplementation(() => new Promise((resolve) => { finishEvidence = resolve; }));
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.session).not.toBeNull());
    let collecting!: Promise<void>;
    act(() => { collecting = result.current.collect(); });
    await waitFor(() => expect(result.current.progress).toContain('Collecting part 1 of 1'));
    expect(api.uploadPreparationPart).not.toHaveBeenCalled();
    await act(async () => { finishCapture({ snapshot: { synthetic: true }, summary: { completedEvidence: evidence } } as never); });
    await waitFor(() => expect(result.current.progress).toContain('Uploading part 1 of 1'));
    expect(saveCaptureEvidence).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(true);
    await act(async () => { finishUpload({ schemaVersion: 'wfc.pf.preparation-part-receipt.v1', part: committed, sessionRevision: '2', duplicate: false } as never); });
    await waitFor(() => expect(result.current.progress).toContain('Saving capture evidence for part 1 of 1'));
    await waitFor(() => expect(saveCaptureEvidence).toHaveBeenCalledOnce());
    expect(result.current.busy).toBe(true);
    expect(capture).toHaveBeenCalledOnce();
    vi.mocked(api.fetchPreparationSession).mockResolvedValue({ ...session, state: 'collecting', parts: [committed], coverage: { expectedParts: 1, committedParts: 1, requestedScopeComplete: true, missingPartIds: [] } });
    await act(async () => { finishEvidence({} as never); await collecting; });
    expect(result.current.busy).toBe(false);
    expect(result.current.notice).toContain('Every planned part');
  });
  it('retains completed evidence after a committed part and retries only its exact unknown evidence upload',async()=>{
    const {pf,session,committed}=setup(),evidence=await completedEvidenceFixture();
    vi.mocked(pf.runProjectPreparation).mockImplementation(async(_scope,operation)=>operation({assertCurrent:()=>{},readSelection:vi.fn(),readTrayRootSelection:vi.fn(),discover:vi.fn(),captureBarriers:vi.fn(),publishBarriers:vi.fn(),capture:vi.fn().mockResolvedValue({snapshot:{synthetic:true},summary:{completedEvidence:evidence}})}));
    vi.mocked(api.uploadPreparationPart).mockImplementation(async()=>{vi.mocked(api.fetchPreparationSession).mockResolvedValue({...session,state:'collecting',parts:[committed],coverage:{expectedParts:1,committedParts:1,requestedScopeComplete:true,missingPartIds:[]}});return {schemaVersion:'wfc.pf.preparation-part-receipt.v1',part:committed,sessionRevision:'2',duplicate:false};});
    vi.mocked(saveCaptureEvidence).mockRejectedValueOnce(new TypeError('Lost evidence receipt')).mockResolvedValueOnce({} as never);
    const {result}=renderHook(()=>useProjectPreparation(pf,true));await waitFor(()=>expect(result.current.session).not.toBeNull());await act(()=>result.current.collect());expect(result.current.unknown).toBe(true);
    const first=vi.mocked(saveCaptureEvidence).mock.calls[0];expect(first[6].binding.partPayloadSha256).toBe(committed.payloadSha256);
    await act(()=>result.current.retry());expect(api.uploadPreparationPart).toHaveBeenCalledOnce();expect(vi.mocked(saveCaptureEvidence).mock.calls[1][6]).toBe(first[6]);expect(result.current.unknown).toBe(false);
  });
  it('recovers the durable exact publish command after browser restart', async () => {
    const { pf, session } = setup();
    const command = {
      schemaVersion: 'wfc.pf.preparation-mutation.v1' as const,
      expectedSessionRevision: '2',
      idempotencyKey: ids.login,
      reason: 'Original durable validation',
    };
    vi.mocked(api.fetchPreparationSession).mockResolvedValue({
      ...session,
      state: 'validating',
      recovery: {
        command,
        actorId: ids.actor,
        loginId: ids.login,
        expiresAt: '2026-10-19T23:59:00Z',
      },
    });
    vi.mocked(api.mutatePreparation).mockRejectedValue(
      new api.PreparationApiError(
        'PREPARATION_VALIDATION_IN_PROGRESS',
        503,
        'Still validating',
        'unknown',
      ),
    );
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.unknown).toBe(true));
    await act(() => result.current.retry());
    expect(vi.mocked(api.mutatePreparation).mock.calls[0][4]).toEqual(command);
    expect(result.current.unknown).toBe(true);
  });
  it('can cancel on the server with fresh CAS while publication is awaiting acknowledgement', async () => {
    const { pf, session } = setup();
    let finish!: (value: never) => void;
    vi.mocked(api.mutatePreparation).mockImplementation(async (_project, _token, _id, kind) =>
      kind === 'publish'
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : { ...session, state: 'cancelled', sessionRevision: '4' },
    );
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.session).not.toBeNull());
    let publishing!: Promise<void>;
    act(() => {
      publishing = result.current.publish('Publish original');
    });
    await waitFor(() => expect(result.current.publishing).toBe(true));
    vi.mocked(api.fetchPreparationSession).mockResolvedValue({
      ...session,
      state: 'validating',
      sessionRevision: '3',
    });
    await act(() => result.current.cancelActive('Stop validation'));
    expect(vi.mocked(api.mutatePreparation).mock.calls[1][4].expectedSessionRevision).toBe('3');
    expect(result.current.session?.state).toBe('cancelled');
    await act(async () => {
      finish({} as never);
      await publishing;
    });
  });
  it('retains exact uncertain command and key while refusing new mutations until explicit retry', async () => {
    const { pf } = setup();
    vi.mocked(api.savePreparationResolution)
      .mockRejectedValueOnce(new TypeError('lost acknowledgement'))
      .mockResolvedValueOnce({} as never);
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.resolve(ids.tray, 'exclude', [], 'Confirmed empty scope'));
    expect(result.current.unknown).toBe(true);
    expect(result.current.canMutate).toBe(false);
    const first = vi.mocked(api.savePreparationResolution).mock.calls[0][2];
    await act(() => result.current.resolve(ids.tray, 'reset', [], 'Different command'));
    expect(api.savePreparationResolution).toHaveBeenCalledTimes(1);
    await act(() => result.current.retry());
    expect(vi.mocked(api.savePreparationResolution).mock.calls[1][2]).toBe(first);
    expect(result.current.unknown).toBe(false);
  });
  it('keeps a confirmed write confirmed when its subsequent status refresh fails', async () => {
    const { pf } = setup();
    vi.mocked(api.savePreparationResolution).mockResolvedValue({} as never);
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    vi.mocked(api.fetchPreparationContext).mockRejectedValueOnce(
      new api.PreparationApiError('READ_FAILED', 503, 'Read unavailable', 'refused'),
    );
    await act(() => result.current.resolve(ids.tray, 'exclude', [], 'Confirmed empty scope'));
    expect(result.current.unknown).toBe(false);
    await act(() => result.current.retry());
    expect(api.savePreparationResolution).toHaveBeenCalledTimes(1);
  });
  it('resumes only missing parts and does not capture already committed geometry', async () => {
    const { pf, session, committed } = setup();
    const complete = {
      ...session,
      state: 'collecting' as const,
      parts: [committed],
      coverage: {
        expectedParts: 1,
        committedParts: 1,
        requestedScopeComplete: true,
        missingPartIds: [],
      },
    };
    vi.mocked(api.fetchPreparationSession).mockResolvedValue(complete);
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.session).not.toBeNull());
    await act(() => result.current.collect());
    expect(api.uploadPreparationPart).not.toHaveBeenCalled();
    expect(result.current.notice).toContain('Every planned part');
  });
  it('discards late reads when the current login identity changes', async () => {
    const { pf, context } = setup();
    let finish!: (value: typeof context) => void;
    vi.mocked(api.fetchPreparationContext).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const { result, rerender } = renderHook(({ current }) => useProjectPreparation(current, true), {
      initialProps: { current: pf },
    });
    rerender({
      current: {
        ...pf,
        preparationAccess: { ...pf.preparationAccess, token: null, isAdmin: false },
      },
    });
    await act(async () => {
      finish(context);
    });
    expect(result.current.context).toBeNull();
    expect(result.current.enabled).toBe(false);
  });
  it('renews a depleted frame once and resumes the exact missing part', async () => {
    const { pf, session, committed } = setup();
    vi.mocked(pf.runProjectPreparation).mockRejectedValueOnce(
      Object.assign(new Error('Request budget depleted'), { code: 'CAPTURE_RELOAD_REQUIRED' }),
    );
    vi.mocked(pf.reloadViewer).mockImplementation(() => {
      pf.preparationViewerGeneration++;
    });
    vi.mocked(api.uploadPreparationPart).mockImplementation(async () => {
      vi.mocked(api.fetchPreparationSession).mockResolvedValue({
        ...session,
        state: 'collecting',
        parts: [committed],
        coverage: {
          expectedParts: 1,
          committedParts: 1,
          requestedScopeComplete: true,
          missingPartIds: [],
        },
      });
      return {} as never;
    });
    const { result } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.session).not.toBeNull());
    await act(() => result.current.collect());
    expect(result.current.error).toBeNull();
    expect(pf.reloadViewer).toHaveBeenCalledTimes(1);
    expect(api.uploadPreparationPart).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.uploadPreparationPart).mock.calls[0].slice(2, 4)).toEqual([
      ids.session,
      ids.part,
    ]);
    expect(result.current.error).toBeNull();
  });
});

describe('automatic tray workflow', () => {
  afterEach(() => vi.restoreAllMocks());
  it('checks trays and generates a missing network from Path, then reuses the verified network', async () => {
    const f = automaticSetup(), { result } = renderHook(() => useProjectPreparation(f.pf, false));
    const signal = new AbortController().signal;
    await act(async () => {
      await expect(result.current.ensureForCalculation(signal)).resolves.toMatchObject({ projectId: ids.project });
    });
    expect(f.discover).toHaveBeenCalledOnce(); expect(api.createPreparation).toHaveBeenCalledOnce();
    expect(result.current.networkReady).toBe(true);
    await act(async () => {
      await expect(result.current.ensureForCalculation(signal)).resolves.toMatchObject({ projectId: ids.project });
    });
    expect(f.discover).toHaveBeenCalledOnce(); expect(api.createPreparation).toHaveBeenCalledOnce();
    expect(synchronizeAssignedCadTrays).not.toHaveBeenCalled();
  });
  it('reuses a verified additive CAD network for calculations while other CAD drafts remain in Trays', async () => {
    const f = automaticSetup(), session = f.makeSession();
    f.publishSession(session);
    const aggregate = f.store.context.currentAggregate!;
    const trace = f.makeTrace();
    f.store.traces.set(trace.aggregateId, trace);
    f.store.context.scope = { ...f.store.context.scope, catalogRevision: '41', routingContentSha256: 'e'.repeat(64) };
    f.store.context.trays.push(
      { ...f.context.trays[0], projectTrayId: crypto.randomUUID(), rawName: 'BC911', geometrySource: 'published-cad-route', inNetwork: true },
      { ...f.context.trays[0], projectTrayId: crypto.randomUUID(), rawName: 'BC912', geometrySource: 'saved-cad-route', inNetwork: false },
    );
    const { result } = renderHook(() => useProjectPreparation(f.pf, false));
    await act(async () => {
      await expect(result.current.ensureForCalculation(new AbortController().signal)).resolves.toMatchObject({
        projectId: ids.project, scope: f.store.context.scope, captureFrameId: aggregate.coordinateFrameId,
      });
    });
    expect(result.current.networkTrace?.id).toBe(trace.id);
    expect(result.current.networkStorageStatus).toBe('stored-current');
    expect(result.current.networkReady).toBe(true);
    expect(f.discover).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled();
    expect(createGeometryTrace).not.toHaveBeenCalled();
    expect(prepareAssignedCadNetwork).not.toHaveBeenCalled();
  });
  it('generates and saves a network only after the explicit generation action', async () => {
    const f = automaticSetup(), { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
    await act(() => result.current.discover());
    expect(api.saveTrayMatches).toHaveBeenCalledOnce(); expect(f.store.context.resolutions).toHaveLength(1);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(createGeometryTrace).not.toHaveBeenCalled();
    await act(() => result.current.generateNetwork());
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce();
    expect(api.mutatePreparation).toHaveBeenCalledOnce(); expect(createGeometryTrace).toHaveBeenCalledOnce();
    expect(f.discover.mock.calls.at(-1)?.[3]).toEqual({ skipEquipment: true, assignedOnly: true });
    expect(api.saveTrayMatches).toHaveBeenCalledOnce();
    expect(result.current.networkReady).toBe(true); expect(result.current.generatingNetwork).toBe(false);
    expect(synchronizeAssignedCadTrays).not.toHaveBeenCalled();
  });
  it('requires persisted tray assignments before generation and never substitutes automatic matching', async () => {
    const f = automaticSetup(), { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork());
    expect(result.current.error).toContain('No project trays are assigned');
    expect(f.discover).not.toHaveBeenCalled(); expect(api.saveTrayMatches).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
  });
  it('matches and saves project trays even when an unrelated old network file is missing', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const aggregateId = f.store.context.currentAggregate!.id, trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    vi.mocked(fetchGeometryTraceManifest).mockRejectedValue(new GeometryTraceApiError('PREPARATION_SNAPSHOT_MISSING', 409, 'Old network file missing', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.error).toContain('PREPARATION_SNAPSHOT_MISSING'));
    const reads = vi.mocked(fetchGeometryTraceManifest).mock.calls.length;
    await act(() => result.current.discover());
    expect(api.saveTrayMatches).toHaveBeenCalledOnce(); expect(result.current.context?.resolutions).toHaveLength(1);
    expect(result.current.error).toBeNull(); expect(result.current.networkReady).toBe(false);
    expect(fetchGeometryTraceManifest).toHaveBeenCalledTimes(reads);
    expect(f.store.context.currentAggregate!.id).toBe(aggregateId); expect(f.store.sessions.size).toBe(1);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.uploadPreparationPart).not.toHaveBeenCalled();
    expect(api.mutatePreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(createGeometryTrace).not.toHaveBeenCalled();
  });
  it('forwards logical GUID and source groups during matching without capturing or publishing a network', async () => {
    const f = automaticSetup();
    f.discovery.trays[0] = { ...f.discovery.trays[0], candidateRootObjectIds: ['dbid:1', 'dbid:2'],
      candidateRootGroups: [{ rootObjectIds: ['dbid:1', 'dbid:2'], identity: { guid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', sourceFile: 'project/model.nwd' } }] };
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.discover());
    expect(api.saveTrayMatches).toHaveBeenCalledWith(ids.project, 'login', expect.objectContaining({ matches: [{ projectTrayId: ids.tray,
      rootObjectIds: ['dbid:1', 'dbid:2'], candidateRootGroups: f.discovery.trays[0].candidateRootGroups }] }), expect.any(AbortSignal));
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(createGeometryTrace).not.toHaveBeenCalled();
  });
  it('retries only an unknown matching command and never proceeds to network generation', async () => {
    const f = automaticSetup(), saved = vi.mocked(api.saveTrayMatches).getMockImplementation()!;
    vi.mocked(api.saveTrayMatches).mockImplementation(async (project, token, command, signal) => {
      await saved(project, token, command, signal); throw new api.PreparationApiError('PREPARATION_OUTCOME_UNKNOWN', 500, 'Lost match receipt', 'unknown');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.discover()); expect(result.current.unknown).toBe(true);
    const original = vi.mocked(api.saveTrayMatches).mock.calls[0][2];
    vi.mocked(api.saveTrayMatches).mockImplementation(saved);
    await act(() => result.current.checkTrays());
    expect(vi.mocked(api.saveTrayMatches).mock.calls.every(call => call[2] === original)).toBe(true);
    expect(result.current.unknown).toBe(false); expect(result.current.trayMatchCounts).not.toBeNull();
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(createGeometryTrace).not.toHaveBeenCalled();
  });
  it('regenerates a saved network with a fresh session while retaining manual tray assignments', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:1'],
      reason: 'Saved manual tray assignment', actorId: ids.actor, createdAt: session.createdAt, scope: { ...f.store.context.scope } }];
    const old = structuredClone(f.store.context.currentAggregate!), trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    const assignments = structuredClone(f.store.context.resolutions);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.networkReady).toBe(true));
    await act(() => result.current.generateNetwork());
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce();
    expect(result.current.context?.currentAggregate?.id).not.toBe(old.id);
    expect(result.current.context?.currentAggregate?.sessionId).not.toBe(old.sessionId);
    expect(f.store.context.resolutions).toEqual(assignments); expect(api.savePreparationResolution).not.toHaveBeenCalled();
    expect(result.current.networkReady).toBe(true);
  });
  it('includes saved and previously published CAD routes only after explicit base generation and reloads their verified network status', async () => {
    const f = automaticSetup();
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:1'],
      reason: 'Saved model tray selection', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.store.context.scope } }];
    f.store.context.trays.push(...(['saved-cad-route', 'published-cad-route'] as const).map((geometrySource, at) => ({
      ...f.context.trays[0], projectTrayId: crypto.randomUUID(), rawName: `BC90${at + 1}`, geometrySource, inNetwork: false,
    })));
    vi.mocked(prepareAssignedCadNetwork).mockImplementation(async (_project, _token, _model, artifactId, snapshotSha256) => {
      for (const tray of f.store.context.trays) if (tray.geometrySource) tray.inNetwork = true;
      return { artifactId, snapshotSha256, publishedCount: 1, revalidatedCount: 1, routeCount: 2, duplicate: false };
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    expect(prepareAssignedCadNetwork).not.toHaveBeenCalled();
    await act(() => result.current.generateNetwork());
    expect(result.current.error).toBeNull();
    expect(prepareAssignedCadNetwork).toHaveBeenCalledOnce();
    const aggregate = f.store.context.currentAggregate!;
    expect(prepareAssignedCadNetwork).toHaveBeenCalledWith(ids.project, 'login', f.store.context.scope.modelVersionId,
      aggregate.artifactId, aggregate.projection.sha256, expect.any(AbortSignal));
    expect(vi.mocked(createGeometryTrace).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(prepareAssignedCadNetwork).mock.invocationCallOrder[0]);
    expect(result.current.context?.trays.filter(tray => tray.geometrySource).every(tray => tray.inNetwork)).toBe(true);
    expect(result.current.networkReady).toBe(true);
  });
  it('repairs legacy stale CAD entries before reading the catalog used for discovery and capture in one regeneration',async()=>{
    const f=automaticSetup();
    f.store.context.resolutions=[{id:crypto.randomUUID(),projectTrayId:ids.tray,mode:'roots',rootObjectIds:['dbid:1'],
      reason:'Saved model tray selection',actorId:ids.actor,createdAt:new Date().toISOString(),scope:{...f.store.context.scope}}];
    const emptiedId=crypto.randomUUID(),targetId=crypto.randomUUID();
    f.store.context.trays.push(...[emptiedId,targetId].map((projectTrayId,at)=>({...f.context.trays[0],projectTrayId,rawName:`BC90${at+1}`,
      geometrySource:'saved-cad-route' as const,inNetwork:false})));
    vi.mocked(synchronizeAssignedCadTrays).mockImplementation(async(_project,_token,modelVersionId)=>{
      expect(f.capture).not.toHaveBeenCalled();expect(api.createPreparation).not.toHaveBeenCalled();
      f.store.context.trays=f.store.context.trays.filter(tray=>tray.projectTrayId!==emptiedId);
      f.store.context.scope={...f.store.context.scope,catalogRevision:'41',routingContentSha256:'e'.repeat(64)};
      return {designId:ids.session,modelVersionId,synchronizedRoutes:2};
    });
    vi.mocked(prepareAssignedCadNetwork).mockImplementation(async(_project,_token,_model,artifactId,snapshotSha256)=>{
      for(const tray of f.store.context.trays)if(tray.geometrySource)tray.inNetwork=true;
      return {artifactId,snapshotSha256,publishedCount:1,revalidatedCount:0,routeCount:1,duplicate:false};
    });
    const {result}=renderHook(()=>useProjectPreparation(f.pf,true));
    await waitFor(()=>expect(result.current.context).not.toBeNull());
    expect(synchronizeAssignedCadTrays).not.toHaveBeenCalled();
    await act(()=>result.current.generateNetwork());
    expect(result.current.error).toBeNull();expect(result.current.networkReady).toBe(true);
    expect(synchronizeAssignedCadTrays).toHaveBeenCalledExactlyOnceWith(ids.project,'login',f.store.context.scope.modelVersionId,expect.any(AbortSignal));
    const synchronizedAt=vi.mocked(synchronizeAssignedCadTrays).mock.invocationCallOrder[0],discoveredAt=f.discover.mock.invocationCallOrder[0];
    expect(synchronizedAt).toBeLessThan(discoveredAt);
    expect(vi.mocked(api.fetchPreparationContext).mock.invocationCallOrder.some(order=>order>synchronizedAt&&order<discoveredAt)).toBe(true);
    expect(f.discover.mock.calls[0][0].scope.catalogRevision).toBe('41');
    expect(f.discover.mock.calls[0][0].trays.some(tray=>tray.projectTrayId===emptiedId)).toBe(false);
    expect(vi.mocked(api.createPreparation).mock.calls[0][2].expected.catalogRevision).toBe('41');
    expect(api.createPreparation).toHaveBeenCalledOnce();expect(f.capture).toHaveBeenCalledOnce();expect(prepareAssignedCadNetwork).toHaveBeenCalledOnce();
    expect(result.current.context?.trays.some(tray=>tray.projectTrayId===emptiedId)).toBe(false);
  });
  it('stops before freezing a network when automatic CAD tray reconciliation refuses the saved rows',async()=>{
    const f=automaticSetup();
    f.store.context.trays.push({...f.context.trays[0],projectTrayId:crypto.randomUUID(),geometrySource:'saved-cad-route',inNetwork:false});
    vi.mocked(synchronizeAssignedCadTrays).mockRejectedValue(new api.PreparationApiError('CAD_ROUTE_TRAY_EDITED',409,'A manually edited tray was preserved.','refused'));
    const {result}=renderHook(()=>useProjectPreparation(f.pf,true));await waitFor(()=>expect(result.current.context).not.toBeNull());
    await act(()=>result.current.generateNetwork());
    expect(result.current.error).toContain('A manually edited tray was preserved.');
    expect(synchronizeAssignedCadTrays).toHaveBeenCalledOnce();expect(f.discover).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled();expect(f.capture).not.toHaveBeenCalled();expect(prepareAssignedCadNetwork).not.toHaveBeenCalled();
  });
  it('keeps a base with an unconfirmed assigned CAD route unready on open and never publishes it automatically', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    f.store.traces.set(f.store.context.currentAggregate!.id, f.makeTrace());
    f.store.context.trays.push({ ...f.context.trays[0], projectTrayId: crypto.randomUUID(), geometrySource: 'saved-cad-route', inNetwork: false });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.networkTrace).not.toBeNull());
    expect(result.current.networkReady).toBe(false); expect(prepareAssignedCadNetwork).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled();
  });
  it.each(['saved-cad-route', 'published-cad-route'] as const)('handles excluded %s without claiming an unchecked published overlay is ready', async geometrySource => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    f.store.traces.set(f.store.context.currentAggregate!.id, f.makeTrace());
    f.store.context.trays.push({ ...f.context.trays[0], projectTrayId: crypto.randomUUID(), geometrySource, policyState: 'excluded', inNetwork: false });
    vi.mocked(prepareAssignedCadNetwork).mockRejectedValue(new api.PreparationApiError('CAD_ROUTE_PURPOSE_EXCLUDED', 409,
      'The published CAD route purpose is excluded. Withdraw it or restore routing permission.', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.networkTrace).not.toBeNull());
    expect(prepareAssignedCadNetwork).not.toHaveBeenCalled();
    expect(result.current.networkReady).toBe(geometrySource === 'saved-cad-route');
    await act(() => result.current.finishNetwork());
    if (geometrySource === 'published-cad-route') {
      expect(prepareAssignedCadNetwork).toHaveBeenCalledOnce();
      expect(result.current.error).toContain('published CAD route purpose is excluded');
      expect(result.current.networkReady).toBe(false);
    } else {
      expect(prepareAssignedCadNetwork).not.toHaveBeenCalled();
      expect(result.current.error).toBeNull(); expect(result.current.networkReady).toBe(true);
    }
    expect(f.capture).not.toHaveBeenCalled(); expect(api.createPreparation).not.toHaveBeenCalled();
  });
  it.each(['transport', 'server'] as const)('replays the exact uncertain CAD batch without recapturing its already saved base (%s)', async failure => {
    const f = automaticSetup();
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:1'],
      reason: 'Saved model tray selection', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.store.context.scope } }];
    f.store.context.trays.push({ ...f.context.trays[0], projectTrayId: crypto.randomUUID(), geometrySource: 'saved-cad-route', inNetwork: false });
    vi.mocked(prepareAssignedCadNetwork).mockRejectedValue(failure === 'server'
      ? new api.PreparationApiError('CAD_NETWORK_FAILED', 500, 'CAD network server failure (HTTP 500).', 'unknown')
      : new TypeError('CAD batch response was lost'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork());
    expect(result.current.unknown).toBe(true); expect(result.current.networkReady).toBe(false);
    if (failure === 'server') {
      expect(result.current.error).toContain('CAD network preparation:');
      expect(result.current.error).toContain('HTTP 500');
      expect(result.current.error).toContain('CAD_NETWORK_FAILED');
    }
    const original = vi.mocked(prepareAssignedCadNetwork).mock.calls[0];
    expect(vi.mocked(prepareAssignedCadNetwork).mock.calls).toHaveLength(3);
    vi.mocked(prepareAssignedCadNetwork).mockImplementation(async (_project, _token, _model, artifactId, snapshotSha256) => {
      for (const tray of f.store.context.trays) if (tray.geometrySource) tray.inNetwork = true;
      return { artifactId, snapshotSha256, publishedCount: 0, revalidatedCount: 0, routeCount: 1, duplicate: true };
    });
    await act(() => result.current.checkTrays());
    expect(vi.mocked(prepareAssignedCadNetwork).mock.calls.every(call => call.slice(0, 5).every((value, at) => value === original[at]))).toBe(true);
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce();
    expect(result.current.unknown).toBe(false); expect(result.current.error).toBeNull(); expect(result.current.networkReady).toBe(true);
  });
  it('does not claim a successful network when a CAD publication receipt is followed by missing current inclusion', async () => {
    const f = automaticSetup();
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:1'],
      reason: 'Saved model tray selection', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.store.context.scope } }];
    f.store.context.trays.push({ ...f.context.trays[0], projectTrayId: crypto.randomUUID(), geometrySource: 'saved-cad-route', inNetwork: false });
    vi.mocked(prepareAssignedCadNetwork).mockImplementation(async (_project, _token, _model, artifactId, snapshotSha256) => ({
      artifactId, snapshotSha256, publishedCount: 1, revalidatedCount: 0, routeCount: 1, duplicate: false,
    }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork());
    expect(result.current.error).toContain('could not be confirmed'); expect(result.current.networkReady).toBe(false);
    expect(result.current.notice).not.toBe('Tray network updated.');
  });
  it('regenerates despite a missing old projection throughout create, capture and publication reads', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:1'],
      reason: 'Saved manual tray assignment', actorId: ids.actor, createdAt: session.createdAt, scope: { ...f.store.context.scope } }];
    const old = structuredClone(f.store.context.currentAggregate!), trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    const read = vi.mocked(fetchGeometryTraceManifest).getMockImplementation()!;
    vi.mocked(fetchGeometryTraceManifest).mockImplementation(async (...args) => {
      if (args[2] === trace.id) throw new GeometryTraceApiError('PREPARATION_SNAPSHOT_MISSING', 409, 'The previous network file is missing.', 'refused');
      return read(...args);
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.error).toContain('PREPARATION_SNAPSHOT_MISSING'));
    await act(() => result.current.generateNetwork());
    expect(vi.mocked(fetchGeometryTraceManifest).mock.calls.filter(call => call[2] === trace.id).length).toBeGreaterThan(2);
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce();
    expect(result.current.context?.currentAggregate?.id).not.toBe(old.id); expect(result.current.networkReady).toBe(true);
    expect(result.current.error).toBeNull(); expect(result.current.unknown).toBe(false);
  });
  it('recovers exact legacy assignments from the sealed same-model published plan before regeneration', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    f.store.context.scope = { ...f.store.context.scope, catalogRevision: '99', routingContentSha256: 'c'.repeat(64) };
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork());
    expect(result.current.error).toBeNull();
    expect(api.savePreparationResolution).toHaveBeenCalledOnce();
    expect(vi.mocked(api.savePreparationResolution).mock.calls[0][2]).toMatchObject({ projectTrayId: ids.tray,
      rootObjectIds: session.plan.requestedScope.trays[0].orderedRootObjectIds, expected: { catalogRevision: '99' } });
    expect(vi.mocked(api.savePreparationResolution).mock.invocationCallOrder[0]).toBeLessThan(f.discover.mock.invocationCallOrder[0]);
    expect(api.saveTrayMatches).not.toHaveBeenCalled(); expect(api.createPreparation).toHaveBeenCalledOnce();
    expect(f.capture).toHaveBeenCalledOnce(); expect(result.current.networkReady).toBe(true);
  });
  it.each(['explicit-exclude', 'explicit-other-model', 'plan-hash', 'published-aggregate', 'old-model'] as const)('does not recover a legacy plan assignment over %s', async conflict => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    if (conflict === 'explicit-exclude' || conflict === 'explicit-other-model') f.store.context.resolutions = [{
      id: crypto.randomUUID(), projectTrayId: ids.tray, mode: conflict === 'explicit-exclude' ? 'exclude' : 'roots',
      rootObjectIds: conflict === 'explicit-exclude' ? [] : ['dbid:23'], reason: 'Later explicit decision', actorId: ids.actor,
      createdAt: new Date().toISOString(), scope: { ...f.store.context.scope, ...(conflict === 'explicit-other-model' ? { modelVersionId: crypto.randomUUID() } : {}) },
    }];
    if (conflict === 'plan-hash') f.store.context.currentAggregate!.orderedPlanSha256 = 'f'.repeat(64);
    if (conflict === 'published-aggregate') f.store.sessions.set(session.id, { ...f.store.sessions.get(session.id)!, publishedAggregateId: crypto.randomUUID() });
    if (conflict === 'old-model') f.store.context.currentAggregate!.modelVersionId = crypto.randomUUID();
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork());
    expect(result.current.error).toContain('No project trays are assigned');
    expect(api.savePreparationResolution).not.toHaveBeenCalled(); expect(f.discover).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
  });
  it('resumes the same explicit generation session after a paused capture', async () => {
    const f = automaticSetup(); f.capture.mockRejectedValueOnce(new DOMException('Paused', 'AbortError'));
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:1'],
      reason: 'Saved manual tray assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.store.context.scope } }];
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork());
    const sessionId = result.current.session!.id;
    expect(result.current.generationPaused).toBe(true); expect(result.current.networkReady).toBe(false);
    await act(() => result.current.generateNetwork());
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(result.current.context?.currentAggregate?.sessionId).toBe(sessionId);
    expect(result.current.networkReady).toBe(true); expect(result.current.generationPaused).toBe(false);
  });
  it('does not bypass projection integrity errors when explicit generation is requested', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    vi.mocked(fetchGeometryTraceManifest).mockRejectedValue(new GeometryTraceApiError('ARTIFACT_INTEGRITY', 409, 'The saved projection failed integrity.', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.error).toContain('ARTIFACT_INTEGRITY'));
    await act(() => result.current.generateNetwork());
    expect(result.current.networkReady).toBe(false); expect(result.current.error).toContain('ARTIFACT_INTEGRITY');
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
  });
  it('keeps an unknown generation on its exact create command before resuming the same session', async () => {
    const f = automaticSetup();
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:1'],
      reason: 'Saved manual tray assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.store.context.scope } }];
    vi.mocked(api.createPreparation).mockImplementation(async (project, token, input) => {
      await f.create(project, token, input); throw new api.PreparationApiError('PREPARATION_OUTCOME_UNKNOWN', 500, 'Lost create receipt', 'unknown');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork()); expect(result.current.unknown).toBe(true);
    const calls = vi.mocked(api.createPreparation).mock.calls.length, original = vi.mocked(api.createPreparation).mock.calls[0][2];
    await act(() => result.current.generateNetwork()); expect(api.createPreparation).toHaveBeenCalledTimes(calls);
    vi.mocked(api.createPreparation).mockImplementation(f.create);
    await act(() => result.current.checkTrays());
    expect(vi.mocked(api.createPreparation).mock.calls.every(call => call[2].idempotencyKey === original.idempotencyKey)).toBe(true);
    expect(f.store.sessions.size).toBe(1); expect(result.current.networkReady).toBe(true); expect(result.current.unknown).toBe(false);
  });
  it('finishes a persisted published network after remount without recapturing or publishing geometry', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const aggregate = structuredClone(f.store.context.currentAggregate!);
    const first = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(first.result.current.context).not.toBeNull()); first.unmount();
    const second = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(second.result.current.canFinishNetwork).toBe(true));
    await act(() => second.result.current.finishNetwork());
    expect(second.result.current.networkReady).toBe(true); expect(f.store.context.currentAggregate).toEqual(aggregate);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
    expect(createGeometryTrace).toHaveBeenCalledOnce(); expect(vi.mocked(createGeometryTrace).mock.calls[0][2].aggregateId).toBe(aggregate.id);
  });
  it('synchronizes draft CAD entries before finishing the existing base and publishing its CAD routes', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const aggregate = structuredClone(f.store.context.currentAggregate!);
    const draft = { ...f.context.trays[0], geometrySource: 'saved-cad-route' as const, inNetwork: false };
    f.store.context.trays = [draft];
    vi.mocked(prepareAssignedCadNetwork).mockImplementation(async (_project, _token, _model, artifactId, snapshotSha256) => {
      expect(synchronizeAssignedCadTrays).toHaveBeenCalledOnce();
      f.store.context.trays = [{ ...draft, inNetwork: true }];
      return { artifactId, snapshotSha256, publishedCount: 1, revalidatedCount: 0, routeCount: 1, duplicate: false };
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.canFinishNetwork).toBe(true));
    await act(() => result.current.finishNetwork());
    expect(result.current.error).toBeNull();
    expect(result.current.networkReady).toBe(true);
    expect(f.store.context.currentAggregate).toEqual(aggregate);
    expect(prepareAssignedCadNetwork).toHaveBeenCalledOnce();
    expect(api.createPreparation).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled();
  });
  it('settles the exact old runtime command before explicitly finishing the same newly published aggregate', async () => {
    const f = automaticSetup();
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:1'],
      reason: 'Saved assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.store.context.scope } }];
    const lost = new GeometryTraceApiError('GEOMETRY_TRACE_WORKER_FAILED', 503, 'Worker stopped', 'unknown');
    vi.mocked(createGeometryTrace).mockRejectedValueOnce(lost).mockRejectedValueOnce(lost).mockRejectedValueOnce(lost)
      .mockRejectedValueOnce(new GeometryTraceApiError('GEOMETRY_TRACE_DERIVATION_CHANGED', 409, 'Original runtime changed', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork()); expect(result.current.unknown).toBe(true);
    const aggregate = structuredClone(f.store.context.currentAggregate!), original = vi.mocked(createGeometryTrace).mock.calls[0][2];
    await act(() => result.current.finishNetwork()); expect(createGeometryTrace).toHaveBeenCalledTimes(3);
    f.store.runtime = geometryTraceRuntimeFixture('b'.repeat(64)); await act(() => result.current.checkTrays());
    expect(result.current.unknown).toBe(false); expect(vi.mocked(createGeometryTrace).mock.calls.slice(0, 4).every(call => call[2] === original)).toBe(true);
    await act(() => result.current.finishNetwork());
    const replacement = vi.mocked(createGeometryTrace).mock.calls[4][2];
    expect(replacement.idempotencyKey).not.toBe(original.idempotencyKey); expect(replacement.aggregateId).toBe(aggregate.id);
    expect(replacement).toMatchObject({ expectedRuntimeFingerprintSha256: f.store.runtime.runtimeFingerprintSha256 });
    expect(f.store.context.currentAggregate).toEqual(aggregate); expect(result.current.networkReady).toBe(true);
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(api.mutatePreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce();
  });
  it('does not finish geometry from a mismatched published session plan', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const saved = f.store.sessions.get(session.id)!; f.store.sessions.set(session.id, { ...saved, plan: { ...saved.plan, orderedPlanSha256: 'f'.repeat(64) } });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.finishNetwork());
    expect(result.current.error).toContain('does not match the current preparation'); expect(createGeometryTrace).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
  });
  it.each(['collecting', 'different-plan', 'published-id'] as const)('retains an unknown publish lock for %s evidence', async mode => {
    const f = automaticSetup();
    vi.mocked(api.mutatePreparation).mockImplementation(async (_project, _token, id) => {
      const session = f.store.sessions.get(id)!;
      f.store.sessions.set(id, { ...session, state: mode === 'collecting' ? 'collecting' : 'failed', recovery: null,
        publishedAggregateId: mode === 'published-id' ? crypto.randomUUID() : null,
        plan: mode === 'different-plan' ? { ...session.plan, orderedPlanSha256: 'f'.repeat(64) } : session.plan,
        failure: { code: 'GEOMETRY_INVALID', message: 'Tray geometry is invalid' } });
      throw new api.PreparationApiError('PREPARATION_OUTCOME_UNKNOWN', 500, 'Unknown', 'unknown');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.unknown).toBe(true); expect(result.current.canMutate).toBe(false);
    const calls = vi.mocked(api.mutatePreparation).mock.calls;
    expect(calls).toHaveLength(3); expect(calls.every(call => call[4] === calls[0][4])).toBe(true);
  });
  it('unlocks assignments when an unknown publish response has an exact durable failed session', async () => {
    const f = automaticSetup();
    vi.mocked(api.mutatePreparation).mockImplementation(async (_project, _token, id) => {
      const session = f.store.sessions.get(id)!;
      f.store.sessions.set(id, { ...session, state: 'failed', recovery: null, publishedAggregateId: null,
        failure: { code: 'GEOMETRY_INVALID', message: 'Tray geometry is invalid' } });
      throw new api.PreparationApiError('PREPARATION_OUTCOME_UNKNOWN', 500, 'Unknown', 'unknown');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(api.mutatePreparation).toHaveBeenCalledOnce();
    expect(result.current.unknown).toBe(false); expect(result.current.canMutate).toBe(true);
    expect(result.current.error).toContain('GEOMETRY_INVALID');
    expect(result.current.error).toContain('choose Generate network or Regenerate network');
    expect(f.pf.reloadViewer).not.toHaveBeenCalled();
  });

  it('finishes a newly published aggregate with verified frame evidence before reporting ready', async () => {
    const f = automaticSetup(); const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    expect(result.current.networkStorageStatus).toBe('missing');
    expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
    await act(() => result.current.checkTrays());
    expect(createGeometryTrace).toHaveBeenCalledOnce();
    expect(createGeometryTrace).toHaveBeenCalledWith(ids.project, 'login', expect.objectContaining({
      schemaVersion: 'wfc.pf.geometry-trace-create.v2', aggregateId: f.store.context.currentAggregate!.id,
      expectedProjectionSha256: f.store.context.currentAggregate!.projection.sha256,
      derivationVersion: 'wfc.pf.geometry-trace-derivation.v1',
      expectedRuntimeFingerprintSha256: geometryTraceRuntimeFixture().runtimeFingerprintSha256,
    }), expect.any(AbortSignal));
    expect(vi.mocked(createGeometryTrace).mock.invocationCallOrder[0]).toBeGreaterThan(vi.mocked(api.mutatePreparation).mock.invocationCallOrder[0]);
    expect(result.current.networkReady).toBe(true); expect(result.current.networkReadinessKey).toContain(f.store.traces.get(f.store.context.currentAggregate!.id)!.id);
    expect(result.current.context!.currentAggregate).toEqual(f.store.context.currentAggregate);
  });
  it('repairs a published network without a trace once, without recapturing or republishing its geometry', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const aggregate = structuredClone(f.store.context.currentAggregate);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    expect(result.current.networkStorageStatus).toBe('stored-current');
    expect(result.current.networkReady).toBe(false); expect(createGeometryTrace).not.toHaveBeenCalled();
    await act(() => result.current.checkTrays()); const key = result.current.networkReadinessKey;
    expect(result.current.networkReady).toBe(true); expect(key).not.toBeNull();
    await act(() => result.current.checkTrays());
    expect(result.current.networkReadinessKey).toBe(key); expect(createGeometryTrace).toHaveBeenCalledOnce();
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(f.store.context.currentAggregate).toEqual(aggregate);
  });
  it('shows durable database storage while a saved network is still being verified on reopening', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    let finish!: (trace: GeometryTraceManifest) => void;
    vi.mocked(fetchGeometryTraceManifest).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(fetchGeometryTraceManifest).toHaveBeenCalledOnce());
    expect(result.current.networkStorageStatus).toBe('stored-current'); expect(result.current.context!.currentAggregate).toEqual(f.store.context.currentAggregate);
    expect(result.current.loading).toBe(true); expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
    await act(async () => finish(trace));
    expect(result.current.networkReady).toBe(true); expect(result.current.networkStorageStatus).toBe('stored-current');
    expect(createGeometryTrace).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it.each([true, false])('reloads durable tray checkmarks on returning to Routes without discovery or regeneration (%s)', async inNetwork => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    f.store.context.trays[0].inNetwork = !inNetwork;
    const { result, rerender } = renderHook(({ active }) => useProjectPreparation(f.pf, active), { initialProps: { active: true } });
    await waitFor(() => expect(result.current.networkReady).toBe(true));
    expect(result.current.context!.trays[0].inNetwork).toBe(!inNetwork);
    rerender({ active: false });
    // Another view finished verifying the network while Routes was hidden.
    f.store.context.trays[0].inNetwork = inNetwork;
    const reads = vi.mocked(api.fetchPreparationContext).mock.calls.length;
    rerender({ active: true });
    await waitFor(() => expect(result.current.context!.trays[0].inNetwork).toBe(inNetwork));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(api.fetchPreparationContext).toHaveBeenCalledTimes(reads + 1);
    expect(result.current.networkReady).toBe(true);
    rerender({ active: false }); rerender({ active: true });
    await waitFor(() => expect(api.fetchPreparationContext).toHaveBeenCalledTimes(reads + 2));
    await waitFor(() => expect(result.current.busy).toBe(false));
    expect(result.current.context!.trays[0].inNetwork).toBe(inNetwork);
    expect(api.saveTrayMatches).not.toHaveBeenCalled(); expect(api.savePreparationResolution).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(prepareAssignedCadNetwork).not.toHaveBeenCalled(); expect(createGeometryTrace).not.toHaveBeenCalled();
    expect(f.pf.runProjectPreparation).not.toHaveBeenCalled();
  });
  it('restores a verified saved network after remount without capturing or publishing it again', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    const first = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(first.result.current.networkReady).toBe(true));
    const key = first.result.current.networkReadinessKey; first.unmount();
    const second = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(second.result.current.networkReady).toBe(true));
    expect(second.result.current.networkStorageStatus).toBe('stored-current'); expect(second.result.current.networkReadinessKey).toBe(key);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(createGeometryTrace).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(f.pf.runProjectPreparation).not.toHaveBeenCalled();
  });
  it('invalidates the old ready trace when Path Finder observes a new current artifact and verifies the saved replacement', async () => {
    const f = automaticSetup(), firstSession = f.makeSession(); f.store.sessions.set(firstSession.id, firstSession); f.publishSession(firstSession);
    const firstTrace = f.makeTrace(); f.store.traces.set(firstTrace.aggregateId, firstTrace);
    let pf = withNetworkArtifact(f.pf, f.store.context);
    const { result, rerender } = renderHook(() => useProjectPreparation(pf, true)); await waitFor(() => expect(result.current.networkReady).toBe(true));
    const secondSession = f.makeSession(); f.store.sessions.set(secondSession.id, secondSession); f.publishSession(secondSession);
    const secondTrace = f.makeTrace(); f.store.traces.set(secondTrace.aggregateId, secondTrace);
    pf = withNetworkArtifact(f.pf, f.store.context); rerender();
    expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
    await waitFor(() => expect(result.current.networkReady).toBe(true));
    expect(result.current.context!.currentAggregate!.artifactId).toBe(f.store.context.currentAggregate!.artifactId);
    expect(result.current.networkReadinessKey).toContain(secondTrace.id); expect(api.fetchPreparationContext).toHaveBeenCalledTimes(2);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled(); expect(createGeometryTrace).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
  });
  it('retains saved readiness on location-only Path Finder refreshes with the same planning artifact', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    let pf = withNetworkArtifact(f.pf, f.store.context);
    const { result, rerender } = renderHook(() => useProjectPreparation(pf, true)); await waitFor(() => expect(result.current.networkReady).toBe(true));
    const key = result.current.networkReadinessKey, reads = vi.mocked(api.fetchPreparationContext).mock.calls.length;
    f.store.context.scope.locationRegistryRevision = '99'; f.store.context.endpointNames = ['NEW-FROM', 'NEW-TO'];
    pf = withNetworkArtifact(f.pf, f.store.context); rerender(); await act(async () => {});
    expect(result.current.networkReady).toBe(true); expect(result.current.networkReadinessKey).toBe(key);
    expect(api.fetchPreparationContext).toHaveBeenCalledTimes(reads); expect(createGeometryTrace).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
  });
  it('does not restore an old ready network from a late read after observing a replacement artifact', async () => {
    const f = automaticSetup(), firstSession = f.makeSession(); f.store.sessions.set(firstSession.id, firstSession); f.publishSession(firstSession);
    const firstTrace = f.makeTrace(); f.store.traces.set(firstTrace.aggregateId, firstTrace);
    const oldContext = structuredClone(f.store.context); let pf = withNetworkArtifact(f.pf, oldContext);
    const { result, rerender } = renderHook(() => useProjectPreparation(pf, true)); await waitFor(() => expect(result.current.networkReady).toBe(true));
    let finish!: (context: PreparationContext) => void;
    vi.mocked(api.fetchPreparationContext).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let reading!: Promise<void>; act(() => { reading = result.current.refresh(); }); await waitFor(() => expect(finish).toBeTypeOf('function'));
    const secondSession = f.makeSession(); f.store.sessions.set(secondSession.id, secondSession); f.publishSession(secondSession);
    const secondTrace = f.makeTrace(); f.store.traces.set(secondTrace.aggregateId, secondTrace);
    pf = withNetworkArtifact(f.pf, f.store.context); rerender(); expect(result.current.networkReady).toBe(false);
    await act(async () => { finish(oldContext); await reading; });
    await waitFor(() => expect(result.current.networkReadinessKey).toContain(secondTrace.id));
    expect(result.current.networkReady).toBe(true); expect(result.current.networkTrace?.id).not.toBe(firstTrace.id);
    expect(api.fetchPreparationContext).toHaveBeenCalledTimes(3); expect(createGeometryTrace).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
  });
  it('starts a distinct runtime command only on the next explicit Discover after a definite generation refusal', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    vi.mocked(createGeometryTrace).mockRejectedValueOnce(new GeometryTraceApiError('GEOMETRY_TRACE_DERIVATION_CHANGED', 409, 'Evidence changed', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    const previous = vi.mocked(createGeometryTrace).mock.calls[0][2];
    expect(result.current.unknown).toBe(false); expect(result.current.networkReady).toBe(false); expect(result.current.canMutate).toBe(true);
    expect(result.current.error).toContain('GEOMETRY_TRACE_DERIVATION_CHANGED'); expect(result.current.error).toContain('Generate network or Regenerate network');
    expect(createGeometryTrace).toHaveBeenCalledOnce(); expect(fetchGeometryTraceRuntime).toHaveBeenCalledOnce();
    f.store.runtime = geometryTraceRuntimeFixture('b'.repeat(64));
    await act(() => result.current.checkTrays());
    const current = vi.mocked(createGeometryTrace).mock.calls[1][2];
    expect(current.idempotencyKey).not.toBe(previous.idempotencyKey);
    expect(current).toMatchObject({ schemaVersion: 'wfc.pf.geometry-trace-create.v2', expectedRuntimeFingerprintSha256: f.store.runtime.runtimeFingerprintSha256 });
    expect(result.current.networkReady).toBe(true); expect(result.current.error).toBeNull();
    expect(fetchGeometryTraceRuntime).toHaveBeenCalledTimes(2); expect(api.createPreparation).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('retains the exact pending trace command across a runtime change until explicit reconciliation settles it', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const lost = new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Lost frame receipt', 'unknown');
    vi.mocked(createGeometryTrace).mockRejectedValueOnce(lost).mockRejectedValueOnce(lost).mockRejectedValueOnce(lost)
      .mockRejectedValueOnce(new GeometryTraceApiError('GEOMETRY_TRACE_DERIVATION_CHANGED', 409, 'Evidence changed', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    const original = vi.mocked(createGeometryTrace).mock.calls[0][2];
    expect(result.current.unknown).toBe(true); expect(fetchGeometryTraceRuntime).toHaveBeenCalledOnce();
    f.store.runtime = geometryTraceRuntimeFixture('b'.repeat(64));
    await act(() => result.current.checkTrays());
    expect(vi.mocked(createGeometryTrace).mock.calls).toHaveLength(4);
    expect(vi.mocked(createGeometryTrace).mock.calls.every(call => call[2] === original)).toBe(true);
    expect(fetchGeometryTraceRuntime).toHaveBeenCalledOnce(); expect(result.current.unknown).toBe(false); expect(result.current.networkReady).toBe(false);
    expect(result.current.error).toContain('GEOMETRY_TRACE_DERIVATION_CHANGED');
    await act(() => result.current.checkTrays());
    expect(vi.mocked(createGeometryTrace).mock.calls[4][2].idempotencyKey).not.toBe(original.idempotencyKey);
    expect(fetchGeometryTraceRuntime).toHaveBeenCalledTimes(2); expect(result.current.networkReady).toBe(true);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('verifies an existing trace on initial load and reuses it across endpoint registry changes', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.networkReady).toBe(true));
    expect(result.current.networkStorageStatus).toBe('stored-current');
    const key = result.current.networkReadinessKey;
    expect(fetchGeometryTraceManifest).toHaveBeenCalledWith(ids.project, 'login', trace.id, expect.any(AbortSignal), { requireProjection: true });
    expect(createGeometryTrace).not.toHaveBeenCalled(); expect(fetchGeometryTraceRuntime).not.toHaveBeenCalled();
    f.store.runtime = geometryTraceRuntimeFixture('b'.repeat(64));
    f.store.context.scope.locationRegistryRevision = '99'; f.store.context.endpointNames = ['NEW-FROM', 'NEW-TO'];
    await act(() => result.current.checkTrays());
    expect(result.current.networkReady).toBe(true); expect(result.current.networkStorageStatus).toBe('stored-current'); expect(result.current.networkReadinessKey).toBe(key);
    expect(createGeometryTrace).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(fetchGeometryTraceRuntime).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(result.current.networkTrace?.runtimeFingerprint).toEqual(trace.runtimeFingerprint);
    f.store.context.scope.routingPolicyRevision = '99'; await act(() => result.current.refresh());
    expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull(); expect(result.current.networkStorageStatus).toBe('stored-needs-update');
  });
  it('keeps a verified final receipt ready without optional status reads that can reach the database deadline', async () => {
    const f = automaticSetup();
    vi.mocked(createGeometryTrace).mockImplementationOnce(async (project, token, command) => {
      const receipt = await f.createTrace(project, token, command);
      vi.mocked(api.fetchPreparationContext).mockRejectedValue(new api.PreparationApiError(
        'PREPARATION_DATABASE_BUSY', 503, 'The preparation database deadline was reached.', 'unknown'));
      vi.mocked(fetchGeometryTraces).mockRejectedValue(new GeometryTraceApiError(
        'REQUEST_TIMEOUT', null, 'The optional trace read timed out.', 'unknown'));
      return receipt;
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(createGeometryTrace).toHaveBeenCalledOnce(); expect(result.current.error).toBeNull();
    expect(result.current.unknown).toBe(false); expect(result.current.networkReady).toBe(true);
    expect(result.current.canMutate).toBe(true); expect(result.current.session?.state).toBe('published');
    expect(result.current.notice).toBe('Tray network updated.');
    const finalWrite = vi.mocked(createGeometryTrace).mock.invocationCallOrder[0];
    expect(vi.mocked(api.fetchPreparationContext).mock.invocationCallOrder.every(order => order < finalWrite)).toBe(true);
    expect(vi.mocked(fetchGeometryTraces).mock.invocationCallOrder.every(order => order < finalWrite)).toBe(true);
  });
  it.each(['routingPolicyRevision', 'catalogRevision', 'resolutionRevision'] as const)(
    'does not make an historical duplicate receipt ready after %s changes', async revision => {
      const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
      vi.mocked(createGeometryTrace).mockImplementationOnce(async (project, token, command) => {
        const receipt = await f.createTrace(project, token, command);
        Object.assign(f.store.context.scope, { [revision]: '99' });
        return { ...receipt, duplicate: true };
      });
      const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
      await act(() => result.current.checkTrays());
      expect(createGeometryTrace).toHaveBeenCalledOnce(); expect(result.current.unknown).toBe(false);
      expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
      expect(result.current.canMutate).toBe(true); expect(result.current.context?.scope).toEqual(f.store.context.scope);
      expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    },
  );
  it('keeps a duplicate frame write confirmed when fresh status hits its deadline and refreshes it without replay', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const readContext = vi.mocked(api.fetchPreparationContext).getMockImplementation()!;
    vi.mocked(createGeometryTrace).mockImplementationOnce(async (project, token, command) => {
      const receipt = await f.createTrace(project, token, command);
      vi.mocked(api.fetchPreparationContext).mockRejectedValue(new api.PreparationApiError(
        'PREPARATION_DATABASE_BUSY', 503, 'The preparation database deadline was reached.', 'unknown'));
      return { ...receipt, duplicate: true };
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(createGeometryTrace).toHaveBeenCalledOnce(); expect(result.current.unknown).toBe(false);
    expect(result.current.networkReady).toBe(false); expect(result.current.canMutate).toBe(true);
    expect(result.current.error).toContain('database deadline');
    await act(() => result.current.retry()); expect(createGeometryTrace).toHaveBeenCalledOnce();
    vi.mocked(api.fetchPreparationContext).mockImplementation(readContext);
    await act(() => result.current.refresh());
    expect(result.current.networkReady).toBe(true); expect(result.current.unknown).toBe(false);
    expect(createGeometryTrace).toHaveBeenCalledOnce(); expect(f.capture).not.toHaveBeenCalled();
  });
  it('reconciles a lost final frame receipt from its verified manifest without another write', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    vi.mocked(createGeometryTrace).mockImplementationOnce(async (project, token, command) => {
      await f.createTrace(project, token, command); throw new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Lost frame receipt', 'unknown');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(createGeometryTrace).toHaveBeenCalledOnce();
    expect(fetchGeometryTraceManifest).toHaveBeenCalledWith(ids.project, 'login',
      f.store.traces.get(f.store.context.currentAggregate!.id)!.id, expect.any(AbortSignal), { requireProjection: true });
    expect(result.current.unknown).toBe(false); expect(result.current.networkReady).toBe(true); expect(result.current.canMutate).toBe(true);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('retries only the exact final command when its receipt and preparation status are temporarily unavailable', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    vi.mocked(createGeometryTrace).mockImplementationOnce(async (project, token, command) => {
      await f.createTrace(project, token, command);
      vi.mocked(api.fetchPreparationContext).mockRejectedValueOnce(new api.PreparationApiError(
        'PREPARATION_DATABASE_BUSY', 503, 'The preparation database deadline was reached.', 'unknown'));
      throw new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Lost frame receipt', 'unknown');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    const calls = vi.mocked(createGeometryTrace).mock.calls;
    expect(calls).toHaveLength(2); expect(calls[1][2]).toBe(calls[0][2]);
    expect(result.current.unknown).toBe(false); expect(result.current.networkReady).toBe(true); expect(result.current.canMutate).toBe(true);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it.each(['model', 'session', 'capture-frame', 'projection', 'object-count', 'derivation'] as const)(
    'does not mark the network ready from a mismatched %s final receipt', async kind => {
      const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
      vi.mocked(createGeometryTrace).mockImplementation(async () => {
        const trace = f.makeTrace();
        if (kind === 'model') trace.modelVersionId = crypto.randomUUID();
        if (kind === 'session') trace.sessionId = crypto.randomUUID();
        if (kind === 'capture-frame') trace.captureFrameId = crypto.randomUUID();
        if (kind === 'projection') trace.projection.sha256 = 'f'.repeat(64);
        if (kind === 'object-count') trace.counts.objects++;
        if (kind === 'derivation') Object.assign(trace, { derivationVersion: 'unrecognised-derivation' });
        return { schemaVersion: 'wfc.pf.geometry-trace-receipt.v1', duplicate: false, trace };
      });
      const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
      await act(() => result.current.checkTrays());
      expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
      expect(result.current.unknown).toBe(true); expect(result.current.canMutate).toBe(false);
      expect(createGeometryTrace).toHaveBeenCalledTimes(3); expect(f.capture).not.toHaveBeenCalled();
    },
  );
  it('confirms an exact historical final command after the routing scope changes without restoring old readiness', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    vi.mocked(createGeometryTrace).mockImplementationOnce(async (project, token, command) => {
      await f.createTrace(project, token, command);
      f.store.context.scope.routingPolicyRevision = '2';
      throw new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Lost frame receipt', 'unknown');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    const calls = vi.mocked(createGeometryTrace).mock.calls;
    expect(calls).toHaveLength(2); expect(calls[1][2]).toBe(calls[0][2]);
    expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
    expect(result.current.unknown).toBe(false); expect(result.current.conflict).toBe(false); expect(result.current.canMutate).toBe(true);
    expect(result.current.context?.scope.routingPolicyRevision).toBe('2');
    expect(f.capture).not.toHaveBeenCalled(); expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('allows an explicit exact receipt retry after bounded recovery observed a changed scope', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const lost = async (project: string, token: string, command: Parameters<typeof createGeometryTrace>[2]) => {
      await f.createTrace(project, token, command);
      f.store.context.scope.routingPolicyRevision = '2';
      throw new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Lost frame receipt', 'unknown');
    };
    vi.mocked(createGeometryTrace).mockImplementationOnce(lost).mockImplementationOnce(lost).mockImplementationOnce(lost);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(createGeometryTrace).toHaveBeenCalledTimes(3); expect(result.current.unknown).toBe(true);
    expect(result.current.canMutate).toBe(false); expect(result.current.networkReady).toBe(false);
    await act(() => result.current.refresh());
    expect(createGeometryTrace).toHaveBeenCalledTimes(3); expect(result.current.unknown).toBe(true);
    await act(() => result.current.retry());
    const calls = vi.mocked(createGeometryTrace).mock.calls;
    expect(calls).toHaveLength(4); expect(calls.every(call => call[2] === calls[0][2])).toBe(true);
    expect(result.current.unknown).toBe(false); expect(result.current.conflict).toBe(false); expect(result.current.canMutate).toBe(true);
    expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
    expect(result.current.context?.scope.routingPolicyRevision).toBe('2');
    expect(f.capture).not.toHaveBeenCalled(); expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('unlocks a stale uncommitted exact final command when its replay is definitively refused', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    vi.mocked(createGeometryTrace).mockImplementationOnce(async () => {
      f.store.context.scope.routingPolicyRevision = '2';
      throw new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Lost frame receipt', 'unknown');
    }).mockRejectedValueOnce(new GeometryTraceApiError('PREPARATION_SCOPE_STALE', 409,
      'Routing permissions changed while the network was being prepared. Discover the project trays again.', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    const calls = vi.mocked(createGeometryTrace).mock.calls;
    expect(calls).toHaveLength(2); expect(calls[1][2]).toBe(calls[0][2]);
    expect(result.current.unknown).toBe(false); expect(result.current.conflict).toBe(false); expect(result.current.canMutate).toBe(true);
    expect(result.current.error).toContain('Routing permissions changed'); expect(result.current.networkReady).toBe(false);
    expect(f.store.traces.size).toBe(0); expect(f.capture).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('confirms a final receipt without marking it ready after the active model changes while its write is in flight', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    let finish!: () => void;
    vi.mocked(createGeometryTrace).mockImplementationOnce((project, token, command) => new Promise(done => {
      finish = async () => done(await f.createTrace(project, token, command));
    }));
    const hook = renderHook(pf => useProjectPreparation(pf, true), { initialProps: withModel(f.pf, f.context.scope) });
    await waitFor(() => expect(hook.result.current.context).not.toBeNull());
    let work!: Promise<void>; act(() => { work = hook.result.current.checkTrays(); });
    await waitFor(() => expect(finish).toBeDefined());
    hook.rerender(withModel(f.pf, { ...f.context.scope, modelVersionId: crypto.randomUUID(), selectionRevision: '2' }));
    await act(async () => { finish(); await work; });
    expect(hook.result.current.networkReady).toBe(false); expect(hook.result.current.networkReadinessKey).toBeNull();
    expect(hook.result.current.unknown).toBe(false);
    expect(createGeometryTrace).toHaveBeenCalledOnce(); expect(f.capture).not.toHaveBeenCalled();
  });
  it('bounds unknown receipt recovery and lets a matching refresh unlock without another final write', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const listTraces = vi.mocked(fetchGeometryTraces).getMockImplementation()!;
    const lost = async (project: string, token: string, command: Parameters<typeof createGeometryTrace>[2]) => {
      await f.createTrace(project, token, command);
      vi.mocked(fetchGeometryTraces).mockRejectedValue(new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Readback unavailable', 'unknown'));
      throw new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Lost frame receipt', 'unknown');
    };
    vi.mocked(createGeometryTrace).mockImplementationOnce(lost).mockImplementationOnce(lost).mockImplementationOnce(lost);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(createGeometryTrace).toHaveBeenCalledTimes(3); expect(result.current.busy).toBe(false);
    expect(result.current.unknown).toBe(true); expect(result.current.canMutate).toBe(false);
    const command = vi.mocked(createGeometryTrace).mock.calls[0][2];
    expect(vi.mocked(createGeometryTrace).mock.calls.every(call => call[2] === command)).toBe(true);
    await act(() => result.current.refresh()); expect(result.current.unknown).toBe(true);
    vi.mocked(fetchGeometryTraces).mockImplementation(listTraces);
    await act(() => result.current.refresh());
    expect(createGeometryTrace).toHaveBeenCalledTimes(3);
    expect(result.current.unknown).toBe(false); expect(result.current.canMutate).toBe(true); expect(result.current.networkReady).toBe(true);
    expect(result.current.notice).toBe('Tray network is ready for routing calculations.');
    expect(f.pf.reloadViewer).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('reconstructs the same frame command after remount when its previous receipt is unknown', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const lost = new GeometryTraceApiError('REQUEST_TIMEOUT', null, 'Unknown receipt', 'unknown');
    vi.mocked(createGeometryTrace).mockRejectedValueOnce(lost).mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
    const first = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(first.result.current.context).not.toBeNull());
    await act(() => first.result.current.checkTrays()); expect(first.result.current.unknown).toBe(true);
    const command = vi.mocked(createGeometryTrace).mock.calls[0][2]; first.unmount();
    const second = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(second.result.current.context).not.toBeNull());
    await act(() => second.result.current.checkTrays());
    expect(vi.mocked(createGeometryTrace).mock.calls[3][2]).toEqual(command);
    expect(second.result.current.networkReady).toBe(true); expect(f.capture).not.toHaveBeenCalled();
  });
  it('retains published assignments but never reports a missing restored projection ready', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    const trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
    const before = structuredClone(f.store.context);
    vi.mocked(fetchGeometryTraceManifest).mockRejectedValue(new GeometryTraceApiError('PREPARATION_SNAPSHOT_MISSING', 409,
      'The saved routing network file is missing. Restore the Path Finder files from the matching backup.', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.error).toContain('PREPARATION_SNAPSHOT_MISSING');
    expect(result.current.context).toEqual(before); expect(result.current.session?.state).toBe('published');
    expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
    expect(result.current.networkTrace).toBeNull(); expect(result.current.unknown).toBe(false);
    expect(fetchGeometryTraceManifest).toHaveBeenCalledWith(ids.project, 'login', trace.id, expect.any(AbortSignal), { requireProjection: true });
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(createGeometryTrace).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
  });
  it.each(['model', 'session', 'capture-frame', 'projection', 'object-count', 'manifest-hash'] as const)(
    'does not mark the network ready from a mismatched %s trace', async kind => {
      const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
      const trace = f.makeTrace(); f.store.traces.set(trace.aggregateId, trace);
      const altered = structuredClone(trace);
      if (kind === 'model') altered.modelVersionId = crypto.randomUUID();
      if (kind === 'session') altered.sessionId = crypto.randomUUID();
      if (kind === 'capture-frame') altered.captureFrameId = crypto.randomUUID();
      if (kind === 'projection') altered.projection.sha256 = 'f'.repeat(64);
      if (kind === 'object-count') altered.counts.objects++;
      if (kind === 'manifest-hash') altered.contentSha256 = 'f'.repeat(64);
      vi.mocked(fetchGeometryTraceManifest).mockResolvedValue(altered);
      const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.error).not.toBeNull());
      expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
      expect(createGeometryTrace).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
    },
  );
  it('keeps a missing frame visible when derivation is refused and never creates another preparation', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    vi.mocked(createGeometryTrace).mockRejectedValueOnce(new GeometryTraceApiError('GEOMETRY_TRACE_BUILD_INVALID', 409, 'Frame derivation refused', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.error).toBe('Frame derivation refused (GEOMETRY_TRACE_BUILD_INVALID)'); expect(result.current.unknown).toBe(false);
    expect(result.current.conflict).toBe(false); expect(result.current.canMutate).toBe(true); expect(createGeometryTrace).toHaveBeenCalledOnce();
    expect(result.current.networkReady).toBe(false); expect(result.current.networkReadinessKey).toBeNull();
    expect(result.current.notice ?? '').not.toMatch(/up to date|network updated/i);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('checks, creates, collects and publishes in one operation using fresh return values', async () => {
    const f = automaticSetup(); const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.error).toBeNull(); expect(result.current.notice).toBe('Tray network updated.');
    expect(f.discover).toHaveBeenCalledOnce(); expect(f.discover.mock.calls[0][3]).toEqual({ skipEquipment: true });
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(api.createPreparation).toHaveBeenCalledWith(ids.project, 'login',
      expect.objectContaining({ expected: f.context.scope, unresolvedTrayPolicy: 'skip', discovery: f.discovery }), expect.any(AbortSignal));
    expect(f.capture).toHaveBeenCalledOnce(); expect(api.uploadPreparationPart).toHaveBeenCalledOnce();
    expect(api.mutatePreparation).toHaveBeenCalledWith(ids.project, 'login', result.current.session!.id, 'publish',
      expect.objectContaining({ expectedSessionRevision: '2' }), expect.any(AbortSignal));
    expect(result.current.session?.state).toBe('published'); expect(f.pf.refresh).toHaveBeenCalledOnce();
  });
  it('reuses the current published network and its own session instead of a newer unrelated frozen plan', async () => {
    const f = automaticSetup(), published = f.makeSession(); f.store.sessions.set(published.id, published); f.publishSession(published);
    const unrelated = f.makeSession(); unrelated.plan.routingPolicyRevision = '0'; f.store.sessions.set(unrelated.id, unrelated);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays()); await act(() => result.current.checkTrays());
    expect(result.current.session?.id).toBe(published.id); expect(result.current.notice).toBe('Tray network is up to date.');
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('does not rebuild published routing geometry when only From/To location bindings change', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    f.store.context.scope.locationRegistryRevision = '8';
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.notice).toBe('Tray network is up to date.'); expect(api.createPreparation).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('opts into server skip decisions without writing automatic exclusions and refreshes skipped candidates on later checks', async () => {
    const f = automaticSetup(), missingId = crypto.randomUUID();
    f.store.context.trays.push({ ...f.context.trays[0], projectTrayId: missingId, rawName: 'Missing tray', routeName: '/MISSING' });
    f.store.skippedTrays = [{ projectTrayId: missingId, reason: 'TRAY_ROOT_MISSING' }];
    f.discover.mockResolvedValue({ ...f.discovery, trays: [...f.discovery.trays, { projectTrayId: missingId, candidateRootObjectIds: [] }] });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays()); await act(() => result.current.checkTrays());
    expect(api.savePreparationResolution).not.toHaveBeenCalled(); expect(api.createPreparation).toHaveBeenCalledOnce();
    expect(f.capture).toHaveBeenCalledOnce(); expect(api.mutatePreparation).toHaveBeenCalledOnce(); expect(f.discover).toHaveBeenCalledTimes(2);
    expect(result.current.session?.plan.requestedScope.skippedTrays).toEqual(f.store.skippedTrays);
  });
  it('saves a selected tray without preparing the network until Generate is explicitly requested', async () => {
    const f = automaticSetup(); const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull()); await act(() => result.current.assignTray(ids.tray, ['dbid:23', 'dbid:24']));
    expect(api.savePreparationResolution).toHaveBeenCalledWith(ids.project, 'login', expect.objectContaining({ projectTrayId: ids.tray,
      mode: 'roots', rootObjectIds: ['dbid:23', 'dbid:24'], expected: f.context.scope, reason: 'Assigned from the current model selection.' }), expect.any(AbortSignal));
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(result.current.notice).toBe('Tray assignment saved. Selected sections belong only to this tray and were removed from any previous tray. Choose Generate network or Regenerate network to update the routing network.');
    expect(result.current.context?.resolutions[0].rootObjectIds).toEqual(['dbid:23', 'dbid:24']);
    expect(result.current.canMutate).toBe(true); expect(result.current.networkReady).toBe(false);
    await act(() => result.current.generateNetwork());
    expect(api.createPreparation).toHaveBeenCalledWith(ids.project, 'login', expect.objectContaining({ expected: expect.objectContaining({ resolutionRevision: '1' }) }), expect.any(AbortSignal));
    expect(result.current.notice).toBe('Tray network updated.');
    const published = f.store.context.currentAggregate;
    await act(() => result.current.assignTray(ids.tray, ['dbid:25']));
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce();
    expect(f.store.context.currentAggregate).toBe(published); expect(result.current.networkReady).toBe(false);
    expect(result.current.canMutate).toBe(true);
  });
  it('reconciles a committed assignment with its exact key without starting network preparation', async () => {
    const f = automaticSetup(), save = vi.mocked(api.savePreparationResolution).getMockImplementation()!;
    let receipt: Awaited<ReturnType<typeof api.savePreparationResolution>>;
    vi.mocked(api.savePreparationResolution).mockImplementationOnce(async (...args) => {
      receipt = await save(...args); throw new TypeError('Lost assignment receipt');
    }).mockImplementationOnce(async () => receipt);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.assignTray(ids.tray, ['dbid:23']));
    const calls = vi.mocked(api.savePreparationResolution).mock.calls;
    expect(calls).toHaveLength(2); expect(calls[1][2]).toBe(calls[0][2]);
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(result.current.context?.scope.resolutionRevision).toBe('1'); expect(result.current.unknown).toBe(false);
    expect(result.current.canMutate).toBe(true); expect(result.current.networkReady).toBe(false);
  });
  it('replays an actual database-busy unknown response with the exact saved assignment', async () => {
    const f = automaticSetup();
    vi.mocked(api.savePreparationResolution).mockRejectedValueOnce(new api.PreparationApiError('PREPARATION_DATABASE_BUSY', 503, 'The project is busy', 'unknown'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.assignTray(ids.tray, ['dbid:23']));
    const calls = vi.mocked(api.savePreparationResolution).mock.calls;
    expect(calls).toHaveLength(2); expect(calls[1][2]).toBe(calls[0][2]);
    expect(result.current.context?.scope.resolutionRevision).toBe('1'); expect(result.current.unknown).toBe(false);
    expect(result.current.canMutate).toBe(true); expect(result.current.networkReady).toBe(false); expect(f.pf.reloadViewer).not.toHaveBeenCalled();
  });
  it('does not retry a definite validation refusal or leave assignments locked after refreshing scope', async () => {
    const f = automaticSetup();
    vi.mocked(api.savePreparationResolution).mockRejectedValueOnce(new api.PreparationApiError('PREPARATION_SELECTION_INVALID', 400, 'The selected objects are invalid', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.assignTray(ids.tray, ['dbid:23']));
    expect(api.savePreparationResolution).toHaveBeenCalledOnce(); expect(f.capture).not.toHaveBeenCalled(); expect(api.createPreparation).not.toHaveBeenCalled();
    expect(result.current.error).toBe('The selected objects are invalid'); expect(result.current.unknown).toBe(false); expect(result.current.canMutate).toBe(true);
  });
  it('renews same-model stale manual roots serially before discovery while preserving their selected IDs', async () => {
    const f = automaticSetup(), secondId = crypto.randomUUID(); f.store.context.trays.push({ ...f.context.trays[0], projectTrayId: secondId });
    f.store.context.resolutions = [ids.tray, secondId].map((projectTrayId, at) => ({ id: crypto.randomUUID(), projectTrayId, mode: 'roots',
      rootObjectIds: [`dbid:${23 + at}`], reason: 'Original selection', actorId: ids.actor, createdAt: new Date().toISOString(),
      scope: { ...f.context.scope, routingPolicyRevision: '0' } }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(api.savePreparationResolution).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.savePreparationResolution).mock.calls.map(call => call[2].expected.resolutionRevision)).toEqual(['0', '1']);
    expect(vi.mocked(api.savePreparationResolution).mock.calls.map(call => call[2].rootObjectIds)).toEqual([['dbid:23'], ['dbid:24']]);
    expect(f.discover.mock.calls[0][0].scope.resolutionRevision).toBe('2'); expect(result.current.notice).toBe('Tray network updated.');
  });
  it.each(['catalogRevision', 'routingPolicyRevision'] as const)('regenerates after %s changes by renewing same-model assignments before discovery', async changed => {
    const f = automaticSetup(), secondId = crypto.randomUUID();
    f.store.context.trays.push({ ...f.context.trays[0], projectTrayId: secondId });
    f.store.context.resolutions = [ids.tray, secondId].map((projectTrayId, at) => ({ id: crypto.randomUUID(), projectTrayId, mode: 'roots',
      rootObjectIds: [`dbid:${23 + at}`], reason: 'Saved physical tray selection', actorId: ids.actor, createdAt: new Date().toISOString(),
      scope: { ...f.context.scope, [changed]: '0' } }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork());
    expect(result.current.error).toBeNull();
    expect(api.savePreparationResolution).toHaveBeenCalledTimes(2);
    const writes = vi.mocked(api.savePreparationResolution);
    expect(writes.mock.calls.map(call => call[2].expected.resolutionRevision)).toEqual(['0', '1']);
    expect(writes.mock.calls.map(call => call[2].rootObjectIds)).toEqual([['dbid:23'], ['dbid:24']]);
    expect(writes.mock.invocationCallOrder.at(-1)!).toBeLessThan(f.discover.mock.invocationCallOrder[0]);
    expect(f.discover.mock.calls[0][0].scope.resolutionRevision).toBe('2');
    expect(f.discover.mock.calls[0][3]).toEqual({ skipEquipment: true, assignedOnly: true });
    expect(api.saveTrayMatches).not.toHaveBeenCalled();
    expect(api.createPreparation).toHaveBeenCalledOnce();
    expect(f.capture).toHaveBeenCalledOnce();
    expect(result.current.networkReady).toBe(true);
  });
  it.each(['modelVersionId', 'selectionRevision', 'contentFingerprint'] as const)('never renews or captures assignments from a different %s during regeneration', async changed => {
    const f = automaticSetup();
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:23'],
      reason: 'Old model selection', actorId: ids.actor, createdAt: new Date().toISOString(),
      scope: { ...f.context.scope, [changed]: changed === 'modelVersionId' ? crypto.randomUUID() : changed === 'contentFingerprint' ? 'f'.repeat(64) : '99' } }];
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.generateNetwork());
    expect(result.current.error).toContain('No project trays are assigned');
    expect(api.savePreparationResolution).not.toHaveBeenCalled();
    expect(f.discover).not.toHaveBeenCalled();
    expect(api.createPreparation).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled();
  });
  it.each([false, true])('restores a previous assignment before capturing the new revision (already prepared: %s)', async alreadyPrepared => {
    const f = automaticSetup(), resolutionId = crypto.randomUUID(), oldModel = crypto.randomUUID();
    const identity = { externalId: 'old-export-id', guid: '7586ffbb-1d0a-5942-b687-06884123c866', sourceFile: '01-50_MSR_Kabeltassen.dwg' };
    f.store.context.resolutions = [{ id: resolutionId, projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:23'],
      reason: 'Old manual assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.context.scope, modelVersionId: oldModel } }];
    f.store.context.trayAssignmentCarryover = [{ resolutionId, projectTrayId: ids.tray, sourceModelVersionId: oldModel,
      roots: [{ objectId: 'dbid:23', identity }] }];
    if (alreadyPrepared) {
      const session = f.makeSession(); f.store.sessions.set(session.id, session); f.publishSession(session);
    }
    const resolve = vi.fn().mockResolvedValue({ schemaVersion: 'wfc.pf.tray-identity-response.v1', matches: [{ identity, status: 'unique', objectIds: [91] }] });
    const run = f.pf.runProjectPreparation;
    vi.mocked(run).mockImplementation(async (_scope, operation) => operation({ assertCurrent: () => {}, resolveTrayIdentities: resolve,
      capture: f.capture, discover: vi.fn(), readSelection: vi.fn(), readTrayRootSelection: vi.fn(), captureBarriers: vi.fn(), publishBarriers: vi.fn() }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ schemaVersion: 'wfc.pf.tray-identity-request.v1', identities: [identity] });
    expect(api.savePreparationResolution).toHaveBeenCalledOnce();
    expect(vi.mocked(api.savePreparationResolution).mock.calls[0][2]).toMatchObject({ expected: { modelVersionId: f.context.scope.modelVersionId }, rootObjectIds: ['dbid:91'] });
    expect(f.discover.mock.calls[0][0].resolutions[0].rootObjectIds).toEqual(['dbid:91']);
    expect(f.capture).toHaveBeenCalledOnce(); expect(result.current.notice).toContain('1 tray assignments were restored');
  });
  it.each([false, true])('batches cross-revision identity lookups within record and byte limits (long IDs: %s)', async longIds => {
    const f = automaticSetup(), resolutionId = crypto.randomUUID(), oldModel = crypto.randomUUID();
    const identities = Array.from({ length: 65 }, (_, at) => ({ externalId: `old-${at}-${longIds ? 'x'.repeat(1000) : ''}`, guid: null, sourceFile: null }));
    const oldRoots = identities.map((_, at) => `dbid:${at + 1}`);
    f.store.context.resolutions = [{ id: resolutionId, projectTrayId: ids.tray, mode: 'roots', rootObjectIds: oldRoots,
      reason: 'Old manual assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.context.scope, modelVersionId: oldModel } }];
    f.store.context.trayAssignmentCarryover = [{ resolutionId, projectTrayId: ids.tray, sourceModelVersionId: oldModel,
      roots: identities.map((identity, at) => ({ objectId: oldRoots[at], identity })) }];
    const resolve = vi.fn(async (request: TrayIdentityRequest) => ({ schemaVersion: 'wfc.pf.tray-identity-response.v1' as const,
      matches: request.identities.map(identity => ({ identity, status: 'unique' as const, objectIds: [identities.findIndex(item => item.externalId === identity.externalId) + 100] })) }));
    vi.mocked(f.pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation({ assertCurrent: () => {}, resolveTrayIdentities: resolve,
      capture: f.capture, discover: vi.fn(), readSelection: vi.fn(), readTrayRootSelection: vi.fn(), captureBarriers: vi.fn(), publishBarriers: vi.fn() }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    const requests = resolve.mock.calls.map(call => call[0]);
    expect(requests.length).toBeGreaterThanOrEqual(3);
    expect(requests.every(validateTrayIdentityRequest)).toBe(true);
    expect(requests.flatMap(request => request.identities)).toEqual(identities);
    if (longIds) expect(requests[0].identities.length).toBeLessThan(32);
    else expect(requests.map(request => request.identities.length)).toEqual([32, 32, 1]);
    expect(api.savePreparationResolution).toHaveBeenCalledOnce();
    expect(vi.mocked(api.savePreparationResolution).mock.calls[0][2].rootObjectIds).toEqual(identities.map((_, at) => `dbid:${at + 100}`));
  });
  it('does not write a completed identity lookup after the active model changes during that lookup', async () => {
    const f = automaticSetup(), resolutionId = crypto.randomUUID(), oldModel = crypto.randomUUID();
    const identity = { externalId: 'old-export-id', guid: null, sourceFile: null };
    f.store.context.resolutions = [{ id: resolutionId, projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:23'],
      reason: 'Old manual assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.context.scope, modelVersionId: oldModel } }];
    f.store.context.trayAssignmentCarryover = [{ resolutionId, projectTrayId: ids.tray, sourceModelVersionId: oldModel, roots: [{ objectId: 'dbid:23', identity }] }];
    let finish!: () => void;
    const resolve = vi.fn(() => new Promise<Awaited<ReturnType<NonNullable<ProjectPreparationViewer['resolveTrayIdentities']>>>>(done => {
      finish = () => done({ schemaVersion: 'wfc.pf.tray-identity-response.v1', matches: [{ identity, status: 'unique', objectIds: [91] }] });
    }));
    vi.mocked(f.pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation({ assertCurrent: () => {}, resolveTrayIdentities: resolve,
      capture: f.capture, discover: vi.fn(), readSelection: vi.fn(), readTrayRootSelection: vi.fn(), captureBarriers: vi.fn(), publishBarriers: vi.fn() }));
    const hook = renderHook(pf => useProjectPreparation(pf, true), { initialProps: withModel(f.pf, f.context.scope) });
    await waitFor(() => expect(hook.result.current.context).not.toBeNull());
    let work!: Promise<void>;
    act(() => { work = hook.result.current.checkTrays(); });
    await waitFor(() => expect(resolve).toHaveBeenCalledOnce());
    hook.rerender(withModel(f.pf, { ...f.context.scope, modelVersionId: crypto.randomUUID(), selectionRevision: '2' }));
    await act(async () => { finish(); await work; });
    expect(api.savePreparationResolution).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
    expect(f.store.context.resolutions[0].id).toBe(resolutionId);
  });
  it('never restores only part of a multi-object assignment when a GUID is ambiguous', async () => {
    const f = automaticSetup(), resolutionId = crypto.randomUUID(), oldModel = crypto.randomUUID();
    const identities = [23, 24].map(n => ({ externalId: `old-${n}`, guid: null, sourceFile: null }));
    f.store.context.resolutions = [{ id: resolutionId, projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:23', 'dbid:24'],
      reason: 'Old manual assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.context.scope, modelVersionId: oldModel } }];
    f.store.context.trayAssignmentCarryover = [{ resolutionId, projectTrayId: ids.tray, sourceModelVersionId: oldModel,
      roots: identities.map((identity, at) => ({ objectId: `dbid:${23 + at}`, identity })) }];
    const resolve = vi.fn().mockResolvedValue({ schemaVersion: 'wfc.pf.tray-identity-response.v1', matches: [
      { identity: identities[0], status: 'unique', objectIds: [91] }, { identity: identities[1], status: 'ambiguous', objectIds: [92, 93] }] });
    vi.mocked(f.pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation({ assertCurrent: () => {}, resolveTrayIdentities: resolve,
      capture: f.capture, discover: vi.fn(), readSelection: vi.fn(), readTrayRootSelection: vi.fn(), captureBarriers: vi.fn(), publishBarriers: vi.fn() }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(api.savePreparationResolution).not.toHaveBeenCalled(); expect(result.current.notice).toContain('Could not uniquely recognise 1 assigned trays');
  });
  it('retains old assignments without writing when the new model identity scan is interrupted', async () => {
    const f = automaticSetup(), resolutionId = crypto.randomUUID(), oldModel = crypto.randomUUID();
    const identity = { externalId: 'old-export-id', guid: null, sourceFile: null };
    f.store.context.resolutions = [{ id: resolutionId, projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:23'],
      reason: 'Old manual assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.context.scope, modelVersionId: oldModel } }];
    f.store.context.trayAssignmentCarryover = [{ resolutionId, projectTrayId: ids.tray, sourceModelVersionId: oldModel, roots: [{ objectId: 'dbid:23', identity }] }];
    vi.mocked(f.pf.runProjectPreparation).mockRejectedValueOnce(new DOMException('Model changed', 'AbortError'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(api.savePreparationResolution).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
    expect(f.store.context.resolutions[0].id).toBe(resolutionId);
  });
  it('keeps assignments and the published network after unreadable identity properties, then accepts a retry', async () => {
    const f = automaticSetup(), resolutionId = crypto.randomUUID(), oldModel = crypto.randomUUID();
    const identity = { externalId: 'old-export-id', guid: null, sourceFile: null };
    f.store.context.resolutions = [{ id: resolutionId, projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:23'],
      reason: 'Old manual assignment', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.context.scope, modelVersionId: oldModel } }];
    f.store.context.trayAssignmentCarryover = [{ resolutionId, projectTrayId: ids.tray, sourceModelVersionId: oldModel,
      roots: [{ objectId: 'dbid:23', identity }] }];
    const existing = f.makeSession(); f.publishSession(existing);
    const original = structuredClone(f.store.context);
    let fail!: (error: unknown) => void;
    const resolve = vi.fn().mockImplementationOnce(() => new Promise((_done, reject) => { fail = reject; }))
      .mockResolvedValueOnce({ schemaVersion: 'wfc.pf.tray-identity-response.v1', matches: [{ identity, status: 'unique', objectIds: [91] }] });
    vi.mocked(f.pf.runProjectPreparation).mockImplementation(async (_scope, operation) => operation({ assertCurrent: () => {}, resolveTrayIdentities: resolve,
      capture: f.capture, discover: vi.fn(), readSelection: vi.fn(), readTrayRootSelection: vi.fn(), captureBarriers: vi.fn(), publishBarriers: vi.fn() }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    let work!: Promise<void>; act(() => { work = result.current.checkTrays(); });
    await waitFor(() => expect(resolve).toHaveBeenCalledOnce()); expect(result.current.busy).toBe(true);
    await act(async () => { fail(Object.assign(new ViewerAccessError('TRAY_IDENTITY_ROW_LIMIT', 0), { message: 'Private SDK row details' })); await work; });
    expect(result.current.busy).toBe(false); expect(result.current.unknown).toBe(false); expect(result.current.conflict).toBe(false);
    expect(result.current.error).toContain('property limit');
    expect(result.current.error).toContain('Saved assignments and the published network were kept');
    expect(result.current.error).toContain('Generate network or Regenerate network');
    expect(result.current.error).not.toContain('Private SDK'); expect(result.current.error).not.toContain('Refresh Path Finder');
    expect(f.store.context).toEqual(original);
    expect(api.savePreparationResolution).not.toHaveBeenCalled(); expect(api.createPreparation).not.toHaveBeenCalled();
    expect(api.uploadPreparationPart).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled(); expect(f.pf.reloadViewer).not.toHaveBeenCalled();
    await act(() => result.current.checkTrays());
    expect(resolve).toHaveBeenCalledTimes(2); expect(api.savePreparationResolution).toHaveBeenCalledOnce();
    expect(f.capture).toHaveBeenCalledOnce(); expect(result.current.error).toBeNull(); expect(result.current.busy).toBe(false);
  });
  it('never renews stale manual roots without persistent identity evidence and refuses a selection read from the old model', async () => {
    const f = automaticSetup(); f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:23'],
      reason: 'Old model', actorId: ids.actor, createdAt: new Date().toISOString(), scope: { ...f.context.scope, selectionRevision: '0' } }];
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays()); expect(api.savePreparationResolution).not.toHaveBeenCalled();
    f.store.context.scope.selectionRevision = '2';
    await act(() => result.current.assignTray(ids.tray, ['dbid:23']));
    expect(api.savePreparationResolution).not.toHaveBeenCalled(); expect(result.current.error).toContain('active model changed');
  });
  it.each([false, true])('only reuses a new-model published network when unresolved old manual assignments were skipped (skipped: %s)', async skipped => {
    const f = automaticSetup();
    f.store.context.resolutions = [{ id: crypto.randomUUID(), projectTrayId: ids.tray, mode: 'roots', rootObjectIds: ['dbid:23'],
      reason: 'Old manual assignment', actorId: ids.actor, createdAt: new Date().toISOString(),
      scope: { ...f.context.scope, modelVersionId: crypto.randomUUID() } }];
    const session = f.makeSession();
    if (skipped) {
      session.plan.requestedScope.trays = [];
      session.plan.requestedScope.skippedTrays = [{ projectTrayId: ids.tray, reason: 'TRAY_ROOT_MISSING' }];
      session.plan.requestedScope.excludedProjectTrayIds = [ids.tray];
    }
    f.store.sessions.set(session.id, session); f.publishSession(session);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.error).toBeNull(); expect(api.savePreparationResolution).not.toHaveBeenCalled();
    if (skipped) { expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); }
    else { expect(api.createPreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce(); }
  });
  it('resumes a current skip-mode session and captures only its missing parts', async () => {
    const f = automaticSetup(), session = f.makeSession(); f.store.sessions.set(session.id, session); f.commitPart(session.id);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(api.uploadPreparationPart).not.toHaveBeenCalled();
    expect(api.mutatePreparation).toHaveBeenCalledOnce(); expect(result.current.notice).toBe('Tray network updated.');
  });
  it('retires only a verified capacity-refused collection and creates a fresh plan on the next explicit check', async () => {
    const f = automaticSetup(), old = f.makeSession(); f.store.sessions.set(old.id, old);
    const capacityError = new api.PreparationApiError('PREPARATION_VALIDATION_INPUT_LIMIT', 413, 'Geometry exceeds the frozen 32 MiB limit.', 'refused');
    vi.mocked(api.uploadPreparationPart).mockRejectedValueOnce(capacityError);
    vi.mocked(api.mutatePreparation).mockImplementation(async (_project, _token, sessionId, operation, command) => {
      const current = f.store.sessions.get(sessionId)!;
      if (operation === 'publish') return f.publishSession(current);
      expect(sessionId).toBe(old.id); expect(command.expectedSessionRevision).toBe(current.sessionRevision);
      const cancelled = { ...current, state: 'cancelled' as const, sessionRevision: '2' };
      f.store.sessions.set(sessionId, cancelled); return cancelled;
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.error).toBe(capacityError.message); expect(result.current.unknown).toBe(false);
    expect(f.store.sessions.get(old.id)?.state).toBe('cancelled');
    expect(api.uploadPreparationPart).toHaveBeenCalledOnce(); expect(api.createPreparation).not.toHaveBeenCalled();
    expect(api.mutatePreparation).toHaveBeenCalledOnce();
    expect(vi.mocked(api.fetchPreparationSession).mock.invocationCallOrder.some(order =>
      order > vi.mocked(api.uploadPreparationPart).mock.invocationCallOrder[0]
      && order < vi.mocked(api.mutatePreparation).mock.invocationCallOrder[0])).toBe(true);
    await act(() => result.current.checkTrays());
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(result.current.session?.id).not.toBe(old.id);
    expect(api.uploadPreparationPart).toHaveBeenCalledTimes(2); expect(result.current.notice).toBe('Tray network updated.');
  });
  it('never cancels a capacity response with an unknown outcome', async () => {
    const f = automaticSetup();
    vi.mocked(api.uploadPreparationPart).mockRejectedValue(new api.PreparationApiError('PREPARATION_VALIDATION_INPUT_LIMIT', 413, 'Outcome unknown', 'unknown'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.unknown).toBe(true); expect(api.mutatePreparation).not.toHaveBeenCalled();
    expect(api.createPreparation).toHaveBeenCalledOnce();
  });
  it('retains an uncertain capacity-retirement cancellation without replaying it or starting another preparation', async () => {
    const f = automaticSetup();
    vi.mocked(api.uploadPreparationPart).mockRejectedValueOnce(new api.PreparationApiError('PREPARATION_VALIDATION_INPUT_LIMIT', 413, 'Capacity refused', 'refused'));
    vi.mocked(api.mutatePreparation).mockRejectedValueOnce(new api.PreparationApiError('NETWORK_ERROR', null, 'Cancellation outcome unknown', 'unknown'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.unknown).toBe(true); expect(api.mutatePreparation).toHaveBeenCalledOnce();
    expect(vi.mocked(api.mutatePreparation).mock.calls[0][3]).toBe('cancel');
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(api.uploadPreparationPart).toHaveBeenCalledOnce();
    expect(f.store.context.currentAggregate).toBeNull();
  });
  it('replaces an expired frozen session with a fresh skip-mode plan', async () => {
    const f = automaticSetup(), expired = f.makeSession(); expired.createdAt = '2026-10-19T00:00:00Z'; f.store.sessions.set(expired.id, expired);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(result.current.session?.id).not.toBe(expired.id); expect(result.current.notice).toBe('Tray network updated.');
  });
  it.each(['CAPTURE_RELOAD_REQUIRED', 'MODEL_CAPTURE_GEOMETRY_NOT_RESIDENT'].flatMap(code =>
    (['ready', 'error', 'no-model'] as const).map(phase => ({ code, phase }))))('handles viewer renewal to $phase after $code without losing committed parts', async ({ phase, code }) => {
    const f = automaticSetup(); let pf: ReturnType<typeof usePathFinder> = withModel(f.pf, f.store.context.scope); const readyData = pf.data;
    const parts = Array.from({ length: 4 }, (_, partIndex) => ({ ...structuredClone(f.session.plan.partPlan[0]),
      partId: partIndex === 0 ? ids.part : crypto.randomUUID(), partIndex }));
    vi.mocked(api.createPreparation).mockImplementationOnce(async (projectId, token, input) => {
      const created = await f.create(projectId, token, input);
      if (created.schemaVersion !== 'wfc.pf.preparation-session.v1') throw Error('Expected a human fixture session');
      const session: HumanPreparationSession = { ...created, plan: { ...created.plan, partPlan: parts },
        coverage: { expectedParts: 4, committedParts: 0, requestedScopeComplete: false, missingPartIds: parts.map(part => part.partId) } };
      f.store.sessions.set(session.id, session); return structuredClone(session);
    });
    vi.mocked(api.uploadPreparationPart).mockImplementation(async (_project, _token, sessionId, partId) => {
      const session = f.store.sessions.get(sessionId)!;
      if (session.schemaVersion !== 'wfc.pf.preparation-session.v1') throw Error('Expected a human fixture session');
      const expected = session.plan.partPlan.find(part => part.partId === partId)!;
      const committed = { ...structuredClone(f.committed), sessionId, partId, partIndex: expected.partIndex,
        sessionPlanSha256: session.plan.orderedPlanSha256, scopeSha256: expected.scopeSha256 };
      const committedParts = [...session.parts.filter(part => part.partId !== partId), committed];
      const missingPartIds = parts.filter(part => !committedParts.some(saved => saved.partId === part.partId)).map(part => part.partId);
      const sessionRevision = String(committedParts.length + 1);
      f.store.sessions.set(sessionId, { ...session, state: 'collecting', sessionRevision, parts: committedParts,
        coverage: { expectedParts: 4, committedParts: committedParts.length, requestedScopeComplete: missingPartIds.length === 0, missingPartIds } });
      return { schemaVersion: 'wfc.pf.preparation-part-receipt.v1', part: committed, sessionRevision, duplicate: false };
    });
    let budgetExpired = false;
    f.capture.mockImplementation(async request => {
      if (request.preparationSlice.partId === parts[1].partId && !budgetExpired) {
        budgetExpired = true; throw Object.assign(Error('Renew the viewer budget'), { code });
      }
      return { snapshot: { synthetic: true }, summary: {} };
    });
    const { result, rerender } = renderHook(() => useProjectPreparation(pf, true));
    vi.mocked(f.pf.reloadViewer).mockImplementation(() => { pf = { ...pf, data: null, viewerPhase: 'loading', preparationViewerGeneration: -1 }; rerender(); });
    await waitFor(() => expect(result.current.context).not.toBeNull());
    let checking!: Promise<void>; act(() => { checking = result.current.checkTrays(); });
    await waitFor(() => expect(f.pf.reloadViewer).toHaveBeenCalledOnce());
    expect(result.current.busy).toBe(true); expect(result.current.context).not.toBeNull(); expect(result.current.error).toBeNull();
    expect([...f.store.sessions.values()][0].parts.map(part => part.partId)).toEqual([parts[0].partId]);
    act(() => { pf = { ...pf, data: readyData, viewerPhase: phase, preparationViewerGeneration: phase === 'ready' ? 2 : -1 }; rerender(); });
    await act(async () => { await checking; });
    if (phase !== 'ready') {
      expect(result.current.error).toContain('model could not be reloaded'); expect(result.current.error).toContain('Committed parts are retained');
      expect(result.current.busy).toBe(false); expect(api.createPreparation).toHaveBeenCalledOnce(); expect(api.uploadPreparationPart).toHaveBeenCalledOnce();
      expect(api.mutatePreparation).not.toHaveBeenCalled(); expect(f.capture).toHaveBeenCalledTimes(2);
      expect([...f.store.sessions.values()][0].parts.map(part => part.partId)).toEqual([parts[0].partId]); return;
    }
    expect(result.current.error).toBeNull(); expect(result.current.notice).toBe('Tray network updated.');
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(api.uploadPreparationPart).toHaveBeenCalledTimes(4); expect(api.mutatePreparation).toHaveBeenCalledOnce();
    expect(f.capture.mock.calls.map(([request]) => request.preparationSlice.partId)).toEqual([parts[0].partId, parts[1].partId,
      parts[1].partId, parts[2].partId, parts[3].partId]);
  });
  it('reports the exact capture part and safe object context without retrying malformed geometry or locking assignments', async () => {
    const f = automaticSetup();
    f.capture.mockRejectedValue(Object.assign(Error('PRIVATE SDK PAYLOAD'), {
      code: 'MODEL_CAPTURE_INVALID_GEOMETRY', objectId: 427077, fragmentId: 11,
    }));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.error).toContain('part 1 of 1');
    expect(result.current.error).toContain('dbid:427077');
    expect(result.current.error).toContain('Fragment: 11');
    expect(result.current.error).toContain('MODEL_CAPTURE_INVALID_GEOMETRY');
    expect(result.current.error).not.toContain('PRIVATE SDK PAYLOAD');
    expect(result.current.busy).toBe(false); expect(result.current.unknown).toBe(false);
    expect(result.current.canMutate).toBe(true);
    expect(f.pf.reloadViewer).not.toHaveBeenCalled();
    expect(api.uploadPreparationPart).not.toHaveBeenCalled(); expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('automatically reconciles an unknown part upload with the exact original payload before publishing and never recaptures it', async () => {
    const f = automaticSetup(); vi.mocked(api.uploadPreparationPart).mockImplementationOnce(async (_project, _token, sessionId) => {
      f.commitPart(sessionId); throw new api.PreparationApiError('REQUEST_TIMEOUT', null, 'Lost receipt', 'unknown');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    const first = vi.mocked(api.uploadPreparationPart).mock.calls[0];
    const second = vi.mocked(api.uploadPreparationPart).mock.calls[1]; expect(second.slice(2, 5)).toEqual(first.slice(2, 5));
    expect(second[4]).toBe(first[4]); expect(f.capture).toHaveBeenCalledOnce(); expect(api.createPreparation).toHaveBeenCalledOnce();
    expect(api.mutatePreparation).toHaveBeenCalledOnce(); expect(result.current.unknown).toBe(false); expect(result.current.notice).toBe('Tray network updated.');
  });
  it('retries only unknown capture evidence after the part upload was confirmed', async () => {
    const f = automaticSetup(), evidence = await completedEvidenceFixture();
    f.capture.mockResolvedValue({ snapshot: { synthetic: true }, summary: { completedEvidence: evidence } } as never);
    vi.mocked(bindCompletedCaptureEvidence).mockResolvedValueOnce(evidence);
    vi.mocked(saveCaptureEvidence).mockRejectedValueOnce(new TypeError('Lost evidence receipt')).mockResolvedValueOnce({} as never);
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(api.uploadPreparationPart).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce(); expect(saveCaptureEvidence).toHaveBeenCalledTimes(2);
    const first = vi.mocked(saveCaptureEvidence).mock.calls[0], second = vi.mocked(saveCaptureEvidence).mock.calls[1];
    expect(second.slice(2, 7)).toEqual(first.slice(2, 7)); expect(second[6]).toBe(first[6]);
    expect(result.current.networkReady).toBe(true); expect(result.current.canMutate).toBe(true); expect(result.current.unknown).toBe(false);
  });
  it('reconciles a durable validation command exactly before attempting any replacement plan', async () => {
    const f = automaticSetup(), session = f.makeSession();
    const command = { schemaVersion: 'wfc.pf.preparation-mutation.v1' as const, expectedSessionRevision: '2', idempotencyKey: crypto.randomUUID(), reason: 'Original validation' };
    f.store.sessions.set(session.id, { ...session, state: 'validating', recovery: { command, expiresAt: '2099-01-01T00:00:00Z', actorId: ids.actor, loginId: ids.login } });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.unknown).toBe(true));
    await act(() => result.current.checkTrays());
    expect(api.mutatePreparation).toHaveBeenCalledWith(ids.project, 'login', session.id, 'publish', command, expect.any(AbortSignal));
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(result.current.notice).toBe('Tray network is up to date.');
  });
  it('reconciles a newer durable validation command before reusing an already-current older network', async () => {
    const f = automaticSetup(), published = f.makeSession(); f.store.sessions.set(published.id, published); f.publishSession(published);
    const validating = f.makeSession(), command = { schemaVersion: 'wfc.pf.preparation-mutation.v1' as const,
      expectedSessionRevision: '2', idempotencyKey: crypto.randomUUID(), reason: 'Original validation' };
    f.store.sessions.set(validating.id, { ...validating, state: 'validating', recovery: { command,
      expiresAt: '2099-01-01T00:00:00Z', actorId: ids.actor, loginId: ids.login } });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.session?.id).toBe(published.id));
    await act(() => result.current.checkTrays());
    expect(api.mutatePreparation).toHaveBeenCalledWith(ids.project, 'login', validating.id, 'publish', command, expect.any(AbortSignal));
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled(); expect(result.current.session?.id).toBe(validating.id);
    expect(result.current.notice).toBe('Tray network is up to date.');
  });
  it('ignores historical validation from another model when preparing the current revision', async () => {
    const f = automaticSetup(), historical = f.makeSession(); historical.plan.modelVersionId = crypto.randomUUID();
    const command = { schemaVersion: 'wfc.pf.preparation-mutation.v1' as const, expectedSessionRevision: '2',
      idempotencyKey: crypto.randomUUID(), reason: 'Historical validation' };
    f.store.sessions.set(historical.id, { ...historical, state: 'validating', recovery: { command,
      expiresAt: '2099-01-01T00:00:00Z', actorId: ids.actor, loginId: ids.login } });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    expect(result.current.unknown).toBe(false); await act(() => result.current.checkTrays());
    expect(api.mutatePreparation).toHaveBeenCalledOnce(); expect(vi.mocked(api.mutatePreparation).mock.calls[0][2]).not.toBe(historical.id);
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(result.current.notice).toBe('Tray network updated.');
  });
  it('continues in the same check after an exact old session command is authoritatively refused as stale', async () => {
    const f = automaticSetup(), expired = f.makeSession(); expired.createdAt = '2026-10-19T00:00:00Z';
    const command = { schemaVersion: 'wfc.pf.preparation-mutation.v1' as const, expectedSessionRevision: '2',
      idempotencyKey: crypto.randomUUID(), reason: 'Expired validation' };
    f.store.sessions.set(expired.id, { ...expired, state: 'validating', recovery: { command,
      expiresAt: '2099-01-01T00:00:00Z', actorId: ids.actor, loginId: ids.login } });
    vi.mocked(api.mutatePreparation).mockImplementationOnce(async () => {
      f.store.sessions.set(expired.id, { ...expired, state: 'stale', recovery: null });
      throw new api.PreparationApiError('PREPARATION_SCOPE_STALE', 409, 'Stale preparation', 'refused');
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.unknown).toBe(true));
    await act(() => result.current.checkTrays());
    expect(api.mutatePreparation).toHaveBeenCalledTimes(2); expect(vi.mocked(api.mutatePreparation).mock.calls[0][4]).toEqual(command);
    expect(api.createPreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce(); expect(result.current.error).toBeNull();
    expect(result.current.notice).toBe('Tray network updated.');
  });
  it.each(['discovery', 'create', 'capture', 'publish'] as const)('stops on a %s failure without reporting a ready network', async stage => {
    const f = automaticSetup();
    if (stage === 'discovery') f.discover.mockRejectedValueOnce(Error('Discovery failed'));
    if (stage === 'create') vi.mocked(api.createPreparation).mockRejectedValueOnce(new api.PreparationApiError('CREATE_FAILED', 400, 'Create failed', 'refused'));
    if (stage === 'capture') f.capture.mockRejectedValueOnce(Error('Capture failed'));
    if (stage === 'publish') vi.mocked(api.mutatePreparation).mockRejectedValueOnce(new api.PreparationApiError('PUBLISH_FAILED', 400, 'Publish failed', 'refused'));
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.error).not.toBeNull(); expect(result.current.notice ?? '').not.toMatch(/up to date|network updated/i);
    expect(f.pf.refresh).not.toHaveBeenCalled(); if (stage !== 'publish') expect(api.mutatePreparation).not.toHaveBeenCalled();
  });
  it('does not publish when refreshed coverage still reports a missing part after an upload receipt', async () => {
    const f = automaticSetup(); vi.mocked(api.uploadPreparationPart).mockResolvedValue({ schemaVersion: 'wfc.pf.preparation-part-receipt.v1',
      part: f.committed, sessionRevision: '2', duplicate: false });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays());
    expect(result.current.error).toContain('incomplete'); expect(api.mutatePreparation).not.toHaveBeenCalled(); expect(result.current.notice).toBeNull();
  });
  it('keeps a confirmed publication confirmed if its status refresh fails and recovers without publishing twice', async () => {
    const f = automaticSetup(); vi.mocked(api.mutatePreparation).mockImplementationOnce(async (_project, _token, sessionId) => {
      const published = f.publishSession(f.store.sessions.get(sessionId)!);
      vi.mocked(api.fetchPreparationContext).mockRejectedValueOnce(new api.PreparationApiError('READ_FAILED', 503, 'Status unavailable', 'refused'));
      return published;
    });
    const { result } = renderHook(() => useProjectPreparation(f.pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays()); expect(result.current.error).toBe('Status unavailable'); expect(result.current.unknown).toBe(false);
    expect(result.current.notice).toBeNull(); await act(() => result.current.checkTrays());
    expect(api.mutatePreparation).toHaveBeenCalledOnce(); expect(f.capture).toHaveBeenCalledOnce(); expect(result.current.notice).toBe('Tray network is up to date.');
  });
  it('pauses from the first automatic read when Routes is left and never starts hidden writes or capture', async () => {
    const f = automaticSetup(); const { result, rerender } = renderHook(({ active }) => useProjectPreparation(f.pf, active), { initialProps: { active: true } });
    await waitFor(() => expect(result.current.context).not.toBeNull());
    let finish!: (context: PreparationContext) => void;
    vi.mocked(api.fetchPreparationContext).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    let checking!: Promise<void>; act(() => { checking = result.current.checkTrays(); });
    await waitFor(() => expect(finish).toBeTypeOf('function')); rerender({ active: false });
    await act(async () => { finish(f.store.context); await checking; });
    expect(api.createPreparation).not.toHaveBeenCalled(); expect(api.savePreparationResolution).not.toHaveBeenCalled(); expect(f.capture).not.toHaveBeenCalled();
    const reads = vi.mocked(api.fetchPreparationContext).mock.calls.length;
    await act(() => result.current.checkTrays()); await act(() => result.current.assignTray(ids.tray, ['dbid:23']));
    expect(vi.mocked(api.fetchPreparationContext).mock.calls).toHaveLength(reads);
  });
  it.each(['pause', 'tab', 'model'] as const)('stops scheduled receipt recovery after %s without losing the saved command', async changed => {
    const f = automaticSetup(); let pf = withModel(f.pf, f.store.context.scope), active = true;
    vi.mocked(api.savePreparationResolution).mockRejectedValue(new TypeError('Lost assignment receipt'));
    const { result, rerender } = renderHook(() => useProjectPreparation(pf, active));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    let assigning!: Promise<void>; act(() => { assigning = result.current.assignTray(ids.tray, ['dbid:23']); });
    await waitFor(() => expect(result.current.progress).toContain('Confirming the saved tray assignment (2 of 3)'));
    if (changed === 'pause') act(() => result.current.pause());
    else {
      if (changed === 'tab') active = false;
      else {
        f.store.context.scope = { ...f.store.context.scope, modelVersionId: crypto.randomUUID(), selectionRevision: '2', contentFingerprint: 'd'.repeat(64) };
        pf = withModel(f.pf, f.store.context.scope);
      }
      rerender();
    }
    await act(async () => { await assigning; });
    expect(api.savePreparationResolution).toHaveBeenCalledOnce(); expect(f.capture).not.toHaveBeenCalled(); expect(api.createPreparation).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false); expect(result.current.unknown).toBe(true); expect(result.current.canMutate).toBe(false);
  });
  it('does not replay an old login failure or erase a newer login saved command', async () => {
    const f = automaticSetup(); let pf = f.pf;
    let rejectOld!: (reason: unknown) => void;
    vi.mocked(api.savePreparationResolution).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }))
      .mockRejectedValueOnce(new TypeError('Lost new login receipt')).mockResolvedValueOnce({} as never);
    const { result, rerender } = renderHook(() => useProjectPreparation(pf, true));
    await waitFor(() => expect(result.current.context).not.toBeNull());
    let assigning!: Promise<void>; act(() => { assigning = result.current.assignTray(ids.tray, ['dbid:23']); });
    await waitFor(() => expect(api.savePreparationResolution).toHaveBeenCalledOnce());
    pf = { ...pf, preparationAccess: { ...pf.preparationAccess, token: 'new-login' } }; rerender();
    await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.resolve(ids.tray, 'roots', ['dbid:24'], 'New login selection'));
    const newCommand = vi.mocked(api.savePreparationResolution).mock.calls[1][2]; expect(result.current.unknown).toBe(true);
    await act(async () => { rejectOld(new TypeError('Old login connection lost')); await assigning; });
    expect(api.savePreparationResolution).toHaveBeenCalledTimes(2); expect(result.current.unknown).toBe(true);
    await act(() => result.current.retry());
    expect(vi.mocked(api.savePreparationResolution).mock.calls[2][2]).toBe(newCommand); expect(result.current.unknown).toBe(false); expect(result.current.canMutate).toBe(true);
  });
  it('retires old-model display evidence without losing an exact uncertain upload and checks the new model once', async () => {
    const f = automaticSetup(); let pf = withModel(f.pf, f.store.context.scope);
    const lost = async (_project: string, _token: string, sessionId: string) => {
      f.commitPart(sessionId); throw new api.PreparationApiError('REQUEST_TIMEOUT', null, 'Lost receipt', 'unknown');
    };
    vi.mocked(api.uploadPreparationPart).mockImplementationOnce(lost).mockImplementationOnce(lost).mockImplementationOnce(lost);
    const { result, rerender } = renderHook(() => useProjectPreparation(pf, true)); await waitFor(() => expect(result.current.context).not.toBeNull());
    await act(() => result.current.checkTrays()); expect(result.current.unknown).toBe(true);
    const original = vi.mocked(api.uploadPreparationPart).mock.calls[0];
    f.store.context.scope = { ...f.store.context.scope, modelVersionId: crypto.randomUUID(), contentFingerprint: 'd'.repeat(64), selectionRevision: '2' };
    pf = withModel(f.pf, f.store.context.scope);
    f.discover.mockResolvedValue({ ...f.discovery, modelVersionId: f.store.context.scope.modelVersionId,
      contentFingerprint: f.store.context.scope.contentFingerprint, selectionRevision: f.store.context.scope.selectionRevision });
    rerender(); expect(result.current.notice).toBeNull();
    await waitFor(() => expect(result.current.context?.scope.modelVersionId).toBe(f.store.context.scope.modelVersionId));
    expect(result.current.unknown).toBe(true);
    await act(() => result.current.checkTrays());
    expect(vi.mocked(api.uploadPreparationPart).mock.calls[3].slice(2, 5)).toEqual(original.slice(2, 5));
    expect(api.createPreparation).toHaveBeenCalledTimes(2); expect(f.capture).toHaveBeenCalledTimes(2); expect(result.current.notice).toBe('Tray network updated.');
    await act(() => result.current.checkTrays()); expect(f.capture).toHaveBeenCalledTimes(2);
  });
});
