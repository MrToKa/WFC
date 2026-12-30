import { getTrayDisplayMaterial, isNewTrayMaterialSelection } from './TrayDetails/trayMaterialSnapshot';
import { TrayValuesPreview } from './TrayDetails/TrayValuesPreview';
import './reportVariables.css';
import { AssistantPanel } from './AssistantPanel';
import { generateId } from '@/utils/generateId';
import { TrayReportGeneration } from '@/utils/trayReportGeneration';
import { LoadCurveDrawingService } from './TrayDetails/loadCurveDrawingService';
import { getCatalog } from '@/api/reportVariables';
import { definitions } from '../../shared/reportVariables';
import { checkReportTemplate } from '../../shared/checkReportTemplate';
import { CABLE_MTO_OPTIONS } from '@/api/types/cable';
import { fetchCableReportSummary } from '@/api/cables';
import { canEditProject, canExportChangeLogs, canReadCatalogs } from '@/utils/permissions';
import type { ChangeEvent, FormEvent } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Body1,
  Button,
  Checkbox,
  Caption1,
  Dropdown,
  Field,
  Input,
  Option,
  Spinner,
  makeStyles,
  shorthands,
  tokens
} from '@fluentui/react-components';
import type { CheckboxOnChangeData } from '@fluentui/react-components';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ApiError,
  deleteTray,
  updateTray,
  downloadProjectFile,
  fetchProjectFiles,
  downloadTemplateFile
} from '@/api/client';
import { fetchTrayDrawingSnapshot, saveTrayDrawingSettings, exportTrayDrawing, drawingBlobBase64, TrayDrawingApiError, type DrawingSettingsWrite } from '@/api/trayDrawing';
import { resolveTrayAutoLength } from '@/viewer/trayAutoLength';
import { computeTrayDrawing, replayTrayDrawing, type DrawingCanvas } from '../../shared/trayDrawing/index';
import { makeTrayDrawingInput, measureTrayDrawingFreeSpace, trayDrawingDiagnostics } from '../../shared/trayDrawingInputs';
import { trayBundleOverrideSchema } from '../../shared/trayDrawingSnapshot';
import type { TrayAutoLengthMeasurement } from '../../shared/trayAutoLength';
import type {
  CableBundleSpacing,
  ProjectCableCategorySettings,
  ProjectCableLayout
} from '@/api/types';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useProjectTrayPurposes } from '@/hooks/useProjectTrayPurposes';
import {
  getTrayBundleOverrides,
  clearTrayBundleOverrides,
  validateBundleRanges,
  generateBundleRangeId,
  type TrayBundleOverride,
  type CustomBundleRange
} from '@/utils/trayBundleOverrides';

// Import refactored modules
import {
  useTrayData,
  useMaterialData,
  useMaterialSupports,
  useLoadCurveData,
  useTrayCalculations,
  useGroundingCable,
  useLoadCurveEvaluation,
  useProjectCableTypes
} from './TrayDetails/hooks';
import {
  toTrayFormState,
  parseNumberInput,
  buildTrayInput,
  applyTrayAutoLength,
  requiresTrayAutoLengthApproval,
  updateTrayFormField,
  TrayAutoLengthRequest,
  formatDimensionValue,
  formatWeightValue,
  matchCableCategory
} from './TrayDetails/TrayDetails.utils';
import { TrayFormState, TrayFormErrors } from './TrayDetails/TrayDetails.types';
import { TrayChangeTracker } from './TrayDetails/components/TrayChangeTracker';
import { TrefoilClampControls } from './TrayDetails/components/TrefoilClampControls';
import { useTrefoilClampSettings } from './TrayDetails/hooks/useTrefoilClampSettings';
import { calculateTrefoilClampWeight } from './TrayDetails/trefoilClamps';
import {
  TrayDetailsHeader,
  CablesTableSection,
  TrayInfoSection,
  TrayEditForm,
  SupportCalculationsSection,
  WeightCalculationsSection,
  GroundingCableControls,
  LoadCurveSection
} from './TrayDetails/components';
import {
  CABLE_CATEGORY_CONFIG,
  CABLE_CATEGORY_ORDER,
  DEFAULT_CATEGORY_SETTINGS,
  DEFAULT_CABLE_SPACING,
  type CableCategoryKey
} from './ProjectDetails/hooks/cableLayoutDefaults';
import {
  type TrayLayoutSummary,
} from './TrayDetails/trayDrawingService';
import {
  canvasToBlob,
  buildTrayPlaceholderValues,
  replaceDocxPlaceholders,
  resolveTrayReportImageFallbacks,
  type TrayPlaceholderContext,
  type PlaceholderImageSource,
  type WordTableDefinition,
  type DocxImageDefinition,
  MISSING_VALUE_PLACEHOLDER
} from './TrayDetails/trayReportUtils';

const WORD_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const sanitizeFileComponent = (value: string): string => {
  if (!value) {
    return 'value';
  }
  return (
    value
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^\w\s-]+/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 60) || 'value'
  );
};

const buildReportFileNames = (
  projectNumber: string,
  projectName: string,
  trayName: string
) => {
  const projectNumberPart = sanitizeFileComponent(projectNumber);
  const projectNamePart = sanitizeFileComponent(projectName);
  const trayNamePart = sanitizeFileComponent(trayName);

  const sharedPrefix =
    [projectNumberPart, projectNamePart, trayNamePart]
      .filter((segment) => segment && segment !== '')
      .join('_') || 'Tray';

  return {
    loadCurve: `${sharedPrefix}_LoadCurve.jpeg`,
    bundles: `${sharedPrefix}_Bundles.jpeg`,
    report: `${projectNumberPart}_${projectNamePart} - Cable tray calculations - ${trayNamePart}.docx`
  };
};

const triggerFileDownload = (blob: Blob, fileName: string) => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

type TrayReportBaseContext = Omit<
  TrayPlaceholderContext,
  'projectFiles' | 'loadCurveImageFileName' | 'bundlesImageFileName'
>;

const EMUS_PER_PIXEL = 9525;
const EMUS_PER_INCH = 914400;
const MAX_IMAGE_WIDTH_EMU = 6.4 * EMUS_PER_INCH;
const MAX_IMAGE_HEIGHT_EMU = 9 * EMUS_PER_INCH;
const FULL_PAGE_IMAGE_WIDTH_EMU = 6.4 * EMUS_PER_INCH;
const FULL_PAGE_TARGET_HEIGHT_EMU = 7.5 * EMUS_PER_INCH;
const TRAY_TEMPLATE_MAX_HEIGHT_EMU = 4.5 * EMUS_PER_INCH;

type PendingImagePlaceholder = {
  blob: Blob;
  fileName: string;
  description: string;
  layout?: 'default' | 'full-page';
  maxHeightEmu?: number;
};

const readImageDimensions = (blob: Blob): Promise<{
  width: number;
  height: number;
}> =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      resolve({ width: image.naturalWidth, height: image.naturalHeight });
      URL.revokeObjectURL(url);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Failed to read image dimensions'));
    };
    image.src = url;
  });

const computeImageSizeEmu = async (
  blob: Blob,
  options?: {
    layout?: 'default' | 'full-page';
    maxHeightEmu?: number;
  }
) => {
  const layout = options?.layout ?? 'default';
  const isFullPage = layout === 'full-page';
  const maxWidth = isFullPage
    ? FULL_PAGE_IMAGE_WIDTH_EMU
    : MAX_IMAGE_WIDTH_EMU;
  try {
    const { width, height } = await readImageDimensions(blob);
    if (!width || !height) {
      throw new Error('The report image has no readable dimensions.');
    }

    const rawWidthEmu = width * EMUS_PER_PIXEL;
    const rawHeightEmu = height * EMUS_PER_PIXEL;

    if (isFullPage) {
      const targetHeight = FULL_PAGE_TARGET_HEIGHT_EMU;
      let scale = targetHeight / rawHeightEmu;
      let scaledWidth = rawWidthEmu * scale;

      if (scaledWidth > maxWidth) {
        scale = maxWidth / rawWidthEmu;
        scaledWidth = maxWidth;
      }

      return {
        widthEmu: Math.round(scaledWidth),
        heightEmu: Math.round(rawHeightEmu * scale)
      };
    }

    const maxHeight = options?.maxHeightEmu ?? MAX_IMAGE_HEIGHT_EMU;
    const scale = Math.min(maxWidth / rawWidthEmu, maxHeight / rawHeightEmu, 1);

    return {
      widthEmu: Math.round(rawWidthEmu * scale),
      heightEmu: Math.round(rawHeightEmu * scale)
    };
  } catch {
    throw new Error('Failed to read the report image dimensions.');
  }
};

const prepareImageDefinitions = async (
  placeholders: Record<string, PendingImagePlaceholder>
): Promise<Record<string, DocxImageDefinition>> => {
  const entries = await Promise.all(
    Object.entries(placeholders).map(async ([placeholder, data]) => {
      try {
        const { widthEmu, heightEmu } = await computeImageSizeEmu(
          data.blob,
          { layout: data.layout, maxHeightEmu: data.maxHeightEmu }
        );
        const buffer = await data.blob.arrayBuffer();
        const fileStem = data.fileName.replace(/\.[^.]+$/, '');

        const definition: DocxImageDefinition = {
          data: new Uint8Array(buffer),
          widthEmu,
          heightEmu,
          fileName: fileStem,
          contentType: data.blob.type || 'image/jpeg',
          description: data.description
        };

        return [placeholder, definition] as const;
      } catch (error) {
        console.error(
          `Failed to prepare image for placeholder "${placeholder}"`,
          error
        );
        return null;
      }
    })
  );

  return Object.fromEntries(
    entries.filter(
      (entry): entry is [string, DocxImageDefinition] => entry !== null
    )
  );
};

const rotateImageBlob = async (
  blob: Blob,
  direction: 'ccw90' | 'cw90'
): Promise<Blob> => {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return blob;
  }

  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();

    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(blob);
          return;
        }

        const angle = direction === 'ccw90' ? -Math.PI / 2 : Math.PI / 2;
        canvas.width = image.height;
        canvas.height = image.width;

        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(angle);
        ctx.drawImage(image, -image.width / 2, -image.height / 2);

        canvasToBlob(canvas, blob.type || 'image/jpeg', 0.92)
          .then((rotatedBlob) => {
            resolve(rotatedBlob);
          })
          .catch(() => resolve(blob));
      } finally {
        URL.revokeObjectURL(url);
      }
    };

    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(blob);
    };

    image.src = url;
  });
};

const BUNDLE_SPACING_OPTIONS: CableBundleSpacing[] = ['0', '1D', '2D'];

type BundleCategoryFormState = {
  maxRows: string;
  maxColumns: string;
  bundleSpacing: CableBundleSpacing;
  trefoil: boolean;
  trefoilSpacing: boolean;
  phaseRotation: boolean;
};

type BundleFormState = Record<CableCategoryKey, BundleCategoryFormState>;
type BundleFormErrors = Record<CableCategoryKey, string | null>;

// Custom bundle range form state (min/max/maxRows as strings for input handling)
type CustomBundleRangeFormState = {
  id: string;
  min: string;
  max: string;
  maxRows: string;
};

type CustomBundleRangesFormState = Record<CableCategoryKey, CustomBundleRangeFormState[]>;
type CustomBundleRangesErrors = Record<CableCategoryKey, string | null>;

const createEmptyCustomBundleRangesFormState = (): CustomBundleRangesFormState => ({
  mv: [],
  power: [],
  vfd: [],
  control: []
});

const createEmptyCustomBundleRangesErrors = (): CustomBundleRangesErrors => ({
  mv: null,
  power: null,
  vfd: null,
  control: null
});

const normalizeCustomBundleRangeMaxRows = (
  value: number | null | undefined
): number | null => {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return null;
  }

  if (value < 1 || value > 1_000) {
    return null;
  }

  return value;
};

const parseBundleRangeMaxRowsInput = (value: string): number | null => {
  const trimmed = value.trim();
  if (trimmed === '') {
    return null;
  }

  const parsed = Number(trimmed);
  return normalizeCustomBundleRangeMaxRows(parsed);
};

/**
 * Builds custom bundle ranges form state from project-level ranges or tray-level overrides.
 * When initializing for tray edit, we pre-populate from project ranges if tray has no overrides.
 */
const buildCustomBundleRangesFormState = (
  projectRanges: Partial<Record<CableCategoryKey, CustomBundleRange[]>> | null | undefined,
  trayOverrideRanges: Partial<Record<CableCategoryKey, CustomBundleRange[]>> | null | undefined
): CustomBundleRangesFormState => {
  const result = createEmptyCustomBundleRangesFormState();
  
  // Use tray overrides if they exist, otherwise fall back to project ranges
  const sourceRanges = trayOverrideRanges && Object.keys(trayOverrideRanges).length > 0
    ? trayOverrideRanges
    : projectRanges;

  if (!sourceRanges) {
    return result;
  }

  for (const key of CABLE_CATEGORY_ORDER) {
    const ranges = sourceRanges[key];
    if (ranges && ranges.length > 0) {
      result[key] = ranges.map((range) => ({
        id: range.id,
        min: String(range.min),
        max: String(range.max),
        maxRows:
          normalizeCustomBundleRangeMaxRows(range.maxRows ?? null) !== null
            ? String(range.maxRows)
            : ''
      }));
    }
  }

  return result;
};

const parseCustomBundleRangesFormState = (
  formState: CustomBundleRangesFormState
): Partial<Record<CableCategoryKey, CustomBundleRange[]>> => {
  const result: Partial<Record<CableCategoryKey, CustomBundleRange[]>> = {};

  for (const key of CABLE_CATEGORY_ORDER) {
    const ranges = formState[key];
    if (ranges.length > 0) {
      result[key] = ranges
        .map((range) => {
          const parsedMaxRows = parseBundleRangeMaxRowsInput(range.maxRows);
          return {
            id: range.id,
            min: parseFloat(range.min) || 0,
            max: parseFloat(range.max) || 0,
            ...(parsedMaxRows !== null ? { maxRows: parsedMaxRows } : {})
          };
        })
        .filter((range) => range.min >= 0 && range.max > 0);
    }
  }

  return result;
};

const createBundleFormErrors = (): BundleFormErrors => ({
  mv: null,
  power: null,
  vfd: null,
  control: null
});

const buildBundleFormState = (
  layout: ProjectCableLayout | null,
  overrides: Partial<Record<CableCategoryKey, ProjectCableCategorySettings>> | null
): BundleFormState =>
  CABLE_CATEGORY_ORDER.reduce((acc, key) => {
    const defaults = DEFAULT_CATEGORY_SETTINGS[key];
    const settings = overrides?.[key] ?? layout?.[key] ?? defaults;
    const maxRows = settings?.maxRows ?? defaults.maxRows;
    const maxColumns = settings?.maxColumns ?? defaults.maxColumns;
    const bundleSpacing = settings?.bundleSpacing ?? defaults.bundleSpacing;
    const validBundleSpacing = BUNDLE_SPACING_OPTIONS.includes(bundleSpacing)
      ? bundleSpacing
      : defaults.bundleSpacing;

    const trefoil =
      settings?.trefoil === null || settings?.trefoil === undefined
        ? defaults.trefoil
        : settings.trefoil;
    const trefoilSpacing =
      settings?.trefoilSpacingBetweenBundles === null ||
      settings?.trefoilSpacingBetweenBundles === undefined
        ? defaults.trefoilSpacingBetweenBundles
        : settings.trefoilSpacingBetweenBundles;
    const phaseRotation =
      settings?.applyPhaseRotation === null ||
      settings?.applyPhaseRotation === undefined
        ? defaults.applyPhaseRotation
        : settings.applyPhaseRotation;

    acc[key] = {
      maxRows: maxRows !== null && maxRows !== undefined ? String(maxRows) : '',
      maxColumns:
        maxColumns !== null && maxColumns !== undefined ? String(maxColumns) : '',
      bundleSpacing: validBundleSpacing,
      trefoil: Boolean(trefoil),
      trefoilSpacing: Boolean(trefoilSpacing),
      phaseRotation: Boolean(phaseRotation)
    };
    return acc;
  }, {} as BundleFormState);

