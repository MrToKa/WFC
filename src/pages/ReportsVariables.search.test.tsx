import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { ReportsVariables } from './ReportsVariables';

vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { isAdmin: false }, token: 'test' }) }));
vi.mock('@/api/reportVariables', () => ({
  getCatalog: async () => ({ version: 3, changes: [] }),
}));
vi.mock('./ReportPreview', () => ({
  ReportPreview: ({ selected }: { selected?: { id: string } }) => <output>{selected?.id}</output>,
}));

it('opens the requested catalog entry after loading and follows a second search on the same page', async () => {
  render(
    <MemoryRouter initialEntries={['/reports-variables?variable=tray-details%3Areported-at']}>
      <Link to="/reports-variables?variable=tray-details%3Aspan-mass">Next result</Link>
      <ReportsVariables />
    </MemoryRouter>,
  );
  expect(await screen.findByText('tray-details:reported-at')).toBeVisible();
  expect(screen.getByText('Report generated at').closest('tr')).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(screen.getByRole('link', { name: 'Next result' }));
  await waitFor(() => expect(screen.getByLabelText('Search variables')).toHaveValue('tray-details:span-mass'));
  expect(screen.getByText('tray-details:span-mass')).toBeVisible();
  expect(screen.queryByText('Report generated at')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
});
