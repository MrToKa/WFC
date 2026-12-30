import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { request } from '@/api/http';
import { aggregate } from '../../../server/services/equipmentDashboard';
import { cableProgress, type ProgressCable } from '../../../server/services/progress/cables';
import { progressQuery, siteDay } from '../../../shared/progressReport';
import { ProjectOverview } from './ProjectOverview';

vi.mock('@/api/http', () => ({ request: vi.fn() }));
vi.mock('@/components/ProjectOperations', () => ({ ProjectOperations: () => null }));

const cable: ProgressCable = {
  id: 'id1',
  number: 1,
  tag: 'WBB1',
  revision: '01',
  fromLocation: 'PT',
  toLocation: 'JB',
  mto: 'LV',
  pullDate: '2026-01-13',
  connectedFrom: '2026-07-02',
  connectedTo: '2026-05-26',
  tested: '2026-08-06',
  installLength: 74,
  holdHint: false,
  cancellationHint: false,
};
const today = siteDay('UTC');
function response(path: string) {
  const url = new URL(path, 'http://localhost');
  const id = url.pathname.split('/')[3];
  if (url.pathname.endsWith('/progress/overview')) {
    return cableProgress(
      id,
      id === 'empty'
        ? []
        : [
            { ...cable, archived: id === 'verified' },
            {
              ...cable,
              id: 'id2',
              number: 2,
              tag: 'WBB2',
              mto: null,
              pullDate: null,
              connectedFrom: null,
              connectedTo: null,
              tested: null,
              holdHint: true,
            },
          ],
      progressQuery.parse(Object.fromEntries(url.searchParams)),
      'UTC',
      today,
      id === 'verified' ? '2026-04-01' : null,
    );
  }
  if (url.pathname.endsWith('/equipment/progress'))
    return aggregate(id, { asOf: url.searchParams.get('asOf')!, page: 1 }, []);
  return {
    projectId: id,
    updatedAt: today,
    cables: {},
    trays: {},
    network: { status: 'Prepared' },
    recent: [],
  };
}
const view = (id: string) => (
  <MemoryRouter>
    <FluentProvider theme={webLightTheme}>
      <ProjectOverview progressEnabled projectId={id} token="token" />
    </FluentProvider>
  </MemoryRouter>
);
const cables = () => within(screen.getByRole('region', { name: 'Cable progress' }));

it('shares a day, hides historical percentages and drills into remaining ends without refreshing engineering', async () => {
  vi.mocked(request)
    .mockClear()
    .mockImplementation(async (path) => response(path));
  render(view('p'));
  await cables().findByText('2 cables in current scope');
  expect(cables().getByRole('button', { name: /Pulled 1 \/ 2 50%/ })).toBeInTheDocument();
  expect(screen.getAllByLabelText('As of')).toHaveLength(1);
  fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-05-26' } });
  await cables().findByText(/Incomplete cable history/);
  expect(cables().queryByText(/%/)).toBeNull();
  expect(
    vi
      .mocked(request)
      .mock.calls.some(([url]) => url.includes('/equipment/progress?asOf=2026-05-26')),
  ).toBe(true);
  fireEvent.click(cables().getByText('By cable group'));
  fireEvent.click(cables().getByRole('button', { name: 'Electrical · Connected FROM' }));
  await cables().findByText('No matching cables.');
  fireEvent.click(cables().getByRole('button', { name: 'Remaining' }));
  expect(await cables().findByRole('link', { name: 'WBB1' })).toHaveAttribute(
    'href',
    '/projects/p/cables/id1',
  );
  expect(cables().queryByText('2026-07-02')).toBeNull();
  expect(cables().queryByText('WBB2')).toBeNull();
  fireEvent.change(cables().getByLabelText('Cable group'), { target: { value: '' } });
  await cables().findByText('WBB2');
  fireEvent.change(cables().getByLabelText('Cable work filter'), { target: { value: 'onlyTo' } });
  await cables().findByText('WBB1');
  expect(cables().queryByText('WBB2')).toBeNull();
  expect(
    vi.mocked(request).mock.calls.filter(([url]) => url === '/api/projects/p/overview'),
  ).toHaveLength(1);
  fireEvent.click(screen.getByText('Refresh overview'));
  await waitFor(() =>
    expect(
      vi.mocked(request).mock.calls.filter(([url]) => url.includes('filter=onlyTo')),
    ).toHaveLength(2),
  );
  expect(screen.getByLabelText('As of')).toHaveValue('2026-05-26');
});

