import { useCallback, useEffect, useMemo } from 'react';
import { updateProject } from '@/api/client';

export type SaveResult = 'saved' | 'refresh-needed' | void;
export type ReloadSettings = (options?: { showSpinner?: boolean }) => Promise<void>;

export function useSettingsWrite(
  projectId: string | undefined,
  token: string | null,
  canEdit: boolean,
  reloadProject: ReloadSettings,
  showToast: (props: { intent: 'warning'; title: string; body: string }) => void,
) {
  // All fields in a controller share the same lifetime, including requests in flight.
  const scope = useMemo(() => ({ projectId, token, canEdit, controller: new AbortController() }),
    [projectId, token, canEdit]);
  useEffect(() => {
    if (scope.controller.signal.aborted) scope.controller = new AbortController();
    return () => scope.controller.abort();
  }, [scope]);

  return useCallback(async (data: Parameters<typeof updateProject>[2]): Promise<SaveResult> => {
    const { signal } = scope.controller;
    if (signal.aborted || !scope.projectId || !scope.token || !scope.canEdit) return;
    try {
      await updateProject(scope.token, scope.projectId, data, signal);
    } catch (error) {
      if (!signal.aborted) throw error;
      return;
    }
    if (signal.aborted) return;
    try {
      await reloadProject({ showSpinner: false });
      if (!signal.aborted) return 'saved';
    } catch {
      if (signal.aborted) return;
      showToast({
        intent: 'warning',
        title: 'Saved, but the project could not be refreshed',
        body: 'Reload the project to verify the latest values before making more changes.',
      });
      return 'refresh-needed';
    }
  }, [scope, reloadProject, showToast]);
}
