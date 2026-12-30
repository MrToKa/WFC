import { dashboardQuery } from '../../../../shared/equipmentDashboard';
import { aggregate } from '../../../../server/services/equipmentDashboard';
import { buildEquipmentReport } from '../../../../server/services/progress/equipment';
import { equipmentDetailsQuery, equipmentReportQuery } from '../../../../shared/equipmentReport';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { request, downloadFile, ApiError } from '@/api/http';
import { bothDetailsQuery, bothQuery, sectionQueries } from '../../../../shared/progressPreview';
import { ProjectOverview } from '../ProjectOverview';
import { buildCableReport } from '../../../../server/services/progress/report';
import { reportPeriod } from '../../../../shared/reportPeriod';
import { reportQuery, detailsQuery } from '../../../../shared/cableReport';

vi.mock('@/api/http', async (original) => ({
  ...(await original<typeof import('@/api/http')>()),
  request: vi.fn(),
  downloadFile: vi.fn(),
}));
vi.mock('@/components/ProjectOperations', () => ({ ProjectOperations: () => null }));
vi.mock('../CableProgress', () => ({
  CableProgress: ({ actions }: { actions?: React.ReactNode }) => <>{actions}</>,
}));
const today = '2026-12-26';
function response(path: string): Record<string, unknown> {
  const u = new URL(path, 'http://localhost');
  const projectId = u.pathname.split('/')[3];
  if (u.pathname.endsWith('/equipment/progress'))
    return aggregate(projectId, dashboardQuery.parse(Object.fromEntries(u.searchParams)), [
      {
        id: 'TE',
        number: 1,
        tag: 'TE',
        category: 'instruments',
        supplierName: 'Vendor',
        orderNo: '01',
        installedBy: 'Us',
        points: [],
        reasons: ['Unknown count'],
      },
    ]);
  if (u.pathname.endsWith('/overview'))
    return { projectId, cables: {}, trays: {}, network: {}, recent: [] };
  const isDetails = u.pathname.endsWith('/details');
  if (u.searchParams.get('scope') === 'both') {
    const query = (isDetails ? bothDetailsQuery : bothQuery).parse(
      Object.fromEntries(u.searchParams),
    );
    const sections = sectionQueries(query);
    function part(key: 'cables' | 'equipment') {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(sections[key]))
        if (v !== undefined) params.set(k, String(v));
      return response(u.pathname + '?' + params);
    }
    const dataVersion = 'f'.repeat(64);
    if (isDetails) return { ...part(bothDetailsQuery.parse(query).domain), query, dataVersion };
    const cables = part('cables');
    return {
      projectId,
      query,
      cables,
      equipment: part('equipment'),
      timeZone: 'UTC',
      period: cables.period,
      dataVersion,
    };
  }
  if (u.searchParams.get('scope') === 'equipment') {
    const query = (isDetails ? equipmentDetailsQuery : equipmentReportQuery).parse(
      Object.fromEntries(u.searchParams),
    );
    const result = buildEquipmentReport(
      ['TE', 'TT'].map((id, i) => ({
        id,
        versions: [
          {
            day: '2026-04-01',
            snapshot: {
              id,
              tag: id,
              category: 'instruments',
              projectId,
              orderNo: '01',
              supplierName: 'Vendor',
              installedBy: 'Us',
              installedDate: i ? '2026-07-04' : '2026-07-02',
              version: 1,
              archived: false,
              number: i + 1,
            },
          },
        ],
        memberships: [{ id: 'pair', code: 'PAIR', from: '2026-04-01', until: null }],
      })),
      { projectId, query, timeZone: 'UTC', period: reportPeriod(query, today) },
    );
    return isDetails ? result.details! : result.report;
  }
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
  return isDetails ? result.details! : result.report;
}
function Location() {
  return <output data-testid="search">{useLocation().search}</output>;
}
const project = (id: string, access = true, equipment = false, editor = false) => (
  <MemoryRouter initialEntries={['/?asOf=2026-07-02&cable.filter=onlyTo']}>
    <FluentProvider theme={webLightTheme}>
      <ProjectOverview
        progressEnabled
        projectId={id}
        token="token"
        canReadReports={access}
        canExportReports={access}
        canIssueReports={editor}
        canReadEquipmentReports={equipment}
      />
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
  expect(
    screen.getByLabelText('Cable closing breakdown').compareDocumentPosition(details) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(within(details).getAllByRole('link', { name: 'WBB1' })).toHaveLength(2);
  expect(within(details).queryByText('2026-08-06')).toBeNull();
  expect(screen.getByTestId('search')).toHaveTextContent('report.metric=terminatedEnds');
  change('MTO', 'Control');
  await screen.findByText(/No applicable cables/);
  expect(screen.queryByLabelText('Report details')).toBeNull();
  fireEvent.click(screen.getByText('Back to overview'));
  await screen.findByLabelText('Equipment progress by category');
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

it('switches scope on the same day and drills into partial assemblies without future dates or cable filters', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  render(project('p'));
  fireEvent.click(screen.getByText('Progress report'));
  await screen.findByText('Reconciled');
  change('MTO', 'LV');
  change('Scope', 'equipment');
  await screen.findByLabelText('Equipment period summary');
  expect(screen.getByLabelText('Anchor date')).toHaveValue('2026-07-02');
  expect(screen.queryByLabelText('MTO')).toBeNull();
  expect(screen.getByTestId('search')).not.toHaveTextContent('report.mto');
  expect(screen.queryByText(/%/)).toBeNull();
  fireEvent.click(screen.getByLabelText('Partial Installation 1'));
  const details = await screen.findByLabelText('Equipment report details');
  expect(
    screen.getByLabelText('Equipment breakdown').compareDocumentPosition(details) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(within(details).getByText('Assembly PAIR', { exact: false })).toBeInTheDocument();
  expect(within(details).getByRole('link', { name: 'TE · 01' })).toHaveAttribute(
    'href',
    '/projects/p/equipment/TE',
  );
  expect(details).not.toHaveTextContent('2026-07-04');
  expect(screen.getByLabelText('Completion state')).toHaveValue('Partial');
  change('Completion state', 'Waiting');
  await screen.findByText('No matching rows.');
  change('Period', 'weekly');
  await screen.findByText('2026-06-29 – 2026-07-05');
  expect(screen.getByLabelText('Work Member installations 2')).toBeInTheDocument();
  expect(screen.getByLabelText('Work Installation 1')).toBeInTheDocument();
  change('Category', 'buttons');
  await screen.findByLabelText('Equipment period summary');
  expect(screen.queryByLabelText('Work Installation 1')).toBeNull();
  change('Scope', 'cables');
  await screen.findByText('Reconciled');
  expect(screen.getByTestId('search')).not.toHaveTextContent('report.category');
});
it('limits equipment readers to equipment and keeps physical, work and issue drill-downs separate', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  render(project('p', false, true));
  fireEvent.click(screen.getByText('Progress report'));
  await screen.findByLabelText('Equipment period summary');
  expect(screen.queryByLabelText('Scope')).toBeNull();
  expect(screen.queryByText('Export Excel')).toBeNull();
  fireEvent.click(screen.getByText('To clarify · 2'));
  expect(await screen.findAllByText('Process connection count unknown')).toHaveLength(2);
  fireEvent.click(screen.getByText('All operations'));
  await screen.findByText('Work (1)');
  change('Installer', 'Others');
  await screen.findByLabelText('Equipment period summary');
  expect(screen.queryByLabelText('Report details')).toBeNull();
  expect(vi.mocked(request).mock.calls.some(([path]) => path.includes('scope=cables'))).toBe(false);
});
it('keeps Both filters and drill-downs separate and requires a fresh preview after a stale download', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  vi.mocked(downloadFile).mockReset().mockRejectedValueOnce(new ApiError(409, 'Stale'));
  render(project('p'));
  fireEvent.click(screen.getByText('Progress report'));
  await screen.findByText('Reconciled');
  change('Scope', 'both');
  change('Category', 'instruments');
  change('MTO', 'LV');
  await screen.findByLabelText('Equipment period summary');
  fireEvent.click(screen.getByLabelText('Partial Installation 1'));
  await screen.findByLabelText('Equipment report details');
  fireEvent.click(screen.getByLabelText('Work Connected FROM 1'));
  await screen.findByLabelText('Cable report details');
  expect(screen.queryByLabelText('Equipment report details')).toBeNull();
  expect(screen.getByTestId('search')).toHaveTextContent('report.domain=cables');
  fireEvent.click(screen.getByText('Export Excel'));
  await screen.findByRole('alert');
  const url = new URL(vi.mocked(downloadFile).mock.calls[0][0], 'http://localhost');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    dataVersion: 'f'.repeat(64),
    period: 'daily',
    anchor: '2026-07-02',
    scope: 'both',
    mto: 'LV',
    category: 'instruments',
  });
  expect(screen.getByText('Export Excel').closest('button')).toBeDisabled();
  fireEvent.click(screen.getByText('Refresh report'));
  await screen.findByLabelText('Equipment period summary');
  expect(screen.getByText('Export Excel').closest('button')).toBeEnabled();
  change('Installer', 'Others');
  await screen.findByLabelText('Equipment period summary');
  expect(screen.queryByLabelText('Report details')).toBeNull();
});
it('keeps working cable details available and disables the combined export on partial data', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => {
      const report = response(path);
      return path.includes('scope=both')
        ? { ...report, equipment: undefined, dataVersion: null }
        : report;
    });
  render(project('p'));
  fireEvent.click(screen.getByText('Progress report'));
  change('Scope', 'both');
  await screen.findByText(/Equipment unavailable/);
  expect(screen.getByText('Export Excel').closest('button')).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Work Connected FROM 1'));
  await screen.findByLabelText('Cable report details');
  expect(screen.queryByLabelText('Equipment period summary')).toBeNull();
});
it('confirms issuing separately from export, browses frozen files and schedules the chosen scope', async () => {
  const issue = {
    id: 'i',
    number: 12,
    revision: 2,
    author: 'Engineer',
    from: '2026-07-02',
    to: '2026-07-02',
    issuedAt: '2026-07-02T18:00:00Z',
    query: { period: 'daily', scope: 'cables' },
  };
  let scheduled = false;
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path, options) => {
      if (path.endsWith('/issues')) return { issue, created: true };
      if (path.includes('/schedules')) {
        scheduled = options?.method === 'POST';
        return {};
      }
      if (path.includes('/issues?'))
        return {
          projectId: 'p',
          scope: 'cables',
          issues: [issue],
          schedules: scheduled
            ? [{ id: 's', author: 'Engineer', nextOn: '2026-07-03', query: issue.query }]
            : [],
        };
      return response(path);
    });
  vi.mocked(downloadFile).mockReset().mockRejectedValue(new ApiError(404, 'File missing'));
  render(project('p', true, false, true));
  fireEvent.click(screen.getByText('Progress report'));
  await screen.findByText('Reconciled');
  fireEvent.click(screen.getByText('Issue report'));
  expect(vi.mocked(request).mock.calls.some(([p]) => p.endsWith('/issues'))).toBe(false);
  fireEvent.click(screen.getByText('Confirm issue'));
  await screen.findByText('PR-0012-R02');
  expect(vi.mocked(request).mock.calls.find(([p]) => p.endsWith('/issues'))?.[1]).toMatchObject({
    method: 'POST',
    body: {
      query: { scope: 'cables', period: 'daily', anchor: '2026-07-02' },
      dataVersion: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  });
  fireEvent.click(screen.getByText('PDF'));
  await screen.findByText('File missing');
  expect(vi.mocked(downloadFile).mock.calls[0][0]).toBe(
    '/api/projects/p/progress/issues/i/pdf?scope=cables',
  );
  fireEvent.click(screen.getByText('Schedule daily'));
  fireEvent.click(screen.getByText('Enable schedule'));
  fireEvent.click(await screen.findByText('Stop schedule'));
  await screen.findByText('Schedule stopped.');
  expect(scheduled).toBe(false);
  change('Scope', 'equipment');
  await screen.findByLabelText('Equipment period summary');
  expect(screen.queryByText('PR-0012-R02')).toBeNull();
});
it('blocks final issue when reconciliation fails and keeps current PDF export available', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => ({ ...response(path), reconciled: false }));
  vi.mocked(downloadFile).mockReset().mockRejectedValue(new ApiError(409, 'Stale'));
  render(project('p', true, false, true));
  fireEvent.click(screen.getByText('Progress report'));
  await screen.findByText('Reconcile the report before issuing.');
  expect(screen.getByText('Issue report').closest('button')).toBeDisabled();
  fireEvent.click(screen.getByText('Export PDF'));
  await screen.findByRole('alert');
  expect(vi.mocked(downloadFile).mock.calls[0][0]).toContain('/progress/export.pdf?dataVersion=');
});
it('opens Weekly MTO from Overview and preserves the layout across navigation and filtering', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  render(project('p'));
  fireEvent.click(screen.getByText('Detailed weekly report'));
  const matrix = await screen.findByLabelText('Weekly MTO by cable type');
  expect(matrix).toHaveTextContent('Connection · pcs');
  expect(matrix).toHaveTextContent('0.5');
  fireEvent.click(screen.getByLabelText('Previous period'));
  await screen.findByText('2026-06-22 – 2026-06-28');
  change('MTO', 'Control');
  await screen.findByText('No cables match these filters.');
  expect(screen.getByTestId('search')).toHaveTextContent('report.layout=mto');
  expect(screen.queryByLabelText('Period')).toBeNull();
  expect(screen.queryByLabelText('Scope')).toBeNull();
  fireEvent.click(screen.getByText('Back to overview'));
  fireEvent.click(screen.getByText('Progress report'));
  await screen.findByLabelText('Cable period summary');
  expect(screen.getByTestId('search')).not.toHaveTextContent('report.layout=mto');
});