const parseBundleInteger = (
  value: string,
  label: 'rows' | 'columns'
): { numeric: number | null; error?: string } => {
  const trimmed = value.trim();
  if (trimmed === '') {
    return { numeric: null };
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return { numeric: null, error: `Enter a whole number for ${label}` };
  }

  if (!Number.isInteger(parsed)) {
    return { numeric: null, error: 'Only whole numbers are allowed' };
  }

  if (parsed < 1) {
    return { numeric: null, error: 'Value must be at least 1' };
  }

  if (parsed > 1_000) {
    return { numeric: null, error: 'Value is too large' };
  }

  return { numeric: parsed };
};

const buildBundleCategorySettingsFromFormState = (
  category: CableCategoryKey,
  input: BundleCategoryFormState
): ProjectCableCategorySettings => {
  const defaults = DEFAULT_CATEGORY_SETTINGS[category];
  const parsedRows = parseBundleInteger(input.maxRows, 'rows');
  const parsedColumns = parseBundleInteger(input.maxColumns, 'columns');

  return {
    maxRows: parsedRows.numeric,
    maxColumns: parsedColumns.numeric,
    bundleSpacing: input.bundleSpacing ?? defaults.bundleSpacing,
    trefoil: CABLE_CATEGORY_CONFIG[category].showTrefoil ? input.trefoil : null,
    trefoilSpacingBetweenBundles: CABLE_CATEGORY_CONFIG[category].allowTrefoilSpacing
      ? input.trefoilSpacing
      : null,
    applyPhaseRotation: CABLE_CATEGORY_CONFIG[category].allowPhaseRotation
      ? input.phaseRotation
      : null
  };
};

