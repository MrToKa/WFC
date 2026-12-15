import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { getBarrierRegistry } from '@/api/pathfinderBarriers';
import { fetchCableEndpointContext, type CableEndpointContext, type CableEndpointReceipt } from '@/api/pathfinderCableEndpoints';
import { fetchPathFinderCableWorkflowDetail } from '@/api/pathfinderCableWorkflow';
import type { PathFinderCableRoutingPanelProps } from '@/components/pathfinder/PathFinderCableRoutingPanel';
import { usePathfinderLocationImpactProgress } from '@/hooks/usePathfinderLocationImpactProgress';
import { barrierCalculationFixture } from '@/test/pathfinderBarrierFixtures';
import { LocatorLocationAssignments } from './LocatorLocationAssignments';
import { useModelLocationMatch } from './hooks/useModelLocationMatch';
import type { usePathFinder } from './hooks/usePathFinder';
import type { EndpointCurrentScope } from '../../../shared/pathfinderEndpointBindings';

const { closeWindow, requestWindow, waitForSave, pointPickAbort } = vi.hoisted(() => ({
  closeWindow: vi.fn(), requestWindow: vi.fn(), waitForSave: vi.fn<() => Promise<void>>(), pointPickAbort: new AbortController(),
}));

vi.mock('@/api/pathfinderBarriers', () => ({ getBarrierRegistry: vi.fn() }));
vi.mock('@/api/pathfinderCableEndpoints', () => ({ fetchCableEndpointContext: vi.fn() }));
vi.mock('@/api/pathfinderCableWorkflow', () => ({ fetchPathFinderCableWorkflowDetail: vi.fn() }));
vi.mock('@/hooks/usePathfinderLocationImpactProgress', () => ({ usePathfinderLocationImpactProgress: vi.fn() }));
vi.mock('@/hooks/useFloatingCablePanel', () => ({
  requestFloatingCableWindow: requestWindow,
}));
vi.mock('./hooks/useModelLocationMatch', () => ({ useModelLocationMatch: vi.fn() }));
vi.mock('@/components/pathfinder/PathFinderCableRoutingPanel', () => ({
  PathFinderCableRoutingPanel: ({ access, cable, onLocationWriteChange, onHideLocation }: PathFinderCableRoutingPanelProps) => {
    const name = access.locationTarget!.name;
    return <section role="dialog" aria-label={name}>
      {cable && access.pickEndpointPoint ? <button onClick={() => void access.pickEndpointPoint?.(pointPickAbort.signal, 42)}>Pick cable entry</button> : null}
      {cable && onHideLocation ? <button onClick={() => void onHideLocation()}>Hide</button> : null}
      {cable ? <button disabled={!access.calculation} onClick={async () => {
        onLocationWriteChange?.(true);
        await waitForSave();
        await access.onSaved?.({ logicalName: name, locationImpact: { id: 'impact' } } as CableEndpointReceipt,
          access.calculation?.preferences.barrierRouting?.scope as unknown as EndpointCurrentScope, access.calculation);
        onLocationWriteChange?.(false);
      }}>Confirm Save</button> : null}
    </section>;
  },
}));

