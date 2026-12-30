import { withTransaction } from '../utils/transaction.js';
import { scopeContext } from '../services/progress/scope.js';
import { scopedCables } from '../services/equipmentCables.js';
import { EquipmentError } from '../services/equipmentError.js';
import { clearRouteObstacleRemarks } from '../pathfinder/obstacleRemarks.js';
import { readCableObstacleLinks } from '../pathfinder/cableObstacleLinks.js';
import { createHash, randomUUID } from 'crypto';
import type { ProjectChangeLogEntry } from '../models/project.js';
import { recordCableMaterialChanges } from '../services/cableMaterialChangeLogService.js';
import path from 'node:path';
import type { Request as ExpressRequest, Response } from 'express';
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { writeExcelWorkbook } from '../utils/excelWorkbook.js';
import { uploadExcelFile } from '../utils/excelUpload.js';
import type { PoolClient } from 'pg';
import * as XLSX from 'xlsx';
import { z } from 'zod';

// Extend Request type to include params, body, query, and file
interface Request extends ExpressRequest {
  params: Record<string, string>;
  body: any;
  query: Record<string, any>;
  file?: Express.Multer.File;
}
import { pool } from '../db.js';
import { readAutoLengths } from '../pathfinder/autoLengthStore.js';
import { applyCableRoutingControlInTransaction, initializeImportedCableRoutingControl, cableExecutionFacts, readCableRoutingViews } from '../pathfinder/cableRoutingControlRepository.js';
import { requestPrincipal } from '../pathfinder/auth.js';
import { CABLE_EXECUTION_EXCEL_COLUMNS, parseCableExcelDate, styleCableRoutingCell } from '../utils/cableRoutingExcel.js';
import { executionRoutingReasons, isBlankCableRouting, normalizeRouting } from '../../shared/cableRoutingControl.js';
import type { CableRoutingImportSummary } from '../../shared/cableRoutingImport.js';
import { PathFinderError } from '../pathfinder/errors.js';
import { autoLengthViewSchema, emptyAutoLengthView, type AutoLengthView } from '../../shared/pathfinderAutoLength.js';
import { policyUuidSchema } from '../../shared/pathfinderPurposePolicy.js';
import {
  CABLE_MTO_VALUES,
  mapCableRow,
  type CableMtoValue,
  type CableRow,
  type CableWithTypeRow,
  type PublicCableWithAutoLength,
} from '../models/cable.js';
import { mapCableMaterialRow, type CableMaterialRow } from '../models/cableMaterial.js';
import {
  mapCableVersionRow,
  type CableVersionChangeSource,
  type CableVersionChangeType,
  type PublicCableVersion,
  type CableVersionRow,
} from '../models/cableVersion.js';
import {
  mapCableTypeDefaultMaterialRow,
  type CableTypeDefaultMaterialRow,
} from '../models/cableTypeDefaultMaterial.js';
import type { MaterialCableInstallationMaterialRow } from '../models/materialCableInstallationMaterial.js';
import type { CableTypeRow } from '../models/cableType.js';
import { CABLE_LIST_COLUMN_IDS } from '../models/cableListColumns.js';
import { mapMaterialCableTypeRow, type MaterialCableTypeRow } from '../models/materialCableType.js';
import { authenticate } from '../middleware.js';
import { ensureProjectExists } from '../services/projectService.js';
import {
  excelImportError,
  getExcelRowNumber,
  parseExcelNumber,
  readExcelImportRows,
  validateExcelImport,
} from '../utils/excelImport.js';
import {
  buildNamedCatalogLookup,
  findNamedCatalogMatch,
  normalizeComparableCatalogName,
  normalizeFlexibleCatalogName,
} from '../utils/catalogNameMatching.js';
import {
  createCableSchema,
  cableListColumnsSchema,
  createCableMaterialSchema,
  updateCableMaterialSchema,
  updateCableSchema,
} from '../validators.js';


const INPUT_HEADERS = {
  cableId: 'Cable Id',
  revision: 'Revision',
  mto: 'MTO',
  tag: 'Tag',
  type: 'Type',
  fromLocation: 'From Location',
  toLocation: 'To Location',
  delivery: 'Delivery',
  designLength: 'Design Length [m]',
} as const;

const LIST_OUTPUT_HEADERS = {
  cableId: 'Cable Id',
  revision: 'Revision',
  mto: 'MTO',
  tag: 'Tag',
  type: 'Type',
  purpose: 'Purpose',
  diameter: 'Diameter [mm]',
  weight: 'Weight [kg/m]',
  fromLocation: 'From Location',
  toLocation: 'To Location',
  delivery: 'Delivery',
  routing: 'Routing',
  remarks: 'Remarks',
  autoCalculatedLength: 'Auto calculated length [m]',
  designLength: 'Design Length [m]',
  installLength: 'Install length [m]', pullDate: 'Pull date', connectedFrom: 'Connected From', connectedTo: 'Connected To', tested: 'Cable tested',
} as const;

const CHANGE_TRACKER_OUTPUT_HEADERS = {
  version: 'Version',
  revision: 'Revision snapshot',
  change: 'Change',
  changedBy: 'Changed by',
  changedAt: 'Changed at',
  fieldChanges: 'Field changes',
} as const;

const REVISION_INPUT_HEADERS = [INPUT_HEADERS.revision, 'Rev.'] as const;
const CABLE_ID_INPUT_HEADERS = [INPUT_HEADERS.cableId, 'Cable ID', 'ID'] as const;

const REPORT_OUTPUT_HEADERS = {
  cableId: 'Cable Id',
  tag: 'Tag',
  type: 'Type',
  purpose: 'Purpose',
  diameter: 'Diameter [mm]',
  material: 'Material',
  weight: 'Weight [kg/m]',
  description: 'Description',
  manufacturer: 'Manufacturer',
  partNo: 'Part No.',
  remarks: 'Remarks',
} as const;

const REPORT_TOTALS_OUTPUT_HEADERS = {
  cableCount: 'Cables',
  totalDesignLength: 'Total Design Length [m]',
} as const;

const REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS = {
  type: 'Type',
  purpose: 'Purpose',
  material: 'Material',
  description: 'Description',
  manufacturer: 'Manufacturer',
  partNo: 'Part No.',
  totalQuantity: 'Total quantity',
  unit: 'Unit',
  cableCount: 'Cables',
} as const;

const CABLE_LIST_EXPORT_COLUMNS = [
  { name: LIST_OUTPUT_HEADERS.cableId, key: 'cableId', width: 18 },
  { name: LIST_OUTPUT_HEADERS.revision, key: 'revision', width: 14 },
  { name: LIST_OUTPUT_HEADERS.mto, key: 'mto', width: 20 },
  { name: LIST_OUTPUT_HEADERS.tag, key: 'tag', width: 20 },
  { name: LIST_OUTPUT_HEADERS.type, key: 'type', width: 28 },
  { name: LIST_OUTPUT_HEADERS.purpose, key: 'purpose', width: 30 },
  {
    name: LIST_OUTPUT_HEADERS.diameter,
    key: 'diameter',
    width: 18,
  },
  { name: LIST_OUTPUT_HEADERS.weight, key: 'weight', width: 18 },
  {
    name: LIST_OUTPUT_HEADERS.fromLocation,
    key: 'fromLocation',
    width: 26,
  },
  {
    name: LIST_OUTPUT_HEADERS.toLocation,
    key: 'toLocation',
    width: 26,
  },
  {
    name: LIST_OUTPUT_HEADERS.delivery,
    key: 'delivery',
    width: 24,
  },
  {
    name: LIST_OUTPUT_HEADERS.routing,
    key: 'routing',
    width: 30,
  },
  {
    name: LIST_OUTPUT_HEADERS.autoCalculatedLength,
    key: 'autoCalculatedLength',
    width: 24,
  },
  {
    name: LIST_OUTPUT_HEADERS.designLength,
    key: 'designLength',
    width: 18,
  },
  ...Object.entries(CABLE_EXECUTION_EXCEL_COLUMNS).map(([key, value]) => ({ name: value.header, key, width: key === 'installLength' ? 20 : 18 })),
  { name: LIST_OUTPUT_HEADERS.remarks, key: 'remarks', width: 48 },
] as const;

const CHANGE_TRACKER_REVISION_COLUMNS = [
  { name: CHANGE_TRACKER_OUTPUT_HEADERS.version, key: 'trackerVersion', width: 14 },
  { name: CHANGE_TRACKER_OUTPUT_HEADERS.revision, key: 'trackerRevision', width: 20 },
  { name: CHANGE_TRACKER_OUTPUT_HEADERS.change, key: 'trackerChange', width: 24 },
  { name: CHANGE_TRACKER_OUTPUT_HEADERS.changedBy, key: 'trackerChangedBy', width: 24 },
  { name: CHANGE_TRACKER_OUTPUT_HEADERS.changedAt, key: 'trackerChangedAt', width: 22 },
  { name: CHANGE_TRACKER_OUTPUT_HEADERS.fieldChanges, key: 'trackerFieldChanges', width: 60 },
] as const;

const normalizeOptionalString = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const cableMtoLookup = new Map<string, CableMtoValue>(
  CABLE_MTO_VALUES.map((value) => [value.toLowerCase(), value]),
);

const normalizeCableMtoValue = (value: string | null | undefined): CableMtoValue | null => {
  const normalized = value?.trim();

  if (!normalized) {
    return null;
  }

  return cableMtoLookup.get(normalized.toLowerCase()) ?? null;
};

const pickFirstNonEmptyString = (...values: Array<string | null | undefined>): string => {
  for (const value of values) {
    if (value === undefined || value === null) {
      continue;
    }

    if (value.trim() !== '') {
      return value;
    }
  }

  return '';
};

const sanitizeFileSegment = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';

const normalizeDateValue = (value: string | null | undefined): string | null => {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = value.trim();

  if (trimmed === '') {
    return null;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  if (!match) {
    const europeanMatch = /^(\d{2})-(\d{2})-(\d{4})$/.exec(trimmed);
    if (europeanMatch) {
      const [, day, month, year] = europeanMatch;
      return `${year}-${month}-${day}`;
    }
    return null;
  }

  const [, year, month, day] = match;
  return `${year}-${month}-${day}`;
};

const normalizeDateForComparison = (value: string | Date | null | undefined): string | null => {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  if (typeof value === 'string') {
    return normalizeDateValue(value);
  }

  return null;
};

const parseInstallLength = (value: unknown): number | null => {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.trunc(value) : null;
  }

  const trimmed = String(value).trim();
  if (trimmed === '') {
    return null;
  }

  const numeric = Number(trimmed);
  return Number.isFinite(numeric) ? Math.trunc(numeric) : null;
};

const parseNumericValue = (value: unknown): number | null => {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  const trimmed = String(value).trim();
  if (trimmed === '') {
    return null;
  }

  const numeric = Number(trimmed);
  return Number.isFinite(numeric) ? numeric : null;
};

