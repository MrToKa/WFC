import { makeTrayDrawingInput } from '../../../shared/trayDrawingInputs';
import { useEffect, useState, useRef, useMemo } from 'react';
import { Button, Spinner, tokens } from '@fluentui/react-components';
import type { Tray } from '@/api/client';
import { fetchTrayDrawingSnapshot, type TrayDrawingResponse } from '@/api/trayDrawing';
import { replayTrayDrawing, type DrawingCanvas } from '../../../shared/trayDrawing';
import { calculateTrefoilClampWeight } from '../TrayDetails/trefoilClamps';
import { useTrayCalculations } from '../TrayDetails/hooks/useTrayCalculations';
import { evaluateLoadCurve } from '../TrayDetails/loadAssessment';
import { TrayChangeTracker } from '../TrayDetails/components/TrayChangeTracker';
import type { TrayCapacity } from './engineeringView';

const fmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const number = (value?: number | null) => (value == null ? '—' : fmt.format(value));
export function CapacityStatus({ value }: { value: TrayCapacity }) {
  return (
    <div
      style={{
        color:
          value.status === 'Over capacity'
            ? tokens.colorStatusDangerForeground1
            : value.status === 'Below reserve'
              ? tokens.colorStatusWarningForeground1
              : undefined,
      }}
    >
      <strong>{value.status}</strong>
      {value.deficit != null && value.deficit > 0 && <div>Deficit {number(value.deficit)} mm</div>}
      {value.reduction != null && value.reduction > 0 && (
        <div>Reduce by {number(value.reduction)} mm for reserve</div>
      )}
      {value.reason && <div>{value.reason}</div>}
    </div>
  );
}

function LoadPreview({ drawing }: { drawing: TrayDrawingResponse }) {
  const { data, layout } = drawing;
  const { tray, project } = data;
  const clamps = calculateTrefoilClampWeight(
    layout.summary?.trefoilClamps,
    tray.lengthMm,
    tray.trefoilClampSpacingMm,
  );
  const ground = data.cableTypes.find((t) => t.id === tray.groundingCableTypeId);
  const material = data.materialTrays[0];
  const curve = data.loadCurves[0];
  type Args = Parameters<typeof useTrayCalculations>;
  const { traySpanLoadKnPerM, supportCalculations } = useTrayCalculations(
    project as unknown as Args[0],
    tray,
    data.trayCables as unknown as Args[2],
    Object.fromEntries(data.materialSupports.map((s) => [s.id, s])) as unknown as Args[3],
    typeof material?.weightKgPerM === 'number' ? material.weightKgPerM : null,
    ground?.weightKgPerM ?? null,
    tray.includeGroundingCable,
    tray.useTrefoilClamps ? clamps.weightPerMeterKg : 0,
  );
  const factor = project.trayLoadSafetyFactor;
  const multiplier = factor != null && factor >= 0 ? 1 + factor / 100 : null;
  const design =
    traySpanLoadKnPerM !== null && multiplier !== null ? traySpanLoadKnPerM * multiplier : null;
  const result = evaluateLoadCurve(
    curve?.id ?? null,
    curve?.points ?? null,
    supportCalculations.distanceMeters,
    design,
    multiplier,
    multiplier == null ? 'Check the project safety factor.' : null,
  );
  return (
    <>
      <dl>
        <dt>Support span [m]</dt>
        <dd>{number(supportCalculations.distanceMeters)}</dd>
        <dt>Design [kN/m]</dt>
        <dd>{number(design)}</dd>
        <dt>Limit [kN/m]</dt>
        <dd>{number(result.allowableLoadAtSpan)}</dd>
      </dl>
      <p>Mechanical load · {result.message || result.status}</p>
      <strong>Trefoil clamps</strong>
      {tray.useTrefoilClamps ? (
        <>
          <p>
            {number(clamps.totalCount)} pcs · {number(clamps.totalWeightKg)} kg ·{' '}
            {number(tray.trefoilClampSpacingMm ?? 600)} mm spacing
          </p>
          {clamps.rows.map((r) => (
            <p key={r.clamp.model}>
              {r.clamp.model} · {r.groupCount} groups · {number(r.totalCount)} clamps
            </p>
          ))}
          {clamps.issues.map((issue) => (
            <p key={issue}>{issue}</p>
          ))}
        </>
      ) : (
        <p>Disabled</p>
      )}
    </>
  );
}

