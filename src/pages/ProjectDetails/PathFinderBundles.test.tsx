import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { PathFinderBundles } from './PathFinderBundles';
import type { usePathFinder } from './hooks/usePathFinder';
import { bundleSegments } from '@/viewer/bundleGeometry';
import { fetchCableEndpointContext } from '@/api/pathfinderCableEndpoints';
import { fetchHistoricalSavedPath } from '@/api/pathfinderCableWorkflow';

vi.mock('@/api/pathfinderCableEndpoints', () => ({ fetchCableEndpointContext: vi.fn() }));
vi.mock('@/api/pathfinderCableWorkflow', () => ({ fetchHistoricalSavedPath: vi.fn() }));

describe('Bundles lookup', () => {
  it('unions reversed and differently subdivided segments while retaining parallel and disjoint sections', () => {
    expect(bundleSegments([
      { cableId: 'A', lines: [[[0,0,0],[4,0,0],[8,0,0]], [[0,1,0],[8,1,0]]] },
      { cableId: 'B', lines: [[[6,0,0],[1,0,0]], [[10,0,0],[11,0,0]]] },
    ])).toEqual({ points: [[0,0,0],[1,0,0],[1,0,0],[6,0,0],[6,0,0],[8,0,0],[10,0,0],[11,0,0],[0,1,0],[8,1,0]],
      cableIds: [['A'], ['A','B'], ['A'], ['B'], ['A']] });
  });

  it('combines recorded and manual routes for From and To, includes equipment, and counts a loop only once', async () => {
    const activeModel = { modelVersionId: 'v', contentFingerprint: 'hash', selectionRevision: '1' };
    const equipment = ['BOARD','A','B'];
    const locations = equipment.map((name,i) => ({ id: name, name, binding: { status: 'confirmed', modelVersionId: 'v',
      point: [i,0,0], objectId: 'dbid:' + (i + 1) } }));
    const cables = [['BOARD','A','/T1'],['B','BOARD','/T2'],['BOARD','BOARD',null]].map(([fromLocation,toLocation,routing],i) =>
      ({ id: String(i), tag: 'Cable ' + i, cableWriteRevision: '1', fromLocation, toLocation, routing, designLength: i === 0 ? '3' : null,
        fromMatch: { status: 'matched', locationId: fromLocation }, toMatch: { status: 'matched', locationId: toLocation } }));
    const data = { projectId: 'p', activeModel, cables, locations, artifacts: [{ id: 'a', snapshotSha256: 'snap' }] };
    vi.mocked(fetchCableEndpointContext).mockImplementation(async (_project,_token,_id,end) =>
      ({ end, cableWriteRevision: '1' } as Awaited<ReturnType<typeof fetchCableEndpointContext>>));
    vi.mocked(fetchHistoricalSavedPath).mockResolvedValue({ cableWriteRevision: '1', routing: '/T1', designLength: '3',
      current: { ...activeModel, artifactId: 'a', projectionSha256: 'snap' }, objectIds: ['dbid:11'], points: [[0,0,0],[0,3,0],[1,0,0]] } as NonNullable<Awaited<ReturnType<typeof fetchHistoricalSavedPath>>>);
    const showPath = vi.fn(async (_path: unknown, _pick?: (index: number | null) => void) => 'displayed'), clear = vi.fn();
    const readRouteGeometry = vi.fn(async () => ({ lines: [[[2,0,0],[0,3,0],[0,0,0]]], objectIds: [12], complete: true }));
    const pf = { data, viewerPhase: 'ready', refreshState: async () => data, showPath, readRouteGeometry } as unknown as ReturnType<typeof usePathFinder>;
    const busyChange = vi.fn(), openCable = vi.fn(() => true);
    function Panel() {
      const [owned,setOwned] = useState(false);
      return <PathFinderBundles pf={pf} token="test" displayOwned={owned} onBusyChange={busyChange} onOpenCable={openCable}
        claimViewer={() => { setOwned(true); return () => true; }} onClear={() => { clear(); setOwned(false); }} />;
    }
    render(<Panel />);
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['Select a location','BOARD (3)','A (1)','B (1)']);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'BOARD' } });
    expect(within(screen.getByRole('list', { name: 'Cables for selected location' })).getAllByRole('listitem')).toHaveLength(3);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'B' } });
    expect(within(screen.getByRole('list', { name: 'Cables for selected location' })).getAllByRole('listitem')).toHaveLength(1);
    fireEvent.click(within(screen.getByRole('list', { name: 'Cables for selected location' })).getByRole('button', { name: 'Cable 1' }));
    expect(openCable).toHaveBeenCalledWith(cables[1]);
    expect(showPath).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'BOARD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show bundle' }));
    await waitFor(() => expect(showPath).toHaveBeenCalledOnce());
    expect(readRouteGeometry).toHaveBeenCalledWith('/T2','1',{ from: [2,0,0], to: [0,0,0] });
    expect(showPath).toHaveBeenCalledWith(expect.objectContaining({ segmentPairs: true, objectIds: expect.arrayContaining([1,2,3,11,12]),
      routeNames: ['T1','T2'], points: expect.any(Array) }), expect.any(Function));
    act(() => showPath.mock.calls[0][1]?.(0));
    expect(screen.getByRole('heading', { name: 'Cables on selected segment (2)' })).toBeVisible();
    expect(within(screen.getByRole('list', { name: 'Cables on selected segment' })).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByRole('status')).toHaveTextContent('2 complete · 0 partial · 1 without drawable geometry');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });
    vi.mocked(fetchCableEndpointContext).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Show full network' }));
    await waitFor(() => expect(showPath).toHaveBeenCalledTimes(2));
    expect(fetchCableEndpointContext).toHaveBeenCalledTimes(4);
    expect(screen.getByRole('status')).toHaveTextContent('Full network');
    act(() => showPath.mock.calls[1][1]?.(0));
    expect(screen.getByRole('heading', { name: 'Cables on selected segment (2)' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Hide bundle' })).toBeDisabled();
    const hideNetwork = screen.getByRole('button', { name: 'Hide full network' });
    expect(hideNetwork).toBeEnabled();
    clear.mockClear();
    fireEvent.click(hideNetwork);
    expect(clear).toHaveBeenCalledOnce();
    expect(hideNetwork).toBeDisabled();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Cables on selected segment' })).toBeNull();
  });
});
