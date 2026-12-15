import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project, Tray } from '@/api/client';
import { useProjectDetailsData } from './useProjectDetailsData';
import { useTraysSection } from './useTraysSection';
import { useProjectFilesSection } from './useProjectFilesSection';
import { useTrayData } from '../../TrayDetails/hooks/useTrayData';
import { TRAYS_PER_PAGE } from '../../ProjectDetails.forms';
import type { TrayDrawingResponse } from '@/api/trayDrawing';

const mocks = vi.hoisted(() => ({
  project: vi.fn(),
  updateProject: vi.fn(),
  tray: vi.fn(),
  trays: vi.fn(),
  cables: vi.fn(),
  files: vi.fn(),
  materials: vi.fn(),
  deleteTray: vi.fn(),
  drawing: vi.fn(),
}));
vi.mock('@/api/trayDrawing', () => ({ fetchTrayDrawingSnapshot: mocks.drawing }));
vi.mock('@/api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  fetchProject: mocks.project,
  updateProject: mocks.updateProject,
  fetchTray: mocks.tray,
  fetchTrays: mocks.trays,
  fetchCables: mocks.cables,
  fetchProjectFiles: mocks.files,
  fetchAllMaterialTrays: mocks.materials,
  deleteTray: mocks.deleteTray,
}));
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};
const project = (id: string): Project => ({
  id,
  projectNumber: id,
  name: id,
  customer: 'Customer',
  manager: null,
  description: null,
  connectionGap: 1,
  secondaryTrayLength: null,
  supportDistance: null,
  supportWeight: null,
  additionalBendingPercent: 10,
  endConnectionLength: 5,
  trayLoadSafetyFactor: null,
  supportDistanceOverrides: {},
  trayPurposeTemplates: {},
  cableLayout: {
    cableSpacing: null,
    considerBundleSpacingAsFree: null,
    minFreeSpacePercent: null,
    maxFreeSpacePercent: null,
    mv: null,
    power: null,
    vfd: null,
    control: null,
    customBundleRanges: null,
  },
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
});

afterEach(() => vi.restoreAllMocks());
const tray = (id: string, projectId = 'project-1'): Tray => ({
  id,
  projectId,
  name: id,
  type: null,
  purpose: null,
  widthMm: null,
  heightMm: null,
  lengthMm: null,
  includeGroundingCable: false,
  groundingCableTypeId: null,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.project.mockImplementation((id) => Promise.resolve({ project: project(id) }));
  mocks.tray.mockImplementation((projectId, id) => Promise.resolve({ tray: tray(id, projectId) }));
  mocks.trays.mockResolvedValue({ trays: [] });
  mocks.cables.mockResolvedValue({ cables: [] });
  mocks.files.mockResolvedValue({ files: [] });
  mocks.materials.mockResolvedValue({ trays: [] });
});