it('discards a delayed project response and shows an empty current register', async () => {
  let finish!: () => void;
  let signal: AbortSignal | undefined;
  const delayed = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(request).mockImplementation(async (path, options) => {
    if (path.includes('/p/progress/overview')) {
      signal = options?.signal;
      await delayed;
    }
    return response(path);
  });
  const { rerender } = render(view('p'));
  rerender(view('empty'));
  expect(signal?.aborted).toBe(true);
  finish();
  expect(await cables().findAllByText('No applicable cables')).toHaveLength(5);
  expect(cables().queryByText(/%/)).toBeNull();
  expect(cables().queryByText(/Incomplete/)).toBeNull();
});

it('isolates a mismatched report and retries independently', async () => {
  vi.mocked(request).mockImplementation(async (path) =>
    response(path.replace('/p/progress/', '/wrong/progress/')),
  );
  render(view('p'));
  const retry = await screen.findByText('Retry cables');
  expect(screen.getByText('Prepared')).toBeInTheDocument();
  expect(screen.getAllByText('No applicable items')).toHaveLength(4);
  vi.mocked(request).mockImplementation(async (path) => response(path));
  fireEvent.click(retry);
  await cables().findByText('To clarify');
  fireEvent.click(cables().getByText('To clarify'));
  fireEvent.click(cables().getByRole('button', { name: 'On hold flag · 1' }));
  await cables().findByText('WBB2');
  expect(cables().queryByText('WBB1')).toBeNull();
});

it('shows verified historical percentages without linking to a deleted cable', async () => {
  vi.mocked(request).mockImplementation(async (path) => response(path));
  render(view('verified'));
  await cables().findByText(/2 cables in current scope/);
  fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-05-26' } });
  await cables().findByText(/2 cables in scope on 2026-05-26 · Verified from 2026-04-01/);
  fireEvent.click(cables().getByRole('button', { name: /Pulled 1 \/ 2 50%/ }));
  await cables().findByText('WBB1 · Archived');
  expect(cables().queryByRole('link', { name: /WBB1/ })).toBeNull();
});

it('restores the original equipment calendar and ignores old report links outside the pilot', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  render(
    <MemoryRouter initialEntries={['/?report.period=weekly&report.scope=both&asOf=2026-03-01']}>
      <FluentProvider theme={webLightTheme}>
        <ProjectOverview
          projectId="p"
          token="token"
          progressEnabled={false}
          canReadReports
          canExportReports
        />
      </FluentProvider>
    </MemoryRouter>,
  );
  await screen.findByText('Tray capacity');
  expect(screen.queryByText('Progress report')).toBeNull();
  expect(screen.queryByText('Installation progress')).toBeNull();
  const section = within(screen.getByRole('region', { name: 'Equipment progress' }));
  const day = section.getByLabelText('As of');
  expect(day).toHaveValue(new Date().toLocaleDateString('sv-SE'));
  fireEvent.change(day, { target: { value: '2026-04-29' } });
  await waitFor(() =>
    expect(
      vi
        .mocked(request)
        .mock.calls.some(([path]) => path.includes('/equipment/progress?asOf=2026-04-29')),
    ).toBe(true),
  );
  expect(vi.mocked(request).mock.calls.some(([path]) => path.includes('/progress/'))).toBe(false);
});
