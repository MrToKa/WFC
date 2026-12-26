import { FluentProvider, webDarkTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ProjectOverview } from './ProjectOverview';
import { request } from '@/api/http';
import { aggregate } from '../../../server/services/equipmentDashboard';
import { dashboardQuery, type DashboardMember } from '../../../shared/equipmentDashboard';

vi.mock('@/api/http', () => ({ request: vi.fn() }));
vi.mock('@/components/ProjectOperations', () => ({ ProjectOperations: () => null }));
const mount = () =>
  render(
    <MemoryRouter>
      <FluentProvider theme={webDarkTheme}>
        <ProjectOverview progressEnabled projectId="p" token="token" />
      </FluentProvider>
    </MemoryRouter>,
  );
const item: DashboardMember = {
  id: 'a',
  category: 'instruments',
  number: 1,
  tag: 'TE',
  orderNo: '01',
  supplierName: 'Vendor',
  installedBy: 'Us',
  installedDate: '2026-04-30',
  points: [{ id: 'p', code: 'HP', installedBy: 'Us', installedDate: '2026-04-30' }],
  reasons: [],
};
it('drills into a dated assembly in Overview and preserves the report day across refresh', async () => {
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.includes('/progress/overview')) throw Error('Cables unavailable');
    if (path.endsWith('/overview'))
      return {
        projectId: 'p',
        updatedAt: '2026-05-01',
        cables: {},
        trays: {},
        recent: [],
        network: { status: 'Prepared' },
      };
    const query = dashboardQuery.parse(
      Object.fromEntries(new URL(path, 'http://localhost').searchParams),
    );
    const members = [
      item,
      { ...item, id: 'b', tag: 'TT', number: 2, installedDate: undefined, points: [] },
    ].map((m) => ({ ...m, assemblyId: 'unit', assemblyCode: 'TE-TT' }));
    return aggregate('p', query, members);
  });
  mount();
  await screen.findByText('Tray capacity');
  const section = within(screen.getByRole('region', { name: 'Equipment progress' }));
  fireEvent.change(screen.getByLabelText('As of'), { target: { value: '2026-04-30' } });
  fireEvent.click(await section.findByRole('button', { name: /Installation 0 \/ 1/ }));
  fireEvent.click(await section.findByText(/Assembly TE-TT · Partial/));
  expect(section.getByRole('link', { name: /TT · 01/ })).toHaveAttribute(
    'href',
    '/projects/p/equipment/b',
  );
  fireEvent.change(section.getByLabelText('Progress status'), { target: { value: 'Complete' } });
  await section.findByText('No matching items.');
  fireEvent.click(screen.getByText('Refresh overview'));
  await waitFor(() =>
    expect(
      vi
        .mocked(request)
        .mock.calls.filter(
          ([url]) => url.includes('asOf=2026-04-30') && url.includes('state=Complete'),
        ),
    ).toHaveLength(2),
  );
  expect(screen.getByLabelText('As of')).toHaveValue('2026-04-30');
  fireEvent.click(section.getByText('By category'));
  fireEvent.click(section.getByRole('button', { name: 'Instruments · Our process points' }));
  await section.findByText('HP');
  expect(section.getByText('Our process points · Instruments (1)')).toBeInTheDocument();
});
it('keeps overview available when the dashboard fails and recovers with an empty scope', async () => {
  vi.mocked(request).mockImplementation(async (path) => {
    if (path.includes('/progress/overview')) throw Error('Cables unavailable');
    if (path.endsWith('/overview'))
      return {
        projectId: 'p',
        updatedAt: '2026-05-01',
        cables: {},
        trays: {},
        recent: [],
        network: { status: 'Prepared' },
      };
    throw Error('unavailable');
  });
  mount();
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByText('Prepared')).toBeInTheDocument();
  vi.mocked(request).mockImplementation(async (path) =>
    aggregate(
      'p',
      dashboardQuery.parse(Object.fromEntries(new URL(path, 'http://localhost').searchParams)),
      [],
    ),
  );
  fireEvent.click(retry);
  expect(await screen.findAllByText('No applicable items')).toHaveLength(4);
});
