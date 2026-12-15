import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ThemeProvider } from '@/app/ThemeProvider';
import { AuthProvider } from '@/context/AuthContext';
import { ToastProvider } from '@/context/ToastContext';
import { routes } from '@/routes/router';
import { createHash } from 'node:crypto';
import { canonicalPurposeJson } from '../shared/pathfinderPurposePolicy';
import { DEFAULT_DRAWING_MODES } from '../shared/pathfinderDrawingPolicy';
import { drawingInputHashInput, drawingSettingsHashInput, drawingContentHashInput } from '../shared/trayDrawingSnapshot';

const projectId = '00000000-0000-4000-8000-000000000003';
const otherProjectId = '00000000-0000-4000-8000-000000000004';
const trayId = '00000000-0000-4000-8000-000000000005';
configure({ asyncUtilTimeout: 10000 });
const basicUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'basic@example.com',
  firstName: 'Basic',
  lastName: 'User',
  isAdmin: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const project = {
  id: projectId,
  projectNumber: 'P-001',
  name: 'Assigned project',
  customer: 'Customer',
  manager: null,
  description: '',
  connectionGap: 1,
  secondaryTrayLength: null,
  supportDistance: null,
  supportWeight: null,
  additionalBendingPercent: 10,
  endConnectionLength: 5,
  trayLoadSafetyFactor: null,
  supportDistances: {},
  supportDistanceOverrides: {},
  trayPurposeTemplates: {},
  cableLayout: { cableSpacing: null, considerBundleSpacingAsFree: null, minFreeSpacePercent: null,
    maxFreeSpacePercent: null, mv: null, power: null, vfd: null, control: null, customBundleRanges: null },
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
};
const tray = {
  id: trayId, projectId, name: 'TRAY-1', type: null, purpose: null,
  widthMm: 300, heightMm: 60, lengthMm: 1000, includeGroundingCable: false, groundingCableTypeId: null,
  createdAt: '2026-01-01', updatedAt: '2026-01-01',
};
const fixtureHash = (value: unknown) => createHash('sha256').update(canonicalPurposeJson(value)).digest('hex');
// Tray details now consume one authenticated, hash-verified drawing snapshot.
// Keep these inputs coherent so permission tests exercise the real API boundary.
const drawingSnapshotFixture = (canEdit: boolean) => {
  const data = { project, tray, reportTrays: [tray], cables: [], trayCables: [],
    materialTrays: [], materialSupports: [], cableTypes: [], loadCurves: [] };
  const override = { revision: '0', value: null };
  const sourceSha256 = 'a'.repeat(64);
  const layout = { schemaVersion: 'wfc.tray-drawing-layout.v1', algorithmVersion: 'wfc-tray-placement-v2',
    widthPx: 300, heightPx: 60, commands: [], summary: null, diagnostics: [], placements: [] };
  const snapshot = { schemaVersion: 'pathfinder.tray-drawing-snapshot.v1' as const, projectId, projectTrayId: trayId,
    snapshotId: trayId, catalogRevision: '1', drawingPolicyRevision: '0', drawingInputRevision: '1',
    layoutAlgorithmVersion: 'wfc-tray-placement-v2' as const, contentSha256: '0'.repeat(64), purposeKey: null,
    categoryModes: { ...DEFAULT_DRAWING_MODES }, legacySidePolicyVersion: 'wfc-tray-sides-v1' as const,
    settingsSha256: fixtureHash(drawingSettingsHashInput(override, DEFAULT_DRAWING_MODES)),
    inputSha256: fixtureHash(drawingInputHashInput(data, sourceSha256)), orderedCableIds: [], state: 'ready' as const, diagnostics: [] };
  snapshot.contentSha256 = fixtureHash(drawingContentHashInput(snapshot, layout));
  return { schemaVersion: 'pathfinder.tray-drawing-response.v1', snapshot, data, override, sourceSha256,
    permissions: { canEdit }, layout };
};
let role: 'basic' | 'technician' | 'engineer' = 'basic';
let projectEditable = false;
const mutations: { path: string; method: string; body: unknown }[] = [];
const requests: string[] = [];
const json = (payload: unknown) =>
  new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' } });