const useStyles = makeStyles({
  root: {
    display: 'flex',
    minWidth: 0,
    flexDirection: 'column',
    gap: '1.5rem',
    width: '100%',
    margin: '0 auto',
    boxSizing: 'border-box',
    ...shorthands.padding('2rem', '1.5rem', '4rem')
  },
  header: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem'
  },
  actions: {
    display: 'flex',
    gap: '0.75rem',
    flexWrap: 'wrap',
    alignItems: 'center'
  },
  tableWrapper: {
    width: '100%',
    overflowX: 'auto'
  },
  tableSection: {
    boxSizing: 'border-box'
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
    minWidth: '28rem'
  },
  tableHeadCell: {
    textAlign: 'left',
    padding: '0.75rem 1rem',
    backgroundColor: tokens.colorNeutralBackground2,
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    whiteSpace: 'nowrap',
    fontWeight: tokens.fontWeightSemibold
  },
  tableCell: {
    padding: '0.75rem 1rem',
    borderBottom: `1px solid ${tokens.colorNeutralStroke1}`,
    verticalAlign: 'top'
  },
  section: {
    display: 'grid',
    gap: '0.75rem',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.padding('1.25rem'),
    width: '100%',
    maxWidth: '60rem',
    margin: '0 auto',
    boxSizing: 'border-box'
  },
  fullWidthSection: {
    maxWidth: 'none',
    width: 'calc(100% + 3rem)',
    marginLeft: '-1.5rem',
    marginRight: '-1.5rem'
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 16rem), 1fr))',
    gap: '0.75rem'
  },
  field: {
    display: 'flex',
    minWidth: 0,
    overflowWrap: 'anywhere',
    flexDirection: 'column',
    gap: '0.25rem'
  },
  fieldTitle: {
    fontWeight: tokens.fontWeightSemibold
  },
  bundleCard: {
    display: 'grid',
    gap: '0.5rem',
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground1,
    ...shorthands.padding('0.75rem')
  },
  bundleSummary: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem'
  },
  emptyState: {
    padding: '0.5rem 0'
  },
  errorText: {
    color: tokens.colorStatusDangerForeground1
  },
  freeSpaceDanger: {
    color: tokens.colorStatusDangerForeground1,
    fontWeight: tokens.fontWeightSemibold
  },
  freeSpaceWarning: {
    color: tokens.colorStatusWarningForeground1,
    fontWeight: tokens.fontWeightSemibold
  },
  chartWrapper: {
    width: '100%',
    overflowX: 'auto'
  },
  chartCanvas: {
    minWidth: '32rem'
  },
  chartMeta: {
    display: 'grid',
    gap: '0.75rem',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 16rem), 1fr))'
  },
  chartStatus: {
    fontWeight: tokens.fontWeightSemibold
  },
  canvasSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.75rem',
    borderRadius: tokens.borderRadiusMedium,
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.padding('1.25rem'),
    boxSizing: 'border-box'
  },
  canvasScroll: {
    width: '100%',
    overflowX: 'auto'
  },
  trayCanvas: {
    display: 'block',
    width: '100%',
    maxWidth: '100%',
    border: `1px solid ${tokens.colorNeutralStroke1}`,
    backgroundColor: tokens.colorNeutralBackground1
  },
  bundleRangesSection: {
    display: 'flex',
    flexDirection: 'column',
    gap: '0.5rem',
    marginTop: '0.5rem',
    paddingTop: '0.5rem',
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`
  },
  bundleRangeRow: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.5rem',
    flexWrap: 'wrap'
  },
  bundleRangeInput: {
    width: '5rem'
  },
  bundleRangeLabel: {
    minWidth: '2rem',
    textAlign: 'center' as const
  },
  bundleRangeError: {
    color: tokens.colorStatusDangerForeground1,
    fontSize: tokens.fontSizeBase200
  }
});

export const TrayDetails = () => {
  const styles = useStyles();
  const trayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadCurveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const navigate = useNavigate();
  const [params] = useSearchParams();
  const navigation = useLocation();
  const cablesSection = useRef<HTMLDivElement>(null);
  const crossSection = useRef<HTMLDivElement>(null);
  const reportButton = useRef<HTMLButtonElement>(null);
  const reportTarget = useRef<string | undefined>(undefined);
  const previewId = params.get('previewVariable');
  const { projectId, trayId } = useParams<{ projectId: string; trayId: string }>();
  const { user, token } = useAuth();
  const { showToast } = useToast();

  const currentUserDisplay = useMemo(() => {
    if (!user) {
      return '-';
    }
    const fullName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
    if (fullName !== '') {
      return fullName;
    }
    return user.email ?? '-';
  }, [user]);

  // Use custom hooks for data management
  const {
    project,
    tray,
    trays,
    trayCables,
    projectCables,
    cablesError,
    isLoading,
    error,
    setTray,
    setTrays, drawingResponse, refreshDrawing, applyDrawingSnapshot
  } = useTrayData(projectId, trayId, token);
  const canEdit = canEditProject(user, project, projectId);
  const canonicalProjectId = project?.id ?? projectId ?? null;

  const [isEditing, setIsEditing] = useState<boolean>(false);
  const projectTrayPurposes = useProjectTrayPurposes(projectId, token, isEditing);
  const { materialTrays, isLoadingMaterials, materialsError, findMaterialTrayByType } =
    useMaterialData(isEditing ? projectId : undefined, isEditing && canReadCatalogs(user));

  const liveSupports = useMaterialSupports(isEditing ? projectId : undefined, isEditing && canReadCatalogs(user));
  const liveCableTypes = useProjectCableTypes(isEditing ? projectId : undefined);
  const materialSupportsById = useMemo(() => drawingResponse && !isEditing
    ? Object.fromEntries(drawingResponse.data.materialSupports.map(item => [item.id, item])) as unknown as typeof liveSupports.materialSupportsById
    : liveSupports.materialSupportsById, [drawingResponse, isEditing, liveSupports.materialSupportsById]);
  const materialSupportsLoading = isEditing && liveSupports.materialSupportsLoading;
  const materialSupportsError = isEditing ? liveSupports.materialSupportsError : null;
  const materialSupportsLoaded = !isEditing ? Boolean(drawingResponse) : liveSupports.materialSupportsLoaded;
  const projectCableTypes = drawingResponse && !isEditing ? drawingResponse.data.cableTypes as unknown as typeof liveCableTypes.projectCableTypes : liveCableTypes.projectCableTypes;
  const projectCableTypesLoading = isEditing && liveCableTypes.projectCableTypesLoading;
  const projectCableTypesError = isEditing ? liveCableTypes.projectCableTypesError : null;
  // Form state
  const [formValues, setFormValues] = useState<TrayFormState>({
    name: '',
    type: '',
    purpose: '',
    widthMm: '',
    heightMm: '',
    lengthMm: '',
    lengthSource: 'manual',
    weightKgPerM: ''
  });
  const [formErrors, setFormErrors] = useState<TrayFormErrors>({});
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [autoLengthPending, setAutoLengthPending] = useState(false);
  const [autoLengthProgress, setAutoLengthProgress] = useState<string | null>(null);
  const autoLengthAbort = useRef<AbortController | null>(null);
  const [autoLengthError, setAutoLengthError] = useState<string | null>(null);
  const [autoLengthProposal, setAutoLengthProposal] = useState<{ owner: string; measurement: TrayAutoLengthMeasurement; currentLengthMm: string; savedManualLengthMm?: number } | null>(null);
  const autoLengthRequest = useRef(new TrayAutoLengthRequest());
  const autoLengthOwner = JSON.stringify([projectId, trayId, token, canEdit, isEditing, tray?.id, tray?.updatedAt]);
  const latestAutoLengthOwner = useRef(autoLengthOwner); latestAutoLengthOwner.current = autoLengthOwner;
  const resetAutoLength = useCallback(() => {
    autoLengthAbort.current?.abort(); autoLengthAbort.current = null; setAutoLengthProgress(null);
    autoLengthRequest.current.cancel(); setAutoLengthPending(false); setAutoLengthError(null); setAutoLengthProposal(null);
  }, []);
  useEffect(() => {
    resetAutoLength();
    return () => { autoLengthAbort.current?.abort(); autoLengthRequest.current.cancel(); };
  }, [autoLengthOwner, resetAutoLength]);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [isGeneratingReport, setIsGeneratingReport] = useState<boolean>(false);
  const reportGeneration = useRef<TrayReportGeneration | null>(null);
  const [bundleFormUseCustom, setBundleFormUseCustom] = useState<boolean>(false);
  const [bundleFormState, setBundleFormState] = useState<BundleFormState>(() =>
    buildBundleFormState(project?.cableLayout ?? null, null)
  );
  const [bundleFormErrors, setBundleFormErrors] = useState<BundleFormErrors>(
    () => createBundleFormErrors()
  );
  const [bundleOverrides, setBundleOverrides] = useState<TrayBundleOverride | null>(null);
  const [bundleSaving, setBundleSaving] = useState<boolean>(false);
  const [legacyBundleOverride, setLegacyBundleOverride] = useState<TrayBundleOverride | null>(null);
  const [localDrawingDraft, setLocalDrawingDraft] = useState(false);
  const [drawingSaveError, setDrawingSaveError] = useState<string | null>(null);
  const [drawingSaveUnknown, setDrawingSaveUnknown] = useState(false);
  const pendingDrawingSave = useRef<DrawingSettingsWrite | null>(null);
  const pendingDrawingExport = useRef<import('@/api/trayDrawing').DrawingExportWrite | null>(null);
  const [drawingExportUnknown, setDrawingExportUnknown] = useState(false);
  const drawingContext = JSON.stringify([projectId, trayId, token]);
  const latestDrawingContext = useRef(drawingContext); latestDrawingContext.current = drawingContext;

  const drawingLayout = useMemo(() => {
    if (!drawingResponse) return null;
    try { return localDrawingDraft
      ? computeTrayDrawing(makeTrayDrawingInput(drawingResponse.data, trayBundleOverrideSchema.parse(bundleOverrides), drawingResponse.snapshot.categoryModes, drawingResponse.snapshot.purposeModes))
      : drawingResponse.layout;
    } catch { return null; }
  }, [drawingResponse, localDrawingDraft, bundleOverrides]);
  const verifiedDrawingLayout = drawingResponse?.snapshot.state === 'blocked' ? null : drawingLayout;
  const layoutSummary = verifiedDrawingLayout?.summary as unknown as TrayLayoutSummary | null;

  // Custom bundle ranges form state for tray-level configuration
  const [customBundleRangesFormState, setCustomBundleRangesFormState] =
    useState<CustomBundleRangesFormState>(() => createEmptyCustomBundleRangesFormState());
  const [customBundleRangesErrors, setCustomBundleRangesErrors] =
    useState<CustomBundleRangesErrors>(() => createEmptyCustomBundleRangesErrors());

  // Initialize form when tray loads
  useEffect(() => {
    if (tray) {
      setFormValues(toTrayFormState(tray));
      setIsEditing(false);
      setFormErrors({});
    }
  }, [tray]);

  useEffect(() => {
    const stored = drawingResponse?.override.value ?? null;
    setLegacyBundleOverride(getTrayBundleOverrides(canonicalProjectId, tray?.id ?? trayId ?? null));
    setLocalDrawingDraft(false);
    const categories = stored?.categories ?? null;
    setBundleOverrides(stored);
    setBundleFormUseCustom(Boolean(stored?.useCustom));
    setBundleFormState(buildBundleFormState(project?.cableLayout ?? null, categories));
    setBundleFormErrors(createBundleFormErrors());
    // Initialize custom bundle ranges from tray overrides or project defaults
    setCustomBundleRangesFormState(
      buildCustomBundleRangesFormState(
        project?.cableLayout?.customBundleRanges,
        stored?.customBundleRanges
      )
    );
    setCustomBundleRangesErrors(createEmptyCustomBundleRangesErrors());
  }, [canonicalProjectId, project?.cableLayout, tray?.id, trayId, drawingResponse]);

  // Material tray selection
  const selectedMaterialTray = useMemo(() => {
    if (!isEditing && drawingResponse) return (drawingResponse.data.materialTrays[0] ?? null) as unknown as ReturnType<typeof findMaterialTrayByType>;
    if (tray?.materialSnapshot) {
      return getTrayDisplayMaterial(tray, formValues.type, isEditing, findMaterialTrayByType);
    }
    const fromForm = findMaterialTrayByType(formValues.type);
    if (fromForm) {
      return fromForm;
    }
    if (tray?.type) {
      return findMaterialTrayByType(tray.type);
    }
    return null;
  }, [findMaterialTrayByType, formValues.type, tray, isEditing, drawingResponse]);

  const materialTrayMetadata = useMemo(() => {
    if (!selectedMaterialTray) {
      return null;
    }
    return {
      manufacturer: selectedMaterialTray.manufacturer ?? null,
      heightMm: selectedMaterialTray.heightMm ?? null,
      widthMm: selectedMaterialTray.widthMm ?? null,
      weightKgPerM: selectedMaterialTray.weightKgPerM ?? null,
      rungHeightMm: selectedMaterialTray.rungHeightMm ?? null,
      imageTemplateId: selectedMaterialTray.imageTemplateId ?? null,
      imageTemplateFileName: selectedMaterialTray.imageTemplateFileName ?? null,
      imageTemplateContentType: selectedMaterialTray.imageTemplateContentType ?? null
    };
  }, [selectedMaterialTray]);

  const selectedRungHeightMm = selectedMaterialTray?.rungHeightMm ?? null;

  const selectedLoadCurveId = selectedMaterialTray?.loadCurveId ?? null;
  const useCapturedCurve = tray?.materialSnapshot && !isNewTrayMaterialSelection(tray, formValues.type, isEditing);
  const liveLoadCurve = useLoadCurveData(isEditing && !useCapturedCurve ? selectedLoadCurveId : null, isEditing ? projectId : undefined, isEditing && canReadCatalogs(user));
  const selectedLoadCurve = useCapturedCurve ? tray.materialSnapshot?.loadCurve ?? null : drawingResponse && !isEditing ? (drawingResponse.data.loadCurves[0] ?? null) as unknown as typeof liveLoadCurve.selectedLoadCurve : liveLoadCurve.selectedLoadCurve;
  const loadCurveLoadingId = isEditing ? liveLoadCurve.loadCurveLoadingId : null;
  const loadCurveError = isEditing ? liveLoadCurve.loadCurveError : null;
  const selectedLoadCurveName =
    selectedMaterialTray?.loadCurveName ?? selectedLoadCurve?.name ?? null;

  // Auto-update form fields when material tray changes
  useEffect(() => {
    if (!selectedMaterialTray) {
      setFormValues((previous) => {
        if (previous.weightKgPerM === '') {
          return previous;
        }
        return { ...previous, weightKgPerM: '' };
      });
      return;
    }

    setFormValues((previous) => {
      const nextWeight = formatWeightValue(selectedMaterialTray.weightKgPerM);
      const nextWidth = formatDimensionValue(selectedMaterialTray.widthMm);
      const nextHeight = formatDimensionValue(selectedMaterialTray.heightMm);

      let changed = false;
      const nextState: TrayFormState = { ...previous };

      if (previous.weightKgPerM !== nextWeight) {
        nextState.weightKgPerM = nextWeight;
        changed = true;
      }

      if (isEditing && isNewTrayMaterialSelection(tray, previous.type, true)) {
        if (previous.widthMm !== nextWidth) {
          nextState.widthMm = nextWidth;
          changed = true;
        }
        if (previous.heightMm !== nextHeight) {
          nextState.heightMm = nextHeight;
          changed = true;
        }
      }

      return changed ? nextState : previous;
    });
  }, [selectedMaterialTray, isEditing, tray]);

  const {
    useTrefoilClamps,
    trefoilClampSpacingMm,
    trefoilClampSettingsSaving,
    saveTrefoilClampSettings,
  } = useTrefoilClampSettings(projectId, tray, token, showToast, setTray, setTrays);

  // Grounding cable logic
  const groundingHook = useGroundingCable(
    projectId,
    trayId,
    projectCableTypes,
    token,
    showToast,
    setTray,
    setTrays
  );

  const {
    groundingCableTypes,
    includeGroundingCable,
    selectedGroundingCableTypeId,
    selectedGroundingCableType,
    groundingCableWeightKgPerM,
    currentGroundingPreference,
    groundingPreferenceSaving,
    setGroundingSelectionsByTrayId,
    persistGroundingPreference
  } = groundingHook;

  // Initialize grounding selection when tray loads
  useEffect(() => {
    if (tray) {
      setGroundingSelectionsByTrayId((previous) => ({
        ...previous,
        [tray.id]: {
          include: tray.includeGroundingCable,
          typeId: tray.groundingCableTypeId
        }
      }));
    }
  }, [tray, setGroundingSelectionsByTrayId]);

  // Calculate tray weight
  const trayWeightPerMeterKg = useMemo(() => {
    if (formValues.weightKgPerM.trim() !== '') {
      const { numeric } = parseNumberInput(formValues.weightKgPerM);
      if (numeric !== null) {
        return numeric;
      }
    }

    if (
      selectedMaterialTray?.weightKgPerM !== null &&
      selectedMaterialTray?.weightKgPerM !== undefined &&
      !Number.isNaN(selectedMaterialTray.weightKgPerM)
    ) {
      return selectedMaterialTray.weightKgPerM;
    }

    return null;
  }, [formValues.weightKgPerM, selectedMaterialTray]);

  // All calculations using custom hook
  const trefoilClampCalculation = useMemo(
    () => calculateTrefoilClampWeight(layoutSummary?.trefoilClamps, tray?.lengthMm, trefoilClampSpacingMm),
    [layoutSummary?.trefoilClamps, tray?.lengthMm, trefoilClampSpacingMm],
  );
  const trefoilClampWeightKgPerM = useTrefoilClamps ? trefoilClampCalculation.weightPerMeterKg : 0;

  const calculations = useTrayCalculations(
    project,
    tray,
    trayCables,
    materialSupportsById,
    trayWeightPerMeterKg,
    groundingCableWeightKgPerM,
    includeGroundingCable,
    trefoilClampWeightKgPerM
  );

  const {
    supportOverride,
    overrideSupport,
    supportCalculations,
    sortedTrayCables,
    cablesWeightLoadPerMeterKg,
    trayWeightLoadPerMeterKg,
    trayTotalOwnWeightKg,
    cablesTotalWeightKg,
    totalWeightLoadPerMeterKg,
    totalWeightKg,
    traySpanLoadKnPerM
  } = calculations;

  // Safety factor calculations
  const safetyFactorPercent = project?.trayLoadSafetyFactor ?? null;
  const safetyFactorMissing = project !== null && project.trayLoadSafetyFactor === null;
  const safetyFactorHasError =
    project !== null && safetyFactorPercent !== null && (!Number.isFinite(safetyFactorPercent) || safetyFactorPercent < 0);
  const safetyFactorMultiplier =
    safetyFactorHasError || safetyFactorPercent === null
      ? null
      : 1 + safetyFactorPercent / 100;
  const safetyFactorStatusMessage = (() => {
    if (safetyFactorHasError) {
      return 'Safety factor must be zero or greater.';
    }
    if (safetyFactorMissing) {
      return 'Set a safety factor in Project details to evaluate the load curve.';
    }
    return null;
  })();
  const safetyFactorBlocking = safetyFactorHasError || safetyFactorMissing;

  const safetyAdjustedLoadKnPerM = useMemo(() => {
    if (cablesError || traySpanLoadKnPerM === null || safetyFactorMultiplier === null) {
      return null;
    }
    return traySpanLoadKnPerM * safetyFactorMultiplier;
  }, [cablesError, traySpanLoadKnPerM, safetyFactorMultiplier]);

  // Load curve evaluation
  const chartSpanMeters = supportCalculations.distanceMeters;
  const chartLoadCurvePoints = selectedLoadCurve?.points ?? [];
  const chartEvaluation = useLoadCurveEvaluation(
    selectedLoadCurveId,
    selectedLoadCurve,
    chartSpanMeters,
    safetyAdjustedLoadKnPerM,
    safetyFactorMultiplier,
    safetyFactorStatusMessage
  );

  // Navigation
  const { previousTray, nextTray } = useMemo(() => {
    if (!tray) {
      return { previousTray: null, nextTray: null };
    }

    const currentIndex = trays.findIndex((item) => item.id === tray.id);
    if (currentIndex === -1) {
      return { previousTray: null, nextTray: null };
    }

    return {
      previousTray: currentIndex > 0 ? trays[currentIndex - 1] : null,
      nextTray: currentIndex < trays.length - 1 ? trays[currentIndex + 1] : null
    };
  }, [tray, trays]);

  const handleNavigateTray = useCallback(
    (targetTrayId: string) => {
      if (!projectId) {
        return;
      }
      navigate(`/projects/${projectId}/trays/${targetTrayId}`);
    },
    [navigate, projectId]
  );

  const handlePrevTray = () => {
    if (previousTray) {
      handleNavigateTray(previousTray.id);
    }
  };

  const handleNextTray = () => {
    if (nextTray) {
      handleNavigateTray(nextTray.id);
    }
  };

  // Formatters
  const numberFormatter = useMemo(
    () =>
      new Intl.NumberFormat(undefined, {
        maximumFractionDigits: 3
      }),
    []
  );

  const percentageFormatter = useMemo(
    () =>
      new Intl.NumberFormat(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }),
    []
  );

  const dateTimeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short'
      }),
    []
  );

  const editingCustomBundleRanges = useMemo<
    Partial<Record<CableCategoryKey, CustomBundleRange[]>> | null
  >(
    () => {
      if (!isEditing || !bundleFormUseCustom) {
        return null;
      }

      const parsedRanges = parseCustomBundleRangesFormState(customBundleRangesFormState);
      return CABLE_CATEGORY_ORDER.reduce<
        Partial<Record<CableCategoryKey, CustomBundleRange[]>>
      >((acc, key) => {
        const validRanges = (parsedRanges[key] ?? []).filter(
          (range) =>
            Number.isFinite(range.min) &&
            Number.isFinite(range.max) &&
            range.max > range.min
        );
        if (validRanges.length > 0) {
          acc[key] = validRanges;
        }
        return acc;
      }, {});
    },
    [isEditing, bundleFormUseCustom, customBundleRangesFormState]
  );

  const activeCustomBundleRanges = useMemo<
    Partial<Record<CableCategoryKey, CustomBundleRange[]>> | null
  >(
    () =>
      editingCustomBundleRanges ??
      (bundleOverrides?.useCustom
        ? bundleOverrides.customBundleRanges ?? {}
        : project?.cableLayout?.customBundleRanges ?? null),
    [
      editingCustomBundleRanges,
      bundleOverrides?.useCustom,
      bundleOverrides?.customBundleRanges,
      project?.cableLayout?.customBundleRanges
    ]
  );

  const isUsingCustomBundles = Boolean(bundleOverrides?.useCustom);

  const activeProjectCableLayout = useMemo<ProjectCableLayout | null>(() => {
    const base = project?.cableLayout ?? null;
    const useCustomLayout = isEditing ? bundleFormUseCustom : Boolean(bundleOverrides?.useCustom);

    if (!useCustomLayout) {
      return base;
    }

    const categoriesSource = isEditing
      ? CABLE_CATEGORY_ORDER.reduce<
          Partial<Record<CableCategoryKey, ProjectCableCategorySettings>>
        >((acc, key) => {
          acc[key] = buildBundleCategorySettingsFromFormState(key, bundleFormState[key]);
          return acc;
        }, {})
      : bundleOverrides?.categories ?? {};

    const mergedCategories = CABLE_CATEGORY_ORDER.reduce<
      Record<CableCategoryKey, ProjectCableCategorySettings>
    >((acc, key) => {
      const defaults = DEFAULT_CATEGORY_SETTINGS[key];
      const baseSettings = (base?.[key] as ProjectCableCategorySettings | null) ?? defaults;
      const override = categoriesSource[key];
      acc[key] = override ? { ...baseSettings, ...override } : baseSettings;
      return acc;
    }, {} as Record<CableCategoryKey, ProjectCableCategorySettings>);

    return {
      cableSpacing: base?.cableSpacing ?? DEFAULT_CABLE_SPACING,
      considerBundleSpacingAsFree: base?.considerBundleSpacingAsFree ?? null,
      minFreeSpacePercent: base?.minFreeSpacePercent ?? null,
      maxFreeSpacePercent: base?.maxFreeSpacePercent ?? null,
      mv: mergedCategories.mv ?? DEFAULT_CATEGORY_SETTINGS.mv,
      power: mergedCategories.power ?? DEFAULT_CATEGORY_SETTINGS.power,
      vfd: mergedCategories.vfd ?? DEFAULT_CATEGORY_SETTINGS.vfd,
      control: mergedCategories.control ?? DEFAULT_CATEGORY_SETTINGS.control,
      customBundleRanges: activeCustomBundleRanges
    };
  }, [
    bundleOverrides,
    project?.cableLayout,
    activeCustomBundleRanges,
    isEditing,
    bundleFormUseCustom,
    bundleFormState
  ]);

  const projectCableSpacingMm = useMemo(() => {
    const spacing = activeProjectCableLayout?.cableSpacing;
    if (typeof spacing === 'number' && Number.isFinite(spacing) && spacing >= 0) {
      return spacing;
    }
    return DEFAULT_CABLE_SPACING;
  }, [activeProjectCableLayout?.cableSpacing]);

  const considerBundleSpacingAsFree = Boolean(
    activeProjectCableLayout?.considerBundleSpacingAsFree
  );

  const minFreeSpacePercent = activeProjectCableLayout?.minFreeSpacePercent ?? null;
  const maxFreeSpacePercent = activeProjectCableLayout?.maxFreeSpacePercent ?? null;
  const trayPurposeNormalized = tray?.purpose
    ? tray.purpose.trim().toLowerCase()
    : '';
  const isMvTrayPurpose =
    trayPurposeNormalized === 'mv cable trays' ||
    trayPurposeNormalized === 'type a (pink color) for mv cables';

  const freeSpaceMetrics = useMemo(() => {
    if (!drawingResponse || !drawingLayout) return null;
    const blocked = localDrawingDraft
      ? trayDrawingDiagnostics(drawingResponse.data, drawingLayout).blocked
      : drawingResponse.snapshot.state === 'blocked';
    return measureTrayDrawingFreeSpace(drawingResponse.data, drawingLayout, blocked);
  }, [drawingResponse, drawingLayout, localDrawingDraft]);
  const occupiedWidthMm = freeSpaceMetrics?.occupiedWidthMm ?? null;
  const freeWidthPercent = freeSpaceMetrics?.freeWidthPercent ?? null;
  const freeWidthMm = freeSpaceMetrics?.freeWidthMm ?? null;
  const hasWidthDeficit = freeWidthMm !== null && freeWidthMm < 0;

  const freeSpaceAlert = useMemo(() => {
    if (
      freeWidthPercent === null ||
      isMvTrayPurpose
    ) {
      return null;
    }

    const percent = freeWidthPercent;
    const percentDisplay = `${percentageFormatter.format(percent)} %`;

    if (minFreeSpacePercent !== null && percent < minFreeSpacePercent) {
      const minDisplay = `${percentageFormatter.format(
        minFreeSpacePercent
      )} %`;
      return {
        kind: 'danger' as const,
        message: `Cable tray free space ${percentDisplay} is below the minimum threshold of ${minDisplay}.`
      };
    }

    if (maxFreeSpacePercent !== null && percent > maxFreeSpacePercent) {
      const maxDisplay = `${percentageFormatter.format(
        maxFreeSpacePercent
      )} %`;
      return {
        kind: 'warning' as const,
        message: `Cable tray free space ${percentDisplay} exceeds the maximum threshold of ${maxDisplay}.`
      };
    }

    return null;
  }, [
    freeWidthPercent,
    isMvTrayPurpose,
    maxFreeSpacePercent,
    minFreeSpacePercent,
    percentageFormatter
  ]);

  const drawTrayVisualization = useCallback(() => {
    const canvasElement = trayCanvasRef.current;
    if (!tray || !canvasElement) {
      return false;
    }

    try {
      if (!verifiedDrawingLayout) throw new Error('Refresh the shared drawing before rendering.');
      replayTrayDrawing(canvasElement as unknown as DrawingCanvas, verifiedDrawingLayout);
      return true;
    } catch (error) {
      console.error('Failed to render shared tray drawing', error);
      canvasElement.width = 1; canvasElement.height = 1;
      return false;
    }
  }, [tray, verifiedDrawingLayout]);
  useEffect(() => {
    let cancelled = false;
    let attempt = 0;
    const maxAttempts = 5;
    const timeouts: Array<ReturnType<typeof setTimeout>> = [];

    const scheduleAttempt = () => {
      if (cancelled || attempt >= maxAttempts) {
        return;
      }
      const delay = 150 * (attempt + 1);
      attempt += 1;
      const timeoutId = setTimeout(() => {
        if (!cancelled) {
          if (!drawTrayVisualization()) {
            scheduleAttempt();
          }
        }
      }, delay);
      timeouts.push(timeoutId);
    };

    if (!drawTrayVisualization()) {
      scheduleAttempt();
    }

    return () => {
      cancelled = true;
      for (const timeoutId of timeouts) {
        clearTimeout(timeoutId);
      }
    };
  }, [drawTrayVisualization]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        window.requestAnimationFrame(() => {
          void drawTrayVisualization();
        });
      }
    };

    const handleResize = () => {
      window.requestAnimationFrame(() => {
        void drawTrayVisualization();
      });
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('resize', handleResize);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('resize', handleResize);
    };
  }, [drawTrayVisualization]);

  const trayCableCategories = useMemo(() => {
    if (trayCables.length === 0) {
      return [];
    }

    const categories = new Set<CableCategoryKey>();

    for (const cable of trayCables) {
      const category = matchCableCategory(cable.purpose);
      if (category) {
        categories.add(category);
      }
    }

    return CABLE_CATEGORY_ORDER.filter((key) => categories.has(key));
  }, [trayCables]);

  const reportTrays = drawingResponse?.data.reportTrays as unknown as typeof trays | undefined;
  const trayTemplatePurposeCount = useMemo(() => {
    if (!reportTrays?.length) {
      return 0;
    }
    const purposes = new Set<string>();
    for (const trayItem of reportTrays) {
      const trimmed = trayItem.purpose?.trim();
      if (trimmed) {
        purposes.add(trimmed);
      }
    }
    return purposes.size;
  }, [reportTrays]);

  const trayBundleDetails = useMemo(
    () =>
      trayCableCategories.map((key) => {
        const config = CABLE_CATEGORY_CONFIG[key];
        const defaults = DEFAULT_CATEGORY_SETTINGS[key];
        const layout = activeProjectCableLayout?.[key] ?? null;

        const maxRows = layout?.maxRows ?? defaults.maxRows;
        const maxColumns = layout?.maxColumns ?? defaults.maxColumns;
        const bundleSpacing = layout?.bundleSpacing ?? defaults.bundleSpacing;
        const trefoil = config.showTrefoil
          ? layout?.trefoil ?? defaults.trefoil
          : null;
        const trefoilSpacing = config.allowTrefoilSpacing
          ? layout?.trefoilSpacingBetweenBundles ?? defaults.trefoilSpacingBetweenBundles
          : null;
        const phaseRotation = config.allowPhaseRotation
          ? layout?.applyPhaseRotation ?? defaults.applyPhaseRotation
          : null;

        // Get custom bundle ranges for this category
        const customRanges = activeCustomBundleRanges?.[key] ?? [];

        return {
          key,
          label: config.label,
          maxRows,
          maxColumns,
          bundleSpacing,
          trefoil,
          trefoilSpacing,
          phaseRotation,
          customRanges
        };
      }),
    [activeProjectCableLayout, trayCableCategories, activeCustomBundleRanges]
  );

  const formatCableTypeLabel = useCallback(
    (type: typeof projectCableTypes[0]) => {
      const baseName = type.name?.trim() || 'Unnamed cable type';
      const tag = type.tag?.trim();
      const weight = type.weightKgPerM;
      const weightDisplay =
        weight !== null && !Number.isNaN(weight)
          ? `${numberFormatter.format(weight)} kg/m`
          : null;

      return [baseName, tag ? `(${tag})` : null, weightDisplay ? `- ${weightDisplay}` : null]
        .filter(Boolean)
        .join(' ');
    },
    [numberFormatter]
  );

  const formatSupportNumber = useCallback(
    (value: number | null) =>
      value === null || Number.isNaN(value) ? '-' : numberFormatter.format(value),
    [numberFormatter]
  );

  const trayLengthMeters = supportCalculations.lengthMeters;
  const supportsWeightPerMeterKg = supportCalculations.weightPerMeterKg;

  const cableWeightComponents = useMemo(() => {
    const weights: number[] = [];

    for (const cable of sortedTrayCables) {
      const weight = cable.weightKgPerM;
      if (weight !== null && !Number.isNaN(weight)) {
        weights.push(weight);
      }
    }

    if (groundingCableWeightKgPerM !== null) {
      weights.push(groundingCableWeightKgPerM);
    }

    if (useTrefoilClamps && trefoilClampWeightKgPerM !== null) {
      weights.push(trefoilClampWeightKgPerM);
    }

    return weights;
  }, [sortedTrayCables, groundingCableWeightKgPerM, useTrefoilClamps, trefoilClampWeightKgPerM]);

  const trayWeightLoadPerMeterFormula = useMemo(() => {
    if (
      trayWeightPerMeterKg === null ||
      supportsWeightPerMeterKg === null ||
      trayWeightLoadPerMeterKg === null
    ) {
      return null;
    }

    return `${numberFormatter.format(trayWeightPerMeterKg)} + ${numberFormatter.format(
      supportsWeightPerMeterKg
    )} = ${numberFormatter.format(trayWeightLoadPerMeterKg)} kg/m`;
  }, [
    trayWeightPerMeterKg,
    supportsWeightPerMeterKg,
    trayWeightLoadPerMeterKg,
    numberFormatter
  ]);

  const trayTotalOwnWeightFormula = useMemo(() => {
    if (
      trayWeightLoadPerMeterKg === null ||
      trayLengthMeters === null ||
      trayLengthMeters <= 0 ||
      trayTotalOwnWeightKg === null
    ) {
      return null;
    }

    return `${numberFormatter.format(trayWeightLoadPerMeterKg)} * ${numberFormatter.format(
      trayLengthMeters
    )} = ${numberFormatter.format(trayTotalOwnWeightKg)} kg`;
  }, [trayWeightLoadPerMeterKg, trayLengthMeters, trayTotalOwnWeightKg, numberFormatter]);

  const cablesWeightPerMeterFormula = useMemo(() => {
    if (cablesWeightLoadPerMeterKg === null || cableWeightComponents.length === 0) {
      return null;
    }

    const parts = cableWeightComponents.map((value) => numberFormatter.format(value));
    return `${parts.join(' + ')} = ${numberFormatter.format(cablesWeightLoadPerMeterKg)} kg/m`;
  }, [cableWeightComponents, cablesWeightLoadPerMeterKg, numberFormatter]);

  const cablesTotalWeightFormula = useMemo(() => {
    if (
      cablesWeightLoadPerMeterKg === null ||
      trayLengthMeters === null ||
      trayLengthMeters <= 0 ||
      cablesTotalWeightKg === null
    ) {
      return null;
    }

    return `${numberFormatter.format(cablesWeightLoadPerMeterKg)} * ${numberFormatter.format(
      trayLengthMeters
    )} = ${numberFormatter.format(cablesTotalWeightKg)} kg`;
  }, [
    cablesWeightLoadPerMeterKg,
    trayLengthMeters,
    cablesTotalWeightKg,
    numberFormatter
  ]);

  const totalWeightLoadPerMeterFormula = useMemo(() => {
    if (
      trayWeightLoadPerMeterKg === null ||
      cablesWeightLoadPerMeterKg === null ||
      totalWeightLoadPerMeterKg === null
    ) {
      return null;
    }

    return `${numberFormatter.format(trayWeightLoadPerMeterKg)} + ${numberFormatter.format(
      cablesWeightLoadPerMeterKg
    )} = ${numberFormatter.format(totalWeightLoadPerMeterKg)} kg/m`;
  }, [
    trayWeightLoadPerMeterKg,
    cablesWeightLoadPerMeterKg,
    totalWeightLoadPerMeterKg,
    numberFormatter
  ]);

  const totalWeightFormula = useMemo(() => {
    if (
      trayTotalOwnWeightKg === null ||
      cablesTotalWeightKg === null ||
      totalWeightKg === null
    ) {
      return null;
    }

    return `${numberFormatter.format(trayTotalOwnWeightKg)} + ${numberFormatter.format(
      cablesTotalWeightKg
    )} = ${numberFormatter.format(totalWeightKg)} kg`;
  }, [trayTotalOwnWeightKg, cablesTotalWeightKg, totalWeightKg, numberFormatter]);

  const occupiedWidthDisplay = occupiedWidthMm === null
    ? 'N/A'
    : `${numberFormatter.format(occupiedWidthMm)} mm`;

  const trayFreeSpaceDisplay = freeWidthPercent === null
    ? 'N/A'
    : `${percentageFormatter.format(freeWidthPercent)} %`;

  const trayWidthMm = drawingResponse?.data.tray.widthMm ?? null;

  const totalCableWidthMm = drawingLayout?.summary?.totalCableWidthMm;
  const occupiedWidthFormula =
    occupiedWidthMm !== null && totalCableWidthMm !== undefined && totalCableWidthMm <= occupiedWidthMm
      ? `${numberFormatter.format(totalCableWidthMm)} + ${numberFormatter.format(
        occupiedWidthMm - totalCableWidthMm
      )} = ${occupiedWidthDisplay}`
      : null;

  const trayFreeSpaceFormula =
    trayWidthMm !== null && occupiedWidthMm !== null && freeWidthPercent !== null && !hasWidthDeficit
      ? `((${numberFormatter.format(trayWidthMm)} - ${numberFormatter.format(
        occupiedWidthMm
      )}) / ${numberFormatter.format(trayWidthMm)}) * 100 = ${trayFreeSpaceDisplay}`
      : null;

  // Calculate useful tray height (tray height - rung height)
  const usefulTrayHeightMm = useMemo(() => {
    const trayHeightMm = tray?.heightMm ?? null;
    const rungHeightMm = selectedRungHeightMm;
    
    if (trayHeightMm === null || rungHeightMm === null) {
      return null;
    }
    
    return trayHeightMm - rungHeightMm;
  }, [tray?.heightMm, selectedRungHeightMm]);

  const usefulTrayHeightDisplay = usefulTrayHeightMm === null
    ? 'N/A'
    : `${numberFormatter.format(usefulTrayHeightMm)} mm`;

  const usefulTrayHeightFormula = useMemo(() => {
    const trayHeight = tray?.heightMm ?? null;
    const rungHeight = selectedRungHeightMm;

    if (
      trayHeight === null ||
      trayHeight === undefined ||
      Number.isNaN(trayHeight) ||
      rungHeight === null ||
      Number.isNaN(rungHeight) ||
      usefulTrayHeightMm === null
    ) {
      return null;
    }

    return `${numberFormatter.format(trayHeight)} - ${numberFormatter.format(
      rungHeight
    )} = ${numberFormatter.format(usefulTrayHeightMm)} mm`;
  }, [tray?.heightMm, selectedRungHeightMm, usefulTrayHeightMm, numberFormatter]);

  // Form handlers
  const handleFieldChange =
    (field: keyof TrayFormState) =>
    (_event: ChangeEvent<HTMLInputElement>, data: { value: string }) => {
      if (field === 'lengthMm') resetAutoLength();
      setFormValues((previous) => updateTrayFormField(previous, field, data.value));
    };

  const handleAutoLength = async () => {
    if (!project || !tray || !token || !canEdit || !isEditing || isSubmitting || isDeleting || isGeneratingReport || autoLengthRequest.current.pending
      || bundleSaving || drawingSaveUnknown || pendingDrawingSave.current || pendingDrawingExport.current || reportGeneration.current) return;
    const owner = autoLengthOwner, current = autoLengthRequest.current.start(owner, () => latestAutoLengthOwner.current);
    const abort = new AbortController(); autoLengthAbort.current = abort;
    setAutoLengthPending(true); setAutoLengthError(null); setAutoLengthProposal(null);
    try {
      const measurement = await resolveTrayAutoLength(token, project.id, tray.id, { signal: abort.signal,
        onProgress: message => { if (current()) setAutoLengthProgress(message); } });
      if (!current()) return;
      if (requiresTrayAutoLengthApproval(formValues, tray)) {
        setAutoLengthProposal({ owner, measurement, currentLengthMm: formValues.lengthMm.trim(),
          ...(tray.lengthSource !== 'auto' && tray.lengthMm !== null ? { savedManualLengthMm: tray.lengthMm } : {}) });
      } else {
        setFormValues(previous => applyTrayAutoLength(previous, measurement));
        setFormErrors(previous => ({ ...previous, lengthMm: undefined }));
      }
    } catch (error) {
      if (current()) setAutoLengthError(error instanceof Error ? error.message : 'The tray length could not be calculated. Try Auto-length again.');
    } finally {
      if (autoLengthAbort.current === abort) autoLengthAbort.current = null;
      if (current()) { autoLengthRequest.current.cancel(); setAutoLengthPending(false); setAutoLengthProgress(null); }
    }
  };

  const handleAcceptAutoLength = () => {
    if (!autoLengthProposal || autoLengthProposal.owner !== latestAutoLengthOwner.current || !canEdit || !isEditing || isSubmitting || autoLengthRequest.current.pending
      || bundleSaving || drawingSaveUnknown || pendingDrawingSave.current || pendingDrawingExport.current || reportGeneration.current) return;
    setFormValues(previous => applyTrayAutoLength(previous, autoLengthProposal.measurement, autoLengthProposal.savedManualLengthMm));
    setFormErrors(previous => ({ ...previous, lengthMm: undefined }));
    setAutoLengthProposal(null);
  };

  const handleTypeSelect = useCallback(
    (_event: unknown, data: { optionValue?: string }) => {
      const nextType = data.optionValue ?? '';
      const material = nextType ? findMaterialTrayByType(nextType) : null;

      setFormValues((previous) => {
        const nextState: TrayFormState = {
          ...previous,
          type: nextType
        };

        if (material) {
          nextState.widthMm = formatDimensionValue(material.widthMm);
          nextState.heightMm = formatDimensionValue(material.heightMm);
          nextState.weightKgPerM = formatWeightValue(material.weightKgPerM);
        } else {
          nextState.weightKgPerM = '';
        }

        return nextState;
      });

      setFormErrors((previous) => ({
        ...previous,
        type: undefined,
        widthMm: undefined,
        heightMm: undefined
      }));
    },
    [findMaterialTrayByType]
  );

  const handlePurposeSelect = useCallback(
    (_event: unknown, data: { optionValue?: string }) => {
      const nextPurpose = data.optionValue ?? '';
      setFormValues((previous) => ({
        ...previous,
        purpose: nextPurpose
      }));
      setFormErrors((previous) => ({
        ...previous,
        purpose: undefined
      }));
    },
    []
  );

  const handleGroundingCableToggle = useCallback(
    (_event: ChangeEvent<HTMLInputElement>, data: CheckboxOnChangeData) => {
      if (!trayId || groundingPreferenceSaving) {
        return;
      }

      const nextInclude = data.checked === true || data.checked === 'mixed';

      if (nextInclude && groundingCableTypes.length === 0) {
        showToast({
          intent: 'warning',
          title: 'No grounding cable types available',
          body: 'Add a grounding cable type to the project before enabling this option.'
        });
        return;
      }

      const previousPreference = currentGroundingPreference;
      let nextTypeId = previousPreference?.typeId ?? null;

      if (nextInclude) {
        if (!nextTypeId || !groundingCableTypes.some((type) => type.id === nextTypeId)) {
          nextTypeId = groundingCableTypes[0]?.id ?? null;
        }
      }

      const nextPreference = {
        include: nextInclude,
        typeId: nextTypeId
      };

      if (
        previousPreference &&
        previousPreference.include === nextPreference.include &&
        previousPreference.typeId === nextPreference.typeId
      ) {
        return;
      }

      setGroundingSelectionsByTrayId((previous) => ({
        ...previous,
        [trayId]: nextPreference
      }));

      void persistGroundingPreference(previousPreference, nextPreference);
    },
    [
      trayId,
      groundingPreferenceSaving,
      groundingCableTypes,
      currentGroundingPreference,
      persistGroundingPreference,
      showToast,
      setGroundingSelectionsByTrayId
    ]
  );

  const handleGroundingCableTypeSelect = useCallback(
    (_event: unknown, data: { optionValue?: string }) => {
      if (!trayId || groundingPreferenceSaving) {
        return;
      }

      const nextTypeId = data.optionValue ?? null;
      if (!nextTypeId || !groundingCableTypes.some((type) => type.id === nextTypeId)) {
        return;
      }

      const previousPreference = currentGroundingPreference;
      const nextPreference = {
        include: true,
        typeId: nextTypeId
      };

      if (
        previousPreference &&
        previousPreference.include === nextPreference.include &&
        previousPreference.typeId === nextPreference.typeId
      ) {
        return;
      }

      setGroundingSelectionsByTrayId((previous) => ({
        ...previous,
        [trayId]: nextPreference
      }));

      void persistGroundingPreference(previousPreference, nextPreference);
    },
    [
      trayId,
      groundingPreferenceSaving,
      groundingCableTypes,
      currentGroundingPreference,
      persistGroundingPreference,
      setGroundingSelectionsByTrayId
    ]
  );

  const handleBundleNumericChange = useCallback(
    (category: CableCategoryKey, field: 'maxRows' | 'maxColumns') =>
      (_event: ChangeEvent<HTMLInputElement>, data: { value: string }) => {
        if (!isEditing) {
          return;
        }
        setBundleFormErrors((previous) => ({ ...previous, [category]: null }));
        setBundleFormState((previous) => ({
          ...previous,
          [category]: { ...previous[category], [field]: data.value }
        }));
      },
    [isEditing]
  );

  const handleBundleSpacingChange = useCallback(
    (category: CableCategoryKey) =>
      (_event: unknown, data: { optionValue?: string }) => {
        if (!isEditing) {
          return;
        }
        const rawValue = data.optionValue as CableBundleSpacing | undefined;
        const nextValue =
          rawValue && BUNDLE_SPACING_OPTIONS.includes(rawValue)
            ? rawValue
            : DEFAULT_CATEGORY_SETTINGS[category].bundleSpacing;

        setBundleFormErrors((previous) => ({ ...previous, [category]: null }));
        setBundleFormState((previous) => ({
          ...previous,
          [category]: { ...previous[category], bundleSpacing: nextValue }
        }));
      },
    [isEditing]
  );

  const handleBundleToggle = useCallback(
    (category: CableCategoryKey, field: 'trefoil' | 'trefoilSpacing' | 'phaseRotation') =>
      (_event: unknown, data: CheckboxOnChangeData) => {
        if (!isEditing) {
          return;
        }
        setBundleFormErrors((previous) => ({ ...previous, [category]: null }));
        setBundleFormState((previous) => ({
          ...previous,
          [category]: { ...previous[category], [field]: Boolean(data.checked) }
        }));
      },
    [isEditing]
  );

  const handleBundleUseCustomChange = useCallback(
    (_event: unknown, data: CheckboxOnChangeData) => {
      if (!isEditing) {
        return;
      }
      setBundleFormUseCustom(Boolean(data.checked));
    },
    [isEditing]
  );

  const handleResetBundleForm = useCallback(
    (overrideState?: TrayBundleOverride | null) => {
      const source = overrideState ?? bundleOverrides ?? null;
      setBundleFormUseCustom(Boolean(source?.useCustom));
      setBundleFormState(
        buildBundleFormState(project?.cableLayout ?? null, source?.categories ?? null)
      );
      setBundleFormErrors(createBundleFormErrors());
      // Reset custom bundle ranges
      setCustomBundleRangesFormState(
        buildCustomBundleRangesFormState(
          project?.cableLayout?.customBundleRanges,
          source?.customBundleRanges
        )
      );
      setCustomBundleRangesErrors(createEmptyCustomBundleRangesErrors());
    },
    [bundleOverrides, project?.cableLayout]
  );

  // Custom bundle range handlers for tray configuration
  const handleAddBundleRange = useCallback(
    (category: CableCategoryKey) => {
      if (!isEditing) return;
      setCustomBundleRangesErrors((prev) => ({ ...prev, [category]: null }));
      setCustomBundleRangesFormState((prev) => ({
        ...prev,
        [category]: [
          ...prev[category],
          { id: generateBundleRangeId(), min: '', max: '', maxRows: '' }
        ]
      }));
    },
    [isEditing]
  );

  const handleRemoveBundleRange = useCallback(
    (category: CableCategoryKey, rangeId: string) => {
      if (!isEditing) return;
      setCustomBundleRangesErrors((prev) => ({ ...prev, [category]: null }));
      setCustomBundleRangesFormState((prev) => ({
        ...prev,
        [category]: prev[category].filter((r) => r.id !== rangeId)
      }));
    },
    [isEditing]
  );

  const handleBundleRangeChange = useCallback(
    (
      category: CableCategoryKey,
      rangeId: string,
      field: 'min' | 'max' | 'maxRows',
      value: string
    ) => {
      if (!isEditing) return;
      setCustomBundleRangesErrors((prev) => ({ ...prev, [category]: null }));
      setCustomBundleRangesFormState((prev) => ({
        ...prev,
        [category]: prev[category].map((r) =>
          r.id === rangeId ? { ...r, [field]: value } : r
        )
      }));
    },
    [isEditing]
  );

  const buildBundleOverrideInput = useCallback(() => {
    const errors = createBundleFormErrors();
    let hasError = false;
    const categories: Partial<Record<CableCategoryKey, ProjectCableCategorySettings>> = {};

    for (const key of CABLE_CATEGORY_ORDER) {
      const input = bundleFormState[key];
      const defaults = DEFAULT_CATEGORY_SETTINGS[key];
      const parsedRows = parseBundleInteger(input.maxRows, 'rows');
      const parsedColumns = parseBundleInteger(input.maxColumns, 'columns');
      const errorMessage = parsedRows.error ?? parsedColumns.error ?? null;
      if (errorMessage) {
        errors[key] = errorMessage;
        hasError = true;
      }

      categories[key] = {
        maxRows: parsedRows.numeric,
        maxColumns: parsedColumns.numeric,
        bundleSpacing: input.bundleSpacing ?? defaults.bundleSpacing,
        trefoil: CABLE_CATEGORY_CONFIG[key].showTrefoil ? input.trefoil : null,
        trefoilSpacingBetweenBundles: CABLE_CATEGORY_CONFIG[key].allowTrefoilSpacing
          ? input.trefoilSpacing
          : null,
        applyPhaseRotation: CABLE_CATEGORY_CONFIG[key].allowPhaseRotation
          ? input.phaseRotation
          : null
      };
    }

    return { errors, hasError, categories };
  }, [bundleFormState]);

  useEffect(() => {
    reportGeneration.current?.cancel(); reportGeneration.current = null; setIsGeneratingReport(false);
    pendingDrawingSave.current = null; pendingDrawingExport.current = null; setDrawingExportUnknown(false); setDrawingSaveUnknown(false); setDrawingSaveError(null); setBundleSaving(false);
  }, [drawingContext]);

  const persistBundleOverride = useCallback(async (override: TrayBundleOverride | null, options: { silent?: boolean } = {}): Promise<boolean> => {
    if (!canonicalProjectId || !tray?.id || !token || !drawingResponse || !canEdit || bundleSaving || reportGeneration.current || drawingSaveError && !pendingDrawingSave.current) return false;
    const context = drawingContext;
    const pending = pendingDrawingSave.current;
    const body: DrawingSettingsWrite = pending ?? {
      schemaVersion: 'pathfinder.tray-drawing-settings.write.v1', expectedDrawingInputRevision: drawingResponse.snapshot.drawingInputRevision,
      expectedRevision: drawingResponse.override.revision, idempotencyKey: generateId(), value: override === null ? null : trayBundleOverrideSchema.parse(override),
    };
    pendingDrawingSave.current = body; setBundleSaving(true); setDrawingSaveUnknown(false); setDrawingSaveError(null);
    try {
      const fresh = await saveTrayDrawingSettings(canonicalProjectId, tray.id, token, body);
      if (latestDrawingContext.current !== context) return false;
      pendingDrawingSave.current = null; applyDrawingSnapshot(fresh); setLocalDrawingDraft(false);
      clearTrayBundleOverrides(canonicalProjectId, tray.id); setLegacyBundleOverride(null);
      if (!options.silent) showToast({ intent: 'success', title: 'Shared tray bundle settings saved' });
      return true;
    } catch (error) {
      if (latestDrawingContext.current !== context) return false;
      if (error instanceof TrayDrawingApiError && error.confirmedRejection) {
        pendingDrawingSave.current = null;
        setDrawingSaveError(error.status === 409 ? 'The shared drawing changed. Refresh and review the current settings before saving again.' : error.message);
      } else {
        setDrawingSaveUnknown(true); setDrawingSaveError('The save outcome is unknown. Retry the same save before changing settings or exporting.');
      }
      return false;
    } finally { if (latestDrawingContext.current === context) setBundleSaving(false); }
  }, [canonicalProjectId, tray?.id, token, drawingResponse, canEdit, bundleSaving, drawingContext, applyDrawingSnapshot, showToast, drawingSaveError]);
  const handleSaveBundleConfig = useCallback(async () => {
    const { errors, hasError, categories } = buildBundleOverrideInput();
    if (hasError) {
      setBundleFormErrors(errors);
      return;
    }

    // Validate custom bundle ranges for each category
    const rangeErrors = createEmptyCustomBundleRangesErrors();
    let hasRangeErrors = false;

    for (const key of CABLE_CATEGORY_ORDER) {
      const ranges = customBundleRangesFormState[key];
      if (ranges.length === 0) continue;

      const parsedRanges: CustomBundleRange[] = [];
      for (const range of ranges) {
        const parsedRangeMaxRows = parseBundleInteger(range.maxRows, 'rows');
        if (parsedRangeMaxRows.error) {
          rangeErrors[key] = `Invalid max rows in custom ranges: ${parsedRangeMaxRows.error}`;
          hasRangeErrors = true;
          break;
        }

        const parsedRange: CustomBundleRange = {
          id: range.id,
          min: parseFloat(range.min) || 0,
          max: parseFloat(range.max) || 0
        };

        if (parsedRangeMaxRows.numeric !== null) {
          parsedRange.maxRows = parsedRangeMaxRows.numeric;
        }

        parsedRanges.push(parsedRange);
      }

      if (hasRangeErrors) {
        continue;
      }

      const validationError = validateBundleRanges(parsedRanges);
      if (validationError) {
        rangeErrors[key] = validationError;
        hasRangeErrors = true;
      }
    }

    if (hasRangeErrors) {
      setCustomBundleRangesErrors(rangeErrors);
      return;
    }

    try {
      // Parse custom bundle ranges from form state
      const parsedCustomRanges = parseCustomBundleRangesFormState(customBundleRangesFormState);
      const hasCustomRanges = Object.values(parsedCustomRanges).some(
        (ranges) => ranges && ranges.length > 0
      );

      const nextOverride: TrayBundleOverride = {
        useCustom: bundleFormUseCustom,
        categories,
        customBundleRanges: hasCustomRanges ? parsedCustomRanges : undefined
      };

      if (!await persistBundleOverride(nextOverride)) return;
      handleResetBundleForm(nextOverride);
      setCustomBundleRangesErrors(createEmptyCustomBundleRangesErrors());
    } catch (error) {
      console.error('Failed to save bundle configuration', error);
      showToast({
        intent: 'error',
        title: 'Failed to save bundle configuration',
        body: error instanceof Error ? error.message : undefined
      });
    } finally {
      setBundleSaving(false);
    }
  }, [
    buildBundleOverrideInput,
    bundleFormUseCustom,
    customBundleRangesFormState,
    handleResetBundleForm,
    persistBundleOverride,
    showToast
  ]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pendingDrawingSave.current || pendingDrawingExport.current || reportGeneration.current || autoLengthRequest.current.pending) return;

    if (!project || !tray || !token || !canEdit) {
      showToast({
        intent: 'error',
        title: 'Admin access required',
        body: 'You need to be signed in as an admin to update trays.'
      });
      return;
    }

    const { input, errors } = buildTrayInput(formValues);

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    setFormErrors({});
    setIsSubmitting(true);

    try {
      const { errors, hasError, categories } = buildBundleOverrideInput();
      if (hasError) {
        setBundleFormErrors(errors);
      } else {
        // Parse custom bundle ranges from form state
        const parsedCustomRanges = parseCustomBundleRangesFormState(customBundleRangesFormState);
        const hasCustomRanges = Object.values(parsedCustomRanges).some(
          (ranges) => ranges && ranges.length > 0
        );

        const nextOverride: TrayBundleOverride = {
          useCustom: bundleFormUseCustom,
          categories,
          customBundleRanges: hasCustomRanges ? parsedCustomRanges : undefined
        };
        const currentOverride = bundleOverrides ?? {
          useCustom: false,
          categories: {},
          customBundleRanges: undefined
        };
        if (JSON.stringify(nextOverride) !== JSON.stringify(currentOverride)) {
          if (!await persistBundleOverride(nextOverride, { silent: true })) return;
          handleResetBundleForm(nextOverride);
        } else {
          handleResetBundleForm(currentOverride);
        }
      }

      const response = await updateTray(token, project.id, tray.id, input);
      setTray(response.tray);
      setTrays((previous) => {
        const hasTray = previous.some((item) => item.id === response.tray.id);
        return hasTray
          ? previous.map((item) =>
              item.id === response.tray.id ? response.tray : item
            )
          : [...previous, response.tray];
      });
      setFormValues(toTrayFormState(response.tray));

      setIsEditing(false);
      showToast({ intent: 'success', title: 'Tray updated' });
    } catch (err) {
      console.error('Update tray failed', err);
      showToast({
        intent: 'error',
        title: 'Failed to update tray',
        body: err instanceof ApiError ? err.message : undefined
      });
    } finally {
    setIsSubmitting(false);
    }
  };

  const handleDelete = useCallback(async () => {
    if (!project || !tray || !token) {
      showToast({
        intent: 'error',
        title: 'Admin access required',
        body: 'You need to be signed in as an admin to delete trays.'
      });
      return;
    }

    const confirmed = window.confirm(
      `Delete tray "${tray.name}"? This action cannot be undone.`
    );

    if (!confirmed) {
      return;
    }

    setIsDeleting(true);

    try {
      await deleteTray(token, project.id, tray.id);
      showToast({ intent: 'success', title: 'Tray deleted' });
      navigate(`/projects/${project.id}?tab=trays`);
    } catch (err) {
      console.error('Delete tray failed', err);
      showToast({
        intent: 'error',
        title: 'Failed to delete tray',
        body: err instanceof ApiError ? err.message : undefined
      });
      setIsDeleting(false);
    }
  }, [project, tray, token, navigate, showToast]);

  const handleCancelEdit = () => {
    resetAutoLength();
    if (tray) {
      setFormValues(toTrayFormState(tray));
    }
    setFormErrors({});
    handleResetBundleForm();
    setIsEditing(false);
  };

  // UI state calculations
  const selectedGroundingCableLabel = useMemo(
    () =>
      selectedGroundingCableType
        ? formatCableTypeLabel(selectedGroundingCableType)
        : undefined,
    [selectedGroundingCableType, formatCableTypeLabel]
  );
  const groundingCableDisplay =
    selectedGroundingCableLabel ??
    (selectedGroundingCableType ? selectedGroundingCableType.name ?? null : null);

  const hasGroundingCableWeightData = groundingCableWeightKgPerM !== null;
  const groundingCableMissingWeight =
    includeGroundingCable && selectedGroundingCableType !== null && !hasGroundingCableWeightData;

  const supportIdToLoad = supportOverride?.supportId ?? null;
  const supportSectionNeedsSupportData = Boolean(supportOverride?.supportId);
  const supportDistanceMissing = supportCalculations.distanceMeters === null;
  const trayLengthMissing =
    supportCalculations.lengthMeters === null || supportCalculations.lengthMeters <= 0;
  const supportDetailsMissing =
    supportSectionNeedsSupportData &&
    materialSupportsLoaded &&
    !materialSupportsLoading &&
    supportIdToLoad !== null &&
    !overrideSupport;
  const supportDetailsError = supportDetailsMissing
    ? 'Selected support details were not found.'
    : materialSupportsError;

  const supportTypeDisplay = overrideSupport?.type ?? supportOverride?.supportType ?? null;
  const rawSupportLengthMm = overrideSupport?.lengthMm ?? null;
  const supportLengthMm = useMemo(() => {
    if (rawSupportLengthMm !== null) {
      return rawSupportLengthMm;
    }
    const supportType = supportOverride?.supportType?.trim().toLowerCase();
    if (!supportType) {
      return null;
    }
    const matchedSupport = Object.values(materialSupportsById).find((support) =>
      support.type?.trim().toLowerCase() === supportType
    );
    return matchedSupport?.lengthMm ?? null;
  }, [materialSupportsById, rawSupportLengthMm, supportOverride?.supportType]);

  const canUseMaterialDropdown = !isLoadingMaterials && materialTrays.length > 0;
  const weightDisplay =
    formValues.weightKgPerM !== ''
      ? formValues.weightKgPerM
      : formatWeightValue(selectedMaterialTray?.weightKgPerM) || '-';
  const currentTypeHasMaterial = Boolean(
    formValues.type && findMaterialTrayByType(formValues.type)
  );

  // Chart visualization data
  const chartStatusColor =
    safetyFactorBlocking
      ? tokens.colorStatusDangerForeground1
      : chartEvaluation.status === 'ok'
      ? tokens.colorPaletteGreenForeground1
      : chartEvaluation.status === 'too-short'
      ? tokens.colorPaletteMarigoldForeground2
      : chartEvaluation.status === 'no-curve' ||
        chartEvaluation.status === 'loading' ||
        chartEvaluation.status === 'awaiting-data' ||
        chartEvaluation.status === 'no-points'
      ? tokens.colorNeutralForeground3
      : tokens.colorPaletteRedForeground1;

  const chartPointSpanDisplay =
    chartSpanMeters !== null ? numberFormatter.format(chartSpanMeters) : '-';
  const chartPointLoadDisplay =
    safetyAdjustedLoadKnPerM !== null ? numberFormatter.format(safetyAdjustedLoadKnPerM) : '-';

  const chartVerticalLines = useMemo(() => {
    const highlight = chartEvaluation.limitHighlight;
    if (!highlight) {
      return null;
    }

    const lineColor =
      highlight.type === 'min'
        ? tokens.colorPaletteMarigoldForeground2
        : tokens.colorPaletteDarkOrangeForeground1;

    return [
      {
        span: highlight.span,
        toLoad: highlight.load,
        color: lineColor
      }
    ];
  }, [chartEvaluation.limitHighlight]);

  const chartHorizontalLines = useMemo(() => {
    if (chartSpanMeters === null || chartEvaluation.allowableLoadAtSpan === null) {
      return null;
    }

    return [
      {
        load: chartEvaluation.allowableLoadAtSpan,
        toSpan: chartSpanMeters,
        color: tokens.colorPaletteRedForeground1,
        label: 'Load limit at span'
      }
    ];
  }, [chartEvaluation.allowableLoadAtSpan, chartSpanMeters]);

  const chartSummary = useMemo(() => {
    const highlight = chartEvaluation.limitHighlight;
    if (!highlight) {
      return { text: null, color: undefined as string | undefined };
    }

    const spanText =
      highlight.span !== null && !Number.isNaN(highlight.span)
        ? numberFormatter.format(highlight.span)
        : null;

    const color =
      highlight.type === 'min'
        ? tokens.colorPaletteMarigoldForeground2
        : tokens.colorPaletteDarkOrangeForeground1;

    const text = spanText ? `${highlight.label}: ${spanText} m` : highlight.label;
    return { text, color };
  }, [chartEvaluation.limitHighlight, numberFormatter]);

  const loadCurveRefreshKey = useMemo(
    () => `${includeGroundingCable}-${selectedGroundingCableTypeId ?? 'none'}-${groundingCableWeightKgPerM ?? 'na'}-${useTrefoilClamps}-${trefoilClampWeightKgPerM ?? 'na'}`,
    [includeGroundingCable, selectedGroundingCableTypeId, groundingCableWeightKgPerM, useTrefoilClamps, trefoilClampWeightKgPerM]
  );

  const trayReportBaseContext = useMemo<TrayReportBaseContext | null>(() => {
    if (!project || !tray) {
      return null;
    }
    return {
      project,
      trays: reportTrays ?? [],
      drawing: drawingResponse ? {
        snapshot: drawingResponse.snapshot,
        summary: drawingResponse.layout.summary,
        useTrefoilClamps,
        trefoilClampSpacingMm,
        clamps: trefoilClampCalculation
      } : undefined,
      tray,
      trayCables,
      projectCableTypes,
      projectCables,
      trayTemplatePurposeCount,
      trayFreeSpacePercent: freeWidthPercent,
      freeWidthMm,
      trayOccupiedWidthMm: occupiedWidthMm,
      occupiedWidthFormula,
      includeGroundingCable,
      groundingCableTypeName: groundingCableDisplay ?? null,
      supportCalculations,
      supportTypeDisplay,
      supportLengthMm,
      trayWeightLoadPerMeterKg,
      trayWeightPerMeterKg,
      trayTotalOwnWeightKg,
      cablesWeightLoadPerMeterKg,
      cablesTotalWeightKg,
      totalWeightLoadPerMeterKg,
      totalWeightKg,
      groundingCableWeightKgPerM,
      trefoilClampsWeightKgPerM: trefoilClampWeightKgPerM,
      projectCableSpacingMm,
      considerBundleSpacingAsFree,
      minFreeSpacePercent,
      maxFreeSpacePercent,
      safetyFactorPercent,
      safetyFactorStatusMessage,
      chartSpanMeters,
      safetyAdjustedLoadKnPerM,
      chartEvaluation,
      selectedLoadCurveName,
      numberFormatter,
      percentageFormatter,
      dateTimeFormatter,
      materialTrayMetadata,
      currentUserDisplay
    };
  }, [
    project,
    tray,
    reportTrays,
    drawingResponse, useTrefoilClamps, trefoilClampSpacingMm, trefoilClampCalculation,
    trayCables,
    projectCableTypes,
    projectCables,
    trayTemplatePurposeCount,
    freeWidthMm,
    freeWidthPercent,
    occupiedWidthMm,
    occupiedWidthFormula,
    includeGroundingCable,
    groundingCableDisplay,
    supportCalculations,
    supportTypeDisplay,
    supportLengthMm,
    trayWeightLoadPerMeterKg,
    trayWeightPerMeterKg,
    trayTotalOwnWeightKg,
    cablesWeightLoadPerMeterKg,
    cablesTotalWeightKg,
    totalWeightLoadPerMeterKg,
    totalWeightKg,
    groundingCableWeightKgPerM,
    trefoilClampWeightKgPerM,
    projectCableSpacingMm,
    considerBundleSpacingAsFree,
    minFreeSpacePercent,
    maxFreeSpacePercent,
    safetyFactorPercent,
    safetyFactorStatusMessage,
    chartSpanMeters,
    safetyAdjustedLoadKnPerM,
    chartEvaluation,
    selectedLoadCurveName,
    numberFormatter,
    percentageFormatter,
    dateTimeFormatter,
    materialTrayMetadata,
    currentUserDisplay
  ]);

  const reportSourceIdentity = JSON.stringify([drawingContext, drawingResponse?.snapshot, trayReportBaseContext, chartLoadCurvePoints,
    chartEvaluation, chartVerticalLines, chartHorizontalLines, chartSummary, isEditing, localDrawingDraft, bundleSaving, groundingPreferenceSaving, trefoilClampSettingsSaving]);
  const latestReportSourceIdentity = useRef(reportSourceIdentity); latestReportSourceIdentity.current = reportSourceIdentity;
  useEffect(() => {
    if (
      params.get('section') === 'report' &&
      trayId &&
      tray?.id === trayId &&
      drawingResponse &&
      reportButton.current &&
      reportTarget.current !== trayId
    ) {
      reportTarget.current = trayId;
      reportButton.current.scrollIntoView?.({ block: 'center' });
      reportButton.current.focus();
    }
  }, [params, trayId, tray, drawingResponse]);
  const section = params.get('section');
  useEffect(() => {
    if (!trayId || tray?.id !== trayId || tray.projectId !== projectId) return;
    const target = section === 'cables' ? cablesSection.current
      : section === 'cross-section' ? crossSection.current : null;
    target?.scrollIntoView?.({ block: 'center' });
    target?.focus({ preventScroll: true });
  }, [navigation.key, section, projectId, trayId, tray?.id, tray?.projectId]);
  const canGenerateReport = Boolean(canEdit && token && trayReportBaseContext && drawingResponse && drawingResponse.snapshot.state !== 'blocked' && !localDrawingDraft && !isEditing && !drawingSaveUnknown && !drawingSaveError && !drawingExportUnknown && !bundleSaving && !groundingPreferenceSaving && !trefoilClampSettingsSaving && !isGeneratingReport && JSON.stringify(formValues) === JSON.stringify({ ...toTrayFormState(tray!), weightKgPerM: formatWeightValue(selectedMaterialTray?.weightKgPerM) }) && includeGroundingCable === tray?.includeGroundingCable && selectedGroundingCableTypeId === tray?.groundingCableTypeId);

  const handleGenerateReport = useCallback(async () => {
    if (!project || !tray || !projectId || !token || !trayReportBaseContext || !drawingResponse || !canGenerateReport) {
      showToast({
        intent: 'error',
        title: 'Unable to generate report',
        body: 'Project data is still loading. Try again in a moment.'
      });
      return;
    }

    if (!tray.purpose || tray.purpose.trim() === '') {
      showToast({
        intent: 'error',
        title: 'Tray purpose required',
        body: 'Assign a purpose to this tray before generating a report.'
      });
      return;
    }

    const templatePurpose = tray.purpose.trim();
    const templateSelection =
      project.trayPurposeTemplates?.[templatePurpose] ?? null;

    if (!templateSelection?.fileId) {
      showToast({
        intent: 'error',
        title: 'Tray template missing',
        body: 'Assign a report template to this tray purpose in Project details.'
      });
      return;
    }

    if (!loadCurveCanvasRef.current) {
      showToast({
        intent: 'error',
        title: 'Load curve unavailable',
        body: 'Load curve visualization is not available to export.'
      });
      return;
    }

    if (!trayCanvasRef.current) {
      showToast({
        intent: 'error',
        title: 'Tray visualization unavailable',
        body: 'Tray layout visualization is not available to export.'
      });
      return;
    }

    if (reportGeneration.current) return;
    const generation = new TrayReportGeneration(reportSourceIdentity, () => latestReportSourceIdentity.current);
    reportGeneration.current = generation; setIsGeneratingReport(true);

    try {
    if (!canonicalProjectId) {
      showToast({
        intent: 'error',
        title: 'Project unavailable',
        body: 'Project identifier is missing for placeholder resolution.'
      });
      return;
    }

      const catalog = await generation.wait(getCatalog(token));
      const fields = definitions(catalog.changes);
      generation.assertCurrent();
      const frozenLoadCurveCanvas = document.createElement('canvas');
      const frozenBundleCanvas = document.createElement('canvas');
      const chart = structuredClone({ points: chartLoadCurvePoints, marker: chartEvaluation.marker, limit: chartEvaluation.limitHighlight,
        vertical: chartVerticalLines, horizontal: chartHorizontalLines, summary: chartSummary });
      if (!chart.points.length) throw new Error('The captured snapshot has no load curve to export.');
      new LoadCurveDrawingService().drawLoadCurve(frozenLoadCurveCanvas, chart.points,
        selectedMaterialTray?.loadCurveName ? `Load Curve: ${selectedMaterialTray.loadCurveName}` : undefined,
        chart.marker, chart.limit, chart.vertical, chart.horizontal, chart.summary.text, chart.summary.color);
      replayTrayDrawing(frozenBundleCanvas as unknown as DrawingCanvas, drawingResponse.layout);
      const frozenImageBlobs = () => Promise.all([canvasToBlob(frozenLoadCurveCanvas, 'image/jpeg', 0.92), canvasToBlob(frozenBundleCanvas, 'image/jpeg', 0.92)]);
      const currentDrawing = await generation.wait(fetchTrayDrawingSnapshot(projectId, tray.id, token));
      if (currentDrawing.snapshot.snapshotId !== drawingResponse.snapshot.snapshotId || currentDrawing.snapshot.contentSha256 !== drawingResponse.snapshot.contentSha256)
        throw new Error('The shared drawing changed. Refresh before generating the report.');
      const { loadCurve, bundles, report } = buildReportFileNames(
        project.projectNumber,
        project.name,
        tray.name
      );

      const projectFilesResponse = await generation.wait(fetchProjectFiles(projectId, token));
      const projectFilesList = [...projectFilesResponse.files];

      const templateDownloadPromise = downloadProjectFile(
        token,
        projectId,
        templateSelection.fileId
      );

      const [loadCurveBlob, bundlesBlob] = await generation.wait(frozenImageBlobs());

      const rotatedBundlesBlob = await generation.wait(rotateImageBlob(bundlesBlob, 'ccw90'));
      const docBundlesBlob = rotatedBundlesBlob ?? bundlesBlob;
      let trayTemplateImageBlob: Blob | null | undefined;

      const getTrayTemplateImageBlob = async (): Promise<Blob | null> => {
        if (trayTemplateImageBlob !== undefined) {
          return trayTemplateImageBlob;
        }

        const imageMeta = trayReportBaseContext.materialTrayMetadata;
        if (
          !imageMeta?.imageTemplateId ||
          !imageMeta.imageTemplateContentType ||
          !imageMeta.imageTemplateContentType.startsWith('image/')
        ) {
          trayTemplateImageBlob = null;
          return trayTemplateImageBlob;
        }

        if (!token) {
          trayTemplateImageBlob = null;
          return trayTemplateImageBlob;
        }

        try {
          const { blob } = await downloadTemplateFile(
            token,
            imageMeta.imageTemplateId
          );
          trayTemplateImageBlob = blob;
        } catch (error) {
          console.error('Failed to download tray type image template', error);
          trayTemplateImageBlob = null;
        }

        return trayTemplateImageBlob;
      };

      const { blob: templateBlob } =
        await generation.wait(templateDownloadPromise);

      const bytes = await generation.wait(templateBlob.arrayBuffer());
      const check = await generation.wait(checkReportTemplate(new Uint8Array(bytes), fields));
      if (check.errors.length) throw new Error(check.errors.slice(0, 4).join(' · '));
      const used = new Set(check.occurrences.map(item => item.token));
      const documentData = new Map<string, string>();
      for (const field of fields.filter(item => item.source === 'Document' && item.value === undefined)) {
        if (![field.token, ...field.aliases].some(marker => used.has(marker))) continue;
        const value = window.prompt('Enter ' + field.name.toLowerCase() + ' for this report')?.trim();
        if (!value || /[{}]/.test(value)) throw new Error('Provide a valid ' + field.name.toLowerCase() + '.');
        documentData.set(field.id, value);
      }
      let mtoSummary: string | undefined;
      if (fields.some(field => field.id === 'table:cable-report:main' && field.value === undefined)
        && check.occurrences.some(item => item.id === 'table:cable-report:main')) {
        const input = window.prompt('Select MTO scope (' + CABLE_MTO_OPTIONS.join(', ') + ')');
        const mto = CABLE_MTO_OPTIONS.find(value => value.toLowerCase() === input?.trim().toLowerCase());
        if (!mto) throw new Error('Select a valid Cable MTO scope.');
        const { summary } = await generation.wait(fetchCableReportSummary(projectId, { mto }));
        mtoSummary = mto + ' · ' + summary.cableCount + ' cables · ' + summary.totalDesignLength + ' m';
      }
      const placeholderBundle = buildTrayPlaceholderValues({
      mtoSummary,
      ...trayReportBaseContext,
      projectFiles: projectFilesList,
      loadCurveImageFileName: loadCurve,
        bundlesImageFileName: bundles
      });
      const textReplacements: Record<string, string> = {};
      const tableReplacements: Record<string, WordTableDefinition> = {};
      const pendingImagePlaceholders: Record<
        string,
        PendingImagePlaceholder
      > = {};
      const imagePlaceholderSources: Record<string, PlaceholderImageSource> = {};

      for (const field of fields) {
        const rowId = field.id;
        for (const trimmedPlaceholder of [field.token, ...field.aliases]) {
        if (!used.has(trimmedPlaceholder)) continue;
        const tableDefinition = field.value === undefined ? placeholderBundle.tables[rowId] : undefined;
        if (tableDefinition) {
          tableReplacements[trimmedPlaceholder] = tableDefinition;
          continue;
        }

        const imageSource = field.value === undefined ? placeholderBundle.images[rowId] : undefined;
        if (imageSource) {
          imagePlaceholderSources[trimmedPlaceholder] = imageSource;
          let sourceBlob: Blob | null = null;
          let fileNameForBlob = loadCurve;
          let description = '';
          let layout: 'default' | 'full-page' = 'default';
          let maxHeightEmu: number | undefined;

          if (imageSource === 'loadCurve') {
            sourceBlob = loadCurveBlob;
            fileNameForBlob = loadCurve;
            description = 'Tray load curve visualization';
            layout = 'default';
            maxHeightEmu = 3 * EMUS_PER_INCH;
          } else if (imageSource === 'bundles') {
            sourceBlob = docBundlesBlob;
            fileNameForBlob = bundles;
            description = 'Tray laying concept visualization';
            layout = 'full-page';
          } else if (imageSource === 'trayTemplate') {
            const templateBlob = await generation.wait(getTrayTemplateImageBlob());
            if (templateBlob) {
              sourceBlob = templateBlob;
              fileNameForBlob =
                trayReportBaseContext.materialTrayMetadata
                  ?.imageTemplateFileName ?? 'TrayTypeImage';
              description = 'Tray type illustration';
              layout = 'default';
              maxHeightEmu = TRAY_TEMPLATE_MAX_HEIGHT_EMU;
            }
          }

          if (sourceBlob) {
            pendingImagePlaceholders[trimmedPlaceholder] = {
              blob: sourceBlob,
              fileName: fileNameForBlob,
              description,
              layout,
              maxHeightEmu
            };
          }
          continue;
        }

        const value = field.value ?? documentData.get(rowId) ?? placeholderBundle.values[rowId] ?? MISSING_VALUE_PLACEHOLDER;
        const unitFlags = new Set(check.occurrences.filter(hit => hit.token === trimmedPlaceholder).map(hit => hit.inlineUnit));
        const bare = value.replace(/\s+(mm|m|kg\/m|kg|kN\/m|kN|%)$/i, '');
        if (unitFlags.size > 1 && bare !== value) throw new Error('Use consistent units after ' + trimmedPlaceholder);
        textReplacements[trimmedPlaceholder] = unitFlags.has(true) ? bare : value;
        }
      }

      const resolvedImagePlaceholders = await generation.wait(prepareImageDefinitions(pendingImagePlaceholders));
      for (const imageToken of Object.keys(imagePlaceholderSources)) {
        if (!resolvedImagePlaceholders[imageToken]) throw new Error('Missing image for ' + imageToken);
      }
      const resolvedTextReplacements = resolveTrayReportImageFallbacks(
        textReplacements,
        imagePlaceholderSources,
        resolvedImagePlaceholders
      );

      const updatedDocumentBlob = await generation.wait(replaceDocxPlaceholders(
        templateBlob,
        resolvedTextReplacements,
        {
          tables:
            Object.keys(tableReplacements).length > 0
              ? tableReplacements
              : undefined,
          images:
            Object.keys(resolvedImagePlaceholders).length > 0
              ? resolvedImagePlaceholders
              : undefined
        }
      ));

      if (latestDrawingContext.current !== drawingContext) throw new Error('The selected tray or login changed. Generate a fresh report.');
      const exportBody = {
        catalogVersion: catalog.version,
        schemaVersion: 'pathfinder.tray-drawing-export.write.v1' as const,
        snapshotId: drawingResponse.snapshot.snapshotId, expectedContentSha256: drawingResponse.snapshot.contentSha256,
        idempotencyKey: generateId(), files: [
          { kind: 'load-curve' as const, fileName: loadCurve, contentType: 'image/jpeg' as const, base64: await generation.wait(drawingBlobBase64(loadCurveBlob)) },
          { kind: 'bundles' as const, fileName: bundles, contentType: 'image/jpeg' as const, base64: await generation.wait(drawingBlobBase64(bundlesBlob)) },
          { kind: 'report' as const, fileName: report, contentType: WORD_MIME_TYPE as 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: await generation.wait(drawingBlobBase64(updatedDocumentBlob)) },
        ],
      };
      if (latestDrawingContext.current !== drawingContext) return;
      generation.assertCurrent();
      pendingDrawingExport.current = exportBody;
      const receipt = await generation.wait(exportTrayDrawing(projectId, trayId!, token, exportBody));
      if (latestDrawingContext.current !== drawingContext) return;
      pendingDrawingExport.current = null; setDrawingExportUnknown(false);
      const uploadedReport = receipt.files.find(file => file.kind === 'report')!;
      triggerFileDownload(updatedDocumentBlob, report);

      showToast({
        intent: 'success',
        title: 'Tray report generated',
        body: `Saved as "${uploadedReport.fileName}". Check your downloads to store a local copy.`
      });
    } catch (error) {
      if (latestDrawingContext.current !== drawingContext) return;
      if (pendingDrawingExport.current) {
        if (error instanceof TrayDrawingApiError && error.confirmedRejection) pendingDrawingExport.current = null;
        else setDrawingExportUnknown(true);
      }
      console.error('Failed to generate tray report', error);
      showToast({
        intent: 'error',
        title: 'Failed to generate tray report',
        body:
          error instanceof ApiError
            ? error.message
            : error instanceof Error
            ? error.message
            : undefined
      });
    } finally {
      generation.cancel(); if (reportGeneration.current === generation) reportGeneration.current = null;
      if (latestDrawingContext.current === drawingContext) setIsGeneratingReport(false);
    }
  }, [
    project,
    tray,
    projectId,
    token,
    trayReportBaseContext,
    drawingResponse, drawingContext, canGenerateReport, trayId,
    showToast,
    canonicalProjectId, reportSourceIdentity, chartLoadCurvePoints, chartEvaluation, chartVerticalLines, chartHorizontalLines, chartSummary, selectedMaterialTray
  ]);

  // Loading and error states
  if (isLoading) {
    return (
      <section className={styles.root}>
        <Spinner label="Loading tray..." />
      </section>
    );
  }

  if (error || !tray || !projectId || !trayId) {
    return (
      <section className={styles.root}>
        <Body1 className={styles.errorText}>{error ?? 'Tray not available.'}</Body1>
        <Button onClick={() => void refreshDrawing()}>{isEditing || localDrawingDraft ? 'Discard unsaved changes and refresh drawing' : 'Refresh shared drawing'}</Button>
        <Button onClick={() => navigate(-1)}>Back</Button>
      </section>
    );
  }

  return (
    <section className={styles.root}>
      {previewId && canReadCatalogs(user) && trayReportBaseContext && token && drawingResponse && (
        <TrayValuesPreview key={JSON.stringify([projectId, trayId, user?.id])} id={previewId} token={token} context={trayReportBaseContext} />
      )}
      <fieldset disabled={isGeneratingReport} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      <TrayDetailsHeader
        tray={tray}
        project={project}
        previousTray={previousTray}
        nextTray={nextTray}
        isAdmin={canEdit && !drawingSaveUnknown && !drawingExportUnknown && !isGeneratingReport}
        isEditing={isEditing}
        isDeleting={isDeleting}
        canGenerateReport={canGenerateReport}
        isGeneratingReport={isGeneratingReport}
        onNavigateTray={handleNavigateTray}
        onBack={() => navigate(`/projects/${projectId}?tab=trays`)}
        onGenerateReport={() => void handleGenerateReport()}
        onEdit={() => setIsEditing(true)}
        onDelete={() => void handleDelete()}
        styles={styles}
      />

      {drawingExportUnknown ? <div role="alert"><p>The report save outcome is unknown. Retry the same report save before generating another.</p>
        <Button disabled={isGeneratingReport} onClick={async () => {
          if (!pendingDrawingExport.current || !token) return;
          const context = drawingContext; setIsGeneratingReport(true);
          try { await exportTrayDrawing(projectId, trayId, token, pendingDrawingExport.current);
            if (latestDrawingContext.current === context) { pendingDrawingExport.current = null; setDrawingExportUnknown(false); showToast({ intent: 'success', title: 'Shared drawing report saved' }); }
          } catch (error) { if (latestDrawingContext.current === context && error instanceof TrayDrawingApiError && error.confirmedRejection) { pendingDrawingExport.current = null; setDrawingExportUnknown(false); setDrawingSaveError(error.message); } }
          finally { if (latestDrawingContext.current === context) setIsGeneratingReport(false); }
        }}>Retry the same report save</Button></div> : null}
      {drawingSaveError ? <div role="alert"><p>{drawingSaveError}</p>
        {drawingSaveUnknown ? <Button disabled={bundleSaving} onClick={() => void persistBundleOverride(bundleOverrides)}>Retry the same save</Button>
          : <Button onClick={() => { setDrawingSaveError(null); void refreshDrawing(); }}>Discard changes and refresh drawing</Button>}
      </div> : null}
      {legacyBundleOverride ? <div role="status"><p>Local bundle settings were found in this browser. They are not shared with other viewers or included in shared exports.</p>
        {canEdit ? <Button disabled={drawingSaveUnknown || bundleSaving} onClick={() => {
          const parsed = trayBundleOverrideSchema.safeParse(legacyBundleOverride);
          if (!parsed.success) { setDrawingSaveError('The local bundle settings are invalid. Review or discard the local copy.'); return; }
          setBundleOverrides(legacyBundleOverride); setBundleFormUseCustom(legacyBundleOverride.useCustom);
          setBundleFormState(buildBundleFormState(project?.cableLayout ?? null, legacyBundleOverride.categories));
          setCustomBundleRangesFormState(buildCustomBundleRangesFormState(project?.cableLayout?.customBundleRanges, legacyBundleOverride.customBundleRanges));
          setLocalDrawingDraft(true); setIsEditing(true);
        }}>Load local settings as an unsaved draft</Button> : null}
        <Button onClick={() => { clearTrayBundleOverrides(canonicalProjectId, tray.id); setLegacyBundleOverride(null); }}>Discard local copy</Button>
      </div> : null}
      {localDrawingDraft || isEditing ? <p role="status">Unsaved drawing settings. Shared exports are unavailable until the changes are saved or discarded.</p> : null}
      {drawingResponse?.snapshot.state === 'blocked' ? <p role="alert">This shared drawing is blocked. Resolve its diagnostics and refresh before rendering or exporting.</p> : null}
      {drawingResponse?.snapshot.diagnostics.length ? <div role="alert"><ul>{drawingResponse.snapshot.diagnostics.map((item, index) => <li key={index}>{item.message}</li>)}</ul></div> : null}
      <Button disabled={drawingSaveUnknown || bundleSaving} onClick={() => void refreshDrawing()}>{isEditing || localDrawingDraft ? 'Discard unsaved changes and refresh drawing' : 'Refresh shared drawing'}</Button>
      {/* Tray Details Section */}
      {isEditing ? (
        <TrayEditForm
          purposeOptions={projectTrayPurposes.purposes.map(purpose => purpose.name)}
          purposeOptionsLoading={projectTrayPurposes.loading}
          purposeOptionsError={projectTrayPurposes.error}
          formValues={formValues}
          formErrors={formErrors}
          materialsError={materialsError}
          materialTrays={materialTrays}
          canUseMaterialDropdown={canUseMaterialDropdown}
          currentTypeHasMaterial={currentTypeHasMaterial}
          isLoadingMaterials={isLoadingMaterials}
          isSubmitting={isSubmitting || drawingSaveUnknown || bundleSaving}
          autoLengthPending={autoLengthPending}
          autoLengthProgress={autoLengthProgress}
          autoLengthError={autoLengthError}
          autoLengthDisabled={!canEdit || drawingSaveUnknown || bundleSaving || isDeleting || isGeneratingReport}
          onAutoLength={() => void handleAutoLength()}
          autoLengthProposal={autoLengthProposal?.owner === autoLengthOwner ? {
            currentLengthMm: autoLengthProposal.currentLengthMm, proposedLengthMm: autoLengthProposal.measurement.lengthMm.toFixed(3),
            savedManualLengthMm: autoLengthProposal.savedManualLengthMm,
          } : null}
          onAcceptAutoLength={handleAcceptAutoLength}
          onFieldChange={handleFieldChange}
          onTypeSelect={handleTypeSelect}
          onPurposeSelect={handlePurposeSelect}
          onSubmit={handleSubmit}
          onCancel={handleCancelEdit}
          styles={styles}
        />
      ) : (
        <TrayInfoSection
          tray={tray}
          weightDisplay={weightDisplay}
          numberFormatter={numberFormatter}
          manufacturer={selectedMaterialTray?.manufacturer ?? null}
          rungHeightMm={selectedRungHeightMm}
          styles={styles}
        />
      )}

      <fieldset disabled={drawingSaveUnknown || bundleSaving || Boolean(drawingSaveError)} style={{ border: 0, padding: 0 }}><div className={styles.section}>
        <Caption1>Bundle configuration for this tray</Caption1>
        <Checkbox
          label="Use custom bundle configuration for this tray"
          checked={bundleFormUseCustom}
          onChange={handleBundleUseCustomChange}
          disabled={!isEditing}
        />
        {isEditing && bundleFormUseCustom !== isUsingCustomBundles ? (
          <Body1 className={styles.emptyState}>
            Save to {bundleFormUseCustom ? 'apply tray bundle overrides' : 'use project bundle settings'}.
          </Body1>
        ) : null}
        {isEditing && bundleFormUseCustom && trayCableCategories.length === 0 ? (
          <Body1 className={styles.emptyState}>
            No cables with recognized purposes on this tray. Add cables with MV, Power, VFD, or Control purposes to configure bundle settings.
          </Body1>
        ) : null}
        {bundleFormUseCustom && isEditing && trayCableCategories.length > 0 ? (
          <>
            <Body1>
              These settings override the project bundle configuration only for this tray.
            </Body1>
            <div className={styles.grid}>
              {trayCableCategories.map((key) => {
                const form = bundleFormState[key];
                const error = bundleFormErrors[key];
                const config = CABLE_CATEGORY_CONFIG[key];
                const customRanges = customBundleRangesFormState[key];
                const customRangesError = customBundleRangesErrors[key];
                return (
                  <div key={key} className={styles.bundleCard}>
                    <Caption1 className={styles.fieldTitle}>
                      {config.label}
                    </Caption1>
                    <Field
                      label="Max rows"
                      validationState={error ? 'error' : undefined}
                      validationMessage={error ?? undefined}
                    >
                      <Input
                        value={form.maxRows}
                        type="number"
                        onChange={handleBundleNumericChange(key, 'maxRows')}
                      />
                    </Field>
                    <Field label="Max columns">
                      <Input
                        value={form.maxColumns}
                        type="number"
                        onChange={handleBundleNumericChange(key, 'maxColumns')}
                      />
                    </Field>
                    <Field label="Space between bundles">
                      <Dropdown
                        selectedOptions={[form.bundleSpacing]}
                        value={form.bundleSpacing}
                        onOptionSelect={handleBundleSpacingChange(key)}
                      >
                        {BUNDLE_SPACING_OPTIONS.map((option) => (
                          <Option key={option} value={option}>
                            {option}
                          </Option>
                        ))}
                      </Dropdown>
                    </Field>
                    {config.showTrefoil ? (
                      <Checkbox
                        label="Trefoil"
                        checked={form.trefoil}
                        onChange={handleBundleToggle(key, 'trefoil')}
                      />
                    ) : null}
                    {config.allowTrefoilSpacing ? (
                      <Checkbox
                        label="Space between trefoil bundles"
                        checked={form.trefoilSpacing}
                        onChange={handleBundleToggle(key, 'trefoilSpacing')}
                      />
                    ) : null}
                    {config.allowPhaseRotation ? (
                      <Checkbox
                        label="Apply phase rotation"
                        checked={form.phaseRotation}
                        onChange={handleBundleToggle(key, 'phaseRotation')}
                      />
                    ) : null}

                    {/* Custom bundle size ranges for this category */}
                    <div style={{ marginTop: '12px', borderTop: `1px solid ${tokens.colorNeutralStroke1}`, paddingTop: '12px' }}>
                      <Caption1>Custom bundle size ranges (mm)</Caption1>
                      {customRangesError ? (
                        <Body1 style={{ color: tokens.colorPaletteRedForeground1, fontSize: '12px' }}>
                          {customRangesError}
                        </Body1>
                      ) : null}
                      {customRanges.map((range) => (
                        <div
                          key={range.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            marginTop: '8px'
                          }}
                        >
                          <Input
                            style={{ width: '70px' }}
                            type="number"
                            step="0.1"
                            placeholder="Min"
                            value={range.min}
                            onChange={(e) =>
                              handleBundleRangeChange(key, range.id, 'min', e.target.value)
                            }
                          />
                          <span>-</span>
                          <Input
                            style={{ width: '70px' }}
                            type="number"
                            step="0.1"
                            placeholder="Max"
                            value={range.max}
                            onChange={(e) =>
                              handleBundleRangeChange(key, range.id, 'max', e.target.value)
                            }
                          />
                          <Input
                            style={{ width: '90px' }}
                            type="number"
                            step="1"
                            min={1}
                            placeholder="Max rows"
                            value={range.maxRows}
                            onChange={(e) =>
                              handleBundleRangeChange(key, range.id, 'maxRows', e.target.value)
                            }
                          />
                          <Button
                            appearance="subtle"
                            size="small"
                            onClick={() => handleRemoveBundleRange(key, range.id)}
                          >
                            Remove
                          </Button>
                        </div>
                      ))}
                      <Button
                        appearance="subtle"
                        size="small"
                        style={{ marginTop: '8px' }}
                        onClick={() => handleAddBundleRange(key)}
                      >
                        + Add bundle range
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
        {isEditing ? (
          <div className={styles.actions}>
            <Button
              appearance="secondary"
              onClick={() => handleResetBundleForm()}
              disabled={bundleSaving}
            >
              Reset
            </Button>
            <Button
              appearance="primary"
              onClick={handleSaveBundleConfig}
              disabled={bundleSaving}
            >
              {bundleSaving ? 'Saving...' : 'Save bundle settings'}
            </Button>
          </div>
        ) : null}
        <div className={styles.bundleSummary}>
          <Body1>
            {isUsingCustomBundles
              ? 'Custom tray bundle configuration is applied.'
              : 'Project bundle configuration is applied.'}
          </Body1>
          {trayBundleDetails.length === 0 ? (
            <Body1 className={styles.emptyState}>
              {trayCables.length === 0
                ? 'There are no cables on this tray.'
                : 'Bundles configuration is not defined for the cables on this tray.'}
            </Body1>
          ) : (
            trayBundleDetails.map((detail) => (
              <Body1 key={detail.key} style={{ marginBottom: '0.25rem', fontWeight: 'normal' }}>
                {detail.label}<br />
                Current max rows - {numberFormatter.format(detail.maxRows)}{'    '}<br />
                Current max columns - {numberFormatter.format(detail.maxColumns)}{'    '}<br />
                Current space between bundles - {detail.bundleSpacing}{'    '}<br />
                Trefoil - {
                  detail.trefoil === null
                    ? 'Not applicable'
                    : detail.trefoil
                    ? 'Enabled'
                    : 'Disabled'
                }<br />
                {detail.trefoilSpacing !== null ? (
                  <>
                    Space between trefoil bundles -{' '}
                    {detail.trefoilSpacing ? 'Enabled' : 'Disabled'}{'    '}<br />
                  </>
                ) : null}
                {detail.phaseRotation !== null ? (
                  <>
                    Apply phase rotation -{' '}
                    {detail.phaseRotation ? 'Enabled' : 'Disabled'}<br />
                  </>
                ) : null}
                {detail.customRanges.length > 0 ? (
                  <>
                    Custom bundle ranges:{' '}
                    {detail.customRanges.map((range, idx) => (
                      <span key={range.id}>
                        {idx > 0 ? ', ' : ''}
                        {range.min}-{range.max} mm
                        {normalizeCustomBundleRangeMaxRows(range.maxRows ?? null) !== null
                          ? ` (max rows: ${range.maxRows})`
                          : ''}
                      </span>
                    ))}
                  </>
                ) : null}
              </Body1>
            ))
          )}
        </div>
      </div>

      </fieldset>
      {/* Cables Section */}
      <CablesTableSection
        sectionRef={cablesSection}
        trayCables={sortedTrayCables}
        cablesError={cablesError}
        styles={styles}
        numberFormatter={numberFormatter}
      />

      {/* Support Calculations Section */}
      <SupportCalculationsSection
        supportSectionNeedsSupportData={supportSectionNeedsSupportData}
        materialSupportsLoading={materialSupportsLoading}
        supportDetailsError={supportDetailsError}
        supportDistanceMissing={supportDistanceMissing}
        trayLengthMissing={trayLengthMissing}
        supportTypeDisplay={supportTypeDisplay}
        supportLengthMm={supportLengthMm}
        supportCalculations={supportCalculations}
        formatSupportNumber={formatSupportNumber}
        numberFormatter={numberFormatter}
        styles={styles}
      />

      {/* Tray Own Weight Section */}
      <WeightCalculationsSection
        title="Tray own weight calculations"
        calculations={[
          {
            label: 'Tray weight load per meter kg/m',
            value: trayWeightLoadPerMeterKg,
            formula: trayWeightLoadPerMeterFormula
          },
          {
            label: 'Tray total own weight kg',
            value: trayTotalOwnWeightKg,
            formula: trayTotalOwnWeightFormula
          }
        ]}
        formatNumber={formatSupportNumber}
        styles={styles}
      />

      {/* Cables Weight Section */}
      <div className={styles.section}>
        <Caption1>Cables on tray weight calculations</Caption1>
        <GroundingCableControls
          includeGroundingCable={includeGroundingCable}
          groundingPreferenceSaving={groundingPreferenceSaving || trefoilClampSettingsSaving || isEditing}
          isAdmin={canEdit && !drawingSaveUnknown && !drawingExportUnknown && !isGeneratingReport}
          projectCableTypesLoading={projectCableTypesLoading}
          projectCableTypesError={projectCableTypesError}
          groundingCableTypes={groundingCableTypes}
          selectedGroundingCableTypeId={selectedGroundingCableTypeId}
          selectedGroundingCableLabel={selectedGroundingCableLabel}
          groundingCableMissingWeight={groundingCableMissingWeight}
          onToggle={handleGroundingCableToggle}
          onTypeSelect={handleGroundingCableTypeSelect}
          formatCableTypeLabel={formatCableTypeLabel}
          styles={styles}
        />
        <TrefoilClampControls
          useTrefoilClamps={useTrefoilClamps}
          saving={trefoilClampSettingsSaving || groundingPreferenceSaving || isEditing}
          canEdit={canEdit}
          spacingMm={trefoilClampSpacingMm}
          onToggle={(_event, data) => {
            if (canEdit && !groundingPreferenceSaving && !isEditing) {
              void saveTrefoilClampSettings({ useTrefoilClamps: Boolean(data.checked) });
            }
          }}
          onSpacingSave={(spacingMm) => {
            if (canEdit && !groundingPreferenceSaving && !isEditing) {
              void saveTrefoilClampSettings({ trefoilClampSpacingMm: spacingMm });
            }
          }}
          summaries={trefoilClampCalculation.rows.map(({ clamp, groupCount, totalCount }) =>
            `${clamp.model}: ${clamp.minDiameterMm}-${clamp.maxDiameterMm} mm, ${clamp.weightGrams} g/pc, ${groupCount} trefoil group(s), ${totalCount ?? '-'} clamp(s)`,
          )}
          issues={trefoilClampCalculation.issues}
          groupCount={trefoilClampCalculation.groupCount}
          totalCount={trefoilClampCalculation.totalCount}
          totalWeightKg={trefoilClampCalculation.totalWeightKg}
          weightPerMeterKg={trefoilClampCalculation.weightPerMeterKg}
          styles={styles}
        />
        {cablesWeightLoadPerMeterKg === null ? (
          <Body1 className={styles.emptyState}>
            {useTrefoilClamps
              ? 'Complete cable weights and trefoil clamp data are required for calculations.'
              : 'No cables with weight data available for calculations.'}
          </Body1>
        ) : null}
        <div className={styles.grid}>
          <div className={styles.field}>
            <Caption1>Cables weight load per meter kg/m</Caption1>
            <Body1>
              {cablesWeightPerMeterFormula ?? formatSupportNumber(cablesWeightLoadPerMeterKg)}
            </Body1>
          </div>
          <div className={styles.field}>
            <Caption1>Total weight on the tray kg</Caption1>
            <Body1>
              {cablesTotalWeightFormula ?? formatSupportNumber(cablesTotalWeightKg)}
            </Body1>
          </div>
        </div>
      </div>

      {/* Total Weight Section */}
      <WeightCalculationsSection
        title="Total weight calculations"
        calculations={[
          {
            label: 'Total weight load per meter kg/m',
            value: totalWeightLoadPerMeterKg,
            formula: totalWeightLoadPerMeterFormula
          },
          {
            label: 'Total weight kg',
            value: totalWeightKg,
            formula: totalWeightFormula
          }
        ]}
        formatNumber={formatSupportNumber}
        styles={styles}
      />

      {/* Load Curve Section */}
      <LoadCurveSection
        selectedMaterialTray={selectedMaterialTray}
        safetyFactorPercent={safetyFactorPercent}
        safetyFactorStatusMessage={safetyFactorStatusMessage}
        loadCurveError={loadCurveError}
        selectedLoadCurveId={selectedLoadCurveId}
        loadCurveLoadingId={loadCurveLoadingId}
        selectedLoadCurve={selectedLoadCurve}
        chartLoadCurvePoints={chartLoadCurvePoints}
        chartEvaluation={chartEvaluation}
        chartVerticalLines={chartVerticalLines}
        chartHorizontalLines={chartHorizontalLines}
        chartSummary={chartSummary}
        chartStatusColor={chartStatusColor}
        chartPointSpanDisplay={chartPointSpanDisplay}
        chartPointLoadDisplay={chartPointLoadDisplay}
        numberFormatter={numberFormatter}
        styles={styles}
        refreshKey={loadCurveRefreshKey}
        canvasRef={loadCurveCanvasRef}
      />
      <div className={styles.section}>
        <Caption1>Free space calculations</Caption1>
        <div className={styles.grid}>
          <div className={styles.field}>
            <Caption1>Useful tray height [mm]</Caption1>
            <Body1>{usefulTrayHeightFormula ?? usefulTrayHeightDisplay}</Body1>
          </div>
          <div className={styles.field}>
            <Caption1>Space occupied by cables</Caption1>
            <Body1>{occupiedWidthFormula ?? occupiedWidthDisplay}</Body1>
          </div>
          <div className={styles.field}>
            <Caption1>Cable tray free space</Caption1>
            {hasWidthDeficit ? (
              <Body1 className={styles.freeSpaceDanger}>
                Width deficit {numberFormatter.format(-freeWidthMm)} mm ({trayFreeSpaceDisplay})
              </Body1>
            ) : (
              <Body1>{trayFreeSpaceFormula ?? trayFreeSpaceDisplay}</Body1>
            )}
          </div>
        </div>
        {freeSpaceAlert ? (
          <Body1
            className={
              freeSpaceAlert.kind === 'danger'
                ? styles.freeSpaceDanger
                : styles.freeSpaceWarning
            }
          >
            {freeSpaceAlert.message}
          </Body1>
        ) : null}
      </div>

      {/* Tray Canvas Section */}
      <div ref={crossSection} tabIndex={-1} aria-label="Tray cross-section" className={`${styles.section} ${styles.fullWidthSection} ${styles.canvasSection}`}>
        <Caption1>Cross-section · Tray laying concept visualization</Caption1>
        {drawingResponse?.snapshot.state === 'blocked' && <Body1>Cross-section unavailable. Resolve the shared drawing diagnostics first.</Body1>}
        <div className={styles.canvasScroll}>
          <canvas ref={trayCanvasRef} className={styles.trayCanvas} />
        </div>
      </div>

      {/* Navigation Footer */}
      <div style={{ display: 'flex', justifyContent: 'center', gap: '1rem', marginTop: '2rem' }}>
        <Button appearance="secondary" onClick={handlePrevTray} disabled={!previousTray}>
          Previous tray
        </Button>
        {canEdit ? (
          <Button
            appearance="primary"
            ref={reportButton}
            onClick={() => void handleGenerateReport()}
            disabled={!canGenerateReport || isGeneratingReport}
          >
            {isGeneratingReport ? 'Generating...' : 'Generate report'}
          </Button>
        ) : null}
        <Button appearance="secondary" onClick={handleNextTray} disabled={!nextTray}>
          Next tray
        </Button>
      </div>

      <AssistantPanel key={trayId} projectId={projectId} writable={canEdit} />
      <TrayChangeTracker
        tray={tray}
        canExport={canExportChangeLogs(user, token)}
      />
      </fieldset>
    </section>
  );
};
