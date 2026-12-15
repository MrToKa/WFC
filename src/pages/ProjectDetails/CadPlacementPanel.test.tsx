import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useCallback, useState, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CadPlacementPanel } from './CadPlacementPanel';

const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }));
vi.mock('@/context/ToastContext', () => ({ useToast: () => ({ showToast }) }));

vi.mock('@/api/projectTrayPurposes', () => ({
  projectTrayPurposesRequest: vi.fn(async () => [
    { name: 'Low voltage cable tray', trayCount: 9 },
    { name: 'Medium voltage cable tray', trayCount: 1 },
    { name: 'LV and I and C cable tray', trayCount: 74 },
  ]),
}));

const projectId = '00000000-0000-4000-8000-000000000001';
const modelVersionId = '00000000-0000-4000-8000-000000000002';
const designId = '00000000-0000-4000-8000-000000000003';
const catalogId = '00000000-0000-4000-8000-000000000004';
const instanceId = '00000000-0000-4000-8000-000000000005';

function mount(
  onShow: () => Promise<void>,
  onFocus = vi.fn().mockResolvedValue(undefined),
  onRemove?: (id: string) => Promise<void>,
  deleteStatus = 204,
) {
  let deleted = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, options?: RequestInit) => {
      if (options?.method === 'DELETE') {
        if (deleteStatus === 204) deleted = true;
        return {
          ok: deleteStatus === 204,
          status: deleteStatus,
          json: async () => ({ code: 'STALE_INSTANCE' }),
        };
      }
      return {
        ok: true,
        json: async () =>
          input.endsWith('/designs')
            ? { designs: [{ id: designId, modelVersionId, activeModel: true, status: 'proposed' }] }
            : input.endsWith('/instances')
              ? {
                  instances: deleted
                    ? []
                    : [
                        {
                          id: instanceId,
                          catalogItemId: catalogId,
                          partNumber: 'STRAIGHT-300',
                          manufacturer: 'Niedax',
                          revision: 1,
                          xMm: 100,
                          yMm: 200,
                          zMm: 300,
                          qx: 0,
                          qy: 0,
                          qz: 0,
                          qw: 1,
                        },
                      ],
                }
              : input.endsWith('/connections')
                ? {
                    connections:
                      onRemove && !deleted
                        ? [{ id: 'link', sourceInstanceId: instanceId, targetInstanceId: 'other' }]
                        : [],
                  }
                : { schemaVersion: 1, units: 'mm' },
      };
    }),
  );
  render(
    <FluentProvider theme={webLightTheme}>
      <CadPlacementPanel
        projectId={projectId}
        modelVersionId={modelVersionId}
        token="test-token"
        catalogue={[
          {
            id: catalogId,
            partNumber: 'STRAIGHT-300',
            manufacturer: 'Niedax',
            originalFilename: 'custom.step',
            sourceSha256: 'a'.repeat(64),
            conversionStatus: 'ready',
            materialAssetId: catalogId,
            cadRevision: 1,
          },
        ]}
        onPick={vi.fn()}
        onShow={onShow}
        onMove={vi.fn()}
        onFocus={onFocus}
        onRemove={onRemove}
      />
    </FluentProvider>,
  );
  return onFocus;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('replaces the selected section with a shared Materials revision and redraws its mesh at the same cut length', async () => {
  const replacementId = '00000000-0000-4000-8000-000000000022';
  const assetId = '00000000-0000-4000-8000-000000000023';
  const section = { id: instanceId, catalogItemId: catalogId, manufacturer: 'Niedax', partNumber: 'KL',
    revision: 3, lengthMm: 1750, xMm: 10, yMm: 30, zMm: 50, qx: 0, qy: 1, qz: 0, qw: 0 };
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    let payload: unknown;
    if (url.endsWith('/designs')) payload = { designs: [{ id: designId, modelVersionId, activeModel: true }] };
    if (url.endsWith('/instances')) payload = { instances: [{ ...section }] };
    if (url.endsWith('/connections')) payload = { connections: [] };
    if (url.endsWith('/catalog') && init?.method === 'POST') payload = { id: replacementId };
    if (url.endsWith('/replace') && init?.method === 'POST') {
      Object.assign(section, { catalogItemId: replacementId, manufacturer: 'Rowa-Moser', partNumber: 'TA', revision: 4 });
    }
    if (url.endsWith('/mesh')) payload = { part: section.partNumber };
    return { ok: true, json: async () => payload };
  });
  vi.stubGlobal('fetch', request);
  const show = vi.fn().mockResolvedValue(undefined);
  const refreshCatalogue = vi.fn().mockResolvedValue(undefined);
  render(<FluentProvider theme={webLightTheme}><CadPlacementPanel projectId={projectId} modelVersionId={modelVersionId}
    token="test" newTrayMode={false} onPick={vi.fn()} onMove={vi.fn()} onShow={show} onCatalogueChanged={refreshCatalogue}
    catalogue={[{ id: catalogId, partNumber: 'KL', manufacturer: 'Niedax', componentKind: 'straight',
      originalFilename: 'kl.step', sourceSha256: 'a'.repeat(64), materialAssetId: catalogId, conversionStatus: 'ready' }]}
    materials={[{ id: replacementId, manufacturer: 'Rowa-Moser', partNumber: 'TA', name: 'TA', familyId: 'ladder',
      familyName: 'Ladder', componentKind: 'straight', latestAssetId: assetId, latestRevision: 2,
      materialTrayId: null, widthMm: 600, heightMm: 60, lengthMm: 6000 }]}/>
  </FluentProvider>);
  await waitFor(() => expect(show).toHaveBeenCalledOnce());
  fireEvent.click(await screen.findByRole('button', { name: /Niedax KL.*1750/ }));
  fireEvent.change(screen.getByLabelText('Replacement component'), { target: { value: assetId } });
  fireEvent.click(screen.getByRole('button', { name: 'Replace section' }));
  await screen.findByText('Replaced Niedax KL with Rowa-Moser TA.');
  expect(refreshCatalogue).toHaveBeenCalledOnce();
  const write = request.mock.calls.find(([url]) => url.endsWith(`/instances/${instanceId}/replace`));
  expect(JSON.parse(String(write?.[1]?.body))).toEqual({ catalogItemId: replacementId, expectedRevision: 3, expectedRouteId: null });
  await waitFor(() => expect(show).toHaveBeenCalledWith(instanceId, { part: 'TA' }, {
    positionMm: { x: 10, y: 30, z: 50 }, rotation: { x: 0, y: 1, z: 0, w: 0 },
  }));
  expect(await screen.findByRole('button', { name: /Rowa-Moser TA.*1750/ })).toBeVisible();
});

