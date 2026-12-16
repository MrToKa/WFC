import { afterEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fetchTrayComparison, type TrayComparison } from '@/api/trayDrawing';
import type { Tray } from '@/api/client';
import { TRAY_DRAWING_ALGORITHM } from '../../../shared/trayDrawing';
import { emptyRoutingControl } from '../../../shared/cableRoutingControl';
import { CompareTrays } from './CompareTrays';
import { capacity } from './engineeringView';
vi.mock('@/api/trayDrawing', () => ({ fetchTrayComparison: vi.fn() }));
const all = ['B001', 'B002', 'B003'].map(
  (id) =>
    ({
      id,
      name: id,
      projectId: 'project',
      purpose: 'LV',
      widthMm: 300,
      heightMm: 150,
      updatedAt: '1',
    }) as Tray,
);
const cables = [
  {
    id: 'one',
    cableId: 1,
    projectId: 'project',
    tag: 'P1',
    purpose: 'Power',
    typeName: 'A',
    diameterMm: 15,
    routing: '/B001',
    fromLocation: 'LS',
    toLocation: 'Panel',
    installLength: null,
    pullDate: null,
    connectedFrom: null,
    connectedTo: null,
    tested: null,
  },
];
function entry(id: string) {
  const tray = all.find((t) => t.id === id);
  return {
    routingRevision: '1',
    allowedPurposes: ['Power'],
    controls: { one: emptyRoutingControl() },
    drawing: {
      data: {
        tray,
        trayCables: id === 'B001' ? cables : [],
        cables,
        project: { cableLayout: { minFreeSpacePercent: 10, maxFreeSpacePercent: null } },
        materialTrays: [],
      },
      snapshot: {
        projectId: 'project',
        projectTrayId: id,
        drawingInputRevision: '1',
        drawingPolicyRevision: '1',
        catalogRevision: '1',
        inputSha256: id,
        purposeKey: 'LV',
        categoryModes: {},
        diagnostics: [],
        layoutAlgorithmVersion: TRAY_DRAWING_ALGORITHM,
      },
      layout: { widthPx: 1, heightPx: 1, summary: null },
      override: { value: null },
    },
  } as unknown as TrayComparison;
}
function mount() {
  const props = {
    initial: 'B001',
    second: 'B002',
    all,
    token: 'session',
    revision: '1',
    close: vi.fn(),
    capacities: Object.fromEntries(all.map((t) => [t.id, capacity(t, 80, null, 10, null)])),
    inputHashes: Object.fromEntries(all.map((t) => [t.id, t.id])),
  };
  return render(
    <FluentProvider theme={webLightTheme}>
      <CompareTrays {...props} />
    </FluentProvider>,
  );
}
afterEach(() => vi.resetAllMocks());
it('compares saved trays, adds a third and resets a two-row simulation without another read', async () => {
  vi.mocked(fetchTrayComparison).mockImplementation(async (_, id) => entry(id));
  mount();
  await screen.findByText('Simulate cable distribution');
  fireEvent.change(screen.getByLabelText('Tray 3 (optional)'), { target: { value: 'B003' } });
  await screen.findByText(/B003 · 300 × 150/);
  fireEvent.change(screen.getByLabelText('Destination tray'), { target: { value: '2' } });
  fireEvent.change(screen.getByLabelText('Test row cap'), { target: { value: '2' } });
  fireEvent.click(screen.getByText('Select eligible (1)'));
  fireEvent.click(screen.getByText('Simulate move (1)'));
  expect(screen.getAllByText(/After · \d+ cable/)).toHaveLength(3);
  expect(screen.getByText(/B001 → B003/)).toBeTruthy();
  expect(screen.getByText(/Row cap 2/)).toBeTruthy();
  fireEvent.click(screen.getByText('Reset simulation'));
  expect(screen.queryByText(/After ·/)).toBeNull();
  expect(fetchTrayComparison).toHaveBeenCalledTimes(5);
});
it('refuses mismatched list hashes and cancels pending requests on close', async () => {
  const first = entry('B001');
  first.drawing.snapshot.inputSha256 = 'stale';
  vi.mocked(fetchTrayComparison)
    .mockResolvedValueOnce(first)
    .mockImplementation(() => new Promise(() => {}));
  const view = mount();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify');
  expect(screen.queryByText('Simulate cable distribution')).toBeNull();
  fireEvent.click(screen.getByText('Retry'));
  await waitFor(() => expect(fetchTrayComparison).toHaveBeenCalledTimes(2));
  view.unmount();
  expect(vi.mocked(fetchTrayComparison).mock.calls[1][3]?.aborted).toBe(true);
});