const mount = (path: string) => {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <ThemeProvider>
      <AuthProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </AuthProvider>
    </ThemeProvider>,
  );
  return router;
};
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('wfc_auth_token', 'basic-token');
  requests.length = 0;
  role = 'basic';
  projectEditable = false;
  mutations.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, options?: RequestInit) => {
      const url = new URL(input);
      const path = url.pathname;
      requests.push(path);
      if (options?.method && !['GET', 'HEAD'].includes(options.method)) mutations.push({ path, method: options.method, body: options.body });
      if (path === '/api/auth/register')
        return json({ user: basicUser, token: 'basic-token', expiresInSeconds: 3600 });
      expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer basic-token');
      if (path === '/api/projects/' + otherProjectId) return json({ project: { ...project, id: otherProjectId, projectNumber: 'P-002', canEdit: false } });
      for (const modelProjectId of [projectId, otherProjectId]) {
        if (path === `/api/projects/${modelProjectId}/model-versions`) return json({ versions: [], selection: {
          projectId: modelProjectId, activeModelVersionId: null, selectionRevision: 0, updatedAt: '2026-01-01T00:00:00.000Z',
        } });
      }
      if (path === '/api/users/me/openai-key') return json({configured:false});
      if (path === '/api/users/me') return json({ user: { ...basicUser, role } });
      if (path.endsWith('/overview')) return json({
        projectId: path.split('/')[3], updatedAt: project.updatedAt,
        network: { status: 'Not prepared', version: null }, recent: [],
        cables: { all: 0, routed: 0, unrouted: 0, missing: 0, protected: 0, review: 0 },
        trays: { trays: 0, below: null, over: null, measured: 0, measuredAt: null },
      });
      if (path === '/api/users/me/cable-list-columns') return json({ columns: ['cableId', 'revision', 'mto', 'tag', 'typeName', 'fromLocation', 'toLocation', 'routing', 'designLength', 'actions'] });
      if (path === '/api/variables') return json({version:1,base:null,revision:1,changes:[],resolverRevision:3});
      if (path === '/api/projects') return json({ projects: role === 'engineer' ? [project] : [] });
      if (path === '/api/templates') return json({ files: [] });
      if (path.startsWith('/api/materials/')) {
        const category = path.split('/')[3];
        const key = ({ trays: 'trays', supports: 'supports', 'load-curves': 'loadCurves', 'cable-types': 'cableTypes',
          'cable-installation-materials': 'cableInstallationMaterials', 'tray-installation-materials': 'trayInstallationMaterials',
          instruments: 'instruments', 'instrument-installation-materials': 'instrumentInstallationMaterials' } as Record<string, string>)[category];
        if (key) return json({ [key]: [], pagination: { page: 1, pageSize: 50, total: 0, totalItems: 0, totalPages: 1 } });
      }
      if (path.endsWith('/change-orders') || path.endsWith('/internal-ncrs')) return json({ changeOrders: [] });
      if (path.endsWith('/report-summary')) return json({ summary: {
        deliverySummaries: [], cableTypeSummaries: [], cableCount: 0, missingDesignLengthCount: 0, totalDesignLength: 0,
      } });
      if (path === `/api/projects/${projectId}`) return json({ project: { ...project, canEdit: projectEditable } });
      if (path.endsWith('/cables/cable-id/details')) return json({
        cable: { id: 'cable-id', projectId, cableId: 1, cableTypeId: 'type-id', typeName: 'Type A',
          tag: 'CABLE-1', routing: 'TRAY-1', updatedAt: '2026-01-01' },
        materialCableType: null, cableMaterials: [], cableTypeDefaultMaterials: [],
      });
      if (path.endsWith('/cables/cable-id/versions')) return json({ versions: [] });
      if (path.endsWith('/cables/change-log')) return json({ versions: [], cables: [] });
      if (path.endsWith('/cable-types/type-id/details')) return json({
        cableType: { id: 'type-id', projectId, name: 'Type A', updatedAt: '2026-01-01' },
        materialCableType: null, defaultMaterials: [], cableCount: 0,
      });
      if (path.endsWith(`/trays/${trayId}/drawing-snapshot`)) return json(drawingSnapshotFixture(projectEditable));
      if (path.endsWith(`/trays/${trayId}`)) return json({ tray });
      if (path.endsWith('/files')) return json({ files: [] });
      if (path.endsWith('/export')) return new Response('excel');
      if (path.endsWith('/cables')) return json({ cables: [] });
      if (path.endsWith('/cable-types')) return json({ cableTypes: [] });
      if (path.endsWith('/trays')) return json(url.searchParams.get('drawingMetrics') === '1' ? {
        project: { ...project, id: path.split('/')[3] }, trays: [], freeSpaceByTrayId: {}, provenance: [],
        revisions: { catalogRevision: '1', drawingPolicyRevision: '0', drawingInputRevision: '1' },
        layoutAlgorithmVersion: 'wfc-tray-placement-v2',
      } : { trays: [] });
      if (path.endsWith('/roxtec')) return json({ entries: [] });
      if (path.endsWith('/roxtec/1'))
        return json({
          entry: {
            id: 1,
            projectId,
            revision: 'A',
            tag: 'ROX-1',
            type: 'Frame',
            description: '',
            createdAt: '2026-01-01',
            updatedAt: '2026-01-01',
          },
        });
      if (path.endsWith('/tray-data')) return json({ trays: [], supports: [], loadCurves: [] });
      throw new Error(`Unexpected API access: ${path}`);
    }),
  );
});
afterEach(async () => {
  cleanup();
  // Let pending catalog loads settle while the API mock is still installed.
  await act(async () => {});
  vi.unstubAllGlobals();
});