const normalizeCableMaterialUnit = (value: string | null | undefined): string | null => {
  const normalized = value?.trim().toLowerCase();

  if (!normalized) {
    return null;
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

const formatDateCell = (value: Date | string | null | undefined): string => {
  if (value === undefined || value === null) {
    return '';
  }

  if (value instanceof Date) {
    // Use local calendar parts so we mirror the original DATE field without shifting by timezone.
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${day}-${month}-${year}`;
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);

  if (!match) {
    return value;
  }

  const [, year, month, day] = match;
  return `${day}-${month}-${year}`;
};

const selectCablesQuery = `
  SELECT
    c.id,
    c.project_id,
    c.cable_id,
    c.revision,
    c.mto,
    c.tag,
    c.cable_type_id,
    c.from_location,
    c.to_location,
    c.routing,
    c.remarks,
    c.delivery,
    c.design_length,
    c.install_length,
    c.pull_date,
    c.connected_from,
    c.connected_to,
    c.tested,
    c.created_at,
    c.updated_at,
    ct.name AS type_name,
    ct.purpose AS type_purpose,
    ct.material AS type_material,
    ct.description AS type_description,
    ct.manufacturer AS type_manufacturer,
    ct.part_no AS type_part_no,
    ct.remarks AS type_remarks,
    ct.diameter_mm AS type_diameter_mm,
    ct.weight_kg_per_m AS type_weight_kg_per_m
  FROM cables c
  JOIN cable_types ct ON ct.id = c.cable_type_id
`;

const selectCableDetailsQuery = `
  SELECT
    c.id,
    c.project_id,
    c.cable_id,
    c.revision,
    c.mto,
    c.tag,
    c.cable_type_id,
    c.from_location,
    c.to_location,
    c.routing,
    c.remarks,
    c.delivery,
    c.design_length,
    c.install_length,
    c.pull_date,
    c.connected_from,
    c.connected_to,
    c.tested,
    c.materials_initialized,
    c.materials_customized,
    c.change_log,
    c.created_at,
    c.updated_at,
    ct.name AS type_name,
    ct.purpose AS type_purpose,
    ct.material AS type_material,
    ct.description AS type_description,
    ct.manufacturer AS type_manufacturer,
    ct.part_no AS type_part_no,
    ct.remarks AS type_remarks,
    ct.diameter_mm AS type_diameter_mm,
    ct.weight_kg_per_m AS type_weight_kg_per_m
  FROM cables c
  JOIN cable_types ct ON ct.id = c.cable_type_id
`;

const selectCableVersionSourceQuery = `
  SELECT
    c.id,
    c.cable_id,
    c.revision,
    c.mto,
    c.tag,
    c.cable_type_id,
    c.from_location,
    c.to_location,
    c.routing,
    c.remarks,
    c.delivery,
    c.design_length,
    c.install_length,
    c.pull_date,
    c.connected_from,
    c.connected_to,
    c.tested,
    ct.name AS type_name
  FROM cables c
  JOIN cable_types ct ON ct.id = c.cable_type_id
`;

const selectCableTypeDefaultMaterialsQuery = `
  SELECT
    id,
    cable_type_id,
    name,
    quantity,
    unit,
    remarks,
    source_kind,
    source_master_material_id,
    source_standard_material_assignment_ids,
    created_at,
    updated_at
  FROM cable_type_default_materials
`;

const selectCableMaterialsQuery = `
  SELECT
    id,
    cable_id,
    name,
    quantity,
    unit,
    remarks,
    source,
    cable_type_default_material_id,
    created_at,
    updated_at
  FROM cable_materials
`;

const selectMaterialCableTypeDetailsQuery = `
  SELECT
    id,
    name,
    purpose,
    material,
    description,
    manufacturer,
    part_no,
    remarks,
    diameter_mm,
    weight_kg_per_m,
    unit_price,
    minimum_order_quantity,
    order_measurement,
    packaging,
    source,
    created_at,
    updated_at
  FROM material_cable_types
`;

const selectMaterialCableInstallationMaterialsQuery = `
  SELECT
    type,
    order_measurement
  FROM material_cable_installation_materials
`;

const selectMaterialCableInstallationMaterialDetailsQuery = `
  SELECT
    id,
    type,
    purpose,
    material,
    description,
    manufacturer,
    part_no,
    dimension_mm,
    weight_kg,
    unit_price,
    minimum_order_quantity,
    order_measurement,
    packaging,
    source,
    created_at,
    updated_at
  FROM material_cable_installation_materials
`;

type Queryable = Pick<PoolClient, 'query'>;

type ExcelExportCellValue = string | number | Date;

const EXCEL_BUILT_IN_NUMBER_FORMAT = '0';

const buildCableListExportRow = (row: CableWithTypeRow, autoLength: AutoLengthView = emptyAutoLengthView()): ExcelExportCellValue[] => [
  row.cable_id ?? '',
  row.revision ?? '',
  row.mto ?? '',
  row.tag ?? '',
  row.type_name ?? '',
  row.type_purpose ?? '',
  row.type_diameter_mm !== null && row.type_diameter_mm !== '' ? Number(row.type_diameter_mm) : '',
  row.type_weight_kg_per_m !== null && row.type_weight_kg_per_m !== ''
    ? Number(row.type_weight_kg_per_m)
    : '',
  row.from_location ?? '',
  row.to_location ?? '',
  row.delivery ?? '',
  row.routing ?? '',
  autoLength.autoCalculatedLength ?? '',
  row.design_length !== null && row.design_length !== '' ? Number(row.design_length) : '',
  row.install_length !== null && row.install_length !== '' ? Number(row.install_length) : '',
  ...[row.pull_date, row.connected_from, row.connected_to, row.tested].map(value => value instanceof Date
    ? new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()))
    : value ? new Date(`${value.slice(0,10)}T00:00:00.000Z`) : ''),
  row.remarks ?? '',
];

const formatCableVersionUserLabel = (version: PublicCableVersion): string => {
  const rawName = version.changedBy
    ? [version.changedBy.firstName, version.changedBy.lastName].filter(Boolean).join(' ').trim()
    : '';

  return rawName || version.changedBy?.email || '-';
};

const formatCableVersionChangeLabel = (version: PublicCableVersion): string => {
  const changeLabel = version.changeType === 'create' ? 'Created' : 'Updated';
  const sourceLabel = version.changeSource === 'import' ? 'import' : version.changeSource === 'pathfinder' ? 'PathFinder apply' : 'manual save';

  return `${changeLabel} via ${sourceLabel}`;
};

const formatCableVersionValue = (value: string | number | null): string =>
  value === null || value === '' ? '-' : String(value);

const diffCableVersions = (
  current: PublicCableVersion,
  previous: PublicCableVersion | null,
): Array<{ label: string; previousValue: string; nextValue: string }> => {
  if (!previous) {
    return [];
  }

  const fields: Array<{
    label: string;
    currentValue: string | number | null;
    previousValue: string | number | null;
  }> = [
    {
      label: 'Cable ID',
      currentValue: current.cableId,
      previousValue: previous.cableId,
    },
    {
      label: 'Revision',
      currentValue: current.revision,
      previousValue: previous.revision,
    },
    {
      label: 'MTO',
      currentValue: current.mto,
      previousValue: previous.mto,
    },
    {
      label: 'Tag',
      currentValue: current.tag,
      previousValue: previous.tag,
    },
    {
      label: 'Type',
      currentValue: current.typeName,
      previousValue: previous.typeName,
    },
    {
      label: 'From location',
      currentValue: current.fromLocation,
      previousValue: previous.fromLocation,
    },
    {
      label: 'To location',
      currentValue: current.toLocation,
      previousValue: previous.toLocation,
    },
    {
      label: 'Remarks', currentValue: current.remarks ?? null, previousValue: previous.remarks ?? null,
    },
    {
      label: 'Routing',
      currentValue: current.routing,
      previousValue: previous.routing,
    },
    {
      label: 'Delivery',
      currentValue: current.delivery,
      previousValue: previous.delivery,
    },
    {
      label: 'Design length [m]',
      currentValue: current.designLength,
      previousValue: previous.designLength,
    },
    {
      label: 'Install length [m]',
      currentValue: current.installLength,
      previousValue: previous.installLength,
    },
    {
      label: 'Pull date',
      currentValue: current.pullDate,
      previousValue: previous.pullDate,
    },
    {
      label: 'Connected from',
      currentValue: current.connectedFrom,
      previousValue: previous.connectedFrom,
    },
    {
      label: 'Connected to',
      currentValue: current.connectedTo,
      previousValue: previous.connectedTo,
    },
    {
      label: 'Tested',
      currentValue: current.tested,
      previousValue: previous.tested,
    },
  ];

  return fields
    .filter(
      (field) =>
        formatCableVersionValue(field.currentValue) !==
        formatCableVersionValue(field.previousValue),
    )
    .map((field) => ({
      label: field.label,
      previousValue: formatCableVersionValue(field.previousValue),
      nextValue: formatCableVersionValue(field.currentValue),
    }));
};

const formatCableVersionFieldChanges = (
  current: PublicCableVersion,
  previous: PublicCableVersion | null,
): string => {
  if (!previous) {
    return 'Initial snapshot';
  }

  const changes = diffCableVersions(current, previous);

  if (changes.length === 0) {
    return 'No tracked field changes';
  }

  return changes
    .map((change) => `${change.label}: ${change.previousValue} to ${change.nextValue}`)
    .join('\n');
};

const formatDateTimeCell = (value: string): Date | string => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed;
};

type MaterialCableInstallationMaterialMatchRow = {
  type: string;
  order_measurement: MaterialCableInstallationMaterialRow['order_measurement'];
};

type CableDetailsRow = CableWithTypeRow & {
  change_log?: ProjectChangeLogEntry[];
  materials_initialized: boolean;
  materials_customized: boolean;
};

type CableVersionSourceRow = Pick<
  CableRow,
  | 'id'
  | 'cable_id'
  | 'revision'
  | 'mto'
  | 'tag'
  | 'cable_type_id'
  | 'from_location'
  | 'to_location'
  | 'routing'
  | 'delivery'
  | 'design_length'
  | 'install_length'
  | 'pull_date'
  | 'connected_from'
  | 'connected_to'
  | 'tested'
  | 'remarks'
> & {
  type_name: string;
};

type CableVersionSnapshot = {
  cableId: number;
  revision: string | null;
  mto: CableMtoValue | null;
  tag: string | null;
  cableTypeId: string;
  typeName: string;
  fromLocation: string | null;
  toLocation: string | null;
  remarks?: string | null;
  routing: string | null;
  delivery: string | null;
  designLength: number | null;
  installLength: number | null;
  pullDate: string | null;
  connectedFrom: string | null;
  connectedTo: string | null;
  tested: string | null;
};

type CableReportFilterCriteria =
  | 'all'
  | 'tag'
  | 'typeName'
  | 'fromLocation'
  | 'toLocation'
  | 'routing'
  | 'delivery';

type CableReportMaterialSummary = {
  name: string;
  unit: string;
  totalQuantity: number;
  cableCount: number;
  missingDesignLengthCount: number;
};

type CableReportCableTypeSummary = {
  cableTypeId: string;
  typeName: string;
  cableCount: number;
  totalDesignLength: number;
  materials: CableReportMaterialSummary[];
};

type CableReportSummaryCore = {
  cableCount: number;
  cableTypeCount: number;
  totalDesignLength: number;
  omittedMaterialCount: number;
  missingDesignLengthMaterialCount: number;
  cableTypeSummaries: CableReportCableTypeSummary[];
};

type CableReportDeliverySummary = CableReportSummaryCore & {
  delivery: string | null;
  deliveryName: string;
};

type CableReportSummary = CableReportSummaryCore & {
  deliverySummaries: CableReportDeliverySummary[];
};

type CableMaterialSyncSummary = {
  added: number;
  updated: number;
  removed: number;
  hasChanges: boolean;
};

type SyncCableMaterialsResult = {
  cableMaterials: CableMaterialRow[];
  cableTypeDefaultMaterials: CableTypeDefaultMaterialRow[];
  summary: CableMaterialSyncSummary;
};

const CABLE_MATERIAL_SOURCE_DEFAULT = 'default' as const;
const CABLE_MATERIAL_SOURCE_MANUAL = 'manual' as const;
const CABLE_REPORT_NO_DELIVERY_LABEL = 'No delivery';

const VALID_CABLE_REPORT_FILTER_CRITERIA = new Set<CableReportFilterCriteria>([
  'all',
  'tag',
  'typeName',
  'fromLocation',
  'toLocation',
  'routing',
  'delivery',
]);

const normalizeCableReportFilterCriteria = (
  value: string | undefined,
): CableReportFilterCriteria =>
  value && VALID_CABLE_REPORT_FILTER_CRITERIA.has(value as CableReportFilterCriteria)
    ? (value as CableReportFilterCriteria)
    : 'all';

const createMaterialCableInstallationMaterialNotFoundPayload = (name: string) => ({
  fieldErrors: {
    name: [`Cable installation material "${name}" was not found in materials.`],
  },
});

const findProjectCableById = async (
  queryable: Queryable,
  projectId: string,
  cableId: string,
  lockForUpdate = false,
): Promise<CableDetailsRow | null> => {
  const result = await queryable.query<CableDetailsRow>(
    `
      ${selectCableDetailsQuery}
      WHERE c.project_id = $1
        AND c.id = $2
      LIMIT 1
      ${lockForUpdate ? 'FOR UPDATE OF c' : ''};
    `,
    [projectId, cableId],
  );

  return result.rows[0] ?? null;
};

const findProjectCableVersionSourceById = async (
  queryable: Queryable,
  projectId: string,
  cableId: string,
  lockForUpdate = false,
): Promise<CableVersionSourceRow | null> => {
  const result = await queryable.query<CableVersionSourceRow>(
    `
      ${selectCableVersionSourceQuery}
      WHERE c.project_id = $1
        AND c.id = $2
      LIMIT 1
      ${lockForUpdate ? 'FOR UPDATE OF c' : ''};
    `,
    [projectId, cableId],
  );

  return result.rows[0] ?? null;
};

const buildCableVersionSnapshot = (cable: CableVersionSourceRow): CableVersionSnapshot => ({
  cableId: cable.cable_id,
  revision: normalizeOptionalString(cable.revision ?? null),
  mto: normalizeCableMtoValue(cable.mto ?? null),
  tag: normalizeOptionalString(cable.tag ?? null),
  cableTypeId: cable.cable_type_id,
  typeName: cable.type_name,
  fromLocation: normalizeOptionalString(cable.from_location ?? null),
  toLocation: normalizeOptionalString(cable.to_location ?? null),
  remarks: cable.remarks ?? null,
  routing: normalizeOptionalString(cable.routing ?? null),
  delivery: normalizeOptionalString(cable.delivery ?? null),
  designLength: parseInstallLength(cable.design_length),
  installLength: parseInstallLength(cable.install_length),
  pullDate: normalizeDateForComparison(cable.pull_date),
  connectedFrom: normalizeDateForComparison(cable.connected_from),
  connectedTo: normalizeDateForComparison(cable.connected_to),
  tested: normalizeDateForComparison(cable.tested),
});

const buildCableUpdateAssignments = (
  current: CableVersionSnapshot,
  next: CableVersionSnapshot,
): {
  assignments: string[];
  values: Array<string | number | null>;
} => {
  if (current.routing !== next.routing) next.remarks = clearRouteObstacleRemarks(next.remarks) ?? null;
  const assignments: string[] = [];
  const values: Array<string | number | null> = [];
  let parameterIndex = 1;

  const pushAssignment = (column: string, value: string | number | null): void => {
    assignments.push(`${column} = $${parameterIndex}`);
    values.push(value);
    parameterIndex += 1;
  };

  if (current.cableId !== next.cableId) {
    pushAssignment('cable_id', next.cableId);
  }

  if (current.revision !== next.revision) {
    pushAssignment('revision', next.revision);
  }

  if (current.mto !== next.mto) {
    pushAssignment('mto', next.mto);
  }

  if (current.tag !== next.tag) {
    pushAssignment('tag', next.tag);
  }

  if (current.cableTypeId !== next.cableTypeId) {
    pushAssignment('cable_type_id', next.cableTypeId);
  }

  if (current.fromLocation !== next.fromLocation) {
    pushAssignment('from_location', next.fromLocation);
  }

  if (current.toLocation !== next.toLocation) {
    pushAssignment('to_location', next.toLocation);
  }

  if ((current.remarks ?? null) !== (next.remarks ?? null)) pushAssignment('remarks', next.remarks ?? null);

  if (current.routing !== next.routing) {
    pushAssignment('routing', next.routing);
  }

  if (current.delivery !== next.delivery) {
    pushAssignment('delivery', next.delivery);
  }

  if (current.designLength !== next.designLength) {
    pushAssignment('design_length', next.designLength);
  }

  if (current.installLength !== next.installLength) {
    pushAssignment('install_length', next.installLength);
  }

  if (current.pullDate !== next.pullDate) {
    pushAssignment('pull_date', next.pullDate);
  }

  if (current.connectedFrom !== next.connectedFrom) {
    pushAssignment('connected_from', next.connectedFrom);
  }

  if (current.connectedTo !== next.connectedTo) {
    pushAssignment('connected_to', next.connectedTo);
  }

  if (current.tested !== next.tested) {
    pushAssignment('tested', next.tested);
  }

  return { assignments, values };
};

const insertCableVersion = async (
  queryable: Queryable,
  options: {
    cableRecordId: string;
    snapshot: CableVersionSnapshot;
    changeType: CableVersionChangeType;
    changeSource: CableVersionChangeSource;
    changedBy: string | null;
  },
): Promise<void> => {
  const versionResult = await queryable.query<{ version: number }>(
    `
      SELECT COALESCE(MAX(version_number), 0) AS version
      FROM cable_versions
      WHERE cable_id = $1;
    `,
    [options.cableRecordId],
  );

  const nextVersionNumber = Number(versionResult.rows[0]?.version ?? 0) + 1;

  await queryable.query(
    `
      INSERT INTO cable_versions (
        id,
        cable_id,
        version_number,
        change_type,
        change_source,
        cable_number,
        revision,
        mto,
        tag,
        cable_type_id,
        cable_type_name,
        from_location,
        to_location,
        routing,
        delivery,
        design_length,
        install_length,
        pull_date,
        connected_from,
        connected_to,
        tested,
        changed_by,
        changed_by_snapshot,
        remarks
      )
      VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22,
        (SELECT jsonb_build_object(
          'id', id, 'firstName', first_name, 'lastName', last_name, 'email', email
        ) FROM users WHERE id = $22), $23
      );
    `,
    [
      randomUUID(),
      options.cableRecordId,
      nextVersionNumber,
      options.changeType,
      options.changeSource,
      options.snapshot.cableId,
      options.snapshot.revision,
      options.snapshot.mto,
      options.snapshot.tag,
      options.snapshot.cableTypeId,
      options.snapshot.typeName,
      options.snapshot.fromLocation,
      options.snapshot.toLocation,
      options.snapshot.routing,
      options.snapshot.delivery,
      options.snapshot.designLength,
      options.snapshot.installLength,
      options.snapshot.pullDate,
      options.snapshot.connectedFrom,
      options.snapshot.connectedTo,
      options.snapshot.tested,
      options.changedBy,
      options.snapshot.remarks ?? null,
    ],
  );
};

const listCableTypeDefaultMaterials = async (
  queryable: Queryable,
  cableTypeId: string,
): Promise<CableTypeDefaultMaterialRow[]> => {
  const result = await queryable.query<CableTypeDefaultMaterialRow>(
    `
      ${selectCableTypeDefaultMaterialsQuery}
      WHERE cable_type_id = $1
      ORDER BY LOWER(name) ASC, created_at ASC;
    `,
    [cableTypeId],
  );

  return result.rows;
};

const listCableMaterials = async (
  queryable: Queryable,
  cableId: string,
): Promise<CableMaterialRow[]> => {
  const result = await queryable.query<CableMaterialRow>(
    `
      ${selectCableMaterialsQuery}
      WHERE cable_id = $1
      ORDER BY LOWER(name) ASC, created_at ASC;
    `,
    [cableId],
  );

  return result.rows;
};

const listCableVersionsByCableRecordIds = async (
  queryable: Queryable,
  cableRecordIds: string[],
): Promise<Map<string, PublicCableVersion[]>> => {
  const versionsByCableRecordId = new Map<string, PublicCableVersion[]>();

  if (cableRecordIds.length === 0) {
    return versionsByCableRecordId;
  }

  const result = await queryable.query<CableVersionRow>(
    `
      SELECT
        v.id,
        v.cable_id,
        v.version_number,
        v.change_type,
        v.change_source,
        v.cable_number,
        v.revision,
        v.mto,
        v.tag,
        v.cable_type_id,
        v.cable_type_name,
        v.from_location,
        v.to_location,
        v.routing,
        v.remarks,
        v.delivery,
        v.design_length,
        v.install_length,
        v.pull_date,
        v.connected_from,
        v.connected_to,
        v.tested,
        v.changed_by,
        v.changed_by_snapshot,
        v.created_at,
        u.first_name AS changed_by_first_name,
        u.last_name AS changed_by_last_name,
        u.email AS changed_by_email
      FROM cable_versions v
      LEFT JOIN users u ON u.id = v.changed_by
      WHERE v.cable_id = ANY($1::uuid[])
      ORDER BY v.cable_id ASC, v.version_number DESC;
    `,
    [cableRecordIds],
  );

  for (const row of result.rows) {
    const version = mapCableVersionRow(row);
    const versions = versionsByCableRecordId.get(version.cableRecordId) ?? [];
    versions.push(version);
    versionsByCableRecordId.set(version.cableRecordId, versions);
  }

  return versionsByCableRecordId;
};

const findMaterialCableTypeDetailsByName = async (
  queryable: Queryable,
  name: string,
): Promise<MaterialCableTypeRow | null> => {
  const result = await queryable.query<MaterialCableTypeRow>(
    `
      ${selectMaterialCableTypeDetailsQuery}
      ORDER BY created_at ASC;
    `,
  );

  return findNamedCatalogMatch(buildNamedCatalogLookup<MaterialCableTypeRow>(result.rows), name);
};

const listMaterialCableTypeDetailsByNames = async (
  queryable: Queryable,
  names: string[],
): Promise<Map<string, MaterialCableTypeRow>> => {
  const normalizedNames = Array.from(
    new Set(
      names.map((name) => normalizeComparableCableTypeName(name)).filter((name) => name !== ''),
    ),
  );

  const detailsByName = new Map<string, MaterialCableTypeRow>();

  if (normalizedNames.length === 0) {
    return detailsByName;
  }

  const result = await queryable.query<MaterialCableTypeRow>(
    `
      ${selectMaterialCableTypeDetailsQuery}
      ORDER BY created_at ASC;
    `,
  );

  const materialCableTypeLookup = buildNamedCatalogLookup<MaterialCableTypeRow>(result.rows);

  for (const name of names) {
    const normalizedName = normalizeComparableCableTypeName(name);

    if (normalizedName === '' || detailsByName.has(normalizedName)) {
      continue;
    }

    const matchedDetails = findNamedCatalogMatch(materialCableTypeLookup, name);

    if (matchedDetails) {
      detailsByName.set(normalizedName, matchedDetails);
    }
  }

  return detailsByName;
};

const findMaterialCableInstallationMaterialByType = async (
  queryable: Queryable,
  type: string,
): Promise<MaterialCableInstallationMaterialMatchRow | null> => {
  const result = await queryable.query<MaterialCableInstallationMaterialMatchRow>(
    `
      ${selectMaterialCableInstallationMaterialsQuery}
      WHERE lower(type) = lower($1)
      LIMIT 1;
    `,
    [type],
  );

  return result.rows[0] ?? null;
};

const listMaterialCableInstallationMaterialDetailsByTypes = async (
  queryable: Queryable,
  types: string[],
): Promise<Map<string, MaterialCableInstallationMaterialRow>> => {
  const normalizedTypes = Array.from(
    new Set(
      types
        .map((type) => type.trim().replace(/\s+/g, ' ').toLowerCase())
        .filter((type) => type !== ''),
    ),
  );

  const detailsByType = new Map<string, MaterialCableInstallationMaterialRow>();

  if (normalizedTypes.length === 0) {
    return detailsByType;
  }

  const result = await queryable.query<MaterialCableInstallationMaterialRow>(
    `
      ${selectMaterialCableInstallationMaterialDetailsQuery}
      ORDER BY created_at ASC;
    `,
  );

  const detailsByComparableType = new Map<string, MaterialCableInstallationMaterialRow>();
  const detailsByFlexibleType = new Map<string, MaterialCableInstallationMaterialRow>();

  for (const row of result.rows) {
    const comparableType = normalizeComparableCatalogName(row.type);

    if (comparableType !== '' && !detailsByComparableType.has(comparableType)) {
      detailsByComparableType.set(comparableType, row);
    }

    const flexibleType = normalizeFlexibleCatalogName(row.type);

    if (flexibleType !== '' && !detailsByFlexibleType.has(flexibleType)) {
      detailsByFlexibleType.set(flexibleType, row);
    }
  }

  for (const type of types) {
    const normalizedType = normalizeComparableCableTypeName(type);

    if (normalizedType === '' || detailsByType.has(normalizedType)) {
      continue;
    }

    const matchedDetails =
      detailsByComparableType.get(normalizedType) ??
      detailsByFlexibleType.get(normalizeFlexibleCatalogName(type));

    if (matchedDetails) {
      detailsByType.set(normalizedType, matchedDetails);
    }
  }

  return detailsByType;
};

const updateCableMaterialState = async (
  queryable: Queryable,
  cableId: string,
  options: {
    initialized: boolean;
    customized: boolean;
  },
): Promise<void> => {
  await queryable.query(
    `
      UPDATE cables
      SET
        materials_initialized = $2,
        materials_customized = $3,
        updated_at = NOW()
      WHERE id = $1;
    `,
    [cableId, options.initialized, options.customized],
  );
};

const normalizeComparableCableTypeName = (value: string): string =>
  normalizeComparableCatalogName(value);

const normalizeCableMaterialComparableText = (value: string | null | undefined): string =>
  value?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';

const buildCableMaterialComparisonKey = (
  material: Pick<
    CableTypeDefaultMaterialRow | CableMaterialRow,
    'name' | 'quantity' | 'unit' | 'remarks'
  >,
): string => {
  const quantity = parseNumericValue(material.quantity);

  return [
    normalizeCableMaterialComparableText(material.name),
    quantity === null ? '' : String(quantity),
    normalizeCableMaterialComparableText(material.unit),
    normalizeCableMaterialComparableText(material.remarks),
  ].join('||');
};

const cableMaterialMatchesDefaultMaterial = (
  cableMaterial: Pick<CableMaterialRow, 'name' | 'quantity' | 'unit' | 'remarks'>,
  defaultMaterial: Pick<CableTypeDefaultMaterialRow, 'name' | 'quantity' | 'unit' | 'remarks'>,
): boolean =>
  buildCableMaterialComparisonKey(cableMaterial) ===
  buildCableMaterialComparisonKey(defaultMaterial);

const resolveCableTypeDefaultMaterials = async (
  queryable: Queryable,
  projectId: string,
  cableTypeId: string,
  cableTypeName: string,
): Promise<CableTypeDefaultMaterialRow[]> => {
  const exactMaterials = await listCableTypeDefaultMaterials(queryable, cableTypeId);

  if (exactMaterials.length > 0) {
    return exactMaterials;
  }

  const normalizedName = normalizeComparableCableTypeName(cableTypeName);

  if (normalizedName === '') {
    return exactMaterials;
  }

  const fallbackSourceResult = await queryable.query<{ id: string }>(
    `
      SELECT ct.id
      FROM cable_types ct
      JOIN cable_type_default_materials dm ON dm.cable_type_id = ct.id
      WHERE ct.project_id = $1
        AND regexp_replace(lower(trim(ct.name)), '\s+', ' ', 'g') = $2
      GROUP BY ct.id
      ORDER BY COUNT(dm.id) DESC, ct.id ASC
      LIMIT 1;
    `,
    [projectId, normalizedName],
  );

  const fallbackSource = fallbackSourceResult.rows[0];

  if (!fallbackSource) {
    return exactMaterials;
  }

  return listCableTypeDefaultMaterials(queryable, fallbackSource.id);
};

const resetCableMaterialsToCableTypeDefaults = async (
  queryable: Queryable,
  projectId: string,
  cableId: string,
  cableTypeId: string,
  cableTypeName: string,
): Promise<void> => {
  const defaultMaterials = await resolveCableTypeDefaultMaterials(
    queryable,
    projectId,
    cableTypeId,
    cableTypeName,
  );

  await queryable.query(
    `
      DELETE FROM cable_materials
      WHERE cable_id = $1;
    `,
    [cableId],
  );

  for (const material of defaultMaterials) {
    await queryable.query(
      `
        INSERT INTO cable_materials (
          id,
          cable_id,
          name,
          quantity,
          unit,
          remarks,
          source,
          cable_type_default_material_id
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8);
      `,
      [
        randomUUID(),
        cableId,
        material.name,
        material.quantity,
        material.unit,
        material.remarks,
        CABLE_MATERIAL_SOURCE_DEFAULT,
        material.id,
      ],
    );
  }

  await updateCableMaterialState(queryable, cableId, {
    initialized: true,
    customized: false,
  });
};

const ensureCableMaterialsInitialized = async (
  queryable: Queryable,
  projectId: string,
  cableId: string,
  cableTypeId: string,
  cableTypeName: string,
  materialsInitialized: boolean,
  materialsCustomized: boolean,
): Promise<CableMaterialRow[]> => {
  const existingMaterials = await listCableMaterials(queryable, cableId);
  const shouldHydrateFromDefaults =
    !materialsInitialized || (!materialsCustomized && existingMaterials.length === 0);

  if (shouldHydrateFromDefaults) {
    await resetCableMaterialsToCableTypeDefaults(
      queryable,
      projectId,
      cableId,
      cableTypeId,
      cableTypeName,
    );

    return listCableMaterials(queryable, cableId);
  }

  return existingMaterials;
};

const syncCableMaterialsToCableTypeDefaults = async (
  queryable: Queryable,
  projectId: string,
  cableId: string,
  cableTypeId: string,
  cableTypeName: string,
  existingMaterials: CableMaterialRow[],
  materialsCustomized: boolean,
): Promise<SyncCableMaterialsResult> => {
  const cableTypeDefaultMaterials = await resolveCableTypeDefaultMaterials(
    queryable,
    projectId,
    cableTypeId,
    cableTypeName,
  );

  const summary: CableMaterialSyncSummary = {
    added: 0,
    updated: 0,
    removed: 0,
    hasChanges: false,
  };

  const explicitManualMaterials: CableMaterialRow[] = [];
  const explicitDefaultMaterials: CableMaterialRow[] = [];
  const unlinkedDefaultMaterials: CableMaterialRow[] = [];
  const legacyMaterials: CableMaterialRow[] = [];

  for (const material of existingMaterials) {
    if (material.source === CABLE_MATERIAL_SOURCE_MANUAL) {
      explicitManualMaterials.push(material);
      continue;
    }

    if (material.source === CABLE_MATERIAL_SOURCE_DEFAULT) {
      if (material.cable_type_default_material_id) {
        explicitDefaultMaterials.push(material);
      } else {
        unlinkedDefaultMaterials.push(material);
      }
      continue;
    }

    legacyMaterials.push(material);
  }

  const hasExplicitTracking =
    explicitManualMaterials.length > 0 ||
    explicitDefaultMaterials.length > 0 ||
    unlinkedDefaultMaterials.length > 0;

  if (!hasExplicitTracking && legacyMaterials.length > 0 && !materialsCustomized) {
    summary.removed = legacyMaterials.length;
    await resetCableMaterialsToCableTypeDefaults(
      queryable,
      projectId,
      cableId,
      cableTypeId,
      cableTypeName,
    );

    const cableMaterials = await listCableMaterials(queryable, cableId);
    summary.added = cableMaterials.length;
    summary.hasChanges = summary.added > 0 || summary.removed > 0;

    return {
      cableMaterials,
      cableTypeDefaultMaterials,
      summary,
    };
  }

  const explicitDefaultMaterialsById = new Map<string, CableMaterialRow[]>();

  for (const material of explicitDefaultMaterials) {
    const defaultMaterialId = material.cable_type_default_material_id;

    if (!defaultMaterialId) {
      continue;
    }

    const existing = explicitDefaultMaterialsById.get(defaultMaterialId);

    if (existing) {
      existing.push(material);
      continue;
    }

    explicitDefaultMaterialsById.set(defaultMaterialId, [material]);
  }

  const signatureCandidateMaterials = new Map<string, CableMaterialRow[]>();

  for (const material of [...unlinkedDefaultMaterials, ...legacyMaterials]) {
    const key = buildCableMaterialComparisonKey(material);
    const existing = signatureCandidateMaterials.get(key);

    if (existing) {
      existing.push(material);
      continue;
    }

    signatureCandidateMaterials.set(key, [material]);
  }

  const usedMaterialIds = new Set<string>();

  for (const defaultMaterial of cableTypeDefaultMaterials) {
    const linkedMaterials = explicitDefaultMaterialsById.get(defaultMaterial.id);
    let materialToUse = linkedMaterials?.shift();

    if (!materialToUse) {
      const candidateMaterials = signatureCandidateMaterials.get(
        buildCableMaterialComparisonKey(defaultMaterial),
      );

      while (candidateMaterials && candidateMaterials.length > 0) {
        const candidate = candidateMaterials.shift();

        if (!candidate || usedMaterialIds.has(candidate.id)) {
          continue;
        }

        materialToUse = candidate;
        break;
      }
    }

    if (!materialToUse) {
      await queryable.query(
        `
          INSERT INTO cable_materials (
            id,
            cable_id,
            name,
            quantity,
            unit,
            remarks,
            source,
            cable_type_default_material_id
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8);
        `,
        [
          randomUUID(),
          cableId,
          defaultMaterial.name,
          defaultMaterial.quantity,
          defaultMaterial.unit,
          defaultMaterial.remarks,
          CABLE_MATERIAL_SOURCE_DEFAULT,
          defaultMaterial.id,
        ],
      );
      summary.added += 1;
      continue;
    }

    usedMaterialIds.add(materialToUse.id);

    const needsAlignment =
      !cableMaterialMatchesDefaultMaterial(materialToUse, defaultMaterial) ||
      materialToUse.source !== CABLE_MATERIAL_SOURCE_DEFAULT ||
      materialToUse.cable_type_default_material_id !== defaultMaterial.id;

    if (!needsAlignment) {
      continue;
    }

    await queryable.query(
      `
        UPDATE cable_materials
        SET
          name = $2,
          quantity = $3,
          unit = $4,
          remarks = $5,
          source = $6,
          cable_type_default_material_id = $7,
          updated_at = NOW()
        WHERE id = $1;
      `,
      [
        materialToUse.id,
        defaultMaterial.name,
        defaultMaterial.quantity,
        defaultMaterial.unit,
        defaultMaterial.remarks,
        CABLE_MATERIAL_SOURCE_DEFAULT,
        defaultMaterial.id,
      ],
    );

    if (!cableMaterialMatchesDefaultMaterial(materialToUse, defaultMaterial)) {
      summary.updated += 1;
    }
  }

  const defaultMaterialIdsToRemove = [...explicitDefaultMaterials, ...unlinkedDefaultMaterials]
    .filter((material) => !usedMaterialIds.has(material.id))
    .map((material) => material.id);

  if (defaultMaterialIdsToRemove.length > 0) {
    await queryable.query(
      `
        DELETE FROM cable_materials
        WHERE id = ANY($1::uuid[]);
      `,
      [defaultMaterialIdsToRemove],
    );
    summary.removed += defaultMaterialIdsToRemove.length;
  }

  const legacyMaterialIdsToMarkManual = legacyMaterials
    .filter((material) => !usedMaterialIds.has(material.id))
    .map((material) => material.id);

  if (legacyMaterialIdsToMarkManual.length > 0) {
    await queryable.query(
      `
        UPDATE cable_materials
        SET
          source = $2,
          cable_type_default_material_id = NULL,
          updated_at = NOW()
        WHERE id = ANY($1::uuid[]);
      `,
      [legacyMaterialIdsToMarkManual, CABLE_MATERIAL_SOURCE_MANUAL],
    );
  }

  await updateCableMaterialState(queryable, cableId, {
    initialized: true,
    customized: explicitManualMaterials.length + legacyMaterialIdsToMarkManual.length > 0,
  });

  const cableMaterials = await listCableMaterials(queryable, cableId);
  summary.hasChanges = summary.added > 0 || summary.updated > 0 || summary.removed > 0;

  return {
    cableMaterials,
    cableTypeDefaultMaterials,
    summary,
  };
};

const listCableMaterialsByCableIds = async (
  queryable: Queryable,
  cableIds: string[],
): Promise<Map<string, CableMaterialRow[]>> => {
  const grouped = new Map<string, CableMaterialRow[]>();

  if (cableIds.length === 0) {
    return grouped;
  }

  const result = await queryable.query<CableMaterialRow>(
    `
      ${selectCableMaterialsQuery}
      WHERE cable_id = ANY($1::uuid[])
      ORDER BY cable_id ASC, LOWER(name) ASC, created_at ASC;
    `,
    [cableIds],
  );

  for (const row of result.rows) {
    const existing = grouped.get(row.cable_id);

    if (existing) {
      existing.push(row);
      continue;
    }

    grouped.set(row.cable_id, [row]);
  }

  return grouped;
};

const roundReportQuantity = (value: number): number => Math.round(value * 1000) / 1000;

type CableReportMaterialSummaryAccumulator = {
  name: string;
  unit: string;
  totalQuantity: number;
  cableCount: number;
  missingDesignLengthCount: number;
};

type CableReportCableTypeSummaryAccumulator = {
  cableTypeId: string;
  typeName: string;
  cableCount: number;
  totalDesignLength: number;
  materials: Map<string, CableReportMaterialSummaryAccumulator>;
};

type CableReportAccumulator = {
  cableCount: number;
  totalDesignLength: number;
  omittedMaterialCount: number;
  missingDesignLengthMaterialCount: number;
  cableTypeSummaries: Map<string, CableReportCableTypeSummaryAccumulator>;
};

type CableReportDeliveryAccumulator = {
  delivery: string | null;
  deliveryName: string;
  accumulator: CableReportAccumulator;
};

const createCableReportAccumulator = (): CableReportAccumulator => ({
  cableCount: 0,
  totalDesignLength: 0,
  omittedMaterialCount: 0,
  missingDesignLengthMaterialCount: 0,
  cableTypeSummaries: new Map<string, CableReportCableTypeSummaryAccumulator>(),
});

const getCableReportDeliveryName = (delivery: string | null): string =>
  delivery ?? CABLE_REPORT_NO_DELIVERY_LABEL;

const getCableReportDeliveryKey = (delivery: string | null): string =>
  delivery ? delivery.toLowerCase() : '__no_delivery__';

const getOrCreateCableTypeReportSummary = (
  accumulator: CableReportAccumulator,
  cable: CableDetailsRow,
): CableReportCableTypeSummaryAccumulator => {
  const cableTypeKey = cable.cable_type_id;
  const existingSummary = accumulator.cableTypeSummaries.get(cableTypeKey);

  if (existingSummary) {
    return existingSummary;
  }

  const next = {
    cableTypeId: cable.cable_type_id,
    typeName: cable.type_name,
    cableCount: 0,
    totalDesignLength: 0,
    materials: new Map<string, CableReportMaterialSummaryAccumulator>(),
  };

  accumulator.cableTypeSummaries.set(cableTypeKey, next);
  return next;
};

const addCableToReportAccumulator = (
  accumulator: CableReportAccumulator,
  cable: CableDetailsRow,
  designLength: number | null,
  materials: CableMaterialRow[] | CableTypeDefaultMaterialRow[],
): void => {
  accumulator.cableCount += 1;

  const cableTypeSummary = getOrCreateCableTypeReportSummary(accumulator, cable);
  cableTypeSummary.cableCount += 1;

  if (designLength !== null) {
    cableTypeSummary.totalDesignLength += designLength;
    accumulator.totalDesignLength += designLength;
  }

  for (const material of materials) {
    const materialName = material.name?.trim();
    const unit = normalizeCableMaterialUnit(material.unit);
    const quantity = parseNumericValue(material.quantity);

    if (!materialName || !unit || quantity === null) {
      accumulator.omittedMaterialCount += 1;
      continue;
    }

    let outputUnit = unit;
    let totalQuantity = quantity;
    let missingDesignLength = false;

    if (unit === 'pcs/m') {
      outputUnit = 'pcs';

      if (designLength === null) {
        missingDesignLength = true;
        accumulator.missingDesignLengthMaterialCount += 1;
        totalQuantity = 0;
      } else {
        totalQuantity = quantity * designLength;
      }
    }

    const materialKey = `${materialName.toLowerCase()}::${outputUnit}`;
    const existingMaterialSummary = cableTypeSummary.materials.get(materialKey);
    const materialSummary =
      existingMaterialSummary ??
      (() => {
        const next = {
          name: materialName,
          unit: outputUnit,
          totalQuantity: 0,
          cableCount: 0,
          missingDesignLengthCount: 0,
        };
        cableTypeSummary.materials.set(materialKey, next);
        return next;
      })();

    materialSummary.cableCount += 1;

    if (missingDesignLength) {
      materialSummary.missingDesignLengthCount += 1;
      continue;
    }

    materialSummary.totalQuantity = roundReportQuantity(
      materialSummary.totalQuantity + totalQuantity,
    );
  }
};

const finalizeCableReportAccumulator = (
  accumulator: CableReportAccumulator,
): CableReportSummaryCore => {
  const sortedCableTypeSummaries = Array.from(accumulator.cableTypeSummaries.values())
    .sort((a, b) => a.typeName.localeCompare(b.typeName, undefined, { sensitivity: 'base' }))
    .map<CableReportCableTypeSummary>((summary) => ({
      cableTypeId: summary.cableTypeId,
      typeName: summary.typeName,
      cableCount: summary.cableCount,
      totalDesignLength: summary.totalDesignLength,
      materials: Array.from(summary.materials.values())
        .sort((a, b) => {
          const nameCompare = a.name.localeCompare(b.name, undefined, {
            sensitivity: 'base',
          });

          if (nameCompare !== 0) {
            return nameCompare;
          }

          return a.unit.localeCompare(b.unit, undefined, {
            sensitivity: 'base',
          });
        })
        .map((material) => ({
          name: material.name,
          unit: material.unit,
          totalQuantity: roundReportQuantity(material.totalQuantity),
          cableCount: material.cableCount,
          missingDesignLengthCount: material.missingDesignLengthCount,
        })),
    }));

  return {
    cableCount: accumulator.cableCount,
    cableTypeCount: sortedCableTypeSummaries.length,
    totalDesignLength: accumulator.totalDesignLength,
    omittedMaterialCount: accumulator.omittedMaterialCount,
    missingDesignLengthMaterialCount: accumulator.missingDesignLengthMaterialCount,
    cableTypeSummaries: sortedCableTypeSummaries,
  };
};

const buildCableReportSummary = async (
  queryable: Queryable,
  projectId: string,
  cables: CableDetailsRow[],
): Promise<CableReportSummary> => {
  const cableMaterialsByCableId = await listCableMaterialsByCableIds(
    queryable,
    cables.map((cable) => cable.id),
  );

  const defaultMaterialsCache = new Map<string, Promise<CableTypeDefaultMaterialRow[]>>();
  const totalAccumulator = createCableReportAccumulator();
  const deliveryAccumulators = new Map<string, CableReportDeliveryAccumulator>();

  const getDefaultMaterials = (cable: CableDetailsRow): Promise<CableTypeDefaultMaterialRow[]> => {
    const cacheKey = `${cable.cable_type_id}:${normalizeComparableCableTypeName(cable.type_name)}`;
    const cached = defaultMaterialsCache.get(cacheKey);

    if (cached) {
      return cached;
    }

    const next = resolveCableTypeDefaultMaterials(
      queryable,
      projectId,
      cable.cable_type_id,
      cable.type_name,
    );
    defaultMaterialsCache.set(cacheKey, next);
    return next;
  };

  for (const cable of cables) {
    const designLength = parseInstallLength(cable.design_length);

    const existingMaterials = cableMaterialsByCableId.get(cable.id) ?? [];
    const shouldUseDefaultMaterials =
      !cable.materials_initialized ||
      (!cable.materials_customized && existingMaterials.length === 0);
    const materials = shouldUseDefaultMaterials
      ? await getDefaultMaterials(cable)
      : existingMaterials;

    addCableToReportAccumulator(totalAccumulator, cable, designLength, materials);

    const delivery = normalizeOptionalString(cable.delivery ?? null);
    const deliveryKey = getCableReportDeliveryKey(delivery);
    const deliverySummary =
      deliveryAccumulators.get(deliveryKey) ??
      (() => {
        const next = {
          delivery,
          deliveryName: getCableReportDeliveryName(delivery),
          accumulator: createCableReportAccumulator(),
        };
        deliveryAccumulators.set(deliveryKey, next);
        return next;
      })();

    addCableToReportAccumulator(deliverySummary.accumulator, cable, designLength, materials);
  }

  const totalSummary = finalizeCableReportAccumulator(totalAccumulator);
  const deliverySummaries = Array.from(deliveryAccumulators.values())
    .sort((a, b) => {
      if (a.delivery === null && b.delivery !== null) {
        return 1;
      }

      if (a.delivery !== null && b.delivery === null) {
        return -1;
      }

      return a.deliveryName.localeCompare(b.deliveryName, undefined, { sensitivity: 'base' });
    })
    .map<CableReportDeliverySummary>((deliverySummary) => ({
      delivery: deliverySummary.delivery,
      deliveryName: deliverySummary.deliveryName,
      ...finalizeCableReportAccumulator(deliverySummary.accumulator),
    }));

  return {
    ...totalSummary,
    deliverySummaries,
  };
};

const buildCableReportMaterialTotals = (
  summary: CableReportSummaryCore,
): Array<{
  name: string;
  unit: string;
  totalQuantity: number;
  cableCount: number;
  note: string;
}> => {
  const grouped = new Map<
    string,
    {
      name: string;
      unit: string;
      totalQuantity: number;
      cableCount: number;
      missingDesignLengthCount: number;
    }
  >();

  for (const cableTypeSummary of summary.cableTypeSummaries) {
    for (const material of cableTypeSummary.materials) {
      const key = `${material.name.toLowerCase()}::${material.unit}`;
      const existing = grouped.get(key);

      if (existing) {
        existing.totalQuantity += material.totalQuantity;
        existing.cableCount += material.cableCount;
        existing.missingDesignLengthCount += material.missingDesignLengthCount;
        continue;
      }

      grouped.set(key, {
        name: material.name,
        unit: material.unit,
        totalQuantity: material.totalQuantity,
        cableCount: material.cableCount,
        missingDesignLengthCount: material.missingDesignLengthCount,
      });
    }
  }

  return Array.from(grouped.values())
    .map((material) => ({
      name: material.name,
      unit: material.unit,
      totalQuantity: roundReportQuantity(material.totalQuantity),
      cableCount: material.cableCount,
      note:
        material.missingDesignLengthCount > 0
          ? `Skipped ${material.missingDesignLengthCount} cable${
              material.missingDesignLengthCount === 1 ? '' : 's'
            } without design length`
          : '',
    }))
    .sort((a, b) => {
      const nameCompare = a.name.localeCompare(b.name, undefined, {
        sensitivity: 'base',
      });

      if (nameCompare !== 0) {
        return nameCompare;
      }

      return a.unit.localeCompare(b.unit, undefined, {
        sensitivity: 'base',
      });
    });
};

type CableReportMaterialTotal = ReturnType<typeof buildCableReportMaterialTotals>[number];

const createExcelTableName = (
  rawName: string,
  usedNames: Set<string>,
  fallbackName: string,
): string => {
  const sanitized = rawName
    .trim()
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  let baseName = sanitized || fallbackName;

  if (!/^[A-Za-z_]/.test(baseName)) {
    baseName = `T_${baseName}`;
  }

  if (/^[A-Za-z]{1,3}\d{1,7}$/.test(baseName)) {
    baseName = `T_${baseName}`;
  }

  baseName = baseName.slice(0, 255);

  let tableName = baseName;
  let suffix = 2;

  while (usedNames.has(tableName.toLowerCase())) {
    const suffixText = `_${suffix}`;
    tableName = `${baseName.slice(0, 255 - suffixText.length)}${suffixText}`;
    suffix += 1;
  }

  usedNames.add(tableName.toLowerCase());
  return tableName;
};

const buildCableTypeReportRows = (
  cableTypeSummaries: CableReportCableTypeSummary[],
  cableTypeMetadataById: Map<string, CableDetailsRow>,
  materialCableTypeDetailsByName: Map<string, MaterialCableTypeRow>,
): Array<Array<string | number>> =>
  cableTypeSummaries.map((cableTypeSummary) => {
    const metadata = cableTypeMetadataById.get(cableTypeSummary.cableTypeId);
    const materialDetails = metadata
      ? materialCableTypeDetailsByName.get(
          normalizeComparableCableTypeName(metadata.type_name ?? ''),
        )
      : null;

    return [
      cableTypeSummary.typeName,
      pickFirstNonEmptyString(metadata?.type_purpose, materialDetails?.purpose),
      metadata?.type_diameter_mm !== null &&
      metadata?.type_diameter_mm !== undefined &&
      metadata.type_diameter_mm !== ''
        ? Number(metadata.type_diameter_mm)
        : materialDetails?.diameter_mm !== null &&
            materialDetails?.diameter_mm !== undefined &&
            materialDetails.diameter_mm !== ''
          ? Number(materialDetails.diameter_mm)
          : '',
      pickFirstNonEmptyString(metadata?.type_material, materialDetails?.material),
      metadata?.type_weight_kg_per_m !== null &&
      metadata?.type_weight_kg_per_m !== undefined &&
      metadata.type_weight_kg_per_m !== ''
        ? Number(metadata.type_weight_kg_per_m)
        : materialDetails?.weight_kg_per_m !== null &&
            materialDetails?.weight_kg_per_m !== undefined &&
            materialDetails.weight_kg_per_m !== ''
          ? Number(materialDetails.weight_kg_per_m)
          : '',
      pickFirstNonEmptyString(metadata?.type_description, materialDetails?.description),
      pickFirstNonEmptyString(metadata?.type_manufacturer, materialDetails?.manufacturer),
      pickFirstNonEmptyString(metadata?.type_part_no, materialDetails?.part_no),
      pickFirstNonEmptyString(metadata?.type_remarks, materialDetails?.remarks),
      cableTypeSummary.cableCount,
      cableTypeSummary.totalDesignLength,
    ];
  });

const buildCableMaterialReportRows = (
  materialTotals: CableReportMaterialTotal[],
  materialInstallationDetailsByType: Map<string, MaterialCableInstallationMaterialRow>,
): Array<Array<string | number>> =>
  materialTotals.map((material) => {
    const metadata = materialInstallationDetailsByType.get(
      normalizeComparableCableTypeName(material.name),
    );

    return [
      pickFirstNonEmptyString(metadata?.type, material.name),
      pickFirstNonEmptyString(metadata?.purpose),
      pickFirstNonEmptyString(metadata?.material),
      pickFirstNonEmptyString(metadata?.description),
      pickFirstNonEmptyString(metadata?.manufacturer),
      pickFirstNonEmptyString(metadata?.part_no),
      material.totalQuantity,
      material.unit,
      material.cableCount,
    ];
  });

/** Read-only scalar projection under the existing ordinary cable authorization.
 * A projection outage must not hide the cable list or invent a calculated value.
 */
const readCableAutoLengthViews = async (projectId: string, rows: CableWithTypeRow[]): Promise<Map<string, AutoLengthView>> => {
  if (!rows.length) return new Map();
  try {
    return await readAutoLengths(pool, projectId, [...new Set(rows.map(row => row.id))]);
  } catch {
    console.error('Read Path Finder auto lengths failed.');
    return new Map(rows.map(row => [row.id, { ...emptyAutoLengthView(), autoLengthStatus: 'unavailable' as const }]));
  }
};
const mapCableRowsWithAutoLength = async (projectId: string, rows: CableWithTypeRow[]): Promise<PublicCableWithAutoLength[]> => {
  const views = await readCableAutoLengthViews(projectId, rows);
  let routingViews = new Map();
  try { routingViews = await readCableRoutingViews(pool, projectId, rows.map(row => row.id)); } catch { /* Retain ordinary cable visibility if a derived projection is unavailable. */ }
  return rows.map(row => ({ ...mapCableRow(row), ...autoLengthViewSchema.parse(views.get(row.id) ?? emptyAutoLengthView()), ...(routingViews.get(row.id) ?? {}) }));
};

const cablesRouter = Router({ mergeParams: true });

cablesRouter.get('/', async (req: Request, res: Response): Promise<void> => {
  const { projectId } = req.params;

  if (!projectId) {
    res.status(400).json({ error: 'Project ID is required' });
    return;
  }

  let selectedIds: string[] | undefined;
  if (req.query.ids !== undefined) {
    const raw = req.query.ids;
    const values = typeof raw === 'string' && raw.length <= 3699 ? raw.split(',') : [];
    if (values.length < 1 || values.length > 100 || values.some(value => !policyUuidSchema.safeParse(value).success)) {
      res.status(400).json({ error: 'ids must contain 1 to 100 unique cable UUIDs' });
      return;
    }
    selectedIds = values.map(value => value.toLowerCase());
    if (new Set(selectedIds).size !== selectedIds.length) {
      res.status(400).json({ error: 'ids must contain 1 to 100 unique cable UUIDs' });
      return;
    }
  }

  try {
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const result = await pool.query<CableWithTypeRow>(
      `
        ${selectCablesQuery}
        WHERE c.project_id = $1
        ${selectedIds ? 'AND c.id = ANY($2::uuid[])' : ''}
        ORDER BY LOWER(COALESCE(c.tag, c.cable_id::text)) ASC,
          c.cable_id ASC;
      `,
      selectedIds ? [projectId, selectedIds] : [projectId],
    );

    res.json({ cables: await mapCableRowsWithAutoLength(projectId, result.rows) });
  } catch (error) {
    console.error('List cables error', error);
    res.status(500).json({ error: 'Failed to fetch cables' });
  }
});

cablesRouter.post('/', authenticate, async (req: Request, res: Response): Promise<void> => {
  const { projectId } = req.params;

  if (!projectId) {
    res.status(400).json({ error: 'Project ID is required' });
    return;
  }

  try {
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
  } catch (error) {
    console.error('Verify project for cable create error', error);
    res.status(500).json({ error: 'Failed to verify project' });
    return;
  }

  const parseResult = createCableSchema.safeParse(req.body);

  if (!parseResult.success) {
    res.status(400).json({ error: parseResult.error.flatten() });
    return;
  }

  const {
    cableId,
    revision,
    mto,
    tag,
    cableTypeId,
    fromLocation,
    toLocation,
    routing,
    remarks,
    delivery,
    designLength,
    installLength,
    pullDate,
    connectedFrom,
    connectedTo,
    tested,
  } = parseResult.data;

  let client: PoolClient | null = null;

  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await scopeContext(client, projectId, req.userId, 'manual');
    await client.query('SELECT id FROM projects WHERE id=$1 FOR NO KEY UPDATE', [projectId]);

    const typeResult = await client.query<CableTypeRow>(
      `
          SELECT
            id,
            project_id,
            name,
            purpose,
            diameter_mm,
            weight_kg_per_m,
            created_at,
            updated_at
          FROM cable_types
          WHERE id = $1
            AND project_id = $2;
        `,
      [cableTypeId, projectId],
    );

    const cableType = typeResult.rows[0];

    if (!cableType) {
      await client.query('ROLLBACK');
      res.status(400).json({ error: 'Cable type does not belong to the project' });
      return;
    }

    const insertedCableId = randomUUID();
    const normalizedRevision = normalizeOptionalString(revision ?? null);
    const normalizedTag = normalizeOptionalString(tag ?? null);

    const insertResult = await client.query<CableRow>(
      `
          INSERT INTO cables (
            id,
            project_id,
            cable_id,
            revision,
            mto,
            tag,
            cable_type_id,
            from_location,
            to_location,
            routing,
            delivery,
            design_length,
            install_length,
            pull_date,
            connected_from,
            connected_to,
            tested,
            remarks
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
          RETURNING
            id,
            project_id,
            cable_id,
            revision,
            mto,
            tag,
            cable_type_id,
            from_location,
            to_location,
            routing,
            delivery,
            design_length,
            install_length,
            pull_date,
            connected_from,
            connected_to,
            tested,
            remarks,
            created_at,
            updated_at;
        `,
      [
        insertedCableId,
        projectId,
        cableId,
        normalizedRevision,
        mto ?? null,
        normalizedTag,
        cableTypeId,
        normalizeOptionalString(fromLocation ?? null),
        normalizeOptionalString(toLocation ?? null),
        normalizeOptionalString(routing ?? null),
        normalizeOptionalString(delivery ?? null),
        designLength ?? null,
        installLength ?? null,
        normalizeDateValue(pullDate ?? null),
        normalizeDateValue(connectedFrom ?? null),
        normalizeDateValue(connectedTo ?? null),
        normalizeDateValue(tested ?? null),
        remarks ?? null,
      ],
    );

    const inserted = insertResult.rows[0];

    if (!inserted) {
      await client.query('ROLLBACK');
      res.status(500).json({ error: 'Failed to create cable' });
      return;
    }

    await initializeImportedCableRoutingControl(client, {projectId,cableId:inserted.id,actorId:req.userId!,after:inserted,
      protect:parseResult.data.manualRoutingProtected ?? Boolean(inserted.routing), reason:'Cable creation',
      ...(req.loginId && req.loginExpiresAt ? {principal:requestPrincipal(req)} : {})});
    await resetCableMaterialsToCableTypeDefaults(
      client,
      projectId,
      inserted.id,
      cableTypeId,
      cableType.name,
    );
    await insertCableVersion(client, {
      cableRecordId: inserted.id,
      snapshot: buildCableVersionSnapshot({
        ...inserted,
        type_name: cableType.name,
      }),
      changeType: 'create',
      changeSource: 'manual',
      changedBy: req.userId ?? null,
    });
    await client.query('COMMIT');

    const result = await pool.query<CableWithTypeRow>(
      `
          ${selectCablesQuery}
          WHERE c.id = $1;
        `,
      [inserted.id],
    );

    res.status(201).json({ cable: (await mapCableRowsWithAutoLength(projectId, result.rows))[0] });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => undefined);
    }

    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === '23505'
    ) {
      res.status(409).json({ error: 'Cable ID already exists for this project' });
      return;
    }

    console.error('Create cable error', error);
    res.status(500).json({ error: 'Failed to create cable' });
  } finally {
    client?.release();
  }
});

cablesRouter.patch(
  '/:cableId',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableId } = req.params;

    if (!projectId || !cableId) {
      res.status(400).json({ error: 'Project ID and cable ID are required' });
      return;
    }

    const parseResult = updateCableSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    const {
      cableId: newCableId,
      revision,
      mto,
      tag,
      cableTypeId,
      fromLocation,
      toLocation,
      routing,
      remarks,
      delivery,
      designLength,
      installLength,
      pullDate,
      connectedFrom,
      connectedTo,
      tested,
    } = parseResult.data;

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
    } catch (error) {
      console.error('Verify project for cable update error', error);
      res.status(500).json({ error: 'Failed to verify project' });
      return;
    }

    let client: PoolClient | null = null;

    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await scopeContext(client, projectId, req.userId, 'manual');

      await client.query('SELECT id FROM projects WHERE id=$1 FOR NO KEY UPDATE',[projectId]);
      const existingCable = await findProjectCableVersionSourceById(client, projectId, cableId,true);

      if (!existingCable) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable not found' });
        return;
      }

      let nextCableTypeId = existingCable.cable_type_id;
      let nextCableTypeName = existingCable.type_name;

      if (cableTypeId && cableTypeId !== existingCable.cable_type_id) {
        const typeResult = await client.query<Pick<CableTypeRow, 'id' | 'name'>>(
          `
            SELECT id, name
            FROM cable_types
            WHERE id = $1
              AND project_id = $2;
          `,
          [cableTypeId, projectId],
        );

        const nextCableType = typeResult.rows[0];

        if (!nextCableType) {
          await client.query('ROLLBACK');
          res.status(400).json({ error: 'Cable type does not belong to the project' });
          return;
        }

        nextCableTypeId = nextCableType.id;
        nextCableTypeName = nextCableType.name;
      }

      const currentSnapshot = buildCableVersionSnapshot(existingCable);
      const nextSnapshot: CableVersionSnapshot = {
        cableId: newCableId ?? currentSnapshot.cableId,
        revision:
          revision !== undefined ? normalizeOptionalString(revision) : currentSnapshot.revision,
        mto: mto !== undefined ? (mto ?? null) : currentSnapshot.mto,
        tag: tag !== undefined ? normalizeOptionalString(tag) : currentSnapshot.tag,
        cableTypeId: nextCableTypeId,
        typeName: nextCableTypeName,
        fromLocation:
          fromLocation !== undefined
            ? normalizeOptionalString(fromLocation)
            : currentSnapshot.fromLocation,
        toLocation:
          toLocation !== undefined
            ? normalizeOptionalString(toLocation)
            : currentSnapshot.toLocation,
        remarks: remarks !== undefined ? remarks : currentSnapshot.remarks ?? null,
        routing: routing !== undefined ? normalizeOptionalString(routing) : currentSnapshot.routing,
        delivery:
          delivery !== undefined ? normalizeOptionalString(delivery) : currentSnapshot.delivery,
        designLength:
          designLength !== undefined ? (designLength ?? null) : currentSnapshot.designLength,
        installLength:
          installLength !== undefined ? (installLength ?? null) : currentSnapshot.installLength,
        pullDate: pullDate !== undefined ? normalizeDateValue(pullDate) : currentSnapshot.pullDate,
        connectedFrom:
          connectedFrom !== undefined
            ? normalizeDateValue(connectedFrom)
            : currentSnapshot.connectedFrom,
        connectedTo:
          connectedTo !== undefined ? normalizeDateValue(connectedTo) : currentSnapshot.connectedTo,
        tested: tested !== undefined ? normalizeDateValue(tested) : currentSnapshot.tested,
      };

      if (newCableId !== undefined && newCableId !== currentSnapshot.cableId) {
        const duplicate = await client.query(
          `
            SELECT id
            FROM cables
            WHERE project_id = $1
              AND id <> $2
              AND cable_id = $3;
          `,
          [projectId, cableId, newCableId],
        );

        if ((duplicate.rowCount ?? 0) > 0) {
          await client.query('ROLLBACK');
          res.status(409).json({ error: 'Cable ID already exists for this project' });
          return;
        }
      }

      const controls = parseResult.data;
      if (controls.expectedCableWriteRevision !== undefined) {
        const observed = (await client.query<{revision:string}>('SELECT cable_write_revision::text AS revision FROM cables WHERE project_id=$1 AND id=$2 FOR UPDATE', [projectId, cableId])).rows[0];
        if (observed?.revision !== controls.expectedCableWriteRevision) throw new PathFinderError('CABLE_WRITE_CONFLICT',409);
      }
      const routeEdited = routing !== undefined &&
        (nextSnapshot.routing === null || nextSnapshot.routing !== currentSnapshot.routing);
      const factsChanged = JSON.stringify(cableExecutionFacts(currentSnapshot)) !== JSON.stringify(cableExecutionFacts(nextSnapshot));
      if (routeEdited || controls.manualRoutingProtected !== undefined || controls.executionUnlockReason !== undefined || factsChanged) {
        const auto = (await readCableRoutingViews(client, projectId, [cableId])).get(cableId);
        const controlResult = await applyCableRoutingControlInTransaction(client, { projectId, cableId, actorId: req.userId!,
          before: currentSnapshot, after: nextSnapshot, automaticRouting: auto?.autoCalculatedRouting ?? null,
          expectedRevision: controls.expectedRoutingControlRevision, unlockReason: controls.executionUnlockReason,
          ...(routeEdited || controls.manualRoutingProtected !== undefined ? {mutation:{kind:'manual' as const,routing:routing !== undefined ? nextSnapshot.routing : auto?.routingControl.manualRouting ?? currentSnapshot.routing,manualProtected:controls.manualRoutingProtected}} : {}),
          ...(req.loginId && req.loginExpiresAt ? {principal:requestPrincipal(req)} : {}) });
        if (controlResult.blockedReasons.length) throw new PathFinderError('ROUTING_EXECUTION_PROTECTED',409,controlResult.blockedReasons.join(', '));
        nextSnapshot.routing = controlResult.routing;
      }
      const { assignments, values } = buildCableUpdateAssignments(currentSnapshot, nextSnapshot);

      if (assignments.length === 0) {
        await client.query('COMMIT');

        const unchangedResult = await pool.query<CableWithTypeRow>(
          `
            ${selectCablesQuery}
            WHERE c.id = $1;
          `,
          [cableId],
        );

        res.json({ cable: (await mapCableRowsWithAutoLength(projectId, unchangedResult.rows))[0] });
        return;
      }

      assignments.push('updated_at = NOW()');
      const idParameterIndex = values.length + 1;
      const projectParameterIndex = values.length + 2;

      const updateResult = await client.query<CableRow>(
        `
          UPDATE cables
          SET ${assignments.join(', ')}
          WHERE id = $${idParameterIndex}
            AND project_id = $${projectParameterIndex}
          RETURNING
            id,
            project_id,
            cable_id,
            revision,
            mto,
            tag,
            cable_type_id,
            from_location,
            to_location,
            routing,
            delivery,
            design_length,
            install_length,
            pull_date,
            connected_from,
            connected_to,
            tested,
            remarks,
            created_at,
            updated_at;
        `,
        [...values, cableId, projectId],
      );

      const updated = updateResult.rows[0];

      if (!updated) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable not found' });
        return;
      }

      const shouldResetMaterials = currentSnapshot.cableTypeId !== nextSnapshot.cableTypeId;

      if (shouldResetMaterials) {
        const previousMaterials = await listCableMaterials(client, updated.id);
        await resetCableMaterialsToCableTypeDefaults(
          client,
          projectId,
          updated.id,
          nextSnapshot.cableTypeId,
          nextSnapshot.typeName,
        );
        await recordCableMaterialChanges(
          client,
          updated.id,
          req.userId!,
          previousMaterials,
          await listCableMaterials(client, updated.id),
        );
      }

      await insertCableVersion(client, {
        cableRecordId: updated.id,
        snapshot: nextSnapshot,
        changeType: 'update',
        changeSource: 'manual',
        changedBy: req.userId ?? null,
      });

      await client.query('COMMIT');

      const result = await pool.query<CableWithTypeRow>(
        `
          ${selectCablesQuery}
          WHERE c.id = $1;
        `,
        [updated.id],
      );

      res.json({ cable: (await mapCableRowsWithAutoLength(projectId, result.rows))[0] });
    } catch (error) {
      if (client) {
        await client.query('ROLLBACK').catch(() => undefined);
      }

      if (error instanceof PathFinderError) { res.status(error.status).json({ code:error.code,error:error.message,
        ...(error.code==='ROUTING_EXECUTION_PROTECTED'?{routingConflict:{reasons:error.message.split(', ')}}:{}) }); return; }
      console.error('Update cable error', error);
      res.status(500).json({ error: 'Failed to update cable' });
    } finally {
      client?.release();
    }
  },
);

cablesRouter.get('/change-log', async (req: Request, res: Response): Promise<void> => {
  const { projectId } = req.params;
  if (!projectId) {
    res.status(400).json({ error: 'Project ID is required' });
    return;
  }
  try {
    if (!(await ensureProjectExists(projectId))) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const [versions, cables] = await Promise.all([
      pool.query<CableVersionRow>(
        `SELECT v.*, u.first_name AS changed_by_first_name,
          u.last_name AS changed_by_last_name, u.email AS changed_by_email
         FROM cable_versions v
         JOIN cables c ON c.id = v.cable_id
         LEFT JOIN users u ON u.id = v.changed_by
         WHERE c.project_id = $1
         ORDER BY v.version_number ASC`,
        [projectId],
      ),
      pool.query<{ id: string; cable_id: number; tag: string | null; change_log: ProjectChangeLogEntry[] }>(
        'SELECT id, cable_id, tag, change_log FROM cables WHERE project_id = $1',
        [projectId],
      ),
    ]);
    res.json({
      versions: versions.rows.map(mapCableVersionRow),
      cables: cables.rows.map((cable) => ({
        id: cable.id, cableId: cable.cable_id, tag: cable.tag, changeLog: cable.change_log ?? [],
      })),
    });
  } catch (error) {
    console.error('List cable history error', error);
    res.status(500).json({ error: 'Failed to load cable history' });
  }
});

cablesRouter.get('/:cableId/versions', async (req: Request, res: Response): Promise<void> => {
  const { projectId, cableId } = req.params;

  if (!projectId || !cableId) {
    res.status(400).json({ error: 'Project ID and cable ID are required' });
    return;
  }

  try {
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
  } catch (error) {
    console.error('Verify project for cable versions error', error);
    res.status(500).json({ error: 'Failed to verify project' });
    return;
  }

  try {
    const cable = await findProjectCableVersionSourceById(pool, projectId, cableId);

    if (!cable) {
      res.status(404).json({ error: 'Cable not found' });
      return;
    }

    const result = await pool.query<CableVersionRow>(
      `
        SELECT
          v.id,
          v.cable_id,
          v.version_number,
          v.change_type,
          v.change_source,
          v.cable_number,
          v.revision,
          v.mto,
          v.tag,
          v.cable_type_id,
          v.cable_type_name,
          v.from_location,
          v.to_location,
          v.routing,
        v.remarks,
          v.delivery,
          v.design_length,
          v.install_length,
          v.pull_date,
          v.connected_from,
          v.connected_to,
          v.tested,
          v.changed_by,
          v.changed_by_snapshot,
          v.created_at,
          u.first_name AS changed_by_first_name,
          u.last_name AS changed_by_last_name,
          u.email AS changed_by_email
        FROM cable_versions v
        LEFT JOIN users u ON u.id = v.changed_by
        WHERE v.cable_id = $1
        ORDER BY v.version_number DESC;
      `,
      [cableId],
    );

    res.json({ versions: result.rows.map(mapCableVersionRow) });
  } catch (error) {
    console.error('List cable versions error', error);
    res.status(500).json({ error: 'Failed to load cable revisions' });
  }
});

cablesRouter.get('/:cableId/obstacle-links', async (req: Request, res: Response): Promise<void> => {
  const parsed = z.object({ projectId: policyUuidSchema, cableId: policyUuidSchema }).safeParse(req.params);
  if (!parsed.success || Object.keys(req.query).length) { res.status(400).json({ error: 'Invalid cable obstacle request.' }); return; }
  const { projectId, cableId } = parsed.data;
  let client: PoolClient | null = null;
  try {
    if (!await ensureProjectExists(projectId)) { res.status(404).json({ error: 'Project not found.' }); return; }
    client = await pool.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query("SET LOCAL statement_timeout='3000ms';SET LOCAL idle_in_transaction_session_timeout='15000ms'");
    const started = Date.now(); let bytes = 0;
    const reader = Object.create(client) as PoolClient;
    reader.query = (async (sql: string, values?: unknown[]) => {
      if (Date.now() - started > 10000 || bytes > 32 * 1024 ** 2) throw new PathFinderError('CABLE_OBSTACLE_READ_LIMIT', 503, 'Saved obstacle links are unavailable. Refresh and try again.');
      const result = await client!.query(sql, values); bytes += Buffer.byteLength(JSON.stringify(result.rows));
      if (bytes > 32 * 1024 ** 2) throw new PathFinderError('CABLE_OBSTACLE_READ_LIMIT', 503, 'Saved obstacle links are unavailable. Refresh and try again.');
      return result;
    }) as PoolClient['query'];
    const result = await readCableObstacleLinks(reader, projectId, cableId);
    await client.query('COMMIT'); res.setHeader('Cache-Control', 'private, no-store'); res.json(result);
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => undefined);
    const failure = error instanceof PathFinderError ? error : new PathFinderError('CABLE_OBSTACLE_LINKS_UNAVAILABLE', 503, 'Saved obstacle links are unavailable. Refresh and try again.');
    res.status(failure.status).json({ code: failure.code, error: failure.message });
  } finally { client?.release(); }
});

cablesRouter.get('/:cableId/details', async (req: Request, res: Response): Promise<void> => {
  const { projectId, cableId } = req.params;

  if (!projectId || !cableId) {
    res.status(400).json({ error: 'Project ID and cable ID are required' });
    return;
  }

  try {
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
  } catch (error) {
    console.error('Verify project for cable details error', error);
    res.status(500).json({ error: 'Failed to verify project' });
    return;
  }

  let client: PoolClient | null = null;

  try {
    client = await pool.connect();
    await client.query(req.canEditProject ? 'BEGIN' : 'BEGIN READ ONLY');

    const cable = await findProjectCableById(client, projectId, cableId);

    if (!cable) {
      await client.query('ROLLBACK');
      res.status(404).json({ error: 'Cable not found' });
      return;
    }

    const cableMaterials = req.canEditProject
      ? await ensureCableMaterialsInitialized(
          client,
          projectId,
          cable.id,
          cable.cable_type_id,
          cable.type_name,
          cable.materials_initialized,
          cable.materials_customized,
        )
      : await listCableMaterials(client, cable.id);

    const [materialCableType, cableTypeDefaultMaterials] = await Promise.all([
      findMaterialCableTypeDetailsByName(client, cable.type_name),
      resolveCableTypeDefaultMaterials(client, projectId, cable.cable_type_id, cable.type_name),
    ]);

    await client.query('COMMIT');

    res.json({
      cable: (await mapCableRowsWithAutoLength(projectId, [cable]))[0],
      changeLog: cable.change_log ?? [],
      materialCableType: materialCableType ? mapMaterialCableTypeRow(materialCableType) : null,
      cableTypeDefaultMaterials: cableTypeDefaultMaterials.map(mapCableTypeDefaultMaterialRow),
      cableMaterials: cableMaterials.map(mapCableMaterialRow),
    });
  } catch (error) {
    if (client) {
      await client.query('ROLLBACK').catch(() => undefined);
    }

    console.error('Fetch cable details error', error);
    res.status(500).json({ error: 'Failed to fetch cable details' });
  } finally {
    client?.release();
  }
});

cablesRouter.post(
  '/:cableId/materials/sync-defaults',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableId } = req.params;

    if (!projectId || !cableId) {
      res.status(400).json({ error: 'Project ID and cable ID are required' });
      return;
    }

    let client: PoolClient | null = null;

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      client = await pool.connect();
      await client.query('BEGIN');

      const cable = await findProjectCableById(client, projectId, cableId, true);

      if (!cable) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable not found' });
        return;
      }

      const existingMaterials = await ensureCableMaterialsInitialized(
        client,
        projectId,
        cable.id,
        cable.cable_type_id,
        cable.type_name,
        cable.materials_initialized,
        cable.materials_customized,
      );

      const syncResult = await syncCableMaterialsToCableTypeDefaults(
        client,
        projectId,
        cable.id,
        cable.cable_type_id,
        cable.type_name,
        existingMaterials,
        cable.materials_customized,
      );

      const changeLogEntry = await recordCableMaterialChanges(
        client,
        cable.id,
        req.userId!,
        existingMaterials,
        syncResult.cableMaterials,
      );
      await client.query('COMMIT');

      res.json({
        changeLogEntry,
        cableMaterials: syncResult.cableMaterials.map(mapCableMaterialRow),
        cableTypeDefaultMaterials: syncResult.cableTypeDefaultMaterials.map(
          mapCableTypeDefaultMaterialRow,
        ),
        summary: syncResult.summary,
      });
    } catch (error) {
      if (client) {
        await client.query('ROLLBACK').catch(() => undefined);
      }

      console.error('Sync cable base materials error', error);
      res.status(500).json({ error: 'Failed to sync cable base materials' });
    } finally {
      client?.release();
    }
  },
);

cablesRouter.post(
  '/:cableId/materials',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableId } = req.params;

    if (!projectId || !cableId) {
      res.status(400).json({ error: 'Project ID and cable ID are required' });
      return;
    }

    const parseResult = createCableMaterialSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    let client: PoolClient | null = null;

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      client = await pool.connect();
      await client.query('BEGIN');

      // Serialize additions to this cable so simultaneous requests cannot add the same material.
      const cable = await findProjectCableById(client, projectId, cableId, true);

      if (!cable) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable not found' });
        return;
      }

      const existingMaterials = await ensureCableMaterialsInitialized(
        client,
        projectId,
        cable.id,
        cable.cable_type_id,
        cable.type_name,
        cable.materials_initialized,
        cable.materials_customized,
      );

      const { name, quantity, unit, remarks } = parseResult.data;
      const materialCableInstallationMaterial = await findMaterialCableInstallationMaterialByType(
        client,
        name,
      );

      if (!materialCableInstallationMaterial) {
        await client.query('ROLLBACK');
        res.status(400).json({
          error: createMaterialCableInstallationMaterialNotFoundPayload(name.trim()),
        });
        return;
      }

      if (
        existingMaterials.some(
          (material) =>
            normalizeComparableCatalogName(material.name) ===
            normalizeComparableCatalogName(materialCableInstallationMaterial.type),
        )
      ) {
        await client.query('ROLLBACK');
        res.status(409).json({ error: 'This material is already added to this cable.' });
        return;
      }

      const result = await client.query<CableMaterialRow>(
        `
          INSERT INTO cable_materials (
            id,
            cable_id,
            name,
            quantity,
            unit,
            remarks,
            source,
            cable_type_default_material_id
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          RETURNING
            id,
            cable_id,
            name,
            quantity,
            unit,
            remarks,
            source,
            cable_type_default_material_id,
            created_at,
            updated_at;
        `,
        [
          randomUUID(),
          cable.id,
          materialCableInstallationMaterial.type,
          quantity === undefined ? 1 : quantity,
          unit === undefined
            ? materialCableInstallationMaterial.order_measurement === 'meters'
              ? 'meters'
              : 'pcs'
            : normalizeOptionalString(unit),
          normalizeOptionalString(remarks ?? null),
          CABLE_MATERIAL_SOURCE_MANUAL,
          null,
        ],
      );

      await updateCableMaterialState(client, cable.id, {
        initialized: true,
        customized: true,
      });
      const changeLogEntry = await recordCableMaterialChanges(
        client,
        cable.id,
        req.userId!,
        existingMaterials,
        [...existingMaterials, result.rows[0]],
      );
      await client.query('COMMIT');

      res.status(201).json({
        changeLogEntry,
        cableMaterial: mapCableMaterialRow(result.rows[0]),
      });
    } catch (error) {
      if (client) {
        await client.query('ROLLBACK').catch(() => undefined);
      }

      console.error('Create cable material error', error);
      res.status(500).json({ error: 'Failed to create cable material' });
    } finally {
      client?.release();
    }
  },
);

cablesRouter.patch(
  '/:cableId/materials/:materialId',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableId, materialId } = req.params;

    if (!projectId || !cableId || !materialId) {
      res.status(400).json({
        error: 'Project ID, cable ID, and material ID are required',
      });
      return;
    }

    const parseResult = updateCableMaterialSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error.flatten() });
      return;
    }

    let client: PoolClient | null = null;

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      client = await pool.connect();
      await client.query('BEGIN');

      const cable = await findProjectCableById(client, projectId, cableId, true);

      if (!cable) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable not found' });
        return;
      }

      const existingMaterials = await ensureCableMaterialsInitialized(
        client,
        projectId,
        cable.id,
        cable.cable_type_id,
        cable.type_name,
        cable.materials_initialized,
        cable.materials_customized,
      );

      const { name, quantity, unit, remarks } = parseResult.data;
      const fields: string[] = [];
      const values: Array<string | number | null> = [];
      let index = 1;

      if (name !== undefined) {
        const materialCableInstallationMaterial = await findMaterialCableInstallationMaterialByType(
          client,
          name,
        );

        if (!materialCableInstallationMaterial) {
          await client.query('ROLLBACK');
          res.status(400).json({
            error: createMaterialCableInstallationMaterialNotFoundPayload(name.trim()),
          });
          return;
        }

        fields.push(`name = $${index++}`);
        values.push(materialCableInstallationMaterial.type);
      }

      if (quantity !== undefined) {
        fields.push(`quantity = $${index++}`);
        values.push(quantity ?? null);
      }

      if (unit !== undefined) {
        fields.push(`unit = $${index++}`);
        values.push(normalizeOptionalString(unit ?? null));
      }

      if (remarks !== undefined) {
        fields.push(`remarks = $${index++}`);
        values.push(normalizeOptionalString(remarks ?? null));
      }

      fields.push('updated_at = NOW()');

      const result = await client.query<CableMaterialRow>(
        `
          UPDATE cable_materials
          SET ${fields.join(', ')}
          WHERE id = $${index}
            AND cable_id = $${index + 1}
          RETURNING
            id,
            cable_id,
            name,
            quantity,
            unit,
            remarks,
            source,
            cable_type_default_material_id,
            created_at,
            updated_at;
        `,
        [...values, materialId, cable.id],
      );

      const cableMaterial = result.rows[0];

      if (!cableMaterial) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable material not found' });
        return;
      }

      await updateCableMaterialState(client, cable.id, {
        initialized: true,
        customized: true,
      });
      const changeLogEntry = await recordCableMaterialChanges(
        client,
        cable.id,
        req.userId!,
        existingMaterials,
        existingMaterials.map((material) => material.id === materialId ? cableMaterial : material),
      );
      await client.query('COMMIT');

      res.json({
        changeLogEntry,
        cableMaterial: mapCableMaterialRow(cableMaterial),
      });
    } catch (error) {
      if (client) {
        await client.query('ROLLBACK').catch(() => undefined);
      }

      console.error('Update cable material error', error);
      res.status(500).json({ error: 'Failed to update cable material' });
    } finally {
      client?.release();
    }
  },
);

cablesRouter.delete(
  '/:cableId/materials/:materialId',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableId, materialId } = req.params;

    if (!projectId || !cableId || !materialId) {
      res.status(400).json({
        error: 'Project ID, cable ID, and material ID are required',
      });
      return;
    }

    let client: PoolClient | null = null;

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }

      client = await pool.connect();
      await client.query('BEGIN');

      const cable = await findProjectCableById(client, projectId, cableId, true);

      if (!cable) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable not found' });
        return;
      }

      const existingMaterials = await ensureCableMaterialsInitialized(
        client,
        projectId,
        cable.id,
        cable.cable_type_id,
        cable.type_name,
        cable.materials_initialized,
        cable.materials_customized,
      );

      const result = await client.query(
        `
          DELETE FROM cable_materials
          WHERE id = $1
            AND cable_id = $2;
        `,
        [materialId, cable.id],
      );

      if (result.rowCount === 0) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Cable material not found' });
        return;
      }

      await updateCableMaterialState(client, cable.id, {
        initialized: true,
        customized: true,
      });
      const changeLogEntry = await recordCableMaterialChanges(
        client,
        cable.id,
        req.userId!,
        existingMaterials,
        existingMaterials.filter((material) => material.id !== materialId),
      );
      await client.query('COMMIT');

      res.json({ changeLogEntry });
    } catch (error) {
      if (client) {
        await client.query('ROLLBACK').catch(() => undefined);
      }

      console.error('Delete cable material error', error);
      res.status(500).json({ error: 'Failed to delete cable material' });
    } finally {
      client?.release();
    }
  },
);

cablesRouter.delete(
  '/:cableId',
  authenticate,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId, cableId } = req.params;

    if (!projectId || !cableId) {
      res.status(400).json({ error: 'Project ID and cable ID are required' });
      return;
    }

    try {
      const result = await withTransaction(async (client) => {
        await scopeContext(client, projectId, req.userId, 'delete');
        return client.query(
          `
            DELETE FROM cables
            WHERE id = $1
              AND project_id = $2;
          `,
          [cableId, projectId],
        );
      });

      if (result.rowCount === 0) {
        res.status(404).json({ error: 'Cable not found' });
        return;
      }

      res.status(204).send();
    } catch (error) {
      console.error('Delete cable error', error);
      res.status(500).json({ error: 'Failed to delete cable' });
    }
  },
);

cablesRouter.post(
  '/import',
  authenticate,
  uploadExcelFile,
  async (req: Request, res: Response): Promise<void> => {
    const { projectId } = req.params;

    if (!projectId) {
      res.status(400).json({ error: 'Project ID is required' });
      return;
    }

    try {
      const project = await ensureProjectExists(projectId);

      if (!project) {
        res.status(404).json({ error: 'Project not found' });
        return;
      }
    } catch (error) {
      console.error('Verify project for cable import error', error);
      res.status(500).json({ error: 'Failed to verify project' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'An .xlsx file is required' });
      return;
    }

    const extension = path.extname(req.file.originalname ?? '').toLowerCase();

    if (extension !== '.xlsx') {
      res.status(400).json({ error: 'Only .xlsx files are supported' });
      return;
    }

    const preview = req.query.preview === 'true';
    const protectRouting = req.query.protectRouting === 'true';
    const expectedDigest = req.query.expectedRevisionDigest;
    if ((req.query.preview !== undefined && !['true','false'].includes(req.query.preview)) ||
        (req.query.protectRouting !== undefined && !['true','false'].includes(req.query.protectRouting)) ||
        (expectedDigest !== undefined && (typeof expectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDigest)))) {
      res.status(400).json({ error: 'Invalid import options' }); return;
    }
    let revisionDigest = '';
    let date1904 = false;
    let worksheet: XLSX.WorkSheet | null = null;

    try {
      const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
      date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
      const sheetName = workbook.SheetNames[0];

      if (!sheetName) {
        res.status(400).json({ error: 'The workbook does not contain any sheets' });
        return;
      }

      worksheet = workbook.Sheets[sheetName];
    } catch (error) {
      console.error('Read cable list workbook error', error);
      res.status(400).json({ error: 'Failed to read Excel workbook' });
      return;
    }

    type CableImportRow = Record<string, unknown>;

    const rows = readExcelImportRows(worksheet, [
      ...CABLE_ID_INPUT_HEADERS,
      INPUT_HEADERS.designLength,
      ...Object.values(CABLE_EXECUTION_EXCEL_COLUMNS).flatMap(column => [...column.aliases]),
    ]);

    const headerRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, raw: true });
    const availableColumns = new Set((headerRows[0] ?? []).map((value) => String(value ?? '')));
    const hasColumn = (header: string): boolean => availableColumns.has(header);
    const hasAnyColumn = (headers: readonly string[]): boolean => headers.some(hasColumn);
    const getCellValue = (row: CableImportRow, headers: readonly string[]): unknown => {
      for (const header of headers) {
        if (Object.prototype.hasOwnProperty.call(row, header)) {
          return row[header];
        }
      }
      return undefined;
    };

    const issues = validateExcelImport(worksheet, [
      {
        headers: CABLE_ID_INPUT_HEADERS,
        required: true,
        type: 'number',
        integer: true,
        min: 0,
        max: 2_147_483_647,
        unique: true,
      },
      { headers: [INPUT_HEADERS.type], required: hasColumn(INPUT_HEADERS.type), maxLength: 200 },
      { headers: REVISION_INPUT_HEADERS, maxLength: 500 },
      { headers: [INPUT_HEADERS.mto], values: CABLE_MTO_VALUES, caseInsensitive: true },
      ...[
        INPUT_HEADERS.tag,
        INPUT_HEADERS.fromLocation,
        INPUT_HEADERS.toLocation,
        INPUT_HEADERS.delivery,
      ].map((header) => ({ headers: [header], maxLength: 500 })),
      {
        headers: [INPUT_HEADERS.designLength],
        type: 'number',
        integer: true,
        min: 0,
        max: 1_000_000,
      },
      { headers: [LIST_OUTPUT_HEADERS.routing], maxLength: 16384 },
      { headers: [LIST_OUTPUT_HEADERS.remarks], maxLength: 32767 },
      { headers: CABLE_EXECUTION_EXCEL_COLUMNS.installLength.aliases, type: 'number', integer: true, min: 0, max: 1_000_000 },
    ]);
    for (const [index, row] of rows.entries()) {
      for (const [key, column] of Object.entries(CABLE_EXECUTION_EXCEL_COLUMNS)) {
        if (key === 'installLength' || !hasAnyColumn(column.aliases)) continue;
        try { parseCableExcelDate(getCellValue(row, column.aliases), date1904); }
        catch (error) { issues.push({ row: getExcelRowNumber(row, index), column: column.header, message: (error as Error).message }); }
      }
      if (hasColumn(LIST_OUTPUT_HEADERS.routing)) {
        try { normalizeRouting(String(row[LIST_OUTPUT_HEADERS.routing] ?? '')); }
        catch { issues.push({ row: getExcelRowNumber(row,index), column: LIST_OUTPUT_HEADERS.routing, message: 'Routing must contain at most 16384 characters without control characters.' }); }
      }
    }

    const summary: CableRoutingImportSummary = {
      inserted: 0,
      updated: 0,
      unchanged: 0,
      skipped: 0, blockedRouting: [], routesProtected: 0, routesCleared: 0, executionLocksAdded: 0,
    };

    type PreparedCableFields = {
      revision?: string | null;
      mto?: CableMtoValue | null;
      tag?: string | null;
      fromLocation?: string | null;
      toLocation?: string | null;
      remarks?: string | null;
      routing?: string | null;
      delivery?: string | null;
      designLength?: number | null;
      installLength?: number | null; pullDate?: string | null; connectedFrom?: string | null; connectedTo?: string | null; tested?: string | null;
    };

    type PreparedCableRow = {
      rowNumber: number;
      cableId: number;
      cableKey: number;
      typeName: string | null;
      typeKey: string | null;
      fields: PreparedCableFields;
    };

    const prepared: PreparedCableRow[] = [];

    const seenCableIds = new Set<number>();

    if (issues.length > 0) {
      res.status(400).json(excelImportError(issues, { summarizeOverflow: true }));
      return;
    }

    // Track worksheet columns so we only touch fields the user supplied.
    const columnAvailability = {
      revision: hasAnyColumn(REVISION_INPUT_HEADERS),
      mto: hasColumn(INPUT_HEADERS.mto),
      tag: hasColumn(INPUT_HEADERS.tag),
      fromLocation: hasColumn(INPUT_HEADERS.fromLocation),
      toLocation: hasColumn(INPUT_HEADERS.toLocation),
      remarks: hasColumn(LIST_OUTPUT_HEADERS.remarks),
      routing: hasColumn(LIST_OUTPUT_HEADERS.routing),
      delivery: hasColumn(INPUT_HEADERS.delivery),
      designLength: hasColumn(INPUT_HEADERS.designLength),
      installLength: hasAnyColumn(CABLE_EXECUTION_EXCEL_COLUMNS.installLength.aliases),
      pullDate: hasAnyColumn(CABLE_EXECUTION_EXCEL_COLUMNS.pullDate.aliases),
      connectedFrom: hasAnyColumn(CABLE_EXECUTION_EXCEL_COLUMNS.connectedFrom.aliases),
      connectedTo: hasAnyColumn(CABLE_EXECUTION_EXCEL_COLUMNS.connectedTo.aliases),
      tested: hasAnyColumn(CABLE_EXECUTION_EXCEL_COLUMNS.tested.aliases),
    };

    for (const [index, row] of rows.entries()) {
      const rawCableId = getCellValue(row, CABLE_ID_INPUT_HEADERS);
      const cableId = parseExcelNumber(rawCableId);

      if (cableId === null) {
        summary.skipped += 1;
        continue;
      }

      const cableKey = cableId;

      if (seenCableIds.has(cableKey)) {
        summary.skipped += 1;
        continue;
      }

      const typeName = hasColumn(INPUT_HEADERS.type) ? String(row[INPUT_HEADERS.type]).trim() : null;
      const typeKey = typeName?.toLowerCase() ?? null;

      const fields: PreparedCableFields = {};

      if (columnAvailability.revision) {
        const rawRevision = getCellValue(row, REVISION_INPUT_HEADERS);
        fields.revision = normalizeOptionalString(
          typeof rawRevision === 'number'
            ? String(rawRevision)
            : (rawRevision as string | null | undefined),
        );
      }

      if (columnAvailability.mto) {
        const rawMtoCell = row[INPUT_HEADERS.mto];
        const rawMto =
          typeof rawMtoCell === 'number'
            ? String(rawMtoCell)
            : (rawMtoCell as string | null | undefined);
        const normalizedRawMto = rawMto?.trim() ?? '';
        const normalizedMto = normalizeCableMtoValue(rawMto ?? null);

        if (normalizedRawMto !== '' && normalizedMto === null) {
          summary.skipped += 1;
          continue;
        }

        fields.mto = normalizedMto;
      }

      if (columnAvailability.tag) {
        fields.tag = normalizeOptionalString(
          typeof row[INPUT_HEADERS.tag] === 'number'
            ? String(row[INPUT_HEADERS.tag])
            : (row[INPUT_HEADERS.tag] as string | null | undefined),
        );
      }

      if (columnAvailability.fromLocation) {
        fields.fromLocation = normalizeOptionalString(
          typeof row[INPUT_HEADERS.fromLocation] === 'number'
            ? String(row[INPUT_HEADERS.fromLocation])
            : (row[INPUT_HEADERS.fromLocation] as string | null | undefined),
        );
      }

      if (columnAvailability.toLocation) {
        fields.toLocation = normalizeOptionalString(
          typeof row[INPUT_HEADERS.toLocation] === 'number'
            ? String(row[INPUT_HEADERS.toLocation])
            : (row[INPUT_HEADERS.toLocation] as string | null | undefined),
        );
      }

      if (columnAvailability.remarks) fields.remarks = String(row[LIST_OUTPUT_HEADERS.remarks] ?? '') || null;
      if (columnAvailability.routing) {
        const route = String(row[LIST_OUTPUT_HEADERS.routing] ?? '').trim();
        fields.routing = isBlankCableRouting(route) ? null : route;
      }

      if (columnAvailability.delivery) {
        fields.delivery = normalizeOptionalString(
          typeof row[INPUT_HEADERS.delivery] === 'number'
            ? String(row[INPUT_HEADERS.delivery])
            : (row[INPUT_HEADERS.delivery] as string | null | undefined),
        );
      }

      if (columnAvailability.designLength) {
        fields.designLength = parseExcelNumber(row[INPUT_HEADERS.designLength]);
      }

      if (columnAvailability.installLength) fields.installLength = parseExcelNumber(getCellValue(row, CABLE_EXECUTION_EXCEL_COLUMNS.installLength.aliases));
      for (const key of ['pullDate', 'connectedFrom', 'connectedTo', 'tested'] as const)
        if (columnAvailability[key]) fields[key] = parseCableExcelDate(getCellValue(row, CABLE_EXECUTION_EXCEL_COLUMNS[key].aliases), date1904);

      prepared.push({
        rowNumber: getExcelRowNumber(row, index),
        cableId,
        cableKey,
        typeName,
        typeKey,
        fields,
      });

      seenCableIds.add(cableKey);
    }

    if (prepared.length === 0) {
      revisionDigest = createHash('sha256').update('[]').digest('hex');
      if (expectedDigest && expectedDigest !== revisionDigest) { res.status(409).json({error:'Import preview is no longer current. Preview the file again.'}); return; }
      if (preview) { res.json({preview:true,revisionDigest,summary,cables:[]}); return; }
      try {
        const existing = await pool.query<CableWithTypeRow>(
          `
            ${selectCablesQuery}
            WHERE c.project_id = $1
            ORDER BY LOWER(COALESCE(c.tag, c.cable_id::text)) ASC,
              c.cable_id ASC;
          `,
          [projectId],
        );

        res.json({
          summary,
          cables: await mapCableRowsWithAutoLength(projectId, existing.rows),
        });
      } catch (error) {
        console.error('Fetch cables after empty import error', error);
        res.status(500).json({
          error: 'No rows imported and failed to fetch existing cables',
          summary,
        });
      }
      return;
    }

    type ExistingCable = CableVersionSourceRow;

    let client: PoolClient | undefined;

    try {
      client = await pool.connect();
      await client.query('BEGIN');
      await scopeContext(client, projectId, req.userId, 'import');
      await client.query('SELECT id FROM projects WHERE id=$1 FOR NO KEY UPDATE', [projectId]);

      const typeKeys = Array.from(new Set(prepared.flatMap((row) => row.typeKey ? [row.typeKey] : [])));

      const typeResult =
        typeKeys.length > 0
          ? await client.query<CableTypeRow>(
              `
                SELECT
                  id,
                  name
                FROM cable_types
                WHERE project_id = $1
                  AND lower(name) = ANY($2::text[]);
              `,
              [projectId, typeKeys],
            )
          : { rows: [] as CableTypeRow[] };

      const typeMap = new Map<string, CableTypeRow>();

      for (const type of typeResult.rows) {
        typeMap.set(type.name.toLowerCase(), type);
      }

      const missingTypes = prepared
        .filter((row) => row.typeKey !== null && !typeMap.has(row.typeKey))
        .map((row) => ({
          row: row.rowNumber,
          column: INPUT_HEADERS.type,
          message: `Cable type "${row.typeName}" was not found in this project. Add it to Cable Types first.`,
        }));

      if (missingTypes.length > 0) {
        await client.query('ROLLBACK');
        res.status(400).json(excelImportError(missingTypes, { summarizeOverflow: true }));
        return;
      }

      const existingResult = await client.query<ExistingCable>(
        `
          SELECT
            c.id,
            c.project_id,
            c.cable_write_revision::text,
            c.cable_id,
            c.revision,
            c.mto,
            c.cable_type_id,
            c.tag,
            c.from_location,
            c.to_location,
            c.routing,
    c.remarks,
            c.delivery,
            c.design_length,
            c.install_length,
            c.pull_date,
            c.connected_from,
            c.connected_to,
            c.tested,
            ct.name AS type_name
          FROM cables c
          JOIN cable_types ct ON ct.id = c.cable_type_id
          WHERE c.project_id = $1
            AND c.cable_id = ANY($2::int[])
          ORDER BY c.id
          FOR UPDATE OF c;
        `,
        [projectId, prepared.map((row) => row.cableKey)],
      );

      const existingMap = new Map<number, ExistingCable>();

      for (const cable of existingResult.rows) {
        existingMap.set(cable.cable_id, cable);
      }

      const routingViews = await readCableRoutingViews(client, projectId, existingResult.rows.map(row => row.id));
      const digestRows = prepared.map(row => {
        const old = existingMap.get(row.cableKey), view = old ? routingViews.get(old.id) : undefined;
        return [row.cableKey, old?.id ?? null, old ? String((old as ExistingCable & {cable_write_revision:string}).cable_write_revision) : null,
          view?.routingControlRevision ?? null, view?.autoCalculatedRouting ?? null, row.typeKey ? typeMap.get(row.typeKey)?.id : null];
      }).sort((a,b) => Number(a[0])-Number(b[0]));
      revisionDigest = createHash('sha256').update(JSON.stringify(digestRows)).digest('hex');
      if (expectedDigest && expectedDigest !== revisionDigest) {
        await client.query('ROLLBACK'); res.status(409).json({ error: 'Import preview is no longer current. Preview the file again.', code: 'IMPORT_PREVIEW_CHANGED' }); return;
      }
      const principal = requestPrincipal(req);
      const missingCableTypes = prepared
        .filter((row) => !existingMap.has(row.cableKey) && row.typeKey === null)
        .map((row) => ({
          row: row.rowNumber,
          column: CABLE_ID_INPUT_HEADERS.find(hasColumn) ?? INPUT_HEADERS.cableId,
          message: `Cable ID ${row.cableId} was not found in this project. Include Type with a valid project cable type to create a new cable.`,
        }));
      if (missingCableTypes.length > 0) {
        await client.query('ROLLBACK');
        res.status(400).json(excelImportError(missingCableTypes, { summarizeOverflow: true }));
        return;
      }

      for (const row of prepared) {
        const { fields } = row;
        const type = row.typeKey === null ? undefined : typeMap.get(row.typeKey);

        const existing = existingMap.get(row.cableKey);

        if (!existing) {
          if (!type) throw new Error('A cable type is required to create a cable');
          const insertedCableId = randomUUID();
          const insertedSnapshot: CableVersionSnapshot = {
            cableId: row.cableId,
            revision: fields.revision ?? null,
            mto: fields.mto ?? null,
            tag: fields.tag ?? null,
            cableTypeId: type.id,
            typeName: type.name,
            fromLocation: fields.fromLocation ?? null,
            toLocation: fields.toLocation ?? null,
            remarks: fields.remarks ?? null,
            routing: fields.routing ?? null,
            delivery: fields.delivery ?? null,
            designLength: fields.designLength ?? null,
            installLength: fields.installLength ?? null,
            pullDate: fields.pullDate ?? null,
            connectedFrom: fields.connectedFrom ?? null,
            connectedTo: fields.connectedTo ?? null,
            tested: fields.tested ?? null,
          };

          await client.query(
            `
              INSERT INTO cables (
                id,
                project_id,
                cable_id,
                revision,
                mto,
                tag,
                cable_type_id,
                from_location,
                to_location,
                routing,
                delivery,
                design_length,
                install_length,
                pull_date,
                connected_from,
                connected_to,
                tested,
            remarks
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18);
            `,
            [
              insertedCableId,
              projectId,
              insertedSnapshot.cableId,
              insertedSnapshot.revision,
              insertedSnapshot.mto,
              insertedSnapshot.tag,
              insertedSnapshot.cableTypeId,
              insertedSnapshot.fromLocation,
              insertedSnapshot.toLocation,
              insertedSnapshot.routing,
              insertedSnapshot.delivery,
              insertedSnapshot.designLength,
              insertedSnapshot.installLength, insertedSnapshot.pullDate, insertedSnapshot.connectedFrom, insertedSnapshot.connectedTo, insertedSnapshot.tested, insertedSnapshot.remarks ?? null,
            ],
          );
          const initialControl = await initializeImportedCableRoutingControl(client, {projectId, cableId:insertedCableId, actorId:req.userId!, after:insertedSnapshot, protect:protectRouting, principal});
          if (initialControl.control.manualProtected) summary.routesProtected!++;
          if (initialControl.control.executionLocked) summary.executionLocksAdded!++;
          await resetCableMaterialsToCableTypeDefaults(
            client,
            projectId,
            insertedCableId,
            type.id,
            type.name,
          );
          await insertCableVersion(client, {
            cableRecordId: insertedCableId,
            snapshot: insertedSnapshot,
            changeType: 'create',
            changeSource: 'import',
            changedBy: req.userId ?? null,
          });
          summary.inserted += 1;
          continue;
        }

        const currentSnapshot = buildCableVersionSnapshot(existing);
        const nextSnapshot: CableVersionSnapshot = {
          cableId: currentSnapshot.cableId,
          revision:
            columnAvailability.revision && fields.revision !== undefined
              ? (fields.revision ?? null)
              : currentSnapshot.revision,
          mto:
            columnAvailability.mto && fields.mto !== undefined
              ? (fields.mto ?? null)
              : currentSnapshot.mto,
          tag:
            columnAvailability.tag && fields.tag !== undefined
              ? (fields.tag ?? null)
              : currentSnapshot.tag,
          cableTypeId: type?.id ?? currentSnapshot.cableTypeId,
          typeName: type?.name ?? currentSnapshot.typeName,
          fromLocation:
            columnAvailability.fromLocation && fields.fromLocation !== undefined
              ? (fields.fromLocation ?? null)
              : currentSnapshot.fromLocation,
          toLocation:
            columnAvailability.toLocation && fields.toLocation !== undefined
              ? (fields.toLocation ?? null)
              : currentSnapshot.toLocation,
          remarks: columnAvailability.remarks ? fields.remarks ?? null : currentSnapshot.remarks ?? null,
          routing:
            columnAvailability.routing && fields.routing !== undefined
              ? (fields.routing ?? null)
              : currentSnapshot.routing,
          delivery:
            columnAvailability.delivery && fields.delivery !== undefined
              ? (fields.delivery ?? null)
              : currentSnapshot.delivery,
          designLength:
            columnAvailability.designLength && fields.designLength !== undefined
              ? (fields.designLength ?? null)
              : currentSnapshot.designLength,
          installLength: columnAvailability.installLength ? fields.installLength ?? null : currentSnapshot.installLength,
          pullDate: columnAvailability.pullDate ? fields.pullDate ?? null : currentSnapshot.pullDate,
          connectedFrom: columnAvailability.connectedFrom ? fields.connectedFrom ?? null : currentSnapshot.connectedFrom,
          connectedTo: columnAvailability.connectedTo ? fields.connectedTo ?? null : currentSnapshot.connectedTo,
          tested: columnAvailability.tested ? fields.tested ?? null : currentSnapshot.tested,
        };

        const oldView = routingViews.get(existing.id);
        const controlled = await applyCableRoutingControlInTransaction(client, {projectId,cableId:existing.id,actorId:req.userId!,
          before:currentSnapshot,after:nextSnapshot,automaticRouting:oldView?.autoCalculatedRouting ?? null,principal,
          expectedRevision:oldView?.routingControlRevision,
          mutation:{kind:'import',present:columnAvailability.routing,routing:fields.routing ?? null,protect:protectRouting}});
        nextSnapshot.routing = controlled.routing;
        if (controlled.blockedReasons.length) summary.blockedRouting!.push({cableId:row.cableId,tag:currentSnapshot.tag,reasons:controlled.blockedReasons});
        if (controlled.control.manualProtected && !oldView?.routingControl.manualProtected) summary.routesProtected!++;
        if (!controlled.control.manualRouting && oldView?.routingControl.manualRouting) summary.routesCleared!++;
        if ((controlled.control.executionLocked || executionRoutingReasons(cableExecutionFacts(nextSnapshot)).length) && !oldView?.routingControl.executionLocked) summary.executionLocksAdded!++;
        const controlChanged = oldView?.routingControlRevision !== controlled.revision;
        const shouldResetMaterials = currentSnapshot.cableTypeId !== nextSnapshot.cableTypeId;
        const { assignments: updateAssignments, values: updateValues } =
          buildCableUpdateAssignments(currentSnapshot, nextSnapshot);

        if (updateAssignments.length === 0) {
          if (controlChanged) summary.updated += 1; else summary.unchanged! += 1;
          continue;
        }

        const idParameterIndex = updateValues.length + 1;
        updateAssignments.push('updated_at = NOW()');

        const assignments = updateAssignments.join(',\n                ');

        await client.query(
          `
            UPDATE cables
            SET
              ${assignments}
            WHERE id = $${idParameterIndex};
          `,
          [...updateValues, existing.id],
        );

        if (shouldResetMaterials) {
          const previousMaterials = await listCableMaterials(client, existing.id);
          await resetCableMaterialsToCableTypeDefaults(
            client,
            projectId,
            existing.id,
            nextSnapshot.cableTypeId,
            nextSnapshot.typeName,
          );
          await recordCableMaterialChanges(
            client,
            existing.id,
            req.userId!,
            previousMaterials,
            await listCableMaterials(client, existing.id),
          );
        }

        await insertCableVersion(client, {
          cableRecordId: existing.id,
          snapshot: nextSnapshot,
          changeType: 'update',
          changeSource: 'import',
          changedBy: req.userId ?? null,
        });

        summary.updated += 1;
      }

      if (preview) {
        await client.query('ROLLBACK'); res.json({preview:true,revisionDigest,summary,cables:[]}); return;
      }
      await client.query('COMMIT');
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      console.error('Import cables error', error);
      res.status(error instanceof PathFinderError ? error.status : 500).json({ error: error instanceof PathFinderError ? error.message : 'Failed to import cables' });
      return;
    } finally {
      client?.release();
    }

    try {
      const refreshed = await pool.query<CableWithTypeRow>(
        `
          ${selectCablesQuery}
          WHERE c.project_id = $1
          ORDER BY LOWER(COALESCE(c.tag, c.cable_id::text)) ASC,
            c.cable_id ASC;
        `,
        [projectId],
      );

      res.json({
        summary,
        cables: await mapCableRowsWithAutoLength(projectId, refreshed.rows),
      });
    } catch (error) {
      console.error('Fetch cables after import error', error);
      res.status(500).json({
        error: 'Cables imported but failed to refresh list',
        summary,
      });
    }
  },
);

cablesRouter.get('/report-summary', async (req: Request, res: Response): Promise<void> => {
  const { projectId } = req.params;
  const filterQuery = typeof req.query.filter === 'string' ? req.query.filter : undefined;
  const rawMtoFilter = typeof req.query.mto === 'string' ? req.query.mto.trim() : '';
  const filterCriteria = normalizeCableReportFilterCriteria(
    typeof req.query.criteria === 'string' ? req.query.criteria : undefined,
  );

  if (!projectId) {
    res.status(400).json({ error: 'Project ID is required' });
    return;
  }

  try {
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const conditions: string[] = ['c.project_id = $1'];
    const values: string[] = [projectId];
    let parameterIndex = 2;
    const requestedMto = rawMtoFilter === '' ? null : normalizeCableMtoValue(rawMtoFilter);

    if (rawMtoFilter !== '' && requestedMto === null) {
      res.status(400).json({ error: 'Invalid MTO filter' });
      return;
    }

    const normalizedFilter = filterQuery?.trim().toLowerCase() ?? '';

    if (normalizedFilter) {
      const likeParam = `$${parameterIndex}`;
      const filterExpressions =
        filterCriteria === 'tag'
          ? [`LOWER(COALESCE(c.tag, '')) LIKE ${likeParam}`]
          : filterCriteria === 'typeName'
            ? [`LOWER(COALESCE(ct.name, '')) LIKE ${likeParam}`]
            : filterCriteria === 'fromLocation'
              ? [`LOWER(COALESCE(c.from_location, '')) LIKE ${likeParam}`]
              : filterCriteria === 'toLocation'
                ? [`LOWER(COALESCE(c.to_location, '')) LIKE ${likeParam}`]
                : filterCriteria === 'routing'
                  ? [`LOWER(COALESCE(c.routing, '')) LIKE ${likeParam}`]
                  : filterCriteria === 'delivery'
                    ? [`LOWER(COALESCE(c.delivery, '')) LIKE ${likeParam}`]
                    : [
                        `LOWER(c.cable_id::text) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.revision, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.mto, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.tag, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(ct.name, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.from_location, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.to_location, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.routing, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.delivery, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.design_length::text, '')) LIKE ${likeParam}`,
                      ];

      conditions.push(`(${filterExpressions.join(' OR ')})`);
      values.push(`%${normalizedFilter}%`);
      parameterIndex += 1;
    }

    if (requestedMto) {
      conditions.push(`c.mto = $${parameterIndex}`);
      values.push(requestedMto);
      parameterIndex += 1;
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const result = await pool.query<CableDetailsRow>(
      `
          ${selectCableDetailsQuery}
          ${whereClause}
          ORDER BY LOWER(COALESCE(ct.name, '')) ASC, c.cable_id ASC;
        `,
      values,
    );

    const summary = await buildCableReportSummary(pool, projectId, result.rows);

    res.json({ summary });
  } catch (error) {
    console.error('Fetch cable report summary error', error);
    res.status(500).json({ error: 'Failed to fetch cable report summary' });
  }
});

cablesRouter.get('/export', authenticate, async (req: Request, res: Response): Promise<void> => {
  const { projectId } = req.params;
  const equipmentId = req.query.equipmentId;
  if (equipmentId !== undefined && (!z.string().uuid().safeParse(equipmentId).success || (req.query.view && req.query.view !== 'list'))) {
    res.status(400).json({ error: 'Invalid equipment export scope.' });
    return;
  }
  const {
    filter: filterQuery,
    cableTypeId: cableTypeIdQuery,
    criteria: criteriaQuery,
    mto: mtoQuery,
    sortColumn: sortColumnQuery,
    sortDirection: sortDirectionQuery,
  } = (equipmentId ? {} : req.query) as Record<string, string | undefined>;

  if (!projectId) {
    res.status(400).json({ error: 'Project ID is required' });
    return;
  }

  try {
    const project = await ensureProjectExists(projectId);

    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const conditions: string[] = ['c.project_id = $1'];
    const values: Array<string> = [projectId];
    let parameterIndex = 2;
    const filterCriteria = normalizeCableReportFilterCriteria(criteriaQuery);
    const rawMtoFilter = typeof mtoQuery === 'string' ? mtoQuery.trim() : '';
    const requestedMto = rawMtoFilter === '' ? null : normalizeCableMtoValue(rawMtoFilter);

    if (rawMtoFilter !== '' && requestedMto === null) {
      res.status(400).json({ error: 'Invalid MTO filter' });
      return;
    }

    if (cableTypeIdQuery) {
      conditions.push(`c.cable_type_id = $${parameterIndex}`);
      values.push(cableTypeIdQuery);
      parameterIndex += 1;
    }

    const normalizedFilter =
      typeof filterQuery === 'string' ? filterQuery.trim().toLowerCase() : '';

    if (normalizedFilter) {
      const likeParam = `$${parameterIndex}`;
      const filterExpressions =
        filterCriteria === 'tag'
          ? [`LOWER(COALESCE(c.tag, '')) LIKE ${likeParam}`]
          : filterCriteria === 'typeName'
            ? [`LOWER(COALESCE(ct.name, '')) LIKE ${likeParam}`]
            : filterCriteria === 'fromLocation'
              ? [`LOWER(COALESCE(c.from_location, '')) LIKE ${likeParam}`]
              : filterCriteria === 'toLocation'
                ? [`LOWER(COALESCE(c.to_location, '')) LIKE ${likeParam}`]
                : filterCriteria === 'routing'
                  ? [`LOWER(COALESCE(c.routing, '')) LIKE ${likeParam}`]
                  : filterCriteria === 'delivery'
                    ? [`LOWER(COALESCE(c.delivery, '')) LIKE ${likeParam}`]
                    : [
                        `LOWER(c.cable_id::text) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.revision, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.mto, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.tag, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(ct.name, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.from_location, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.to_location, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.routing, '')) LIKE ${likeParam}`,
                        `LOWER(COALESCE(c.delivery, '')) LIKE ${likeParam}`,
                      ];

      conditions.push(`(${filterExpressions.join(' OR ')})`);
      values.push(`%${normalizedFilter}%`);
      parameterIndex += 1;
    }

    if (requestedMto) {
      conditions.push(`c.mto = $${parameterIndex}`);
      values.push(requestedMto);
      parameterIndex += 1;
    }

    const allowedSortColumns = new Set([
      'tag',
      'typeName',
      'fromLocation',
      'toLocation',
      'routing',
      'delivery',
    ]);

    const normalizedSortColumn =
      sortColumnQuery && allowedSortColumns.has(sortColumnQuery) ? sortColumnQuery : 'tag';

    const normalizedSortDirection =
      sortDirectionQuery && sortDirectionQuery.toLowerCase() === 'desc' ? 'DESC' : 'ASC';

    const sortExpressionMap: Record<string, string> = {
      tag: 'LOWER(COALESCE(c.tag, c.cable_id::text))',
      typeName: "LOWER(COALESCE(ct.name, ''))",
      fromLocation: "LOWER(COALESCE(c.from_location, ''))",
      toLocation: "LOWER(COALESCE(c.to_location, ''))",
      routing: "LOWER(COALESCE(c.routing, ''))",
      delivery: "LOWER(COALESCE(c.delivery, ''))",
    };

    const sortExpression = sortExpressionMap[normalizedSortColumn] ?? 'c.cable_id';

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const viewParam = typeof req.query.view === 'string' ? req.query.view.toLowerCase() : undefined;
    const exportView =
      viewParam === 'report'
        ? 'report'
        : viewParam === 'change-tracker'
          ? 'change-tracker'
          : 'list';
    const workbook = new ExcelJS.Workbook();
    if (exportView === 'report') {
      const reportResult = await pool.query<CableDetailsRow>(
        `
            ${selectCableDetailsQuery}
            ${whereClause}
            ORDER BY ${sortExpression} ${normalizedSortDirection}, c.cable_id ASC;
          `,
        values,
      );

      const reportRows = reportResult.rows;
      const materialCableTypeDetailsByName = await listMaterialCableTypeDetailsByNames(
        pool,
        reportRows.map((row: CableDetailsRow) => row.type_name ?? ''),
      );
      const summary = await buildCableReportSummary(pool, projectId, reportRows);
      const reportSections: CableReportDeliverySummary[] =
        summary.deliverySummaries.length > 0
          ? summary.deliverySummaries
          : [
              {
                delivery: null,
                deliveryName: CABLE_REPORT_NO_DELIVERY_LABEL,
                cableCount: summary.cableCount,
                cableTypeCount: summary.cableTypeCount,
                totalDesignLength: summary.totalDesignLength,
                omittedMaterialCount: summary.omittedMaterialCount,
                missingDesignLengthMaterialCount: summary.missingDesignLengthMaterialCount,
                cableTypeSummaries: summary.cableTypeSummaries,
              },
            ];
      const materialTotals = buildCableReportMaterialTotals(summary);
      const materialInstallationDetailsByType =
        await listMaterialCableInstallationMaterialDetailsByTypes(
          pool,
          materialTotals.map((material) => material.name),
        );
      const cableTypeMetadataById = new Map<string, CableDetailsRow>();

      for (const row of reportRows) {
        if (!cableTypeMetadataById.has(row.cable_type_id)) {
          cableTypeMetadataById.set(row.cable_type_id, row);
        }
      }

      const summaryWorksheet = workbook.addWorksheet('Cables MTOs', {
        views: [{ state: 'frozen', ySplit: 2 }],
      });

      const cableTypeColumns = [
        { name: REPORT_OUTPUT_HEADERS.type, key: 'type', width: 26 },
        { name: REPORT_OUTPUT_HEADERS.purpose, key: 'purpose', width: 22 },
        { name: REPORT_OUTPUT_HEADERS.diameter, key: 'diameter', width: 18 },
        { name: REPORT_OUTPUT_HEADERS.material, key: 'material', width: 22 },
        { name: REPORT_OUTPUT_HEADERS.weight, key: 'weight', width: 18 },
        {
          name: REPORT_OUTPUT_HEADERS.description,
          key: 'description',
          width: 28,
        },
        {
          name: REPORT_OUTPUT_HEADERS.manufacturer,
          key: 'manufacturer',
          width: 22,
        },
        { name: REPORT_OUTPUT_HEADERS.partNo, key: 'partNo', width: 20 },
        { name: REPORT_OUTPUT_HEADERS.remarks, key: 'remarks', width: 24 },
        {
          name: REPORT_TOTALS_OUTPUT_HEADERS.cableCount,
          key: 'cableCount',
          width: 14,
        },
        {
          name: REPORT_TOTALS_OUTPUT_HEADERS.totalDesignLength,
          key: 'totalDesignLength',
          width: 22,
        },
      ] as const;

      const usedExcelTableNames = new Set<string>();
      let nextCableTypeTableRow = 1;

      for (const deliverySummary of reportSections) {
        const titleCell = summaryWorksheet.getCell(nextCableTypeTableRow, 1);
        titleCell.value = deliverySummary.deliveryName;
        titleCell.font = { bold: true, size: 14 };
        summaryWorksheet.getCell(nextCableTypeTableRow, 2).value =
          `${deliverySummary.cableCount} cables, ${deliverySummary.totalDesignLength} m`;
        nextCableTypeTableRow += 1;

        const cableTypeRows = buildCableTypeReportRows(
          deliverySummary.cableTypeSummaries,
          cableTypeMetadataById,
          materialCableTypeDetailsByName,
        );
        const tableRows =
          cableTypeRows.length > 0 ? cableTypeRows : [Array(cableTypeColumns.length).fill('')];
        const cableTypeTable = summaryWorksheet.addTable({
          name: createExcelTableName(deliverySummary.deliveryName, usedExcelTableNames, 'Delivery'),
          ref: `A${nextCableTypeTableRow}`,
          headerRow: true,
          totalsRow: false,
          style: {
            theme: 'TableStyleLight8',
            showFirstColumn: false,
            showLastColumn: false,
            showRowStripes: true,
            showColumnStripes: true,
          },
          columns: cableTypeColumns.map((column) => ({
            name: column.name,
            filterButton: true,
          })),
          rows: tableRows,
        });

        cableTypeTable.commit();
        nextCableTypeTableRow += tableRows.length + 2;
      }

      cableTypeColumns.forEach((column, index) => {
        const worksheetColumn = summaryWorksheet.getColumn(index + 1);
        worksheetColumn.width = column.width;

        if (column.key === 'diameter') {
          worksheetColumn.numFmt = '#,##0.00';
        }

        if (column.key === 'weight') {
          worksheetColumn.numFmt = '#,##0.000';
        }

        if (column.key === 'cableCount' || column.key === 'totalDesignLength') {
          worksheetColumn.numFmt = EXCEL_BUILT_IN_NUMBER_FORMAT;
        }
      });

      const materialWorksheet = workbook.addWorksheet('Material totals', {
        views: [{ state: 'frozen', ySplit: 2 }],
      });

      const materialColumns = [
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.type,
          key: 'type',
          width: 24,
        },
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.purpose,
          key: 'purpose',
          width: 22,
        },
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.material,
          key: 'material',
          width: 24,
        },
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.description,
          key: 'description',
          width: 32,
        },
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.manufacturer,
          key: 'manufacturer',
          width: 22,
        },
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.partNo,
          key: 'partNo',
          width: 20,
        },
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.totalQuantity,
          key: 'totalQuantity',
          width: 18,
        },
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.unit,
          key: 'unit',
          width: 12,
        },
        {
          name: REPORT_MATERIAL_TOTALS_OUTPUT_HEADERS.cableCount,
          key: 'cableCount',
          width: 14,
        },
      ] as const;

      let nextMaterialTableRow = 1;

      for (const deliverySummary of reportSections) {
        const titleCell = materialWorksheet.getCell(nextMaterialTableRow, 1);
        titleCell.value = deliverySummary.deliveryName;
        titleCell.font = { bold: true, size: 14 };
        materialWorksheet.getCell(nextMaterialTableRow, 2).value =
          `${deliverySummary.cableCount} cables, ${deliverySummary.totalDesignLength} m`;
        nextMaterialTableRow += 1;

        const deliveryMaterialTotals = buildCableReportMaterialTotals(deliverySummary);
        const materialRows = buildCableMaterialReportRows(
          deliveryMaterialTotals,
          materialInstallationDetailsByType,
        );
        const tableRows =
          materialRows.length > 0 ? materialRows : [Array(materialColumns.length).fill('')];
        const materialTable = materialWorksheet.addTable({
          name: createExcelTableName(
            `${deliverySummary.deliveryName}_MaterialTotals`,
            usedExcelTableNames,
            'MaterialTotals',
          ),
          ref: `A${nextMaterialTableRow}`,
          headerRow: true,
          totalsRow: false,
          style: {
            theme: 'TableStyleLight8',
            showFirstColumn: false,
            showLastColumn: false,
            showRowStripes: true,
            showColumnStripes: true,
          },
          columns: materialColumns.map((column) => ({
            name: column.name,
            filterButton: true,
          })),
          rows: tableRows,
        });

        materialTable.commit();
        nextMaterialTableRow += tableRows.length + 2;
      }

      materialColumns.forEach((column, index) => {
        const worksheetColumn = materialWorksheet.getColumn(index + 1);
        worksheetColumn.width = column.width;

        if (column.key === 'totalQuantity' || column.key === 'cableCount') {
          worksheetColumn.numFmt = '#,##0.###';
        }
      });
    } else if (exportView === 'change-tracker') {
      const result = await pool.query<CableWithTypeRow>(
        `
            ${selectCablesQuery}
            ${whereClause}
            ORDER BY ${sortExpression} ${normalizedSortDirection}, c.cable_id ASC;
          `,
        values,
      );

      const versionsByCableRecordId = await listCableVersionsByCableRecordIds(
        pool,
        result.rows.map((row: CableWithTypeRow) => row.id),
      );
      const worksheet = workbook.addWorksheet('Change tracker', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });
      const columns = [...CABLE_LIST_EXPORT_COLUMNS, ...CHANGE_TRACKER_REVISION_COLUMNS] as const;
      const autoLengths = await readCableAutoLengthViews(projectId, result.rows);
      const rows: ExcelExportCellValue[][] = result.rows.flatMap(
        (row: CableWithTypeRow): ExcelExportCellValue[][] => {
          const cableRow = buildCableListExportRow(row, autoLengths.get(row.id));
          const versions = versionsByCableRecordId.get(row.id) ?? [];

          if (versions.length === 0) {
            return [[...cableRow, ...Array(CHANGE_TRACKER_REVISION_COLUMNS.length).fill('')]];
          }

          return versions.map((version, index) => {
            const previousVersion = versions[index + 1] ?? null;

            return [
              ...cableRow,
              `v${version.versionNumber}`,
              version.revision ?? '',
              formatCableVersionChangeLabel(version),
              formatCableVersionUserLabel(version),
              formatDateTimeCell(version.changedAt),
              formatCableVersionFieldChanges(version, previousVersion),
            ];
          });
        },
      );

      const table = worksheet.addTable({
        name: 'ChangeTracker',
        ref: 'A1',
        headerRow: true,
        totalsRow: false,
        style: {
          theme: 'TableStyleLight8',
          showFirstColumn: false,
          showLastColumn: false,
          showRowStripes: true,
          showColumnStripes: true,
        },
        columns: columns.map((column) => ({
          name: column.name,
          filterButton: true,
        })),
        rows: rows.length > 0 ? rows : [Array(columns.length).fill('')],
      });

      table.commit();

      columns.forEach((column, index) => {
        const worksheetColumn = worksheet.getColumn(index + 1);
        worksheetColumn.width = column.width;
        if (column.key === 'diameter') {
          worksheetColumn.numFmt = '#,##0.00';
        }
        if (column.key === 'weight') {
          worksheetColumn.numFmt = '#,##0.000';
        }
        if (column.key === 'designLength' || column.key === 'autoCalculatedLength') {
          worksheetColumn.numFmt = '#,##0';
        }
        if (column.key === 'trackerChangedAt') {
          worksheetColumn.numFmt = 'dd-mm-yyyy hh:mm';
        }
        if (column.key === 'trackerFieldChanges') {
          worksheetColumn.alignment = { wrapText: true, vertical: 'top' };
        }
      });
    } else {
      const result = await pool.query<CableWithTypeRow>(
        `
            ${selectCablesQuery}
            ${whereClause}
            ORDER BY c.cable_id ASC;
          `,
        values,
      );

      const worksheet = workbook.addWorksheet('Cables', {
        views: [{ state: 'frozen', ySplit: 1 }],
      });

      const relations = new Map<string, [string, string]>();
      if (equipmentId) {
        try {
          const scoped = await scopedCables(pool, projectId, equipmentId, result.rows);
          result.rows = scoped.map(({ cable, relation, reason }) => {
            relations.set(cable.id, [relation, reason]);
            return cable;
          });
        } catch (error) {
          if (!(error instanceof EquipmentError)) throw error;
          res.status(error.status).json({ error: error.message });
          return;
        }
      }
      let columnIndexes = CABLE_LIST_EXPORT_COLUMNS.map((_, index) => index);
      if (!equipmentId && req.query.columns !== undefined) {
        const parsed = cableListColumnsSchema.safeParse({
          columns: typeof req.query.columns === 'string' ? req.query.columns.split(',') : null,
        });
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.flatten() });
          return;
        }
        const selectedColumns = new Set<string>(parsed.data.columns);
        const exportKeys: Record<string, string> = {
          typeName: 'type',
          diameterMm: 'diameter',
          weightKgPerM: 'weight',
        };
        columnIndexes = CABLE_LIST_COLUMN_IDS.flatMap((id) => {
          if (!selectedColumns.has(id)) return [];
          const index = CABLE_LIST_EXPORT_COLUMNS.findIndex(
            (column) => column.key === (exportKeys[id] ?? id),
          );
          return index === -1 ? [] : [index];
        });
      }
      const columns = [
        ...columnIndexes.map((index) => CABLE_LIST_EXPORT_COLUMNS[index]),
        ...(equipmentId ? [{ name: 'Relation', key: 'relation', width: 32 }, { name: 'Via / Reason', key: 'reason', width: 42 }] : []),
      ];
      const hasIdColumn = columns.some((column) => column.key === 'cableId');
      const autoLengths = await readCableAutoLengthViews(projectId, result.rows);
      const routingViews = await readCableRoutingViews(pool, projectId, result.rows.flatMap(row => row.id ? [row.id] : []));
      const rows = [...result.rows].sort((a, b) => a.cable_id - b.cable_id).map((row) => {
        const values = buildCableListExportRow(row, autoLengths.get(row.id));
        return [...columnIndexes.map((index) => values[index]), ...(relations.get(row.id) ?? [])];
      });

      const table = worksheet.addTable({
        name: 'Cables',
        ref: 'A1',
        headerRow: true,
        totalsRow: false,
        style: {
          theme: 'TableStyleLight8',
          showFirstColumn: false,
          showLastColumn: false,
          showRowStripes: true,
          showColumnStripes: true,
        },
        columns: columns.map((column) => ({
          name: column.name,
          filterButton: true,
        })),
        rows: rows.length > 0 ? rows : [Array(columns.length).fill('')],
      });

      table.commit();
      const routeIndex = columns.findIndex(column => column.key === 'routing');
      if (routeIndex >= 0) [...result.rows].sort((a,b) => a.cable_id-b.cable_id).forEach((row,index) => {
        styleCableRoutingCell(worksheet.getCell(index+2,routeIndex+1), {routing:row.routing,...routingViews.get(row.id)});
      });

      columns.forEach((column, index) => {
        const worksheetColumn = worksheet.getColumn(index + 1);
        worksheetColumn.width = column.width;
        if (column.key === 'diameter') {
          worksheetColumn.numFmt = '#,##0.00';
        }
        if (column.key === 'weight') {
          worksheetColumn.numFmt = '#,##0.000';
        }
        if (['pullDate','connectedFrom','connectedTo','tested'].includes(column.key)) worksheetColumn.numFmt = 'yyyy-mm-dd';
        if (column.key === 'installLength') worksheetColumn.numFmt = '#,##0.00';
        if (column.key === 'designLength' || column.key === 'autoCalculatedLength') {
          worksheetColumn.numFmt = '#,##0';
        }
      });

      if (hasIdColumn) {
        columns.forEach((column, index) => {
          worksheet.getColumn(index + 1).protection = { locked: column.key === 'cableId' };
        });
        await worksheet.protect('123', {
          autoFilter: true,
          formatCells: true,
          formatColumns: true,
          formatRows: true,
        });
      }
    }

    const buffer = await writeExcelWorkbook(workbook);

    const projectSegment = sanitizeFileSegment(project.project_number);
    const fileSuffix =
      exportView === 'report'
        ? requestedMto
          ? `cables-report-${sanitizeFileSegment(requestedMto)}`
          : 'cables-report'
        : exportView === 'change-tracker'
          ? 'change-tracker'
          : 'cable-list';
    const fileName = `${projectSegment}-${fileSuffix}.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

    res.send(Buffer.from(buffer));
  } catch (error) {
    console.error('Export cables error', error);
    res.status(500).json({ error: 'Failed to export cables' });
  }
});

