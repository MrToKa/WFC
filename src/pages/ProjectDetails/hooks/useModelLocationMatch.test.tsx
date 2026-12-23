import * as equipment from '@/api/equipmentModel';
vi.mock('@/api/equipmentModel', () => ({ readModelInventory: vi.fn(), writeModelLinks: vi.fn() }));
import { webcrypto } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '@/api/pathfinderModelLocationMatch';
import { modelMatchContext, modelMatchIds as ids, modelMatchPage, modelMatchReceipt } from '@/test/modelLocationMatchFixtures';
import { collectModelLocationMatch, modelLocationMatchPage, useModelLocationMatch } from './useModelLocationMatch';
import type { ProjectPreparationViewer, usePathFinder } from './usePathFinder';
import { PREPARATION_VIEWER_LIMITS, validatePreparationDiscoveryRequest, type PreparationDiscoveryPage, type PreparationDiscoveryRequest, type PreparationDiscoveryProgress } from '../../../../viewer-runtime/preparation-input.mjs';
import { modelLocationMatchCounts } from '../../../../shared/pathfinderModelLocationMatch';
vi.mock('@/api/pathfinderModelLocationMatch', async original => ({ ...await original<typeof api>(), fetchModelLocationMatchContext: vi.fn(), fetchModelLocationMatchSummary: vi.fn(), assignModelLocations: vi.fn() }));
function setup(names = ['TAG-1']) {
  const context = modelMatchContext(names);
  vi.mocked(api.fetchModelLocationMatchContext).mockResolvedValue(context);
  vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context,
    results: [], counts: modelLocationMatchCounts([]), complete: names.length === 0 });
  let revision = 7;
  vi.mocked(api.assignModelLocations).mockImplementation(async (_project, _token, body) => modelMatchReceipt(body, String(++revision)));
  const discover = vi.fn(async (request: PreparationDiscoveryRequest, _onProgress?: (progress: PreparationDiscoveryProgress) => void) => modelMatchPage(request));
  const viewer = { assertCurrent: vi.fn(), discover } as unknown as ProjectPreparationViewer;
  const pf = { preparationAccess: { projectId: ids.project, loadedProjectId: ids.project, token: 'token', isAdmin: true },
    preparationViewerGeneration: 1, data: { activeModel: context.current }, viewerPhase: 'ready', busy: false, refresh: vi.fn(),
    refreshState: vi.fn().mockResolvedValue(undefined), calculate: vi.fn(), cancelOperation: vi.fn(),
    runProjectPreparation: vi.fn(async (_scope, work: (v: ProjectPreparationViewer) => Promise<unknown>) => work(viewer)),
  } as unknown as ReturnType<typeof usePathFinder>;
  return { context, pf, viewer, discover };
}
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('crypto', webcrypto); localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('saved matching results on reopening', () => {
  it('retries a temporary busy status read without scanning or submitting an assignment', async () => {
    const { pf, discover } = setup();
    vi.mocked(api.fetchModelLocationMatchSummary).mockRejectedValueOnce(new api.ModelLocationMatchApiError('WORKFLOW_DATABASE_BUSY', 503, 'unknown', 'Database busy'));
    const hook = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(hook.result.current.progress).toContain('Retrying saved location status 1 of 2'));
    expect(hook.result.current.error).toBeNull(); expect(hook.result.current.summaryLoading).toBe(true);
    await waitFor(() => expect(hook.result.current.summaryLoading).toBe(false), { timeout: 2000 });
    expect(api.fetchModelLocationMatchSummary).toHaveBeenCalledTimes(2); expect(hook.result.current.error).toBeNull();
    expect(discover).not.toHaveBeenCalled(); expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('stops busy status retries at the bound and retains previously loaded locations', async () => {
    const { pf, context, discover } = setup();
    const saved = { name: 'TAG-1', status: 'assigned' as const, candidateObjectIds: [1], locationId: ids.location, bindingId: ids.binding, reasonCode: null };
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValueOnce({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context, results: [saved], counts: modelLocationMatchCounts([saved]), complete: true });
    const hook = renderHook(({ refreshRevision }) => useModelLocationMatch({ pf, accountId: ids.account, active: true, refreshRevision }), { initialProps: { refreshRevision: 0 } });
    await waitFor(() => expect(hook.result.current.complete).toBe(true));
    vi.mocked(api.fetchModelLocationMatchSummary).mockRejectedValue(new api.ModelLocationMatchApiError('WORKFLOW_DATABASE_BUSY', 503, 'unknown', 'Database busy'));
    hook.rerender({ refreshRevision: 1 });
    await waitFor(() => expect(hook.result.current.error).toContain('WORKFLOW_DATABASE_BUSY'), { timeout: 4000 });
    expect(hook.result.current.results).toEqual([saved]); expect(hook.result.current.summaryLoading).toBe(false);
    expect(api.fetchModelLocationMatchSummary).toHaveBeenCalledTimes(4);
    expect(discover).not.toHaveBeenCalled(); expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('uses saved current locations on Find without a model scan or replacement writes', async () => {
    const { pf, context, discover } = setup(['ONE', 'TWO']);
    const results = context.names.map(name => ({ name, status: 'preserved' as const, candidateObjectIds: [], locationId: ids.location, bindingId: ids.binding, reasonCode: 'EXISTING_LOCATION_BINDING_PRESERVED' }));
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context, results, counts: modelLocationMatchCounts(results), complete: true });
    const hook = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(hook.result.current.canStart).toBe(true));
    await act(() => hook.result.current.start());
    expect(hook.result.current.results).toEqual(results); expect(hook.result.current.complete).toBe(true);
    expect(hook.result.current.notice).toContain('No model search was needed');
    expect(discover).not.toHaveBeenCalled(); expect(pf.runProjectPreparation).not.toHaveBeenCalled();
    expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('rechecks only old-model preserved names while reusing current saved names',async()=>{
    const {pf,context,discover}=setup(['CURRENT','OLD']);Object.assign(context,{crossModelNames:['OLD']});
    const results=context.names.map(name=>({name,status:'preserved' as const,candidateObjectIds:[],locationId:ids.location,bindingId:ids.binding,reasonCode:'EXISTING_LOCATION_BINDING_PRESERVED'}));
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({schemaVersion:'wfc.pf.model-location-match-summary.v1',context,results,counts:modelLocationMatchCounts(results),complete:true});
    const hook=renderHook(()=>useModelLocationMatch({pf,accountId:ids.account,active:true}));await waitFor(()=>expect(hook.result.current.canStart).toBe(true));await act(()=>hook.result.current.start());
    expect(discover.mock.calls.flatMap(([request])=>request.names)).toEqual(['OLD']);expect(vi.mocked(api.assignModelLocations).mock.calls[0][2].names).toEqual(['OLD']);expect(hook.result.current.results.find(r=>r.name==='CURRENT')).toEqual(results[0]);
  });
  it('searches and saves only the new name while keeping the shared manually updated location', async () => {
    const { pf, context, discover } = setup(['SHARED', 'NEW']);
    const saved = { name: 'SHARED', status: 'preserved' as const, candidateObjectIds: [], locationId: ids.location, bindingId: ids.binding, reasonCode: 'EXISTING_LOCATION_BINDING_PRESERVED' };
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context, results: [saved], counts: modelLocationMatchCounts([saved]), complete: false });
    const hook = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(hook.result.current.canStart).toBe(true));
    await act(() => hook.result.current.start());
    expect(discover.mock.calls.flatMap(([request]) => request.names)).toEqual(['NEW']);
    expect(vi.mocked(api.assignModelLocations).mock.calls[0][2].names).toEqual(['NEW']);
    expect(vi.mocked(api.assignModelLocations).mock.calls[0][2].namesSha256).toBe(context.namesSha256);
    expect(hook.result.current.results).toHaveLength(2); expect(hook.result.current.results[0]).toEqual(saved);
    expect(hook.result.current.totalNames).toBe(2); expect(hook.result.current.complete).toBe(true);
  });
  it('refreshes idle saved counts on an explicit refresh without changing the model owner', async () => {
    const { pf, context, discover } = setup();
    const saved = { name: 'TAG-1', status: 'assigned' as const, candidateObjectIds: [1], locationId: ids.location, bindingId: ids.binding, reasonCode: null };
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValueOnce({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context,
      results: [saved], counts: modelLocationMatchCounts([saved]), complete: true });
    const { result, rerender } = renderHook(({ refreshRevision }) => useModelLocationMatch({ pf, accountId: ids.account, active: true, refreshRevision }), { initialProps: { refreshRevision: 0 } });
    await waitFor(() => expect(result.current.complete).toBe(true)); const owner = result.current.owner;
    const changed = modelMatchContext(['NEW-FROM', 'NEW-TO']);
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context: changed,
      results: [], counts: modelLocationMatchCounts([]), complete: false });
    rerender({ refreshRevision: 1 });
    await waitFor(() => expect(result.current.totalNames).toBe(2));
    expect(result.current.owner).toBe(owner); expect(result.current.results).toEqual([]); expect(result.current.complete).toBe(false);
    expect(api.fetchModelLocationMatchSummary).toHaveBeenCalledTimes(2); expect(api.assignModelLocations).not.toHaveBeenCalled(); expect(discover).not.toHaveBeenCalled();
  });
  it.each(['names', 'registry', 'artifact'] as const)('refreshes saved counts after observed %s changes without a model-owner reset', async changed => {
    const { pf } = setup();
    const { result, rerender } = renderHook(({ revision }) => useModelLocationMatch({ pf: { ...pf, data: { ...pf.data!,
      registryRevision: changed === 'registry' && revision ? '8' : '7',
      cables: changed === 'names' && revision ? [{ fromLocation: 'NEW-TAG', toLocation: null }] : [],
      artifacts: changed === 'artifact' && revision ? [{ id: ids.aggregate, snapshotSha256: 'b'.repeat(64) }] : [],
    } as typeof pf.data }, accountId: ids.account, active: true }), { initialProps: { revision: 0 } });
    await waitFor(() => expect(result.current.canStart).toBe(true)); const owner = result.current.owner;
    rerender({ revision: 1 }); await waitFor(() => expect(api.fetchModelLocationMatchSummary).toHaveBeenCalledTimes(2));
    expect(result.current.owner).toBe(owner); expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('defers summary refresh until an active exact assignment finishes without cancelling or replacing it', async () => {
    const names = Array.from({ length: 150 }, (_, i) => `TAG-${i}`), { pf, context } = setup(names);
    let finish!: (receipt: ReturnType<typeof modelMatchReceipt>) => void;
    vi.mocked(api.assignModelLocations).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook(({ refreshRevision }) => useModelLocationMatch({ pf, accountId: ids.account, active: true, refreshRevision }), { initialProps: { refreshRevision: 0 } });
    await waitFor(() => expect(result.current.canStart).toBe(true)); let work!: Promise<void>;
    act(() => { work = result.current.start(); }); await waitFor(() => expect(api.assignModelLocations).toHaveBeenCalledTimes(1));
    const body = vi.mocked(api.assignModelLocations).mock.calls[0][2];
    const saved = names.map(name => ({ name, status: 'assigned' as const, candidateObjectIds: [1], locationId: ids.location, bindingId: ids.binding, reasonCode: null }));
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context,
      results: saved, counts: modelLocationMatchCounts(saved), complete: true });
    rerender({ refreshRevision: 1 });
    expect(api.fetchModelLocationMatchSummary).toHaveBeenCalledTimes(2); expect(result.current.busy).toBe(true);
    await act(async () => { finish(modelMatchReceipt(body)); await work; });
    await waitFor(() => expect(result.current.summaryLoading).toBe(false));
    expect(api.fetchModelLocationMatchSummary).toHaveBeenCalledTimes(3); expect(api.assignModelLocations).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.assignModelLocations).mock.calls[0][2]).toEqual(body);
    expect(result.current.complete).toBe(true); expect(result.current.results).toHaveLength(150); expect(result.current.pending).toBeNull();
  });
  it('ignores an earlier idle summary when another refresh overtakes its response', async () => {
    const { pf, context } = setup();
    const { result, rerender } = renderHook(({ refreshRevision }) => useModelLocationMatch({ pf, accountId: ids.account, active: true, refreshRevision }), { initialProps: { refreshRevision: 0 } });
    await waitFor(() => expect(result.current.canStart).toBe(true)); let finish!: (value: api.ModelLocationMatchSummary) => void;
    vi.mocked(api.fetchModelLocationMatchSummary).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    rerender({ refreshRevision: 1 }); await waitFor(() => expect(finish).toBeTypeOf('function'));
    const latest = modelMatchContext(['LATEST-FROM', 'LATEST-TO']);
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context: latest,
      results: [], counts: modelLocationMatchCounts([]), complete: false });
    rerender({ refreshRevision: 2 }); await waitFor(() => expect(result.current.totalNames).toBe(2));
    await act(async () => finish({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context, results: [], counts: modelLocationMatchCounts([]), complete: false }));
    expect(result.current.totalNames).toBe(2); expect(result.current.results).toEqual([]); expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('clears a previous summary-read failure when an explicit idle refresh succeeds', async () => {
    const { pf } = setup(); vi.mocked(api.fetchModelLocationMatchSummary).mockRejectedValueOnce(new TypeError('Temporary read failure'));
    const { result, rerender } = renderHook(({ refreshRevision }) => useModelLocationMatch({ pf, accountId: ids.account, active: true, refreshRevision }), { initialProps: { refreshRevision: 0 } });
    await waitFor(() => expect(result.current.error).toContain('Saved From/To matching results could not be loaded.'));
    rerender({ refreshRevision: 1 }); await waitFor(() => expect(result.current.summaryLoading).toBe(false));
    expect(result.current.error).toBeNull(); expect(result.current.totalNames).toBe(1); expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('restores a finished matching summary after remount without scanning or writing again', async () => {
    const { pf, context, discover } = setup(['ONE', 'TWO']);
    const first = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(first.result.current.canStart).toBe(true)); await act(() => first.result.current.start());
    const saved = first.result.current.results;
    expect(saved).toHaveLength(2); first.unmount();
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context,
      results: saved, counts: modelLocationMatchCounts(saved), complete: true });
    const second = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(second.result.current.summaryLoading).toBe(false));
    expect(second.result.current.results).toEqual(saved); expect(second.result.current.totalNames).toBe(2);
    expect(second.result.current.complete).toBe(true); expect(discover).toHaveBeenCalledTimes(1); expect(api.assignModelLocations).toHaveBeenCalledTimes(1);
    expect(localStorage.length).toBe(0);
  });
  it('shows partial saved coverage without treating the unconfirmed remainder as searched or assigned', async () => {
    const { pf, context, discover } = setup(['ONE', 'TWO', 'THREE']);
    const result = { name: 'ONE', status: 'assigned' as const, candidateObjectIds: [1], locationId: ids.location, bindingId: ids.binding, reasonCode: null };
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context,
      results: [result], counts: modelLocationMatchCounts([result]), complete: false });
    const hook = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(hook.result.current.canStart).toBe(true));
    expect(hook.result.current).toMatchObject({ totalNames: 3, results: [result], complete: false });
    expect(discover).not.toHaveBeenCalled(); expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('rejects restored results for a model different from the loaded project model', async () => {
    const { pf, context } = setup();
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1',
      context: { ...context, current: { ...context.current, modelVersionId: ids.binding } }, results: [], counts: modelLocationMatchCounts([]), complete: false });
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.summaryLoading).toBe(false));
    expect(result.current.results).toEqual([]); expect(result.current.error).toContain('active model changed');
  });
  it('does not let a late summary from the previous account overwrite the current account', async () => {
    const { pf, context } = setup(); let finish!: (value: api.ModelLocationMatchSummary) => void;
    vi.mocked(api.fetchModelLocationMatchSummary).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook(({ accountId }) => useModelLocationMatch({ pf, accountId, active: true }), { initialProps: { accountId: ids.account } });
    rerender({ accountId: ids.binding }); await waitFor(() => expect(result.current.summaryLoading).toBe(false));
    const saved = { name: 'TAG-1', status: 'assigned' as const, candidateObjectIds: [1], locationId: ids.location, bindingId: ids.binding, reasonCode: null };
    await act(async () => finish({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context, results: [saved], counts: modelLocationMatchCounts([saved]), complete: true }));
    expect(result.current.results).toEqual([]); expect(result.current.complete).toBe(false);
  });
});
describe('complete endpoint-only matching scan', () => {
  it('reuses bounded model indexes for long project names instead of scanning again for every query page', async () => {
    const names = Array.from({ length: 1091 }, (_, index) => `TAG-${index}-${'X'.repeat(70)}`);
    const { context, viewer, discover } = setup(names);
    discover.mockImplementation(async request => modelMatchPage(request, []));
    const scan = await collectModelLocationMatch(context, viewer, vi.fn(), new AbortController().signal);
    const requests = discover.mock.calls.map(([request]) => request);
    expect(requests.flatMap(request => request.names)).toEqual(names);
    expect(requests.every(request => validatePreparationDiscoveryRequest(request) && request.indexNames?.length
      && new TextEncoder().encode(JSON.stringify(request.indexNames)).byteLength <= PREPARATION_VIEWER_LIMITS.equipmentIndexNameBytes)).toBe(true);
    const indexKeys = requests.map(request => JSON.stringify(request.indexNames));
    expect(new Set(indexKeys).size).toBe(3);
    expect(requests.length).toBeGreaterThan(12);
    expect(indexKeys.filter((key, index) => index === 0 || indexKeys[index - 1] !== key)).toHaveLength(3);
    expect(scan.complete).toBe(true); expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('reports first-page property progress without treating it as completed names or a saved assignment', async () => {
    const { context, viewer, discover } = setup(), progress = vi.fn(), abort = new AbortController();
    let finish!: (page: PreparationDiscoveryPage) => void;
    let report!: (value: PreparationDiscoveryProgress) => void;
    discover.mockImplementation((_request, onProgress) => {
      report = onProgress!;
      report({ phase: 'properties', loaded: 512, total: 172818 });
      return new Promise(resolve => { finish = resolve; });
    });
    const collecting = collectModelLocationMatch(context, viewer, progress, abort.signal);
    expect(progress).toHaveBeenLastCalledWith(expect.stringContaining('512 of 172818 objects checked'));
    expect(progress.mock.lastCall?.[0]).toContain('0 of 1 checked; assignments start after the complete search');
    report({ phase: 'properties', loaded: 1024, total: 172818 });
    expect(progress).toHaveBeenLastCalledWith(expect.stringContaining('1024 of 172818'));
    expect(api.assignModelLocations).not.toHaveBeenCalled();
    abort.abort(); const count = progress.mock.calls.length;
    report({ phase: 'properties', loaded: 172818, total: 172818 });
    expect(progress).toHaveBeenCalledTimes(count);
    finish(modelMatchPage(discover.mock.calls[0][0]));
    await expect(collecting).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('retains each raw matching object and its shared identity for complete server grouping', async () => {
    const { context, viewer, discover } = setup(['15-FT-4018']);
    const identity = { guid: '7586ffbb-1d0a-5942-b687-06884123c866', sourceFile: 'plant/instruments.dwg' };
    discover.mockImplementation(async request => ({ ...modelMatchPage(request, [11, 12, 13]),
      objects: modelMatchPage(request, [11, 12, 13]).objects.map(object => ({ ...object, objectIdentity: { ...identity } })) }));
    const scan = await collectModelLocationMatch(context, viewer, vi.fn(), new AbortController().signal);
    expect(scan.candidates.map(object => object.objectId)).toEqual([11, 12, 13]);
    expect(scan.candidates.map(object => object.objectIdentity)).toEqual([identity, identity, identity]);
    const command = modelLocationMatchPage(context, scan, context.names, context.registryRevision);
    expect(command.scan.candidates).toEqual(scan.candidates);
    expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('rejects changed identity evidence for one SDK object between name batches', async () => {
    const { context, viewer, discover } = setup(Array.from({ length: 129 }, (_, index) => `TAG-${index}`));
    discover.mockImplementation(async request => ({ ...modelMatchPage(request), objects: modelMatchPage(request).objects.map(object => ({
      ...object, objectIdentity: { guid: request.names[0] === 'TAG-0' ? '7586ffbb-1d0a-5942-b687-06884123c866' : '8586ffbb-1d0a-5942-b687-06884123c866', sourceFile: 'plant/instruments.dwg' },
    })) }));
    await expect(collectModelLocationMatch(context, viewer, vi.fn(), new AbortController().signal)).rejects.toThrow('changed during the complete model scan');
    expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('includes every SDK page and unavailable candidate instead of turning ambiguity into a unique match', async () => {
    const { context, viewer, discover } = setup();
    discover.mockImplementation(async request => {
      const page = modelMatchPage(request, request.cursor === 0 ? [1] : [2]);
      if (request.cursor === 0) { page.nextCursor = 1; page.complete = false; }
      else { page.objects[0].bounds = null; page.objects[0].bottomCentre = null; }
      return page;
    });
    const scan = await collectModelLocationMatch(context, viewer, vi.fn(), new AbortController().signal);
    expect(scan.candidates.map(c => c.objectId)).toEqual([1, 2]);
    expect(scan.candidates[1].bounds).toBeNull();
    expect(discover.mock.calls.every(([r]) => r.mode === 'equipment' && r.includeAnchors === true && r.indexNames?.[0] === 'TAG-1')).toBe(true);
    expect(discover.mock.calls[1][0].visibilityScope).toEqual(scan.visibilityScope);
    expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it.each(['incomplete', 'omitted', 'visibility', 'cursor'])('rejects %s evidence without assigning', async kind => {
    const { context, viewer, discover } = setup();
    discover.mockImplementation(async request => {
      const page = modelMatchPage(request);
      if (kind === 'incomplete') page.propertyScan!.complete = false;
      if (kind === 'omitted') { page.propertyScan!.omittedObjectCount = 1; page.propertyScan!.returnedObjectCount = 999; }
      if (kind === 'cursor') page.nextCursor = request.cursor;
      if (kind === 'visibility') { if (request.cursor === 0) { page.nextCursor = 1; page.complete = false; } else page.visibilityScope.contentSha256 = 'd'.repeat(64); }
      return page;
    });
    await expect(collectModelLocationMatch(context, viewer, vi.fn(), new AbortController().signal)).rejects.toThrow();
    expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
});
describe('find and assign operation ownership', () => {
  it('keeps the Find action retryable when preparation is missing and starts no scan or assignment until a current context exists', async () => {
    const { pf, discover, context } = setup();
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true));
    vi.mocked(api.fetchModelLocationMatchSummary).mockRejectedValueOnce(new api.ModelLocationMatchApiError(
      'ENDPOINT_PREPARATION_REQUIRED', 409, 'refused', 'Prepare the current model in Routes before finding locations.'));
    await act(() => result.current.start());
    expect(result.current.busy).toBe(false); expect(result.current.canStart).toBe(true); expect(result.current.pending).toBeNull();
    expect(result.current.error).toContain('ENDPOINT_PREPARATION_REQUIRED; HTTP 409');
    expect(discover).not.toHaveBeenCalled(); expect(pf.runProjectPreparation).not.toHaveBeenCalled();
    expect(api.assignModelLocations).not.toHaveBeenCalled(); expect(localStorage.length).toBe(0);
    // A separately completed preparation makes the current model context available.
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValueOnce({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context, results: [], counts: modelLocationMatchCounts([]), complete: false });
    await act(() => result.current.start());
    expect(result.current.complete).toBe(true); expect(result.current.error).toBeNull();
    expect(discover).toHaveBeenCalledOnce(); expect(api.assignModelLocations).toHaveBeenCalledOnce();
    expect(result.current.canStart).toBe(true); expect(localStorage.length).toBe(0); expect(pf.calculate).not.toHaveBeenCalled();
  });
  it('scans first, posts serialized 128-name pages with returned registry revisions, then refreshes once without calculating', async () => {
    const names = Array.from({ length: 150 }, (_, i) => `TAG-${i}`), { pf, discover } = setup(names), onChanged = vi.fn();
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true, onChanged }));
    await waitFor(() => expect(result.current.canStart).toBe(true));
    await act(() => result.current.start());
    expect(result.current.complete).toBe(true); expect(result.current.results).toHaveLength(150);
    expect(discover).toHaveBeenCalledTimes(2);
    expect(discover.mock.calls.every(([request]) => request.indexNames?.length === 150 && request.mode === 'equipment')).toBe(true);
    expect(api.assignModelLocations).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(api.assignModelLocations).mock.calls;
    expect(calls[0][2].names).toHaveLength(128); expect(calls[1][2].names).toHaveLength(22);
    expect(calls[0][2].expectedRegistryRevision).toBe('7'); expect(calls[1][2].expectedRegistryRevision).toBe('8');
    expect(calls.every(call => call[2].scan.candidates[0].matchedNames.length === call[2].names.length)).toBe(true);
    expect(pf.calculate).not.toHaveBeenCalled(); expect(pf.refreshState).toHaveBeenCalledTimes(1); expect(onChanged).toHaveBeenCalledTimes(1);
    expect(localStorage.length).toBe(0);
  });
  it('retains an unknown exact POST and retries only that same command when explicitly requested', async () => {
    const { pf, discover } = setup();
    vi.mocked(api.assignModelLocations).mockRejectedValueOnce(new api.ModelLocationMatchApiError('DATABASE_BUSY', 503, 'unknown', 'Busy'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); await act(() => result.current.start());
    const body = vi.mocked(api.assignModelLocations).mock.calls[0][2];
    expect(result.current.pending?.command).toEqual(body); expect(result.current.canStart).toBe(false); expect(localStorage.length).toBe(1);
    expect(api.assignModelLocations).toHaveBeenCalledTimes(1);
    await act(() => result.current.retry());
    expect(vi.mocked(api.assignModelLocations).mock.calls[1][2]).toEqual(body);
    expect(discover).toHaveBeenCalledTimes(1); expect(api.fetchModelLocationMatchContext).not.toHaveBeenCalled();
    expect(result.current.pending).toBeNull(); expect(localStorage.length).toBe(0); expect(pf.calculate).not.toHaveBeenCalled();
  });
  it('reuses the exact persisted location assignment before automatic calculation', async () => {
    const { pf, discover } = setup();
    const signal = new AbortController().signal;
    vi.mocked(api.assignModelLocations).mockRejectedValueOnce(new api.ModelLocationMatchApiError('LOST_ACK', null, 'unknown', 'Lost acknowledgement'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await act(async () => { await expect(result.current.beforeCalculation(signal)).resolves.toBe(false); });
    const body = result.current.pending!.command;
    await act(async () => { await expect(result.current.beforeCalculation(signal)).resolves.toBe(true); });
    expect(vi.mocked(api.assignModelLocations).mock.calls.map(call => call[2])).toEqual([body, body]);
    expect(discover).toHaveBeenCalledOnce(); expect(pf.calculate).not.toHaveBeenCalled(); expect(result.current.complete).toBe(true);
  });
  it('restores a pending assignment after remount, reconciles it, then continues with a fresh complete scan', async () => {
    const { pf, discover } = setup();
    vi.mocked(api.assignModelLocations).mockRejectedValueOnce(new api.ModelLocationMatchApiError('LOST_ACK', null, 'unknown', 'Lost acknowledgement'));
    const a = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(a.result.current.canStart).toBe(true)); await act(() => a.result.current.start());
    const id = a.result.current.pending!.command.idempotencyKey; a.unmount();
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context: { ...modelMatchContext(), registryRevision: '8' }, results: [], counts: modelLocationMatchCounts([]), complete: false });
    const b = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(b.result.current.pending?.command.idempotencyKey).toBe(id));
    await act(() => b.result.current.retry()); expect(discover).toHaveBeenCalledTimes(2); expect(b.result.current.pending).toBeNull();
    expect(b.result.current.complete).toBe(true); expect(b.result.current.results).toHaveLength(1);
  });
  it('resumes page six and all remaining pages with cumulative counts after an uncertain 640-name prefix', async () => {
    const names = Array.from({ length: 1478 }, (_, i) => `TAG-${i}`), { pf, discover } = setup(names);
    let calls = 0, revision = 7;
    vi.mocked(api.assignModelLocations).mockImplementation(async (_project, _token, body) => {
      if (++calls === 6) throw new api.ModelLocationMatchApiError('REQUEST_TIMEOUT', null, 'unknown', 'The matching request timed out.');
      return modelMatchReceipt(body, String(++revision));
    });
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); await act(() => result.current.start());
    expect(result.current.results).toHaveLength(640); expect(result.current.totalNames).toBe(1478); expect(result.current.canStart).toBe(false);
    expect(result.current.error).toContain('REQUEST_TIMEOUT');
    const pending = result.current.pending!.command, scanReads = discover.mock.calls.length;
    expect(pending.names).toEqual(names.slice(640, 768)); expect(pending.expectedRegistryRevision).toBe('12');
    await act(() => result.current.retry());
    expect(vi.mocked(api.assignModelLocations).mock.calls[6][2]).toEqual(pending);
    expect(discover).toHaveBeenCalledTimes(scanReads); expect(api.fetchModelLocationMatchContext).not.toHaveBeenCalled();
    expect(result.current.complete).toBe(true); expect(result.current.results.map(r => r.name)).toEqual(names);
    expect(result.current.results).toHaveLength(1478); expect(result.current.pending).toBeNull(); expect(localStorage.length).toBe(0);
    expect(pf.refreshState).toHaveBeenCalledTimes(1); expect(pf.calculate).not.toHaveBeenCalled();
  }, 10_000);
  it('after remount reconciles page six, reads the current registry and completes all1478 names from a fresh scan', async () => {
    const names = Array.from({ length: 1478 }, (_, i) => `TAG-${i}`), { pf, discover, context } = setup(names);
    let calls = 0, revision = 7;
    vi.mocked(api.assignModelLocations).mockImplementation(async (_project, _token, body) => {
      if (++calls === 6) throw new api.ModelLocationMatchApiError('REQUEST_TIMEOUT', null, 'unknown', 'Lost acknowledgement.');
      return modelMatchReceipt(body, String(++revision));
    });
    const first = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(first.result.current.canStart).toBe(true)); await act(() => first.result.current.start());
    const pending = first.result.current.pending!.command, firstScanReads = discover.mock.calls.length;
    expect(first.result.current.results).toHaveLength(640); first.unmount();
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context: { ...context, registryRevision: '13' }, results: [], counts: modelLocationMatchCounts([]), complete: false });
    const second = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(second.result.current.pending).not.toBeNull()); await act(() => second.result.current.retry());
    const sent = vi.mocked(api.assignModelLocations).mock.calls;
    expect(sent[6][2]).toEqual(pending); expect(sent[7][2].expectedRegistryRevision).toBe('13'); expect(sent[7][2].names).toEqual(names.slice(0, 128));
    expect(api.fetchModelLocationMatchContext).not.toHaveBeenCalled(); expect(discover).toHaveBeenCalledTimes(firstScanReads * 2);
    expect(second.result.current.complete).toBe(true); expect(second.result.current.results.map(item => item.name)).toEqual(names);
    expect(second.result.current.results).toHaveLength(1478); expect(second.result.current.totalNames).toBe(1478);
    expect(second.result.current.pending).toBeNull(); expect(localStorage.length).toBe(0); expect(pf.calculate).not.toHaveBeenCalled();
  }, 10_000);
  it('retries a busy page with the identical saved key before advancing to its remaining names', async () => {
    const { pf, discover } = setup(Array.from({ length: 150 }, (_, i) => `TAG-${i}`));
    vi.mocked(api.assignModelLocations).mockRejectedValueOnce(new api.ModelLocationMatchApiError('PREFLIGHT_DATABASE_BUSY', 503, 'unknown', 'The project is temporarily busy.'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); await act(() => result.current.start());
    const sent = vi.mocked(api.assignModelLocations).mock.calls;
    expect(sent).toHaveLength(3); expect(sent[1][2]).toEqual(sent[0][2]);
    expect(sent[2][2].idempotencyKey).not.toBe(sent[0][2].idempotencyKey); expect(sent[2][2].names).toHaveLength(22);
    expect(discover).toHaveBeenCalledTimes(2); expect(result.current.results).toHaveLength(150); expect(result.current.complete).toBe(true);
  });
  it('stops after two extra busy replays and preserves the exact page with its real error code', async () => {
    const { pf } = setup();
    vi.mocked(api.assignModelLocations).mockRejectedValue(new api.ModelLocationMatchApiError('WORKFLOW_DATABASE_BUSY', 503, 'unknown', 'The project is temporarily busy.'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); await act(() => result.current.start());
    expect(api.assignModelLocations).toHaveBeenCalledTimes(3);
    const pending = result.current.pending!.command;
    for (const call of vi.mocked(api.assignModelLocations).mock.calls) expect(call[2]).toEqual(pending);
    expect(result.current.results).toHaveLength(0); expect(result.current.error).toContain('WORKFLOW_DATABASE_BUSY; HTTP 503');
    expect(result.current.progress).toContain('Retrying the same saved assignment 2 of 2'); expect(localStorage.length).toBe(1);
    vi.mocked(api.assignModelLocations).mockResolvedValueOnce(modelMatchReceipt(pending));
    await act(() => result.current.retry()); expect(result.current.pending).toBeNull(); expect(result.current.complete).toBe(true);
  }, 10_000);
  it('cancels a busy backoff without another POST and retains the pending command', async () => {
    const { pf } = setup();
    vi.mocked(api.assignModelLocations).mockRejectedValueOnce(new api.ModelLocationMatchApiError('ENDPOINT_DATABASE_BUSY', 503, 'unknown', 'Busy.'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); let work!: Promise<void>;
    act(() => { work = result.current.start(); }); await waitFor(() => expect(result.current.progress).toContain('ENDPOINT_DATABASE_BUSY'));
    act(() => result.current.cancel()); await act(() => work);
    expect(api.assignModelLocations).toHaveBeenCalledTimes(1); expect(result.current.pending).not.toBeNull(); expect(result.current.error).toContain('AbortError');
  });
  it('does not retire an uncertain busy attempt after a later ordinary refusal', async () => {
    const { pf } = setup();
    vi.mocked(api.assignModelLocations)
      .mockRejectedValueOnce(new api.ModelLocationMatchApiError('ENDPOINT_DATABASE_BUSY', 503, 'unknown', 'Busy.'))
      .mockRejectedValueOnce(new api.ModelLocationMatchApiError('MODEL_LOCATION_MATCH_BODY_LIMIT', 413, 'refused', 'Too large.'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); await act(() => result.current.start());
    const calls = vi.mocked(api.assignModelLocations).mock.calls;
    expect(calls).toHaveLength(2); expect(calls[1][2]).toEqual(calls[0][2]);
    expect(result.current.pending?.command).toEqual(calls[0][2]); expect(localStorage.length).toBe(1);
    expect(result.current.error).toContain('MODEL_LOCATION_MATCH_BODY_LIMIT; HTTP 413');
  });
  it.each(['account', 'model'] as const)('stops after a %s change during an unconfirmed page and retains its exact saved command', async kind => {
    const names = Array.from({ length: 300 }, (_, i) => `TAG-${i}`), { pf } = setup(names), onChanged = vi.fn();
    let finish!: (receipt: ReturnType<typeof modelMatchReceipt>) => void;
    vi.mocked(api.assignModelLocations)
      .mockImplementationOnce(async (_project, _token, body) => modelMatchReceipt(body))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const otherAccount = '99999999-9999-4999-8999-999999999999', otherModel = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const { result, rerender } = renderHook(({ changed }) => useModelLocationMatch({
      pf: changed && kind === 'model' ? { ...pf, data: { ...pf.data!, activeModel: { ...pf.data!.activeModel, modelVersionId: otherModel } } } : pf,
      accountId: changed && kind === 'account' ? otherAccount : ids.account, active: true, onChanged,
    }), { initialProps: { changed: false } });
    await waitFor(() => expect(result.current.canStart).toBe(true)); let work!: Promise<void>;
    act(() => { work = result.current.start(); }); await waitFor(() => expect(api.assignModelLocations).toHaveBeenCalledTimes(2));
    const body = vi.mocked(api.assignModelLocations).mock.calls[1][2], persisted = localStorage.getItem(localStorage.key(0)!);
    expect(result.current.results).toHaveLength(128); rerender({ changed: true });
    await act(async () => { finish(modelMatchReceipt(body, '9')); await work; });
    expect(api.assignModelLocations).toHaveBeenCalledTimes(2); expect(localStorage.getItem(localStorage.key(0)!)).toBe(persisted);
    expect(result.current.results).toHaveLength(0); expect(onChanged).not.toHaveBeenCalled(); expect(pf.refreshState).not.toHaveBeenCalled();
    if (kind === 'model') {
      await waitFor(() => expect(result.current.pending?.command).toEqual(body));
      await act(() => result.current.retry()); expect(api.assignModelLocations).toHaveBeenCalledTimes(2);
      expect(result.current.error).toContain('another model'); expect(result.current.pending?.command).toEqual(body);
    } else await waitFor(() => expect(result.current.storageReady).toBe(true));
  });
  it('continues through ordinary job and registry state refreshes while the active model and owner are unchanged', async () => {
    const names = Array.from({ length: 150 }, (_, i) => `TAG-${i}`), { pf } = setup(names);
    let finish!: (receipt: ReturnType<typeof modelMatchReceipt>) => void;
    vi.mocked(api.assignModelLocations).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook(({ polling }) => useModelLocationMatch({ pf: { ...pf, busy: polling,
      data: { ...pf.data!, activeModel: { ...pf.data!.activeModel } }, refreshState: pf.refreshState }, accountId: ids.account, active: true }),
      { initialProps: { polling: false } });
    await waitFor(() => expect(result.current.canStart).toBe(true)); let work!: Promise<void>;
    act(() => { work = result.current.start(); }); await waitFor(() => expect(api.assignModelLocations).toHaveBeenCalledTimes(1));
    const body = vi.mocked(api.assignModelLocations).mock.calls[0][2]; rerender({ polling: true });
    await act(async () => { finish(modelMatchReceipt(body)); await work; });
    expect(api.assignModelLocations).toHaveBeenCalledTimes(2); expect(result.current.complete).toBe(true); expect(result.current.results).toHaveLength(150);
  });
  it('after reload reconciles the old page then scans the complete fresh name scope without double-counting', async () => {
    const { pf, discover } = setup();
    vi.mocked(api.assignModelLocations).mockRejectedValueOnce(new api.ModelLocationMatchApiError('LOST_ACK', null, 'unknown', 'Lost acknowledgement'));
    const first = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(first.result.current.canStart).toBe(true)); await act(() => first.result.current.start());
    const pending = first.result.current.pending!.command; first.unmount();
    vi.mocked(api.fetchModelLocationMatchSummary).mockResolvedValue({ schemaVersion: 'wfc.pf.model-location-match-summary.v1', context: { ...modelMatchContext(['CURRENT-NAME']), registryRevision: '8' }, results: [], counts: modelLocationMatchCounts([]), complete: false });
    const second = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(second.result.current.pending).not.toBeNull()); await act(() => second.result.current.retry());
    expect(vi.mocked(api.assignModelLocations).mock.calls[1][2]).toEqual(pending); expect(discover).toHaveBeenCalledTimes(2);
    expect(second.result.current.results.map(item => item.name)).toEqual(['CURRENT-NAME']); expect(second.result.current.totalNames).toBe(1);
    expect(second.result.current.complete).toBe(true); expect(second.result.current.pending).toBeNull(); expect(pf.calculate).not.toHaveBeenCalled();
  });
  it('clears a typed first-attempt refusal without resubmitting it', async () => {
    const { pf } = setup();
    vi.mocked(api.assignModelLocations).mockRejectedValueOnce(new api.ModelLocationMatchApiError('MODEL_LOCATION_MATCH_BODY_LIMIT', 413, 'refused', 'Too large.'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); await act(() => result.current.start());
    expect(result.current.pending).toBeNull(); expect(localStorage.length).toBe(0); expect(result.current.canStart).toBe(true);
    expect(api.assignModelLocations).toHaveBeenCalledTimes(1);
  });
  it('retains an earlier unknown assignment when a retry loses administrator access', async () => {
    const { pf, discover } = setup();
    vi.mocked(api.assignModelLocations)
      .mockRejectedValueOnce(new api.ModelLocationMatchApiError('LOST_ACK', null, 'unknown', 'Lost acknowledgement'))
      .mockRejectedValueOnce(new api.ModelLocationMatchApiError('UNAUTHORIZED', 401, 'refused', 'Administrator access required.'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); await act(() => result.current.start());
    const body = result.current.pending!.command; await act(() => result.current.retry());
    expect(result.current.pending?.command).toEqual(body); expect(localStorage.length).toBe(1); expect(result.current.canStart).toBe(false);
    expect(vi.mocked(api.assignModelLocations).mock.calls[1][2]).toEqual(body); expect(discover).toHaveBeenCalledTimes(1); expect(pf.refresh).toHaveBeenCalledTimes(1);
  });
  it('retires an unknown assignment only after the serialized server context check proves it was not accepted', async () => {
    const { pf } = setup();
    vi.mocked(api.assignModelLocations)
      .mockRejectedValueOnce(new api.ModelLocationMatchApiError('LOST_ACK', null, 'unknown', 'Lost acknowledgement'))
      .mockRejectedValueOnce(new api.ModelLocationMatchApiError('MODEL_LOCATION_MATCH_CONTEXT_CHANGED', 409, 'refused', 'Context changed.'));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); await act(() => result.current.start());
    const body = result.current.pending!.command; await act(() => result.current.retry());
    expect(vi.mocked(api.assignModelLocations).mock.calls[1][2]).toEqual(body);
    expect(result.current.pending).toBeNull(); expect(localStorage.length).toBe(0); expect(result.current.canStart).toBe(true);
    expect(result.current.error).toContain('before this assignment was accepted');
  });
  it('does not submit after cancellation during an SDK read', async () => {
    const { pf, discover } = setup(); let finish!: (page: PreparationDiscoveryPage) => void;
    discover.mockImplementation(request => new Promise(resolve => { finish = page => resolve({ ...page, names: request.names }); }));
    const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true)); let work!: Promise<void>;
    act(() => { work = result.current.start(); }); await waitFor(() => expect(discover).toHaveBeenCalledTimes(1));
    act(() => result.current.cancel()); await act(async () => { finish(modelMatchPage(discover.mock.calls[0][0])); await work; });
    expect(api.assignModelLocations).not.toHaveBeenCalled(); expect(result.current.pending).toBeNull(); expect(result.current.busy).toBe(false);
  });
  it('does not submit when the viewer generation changes during a scan', async () => {
    const { pf, discover } = setup(); let finish!: (page: PreparationDiscoveryPage) => void;
    discover.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook(({ generation }) => useModelLocationMatch({ pf: { ...pf, preparationViewerGeneration: generation }, accountId: ids.account, active: true }), { initialProps: { generation: 1 } });
    await waitFor(() => expect(result.current.canStart).toBe(true)); let work!: Promise<void>; act(() => { work = result.current.start(); });
    await waitFor(() => expect(discover).toHaveBeenCalledTimes(1)); rerender({ generation: 2 });
    await act(async () => { finish(modelMatchPage(discover.mock.calls[0][0])); await work; }); expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
  it('refuses a write if browser recovery storage cannot retain the exact command', async () => {
    const { pf } = setup(); const { result } = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true }));
    await waitFor(() => expect(result.current.canStart).toBe(true));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Recovery storage is unavailable'); });
    await act(() => result.current.start()); expect(api.assignModelLocations).not.toHaveBeenCalled(); expect(result.current.error).toContain('storage');
  });
});

describe('equipment and cable discovery', () => {
  it('scans each shared name once and keeps cable writes limited to endpoints', async () => {
    const { pf, context, discover } = setup(['PT', 'JB']);
    vi.mocked(equipment.readModelInventory).mockResolvedValue({
      scope: context.current, cables: [{ id: 'one', number: 1, from: 'PT', to: 'JB' }],
      groups: [{ componentId: ids.location, revision: 'v', items: [], names: ['pt', 'PT', 'Outlet'], links: [] }],
    });
    const hook = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true, includeEquipment: true }));
    await waitFor(() => expect(hook.result.current.canStart).toBe(true));
    await act(() => hook.result.current.start());
    expect(hook.result.current.error).toBeNull();
    expect(discover.mock.calls.flatMap(([r]) => r.names).sort()).toEqual(['JB','Outlet','PT']);
    expect(vi.mocked(api.assignModelLocations).mock.calls[0][2].names).toEqual(['PT','JB']);
    expect(vi.mocked(equipment.writeModelLinks).mock.calls[0][1]).toMatchObject({
      groups: [{ componentId: ids.location, objects: [{ objectId: 1 }] }],
    });
  });
  it('separates waiting cable ends when only the equipment model is ready', async () => {
    const { pf, context, discover } = setup(['PT', 'JB']);
    vi.mocked(api.fetchModelLocationMatchSummary).mockRejectedValue(
      new api.ModelLocationMatchApiError('ENDPOINT_PREPARATION_REQUIRED', 409, 'unknown', 'Prepare endpoints'));
    vi.mocked(equipment.readModelInventory).mockResolvedValue({
      scope: context.current, cables: [{ id: 'one', number: 1, from: 'PT', to: 'JB' }],
      groups: [{ componentId: ids.location, revision: 'v', items: [], names: ['PT'], links: [] }],
    });
    const hook = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true, includeEquipment: true }));
    await waitFor(() => expect(hook.result.current.canStart).toBe(true));
    await act(() => hook.result.current.start());
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.waitingNames).toEqual(['PT', 'JB']);
    expect(discover.mock.calls.flatMap(([r]) => r.names)).toEqual(['PT']);
    expect(api.assignModelLocations).not.toHaveBeenCalled();
    expect(equipment.writeModelLinks).toHaveBeenCalledOnce();
  });
  it('includes every equipment-only name above the viewer limit without cable preparation', async () => {
    const { pf, context, discover } = setup([]);
    const names = Array.from({length: 4101}, (_,i) => 'TAG-'+i);
    vi.mocked(equipment.readModelInventory).mockResolvedValue({
      scope: context.current, cables: [],
      groups: names.map(name => ({ componentId: name, revision: 'v', items: [], names: [name], links: [] })),
    });
    const hook = renderHook(() => useModelLocationMatch({ pf, accountId: ids.account, active: true, includeEquipment: true }));
    await waitFor(() => expect(hook.result.current.canStart).toBe(true));
    await act(() => hook.result.current.start());
    expect(hook.result.current.error).toBeNull();
    expect(discover.mock.calls.flatMap(([r]) => r.names)).toEqual(names);
    const saved = vi.mocked(equipment.writeModelLinks).mock.calls.flatMap(([,c]) => c.mode==='scan'?c.groups:[]);
    expect(saved.map(g=>g.componentId)).toEqual(names);
    expect(api.assignModelLocations).not.toHaveBeenCalled();
  });
});
