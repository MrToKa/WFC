import type { TrayDrawingResponse } from '@/api/trayDrawing';
import {
  computeTrayDrawing,
  TRAY_DRAWING_ALGORITHM,
  type TrayDrawingLayout,
} from '../../../shared/trayDrawing';
import {
  makeTrayDrawingInput,
  measureTrayDrawingFreeSpace,
  trayDrawingDiagnostics,
} from '../../../shared/trayDrawingInputs';

type ScenarioLayout = {
  layout: TrayDrawingLayout;
  diagnostics: string[];
  measurement: ReturnType<typeof measureTrayDrawingFreeSpace>;
  blocked: boolean;
};

function unavailable(message: string): ScenarioLayout {
  // Never reuse the saved drawing as an after image on failed computation.
  return {
    layout: {
      schemaVersion: 'wfc.tray-drawing-layout.v1',
      algorithmVersion: TRAY_DRAWING_ALGORITHM,
      widthPx: 1,
      heightPx: 1,
      commands: [],
      summary: null,
      placements: [],
      diagnostics: [],
    },
    measurement: null,
    diagnostics: [message],
    blocked: true,
  };
}

// Special formations (notably trefoils) can bypass ordinary row packing.
// Sweep the actual cable envelopes to check stacked rows and local clearances.
function checkPlacement(
  layout: TrayDrawingLayout,
  scale: number,
  clamps: boolean,
  maxRows?: number,
) {
  const issues = new Set<string>();
  const clamped = new Map<string, number>();
  if (clamps) {
    layout.summary?.trefoilClamps?.forEach((group, i) => {
      if (!group.clamp) {
        issues.add(
          'No matching trefoil clamp for cable numbers ' +
            group.cables.map((c) => c.cableId).join(', ') +
            '.',
        );
      } else {
        for (const cable of group.cables) clamped.set(cable.id, i);
      }
    });
  }
  const spacing = (layout.summary?.spacingMm ?? 0) * scale;
  const epsilon = 1e-7;
  const sorted = [...layout.placements].sort((a, b) => a.xPx - a.radiusPx - (b.xPx - b.radiusPx));
  let active: typeof sorted = [];
  for (const current of sorted) {
    const left = current.xPx - current.radiusPx;
    active = active.filter((p) => p.xPx + p.radiusPx + spacing > left + epsilon);
    let rows = 1;
    for (const p of active) {
      if (p.side === current.side && p.xPx + p.radiusPx > left + epsilon) rows++;
      const sharedClamp =
        clamped.has(p.cableId) && clamped.get(p.cableId) === clamped.get(current.cableId);
      const gap =
        Math.hypot(current.xPx - p.xPx, current.yPx - p.yPx) - current.radiusPx - p.radiusPx;
      if (gap < -epsilon) issues.add('Cable envelopes overlap.');
      else if (!sharedClamp && gap + epsilon < spacing)
        issues.add('Cable clearance is below the configured ' + layout.summary?.spacingMm + ' mm.');
    }
    if (maxRows !== undefined && rows > maxRows)
      issues.add(
        'The arrangement exceeds the test limit of ' +
          maxRows +
          (maxRows === 1 ? ' row.' : ' rows.'),
      );
    active.push(current);
  }
  return [...issues];
}

export function scenarioLayout(
  drawing: TrayDrawingResponse,
  cables: TrayDrawingResponse['data']['trayCables'],
  maxRows?: number,
): ScenarioLayout {
  if (maxRows !== undefined && (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 1000))
    return unavailable('Choose a whole number of rows between 1 and 1000.');
  if (new Set(cables.map((c) => c.id)).size !== cables.length)
    return unavailable('A cable occurs more than once in this tray.');
  if (cables.some((c) => c.projectId !== drawing.data.tray.projectId))
    return unavailable('Cable and tray projects do not match.');
  const data = { ...drawing.data, trayCables: [...cables] };
  try {
    const input = makeTrayDrawingInput(
      data,
      drawing.override.value,
      drawing.snapshot.categoryModes,
      drawing.snapshot.purposeModes,
    );
    if (maxRows !== undefined) {
      // makeTrayDrawingInput creates new configs and range maps on every call.
      for (const config of Object.values(input.layoutConfig)) {
        config.maxRows = Math.min(config.maxRows, maxRows);
        const limits = config.bundleMaxRowsByKey;
        if (limits)
          for (const key of Object.keys(limits)) limits[key] = Math.min(limits[key], maxRows);
      }
    }
    const layout = computeTrayDrawing(input);
    const gate = trayDrawingDiagnostics(data, layout);
    const issues = checkPlacement(
      layout,
      input.canvasScale,
      input.options.useTrefoilClamps,
      maxRows,
    );
    const measurement = measureTrayDrawingFreeSpace(data, layout, gate.blocked);
    return {
      layout,
      measurement,
      blocked: gate.blocked || issues.length > 0 || !measurement || measurement.freeWidthMm < 0,
      diagnostics: [...new Set([...gate.diagnostics.map((d) => d.message), ...issues])],
    };
  } catch {
    return unavailable(
      'The cross-section could not be calculated. Check the tray dimensions, bundle ranges and drawing limits.',
    );
  }
}
