import type { DrawingTray as Tray, DrawingCable as Cable, DrawingContext, DrawingCanvas, CategoryModes, CustomBundleRange, DrawingCategoryKey, PurposeModes, CablePlacement, DrawingDiagnostic } from './types.js';
import { DEFAULT_CATEGORY_MODES, DRAWING_CATEGORY_ORDER, drawingPurposeKey } from './types.js';
import { DEFAULT_RANGE_BOUNDS } from './ranges.js';
import { createRecordingCanvas, replayDrawingCommands } from './recording.js';
import { findCustomBundleRange, getBundleRangeLabel } from './ranges.js';
import { selectTrefoilClamp, type TrefoilClamp, type TrefoilClampGroup } from './trefoilClamps.js';
import {
  drawTrefoilClamp as drawVulcanTrefoilClamp,
  getTrefoilClampBaseHeightMm,
  getTrefoilClampHorizontalLayout,
} from './trefoilClampDrawing.js';

const TrayConstants = {
  canvasMargin: 50,
  textPadding: 40,
  defaultRungHeightMm: 15,
  defaultSpacingMm: 15,
  defaultCableDiameterMm: 1,
  cablePurposes: {
    power: 'power',
    control: 'control',
    mv: 'mv',
    vfd: 'vfd',
  },
  trayPurposes: {
    typeB: 'type b',
    typeBC: 'type bc',
  },
  bundleTypes: {
    range0_8: '0-8',
    range8_1_15: '8.1-15',
    range15_1_21: '15.1-21',
    range21_1_30: '21.1-30',
    range30_1_40: '30.1-40',
    range40_1_45: '40.1-45',
    range45_1_60: '45.1-60',
    range60Plus: '60+',
  },
} as const;

const isGroundingPurpose = (purpose: string | null | undefined): boolean =>
  typeof purpose === 'string' && purpose.trim().toLowerCase().includes('ground');

export type CableBundleMap = Record<string, Record<string, Cable[]>>;



export type ProjectLayoutConfig = {
  maxRows: number;
  maxColumns: number;
  bundleSpacing: '0' | '1D' | '2D';
  cableSpacing: number;
  trefoil: boolean;
  trefoilSpacingBetweenBundles: boolean;
  applyPhaseRotation: boolean;
  bundleMaxRowsByKey?: Record<string, number>;
};

export type CategoryLayoutConfig = Record<Exclude<DrawingCategoryKey, 'generic'>, ProjectLayoutConfig>;
export type DrawingLayoutConfig = CategoryLayoutConfig & { generic?: ProjectLayoutConfig };

type TrefoilGroup = { kind: 'trefoil'; cables: Cable[] } | { kind: 'normal'; cables: Cable[] };

type TrefoilGeometry = {
  positions: Array<{ cable: Cable; left: number; bottomOffset: number }>;
  widthPx: number;
  clamp: TrefoilClamp | null;
};

export const determineCableDiameterGroup = (diameter: number | null | undefined): string => {
  if (diameter === null || diameter === undefined || Number.isNaN(diameter) || diameter <= 0) {
    return TrayConstants.bundleTypes.range0_8;
  }

  if (diameter <= 8) return TrayConstants.bundleTypes.range0_8;
  if (diameter <= 15) return TrayConstants.bundleTypes.range8_1_15;
  if (diameter <= 21) return TrayConstants.bundleTypes.range15_1_21;
  if (diameter <= 30) return TrayConstants.bundleTypes.range21_1_30;
  if (diameter <= 40) return TrayConstants.bundleTypes.range30_1_40;
  if (diameter <= 45) return TrayConstants.bundleTypes.range40_1_45;
  if (diameter <= 60) return TrayConstants.bundleTypes.range45_1_60;
  return TrayConstants.bundleTypes.range60Plus;
};

/**
 * Determines the cable diameter group using custom ranges if provided.
 * Falls back to default bundle types if no matching custom range is found.
 */
export const determineCableDiameterGroupWithCustomRanges = (
  diameter: number | null | undefined,
  customRanges?: CustomBundleRange[],
): string => {
  if (diameter === null || diameter === undefined || Number.isNaN(diameter) || diameter <= 0) {
    return TrayConstants.bundleTypes.range0_8;
  }

  // Try custom ranges first if provided
  if (customRanges && customRanges.length > 0) {
    const customLabel = findCustomBundleRange(diameter, customRanges);
    if (customLabel) {
      return customLabel;
    }
  }

  // Fall back to default bundle types
  return determineCableDiameterGroup(diameter);
};

/**
 * Gets all unique bundle keys from custom ranges.
 * Useful for iterating over custom bundles.
 */
export const getCustomBundleKeys = (customRanges: CustomBundleRange[]): string[] =>
  customRanges.map(getBundleRangeLabel);

/**
 * Exports the default bundle types for external use.
 */
export const DEFAULT_BUNDLE_TYPES = TrayConstants.bundleTypes;

const getCableDiameter = (cable: Cable): number => {
  if (
    typeof cable.diameterMm === 'number' &&
    !Number.isNaN(cable.diameterMm) &&
    cable.diameterMm > 0
  ) {
    return cable.diameterMm;
  }
  return TrayConstants.defaultCableDiameterMm;
};

const sumCableWidthsPx = (cables: Cable[], scale: number, spacingMm: number): number =>
  cables.reduce((total, cable) => total + (getCableDiameter(cable) + spacingMm) * scale, 0);

/**
 * Redistributes cables that would fit in a single column to multiple columns.
 * This creates a more compact and visually balanced layout.
 *
 * Rules:
 * - 2 cables: 1 row, 2 columns (already handled elsewhere)
 * - 3 cables: 2 rows, 2 columns (2 + 1)
 * - 4 cables: 2 rows, 2 columns (2 + 2)
 * - 5 cables: 2 rows, 3 columns (2 + 2 + 1) or 3 rows, 2 columns (3 + 2)
 * - 6 cables: 2 rows, 3 columns (2 + 2 + 2) or 3 rows, 2 columns (3 + 3)
 * - 7 cables: 3 rows, 3 columns (2 + 2 + 3) or (3 + 2 + 2)
 * - etc.
 *
 * The function tries to keep rows at 2 when possible, expanding columns as needed.
 */
const redistributeSingleColumnLayout = (
  cableCount: number,
  currentRows: number,
  currentColumns: number,
  purpose: string,
): { rows: number; columns: number } => {
  // Only apply if cables would fit in a single column and there are more than 2 cables
  if (currentColumns !== 1 || cableCount <= 2) {
    return { rows: currentRows, columns: currentColumns };
  }

  // Don't apply to MV cables - they have different layout rules
  if (purpose === TrayConstants.cablePurposes.mv) {
    return { rows: currentRows, columns: currentColumns };
  }

  // Calculate optimal distribution preferring 2 rows when possible
  // For 3-4 cables: 2 columns
  // For 5-6 cables: 3 columns (or 2 columns with 3 rows)
  // For 7-9 cables: 3 columns with 3 rows
  // etc.

  let targetRows = 2;
  let targetColumns = Math.ceil(cableCount / targetRows);

  // If we'd need more than 3-4 columns with 2 rows, try 3 rows instead
  if (targetColumns > 4 && cableCount <= 9) {
    targetRows = 3;
    targetColumns = Math.ceil(cableCount / targetRows);
  }

  // Ensure we have at least enough capacity
  while (targetRows * targetColumns < cableCount) {
    targetColumns++;
  }

  return { rows: targetRows, columns: targetColumns };
};

export type TrayLayoutSummary = {
  spacingMm: number;
  totalCableWidthMm: number;
  occupiedWidthWithBundleSpacingMm: number;
  occupiedWidthWithoutBundleSpacingMm: number;
  bundleSpacingContributionMm: number;
  segmentCount: number;
  hasBottomRow: boolean;
  trefoilClamps?: TrefoilClampGroup[];
  centralFreeGapMm?: number;
  overflowMm?: number;
  leftOccupiedWidthMm?: number;
  rightOccupiedWidthMm?: number;
};

class TrayDrawingData {
  categoryModes: CategoryModes = { ...DEFAULT_CATEGORY_MODES };
  purposeModes: PurposeModes = {};
  customRanges: Partial<Record<DrawingCategoryKey, CustomBundleRange[]>> = {};
  placements: CablePlacement[] = [];
  diagnostics: DrawingDiagnostic[] = [];
  currentCategory: DrawingCategoryKey = 'power';
  currentSide: 'left' | 'right' = 'left';
  categoryByCableId = new Map<string, DrawingCategoryKey>();
  sideSegments: Record<'left' | 'right', Array<{ leftPx: number; rightPx: number }>> = { left: [], right: [] };
  tray: Tray;
  cablesOnTray: Cable[];
  cableDisplayNumberById: Map<string, number>;
  cableBundles: CableBundleMap;
  canvasScale: number;
  spacingMm: number;
  layoutConfig: DrawingLayoutConfig;
  trayHeightMm: number;
  rungHeightMm: number;
  usableTrayHeightMm: number;
  useTrefoilClamps: boolean;
  originY: number;
  trefoilClamps: TrefoilClampGroup[] = [];
  clampFootprints: Array<{ leftPx: number; rightPx: number }> = [];
  bottomRowPowerCables: Cable[] = [];
  bottomRowVFDCables: Cable[] = [];
  bottomRowControlCables: Cable[] = [];
  powerRightEdgePx = Number.NEGATIVE_INFINITY;
  vfdLeftEdgePx = Number.POSITIVE_INFINITY;
  controlLeftEdgePx = Number.POSITIVE_INFINITY;

  // Track actual drawn positions for accurate separator placement
  leftSideRightEdgePx = 0;
  rightSideLeftEdgePx = 0;
  bottomRowSegments: Record<string, Array<{ leftPx: number; rightPx: number }>> = {
    [TrayConstants.cablePurposes.power]: [],
    [TrayConstants.cablePurposes.vfd]: [],
    [TrayConstants.cablePurposes.control]: [],
    [TrayConstants.cablePurposes.mv]: [],
  };

  constructor(
    tray: Tray,
    cablesOnTray: Cable[],
    cableBundles: CableBundleMap | undefined,
    canvasScale: number,
    spacingMm: number,
    layoutConfig: DrawingLayoutConfig,
    rungHeightMm: number,
    useTrefoilClamps: boolean,
  ) {
    this.tray = tray;
    this.cablesOnTray = cablesOnTray;
    this.cableDisplayNumberById = new Map(
      [...cablesOnTray]
        .sort((a, b) => a.cableId - b.cableId)
        .map((cable, index) => [cable.id, index + 1]),
    );
    this.cableBundles = cableBundles ?? {};
    this.canvasScale = canvasScale;
    this.spacingMm = spacingMm;
    this.layoutConfig = layoutConfig;
    const rawTrayHeight =
      typeof tray.heightMm === 'number' && Number.isFinite(tray.heightMm) && tray.heightMm > 0
        ? tray.heightMm
        : 0;
    const normalisedRung =
      typeof rungHeightMm === 'number' && Number.isFinite(rungHeightMm) && rungHeightMm >= 0
        ? rungHeightMm
        : TrayConstants.defaultRungHeightMm;
    this.trayHeightMm = rawTrayHeight;
    this.rungHeightMm = rawTrayHeight > 0 ? Math.min(normalisedRung, rawTrayHeight) : 0;
    this.usableTrayHeightMm = Math.max(this.trayHeightMm - this.rungHeightMm, 0);
    this.useTrefoilClamps = useTrefoilClamps;
    const maxClampHeightMm =
      useTrefoilClamps && Object.values(layoutConfig).some((config) => config.trefoil)
        ? cablesOnTray.reduce(
            (height, cable) =>
              Math.max(
                height,
                selectTrefoilClamp([cable.diameterMm, cable.diameterMm, cable.diameterMm])
                  ?.heightMm ?? 0,
              ),
            0,
          )
        : 0;
    this.originY =
      TrayConstants.canvasMargin +
      Math.max(0, maxClampHeightMm - this.usableTrayHeightMm) * canvasScale;
  }

  clearBottomRowCables() {
    this.trefoilClamps = [];
    this.clampFootprints = [];
    this.bottomRowPowerCables = [];
    this.bottomRowVFDCables = [];
    this.bottomRowControlCables = [];
    this.powerRightEdgePx = Number.NEGATIVE_INFINITY;
    this.vfdLeftEdgePx = Number.POSITIVE_INFINITY;
    this.controlLeftEdgePx = Number.POSITIVE_INFINITY;
    this.leftSideRightEdgePx = 0;
    this.rightSideLeftEdgePx = 0;
    for (const key of Object.keys(this.bottomRowSegments)) {
      this.bottomRowSegments[key] = [];
    }
  }

