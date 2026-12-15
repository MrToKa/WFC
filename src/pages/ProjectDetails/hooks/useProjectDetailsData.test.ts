import { act, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useProjectDetailsData } from './useProjectDetailsData';
import { fetchProject } from '@/api/client';
vi.mock('@/api/client', () => ({ fetchProject: vi.fn(), ApiError: class extends Error {} }));
it('aborts the old project read and ignores its late response', async () => {
  const project = { id: 'b', createdAt: '2026-01-01', updatedAt: '2026-01-01' };
  let finish!: (value: Awaited<ReturnType<typeof fetchProject>>) => void;
  vi.mocked(fetchProject)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ project } as never);
  const { result, rerender } = renderHook(
    (projectId: string) => useProjectDetailsData({ projectId, token: 'token', compact: true }),
    { initialProps: 'a' },
  );
  const options = vi.mocked(fetchProject).mock.calls.at(-1)?.[2];
  expect(options?.compact).toBe(true);
  rerender('b');
  expect(options?.signal?.aborted).toBe(true);
  await waitFor(() => expect(result.current.project?.id).toBe('b'));
  await act(async () => finish({ project: { ...project, id: 'a' } } as never));
  expect(result.current.project?.id).toBe('b');
});
it('refreshes purpose template metadata without unloading an already visible project', async () => {
 const project = { id: 'p', createdAt: '2026-01-01', updatedAt: '2026-01-01' };
 let finish!: (value: unknown) => void;
 vi.mocked(fetchProject).mockResolvedValueOnce({ project } as never).mockImplementationOnce(() => new Promise(resolve => { finish = resolve as typeof finish; }));
 const { result } = renderHook(() => useProjectDetailsData({ projectId: 'p', token: 'token' }));
 await waitFor(() => expect(result.current.project?.id).toBe('p'));
 let pending!: Promise<void>;
 act(() => { pending = result.current.reloadProject({ showSpinner: false }); });
 expect(result.current.projectLoading).toBe(false);
 expect(result.current.project?.id).toBe('p');
 await act(async () => { finish({ project: { ...project, name: 'Refreshed' } }); await pending; });
 expect(result.current.project?.name).toBe('Refreshed');
});
