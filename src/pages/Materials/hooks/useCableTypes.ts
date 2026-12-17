import { excelImportErrorToast, excelImportSuccessToast } from '@/utils/excelImportFeedback';
import type { ChangeEvent, FormEvent, RefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ToastIntent } from '@fluentui/react-components';
import {
  ApiError,
  MaterialCableType,
  createMaterialCableType,
  deleteMaterialCableType,
  exportMaterialCableTypes,
  fetchMaterialCableTypes,
  getMaterialCableTypesTemplate,
  importMaterialCableTypes,
  updateMaterialCableType,
} from '@/api/client';
import {
  CableTypeFormErrors,
  CableTypeFormState,
  buildMaterialCableTypeInput,
  emptyCableTypeForm,
  parseCableTypeApiErrors,
} from '../../ProjectDetails.forms';
import type { CableTypeSearchCriteria } from '../../ProjectDetails/hooks/useCableTypesSection';
import { buildTimestampedFileName, downloadBlob } from '../Materials.utils';

type ShowToast = (options: { title: string; body?: string; intent?: ToastIntent }) => void;

type CableTypeDialogMode = 'create' | 'edit';

type CableTypeDialogController = {
  open: boolean;
  mode: CableTypeDialogMode;
  values: CableTypeFormState;
  errors: CableTypeFormErrors;
  submitting: boolean;
  handleFieldChange: (
    field: keyof CableTypeFormState,
  ) => (event: ChangeEvent<HTMLInputElement>, data: { value: string }) => void;
  handlePurposeSelect: (_event: unknown, data: { optionValue?: string }) => void;
  handleSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
  reset: () => void;
};

type UseCableTypesParams = {
  pageSize?: number;
  token: string | null;
  isAdmin: boolean;
  showToast: ShowToast;
};

type UseCableTypesResult = {
  cableTypes: MaterialCableType[];
  cableTypesLoading: boolean;
  cableTypesRefreshing: boolean;
  cableTypesError: string | null;
  cableTypesImporting: boolean;
  cableTypesExporting: boolean;
  cableTypesGettingTemplate: boolean;
  pendingCableTypeId: string | null;
  filteredCableTypes: MaterialCableType[];
  pagedCableTypes: MaterialCableType[];
  totalCableTypePages: number;
  cableTypePage: number;
  showCableTypePagination: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  searchText: string;
  searchCriteria: CableTypeSearchCriteria;
  purposeFilter: string;
  purposeFilterOptions: string[];
  setSearchText: (value: string) => void;
  setSearchCriteria: (value: CableTypeSearchCriteria) => void;
  setPurposeFilter: (value: string) => void;
  reloadCableTypes: (options?: { showSpinner?: boolean }) => Promise<void>;
  goToPreviousPage: () => void;
  goToNextPage: () => void;
  goToPage: (page: number) => void;
  openCreateCableTypeDialog: () => void;
  openEditCableTypeDialog: (cableType: MaterialCableType) => void;
  handleDeleteCableType: (cableType: MaterialCableType) => Promise<void>;
  handleImportCableTypes: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleExportCableTypes: () => Promise<void>;
  handleGetCableTypesTemplate: () => Promise<void>;
  cableTypeDialog: CableTypeDialogController;
};

const toCableTypeFormState = (cableType: MaterialCableType): CableTypeFormState => ({
  name: cableType.name,
  purpose: cableType.purpose ?? '',
  material: cableType.material ?? '',
  description: cableType.description ?? '',
  manufacturer: cableType.manufacturer ?? '',
  partNo: cableType.partNo ?? '',
  remarks: cableType.remarks ?? '',
  diameterMm: cableType.diameterMm !== null ? String(cableType.diameterMm) : '',
  weightKgPerM: cableType.weightKgPerM !== null ? String(cableType.weightKgPerM) : '',
  minimumOrderQuantity: String(cableType.minimumOrderQuantity),
  orderMeasurement: cableType.orderMeasurement,
  packaging: cableType.packaging,
  unitPrice: String(cableType.unitPrice),
  source: cableType.source ?? '',
});

