import type { ProjectChangeLogEntry } from './project';
import type { MaterialCableType } from './material';
import type { FileUploader } from './user';
import type { CableRoutingReadView } from '../../../shared/cableRoutingView';
import type { AutoLengthView } from '../../../shared/pathfinderAutoLength';

export const CABLE_MTO_OPTIONS = ['MV', 'LV', 'Instrumentation', 'Control'] as const;

export type CableMtoOption = (typeof CABLE_MTO_OPTIONS)[number];

export type CableType = {
  changeLog?: ProjectChangeLogEntry[];
  id: string;
  projectId: string;
  name: string;
  sourceMaterialCableTypeId?: string;
  tag: string | null;
  purpose: string | null;
  diameterMm: number | null;
  weightKgPerM: number | null;
  fromLocation: string | null;
  toLocation: string | null;
  routing: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Cable = {
  id: string;
  projectId: string;
  cableId: number;
  revision: string | null;
  mto: CableMtoOption | null;
  tag: string | null;
  cableTypeId: string;
  typeName: string;
  purpose: string | null;
  diameterMm: number | null;
  weightKgPerM: number | null;
  fromLocation: string | null;
  toLocation: string | null;
  routing: string | null;
  remarks?: string | null;
  delivery: string | null;
  designLength: number | null;
  installLength: number | null;
  pullDate: string | null;
  connectedFrom: string | null;
  connectedTo: string | null;
  tested: string | null;
  createdAt: string;
  updatedAt: string;
} & Partial<Readonly<AutoLengthView>> & Partial<Readonly<CableRoutingReadView>>;

export type CableVersionChangeType = 'create' | 'update';

export type CableVersionChangeSource = 'manual' | 'import' | 'pathfinder';

export type CableVersion = {
  id: string;
  cableRecordId: string;
  versionNumber: number;
  changeType: CableVersionChangeType;
  changeSource: CableVersionChangeSource;
  cableId: number;
  revision: string | null;
  mto: CableMtoOption | null;
  tag: string | null;
  cableTypeId: string;
  typeName: string;
  fromLocation: string | null;
  toLocation: string | null;
  routing: string | null;
  remarks?: string | null;
  delivery: string | null;
  designLength: number | null;
  installLength: number | null;
  pullDate: string | null;
  connectedFrom: string | null;
  connectedTo: string | null;
  tested: string | null;
  changedAt: string;
  changedBy: FileUploader | null;
};

export type CableTypeInput = {
  name: string;
  tag?: string | null;
  purpose?: string | null;
  diameterMm?: number | null;
  weightKgPerM?: number | null;
  fromLocation?: string | null;
  toLocation?: string | null;
  routing?: string | null;
};

export type CableInput = {
  manualRoutingProtected?: boolean;
  expectedCableWriteRevision?: string;
  expectedRoutingControlRevision?: string;
  executionUnlockReason?: string;
  cableId: number;
  revision?: string | null;
  mto?: CableMtoOption | null;
  tag?: string | null;
  cableTypeId: string;
  fromLocation?: string | null;
  toLocation?: string | null;
  routing?: string | null;
  remarks?: string | null;
  delivery?: string | null;
  designLength?: number | null;
  installLength?: number | null;
  pullDate?: string | null;
  connectedFrom?: string | null;
  connectedTo?: string | null;
  tested?: string | null;
};

export type CableImportSummary = {
  inserted: number;
  updated: number;
  unchanged?: number;
  skipped: number;
};

export type CableSortColumn =
  | 'tag'
  | 'typeName'
  | 'fromLocation'
  | 'toLocation'
  | 'routing'
  | 'delivery';

export type CableSortDirection = 'asc' | 'desc';

export type CableTypeDefaultMaterial = {
  id: string;
  cableTypeId: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  remarks: string | null;
  sourceKind: 'manual' | 'standard-material' | null;
  sourceMasterMaterialId: string | null;
  sourceStandardMaterialAssignmentIds: string[];
  createdAt: string;
  updatedAt: string;
};

export type CableTypeDefaultMaterialMutationResult = {
  defaultMaterial: CableTypeDefaultMaterial;
  changeLogEntry: ProjectChangeLogEntry | null;
};

export type CableTypeDefaultMaterialInput = {
  sourceMaterialId: string;
};

export type CableTypeDefaultMaterialUpdateInput = {
  quantity?: number | null;
  unit?: string | null;
  remarks?: string | null;
};

export type CableMaterialSource = 'default' | 'manual';

export type CableMaterial = {
  id: string;
  cableId: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  remarks: string | null;
  source: CableMaterialSource | null;
  cableTypeDefaultMaterialId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CableMaterialInput = {
  name: string;
  quantity?: number | null;
  unit?: string | null;
  remarks?: string | null;
};

export type CableTypeDetails = {
  mutationRevision?: number;
  cableType: CableType;
  materialCableType: MaterialCableType | null;
  defaultMaterials: CableTypeDefaultMaterial[];
  cableCount: number;
};

export type CableDetails = {
  changeLog?: ProjectChangeLogEntry[];
  cable: Cable;
  materialCableType: MaterialCableType | null;
  cableTypeDefaultMaterials: CableTypeDefaultMaterial[];
  cableMaterials: CableMaterial[];
};

export type CableMaterialSyncSummary = {
  added: number;
  updated: number;
  removed: number;
  hasChanges: boolean;
};

export type CableReportMaterialSummary = {
  materialKey?: string;
  name: string;
  unit: string;
  totalQuantity: number;
  cableCount: number;
  missingDesignLengthCount: number;
};

export type CableReportCableTypeSummary = {
  cableTypeId: string;
  typeName: string;
  cableCount: number;
  totalDesignLength: number;
  materials: CableReportMaterialSummary[];
};

export type CableReportSummaryCore = {
  cableCount: number;
  cableTypeCount: number;
  totalDesignLength: number;
  omittedMaterialCount: number;
  missingDesignLengthMaterialCount: number;
  cableTypeSummaries: CableReportCableTypeSummary[];
};

export type CableReportDeliverySummary = CableReportSummaryCore & {
  delivery: string | null;
  deliveryName: string;
};

export type CableReportSummary = CableReportSummaryCore & {
  deliverySummaries: CableReportDeliverySummary[];
};
