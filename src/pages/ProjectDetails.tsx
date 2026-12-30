import { useProjectTrayPurposes } from '@/hooks/useProjectTrayPurposes';
import { ControlPanelPart, ControlPanelWindow } from '@/components/ControlPanelWindow';
import { projectTrayPurposesRequest } from '@/api/projectTrayPurposes';
import { canEditProject, canExportChangeLogs, canReadCatalogs } from '@/utils/permissions';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Toolbox20Regular } from '@fluentui/react-icons';
import { recordProjectOpen } from './projectHistory';
import { ProjectOverview } from './ProjectDetails/ProjectOverview';
import { overviewFilter } from './ProjectDetails/engineeringView';

import { Body1, Button, Spinner, Tab, TabList, TabValue, Title3 } from '@fluentui/react-components';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { parseObstacleNavigation } from './ProjectDetails/pathFinderObstacleNavigation';

import { ApiError, updateProject, type CableMtoOption } from '@/api/client';
import type {
  ProjectTrayPurposeTemplate,
} from '@/api/types';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useProjectDetailsStyles } from './ProjectDetails.styles';
import { ProjectDetailsTab } from './ProjectDetails.forms';
import { formatNumeric, isWordDocument } from './ProjectDetails.utils';
import { CableReportTab } from './ProjectDetails/CableReportTab';
import { CableDialog, type CableDialogField } from './ProjectDetails/CableDialog';
import { CableListTab } from './ProjectDetails/CableListTab';
import { CableImportDialog } from './ProjectDetails/CableImportDialog';
import { CableTypeDialog } from './ProjectDetails/CableTypeDialog';
import { CableTypesTab } from './ProjectDetails/CableTypesTab';
import { DetailsTab } from './ProjectDetails/DetailsTab';
import { RoutingsViewerTab } from './ProjectDetails/RoutingsViewerTab';
import { LocatorViewerTab } from './ProjectDetails/LocatorViewerTab';
import { PathFinderTab } from './ProjectDetails/PathFinderTab';
import { TrayDialog } from './ProjectDetails/TrayDialog';
import { TraysTab } from './ProjectDetails/TraysTab';
import { CableListChangeLog, SectionChangeLog } from './ProjectDetails/SectionChangeLog';
import { ProjectFilesTab } from './ProjectDetails/ProjectFilesTab';
import { RoxtecTab } from './ProjectDetails/RoxtecTab';
import { ChangeOrdersTab } from './ProjectDetails/ChangeOrdersTab';
import './projectNavigation.css';
import { Settings20Regular, Navigation20Regular, Home20Regular, Folder20Regular, PlugConnected20Regular, Box20Regular, Map20Regular, DrawShape20Regular, Location20Regular, List20Regular, Grid20Regular, Document20Regular, History20Regular, Warning20Regular } from '@fluentui/react-icons';
import { useCableListSection } from './ProjectDetails/hooks/useCableListSection';
import { useCableReportSummary } from './ProjectDetails/hooks/useCableReportSummary';
import { useCableTypesSection } from './ProjectDetails/hooks/useCableTypesSection';
import { useProjectDetailsData } from './ProjectDetails/hooks/useProjectDetailsData';
import { useTraysSection } from './ProjectDetails/hooks/useTraysSection';
import {
  useProjectNumericField,
  NUMERIC_FIELD_LABELS,
} from './ProjectDetails/hooks/useProjectNumericField';
import { useMaterialSupports } from './ProjectDetails/hooks/useMaterialSupports';
import { useSupportDistanceOverrides } from './ProjectDetails/hooks/useSupportDistanceOverrides';
import { useTrayTypeDetails } from './ProjectDetails/hooks/useTrayTypeDetails';
import { useProjectFilesSection } from './ProjectDetails/hooks/useProjectFilesSection';
import { useCableLayoutSettings } from './ProjectDetails/hooks/useCableLayoutSettings';
import { useCustomBundleRanges } from './ProjectDetails/hooks/useCustomBundleRanges';

import { AssistantPanel } from './AssistantPanel';
import { LocatorPanel } from './ProjectDetails/LocatorPanel';

const Equipment = lazy(async () => ({ default: (await import('./Equipment')).Equipment }));

const VALID_TABS: ProjectDetailsTab[] = [
  'details',
  'settings',
  'locator',
  'cables',
  'cable-list',
  'equipment',
  'routings-viewer',
  'pathfinder',
  'trays',
  'roxtec',
  'files',
  'cable-report',
  'change-orders',
  'internal-ncrs',
];

const ADMIN_TABS: ProjectDetailsTab[] = [
  'cable-report',
  'change-orders',
  'internal-ncrs',
  'files',
];

export const ProjectDetails = () => {
  const { projectId } = useParams();
  const { user, token } = useAuth();
  return <ScopedProjectDetails key={JSON.stringify([projectId, user?.id, token])} />;
};

