import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EquipmentCollisionError, equipmentCategories, type EquipmentItem } from '@/api/equipment';
import { Equipment } from './index';

const api = vi.hoisted(() => ({
  listEquipment: vi.fn(),
  listRevisions: vi.fn(),
  readRevision: vi.fn(),
  getEquipment: vi.fn(),
  getEquipmentHistory: vi.fn(),
  saveEquipment: vi.fn(),
  saveAssembly: vi.fn(),
  assignRack: vi.fn(),
  saveColumns: vi.fn(),
  importWorkbook: vi.fn(),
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
  it('shows a clickable Process counter for instruments with one connection', async () => {
    const point = { id: 'point-a', code: 'P1', installedBy: 'Us' as const };
    const installed: EquipmentItem = {
      ...row,
      process: { status: 'required', points: [{ ...point, installedDate: '2026-01-05' }] },
    };
    const pending: EquipmentItem = {
      ...row,
      id: 'b',
      number: 2,
      tag: 'TT02',
      process: { status: 'required', points: [{ ...point, id: 'point-b' }] },
    };
    api.listEquipment.mockResolvedValue({ items: [installed, pending], canEdit: true, suppliers });
    api.getEquipment.mockResolvedValue(pending);

    mount();

    expect(await screen.findByRole('button', { name: '1/1' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '0/1' }));
    expect(await screen.findByText('Edit TT02')).toBeInTheDocument();
  });

  it('keeps checked rows during rapid previews and ignores a late response from another project', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.listEquipment.mockImplementation(async (projectId: string) => {
      if (projectId === 'q') await pending;
      return {
        items:
          projectId === 'p'
            ? [row, { ...row, id: 'b', number: 2, tag: 'TT02' }]
            : [{ ...row, projectId, tag: projectId + '-only' }],
        canEdit: true,
        suppliers,
      };
    });
    render(
      <FluentProvider theme={webLightTheme}>
        <MemoryRouter initialEntries={['/projects/p?category=instruments']}>
          <Link to="/projects/q?category=instruments">Project Q</Link>
          <Link to="/projects/r?category=instruments">Project R</Link>
          <Routes>
            <Route path="/projects/:projectId" element={<Equipment />} />
          </Routes>
        </MemoryRouter>
      </FluentProvider>,
    );
    fireEvent.click(await screen.findByLabelText('Select #1'));
    fireEvent.click(screen.getByLabelText('Select #2'));
    const table = within(screen.getByRole('table', { name: 'Instruments' }));
    for (const tag of ['=PT01', 'TT02', '=PT01']) {
      fireEvent.click(table.getByText(tag).closest('tr')!);
      expect(within(screen.getByRole('complementary')).getByText(tag)).toBeInTheDocument();
    }
    fireEvent.click(screen.getByLabelText('Close preview'));
    expect(screen.getByLabelText('Select #1')).toBeChecked();
    expect(screen.getByLabelText('Select #2')).toBeChecked();
    fireEvent.click(screen.getByText('Project Q'));
    expect(api.listEquipment.mock.calls.at(-1)?.[0]).toBe('q');
    fireEvent.click(screen.getByText('Project R'));
    await screen.findByText('r-only');
    await act(async () => {
      finish();
      await pending;
    });
    expect(screen.getByText('r-only')).toBeInTheDocument();
    expect(screen.queryByText('q-only')).toBeNull();
    expect(screen.getByLabelText('Select #1')).not.toBeChecked();
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('compares by equipment and client field IDs and opens read-only historical values', async () => {
    api.listRevisions.mockResolvedValue(
      ['05', '04'].map((code) => ({
        id: code,
        code,
        actor: 'Alex',
        date: '2026-05-01',
        at: '2026-05-01',
      })),
    );
    api.readRevision.mockImplementation(async (_project, _category, id) => ({
      config: {
        fields: [{ id: 'unit', active: true, name: id === '04' ? 'Area code' : 'Unit code' }],
      },
      items: [
        {
          ...row,
          version: id === '04' ? 1 : 2,
          orderNo: id === '04' ? '266DRH' : '266DRH-001',
          mountedOnTag: id === '04' ? 'IR01' : 'IR02',
          clientValues: { unit: '0005' },
        },
      ],
      archived: [],
    }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'List revisions' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText(/Changed 1 · Added 0/)).toBeInTheDocument();
    expect(dialog.getByText('Renamed column · Area code → Unit code')).toBeInTheDocument();
    fireEvent.click(dialog.getByRole('button', { name: /v1 → v2/ }));
    expect(dialog.getByText('Area code · 0005')).toBeInTheDocument();
    expect(dialog.getByText('Unit code · 0005')).toBeInTheDocument();
    expect(dialog.queryByText('New revision')).toBeNull();
    expect(dialog.queryByText('Export revision')).toBeNull();
  });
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
    const checks = within(screen.getByRole('dialog')).getAllByRole('checkbox', { name: /Confirm/ });
    expect(checks).toHaveLength(2);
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

  it('previews both selected elements as one unit and submits the reviewed versions', async () => {
    const te = { ...row, installedBy: 'Us', element: 'TE' };
    const tt = { ...te, id: 'b', number: 2, element: 'TT' };
    api.listEquipment.mockResolvedValue({ items: [te, tt], canEdit: true, suppliers });
    mount();
    fireEvent.click(await screen.findByLabelText('Select #1'));
    fireEvent.click(screen.getByLabelText('Select #2'));
    fireEvent.click(screen.getByText('Assembly (2)'));
    fireEvent.change(screen.getByLabelText('Assembly code'), { target: { value: 'ASM-01' } });
    expect(screen.getByText(/0\/2 → 0\/1/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Confirm membership'));
    await waitFor(() =>
      expect(api.saveAssembly).toHaveBeenCalledWith(
        'p',
        expect.objectContaining({
          members: ['a', 'b'],
          reviewed: [
            { id: 'a', version: 2 },
            { id: 'b', version: 2 },
          ],
        }),
      ),
    );
  });
  it('assigns HP to Us on an externally installed instrument', async () => {
    api.listEquipment.mockResolvedValue({
      items: [{ ...row, installedBy: 'Others' }],
      canEdit: true,
      suppliers,
    });
    api.saveEquipment.mockResolvedValue(row);
    mount();
    fireEvent.click(await screen.findByText('0012'));
    fireEvent.click(screen.getByText('Edit'));
    fireEvent.click(screen.getByText('Differential pressure'));
    fireEvent.change(screen.getByLabelText(/HP · Installed by/), { target: { value: '2JCP' } });
    fireEvent.change(screen.getByLabelText('HP · Installed date'), {
      target: { value: '2026-04-30' },
    });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() =>
      expect(api.saveEquipment.mock.calls[0][1]).toMatchObject({
        installedBy: 'Others',
        process: {
          points: [
            { code: 'HP', installedBy: '2JCP', installedDate: '2026-04-30' },
            { code: 'LP', installedBy: 'Others' },
          ],
        },
      }),
    );
  });
});
const rack: EquipmentItem = {
  ...row,
  category: 'others',
  tag: 'IR01',
  id: 'rack',
  equipmentType: 'Instrument Rack',
};
const instruments: EquipmentItem[] = ['PT-101', 'PT-102', 'TT-103', 'TT-104', 'PDT-105'].map(
  (tag, n) => ({
    ...row,
    id: tag,
    tag,
    number: n + 12,
    mountedOnId: rack.id,
    mountedOnTag: rack.tag,
    installedDate: n === 4 ? undefined : '2026-05-12',
    installedBy: n === 2 ? 'Others' : 'Us',
    assemblyId: n < 2 ? 'assembly' : undefined,
  }),
);
function directory(items: EquipmentItem[], canEdit = false) {
  api.listEquipment.mockImplementation(async (_projectId, { category }) => ({
    items: items.filter((i) => !category || i.category === category),
    directory: items,
    canEdit,
    suppliers,
  }));
  api.getEquipment.mockImplementation(async (_projectId, id) => items.find((i) => i.id === id));
}
it('keeps the physical rack total across filters, including external work and assembly members', async () => {
  directory([
    rack,
    ...instruments,
    { ...row, assemblyId: 'assembly' },
    { ...row, id: 'panel', category: 'panels', mountedOnId: rack.id },
    { ...instruments[0], id: 'archived', archived: true },
  ]);
  mount();
  fireEvent.click(await screen.findByRole('tab', { name: 'Others' }));
  fireEvent.click((await screen.findByText('IR01')).closest('tr')!);
  const summary = 'Instruments · 4/5 installed (80%) · 1 remaining';
  fireEvent.click(await screen.findByText(summary));
  const table = await screen.findByRole('table', { name: 'Rack instruments' });
  expect(within(table).getAllByRole('link')).toHaveLength(5);
  expect(within(table).getByText('Others')).toBeInTheDocument();
  expect(screen.queryByText('Assign instruments')).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Not installed only'));
  expect(within(table).getAllByRole('link')).toHaveLength(1);
  expect(screen.getByText(summary)).toBeInTheDocument();
  fireEvent.click(within(table).getByText('PDT-105'));
  expect(await screen.findByRole('link', { name: 'IR01' })).toHaveAttribute(
    'href',
    '/projects/p/equipment/rack',
  );
}, 20000);
it('reviews dates before assigning a batch to an empty rack', async () => {
  directory(
    [rack, { ...row, tag: 'PT01', installedDate: '2026-05-12' }, { ...row, id: 'b', tag: 'PT02' }],
    true,
  );
  mount();
  fireEvent.click(await screen.findByRole('tab', { name: 'Others' }));
  fireEvent.click((await screen.findByText('IR01')).closest('tr')!);
  fireEvent.click(screen.getByText('Instruments · No instruments assigned'));
  fireEvent.click(await screen.findByText('Assign instruments'));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('checkbox', { name: /Assign PT01/ }));
  fireEvent.click(dialog.getByRole('checkbox', { name: /Assign PT02/ }));
  const confirm = dialog.getByText('Confirm changes (2)');
  expect(confirm).toBeDisabled();
  fireEvent.change(dialog.getByRole('combobox'), { target: { value: 'keep' } });
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(api.assignRack).toHaveBeenCalledWith('p', {
      rackId: 'rack',
      version: 2,
      changes: [
        { id: 'a', version: 2, attach: true, decision: 'keep', installedDate: '2026-05-12' },
        { id: 'b', version: 2, attach: true },
      ],
    }),
  );
}, 20000);
it('filters by support ID and requires an explicit date decision on detach', async () => {
  directory([rack, instruments[0], row], true);
  api.saveEquipment.mockResolvedValue(row);
  mount();
  fireEvent.change(await screen.findByLabelText('Filter by support'), {
    target: { value: rack.id },
  });
  expect(screen.queryByText(row.tag)).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('PT-101').closest('tr')!);
  fireEvent.click(screen.getByText('Edit'));
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Mounted on'), { target: { value: '' } });
  expect(dialog.getByText('Save')).toBeDisabled();
  fireEvent.change(dialog.getByRole('combobox', { name: /PT-101 · Installed date/ }), {
    target: { value: 'clear' },
  });
  fireEvent.click(dialog.getByText('Save'));
  await waitFor(() =>
    expect(api.saveEquipment.mock.calls[0][1]).toMatchObject({
      mountedOnId: null,
      mountDecision: 'clear',
      installedDate: null,
    }),
  );
}, 20000);
it('sets project client columns and displays stored text in the grid, edit form and details', async () => {
  const field = { id: 'cid', name: 'Client ID', type: 'text', active: true };
  const item = { ...row, clientValues: { cid: '00120' } };
  api.listEquipment.mockResolvedValue({
    items: [item],
    suppliers,
    canEdit: true,
    config: { version: 3, fields: [field], counts: { cid: 1 } },
  });
  api.getEquipment.mockResolvedValue(item);
  mount();
  fireEvent.click(await screen.findByText('Manage client columns'));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText('1 value')).toBeInTheDocument();
  fireEvent.change(dialog.getByLabelText('Column 1'), { target: { value: 'Unit code' } });
  fireEvent.click(dialog.getByText('Save columns'));
  await waitFor(() =>
    expect(api.saveColumns).toHaveBeenCalledWith('p', 'instruments', {
      version: 3,
      fields: [{ ...field, name: 'Unit code' }],
    }),
  );
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  fireEvent.click(screen.getByText('00120'));
  fireEvent.click(screen.getByText('Edit'));
  expect(within(screen.getByRole('dialog')).getByDisplayValue('00120')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Cancel'));
  fireEvent.click(screen.getByText('Full details'));
  expect(await screen.findByText('Client ID · 00120')).toBeInTheDocument();
}, 20000);
it('invalidates an Excel preview when a default changes and commits only reviewed data', async () => {
  api.listEquipment.mockResolvedValue({ items: [], canExport: true, canEdit: true, suppliers });
  const preview = {
    token: 'reviewed',
    messages: [],
    rows: [{ row: 2, tag: 'PT01', changes: [], choices: [], status: 'New' }],
  };
  api.importWorkbook
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce(preview)
    .mockResolvedValueOnce({ ...preview, committed: true });
  mount();
  fireEvent.click(await screen.findByText('Import from Excel'));
  const dialog = within(screen.getByRole('dialog'));
  const file = new File(['demo'], 'Instruments.xlsx');
  fireEvent.change(dialog.getByLabelText('Workbook'), { target: { files: [file] } });
  const commit = dialog.getByText('Import reviewed changes');
  expect(commit).toBeDisabled();
  fireEvent.click(dialog.getByText('Preview'));
  await waitFor(() => expect(commit).toBeEnabled());
  fireEvent.change(dialog.getByLabelText('Default supplier for blank cells'), {
    target: { value: 's' },
  });
  expect(commit).toBeDisabled();
  fireEvent.click(dialog.getByText('Preview'));
  await waitFor(() => expect(commit).toBeEnabled());
  fireEvent.click(commit);
  expect(await dialog.findByText(/Import complete/)).toBeInTheDocument();
  expect(api.importWorkbook).toHaveBeenLastCalledWith(
    'p',
    'instruments',
    file,
    { choices: {}, supplierName: 's' },
    'reviewed',
  );
}, 20000);