  recordBottomRowSegment(purpose: string, leftPx: number, rightPx: number) {
    if (!Number.isFinite(leftPx) || !Number.isFinite(rightPx)) {
      return;
    }

    const normalizedPurpose = purpose.trim().toLowerCase();
    if (!normalizedPurpose) {
      return;
    }

    const left = Math.min(leftPx, rightPx);
    const right = Math.max(leftPx, rightPx);
    if (right - left <= 0) {
      return;
    }

    if (!this.bottomRowSegments[normalizedPurpose]) {
      this.bottomRowSegments[normalizedPurpose] = [];
    }

    this.bottomRowSegments[normalizedPurpose].push({ leftPx: left, rightPx: right });
  }

  getAllBottomRowSegments(): Array<{ leftPx: number; rightPx: number }> {
    return Object.values(this.bottomRowSegments).flat();
  }

  recordTrefoilGroup(cables: Cable[]): TrefoilClamp | null {
    const clamp = selectTrefoilClamp(cables.map((cable) => cable.diameterMm));
    this.trefoilClamps.push({ cables, clamp });
    return clamp;
  }
}

type PowerResult = { leftStartX: number; bottomStartY: number };
type ControlResult = { rightStartX: number; bottomStartY: number };

/** A reversed cable shares the same route only when its whole tray sequence reverses.
 * Trefoil and phase rotation keep the original directional circuit identity. */
function circuitKey(cable: Cable, ordinary: boolean): string | null {
  let from = cable.fromLocation?.normalize('NFC').trim().toUpperCase();
  let to = cable.toLocation?.normalize('NFC').trim().toUpperCase();
  if (!from || !to) return null;
  const path = cable.routing?.trim().replace(/^\/|\/$/g, '');
  if (ordinary && (!path || !cable.diameterMm || !cable.cableTypeId)) return null;
  const codes = path?.split('/').map(code => code.trim().toUpperCase()) ?? [];
  if (codes.some(code => !code)) return null;
  if (ordinary && from > to) {
    [from, to] = [to, from];
    codes.reverse();
  }
  return JSON.stringify([from, to, codes, drawingPurposeKey(cable.purpose), cable.mto ?? null, cable.cableTypeId ?? null]);
}

/** Only exchange equal-diameter ordinary slots. This preserves the positions, clearances
 * and dimensions calculated by each packing family, including its row and side limits. */
function groupOrdinaryCables(cables: Cable[]): Cable[] {
  const result: Cable[] = [];
  for (let start = 0; start < cables.length;) {
    const diameter = getCableDiameter(cables[start]);
    const bundles = new Map<string | Cable, Cable[]>();
    let end = start;
    while (end < cables.length && getCableDiameter(cables[end]) === diameter) {
      const cable = cables[end++];
      const key = circuitKey(cable, true) ?? cable;
      const bundle = bundles.get(key);
      if (bundle) bundle.push(cable);
      else bundles.set(key, [cable]);
    }
    for (const bundle of bundles.values()) result.push(...bundle);
    start = end;
  }
  return result;
}

class CableBundleDrawer {
  private splitTrefoilGroups(cables: Cable[], trefoilEnabled: boolean): TrefoilGroup[] {
    if (!trefoilEnabled || cables.length < 3) {
      return cables.length > 0 ? [{ kind: 'normal', cables }] : [];
    }

    const groupsByKey = new Map<string, number[]>();

    cables.forEach((cable, index) => {
      const key = circuitKey(cable, false);
      if (!key) return;
      if (!groupsByKey.has(key)) {
        groupsByKey.set(key, []);
      }
      groupsByKey.get(key)!.push(index);
    });

    const startToTrefoil = new Map<number, Cable[]>();
    const skipIndices = new Set<number>();

    for (const indices of groupsByKey.values()) {
      const sortedIndices = [...indices].sort((a, b) => a - b);
      if (sortedIndices.length % 3 !== 0) {
        continue;
      }
      for (let i = 0; i + 2 < sortedIndices.length; i += 3) {
        const clusterIndices = sortedIndices.slice(i, i + 3);
        const clusterCables = clusterIndices.map((idx) => cables[idx]);
        const start = clusterIndices[0];
        startToTrefoil.set(start, clusterCables);
        for (let j = 1; j < clusterIndices.length; j++) {
          skipIndices.add(clusterIndices[j]);
        }
      }
    }

    const result: TrefoilGroup[] = [];
    let normalBuffer: Cable[] = [];

    for (let i = 0; i < cables.length; i++) {
      if (skipIndices.has(i)) {
        continue;
      }

      const trefoilCluster = startToTrefoil.get(i);
      if (trefoilCluster) {
        if (normalBuffer.length > 0) {
          result.push({ kind: 'normal', cables: normalBuffer });
          normalBuffer = [];
        }
        result.push({ kind: 'trefoil', cables: trefoilCluster });
        continue;
      }

      normalBuffer.push(cables[i]);
    }

    if (normalBuffer.length > 0) {
      result.push({ kind: 'normal', cables: normalBuffer });
    }

    return result;
  }

  private canApplyPhaseRotationGroup(cables: Cable[], purpose: string): boolean {
    const key = cables.length ? circuitKey(cables[0], false) : null;
    if (!key || !cables.every(cable => circuitKey(cable, false) === key)) return false;
    if (purpose === TrayConstants.cablePurposes.mv) return true;

    if (
      purpose !== TrayConstants.cablePurposes.power &&
      purpose !== TrayConstants.cablePurposes.vfd
    ) {
      return false;
    }

    if (cables.length < 3 || cables.length % 3 !== 0) {
      return false;
    }

    return true;
  }

  private updateSeparatorBounds(
    _data: TrayDrawingData,
    _purpose: string,
    _leftEdgePx: number,
    _rightEdgePx: number,
  ) {
    if (!Number.isFinite(_leftEdgePx) || !Number.isFinite(_rightEdgePx)) return;
    if (_data.currentSide === 'left') _data.leftSideRightEdgePx = Math.max(_data.leftSideRightEdgePx, _rightEdgePx);
    else _data.rightSideLeftEdgePx = _data.rightSideLeftEdgePx === 0 ? _leftEdgePx : Math.min(_data.rightSideLeftEdgePx, _leftEdgePx);
  }

  private computeTrefoilGeometry(
    data: TrayDrawingData,
    cables: Cable[],
  ): ({ success: true } & TrefoilGeometry) | { success: false } {
    if (cables.length !== 3) {
      return { success: false };
    }

    const [c1, c2, c3] = cables;
    const r1 = (getCableDiameter(c1) * data.canvasScale) / 2;
    const r2 = (getCableDiameter(c2) * data.canvasScale) / 2;
    const r3 = (getCableDiameter(c3) * data.canvasScale) / 2;

    if (!Number.isFinite(r1) || !Number.isFinite(r2) || !Number.isFinite(r3)) {
      return { success: false };
    }

    const internalSpacingPx = data.useTrefoilClamps ? 0 : data.spacingMm * data.canvasScale;

    const x1 = r1;
    const y1 = -r1;

    const x2 = x1 + r1 + r2 + internalSpacingPx;
    const y2 = -r2;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const d = Math.hypot(dx, dy);
    if (d < 1e-6) {
      return { success: false };
    }

    // Add spacing between bottom and top cables
    const R1 = r1 + r3 + internalSpacingPx;
    const R2 = r2 + r3 + internalSpacingPx;

    if (d > R1 + R2 || d < Math.abs(R1 - R2)) {
      return { success: false };
    }

    const a = (R1 * R1 - R2 * R2 + d * d) / (2 * d);
    const hSquared = R1 * R1 - a * a;
    if (hSquared < 0) {
      return { success: false };
    }
    const h = Math.sqrt(hSquared);

    const point2x = x1 + (dx * a) / d;
    const point2y = y1 + (dy * a) / d;

    const rx = -dy * (h / d);
    const ry = dx * (h / d);

    const candidate1 = { x: point2x + rx, y: point2y + ry };
    const candidate2 = { x: point2x - rx, y: point2y - ry };

    const topCenter = candidate1.y < candidate2.y ? candidate1 : candidate2;

    const left1 = 0;
    const left2 = x2 - r2;
    const left3 = topCenter.x - r3;

    const positions: Array<{ cable: Cable; left: number; bottomOffset: number }> = [
      { cable: c1, left: left1, bottomOffset: 0 },
      { cable: c2, left: left2, bottomOffset: 0 },
      { cable: c3, left: left3, bottomOffset: topCenter.y + r3 },
    ];

    const minLeft = Math.min(...positions.map((position) => position.left));
    if (minLeft !== 0) {
      for (const position of positions) {
        position.left -= minLeft;
      }
    }

    const cableWidthPx = Math.max(
      positions[0].left + 2 * r1,
      positions[1].left + 2 * r2,
      positions[2].left + 2 * r3,
    );

    const clamp = selectTrefoilClamp(cables.map((cable) => cable.diameterMm));
    const widthPx =
      data.useTrefoilClamps && clamp
        ? Math.max(cableWidthPx, clamp.widthMm * data.canvasScale)
        : cableWidthPx;
    const leftPadding = (widthPx - cableWidthPx) / 2;
    for (const position of positions) position.left += leftPadding;
    return { success: true, positions, widthPx, clamp };
  }

  private renderTrefoilCluster(
    ctx: DrawingContext,
    data: TrayDrawingData,
    geometry: TrefoilGeometry,
    startLeftX: number,
    baseBottomY: number,
    purpose: string,
    bottomRowTarget: Cable[],
  ): number {
    const clusterLeft = startLeftX;
    const clusterRight = startLeftX + geometry.widthPx;
    this.updateSeparatorBounds(data, purpose, clusterLeft, clusterRight);
    data.recordTrefoilGroup(geometry.positions.map((position) => position.cable));
    const clamp = data.useTrefoilClamps ? geometry.clamp : null;
    const formationHeightMm = Math.max(
      ...geometry.positions.map(
        ({ cable, bottomOffset }) => getCableDiameter(cable) - bottomOffset / data.canvasScale,
      ),
    );
    const clampBasePx = clamp
      ? getTrefoilClampBaseHeightMm(clamp, formationHeightMm) * data.canvasScale
      : 0;
    if (clamp) {
      this.drawTrefoilClamp(ctx, data, geometry, startLeftX, baseBottomY);
      data.clampFootprints.push({ leftPx: clusterLeft, rightPx: clusterRight });
    }

    for (const { cable, left, bottomOffset } of geometry.positions) {
      const absoluteLeft = startLeftX + left;
      const absoluteBottom = baseBottomY + bottomOffset - clampBasePx;
      this.drawCable(ctx, data, cable, absoluteLeft, absoluteBottom);
      if (Math.abs(bottomOffset) < 0.5) {
        const diameterPx = getCableDiameter(cable) * data.canvasScale;
        data.recordBottomRowSegment(purpose, absoluteLeft, absoluteLeft + diameterPx);
        bottomRowTarget.push(cable);
      }
    }

    return startLeftX + geometry.widthPx;
  }

  private drawTrefoilClamp(
    ctx: DrawingContext,
    data: TrayDrawingData,
    geometry: TrefoilGeometry,
    left: number,
    bottom: number,
  ) {
    const clamp = geometry.clamp;
    if (!clamp) return;
    drawVulcanTrefoilClamp(
      ctx,
      clamp,
      {
        widthPx: geometry.widthPx,
        positions: geometry.positions.map(({ cable, left: cableLeft, bottomOffset }) => ({
          left: cableLeft,
          bottomOffset,
          diameterMm: getCableDiameter(cable),
        })),
      },
      left,
      bottom,
      data.canvasScale,
    );
  }

