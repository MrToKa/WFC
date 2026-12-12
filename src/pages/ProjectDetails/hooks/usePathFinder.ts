import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { fetchPathFinderState, fetchPathFinderProposal, fetchPathFinderJob, fetchPathFinderLookup, fetchPathFinderLookupPlan, fetchPathFinderPreview, parsePathFinderProposal, pathFinderRequest, submitPathFinderCalculation, PathFinderApiError, type PathFinderCalculationSubmission, type PathFinderState, type PathFinderProposal, type PathFinderPreferences, type PathFinderPreviewInput } from '@/api/pathfinder';
import { fetchPreparationContext } from '@/api/pathfinderPreparation';
import { computedPathObjectIds } from '../pathFinderEndpointVisibility';
import { parseRouting } from '../../../../viewer-runtime/protocol.mjs';
import { trayAssignmentSnapshot } from '@/viewer/trayAssignmentSnapshot';
import { fetchProjectModels } from '@/api/projectModels';
import { ViewerController, type ViewerEvent } from '@/viewer/ViewerController';
import { ViewerAccessError } from '@/viewer/sessionApi';
import { trayIdentityErrorMessage } from '@/viewer/trayIdentityErrors';
import type { CanonicalPoint, ComputedPath, PickedPoint, ViewerModelObjectsPage, ViewerTrayRootSelection, ModelCaptureRequest, SavedRouteEndpoints } from '../../../../viewer-runtime/protocol.mjs';
import type { PreparationDiscoveryRequest, PreparationDiscoveryPage, PreparationDiscoveryProgress } from '../../../../viewer-runtime/preparation-input.mjs';
import type { PreparationContext, PreparationScope } from '../../../../shared/pathfinderPreparation';
import { pathFinderRequestDeadline } from '@/api/pathfinderRequestDeadline';
import { barrierCaptureErrorMessage } from '../../../../viewer-runtime/barrier-capture-errors.mjs';
import { AUTOMATIC_PAIR_POLICY } from '../../../../shared/pathfinderAutomaticPair';
import { requalifyStaleCableEndpoints, hasPendingEndpointRequalification } from '@/api/pathfinderEndpointRequalification';
import { createStoredRouteDisplay, type StoredRouteDisplay } from '@/viewer/storedRouteDisplay';
import { fetchHistoricalSavedPath, PathFinderCableWorkflowApiError } from '@/api/pathfinderCableWorkflow';
import { createPublishedCadDisplay, type PublishedCadDisplay } from '@/viewer/publishedCadDisplay';

export type ProjectPreparationViewer = {
  readSelection: ViewerController['readSelection'];
  readTrayRootSelection: () => ReturnType<ViewerController['readTrayRootSelection']>;
  discover: (request: PreparationDiscoveryRequest, onProgress?: (progress: PreparationDiscoveryProgress) => void) => Promise<PreparationDiscoveryPage>;
  resolveTrayIdentities?: (request: Parameters<ViewerController['resolveTrayIdentities']>[0]) => ReturnType<ViewerController['resolveTrayIdentities']>;
  capture: (request: ModelCaptureRequest) => ReturnType<ViewerController['captureModel']>;
  captureBarriers: (request: Parameters<ViewerController['captureBarriers']>[0]) => ReturnType<ViewerController['captureBarriers']>;
  publishBarriers: (intentId: string, observation: Parameters<ViewerController['publishBarriers']>[1], onWriteStarted?: () => void,
    expectedCommand?: Parameters<ViewerController['publishBarriers']>[4]) => ReturnType<ViewerController['publishBarriers']>;
  assertCurrent: () => void;
};

type Options = { projectId: string | null; loadedProjectId: string | null; token: string | null; isAdmin: boolean; container: RefObject<HTMLDivElement | null>; automaticStatePolling?: boolean };
type View = { data: PathFinderState | null; loading: boolean; busy: boolean; error: string | null; viewerPhase: 'loading' | 'ready' | 'no-model' | 'error'; viewerMessage: string; modelLabel?: string };
type Run = { assignmentsVersion: number; closed: boolean; abort: AbortController; viewer: ViewerController | null; storedRoute: StoredRouteDisplay | null; publishedCad: PublishedCadDisplay | null; cadTrayPreview?: boolean; modelVersionId: string | null; selectionRevision: string | null; contentFingerprint: string | null; generation: number; captureProgressAt: number | null; stateRead: Promise<PathFinderState | null> | null };
// Cosmetic text only. Capture protocol, geometry assembly and terminal/auth
// updates retain their original delivery; dropping progress needs no timer.
const CAPTURE_PROGRESS_INTERVAL_MILLISECONDS = 1000;
const ENTITY_READ_TIMEOUT_MILLISECONDS = 30_000;
const STATE_READ_TIMEOUT_MILLISECONDS = 30_000;
const initial: View = { data: null, loading: true, busy: false, error: null, viewerPhase: 'loading', viewerMessage: 'Checking the active model…' };
const fallbackMessage = (error: unknown) => error instanceof PathFinderApiError ? error.message : error instanceof ViewerAccessError && barrierCaptureErrorMessage(error.code) ? barrierCaptureErrorMessage(error.code)! : error instanceof ViewerAccessError && error.code === 'APPEARANCE_RESTORE_FAILED' ? new PathFinderApiError(error.code, 0).message : error instanceof ViewerAccessError && error.code === 'LOOKUP_GEOMETRY_NOT_FOUND' ? 'No display-visible route geometry matches the lookup. Check the route names and model visibility.' : error instanceof ViewerAccessError && error.code === 'CAPTURE_RELOAD_REQUIRED' ? 'Reload the model before preparing another snapshot; the bounded command budget has been reached.' : error instanceof ViewerAccessError && error.code === 'EXTRACTION_FAILED' ? 'The selected model capture could not be completed within its limits. Reduce the network or equipment scope and try again.' : error instanceof DOMException && error.name === 'AbortError' ? 'The operation was cancelled.' : 'The operation could not be completed. Refresh Path Finder and try again.';