it('updates the same editor before and after saving, without waiting for recalculation', async () => {
  requestWindow.mockReturnValue({ id: 'locator-popup', blocked: false, window: { close: closeWindow } });
  const { preferences } = barrierCalculationFixture(n => `c5000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
  const { scope, expectedRegistryRevision, expectedSnapshot } = preferences.barrierRouting;
  vi.mocked(useModelLocationMatch).mockReturnValue({
    allowed: true, canStart: true, complete: true, totalNames: 2,
    owner: 'scope', storageReady: true, busy: false, phase: 'idle', summaryLoading: false,
    progress: null, error: null, notice: null, pending: null,
    start: vi.fn(), retry: vi.fn(), beforeCalculation: vi.fn(), cancel: vi.fn(),
    results: ['+HE', '+NSHV'].map(name => ({ name, status: 'missing', candidateObjectIds: [], locationId: null,
      bindingId: null, reasonCode: 'MISSING' })),
  });
  vi.mocked(usePathfinderLocationImpactProgress).mockReturnValue({ impact: null } as ReturnType<typeof usePathfinderLocationImpactProgress>);
  vi.mocked(getBarrierRegistry).mockResolvedValue({
    schemaVersion: 'wfc.pf.barrier-registry.v1', scope, registryRevision: expectedRegistryRevision,
    state: 'ready', snapshot: expectedSnapshot, selectedParents: [], reasonCodes: [],
  });
  vi.mocked(fetchPathFinderCableWorkflowDetail).mockResolvedValue({
    row: { cable: { fromLocation: '+HE', toLocation: '+NSHV' } },
  } as Awaited<ReturnType<typeof fetchPathFinderCableWorkflowDetail>>);
  const refresh = vi.fn(), pickPoint = vi.fn(), hideLocation = vi.fn();
  const pf = {
    viewerPhase: 'ready', preparationViewerGeneration: 1, refresh, pickPoint, hideLocation,
    preparationAccess: { projectId: scope.projectId, loadedProjectId: scope.projectId, token: 'token', isAdmin: true },
    data: { activeModel: scope, artifacts: [], cables: [{ id: 'cable', fromLocation: '+HE', toLocation: '+NSHV' }] },
  } as unknown as ReturnType<typeof usePathFinder>;
  const onRoutesChanged = vi.fn();
  render(<LocatorLocationAssignments pf={pf} accountId="account" active writable secondaryDistanceMeters={2}
    onRoutesChanged={onRoutesChanged} />);

  fireEvent.click(screen.getByRole('button', { name: '+HE' }));
  await screen.findByRole('button', { name: 'Confirm Save' });
  fireEvent.click(screen.getByRole('button', { name: 'Pick cable entry' }));
  expect(pickPoint).toHaveBeenCalledExactlyOnceWith({ signal: pointPickAbort.signal, sdkObjectId: 42 });
  fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
  expect(hideLocation).toHaveBeenCalledOnce();
  const first = screen.getByRole('button', { name: '+HE' });
  const next = screen.getByRole('button', { name: '+NSHV' });
  expect(next).toBeEnabled();
  fireEvent.click(next);
  expect(screen.getByRole('dialog', { name: '+NSHV' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Confirm Save' })).toBeNull();
  await screen.findByRole('button', { name: 'Confirm Save' });
  fireEvent.click(first);
  await screen.findByRole('button', { name: 'Confirm Save' });
  let resolveSave!: () => void;
  waitForSave.mockReturnValue(new Promise<void>(resolve => { resolveSave = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Confirm Save' }));
  expect(next).toBeDisabled();
  await act(async () => { resolveSave(); });
  expect(screen.getByRole('dialog', { name: '+HE' })).toBeVisible();
  expect(screen.getByText('Saved location +HE.')).toBeVisible();
  expect(refresh).toHaveBeenCalledOnce();
  expect(usePathfinderLocationImpactProgress).toHaveBeenLastCalledWith(expect.objectContaining({ active: true, impactId: 'impact' }));
  expect(onRoutesChanged).not.toHaveBeenCalled();
  expect(next).toBeEnabled();
  fireEvent.click(next);
  await screen.findByRole('button', { name: 'Confirm Save' });
  expect(screen.getByRole('dialog', { name: '+NSHV' })).toBeVisible();
  expect(requestWindow).toHaveBeenCalledOnce();
  expect(closeWindow).not.toHaveBeenCalled();
});

it('focuses the saved object group for the tag without opening the editor', async () => {
  requestWindow.mockClear();
  const { scope } = barrierCalculationFixture(n => `c5000000-0000-4000-8000-${String(n).padStart(12, '0')}`).preferences.barrierRouting;
  const locationId = 'saved-location', bindingId = 'saved-binding';
  vi.mocked(useModelLocationMatch).mockReturnValue({
    allowed: true, canStart: true, complete: true, totalNames: 1, owner: 'scope',
    storageReady: true, busy: false, phase: 'idle', summaryLoading: false, progress: null, error: null, notice: null, pending: null,
    start: vi.fn(), retry: vi.fn(), beforeCalculation: vi.fn(), cancel: vi.fn(),
    results: [{ name: '15-PT-4005', status: 'preserved', candidateObjectIds: [99], locationId, bindingId, reasonCode: null }],
  });
  vi.mocked(usePathfinderLocationImpactProgress).mockReturnValue({ impact: null } as ReturnType<typeof usePathfinderLocationImpactProgress>);
  const context = {
    logicalKey: '15-PT-4005', current: scope, location: { id: locationId }, head: { id: bindingId },
    reopenedObject: { sdkObjectId: 42, sdkObjectIds: [42, 43] },
  } as unknown as CableEndpointContext;
  vi.mocked(fetchCableEndpointContext).mockResolvedValueOnce(context)
    .mockResolvedValueOnce({ ...context, current: { ...context.current!, selectionRevision: '999' } });
  const showLocation = vi.fn().mockResolvedValue(true);
  const pf = {
    viewerPhase: 'ready', preparationViewerGeneration: 1, showLocation,
    preparationAccess: { projectId: scope.projectId, loadedProjectId: scope.projectId, token: 'token', isAdmin: true },
    data: { activeModel: scope, cables: [{ id: 'cable', fromLocation: ' 15-pt-4005 ', toLocation: null, mto: 'MV' }] },
  } as unknown as ReturnType<typeof usePathFinder>;
  render(<LocatorLocationAssignments pf={pf} accountId="account" active writable secondaryDistanceMeters={2} onRoutesChanged={vi.fn()} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '15-PT-4005' } });
  const search = screen.getByRole('button', { name: 'Search' });
  fireEvent.click(search);
  await screen.findByText('Showing 15-PT-4005 in 3D.');
  expect(fetchCableEndpointContext).toHaveBeenCalledWith(scope.projectId, 'token', 'cable', 'from', expect.any(AbortSignal));
  expect(showLocation).toHaveBeenCalledExactlyOnceWith(42, [42, 43], undefined);
  expect(requestWindow).not.toHaveBeenCalled();
  fireEvent.click(search);
  await screen.findByText('Could not show 15-PT-4005 in the current 3D model.');
  expect(showLocation).toHaveBeenCalledTimes(1);
});

it('pages through object names in the active model and previews without writing or opening an editor', async () => {
  requestWindow.mockClear();
  const start = vi.fn();
  vi.mocked(useModelLocationMatch).mockReturnValue({
    allowed: true, canStart: true, complete: true, totalNames: 0, owner: 'scope',
    storageReady: true, busy: false, phase: 'idle', summaryLoading: false, progress: null, error: null, notice: null, pending: null,
    start, retry: vi.fn(), beforeCalculation: vi.fn(), cancel: vi.fn(), results: [],
  });
  vi.mocked(usePathfinderLocationImpactProgress).mockReturnValue({ impact: null } as ReturnType<typeof usePathfinderLocationImpactProgress>);
  let resolve!: (value: unknown) => void;
  const readObjects = vi.fn()
    .mockReturnValueOnce(new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce({ cursor: 0, nextCursor: 341, query: 'Pump', objects: [{ objectId: 42, name: 'Pump A' }] })
    .mockResolvedValueOnce({ cursor: 341, nextCursor: null, query: 'Pump', objects: [{ objectId: 43, name: 'Pump B' }] });
  const showLocation = vi.fn().mockResolvedValue(true), hideLocation = vi.fn().mockResolvedValue(true);
  const pf = {
    viewerPhase: 'ready', preparationViewerGeneration: 1, readObjects, showLocation, hideLocation,
    preparationAccess: { projectId: 'project', loadedProjectId: 'project', token: 'token', isAdmin: true },
  } as unknown as ReturnType<typeof usePathFinder>;
  const view = (active: boolean, writable: boolean) => <LocatorLocationAssignments pf={pf} accountId="account"
    active={active} writable={writable} secondaryDistanceMeters={2} onRoutesChanged={vi.fn()} />;
  const mounted = render(view(true, true));
  const input = screen.getByRole('searchbox');
  fireEvent.change(input, { target: { value: 'Pipe' } });
  expect(readObjects).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Find model objects' }));
  fireEvent.change(input, { target: { value: ' Pump ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find model objects' }));
  await screen.findByText(/Pump A · ID 42/);
  await act(async () => resolve({ cursor: 0, nextCursor: null, query: 'Pipe', objects: [{ objectId: 90, name: 'Pipe' }] }));
  expect(screen.queryByText(/Pipe · ID 90/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Next objects' }));
  expect(readObjects).toHaveBeenLastCalledWith('Pump', 341);
  fireEvent.click(await screen.findByRole('button', { name: 'Show object 43 in 3D' }));
  await screen.findByText('Previewing object 43 in 3D.');
  expect(showLocation).toHaveBeenCalledExactlyOnceWith(43);
  fireEvent.click(screen.getByRole('button', { name: 'Clear 3D preview' }));
  await act(async () => {});
  expect(hideLocation).toHaveBeenCalledOnce();
  expect(screen.queryByText('Previewing object 43 in 3D.')).toBeNull();
  mounted.rerender(view(false, true));
  expect(screen.queryByRole('button', { name: 'Find model objects' })).toBeNull();
  mounted.rerender(view(true, false));
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(start).not.toHaveBeenCalled();
  expect(requestWindow).not.toHaveBeenCalled();
});