  private calculateTrefoilGapPx(
    data: TrayDrawingData,
    currentCables: Cable[],
    nextCables: Cable[],
    layout: ProjectLayoutConfig,
    fromRight = false,
    fallbackPx?: number,
  ): number {
    const diameter = Math.max(
      ...currentCables.map(getCableDiameter),
      ...nextCables.map(getCableDiameter),
    );
    const fallback =
      fallbackPx ??
      (layout.trefoilSpacingBetweenBundles
        ? this.calculateBundleSpacingPx(
            Math.max(...currentCables.map(getCableDiameter)),
            layout.bundleSpacing,
            data.canvasScale,
            data.spacingMm,
          )
        : data.spacingMm * data.canvasScale);
    if (!data.useTrefoilClamps) return fallback;
    const current = this.computeTrefoilGeometry(data, currentCables);
    const next = this.computeTrefoilGeometry(data, nextCables);
    if (!current.success || !next.success || !current.clamp || !next.clamp) return fallback;

    const bounds = (geometry: TrefoilGeometry) => {
      const cableLeft = Math.min(...geometry.positions.map((position) => position.left));
      const cableRight = Math.max(
        ...geometry.positions.map(
          ({ left, cable }) => left + getCableDiameter(cable) * data.canvasScale,
        ),
      );
      const frame = getTrefoilClampHorizontalLayout(
        geometry.widthPx,
        cableLeft,
        cableRight,
        data.canvasScale,
      );
      return { cableLeft, cableRight, frameLeft: frame.leftPx, frameRight: frame.rightPx };
    };
    const currentBounds = bounds(current);
    const nextBounds = bounds(next);
    // An unchecked trefoil spacing toggle always means minimum clamp clearance.
      const mode = layout.trefoilSpacingBetweenBundles ? layout.bundleSpacing : '0';
    // The cursor reserves W1. Subtract the reserved side margins so spacing
    // is measured between the cables (1D/2D) or visible clamp edges (0).
    const gap = (mode === '0' ? 5 : diameter * (mode === '2D' ? 2 : 1)) * data.canvasScale;
    const currentLeft = mode === '0' ? currentBounds.frameLeft : currentBounds.cableLeft;
    const currentRight = mode === '0' ? currentBounds.frameRight : currentBounds.cableRight;
    const nextLeft = mode === '0' ? nextBounds.frameLeft : nextBounds.cableLeft;
    const nextRight = mode === '0' ? nextBounds.frameRight : nextBounds.cableRight;
    return fromRight
      ? gap + nextRight - next.widthPx - currentLeft
      : gap + currentRight - current.widthPx - nextLeft;
  }

  calculateTrefoilBundleGapPx(
    data: TrayDrawingData,
    currentCables: Cable[],
    nextCables: Cable[],
    layout: ProjectLayoutConfig,
    purpose: string,
    fromRight: boolean,
    fallback: number,
  ): number {
    if (!data.useTrefoilClamps || !layout.trefoil) return fallback;
    const groups = (cables: Cable[]) => {
      const sorted = [...cables].sort((a, b) => getCableDiameter(b) - getCableDiameter(a));
      if (layout.applyPhaseRotation && this.canApplyPhaseRotationGroup(sorted, purpose)) {
        const rotated = this.applyPhaseRotation(sorted);
        return Array.from({ length: Math.ceil(rotated.length / 3) }, (_, index) => {
          const group = rotated.slice(index * 3, index * 3 + 3);
          return {
            kind: 'trefoil' as const,
            cables: fromRight && group.length === 3 ? [group[1], group[0], group[2]] : group,
          };
        });
      }
      return this.splitTrefoilGroups(sorted, true);
    };
    const currentGroups = groups(currentCables);
    // Ordinary cables are drawn after the trefoils, so keep their existing
    // bundle boundary spacing when they occupy the end of a bundle.
    if (currentGroups.some((group) => group.kind === 'normal')) return fallback;
    const current = currentGroups[currentGroups.length - 1];
    const next = groups(nextCables).find((group) => group.kind === 'trefoil');
    if (
      !current ||
      !next ||
      !selectTrefoilClamp(current.cables.map((cable) => cable.diameterMm)) ||
      !selectTrefoilClamp(next.cables.map((cable) => cable.diameterMm))
    )
      return fallback;
    return this.calculateTrefoilGapPx(data, current.cables, next.cables, layout, fromRight);
  }

  private resolveBundleMaxRows(
    layoutConfig: ProjectLayoutConfig,
    bundleKey: string,
  ): number | null {
    const perBundleRows = layoutConfig.bundleMaxRowsByKey?.[bundleKey];
    if (
      typeof perBundleRows !== 'number' ||
      !Number.isInteger(perBundleRows) ||
      perBundleRows < 1
    ) {
      return null;
    }

    return perBundleRows;
  }

  drawPowerBundles(
    ctx: DrawingContext,
    data: TrayDrawingData,
    bundles: Record<string, Cable[]>,
    leftStartX: number,
    bottomStartY: number,
    spacingPx: number,
    purpose: DrawingCategoryKey = 'power',
  ): PowerResult {
    const entries = Object.entries(bundles).filter(([, cables]) => cables.length > 0);

    const leftBundles: Array<[string, Cable[]]> = [];
    const groundingBundles: Array<[string, Cable[]]> = [];

    if (purpose === 'mv') {
      for (const [key, cables] of entries) {
        const grounding = cables.filter((cable) => isGroundingPurpose(cable.purpose));
        const normal = cables.filter((cable) => !isGroundingPurpose(cable.purpose));
        if (normal.length > 0) {
          leftBundles.push([key, normal]);
        }
        if (grounding.length > 0) {
          groundingBundles.push([key, grounding]);
        }
      }
    } else {
      leftBundles.push(...entries);
    }

    const sortByDiameterDesc = ([, cablesA]: [string, Cable[]], [, cablesB]: [string, Cable[]]) =>
      getCableDiameter(cablesB[0]) - getCableDiameter(cablesA[0]);

    leftBundles.sort(sortByDiameterDesc);
    groundingBundles.sort(sortByDiameterDesc);

    const baseBottomY = data.originY + data.usableTrayHeightMm * data.canvasScale;
    bottomStartY = baseBottomY;

    const lastBundleKey = leftBundles.length > 0 ? leftBundles[leftBundles.length - 1][0] : null;

    for (const [bundleKey, bundleCables] of leftBundles) {
      // Select the correct layout config based on purpose
      let layoutConfig: ProjectLayoutConfig;
      switch (purpose) {
        case 'mv':
          layoutConfig = data.layoutConfig.mv;
          break;
        case 'vfd':
          layoutConfig = data.layoutConfig.vfd;
          break;
        case 'control':
          layoutConfig = data.layoutConfig.control;
          break;
        case 'power':
        default:
          layoutConfig = data.layoutConfig.power;
          break;
      }
      const customBundleMaxRows = this.resolveBundleMaxRows(layoutConfig, bundleKey);

      const sortedCables = [...bundleCables].sort(
        (a, b) => getCableDiameter(b) - getCableDiameter(a),
      );

      const shouldIgnoreBundleLimits = purpose === 'mv' && layoutConfig.trefoil;
      const subBundles = shouldIgnoreBundleLimits ? [sortedCables] : [sortedCables];
      const maxDiameter =
        sortedCables.length > 0
          ? getCableDiameter(sortedCables[0])
          : TrayConstants.defaultCableDiameterMm;
      const bundleSpacingPx = this.calculateBundleSpacingPx(
        maxDiameter,
        layoutConfig.bundleSpacing,
        data.canvasScale,
        data.spacingMm,
      );
      const enforceSingleColumnSpacing = layoutConfig.maxColumns === 1;

      for (let subBundleIdx = 0; subBundleIdx < subBundles.length; subBundleIdx++) {
        const subBundle = subBundles[subBundleIdx];

        // Select the correct bottom row array based on purpose
        const bottomRowCables =
          purpose === 'vfd'
            ? data.bottomRowVFDCables
            : purpose === 'control'
              ? data.bottomRowControlCables
              : data.bottomRowPowerCables;
        const purposeString =
          TrayConstants.cablePurposes[purpose as keyof typeof TrayConstants.cablePurposes];

        const canApplyPhaseRotation =
          layoutConfig.trefoil &&
          layoutConfig.applyPhaseRotation &&
          (purpose === 'mv' || purpose === 'power' || purpose === 'vfd') &&
          this.canApplyPhaseRotationGroup(subBundle, purposeString);

        if (canApplyPhaseRotation) {
          ({ leftStartX, bottomStartY } = this.drawPhaseRotationBundles(
            ctx,
            data,
            subBundle,
            leftStartX,
            spacingPx,
            bottomRowCables,
            purposeString,
          ));
          bottomStartY = baseBottomY;
          continue;
        }
        const grouped = this.splitTrefoilGroups(subBundle, layoutConfig.trefoil);

        const normalCableQueue: Cable[] = [];

        // First pass: Draw all trefoil bundles and collect normal cables
        for (let groupIdx = 0; groupIdx < grouped.length; groupIdx++) {
          const group = grouped[groupIdx];
          if (group.kind !== 'trefoil') {
            normalCableQueue.push(...group.cables);
            continue;
          }

          bottomStartY = baseBottomY;

          const geometry = this.computeTrefoilGeometry(data, group.cables);
          if (geometry.success) {
            leftStartX = this.renderTrefoilCluster(
              ctx,
              data,
              geometry,
              leftStartX,
              baseBottomY,
              purposeString,
              bottomRowCables,
            );
            bottomStartY = baseBottomY;
          } else {
            data.recordTrefoilGroup(group.cables);
            let remainingCables = [...group.cables];
            const referenceLayout = this.calculateRowsAndColumns(
              data.usableTrayHeightMm,
              group.cables,
              purposeString,
              layoutConfig,
              customBundleMaxRows,
            );
            const referenceRows = Math.max(referenceLayout.rows, 1);
            const referenceColumns = Math.max(referenceLayout.columns, 1);
            const maxCapacityPerChunk = Math.max(referenceRows * referenceColumns, 1);

            while (remainingCables.length > 0) {
              const chunkLength = Math.min(maxCapacityPerChunk, remainingCables.length);
              const chunk = remainingCables.slice(0, chunkLength);

              let rows = referenceRows;
              let columns = referenceColumns;
              if (chunkLength < rows * columns) {
                rows = Math.min(referenceRows, Math.max(chunkLength, 1));
                columns = Math.max(1, Math.min(referenceColumns, Math.ceil(chunkLength / rows)));
              }

              // Handle 2 cables specially - draw in 1 row, 2 columns
              if (purposeString !== TrayConstants.cablePurposes.mv && chunkLength === 2) {
                rows = 1;
                columns = Math.max(columns, 2);
              }

              // Redistribute cables that would be stacked in a single column
              if (columns === 1 && chunkLength > 2) {
                const redistributed = redistributeSingleColumnLayout(
                  chunkLength,
                  rows,
                  columns,
                  purposeString,
                );
                rows = redistributed.rows;
                columns = redistributed.columns;
              }

              ({ leftStartX, bottomStartY } = this.drawVerticalStacking(
                ctx,
                data,
                chunk,
                leftStartX,
                bottomStartY,
                spacingPx,
                rows,
                columns,
                bottomRowCables,
                purposeString,
                bundleSpacingPx,
                enforceSingleColumnSpacing,
              ));

              remainingCables = remainingCables.slice(chunk.length);
              bottomStartY = baseBottomY;

              if (remainingCables.length > 0) {
                leftStartX += bundleSpacingPx;
              }
            }
          }

          // Add spacing between trefoil bundles
          if (groupIdx < grouped.length - 1) {
            const nextTrefoil = grouped.slice(groupIdx + 1).find((g) => g.kind === 'trefoil');
            if (nextTrefoil) {
              leftStartX += this.calculateTrefoilGapPx(
                data,
                group.cables,
                nextTrefoil.cables,
                layoutConfig,
                false,
                layoutConfig.trefoilSpacingBetweenBundles
                  ? bundleSpacingPx
                  : data.spacingMm * data.canvasScale,
              );
            }
          }
        }

        // Check if we drew any trefoils and if there are normal cables
        const hasTrefoils = grouped.some((g) => g.kind === 'trefoil');
        const hasNormals = normalCableQueue.length > 0;

        // Add bundle spacing between trefoils and normal cables
        if (hasTrefoils && hasNormals) {
          leftStartX += bundleSpacingPx;
        }

        // Draw all normal cables together so columns stay full
        if (hasNormals) {
          bottomStartY = baseBottomY;
          let remainingNormals = groupOrdinaryCables(normalCableQueue);

          // Determine reference layout using the full normal set
          const referenceLayout = this.calculateRowsAndColumns(
            data.usableTrayHeightMm,
            normalCableQueue,
            purposeString,
            layoutConfig,
            customBundleMaxRows,
          );
          const referenceRows = Math.max(referenceLayout.rows, 1);
          const referenceColumns = Math.max(referenceLayout.columns, 1);
          const maxCapacityPerChunk = Math.max(referenceRows * referenceColumns, 1);

          while (remainingNormals.length > 0) {
            const chunkLength = Math.min(maxCapacityPerChunk, remainingNormals.length);
            const chunk = remainingNormals.slice(0, chunkLength);

            let rows = referenceRows;
            let columns = referenceColumns;
            if (chunkLength < rows * columns) {
              rows = Math.min(referenceRows, Math.max(chunkLength, 1));
              columns = Math.max(1, Math.min(referenceColumns, Math.ceil(chunkLength / rows)));
            }

            // Handle 2 cables specially - draw in 1 row, 2 columns
            if (purposeString !== TrayConstants.cablePurposes.mv && chunkLength === 2) {
              rows = 1;
              columns = Math.max(columns, 2);
            }

            // Redistribute cables that would be stacked in a single column
            if (columns === 1 && chunkLength > 2) {
              const redistributed = redistributeSingleColumnLayout(
                chunkLength,
                rows,
                columns,
                purposeString,
              );
              rows = redistributed.rows;
              columns = redistributed.columns;
            }

            if (
              bundleKey === TrayConstants.bundleTypes.range40_1_45 ||
              bundleKey === TrayConstants.bundleTypes.range45_1_60
            ) {
              ({ leftStartX, bottomStartY } = this.drawHexagonalPacking(
                ctx,
                data,
                chunk,
                leftStartX,
                bottomStartY,
                spacingPx,
              ));
            } else {
              ({ leftStartX, bottomStartY } = this.drawVerticalStacking(
                ctx,
                data,
                chunk,
                leftStartX,
                bottomStartY,
                spacingPx,
                rows,
                columns,
                bottomRowCables,
                purposeString,
                bundleSpacingPx,
                enforceSingleColumnSpacing,
              ));
            }

            remainingNormals = remainingNormals.slice(chunkLength);
            bottomStartY = baseBottomY;

            if (remainingNormals.length > 0) {
              leftStartX += bundleSpacingPx;
            }
          }
        }

        if (subBundleIdx < subBundles.length - 1) {
          leftStartX += bundleSpacingPx;
        }
      }

      if (bundleKey !== lastBundleKey) {
        const nextBundle = leftBundles[leftBundles.findIndex(([key]) => key === bundleKey) + 1];
        leftStartX += this.calculateTrefoilBundleGapPx(
          data,
          sortedCables,
          nextBundle[1],
          layoutConfig,
          purpose,
          false,
          bundleSpacingPx,
        );
      }
    }

    // Track the rightmost position of power cables (left side)
    data.leftSideRightEdgePx = Math.max(data.leftSideRightEdgePx, leftStartX);

    bottomStartY = baseBottomY;
    return { leftStartX, bottomStartY };
  }