it('opens weekly equipment from the selected overview day and filters its matrix', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  render(project('p', true, true));
  fireEvent.click(
    within(screen.getByLabelText('Equipment progress')).getByText('Detailed weekly report'),
  );
  const table = await screen.findByLabelText('Weekly equipment by category');
  expect(screen.queryByLabelText('Equipment period summary')).toBeNull();
  expect(screen.queryByLabelText('Period')).toBeNull();
  expect(screen.getByLabelText('Week containing')).toHaveValue('2026-07-02');
  expect(table).toHaveTextContent('Member installations');
  expect(table).toHaveTextContent('Instruments');
  expect(screen.getByTestId('search')).toHaveTextContent('report.anchor=2026-07-02');
  change('Category', 'panels');
  await screen.findByText('No equipment match these filters.');
});

it.each(['daily', 'weekly', 'monthly', 'custom'])(
  'opens the standard %s equipment report',
  async (period) => {
    vi.mocked(request)
      .mockReset()
      .mockImplementation(async (path) => response(path));
    render(project('p', false, true));
    fireEvent.click(screen.getByText('Progress report'));
    await screen.findByLabelText('Equipment period summary');
    change('Period', period);
    await screen.findByLabelText('Equipment period summary');
    expect(screen.queryByLabelText('Weekly equipment by category')).toBeNull();
    expect(screen.getByLabelText('Period')).toHaveValue(period);
    expect(screen.getByLabelText(period === 'custom' ? 'From date' : 'Anchor date')).toHaveValue(
      '2026-07-02',
    );
  },
);
it('shows remaining work and issues inline on Overview', async () => {
  vi.mocked(request)
    .mockReset()
    .mockImplementation(async (path) => response(path));
  render(project('p', true, true));
  fireEvent.click(await screen.findByText('Work remaining'));
  fireEvent.click(screen.getByText('Installation · 1'));
  expect(screen.getByLabelText('Progress status')).toHaveValue('Remaining');
  expect(screen.getByTestId('search')).toHaveTextContent('equipment.state=Remaining');
  fireEvent.click(screen.getByText('To clarify', { selector: 'summary' }));
  fireEvent.click(screen.getByText('Instruments · 1'));
  expect(screen.getByTestId('search')).toHaveTextContent('equipment.metric=clarify');
  expect(screen.getByTestId('search')).toHaveTextContent('equipment.category=instruments');
  await screen.findByText('Unknown count');
});