function DrawingPreview({ drawing }: { drawing: TrayDrawingResponse }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [open, setOpen] = useState(false);
  const { layout, snapshot, data } = drawing;
  const blocked = snapshot.state === 'blocked';
  const oversized = layout.widthPx * layout.heightPx > 16000000;
  useEffect(() => {
    if (open && canvas.current && !blocked && !oversized)
      replayTrayDrawing(canvas.current as unknown as DrawingCanvas, layout);
  }, [layout, open, blocked, oversized]);
  const sideById = new Map(layout.placements.map((p) => [p.cableId, p.side]));
  const bundles = useMemo(
    () =>
      makeTrayDrawingInput(
        data,
        drawing.override.value,
        snapshot.categoryModes,
        snapshot.purposeModes,
      ).cableBundles,
    [data, drawing.override.value, snapshot],
  );
  return (
    <>
      <p>
        Drawing revision {snapshot.drawingInputRevision} · {snapshot.state}
      </p>
      {snapshot.diagnostics.map((item, i) => (
        <p key={i}>{item.message}</p>
      ))}
      <details>
        <summary>View cables ({data.trayCables.length})</summary>
        {data.trayCables.map((c) => (
          <p key={c.id}>
            {String(c.tag || c.cableId)} · {c.typeName} · {c.fromLocation || '—'} →{' '}
            {c.toLocation || '—'} {blocked ? '' : sideById.get(c.id)}
          </p>
        ))}
      </details>
      {blocked ? (
        <p>
          Resolve the drawing diagnostics in Details before viewing the layout or generating a
          report.
        </p>
      ) : (
        <>
          <details>
            <summary>View bundles</summary>
            <dl>
              <dt>Left [mm]</dt>
              <dd>{number(layout.summary?.leftOccupiedWidthMm)}</dd>
              <dt>Right [mm]</dt>
              <dd>{number(layout.summary?.rightOccupiedWidthMm)}</dd>
              <dt>Spacing [mm]</dt>
              <dd>{number(layout.summary?.bundleSpacingContributionMm)}</dd>
              <dt>Bottom segments</dt>
              <dd>{number(layout.summary?.segmentCount)}</dd>
            </dl>
            {Object.entries(bundles).map(([category, ranges]) => (
              <div key={category}>
                <strong>{category.toUpperCase()}</strong>
                {Object.entries(ranges).map(([range, cables]) => (
                  <p key={range}>
                    {range} mm · {cables.length} cables · IDs{' '}
                    {cables.map((c) => c.cableId).join(', ')}
                  </p>
                ))}
              </div>
            ))}
            {layout.summary?.trefoilClamps?.map((group, i) => (
              <p key={i}>
                Trefoil {i + 1} · {group.cables.map((c) => c.cableId).join(', ')}
              </p>
            ))}
          </details>
          <details onToggle={(e) => setOpen(e.currentTarget.open)}>
            <summary>Cross-section</summary>
            {oversized ? (
              <p>Open full details for this large drawing.</p>
            ) : (
              open && <canvas ref={canvas} aria-label="Tray cross-section" />
            )}
          </details>
          <details>
            <summary>Load &amp; supports</summary>
            <LoadPreview drawing={drawing} />
          </details>
        </>
      )}
    </>
  );
}

