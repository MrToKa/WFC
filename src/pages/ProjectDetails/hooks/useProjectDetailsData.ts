import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ApiError, Project, fetchProject, updateProject } from '@/api/client';

type UseProjectDetailsDataParams = {
  compact?: boolean;
  projectId?: string;
  token?: string | null;
};

type UseProjectDetailsDataResult = {
  project: Project | null;
  projectLoading: boolean;
  projectError: string | null;
  formattedDates: { created: string; updated: string } | null;
  reloadProject: (options?: { showSpinner?: boolean }) => Promise<void>;
  saveSecondaryTriggerDistance: (distance: number) => Promise<void>;
};

export const useProjectDetailsData = ({
  compact = false,
  projectId,
  token,
}: UseProjectDetailsDataParams): UseProjectDetailsDataResult => {
  const [project, setProject] = useState<Project | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const latestRequest = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const identity = useMemo(() => ({ projectId, token, compact }), [projectId, token, compact]);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const [settledIdentity, setSettledIdentity] = useState<typeof identity | null>(null);

  const loadProject = useCallback(async (options?: { showSpinner?: boolean }) => {
    if (currentIdentity.current !== identity) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const request = ++latestRequest.current;
    if (!projectId || token === null || token === '') {
      setError(!projectId ? 'Project not found.' : 'Sign in to view this project.');
      setProject(null);
      setIsLoading(false);
      setSettledIdentity(identity);
      return;
    }

    if (options?.showSpinner !== false) setIsLoading(true);
    setError(null);

    try {
      const response = await fetchProject(projectId, token ?? undefined, { compact, signal: controller.signal });
      if (response.project.id !== projectId) throw new Error('Project mismatch');
      if (request !== latestRequest.current) return;
      setProject(response.project);
    } catch (err) {
      if (request !== latestRequest.current) return;
      console.error('Failed to load project', err);
      const message =
        err instanceof ApiError
          ? err.status === 404
            ? 'Project not found.'
            : err.message
          : 'Failed to load project.';
      if (options?.showSpinner !== false) { setError(message); setProject(null); }
      else throw err;
    } finally {
      if (request === latestRequest.current) {
        setIsLoading(false);
        setSettledIdentity(identity);
      }
    }
  }, [projectId, token, identity, compact]);

  useEffect(() => {
    setProject(null);
    void loadProject();
    return () => {
      pending.current?.abort();
      latestRequest.current += 1;
    };
  }, [loadProject]);

  const currentProject = settledIdentity === identity ? project : null;
  const saveSecondaryTriggerDistance = useCallback(async (distance: number) => {
    if (!projectId || !token) throw new Error('Sign in to update the project.');
    const response = await updateProject(token, projectId, { secondaryTriggerDistance: distance });
    if (currentIdentity.current !== identity) return;
    latestRequest.current += 1;
    setProject(response.project);
    setError(null);
    setIsLoading(false);
    setSettledIdentity(identity);
  }, [projectId, token, identity]);

  const formattedDates = useMemo(() => {
    if (!currentProject) {
      return null;
    }

    const format = (value: string) =>
      new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value));

    return {
      created: format(currentProject.createdAt),
      updated: format(currentProject.updatedAt),
    };
  }, [currentProject]);

  return {
    project: currentProject,
    projectLoading: isLoading || settledIdentity !== identity,
    projectError: settledIdentity === identity ? error : null,
    formattedDates,
    reloadProject: loadProject,
    saveSecondaryTriggerDistance,
  };
};