  drawControlBundles(
    ctx: DrawingContext,
    data: TrayDrawingData,
    bundles: Record<string, Cable[]>,
    rightStartX: number,
    bottomStartY: number,
    spacingPx: number,
    purpose: DrawingCategoryKey = 'control',
  ): ControlResult {
    const sortedBundles = Object.entries(bundles)
      .filter(([, cables]) => cables.length > 0)
      .sort(
        ([, cablesA], [, cablesB]) => getCableDiameter(cablesB[0]) - getCableDiameter(cablesA[0]),
      );


    for (const [bundleKey, bundleCables] of sortedBundles) {
      const layoutConfig = data.layoutConfig[purpose] ?? data.layoutConfig.control;
      const customBundleMaxRows = this.resolveBundleMaxRows(layoutConfig, bundleKey);
      const sortedCables = [...bundleCables].sort(
        (a, b) => getCableDiameter(b) - getCableDiameter(a),
      );

      // Split into sub-bundles if needed
      const subBundles = [sortedCables];
      const maxDiameter =
        sortedCables.length > 0
          ? getCableDiameter(sortedCables[0])
          : TrayConstants.defaultCableDiameterMm;
      const bundleSpacingPx = this.calculateBundleSpacingPx(
        maxDiameter,
        layoutConfig.bundleSpacing,
        data.canvasScale,
        data.spacingMm,
      );

      for (let subBundleIdx = 0; subBundleIdx < subBundles.length; subBundleIdx++) {
        const subBundle = subBundles[subBundleIdx];
        let remainingCables = groupOrdinaryCables(subBundle);
        const referenceLayout = this.calculateRowsAndColumns(
          data.usableTrayHeightMm,
          subBundle,
          purpose,
          layoutConfig,
          customBundleMaxRows,
        );
        const referenceRows = Math.max(referenceLayout.rows, 1);
        const referenceColumns = Math.max(referenceLayout.columns, 1);
        const maxCapacityPerChunk = Math.max(referenceRows * referenceColumns, 1);

        while (remainingCables.length > 0) {
          const chunkLength = Math.min(maxCapacityPerChunk, remainingCables.length);
          const chunk = remainingCables.slice(0, chunkLength);

          let rows = referenceRows;
          let columns = referenceColumns;
          if (chunkLength < rows * columns) {
            rows = Math.min(referenceRows, Math.max(chunkLength, 1));
            columns = Math.max(1, Math.min(referenceColumns, Math.ceil(chunkLength / rows)));
          }

          // Handle 2 cables specially - draw in 1 row, 2 columns
          if (purpose !== 'mv' && chunkLength === 2) {
            rows = 1;
            columns = Math.max(columns, 2);
          }

          // Redistribute cables that would be stacked in a single column
          if (columns === 1 && chunkLength > 2) {
            const redistributed = redistributeSingleColumnLayout(
              chunkLength,
              rows,
              columns,
              purpose,
            );
            rows = redistributed.rows;
            columns = redistributed.columns;
          }

          rightStartX = this.drawVerticalStackingFromRight(
            ctx,
            data,
            chunk,
            rightStartX,
            bottomStartY,
            spacingPx,
            rows,
            columns,
            (purpose === 'mv' ? data.bottomRowPowerCables : data.bottomRowControlCables),
            purpose,
          );

          remainingCables = remainingCables.slice(chunk.length);
          bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;

          if (remainingCables.length > 0) {
            rightStartX -= bundleSpacingPx;
          }
        }

        // Add spacing between sub-bundles (not after the last one)
        if (subBundleIdx < subBundles.length - 1) {
          rightStartX -= bundleSpacingPx;
        }
      }

      if (sortedBundles[sortedBundles.length - 1][0] !== bundleKey) rightStartX -= bundleSpacingPx;
      bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;
    }

    // Track the leftmost position of Control cables (right side)
    data.rightSideLeftEdgePx = rightStartX;

    return { rightStartX, bottomStartY };
  }

  drawMvBundles(
    ctx: DrawingContext,
    data: TrayDrawingData,
    bundles: Record<string, Cable[]>,
    leftStartX: number,
    bottomStartY: number,
    spacingPx: number,
  ): PowerResult {
    return this.drawPowerBundles(ctx, data, bundles, leftStartX, bottomStartY, spacingPx, 'mv');
  }

  drawVfdBundles(
    ctx: DrawingContext,
    data: TrayDrawingData,
    bundles: Record<string, Cable[]>,
    rightStartX: number,
    bottomStartY: number,
    spacingPx: number,
  ): ControlResult {
    const sortedBundles = Object.entries(bundles)
      .filter(([, cables]) => cables.length > 0)
      .sort(
        ([, cablesA], [, cablesB]) => getCableDiameter(cablesB[0]) - getCableDiameter(cablesA[0]),
      );

    const baseBottomY = data.originY + data.usableTrayHeightMm * data.canvasScale;
    const lastBundleKey =
      sortedBundles.length > 0 ? sortedBundles[sortedBundles.length - 1][0] : null;

    for (const [bundleKey, bundleCables] of sortedBundles) {
      const layoutConfig = data.layoutConfig.vfd;
      const customBundleMaxRows = this.resolveBundleMaxRows(layoutConfig, bundleKey);
      const sortedCables = [...bundleCables].sort(
        (a, b) => getCableDiameter(b) - getCableDiameter(a),
      );

      const subBundles = [sortedCables];
      const maxDiameter =
        sortedCables.length > 0
          ? getCableDiameter(sortedCables[0])
          : TrayConstants.defaultCableDiameterMm;
      const bundleSpacingPx = this.calculateBundleSpacingPx(
        maxDiameter,
        layoutConfig.bundleSpacing,
        data.canvasScale,
        data.spacingMm,
      );

      for (let subBundleIdx = 0; subBundleIdx < subBundles.length; subBundleIdx++) {
        const subBundle = subBundles[subBundleIdx];

        const canApplyPhaseRotation =
          layoutConfig.trefoil &&
          layoutConfig.applyPhaseRotation &&
          this.canApplyPhaseRotationGroup(subBundle, TrayConstants.cablePurposes.vfd);

        if (canApplyPhaseRotation) {
          const result = this.drawPhaseRotationBundlesFromRight(
            ctx,
            data,
            subBundle,
            rightStartX,
            spacingPx,
            data.bottomRowVFDCables,
            TrayConstants.cablePurposes.vfd,
          );
          rightStartX = result.rightStartX;
          bottomStartY = result.bottomStartY;
        } else {
          const grouped = this.splitTrefoilGroups(subBundle, layoutConfig.trefoil);
          // First pass: Draw all trefoil bundles
          for (let groupIdx = 0; groupIdx < grouped.length; groupIdx++) {
            const group = grouped[groupIdx];
            if (group.kind !== 'trefoil') continue;

            bottomStartY = baseBottomY;

            const geometry = this.computeTrefoilGeometry(data, group.cables);
            if (geometry.success) {
              const startLeftX = rightStartX - geometry.widthPx;
              this.renderTrefoilCluster(
                ctx,
                data,
                geometry,
                startLeftX,
                baseBottomY,
                TrayConstants.cablePurposes.vfd,
                data.bottomRowVFDCables,
              );
              rightStartX = startLeftX;
              bottomStartY = baseBottomY;
            } else {
              data.recordTrefoilGroup(group.cables);
              const { rows } = this.calculateRowsAndColumns(
                data.usableTrayHeightMm,
                group.cables,
                TrayConstants.cablePurposes.vfd,
                layoutConfig,
                customBundleMaxRows,
              );
              rightStartX = this.drawStandardVfdCables(
                ctx,
                data,
                group.cables,
                rightStartX,
                bottomStartY,
                spacingPx,
                rows,
                sortedBundles,
                bundleKey,
              );
            }

            // Add spacing between trefoil bundles
            if (groupIdx < grouped.length - 1) {
              const nextTrefoil = grouped.slice(groupIdx + 1).find((g) => g.kind === 'trefoil');
              if (nextTrefoil) {
                rightStartX -= this.calculateTrefoilGapPx(
                  data,
                  group.cables,
                  nextTrefoil.cables,
                  layoutConfig,
                  true,
                  layoutConfig.trefoilSpacingBetweenBundles
                    ? bundleSpacingPx
                    : data.spacingMm * data.canvasScale,
                );
              }
            }
          }

          // Check if we drew any trefoils and if there are normal cables
          const hasTrefoils = grouped.some((group) => group.kind === 'trefoil');
          const hasNormals = grouped.some((group) => group.kind === 'normal');

          // Add bundle spacing between trefoils and normal cables
          if (hasTrefoils && hasNormals) {
            rightStartX -= bundleSpacingPx;
          }

          // Second pass: Draw all normal cables
          for (let groupIdx = 0; groupIdx < grouped.length; groupIdx++) {
            const group = grouped[groupIdx];
            if (group.kind !== 'normal') continue;

            bottomStartY = baseBottomY;

            const { rows } = this.calculateRowsAndColumns(
              data.usableTrayHeightMm,
              group.cables,
              TrayConstants.cablePurposes.vfd,
              layoutConfig,
              customBundleMaxRows,
            );

            if (
              bundleKey === TrayConstants.bundleTypes.range30_1_40 ||
              bundleKey === TrayConstants.bundleTypes.range40_1_45
            ) {
              rightStartX = this.drawGroupedVfdCables(
                ctx,
                data,
                group.cables,
                rightStartX,
                bottomStartY,
                spacingPx,
                sortedBundles,
                bundleKey,
              );
            } else {
              rightStartX = this.drawStandardVfdCables(
                ctx,
                data,
                groupOrdinaryCables(group.cables),
                rightStartX,
                bottomStartY,
                spacingPx,
                rows,
                sortedBundles,
                bundleKey,
              );
            }
          }
        }

        if (subBundleIdx < subBundles.length - 1) {
          rightStartX -= bundleSpacingPx;
        }
      }

      if (bundleKey !== lastBundleKey) {
        const nextBundle = sortedBundles[sortedBundles.findIndex(([key]) => key === bundleKey) + 1];
        rightStartX -= this.calculateTrefoilBundleGapPx(
          data,
          sortedCables,
          nextBundle[1],
          layoutConfig,
          TrayConstants.cablePurposes.vfd,
          true,
          bundleSpacingPx,
        );
      }
    }

    // Don't recalculate rightStartX - we've been tracking it correctly during drawing
    // rightStartX is already at the correct position after drawing all cables
    bottomStartY = baseBottomY;

    // Track the leftmost position of VFD cables (right side)
    data.rightSideLeftEdgePx = rightStartX;

    return { rightStartX, bottomStartY };
  }

