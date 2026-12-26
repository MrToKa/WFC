import { Endpoint, Related, useConnections, EndLink } from './Equipment/Endpoints';
import { AssistantPanel } from './AssistantPanel';
import { routingDiagnosticText } from '../../shared/cableRoutingLabels';
import { CableAutoCalculatedLength } from '@/components/pathfinder/CableAutoCalculatedLength';
import { CableRoutingValue } from '@/components/pathfinder/CableRoutingValue';
import { CableObstacleRemarks } from '@/components/pathfinder/ObstacleModelLink';
import { ChangeLogTable } from '@/components/ChangeLogTable';
import { canEditProject, canExportChangeLogs } from '@/utils/permissions';
import type { ChangeEvent, FormEvent } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Body1,
  Button,
  Caption1,
  Card,
  Combobox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Option,
  Spinner,
  Textarea,
  Title2,
  Title3,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
} from '@fluentui/react-components';

import {
  ApiError,
  createCableMaterial,
  deleteCableMaterial,
  fetchCableTypes,
  fetchCables,
  fetchCableDetails,
  fetchCableVersions,
  syncCableBaseMaterials,
  type Cable,
  type CableDetails as CableDetailsData,
  type CableMaterial,
  type CableType,
  type CableVersion,
  type CableTypeDefaultMaterial,
  type ChangeOrderSourceCatalog,
  type ProjectChangeLogEntry,
  updateCable,
  updateCableMaterial,
} from '@/api/client';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';

import { CableScopePanel } from './ProjectDetails/CableScopePanel';
import { CableDialog, type CableDialogField } from './ProjectDetails/CableDialog';
import { ChangeOrderMaterialDialog } from './ProjectDetails/ChangeOrderMaterialDialog';
import { useProjectDetailsData } from './ProjectDetails/hooks/useProjectDetailsData';
import {
  diffCableVersions,
  formatCableVersionTimestamp,
  formatCableVersionUser,
} from './ProjectDetails/cableVersionUtils';
import {
  buildCableInput,
  changeCableFormField,
  emptyCableForm,
  parseCableFormErrors,
  toCableEditFormState,
  type CableFormErrors,
  type CableFormState,
} from './ProjectDetails.forms';
import { formatNumeric, parseNumberInput, toNullableString } from './ProjectDetails.utils';

const CABLE_MATERIAL_CATEGORIES: ChangeOrderSourceCatalog[] = ['cable-installation-material'];

const appendChangeLog = (
  history: ProjectChangeLogEntry[] = [],
  entry?: ProjectChangeLogEntry | null,
): ProjectChangeLogEntry[] =>
  entry && !history.some((item) => item.id === entry.id) ? [...history, entry] : history;

type CableMaterialFormState = {
  name: string;
  quantity: string;
  unit: string;
  remarks: string;
};

type CableMaterialFormErrors = Partial<Record<keyof CableMaterialFormState, string>> & {
  general?: string;
};

type MaterialComparable = {
  name: string;
  quantity: number | null;
  unit: string | null;
  remarks: string | null;
};

const emptyCableMaterialForm: CableMaterialFormState = {
  name: '',
  quantity: '',
  unit: '',
  remarks: '',
};

const MATERIAL_UNITS = ['pcs', 'meters', 'pcs/m'] as const;

const CABLE_DETAILS_DIALOG_VISIBLE_FIELDS: CableDialogField[] = [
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
  'installLength',
  'pullDate',
  'connectedFrom',
  'connectedTo',
  'tested',
];

const normalizeMaterialUnit = (value: string | null | undefined): string => {
  const normalized = value?.trim().toLowerCase();

  if (!normalized) {
    return '';
  }

  if (normalized === 'm' || normalized === 'meter' || normalized === 'meters') {
    return 'meters';
  }

  if (
    normalized === 'pc' ||
    normalized === 'pcs' ||
    normalized === 'piece' ||
    normalized === 'pieces'
  ) {
    return 'pcs';
  }

  if (
    normalized === 'pcs/m' ||
    normalized === 'pc/m' ||
    normalized === 'pcs per meter' ||
    normalized === 'pieces per meter'
  ) {
    return 'pcs/m';
  }

  return normalized;
};

const toCableMaterialFormState = (
  material: Pick<CableMaterial, 'name' | 'quantity' | 'unit' | 'remarks'>,
): CableMaterialFormState => ({
  name: material.name,
  quantity: material.quantity !== null ? String(material.quantity) : '',
  unit: normalizeMaterialUnit(material.unit),
  remarks: material.remarks ?? '',
});

const buildCableMaterialInput = (
  values: CableMaterialFormState,
): {
  input: {
    name: string;
    quantity: number | null;
    unit: string | null;
    remarks: string | null;
  };
  errors: CableMaterialFormErrors;
} => {
  const errors: CableMaterialFormErrors = {};
  const name = values.name.trim();

  if (name === '') {
    errors.name = 'Name is required';
  }

  const quantityResult = parseNumberInput(values.quantity);

  if (quantityResult.error) {
    errors.quantity = quantityResult.error;
  }

  const unit = toNullableString(values.unit);

  if (quantityResult.numeric !== null && unit === null) {
    errors.unit = 'Unit is required when quantity is set';
  }

  if (quantityResult.numeric === null && unit !== null) {
    errors.quantity = 'Quantity is required when a unit is selected';
  }

  return {
    input: {
      name,
      quantity: quantityResult.numeric,
      unit,
      remarks: toNullableString(values.remarks),
    },
    errors,
  };
};

const sortMaterials = <T extends { name: string; createdAt: string }>(items: T[]): T[] =>
  [...items].sort((a, b) => {
    const nameCompare = a.name.localeCompare(b.name, undefined, {
      sensitivity: 'base',
    });

    if (nameCompare !== 0) {
      return nameCompare;
    }

    return a.createdAt.localeCompare(b.createdAt);
  });

const normalizeComparableMaterialText = (value: string | null | undefined): string =>
  value?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';

const buildCableMaterialComparisonKey = (material: MaterialComparable): string =>
  [
    normalizeComparableMaterialText(material.name),
    material.quantity === null ? '' : String(material.quantity),
    normalizeComparableMaterialText(material.unit),
    normalizeComparableMaterialText(material.remarks),
  ].join('||');

const formatCableMaterialSource = (source: 'default' | 'manual'): string =>
  source === 'default' ? 'Default' : 'Manual';

const formatCableMaterialSyncSummary = (summary: {
  added: number;
  updated: number;
  removed: number;
}): string | undefined => {
  const parts: string[] = [];

  if (summary.added > 0) {
    parts.push(`${summary.added} added`);
  }

  if (summary.updated > 0) {
    parts.push(`${summary.updated} updated`);
  }

  if (summary.removed > 0) {
    parts.push(`${summary.removed} removed`);
  }

  return parts.length > 0 ? parts.join(', ') : undefined;
};

const formatOptionalText = (value: string | null | undefined): string => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : '-';
};

const formatCableVersionOption = (version: CableVersion): string => {
  const revisionPart = version.revision?.trim() ? ` - ${version.revision.trim()}` : '';
  return `v${version.versionNumber}${revisionPart} (${formatCableVersionTimestamp(
    version.changedAt,
  )})`;
};

