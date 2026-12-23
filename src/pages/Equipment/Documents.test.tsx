import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  assignFiles,
  documentChoices,
  downloadAssigned,
  listAssignments,
} from '@/api/equipmentDocuments';
import type { EquipmentItem } from '../../../shared/equipment';
import { Documents } from './Documents';
const auth = vi.hoisted(() => ({ user: { role: 'technician', isAdmin: false }, token: 'access' }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/api/equipmentDocuments', () => ({
  assignFiles: vi.fn(),
  documentChoices: vi.fn(),
  downloadAssigned: vi.fn(),
  listAssignments: vi.fn(),
  detachFile: vi.fn(),
}));
const first = {
  id: 'a',
  category: 'panels',
  tag: 'SS',
  orderNo: '100',
  number: 1,
  version: 4,
} as EquipmentItem;
function mount(edit = false) {
  render(
    <FluentProvider theme={webLightTheme}>
      <Documents
        project="project"
        item={first}
        items={[first, { ...first, id: 'b', orderNo: '200', number: 2 }]}
        edit={edit}
      />
    </FluentProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  auth.user.role = 'technician';
  vi.mocked(listAssignments).mockResolvedValue([
    {
      id: 'link',
      source: 'Documents',
      name: 'Old.pdf',
      type: 'Manual',
      number: 1,
      current: false,
      mode: 'Fixed version',
      sheet: '2',
      revision: 'C',
      note: 'Use with care',
    },
  ]);
  vi.mocked(documentChoices).mockResolvedValue([
    { id: 'file', current: true, upload: 'current', name: 'Card.pdf', number: 2 },
    { id: 'file', current: false, upload: 'old', name: 'Previous.pdf', number: 1 },
  ]);
});
it('exposes only the assigned upload to a technician and keeps download after preview fails', async () => {
  mount();
  await screen.findByText('Old.pdf');
  expect(screen.getByText(/Newer version/)).toBeInTheDocument();
  expect(screen.getByText(/Revision C/)).toBeInTheDocument();
  expect(screen.queryByText('Assign document')).toBeNull();
  expect(screen.queryByText('Unassign')).toBeNull();
  vi.mocked(downloadAssigned).mockRejectedValue(new Error('Unavailable'));
  fireEvent.click(screen.getByText('Preview'));
  await screen.findByText('Unavailable');
  fireEvent.click(screen.getByText('Download'));
  await waitFor(() => expect(downloadAssigned).toHaveBeenCalledTimes(2));
  expect(downloadAssigned).toHaveBeenCalledWith(
    'project',
    'a',
    'link',
    'access',
    expect.any(AbortSignal),
  );
  expect(documentChoices).not.toHaveBeenCalled();
});
it('does not request document names for Basic', () => {
  auth.user.role = 'basic';
  mount();
  expect(listAssignments).not.toHaveBeenCalled();
});
it('previews the complete component and applies source-specific defaults', async () => {
  auth.user.role = 'engineer';
  mount(true);
  fireEvent.click(screen.getByText('Assign document'));
  fireEvent.click(await screen.findByLabelText('Card.pdf'));
  expect(screen.getByLabelText('Version for Card.pdf')).toHaveValue('latest');
  expect(screen.queryByLabelText('Upload to library')).toBeNull();
  fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'Files' } });
  fireEvent.click(await screen.findByLabelText('Card.pdf'));
  expect(screen.getByLabelText('Version for Card.pdf')).toHaveValue('current');
  fireEvent.change(screen.getByLabelText('Version for Card.pdf'), { target: { value: 'old' } });
  fireEvent.click(screen.getByLabelText('Entire component'));
  expect(screen.getByText(/#2 · SS · 200/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText(/Document type/), { target: { value: 'Schematic' } });
  fireEvent.click(screen.getByText('Assign 1 file to 2 items'));
  await screen.findByText('Documents assigned.');
  expect(assignFiles).toHaveBeenCalledWith(
    'project',
    expect.objectContaining({
      componentOf: 'a',
      source: 'Files',
      targets: [
        { id: 'a', version: 4 },
        { id: 'b', version: 4 },
      ],
      files: [{ id: 'file', mode: 'Fixed version', upload: 'old' }],
    }),
  );
});
