import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EquipmentCollisionError, equipmentCategories, type EquipmentItem } from '@/api/equipment';
import { Equipment } from './index';

const api = vi.hoisted(() => ({
  listEquipment: vi.fn(),
  getEquipment: vi.fn(),
  getEquipmentHistory: vi.fn(),
  saveEquipment: vi.fn(),
}));
vi.mock('@/api/equipment', async (original) => ({
  ...(await original<typeof import('@/api/equipment')>()),
  ...api,
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { isAdmin: false } }) }));
vi.mock('@/context/ToastContext', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
const row: EquipmentItem = {
  id: 'a',
  projectId: 'p',
  category: 'instruments',
  number: 1,
  version: 2,
  tag: '=PT01',
  orderNo: '0012',
  supplierId: 's',
  supplierName: 'ACS',
  archived: false,
};
function mount() {
  render(
    <FluentProvider theme={webLightTheme}>
      <MemoryRouter initialEntries={['/projects/p?tab=equipment&category=instruments']}>
        <Routes>
          <Route path="/projects/:projectId" element={<Equipment />} />
          <Route path="/projects/:projectId/equipment/:equipmentId" element={<Equipment />} />
        </Routes>
      </MemoryRouter>
    </FluentProvider>,
  );
}
const suppliers = [{ id: 's', name: 'ACS', active: true }];
beforeEach(() => {
  vi.resetAllMocks();
  api.listEquipment.mockImplementation(async (_projectId, { category }) => ({
    items: [{ ...row, category: category ?? 'instruments' }],
    canEdit: false,
    suppliers,
  }));
  api.getEquipment.mockResolvedValue(row);
  api.getEquipmentHistory.mockResolvedValue([
    {
      before: { ...row, orderNo: '266DRH' },
      after: row,
      version: 2,
      changedBy: 'Alex',
      changedAt: '2026-01-05',
    },
  ]);
});

describe('Equipment registry', { timeout: 20000 }, () => {
  it('supports keyboard preview in every tab without exposing editing controls to a reader', async () => {
    mount();
    for (const [index, name] of [
      'Panels',
      'Instruments',
      'Consumers',
      'Buttons',
      'Others',
    ].entries()) {
      fireEvent.click(await screen.findByRole('tab', { name }));
      const table = await screen.findByRole('table', { name });
      const tr = within(table).getByText('0012').closest('tr')!;
      fireEvent.keyDown(tr, { key: 'Enter' });
      const panel = screen.getByRole('complementary');
      expect(within(panel).getByText('=PT01')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
      expect(api.listEquipment).toHaveBeenLastCalledWith(
        'p',
        expect.objectContaining({ category: equipmentCategories[index] }),
        expect.anything(),
      );
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
      expect(tr).toHaveFocus();
    }
  });

  it('restores the search and selected row after checking an item version and change log', async () => {
    mount();
    fireEvent.change(await screen.findByLabelText('Search equipment'), {
      target: { value: '0012' },
    });
    fireEvent.click(screen.getByText('0012'));
    fireEvent.click(screen.getByText('Full details'));
    expect(await screen.findByText('Order No.: 266DRH → 0012')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Versions'), { target: { value: '2' } });
    expect(screen.getAllByText('Version 2')).toHaveLength(2);
    fireEvent.click(screen.getByText(/Back to Equipment/));
    expect(await screen.findByRole('complementary')).toBeInTheDocument();
    expect(screen.getByLabelText('Search equipment')).toHaveValue('0012');
  });
  it('requires explicit confirmation on both sides of a collision', async () => {
    api.listEquipment.mockResolvedValue({ items: [row], canEdit: true, suppliers });
    const peer = { ...row, id: 'b', number: 2, element: 'TE' };
    api.saveEquipment
      .mockRejectedValueOnce(new EquipmentCollisionError([peer]))
      .mockResolvedValueOnce(row);
    mount();
    fireEvent.click(await screen.findByText('0012'));
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.change(screen.getByLabelText('Element'), { target: { value: 'TT' } });
    fireEvent.click(screen.getByText('Save'));
    const confirm = await screen.findByText('Confirm and save');
    const checks = screen.getAllByRole('checkbox');
    fireEvent.click(checks[0]);
    expect(confirm).toBeDisabled();
    fireEvent.click(checks[1]);
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(api.saveEquipment).toHaveBeenLastCalledWith(
        'p',
        expect.objectContaining({ element: 'TT' }),
        row,
        [
          { id: null, version: null, element: 'TT', confirmed: true },
          { id: 'b', version: 2, element: 'TE', confirmed: true },
        ],
      ),
    );
  });
});
