import {
  useEngineeringView,
  orderBy,
  pageOf,
  type GridView,
  capacity,
  type TrayCapacity,
} from '../engineeringView';
import type { TrayMeasurements } from '@/api/trays';
import { excelImportErrorToast, excelImportSuccessToast } from '@/utils/excelImportFeedback';
import type { ChangeEvent, FormEvent, RefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ToastIntent } from '@fluentui/react-components';

import {
  ApiError,
  MaterialTray,
  Tray,
  createTray,
  deleteTray,
  exportTrays,
  fetchAllMaterialTrays,
  fetchTrays,
  getTraysTemplate,
  importTrays,
  updateTray,
} from '@/api/client';

import {
  TRAYS_PER_PAGE,
  TrayFormErrors,
  TrayFormState,
  buildTrayInput,
  emptyTrayForm,
  parseTrayApiErrors,
  toTrayFormState,
} from '../../ProjectDetails.forms';
import { sanitizeFileSegment } from '../../ProjectDetails.utils';

export type TraySearchCriteria = 'all' | 'name' | 'type' | 'purpose' | 'width' | 'height';

type ShowToast = (options: { title: string; body?: string; intent?: ToastIntent }) => void;

type UseTraysSectionParams = {
  loadMetrics?: boolean;
  targets?: { minFreeSpacePercent?: number | null; maxFreeSpacePercent?: number | null } | null;
  accountId?: string;
  gridProjectId?: string;
  projectId?: string;
  project: { id: string; projectNumber: string } | null;
  token: string | null;
  exportToken?: string | null;
  readToken?: string | null;
  showToast: ShowToast;
};

type TrayDialogMode = 'create' | 'edit';

type TrayDialogController = {
  open: boolean;
  mode: TrayDialogMode;
  values: TrayFormState;
  errors: TrayFormErrors;
  submitting: boolean;
  materialTrays: MaterialTray[];
  handleFieldChange: (
    field: keyof TrayFormState,
  ) => (event: ChangeEvent<HTMLInputElement>, data: { value: string }) => void;
  handleTypeSelect: (_event: unknown, data: { optionValue?: string }) => void;
  handlePurposeSelect: (_event: unknown, data: { optionValue?: string }) => void;
  handleSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  reset: () => void;
};

type UseTraysSectionResult = {
  trays: Tray[];
  freeSpaceByTrayId: Record<string, number | null>;
  traysLoading: boolean;
  traysRefreshing: boolean;
  traysError: string | null;
  trayMetricsLoading: boolean;
  trayMetricsError: string | null;
  traysImporting: boolean;
  traysExporting: boolean;
  traysGettingTemplate: boolean;
  pendingTrayId: string | null;
  grid: GridView<Tray>;
  capacities: Record<string, TrayCapacity>;
  drawingRevision?: string;
  inputHashes: Record<string, string>;
  pagedTrays: Tray[];
  totalTrayPages: number;
  traysPage: number;
  showTrayPagination: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  searchText: string;
  searchCriteria: TraySearchCriteria;
  setSearchText: (value: string) => void;
  setSearchCriteria: (value: TraySearchCriteria) => void;
  reloadTrays: (options?: { showSpinner?: boolean }) => Promise<void>;
  goToPreviousPage: () => void;
  goToNextPage: () => void;
  goToPage: (page: number) => void;
  openCreateTrayDialog: () => void;
  openEditTrayDialog: (tray: Tray) => void;
  handleDeleteTray: (tray: Tray) => Promise<void>;
  handleImportTrays: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleExportTrays: () => Promise<void>;
  handleGetTraysTemplate: () => Promise<void>;
  trayDialog: TrayDialogController;
};

const defaultProjectSnapshot = (project: { id: string; projectNumber: string } | null) =>
  project ? { id: project.id, projectNumber: project.projectNumber } : null;