it('opens an overview metric without preloading engineering lists, drawings or a viewer', async () => {
  const key = '2jcp.grid.v1.' + JSON.stringify([basicUser.id, projectId, 'cables']);
  sessionStorage.setItem(key, JSON.stringify({
    page: 5, size: 20, quick: 'Protected', criteria: 'tag', query: 'stale', selection: 'old', sort: [],
  }));
  onTestFinished(() => { sessionStorage.removeItem(key); });
  const router = mount('/projects/' + projectId);
  const metric = await screen.findByRole('link', { name: 'Routed 0' }, {timeout:30000});
  expect(screen.getByRole('link', { name: 'Over capacity Unknown' })).toHaveAttribute('href', '/projects/' + projectId + '?tab=trays&metric=over');
  expect(requests.some(path => /\/(cables|cable-types|trays|tray-data|files|viewer-sessions)$/.test(path))).toBe(false);
  expect(document.querySelector('iframe')).toBeNull();
  fireEvent.click(metric);
  await waitFor(() => expect(router.state.location.search).toBe('?tab=cable-list&metric=routed'));
  expect(await screen.findByRole('button', { name: 'Routed', pressed: true })).toBeVisible();
  expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject({
    page: 1, quick: 'Routed', criteria: 'all', query: '', selection: null,
  });
  expect(mutations).toEqual([]);
}, 60000);

it('leaves untouched project settings without a warning or a recalculation', async () => {
  role = 'engineer';
  projectEditable = true;
  const router = mount('/projects/' + projectId + '?tab=settings');
  await screen.findByRole('heading', { name: 'Project settings' }, { timeout: 30000 });
  await act(async () => {});
  expect(screen.queryByRole('table', { name: 'Review unsaved settings' })).toBeNull();
  await act(async () => { await router.navigate('/projects/' + otherProjectId); });
  expect(await screen.findByRole('heading', { name: /P-002/ })).toBeVisible();
  expect(screen.queryByText('Leave without saving?')).toBeNull();
  expect(mutations).toEqual([]);
}, 60000);

