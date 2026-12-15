import { afterEach, describe, it, expect } from 'vitest';
import { act, renderHook, render, screen, fireEvent, cleanup } from '@testing-library/react';
import { capacity, matchesCable, orderBy, pageOf, useEngineeringView, overviewFilter } from './engineeringView';
import { EngineeringGrid, useGridLayout } from './EngineeringGrid';
import type { Cable, Tray } from '@/api/client';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});
describe('Saved table views', () => {
  it('uses the overview filters independently and rejects metrics from other lists', () => {
    const cable = { routing: 'T', fromLocation: 'A', toLocation: null } as Cable;
    for (const key of ['routed', 'review', 'missing', 'protected', 'all']) {
      expect(matchesCable(cable, overviewFilter('cable-list', key)!.quick!)).toBe(true);
    }
    expect(matchesCable({ ...cable, routing: ' - ' }, 'Unrouted')).toBe(true);
    expect(overviewFilter('trays', 'below')).toMatchObject({ quick: 'Below reserve', selection: null });
    expect(overviewFilter('trays', 'over')).toMatchObject({ quick: 'Over capacity' });
    expect(overviewFilter('trays', 'review')).toBeNull();
    expect(overviewFilter('cable-list', '__proto__')).toBeNull();
  });
  it('restores by user and project, including the selected stable ID', () => {
    const { result, rerender, unmount } = renderHook(
      ({ account, project }) => useEngineeringView(account, project, 'cables', 20),
      { initialProps: { account: 'a', project: '1' } },
    );
    act(() =>
      result.current.change({
        page: 3,
        query: 'BC',
        quick: 'Protected',
        selection: 'c42',
        sort: [{ id: 'tag', desc: true }],
      }),
    );
    rerender({ account: 'b', project: '1' });
    expect(result.current.view.query).toBe('');
    rerender({ account: 'a', project: '2' });
    expect(result.current.view.page).toBe(1);
    unmount();
    const restored = renderHook(() => useEngineeringView('a', '1', 'cables', 20));
    expect(restored.result.current.view).toMatchObject({
      page: 3,
      query: 'BC',
      selection: 'c42',
      quick: 'Protected',
      sort: [{ id: 'tag', desc: true }],
    });
  });
  it('sorts all results before paging with nulls last and a stable tie breaker', () => {
    const rows = [
      { id: 'x', tag: 'B10', n: 3 },
      { id: 'y', tag: 'B2', n: null },
      { id: 'b', tag: 'B2', n: 2 },
      { id: 'a', tag: 'B2', n: 2 },
      { id: 'z', tag: 'B2', n: 3 },
    ];
    const result = orderBy(rows, [
      { id: 'tag', desc: false },
      { id: 'n', desc: true },
    ]);
    expect(result.map((r) => r.id)).toEqual(['z', 'a', 'b', 'y', 'x']);
    expect(pageOf(result, 'b', 2)).toBe(2);
    expect(pageOf(result, 'missing', 2)).toBe(0);
    expect(rows[0].id).toBe('x');
  });
  it('preserves independent manual and protected flags and detects missing locations', () => {
    const cable = {
      routing: null,
      fromLocation: 'LS',
      toLocation: ' ',
      routingControl: { manualRouting: '/A', manualProtected: false, executionLocked: false },
    } as Cable;
    expect(matchesCable(cable, 'Manual')).toBe(true);
    expect(matchesCable(cable, 'Protected')).toBe(false);
    expect(matchesCable(cable, 'Missing locations')).toBe(true);
    expect(matchesCable(cable, 'Unrouted')).toBe(true);
    expect(matchesCable({ ...cable, remarks: 'Reference #18.' }, 'With obstacles')).toBe(false);
    expect(
      matchesCable(
        { ...cable, remarks: '[PathFinder obstacles] Crosses obstacle #18.' },
        'With obstacles',
      ),
    ).toBe(true);
  });
  it('opens and closes the inspector by keyboard and restores the scroll position', () => {
    function Example() {
      const { view, change } = useEngineeringView('a', '1', 'trays', 20);
      const layout = useGridLayout('test', [
        { id: 'name', label: 'Name' },
        { id: 'type', label: 'Type' },
      ]);
      return (
        <EngineeringGrid
          label="Trays"
          rows={[{ id: 'a' }]}
          layout={layout}
          view={{ ...view, change, count: 1, selectedPage: 1 }}
          cells={() => ({ name: <td>A1</td>, type: <td>T</td> })}
          panel={() => <p>Selected tray</p>}
        />
      );
    }
    const { unmount } = render(<Example />);
    fireEvent.click(screen.getByText('Name'));
    fireEvent.click(screen.getByText('Type'), { shiftKey: true });
    expect(screen.getByText('↑2')).toBeTruthy();
    fireEvent.keyDown(screen.getByText('A1').closest('tr')!, { key: 'Enter' });
    const scroller = screen.getByRole('table').parentElement!;
    scroller.scrollTop = 122;
    fireEvent.scroll(scroller);
    unmount();
    render(<Example />);
    expect(screen.getByRole('table').parentElement!.scrollTop).toBe(122);
    fireEvent.keyDown(screen.getByText('Selected tray'), { key: 'Escape' });
    expect(screen.queryByText('Selected tray')).toBeNull();
  });
});
describe('Width status', () => {
  const tray = { widthMm: 600, heightMm: 100 } as Tray;
  it('keeps clamp overflow separate from occupancy and target reduction', () => {
    expect(capacity(tray, -5, { occupiedWidthMm: 480, freeWidthMm: -30 }, 20, 45)).toMatchObject({
      status: 'Over capacity',
      free: -30,
      deficit: 30,
      reduction: 150,
      occupied: 480,
    });
  });
  it('classifies boundaries and distinguishes unknowns from zero', () => {
    expect(capacity(tray, 0, null, null, null).status).toBe('No target');
    expect(capacity(tray, null, null, 20, 45).status).toBe('Not verified');
    expect(capacity({ ...tray, widthMm: 0 }, 0, null, 20, 45).status).toBe('No data');
    expect(capacity(tray, 10, null, 20, 45)).toMatchObject({
      status: 'Below reserve',
      reduction: 60,
      deficit: 0,
    });
    for (const p of [20, 45]) expect(capacity(tray, p, null, 20, 45).status).toBe('Within target');
    expect(capacity(tray, 46, null, 20, 45).status).toBe('Above target');
  });
});