  private drawHexagonalPacking(
    ctx: DrawingContext,
    data: TrayDrawingData,
    sortedCables: Cable[],
    leftStartX: number,
    bottomStartY: number,
    spacingPx: number,
  ): PowerResult {
    let row = 0;
    const usableTrayHeight = data.usableTrayHeightMm;
    let currentX = leftStartX;

    for (let index = 0; index < sortedCables.length; index++) {
      const cable = sortedCables[index];
      const diameterMm = getCableDiameter(cable);
      const diameterPx = diameterMm * data.canvasScale;

      if (index !== 0 && index % 2 === 0 && diameterMm <= 45 && usableTrayHeight > 45) {
        bottomStartY -=
          ((diameterMm * data.canvasScale) / 2) * (Math.sqrt(3) / 2) +
          (diameterMm * data.canvasScale) / 2 -
          spacingPx * 2;
        currentX =
          leftStartX +
          sumCableWidthsPx(data.bottomRowPowerCables.slice(-1), data.canvasScale, data.spacingMm) -
          (diameterMm * data.canvasScale + spacingPx) * 1.5;
        row = 1;
      }

      const cableLeftEdge = currentX;
      const cableRightEdge = currentX + diameterPx;
      this.drawCable(ctx, data, cable, currentX, bottomStartY);
      bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;

      if (row === 0) {
        this.updateSeparatorBounds(
          data,
          TrayConstants.cablePurposes.power,
          cableLeftEdge,
          cableRightEdge,
        );
        data.recordBottomRowSegment(
          TrayConstants.cablePurposes.power,
          cableLeftEdge,
          cableRightEdge,
        );
        data.bottomRowPowerCables.push(cable);
        currentX += (diameterMm + data.spacingMm) * data.canvasScale;
      } else if (row === 1) {
        row = 0;
        currentX =
          leftStartX +
          sumCableWidthsPx(data.bottomRowPowerCables, data.canvasScale, data.spacingMm);
        bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;
      }
    }

    leftStartX = currentX;
    return { leftStartX, bottomStartY };
  }

  private drawVerticalStacking(
    ctx: DrawingContext,
    data: TrayDrawingData,
    sortedCables: Cable[],
    leftStartX: number,
    _bottomStartY: number,
    spacingPx: number,
    rows: number,
    columnsCount = Math.ceil(sortedCables.length / Math.max(rows, 1)),
    bottomRowCables: Cable[],
    purpose: string,
    bundleSpacingPx?: number,
    enforceBundleSpacingBetweenColumns = false,
  ): PowerResult {
    let targetRows = Math.max(rows, 1);
    let requestedColumns = columnsCount;

    if (purpose !== TrayConstants.cablePurposes.mv && sortedCables.length === 2) {
      targetRows = 1;
      requestedColumns = Math.max(requestedColumns, 2);
    }

    const baseBottomY = data.originY + data.usableTrayHeightMm * data.canvasScale;

    const minimumColumns = Math.max(Math.ceil(sortedCables.length / targetRows), 1);
    const normalizedColumnsCount = Number.isFinite(requestedColumns)
      ? Math.max(Math.floor(requestedColumns), 0)
      : 0;
    const totalColumns = Math.max(normalizedColumnsCount, minimumColumns);
    const columns: Cable[][] = [];
    let cursor = 0;
    for (
      let columnIndex = 0;
      columnIndex < totalColumns && cursor < sortedCables.length;
      columnIndex++
    ) {
      const remainingColumns = totalColumns - columnIndex;
      const remainingCables = sortedCables.length - cursor;
      const rowsForColumn = Math.min(
        targetRows,
        Math.max(Math.ceil(remainingCables / remainingColumns), 1),
      );
      columns.push(sortedCables.slice(cursor, cursor + rowsForColumn));
      cursor += rowsForColumn;
    }

    let currentX = leftStartX;

    for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
      const column = columns[columnIndex];
      if (column.length === 0) {
        continue;
      }

      const columnBottomCable = column[0];
      bottomRowCables.push(columnBottomCable);

      let currentBottomY = baseBottomY;
      const columnLeftEdgePx = currentX;
      for (const cable of column) {
        this.drawCable(ctx, data, cable, currentX, currentBottomY);
        currentBottomY -= getCableDiameter(cable) * data.canvasScale + spacingPx;
      }

      const columnMaxDiameterMm = column.reduce(
        (max, cable) => Math.max(max, getCableDiameter(cable)),
        0,
      );
      const columnMaxDiameterPx = columnMaxDiameterMm * data.canvasScale;
      const columnRightEdgePx = columnLeftEdgePx + columnMaxDiameterPx;
      this.updateSeparatorBounds(data, purpose, currentX, currentX + columnMaxDiameterPx);
      data.recordBottomRowSegment(purpose, columnLeftEdgePx, columnRightEdgePx);

      // Advance past the current column width
      currentX += columnMaxDiameterPx;

      // Add spacing between columns when needed
      if (columnIndex < columns.length - 1) {
        const spacingBetweenColumnsPx = enforceBundleSpacingBetweenColumns
          ? (bundleSpacingPx ?? spacingPx)
          : spacingPx;
        currentX += spacingBetweenColumnsPx;
      }
    }