const message = (error: unknown) => {
  if (error instanceof ViewerAccessError) {
    const trayIdentityMessage = trayIdentityErrorMessage(error.code);
    if (trayIdentityMessage) return trayIdentityMessage;
    if (error.code === 'TRAY_UNAVAILABLE') return 'The tray objects could not be shown in the current model. Check their assignment or reload the model.';
    if (error.code === 'TRAY_ROOT_SELECTION_UNAVAILABLE') return 'The selected model objects could not be read. The model remains loaded; try the selection again.';
    if (error.code === 'TRAY_ROOT_SELECTION_TOO_LARGE') return 'Select at most 512 model objects for this tray, then try again.';
    if (error.code === 'TRAY_ROOT_SELECTION_CHANGED') return 'The model selection changed while it was being read. Select the intended objects and try again.';
  }
  return fallbackMessage(error);
};
const terminalViewerMessage = (code: string) => {
  if (code === 'REQUEST_TIMEOUT') return 'The model operation timed out. Reload the model to continue.';
  if (code === 'MODEL_TIMEOUT') return 'Loading the model timed out. Reload the model to try again.';
  if (code === 'SESSION_EXPIRED') return 'The model session expired. Reload the model to continue.';
  if (code === 'MODEL_SELECTION_CHANGED') return 'The active model changed. Reload it to continue.';
  if (code === 'ACCESS_CHECK_FAILED') return 'The server could not confirm model access. Reload the model when the connection is available.';
  if (code === 'SESSION_RENEW_FAILED') return 'The server could not renew the model session. Reload the model when the connection is available.';
  if (code === 'ACCESS_REVOKED') return 'Access to the model was revoked. Check your project access before reloading.';
  if (code === 'RESOURCE_FAILED') return 'The model or one of its resources failed. Reload the model to try again.';
  return 'Model access ended or the model changed. Refresh Path Finder to reload.';
};