function mountManualPlacement(withRoute = false, failRefresh = false, withRevision = false) {
  const routeId = '00000000-0000-4000-8000-000000000080';
  const revisionId = '00000000-0000-4000-8000-000000000081';
  const revisionInstanceId = '00000000-0000-4000-8000-000000000082';
  const row = { id: instanceId, catalogItemId: catalogId, partNumber: 'CUSTOM-SECTION', manufacturer: 'Niedax',
    revision: 1, xMm: 100, yMm: 200, zMm: 300, qx: 0, qy: 0, qz: 0, qw: 1 };
  const route = { id: routeId, name: 'ANCHOR-ROUTE', tag: 'ANCHOR-ROUTE', color: '#112233',
    purpose: 'Low voltage cable tray', revision: 1, status: withRevision ? 'published' : 'draft', instanceIds: [instanceId], projectTrayId: null };
  const revision = { ...route, id: revisionId, name: 'DRAFT-REVISION', tag: 'DRAFT-REVISION',
    status: 'draft', instanceIds: [revisionInstanceId], revisionOfRouteId: route.id, revisionOfRouteName: route.name };
  let saved = false;
  const json = (payload: unknown) => ({ ok: true, json: async () => structuredClone(payload) });
  const request = vi.fn(async (url: string, options?: RequestInit) => {
    if (url.endsWith('/translate-selection') && options?.method === 'POST') {
      const input = JSON.parse(String(options.body));
      row.xMm = input.targetPointMm.x - input.anchor.localPointMm.x;
      row.yMm = input.targetPointMm.y - input.anchor.localPointMm.y;
      row.zMm = input.targetPointMm.z - input.anchor.localPointMm.z;
      row.revision++; route.revision++; saved = true;
      return json({ instances: [{ id: row.id, revision: row.revision }], route: { id: routeId, revision: route.revision } });
    }
    if (url.endsWith('/designs')) {
      if (saved && failRefresh) throw new Error('Refresh connection unavailable.');
      return json({ designs: [{ id: designId, modelVersionId, activeModel: true, status: 'proposed' }] });
    }
    if (url.endsWith('/instances')) return json({ instances: [
      { ...row },
      ...(withRevision ? [{ ...row, id: revisionInstanceId, revisionDraftId: revisionId }] : []),
    ] });
    if (url.endsWith('/connections')) return json({ connections: [] });
    if (url.endsWith('/routes')) return json({ routes: withRoute ? [{ ...route }, ...(withRevision ? [revision] : [])] : [] });
    if (url.endsWith('/placement-targets')) return json({ targets: [] });
    if (url.endsWith('/auto-attachments')) return json({ status: 'network-required', attachments: [] });
    return json({ schemaVersion: 1, units: 'mm' });
  });
  vi.stubGlobal('fetch', request);
  const onShow = vi.fn<ComponentProps<typeof CadPlacementPanel>['onShow']>().mockResolvedValue(undefined);
  const onMove = vi.fn<ComponentProps<typeof CadPlacementPanel>['onMove']>().mockResolvedValue(undefined);
  const onRemove = vi.fn<NonNullable<ComponentProps<typeof CadPlacementPanel>['onRemove']>>().mockResolvedValue(undefined);
  const onPickPlacement = vi.fn<NonNullable<ComponentProps<typeof CadPlacementPanel>['onPickPlacement']>>()
    .mockResolvedValue({ point: [0.11, 0.22, 0.33], cadInstanceId: instanceId, derivation: 'picked-surface-point' });
  render(<FluentProvider theme={webLightTheme}><CadPlacementPanel
    projectId={projectId} modelVersionId={modelVersionId} token="test-token"
    catalogue={[{ id: catalogId, partNumber: 'CUSTOM-SECTION', manufacturer: 'Niedax', originalFilename: 'custom.step',
      sourceSha256: 'a'.repeat(64), conversionStatus: 'ready', materialAssetId: catalogId, cadRevision: 1 }]}
    onPick={vi.fn()} onPickPlacement={onPickPlacement} onShow={onShow} onMove={onMove}
    onRemove={withRevision ? onRemove : undefined}
    onColor={withRoute ? vi.fn().mockResolvedValue(undefined) : undefined}
  /></FluentProvider>);
  return { request, onShow, onMove, onRemove, onPickPlacement, routeId, revisionInstanceId };
}