export const useTraysSection = ({
  loadMetrics = true,
  targets,
  accountId,
  gridProjectId,
  projectId,
  project,
  token,
  exportToken = token,
  readToken = token,
  showToast,
}: UseTraysSectionParams): UseTraysSectionResult => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const latestRequest = useRef(0);
  const pendingRead = useRef<AbortController | null>(null);
  const projectSnapshot = defaultProjectSnapshot(project);

  const readScope = JSON.stringify([projectId, token, exportToken, readToken]);
  const latestReadScope = useRef(readScope);
  latestReadScope.current = readScope;
  const [metricsScope, setMetricsScope] = useState(readScope);
  const [trays, setTrays] = useState<Tray[]>([]);
  const [freeSpaceByTrayId, setFreeSpaceByTrayId] = useState<Record<string, number | null>>({});
  const [trayMetricsLoading, setTrayMetricsLoading] = useState(false);
  const [trayMetricsError, setTrayMetricsError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isGettingTemplate, setIsGettingTemplate] = useState<boolean>(false);
  const [pendingTrayId, setPendingTrayId] = useState<string | null>(null);
  const { view, change, setPage, restoreView } = useEngineeringView(
    accountId,
    gridProjectId ?? projectId,
    'trays',
    TRAYS_PER_PAGE,
  );
  const page = view.page;
  const searchText = view.query,
    searchCriteria = view.criteria as TraySearchCriteria;
  const setSearchText = useCallback((query: string) => change({ query }), [change]);
  const setSearchCriteria = useCallback(
    (criteria: TraySearchCriteria) => change({ criteria }),
    [change],
  );

  const [materialTrays, setMaterialTrays] = useState<MaterialTray[]>([]);

  const [isDialogOpen, setDialogOpen] = useState<boolean>(false);
  const [dialogMode, setDialogMode] = useState<TrayDialogMode>('create');
  const [dialogValues, setDialogValues] = useState<TrayFormState>(emptyTrayForm);
  const [dialogErrors, setDialogErrors] = useState<TrayFormErrors>({});
  const [dialogSubmitting, setDialogSubmitting] = useState<boolean>(false);
  const [editingTrayId, setEditingTrayId] = useState<string | null>(null);

  const sortTrays = useCallback(
    (items: Tray[]) =>
      [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    [],
  );

  const searchedTrays = useMemo(() => {
    const normalizedFilter = searchText.trim().toLowerCase();
    if (!normalizedFilter) {
      return trays;
    }
    return trays.filter((tray) => {
      if (searchCriteria === 'all') {
        const values = [
          tray.name,
          tray.type,
          tray.purpose,
          tray.widthMm !== null ? String(tray.widthMm) : '',
          tray.heightMm !== null ? String(tray.heightMm) : '',
          tray.lengthMm !== null ? String(tray.lengthMm) : '',
        ];
        return values.some((value) => (value ?? '').toLowerCase().includes(normalizedFilter));
      }

      // Filter by specific criteria
      let value = '';
      switch (searchCriteria) {
        case 'name':
          value = tray.name ?? '';
          break;
        case 'type':
          value = tray.type ?? '';
          break;
        case 'purpose':
          value = tray.purpose ?? '';
          break;
        case 'width':
          value = tray.widthMm !== null ? String(tray.widthMm) : '';
          break;
        case 'height':
          value = tray.heightMm !== null ? String(tray.heightMm) : '';
          break;
      }
      return value.toLowerCase().includes(normalizedFilter);
    });
  }, [searchText, searchCriteria, trays]);

  const [measurements, setMeasurements] = useState<TrayMeasurements>({});
  const [inputHashes, setHashes] = useState<Record<string, string>>({});
  const [revision, setRevision] = useState<string>();
  const current = metricsScope === readScope;
  const minTarget = targets?.minFreeSpacePercent ?? null,
    maxTarget = targets?.maxFreeSpacePercent ?? null;
  const capacities = useMemo(
    () =>
      Object.fromEntries(
        trays.map((t) => [
          t.id,
          capacity(
            t,
            current ? freeSpaceByTrayId[t.id] : null,
            current ? measurements[t.id] : null,
            minTarget,
            maxTarget,
          ),
        ]),
      ),
    [trays, current, measurements, freeSpaceByTrayId, minTarget, maxTarget],
  );
  const filteredTrays = useMemo(
    () =>
      orderBy(
        view.quick === 'All trays'
          ? searchedTrays
          : searchedTrays.filter((t) => capacities[t.id].status === view.quick),
        view.sort,
        (tray, id) =>
          id in capacities[tray.id]
            ? capacities[tray.id][id as keyof TrayCapacity]
            : tray[id as keyof Tray],
      ),
    [searchedTrays, view.quick, view.sort, capacities],
  );
  const grid: GridView<Tray> = {
    allRows: filteredTrays,
    restoreView,
    ...view,
    change,
    count: filteredTrays.length,
    selectedPage: pageOf(filteredTrays, view.selection, TRAYS_PER_PAGE),
  };
  const totalPages = useMemo(() => {
    if (filteredTrays.length === 0) {
      return 1;
    }
    return Math.max(1, Math.ceil(filteredTrays.length / TRAYS_PER_PAGE));
  }, [filteredTrays.length]);

  const pagedTrays = useMemo(() => {
    if (filteredTrays.length === 0) {
      return [];
    }
    const startIndex = (page - 1) * TRAYS_PER_PAGE;
    return filteredTrays.slice(startIndex, startIndex + TRAYS_PER_PAGE);
  }, [filteredTrays, page]);

  useEffect(() => {
    if (trays.length && !isLoading && !error && !trayMetricsLoading && page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages, trays.length, isLoading, error, setPage, trayMetricsLoading]);

  const refreshMetrics = useCallback(
    (request: number) => {
      if (!loadMetrics || !projectId || latestReadScope.current !== readScope || request !== latestRequest.current)
        return;
      const accessToken = readToken ?? exportToken ?? token ?? undefined;
      setTrayMetricsError(null);
      setFreeSpaceByTrayId({});
      setMeasurements({});
      setRevision(undefined);
      setHashes({});
      setTrayMetricsLoading(true);
      // Layout metrics enrich the list; their budget must not block opening trays.
      void (async () => {
        try {
          const metrics = await fetchTrays(projectId, { drawingMetrics: true, token: accessToken, signal: pendingRead.current?.signal });
          if (request !== latestRequest.current || latestReadScope.current !== readScope) return;
          setMetricsScope(readScope);
          setMeasurements(metrics.measurements ?? {});
          setRevision(metrics.drawingRevision);
          setHashes(metrics.inputHashes ?? {});
          setFreeSpaceByTrayId(metrics.freeSpaceByTrayId ?? {});
        } catch {
          if (request !== latestRequest.current || latestReadScope.current !== readScope) return;
          setTrayMetricsError(
            'Free-space percentages could not be calculated. You can still open and edit trays. Choose Refresh to retry.',
          );
        } finally {
          if (request === latestRequest.current && latestReadScope.current === readScope)
            setTrayMetricsLoading(false);
        }
      })();
    },
    [projectId, readScope, readToken, exportToken, token, loadMetrics],
  );
  const afterMutation = useCallback(() => {
    if (latestReadScope.current !== readScope) return;
    setIsLoading(false);
    setIsRefreshing(false);
    refreshMetrics(++latestRequest.current);
  }, [readScope, refreshMetrics]);
  const reloadTrays = useCallback(
    async ({ showSpinner = true }: { showSpinner?: boolean } = {}) => {
      const request = ++latestRequest.current;
      pendingRead.current?.abort();
      pendingRead.current = new AbortController();
      setFreeSpaceByTrayId({});
      setMeasurements({});
      setRevision(undefined);
      setHashes({});
      setTrayMetricsLoading(false);
      setTrayMetricsError(null);
      if (!projectId) {
        setTrays([]);
        setIsLoading(false);
        setIsRefreshing(false);
        return;
      }

      if (showSpinner) {
        setIsLoading(true);
      } else {
        setIsRefreshing(true);
      }

      setError(null);

      try {
        const accessToken = readToken ?? exportToken ?? token ?? undefined;
        const response = await fetchTrays(projectId, { token: accessToken, signal: pendingRead.current?.signal });
        if (request !== latestRequest.current || latestReadScope.current !== readScope) return;
        setTrays(sortTrays(response.trays));
        refreshMetrics(request);
      } catch (err) {
        if (request !== latestRequest.current || latestReadScope.current !== readScope) return;
        console.error('Failed to load trays', err);
        if (err instanceof ApiError) {
          if (err.status === 404) {
            setTrays([]);
            setPage(1);
            setError(
              'Trays endpoint is unavailable. Ensure the server is running the latest version.',
            );
          } else {
            setError(err.message);
          }
        } else {
          setError('Failed to load trays.');
        }
      } finally {
        if (request === latestRequest.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [projectId, sortTrays, token, exportToken, readToken, readScope, refreshMetrics],
  );

  useEffect(() => {
    setTrays([]);
    void reloadTrays({ showSpinner: true });
    return () => {
      latestRequest.current += 1;
      pendingRead.current?.abort();
    };
  }, [projectId, reloadTrays]);

  // Fetch material trays
  useEffect(() => {
    const loadMaterialTrays = async () => {
      if (!token) {
        setMaterialTrays([]);
        return;
      }
      try {
        const response = await fetchAllMaterialTrays();
        setMaterialTrays(response.trays);
      } catch (err) {
        console.error('Failed to load material trays', err);
      }
    };
    void loadMaterialTrays();
  }, [token]);

  const goToPreviousPage = useCallback(() => {
    setPage((previous) => Math.max(1, previous - 1));
  }, []);

  const goToNextPage = useCallback(() => {
    setPage((previous) => Math.min(totalPages, previous + 1));
  }, [totalPages]);

  const goToPage = useCallback(
    (nextPage: number) => {
      setPage(() => Math.min(Math.max(1, nextPage), totalPages));
    },
    [totalPages],
  );

  const handleSearchTextChange = useCallback((value: string) => {
    setSearchText(value);
    setPage(1);
  }, []);

  const handleSearchCriteriaChange = useCallback((value: TraySearchCriteria) => {
    setSearchCriteria(value);
    setPage(1);
  }, []);

  const handleFieldChange =
    (field: keyof TrayFormState) =>
    (_event: ChangeEvent<HTMLInputElement>, data: { value: string }) => {
      setDialogValues((previous: TrayFormState) => ({
        ...previous,
        [field]: data.value,
      }));
    };

  const handlePurposeSelect = useCallback((_event: unknown, data: { optionValue?: string }) => {
    setDialogValues((previous: TrayFormState) => ({
      ...previous,
      purpose: data.optionValue ?? '',
    }));
  }, []);

  const handleTypeSelect = useCallback((_event: unknown, data: { optionValue?: string }) => {
    setDialogValues((previous: TrayFormState) => ({
      ...previous,
      type: data.optionValue ?? '',
    }));
  }, []);

  const resetDialog = useCallback(() => {
    setDialogOpen(false);
    setDialogErrors({});
    setDialogValues(emptyTrayForm);
    setDialogSubmitting(false);
    setEditingTrayId(null);
  }, []);

  const openCreateTrayDialog = useCallback(() => {
    setDialogMode('create');
    setDialogValues(emptyTrayForm);
    setDialogErrors({});
    setDialogOpen(true);
    setEditingTrayId(null);
  }, []);

  const openEditTrayDialog = useCallback((tray: Tray) => {
    setDialogMode('edit');
    setDialogValues(toTrayFormState(tray));
    setDialogErrors({});
    setDialogOpen(true);
    setEditingTrayId(tray.id);
  }, []);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      if (!projectSnapshot || !token) {
        setDialogErrors({
          general: 'You need to be signed in as an admin to manage trays.',
        });
        return;
      }

      const { input, errors } = buildTrayInput(dialogValues);

      if (Object.keys(errors).length > 0) {
        setDialogErrors(errors);
        return;
      }

      setDialogSubmitting(true);
      setDialogErrors({});

      try {
        if (dialogMode === 'create') {
          const response = await createTray(token, projectSnapshot.id, input);
          setTrays((previous: Tray[]) => sortTrays([...previous, response.tray]));
          setPage(1);
          showToast({ intent: 'success', title: 'Tray created' });
        } else if (editingTrayId) {
          const response = await updateTray(token, projectSnapshot.id, editingTrayId, input);
          setTrays((previous: Tray[]) =>
            sortTrays(previous.map((item) => (item.id === editingTrayId ? response.tray : item))),
          );
          showToast({ intent: 'success', title: 'Tray updated' });
        }
        resetDialog();
        afterMutation();
      } catch (err) {
        console.error('Save tray failed', err);
        if (err instanceof ApiError) {
          setDialogErrors(parseTrayApiErrors(err.payload));
          showToast({
            intent: 'error',
            title: 'Failed to save tray',
            body: err.message,
          });
        } else {
          const message = 'Failed to save tray. Please try again.';
          setDialogErrors({ general: message });
          showToast({
            intent: 'error',
            title: 'Failed to save tray',
            body: message,
          });
        }
      } finally {
        setDialogSubmitting(false);
      }
    },
    [
      dialogMode,
      dialogValues,
      editingTrayId,
      projectSnapshot,
      resetDialog,
      afterMutation,
      showToast,
      sortTrays,
      token,
    ],
  );

  const handleDeleteTray = useCallback(
    async (tray: Tray) => {
      if (!projectSnapshot || !token) {
        showToast({
          intent: 'error',
          title: 'Admin access required',
          body: 'You need to be signed in as an admin to delete trays.',
        });
        return;
      }

      const confirmed = window.confirm(`Delete tray "${tray.name}"? This action cannot be undone.`);

      if (!confirmed) {
        return;
      }

      setPendingTrayId(tray.id);

      try {
        await deleteTray(token, projectSnapshot.id, tray.id);
        setTrays((previous: Tray[]) => {
          const next = previous.filter((item) => item.id !== tray.id);
          const nextPages = Math.max(1, Math.ceil(next.length / TRAYS_PER_PAGE));
          if (page > nextPages) {
            setPage(nextPages);
          }
          return next;
        });
        afterMutation();
        showToast({ intent: 'success', title: 'Tray deleted' });
      } catch (err) {
        console.error('Delete tray failed', err);
        showToast({
          intent: 'error',
          title: 'Failed to delete tray',
          body: err instanceof ApiError ? err.message : undefined,
        });
      } finally {
        setPendingTrayId(null);
      }
    },
    [page, projectSnapshot, showToast, token, afterMutation],
  );

  const handleImportTrays = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];

      if (!file) {
        return;
      }

      event.target.value = '';

      if (!projectSnapshot || !token) {
        showToast({
          intent: 'error',
          title: 'Admin access required',
          body: 'You need to be signed in as an admin to import trays.',
        });
        return;
      }

      setIsImporting(true);

      try {
        const response = await importTrays(token, projectSnapshot.id, file);
        setTrays(sortTrays(response.trays));
        setPage(1);

        afterMutation();
        showToast(excelImportSuccessToast(file.name, response.summary, 'Trays'));
      } catch (err) {
        console.error('Import trays failed', err);
        showToast(excelImportErrorToast(err, file.name));
      } finally {
        setIsImporting(false);
      }
    },
    [projectSnapshot, showToast, sortTrays, token, afterMutation],
  );

  const handleExportTrays = useCallback(async () => {
    if (!projectSnapshot || !exportToken) {
      showToast({
        intent: 'error',
        title: 'Export access required',
        body: 'You need to be signed in with export access to export trays.',
      });
      return;
    }

    setIsExporting(true);

    try {
      const blob = await exportTrays(exportToken, projectSnapshot.id);
      const link = document.createElement('a');
      const url = window.URL.createObjectURL(blob);
      const fileName = `${sanitizeFileSegment(projectSnapshot.projectNumber)}-trays.xlsx`;

      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);

      showToast({ intent: 'success', title: 'Trays exported' });
    } catch (err) {
      console.error('Export trays failed', err);
      if (err instanceof ApiError && err.status === 404) {
        showToast({
          intent: 'error',
          title: 'Export endpoint unavailable',
          body: 'Please restart the API server after updating it.',
        });
      } else {
        showToast({
          intent: 'error',
          title: 'Failed to export trays',
          body: err instanceof ApiError ? err.message : undefined,
        });
      }
    } finally {
      setIsExporting(false);
    }
  }, [projectSnapshot, showToast, exportToken]);

  const handleGetTraysTemplate = useCallback(async () => {
    if (!projectSnapshot || !token) {
      showToast({
        intent: 'error',
        title: 'Admin access required',
        body: 'You need to be signed in as an admin to get the template.',
      });
      return;
    }

    setIsGettingTemplate(true);

    try {
      const blob = await getTraysTemplate(token, projectSnapshot.id);
      const link = document.createElement('a');
      const url = window.URL.createObjectURL(blob);
      const fileName = 'trays-template.xlsx';

      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);

      showToast({ intent: 'success', title: 'Template downloaded' });
    } catch (err) {
      console.error('Get trays template failed', err);
      showToast({
        intent: 'error',
        title: 'Failed to get template',
        body: err instanceof ApiError ? err.message : undefined,
      });
    } finally {
      setIsGettingTemplate(false);
    }
  }, [projectSnapshot, showToast, token]);

  return {
    trays,
    freeSpaceByTrayId: metricsScope === readScope ? freeSpaceByTrayId : {},
    traysLoading: isLoading,
    traysRefreshing: isRefreshing,
    traysError: error,
    trayMetricsLoading,
    trayMetricsError,
    traysImporting: isImporting,
    traysExporting: isExporting,
    traysGettingTemplate: isGettingTemplate,
    pendingTrayId,
    grid,
    capacities,
    inputHashes: current ? inputHashes : {},
    drawingRevision: current ? revision : undefined,
    pagedTrays,
    totalTrayPages: totalPages,
    traysPage: page,
    showTrayPagination: filteredTrays.length > TRAYS_PER_PAGE,
    fileInputRef,
    searchText,
    searchCriteria,
    setSearchText: handleSearchTextChange,
    setSearchCriteria: handleSearchCriteriaChange,
    reloadTrays,
    goToPreviousPage,
    goToNextPage,
    goToPage,
    openCreateTrayDialog,
    openEditTrayDialog,
    handleDeleteTray,
    handleImportTrays,
    handleExportTrays,
    handleGetTraysTemplate,
    trayDialog: {
      open: isDialogOpen,
      mode: dialogMode,
      values: dialogValues,
      errors: dialogErrors,
      submitting: dialogSubmitting,
      materialTrays,
      handleFieldChange,
      handleTypeSelect,
      handlePurposeSelect,
      handleSubmit,
      reset: resetDialog,
    },
  };
};