describe('project model selection permissions', () => {
  it.each([
    ['basic', false], ['technician', false], ['engineer', false], ['engineer', true],
  ] as const)('shows 3D model metadata for %s with edit grant %s without an initial mutation', async (userRole, editable) => {
    role = userRole;
    projectEditable = editable;
    mount(`/projects/${projectId}?tab=details`);
    const region = await screen.findByRole('region', { name: '3D model' }, {timeout:30000});
    await within(region).findByText('No model selected');
    if (editable) {
      expect(within(region).getByRole('combobox', { name: 'Model version' })).toBeEnabled();
      expect(within(region).getByRole('button', { name: 'Save' })).toBeDisabled();
    } else {
      expect(within(region).queryByRole('combobox')).not.toBeInTheDocument();
      expect(within(region).queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    }
    expect(requests).toContain(`/api/projects/${projectId}/model-versions`);
    expect(mutations).toEqual([]);
    expect(document.querySelector('iframe')).toBeNull();
    expect(requests.some(path => path.includes('/viewer-sessions/') || path.includes('/viewer-runtime/'))).toBe(false);
  });
});

describe('read-access Routings builder tab', () => {
  it.each([
    ['basic', false], ['technician', false], ['engineer', false], ['engineer', true],
  ] as const)('opens directly for %s with edit grant %s without loading the cable or tray tables', async (userRole, editable) => {
    role = userRole; projectEditable = editable;
    mount(`/projects/${projectId}?tab=routings-viewer`);
    expect(await screen.findByText('No model is selected. Select a prepared model in Project settings before opening the viewer.')).toBeInTheDocument();
    const tabs = within(screen.getByRole('tablist', { name: 'Project sections' }));
    const sections = tabs.getAllByRole('tab');
    const index = sections.indexOf(tabs.getByRole('tab', { name: 'Routing builder' }));
    expect(sections[index - 2]).toBe(tabs.getByRole('tab', { name: 'Cable list' }));
    expect(sections[index - 1]).toBe(tabs.getByRole('tab', { name: 'Trays' }));
    expect(sections[index]).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: 'Draw trays' })).toBeVisible();
    expect(screen.queryByRole('tab', { name: /^Cables$/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Manual routing' })).toBeNull();
    expect(document.querySelector('iframe')).toBeNull();
    expect(requests.filter(path => [`/api/projects/${projectId}/cables`, `/api/projects/${projectId}/cable-types`, `/api/projects/${projectId}/trays`].includes(path))).toEqual([]);
    expect(requests.filter(path => path.startsWith('/api/materials/') || path === `/api/projects/${projectId}/tray-data`)).toEqual([]);
    expect(mutations).toEqual([]);
  });

  it('follows tab URL history and removes the viewer UI when leaving the active tab', async () => {
    const router = mount(`/projects/${projectId}?tab=routings-viewer`);
    await screen.findByRole('region', { name: 'Routings builder' });
    await act(() => router.navigate(`/projects/${projectId}?tab=details`));
    await screen.findByRole('region', { name: '3D model' });
    expect(screen.queryByRole('region', { name: 'Routings builder' })).not.toBeInTheDocument();
    await act(() => router.navigate(-1));
    expect(await screen.findByRole('region', { name: 'Routings builder' })).toBeInTheDocument();
    await act(() => router.navigate(1));
    await screen.findByRole('region', { name: '3D model' });
    expect(screen.queryByRole('region', { name: 'Routings builder' })).not.toBeInTheDocument();
    expect(document.querySelector('iframe')).toBeNull();
  });

  it('makes Routings builder reachable with the existing project tab keyboard navigation', async () => {
    // Tabster ignores jsdom's zero-sized, parentless layout when moving focus.
    const viewport = vi.spyOn(document.body, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1024, 768));
    const offsetParent = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) { return this.parentElement; });
    onTestFinished(() => { viewport.mockRestore(); offsetParent.mockRestore(); });
    mount(`/projects/${projectId}?tab=cable-list`);
    const tabs = within(await screen.findByRole('tablist', { name: 'Project sections' }));
    const cables = tabs.getByRole('tab', { name: 'Cable list' }); cables.focus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    await waitFor(() => expect(tabs.getByRole('tab', { name: 'Routing builder' })).toHaveAttribute('aria-selected', 'true'));
    expect(await screen.findByRole('region', { name: 'Routings builder' })).toBeInTheDocument();
  });
});

