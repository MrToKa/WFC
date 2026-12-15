import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Projects } from './Projects';
import { projectHistoryKey, readProjectIds, recordProjectOpen } from './projectHistory';

let account = 'engineer';
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: account, role: 'engineer', isAdmin: false }, token: 'test-token' }),
}));

const projects = [
  {
    id: 'one',
    projectNumber: 'P-2',
    name: 'Dunes',
    customer: 'Aries',
    manager: 'Pat',
    canEdit: true,
    modelStatus: 'ready',
    createdAt: '2026-03-15',
  },
  {
    id: 'two',
    projectNumber: 'P-10',
    name: 'Harbor',
    customer: 'Crux',
    manager: null,
    canEdit: false,
    modelStatus: 'not-selected',
    createdAt: '2026-03-17',
  },
  {
    id: 'three',
    projectNumber: 'P-20',
    name: 'Valley',
    customer: 'Sol',
    manager: null,
    canEdit: false,
    modelStatus: 'unavailable',
    createdAt: '2026-03-18',
  },
];

const list = (items = projects) => Response.json({ projects: items });
const fetchList = vi.fn();
const Opened = () => <div>Opened {useParams().id}</div>;
const view = () => (
  <FluentProvider theme={webLightTheme}>
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<Projects />} />
        <Route path="/projects/:id" element={<Opened />} />
      </Routes>
    </MemoryRouter>
  </FluentProvider>
);
beforeEach(() => {
  account = 'engineer';
  localStorage.clear();
  localStorage.setItem('wfc_auth_token', 'test-token');
  vi.stubGlobal(
    'fetch',
    fetchList.mockReset().mockImplementation(async () => list()),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Projects directory', () => {
  it('filters by number, name and customer, sorts numerically, and opens an accessible link with Enter', async () => {
    render(view());
    const search = await screen.findByLabelText('Filter projects');
    expect(screen.getByText('Ready')).toBeVisible();
    expect(screen.getByText('Unavailable')).toBeVisible();
    expect(screen.getByText('Not selected')).toBeVisible();
    expect(screen.getByText('Can edit')).toBeVisible();
    expect(screen.getAllByText('Read only')).toHaveLength(2);
    for (const [value, expected] of [
      [' p-10 ', 'P-10'],
      ['DuNeS', 'P-2'],
      ['SOL', 'P-20'],
    ]) {
      fireEvent.change(search, { target: { value } });
      expect(screen.getByRole('link')).toHaveTextContent(expected);
    }
    fireEvent.change(search, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sort by project number ascending' }));
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['P-2', 'P-10', 'P-20']);
    expect(fetchList).toHaveBeenCalledOnce();
    const link = screen.getByRole('link', { name: 'Open P-2 · Dunes' });
    expect(link).toHaveAttribute('href', '/projects/one');
    link.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText('Opened one')).toBeInTheDocument();
  });

  it('intersects favorites and recent openings with current access and isolates accounts', async () => {
    recordProjectOpen(account, 'two');
    recordProjectOpen(account, 'one');
    recordProjectOpen(account, 'two');
    recordProjectOpen(account, 'revoked');
    const { rerender } = render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Recent' }));
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['P-10', 'P-2']);
    fireEvent.click(screen.getByRole('button', { name: 'Favorite P-2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getByRole('link')).toHaveTextContent('P-2');
    expect(readProjectIds(projectHistoryKey(account, 'favorites'))).toEqual(['one']);
    account = 'second';
    rerender(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Favorites' }));
    expect(screen.queryByRole('link')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Recent' }));
    expect(screen.queryByRole('link')).toBeNull();
    account = 'engineer';
    fetchList.mockImplementationOnce(async () => list(projects.slice(1)));
    rerender(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Favorites' }));
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('aborts the outgoing request and ignores its late response', async () => {
    let finish!: (response: Response) => void;
    fetchList.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const { rerender } = render(view());
    const { signal } = fetchList.mock.calls[0][1] as RequestInit;
    account = 'second';
    fetchList.mockImplementationOnce(async () => list([]));
    rerender(view());
    expect(signal?.aborted).toBe(true);
    await screen.findByText('No projects found');
    await act(async () => finish(list()));
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('removes previously visible entries when refresh is refused', async () => {
    render(view());
    fetchList.mockImplementationOnce(async () =>
      Response.json({ error: 'Access denied' }, { status: 403 }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Access denied'));
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('bounds local history and recovers from malformed storage', () => {
    const key = projectHistoryKey(account, 'recent');
    localStorage.setItem(key, 'invalid');
    for (let index = 0; index < 23; index++) recordProjectOpen(account, String(index));
    expect(readProjectIds(key)).toHaveLength(20);
    expect(readProjectIds(key)[0]).toBe('22');
    expect(readProjectIds(key)).not.toContain('2');
  });
});