async function pickManualPointAndMove(x = '1000', y = '2000', z = '3000') {
  const picker = screen.getByRole('button', { name: 'Pick moving point' });
  await waitFor(() => expect(picker).toBeEnabled());
  fireEvent.click(picker);
  await waitFor(() => expect(screen.getByLabelText('Point X (mm)')).toBeEnabled());
  for (const [axis, value] of [['X', x], ['Y', y], ['Z', z]])
    fireEvent.change(screen.getByLabelText(`Point ${axis} (mm)`), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Move and save' }));
}

describe('manual point placement integration', { timeout: 20000 }, () => {
  it('selects a route member in the 3D view for replacement', async () => {
    const { onPickPlacement } = mountManualPlacement(true);
    const routes = await screen.findByRole('region', { name: 'Saved CAD routes' });
    fireEvent.click(await within(routes).findByRole('button', { name: /ANCHOR-ROUTE · 1 components/ }, { timeout: 5000 }));
    const pick = await screen.findByRole('button', { name: 'Pick section in 3D' });
    await waitFor(() => expect(pick).toBeEnabled());
    fireEvent.click(pick);
    await screen.findByLabelText('Replacement component');
    expect(onPickPlacement).toHaveBeenCalledWith({ cadInstanceIds: [instanceId] });
  });

  it('only puts the draft copy on screen while the published route revision is selected', async () => {
    const { onShow, onRemove, revisionInstanceId } = mountManualPlacement(true, false, true);
    const routes = await screen.findByRole('region', { name: 'Saved CAD routes' });
    const revision = await within(routes).findByRole(
      'button', { name: /ANCHOR-ROUTE.*revision draft/ }, { timeout: 5000 },
    );
    await waitFor(() => expect(onShow).toHaveBeenCalledOnce());
    expect(onShow.mock.calls[0][0]).toBe(instanceId);
    fireEvent.click(revision);
    await waitFor(() => expect(onShow).toHaveBeenCalledTimes(2));
    expect(onRemove).toHaveBeenNthCalledWith(1, instanceId);
    expect(onShow.mock.calls[1][0]).toBe(revisionInstanceId);
    fireEvent.click(revision);
    await waitFor(() => expect(onShow).toHaveBeenCalledTimes(3));
    expect(onRemove).toHaveBeenNthCalledWith(2, revisionInstanceId);
    expect(onShow.mock.calls[2][0]).toBe(instanceId);
  });

  it('persists the point translation, reloads the moved mesh and clears the saved section selection', async () => {
    const { request, onShow, onMove, onPickPlacement } = mountManualPlacement();
    await waitFor(() => expect(onShow).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole('button', { name: /Niedax CUSTOM-SECTION — X/ }));
    await pickManualPointAndMove();
    await screen.findByText('Selected sections moved and saved at the destination point.');
    expect(onPickPlacement).toHaveBeenCalledWith({ cadInstanceIds: [instanceId] });
    const write = request.mock.calls.find(([url]) => url.endsWith('/translate-selection'))!;
    expect(JSON.parse(String(write[1]!.body))).toEqual({
      anchor: { instanceId, localPointMm: { x: 10, y: 20, z: 30 } },
      targetPointMm: { x: 1000, y: 2000, z: 3000 }, instances: [{ id: instanceId, expectedRevision: 1 }],
    });
    await waitFor(() => expect(onMove).toHaveBeenCalledWith(instanceId, {
      positionMm: { x: 990, y: 1980, z: 2970 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
    }));
    expect(screen.queryByRole('region', { name: 'Move by selected point' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Catalogue component')).toHaveValue('');
  });

  it('refreshes the selected route revision before the next whole-route movement', async () => {
    const { request, onShow, onPickPlacement, routeId } = mountManualPlacement(true);
    await waitFor(() => expect(onShow).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole('button', { name: /ANCHOR-ROUTE · 1 components/ }));
    expect(screen.getByLabelText('Move selection')).toHaveValue('route');
    await pickManualPointAndMove();
    await screen.findByText('Selected sections moved and saved at the destination point.');
    onPickPlacement.mockResolvedValueOnce({ point: [1, 2, 3], cadInstanceId: instanceId, derivation: 'picked-surface-point' });
    await pickManualPointAndMove('1100', '2200', '3300');
    await waitFor(() => expect(request.mock.calls.filter(([url]) => url.endsWith('/translate-selection'))).toHaveLength(2));
    const writes = request.mock.calls.filter(([url]) => url.endsWith('/translate-selection'));
    expect(JSON.parse(String(writes[1][1]!.body))).toMatchObject({
      route: { id: routeId, expectedRevision: 2 }, instances: [{ id: instanceId, expectedRevision: 2 }],
    });
  });

  it('reports a committed move whose refresh fails after clearing the section selection', async () => {
    const { onShow, request } = mountManualPlacement(false, true);
    await waitFor(() => expect(onShow).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole('button', { name: /Niedax CUSTOM-SECTION — X/ }));
    await pickManualPointAndMove();
    expect(await screen.findByText(/Position saved, but refresh failed\. Reload the view before moving again\. Refresh connection unavailable\./)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Move by selected point' })).not.toBeInTheDocument();
    expect(request.mock.calls.filter(([url]) => url.endsWith('/translate-selection'))).toHaveLength(1);
  });
});

describe('saved CAD component focus', { timeout: 20000 }, () => {
  it('waits for the display acknowledgement and focuses only the selected saved component UUID', async () => {
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const onShow = vi.fn(() => pending);
    const onFocus = mount(onShow);
    const focus = screen.getByRole('button', { name: 'Zoom to selected component' });
    expect(focus).toBeDisabled();
    fireEvent.click(await screen.findByRole('button', { name: /Niedax STRAIGHT-300 — X/ }));
    await waitFor(() => expect(onShow).toHaveBeenCalledOnce());
    expect(focus).toBeDisabled();
    await act(async () => {
      complete();
      await pending;
    });
    await waitFor(() => expect(focus).toBeEnabled());
    expect(screen.getByText('1 of 1 saved components ready in 3D')).toBeInTheDocument();
    fireEvent.click(focus);
    await waitFor(() => expect(onFocus).toHaveBeenCalledWith(instanceId));
    expect(
      await screen.findByText('Camera focused on the selected saved component.'),
    ).toBeInTheDocument();
  });

  it('keeps focus disabled when the saved mesh fails to display', async () => {
    mount(vi.fn().mockRejectedValue(new Error('Mesh unavailable')));
    fireEvent.click(await screen.findByRole('button', { name: /Niedax STRAIGHT-300 — X/ }));
    expect(await screen.findByText('3D rendering: Mesh unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zoom to selected component' })).toBeDisabled();
    expect(screen.getByText('0 of 1 saved components ready in 3D')).toBeInTheDocument();
  });
});

describe('removing a proposed CAD component', { timeout: 20000 }, () => {
  const choose = async () => {
    fireEvent.click(await screen.findByRole('button', { name: /Niedax STRAIGHT-300 — X/ }));
    const button = screen.getByRole('button', { name: 'Remove selected component' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(screen.getByRole('dialog')).toHaveTextContent('STRAIGHT-300');
  };
  it('requires selection and confirmation, and Cancel leaves the proposal untouched', async () => {
    const onRemove = vi.fn().mockResolvedValue(undefined);
    mount(vi.fn().mockResolvedValue(undefined), undefined, onRemove);
    expect(screen.getByRole('button', { name: 'Remove selected component' })).toBeDisabled();
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(vi.mocked(fetch).mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(
      false,
    );
    expect(onRemove).not.toHaveBeenCalled();
    expect(
      screen.getByText('Saved component instances: 1; saved connector relationships: 1'),
    ).toBeInTheDocument();
  });
  it('deletes only the selected revision, clears the scene and relationships, and prevents repeat deletion', async () => {
    const onRemove = vi.fn().mockResolvedValue(undefined);
    mount(vi.fn().mockResolvedValue(undefined), undefined, onRemove);
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Remove component' }));
    expect(
      await screen.findByText(
        'Component and its connector relationships removed from this proposal.',
      ),
    ).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining(`/designs/${designId}/instances/${instanceId}`),
      expect.objectContaining({ method: 'DELETE', body: JSON.stringify({ expectedRevision: 1 }) }),
    );
    expect(onRemove).toHaveBeenCalledExactlyOnceWith(instanceId);
    expect(
      screen.getByText('Saved component instances: 0; saved connector relationships: 0'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove selected component' })).toBeDisabled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('keeps the saved part and its scene when optimistic concurrency rejects the delete', async () => {
    const onRemove = vi.fn().mockResolvedValue(undefined);
    mount(vi.fn().mockResolvedValue(undefined), undefined, onRemove, 409);
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Remove component' }));
    expect(
      await screen.findByText('This component changed. Select it again before removing it.'),
    ).toBeInTheDocument();
    expect(onRemove).not.toHaveBeenCalled();
    expect(
      screen.getByText('Saved component instances: 1; saved connector relationships: 1'),
    ).toBeInTheDocument();
  });
  it('reports scene cleanup failure without restoring a successfully deleted server part', async () => {
    mount(
      vi.fn().mockResolvedValue(undefined),
      undefined,
      vi.fn().mockRejectedValue(new Error('Viewer unavailable')),
    );
    await choose();
    fireEvent.click(screen.getByRole('button', { name: 'Remove component' }));
    expect(
      await screen.findByText(
        'Component removed from the proposal. Reload the 3D view to clear its remaining display.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Saved component instances: 0; saved connector relationships: 0'),
    ).toBeInTheDocument();
  });
});

function mountScoped(
  holdFirstExport = false,
  withMetadata = false,
  unassignedOnly = false,
  verifiedPorts: boolean | 'tee' = false,
  failMembership = false,
  holdRoutes = false,
) {
  const secondId = '00000000-0000-4000-8000-000000000006';
  const freeId = '00000000-0000-4000-8000-000000000007';
  const newId = '00000000-0000-4000-8000-000000000008';
  const routeA = '00000000-0000-4000-8000-000000000060';
  const routeB = '00000000-0000-4000-8000-000000000061';
  let rows = [instanceId, secondId, freeId].map((id, index) => ({
    id,
    catalogItemId: catalogId,
    partNumber: ['A-PART', 'B-PART', 'FREE-PART'][index],
    manufacturer: 'Niedax',
    revision: 1,
    xMm: index === 0 ? 123.123456789 : index * 1000,
    yMm: 200,
    zMm: 300,
    qx: 0,
    qy: 0,
    qz: 0,
    qw: 1,
  }));
  const groups = [
    {
      id: routeA,
      name: 'A-ROUTE',
      tag: 'A-ROUTE',
      color: '#16A34A',
      purpose: 'Low voltage cable tray',
      revision: 1,
      status: 'draft',
      instanceIds: [instanceId],
      projectTrayId: null,
    },
    {
      id: routeB,
      name: 'B-ROUTE',
      tag: 'B-ROUTE',
      color: '#3B82F6',
      purpose: 'Low voltage cable tray',
      revision: 1,
      status: 'draft',
      instanceIds: [secondId],
      projectTrayId: null,
    },
  ];
  if (unassignedOnly) {
    rows = rows.slice(0, 1);
    groups.splice(0);
  }
  const onShow = vi.fn(async () => {}),
    onRemove = vi.fn(async () => {}),
    onColor = vi.fn(async () => {});
  const onProperties = vi.fn<NonNullable<ComponentProps<typeof CadPlacementPanel>['onProperties']>>(
    async () => {},
  );
  const onMove = vi.fn(async () => {}),
    onPick = vi.fn();
  const onVisibility = vi.fn(async (_id: string, _visible: boolean) => {});
  const downloads: string[] = [];
  let finishRoutes: (() => void) | undefined;
  let finishExport: ((response: unknown) => void) | undefined;
  const exportResponse = { ok: true, blob: async () => new Blob(['test export']) };
  const jsonResponse = (data: unknown) => {
    const snapshot = structuredClone(data);
    return { ok: true, json: async () => structuredClone(snapshot) };
  };
  const request = vi.fn(async (url: string, options: RequestInit = {}) => {
    if (holdRoutes && url.endsWith('/routes') && !options.method) {
      return new Promise((resolve) => { finishRoutes = () => resolve(jsonResponse({ routes: groups })); });
    }
    if (url.includes('/instances/') && options?.method === 'PATCH') {
      const row = rows.find((row) => url.endsWith('/' + row.id));
      if (!row) throw new Error('Unknown test component');
      const input = JSON.parse(String(options.body));
      Object.assign(row, {
        xMm: input.transform.positionMm.x,
        yMm: input.transform.positionMm.y,
        zMm: input.transform.positionMm.z,
        revision: row.revision + 1,
      });
      return jsonResponse({ id: row.id, revision: row.revision });
    }
    if (/\/(assembly\.step|materials\.csv)(?:\?|$)/.test(url)) {
      if (holdFirstExport) {
        holdFirstExport = false;
        return new Promise((resolve) => {
          finishExport = resolve;
        });
      }
      return exportResponse;
    }
    if (url.endsWith('/instances') && options?.method === 'POST') {
      const input = JSON.parse(String(options.body));
      rows = [
        ...rows,
        {
          ...rows[2],
          id: newId,
          partNumber: 'NEW-PART',
          xMm: input.transform.positionMm.x,
          yMm: input.transform.positionMm.y,
          zMm: input.transform.positionMm.z,
        },
      ];
      return jsonResponse({ id: newId });
    }
    if (url.endsWith('/sections') && options?.method === 'POST') {
      const input = JSON.parse(String(options.body));
      const source = groups.find((row) => row.id === input.sourceRouteId)!;
      const target = groups.find((row) => url.endsWith(`/${row.id}/sections`))!;
      source.instanceIds = source.instanceIds.filter((id) => id !== input.instanceId);
      source.revision++;
      target.instanceIds.push(input.instanceId);
      target.revision++;
      return jsonResponse({ route: target });
    }
    if (url.includes('/routes/') && options?.method === 'PATCH') {
      if (failMembership) {
        failMembership = false;
        return { ok: false, status: 409, json: async () => ({ code: 'STALE_ROUTE' }) };
      }
      const route = groups.find((row) => url.endsWith('/' + row.id));
      if (!route) throw new Error('Unknown test route');
      Object.assign(route, JSON.parse(String(options.body)), { revision: route.revision + 1 });
      return jsonResponse({ route });
    }
    if (url.endsWith('/routes') && options?.method === 'POST') {
      const input = JSON.parse(String(options.body));
      const route = {
        ...groups[0],
        ...input,
        id: '00000000-0000-4000-8000-000000000062',
        tag: input.name,
      };
      groups.push(route);
      return jsonResponse({ route });
    }
    return jsonResponse(
      url.endsWith('/designs')
        ? { designs: [{ id: designId, modelVersionId, activeModel: true, status: 'proposed' }] }
        : url.endsWith('/instances')
          ? {
              instances: rows.map((row) => {
                if (!withMetadata) return row;
                const group = groups.find((group) => group.instanceIds.includes(row.id));
                const route = {
                  id: group?.id ?? null,
                  name: group?.name ?? 'Unassigned components',
                  purpose: group?.purpose ?? null,
                };
                return {
                  ...row,
                  route,
                  metadata: {
                    instanceId: row.id,
                    name: route.name + ' / ' + row.id,
                    actualLengthMm: 6000,
                    widthMm: 300,
                    heightMm: 60,
                    partNumber: row.partNumber,
                    manufacturer: row.manufacturer,
                    purpose: route.purpose,
                    componentKind: 'straight',
                    cadAssetId: catalogId,
                    cadRevision: 1,
                  },
                };
              }),
            }
          : url.endsWith('/connections')
            ? { connections: [] }
            : url.endsWith('/routes')
              ? { routes: groups }
              : url.endsWith('/auto-attachments')
                ? { status: 'network-required', attachments: [] }
                : { schemaVersion: 1, units: 'mm' },
    );
  });
  vi.stubGlobal('fetch', request);
  const NativeURL = URL;
  vi.stubGlobal(
    'URL',
    class extends NativeURL {
      static createObjectURL = vi.fn(() => 'blob:test-export');
      static revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  function Harness() {
    const [newTrayMode, setMode] = useState(false),
      [epoch, setEpoch] = useState(0),
      [busy, setBusy] = useState(false);
    const open = useCallback(() => {
      setMode(true);
      setEpoch((value) => value + 1);
    }, []);
    const close = useCallback(() => setMode(false), []);
    return (
      <FluentProvider theme={webLightTheme}>
        <button disabled={busy} onClick={open}>
          Begin new tray
        </button>
        <CadPlacementPanel
          projectId={projectId}
          modelVersionId={modelVersionId}
          token="test-token"
          catalogue={[
            {
              id: catalogId,
              partNumber: 'SOURCE-PART',
              manufacturer: 'Niedax',
              originalFilename:
                verifiedPorts === 'tee'
                  ? 'NDX_KLT_60-303_MED_214.step'
                  : verifiedPorts
                    ? 'NDX_KL_100-203_F_MED_214.step'
                    : 'custom.step',
              sourceSha256:
                verifiedPorts === 'tee'
                  ? 'd2d9934607cc4a8aac6331e732522541fe23afce08a4c621685092188b5d936f'
                  : verifiedPorts
                    ? '0b0afd99c5be6ea619859897c91e5439f7d8e8c64e61ef44f808d09b54b4599c'
                    : 'a'.repeat(64),
              componentKind: 'straight',
              conversionStatus: 'ready',
              materialAssetId: catalogId,
              cadRevision: 1,
            },
          ]}
          onPick={onPick}
          onShow={onShow}
          onMove={onMove}
          onRemove={onRemove}
          onColor={onColor}
          onProperties={withMetadata ? onProperties : undefined}
          onVisibility={onVisibility}
          newTrayMode={newTrayMode}
          newTrayEpoch={epoch}
          onNewTray={open}
          onCloseNewTray={close}
          onBusyChange={setBusy}
        />
      </FluentProvider>
    );
  }
  render(<Harness />);
  return {
    request,
    onShow,
    onRemove,
    onProperties,
    onVisibility,
    downloads,
    routeA,
    routeB,
    newId,
    freeId,
    finishRoutes: () => {
      holdRoutes = false;
      if (!finishRoutes) throw new Error('No route request is pending');
      finishRoutes();
    },
    finishExport: () => {
      if (!finishExport) throw new Error('No export is pending');
      finishExport(exportResponse);
    },
  };
}

describe('saved route component scope and exports', { timeout: 20000 }, () => {
  it('explains placement constraints without writing or reloading saved geometry', async () => {
    const fixture = mountScoped();
    await waitFor(() => expect(fixture.onShow).toHaveBeenCalledTimes(3));
    const selection = screen.getByRole('region', { name: 'Component selection' });
    const component = await within(selection).findByRole('button', { name: /FREE-PART/ });
    fireEvent.click(component);
    expect(component).toHaveAttribute('aria-pressed', 'true');
    expect(within(selection).getByText(/placement revision 1 · STEP revision 1/)).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Geometry checks' })).toBeVisible();
    const save = screen.getByRole('button', { name: 'Update saved position' });
    const x = screen.getByLabelText('x');
    for (const value of ['', '1000000001', '-1000000001']) {
      fireEvent.change(x, { target: { value } });
      expect(save).toBeDisabled();
      expect(screen.getByText('Correct the highlighted coordinates before saving.')).toBeVisible();
      fireEvent.submit(screen.getByRole('form', { name: 'Save component position' }));
    }
    fireEvent.change(x, { target: { value: '-1000000000' } });
    expect(save).toBeEnabled();
    expect(fixture.request.mock.calls.some(([, options]) => options?.method)).toBe(false);
    expect(fixture.onShow).toHaveBeenCalledTimes(3);
  });

  it('identifies connected components and explains the individual placement lock', async () => {
    mount(vi.fn().mockResolvedValue(undefined), undefined, vi.fn());
    fireEvent.click(await screen.findByRole('button', { name: /STRAIGHT-300/ }));
    expect(screen.getByRole('button', { name: 'Update saved position' })).toBeDisabled();
    expect(screen.getByText('Disconnect this section before changing its individual position.')).toBeVisible();
    const links = screen.getByRole('region', { name: 'Component connections' });
    expect(within(links).getByText(/STRAIGHT-300 · 00000000 ↔ other/)).toBeVisible();
    expect(within(links).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
  });

  it('offers all three tee connectors when continuing a saved route and saves the selected branch', async () => {
    const fixture = mountScoped(false, false, false, 'tee');
    fireEvent.click(
      await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }, { timeout: 10000 }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'New section' }));
    fireEvent.change(screen.getByLabelText('Catalogue component'), {
      target: { value: catalogId },
    });
    expect(screen.getByRole('region', { name: 'Connector snap' })).toBeInTheDocument();
    expect(within(screen.getByLabelText('Source connector')).getAllByRole('option')).toHaveLength(
      4,
    );
    fireEvent.change(screen.getByLabelText('Snap target'), { target: { value: instanceId } });
    fireEvent.change(screen.getByLabelText('Target connector'), { target: { value: 'end' } });
    fireEvent.change(screen.getByLabelText('Source connector'), { target: { value: 'branch' } });
    fireEvent.click(screen.getByRole('button', { name: 'Snap to connector' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save new component' }));
    await screen.findByRole('button', { name: /A-ROUTE · 2 components/ }, { timeout: 10000 });
    const connection = fixture.request.mock.calls.find(
      ([url, options]) => url.endsWith('/connections') && options?.method === 'POST',
    );
    expect(JSON.parse(String(connection?.[1]?.body))).toEqual({
      sourceInstanceId: fixture.newId,
      sourcePortName: 'branch',
      targetInstanceId: instanceId,
      targetPortName: 'end',
    });
    expect(screen.getByText('Selected route: A-ROUTE')).toBeInTheDocument();
  });

  it('explains unavailable snap for an unverified STEP revision', async () => {
    mountScoped();
    fireEvent.click(
      await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }, { timeout: 10000 }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'New section' }));
    fireEvent.change(screen.getByLabelText('Catalogue component'), {
      target: { value: catalogId },
    });
    expect(
      screen.getByText(/Connector snap is unavailable for this STEP revision/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Connector snap' })).not.toBeInTheDocument();
  });

  it('toggles the route name to return to unassigned components and select a free component', async () => {
    const fixture = mountScoped();
    await waitFor(() => expect(fixture.onShow).toHaveBeenCalledTimes(3));
    const route = await screen.findByRole('button', { name: /A-ROUTE · 1 components/ });
    const list = screen.getByRole('list', { name: 'Placed tray components' });
    expect(route).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(route);
    expect(route).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(list).getByRole('button', { name: /A-PART/ }));
    expect(screen.getByRole('button', { name: 'Update saved position' })).toBeInTheDocument();
    fireEvent.click(route);
    expect(route).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText('Selected route: A-ROUTE')).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Save component position' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export selected tray STEP' })).toBeDisabled();
    expect(within(list).queryByRole('button', { name: /A-PART/ })).not.toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: /FREE-PART/ }));
    expect(screen.getByLabelText('x')).toHaveValue(2000);
    fireEvent.click(route);
    expect(route).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Include component ' + instanceId)).toBeChecked();
    expect(within(list).queryByRole('button', { name: /FREE-PART/ })).not.toBeInTheDocument();
    expect(
      fixture.request.mock.calls.some(
        ([, options]) => options?.method === 'POST' || options?.method === 'PATCH',
      ),
    ).toBe(false);
    await act(async () => {});
  });
  it('moves an assigned section to the selected route and refreshes both memberships', async () => {
    const fixture = mountScoped();
    await waitFor(() => expect(fixture.onShow).toHaveBeenCalledTimes(3));
    fireEvent.click(await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add existing section' }));
    const panel = screen.getByRole('region', { name: 'Add existing section' });
    fireEvent.click(within(panel).getByRole('radio', { name: /B-PART.*B-ROUTE/ }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Add section' }));
    await screen.findByText('Section moved from B-ROUTE to A-ROUTE.');
    expect(screen.getByRole('button', { name: /A-ROUTE · 2 components/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /B-ROUTE · 0 components/ })).toBeInTheDocument();
    expect(screen.getByText('Selected route: A-ROUTE')).toBeInTheDocument();
    const move = fixture.request.mock.calls.find(
      ([url, options]) => url.endsWith('/sections') && options?.method === 'POST',
    );
    expect(JSON.parse(String(move?.[1]?.body))).toMatchObject({
      sourceRouteId: fixture.routeB,
      expectedRevision: 1,
      expectedSourceRevision: 1,
    });
    fireEvent.click(screen.getByRole('button', { name: /B-ROUTE · 0 components/ }));
    expect(
      within(screen.getByRole('list', { name: 'Placed tray components' })).queryAllByRole('button'),
    ).toHaveLength(0);
    await act(async () => {});
  });
  it('keeps a saved section available after membership refusal without creating it twice', async () => {
    const fixture = mountScoped(false, false, false, false, true);
    await act(async () => {});
    fireEvent.click(await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }));
    fireEvent.click(screen.getByRole('button', { name: 'New section' }));
    fireEvent.change(screen.getByLabelText('Catalogue component'), {
      target: { value: catalogId },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save new component' }));
    await screen.findByText(/Section saved, but could not add it to A-ROUTE: STALE_ROUTE/);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Add existing section' })).toBeEnabled(),
    );
    expect(screen.getByText('Selected route: A-ROUTE')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save new component' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add existing section' }));
    const panel = screen.getByRole('region', { name: 'Add existing section' });
    fireEvent.click(within(panel).getByRole('radio', { name: /NEW-PART/ }));
    fireEvent.click(within(panel).getByRole('button', { name: 'Add section' }));
    await screen.findByRole('button', { name: /A-ROUTE · 2 components/ });
    expect(
      fixture.request.mock.calls.filter(
        ([url, options]) => url.endsWith('/instances') && options?.method === 'POST',
      ),
    ).toHaveLength(1);
  });
  it('adds a new snapped section to the selected route and retains its selection', async () => {
    const fixture = mountScoped(false, true, false, true);
    await act(async () => {});
    fireEvent.click(await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'New section' })).toBeEnabled());
    await waitFor(() => expect(screen.getByRole('button', { name: 'New section' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'New section' }));
    fireEvent.change(screen.getByLabelText('Catalogue component'), {
      target: { value: catalogId },
    });
    const targets = screen.getByLabelText('Snap target');
    expect(within(targets).getAllByRole('option')).toHaveLength(2);
    fireEvent.change(targets, { target: { value: instanceId } });
    fireEvent.change(screen.getByLabelText('Target connector'), { target: { value: 'end' } });
    fireEvent.change(screen.getByLabelText('Source connector'), { target: { value: 'start' } });
    fireEvent.click(screen.getByRole('button', { name: 'Snap to connector' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save new component' }));
    await screen.findByRole('button', { name: /A-ROUTE · 2 components/ }, { timeout: 10000 });
    expect(screen.getByText('Selected route: A-ROUTE')).toBeInTheDocument();
    expect(screen.getByText('Components in A-ROUTE: 2')).toBeInTheDocument();
    const membership = fixture.request.mock.calls.find(
      ([url, options]) => url.endsWith(`/routes/${fixture.routeA}`) && options?.method === 'PATCH',
    );
    expect(JSON.parse(String(membership?.[1]?.body))).toMatchObject({
      instanceIds: [instanceId, fixture.newId],
      expectedRevision: 1,
    });
    const connection = fixture.request.mock.calls.find(
      ([url, options]) => url.endsWith('/connections') && options?.method === 'POST',
    );
    expect(JSON.parse(String(connection?.[1]?.body))).toEqual({
      sourceInstanceId: fixture.newId,
      sourcePortName: 'start',
      targetInstanceId: instanceId,
      targetPortName: 'end',
    });
    expect(screen.getByRole('button', { name: 'New section' })).toBeEnabled();
  });

  it('shows and hides a free section before adding it, preserving the route and next revision', async () => {
    const fixture = mountScoped();
    await waitFor(() => expect(fixture.onShow).toHaveBeenCalledTimes(3));
    fireEvent.click(await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Add existing section' }));
    const dialog = screen.getByRole('region', { name: 'Add existing section' });
    expect(within(dialog).getAllByRole('radio')).toHaveLength(2);
    fireEvent.click(within(dialog).getByRole('button', { name: `Hide section ${fixture.freeId}` }));
    await within(dialog).findByRole('button', { name: `Show section ${fixture.freeId}` });
    expect(fixture.onVisibility).toHaveBeenLastCalledWith(fixture.freeId, false);
    expect(fixture.request.mock.calls.some(([, options]) => options?.method === 'PATCH')).toBe(
      false,
    );
    fireEvent.click(within(dialog).getByRole('radio', { name: /FREE-PART/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add section' }));
    await screen.findByRole('button', { name: /A-ROUTE · 2 components/ });
    expect(fixture.onVisibility).toHaveBeenLastCalledWith(fixture.freeId, true);
    expect(screen.getByText('Components in A-ROUTE: 2')).toBeInTheDocument();
    expect(
      fixture.request.mock.calls.some(
        ([url, options]) => url.endsWith('/instances') && options?.method === 'POST',
      ),
    ).toBe(false);
    await waitFor(() => expect(screen.getByRole('button', { name: 'New section' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'New section' }));
    fireEvent.change(screen.getByLabelText('Catalogue component'), {
      target: { value: catalogId },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save new component' }));
    await screen.findByRole('button', { name: /A-ROUTE · 3 components/ }, { timeout: 10000 });
    const patches = fixture.request.mock.calls.filter(
      ([url, options]) => url.endsWith(`/routes/${fixture.routeA}`) && options?.method === 'PATCH',
    );
    expect(JSON.parse(String(patches[1][1]?.body))).toMatchObject({
      expectedRevision: 2,
      instanceIds: [instanceId, fixture.freeId, fixture.newId],
    });
  });
  it('opens and updates a saved unassigned component after reload without creating a tray', async () => {
    const fixture = mountScoped(false, false, true);
    await waitFor(() => expect(fixture.onShow).toHaveBeenCalledOnce());
    expect(
      screen.getByText(/Unassigned components: 1\. Select a component to edit/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Save component position' })).not.toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Placed tray components' });
    fireEvent.click(within(list).getByRole('button', { name: /A-PART/ }));
    expect(screen.getByLabelText('x')).toHaveValue(123.123456789);
    expect(screen.queryByLabelText('Catalogue component')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('x'), { target: { value: '456.75' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update saved position' }));
    await waitFor(() =>
      expect(within(list).getByRole('button', { name: /A-PART — X 456.75/ })).toBeInTheDocument(),
    );
    const saved = fixture.request.mock.calls.find(
      ([url, options]) => url.endsWith(`/instances/${instanceId}`) && options?.method === 'PATCH',
    );
    expect(JSON.parse(String(saved?.[1]?.body))).toEqual(
      expect.objectContaining({
        expectedRevision: 1,
        transform: expect.objectContaining({ positionMm: { x: 456.75, y: 200, z: 300 } }),
      }),
    );
    expect(fixture.request.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(
      false,
    );
    expect(fixture.onRemove).not.toHaveBeenCalled();
    await act(async () => {});
  });

  it('keeps assigned sections out of CAD routes while the route list is still loading', async () => {
    const fixture = mountScoped(false, true, false, false, false, true);
    const list = screen.getByRole('list', { name: 'Placed tray components' });
    expect(await within(list).findByRole('button', { name: /FREE-PART/ })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'CAD routes' })).toBeVisible();
    expect(within(list).queryByRole('button', { name: /A-PART|B-PART/ })).toBeNull();
    await act(async () => { fixture.finishRoutes(); });
    fireEvent.click(await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }));
    expect(within(list).getByRole('button', { name: /A-PART/ })).toBeVisible();
    expect(within(list).queryByRole('button', { name: /FREE-PART|B-PART/ })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'CAD routes' })).toBeNull();
  });

  it('shows unassigned components by default while keeping named-route members scoped', async () => {
    mountScoped();
    const list = screen.getByRole('list', { name: 'Placed tray components' });
    expect(await within(list).findByRole('button', { name: /FREE-PART/ })).toBeInTheDocument();
    await screen.findByRole('button', { name: /A-ROUTE · 1 components/ });
    // Route membership reaches the parent after the route buttons render.
    await waitFor(() => {
      expect(within(list).queryAllByRole('button', { name: /A-PART|B-PART/ })).toHaveLength(0);
      expect(within(list).getByRole('button', { name: /FREE-PART/ })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: /A-ROUTE · 1 components/ }));
    expect(within(list).getByRole('button', { name: /A-PART/ })).toBeInTheDocument();
    expect(
      within(list).queryByRole('button', { name: /FREE-PART|B-PART/ }),
    ).not.toBeInTheDocument();
    await act(async () => {});
  });

  it('refreshes canonical properties after a route Purpose edit without recreating saved geometry', async () => {
    const fixture = mountScoped(false, true);
    await waitFor(() => expect(fixture.onProperties).toHaveBeenCalledTimes(3));
    expect(fixture.onProperties.mock.calls[0]).toEqual([
      instanceId,
      expect.objectContaining({ widthMm: 300, heightMm: 60, purpose: 'Low voltage cable tray' }),
      expect.objectContaining({ name: 'A-ROUTE' }),
    ]);
    // Select immediately after metadata delivery, while initial draft effects
    // can still be pending. They must not erase the saved route's membership.
    fireEvent.click(await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }));
    await waitFor(() =>
      expect(screen.getByLabelText('Include component ' + instanceId)).toBeChecked(),
    );
    fireEvent.change(screen.getByLabelText('Route purpose'), {
      target: { value: 'Medium voltage cable tray' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText('Route saved. Its colour is applied to all member components.');
    const saved = fixture.request.mock.calls.find(
      ([url, options]) => url.endsWith(`/routes/${fixture.routeA}`) && options?.method === 'PATCH',
    );
    expect(JSON.parse(String(saved?.[1]?.body))).toEqual(
      expect.objectContaining({ instanceIds: [instanceId], purpose: 'Medium voltage cable tray' }),
    );
    await waitFor(() =>
      expect(
        fixture.onProperties.mock.calls.some(
          (call) => call[0] === instanceId && call[1].purpose === 'Medium voltage cable tray',
        ),
      ).toBe(true),
    );
    expect(fixture.onShow).toHaveBeenCalledTimes(3);
    await act(async () => {});
  });

  it('filters the component list by route while keeping every saved mesh in the scene and exact editor coordinates', async () => {
    const fixture = mountScoped();
    await waitFor(() => expect(fixture.onShow).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole('form', { name: 'Save component position' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Catalogue component')).not.toBeInTheDocument();
    fireEvent.click(
      await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }, { timeout: 10000 }),
    );
    const list = screen.getByRole('list', { name: 'Placed tray components' });
    expect(
      within(list).getByRole('button', { name: /A-PART — X 123.123, Y 200, Z 300/ }),
    ).toBeInTheDocument();
    expect(within(list).queryByText(/B-PART|FREE-PART/)).not.toBeInTheDocument();
    expect(screen.getByText('Components in A-ROUTE: 1')).toBeInTheDocument();
    expect(screen.queryByLabelText(`Include component ${fixture.freeId}`)).not.toBeInTheDocument();
    fireEvent.click(within(list).getByRole('button', { name: /A-PART/ }));
    expect(screen.getByLabelText('x')).toHaveValue(123.123456789);
    expect(screen.queryByLabelText('Catalogue component')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /B-ROUTE · 1 components/ }));
    expect(within(list).getByRole('button', { name: /B-PART/ })).toBeInTheDocument();
    expect(within(list).queryByText(/A-PART|FREE-PART/)).not.toBeInTheDocument();
    expect(screen.queryByRole('form', { name: 'Save component position' })).not.toBeInTheDocument();
    expect(fixture.onShow).toHaveBeenCalledTimes(3);
    expect(fixture.onRemove).not.toHaveBeenCalled();
    await act(async () => {});
  });

  it('starts a new tray with unassigned parts and automatically groups only newly placed components', async () => {
    const fixture = mountScoped();
    fireEvent.click(
      await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }, { timeout: 10000 }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Begin new tray' }));
    const list = screen.getByRole('list', { name: 'Placed tray components' });
    expect(screen.getByRole('button', { name: 'New section' })).toBeEnabled();
    expect(within(list).getByRole('button', { name: /FREE-PART/ })).toBeInTheDocument();
    expect(within(list).queryByText(/A-PART|B-PART/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(`Include component ${instanceId}`)).not.toBeInTheDocument();
    expect(screen.getByLabelText(`Include component ${fixture.freeId}`)).not.toBeChecked();
    fireEvent.change(screen.getByLabelText('Catalogue component'), {
      target: { value: catalogId },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save new component' }));
    await waitFor(() =>
      expect(screen.getByLabelText(`Include component ${fixture.newId}`)).toBeChecked(),
    );
    expect(screen.getByLabelText(`Include component ${fixture.freeId}`)).not.toBeChecked();
    await waitFor(() => expect(screen.getByRole('button', { name: 'New section' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'New section' }));
    expect(screen.queryByRole('button', { name: 'Update saved position' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Catalogue component')).toHaveValue('');
    fireEvent.change(screen.getByLabelText('Catalogue component'), {
      target: { value: catalogId },
    });
    expect(screen.getByRole('button', { name: 'Save new component' })).toBeEnabled();
    expect(screen.getByLabelText('x')).toHaveValue(0);
    expect(screen.getByLabelText(`Include component ${fixture.newId}`)).toBeChecked();
    fireEvent.change(screen.getByLabelText('Route name'), { target: { value: 'NEW-ROUTE' } });
    fireEvent.change(screen.getByLabelText('Route purpose'), {
      target: { value: 'Low voltage cable tray' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByRole('button', { name: /NEW-ROUTE · 1 components/ });
    const saved = fixture.request.mock.calls.find(
      ([url, options]) => url.endsWith('/routes') && options?.method === 'POST',
    );
    expect(JSON.parse(String(saved?.[1]?.body)).instanceIds).toEqual([fixture.newId]);
    expect(screen.queryByLabelText('Catalogue component')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New route' })).not.toBeInTheDocument();
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Begin new tray' })).toBeEnabled(),
      { timeout: 10000 },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Begin new tray' }));
    expect(within(list).getByRole('button', { name: /FREE-PART/ })).toBeInTheDocument();
    expect(within(list).queryByText(/NEW-PART|A-PART|B-PART/)).not.toBeInTheDocument();
    expect(fixture.onRemove).not.toHaveBeenCalled();
    await act(async () => {});
  }, 40000);

  it('exports the selected saved route separately from all placements, locks races and disables dirty selected exports', async () => {
    const fixture = mountScoped(true);
    const exportPanel = within(screen.getByRole('group', { name: 'CAD exports' }));
    const timers = vi.spyOn(window, 'setTimeout');
    await waitFor(() => expect(fixture.onShow).toHaveBeenCalledTimes(3));
    expect(exportPanel.getByRole('button', { name: 'Export selected tray STEP' })).toBeDisabled();
    fireEvent.click(await screen.findByRole('button', { name: /A-ROUTE · 1 components/ }));
    await waitFor(() =>
      expect(exportPanel.getByRole('button', { name: 'Export selected tray STEP' })).toBeEnabled(),
    );
    fireEvent.click(exportPanel.getByRole('button', { name: 'Export selected tray STEP' }));
    await waitFor(() =>
      expect(
        fixture.request.mock.calls.some(([url]) =>
          url.endsWith(`assembly.step?routeId=${fixture.routeA}`),
        ),
      ).toBe(true),
    );
    expect(screen.getByRole('button', { name: /B-ROUTE · 1 components/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Begin new tray' })).toBeDisabled();
    expect(exportPanel.getByRole('button', { name: 'Export all STEP' })).toBeDisabled();
    await act(async () => fixture.finishExport());
    await screen.findByText('Export prepared: A-ROUTE.step');
    for (const [label, filename] of [
      ['Export selected tray materials list', 'A-ROUTE-materials.csv'],
      ['Export all STEP', 'all-placed-components.step'],
      ['Export all materials list', 'all-placed-components-materials.csv'],
    ]) {
      fireEvent.click(exportPanel.getByRole('button', { name: label }));
      await screen.findByText(`Export prepared: ${filename}`);
    }
    const exports = fixture.request.mock.calls
      .filter(([url]) => /\/(assembly\.step|materials\.csv)(?:\?|$)/.test(url))
      .map(([url]) => url);
    expect(exports).toEqual([
      expect.stringContaining(`/assembly.step?routeId=${fixture.routeA}`),
      expect.stringContaining(`/materials.csv?routeId=${fixture.routeA}`),
      expect.stringMatching(/\/assembly\.step$/),
      expect.stringMatching(/\/materials\.csv$/),
    ]);
    expect(fixture.downloads).toEqual([
      'A-ROUTE.step',
      'A-ROUTE-materials.csv',
      'all-placed-components.step',
      'all-placed-components-materials.csv',
    ]);
    // Complete delayed blob cleanup while this test's URL implementation is still installed.
    timers.mock.calls.forEach(([callback, delay], index) => {
      if (delay !== 15000 || typeof callback !== 'function') return;
      window.clearTimeout(timers.mock.results[index].value);
      callback();
    });
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(fixture.downloads.length);
    fireEvent.change(screen.getByLabelText('Route name'), { target: { value: 'A-CHANGED' } });
    await waitFor(() =>
      expect(exportPanel.getByRole('button', { name: 'Export selected tray STEP' })).toBeDisabled(),
    );
    expect(
      exportPanel.getByRole('button', { name: 'Export selected tray materials list' }),
    ).toBeDisabled();
    expect(exportPanel.getByRole('button', { name: 'Export all STEP' })).toBeEnabled();
    expect(fixture.onShow).toHaveBeenCalledTimes(3);
    expect(fixture.onRemove).not.toHaveBeenCalled();
  }, 20000);
});
