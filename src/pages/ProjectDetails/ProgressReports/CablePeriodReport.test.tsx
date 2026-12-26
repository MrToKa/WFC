import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { request } from '@/api/http';
import { ProjectOverview } from '../ProjectOverview';
import { buildCableReport } from '../../../../server/services/progress/report';
import { reportPeriod } from '../../../../shared/reportPeriod';
import { reportQuery, detailsQuery } from '../../../../shared/cableReport';

vi.mock('@/api/http', async (original) => ({
  ...(await original<typeof import('@/api/http')>()),
  request: vi.fn(),
}));
vi.mock('@/components/ProjectOperations', () => ({ ProjectOperations: () => null }));
vi.mock('../CableProgress', () => ({ CableProgress: () => null }));
vi.mock('../EquipmentDashboard', () => ({ EquipmentDashboard: () => null }));

const today = '2026-12-26';
function response(path: string) {
  const u = new URL(path, 'http://localhost');
  const projectId = u.pathname.split('/')[3];
  if (u.pathname.endsWith('/overview'))
    return { projectId, cables: {}, trays: {}, network: {}, recent: [] };
  const isDetails = u.pathname.endsWith('/details');
  const query = (isDetails ? detailsQuery : reportQuery).parse(Object.fromEntries(u.searchParams));
  const result = buildCableReport(
    {
      verifiedFrom: '2026-01-01',
      cables: [
        {
          id: 'c1',
          number: 1,
          tag: 'WBB1',
          typeId: null,
          typeName: null,
          revision: '04',
          fromLocation: 'PT',
          toLocation: 'JB',
          mto: 'LV',
          pullDate: '2026-01-13',
          installLength: 74,
          connectedFrom: '2026-07-02',
          connectedTo: '2026-05-26',
          tested: '2026-08-06',
          cancellationHint: false,
          holdHint: false,
          periods: [{ from: '2026-01-01', reason: 'R1', mto: 'LV', status: 'active' }],
        },
      ],
    },
    { projectId, query, timeZone: 'UTC', period: reportPeriod(query, today) },
  );
  return isDetails ? result.details : result.report;
}
function Location() {
  return <output data-testid="search">{useLocation().search}</output>;
}
const project = (id: string, access = true) => (
  <MemoryRouter initialEntries={['/?asOf=2026-07-02&cable.filter=onlyTo']}>
    <FluentProvider theme={webLightTheme}>
      <ProjectOverview projectId={id} token="token" canReadReports={access} />
      <Location />
    </FluentProvider>
  </MemoryRouter>
);
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
it('opens on the chosen date, filters and pages through periods without reloading engineering, then restores overview filters', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  render(project('p'));
  fireEvent.click(screen.getByText('Progress report'));
  await screen.findByText('Reconciled');
  expect(screen.getByLabelText('Anchor date')).toHaveValue('2026-07-02');
  change('Period', 'weekly');
  await screen.findByText('2026-06-29 – 2026-07-05');
  fireEvent.click(screen.getByLabelText('Previous period'));
  await screen.findByText('2026-06-22 – 2026-06-28');
  fireEvent.click(screen.getByLabelText('Next period'));
  await screen.findByText('2026-06-29 – 2026-07-05');
  change('Period', 'custom');
  change('From date', '2026-05-26');
  change('To date', '2026-07-02');
  change('Group by', 'month');
  change('MTO', 'Electrical');
  await screen.findByText('2026-05-26 – 2026-07-02');
  expect(
    within(screen.getByRole('table', { name: 'Cable work breakdown' })).getAllByRole('row'),
  ).toHaveLength(4);
  change('Breakdown measure', 'closing');
  fireEvent.click(screen.getByLabelText('Closing Terminated ends 2026-05-26 1'));
  const early = await screen.findByRole('table', { name: 'Cable report details' });
  expect(within(early).queryByText('2026-07-02')).toBeNull();
  fireEvent.click(screen.getByLabelText('Work Terminated ends 2'));
  const details = await screen.findByRole('table', { name: 'Cable report details' });
  expect(within(details).getAllByRole('link', { name: 'WBB1' })).toHaveLength(2);
  expect(within(details).queryByText('2026-08-06')).toBeNull();
  expect(screen.getByTestId('search')).toHaveTextContent('report.metric=terminatedEnds');
  change('MTO', 'Control');
  await screen.findByText(/No applicable cables/);
  expect(screen.queryByLabelText('Report details')).toBeNull();
  fireEvent.click(screen.getByText('Back to overview'));
  expect(screen.getByTestId('search')).toHaveTextContent('?asOf=2026-07-02&cable.filter=onlyTo');
  expect(vi.mocked(request).mock.calls.filter(([path]) => path.endsWith('/overview'))).toHaveLength(
    1,
  );
});
it('does not expose reports without the cable report role', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  render(project('p', false));
  await screen.findByText('Cable routing');
  expect(screen.queryByText('Progress report')).toBeNull();
});
it('rejects mismatched results, retries and drops stale project requests', async () => {
  let finish!: () => void;
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path.includes('/p/progress/report'))
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      return response(path.replace('/q/progress/report', '/other/progress/report'));
    });
  const { rerender } = render(project('p'));
  fireEvent.click(screen.getByText('Progress report'));
  await waitFor(() => expect(finish).toBeDefined());
  rerender(project('q'));
  await screen.findByRole('alert');
  finish();
  expect(screen.queryByText('Reconciled')).toBeNull();
  vi.mocked(request).mockImplementation(async (path) => response(path));
  fireEvent.click(screen.getByText('Retry report'));
  await screen.findByText('Reconciled');
  expect(
    vi.mocked(request).mock.calls.find(([p]) => p.includes('/p/progress/report'))?.[1]?.signal
      ?.aborted,
  ).toBe(true);
});
