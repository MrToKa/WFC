import { useState, useEffect, useRef, useMemo } from 'react';
import {
  Button,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Field,
  Select,
  Input,
  Spinner,
} from '@fluentui/react-components';
import type { Tray } from '@/api/client';
import { fetchTrayComparison, type TrayComparison } from '@/api/trayDrawing';
import {
  replayTrayDrawing,
  type TrayDrawingLayout,
  type DrawingCanvas,
} from '../../../shared/trayDrawing';
import { type TrayCapacity } from './engineeringView';
import { TrayCablePicker } from './TrayCablePicker';
import { validateComparison, eligibility, simulate, type Move } from './traySimulation';
import './CompareTrays.css';

type Props = {
  all: Tray[];
  capacities: Record<string, TrayCapacity>;
  token: string;
  revision?: string;
  inputHashes: Record<string, string>;
  initial: string;
  second?: string;
  close: () => void;
};
const fmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const n = (x?: number | null) => (x == null ? '—' : fmt.format(x));

function Section({ layout, label }: { layout: TrayDrawingLayout; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const large = layout.widthPx * layout.heightPx > 16000000;
  useEffect(() => {
    if (!open || large || !ref.current) return;
    try {
      replayTrayDrawing(ref.current as unknown as DrawingCanvas, layout);
      setError(false);
    } catch {
      setError(true);
    }
  }, [layout, open, large]);
  if (!layout.summary) return null;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{label} cross-section</summary>
      {large ? (
        <p>Drawing too large for inline preview.</p>
      ) : (
        open && <canvas ref={ref} aria-label={label + ' cross-section'} hidden={error} />
      )}
      {error && <p role="alert">Drawing preview unavailable.</p>}
    </details>
  );
}
function Metrics({ value, count, label }: { value: TrayCapacity; count?: number; label: string }) {
  return (
    <div className="tc-metric">
      <strong>
        {label}
        {count != null && ' · ' + count + ' cables'}
      </strong>
      <dl>
        {[
          ['Occupied [mm]', value.occupied],
          ['Free [mm]', value.free],
          ['Free [%]', value.percent],
        ].map(([key, num]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{n(num as number | undefined)}</dd>
          </div>
        ))}
      </dl>
      <strong
        className={
          value.status === 'Over capacity'
            ? 'tc-danger'
            : value.status === 'Below reserve'
              ? 'tc-warning'
              : ''
        }
      >
        {value.status}
      </strong>
      {!!value.deficit && <div>Deficit {n(value.deficit)} mm</div>}
      {!!value.reduction && <div>Reduce by {n(value.reduction)} mm for reserve</div>}
      {value.reason && <div>{value.reason}</div>}
    </div>
  );
}
type Scenario = { moves: Move[]; results: ReturnType<typeof simulate>; limit?: number };
function Workbench({
  entries,
  capacities,
}: {
  entries: TrayComparison[];
  capacities: Props['capacities'];
}) {
  const [from, setFrom] = useState(0),
    [to, setTo] = useState(1);
  const [selection, setSelection] = useState<string[]>([]);
  const [rows, setRows] = useState('');
  const [scenario, setScenario] = useState<Scenario>();
  const [error, setError] = useState('');
  const issues = useMemo(
    () => eligibility(entries, from, to, scenario?.moves ?? []),
    [entries, from, to, scenario],
  );
  const repeated = useMemo(() => validateComparison(entries), [entries]);
  const labels = useMemo(
    () =>
      new Map(
        entries.flatMap((e) =>
          e.drawing.data.trayCables.map((c) => [c.id, String(c.tag || c.cableId)] as const),
        ),
      ),
    [entries],
  );
  const tray = (i: number) => entries[i].drawing.data.tray;
  const limit = rows.trim() === '' ? undefined : Number(rows);
  const valid = limit === undefined || (Number.isInteger(limit) && limit > 0 && limit <= 1000);
  function run(moves: Move[], cap?: number) {
    try {
      const results = simulate(entries, moves, cap);
      setScenario({ moves, results, limit: cap });
      setSelection([]);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not calculate the scenario.');
    }
  }
  function changePair(source: number, destination: number) {
    setFrom(source);
    setTo(destination);
    setSelection([]);
    setError('');
  }
  return (
    <>
      <div className="tc-cards">
        {entries.map(({ drawing, allowedPurposes }, i) => {
          const t = tray(i),
            result = scenario?.results[i];
          return (
            <article key={t.id}>
              <h3>
                {t.name} · {n(t.widthMm)} × {n(t.heightMm)} mm
              </h3>
              <div>{t.purpose || 'Missing purpose'}</div>
              <div className="tc-pair">
                <Metrics
                  label="Before"
                  value={capacities[t.id]}
                  count={drawing.data.trayCables.length}
                />
                {result && (
                  <Metrics label="After" value={result.value} count={result.members.length} />
                )}
              </div>
              {drawing.snapshot.diagnostics.map((issue, j) => (
                <p key={j} className="tc-warning">
                  Before · {issue.message}
                </p>
              ))}
              {result && (
                <>
                  <strong className={result.blocked ? 'tc-danger' : ''}>
                    {result.blocked ? 'After · Check constraints' : 'After · Layout calculated'}
                  </strong>
                  {result.diagnostics.map((message) => (
                    <p className="tc-warning" key={message}>
                      {message}
                    </p>
                  ))}
                  <p>
                    Bundle spacing {n(result.layout.summary?.bundleSpacingContributionMm)} mm ·
                    Clamps {t.useTrefoilClamps ? 'enabled' : 'off'}
                  </p>
                </>
              )}
              <details>
                <summary>Permitted cable purposes ({allowedPurposes.length})</summary>
                {allowedPurposes.join(', ') || 'No permitted purposes for this tray.'}
              </details>
              <Section layout={drawing.layout} label="Before" />
              {result && <Section layout={result.layout} label="After" />}
            </article>
          );
        })}
      </div>
      {repeated.size > 0 && (
        <p className="tc-warning">
          {repeated.size} shared cable(s) appear on multiple trays. They stay in their original
          sections and cannot be moved.
        </p>
      )}
      {scenario && (
        <div className="tc-history" role="status">
          <b>Simulation · {scenario.limit ? 'Row cap ' + scenario.limit : 'Project row limits'}</b>
          {scenario.moves.map((move, i) => (
            <details key={i}>
              <summary>
                {tray(move.from).name} → {tray(move.to).name} · {move.ids.length} cables
              </summary>
              {move.ids.map((id) => labels.get(id)).join(', ')}
            </details>
          ))}
          <div className="eg-buttons">
            {scenario.moves.length > 1 && (
              <Button size="small" onClick={() => run(scenario.moves.slice(0, -1), scenario.limit)}>
                Undo last move
              </Button>
            )}
            <Button
              size="small"
              onClick={() => {
                setScenario(undefined);
                setSelection([]);
                setRows('');
                setError('');
              }}
            >
              Reset simulation
            </Button>
          </div>
        </div>
      )}
      <h3>Simulate cable distribution</h3>
      <div className="tc-fields">
        <Field label="Source tray">
          <Select
            value={from}
            onChange={(_, d) => {
              const index = Number(d.value);
              changePair(index, index === to ? from : to);
            }}
          >
            {entries.map((_, i) => (
              <option key={i} value={i}>
                {tray(i).name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Destination tray">
          <Select value={to} onChange={(_, d) => changePair(from, Number(d.value))}>
            {entries.map(
              (_, i) =>
                i !== from && (
                  <option key={i} value={i}>
                    {tray(i).name}
                  </option>
                ),
            )}
          </Select>
        </Field>
        <Field
          label="Test row cap"
          validationMessage={!valid ? 'Use 1 to 1000 whole rows.' : undefined}
        >
          <Input
            type="number"
            min={1}
            max={1000}
            placeholder="Project limits"
            value={rows}
            onChange={(_, d) => setRows(d.value)}
          />
        </Field>
        <Button
          appearance="primary"
          disabled={!valid || (!selection.length && limit === scenario?.limit)}
          onClick={() =>
            run(
              [
                ...(scenario?.moves ?? []),
                ...(selection.length ? [{ from, to, ids: selection }] : []),
              ],
              limit,
            )
          }
        >
          {selection.length ? 'Simulate move (' + selection.length + ')' : 'Test row limit'}
        </Button>
      </div>
      <p>
        The row cap can only tighten the current limits. Review route connectivity and mechanical
        loads separately.
      </p>
      {error && <p role="alert">{error}</p>}
      <TrayCablePicker
        key={tray(from).id}
        drawing={entries[from].drawing}
        selected={selection}
        onChange={setSelection}
        issues={issues}
      />
    </>
  );
}

function ReadComparison({ ids, context }: { ids: string[]; context: Props }) {
  const { all, token, revision, inputHashes, capacities } = context;
  const [entries, setEntries] = useState<TrayComparison[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError('');
    setEntries(undefined);
    async function read() {
      const values: TrayComparison[] = [];
      for (const id of ids) {
        const tray = all.find((t) => t.id === id);
        if (!tray || !capacities[id]) throw Error();
        const entry = await fetchTrayComparison(tray.projectId, id, token, signal);
        if (signal.aborted) return;
        const { snapshot, data } = entry.drawing;
        if (
          snapshot.projectId !== tray.projectId ||
          snapshot.projectTrayId !== id ||
          snapshot.drawingInputRevision !== revision ||
          snapshot.inputSha256 !== inputHashes[id] ||
          data.tray.updatedAt !== tray.updatedAt
        )
          throw Error();
        values.push(entry);
      }
      validateComparison(values);
      setEntries(values);
    }
    void read().catch(() => {
      if (!signal.aborted)
        setError(
          'Could not verify the selected trays. Check access or refresh the tray list before comparing.',
        );
    });
    return () => controller.abort();
  }, [ids, all, capacities, inputHashes, revision, token, retry]);
  if (error)
    return (
      <p role="alert">
        {error} <Button onClick={() => setRetry(retry + 1)}>Retry</Button>
      </p>
    );
  if (!entries) return <Spinner label="Checking tray drawings and permissions…" />;
  return <Workbench entries={entries} capacities={capacities} />;
}
export function CompareTrays(context: Props) {
  const { initial, all, close, revision, inputHashes } = context;
  const [ids, setIds] = useState([initial, context.second ?? '', '']);
  const chosen = useMemo(() => ids.filter(Boolean), [ids]);
  const ready = !!revision && chosen.every((id) => inputHashes[id]);
  const projectId = all.find((t) => t.id === initial)?.projectId;
  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        if (!d.open) close();
      }}
    >
      <DialogSurface style={{ width: 'min(1180px,96vw)', maxWidth: '96vw' }}>
        <DialogBody>
          <DialogTitle>Compare trays</DialogTitle>
          <DialogContent className="tc-body">
            <p>
              Choose two or three parallel trays. Changes stay in this window. Closing discards the
              simulation without changing routes, lengths or the network.
            </p>
            <div className="tc-fields">
              {ids.map((value, i) => (
                <Field key={i} label={i === 2 ? 'Tray 3 (optional)' : 'Tray ' + (i + 1)}>
                  <Select
                    value={value}
                    disabled={i === 2 && !ids[1]}
                    onChange={(_, d) => setIds(ids.map((id, j) => (i === j ? d.value : id)))}
                  >
                    {i > 0 && (
                      <option disabled={i === 1} value="">
                        {i === 1 ? 'Choose a tray' : 'None'}
                      </option>
                    )}
                    {all
                      .filter(
                        (t) => t.projectId === projectId && (value === t.id || !ids.includes(t.id)),
                      )
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name} · {n(t.widthMm)} mm
                        </option>
                      ))}
                  </Select>
                </Field>
              ))}
            </div>
            {chosen.length > 1 &&
              (ready ? (
                <ReadComparison
                  key={JSON.stringify([chosen, revision, chosen.map((id) => inputHashes[id])])}
                  ids={chosen}
                  context={context}
                />
              ) : (
                <p role="alert">
                  Verified drawing metrics are required. Refresh the tray list and try again.
                </p>
              ))}
          </DialogContent>
          <DialogActions>
            <Button onClick={close}>Close</Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