const formatCableVersionChange = (version: CableVersion): string =>
  `${version.changeType === 'create' ? 'Created' : 'Updated'} via ${
    version.changeSource === 'import'
      ? 'import'
      : version.changeSource === 'pathfinder'
        ? 'PathFinder apply'
        : 'manual save'
  }`;

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const useStyles = makeStyles({
  root: {
    display: 'grid',
    minWidth: 0,
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: '1.5rem',
    ...shorthands.padding('2rem', '1.5rem', '4rem'),
  },
  header: {
    display: 'grid',
    gap: '0.75rem',
  },
  headerActions: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.75rem',
    alignItems: 'center',
  },
  layout: {
    display: 'grid',
    gap: '1rem',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
  },
  card: {
    display: 'grid',
    minWidth: 0,
    overflowWrap: 'anywhere',
    gap: '0.75rem',
    alignContent: 'start',
  },
  cardGrid: {
    display: 'grid',
    gap: '0.75rem',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 12rem), 1fr))',
  },
  field: {
    display: 'grid',
    gap: '0.25rem',
  },
  label: {
    color: tokens.colorNeutralForeground3,
  },
  fullWidthCard: {
    display: 'grid',
    minWidth: 0,
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: '1rem',
  },
  accordionPanelContent: {
    display: 'grid',
    gap: '1rem',
    ...shorthands.padding('0.25rem', 0, 0),
  },
  sectionHeader: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: '0.75rem',
    flexWrap: 'wrap',
  },
  sectionActions: {
    display: 'flex',
    gap: '0.75rem',
    flexWrap: 'wrap',
  },
  compareControls: {
    display: 'grid',
    gap: '0.75rem',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 16rem), 1fr))',
  },
  compareSummary: {
    display: 'grid',
    gap: '0.75rem',
  },
  tableContainer: {
    width: '100%',
    minWidth: 0,
    overflowX: 'auto',
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
  },
  tableHeadCell: {
    textAlign: 'left',
    padding: '0.75rem 1rem',
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    whiteSpace: 'nowrap',
  },
  tableCell: {
    padding: '0.75rem 1rem',
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    verticalAlign: 'top',
    wordBreak: 'break-word',
  },
  numericCell: {
    textAlign: 'right',
  },
  actionsCell: {
    display: 'flex',
    gap: '0.5rem',
    flexWrap: 'wrap',
  },
  emptyState: {
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.padding('1rem'),
  },
  errorText: {
    color: tokens.colorStatusDangerForeground1,
  },
  readOnlyNotice: {
    color: tokens.colorNeutralForeground3,
  },
  routingText: {
    maxWidth: '100%',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
  },
  dialogForm: {
    display: 'grid',
    gap: '0.75rem',
  },
  dialogActions: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: '0.5rem',
    flexWrap: 'wrap',
  },
});