    leftStartX = currentX;
    return { leftStartX, bottomStartY: baseBottomY };
  }

  private drawVerticalStackingFromRight(
    ctx: DrawingContext,
    data: TrayDrawingData,
    sortedCables: Cable[],
    rightStartX: number,
    _bottomStartY: number,
    spacingPx: number,
    rows: number,
    columnsCount = Math.ceil(sortedCables.length / Math.max(rows, 1)),
    bottomRowCables: Cable[],
    purpose: string,
  ): number {
    let targetRows = Math.max(rows, 1);
    let requestedColumns = columnsCount;

    if (purpose !== TrayConstants.cablePurposes.mv && sortedCables.length === 2) {
      targetRows = 1;
      requestedColumns = Math.max(requestedColumns, 2);
    }

    const baseBottomY = data.originY + data.usableTrayHeightMm * data.canvasScale;

    const minimumColumns = Math.max(Math.ceil(sortedCables.length / targetRows), 1);
    const normalizedColumnsCount = Number.isFinite(requestedColumns)
      ? Math.max(Math.floor(requestedColumns), 0)
      : 0;
    const totalColumns = Math.max(normalizedColumnsCount, minimumColumns);
    const columns: Cable[][] = [];
    let cursor = 0;
    for (
      let columnIndex = 0;
      columnIndex < totalColumns && cursor < sortedCables.length;
      columnIndex++
    ) {
      const remainingColumns = totalColumns - columnIndex;
      const remainingCables = sortedCables.length - cursor;
      const rowsForColumn = Math.min(
        targetRows,
        Math.max(Math.ceil(remainingCables / remainingColumns), 1),
      );
      columns.push(sortedCables.slice(cursor, cursor + rowsForColumn));
      cursor += rowsForColumn;
    }

    let currentX = rightStartX;

    for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
      const column = columns[columnIndex];
      if (column.length === 0) {
        continue;
      }

      const columnRightEdge = currentX;
      const columnBottomCable = column[0];
      bottomRowCables.push(columnBottomCable);

      let currentBottomY = baseBottomY;
      for (const cable of column) {
        const diameterPx = getCableDiameter(cable) * data.canvasScale;
        const radius = diameterPx / 2;
        ctx.save();
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(currentX - radius, currentBottomY - radius, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        this.drawCableNumber(ctx, data, cable, currentX - radius, currentBottomY - radius);
        currentBottomY -= diameterPx + spacingPx;
      }

      const columnMaxDiameterMm = column.reduce(
        (max, cable) => Math.max(max, getCableDiameter(cable)),
        0,
      );
      const columnMaxDiameterPx = columnMaxDiameterMm * data.canvasScale;
      const columnLeftEdge = columnRightEdge - columnMaxDiameterPx;
      this.updateSeparatorBounds(data, purpose, columnLeftEdge, columnRightEdge);
      data.recordBottomRowSegment(purpose, columnLeftEdge, columnRightEdge);

      // Move left past column width
      currentX -= columnMaxDiameterPx;

      // Apply spacing before next column if needed
      if (columnIndex < columns.length - 1) {
        const spacingBetweenColumnsPx = spacingPx;
        currentX -= spacingBetweenColumnsPx;
      }
    }

    return currentX;
  }

  private drawPhaseRotationBundles(
    ctx: DrawingContext,
    data: TrayDrawingData,
    bundleCables: Cable[],
    leftStartX: number,
    spacingPx: number,
    bottomRowTarget: Cable[],
    purpose: string,
  ): PowerResult {
    const sortedCables = [...bundleCables].sort(
      (a, b) => getCableDiameter(b) - getCableDiameter(a),
    );
    const phaseRotations = this.applyPhaseRotation(sortedCables);

    if (data.useTrefoilClamps) {
      return this.drawClampedPhaseRotation(
        ctx,
        data,
        phaseRotations,
        leftStartX,
        bottomRowTarget,
        purpose,
        false,
      ) as PowerResult;
    }
    for (let index = 0; index < phaseRotations.length; index += 3) {
      data.recordTrefoilGroup(phaseRotations.slice(index, index + 3));
    }

    const baseBottomY = data.originY + data.usableTrayHeightMm * data.canvasScale;
    let bottomStartY = baseBottomY;

    let row = 0;
    let cableIndex = 2;
    let leftStartBottom = leftStartX;
    let leftStartTop =
      leftStartX + (getCableDiameter(phaseRotations[0]) / 2 + 0.5) * data.canvasScale;

    for (let index = 0; index < phaseRotations.length; index++) {
      const cable = phaseRotations[index];
      const diameterMm = getCableDiameter(cable);
      const diameterPx = diameterMm * data.canvasScale;

      if (index === cableIndex) {
        bottomStartY -=
          ((diameterMm * data.canvasScale) / 2) * (Math.sqrt(3) / 2) +
          (diameterMm * data.canvasScale) / 2 -
          spacingPx * 2;
        leftStartX = leftStartTop;
        row = 1;
        cableIndex += 3;
      }

      const cableLeftEdge = leftStartX;
      const cableRightEdge = leftStartX + diameterPx;
      this.drawCable(ctx, data, cable, leftStartX, bottomStartY);
      bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;

      if (row === 0) {
        this.updateSeparatorBounds(data, purpose, cableLeftEdge, cableRightEdge);
        data.recordBottomRowSegment(purpose, cableLeftEdge, cableRightEdge);
        bottomRowTarget.push(cable);
        leftStartX += (diameterMm + data.spacingMm) * data.canvasScale;
        leftStartBottom = leftStartX;
      } else {
        row = 0;
        leftStartBottom += (diameterMm + data.spacingMm) * data.canvasScale * 2;
        leftStartX = leftStartBottom;
        leftStartTop += (diameterMm + data.spacingMm) * data.canvasScale * 4;
        bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;
      }
    }

    return { leftStartX, bottomStartY: baseBottomY };
  }

  private drawPhaseRotationBundlesFromRight(
    ctx: DrawingContext,
    data: TrayDrawingData,
    bundleCables: Cable[],
    rightStartX: number,
    spacingPx: number,
    bottomRowTarget: Cable[],
    purpose: string,
  ): ControlResult {
    const sortedCables = [...bundleCables].sort(
      (a, b) => getCableDiameter(b) - getCableDiameter(a),
    );
    if (sortedCables.length === 0) {
      return {
        rightStartX,
        bottomStartY: data.originY + data.usableTrayHeightMm * data.canvasScale,
      };
    }

    const phaseRotations = this.applyPhaseRotation(sortedCables);

    if (data.useTrefoilClamps) {
      return this.drawClampedPhaseRotation(
        ctx,
        data,
        phaseRotations,
        rightStartX,
        bottomRowTarget,
        purpose,
        true,
      ) as ControlResult;
    }
    for (let index = 0; index < phaseRotations.length; index += 3) {
      data.recordTrefoilGroup(phaseRotations.slice(index, index + 3));
    }

    const baseBottomY = data.originY + data.usableTrayHeightMm * data.canvasScale;
    let bottomStartY = baseBottomY;

    let row = 0;
    let cableIndex = 2;
    let rightStartBottom = rightStartX;
    let rightStartTop =
      rightStartX - (getCableDiameter(phaseRotations[0]) / 2 + 0.5) * data.canvasScale;

    for (let index = 0; index < phaseRotations.length; index++) {
      const cable = phaseRotations[index];
      const diameterMm = getCableDiameter(cable);
      const diameterPx = diameterMm * data.canvasScale;

      if (index === cableIndex) {
        bottomStartY -=
          ((diameterMm * data.canvasScale) / 2) * (Math.sqrt(3) / 2) +
          (diameterMm * data.canvasScale) / 2 -
          spacingPx * 2;
        rightStartX = rightStartTop;
        row = 1;
        cableIndex += 3;
      }

      const cableLeftEdge = rightStartX - diameterPx;
      const cableRightEdge = rightStartX;
      this.drawCable(ctx, data, cable, cableLeftEdge, bottomStartY);
      bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;

      if (row === 0) {
        this.updateSeparatorBounds(data, purpose, cableLeftEdge, cableRightEdge);
        data.recordBottomRowSegment(purpose, cableLeftEdge, cableRightEdge);
        bottomRowTarget.push(cable);
        rightStartX -= (diameterMm + data.spacingMm) * data.canvasScale;
        rightStartBottom = rightStartX;
      } else {
        row = 0;
        rightStartBottom -= (diameterMm + data.spacingMm) * data.canvasScale * 2;
        rightStartX = rightStartBottom;
        rightStartTop -= (diameterMm + data.spacingMm) * data.canvasScale * 4;
        bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;
      }
    }

    return { rightStartX, bottomStartY: baseBottomY };
  }

  private drawClampedPhaseRotation(
    ctx: DrawingContext,
    data: TrayDrawingData,
    cables: Cable[],
    startX: number,
    bottomRowTarget: Cable[],
    purpose: string,
    fromRight: boolean,
  ): PowerResult | ControlResult {
    const baseBottomY = data.originY + data.usableTrayHeightMm * data.canvasScale;
    const layoutConfig = data.layoutConfig[purpose as DrawingCategoryKey] ?? data.layoutConfig.control;
    for (let index = 0; index < cables.length; index += 3) {
      const group = cables.slice(index, index + 3);
      const orderedGroup = fromRight && group.length === 3 ? [group[1], group[0], group[2]] : group;
      const geometry = this.computeTrefoilGeometry(data, orderedGroup);
      if (geometry.success) {
        const left = fromRight ? startX - geometry.widthPx : startX;
        const right = this.renderTrefoilCluster(
          ctx,
          data,
          geometry,
          left,
          baseBottomY,
          purpose,
          bottomRowTarget,
        );
        startX = fromRight ? left : right;
      } else {
        // An incomplete phase set cannot be enclosed by a trefoil clamp.
        data.recordTrefoilGroup(group);
        for (const cable of group) {
          const widthPx = getCableDiameter(cable) * data.canvasScale;
          const left = fromRight ? startX - widthPx : startX;
          this.drawCable(ctx, data, cable, left, baseBottomY);
          data.recordBottomRowSegment(purpose, left, left + widthPx);
          bottomRowTarget.push(cable);
          startX += fromRight ? -widthPx : widthPx;
        }
      }
      if (index + 3 < cables.length) {
        const next = cables.slice(index + 3, index + 6);
        const orderedNext = fromRight && next.length === 3 ? [next[1], next[0], next[2]] : next;
        const gap = this.calculateTrefoilGapPx(
          data,
          orderedGroup,
          orderedNext,
          layoutConfig,
          fromRight,
        );
        startX += fromRight ? -gap : gap;
      }
    }
    return fromRight
      ? { rightStartX: startX, bottomStartY: baseBottomY }
      : { leftStartX: startX, bottomStartY: baseBottomY };
  }

  private drawGroupedVfdCables(
    ctx: DrawingContext,
    data: TrayDrawingData,
    bundleCables: Cable[],
    rightStartX: number,
    bottomStartY: number,
    spacingPx: number,
    sortedBundles: Array<[string, Cable[]]>,
    currentBundleKey: string,
  ): number {
    const groupedByDestination = new Map<string, Cable[]>();

    for (const cable of bundleCables) {
      const key = (cable.toLocation ?? 'unknown').trim() || 'unknown';
      if (!groupedByDestination.has(key)) {
        groupedByDestination.set(key, []);
      }
      groupedByDestination.get(key)?.push(cable);
    }

    for (const group of groupedByDestination.values()) {
      const sortedCables = groupOrdinaryCables([...group].sort((a, b) => getCableDiameter(b) - getCableDiameter(a)));
      const rightStartBottom = bottomStartY;
      const rightStartTop =
        rightStartX - (getCableDiameter(sortedCables[0]) / 2 + 0.5) * data.canvasScale;
      let row = 0;

      for (let index = 0; index < sortedCables.length; index++) {
        const cable = sortedCables[index];
        const diameterMm = getCableDiameter(cable);
        const radius = (diameterMm / 2) * data.canvasScale;

        if (index === 2 && diameterMm <= 45) {
          bottomStartY -=
            ((diameterMm * data.canvasScale) / 2) * (Math.sqrt(3) / 2) +
            (diameterMm * data.canvasScale) / 2 -
            spacingPx * 2;
          rightStartX = rightStartTop;
          row = 1;
        }

        ctx.save();
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(rightStartX - radius, bottomStartY - radius, radius, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        this.drawCableNumber(ctx, data, cable, rightStartX - radius, bottomStartY - radius);

        if (row === 0) {
          const leftEdge = rightStartX - diameterMm * data.canvasScale;
          const rightEdge = rightStartX;
          this.updateSeparatorBounds(data, TrayConstants.cablePurposes.vfd, leftEdge, rightEdge);
          data.recordBottomRowSegment(TrayConstants.cablePurposes.vfd, leftEdge, rightEdge);
          data.bottomRowVFDCables.push(cable);
          rightStartX -= (diameterMm + data.spacingMm) * data.canvasScale;
        } else {
          row = 0;
          bottomStartY = rightStartBottom;
          rightStartX -= diameterMm * data.canvasScale * 3.5;
        }
      }

      const isLastBundle = sortedBundles[sortedBundles.length - 1][0] === currentBundleKey;
      if (!isLastBundle && group.length > 0) {
        const firstCable = group[0];
        data.bottomRowVFDCables.push(firstCable, firstCable);
      }
    }

    return rightStartX;
  }

  private drawStandardVfdCables(
    ctx: DrawingContext,
    data: TrayDrawingData,
    bundleCables: Cable[],
    rightStartX: number,
    bottomStartY: number,
    spacingPx: number,
    rows: number,
    sortedBundles: Array<[string, Cable[]]>,
    currentBundleKey: string,
  ): number {
    const sortedCables = [...bundleCables].sort(
      (a, b) => getCableDiameter(b) - getCableDiameter(a),
    );
    const biggestCable = sortedCables[0];
    let row = 0;

    const targetRows = Math.max(rows, 1);

    for (const cable of sortedCables) {
      const diameterMm = getCableDiameter(cable);
      const radius = (diameterMm / 2) * data.canvasScale;

      ctx.save();
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(rightStartX - radius, bottomStartY - radius, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      this.drawCableNumber(ctx, data, cable, rightStartX - radius, bottomStartY - radius);
      bottomStartY -= diameterMm * data.canvasScale + spacingPx;

      if (row === 0) {
        const leftEdge = rightStartX - diameterMm * data.canvasScale;
        const rightEdge = rightStartX;
        this.updateSeparatorBounds(data, TrayConstants.cablePurposes.vfd, leftEdge, rightEdge);
        data.recordBottomRowSegment(TrayConstants.cablePurposes.vfd, leftEdge, rightEdge);
        data.bottomRowVFDCables.push(cable);
      }

      row += 1;
      if (row === targetRows) {
        row = 0;
        rightStartX -= diameterMm * data.canvasScale + spacingPx;
        bottomStartY = data.originY + data.usableTrayHeightMm * data.canvasScale;
      }
    }

    const isLastBundle = sortedBundles[sortedBundles.length - 1][0] === currentBundleKey;
    if (!isLastBundle && biggestCable) {
      data.bottomRowVFDCables.push(biggestCable, biggestCable);
    }

    return rightStartX;
  }

  private drawCable(
    ctx: DrawingContext,
    data: TrayDrawingData,
    cable: Cable,
    x: number,
    y: number,
  ) {
    const radius = (getCableDiameter(cable) / 2) * data.canvasScale;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x + radius, y - radius, radius, 0, Math.PI * 2);
    if (data.useTrefoilClamps) {
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }
    ctx.stroke();
    ctx.restore();

    this.drawCableNumber(ctx, data, cable, x + radius, y - radius);
  }

  private drawCableNumber(
    ctx: DrawingContext,
    data: TrayDrawingData,
    cable: Cable,
    x: number,
    y: number,
  ) {
    const numberFromSortedOrder = data.cableDisplayNumberById.get(cable.id);
    const fallbackNumber = data.cablesOnTray.indexOf(cable) + 1;
    const cableNumber = numberFromSortedOrder ?? (fallbackNumber > 0 ? fallbackNumber : null);
    const label = cableNumber !== null ? cableNumber.toString() : '?';
    data.placements.push({ cableId: cable.id, displayNumber: cableNumber ?? 0,
      category: data.categoryByCableId.get(cable.id) ?? data.currentCategory, purposeKey: drawingPurposeKey(cable.purpose), side: data.currentSide,
      xPx: x, yPx: y, radiusPx: getCableDiameter(cable) * data.canvasScale / 2 });

    ctx.save();
    ctx.font = '20px Arial';
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, y);
    ctx.restore();
  }

  private applyPhaseRotation(sortedCables: Cable[]): Cable[] {
    const phaseRotations: Cable[] = [];
    const blockSize = 6;

    for (let i = 0; i < sortedCables.length; i += blockSize) {
      const block = sortedCables.slice(i, i + blockSize);
      const half = Math.floor(blockSize / 2);
      const firstHalf = block.slice(1, half).concat(block.slice(0, 1));
      const secondHalf = block.slice(half).reverse();
      phaseRotations.push(...firstHalf, ...secondHalf);
    }

    return phaseRotations.length > 0 ? phaseRotations : sortedCables;
  }

  private calculateRowsAndColumns(
    usableTrayHeightMm: number,
    bundle: Cable[],
    purpose: string,
    layoutConfig: ProjectLayoutConfig,
    maxRowsOverride: number | null = null,
  ) {
    const usableHeight = Math.max(usableTrayHeightMm, 1);
    const maxDiameter: number = bundle.reduce(
      (max: number, cable) => Math.max(max, getCableDiameter(cable)),
      TrayConstants.defaultCableDiameterMm,
    );

    if (maxDiameter <= 0 || bundle.length === 0) {
      return { rows: 1, columns: bundle.length };
    }

    // Get project settings for max rows and columns
    const maxRowsInput =
      Number.isInteger(maxRowsOverride) && maxRowsOverride !== null
        ? maxRowsOverride
        : layoutConfig.maxRows;
    const maxRowsSetting = Math.max(maxRowsInput || 1, 1);
    const maxColumnsSetting = Math.max(layoutConfig.maxColumns || 1, 1);

    const spacingMm = Math.max(layoutConfig.cableSpacing ?? TrayConstants.defaultSpacingMm, 0);
    const perCableHeightMm = Math.max(maxDiameter, 0) + spacingMm;
    const physicalMaxRows = Math.max(
      Math.floor((usableHeight + spacingMm) / Math.max(perCableHeightMm, 1)),
      1,
    );

    const maxRowsAllowed = Math.max(Math.min(maxRowsSetting, physicalMaxRows), 1);
    let rows = maxRowsAllowed;
    let columns = Math.max(Math.ceil(bundle.length / rows), 1);

    while (columns > maxColumnsSetting && rows > 1) {
      rows -= 1;
      columns = Math.max(Math.ceil(bundle.length / rows), 1);
    }

    if (columns > maxColumnsSetting) {
      columns = maxColumnsSetting;
      rows = Math.max(Math.ceil(bundle.length / columns), 1);
      if (rows > maxRowsAllowed) {
        rows = maxRowsAllowed;
        columns = Math.max(Math.ceil(bundle.length / rows), 1);
      }
    }

    rows = Number.isFinite(rows) && rows > 0 ? Math.floor(rows) : 1;
    rows = Math.max(1, Math.min(rows, maxRowsAllowed));

    const inferredColumns = Math.ceil(bundle.length / rows) || 1;
    columns = Number.isFinite(columns) && columns > 0 ? Math.floor(columns) : inferredColumns;
    columns = Math.max(1, Math.min(columns, maxColumnsSetting));

    if (purpose !== TrayConstants.cablePurposes.mv && bundle.length === 2) {
      rows = 1;
      columns = Math.max(2, columns);
    }

    return { rows, columns };
  }

  /**
   * Calculate bundle spacing in pixels based on cable diameter and spacing config
   */
  calculateBundleSpacingPx(
    maxDiameterMm: number,
    bundleSpacing: '0' | '1D' | '2D',
    scale: number,
    effectiveSpacingMm: number,
  ): number {
    const spacingBetweenCablesMm = Math.max(effectiveSpacingMm, 0);
    const largestCableDiameterMm =
      Number.isFinite(maxDiameterMm) && maxDiameterMm > 0 ? maxDiameterMm : 0;
    const baseSpacingMm = Math.max(largestCableDiameterMm, spacingBetweenCablesMm);

    if (bundleSpacing === '0') {
      return spacingBetweenCablesMm * scale;
    } else if (bundleSpacing === '1D') {
      return baseSpacingMm * scale;
    } else if (bundleSpacing === '2D') {
      return baseSpacingMm * 2 * scale;
    }
    return 0;
  }
}