export const useCableTypes = ({
  token,
  isAdmin,
  showToast,
  pageSize = 10,
}: UseCableTypesParams): UseCableTypesResult => {
  const loadRequestId = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [cableTypes, setCableTypes] = useState<MaterialCableType[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [isGettingTemplate, setIsGettingTemplate] = useState<boolean>(false);
  const [pendingCableTypeId, setPendingCableTypeId] = useState<string | null>(null);
  const [page, setPage] = useState<number>(1);

  const [isDialogOpen, setDialogOpen] = useState<boolean>(false);
  const [dialogMode, setDialogMode] = useState<CableTypeDialogMode>('create');
  const [dialogValues, setDialogValues] = useState<CableTypeFormState>(emptyCableTypeForm);
  const [dialogErrors, setDialogErrors] = useState<CableTypeFormErrors>({});
  const [dialogSubmitting, setDialogSubmitting] = useState<boolean>(false);
  const [editingCableTypeId, setEditingCableTypeId] = useState<string | null>(null);

  const [searchText, setSearchText] = useState<string>('');
  const [searchCriteria, setSearchCriteria] = useState<CableTypeSearchCriteria>('all');
  const [purposeFilter, setPurposeFilter] = useState<string>('');

  const sortCableTypes = useCallback(
    (types: MaterialCableType[]) =>
      [...types].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })),
    [],
  );

  const purposeFilterOptions = useMemo(() => {
    const uniqueOptions = new Map<string, string>();

    for (const cableType of cableTypes) {
      const purpose = cableType.purpose?.trim();
      if (purpose) {
        uniqueOptions.set(purpose.toLocaleLowerCase(), purpose);
      }
    }

    return [...uniqueOptions.values()].sort((left, right) =>
      left.localeCompare(right, undefined, { sensitivity: 'base' }),
    );
  }, [cableTypes]);

  const filteredCableTypes = useMemo(() => {
    const normalizedFilter = searchText.trim().toLowerCase();
    const normalizedPurpose = purposeFilter.trim().toLocaleLowerCase();

    return cableTypes.filter((cableType) => {
      if (
        normalizedPurpose &&
        cableType.purpose?.trim().toLocaleLowerCase() !== normalizedPurpose
      ) {
        return false;
      }

      if (!normalizedFilter) return true;

      if (searchCriteria === 'all') {
        const values = [
          cableType.name,
          cableType.purpose,
          cableType.diameterMm !== null ? String(cableType.diameterMm) : '',
          cableType.weightKgPerM !== null ? String(cableType.weightKgPerM) : '',
        ];
        return values.some((value) => (value ?? '').toLowerCase().includes(normalizedFilter));
      }

      let value = '';
      switch (searchCriteria) {
        case 'name':
          value = cableType.name ?? '';
          break;
        case 'purpose':
          value = cableType.purpose ?? '';
          break;
        case 'diameter':
          value = cableType.diameterMm !== null ? String(cableType.diameterMm) : '';
          break;
        case 'weight':
          value = cableType.weightKgPerM !== null ? String(cableType.weightKgPerM) : '';
          break;
      }
      return value.toLowerCase().includes(normalizedFilter);
    });
  }, [searchText, searchCriteria, cableTypes, purposeFilter]);

  const totalPages = useMemo(() => {
    if (filteredCableTypes.length === 0) {
      return 1;
    }
    return Math.max(1, Math.ceil(filteredCableTypes.length / pageSize));
  }, [filteredCableTypes.length, pageSize]);

  const pagedCableTypes = useMemo(() => {
    if (filteredCableTypes.length === 0) {
      return [];
    }
    const startIndex = (page - 1) * pageSize;
    return filteredCableTypes.slice(startIndex, startIndex + pageSize);
  }, [filteredCableTypes, page, pageSize]);

  useEffect(() => {
    const nextPage = Math.max(1, Math.ceil(filteredCableTypes.length / pageSize));
    if (page > nextPage) {
      setPage(nextPage);
    }
  }, [filteredCableTypes.length, page, pageSize]);

  const reloadCableTypes = useCallback(
    async ({ showSpinner = true }: { showSpinner?: boolean } = {}) => {
      const requestId = ++loadRequestId.current;
      if (showSpinner) {
        setIsLoading(true);
      } else {
        setIsRefreshing(true);
      }

      setError(null);

      try {
        const response = await fetchMaterialCableTypes();
        if (requestId !== loadRequestId.current) return;
        setCableTypes(sortCableTypes(response.cableTypes));
        setPage(1);
      } catch (err) {
        if (requestId !== loadRequestId.current) return;
        console.error('Failed to load material cable types', err);
        if (err instanceof ApiError) {
          if (err.status === 404) {
            setCableTypes([]);
            setPage(1);
            setError(
              'Cable types endpoint is unavailable. Ensure the server is running the latest version.',
            );
          } else {
            setError(err.message);
          }
        } else {
          setError('Failed to load cable types.');
        }
      } finally {
        if (requestId === loadRequestId.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [sortCableTypes],
  );

  useEffect(() => {
    void reloadCableTypes({ showSpinner: true });
    return () => {
      loadRequestId.current += 1;
    };
  }, [reloadCableTypes]);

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

  const handleSearchCriteriaChange = useCallback((value: CableTypeSearchCriteria) => {
    setSearchCriteria(value);
    setPage(1);
  }, []);

  const handlePurposeFilterChange = useCallback((value: string) => {
    setPurposeFilter(value);
    setPage(1);
  }, []);

  const handleFieldChange =
    (field: keyof CableTypeFormState) =>
    (_event: ChangeEvent<HTMLInputElement>, data: { value: string }) => {
      setDialogValues((previous: CableTypeFormState) => ({
        ...previous,
        [field]: data.value,
      }));
    };

  const handlePurposeSelect = useCallback((_event: unknown, data: { optionValue?: string }) => {
    setDialogValues((previous: CableTypeFormState) => ({
      ...previous,
      purpose: data.optionValue ?? '',
    }));
  }, []);

  const resetDialog = useCallback(() => {
    setDialogOpen(false);
    setDialogErrors({});
    setDialogValues(emptyCableTypeForm);
    setDialogSubmitting(false);
    setEditingCableTypeId(null);
  }, []);

  const openCreateCableTypeDialog = useCallback(() => {
    setDialogMode('create');
    setDialogValues(emptyCableTypeForm);
    setDialogErrors({});
    setDialogOpen(true);
    setEditingCableTypeId(null);
  }, []);

  const openEditCableTypeDialog = useCallback((cableType: MaterialCableType) => {
    setDialogMode('edit');
    setDialogValues(toCableTypeFormState(cableType));
    setDialogErrors({});
    setDialogOpen(true);
    setEditingCableTypeId(cableType.id);
  }, []);

  const handleSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      if (!isAdmin || !token) {
        setDialogErrors({
          general: 'You need to be signed in as an admin to manage cable types.',
        });
        return;
      }

      const { input, errors } = buildMaterialCableTypeInput(dialogValues);

      if (Object.keys(errors).length > 0) {
        setDialogErrors(errors);
        return;
      }

      setDialogSubmitting(true);
      setDialogErrors({});

      try {
        if (dialogMode === 'create') {
          const response = await createMaterialCableType(token, input);
          setCableTypes((previous: MaterialCableType[]) =>
            sortCableTypes([...previous, response.cableType]),
          );
          setPage(1);
          showToast({ intent: 'success', title: 'Cable type created' });
        } else if (editingCableTypeId) {
          const response = await updateMaterialCableType(token, editingCableTypeId, input);
          setCableTypes((previous: MaterialCableType[]) =>
            sortCableTypes(
              previous.map((item) => (item.id === editingCableTypeId ? response.cableType : item)),
            ),
          );
          showToast({ intent: 'success', title: 'Cable type updated' });
        }
        resetDialog();
      } catch (err) {
        console.error('Save material cable type failed', err);
        if (err instanceof ApiError) {
          setDialogErrors(parseCableTypeApiErrors(err.payload));
          showToast({
            intent: 'error',
            title: 'Failed to save cable type',
            body: err.message,
          });
        } else {
          const message = 'Failed to save cable type. Please try again.';
          setDialogErrors({
            general: message,
          });
          showToast({
            intent: 'error',
            title: 'Failed to save cable type',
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
      editingCableTypeId,
      isAdmin,
      resetDialog,
      showToast,
      sortCableTypes,
      token,
    ],
  );

  const handleDeleteCableType = useCallback(
    async (cableType: MaterialCableType) => {
      if (!isAdmin || !token) {
        showToast({
          intent: 'error',
          title: 'Admin access required',
          body: 'You need to be signed in as an admin to mark obsolete: cable types.',
        });
        return;
      }

      const confirmed = window.confirm(
        `Mark obsolete: cable type "${cableType.name}"? It will leave the active catalog. Existing references and history will be preserved.`,
      );

      if (!confirmed) {
        return;
      }

      setPendingCableTypeId(cableType.id);

      try {
        await deleteMaterialCableType(token, cableType.id);
        setCableTypes((previous: MaterialCableType[]) => {
          const next = previous.filter((item) => item.id !== cableType.id);
          const nextPages = Math.max(1, Math.ceil(next.length / pageSize));
          if (page > nextPages) {
            setPage(nextPages);
          }
          return next;
        });
        showToast({ intent: 'success', title: 'Cable type marked obsolete' });
      } catch (err) {
        console.error('Delete material cable type failed', err);
        showToast({
          intent: 'error',
          title: 'Failed to mark obsolete: cable type',
          body: err instanceof ApiError ? err.message : undefined,
        });
      } finally {
        setPendingCableTypeId(null);
      }
    },
    [isAdmin, page, showToast, token, pageSize],
  );

  const handleImportCableTypes = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];

      if (!file) {
        return;
      }

      event.target.value = '';

      if (!isAdmin || !token) {
        showToast({
          intent: 'error',
          title: 'Admin access required',
          body: 'You need to be signed in as an admin to import cable types.',
        });
        return;
      }

      setIsImporting(true);

      try {
        const response = await importMaterialCableTypes(token, file);
        setCableTypes(sortCableTypes(response.cableTypes));
        setPage(1);

        showToast(excelImportSuccessToast(file.name, response.summary, 'Cable types'));
      } catch (err) {
        console.error('Import material cable types failed', err);
        showToast(excelImportErrorToast(err, file.name));
      } finally {
        setIsImporting(false);
      }
    },
    [isAdmin, showToast, sortCableTypes, token],
  );

  const handleExportCableTypes = useCallback(async () => {
    if (!isAdmin || !token) {
      showToast({
        intent: 'error',
        title: 'Admin access required',
        body: 'You need to be signed in as an admin to export cable types.',
      });
      return;
    }

    setIsExporting(true);

    try {
      const blob = await exportMaterialCableTypes(
        token,
        filteredCableTypes.map((item) => item.id),
      );
      downloadBlob(blob, buildTimestampedFileName('materials-cable-types'));
      showToast({ intent: 'success', title: 'Cable types exported' });
    } catch (err) {
      console.error('Export material cable types failed', err);
      if (err instanceof ApiError && err.status === 404) {
        showToast({
          intent: 'error',
          title: 'Export endpoint unavailable',
          body: 'Please restart the API server after updating it.',
        });
      } else {
        showToast({
          intent: 'error',
          title: 'Failed to export cable types',
          body: err instanceof ApiError ? err.message : undefined,
        });
      }
    } finally {
      setIsExporting(false);
    }
  }, [filteredCableTypes, isAdmin, showToast, token]);

  const handleGetCableTypesTemplate = useCallback(async () => {
    if (!isAdmin || !token) {
      showToast({
        intent: 'error',
        title: 'Admin access required',
        body: 'You need to be signed in as an admin to get the template.',
      });
      return;
    }

    setIsGettingTemplate(true);

    try {
      const blob = await getMaterialCableTypesTemplate(token);
      downloadBlob(blob, buildTimestampedFileName('materials-cable-types-template'));
      showToast({ intent: 'success', title: 'Template downloaded' });
    } catch (err) {
      console.error('Get material cable types template failed', err);
      showToast({
        intent: 'error',
        title: 'Failed to get template',
        body: err instanceof ApiError ? err.message : undefined,
      });
    } finally {
      setIsGettingTemplate(false);
    }
  }, [isAdmin, showToast, token]);

  return {
    cableTypes,
    cableTypesLoading: isLoading,
    cableTypesRefreshing: isRefreshing,
    cableTypesError: error,
    cableTypesImporting: isImporting,
    cableTypesExporting: isExporting,
    cableTypesGettingTemplate: isGettingTemplate,
    pendingCableTypeId,
    filteredCableTypes,
    pagedCableTypes,
    totalCableTypePages: totalPages,
    cableTypePage: page,
    showCableTypePagination: filteredCableTypes.length > pageSize,
    fileInputRef,
    searchText,
    searchCriteria,
    purposeFilter,
    purposeFilterOptions,
    setSearchText: handleSearchTextChange,
    setSearchCriteria: handleSearchCriteriaChange,
    setPurposeFilter: handlePurposeFilterChange,
    reloadCableTypes,
    goToPreviousPage,
    goToNextPage,
    goToPage,
    openCreateCableTypeDialog,
    openEditCableTypeDialog,
    handleDeleteCableType,
    handleImportCableTypes,
    handleExportCableTypes,
    handleGetCableTypesTemplate,
    cableTypeDialog: {
      open: isDialogOpen,
      mode: dialogMode,
      values: dialogValues,
      errors: dialogErrors,
      submitting: dialogSubmitting,
      handleFieldChange: handleFieldChange,
      handlePurposeSelect,
      handleSubmit,
      reset: resetDialog,
    },
  };
};