export const CableDetails = () => {
  const styles = useStyles();
  const navigate = useNavigate();
  const { projectId, cableId } = useParams<{
    projectId: string;
    cableId: string;
  }>();
  const progressSearch = useLocation().state?.progressSearch;
  const backToProject = typeof progressSearch === 'string' && progressSearch.startsWith('?')
    ? `/projects/${projectId}${progressSearch}`
    : `/projects/${projectId}?tab=cable-list`;
  const { token, user } = useAuth();
  const { showToast } = useToast();

  const { project, projectLoading, projectError } = useProjectDetailsData({ projectId });
  const canManageMaterials = Boolean(token && canEditProject(user, project, projectId));

  const [details, setDetails] = useState<CableDetailsData | null>(null);
  const links = useConnections(details ? [details.cable] : []);
  const connection = cableId ? links.map?.get(cableId) : undefined;
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [cableVersions, setCableVersions] = useState<CableVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState<boolean>(true);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);
  const [comparedVersionId, setComparedVersionId] = useState<string | null>(null);
  const [projectCables, setProjectCables] = useState<Cable[]>([]);
  const [cableTypes, setCableTypes] = useState<CableType[]>([]);
  const [catalogDialogOpen, setCatalogDialogOpen] = useState(false);
  const [addingMaterial, setAddingMaterial] = useState(false);
  const [dialogOpen, setDialogOpen] = useState<boolean>(false);
  const quantityInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (dialogOpen) quantityInputRef.current?.focus({ preventScroll: true });
  }, [dialogOpen]);
  const [dialogValues, setDialogValues] = useState<CableMaterialFormState>(emptyCableMaterialForm);
  const [dialogErrors, setDialogErrors] = useState<CableMaterialFormErrors>({});
  const [dialogSubmitting, setDialogSubmitting] = useState<boolean>(false);
  const [editingCableMaterialId, setEditingCableMaterialId] = useState<string | null>(null);
  const [pendingCableMaterialId, setPendingCableMaterialId] = useState<string | null>(null);
  const [syncingBaseMaterials, setSyncingBaseMaterials] = useState<boolean>(false);
  const [cableEditDialogOpen, setCableEditDialogOpen] = useState<boolean>(false);
  const [cableEditDialogValues, setCableEditDialogValues] =
    useState<CableFormState>(emptyCableForm);
  const [cableEditDialogErrors, setCableEditDialogErrors] = useState<CableFormErrors>({});
  const [cableEditDialogSubmitting, setCableEditDialogSubmitting] = useState<boolean>(false);

  const detailsRequestId = useRef(0);
  const latestDetails = useRef(details);
  latestDetails.current = details;
  const versionsRequestId = useRef(0);

  const loadDetails = useCallback(async () => {
    const requestId = ++detailsRequestId.current;
    if (!projectId || !cableId) {
      setError('Cable identifier is missing.');
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const response = await fetchCableDetails(projectId, cableId);
      if (requestId !== detailsRequestId.current) return;
      setDetails({
        ...response,
        cableMaterials: sortMaterials(response.cableMaterials),
      });
    } catch (err) {
      if (requestId !== detailsRequestId.current) return;
      console.error('Failed to load cable details', err);
      if (err instanceof ApiError && err.status === 404) {
        setError('Cable not found.');
      } else {
        setError('Failed to load cable details.');
      }
      setDetails(null);
    } finally {
      if (requestId === detailsRequestId.current) setIsLoading(false);
    }
  }, [cableId, projectId]);

  useEffect(() => {
    setDetails(null);
    void loadDetails();
    return () => {
      detailsRequestId.current += 1;
    };
  }, [loadDetails]);

  useEffect(() => {
    if (
      !projectId ||
      !cableId ||
      !['pending', 'stale'].includes(details?.cable.manualRouteLengthStatus ?? '')
    )
      return;
    let closed = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      attempts = 0;
    const requestId = detailsRequestId.current;
    const poll = async () => {
      if (closed || requestId !== detailsRequestId.current || ++attempts > 30) return;
      try {
        const fresh = await fetchCableDetails(projectId, cableId);
        if (closed || requestId !== detailsRequestId.current) return;
        const isOlder = (previous: Cable, next: Cable) =>
          (['routingControlRevision', 'cableWriteRevision'] as const).some((field) => {
            const oldValue = previous[field],
              nextValue = next[field];
            return (
              oldValue &&
              nextValue &&
              /^\d+$/.test(oldValue) &&
              /^\d+$/.test(nextValue) &&
              BigInt(nextValue) < BigInt(oldValue)
            );
          });
        const current = latestDetails.current;
        const accepted =
          current?.cable.id === fresh.cable.id && !isOlder(current.cable, fresh.cable);
        setDetails((previous) => {
          if (
            !previous ||
            previous.cable.id !== fresh.cable.id ||
            isOlder(previous.cable, fresh.cable)
          )
            return previous;
          return { ...fresh, cableMaterials: sortMaterials(fresh.cableMaterials) };
        });
        if (accepted && !['pending', 'stale'].includes(fresh.cable.manualRouteLengthStatus ?? ''))
          return;
      } catch {
        /* Keep the last visible result; the user can also Refresh. */
      }
      if (!closed && attempts < 30) timer = setTimeout(() => void poll(), 2000);
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
    };
  }, [
    projectId,
    cableId,
    token,
    details?.cable.manualRouteLengthStatus,
    details?.cable.routingControlRevision,
  ]);

  const loadVersions = useCallback(async () => {
    const requestId = ++versionsRequestId.current;
    if (!projectId || !cableId) {
      setVersionsError('Cable identifier is missing.');
      setVersionsLoading(false);
      return;
    }

    setVersionsLoading(true);
    setVersionsError(null);

    try {
      const response = await fetchCableVersions(projectId, cableId);
      if (requestId !== versionsRequestId.current) return;
      setCableVersions(response.versions);
    } catch (err) {
      if (requestId !== versionsRequestId.current) return;
      console.error('Failed to load cable revisions', err);
      if (err instanceof ApiError && err.status === 404) {
        setVersionsError('Cable revisions are not available.');
      } else {
        setVersionsError('Failed to load cable revisions.');
      }
      setCableVersions([]);
    } finally {
      if (requestId === versionsRequestId.current) setVersionsLoading(false);
    }
  }, [cableId, projectId]);

  useEffect(() => {
    setCableVersions([]);
    void loadVersions();
    return () => {
      versionsRequestId.current += 1;
    };
  }, [loadVersions]);

  useEffect(() => {
    if (!projectId) {
      setProjectCables([]);
      return;
    }

    let active = true;

    const loadProjectCables = async () => {
      try {
        const response = await fetchCables(projectId);

        if (!active) {
          return;
        }

        setProjectCables([...response.cables].sort((a, b) => a.cableId - b.cableId));
      } catch (err) {
        console.error('Failed to load cable navigation list', err);

        if (!active) {
          return;
        }

        setProjectCables([]);
      }
    };

    void loadProjectCables();

    return () => {
      active = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (!projectId) {
      setCableTypes([]);
      return;
    }

    let active = true;

    const loadCableTypes = async () => {
      try {
        const response = await fetchCableTypes(projectId);

        if (!active) {
          return;
        }

        setCableTypes(
          [...response.cableTypes].sort((a, b) =>
            a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
          ),
        );
      } catch (err) {
        console.error('Failed to load cable types for cable edit dialog', err);

        if (!active) {
          return;
        }

        setCableTypes([]);
      }
    };

    void loadCableTypes();

    return () => {
      active = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (cableVersions.length === 0) {
      setSelectedVersionId(null);
      setComparedVersionId(null);
      return;
    }

    setSelectedVersionId((previous) =>
      previous && cableVersions.some((version) => version.id === previous)
        ? previous
        : cableVersions[0].id,
    );
  }, [cableVersions]);

  useEffect(() => {
    if (cableVersions.length === 0) {
      setComparedVersionId(null);
      return;
    }

    const selectedId = selectedVersionId ?? cableVersions[0]?.id ?? null;

    setComparedVersionId((previous) => {
      if (
        previous &&
        previous !== selectedId &&
        cableVersions.some((version) => version.id === previous)
      ) {
        return previous;
      }

      return cableVersions.find((version) => version.id !== selectedId)?.id ?? null;
    });
  }, [cableVersions, selectedVersionId]);

  const selectedVersion = useMemo(
    () =>
      selectedVersionId
        ? (cableVersions.find((version) => version.id === selectedVersionId) ?? null)
        : null,
    [cableVersions, selectedVersionId],
  );

  const comparedVersion = useMemo(
    () =>
      comparedVersionId && comparedVersionId !== selectedVersionId
        ? (cableVersions.find((version) => version.id === comparedVersionId) ?? null)
        : null,
    [cableVersions, comparedVersionId, selectedVersionId],
  );

  const comparedVersionDiffs = useMemo(
    () => (selectedVersion ? diffCableVersions(selectedVersion, comparedVersion) : []),
    [comparedVersion, selectedVersion],
  );

  const changeLog = useMemo(() => {
    const versions = [...cableVersions].sort((a, b) => b.versionNumber - a.versionNumber);
    const revisionEntries = versions.map((version, index) => ({
      id: `version-${version.id}`,
      userName: formatCableVersionUser(version),
      changedAt: version.changedAt,
      changes: [
        formatCableVersionChange(version),
        ...diffCableVersions(version, versions[index + 1] ?? null).map(
          (change) => `${change.label}: ${change.previousValue} → ${change.nextValue}`,
        ),
      ],
    }));
    return [...(details?.changeLog ?? []), ...revisionEntries].sort(
      (a, b) => new Date(b.changedAt).getTime() - new Date(a.changedAt).getTime(),
    );
  }, [cableVersions, details?.changeLog]);

  const handleSelectedVersionChange = useCallback(
    (_event: unknown, data: { optionValue?: string }) => {
      const nextVersionId = data.optionValue ?? null;
      setSelectedVersionId(nextVersionId);

      if (!nextVersionId || comparedVersionId !== nextVersionId) {
        return;
      }

      const fallbackVersionId =
        cableVersions.find((version) => version.id !== nextVersionId)?.id ?? null;
      setComparedVersionId(fallbackVersionId);
    },
    [cableVersions, comparedVersionId],
  );

  const handleComparedVersionChange = useCallback(
    (_event: unknown, data: { optionValue?: string }) => {
      const nextVersionId = data.optionValue ?? null;
      setComparedVersionId(nextVersionId);
    },
    [],
  );

  const handleDialogFieldChange =
    (field: keyof CableMaterialFormState) =>
    (_event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>, data: { value: string }) => {
      setDialogValues((previous) => ({ ...previous, [field]: data.value }));
      setDialogErrors((previous) => ({ ...previous, [field]: undefined, general: undefined }));
    };

  const handleMaterialUnitSelect = useCallback(
    (_event: unknown, data: { optionValue?: string }) => {
      setDialogValues((previous) => ({
        ...previous,
        unit: data.optionValue ?? '',
      }));
      setDialogErrors((previous) => ({
        ...previous,
        quantity: undefined,
        unit: undefined,
        general: undefined,
      }));
    },
    [],
  );

  const handleCableEditFieldChange =
    (field: keyof CableFormState) =>
    (_event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>, data: { value: string }) => {
      setCableEditDialogValues((previous) => changeCableFormField(previous, field, data.value));
      setCableEditDialogErrors((previous) => ({
        ...previous,
        [field]: undefined,
        general: undefined,
      }));
    };

  const handleCableEditCableTypeSelect = useCallback(
    (_event: unknown, data: { optionValue?: string }) => {
      setCableEditDialogValues((previous) => ({
        ...previous,
        cableTypeId: data.optionValue ?? previous.cableTypeId,
      }));
      setCableEditDialogErrors((previous) => ({
        ...previous,
        cableTypeId: undefined,
        general: undefined,
      }));
    },
    [],
  );

  const handleCableEditMtoSelect = useCallback(
    (_event: unknown, data: { optionValue?: string }) => {
      setCableEditDialogValues((previous) => ({
        ...previous,
        mto: data.optionValue ?? '',
      }));
      setCableEditDialogErrors((previous) => ({
        ...previous,
        mto: undefined,
        general: undefined,
      }));
    },
    [],
  );

  const resetDialog = useCallback(() => {
    setDialogOpen(false);
    setDialogValues(emptyCableMaterialForm);
    setDialogErrors({});
    setDialogSubmitting(false);
    setEditingCableMaterialId(null);
  }, []);

  const resetCableEditDialog = useCallback(() => {
    setCableEditDialogOpen(false);
    setCableEditDialogValues(emptyCableForm);
    setCableEditDialogErrors({});
    setCableEditDialogSubmitting(false);
  }, []);

  const openCableEditDialog = useCallback(() => {
    if (!details) {
      return;
    }

    setCableEditDialogValues(toCableEditFormState(details.cable));
    setCableEditDialogErrors({});
    setCableEditDialogOpen(true);
  }, [details]);

  const openEditDialog = useCallback((material: CableMaterial) => {
    setDialogValues(toCableMaterialFormState(material));
    setDialogErrors({});
    setDialogOpen(true);
    setEditingCableMaterialId(material.id);
  }, []);

  const handleAddCatalogMaterial = async (choice: { description: string }) => {
    if (!projectId || !cableId || !token || !canManageMaterials || addingMaterial) return;
    if (
      details?.cableMaterials.some(
        (material) =>
          normalizeComparableMaterialText(material.name) ===
          normalizeComparableMaterialText(choice.description),
      )
    ) {
      showToast({
        intent: 'error',
        title: 'Material already added',
        body: 'This material is already added to this cable. Edit the existing row to change its quantity.',
      });
      return;
    }
    setAddingMaterial(true);
    try {
      const response = await createCableMaterial(token, projectId, cableId, {
        name: choice.description,
      });
      setDetails((previous) =>
        previous
          ? {
              ...previous,
              cableMaterials: sortMaterials([...previous.cableMaterials, response.cableMaterial]),
              changeLog: appendChangeLog(previous.changeLog, response.changeLogEntry),
            }
          : previous,
      );
      setCatalogDialogOpen(false);
      openEditDialog(response.cableMaterial);
      showToast({ intent: 'success', title: 'Cable material added' });
    } catch (err) {
      showToast({
        intent: 'error',
        title: 'Failed to add cable material',
        body: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setAddingMaterial(false);
    }
  };

  const handleDialogSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!projectId || !cableId || !token) {
      setDialogErrors({
        general: 'You need to be signed in to manage cable materials.',
      });
      return;
    }

    const { input, errors } = buildCableMaterialInput(dialogValues);

    if (Object.keys(errors).length > 0) {
      setDialogErrors(errors);
      return;
    }

    setDialogSubmitting(true);
    setDialogErrors({});

    try {
      if (editingCableMaterialId) {
        const response = await updateCableMaterial(
          token,
          projectId,
          cableId,
          editingCableMaterialId,
          { quantity: input.quantity, unit: input.unit, remarks: input.remarks },
        );

        setDetails((previous) =>
          previous
            ? {
                ...previous,
                cableMaterials: sortMaterials(
                  previous.cableMaterials.map((item) =>
                    item.id === editingCableMaterialId ? response.cableMaterial : item,
                  ),
                ),
                changeLog: appendChangeLog(previous.changeLog, response.changeLogEntry),
              }
            : previous,
        );
        showToast({ intent: 'success', title: 'Cable material updated' });
      }

      resetDialog();
    } catch (err) {
      console.error('Failed to save cable material', err);
      if (err instanceof ApiError) {
        if (typeof err.payload === 'string') {
          setDialogErrors({ general: err.payload });
        } else {
          setDialogErrors({
            name: err.payload.fieldErrors?.name?.[0],
            quantity: err.payload.fieldErrors?.quantity?.[0],
            unit: err.payload.fieldErrors?.unit?.[0],
            remarks: err.payload.fieldErrors?.remarks?.[0],
            general: err.payload.formErrors?.[0],
          });
        }
        showToast({
          intent: 'error',
          title: 'Failed to save cable material',
          body: err.message,
        });
      } else {
        const message = 'Failed to save cable material. Please try again.';
        setDialogErrors({ general: message });
        showToast({
          intent: 'error',
          title: 'Failed to save cable material',
          body: message,
        });
      }
    } finally {
      setDialogSubmitting(false);
    }
  };

  const handleCableEditSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!projectId || !details || !token) {
      setCableEditDialogErrors({
        general: 'You need to be signed in to edit this cable.',
      });
      return;
    }

    const { input, errors } = buildCableInput(cableEditDialogValues);

    if (Object.keys(errors).length > 0) {
      setCableEditDialogErrors(errors);
      return;
    }

    setCableEditDialogSubmitting(true);
    setCableEditDialogErrors({});

    try {
      const response = await updateCable(token, projectId, details.cable.id, input);

      setDetails((previous) => (previous ? { ...previous, cable: response.cable } : previous));
      setProjectCables((previous) => {
        const hasCable = previous.some((item) => item.id === response.cable.id);
        const next = hasCable
          ? previous.map((item) => (item.id === response.cable.id ? response.cable : item))
          : [...previous, response.cable];

        return [...next].sort((a, b) => a.cableId - b.cableId);
      });

      resetCableEditDialog();
      showToast({ intent: 'success', title: 'Cable updated' });

      try {
        const refreshedDetails = await fetchCableDetails(projectId, response.cable.id);
        setDetails({
          ...refreshedDetails,
          cableMaterials: sortMaterials(refreshedDetails.cableMaterials),
        });
      } catch (refreshErr) {
        console.error('Failed to refresh cable details after update', refreshErr);
        showToast({
          intent: 'error',
          title: 'Cable updated, refresh failed',
          body: 'Use Refresh to load the latest material source details.',
        });
      }

      void loadVersions();
    } catch (err) {
      console.error('Save cable failed', err);

      if (err instanceof ApiError) {
        const reasons = [
          ['INSTALL_LENGTH_RECORDED', 'Install length'],
          ['PULL_DATE_RECORDED', 'Pull date'],
          ['CONNECTED_FROM_RECORDED', 'Connected From'],
          ['CONNECTED_TO_RECORDED', 'Connected To'],
          ['TESTED_DATE_RECORDED', 'Cable tested'],
          ['EXECUTION_LOCK_RETAINED', 'retained execution protection'],
        ]
          .filter(([code]) => err.message.includes(code))
          .map(([, label]) => label);
        const message = reasons.length
          ? `${details.cable.tag || details.cable.cableId}: route protected by ${reasons.join(', ')}. No changes were saved.`
          : err.message;
        setCableEditDialogErrors({ ...parseCableFormErrors(err.payload), general: message });
        showToast({
          intent: 'error',
          title: 'Failed to save cable',
          body: message,
        });
      } else {
        const message = 'Failed to save cable. Please try again.';
        setCableEditDialogErrors({ general: message });
        showToast({
          intent: 'error',
          title: 'Failed to save cable',
          body: message,
        });
      }
    } finally {
      setCableEditDialogSubmitting(false);
    }
  };

  const handleDeleteCableMaterial = useCallback(
    async (material: CableMaterial) => {
      if (!projectId || !cableId || !token) {
        showToast({
          intent: 'error',
          title: 'Sign-in required',
          body: 'You need to be signed in to delete cable materials.',
        });
        return;
      }

      const confirmed = window.confirm(
        `Delete cable material "${material.name}"? This action cannot be undone.`,
      );

      if (!confirmed) {
        return;
      }

      setPendingCableMaterialId(material.id);

      try {
        const response = await deleteCableMaterial(token, projectId, cableId, material.id);
        setDetails((previous) =>
          previous
            ? {
                ...previous,
                cableMaterials: previous.cableMaterials.filter((item) => item.id !== material.id),
                changeLog: appendChangeLog(previous.changeLog, response?.changeLogEntry),
              }
            : previous,
        );
        showToast({ intent: 'success', title: 'Cable material deleted' });
      } catch (err) {
        console.error('Failed to delete cable material', err);
        showToast({
          intent: 'error',
          title: 'Failed to delete cable material',
          body: err instanceof ApiError ? err.message : undefined,
        });
      } finally {
        setPendingCableMaterialId(null);
      }
    },
    [cableId, projectId, showToast, token],
  );

  const handleUpdateBaseMaterials = useCallback(async () => {
    if (!projectId || !cableId || !token) {
      showToast({
        intent: 'error',
        title: 'Sign-in required',
        body: 'You need to be signed in to reload base materials.',
      });
      return;
    }

    setSyncingBaseMaterials(true);

    try {
      const response = await syncCableBaseMaterials(token, projectId, cableId);

      setDetails((previous) =>
        previous
          ? {
              ...previous,
              cableTypeDefaultMaterials: sortMaterials(response.cableTypeDefaultMaterials),
              cableMaterials: sortMaterials(response.cableMaterials),
              changeLog: appendChangeLog(previous.changeLog, response.changeLogEntry),
            }
          : previous,
      );

      if (response.summary.hasChanges) {
        showToast({
          intent: 'success',
          title: 'Base materials reloaded',
          body: formatCableMaterialSyncSummary(response.summary),
        });
      } else {
        showToast({
          intent: 'info',
          title: 'Base materials already up to date',
        });
      }
    } catch (err) {
      console.error('Failed to sync cable base materials', err);
      showToast({
        intent: 'error',
        title: 'Failed to reload base materials',
        body: err instanceof ApiError ? err.message : undefined,
      });
    } finally {
      setSyncingBaseMaterials(false);
    }
  }, [cableId, projectId, showToast, token]);

  const handleRefresh = useCallback(() => {
    void loadDetails();
    void loadVersions();
  }, [loadDetails, loadVersions]);

  const pageTitle = details
    ? `Cable ${details.cable.cableId}${details.cable.tag ? ` - ${details.cable.tag}` : ''}`
    : 'Cable details';

  const updatedAt = useMemo(() => {
    if (!details) {
      return null;
    }

    return `Last updated ${dateFormatter.format(new Date(details.cable.updatedAt))}`;
  }, [details]);

  const sourceMaterialDetails = details?.materialCableType;
  const cableTypesForDialog = useMemo(() => {
    if (!details) {
      return cableTypes;
    }

    const hasCurrentCableType = cableTypes.some((type) => type.id === details.cable.cableTypeId);

    if (hasCurrentCableType) {
      return cableTypes;
    }

    return [
      {
        id: details.cable.cableTypeId,
        name: details.cable.typeName,
      },
      ...cableTypes,
    ];
  }, [cableTypes, details]);
  const resolvedCableMaterialSources = useMemo(() => {
    const sourceById = new Map<string, 'default' | 'manual'>();

    if (!details) {
      return sourceById;
    }

    const defaultMaterialsById = new Map<string, CableTypeDefaultMaterial>(
      details.cableTypeDefaultMaterials.map((material) => [material.id, material]),
    );
    const claimedDefaultMaterialIds = new Set<string>();

    for (const material of details.cableMaterials) {
      if (
        material.source === 'default' &&
        material.cableTypeDefaultMaterialId &&
        defaultMaterialsById.has(material.cableTypeDefaultMaterialId)
      ) {
        claimedDefaultMaterialIds.add(material.cableTypeDefaultMaterialId);
      }
    }

    const remainingDefaultMaterialsByKey = new Map<string, CableTypeDefaultMaterial[]>();

    for (const material of details.cableTypeDefaultMaterials) {
      if (claimedDefaultMaterialIds.has(material.id)) {
        continue;
      }

      const key = buildCableMaterialComparisonKey(material);
      const existing = remainingDefaultMaterialsByKey.get(key);

      if (existing) {
        existing.push(material);
      } else {
        remainingDefaultMaterialsByKey.set(key, [material]);
      }
    }

    for (const material of details.cableMaterials) {
      if (material.source === 'default' || material.source === 'manual') {
        sourceById.set(material.id, material.source);
        continue;
      }

      const key = buildCableMaterialComparisonKey(material);
      const candidates = remainingDefaultMaterialsByKey.get(key);

      if (candidates && candidates.length > 0) {
        candidates.shift();
        sourceById.set(material.id, 'default');
      } else {
        sourceById.set(material.id, 'manual');
      }
    }

    return sourceById;
  }, [details]);
  const currentCableIndex = useMemo(
    () => (details ? projectCables.findIndex((cable) => cable.id === details.cable.id) : -1),
    [details, projectCables],
  );
  const previousCable = currentCableIndex > 0 ? projectCables[currentCableIndex - 1] : null;
  const nextCable =
    currentCableIndex >= 0 && currentCableIndex < projectCables.length - 1
      ? projectCables[currentCableIndex + 1]
      : null;

  if (projectLoading || isLoading) {
    return (
      <section className={styles.root} aria-labelledby="cable-details-heading">
        <Spinner label="Loading cable..." />
      </section>
    );
  }

  if (projectError || error || !details || !projectId) {
    return (
      <section className={styles.root} aria-labelledby="cable-details-heading">
        <div className={styles.header}>
          <Title2 id="cable-details-heading">Cable details</Title2>
          <Body1 className={styles.errorText}>
            {projectError ?? error ?? 'Cable not available.'}
          </Body1>
          <div className={styles.headerActions}>
            <Button
              appearance="primary"
              onClick={() => navigate(projectId ? backToProject : '/')}
            >
              Back to project
            </Button>
            <Button onClick={handleRefresh}>Retry</Button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.root} aria-labelledby="cable-details-heading">
      <div className={styles.header}>
        <div className={styles.headerActions}>
          <Button
            appearance="secondary"
            onClick={() => navigate(backToProject)}
          >
            Back to project
          </Button>
          <Button
            appearance="secondary"
            disabled={!previousCable}
            onClick={() =>
              previousCable
                ? navigate(`/projects/${projectId}/cables/${previousCable.id}`)
                : undefined
            }
          >
            Previous
          </Button>
          <Button
            appearance="secondary"
            disabled={!nextCable}
            onClick={() =>
              nextCable ? navigate(`/projects/${projectId}/cables/${nextCable.id}`) : undefined
            }
          >
            Next
          </Button>
          <Button
            appearance="secondary"
            onClick={() =>
              navigate(`/projects/${projectId}/cable-types/${details.cable.cableTypeId}`)
            }
          >
            Open cable type
          </Button>
          {canManageMaterials ? (
            <Button
              appearance="primary"
              onClick={openCableEditDialog}
              disabled={cableEditDialogSubmitting}
            >
              Edit
            </Button>
          ) : null}
          <Button onClick={handleRefresh}>Refresh</Button>
        </div>
        <Title2 id="cable-details-heading">{pageTitle}</Title2>
        {project ? (
          <Body1>
            Project: {project.projectNumber} - {project.name}
          </Body1>
        ) : null}
        {updatedAt ? <Caption1>{updatedAt}</Caption1> : null}
      </div>

      <div className={styles.layout}>
        <Card appearance="outline" className={styles.card}>
          <Title3>Cable</Title3>
          {token && project?.id === projectId && project.progressEnabled && <CableScopePanel
            key={details.cable.id}
            projectId={projectId}
            cableId={details.cable.id}
            token={token}
            editable={canManageMaterials}
          />}
          <div className={styles.cardGrid}>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Cable ID</Caption1>
              <Body1>{details.cable.cableId}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Revision</Caption1>
              <Body1>{formatOptionalText(details.cable.revision)}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>MTO</Caption1>
              <Body1>{formatOptionalText(details.cable.mto)}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Tag</Caption1>
              <Body1>{formatOptionalText(details.cable.tag)}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Type</Caption1>
              <Body1>{details.cable.typeName}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Purpose</Caption1>
              <Body1>{formatOptionalText(details.cable.purpose)}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Diameter [mm]</Caption1>
              <Body1>{formatNumeric(details.cable.diameterMm)}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Weight [kg/m]</Caption1>
              <Body1>{formatNumeric(details.cable.weightKgPerM)}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>From location</Caption1>
              <EndLink project={projectId} match={connection?.From} text={formatOptionalText(details.cable.fromLocation)} />
              {connection && <Endpoint key={connection.id+"From"} connection={connection} end="From" project={projectId} edit={canManageMaterials} refresh={links.refresh} />}
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>To location</Caption1>
              <EndLink project={projectId} match={connection?.To} text={formatOptionalText(details.cable.toLocation)} />
              {connection && <Endpoint key={connection.id+"To"} connection={connection} end="To" project={projectId} edit={canManageMaterials} refresh={links.refresh} />}
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Delivery</Caption1>
              <Body1>{formatOptionalText(details.cable.delivery)}</Body1>
            </div>
            <div className={styles.field}>
              <Caption1 className={styles.label}>Design length [m]</Caption1>
              <Body1>{formatNumeric(details.cable.designLength)}</Body1>
            </div>
          </div>
          <div className={styles.field}>
            <Related project={projectId} connection={connection} />
            {links.error && <Button onClick={links.refresh}>Retry equipment links</Button>}
            <Caption1 className={styles.label}>Remarks</Caption1>
            <Body1 style={{ whiteSpace: 'pre-wrap' }}>
              <CableObstacleRemarks
                projectId={details.cable.projectId}
                cableId={details.cable.id}
                remarks={details.cable.remarks}
              />
            </Body1>
          </div>
        </Card>

        <Card appearance="outline" className={styles.card}>
          <Title3>Materials source</Title3>
          {sourceMaterialDetails ? (
            <div className={styles.cardGrid}>
              <div className={styles.field}>
                <Caption1 className={styles.label}>Material</Caption1>
                <Body1>{formatOptionalText(sourceMaterialDetails.material)}</Body1>
              </div>
              <div className={styles.field}>
                <Caption1 className={styles.label}>Manufacturer</Caption1>
                <Body1>{formatOptionalText(sourceMaterialDetails.manufacturer)}</Body1>
              </div>
              <div className={styles.field}>
                <Caption1 className={styles.label}>Part No.</Caption1>
                <Body1>{formatOptionalText(sourceMaterialDetails.partNo)}</Body1>
              </div>
              <div className={styles.field}>
                <Caption1 className={styles.label}>Description</Caption1>
                <Body1>{formatOptionalText(sourceMaterialDetails.description)}</Body1>
              </div>
              <div className={styles.field}>
                <Caption1 className={styles.label}>Remarks</Caption1>
                <Body1>{formatOptionalText(sourceMaterialDetails.remarks)}</Body1>
              </div>
            </div>
          ) : (
            <Body1 className={styles.readOnlyNotice}>
              The source material cable type is no longer available in Materials.
            </Body1>
          )}
        </Card>
      </div>

      <Card appearance="outline" className={styles.fullWidthCard}>
        <div className={styles.sectionHeader}>
          <Title3>Cable routing</Title3>
          {canManageMaterials ? (
            <Button onClick={openCableEditDialog}>Edit routing and execution</Button>
          ) : null}
        </div>
        <Caption1 className={styles.label}>Used route</Caption1>
        <CableRoutingValue cable={details.cable} />
        <div className={styles.field}>
          <Caption1 className={styles.label}>Manual route</Caption1>
          <Body1 className={styles.routingText}>
            {formatOptionalText(
              details.cable.routingControl?.manualRouting ??
                (details.cable.routingControl ? null : details.cable.routing),
            )}
          </Body1>
          <Caption1>
            {details.cable.routingControl?.manualProtected
              ? 'Manually assigned route — keep'
              : 'Automatic routing is allowed unless execution protection applies.'}
          </Caption1>
        </div>
        <Field label="Automatically calculated route">
          <Textarea
            value={details.cable.autoCalculatedRouting ?? ''}
            readOnly
            placeholder="No calculated route"
          />
        </Field>
        {details.cable.autoRoutingStatus ? (
          <Caption1>Automatic route: {details.cable.autoRoutingStatus}</Caption1>
        ) : null}
        {!details.cable.routing &&
        !details.cable.routingControl?.manualProtected &&
        !details.cable.routingControl?.executionLocked ? (
          <Body1 role="status">
            Waiting for a current automatic route. Enable automatic recalculation or calculate this
            cable in Path Finder.
          </Body1>
        ) : null}
        {details.cable.routingControl?.executionLocked ? (
          <Body1>
            Execution protection keeps the used route unchanged. New automatic results remain
            available separately.
          </Body1>
        ) : null}
        {details.cable.routingDiagnostics?.length ? (
          <Body1 role="status">
            {details.cable.routingDiagnostics.map(routingDiagnosticText).join('; ')}
          </Body1>
        ) : null}
        {details.cable.manualRouteLengthStatus &&
        details.cable.manualRouteLengthStatus !== 'not-calculated' ? (
          <div className={styles.field}>
            <Caption1 className={styles.label}>Calculated manual route length [m]</Caption1>
            <Body1>{formatNumeric(details.cable.manualRouteLength ?? null)}</Body1>
            <Caption1>
              {details.cable.manualRouteLengthStatus === 'calculated'
                ? 'Calculated from the saved manual route.'
                : `Manual route length is ${details.cable.manualRouteLengthStatus}. Earlier length is not current.`}
            </Caption1>
            <Caption1>
              {details.cable.routingControl?.executionLocked
                ? 'Execution protection keeps Design length unchanged.'
                : 'A successful check of the used protected manual route updates Design length automatically.'}
            </Caption1>
          </div>
        ) : null}
        <div className={styles.field}>
          <Caption1 className={styles.label}>Auto calculated length [m]</Caption1>
          <CableAutoCalculatedLength value={details.cable} />
        </div>
        <div className={styles.cardGrid}>
          <div className={styles.field}>
            <Caption1 className={styles.label}>Install length [m]</Caption1>
            <Body1>{formatNumeric(details.cable.installLength)}</Body1>
          </div>
          {(['pullDate', 'connectedFrom', 'connectedTo', 'tested'] as const).map((field) => (
            <div key={field} className={styles.field}>
              <Caption1 className={styles.label}>
                {
                  {
                    pullDate: 'Pull date',
                    connectedFrom: 'Connected From',
                    connectedTo: 'Connected To',
                    tested: 'Cable tested',
                  }[field]
                }
              </Caption1>
              <Body1>{details.cable[field]?.slice(0, 10) || '-'}</Body1>
            </div>
          ))}
        </div>
      </Card>

      <Card appearance="outline" className={styles.fullWidthCard}>
        <div className={styles.sectionHeader}>
          <div>
            <Title3>Cable materials</Title3>
            <Caption1 className={styles.readOnlyNotice}>
              Base materials come from the cable type&apos;s additional default materials. Use
              Reload base materials to refresh default rows from the cable type while keeping manual
              rows on this cable.
            </Caption1>
          </div>
          <div className={styles.sectionActions}>
            {canManageMaterials ? (
              <Button
                appearance="secondary"
                onClick={() => void handleUpdateBaseMaterials()}
                disabled={syncingBaseMaterials}
              >
                {syncingBaseMaterials ? 'Reloading...' : 'Reload base materials'}
              </Button>
            ) : null}
            {canManageMaterials ? (
              <Button
                appearance="primary"
                onClick={() => setCatalogDialogOpen(true)}
                disabled={syncingBaseMaterials}
              >
                Add cable material
              </Button>
            ) : null}
          </div>
        </div>

        {details.cableMaterials.length === 0 ? (
          <div className={styles.emptyState}>
            <Body1>
              {canManageMaterials
                ? 'No cable materials added yet. Use the button above to create the first one.'
                : 'No cable materials have been added for this cable.'}
            </Body1>
          </div>
        ) : (
          <div className={styles.tableContainer}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.tableHeadCell}>Material</th>
                  <th className={styles.tableHeadCell}>Source</th>
                  <th className={mergeClasses(styles.tableHeadCell, styles.numericCell)}>
                    Quantity
                  </th>
                  <th className={styles.tableHeadCell}>Unit</th>
                  <th className={styles.tableHeadCell}>Remarks</th>
                  {canManageMaterials ? <th className={styles.tableHeadCell}>Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {details.cableMaterials.map((material) => {
                  const isBusy = pendingCableMaterialId === material.id;
                  const materialSource = resolvedCableMaterialSources.get(material.id) ?? 'manual';

                  return (
                    <tr key={material.id}>
                      <td className={styles.tableCell}>{material.name}</td>
                      <td className={styles.tableCell}>
                        {formatCableMaterialSource(materialSource)}
                      </td>
                      <td className={mergeClasses(styles.tableCell, styles.numericCell)}>
                        {formatNumeric(material.quantity)}
                      </td>
                      <td className={styles.tableCell}>
                        {formatOptionalText(normalizeMaterialUnit(material.unit))}
                      </td>
                      <td className={styles.tableCell}>{formatOptionalText(material.remarks)}</td>
                      {canManageMaterials ? (
                        <td className={styles.tableCell}>
                          <div className={styles.actionsCell}>
                            <Button
                              size="small"
                              onClick={() => openEditDialog(material)}
                              disabled={isBusy || syncingBaseMaterials}
                            >
                              Edit
                            </Button>
                            <Button
                              size="small"
                              appearance="secondary"
                              onClick={() => void handleDeleteCableMaterial(material)}
                              disabled={isBusy || syncingBaseMaterials}
                            >
                              Delete
                            </Button>
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card appearance="outline" className={styles.fullWidthCard}>
        <Accordion collapsible>
          <AccordionItem value="revisions">
            <AccordionHeader>Revisions</AccordionHeader>
            <AccordionPanel>
              <div className={styles.accordionPanelContent}>
                <div className={styles.sectionHeader}>
                  <Caption1 className={styles.readOnlyNotice}>
                    Compare saved cable field snapshots across revisions.
                  </Caption1>
                  <div className={styles.sectionActions}>
                    <Button
                      appearance="secondary"
                      onClick={() => void loadVersions()}
                      disabled={versionsLoading}
                    >
                      {versionsLoading ? 'Loading...' : 'Reload revisions'}
                    </Button>
                  </div>
                </div>

                {versionsLoading ? (
                  <Spinner label="Loading cable revisions..." />
                ) : versionsError ? (
                  <Body1 className={styles.errorText}>{versionsError}</Body1>
                ) : cableVersions.length === 0 ? (
                  <div className={styles.emptyState}>
                    <Body1>No saved revisions for this cable yet.</Body1>
                  </div>
                ) : (
                  <>
                    <div className={styles.compareControls}>
                      <Field label="Selected revision">
                        <Combobox
                          selectedOptions={selectedVersion ? [selectedVersion.id] : []}
                          value={
                            selectedVersion ? formatCableVersionOption(selectedVersion) : undefined
                          }
                          onOptionSelect={handleSelectedVersionChange}
                          freeform={false}
                        >
                          {cableVersions.map((version) => (
                            <Option key={version.id} value={version.id}>
                              {formatCableVersionOption(version)}
                            </Option>
                          ))}
                        </Combobox>
                      </Field>
                      <Field label="Compare against">
                        <Combobox
                          placeholder="Select a revision to compare"
                          selectedOptions={comparedVersion ? [comparedVersion.id] : []}
                          value={
                            comparedVersion ? formatCableVersionOption(comparedVersion) : undefined
                          }
                          onOptionSelect={handleComparedVersionChange}
                          freeform={false}
                        >
                          {cableVersions.map((version) => (
                            <Option key={version.id} value={version.id}>
                              {formatCableVersionOption(version)}
                            </Option>
                          ))}
                        </Combobox>
                      </Field>
                    </div>

                    {selectedVersion ? (
                      <div className={styles.compareSummary}>
                        <div className={styles.cardGrid}>
                          <div className={styles.field}>
                            <Caption1 className={styles.label}>Selected</Caption1>
                            <Body1>
                              v{selectedVersion.versionNumber}
                              {selectedVersion.revision ? ` - ${selectedVersion.revision}` : ''}
                            </Body1>
                          </div>
                          <div className={styles.field}>
                            <Caption1 className={styles.label}>Selected change</Caption1>
                            <Body1>{formatCableVersionChange(selectedVersion)}</Body1>
                          </div>
                          <div className={styles.field}>
                            <Caption1 className={styles.label}>Selected changed by</Caption1>
                            <Body1>{formatCableVersionUser(selectedVersion)}</Body1>
                          </div>
                          <div className={styles.field}>
                            <Caption1 className={styles.label}>Selected changed at</Caption1>
                            <Body1>{formatCableVersionTimestamp(selectedVersion.changedAt)}</Body1>
                          </div>
                          <div className={styles.field}>
                            <Caption1 className={styles.label}>Compared</Caption1>
                            <Body1>
                              {comparedVersion
                                ? `v${comparedVersion.versionNumber}${
                                    comparedVersion.revision ? ` - ${comparedVersion.revision}` : ''
                                  }`
                                : '-'}
                            </Body1>
                          </div>
                          <div className={styles.field}>
                            <Caption1 className={styles.label}>Compared changed by</Caption1>
                            <Body1>
                              {comparedVersion ? formatCableVersionUser(comparedVersion) : '-'}
                            </Body1>
                          </div>
                          <div className={styles.field}>
                            <Caption1 className={styles.label}>Compared changed at</Caption1>
                            <Body1>
                              {comparedVersion
                                ? formatCableVersionTimestamp(comparedVersion.changedAt)
                                : '-'}
                            </Body1>
                          </div>
                        </div>

                        {!comparedVersion ? (
                          <Caption1 className={styles.readOnlyNotice}>
                            Select another revision to compare against the selected one.
                          </Caption1>
                        ) : comparedVersionDiffs.length === 0 ? (
                          <Caption1 className={styles.readOnlyNotice}>
                            No tracked field differences between these revisions.
                          </Caption1>
                        ) : (
                          <div className={styles.tableContainer}>
                            <table className={styles.table}>
                              <thead>
                                <tr>
                                  <th className={styles.tableHeadCell}>Field</th>
                                  <th className={styles.tableHeadCell}>
                                    v{selectedVersion.versionNumber}
                                  </th>
                                  <th className={styles.tableHeadCell}>
                                    v{comparedVersion.versionNumber}
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {comparedVersionDiffs.map((change) => (
                                  <tr key={change.label}>
                                    <td className={styles.tableCell}>{change.label}</td>
                                    <td className={styles.tableCell}>{change.nextValue}</td>
                                    <td className={styles.tableCell}>{change.previousValue}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    ) : null}

                    <div className={styles.tableContainer}>
                      <table className={styles.table}>
                        <thead>
                          <tr>
                            <th className={styles.tableHeadCell}>Version</th>
                            <th className={styles.tableHeadCell}>Revision</th>
                            <th className={styles.tableHeadCell}>Change</th>
                            <th className={styles.tableHeadCell}>Changed by</th>
                            <th className={styles.tableHeadCell}>Changed at</th>
                            <th className={styles.tableHeadCell}>Field changes</th>
                          </tr>
                        </thead>
                        <tbody>
                          {cableVersions.map((version, index) => {
                            const previousVersion = cableVersions[index + 1] ?? null;
                            const fieldChanges = diffCableVersions(version, previousVersion);

                            return (
                              <tr key={version.id}>
                                <td className={styles.tableCell}>v{version.versionNumber}</td>
                                <td className={styles.tableCell}>{version.revision ?? '-'}</td>
                                <td className={styles.tableCell}>
                                  {formatCableVersionChange(version)}
                                </td>
                                <td className={styles.tableCell}>
                                  {formatCableVersionUser(version)}
                                </td>
                                <td className={styles.tableCell}>
                                  {formatCableVersionTimestamp(version.changedAt)}
                                </td>
                                <td className={styles.tableCell}>
                                  {previousVersion === null ? (
                                    <Caption1>Initial snapshot</Caption1>
                                  ) : fieldChanges.length === 0 ? (
                                    <Caption1>No tracked field changes</Caption1>
                                  ) : (
                                    fieldChanges.map((change) => (
                                      <div key={change.label}>
                                        <strong>{change.label}:</strong> {change.previousValue} to{' '}
                                        {change.nextValue}
                                      </div>
                                    ))
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            </AccordionPanel>
          </AccordionItem>
        </Accordion>
      </Card>

      <AssistantPanel key={"assistant-" + cableId} projectId={projectId} writable={canManageMaterials} />
      <Accordion collapsible defaultOpenItems={[]} key={details.cable.id}>
        <AccordionItem value="change-tracker" className={styles.fullWidthCard}>
          <AccordionHeader>Change tracker</AccordionHeader>
          <AccordionPanel>
            <ChangeLogTable
              entries={changeLog}
              label="Change tracker"
              fileName={`cable-${details.cable.tag || details.cable.cableId}-change-log`}
              loading={versionsLoading}
              error={versionsError}
              onRetry={() => void loadVersions()}
              canExport={canExportChangeLogs(user, token)}
            />
          </AccordionPanel>
        </AccordionItem>
      </Accordion>

      <CableDialog
        styles={styles}
        open={cableEditDialogOpen}
        mode="edit"
        values={cableEditDialogValues}
        errors={cableEditDialogErrors}
        submitting={cableEditDialogSubmitting}
        cableTypes={cableTypesForDialog}
        onFieldChange={handleCableEditFieldChange}
        onCableTypeSelect={handleCableEditCableTypeSelect}
        onMtoSelect={handleCableEditMtoSelect}
        onSubmit={(event) => void handleCableEditSubmit(event)}
        onDismiss={resetCableEditDialog}
        visibleFields={CABLE_DETAILS_DIALOG_VISIBLE_FIELDS}
      />

      <ChangeOrderMaterialDialog
        open={catalogDialogOpen}
        adding={addingMaterial}
        documentName="cable materials"
        categories={CABLE_MATERIAL_CATEGORIES}
        doubleWidth
        onDismiss={() => !addingMaterial && setCatalogDialogOpen(false)}
        onSelect={handleAddCatalogMaterial}
      />

      <Dialog
        open={dialogOpen}
        onOpenChange={(_, data) => {
          if (!data.open) {
            resetDialog();
          }
        }}
      >
        <DialogSurface style={{ width: '1200px', maxWidth: 'calc(100vw - 32px)' }}>
          <form className={styles.dialogForm} onSubmit={(event) => void handleDialogSubmit(event)}>
            <DialogBody>
              <DialogTitle>Edit cable material</DialogTitle>
              <DialogContent>
                <Field
                  label="Material"
                  validationState={dialogErrors.name ? 'error' : undefined}
                  validationMessage={dialogErrors.name}
                >
                  <Input value={dialogValues.name} readOnly />
                </Field>
                <Field
                  label="Quantity"
                  validationState={dialogErrors.quantity ? 'error' : undefined}
                  validationMessage={dialogErrors.quantity}
                >
                  <Input
                    ref={quantityInputRef}
                    value={dialogValues.quantity}
                    onChange={handleDialogFieldChange('quantity')}
                    inputMode="decimal"
                  />
                </Field>
                <Field
                  label="Unit"
                  validationState={dialogErrors.unit ? 'error' : undefined}
                  validationMessage={dialogErrors.unit}
                >
                  <Combobox
                    placeholder="Select unit"
                    selectedOptions={dialogValues.unit ? [dialogValues.unit] : []}
                    value={dialogValues.unit}
                    onOptionSelect={handleMaterialUnitSelect}
                    freeform={false}
                  >
                    {MATERIAL_UNITS.map((unitOption) => (
                      <Option key={unitOption} value={unitOption}>
                        {unitOption}
                      </Option>
                    ))}
                  </Combobox>
                </Field>
                <Field
                  label="Remarks"
                  validationState={dialogErrors.remarks ? 'error' : undefined}
                  validationMessage={dialogErrors.remarks}
                >
                  <Textarea
                    value={dialogValues.remarks}
                    onChange={handleDialogFieldChange('remarks')}
                    rows={4}
                  />
                </Field>
                {dialogErrors.general ? (
                  <Body1 className={styles.errorText}>{dialogErrors.general}</Body1>
                ) : null}
              </DialogContent>
              <DialogActions className={styles.dialogActions}>
                <Button type="button" onClick={resetDialog} disabled={dialogSubmitting}>
                  Cancel
                </Button>
                <Button type="submit" appearance="primary" disabled={dialogSubmitting}>
                  {dialogSubmitting ? 'Saving...' : 'Save changes'}
                </Button>
              </DialogActions>
            </DialogBody>
          </form>
        </DialogSurface>
      </Dialog>
    </section>
  );
};
