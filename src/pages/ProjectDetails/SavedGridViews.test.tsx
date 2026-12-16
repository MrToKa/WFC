import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { useEngineeringView } from './engineeringView';
import { useGridLayout } from './EngineeringGrid';
import { SavedGridViews } from './SavedGridViews';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});
const apply = vi.fn();
function Example({
  project = 'one',
  account = 'a',
  table = 'cables',
}: {
  project?: string;
  account?: string;
  table?: 'cables' | 'trays';
}) {
  const { view, change, restoreView } = useEngineeringView(account, project, table, 20);
  const layout = useGridLayout('shared', [{ id: 'tag', label: 'Tag' }]);
  return (
    <>
      <button
        onClick={() => {
          change({
            query: 'BC',
            criteria: 'tag',
            quick: 'Protected',
            size: 50,
            sort: [{ id: 'tag', desc: true }],
            page: 2,
            selection: 'secret-row',
          });
          layout.restore({ ...layout.settings, density: 'Compact' });
        }}
      >
        Configure
      </button>
      <button
        onClick={() => {
          change({
            query: 'other',
            criteria: 'all',
            quick: 'All cables',
            size: 20,
            sort: [],
            page: 3,
            selection: 'another-row',
          });
          layout.restore({ ...layout.settings, density: 'Standard' });
        }}
      >
        Change
      </button>
      <output data-testid="settings">{JSON.stringify({ ...view, density: layout.density })}</output>
      <SavedGridViews
        key={view.scope}
        layout={layout}
        grid={{ ...view, change, restoreView, count: 200, selectedPage: 1 }}
        cable={table === 'cables' ? { columns: ['tag', 'routing'], apply } : undefined}
      />
    </>
  );
}
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
function save(filterOnly = false) {
  click('Configure');
  click('My views');
  fireEvent.change(screen.getByLabelText('View name'), { target: { value: 'My cables' } });
  if (filterOnly) fireEvent.click(screen.getByLabelText('Save filters only'));
  click(filterOnly ? 'Save filter' : 'Save view');
  click('Close');
}
it('restores a named view without persisting selected IDs or changing global preferences', () => {
  const { rerender } = render(<Example />);
  save();
  expect(JSON.stringify(localStorage)).not.toContain('secret-row');
  expect(localStorage.getItem('shared')).toBeNull();
  click('Change');
  for (const other of [{ project: 'two' }, { account: 'b' }, { table: 'trays' }] as const) {
    rerender(<Example {...other} />);
    click('My views');
    expect(screen.queryByText('My cables')).toBeNull();
    click('Close');
  }
  rerender(<Example />);
  click('My views');
  click('Apply My cables');
  expect(JSON.parse(screen.getByTestId('settings').textContent!)).toMatchObject({
    query: 'BC',
    criteria: 'tag',
    quick: 'Protected',
    size: 50,
    sort: [{ id: 'tag', desc: true }],
    page: 1,
    selection: null,
    selectionEpoch: 1,
    density: 'Compact',
  });
  expect(apply).toHaveBeenCalledWith(['tag', 'routing']);
  click('My views');
  click('Remove My cables');
  click('Confirm removal');
  expect(screen.getByText('No saved views yet.')).toBeTruthy();
});
it('applies a named filter without replacing the current layout, size or sort', () => {
  render(<Example />);
  save(true);
  click('Change');
  click('My views');
  click('Apply My cables');
  expect(JSON.parse(screen.getByTestId('settings').textContent!)).toMatchObject({
    query: 'BC',
    criteria: 'tag',
    quick: 'Protected',
    size: 20,
    sort: [],
    page: 1,
    selection: null,
    density: 'Standard',
  });
});