describe('project data loading', () => {
  it('keeps the confirmed project trigger and its change log when an older refresh resolves', async () => {
    const original = { ...project('same'), secondaryTriggerDistance: 2 };
    const updated = { ...original, secondaryTriggerDistance: 1.5,
      changeLog: [{ id: 'entry', userId: 'editor', userName: 'Editor', changedAt: '2026-01-01',
        changes: ['SECONDARY trigger distance changed'] }] };
    const pending = deferred<{ project: Project }>();
    mocks.project.mockResolvedValueOnce({ project: original }).mockReturnValueOnce(pending.promise);
    mocks.updateProject.mockResolvedValue({ project: updated });
    const { result } = renderHook(() => useProjectDetailsData({ projectId: 'same', token: 'login' }));
    await waitFor(() => expect(result.current.project).toEqual(original));
    act(() => { void result.current.reloadProject({ showSpinner: false }); });
    await act(async () => result.current.saveSecondaryTriggerDistance(1.5));
    expect(mocks.updateProject).toHaveBeenCalledExactlyOnceWith('login', 'same', { secondaryTriggerDistance: 1.5 });
    await act(async () => pending.resolve({ project: original }));
    expect(result.current.project).toEqual(updated);
  });

  it('hides the old login grant until the same project is loaded for the new token', async () => {
    const pending = deferred<{ project: Project }>();
    mocks.project.mockResolvedValueOnce({ project: { ...project('same'), canEdit: true } });
    mocks.project.mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(({ token }) => useProjectDetailsData({ projectId: 'same', token }), {
      initialProps: { token: 'first-login' },
    });
    await waitFor(() => expect(result.current.project?.canEdit).toBe(true));
    rerender({ token: 'second-login' });
    expect(result.current.project).toBeNull();
    expect(result.current.formattedDates).toBeNull();
    expect(result.current.projectLoading).toBe(true);
    await act(async () => pending.resolve({ project: { ...project('same'), canEdit: false } }));
    expect(result.current.project?.canEdit).toBe(false);
    expect(result.current.projectLoading).toBe(false);
    expect(mocks.project).toHaveBeenCalledTimes(2);
  });

  it('ignores an old login response after a new-token project request finishes', async () => {
    const pending = deferred<{ project: Project }>();
    mocks.project.mockReturnValueOnce(pending.promise);
    mocks.project.mockResolvedValueOnce({ project: { ...project('same'), canEdit: false } });
    const { result, rerender } = renderHook(({ token }) => useProjectDetailsData({ projectId: 'same', token }), {
      initialProps: { token: 'first-login' },
    });
    rerender({ token: 'second-login' });
    await waitFor(() => expect(result.current.project?.canEdit).toBe(false));
    await act(async () => pending.resolve({ project: { ...project('same'), canEdit: true } }));
    expect(result.current.project?.canEdit).toBe(false);
  });

  it('keeps the current project when an older route request completes later', async () => {
    const pending = deferred<{ project: Project }>();
    mocks.project.mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(({ id }) => useProjectDetailsData({ projectId: id }), {
      initialProps: { id: 'old' },
    });
    rerender({ id: 'new' });
    await waitFor(() => expect(result.current.project?.id).toBe('new'));
    await act(async () => pending.resolve({ project: project('old') }));
    expect(result.current.project?.id).toBe('new');
    expect(result.current.projectLoading).toBe(false);
  });

  it('keeps current trays when an older list request completes later', async () => {
    const pending = deferred<{ trays: Tray[] }>();
    mocks.trays
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue({ trays: [tray('new', 'new')] });
    const { result, rerender } = renderHook(
      ({ id }) =>
        useTraysSection({
          projectId: id,
          project: project(id),
          token: null,
          showToast: vi.fn(),
        }),
      { initialProps: { id: 'old' } },
    );
    rerender({ id: 'new' });
    await waitFor(() => expect(result.current.traysLoading).toBe(false));
    await act(async () => pending.resolve({ trays: [tray('old', 'old')] }));
    expect(result.current.trays.map((item) => item.id)).toEqual(['new']);
  });

  it('keeps a filtered tray page valid after deleting its last matching item', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.deleteTray.mockResolvedValue(undefined);
    const matching = Array.from({ length: TRAYS_PER_PAGE + 1 }, (_, index) =>
      tray(`match-${index}`),
    );
    mocks.trays.mockResolvedValue({
      trays: [
        ...matching,
        ...matching.map((item, index) => ({
          ...item,
          id: `other-${index}`,
          name: `other-${index}`,
        })),
      ],
    });
    const { result } = renderHook(() =>
      useTraysSection({
        projectId: 'project-1',
        project: project('project-1'),
        token: 'token',
        showToast: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.traysLoading).toBe(false));
    act(() => result.current.setSearchText('match-'));
    act(() => result.current.goToPage(2));
    const lastMatch = result.current.pagedTrays[0];
    await act(async () => result.current.handleDeleteTray(lastMatch));
    expect(result.current.traysPage).toBe(1);
    expect(result.current.pagedTrays.length).toBeGreaterThan(0);
  });

  it('does not restore private files after sign-out', async () => {
    const pending = deferred<{ files: unknown[] }>();
    mocks.files.mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderHook(
      ({ token }) =>
        useProjectFilesSection({
          projectId: 'project-1',
          token,
          isAdmin: true,
          showToast: vi.fn(),
        }),
      { initialProps: { token: 'token' as string | null } },
    );
    rerender({ token: null });
    await act(async () => pending.resolve({ files: [{ id: 'private-file' }] }));
    expect(result.current.files).toEqual([]);
    expect(result.current.isLoading).toBe(false);
  });

  it('ignores an older consistent drawing snapshot after navigation', async () => {
    const response = (id: string) => ({ snapshot: { projectId: 'project-1', projectTrayId: id }, data: { project: project('project-1'), tray: tray(id), reportTrays: [tray(id)], cables: [], trayCables: [] }, permissions: { canEdit: true } } as unknown as TrayDrawingResponse);
    const pending = deferred<TrayDrawingResponse>();
    mocks.drawing.mockReturnValueOnce(pending.promise).mockImplementation((_projectId, id) => Promise.resolve(response(id)));
    const { result, rerender } = renderHook(({ id }) => useTrayData('project-1', id, 'login'), { initialProps: { id: 'old' } });
    rerender({ id: 'new' });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => pending.resolve(response('old')));
    expect(result.current.tray?.id).toBe('new');
    expect(mocks.cables).not.toHaveBeenCalled();
    rerender({ id: 'third' });
    expect(result.current.tray).toBeNull();
    await waitFor(() => expect(result.current.isLoading).toBe(false));
  });
  it('opens trays while metrics are pending and keeps them available after a metric deadline', async () => {
    let rejectMetrics!: (reason: Error) => void;
    const pending = new Promise((_, reject) => { rejectMetrics = reject; });
    mocks.trays.mockImplementation((_id, options) => options.drawingMetrics ? pending : Promise.resolve({ trays: [tray('Aalborg')] }));
    const { result } = renderHook(() => useTraysSection({ projectId: 'project-1', project: project('project-1'), token: null, showToast: vi.fn() }));
    await waitFor(() => expect(result.current.traysLoading).toBe(false));
    expect(result.current.trays[0].id).toBe('Aalborg');
    expect(result.current.trayMetricsLoading).toBe(true);
    await act(async () => rejectMetrics(new Error('DRAWING_EXPORT_DEADLINE')));
    expect(result.current.trays[0].id).toBe('Aalborg');
    expect(result.current.traysError).toBeNull();
    expect(result.current.trayMetricsLoading).toBe(false);
    expect(result.current.trayMetricsError).toContain('still open and edit');
    expect(result.current.freeSpaceByTrayId).toEqual({});
  });

  it('clears metrics on refresh and ignores metric responses from an earlier read authority', async () => {
    const oldMetrics = deferred<{ trays: Tray[]; freeSpaceByTrayId: Record<string, number> }>();
    let metricReads = 0;
    mocks.trays.mockImplementation((_id, options) => {
      if (!options.drawingMetrics) return Promise.resolve({ trays: [tray('metric')] });
      metricReads++;
      return metricReads === 2 ? oldMetrics.promise : Promise.resolve({ trays: [], freeSpaceByTrayId: { metric: options.token === 'two' ? 45 : 42 } });
    });
    const hook = renderHook(({ readToken }) => useTraysSection({ projectId: 'project-1', project: project('project-1'), token: null, readToken, showToast: vi.fn() }), { initialProps: { readToken: 'one' } });
    await waitFor(() => expect(hook.result.current.freeSpaceByTrayId).toEqual({ metric: 42 }));
    expect(mocks.trays).toHaveBeenCalledWith('project-1', { token: 'one', signal: expect.any(AbortSignal) });
    await act(() => hook.result.current.reloadTrays());
    expect(hook.result.current.freeSpaceByTrayId).toEqual({});
    hook.rerender({ readToken: 'two' });
    expect(hook.result.current.freeSpaceByTrayId).toEqual({});
    await waitFor(() => expect(hook.result.current.freeSpaceByTrayId).toEqual({ metric: 45 }));
    await act(async () => oldMetrics.resolve({ trays: [tray('old')], freeSpaceByTrayId: { metric: 99 } }));
    expect(hook.result.current.freeSpaceByTrayId).toEqual({ metric: 45 });
    expect(hook.result.current.trays[0].id).toBe('metric');
  });
});