cablesRouter.get('/template', authenticate, async (req: Request, res: Response): Promise<void> => {
  const viewParam = typeof req.query.view === 'string' ? req.query.view.toLowerCase() : undefined;
  const exportView = viewParam === 'report' ? 'report' : 'list';

  try {
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet(exportView === 'report' ? 'Cables MTOs' : 'Cables', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });

    const columns =
      exportView === 'report'
        ? ([
            {
              name: REPORT_OUTPUT_HEADERS.cableId,
              key: 'cableId',
              width: 18,
            },
            { name: REPORT_OUTPUT_HEADERS.tag, key: 'tag', width: 20 },
            { name: REPORT_OUTPUT_HEADERS.type, key: 'type', width: 26 },
            { name: REPORT_OUTPUT_HEADERS.purpose, key: 'purpose', width: 22 },
            { name: REPORT_OUTPUT_HEADERS.diameter, key: 'diameter', width: 18 },
            { name: REPORT_OUTPUT_HEADERS.material, key: 'material', width: 22 },
            { name: REPORT_OUTPUT_HEADERS.weight, key: 'weight', width: 18 },
            {
              name: REPORT_OUTPUT_HEADERS.description,
              key: 'description',
              width: 28,
            },
            {
              name: REPORT_OUTPUT_HEADERS.manufacturer,
              key: 'manufacturer',
              width: 22,
            },
            { name: REPORT_OUTPUT_HEADERS.partNo, key: 'partNo', width: 20 },
            { name: REPORT_OUTPUT_HEADERS.remarks, key: 'remarks', width: 24 },
          ] as const)
        : ([
            { name: INPUT_HEADERS.cableId, key: 'cableId', width: 18 },
            { name: INPUT_HEADERS.revision, key: 'revision', width: 14 },
            { name: INPUT_HEADERS.mto, key: 'mto', width: 20 },
            { name: INPUT_HEADERS.tag, key: 'tag', width: 20 },
            { name: INPUT_HEADERS.type, key: 'type', width: 28 },
            {
              name: INPUT_HEADERS.fromLocation,
              key: 'fromLocation',
              width: 26,
            },
            {
              name: INPUT_HEADERS.toLocation,
              key: 'toLocation',
              width: 26,
            },
            {
              name: INPUT_HEADERS.delivery,
              key: 'delivery',
              width: 24,
            },
            {
              name: LIST_OUTPUT_HEADERS.routing,
              key: 'routing',
              width: 24,
            },
            {
              name: INPUT_HEADERS.designLength,
              key: 'designLength',
              width: 18,
            },
            ...Object.entries(CABLE_EXECUTION_EXCEL_COLUMNS).map(([key, column]) => ({name:column.header,key,width:20})),
          ] as const);

    const table = worksheet.addTable({
      name: exportView === 'report' ? 'CablesReport' : 'Cables',
      ref: 'A1',
      headerRow: true,
      totalsRow: false,
      style: {
        theme: 'TableStyleLight8',
        showFirstColumn: false,
        showLastColumn: false,
        showRowStripes: true,
        showColumnStripes: true,
      },
      columns: columns.map((column) => ({
        name: column.name,
        filterButton: true,
      })),
      rows: [Array(columns.length).fill('')],
    });

    table.commit();

    columns.forEach((column, index) => {
      worksheet.getColumn(index + 1).width = column.width;
      if (['pullDate','connectedFrom','connectedTo','tested'].includes(column.key)) worksheet.getColumn(index+1).numFmt = 'yyyy-mm-dd';
      if (column.key === 'designLength' || column.key === 'installLength') {
        worksheet.getColumn(index + 1).numFmt = '#,##0';
      }
    });

    const buffer = await workbook.xlsx.writeBuffer();

    const fileSuffix = exportView === 'report' ? 'cables-report' : 'cable-list';
    const fileName = `${fileSuffix}-template.xlsx`;

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

    res.send(Buffer.from(buffer));
  } catch (error) {
    console.error('Generate cables template error', error);
    res.status(500).json({ error: 'Failed to generate template' });
  }
});

export { cablesRouter };