const ScopedProjectDetails = () => {
  const styles = useProjectDetailsStyles();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const { projectId } = useParams<{ projectId: string }>();
  const obstacleRequest = parseObstacleNavigation(location.state, projectId);
  const { user, token } = useAuth();
  const { showToast } = useToast();
  const requestedTab = searchParams.get('tab');

  const { project, projectLoading, projectError, formattedDates, reloadProject, saveSecondaryTriggerDistance } =
    useProjectDetailsData({ projectId, token, compact: requestedTab !== 'settings' });
  useEffect(() => {
    if (user?.id && projectId && project?.id === projectId) recordProjectOpen(user.id, projectId);
  }, [projectId, project?.id, user?.id]);
  const canEdit = canEditProject(user, project, projectId);
  const [purposeBusy, setPurposeBusy] = useState(false);
  const [purposeError, setPurposeError] = useState<string | null>(null);
  const [purposeRevision, setPurposeRevision] = useState(0);
  const purposeScope = useRef(JSON.stringify([projectId, token]));
  purposeScope.current = JSON.stringify([projectId, token]);
  const canViewAll = canReadCatalogs(user);
  const [collapsed, setCollapsed] = useState(false);
  const canExport = Boolean(token && (canViewAll || user?.role === 'technician'));
  const canExportHistory = canExportChangeLogs(user, token);
  const canReadFiles = canViewAll || user?.role === 'technician';
  const canManageCables = canEdit && Boolean(token);

  const canReadAssistant = canEdit || user?.role === 'technician';
  const canReadLocator = canReadAssistant || user?.role === 'engineer';
  const tabParam = (requestedTab === 'location-review' ? 'locator' : requestedTab) as ProjectDetailsTab | null;
  const selectedTab: ProjectDetailsTab =
    tabParam && VALID_TABS.includes(tabParam) && (tabParam !== 'locator' || canReadLocator) && (tabParam !== 'pathfinder' || Boolean(user?.isAdmin)) && (canViewAll || !ADMIN_TABS.includes(tabParam) || (tabParam === 'files' && canReadFiles))
      ? tabParam
      : 'details';
  const [selectedCableReportMto, setSelectedCableReportMto] = useState<CableMtoOption | null>(null);
  const controlScope = JSON.stringify([projectId, user?.id, token]);
  const isModelTab = selectedTab === 'locator' || selectedTab === 'pathfinder' || selectedTab === 'routings-viewer';
  const [lastModelTab, setLastModelTab] = useState<{ scope: string; tab: ProjectDetailsTab } | null>(null);
  useEffect(() => {
    if (isModelTab) {
      setLastModelTab(previous => previous?.scope === controlScope && previous.tab === selectedTab ? previous : { scope: controlScope, tab: selectedTab });
    }
  }, [controlScope, isModelTab, selectedTab]);
  const modelTab = isModelTab
    ? selectedTab : lastModelTab?.scope === controlScope ? lastModelTab.tab : null;

  const [trayTemplateSaving, setTrayTemplateSaving] = useState<Record<string, boolean>>({});
  const trayTemplateSaveOperation = useRef<AbortController | null>(null);
  const [trayTemplateErrors, setTrayTemplateErrors] = useState<Record<string, string | null>>({});
  const [trayTemplateOverrides, setTrayTemplateOverrides] = useState<Record<
    string,
    ProjectTrayPurposeTemplate
  > | null>(null);

  // Manual routing owns its fresh full tray read and does not load the cable tables.
  const trayPurposes = useProjectTrayPurposes(projectId, token, selectedTab === 'settings' || selectedTab === 'trays' || selectedTab === 'cables');
  const tableProjectId = selectedTab === 'cables' || selectedTab === 'cable-list' ? projectId : undefined;
  const cableProjectId = selectedTab === 'locator' || selectedTab === 'cable-report' ? projectId : tableProjectId;
  const focusTrayId = selectedTab === 'pathfinder' && user?.isAdmin ? searchParams.get('focusTray') : null;
  const trayProjectId = selectedTab === 'trays' || selectedTab === 'settings' ? projectId : undefined;

  const {
    cables,
    grid: cableGrid,
    filteredLinks,
    pagedCables,
    totalCablePages,
    cablesPage,
    cablesPageSize,
    setCablesPageSize,
    showCablePagination,
    cablesLoading,
    cablesRefreshing,
    cablesError,
    cablesImporting,
    cablesExporting,
    cablesGettingTemplate,
    pendingCableId,
    fileInputRef: cablesFileInputRef,
    inlineEditingEnabled,
    setInlineEditingEnabled,
    inlineUpdatingIds,
    cableDrafts,
    reloadCables,
    goToPreviousPage: handleCablesPreviousPage,
    goToNextPage: handleCablesNextPage,
    goToPage: handleCablesPageSelect,
    openCreateCableDialog,
    openEditCableDialog,
    handleDeleteCable,
    handleImportCables,
    cableImportDialog,
    handleExportCables,
    handleGetCablesTemplate,
    handleCableDraftChange,
    handleCableTextFieldBlur,
    handleInlineMtoChange,
    handleInlineCableTypeChange,
    openCableVersionsDialog,
    closeCableVersionsDialog,
    cableVersionsDialog,
    filterText,
    filterCriteria,
    setFilterText: setCableFilterText,
    setFilterCriteria: setCableFilterCriteria,
    cableDialog,
  } = useCableListSection({
    accountId: user?.id,
    gridProjectId: projectId,
    active: selectedTab === 'cable-list',
    projectId: cableProjectId,
    project,
    token: canEdit && cableProjectId ? token : null,
    exportToken: canExport ? token : null,
    showToast,
  });

  const {
    summary: cableReportSummary,
    isLoading: cableReportSummaryLoading,
    error: cableReportSummaryError,
    reload: reloadCableReportSummary,
  } = useCableReportSummary({
    projectId,
    filterText,
    filterCriteria,
    mto: selectedCableReportMto,
    enabled: selectedTab === 'cable-report',
  });

  const cableDialogVisibleFields: CableDialogField[] = (() => {
    return [
      'revision',
      'mto',
      'tag',
      'cableTypeId',
      'fromLocation',
      'toLocation',
      'routing',
      'remarks',
      'delivery',
      'designLength',
      'installLength', 'pullDate', 'connectedFrom', 'connectedTo', 'tested',
    ];
  })();

  const {
    cableTypes,
    cableTypesLoading,
    cableTypesRefreshing,
    cableTypesError,
    cableTypesImporting,
    cableTypesExporting,
    cableTypesGettingTemplate,
    pendingCableTypeId,
    filteredCableTypes,
    totalCableTypePages,
    cableTypePage,
    showCableTypePagination,
    fileInputRef: cableTypesFileInputRef,
    searchText: cableTypesSearchText,
    searchCriteria: cableTypesSearchCriteria,
    setSearchText: setCableTypesSearchText,
    setSearchCriteria: setCableTypesSearchCriteria,
    reloadCableTypes,
    goToPreviousPage: handleCableTypesPreviousPage,
    goToNextPage: handleCableTypesNextPage,
    goToPage: handleCableTypesPageSelect,
    openCreateCableTypeDialog,
    openEditCableTypeDialog,
    handleDeleteCableType,
    handleImportCableTypes,
    handleExportCableTypes,
    handleGetCableTypesTemplate,
    cableTypeDialog,
  } = useCableTypesSection({
    projectId: tableProjectId,
    project,
    token: canEdit && tableProjectId ? token : null,
    exportToken: canExport ? token : null,
    showToast,
    onMutate: () => void reloadCables({ showSpinner: false }),
  });

  const {
    trays,
    grid: trayGrid,
    capacities,
    drawingRevision,
    inputHashes,
    openEditTrayDialog,
    pagedTrays,
    totalTrayPages,
    traysPage,
    showTrayPagination,
    traysLoading,
    traysRefreshing,
    traysError,
    trayMetricsLoading,
    trayMetricsError,
    traysImporting,
    traysExporting,
    traysGettingTemplate,
    pendingTrayId,
    fileInputRef: traysFileInputRef,
    searchText: traysSearchText,
    searchCriteria: traysSearchCriteria,
    setSearchText: setTraysSearchText,
    setSearchCriteria: setTraysSearchCriteria,
    reloadTrays,
    goToPreviousPage: handleTraysPreviousPage,
    goToNextPage: handleTraysNextPage,
    goToPage: handleTraysPageSelect,
    openCreateTrayDialog,
    handleDeleteTray,
    handleImportTrays,
    handleExportTrays,
    handleGetTraysTemplate,
    trayDialog,
  } = useTraysSection({
    accountId: user?.id,
    gridProjectId: projectId,
    targets: project?.cableLayout,
    projectId: trayProjectId,
    loadMetrics: selectedTab === 'trays',
    project,
    token: canEdit && trayProjectId ? token : null,
    exportToken: canExport ? token : null,
    readToken: token,
    showToast,
  });

  const metric = searchParams.get('metric');
  const changeGrid = selectedTab === 'cable-list' ? cableGrid.change : trayGrid.change;
  useLayoutEffect(() => {
    const filter = overviewFilter(selectedTab, metric);
    if (filter) changeGrid(filter);
  }, [selectedTab, metric, location.key, changeGrid]);

  const {
    files: projectFiles,
    isLoading: projectFilesLoading,
    isRefreshing: projectFilesRefreshing,
    isUploading: projectFilesUploading,
    downloadingFileId: downloadingProjectFileId,
    pendingFileId: deletingProjectFileId,
    error: projectFilesError,
    fileInputRef: projectFilesInputRef,
    canUpload: canUploadProjectFiles,
    maxFileSizeBytes: projectFileMaxSize,
    reloadFiles: reloadProjectFiles,
    handleFileInputChange: handleProjectFileInputChange,
    handleDeleteFile: handleProjectFileDelete,
    handleDownloadFile: handleProjectFileDownload,
    replaceDialog: projectFilesReplaceDialog,
    handleReplaceConfirm: handleProjectFileReplaceConfirm,
    handleReplaceCancel: handleProjectFileReplaceCancel,
    openVersionsDialog: openProjectFileVersionsDialog,
    closeVersionsDialog: closeProjectFileVersionsDialog,
    versionsDialog: projectFileVersionsDialog,
    handleDownloadVersion: handleProjectFileVersionDownload,
    handleDeleteVersion: handleProjectFileVersionDelete,
  } = useProjectFilesSection({
    projectId,
    token: canReadFiles && (selectedTab === 'files' || selectedTab === 'settings') ? token : null,
    isAdmin: canEdit,
    showToast,
  });

  const wordFileOptions = useMemo(
    () =>
      projectFiles
        .filter((file) => isWordDocument(file.fileName, file.contentType))
        .map((file) => ({
          id: file.id,
          label: file.fileName,
        })),
    [projectFiles],
  );

  const trayPurposeAssignments = JSON.stringify(trays.map(tray => [tray.id, tray.purpose]));
  useEffect(() => { void trayPurposes.refresh(); }, [trayPurposeAssignments, trayPurposes.refresh]);

  const effectiveTrayTemplates: Record<string, ProjectTrayPurposeTemplate> =
    trayTemplateOverrides ?? project?.trayPurposeTemplates ?? {};

  const trayTemplateRows = useMemo(() => {
    if (!project) {
      return [];
    }

    const purposeMap = new Map<string, string>();
    trays.forEach((tray) => {
      if (!tray.purpose) {
        return;
      }
      const trimmed = tray.purpose.trim();
      if (!trimmed || purposeMap.has(trimmed)) {
        return;
      }
      purposeMap.set(trimmed, trimmed);
    });

    trayPurposes.purposes.forEach(({ name }) => purposeMap.set(name, name));
    Object.keys(effectiveTrayTemplates).forEach(name => purposeMap.set(name, name));
    if (purposeMap.size === 0) {
      return [];
    }

    return Array.from(purposeMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0], undefined, { sensitivity: 'base' }))
      .map(([purpose, label]) => {
        const assignment = effectiveTrayTemplates[purpose] ?? null;
        const selectedFileId = assignment?.fileId ?? null;
        const selectedFileAvailable =
          !selectedFileId || wordFileOptions.some((option) => option.id === selectedFileId);

        return {
          purpose,
          label,
          selectedFileId,
          selectedFileName: assignment?.fileName ?? null,
          selectedFileAvailable,
        };
      });
  }, [effectiveTrayTemplates, project, trays, wordFileOptions, trayPurposes.purposes]);

  const connectionGapField = useProjectNumericField({
    project: selectedTab === 'settings' ? project : null,
    field: 'connectionGap',
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });
  const secondaryTrayLengthField = useProjectNumericField({
    project: selectedTab === 'settings' ? project : null,
    field: 'secondaryTrayLength',
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });
  const supportDistanceField = useProjectNumericField({
    project: selectedTab === 'settings' ? project : null,
    field: 'supportDistance',
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });
  const supportWeightField = useProjectNumericField({
    project: selectedTab === 'settings' ? project : null,
    field: 'supportWeight',
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });
  const trayLoadSafetyFactorField = useProjectNumericField({
    project: selectedTab === 'settings' ? project : null,
    field: 'trayLoadSafetyFactor',
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });

  const additionalBendingPercentField = useProjectNumericField({
    project: selectedTab === 'settings' ? project : null,
    field: 'additionalBendingPercent',
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });
  const endConnectionLengthField = useProjectNumericField({
    project: selectedTab === 'settings' ? project : null,
    field: 'endConnectionLength',
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });

  const numericFields = useMemo(
    () => [
      {
        field: 'connectionGap' as const,
        label: NUMERIC_FIELD_LABELS.connectionGap,
        unit: 'm',
        ...connectionGapField,
      },
      {
        field: 'secondaryTrayLength' as const,
        label: NUMERIC_FIELD_LABELS.secondaryTrayLength,
        unit: 'm',
        ...secondaryTrayLengthField,
      },
      {
        field: 'supportDistance' as const,
        label: NUMERIC_FIELD_LABELS.supportDistance,
        unit: 'm',
        ...supportDistanceField,
      },
      {
        field: 'supportWeight' as const,
        label: NUMERIC_FIELD_LABELS.supportWeight,
        unit: 'kg',
        ...supportWeightField,
      },
      {
        field: 'trayLoadSafetyFactor' as const,
        label: NUMERIC_FIELD_LABELS.trayLoadSafetyFactor,
        unit: '%',
        ...trayLoadSafetyFactorField,
      },
      {
        field: 'additionalBendingPercent' as const,
        label: NUMERIC_FIELD_LABELS.additionalBendingPercent,
        unit: '%',
        ...additionalBendingPercentField,
      },
      {
        field: 'endConnectionLength' as const,
        label: NUMERIC_FIELD_LABELS.endConnectionLength,
        unit: 'm',
        ...endConnectionLengthField,
      },
    ],
    [
      connectionGapField,
      secondaryTrayLengthField,
      supportDistanceField,
      supportWeightField,
      trayLoadSafetyFactorField,
      additionalBendingPercentField,
      endConnectionLengthField,
    ],
  );

  const trayTypeDetails = useTrayTypeDetails({
    trays,
    project,
  });

  const { supports, supportsLoading, supportsError } = useMaterialSupports({
    isAdmin: canEdit && selectedTab === 'settings',
    projectId: selectedTab === 'settings' ? projectId : undefined,
    showToast,
  });

  const supportDistanceOverrideFields = useSupportDistanceOverrides({
    project: selectedTab === 'settings' ? project : null,
    trayTypeDetails,
    supports,
    supportsLoading,
    supportsError,
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });

  const { cableSpacingField, categoryCards: cableCategoryCards } = useCableLayoutSettings({
    project: selectedTab === 'settings' ? project : null,
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });

  const customBundleRangesController = useCustomBundleRanges({
    project: selectedTab === 'settings' ? project : null,
    token,
    isAdmin: canEdit,
    showToast,
    reloadProject,
  });

  const [focus, setFocus] = useState<{
    scope: string;
    cableId?: string;
    trayId?: string;
    name?: string;
  }>();
  const searchFocus = useMemo(() => focusTrayId
    ? { trayId: focusTrayId, key: location.key }
    : undefined, [focusTrayId, location.key]);
  const openModel = (target: { cableId?: string; trayId?: string; name?: string }) => {
    if (!user?.isAdmin) return;
    setFocus({ scope: controlScope, ...target });
    setSearchParams({ tab: 'pathfinder' });
  };
  useEffect(() => {
    if (selectedTab !== 'pathfinder') setFocus(undefined);
  }, [selectedTab]);
  const handleTabSelect = useCallback(
    (_event: unknown, data: { value: TabValue }) => {
      const requested = data.value as ProjectDetailsTab;
      if (requested === 'pathfinder' && !user?.isAdmin) return;
      // Apply the same section permissions to navigation events and direct URLs.
      const tab = ADMIN_TABS.includes(requested) && !canViewAll && !(requested === 'files' && canReadFiles) ? selectedTab : requested;
      setSearchParams((previous) => {
        const next = new URLSearchParams(previous);
        next.delete('metric');
        next.delete('focusTray');
        if (selectedTab === 'equipment') next.delete('category');
        next.delete('location');
        if (tab === 'details') {
          next.delete('tab');
        } else {
          next.set('tab', tab);
        }
        return next;
      });
    },
    [canReadFiles, canViewAll, selectedTab, setSearchParams, user?.isAdmin],
  );

  const handleCreateCable = useCallback(() => {
    if (cableTypes.length === 0) {
      showToast({
        intent: 'error',
        title: 'Cable type required',
        body: 'Create at least one cable type before adding cables.',
      });
      return;
    }

    openCreateCableDialog(cableTypes[0]?.id ?? '');
  }, [cableTypes, openCreateCableDialog, showToast]);

  const openTrayDetails = useCallback(
    (tray: { id: string }) => {
      if (!projectId) {
        return;
      }
      navigate(`/projects/${projectId}/trays/${tray.id}`);
    },
    [navigate, projectId],
  );

  const openCableTypeDetails = useCallback(
    (cableType: { id: string }) => {
      if (!projectId) {
        return;
      }
      navigate(`/projects/${projectId}/cable-types/${cableType.id}`);
    },
    [navigate, projectId],
  );

  const openCableDetails = useCallback(
    (cable: { id: string }) => {
      if (!projectId) {
        return;
      }
      navigate(`/projects/${projectId}/cables/${cable.id}`);
    },
    [navigate, projectId],
  );

  const isInlineEditable = inlineEditingEnabled && canManageCables;

  const handleCableReportRefresh = useCallback(() => {
    void reloadCables({ showSpinner: false });
    reloadCableReportSummary();
  }, [reloadCableReportSummary, reloadCables]);

  useEffect(() => {
    trayTemplateSaveOperation.current = null;
    setPurposeBusy(false); setPurposeError(null);
    setTrayTemplateSaving({});
    setTrayTemplateErrors({});
    setTrayTemplateOverrides(null);
    return () => {
      trayTemplateSaveOperation.current?.abort();
      trayTemplateSaveOperation.current = null;
    };
  }, [projectId, token]);

  useEffect(() => {
    if (!trayTemplateSaveOperation.current) {
      setTrayTemplateOverrides(project?.trayPurposeTemplates ?? null);
    }
  }, [project?.id, project?.trayPurposeTemplates]);

  const handlePurposeMutation = useCallback(async (method: 'POST' | 'PATCH' | 'DELETE', name: string, nextName?: string) => {
    if (!projectId || !token || !canEdit || project?.id !== projectId || trayTemplateSaveOperation.current) return false;
    const operation = new AbortController();
    const requestedProject = JSON.stringify([projectId, token]);
    trayTemplateSaveOperation.current = operation;
    setPurposeBusy(true); setPurposeError(null);
    let saved = false;
    try {
      await projectTrayPurposesRequest(projectId, token, method, { name, ...(nextName ? { nextName } : {}) }, operation.signal);
      saved = true;
      if (purposeScope.current !== requestedProject || trayTemplateSaveOperation.current !== operation) return false;
      setTrayTemplateOverrides(null);
      await Promise.all([reloadProject({ showSpinner: false }), reloadTrays({ showSpinner: false }), trayPurposes.refresh()]);
      if (purposeScope.current !== requestedProject || trayTemplateSaveOperation.current !== operation) return false;
      setPurposeRevision(value => value + 1);
      showToast({ intent: 'success', title: 'Tray purposes updated' });
      return true;
    } catch (error) {
      if (purposeScope.current === requestedProject && trayTemplateSaveOperation.current === operation) {
        const message = error instanceof Error ? error.message : 'Tray purpose could not be saved.';
        setPurposeError(message);
        showToast({ intent: 'error', title: saved ? 'Purpose saved; refresh the project' : 'Tray purpose not updated', body: message });
      }
      return saved;
    } finally {
      if (trayTemplateSaveOperation.current === operation) { trayTemplateSaveOperation.current = null; setPurposeBusy(false); }
    }
  }, [projectId, token, canEdit, project?.id, reloadProject, reloadTrays, trayPurposes.refresh, showToast]);

  const handleTrayTemplateChange = useCallback(
    async (purpose: string, nextFileId: string | null) => {
      const normalizedPurpose = purpose.trim();

      if (!project || !token) {
        showToast({
          intent: 'error',
          title: 'Sign-in required',
          body: 'You must be signed in to update tray report templates.',
        });
        return;
      }

      if (!canEdit) {
        showToast({
          intent: 'error',
          title: 'Admin access required',
          body: 'Only administrators can update tray report templates.',
        });
        return;
      }

      if (normalizedPurpose === '' || trayTemplateSaveOperation.current) {
        return;
      }

      // The API replaces the entire mapping, so only one save may be in flight.
      const operation = new AbortController();
      trayTemplateSaveOperation.current = operation;
      setTrayTemplateSaving((previous) => ({
        ...previous,
        [normalizedPurpose]: true,
      }));
      setTrayTemplateErrors((previous) => ({
        ...previous,
        [normalizedPurpose]: null,
      }));

      try {
        const currentTemplates = trayTemplateOverrides ?? project.trayPurposeTemplates ?? {};
        const payload = Object.entries(currentTemplates).reduce<Record<string, { fileId: string }>>(
          (acc, [key, value]) => {
            if (value?.fileId) {
              acc[key] = { fileId: value.fileId };
            }
            return acc;
          },
          {},
        );

        if (nextFileId) {
          payload[normalizedPurpose] = { fileId: nextFileId };
        } else {
          delete payload[normalizedPurpose];
        }

        const response = await updateProject(token, project.id, {
          trayPurposeTemplates: payload,
        }, operation.signal);
        if (trayTemplateSaveOperation.current !== operation) return;
        setTrayTemplateOverrides(response.project.trayPurposeTemplates ?? {});
        showToast({
          intent: 'success',
          title: 'Tray report template updated',
        });
      } catch (error) {
        if (trayTemplateSaveOperation.current !== operation) return;
        console.error('Failed to update tray report template', error);
        const message =
          error instanceof ApiError ? error.message : 'Failed to update tray report template.';
        setTrayTemplateErrors((previous) => ({
          ...previous,
          [normalizedPurpose]: message,
        }));
        showToast({
          intent: 'error',
          title: 'Update failed',
          body: message,
        });
      } finally {
        if (trayTemplateSaveOperation.current === operation) {
          trayTemplateSaveOperation.current = null;
          setTrayTemplateSaving((previous) => ({
            ...previous,
            [normalizedPurpose]: false,
          }));
        }
      }
    },
    [canEdit, project, showToast, token, trayTemplateOverrides],
  );

  if (projectLoading) {
    return (
      <section className={styles.root}>
        <Spinner label="Loading project..." />
      </section>
    );
  }

  if (projectError) {
    return (
      <section className={styles.root}>
        <Body1 className={styles.errorText}>{projectError}</Body1>
        <Button onClick={() => navigate('/', { replace: true })}>Back to projects</Button>
      </section>
    );
  }

  if (!project) {
    return (
      <section className={styles.root}>
        <Body1>Project not available.</Body1>
        <Button onClick={() => navigate('/', { replace: true })}>Back to projects</Button>
      </section>
    );
  }

  const openAssistant = requestedTab === 'ai-assistant' || searchParams.get('assistant') === 'open';
  const assistant = canReadAssistant && projectId && <AssistantPanel
    key={JSON.stringify([controlScope, selectedTab, openAssistant])} projectId={projectId} writable={canEdit} initiallyOpen={openAssistant} />;

  return (
    <ControlPanelWindow scopeKey={JSON.stringify([controlScope, selectedTab])} enabled={isModelTab} actionsInPanel>{() => (
    <div className="projectLayout" data-collapsed={collapsed}>
    <section className={styles.root} aria-labelledby="project-details-heading">
      <ControlPanelPart order={0} inlineOnly>
      <div className={styles.header}>
        <div className={styles.headerRow}>
          <Title3 as="h1" id="project-details-heading" className={styles.projectTitle}>
            {project.projectNumber} &mdash; {project.name}
          </Title3>
          <Button size="small" onClick={() => navigate('/')}>Switch project</Button>
        </div>
        <Body1>Customer: {project.customer}</Body1>
        <Body1>{canEdit ? 'You can edit this project.' : 'Read-only project access.'}</Body1>
      </div>

      <aside className="projectRail" aria-label="Project navigation">
        <Button appearance="subtle" icon={<Navigation20Regular />} onClick={() => setCollapsed(!collapsed)}
          aria-expanded={!collapsed} aria-label="Toggle project menu">{!collapsed && 'Sections'}</Button>
        <TabList vertical selectedValue={selectedTab} onTabSelect={handleTabSelect} aria-label="Project sections">
          <span className="railGroup" aria-hidden="true">Project</span>
          <Tab value="details" title="Overview" aria-label="Overview" icon={<Home20Regular />}>{!collapsed && 'Overview'}</Tab>
          {canReadFiles && <Tab value="files" title="Files" aria-label="Files" icon={<Folder20Regular />}>{!collapsed && 'Files'}</Tab>}
          <span className="railGroup" aria-hidden="true">Engineering</span>
          <Tab value="equipment" title="Equipment" aria-label="Equipment" icon={<Toolbox20Regular />}>{!collapsed && 'Equipment'}</Tab>
          <Tab value="cable-list" title="Cable list" aria-label="Cable list" icon={<PlugConnected20Regular />}>{!collapsed && 'Cable list'}</Tab>
          <Tab value="trays" title="Trays" aria-label="Trays" icon={<Box20Regular />}>{!collapsed && 'Trays'}</Tab>
          {user?.isAdmin && <Tab value="pathfinder" title="Path Finder" aria-label="Path Finder" icon={<Map20Regular />}>{!collapsed && 'Path Finder'}</Tab>}
          <Tab value="routings-viewer" title="Routing builder" aria-label="Routing builder" icon={<DrawShape20Regular />}>{!collapsed && 'Routing builder'}</Tab>
          {canReadLocator && <Tab value="locator" title="Locator" aria-label="Locator" icon={<Location20Regular />}>{!collapsed && 'Locator'}</Tab>}
          <Tab value="cables" title="Cable types" aria-label="Cable types" icon={<List20Regular />}>{!collapsed && 'Cable types'}</Tab>
          <Tab value="roxtec" title="Roxtec" aria-label="Roxtec" icon={<Grid20Regular />}>{!collapsed && 'Roxtec'}</Tab>
          {canViewAll && <span className="railGroup" aria-hidden="true">Delivery</span>}
          {canViewAll && <Tab value="cable-report" title="Cable MTOs" aria-label="Cable MTOs" icon={<Document20Regular />}>{!collapsed && 'Cable MTOs'}</Tab>}
          {canViewAll && <Tab value="change-orders" title="Change orders" aria-label="Change orders" icon={<History20Regular />}>{!collapsed && 'Change orders'}</Tab>}
          {canViewAll && <Tab value="internal-ncrs" title="Internal NCRs" aria-label="Internal NCRs" icon={<Warning20Regular />}>{!collapsed && 'Internal NCRs'}</Tab>}
          <span className="railGroup" aria-hidden="true">Configuration</span>
          <Tab value="settings" title="Project settings" aria-label="Project settings" icon={<Settings20Regular />}>{!collapsed && 'Project settings'}</Tab>
        </TabList>
      </aside>
      </ControlPanelPart>

      {modelTab === 'locator' && canReadLocator && projectId && token && user?.isAdmin ? (
        <LocatorViewerTab key={controlScope} projectId={projectId} loadedProjectId={project.id} token={token}
          accountId={user.id} active={selectedTab === 'locator'} admin writable={canEdit}
          cables={cables} cableError={cablesError} cablesLoading={cablesLoading}
          secondaryDistanceMeters={project.secondaryTriggerDistance ?? 2} onRoutesChanged={handleCableReportRefresh} />
      ) : modelTab === 'routings-viewer' || (modelTab === 'locator' && canReadLocator && projectId && token) ? (
        <RoutingsViewerTab controlsVisible={selectedTab === modelTab}
          locatorPanel={modelTab === 'locator' && projectId && token ? !canReadAssistant ? <></> : <LocatorPanel key={controlScope}
            projectId={projectId} token={token} writable={canEdit} admin={Boolean(user?.isAdmin)}
            cables={cables} cableError={cablesError} cablesLoading={cablesLoading} /> : undefined} projectId={projectId ?? null} loadedProjectId={project.id} token={token} canDrawTrays={canEdit} onTraysChanged={() => reloadTrays({ showSpinner: false })} />
      ) : null}
      {modelTab === 'pathfinder' && user?.isAdmin ? (
        <PathFinderTab focus={focusTrayId ? searchFocus : selectedTab === "pathfinder" && focus?.scope === controlScope ? focus : undefined}
          obstacleRequest={obstacleRequest} controlsVisible={selectedTab === 'pathfinder'} key={projectId}
          projectId={projectId ?? null} loadedProjectId={project.id} token={token} isAdmin={Boolean(user.isAdmin)} accountId={user.id}
          secondaryTriggerDistance={project.secondaryTriggerDistance} onSaveSecondaryTriggerDistance={saveSecondaryTriggerDistance}
          onRefreshProject={() => reloadProject({ showSpinner: false })} />
      ) : null}

      <ControlPanelPart order={2}>
      {selectedTab === 'equipment' && (
        <Suspense fallback={<Body1>Loading equipment…</Body1>}><Equipment /></Suspense>
      )}
      {selectedTab === 'details' || selectedTab === 'settings' ? (
        <DetailsTab key={selectedTab} settings={selectedTab === 'settings'} assistant={assistant}
          overview={selectedTab === 'details' && token ? <ProjectOverview progressEnabled={project.progressEnabled === true} canExportReports={canExport} canIssueReports={canEdit} canReadReports={canViewAll} canReadEquipmentReports projectId={project.id} token={token} timeZone={project.progressTimeZone} /> : null}
          canExport={canExportHistory}
          styles={styles}
          project={project}
          formattedDates={formattedDates}
          isAdmin={canEdit}
          modelProjectId={projectId ?? null}
          routingPolicyAdmin={Boolean(user?.isAdmin)}
          drawingPolicyAdmin={Boolean(user?.isAdmin)}
          onDrawingPolicySaved={() => void reloadTrays({ showSpinner: false })}
          modelToken={token}
          cableSpacingField={cableSpacingField}
          cableCategoryCards={cableCategoryCards}
          customBundleRanges={customBundleRangesController}
          numericFields={numericFields}
          supportDistanceOverrides={supportDistanceOverrideFields}
          purposeRevision={purposeRevision}
          purposeManagement={{
            busy: purposeBusy || trayPurposes.loading,
            error: purposeError || trayPurposes.error,
            counts: Object.fromEntries(trayPurposes.purposes.map(item => [item.name, item.trayCount])),
            create: name => handlePurposeMutation('POST', name),
            rename: (name, nextName) => handlePurposeMutation('PATCH', name, nextName),
            remove: name => handlePurposeMutation('DELETE', name),
          }}
          trayTemplateRows={trayTemplateRows}
          trayTemplateOptions={wordFileOptions}
          trayTemplateSaving={trayTemplateSaving}
          trayTemplateErrors={trayTemplateErrors}
          canEditTrayTemplates={canEdit && Boolean(token)}
          onTrayTemplateChange={handleTrayTemplateChange}
        />
      ) : null}

      {selectedTab === 'cables' ? (
        <CableTypesTab
          changeLog={<>
            {assistant}
            <SectionChangeLog
              styles={styles}
              items={cableTypes}
              canExport={canExportHistory}
              fileName={`project-${project.projectNumber}-cable-types-change-log`}
              loading={cableTypesLoading}
              error={cableTypesError}
            />
          </>}
          canExport={canExport}
          styles={styles}
          isAdmin={canEdit}
          isRefreshing={cableTypesRefreshing}
          onRefresh={() => void reloadCableTypes({ showSpinner: false })}
          onCreate={openCreateCableTypeDialog}
          onImportClick={() => cableTypesFileInputRef.current?.click()}
          onExport={() => void handleExportCableTypes()}
          onGetTemplate={() => void handleGetCableTypesTemplate()}
          onImportFileChange={handleImportCableTypes}
          isImporting={cableTypesImporting}
          isExporting={cableTypesExporting}
          isGettingTemplate={cableTypesGettingTemplate}
          fileInputRef={cableTypesFileInputRef}
          searchText={cableTypesSearchText}
          searchCriteria={cableTypesSearchCriteria}
          onSearchTextChange={setCableTypesSearchText}
          onSearchCriteriaChange={setCableTypesSearchCriteria}
          error={cableTypesError}
          isLoading={cableTypesLoading}
          items={filteredCableTypes}
          gridScope={user?.id ? '2jcp.layout.cable-types.' + JSON.stringify([user.id, project.id]) : ''}
          pendingId={pendingCableTypeId}
          onDetails={openCableTypeDetails}
          onEdit={openEditCableTypeDialog}
          onDelete={(cableType) => void handleDeleteCableType(cableType)}
          formatNumeric={formatNumeric}
          showPagination={showCableTypePagination}
          page={cableTypePage}
          totalPages={totalCableTypePages}
          paginationHandlers={{
            onPrevious: handleCableTypesPreviousPage,
            onNext: handleCableTypesNextPage,
            onPageSelect: handleCableTypesPageSelect,
          }}
        />
      ) : null}

      {selectedTab === 'trays' ? (
        <TraysTab
          changeLog={<>
            {assistant}
            <SectionChangeLog
              styles={styles}
              items={trays}
              canExport={canExportHistory}
              fileName={`project-${project.projectNumber}-trays-change-log`}
              loading={traysLoading}
              error={traysError}
            />
          </>}
          canExport={canExport}
          styles={styles}
          isAdmin={canEdit}
          isRefreshing={traysRefreshing}
          onRefresh={() => void reloadTrays({ showSpinner: false })}
          onCreate={openCreateTrayDialog}
          onImportClick={() => traysFileInputRef.current?.click()}
          onExport={() => void handleExportTrays()}
          onGetTemplate={() => void handleGetTraysTemplate()}
          onImportFileChange={handleImportTrays}
          isImporting={traysImporting}
          isExporting={traysExporting}
          isGettingTemplate={traysGettingTemplate}
          fileInputRef={traysFileInputRef}
          searchText={traysSearchText}
          searchCriteria={traysSearchCriteria}
          onSearchTextChange={setTraysSearchText}
          onSearchCriteriaChange={setTraysSearchCriteria}
          error={traysError}
          isLoading={traysLoading}
          metricsLoading={trayMetricsLoading}
          metricsError={trayMetricsError}
          items={pagedTrays}
          pendingId={pendingTrayId}
          key={user?.id}
          grid={trayGrid}
          capacities={capacities}
          revision={drawingRevision}
          inputHashes={inputHashes}
          all={trays}
          onEdit={openEditTrayDialog}
          canExportHistory={canExportHistory}
          onShow={user?.isAdmin ? tray => openModel({ trayId: tray.id, name: tray.name }) : undefined}
          onReport={tray => navigate('/projects/' + project.id + '/trays/' + tray.id + '?section=report')}
          onDetails={openTrayDetails}
          onDelete={(tray) => void handleDeleteTray(tray)}
          formatNumeric={formatNumeric}
          showPagination={showTrayPagination}
          page={traysPage}
          totalPages={totalTrayPages}
          onPreviousPage={handleTraysPreviousPage}
          onNextPage={handleTraysNextPage}
          onPageSelect={handleTraysPageSelect}
        />
      ) : null}

      {canReadFiles && selectedTab === 'files' ? (
        <ProjectFilesTab
          accountId={user?.id}
          projectId={project.id}
          token={token}
          templates={effectiveTrayTemplates}
          canCopy={canExport}
          styles={styles}
          files={projectFiles}
          isLoading={projectFilesLoading}
          isRefreshing={projectFilesRefreshing}
          isUploading={projectFilesUploading}
          downloadingFileId={downloadingProjectFileId}
          pendingFileId={deletingProjectFileId}
          error={projectFilesError}
          canUpload={canUploadProjectFiles}
          maxFileSizeBytes={projectFileMaxSize}
          onRefresh={() => void reloadProjectFiles({ showSpinner: false })}
          onFileInputChange={handleProjectFileInputChange}
          onDownload={handleProjectFileDownload}
          onDelete={handleProjectFileDelete}
          onOpenVersions={openProjectFileVersionsDialog}
          onCloseVersions={closeProjectFileVersionsDialog}
          versionsDialog={projectFileVersionsDialog}
          onDownloadVersion={handleProjectFileVersionDownload}
          onDeleteVersion={handleProjectFileVersionDelete}
          replaceDialog={projectFilesReplaceDialog}
          onReplaceConfirm={handleProjectFileReplaceConfirm}
          onReplaceCancel={handleProjectFileReplaceCancel}
          fileInputRef={projectFilesInputRef}
        />
      ) : null}

      {selectedTab === 'cable-list' ? (
        <CableListTab
          grid={cableGrid}
          filteredLinks={filteredLinks}
          onPathFinder={user?.isAdmin ? c => openModel({ cableId: c.id }) : undefined}
          onShowTray={user?.isAdmin ? name => openModel({ name }) : undefined}
          key={user?.id}
          changeLog={<>
            {assistant}
            <CableListChangeLog
              styles={styles}
              projectId={project.id}
              cables={cables}
              canExport={canExportHistory}
            />
          </>}
          canExport={canExport}
          styles={styles}
          canManageCables={canManageCables}
          isAdmin={canEdit}
          filterText={filterText}
          onFilterTextChange={setCableFilterText}
          filterCriteria={filterCriteria}
          onFilterCriteriaChange={setCableFilterCriteria}
          isRefreshing={cablesRefreshing}
          onRefresh={() => void reloadCables({ showSpinner: false })}
          onCreate={handleCreateCable}
          onImportClick={() => cablesFileInputRef.current?.click()}
          onExport={(columns) => void handleExportCables('list', null, columns)}
          onExportChangeTracker={() => void handleExportCables('change-tracker')}
          onGetTemplate={() => void handleGetCablesTemplate('list')}
          onImportFileChange={handleImportCables}
          isImporting={cablesImporting}
          isExporting={cablesExporting}
          isGettingTemplate={cablesGettingTemplate}
          fileInputRef={cablesFileInputRef}
          inlineEditingEnabled={inlineEditingEnabled}
          onInlineEditingToggle={setInlineEditingEnabled}
          inlineUpdatingIds={inlineUpdatingIds}
          isInlineEditable={isInlineEditable}
          cableTypes={cableTypes}
          items={pagedCables}
          drafts={cableDrafts}
          onDraftChange={handleCableDraftChange}
          onTextFieldBlur={(cable, field) => void handleCableTextFieldBlur(cable, field)}
          onInlineMtoChange={(cable, nextMto) => void handleInlineMtoChange(cable, nextMto)}
          onInlineCableTypeChange={(cable, nextCableTypeId) =>
            void handleInlineCableTypeChange(cable, nextCableTypeId)
          }
          onOpenVersions={openCableVersionsDialog}
          onCloseVersions={closeCableVersionsDialog}
          versionsDialog={cableVersionsDialog}
          pendingId={pendingCableId}
          onDetails={openCableDetails}
          onEdit={openEditCableDialog}
          onDelete={(cable) => void handleDeleteCable(cable)}
          error={cablesError}
          isLoading={cablesLoading}
          showPagination={showCablePagination}
          page={cablesPage}
          pageSize={cablesPageSize}
          onPageSizeChange={setCablesPageSize}
          totalPages={totalCablePages}
          onPreviousPage={handleCablesPreviousPage}
          onNextPage={handleCablesNextPage}
          onPageSelect={handleCablesPageSelect}
        />
      ) : null}

      {canViewAll && selectedTab === 'cable-report' ? (
        <CableReportTab
          accountId={user?.id}
          projectId={project.id}
          styles={styles}
          canManageCables={canExport}
          isRefreshing={cablesRefreshing}
          onRefresh={handleCableReportRefresh}
          selectedMto={selectedCableReportMto}
          onSelectedMtoChange={setSelectedCableReportMto}
          onExport={(mto) => void handleExportCables('report', mto)}
          isExporting={cablesExporting}
          filterText={filterText}
          onFilterTextChange={setCableFilterText}
          filterCriteria={filterCriteria}
          onFilterCriteriaChange={setCableFilterCriteria}
          summary={cableReportSummary}
          summaryError={cableReportSummaryError}
          summaryLoading={cableReportSummaryLoading}
        />
      ) : null}

      {canViewAll && selectedTab === 'change-orders' ? (
        <ChangeOrdersTab assistant={assistant} canEdit={canEdit} project={project} token={token} currentUser={user} />
      ) : null}

      {canViewAll && selectedTab === 'internal-ncrs' ? (
        <ChangeOrdersTab assistant={assistant}
          canEdit={canEdit}
          project={project}
          token={token}
          currentUser={user}
          collection="internal-ncrs"
        />
      ) : null}

      {selectedTab === 'roxtec' ? (
        <RoxtecTab accountId={user?.id} assistant={assistant}
          styles={styles}
          projectId={project.id}
          token={canEdit ? token : null}
          canExport={canExportHistory}
        />
      ) : null}

      {!['details', 'settings', 'cables', 'trays', 'cable-list', 'change-orders', 'internal-ncrs', 'roxtec'].includes(selectedTab) && assistant}
      <Button appearance="secondary" onClick={() => navigate(-1)}>
        Back
      </Button>

      <TrayDialog
        purposeOptions={trayPurposes.purposes.map(item => item.name)}
        purposeOptionsLoading={trayPurposes.loading}
        purposeOptionsError={trayPurposes.error}
        styles={styles}
        open={trayDialog.open}
        mode={trayDialog.mode}
        values={trayDialog.values}
        errors={trayDialog.errors}
        submitting={trayDialog.submitting}
        materialTrays={trayDialog.materialTrays}
        onFieldChange={trayDialog.handleFieldChange}
        onTypeSelect={trayDialog.handleTypeSelect}
        onPurposeSelect={trayDialog.handlePurposeSelect}
        onSubmit={(event) => void trayDialog.handleSubmit(event)}
        onDismiss={trayDialog.reset}
      />

      <CableTypeDialog
        styles={styles}
        open={cableTypeDialog.open}
        mode={cableTypeDialog.mode}
        values={cableTypeDialog.values}
        errors={cableTypeDialog.errors}
        submitting={cableTypeDialog.submitting}
        nameOptions={cableTypeDialog.materialCableTypeNames}
        namePlaceholder="Select a cable type from Materials"
        helperText="Purpose, diameter, and weight are loaded from Materials."
        lockResolvedFields
        onFieldChange={cableTypeDialog.handleFieldChange}
        onNameSelect={cableTypeDialog.handleNameSelect}
        onPurposeSelect={cableTypeDialog.handlePurposeSelect}
        onSubmit={(event) => void cableTypeDialog.handleSubmit(event)}
        onDismiss={cableTypeDialog.reset}
      />

      <CableImportDialog {...cableImportDialog} />
      <CableDialog
        styles={styles}
        open={cableDialog.open}
        mode={cableDialog.mode}
        values={cableDialog.values}
        errors={cableDialog.errors}
        submitting={cableDialog.submitting}
        cableTypes={cableTypes}
        onFieldChange={cableDialog.handleFieldChange}
        onCableTypeSelect={cableDialog.handleCableTypeSelect}
        onMtoSelect={cableDialog.handleMtoSelect}
        onSubmit={(event) => void cableDialog.handleSubmit(event)}
        onDismiss={cableDialog.reset}
        visibleFields={cableDialogVisibleFields}
      />
      </ControlPanelPart>
    </section>
    </div>)}</ControlPanelWindow>
  );
};
