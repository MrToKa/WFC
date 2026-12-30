import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { readConnections } from '@/api/equipmentCables';
import { fetchCableRows } from '@/api/cables';
import { readModelInventory, writeModelLinks } from '@/api/equipmentModel';
import type { usePathFinder } from '../ProjectDetails/hooks/usePathFinder';
import { ModelExplorer } from './ModelExplorer';

vi.mock('@/api/equipmentModel', () => ({ readModelInventory: vi.fn(), writeModelLinks: vi.fn() }));
vi.mock('@/api/cables', () => ({ fetchCableRows: vi.fn() }));

vi.mock('@/api/equipmentCables', () => ({ readConnections: vi.fn() }));
function setup(edit = false, route = false, focusEnd = false) {
  const scope = { modelVersionId: 'm', selectionRevision: '1', contentFingerprint: 'hash' };
  const object = { objectId: 42, name: 'Pump' };
  vi.mocked(readModelInventory).mockResolvedValue({
    scope,
    groups: [
      {
        componentId: 'g',
        revision: 'r',
        names: ['P1'],
        items: [
          {
            id: 'i',
            category: 'panels',
            tag: 'P1',
            number: 1,
            orderNo: '01',
            element: '',
            description: '',
          },
        ],
        links: [
          {
            itemId: null,
            verified: true,
            actor: 'Alex',
            at: '',
            current: true,
            objects: [object],
            version: '2',
          },
        ],
      },
    ],
    cables: [{ id: 'c', number: 1, from: 'P1', to: null }],
  });
  const pf = {
    data: { activeModel: scope },
    viewerPhase: 'ready',
    showLocationPoint: vi.fn().mockResolvedValue(true),
    showLocation: vi.fn().mockResolvedValue(true),
    readSelection: vi.fn().mockResolvedValue({ objects: [{ ...object, properties: [] }] }),
    showStoredRoute: vi.fn().mockResolvedValue({
      status: 'partial',
      segments: [{ model: { drawable: false }, token: 'T1' }],
    }),
  };
  render(
    <MemoryRouter
      initialEntries={[
        '/?tab=locator&equipmentId=i&' +
          (focusEnd ? 'focusCable=c&focusEnd=To' : route ? 'equipmentRoute=c' : 'focus=show'),
      ]}
    >
      <FluentProvider theme={webLightTheme}>
        <ModelExplorer
          project="p"
          active
          edit={edit}
          pf={pf as unknown as ReturnType<typeof usePathFinder>}
        />
      </FluentProvider>
    </MemoryRouter>,
  );
  return pf;
}
it('focuses a linked object and opens its equipment from a read-only viewer selection', async () => {
  const pf = setup();
  await screen.findByText('Showing Pump · ID 42');
  expect(pf.showLocation).toHaveBeenCalledWith(42);
  fireEvent.click(screen.getByText('Read viewer selection'));
  expect((await screen.findByText('P1 · 01')).getAttribute('href')).toBe('/projects/p/equipment/i');
  expect(screen.queryByText('Verify element')).toBeNull();
});
it('verifies a specific element independently of the component link', async () => {
  setup(true);
  await screen.findByText('Showing Pump · ID 42');
  fireEvent.click(screen.getByText('Verify element'));
  await waitFor(() =>
    expect(writeModelLinks).toHaveBeenCalledWith(
      'p',
      expect.objectContaining({
        mode: 'verify',
        itemId: 'i',
        expected: null,
        object: { objectId: 42, name: 'Pump' },
      }),
      expect.any(AbortSignal),
    ),
  );
});
it('previews text routing and reports undrawable segments', async () => {
  vi.mocked(fetchCableRows).mockResolvedValue({ cables: [{ id: 'c', routing: 'T1' }] } as Awaited<
    ReturnType<typeof fetchCableRows>
  >);
  const pf = setup(false, true);
  await screen.findByText(/Missing or ambiguous segments: T1/);
  expect(pf.showStoredRoute).toHaveBeenCalledTimes(1);
  expect(pf.showLocation).not.toHaveBeenCalled();
});

it('rechecks the chosen cable end before showing its point independently of equipment', async () => {
  const end = { text: 'P1', kind: 'Unmatched' as const, candidates: [], basis: '', token: '' };
  vi.mocked(readConnections).mockResolvedValue([
    {
      id: 'c',
      From: end,
      To: {
        ...end,
        location: { status: 'Verified', modelId: 'm', point: [1, 2, 3], reason: 'Manual' },
      },
      related: [],
    },
  ]);
  const pf = setup(false, false, true);
  await screen.findByText('Showing To · P1 · Verified');
  expect(pf.showLocationPoint).toHaveBeenCalledWith(
    [1, 2, 3],
    expect.objectContaining({ modelVersionId: 'm' }),
  );
  expect(pf.showLocation).not.toHaveBeenCalled();
});