export class TrayDrawingService {
  private readonly bundleDrawer = new CableBundleDrawer();
  lastPlacements: CablePlacement[] = [];
  lastDiagnostics: DrawingDiagnostic[] = [];

  drawTrayLayout(
    canvas: DrawingCanvas | null,
    tray: Tray | null,
    cablesOnTray: Cable[],
    cableBundles: CableBundleMap | undefined,
    canvasScale: number,
    spacingMm?: number,
    layoutConfig?: DrawingLayoutConfig,
    options?: { rungHeightMm?: number | null; useTrefoilClamps?: boolean; categoryModes?: CategoryModes; purposeModes?: PurposeModes; customRanges?: Partial<Record<DrawingCategoryKey, CustomBundleRange[]>> },
  ): TrayLayoutSummary | null {
    this.lastPlacements = []; this.lastDiagnostics = [];
    if (!canvas) {
      throw new Error('Canvas cannot be null');
    }
    if (!tray) {
      throw new Error('Tray cannot be null');
    }

    const trayWidth = tray.widthMm ?? 0;
    const trayHeight = tray.heightMm ?? 0;

    if (trayWidth <= 0 || trayHeight <= 0) {
      this.drawMissingDimensions(canvas);
      return null;
    }

    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Unable to acquire 2D canvas context');
    }

    const effectiveSpacingMm =
      typeof spacingMm === 'number' && Number.isFinite(spacingMm) && spacingMm >= 0
        ? spacingMm
        : TrayConstants.defaultSpacingMm;

    // Space between the cables is set by effectiveSpacingMm
    // Create default layout config if not provided
    const defaultLayoutConfig: CategoryLayoutConfig = {
      power: {
        maxRows: 2,
        maxColumns: 20,
        bundleSpacing: '2D',
        cableSpacing: effectiveSpacingMm,
        trefoil: false,
        trefoilSpacingBetweenBundles: false,
        applyPhaseRotation: false,
      },
      control: {
        maxRows: 2,
        maxColumns: 20,
        bundleSpacing: '2D',
        cableSpacing: effectiveSpacingMm,
        trefoil: false,
        trefoilSpacingBetweenBundles: false,
        applyPhaseRotation: false,
      },
      mv: {
        maxRows: 2,
        maxColumns: 20,
        bundleSpacing: '2D',
        cableSpacing: effectiveSpacingMm,
        trefoil: false,
        trefoilSpacingBetweenBundles: false,
        applyPhaseRotation: false,
      },
      vfd: {
        maxRows: 2,
        maxColumns: 20,
        bundleSpacing: '2D',
        cableSpacing: effectiveSpacingMm,
        trefoil: false,
        trefoilSpacingBetweenBundles: false,
        applyPhaseRotation: false,
      },
    };

    const effectiveLayoutConfig: DrawingLayoutConfig = {
      generic: { ...(layoutConfig?.generic ?? defaultLayoutConfig.control), trefoil: false, trefoilSpacingBetweenBundles: false, applyPhaseRotation: false },
      power: layoutConfig?.power ?? defaultLayoutConfig.power,
      control: layoutConfig?.control ?? defaultLayoutConfig.control,
      mv: layoutConfig?.mv ?? defaultLayoutConfig.mv,
      vfd: layoutConfig?.vfd ?? defaultLayoutConfig.vfd,
    };

    const rungHeightMm = options?.rungHeightMm ?? TrayConstants.defaultRungHeightMm;

    const drawingData = new TrayDrawingData(
      tray,
      cablesOnTray,
      cableBundles,
      canvasScale,
      effectiveSpacingMm,
      effectiveLayoutConfig,
      rungHeightMm,
      options?.useTrefoilClamps ?? tray.useTrefoilClamps ?? false,
    );
    drawingData.categoryModes = options?.categoryModes ?? { ...DEFAULT_CATEGORY_MODES };
    drawingData.purposeModes = options?.purposeModes ?? {};
    drawingData.customRanges = options?.customRanges ?? {};

