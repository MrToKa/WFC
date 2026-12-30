import type { ProjectChangeLogEntry } from './project';
import type { TrayAutoLengthReference, TrayLengthCalculation, TrayLengthSource } from '../../../shared/trayAutoLength';

export type { TrayAutoLengthMeasurement, TrayAutoLengthReference, TrayLengthCalculation, TrayLengthSource } from '../../../shared/trayAutoLength';

import type { MaterialTray, MaterialLoadCurve } from './material';

export type TrayMaterialSnapshot = {
  schemaVersion: 1;
  capturedAt: string;
  material: MaterialTray;
  loadCurve: MaterialLoadCurve | null;
  imageAvailable: boolean;
};

export type Tray = {
  changeLog?: ProjectChangeLogEntry[];
  id: string;
  projectId: string;
  name: string;
  type: string | null;
  purpose: string | null;
  widthMm: number | null;
  heightMm: number | null;
  lengthMm: number | null;
  lengthSource?: TrayLengthSource;
  lengthCalculation?: TrayLengthCalculation | null;
  includeGroundingCable: boolean;
  groundingCableTypeId: string | null;
  useTrefoilClamps?: boolean;
  trefoilClampSpacingMm?: number;
  materialSnapshot?: TrayMaterialSnapshot | null;
  materialSnapshotStatus?: 'captured' | 'unknown';
  createdAt: string;
  updatedAt: string;
};

export type TrayInput = {
  name: string;
  type?: string | null;
  purpose?: string | null;
  widthMm?: number | null;
  heightMm?: number | null;
  lengthMm?: number | null;
  lengthSource?: TrayLengthSource;
  autoLengthReference?: TrayAutoLengthReference;
  approvedManualLengthMm?: number;
  includeGroundingCable?: boolean;
  groundingCableTypeId?: string | null;
  useTrefoilClamps?: boolean;
  trefoilClampSpacingMm?: number;
};
