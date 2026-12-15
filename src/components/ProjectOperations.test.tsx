import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { OperationsButton, OperationsProvider, ProjectOperations } from './ProjectOperations';
import type { Operation } from '../../shared/backgroundOperations';

const auth = vi.hoisted(() => ({ user: { id: 'admin', isAdmin: true }, token: 'one' }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
const id = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
const cableId = '00000000-0000-4000-8000-000000000003';
const otherId = '00000000-0000-4000-8000-000000000004';
const job: Operation = {
  id,
  projectId,
  projectNumber: 'P-18',
  active: true,
  status: 'running',
  scope: 'filtered',
  prepared: null,
  startedAt: '2026-03-10T09:00:00.000Z',
  finishedAt: null,
  cancelRequested: false,
  failure: null,
  processed: 10,
  total: 12,
  calculated: 9,
  saved: 3,
  saving: 2,
  review: 1,
  blocked: 1,
  unchanged: 3,
  issueCount: 2,
  hasAllItems: true,
};
const summary = { jobs: [job], activeCount: 1, projectActiveCount: 1 };
const fetcher = vi.fn<typeof fetch>();
const renderFeed = () => (
  <MemoryRouter initialEntries={['/projects/' + projectId]}>
    <OperationsProvider>
      <OperationsButton />
      <Link to="/">Projects</Link>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectOperations projectId={projectId} />} />
        <Route path="*" element={<p>Outside overview</p>} />
      </Routes>
    </OperationsProvider>
  </MemoryRouter>
);

describe('Operations center', () => {
  beforeEach(() => {
    auth.user.isAdmin = true;
    auth.token = 'one';
    fetcher.mockReset();
    vi.stubGlobal('fetch', fetcher);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses a single server feed, follows a job across navigation and reload, and opens an exact cable', async () => {
    fetcher.mockImplementation(async (url) =>
      Response.json(
        String(url).includes('jobId=')
          ? {
              jobId: id,
              projectId,
              issues: [{ id: cableId, tag: 'CB-753', reason: 'No location', code: 'MISSING' }],
              more: false,
            }
          : summary,
      ),
    );
    const user = userEvent.setup();
    const first = render(<FluentProvider theme={webLightTheme}>{renderFeed()}</FluentProvider>);
    await screen.findByText('Job ' + id);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toContain('/api/operations?projectId=' + projectId);
    for (const [label, value] of Object.entries({
      Processed: '10 / 12',
      Calculated: '9',
      Saved: '3',
      Saving: '2',
      'Need review': '1',
      'Skipped/failed': '1',
      Unchanged: '3',
    })) {
      expect(screen.getByText(label).nextSibling).toHaveTextContent(value);
    }
    await user.click(screen.getByRole('link', { name: 'Projects' }));
    await user.click(await screen.findByRole('button', { name: /1 active/ }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Job ' + id)).toBeInTheDocument();
    await user.click(await dialog.findByRole('button', { name: /Show cable issues/ }));
    const cable = await dialog.findByRole('link', { name: 'CB-753' });
    expect(cable).toHaveAttribute('href', '/projects/' + projectId + '/cables/' + cableId);
    expect(fetcher.mock.calls.at(-1)?.[0]).toContain('projectId=' + projectId + '&jobId=' + id);
    await user.click(cable);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    first.unmount();
    render(renderFeed());
    await screen.findByText('Job ' + id);
    expect(fetcher.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true);
  });

  it('shows only this project’s last run with the persisted duration, including after a retry', async () => {
    fetcher.mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(
      Response.json({
        activeCount: 1,
        projectActiveCount: 0,
        jobs: [
          { ...job, id: otherId, projectId: otherId, projectNumber: 'Other' },
          {
            ...job,
            active: false,
            status: 'complete',
            finishedAt: '2026-03-10T10:01:02.000Z',
            hasAllItems: false,
          },
        ],
      }),
    );
    render(renderFeed());
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByText('01:01:02');
    expect(screen.getByText('Calculated').nextSibling).toHaveTextContent('Unknown');
    expect(screen.queryByText(/Other/)).not.toBeInTheDocument();
    expect(screen.getByText('Current tasks (0)')).toBeInTheDocument();
  });

  it('clears and aborts stale logins and never polls for a non-admin or absent login', async () => {
    auth.user.isAdmin = false;
    const view = render(renderFeed());
    auth.user.isAdmin = true;
    auth.token = '';
    view.rerender(renderFeed());
    expect(fetcher).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    let finish!: (value: Response) => void;
    fetcher.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    auth.token = 'two';
    view.rerender(renderFeed());
    const signal = fetcher.mock.calls[0][1]?.signal;
    expect(signal?.aborted).toBe(false);
    auth.user.isAdmin = false;
    view.rerender(renderFeed());
    expect(signal?.aborted).toBe(true);
    await act(async () => finish(Response.json(summary)));
    expect(screen.queryByText('Job ' + id)).not.toBeInTheDocument();
  });
});