    this.drawBaseTrayStructure(context, drawingData);
    this.drawCableBundles(context, drawingData);
    this.drawSeparators(context, drawingData);
    if (drawingData.useTrefoilClamps) {
      this.drawTrayTopEdge(context, drawingData);
    }
    const summary = this.buildLayoutSummary(drawingData, effectiveSpacingMm);
    this.lastPlacements = drawingData.placements;
    this.lastDiagnostics = drawingData.diagnostics;
    return summary;
  }

  private drawMissingDimensions(canvas: DrawingCanvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }
    const width = canvas.width || 600;
    const height = canvas.height || 300;
    canvas.width = width;
    canvas.height = height;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#201f1e';
    ctx.font = '16px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Provide tray width and height to render the concept.', width / 2, height / 2);
  }

  private drawBaseTrayStructure(ctx: DrawingContext, data: TrayDrawingData) {
    const trayWidth = data.tray.widthMm ?? 0;
    const trayHeight = data.trayHeightMm;
    const originX = TrayConstants.canvasMargin;
    const originY = data.originY;

    const canvasWidth = trayWidth * data.canvasScale + TrayConstants.canvasMargin * 2;
    const canvasHeight = trayHeight * data.canvasScale + data.originY + TrayConstants.canvasMargin;

    const canvasElement = ctx.canvas as DrawingCanvas;
    canvasElement.width = canvasWidth;
    canvasElement.height = canvasHeight;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    this.drawTitle(ctx, data, originX, trayWidth);
    this.drawHeightLabel(ctx, data, originY, trayHeight);
    this.drawTrayRectangle(ctx, data, originX, originY);
    this.drawWidthLabel(ctx, data, originX, originY, trayWidth, trayHeight);
  }

  private drawTitle(
    ctx: DrawingContext,
    data: TrayDrawingData,
    originX: number,
    trayWidth: number,
  ) {
    ctx.save();
    ctx.font = '30px Arial';
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `Cables bundles laying concept for tray ${data.tray.name}`,
      originX + (trayWidth * data.canvasScale) / 2,
      30,
    );
    ctx.restore();
  }

  private drawHeightLabel(
    ctx: DrawingContext,
    data: TrayDrawingData,
    originY: number,
    trayHeight: number,
  ) {
    ctx.save();
    ctx.font = '30px Arial';
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.translate(TrayConstants.textPadding / 2, originY + (trayHeight * data.canvasScale) / 2);
    ctx.rotate(Math.PI / 2);
    const usefulHeight = data.usableTrayHeightMm;
    ctx.fillText(`Useful tray height: ${usefulHeight} mm`, 0, 0);
    ctx.restore();
  }

  private drawTrayRectangle(
    ctx: DrawingContext,
    data: TrayDrawingData,
    originX: number,
    originY: number,
  ) {
    const trayWidth = data.tray.widthMm ?? 0;
    const trayHeight = data.trayHeightMm;
    const rungHeightPx = data.rungHeightMm * data.canvasScale;
    const trayHeightPx = trayHeight * data.canvasScale;
    const usableHeightPx = data.usableTrayHeightMm * data.canvasScale;
    const trayWidthPx = trayWidth * data.canvasScale;

    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1;
    if (data.useTrefoilClamps) {
      // Leave the top edge for the final pass, keeping a uniform line weight.
      ctx.beginPath();
      ctx.moveTo(originX, originY);
      ctx.lineTo(originX, originY + usableHeightPx);
      ctx.lineTo(originX + trayWidthPx, originY + usableHeightPx);
      ctx.lineTo(originX + trayWidthPx, originY);
      ctx.stroke();
    } else {
      ctx.strokeRect(originX, originY, trayWidthPx, usableHeightPx);
    }
    ctx.strokeRect(originX, originY + trayHeightPx - rungHeightPx, trayWidthPx, rungHeightPx);

    ctx.fillStyle = '#d3d3d3';
    ctx.fillRect(originX, originY + trayHeightPx - rungHeightPx, trayWidthPx, rungHeightPx);
  }

  private drawTrayTopEdge(ctx: DrawingContext, data: TrayDrawingData) {
    // Draw last so the white cable and clamp fills cannot interrupt the edge.
    ctx.save();
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(TrayConstants.canvasMargin, data.originY);
    ctx.lineTo(
      TrayConstants.canvasMargin + (data.tray.widthMm ?? 0) * data.canvasScale,
      data.originY,
    );
    ctx.stroke();
    ctx.restore();
  }

  private drawWidthLabel(
    ctx: DrawingContext,
    data: TrayDrawingData,
    originX: number,
    originY: number,
    trayWidth: number,
    trayHeight: number,
  ) {
    ctx.save();
    ctx.font = '30px Arial';
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `Useful tray width: ${trayWidth} mm`,
      originX + (trayWidth * data.canvasScale) / 2,
      originY + trayHeight * data.canvasScale + TrayConstants.textPadding / 2 + 10,
    );
    ctx.restore();
  }

  private drawCableBundles(ctx: DrawingContext, data: TrayDrawingData) {
    data.clearBottomRowCables();
    const spacingPx = Math.max(data.spacingMm, 0) * data.canvasScale;
    const baseLeft = TrayConstants.canvasMargin + spacingPx;
    const baseRight = TrayConstants.canvasMargin + (data.tray.widthMm ?? 0) * data.canvasScale - spacingPx;
    const bottom = data.originY + data.usableTrayHeightMm * data.canvasScale;
    const present = (category: DrawingCategoryKey) => Object.values(data.cableBundles[category] ?? {}).some(cables => cables.length > 0);
    // Defaults are frozen from the complete input before a single explicit side is applied.
    const hasMv = present('mv'), hasPower = present('power');
    type Family = 'power' | 'vfd' | 'control' | 'grounding' | 'generic';
    type Group = { category: DrawingCategoryKey; family: Family; nativeSide: 'left' | 'right'; side: 'left' | 'right';
      key: string; config: ProjectLayoutConfig; cables: Cable[]; signature: string; order: number };
    const groups: Group[] = [];
    for (const category of DRAWING_CATEGORY_ORDER) {
      const defaultSide = category === 'mv' ? 'left' : category === 'power' ? hasMv ? 'right' : 'left'
        : category === 'vfd' ? hasMv || hasPower ? 'right' : 'left' : 'right';
      for (const [key, cables] of Object.entries(data.cableBundles[category] ?? {})) {
        const purposeKeys = [...new Set(cables.map(cable => drawingPurposeKey(cable.purpose)))].sort((a, b) =>
          (category === 'mv' ? Number(isGroundingPurpose(a)) - Number(isGroundingPurpose(b)) : 0) || (a < b ? -1 : a > b ? 1 : 0));
        const subsets = purposeKeys.map(purpose => cables.filter(cable => drawingPurposeKey(cable.purpose) === purpose));
        for (let index = 0; index < subsets.length; index++) {
          const selected = subsets[index]; if (!selected.length) continue;
          selected.forEach(cable => data.categoryByCableId.set(cable.id, category));
          const grounding = category === 'mv' && isGroundingPurpose(selected[0].purpose);
          const purposeKey = drawingPurposeKey(selected[0].purpose);
          const nativeSide = grounding ? 'right' : defaultSide;
          const mode = Object.hasOwn(data.purposeModes, purposeKey) ? data.purposeModes[purposeKey] : category === 'generic' ? 'use-default' : data.categoryModes[category];
          const side = mode === 'use-default' ? nativeSide : mode;
          const family: Family = category === 'generic' ? 'generic' : grounding ? 'grounding' : category === 'control' ? 'control' : nativeSide === 'right' ? 'vfd' : 'power';
          const custom = data.customRanges[category]?.find(range => `${range.min}-${range.max}` === key);
          const originalConfig = data.layoutConfig[category] ?? data.layoutConfig.control;
          const config = custom?.maxRows && originalConfig.bundleMaxRowsByKey?.[key] === undefined
            ? { ...originalConfig, bundleMaxRowsByKey: { ...originalConfig.bundleMaxRowsByKey, [key]: custom.maxRows } } : originalConfig;
          const bounds = custom ? { min: custom.min, max: custom.max, minInclusive: true } : DEFAULT_RANGE_BOUNDS[key] ?? { legacyKey: key };
          // Physical packing and guards, never category labels alone, determine compatibility.
          const packing = family === 'grounding' ? 'grounding-columns' : category === 'mv' ? 'mv-phase-columns'
            : family === 'vfd' ? ['30.1-40', '40.1-45'].includes(key) ? 'destination-grouped' : 'vfd-vertical'
              : family === 'power' && ['40.1-45', '45.1-60'].includes(key) ? 'hexagonal'
                : family === 'power' && config.maxColumns === 1 ? 'vertical-bundle-column-spacing' : 'vertical';
          const effectiveTrefoil = category !== 'generic' && category !== 'control' && !grounding && config.trefoil;
          const signature = JSON.stringify({ side, bounds, packing, purpose: category === 'generic' ? purposeKey : undefined, maxRows: config.bundleMaxRowsByKey?.[key] ?? custom?.maxRows ?? config.maxRows,
            maxColumns: config.maxColumns, cableSpacing: config.cableSpacing, bundleSpacing: config.bundleSpacing,
            trefoil: effectiveTrefoil, phase: effectiveTrefoil && config.applyPhaseRotation,
            phaseGuard: effectiveTrefoil ? category === 'mv' ? 'mv' : 'ordered-endpoints' : null,
            trefoilSpacing: effectiveTrefoil && config.trefoilSpacingBetweenBundles, clamps: effectiveTrefoil && data.useTrefoilClamps });
          const existing = groups.find(group => group.signature === signature);
          if (existing) existing.cables.push(...selected);
          else groups.push({ category, family, nativeSide, side, key, config, cables: [...selected], signature, order: DRAWING_CATEGORY_ORDER.indexOf(category) });
        }
      }
    }
    groups.sort((a, b) => a.order - b.order || Math.max(...b.cables.map(getCableDiameter)) - Math.max(...a.cables.map(getCableDiameter)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const cursor = { left: baseLeft, right: baseRight };
    const previous: Partial<Record<'left' | 'right', { group: Group; local: TrayDrawingData; nativeCursor: number; mappedCursor: number; sign: number }>> = {};
    const cableOrder = new Map(data.cablesOnTray.map((cable, index) => [cable.id, index]));
    for (const group of groups) {
      // Joint pooling retains the immutable whole-input order for equal-diameter/phase ties.
      group.cables.sort((a, b) => (cableOrder.get(a.id) ?? 0) - (cableOrder.get(b.id) ?? 0));
      const prior = previous[group.side];
      if (prior) {
        const diameter = Math.max(...prior.group.cables.map(getCableDiameter));
        const gap = this.bundleDrawer.calculateBundleSpacingPx(diameter, prior.group.config.bundleSpacing, data.canvasScale, data.spacingMm);
        const sameMethod = prior.group.family === group.family && prior.group.nativeSide === group.nativeSide && prior.group.category === group.category;
        if (sameMethod) {
          const nativeGap = this.bundleDrawer.calculateTrefoilBundleGapPx(prior.local, prior.group.cables, group.cables,
            prior.group.config, prior.group.category, prior.group.nativeSide === 'right', gap);
          cursor[group.side] = prior.mappedCursor + (group.side === 'left' ? 1 : -1) * nativeGap;
        } else cursor[group.side] += (group.side === 'left' ? 1 : -1) * gap;
      }
      const local = new TrayDrawingData(data.tray, data.cablesOnTray, {}, data.canvasScale, data.spacingMm,
        { ...data.layoutConfig, [group.category]: { ...group.config } }, data.rungHeightMm, data.useTrefoilClamps);
      local.categoryByCableId = data.categoryByCableId;
      local.currentCategory = group.category; local.currentSide = group.nativeSide;
      const recording = createRecordingCanvas();
      const bundles = { [group.key]: group.cables };
      let nativeCursor: number;
      if (group.family === 'grounding') nativeCursor = this.bundleDrawer.drawControlBundles(recording.context, local, bundles, baseRight, bottom, spacingPx, 'mv').rightStartX;
      else if (group.family === 'control' || group.family === 'generic') nativeCursor = this.bundleDrawer.drawControlBundles(recording.context, local, bundles, baseRight, bottom, spacingPx, group.category).rightStartX;
      else if (group.family === 'vfd') {
        local.layoutConfig.vfd = group.config;
        nativeCursor = this.bundleDrawer.drawVfdBundles(recording.context, local, bundles, baseRight, bottom, spacingPx).rightStartX;
      } else nativeCursor = this.bundleDrawer.drawPowerBundles(recording.context, local, bundles, baseLeft, bottom, spacingPx, group.category).leftStartX;
      const sign = group.side === group.nativeSide ? 1 : -1;
      const nativeBase = group.nativeSide === 'left' ? baseLeft : baseRight;
      const targetBase = cursor[group.side];
      const mapX = (x: number) => targetBase + sign * (x - nativeBase);
      replayDrawingCommands(ctx, recording.commands, mapX, sign < 0);
      const mapped = (segment: { leftPx: number; rightPx: number }) => ({ leftPx: Math.min(mapX(segment.leftPx), mapX(segment.rightPx)), rightPx: Math.max(mapX(segment.leftPx), mapX(segment.rightPx)) });
      for (const [purpose, segments] of Object.entries(local.bottomRowSegments)) {
        for (const segment of segments) { const value = mapped(segment); data.recordBottomRowSegment(purpose, value.leftPx, value.rightPx); data.sideSegments[group.side].push(value); }
      }
      const footprints = local.clampFootprints.map(mapped);
      data.clampFootprints.push(...footprints); data.sideSegments[group.side].push(...footprints);
      data.trefoilClamps.push(...local.trefoilClamps);
      const placements = local.placements.map(placement => ({ ...placement, side: group.side, xPx: mapX(placement.xPx) }));
      data.placements.push(...placements);
      const occupied = [...placements.map(placement => ({ leftPx: placement.xPx - placement.radiusPx, rightPx: placement.xPx + placement.radiusPx })), ...footprints];
      if (occupied.length) {
        const left = Math.min(...occupied.map(segment => segment.leftPx)), right = Math.max(...occupied.map(segment => segment.rightPx));
        if (group.side === 'left') { data.leftSideRightEdgePx = Math.max(data.leftSideRightEdgePx, right); cursor.left = Math.max(cursor.left, right); }
        else { data.rightSideLeftEdgePx = data.rightSideLeftEdgePx === 0 ? left : Math.min(data.rightSideLeftEdgePx, left); cursor.right = Math.min(cursor.right, left); }
      }
      // Some retained VFD routines stop inside a partial last column. A shared
      // cursor must still reserve its complete cable/clamp envelope.
      const nativeEnvelopes = [...local.placements.map(p => ({ leftPx: p.xPx - p.radiusPx, rightPx: p.xPx + p.radiusPx })), ...local.clampFootprints];
      if (nativeEnvelopes.length) nativeCursor = group.nativeSide === 'left'
        ? Math.max(nativeCursor, ...nativeEnvelopes.map(p => p.rightPx))
        : Math.min(nativeCursor, ...nativeEnvelopes.map(p => p.leftPx));
      const mappedCursor = mapX(nativeCursor);
      previous[group.side] = { group, local, nativeCursor, mappedCursor, sign };
    }
  }
  private buildLayoutSummary(data: TrayDrawingData, spacingMm: number): TrayLayoutSummary {
    const scale = data.canvasScale;
    const segments = data.getAllBottomRowSegments();
    const merge = (values: Array<{ leftPx: number; rightPx: number }>) => {
      const merged: Array<{ leftPx: number; rightPx: number }> = [];
      for (const segment of [...values].sort((a, b) => a.leftPx - b.leftPx)) {
        const last = merged.at(-1);
        if (last && segment.leftPx <= last.rightPx) last.rightPx = Math.max(last.rightPx, segment.rightPx);
        else merged.push({ ...segment });
      }
      return merged;
    };
    let occupied = 0, capped = 0;
    const sideWidth = { left: 0, right: 0 };
    for (const side of ['left', 'right'] as const) {
      const values = merge(data.sideSegments[side]);
      for (let index = 0; index < values.length; index++) {
        const width = values[index].rightPx - values[index].leftPx;
        occupied += width; capped += width; sideWidth[side] += width;
        if (index + 1 < values.length) {
          const gap = Math.max(0, values[index + 1].leftPx - values[index].rightPx);
          occupied += gap; capped += Math.min(gap, Math.max(0, spacingMm) * scale); sideWidth[side] += gap;
        }
      }
    }
    // Never include the free Left/Right central gap in occupied cable width.
    const leftPresent = data.placements.some(p => p.side === 'left'), rightPresent = data.placements.some(p => p.side === 'right');
    const width = (data.tray.widthMm ?? 0) * scale;
    const outerLeft = TrayConstants.canvasMargin, outerRight = outerLeft + width;
    const minX = data.placements.length ? Math.min(...data.placements.map(p => p.xPx - p.radiusPx), ...data.clampFootprints.map(p => p.leftPx)) : outerLeft;
    const maxX = data.placements.length ? Math.max(...data.placements.map(p => p.xPx + p.radiusPx), ...data.clampFootprints.map(p => p.rightPx)) : outerRight;
    const overlap = leftPresent && rightPresent ? Math.max(0, data.leftSideRightEdgePx - data.rightSideLeftEdgePx) : 0;
    const overflow = Math.max(0, outerLeft - minX) + Math.max(0, maxX - outerRight) + overlap;
    if (overflow > 1e-7) data.diagnostics.push({ code: 'DRAWING_OVERFLOW', cableIds: data.placements.map(p => p.cableId), message: 'Cable or clamp envelopes exceed the available tray width or overlap between sides.' });
    const top = data.originY;
    if (data.placements.some(p => p.yPx - p.radiusPx < top - 1e-7)) data.diagnostics.push({ code: 'DRAWING_HEIGHT_OVERFLOW', cableIds: data.placements.filter(p => p.yPx - p.radiusPx < top - 1e-7).map(p => p.cableId), message: 'Cable envelopes exceed the useful tray height.' });
    const tallClamps = data.useTrefoilClamps
      ? data.trefoilClamps.filter(group => group.clamp && group.clamp.heightMm > data.usableTrayHeightMm)
      : [];
    if (tallClamps.length) data.diagnostics.push({ code: 'CLAMP_HEIGHT_OVERFLOW', cableIds: tallClamps.flatMap(group => group.cables.map(cable => cable.id)), message: 'Trefoil clamp envelopes exceed the useful tray height; the drawing canvas includes them for review.' });
    return { spacingMm: Math.max(0, spacingMm), totalCableWidthMm: segments.reduce((sum, segment) => sum + segment.rightPx - segment.leftPx, 0) / scale,
      occupiedWidthWithBundleSpacingMm: occupied / scale, occupiedWidthWithoutBundleSpacingMm: capped / scale,
      bundleSpacingContributionMm: Math.max(0, occupied - capped) / scale, segmentCount: segments.length, hasBottomRow: segments.length > 0,
      trefoilClamps: data.trefoilClamps, centralFreeGapMm: leftPresent && rightPresent ? Math.max(0, data.rightSideLeftEdgePx - data.leftSideRightEdgePx) / scale : Math.max(0, width - occupied) / scale,
      overflowMm: overflow / scale, leftOccupiedWidthMm: sideWidth.left / scale, rightOccupiedWidthMm: sideWidth.right / scale };
  }

  private drawSeparators(ctx: DrawingContext, data: TrayDrawingData) {
    if (!data.placements.some(p => p.side === 'left') || !data.placements.some(p => p.side === 'right')) return;
    if (data.rightSideLeftEdgePx - data.leftSideRightEdgePx < 2) {
      data.diagnostics.push({ code: 'DIVIDER_GAP_UNAVAILABLE', cableIds: [], message: 'There is insufficient free space for the visual divider between occupied sides.' });
      return;
    }
    this.drawSeparatorLine(ctx, data);
  }
  private drawSeparatorLine(ctx: DrawingContext, data: TrayDrawingData) {
    if (!data.tray.widthMm || !data.tray.heightMm) {
      return;
    }

    try {
      // Use the tracked actual positions from drawing
      const leftEdgePx = data.leftSideRightEdgePx;
      const rightEdgePx = data.rightSideLeftEdgePx;

      if (leftEdgePx <= 0 || rightEdgePx <= 0 || rightEdgePx <= leftEdgePx) {
        return;
      }

      // Calculate separator X position at the midpoint of the gap
      const separatorX = leftEdgePx + (rightEdgePx - leftEdgePx) / 2;

      // Calculate Y positions
      const bottomY = data.originY + data.usableTrayHeightMm * data.canvasScale;
      const topY = data.originY;

      // Draw the separator line
      ctx.save();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(separatorX, bottomY);
      ctx.lineTo(separatorX, topY);
      ctx.stroke();
      ctx.restore();
    } catch {
      // Don't re-throw separator line drawing errors as they're not critical
    }
  }
}