export function usePathFinder({ projectId, loadedProjectId, token, isAdmin, container, automaticStatePolling = true }: Options) {
  const scope = useMemo(() => ({ projectId, loadedProjectId, token, isAdmin }), [projectId, loadedProjectId, token, isAdmin]);
  const latest = useRef(scope); latest.current = scope;
  const renderedScope = useRef(scope);
  const runRef = useRef<Run | null>(null), dataRef = useRef<PathFinderState | null>(null);
  const lookupCapture = useRef<AbortController | null>(null);
  const planningCapture = useRef<AbortController | null>(null);
  const projectPreparationCapture = useRef<AbortController | null>(null);
  const entityReads = useRef<{ proposal: AbortController | null; job: AbortController | null }>({ proposal: null, job: null });
  const isolatedEntityReads = useRef(new Set<AbortController>());
  const popupSubmission = useRef<object | null>(null);
  const trayDisplaySequence = useRef(0);
  const [revision, setRevision] = useState(0), [view, setView] = useState<View>(initial);
  const latestView = useRef(view); latestView.current = view;
  const live = useCallback((run: Run) => !run.closed && runRef.current === run && latest.current === scope, [scope]);
  const update = useCallback((run: Run, patch: Partial<View>) => { if (live(run)) setView(previous => ({ ...previous, ...patch })); }, [live]);
  const captureProgress = useCallback((run: Run, text: () => string) => {
    if (!live(run)) return;
    const measured = performance.now(), now = Number.isFinite(measured) ? Math.max(0, measured) : run.captureProgressAt ?? 0;
    if (run.captureProgressAt !== null && now - run.captureProgressAt < CAPTURE_PROGRESS_INTERVAL_MILLISECONDS) return;
    run.captureProgressAt = now;
    update(run, { viewerMessage: text() });
  }, [live, update]);
  const accessFailure = useCallback((run: Run, error: unknown) => {
    if (error instanceof PathFinderApiError && [401, 403, 404].includes(error.status)) { run.publishedCad?.dispose(); run.viewer?.dispose('reload'); dataRef.current = null; update(run, { data: null, busy: false, loading: false, error: error.message, viewerPhase: 'error', viewerMessage: error.message }); run.closed = true; run.abort.abort(); }
  }, [update]);
  const setTrayAssignmentContext = useCallback(async (context: PreparationContext): Promise<void> => {
    const run = runRef.current, viewer = run?.viewer;
    if (!run || !viewer || !live(run) || !viewer.getLoadSnapshot()?.ready || context.projectId !== scope.projectId
      || context.scope.modelVersionId !== run.modelVersionId || context.scope.selectionRevision !== run.selectionRevision
      || context.scope.contentFingerprint !== run.contentFingerprint) return;
    const version = ++run.assignmentsVersion;
    try {
      let assignments;
      try { assignments = trayAssignmentSnapshot(context, context.scope); }
      catch (error) {
        await viewer.setTrayAssignments([]);
        throw error;
      }
      await viewer.setTrayAssignments(assignments);
    } catch {
      if (live(run) && run.viewer === viewer && run.assignmentsVersion === version) {

        update(run, { error: 'Tray assignments could not be displayed in Properties. Refresh Path Finder to retry.' });
      }
    }
  }, [live, scope, update]);
  const restoreTrayAssignments = useCallback(async (run: Run): Promise<void> => {
    if (!live(run) || !scope.projectId || !scope.token) return;
    const version = run.assignmentsVersion;
    const deadline = pathFinderRequestDeadline(run.abort.signal, STATE_READ_TIMEOUT_MILLISECONDS,
      () => new Error('Tray assignment display request timed out.'));
    try {
      const context = await deadline.wait(() => fetchPreparationContext(scope.projectId!, scope.token!, deadline.signal));
      // A read started during loading must never overwrite a confirmed later save.
      if (live(run) && run.assignmentsVersion === version) await setTrayAssignmentContext(context);
    } catch {
      if (live(run) && run.assignmentsVersion === version)
        update(run, { error: 'Tray assignments could not be displayed in Properties. Refresh Path Finder to retry.' });
    } finally { deadline.dispose(); }
  }, [live, scope, setTrayAssignmentContext, update]);
  const refresh = useCallback(async (run = runRef.current, afterWrite = false): Promise<PathFinderState | null> => {
    if (!run || !live(run) || !projectId || !token || !isAdmin) return null;
    if (run.stateRead) {
      if (!afterWrite) return run.stateRead;
      // An earlier poll can describe the state before a just-completed mutation.
      // Wait for it, then coalesce a fresh read with other post-write refreshes.
      await run.stateRead;
      return live(run) ? refresh(run) : null;
    }
    const pending = (async () => {
      const deadline = pathFinderRequestDeadline(run.abort.signal, STATE_READ_TIMEOUT_MILLISECONDS,
        () => Object.assign(new Error('Path Finder state request timed out.'), { code: 'REQUEST_TIMEOUT' }));
      try {
        const data = await deadline.wait(() => fetchPathFinderState(projectId, token, deadline.signal));
        if (!live(run)) return null;
        dataRef.current = data; update(run, { data, loading: false, error: null });
        if (run.modelVersionId !== data.activeModel.modelVersionId || run.selectionRevision !== data.activeModel.selectionRevision) {
          run.publishedCad?.dispose(); run.viewer?.dispose('reload'); setRevision(value => value + 1);
        } else { void run.publishedCad?.refresh(); void restoreTrayAssignments(run); }
        return data;
      } catch (error) { if (live(run)) { accessFailure(run, error); update(run, { loading: false, error: message(error) }); } return null; }
      finally { deadline.dispose(); }
    })();
    run.stateRead = pending;
    try { return await pending; }
    finally { if (run.stateRead === pending) run.stateRead = null; }
  }, [accessFailure, isAdmin, live, projectId, token, update, restoreTrayAssignments]);
  useEffect(() => {
    const run: Run = { assignmentsVersion: 0, closed: false, abort: new AbortController(), viewer: null, storedRoute: null, publishedCad: null, modelVersionId: null, selectionRevision: null, contentFingerprint:null, generation: revision, captureProgressAt: null, stateRead: null };
    runRef.current = run; dataRef.current = null; renderedScope.current = scope; setView(initial);
    if (!projectId || !token || !isAdmin || projectId !== loadedProjectId || !container.current) {
      update(run, { loading: false, viewerPhase: 'error', viewerMessage: 'Current administrator project access is required.', error: 'Path Finder is available only to administrators.' });
      return () => { run.closed = true; run.abort.abort(); };
    }
    void (async () => {
      try {
        const [data, models] = await Promise.all([fetchPathFinderState(projectId, token, run.abort.signal), fetchProjectModels(projectId, token, { signal: run.abort.signal })]);
        if (!live(run)) return;
        dataRef.current = data; run.modelVersionId = data.activeModel.modelVersionId; run.selectionRevision = data.activeModel.selectionRevision; run.contentFingerprint=data.activeModel.contentFingerprint;
        update(run, { data, loading: false });
        const model = models.versions.find(value => value.id === run.modelVersionId);
        if (!run.modelVersionId) { update(run, { viewerPhase: 'no-model', viewerMessage: 'Select a prepared model in Project Details.' }); return; }
        if (!model || model.health !== 'healthy' || models.selection.activeModelVersionId !== run.modelVersionId || String(models.selection.selectionRevision) !== run.selectionRevision) throw new Error('Active model unavailable');
        update(run, { modelLabel: model.label });
        const onEvent = (event: ViewerEvent) => {
          if (!live(run)) return;
          run.storedRoute?.onEvent(event);
          if (event.type === 'RUNTIME_READY' && run.modelVersionId) void run.viewer?.load(run.modelVersionId);
          if (event.type === 'MODEL_LOADING') {
            run.assignmentsVersion++;
            run.publishedCad?.dispose(); run.publishedCad = null;
            update(run, { viewerPhase: 'loading', viewerMessage: 'Loading the protected model…' });
          }
          if (event.type === 'MODEL_LOADED') {
            void restoreTrayAssignments(run);
            update(run, { viewerPhase: 'ready', viewerMessage: 'The active model is ready.' });
            run.publishedCad?.dispose();
            const viewer = run.viewer;
            if (viewer && run.modelVersionId) {
              const display = createPublishedCadDisplay({ viewer, projectId, token, modelVersionId: run.modelVersionId,
                isCurrent: () => live(run) && run.viewer === viewer && run.publishedCad === display,
                onError: error => {
                  if (!live(run)) return;
                  if (error instanceof PathFinderApiError && [401, 403].includes(error.status)) accessFailure(run, error);
                  else update(run, { error: 'Saved routes could not be fully displayed. Refresh Path Finder to retry.' });
                },
              });
              run.publishedCad = display;
              void display.refresh();
            }
          }
          if (event.type === 'ROUTE_CLEARED') update(run, { error: null });
          if (event.type === 'MODEL_CAPTURE_PROGRESS') captureProgress(run, () => `Preparing ${event.payload.phase === 'properties' ? 'equipment candidates' : event.payload.phase === 'geometry' ? 'routing geometry' : 'model identifiers'}: ${Number(event.payload.loaded).toLocaleString()} / ${Number(event.payload.total).toLocaleString()}…`);
          if (event.type === 'BARRIER_CAPTURE_PROGRESS') captureProgress(run, () => `Reading ${event.payload.phase === 'geometry' ? 'barrier geometry' : 'barrier object hierarchy'}: ${Number(event.payload.loaded).toLocaleString()} / ${Number(event.payload.total).toLocaleString()}…`);
          if (event.type === 'ERROR') {
            const code = String(event.payload.code), terminal = event.payload.operation === 'viewer' || ['SESSION_EXPIRED', 'ACCESS_REVOKED', 'MODEL_SELECTION_CHANGED', 'MODEL_UNAVAILABLE', 'RESOURCE_FAILED', 'BARRIER_CAPTURE_MODEL_CHANGED'].includes(code);
            if (terminal) { run.publishedCad?.dispose(); run.publishedCad = null; }
            update(run, terminal ? { viewerPhase: 'error', viewerMessage: terminalViewerMessage(code), error: terminalViewerMessage(code) }
              : { viewerMessage: 'The active model is ready.', error: message(new ViewerAccessError(code, 0)) });
          }
        };
        run.viewer = new ViewerController({ container: container.current!, projectId, token, onEvent,
          onCaptureTiming: timing => { console.debug('WFC capture host timing', timing); } });
        const viewer = run.viewer;
        run.storedRoute = createStoredRouteDisplay({ viewer, projectId, token,
          prepare: () => run.publishedCad?.refresh() ?? Promise.resolve(true),
          isCurrent: () => {
            const model = dataRef.current?.activeModel;
            return live(run) && run.viewer === viewer && latestView.current.viewerPhase === 'ready'
              && model?.modelVersionId === run.modelVersionId && model.selectionRevision === run.selectionRevision
              && model.contentFingerprint === run.contentFingerprint;
          },
          onAccessFailure: error => accessFailure(run, new PathFinderApiError(error.code, error.status ?? 403)),
        });
      } catch (error) { if (live(run)) { accessFailure(run, error); update(run, { loading: false, viewerPhase: 'error', viewerMessage: 'The active model is unavailable. Refresh to check again.', error: message(error) }); } }
    })();
    return () => { run.storedRoute?.cancel(); run.publishedCad?.dispose(); run.closed = true; run.abort.abort(); run.viewer?.dispose('unmount'); };
  }, [accessFailure, captureProgress, container, isAdmin, live, loadedProjectId, projectId, refresh, restoreTrayAssignments, revision, scope, token, update]);
  const perform = useCallback(async <T,>(operation: (data: PathFinderState, run: Run) => Promise<T>, options: { refresh?: boolean } = {}): Promise<T | null> => {
    const run = runRef.current, data = dataRef.current;
    if (!run || !data || !live(run) || !isAdmin || projectPreparationCapture.current) return null;
    update(run, { busy: true, error: null });
    try { const result = await operation(data, run); if (!live(run)) return null; if (options.refresh !== false) await refresh(run, true); return result; }
    catch (error) { if (live(run)) { accessFailure(run, error); update(run, { error: message(error) }); } return null; }
    finally { update(run, { busy: false }); }
  }, [accessFailure, isAdmin, live, refresh, update]);
  const action = useCallback((path: string, body?: unknown, method: 'POST' | 'PUT' | 'DELETE' = 'POST') => perform(async (_data, run) => pathFinderRequest(projectId!, token!, path, method, body, run.abort.signal)), [perform, projectId, token]);
  // The owner of a bounded batch refreshes once after its immutable commands.
  // Server auth, exact review identities, dependency checks and transactions are unchanged.
  const actionWithoutRefresh = useCallback((path: string, body?: unknown, method: 'POST' | 'PUT' | 'DELETE' = 'POST') => perform(async (_data, run) => pathFinderRequest(projectId!, token!, path, method, body, run.abort.signal), { refresh: false }), [perform, projectId, token]);
  const matchAll = useCallback(() => perform((data, run) => pathFinderRequest(projectId!, token!, '/match', 'POST', { expectedRegistryRevision: data.registryRevision }, run.abort.signal)), [perform, projectId, token]);
  const saveLocation = useCallback((input: { name: string; aliases: string[]; locationId: string | null; point: CanonicalPoint; objectId: string | null; externalId: string | null; derivation?: 'manual-world-point' | 'picked-surface-point' | 'equipment-bottom-aabb' }) => perform(async (data, run) => {
    let locationId = input.locationId, current = data;
    if (!locationId) {
      const created = await pathFinderRequest(projectId!, token!, '/locations', 'POST', { name: input.name, aliases: input.aliases, expectedRegistryRevision: current.registryRevision }, run.abort.signal);
      if (typeof created.locationId !== 'string') throw new Error('Invalid location response'); locationId = created.locationId;
      current = await fetchPathFinderState(projectId!, token!, run.abort.signal);
    } else {
      const existing = current.locations.find(item => item.id === locationId);
      if (existing && (existing.name !== input.name || JSON.stringify(existing.aliases) !== JSON.stringify(input.aliases))) {
        await pathFinderRequest(projectId!, token!, `/locations/${locationId}`, 'PUT', { name: input.name, aliases: input.aliases, expectedRegistryRevision: current.registryRevision }, run.abort.signal);
        current = await fetchPathFinderState(projectId!, token!, run.abort.signal);
      }
    }
    if (!current.activeModel.modelVersionId) throw new Error('No active model');
    return pathFinderRequest(projectId!, token!, `/locations/${locationId}/binding`, 'PUT', { modelVersionId: current.activeModel.modelVersionId,
      expectedSelectionRevision: current.activeModel.selectionRevision, expectedRegistryRevision: current.registryRevision, point: input.point, objectId: input.objectId, externalId: input.externalId, derivation: input.derivation ?? 'manual-world-point' }, run.abort.signal);
  }), [perform, projectId, token]);
  const uploadSnapshot = useCallback((snapshot: unknown) => perform((data, run) => pathFinderRequest(projectId!, token!, '/artifacts', 'POST', { modelVersionId: data.activeModel.modelVersionId, expectedSelectionRevision: data.activeModel.selectionRevision, expectedRegistryRevision: data.registryRevision, snapshot }, run.abort.signal)), [perform, projectId, token]);
  const calculate = useCallback((cableIds?: string[], force = false, preferences?: PathFinderPreferences) => perform((data, run) => pathFinderRequest(projectId!, token!, '/jobs', 'POST', {
    ...(cableIds ? { cableIds } : {}), expectedRegistryRevision: data.registryRevision, force,
    ...(preferences?.barrierRouting ? { automaticPairPolicy: AUTOMATIC_PAIR_POLICY } : {}),
    ...(preferences ? { options: { connectionToleranceMeters: Number(data.settings.connectionGap), sampleSpacingMeters: 0.125, maxGraphNodes: 200_000, maxGraphConnections: 1_000_000, ...preferences } } : {}),
  }, run.abort.signal)), [perform, projectId, token]);
  /** The popup gets phase-aware evidence; generic calculate remains compatible.
   * One fresh state read prevents a just-saved endpoint revision from being
   * replaced with the stale state that was read when the model was opened. */
  const submitCalculation = useCallback(async (cableIds: string[], preferences: PathFinderPreferences): Promise<PathFinderCalculationSubmission> => {
    const run = runRef.current, before = dataRef.current;
    if (!run || !before || !before.activeModel.modelVersionId || !live(run) || !isAdmin || !projectId || !token || projectPreparationCapture.current || popupSubmission.current)
      return { kind: 'not-submitted', code: 'CALCULATION_NOT_READY' };
    const ticket = {}; popupSubmission.current = ticket;
    const model = { ...before.activeModel }, matchesModel = (data: PathFinderState) => data.projectId === projectId
      && data.activeModel.modelVersionId === model.modelVersionId && data.activeModel.selectionRevision === model.selectionRevision
      && data.activeModel.contentFingerprint === model.contentFingerprint;
    update(run, { busy: true, error: null });
    try {
      let frozenPreferences: PathFinderPreferences, frozenCableIds: string[];
      try { frozenPreferences = structuredClone(preferences); frozenCableIds = [...cableIds]; }
      catch { return { kind: 'not-submitted', code: 'INVALID_REQUEST' }; }
      let data = await refresh(run, true);
      if (!data) return { kind: 'not-submitted', code: 'CALCULATION_PREFLIGHT_FAILED' };
      const barrierScope = frozenPreferences.barrierRouting?.scope;
      if (!live(run) || !matchesModel(data) || projectPreparationCapture.current || !barrierScope || barrierScope.projectId !== projectId
        || barrierScope.modelVersionId !== data.activeModel.modelVersionId || barrierScope.selectionRevision !== data.activeModel.selectionRevision
        || barrierScope.contentFingerprint !== data.activeModel.contentFingerprint)
        return { kind: 'not-submitted', code: 'CALCULATION_CONTEXT_CHANGED' };
      let requalified = false;
      for (const cableId of frozenCableIds) {
        const cable = data.cables.find(value => value.id === cableId);
        if (cable?.fromMatch.status !== 'stale' && cable?.toMatch.status !== 'stale'
          && !await hasPendingEndpointRequalification(projectId, token, cableId, model)) continue;
        try { requalified = await requalifyStaleCableEndpoints(projectId, token, cableId, model, run.abort.signal) || requalified; }
        catch {
          return { kind: 'not-submitted', code: 'ENDPOINT_REQUALIFICATION_UNCONFIRMED' };
        }
        if (!live(run) || projectPreparationCapture.current || popupSubmission.current !== ticket)
          return { kind: 'not-submitted', code: 'CALCULATION_CONTEXT_CHANGED' };
      }
      if (requalified) {
        data = await refresh(run, true);
        if (!data || !live(run) || !matchesModel(data) || popupSubmission.current !== ticket || projectPreparationCapture.current)
          return { kind: 'not-submitted', code: 'CALCULATION_CONTEXT_CHANGED' };
      }
      const result = await submitPathFinderCalculation(projectId, token, { cableIds: frozenCableIds, expectedRegistryRevision: data.registryRevision, force: true,
        automaticPairPolicy: AUTOMATIC_PAIR_POLICY,
        options: { connectionToleranceMeters: Number(data.settings.connectionGap), sampleSpacingMeters: 0.125,
          maxGraphNodes: 200_000, maxGraphConnections: 1_000_000, ...frozenPreferences } }, { signal: run.abort.signal,
        isCurrent: () => live(run) && popupSubmission.current === ticket && !projectPreparationCapture.current
          && dataRef.current !== null && matchesModel(dataRef.current) });
      // The acknowledged job owns its ACK even when a later state read fails.
      // Its caller follows that exact job through bounded selected-cable reads.
      if (live(run) && result.kind === 'rejected') update(run, { error: message(new PathFinderApiError(result.code, result.status)) });
      return result;
    } finally {
      if (popupSubmission.current === ticket) popupSubmission.current = null;
      update(run, { busy: false });
    }
  }, [isAdmin, live, projectId, token, refresh, update]);
  // Inspection already checks current server authority. It must not wait for a
  // second, project-wide state read or block every mutation while loading one row.
  const readEntity = useCallback(async <T,>(kind: 'proposal' | 'job', read: (signal: AbortSignal) => Promise<T>, callerSignal?: AbortSignal): Promise<T | null> => {
    const run = runRef.current;
    const isolated = callerSignal !== undefined;
    if (!run || !dataRef.current || !live(run) || !isAdmin || !projectId || !token || callerSignal?.aborted
      || !isolated && projectPreparationCapture.current) return null;
    // Exact display hydration owns its cancellation independently from history
    // inspectors. Reading immutable metadata does not use the Viewer SDK lock.
    const controller = new AbortController();
    if (isolated) isolatedEntityReads.current.add(controller);
    else { entityReads.current[kind]?.abort(); entityReads.current[kind] = controller; }
    const model = { ...dataRef.current.activeModel };
    const ownsRead = () => live(run) && !controller.signal.aborted && !callerSignal?.aborted
      && (isolated ? isolatedEntityReads.current.has(controller)
        && dataRef.current?.activeModel.modelVersionId === model.modelVersionId
        && dataRef.current.activeModel.selectionRevision === model.selectionRevision
        && dataRef.current.activeModel.contentFingerprint === model.contentFingerprint : entityReads.current[kind] === controller);
    const deadline = pathFinderRequestDeadline(AbortSignal.any([run.abort.signal, controller.signal, ...(callerSignal ? [callerSignal] : [])]), ENTITY_READ_TIMEOUT_MILLISECONDS,
      () => new Error('Path Finder detail request timed out. Try opening the result again.'));
    if (!isolated) update(run, { error: null });
    try {
      const result = await deadline.wait(() => read(deadline.signal));
      return ownsRead() ? result : null;
    } catch (error) {
      if (ownsRead()) {
        // A deleted proposal/job is not a revoked project or model permission.
        const missingEntity = error instanceof PathFinderApiError && error.status === 404 && error.code === (kind === 'proposal' ? 'PROPOSAL_NOT_FOUND' : 'JOB_NOT_FOUND');
        if (error instanceof PathFinderApiError && ([401, 403].includes(error.status) || error.status === 404 && !missingEntity)) accessFailure(run, error);
        else if (!isolated) update(run, { error: deadline.signal.aborted ? 'The result took too long to load. Try opening it again.' : missingEntity ? 'This result is no longer available. Refresh Path Finder and select another result.' : message(error) });
      }
      return null;
    } finally {
      deadline.dispose();
      if (isolated) isolatedEntityReads.current.delete(controller);
      else if (entityReads.current[kind] === controller) entityReads.current[kind] = null;
    }
  }, [accessFailure, isAdmin, live, projectId, token, update]);
  const readProposal = useCallback((proposalId: string, signal?: AbortSignal) => readEntity('proposal', requestSignal => fetchPathFinderProposal(projectId!, token!, proposalId, requestSignal), signal), [readEntity, projectId, token]);
  const readJob = useCallback((jobId: string, signal?: AbortSignal) => readEntity('job', requestSignal => fetchPathFinderJob(projectId!, token!, jobId, requestSignal), signal), [readEntity, projectId, token]);
  const reviewProposal = useCallback((proposal: PathFinderProposal) => perform(async (_data, run) => {
    const result = await pathFinderRequest(projectId!, token!, `/proposals/${proposal.id}/review`, 'POST', { expectedProposalHash: proposal.proposalHash }, run.abort.signal);
    if (typeof result.reviewId !== 'string') throw new Error('Invalid review response');
    const reviewed = parsePathFinderProposal(result.proposal);
    if (reviewed.id !== proposal.id || reviewed.projectId !== projectId || reviewed.proposalHash !== proposal.proposalHash) throw new Error('Review identity mismatch');
    return { reviewId: result.reviewId, proposal: reviewed };
  }, { refresh: false }), [perform, projectId, token]);
  const prepareModel = useCallback((request: ModelCaptureRequest, isCurrent: () => boolean = () => true) => perform(async (data, run) => {
    if (!run.viewer || !run.viewer.getLoadSnapshot()?.ready) throw new Error('The protected model is not ready');
    planningCapture.current?.abort();
    const operation = new AbortController(); planningCapture.current = operation;
    const current = () => { if (operation.signal.aborted || !live(run) || planningCapture.current !== operation || !isCurrent()) throw new DOMException('Model capture cancelled.', 'AbortError'); };
    // Cable spelling and ownership are captured inputs; late state changes require
    // a new preparation, even when the model selection itself did not change.
    const dependencies = (value: PathFinderState) => JSON.stringify({ projectId: value.projectId, activeModel: value.activeModel, registryRevision: value.registryRevision,
      cables: value.cables.map(cable => [cable.id, cable.fromLocation, cable.toLocation]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))) });
    const frozenDependencies = dependencies(data);
    try {
      current();
      const captured = await run.viewer.captureModel(request, progress => captureProgress(run, () => `Preparing the selected model: ${progress.index + 1} data batches…`));
      current();
      const latestData = await fetchPathFinderState(projectId!, token!, AbortSignal.any([run.abort.signal, operation.signal]));
      current();
      if (dependencies(latestData) !== frozenDependencies || dataRef.current && dependencies(dataRef.current) !== frozenDependencies)
        throw new PathFinderApiError('CAPTURE_INPUT_CHANGED', 409);
      const result = await pathFinderRequest(projectId!, token!, '/artifacts', 'POST', { modelVersionId: data.activeModel.modelVersionId, expectedSelectionRevision: data.activeModel.selectionRevision, expectedRegistryRevision: data.registryRevision, snapshot: captured.snapshot }, run.abort.signal);
      return { ...result, captureSummary: captured.summary };
    } finally { if (planningCapture.current === operation) planningCapture.current = null; if (run.viewer.getLoadSnapshot()?.ready) update(run, { viewerMessage: 'The active model is ready.' }); }
  }), [captureProgress, live, perform, projectId, token, update]);
  const startLookup = useCallback((routeText: string, reverse: boolean) => perform(async (data, run) => {
    if (!run.viewer?.getLoadSnapshot()?.ready || !routeText.trim() || routeText.length > 8000) throw new Error('Load the active model and enter a bounded route');
    lookupCapture.current?.abort();
    const operation = new AbortController(); lookupCapture.current = operation;
    const stop = () => operation.abort(); run.abort.signal.addEventListener('abort', stop, { once: true });
    const current = () => { if (operation.signal.aborted || !live(run) || lookupCapture.current !== operation) throw new DOMException('Lookup capture cancelled.', 'AbortError'); };
    try {
      update(run, { viewerMessage: 'Finding the requested logical routes…' });
      const plan = await fetchPathFinderLookupPlan(projectId!, token!, routeText, data.activeModel.selectionRevision, operation.signal);
      current();
      const captured = await run.viewer.captureModel({ lookupRouteCodes: plan.routeCodes, equipmentNames: [] }, progress => captureProgress(run, () => `Reading lookup geometry: ${progress.index + 1} data batches…`));
      current();
      // Once upload begins, keep its scope signal so a deliberate cancellation can
      // receive the accepted job identity and cancel that job, rather than lose it.
      const result = await pathFinderRequest(projectId!, token!, '/lookups', 'POST', { routeText, reverse, expectedSelectionRevision: data.activeModel.selectionRevision, snapshot: captured.snapshot }, run.abort.signal);
      if (typeof result.jobId !== 'string') throw new Error('Invalid lookup response');
      if (operation.signal.aborted && live(run)) await pathFinderRequest(projectId!, token!, `/jobs/${result.jobId}`, 'DELETE', undefined, run.abort.signal);
      current(); return result.jobId;
    } finally {
      run.abort.signal.removeEventListener('abort', stop);
      if (lookupCapture.current === operation) lookupCapture.current = null;
      if (run.viewer?.getLoadSnapshot()?.ready) update(run, { viewerMessage: 'The active model is ready.' });
    }
  }), [captureProgress, live, perform, projectId, token, update]);
  const readLookup = useCallback(async (jobId: string) => {
    const run = runRef.current; if (!run || !live(run) || !projectId || !token || !dataRef.current) return null;
    try { const value = await fetchPathFinderLookup(projectId, token, jobId, run.abort.signal); return live(run) ? value : null; }
    catch (error) { if (live(run)) { accessFailure(run, error); update(run, { error: message(error) }); } return null; }
  }, [accessFailure, live, projectId, token, update]);
  const startPreview = useCallback((input: PathFinderPreviewInput) => perform(async (data, run) => {
    const artifactId = data.artifacts[0]?.id;
    if (!artifactId) throw new Error('Prepare the selected model network before calculating a path');
    const result = await pathFinderRequest(projectId!, token!, '/previews', 'POST', { ...input, artifactId,
      expectedSelectionRevision: data.activeModel.selectionRevision, expectedSettingsRevision: data.settings.revision, expectedRegistryRevision: data.registryRevision }, run.abort.signal);
    if (typeof result.jobId !== 'string') throw new Error('Invalid path preview response'); return result.jobId;
  }), [perform, projectId, token]);
  const readPreview = useCallback(async (jobId: string) => {
    const run = runRef.current; if (!run || !live(run) || !projectId || !token || !dataRef.current) return null;
    try { const value = await fetchPathFinderPreview(projectId, token, jobId, run.abort.signal); return live(run) ? value : null; }
    catch (error) { if (live(run)) { accessFailure(run, error); update(run, { error: message(error) }); } return null; }
  }, [accessFailure, live, projectId, token, update]);
  const running = view.data?.jobs.some(job => ['queued', 'running'].includes(job.status)) ?? false;
  useEffect(() => {
    if (!automaticStatePolling) return;
    const run = runRef.current; if (!run || !live(run)) return;
    let closed = false, timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (closed || !live(run)) return;
      if (run.selectionRevision !== null) await refresh(run);
      if (!closed && live(run)) timer = setTimeout(() => void poll(), running ? 2000 : 15000);
    };
    timer = setTimeout(() => void poll(), running ? 2000 : 15000);
    return () => { closed = true; clearTimeout(timer); };
  }, [automaticStatePolling, live, refresh, revision, running]);
  const viewerAction = useCallback(async <T,>(operation: (viewer: ViewerController) => Promise<T>): Promise<T | null> => {
    const run = runRef.current; if (!run || !live(run) || !run.viewer || projectPreparationCapture.current) return null;
    try { const result = await operation(run.viewer); return live(run) ? result : null; } catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) update(run, { error: message(error) }); return null; }
  }, [live, update]);
  // Passive selection feedback never owns a capture or changes global busy/error
  // state. The controller still handles terminal access/model events normally.
  const readTrayRootSelection = useCallback(async (): Promise<ViewerTrayRootSelection | null> => {
    const run = runRef.current;
    if (!run || !live(run) || !isAdmin || latestView.current.busy || latestView.current.viewerPhase !== 'ready' || !run.viewer?.getLoadSnapshot()?.ready
      || projectPreparationCapture.current || planningCapture.current || lookupCapture.current) return null;
    const viewer = run.viewer, generation = run.generation;
    const value = await viewer.readTrayRootSelection({ quiet: true });
    return live(run) && run.viewer === viewer && run.generation === generation && viewer.getLoadSnapshot()?.ready
      && latestView.current.viewerPhase === 'ready' && !latestView.current.busy && !projectPreparationCapture.current && !planningCapture.current && !lookupCapture.current ? value : null;
  }, [isAdmin, live]);
  const runProjectPreparation = useCallback(async <T,>(expected:Pick<PreparationScope,'modelVersionId'|'selectionRevision'|'contentFingerprint'>, operation: (viewer: ProjectPreparationViewer) => Promise<T>, signal?: AbortSignal): Promise<T> => {
    const run = runRef.current;
    if (!run || !live(run) || !isAdmin || !run.viewer?.getLoadSnapshot()?.ready || projectPreparationCapture.current || planningCapture.current || lookupCapture.current)
      throw new Error('Load the active model and finish the current operation before preparing the project.');
    const controller = new AbortController(); projectPreparationCapture.current = controller;
    const combined = AbortSignal.any([run.abort.signal, controller.signal, ...(signal ? [signal] : [])]);
    const model = run.modelVersionId, selection = run.selectionRevision;
    const current = () => {
      if (combined.aborted || !live(run) || projectPreparationCapture.current !== controller || run.modelVersionId !== model || run.selectionRevision !== selection || run.modelVersionId!==expected.modelVersionId || run.selectionRevision!==expected.selectionRevision || run.contentFingerprint!==expected.contentFingerprint || !run.viewer?.getLoadSnapshot()?.ready)
        throw new DOMException('Project preparation paused because the model or operation changed.', 'AbortError');
    };
    update(run, { busy: true, error: null });
    try {
      current();
      const value = await operation({ assertCurrent: current,
        readSelection:async()=>{current();const result=await run.viewer!.readSelection();current();return result;},
        readTrayRootSelection:async()=>{current();const result=await run.viewer!.readTrayRootSelection();current();return result;},
        discover: async (request, onProgress) => { current(); const page = await run.viewer!.discoverPreparationObjects(request, { signal: combined, onProgress, isCurrent: () => { try { current(); return true; } catch { return false; } } }); current(); return page; },
        resolveTrayIdentities: async request => { current(); const response = await run.viewer!.resolveTrayIdentities(request, { signal: combined, isCurrent: () => { try { current(); return true; } catch { return false; } } }); current(); return response; },
        capture: async request => {
          current();
          run.captureProgressAt = null;
          update(run, { viewerMessage: 'Reading project geometry…' });
          const capture = await run.viewer!.captureModel(request, undefined, { signal: combined, isCurrent: () => { try { current(); return true; } catch { return false; } } });
          current();
          update(run, { viewerMessage: 'The active model is ready.' });
          return capture;
        },
        captureBarriers: async request => { current(); update(run, { viewerMessage: 'Reading selected barrier geometry…' }); const capture = await run.viewer!.captureBarriers(request, { signal: combined, isCurrent: () => { try { current(); return true; } catch { return false; } } }); current(); return capture; },
        publishBarriers: async (intentId, observation, onWriteStarted, expectedCommand) => { current(); const receipt = await (expectedCommand !== undefined
          ? run.viewer!.publishBarriers(intentId, observation, combined, onWriteStarted, expectedCommand)
          : onWriteStarted ? run.viewer!.publishBarriers(intentId, observation, combined, onWriteStarted) : run.viewer!.publishBarriers(intentId, observation, combined)); current(); return receipt; },
      });
      current(); return value;
    } finally {
      if (projectPreparationCapture.current === controller) projectPreparationCapture.current = null;
      // A terminal viewer event owns its explanation. Finishing a selection read
      // must not hide it behind an unrelated generic reload caption.
      update(run, { busy: false, ...(run.viewer?.getLoadSnapshot()?.ready ? { viewerMessage: 'The active model is ready.' } : {}) });
    }
  }, [isAdmin, live, update]);
  const visible = renderedScope.current === scope ? view : initial;
  const displayTray = useCallback(async (expected: Pick<PreparationScope, 'modelVersionId' | 'contentFingerprint' | 'selectionRevision'>, ids: number[] | null, cadTray?: { projectTrayId: string; routeGroupId?: string }, highlight = false): Promise<boolean> => {
    const target = { ...expected }, objectIds = ids === null ? null : [...ids], run = runRef.current;
    if (!run || !isAdmin || !run.viewer) return false;
    const viewer = run.viewer, generation = run.generation;
    const current = () => {
      const model = dataRef.current?.activeModel;
      return live(run) && run.viewer === viewer && run.generation === generation && latestView.current.viewerPhase === 'ready'
        && run.modelVersionId === target.modelVersionId && run.selectionRevision === target.selectionRevision && run.contentFingerprint === target.contentFingerprint
        && model?.modelVersionId === target.modelVersionId && model.selectionRevision === target.selectionRevision && model.contentFingerprint === target.contentFingerprint;
    };
    const busy = () => latestView.current.busy || projectPreparationCapture.current || planningCapture.current || lookupCapture.current;
    if (!current()) return false;
    let sequence: number;
    if (objectIds === null && !cadTray) {
      sequence = ++trayDisplaySequence.current;
      // Panel cleanup must restore its appearance without interrupting an active capture.
      while (current() && busy()) await new Promise<void>(resolve => window.setTimeout(resolve, 50));
      if (!current() || trayDisplaySequence.current !== sequence) return false;
    } else {
      if (busy()) return false;
      sequence = ++trayDisplaySequence.current;
    }
    const operationCurrent = () => current() && trayDisplaySequence.current === sequence;
    try {
      run.storedRoute?.clear();
      if (cadTray) {
        if (!run.publishedCad) return false;
        await viewer.hideTray();
        if (!operationCurrent()) return false;
        run.cadTrayPreview = true;
        return await run.publishedCad.showTray(cadTray.projectTrayId, cadTray.routeGroupId) && operationCurrent();
      }
      if (run.cadTrayPreview && run.publishedCad) {
        if (!await run.publishedCad.hideTray()) return false;
        if (!operationCurrent()) return false;
        run.cadTrayPreview = false;
      }
      if (!operationCurrent()) return false;
      if (objectIds === null) await viewer.hideTray();
      else if (highlight) await viewer.showTray(objectIds, true);
      else await viewer.showTray(objectIds);
      return operationCurrent();
    }
    catch (error) { if (operationCurrent() && !(error instanceof DOMException && error.name === 'AbortError')) update(run, { error: message(error) }); return false; }
  }, [isAdmin, live, update]);
  const showTray = useCallback((expected: Pick<PreparationScope, 'modelVersionId' | 'contentFingerprint' | 'selectionRevision'>, ids: number[], highlight = false) => displayTray(expected, ids, undefined, highlight), [displayTray]);
  const showCadTray = useCallback((expected: Pick<PreparationScope, 'modelVersionId' | 'contentFingerprint' | 'selectionRevision'>, projectTrayId: string, cadRouteGroupId?: string) => displayTray(expected, null, { projectTrayId, routeGroupId: cadRouteGroupId }), [displayTray]);
  const hideTray = useCallback((expected: Pick<PreparationScope, 'modelVersionId' | 'contentFingerprint' | 'selectionRevision'>) => displayTray(expected, null), [displayTray]);
  // Result invalidation, Save and tool changes clear stale appearance only.
  // Fitting the whole model belongs to the explicit Restore view action.
  const clear = useCallback((options: { preserveCamera?: boolean } = {}) => {
    runRef.current?.storedRoute?.cancel();
    try { runRef.current?.viewer?.clear('user', { preserveCamera: options.preserveCamera !== false }); }
    catch { /* A terminal viewer is already closed. */ }
  }, []);
  const showStoredRoute = useCallback((rawRouting: string, cableId: string, options: {
    signal?: AbortSignal; cableWriteRevision?: string; designLength?: string | null; endpointObjectIds?: readonly string[];
    endpoints?: SavedRouteEndpoints;
  } = {}) => {
    const run = runRef.current;
    if (!run || !live(run) || !isAdmin || latestView.current.busy || projectPreparationCapture.current || planningCapture.current || lookupCapture.current)
      return Promise.resolve(null);
    if (!run.storedRoute || !run.viewer || !projectId || !token) return Promise.resolve(null);
    const viewer = run.viewer;
    const endpointObjectIds = [...(options.endpointObjectIds ?? [])];
    const objectIds = computedPathObjectIds([], endpointObjectIds);
    if (!objectIds) return Promise.reject(new Error('The assigned locations exceed the viewer object limit.'));
    const preview = { signal: options.signal, endpoints: options.endpoints, endpointObjectIds: objectIds };
    if (!options.cableWriteRevision || options.designLength == null) return run.storedRoute.show(rawRouting, cableId, preview);
    return run.storedRoute.showSaved(rawRouting, cableId, async signal => {
      let saved;
      try { saved = await fetchHistoricalSavedPath(projectId, token, cableId, signal); }
      catch (error) {
        if (error instanceof PathFinderCableWorkflowApiError && error.status && [401,403,404].includes(error.status))
          accessFailure(run, new PathFinderApiError(error.code, error.status));
        throw error;
      }
      if (!saved) return null;
      const active = dataRef.current?.activeModel, artifact = dataRef.current?.artifacts[0], scope = saved.current;
      if (saved.cableWriteRevision !== options.cableWriteRevision || saved.routing !== rawRouting || saved.designLength !== options.designLength
        || !active || !artifact || active.modelVersionId !== scope.modelVersionId || active.selectionRevision !== scope.selectionRevision
        || active.contentFingerprint !== scope.contentFingerprint || artifact.modelVersionId !== scope.modelVersionId
        || artifact.id !== scope.artifactId || artifact.snapshotSha256 !== scope.projectionSha256)
        throw new Error('The saved route or model changed. Refresh the cable before showing its path.');
      // A recorded line still needs its own tray foreground. Endpoint-only
      // isolation hides the native trays when switching from another cable.
      const savedObjectIds = computedPathObjectIds(saved.objectIds ?? [], endpointObjectIds);
      if (!savedObjectIds) throw new Error('The saved route and assigned locations exceed the viewer object limit.');
      const routeNames = [...new Set(parseRouting(saved.routing).segments.map(segment => segment.key))];
      return { pathId: saved.proposalId, points: saved.points, objectIds: savedObjectIds, routeNames };
    }, path => viewer.showComputedPath(path), preview);
  }, [accessFailure, isAdmin, live, projectId, token]);
  const clearStoredRoute = useCallback(() => { runRef.current?.storedRoute?.clear(); }, []);
  return { ...visible, setTrayAssignmentContext, preparationAccess: scope, preparationViewerGeneration: visible.viewerPhase === 'ready' ? runRef.current?.generation ?? -1 : -1, runProjectPreparation, refresh: () => { if (visible.viewerPhase === 'error') setRevision(value => value + 1); else void refresh(runRef.current, true); }, refreshState: () => refresh(runRef.current, true), reloadViewer: () => setRevision(value => value + 1), action, actionWithoutRefresh, matchAll, saveLocation, uploadSnapshot, calculate, submitCalculation, readProposal, readJob, reviewProposal, prepareModel, startLookup, readLookup, startPreview, readPreview,
    pickPoint: (options?: Parameters<ViewerController['pickPoint']>[0]): Promise<PickedPoint | null> =>
      viewerAction(async viewer => {
        try { return await viewer.pickPoint(options); }
        catch (error) {
          if (error instanceof ViewerAccessError && error.code === 'PICK_CANCELLED') return null;
          throw error;
        }
      }),
    cancelPicking: () => runRef.current?.viewer?.cancelPicking(),
    readObjects: (query: string, cursor = 0): Promise<ViewerModelObjectsPage | null> => viewerAction(viewer => viewer.readModelObjects(cursor, query)),
    readSelection: () => viewerAction(viewer => viewer.readSelection()), readTrayRootSelection, showTray, showCadTray, hideTray,
    readObjectGuid: async (sdkObjectId: number): Promise<string | null> => {
      const run = runRef.current;
      if (!run || !live(run) || latestView.current.viewerPhase !== 'ready' || latestView.current.busy || !run.viewer
        || projectPreparationCapture.current || planningCapture.current || lookupCapture.current) return null;
      const viewer = run.viewer, generation = run.generation;
      try {
        const guid = await viewer.readObjectGuid(sdkObjectId);
        return live(run) && run.viewer === viewer && run.generation === generation && latestView.current.viewerPhase === 'ready' ? guid : null;
      } catch { return null; }
    },
    showLocation: async (sdkObjectId: number, sdkObjectIds?: number[], surfacePoint?: CanonicalPoint): Promise<boolean> => {
      runRef.current?.storedRoute?.clear();
      const objectIds = sdkObjectIds ? [...sdkObjectIds] : undefined;
      return (await viewerAction(async viewer => {
        const expected = visible.data?.activeModel, run = runRef.current;
        if (visible.viewerPhase !== 'ready' || !expected || run?.modelVersionId !== expected.modelVersionId
          || run.selectionRevision !== expected.selectionRevision || run.contentFingerprint !== expected.contentFingerprint) return false;
        if (surfacePoint) await viewer.showLocation(sdkObjectId, objectIds, surfacePoint);
        else if (objectIds) await viewer.showLocation(sdkObjectId, objectIds);
        else await viewer.showLocation(sdkObjectId);
        return true;
      })) === true;
    },
    hideLocation: async (): Promise<boolean> => (await viewerAction(async viewer => {
      await viewer.hideLocation();
      return true;
    })) === true,
    showLocationPoint: async (point: CanonicalPoint, expected: Pick<PreparationScope, 'modelVersionId' | 'selectionRevision' | 'contentFingerprint'>): Promise<boolean> => {
      runRef.current?.storedRoute?.clear();
      const target = { ...expected }, savedPoint = [...point] as CanonicalPoint;
      return (await viewerAction(async viewer => {
        const run = runRef.current;
        const current = () => {
          const model = dataRef.current?.activeModel;
          return Boolean(run && live(run) && run.viewer === viewer && latestView.current.viewerPhase === 'ready'
            && run.modelVersionId === target.modelVersionId && run.selectionRevision === target.selectionRevision
            && run.contentFingerprint === target.contentFingerprint && model?.modelVersionId === target.modelVersionId
            && model.selectionRevision === target.selectionRevision && model.contentFingerprint === target.contentFingerprint);
        };
        if (!current()) return false;
        await viewer.showLocationPoint(savedPoint);
        return current();
      })) === true;
    },
    setPathTransparency: (percent: number) => viewerAction(viewer => viewer.setPathTransparency(percent)),
    cancelOperation: () => { projectPreparationCapture.current?.abort(); planningCapture.current?.abort(); lookupCapture.current?.abort(); entityReads.current.proposal?.abort(); entityReads.current.job?.abort(); for (const read of isolatedEntityReads.current) read.abort(); runRef.current?.viewer?.cancelPicking(); clear(); },
    showStoredRoute, clearStoredRoute,
    readRouteGeometry: (routing: string, cableId: string, endpoints?: SavedRouteEndpoints) =>
      viewerAction(viewer => viewer.readRouteGeometry(routing, cableId, endpoints)),
    showPath: (path: ComputedPath, onSegmentPick?: (index: number | null) => void) => { runRef.current?.storedRoute?.clear(); return viewerAction(viewer => viewer.showComputedPath(path, onSegmentPick)); }, clear, zoom: () => { try { runRef.current?.viewer?.zoom(); } catch { /* No committed path. */ } } };
}