describe('basic user navigation and project controls', () => {
  it('shows only Projects in the navigation and explains how to request access', async () => {
    mount('/');
    expect(await screen.findByText('No projects found')).toBeInTheDocument();
    const nav = within(screen.getByRole('navigation', { name: 'Primary' }));
    expect(nav.getByRole('link', { name: 'Projects' })).toBeInTheDocument();
    for (const name of ['Materials', 'Templates', 'Reports Variables', 'Admin'])
      expect(nav.queryByRole('link', { name })).not.toBeInTheDocument();
    expect(
      screen.getByText('Contact an administrator to receive access to projects.'),
    ).toBeInTheDocument();
  });

  it.each([
    '/materials',
    '/materials/trays/private-id',
    '/materials/supports/private-id',
    '/materials/cable-types/private-id',
    '/materials/load-curves/private-id',
    '/templates',
    '/reports-variables',
    '/admin',
  ])('blocks opening %s directly', async (path) => {
    const router = mount(path);
    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));
    expect(await screen.findByText(/Contact an administrator to receive access to projects/)).toHaveTextContent('Contact an administrator');
    expect(requests.every((request) => ['/api/users/me','/api/users/me/openai-key'].includes(request))).toBe(true);
  });

  it.each(['cable-report', 'change-orders', 'internal-ncrs', 'files', 'variables-api'])(
    'blocks the %s tab even when requested in the URL',
    async (tab) => {
      mount(`/projects/${projectId}?tab=${tab}`);
      expect(await screen.findByText(/P-001/)).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
      for (const name of [
        'Cable MTOs',
        'Change orders',
        'Internal NCRs',
        'Files',
        'Reports Variables',
      ]) {
        expect(screen.queryByRole('tab', { name })).not.toBeInTheDocument();
      }
      expect(screen.queryByText('Tray report templates')).not.toBeInTheDocument();
      expect(
        requests.some((path) =>
          /materials|templates|files|report-summary|change-orders|internal-ncrs/.test(path),
        ),
      ).toBe(false);
    },
  );

  it.each(['cable-list', 'cables', 'trays', 'roxtec'])(
    'keeps the %s tab available for reading without edit or transfer actions',
    async (tab) => {
      mount(`/projects/${projectId}?tab=${tab}`);
      await screen.findByText(/P-001/);
      await waitFor(() =>
        expect(
          screen.queryByText(/Loading (cables|cable types|trays|Roxtec)/),
        ).not.toBeInTheDocument(),
      );
      for (const button of screen.queryAllByRole('button')) {
        expect(button.textContent).not.toMatch(
          /Add cable|Add tray|Add Roxtec|Import|Export|Change tracker|Get template|Delete|Edit|Save/,
        );
      }
      expect(requests.some((path) => path.startsWith('/api/materials'))).toBe(false);
    },
  );

  it('keeps Roxtec details and saved routings read-only, without export', async () => {
    localStorage.setItem(`wfc:roxtec-routings:${projectId}:1`, JSON.stringify(['A001']));
    mount(`/projects/${projectId}/roxtec/1`);
    expect(await screen.findByText('ROX-1')).toBeInTheDocument();
    expect(await screen.findByText('A001')).toBeInTheDocument();
    for (const name of ['Edit Roxtec', 'Add routing', 'Remove routing A001', 'Export to Excel']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(localStorage.getItem(`wfc:roxtec-routings:${projectId}:1`)).toBe(
      JSON.stringify(['A001']),
    );
  });

  it('shows the administrator contact message after successful registration', async () => {
    localStorage.clear();
    const router = mount('/register');
    const user = userEvent.setup();
    await screen.findByText('Create your account');
    await user.type(screen.getByRole('textbox', { name: 'Email' }), basicUser.email);
    await user.type(screen.getByLabelText(/Password/), 'password123');
    await user.click(screen.getByRole('button', { name: 'Sign up' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));
    expect(await screen.findByText(/Contact an administrator to receive access to projects/)).toHaveTextContent(
      'Contact an administrator to receive access to projects.',
    );
  });
});


