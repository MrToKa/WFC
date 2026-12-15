import { useEffect, useState } from 'react';
import {
  ApiError,
  MaterialSupport,
  fetchMaterialSupports,
  fetchProjectTrayData,
} from '@/api/client';

type ShowToast = (props: {
  intent: 'success' | 'error' | 'warning' | 'info';
  title: string;
  body?: string;
}) => void;

type UseMaterialSupportsParams = {
  isAdmin: boolean;
  projectId?: string;
  showToast: ShowToast;
};

export type UseMaterialSupportsReturn = {
  supports: MaterialSupport[];
  supportsLoading: boolean;
  supportsError: string | null;
};

export const useMaterialSupports = ({
  isAdmin,
  projectId,
  showToast,
}: UseMaterialSupportsParams): UseMaterialSupportsReturn => {
  const [supports, setSupports] = useState<MaterialSupport[]>([]);
  const [supportsLoading, setSupportsLoading] = useState<boolean>(false);
  const [supportsError, setSupportsError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setSupports([]);

    const loadSupports = async () => {
      setSupportsLoading(true);
      setSupportsError(null);

      try {
        const loaded: MaterialSupport[] = [];
        let page = 1;
        const PAGE_SIZE = 100;

        while (true) {
          const { supports: pageSupports, pagination } = isAdmin
            ? await fetchMaterialSupports({ page, pageSize: PAGE_SIZE, signal: controller.signal })
            : {
                supports: projectId ? (await fetchProjectTrayData(projectId, controller.signal)).supports : [],
                pagination: null,
              };

          if (cancelled) return;
          loaded.push(...pageSupports);

          if (!pagination || pagination.totalPages === 0 || page >= pagination.totalPages) {
            break;
          }

          page += 1;
        }

        if (!cancelled) {
          loaded.sort((a, b) => a.type.localeCompare(b.type, undefined, { sensitivity: 'base' }));
          setSupports(loaded);
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to load supports', error);
          const message = error instanceof ApiError ? error.message : 'Failed to load supports.';
          setSupportsError(message);
          if (isAdmin) {
            showToast({
              intent: 'error',
              title: 'Failed to load supports',
              body: message,
            });
          }
        }
      } finally {
        if (!cancelled) {
          setSupportsLoading(false);
        }
      }
    };

    void loadSupports();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [isAdmin, projectId, showToast]);

  return {
    supports,
    supportsLoading,
    supportsError,
  };
};
