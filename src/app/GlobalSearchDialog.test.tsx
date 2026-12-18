import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { MemoryRouter, useNavigate, type NavigateFunction } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlobalSearch } from './GlobalSearchDialog';
import { matches, searchCatalogs, searchProject, type Hit } from './globalSearch';

const auth = vi.hoisted(() => ({
  user: {
    id: 'u',
    isAdmin: false,
    role: 'basic' as const,
    email: '',
    firstName: null,
    lastName: null,
    createdAt: '',
    updatedAt: '',
  },
  token: 'a',
}));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const scope = { ...auth, projectId: id };
const admin = { ...scope, user: { ...auth.user, isAdmin: true } };
const row = { id: 'tray', name: 'BC044', projectId: id };
const fake = (projectId: string) =>
  Response.json({ project: { id: projectId, name: 'Site', projectNumber: '123' } });
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Global search', () => {
  it('finds authorized materials by part number and variables by Word placeholder', async () => {
    const { resolverRevision } = await import('../../shared/reportVariables');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('variables')
          ? Response.json({ resolverRevision, changes: [] })
          : Response.json({
              cableTypes: [],
              cableInstallationMaterials: [],
              trayInstallationMaterials: [],
              instruments: [{ id: 'one', type: 'Pressure', partNo: 'TX-555' }],
              instrumentInstallationMaterials: [],
              trays: [],
              supports: [],
              loadCurves: [],
            }),
      ),
    );
    const hits: Hit[] = [];
    await searchCatalogs(admin, new AbortController().signal, (batch) => hits.push(...batch));
    expect(matches(hits, 'TX-555')[0].actions[0].to).toBe('/materials/instruments/one');
    expect(matches(hits, '{{REPORTDATE}}')[0].actions[0].to).toBe(
      '/reports-variables?variable=tray-details%3Areported-at',
    );
  });

  it('prioritizes exact tags and gives project results priority within a match level', () => {
    const hit = { type: 'Tray', name: 'BC044', actions: [] };
    const local = { ...hit, project: 'Site' };
    const prefix = { ...local, name: 'BC0444' };
    expect(matches([prefix, hit, local], ' bc044 ')).toEqual([local, hit, prefix]);
  });
  it('routes tray actions and encoded locations, discarding foreign rows', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('equipment')
          ? Response.json({
              items: [
                {
                  id: 'pt',
                  projectId: id,
                  tag: '=PT01',
                  orderNo: '00266',
                  category: 'instruments',
                  number: 12,
                  element: 'TE',
                },
                { id: 'other', projectId: other, tag: 'hidden', orderNo: '00266' },
              ],
            })
          : url.endsWith('trays')
            ? Response.json({ trays: [row, { ...row, projectId: other }] })
            : url.endsWith('cables')
              ? Response.json({
                  cables: [
                    {
                      projectId: id,
                      tag: 'X',
                      id: 'x',
                      fromLocation: 'A & B',
                      toLocation: ' a & b ',
                    },
                    { projectId: other, id: 'y', fromLocation: 'forbidden' },
                  ],
                })
              : fake(id),
      ),
    );
    const hits: Hit[] = [];
    await searchProject(admin, new AbortController().signal, (batch) => hits.push(...batch));
    expect(matches(hits, '00266')).toMatchObject([
      {
        type: 'Equipment · Instruments № 12',
        name: '=PT01 · 00266 · TE',
        actions: [{ to: '/projects/' + id + '/equipment/pt' }],
      },
    ]);
    expect(hits.filter((h) => h.type === 'Tray')).toHaveLength(1);
    expect(matches(hits, 'BC044')[0].actions.map((a) => a.to)).toEqual([
      '/projects/' + id + '/trays/tray',
      '/projects/' + id + '?tab=pathfinder&focusTray=tray',
      '/projects/' + id + '/trays/tray?section=cables',
      '/projects/' + id + '/trays/tray?section=cross-section',
    ]);
    expect(hits.filter((h) => h.type === 'Location').map((h) => h.actions[0].to)).toEqual([
      '/projects/' + id + '?tab=locator&location=A%20%26%20B',
    ]);
  });
  it('never requests catalogs for basic users or project rows after denied access', async () => {
    const fetcher = vi.fn(async () => Response.json({}, { status: 403 }));
    vi.stubGlobal('fetch', fetcher);
    const publish = vi.fn();
    await searchCatalogs(scope, new AbortController().signal, publish);
    await expect(searchProject(scope, new AbortController().signal, publish)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });
  it('closes on navigation and ignores late project responses even if fetch ignores cancellation', async () => {
    let navigate: NavigateFunction;
    let resolve!: (r: Response) => void;
    const delayed = new Promise<Response>((r) => {
      resolve = r;
    });
    const fetcher = vi.fn(async (url: string) =>
      url.endsWith('trays')
        ? url.includes(id)
          ? delayed
          : Response.json({ trays: [{ ...row, projectId: other, name: 'Current' }] })
        : url.endsWith('cables')
          ? Response.json({ cables: [] })
          : url.endsWith('equipment')
            ? Response.json({ items: [] })
            : fake(url.includes(id) ? id : other),
    );
    vi.stubGlobal('fetch', fetcher);
    function Harness() {
      navigate = useNavigate();
      return <GlobalSearch />;
    }
    render(
      <FluentProvider theme={webLightTheme}>
        <MemoryRouter initialEntries={['/projects/' + id]}>
          <Harness />
        </MemoryRouter>
      </FluentProvider>,
    );
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus());
    act(() => navigate('/projects/' + other));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('Search · Ctrl+K'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'tray' } });
    await screen.findByText('Current');
    await act(async () => {
      resolve(Response.json({ trays: [row] }));
      await delayed;
    });
    expect(screen.queryByText('BC044')).toBeNull();
    expect(screen.queryByText('Show in 3D')).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(8);
  });
});