describe('Technician navigation and export controls', () => {
  beforeEach(() => { role = 'technician'; });

  it.each(['cable-list', 'cables', 'trays'])('can export %s without edit, import or template controls', async (tab) => {
    const createObjectURL = vi.fn(() => 'blob:export');
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = vi.fn();
    });
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    mount('/projects/' + projectId + '?tab=' + tab);
    const button = await screen.findByRole('button', { name: 'Export to Excel' });
    for (const candidate of screen.queryAllByRole('button')) {
      expect(candidate.textContent).not.toMatch(/Add cable|Add tray|Import|Get upload template|Delete|Edit|Save/);
    }
    expect(screen.queryByRole('switch', { name: 'Inline edit' })).not.toBeInTheDocument();
    await userEvent.setup().click(button);
    await waitFor(() => expect(createObjectURL).toHaveBeenCalled());
    expect(download).toHaveBeenCalled();
    expect(requests.some((path) => path.endsWith('/export'))).toBe(true);
    expect(requests.some((path) => path.startsWith('/api/materials'))).toBe(false);
    download.mockRestore();
  });

  it.each(['cable-report', 'change-orders', 'internal-ncrs', 'variables-api'])(
    'rejects a direct URL to the %s tab', async (tab) => {
      mount('/projects/' + projectId + '?tab=' + tab);
      await screen.findByText(/P-001/);
      expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
      for (const name of ['Cable MTOs', 'Change orders', 'Internal NCRs', 'Reports Variables']) {
        expect(screen.queryByRole('tab', { name })).not.toBeInTheDocument();
      }
      expect(requests.some((path) => /report-summary|change-orders|internal-ncrs/.test(path))).toBe(false);
    },
  );

  it.each(['/materials', '/templates', '/reports-variables', '/admin'])('denies global page %s', async (path) => {
    const router = mount(path);
    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));
    expect(await screen.findByText('Technician')).toBeInTheDocument();
    const nav = within(screen.getByRole('navigation', { name: 'Primary' }));
    for (const name of ['Materials', 'Templates', 'Reports Variables', 'Admin']) expect(nav.queryByRole('link', { name })).not.toBeInTheDocument();
  });

  it.each([
    ['/cables/cable-id', 'Cable 1 - CABLE-1'],
    ['/cable-types/type-id', 'Cable type - Type A'],
    [`/trays/${trayId}`, 'TRAY-1'],
  ])('opens %s details without editing or catalog requests', async (suffix, title) => {
    mount('/projects/' + projectId + suffix);
    expect((await screen.findAllByText(title)).length).toBeGreaterThan(0);
    for (const button of screen.queryAllByRole('button')) {
      expect(button.textContent).not.toMatch(/Edit cable|Edit tray|Delete|Add material|Add default material|Import|Save changes/);
    }
    expect(requests.some((path) => path.startsWith('/api/materials'))).toBe(false);
  });

  it('shows Files without upload, replace or delete actions', async () => {
    mount('/projects/' + projectId + '?tab=files');
    await screen.findByText(/P-001/);
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
    expect(requests.some((path) => path.endsWith('/files'))).toBe(true);
    for (const button of screen.queryAllByRole('button')) expect(button.textContent).not.toMatch(/Upload|Delete|Replace/);
  });
});


