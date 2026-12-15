import {
  cableRoutingTone,
  emptyRoutingControl,
  isBlankCableRouting,
} from './cableRoutingControl.js';
import type { CableRoutingReadView } from './cableRoutingView.js';

export const cableMetrics = {
  all: 'All cables',
  routed: 'Routed',
  unrouted: 'Unrouted',
  missing: 'Missing locations',
  review: 'Needs review',
  protected: 'Protected',
} as const;
export const trayMetrics = {
  trays: 'All trays',
  below: 'Below reserve',
  over: 'Over capacity',
} as const;

export type OverviewData = {
  projectId: string;
  updatedAt: string;
  cables: Record<keyof typeof cableMetrics, number>;
  trays: {
    trays: number;
    below: number | null;
    over: number | null;
    measured: number;
    measuredAt: string | null;
  };
  network: { status: string; version: string | null };
  recent: { kind: 'cable' | 'tray'; id: string; label: string; updatedAt: string }[];
};

export type OverviewCable = {
  routing: string | null;
  fromLocation: string | null;
  toLocation: string | null;
} & Partial<CableRoutingReadView>;
export function routingSummary(cable: OverviewCable) {
  const control = cable.routingControl ?? {
    ...emptyRoutingControl(),
    manualRouting: isBlankCableRouting(cable.routing) ? null : cable.routing,
    manualProtected: !isBlankCableRouting(cable.routing),
  };
  const automatic = cable.autoCalculatedRouting ?? null;
  const stale =
    ['pending', 'stale', 'invalid'].includes(cable.manualRouteLengthStatus ?? '') ||
    ['stale', 'failed', 'blocked', 'unavailable'].includes(cable.autoRoutingStatus ?? '');
  const tone = cableRoutingTone(
    control,
    automatic,
    stale || Boolean(cable.routingDiagnostics?.length),
    cable.routing,
  );
  return { control, automatic, tone };
}

export function classifyCable(cable: OverviewCable) {
  const { control, tone } = routingSummary(cable);
  const unrouted = isBlankCableRouting(cable.routing);
  const missing = !cable.fromLocation?.trim() || !cable.toLocation?.trim();
  return {
    all: true,
    routed: !unrouted,
    unrouted,
    missing,
    review: tone === 'warning' || unrouted || missing,
    protected: control.manualProtected || control.executionLocked,
  };
}

export function capacity(
  tray: { widthMm: number | null; heightMm: number | null; purpose?: string | null },
  percent: number | null | undefined,
  widths: { freeWidthMm: number; occupiedWidthMm: number } | null | undefined,
  min: number | null,
  max: number | null,
) {
  const width = tray.widthMm;
  if (!width || width <= 0 || !tray.heightMm || tray.heightMm <= 0)
    return { status: 'No data', reason: 'Check the tray width and height in Details.' };
  if (percent == null || !Number.isFinite(percent))
    return {
      status: 'Not verified',
      reason:
        tray.purpose?.trim().toLowerCase() === 'type a (pink color) for mv cables'
          ? 'Excluded from project free-space calculations.'
          : 'Check the drawing and cable data in Details.',
    };
  const free = widths?.freeWidthMm ?? (percent * width) / 100;
  const reduction = min === null ? null : Math.max(0, (width * (min - percent)) / 100);
  const status =
    free < 0
      ? 'Over capacity'
      : min !== null && percent < min
        ? 'Below reserve'
        : max !== null && percent > max
          ? 'Above target'
          : min === null && max === null
            ? 'No target'
            : 'Within target';
  return {
    status,
    free,
    occupied: widths?.occupiedWidthMm,
    deficit: Math.max(0, -free),
    reduction,
    percent,
  };
}