type Props = {
  tray: Tray;
  all: Tray[];
  capacities: Record<string, TrayCapacity>;
  revision?: string;
  inputHash?: string;
  token: string | null;
  onCompare?: (second: string) => void;
  onDetails: () => void;
  onEdit?: () => void;
  onShow?: () => void;
  onReport?: () => void;
  canExportHistory: boolean;
  refresh: () => void;
};
export function TrayInspector({
  tray,
  all,
  capacities,
  revision,
  inputHash,
  token,
  onCompare,
  onDetails,
  onEdit,
  onShow,
  onReport,
  canExportHistory,
  refresh,
}: Props) {
  const [comparison, setComparison] = useState('');
  const [drawing, setDrawing] = useState<TrayDrawingResponse>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setDrawing(undefined);
    setError(false);
    if (token && revision && inputHash)
      void fetchTrayDrawingSnapshot(tray.projectId, tray.id, token, controller.signal)
        .then((result) => {
          if (!controller.signal.aborted) setDrawing(result);
        })
        .catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
    return () => controller.abort();
  }, [tray.projectId, tray.id, token, revision, inputHash, tray.updatedAt]);
  const mismatch =
    drawing &&
    (drawing.snapshot.inputSha256 !== inputHash ||
      drawing.snapshot.drawingInputRevision !== revision ||
      drawing.data.tray.updatedAt !== tray.updatedAt);
  const compare = all.find((t) => t.id === comparison);
  return (
    <>
      <h3>{tray.name}</h3>
      <div className="eg-buttons">
        <Button size="small" onClick={onDetails}>
          Full details
        </Button>
        {onEdit && (
          <Button size="small" onClick={onEdit}>
            Edit
          </Button>
        )}
        {onShow && (
          <Button size="small" onClick={onShow}>
            Show tray in 3D
          </Button>
        )}
        {onReport && (
          <Button
            size="small"
            onClick={onReport}
            disabled={!drawing || mismatch || drawing.snapshot.state === 'blocked'}
          >
            Export report…
          </Button>
        )}
      </div>
      <h4>Capacity</h4>
      {[tray, ...(compare ? [compare] : [])].map((t) => {
        const v = capacities[t.id];
        return (
          <div key={t.id}>
            <b>
              {t.name} · {number(t.widthMm)} mm
            </b>
            <p>
              Occupied {number(v.occupied)} mm · Free {number(v.free)} mm ({number(v.percent)} %)
            </p>
            <CapacityStatus value={v} />
          </div>
        );
      })}
      <p>
        <label>
          Compare trays{' '}
          <select value={comparison} onChange={(e) => setComparison(e.target.value)}>
            <option value="">Select a saved tray</option>
            {all
              .filter((t) => t.id !== tray.id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
          </select>
        </label>
      </p>
      {onCompare && (
        <Button onClick={() => onCompare(comparison)}>Open comparison and simulation</Button>
      )}
      {mismatch || error ? (
        <p role="alert">
          {error ? 'Drawing unavailable.' : 'The drawing and list revisions do not match.'}{' '}
          <Button size="small" onClick={refresh}>
            Refresh data
          </Button>
        </p>
      ) : drawing ? (
        <DrawingPreview drawing={drawing} />
      ) : token ? (
        revision && inputHash ? (
          <Spinner size="tiny" label="Reading drawing…" />
        ) : (
          <p>
            Drawing preview requires verified list metrics. Open full details to inspect the tray.
          </p>
        )
      ) : (
        <p>Sign in to view the drawing.</p>
      )}
      <details>
        <summary>Details</summary>
        <p>
          {tray.type} · {tray.purpose}
        </p>
        <p>
          {number(tray.lengthMm)} mm · {tray.lengthSource ?? 'Source unavailable'}
        </p>
        <p>Grounding cable · {tray.includeGroundingCable ? 'Included' : 'Excluded'}</p>
      </details>
      <details>
        <summary>History</summary>
        <TrayChangeTracker tray={tray} canExport={canExportHistory} />
      </details>
    </>
  );
}