describe('Engineer navigation and project controls', () => {
  beforeEach(() => { role = 'engineer'; });

  it.each(['/variables-api', '/projects/' + projectId + '?tab=variables-api'])('redirects %s to the shared catalog', async path => {
    const router = mount(path);
    await waitFor(() => expect(router.state.location.pathname).toBe('/reports-variables'));
    // The catalog initially renders 25 rows. The order can change as new fields are added.
    fireEvent.change(await screen.findByLabelText('Search variables'), { target: { value: 'TRAYWIDTH' } });
    expect(await screen.findByText('{{TRAYWIDTH}}')).toBeInTheDocument();
    expect(requests.some(path=>path.startsWith('/api/projects'))).toBe(false);
    expect(screen.queryByRole('button', { name: 'New draft' })).toBeNull();
  });

  it('shows Materials and Templates but denies the Admin page', async () => {
    const router = mount('/admin');
    await waitFor(() => expect(router.state.location.pathname).toBe('/account'));
    const nav = within(screen.getByRole('navigation', { name: 'Primary' }));
    for (const name of ['Projects', 'Materials', 'Templates', 'Reports Variables']) expect(nav.getByRole('link', { name })).toBeInTheDocument();
    expect(nav.queryByRole('link', { name: 'Admin' })).not.toBeInTheDocument();
    expect(await screen.findByText('Engineer')).toBeInTheDocument();
  });

  it.each(['/materials', '/templates'])('opens %s without controls for changing the catalog', async (path) => {
    const router = mount(path);
    await waitFor(() => expect(requests).toContain(path === '/templates' ? '/api/templates' : '/api/materials/trays/all'));
    expect(router.state.location.pathname).toBe(path);
    await waitFor(() => expect(screen.queryByText(/Loading (materials|template files)/)).not.toBeInTheDocument());
    for (const button of screen.queryAllByRole('button')) expect(button.textContent).not.toMatch(/Add |Import|Upload|Delete|Edit |Save /);
    expect(mutations).toEqual([]);
  });

  it.each(['cable-list', 'cables', 'trays'])('offers exports without editing for an unassigned project in %s', async (tab) => {
    mount('/projects/' + projectId + '?tab=' + tab);
    expect(await screen.findByRole('button', { name: 'Export to Excel' })).toBeInTheDocument();
    expect(screen.getByText('Read-only project access.')).toBeInTheDocument();
    for (const button of screen.queryAllByRole('button')) expect(button.textContent).not.toMatch(/Add cable|Add tray|Import|Edit project|Delete project|Clear project/);
    expect(screen.queryByRole('switch', { name: 'Inline edit' })).not.toBeInTheDocument();
    expect(mutations).toEqual([]);
  });

  it.each(['change-orders', 'internal-ncrs'])('reads %s without document mutation actions in an unassigned project', async (tab) => {
    mount('/projects/' + projectId + '?tab=' + tab);
    await waitFor(() => expect(requests).toContain('/api/projects/' + projectId + '/' + tab));
    expect(screen.queryByRole('button', { name: /New (Change Order|Internal NCR)/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete (Change Order|Internal NCR)/ })).not.toBeInTheDocument();
    expect(mutations).toEqual([]);
  });

  it.each(['cable-list', 'cables', 'trays'])('allows imports and editing for an assigned project in %s', async (tab) => {
    projectEditable = true;
    mount('/projects/' + projectId + '?tab=' + tab);
    expect(await screen.findByRole('button', { name: 'Import from Excel' })).toBeInTheDocument();
    for (const name of ['Edit project', 'Clear project data', 'Delete project']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Export to Excel' })).toBeInTheDocument();
  });

  it('drops editing controls when navigating from an assigned to an unassigned project', async () => {
    projectEditable = true;
    const router = mount('/projects/' + projectId + '?tab=cable-list');
    await screen.findByRole('button', { name: 'Import from Excel' });
    await act(() => router.navigate('/projects/' + otherProjectId + '?tab=cable-list'));
    await screen.findByText(/P-002/);
    expect(screen.queryByRole('button', { name: 'Import from Excel' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit project' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export to Excel' })).toBeInTheDocument();
  });

  it('allows document creation and file upload in assigned projects', async () => {
    projectEditable = true;
    const router = mount('/projects/' + projectId + '?tab=change-orders');
    expect(await screen.findByRole('button', { name: 'New Change Order' })).toBeInTheDocument();
    await act(() => router.navigate('/projects/' + projectId + '?tab=files'));
    expect(await screen.findByRole('button', { name: /Upload .* file/ })).toBeInTheDocument();
  });
});
