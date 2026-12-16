import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EngineeringGrid, useGridLayout } from './EngineeringGrid';
import { useEngineeringView } from './engineeringView';

const records = [
  { id: 'a', name: 'BC044', free: -1, hidden: 'secret' },
  { id: 'b', name: '=BAD\nA\tB', free: 0 },
  { id: 'c', name: 'BC046', free: 3 },
];
function Grid({ project = 'pilot', canCopy = true, page = 1 }) {
  const { view, change } = useEngineeringView('a', project, 'trays', 2);
  const layout = useGridLayout('', [
    { id: 'name', label: 'Name' },
    { id: 'free', label: 'Free' },
    { id: 'actions', label: 'Actions' },
  ]);
  return (
    <FluentProvider theme={webLightTheme}>
      <EngineeringGrid
        label="Trays"
        rows={records.slice((page - 1) * 2, page * 2)}
        layout={layout}
        allRows={records}
        canCopy={canCopy}
        readValue={(row, id) => row[id as keyof typeof row]}
        view={{ ...view, change, count: 3, selectedPage: 1, page }}
        cells={(row) => ({
          name: <td>{row.name}</td>,
          free: <td>{row.free}</td>,
          actions: (
            <td>
              <input aria-label={'Edit ' + row.id} />
            </td>
          ),
        })}
        panel={(row) => <div>Details {row.name}</div>}
      />
    </FluentProvider>
  );
}
const writeText = vi.fn().mockResolvedValue(undefined);
beforeEach(() => {
  sessionStorage.clear();
  writeText.mockClear();
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
});
afterEach(() => vi.unstubAllGlobals());
describe('Engineering grid selection', () => {
  it('distinguishes a page from all filtered results and copies visible data in order', async () => {
    const { rerender } = render(<Grid />);
    expect(screen.getByRole('cell', { name: 'BC044' })).toBeTruthy();
    fireEvent.click(screen.getByText('Select page (2)'));
    expect(screen.getByText(/Current page/)).toBeTruthy();
    fireEvent.click(screen.getByText('Copy for Excel'));
    await screen.findByText(/Copied to clipboard/);
    expect(writeText).toHaveBeenLastCalledWith("BC044\t-1\r\n'=BAD A B\t0");
    fireEvent.click(screen.getByText('Select all results (3)'));
    rerender(<Grid page={2} />);
    expect(screen.getByText(/3 rows selected/)).toBeTruthy();
    fireEvent.click(screen.getByText('Copy for Excel'));
    await screen.findByText(/Copied to clipboard/);
    expect(writeText).toHaveBeenLastCalledWith("BC044\t-1\r\n'=BAD A B\t0\r\nBC046\t3");
    rerender(<Grid project="other" />);
    expect(screen.queryByText('Copy for Excel')).toBeNull();
  });
  it('copies a cell range and leaves editing shortcuts alone', async () => {
    render(<Grid />);
    fireEvent.click(screen.getByText('-1'), { ctrlKey: true });
    fireEvent.click(screen.getByText('0'), { shiftKey: true });
    expect(screen.getByText(/2 cells selected/)).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText('Edit a'), { key: 'c', ctrlKey: true });
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByText('0'), { key: 'c', ctrlKey: true });
    await screen.findByText(/Copied to clipboard/);
    expect(writeText).toHaveBeenCalledWith('-1\r\n0');
  });
  it('offers the same commands by keyboard and right click and respects export rights', async () => {
    const { rerender } = render(<Grid />);
    fireEvent.keyDown(screen.getByText('BC044').closest('tr')!, { key: 'F10', shiftKey: true });
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy cell' }));
    expect(writeText).toHaveBeenCalledWith('BC044');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    rerender(<Grid canCopy={false} />);
    fireEvent.contextMenu(screen.getByText('BC044'));
    expect(await screen.findByRole('menuitem', { name: 'Select row' })).toBeTruthy();
    expect(screen.queryByText('Copy cell')).toBeNull();
    fireEvent.click(screen.getByText('Select row'));
    expect(screen.getByLabelText('Select row 1')).toBeChecked();
    expect(screen.queryByText('Copy for Excel')).toBeNull();
  });
});
