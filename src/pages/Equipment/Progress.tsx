import { generateId } from '../../../viewer-runtime/generate-id.mjs';
import { asInput, errorMessage } from './fields';
import { saveEquipment } from '@/api/equipment';
import { useState } from 'react';
import { Button, Checkbox, Field, Input, Select, Subtitle2 } from '@fluentui/react-components';
import {
  pointsOf,
  type ProcessPoint,
  type EquipmentInput,
  type EquipmentItem,
} from '../../../shared/equipment';
import {
  completion,
  isOwnInstaller,
  installationProgress,
  processProgress,
} from '../../../shared/equipmentProgress';
import { useStyles } from './styles';

export function count(value: ReturnType<typeof completion>) {
  return value.total ? value.done + '/' + value.total : 'Out of scope';
}
function DateWarning({ item }: { item: EquipmentInput }) {
  const earlier = pointsOf(item.process).filter(
    (p) => p.installedDate && (!item.installedDate || p.installedDate < item.installedDate),
  );
  if (!earlier.length) return null;
  return (
    <div role="status">
      Check installation date · {earlier.map((p) => p.code).join(', ')}{' '}
      {item.installedDate
        ? 'connected before installation.'
        : 'connected without an equipment installation date.'}
    </div>
  );
}

export function Progress({
  item,
  items,
  compact = false,
}: {
  item: EquipmentItem;
  items: EquipmentItem[];
  compact?: boolean;
}) {
  const styles = useStyles();
  const members = item.assemblyId ? items.filter((i) => i.assemblyId === item.assemblyId) : [item];
  const ours = members.filter((i) => isOwnInstaller(i.installedBy));
  const installation = installationProgress(members);
  const { physical, ours: points } = processProgress(item.process);
  return (
    <section className={styles.stack}>
      <Subtitle2>Progress</Subtitle2>
      <DateWarning item={item} />
      <div>
        Installation · {count(installation)} {installation.date}
        {item.assemblyId && (
          <>
            {' '}
            · {count(completion(ours))} elements
            <div>
              {members
                .map((i) => '#' + i.number + ' ' + i.tag + ' ' + (i.element ?? ''))
                .join(' · ')}
            </div>
          </>
        )}
      </div>
      {item.category === 'instruments' && (
        <div>
          Process connections ·{' '}
          {item.process?.status === 'na' ? (
            'Not applicable · ' + item.process.reason
          ) : item.process?.status !== 'required' ? (
            'To clarify'
          ) : (
            <>
              {count(physical)}{' '}
              {physical.date ? 'Connected' : physical.done ? 'Partial' : 'Pending'} · Us{' '}
              {count(points)}
              <div>Connected to process · {physical.date ?? '—'}</div>
              {!compact &&
                pointsOf(item.process).map((p) => (
                  <p key={p.id}>
                    <strong>
                      {p.code} {p.tag}
                    </strong>{' '}
                    {p.description} · {p.installedBy} · {p.installedDate ?? 'Pending'} {p.pid}{' '}
                    {p.note} {p.effectiveFrom && ' · Effective from ' + p.effectiveFrom}
                  </p>
                ))}
            </>
          )}
        </div>
      )}
    </section>
  );
}

export function ProgressEditor({
  existing,
  reviewingMount,
  draft,
  update,
}: {
  existing?: EquipmentItem;
  reviewingMount?: boolean;
  draft: EquipmentInput;
  update: (d: EquipmentInput) => void;
}) {
  const styles = useStyles();
  const [selected, select] = useState<string[]>([]);
  const [date, setDate] = useState('');
  const points = pointsOf(draft.process);
  const today = new Date().toISOString().slice(0, 10);
  const earliest = existing
    ? today
    : ([today, draft.installedDate, ...points.map((p) => p.installedDate)]
        .filter(Boolean)
        .sort()[0] ?? '');
  const create = (code: string): ProcessPoint => ({
    id: generateId(),
    code,
    installedBy: draft.installedBy ?? 'Others',
  });
  const replace = (rows: ProcessPoint[]) =>
    update({
      ...draft,
      process: rows.length ? { status: 'required', points: rows } : { status: 'pending' },
    });
  const patch = (id: string, data: Partial<ProcessPoint>) =>
    replace(points.map((p) => (p.id === id ? { ...p, ...data } : p)));
  return (
    <div className={styles.stack}>
      <Subtitle2>Progress</Subtitle2>
      <div className={styles.row}>
        <Field label="Installed by">
          <Input
            maxLength={500}
            placeholder="Others"
            value={draft.installedBy ?? ''}
            onChange={(_, d) =>
              update({ ...draft, effectiveFrom: undefined, installedBy: d.value })
            }
          />
        </Field>
        <Field label="Effective from">
          <Input
            type="date"
            value={draft.effectiveFrom ?? earliest}
            onChange={(_, d) => update({ ...draft, effectiveFrom: d.value || undefined })}
          />
        </Field>
        {!reviewingMount && (
          <Field label="Installed date">
            <Input
              type="date"
              value={draft.installedDate ?? ''}
              onChange={(_, d) => update({ ...draft, installedDate: d.value || null })}
            />
          </Field>
        )}
      </div>
      <DateWarning item={draft} />
      {draft.category === 'instruments' && (
        <>
          <Field label="Process connections">
            <Select
              value={draft.process?.status ?? 'pending'}
              onChange={(_, d) =>
                update({
                  ...draft,
                  process:
                    d.value === 'na'
                      ? { status: 'na', reason: '' }
                      : d.value === 'required'
                        ? { status: 'required', points: [create('1')] }
                        : { status: 'pending' },
                })
              }
            >
              <option value="pending">To clarify</option>
              <option value="na">Not applicable</option>
              <option value="required">Required</option>
            </Select>
          </Field>
          {draft.process?.status === 'na' && (
            <Field label="Reason" required>
              <Input
                value={draft.process.reason}
                onChange={(_, d) =>
                  update({ ...draft, process: { status: 'na', reason: d.value } })
                }
              />
            </Field>
          )}
          <div className={styles.row}>
            {!points.length && (
              <Button onClick={() => replace([create('HP'), create('LP')])}>
                Differential pressure
              </Button>
            )}
            <Button onClick={() => replace([...points, create('')])}>Add point</Button>
            {points.length > 1 && (
              <>
                <Input
                  aria-label="Group date"
                  type="date"
                  value={date}
                  onChange={(_, d) => setDate(d.value)}
                />
                <Button
                  disabled={!date || !points.some((p) => selected.includes(p.id))}
                  onClick={() =>
                    replace(
                      points.map((p) =>
                        selected.includes(p.id) ? { ...p, installedDate: date } : p,
                      ),
                    )
                  }
                >
                  Apply date to selected
                </Button>
              </>
            )}
          </div>
          {points.map((p, index) => (
            <fieldset key={p.id} className={styles.grid}>
              <legend>Point {index + 1}</legend>
              {points.length > 1 && (
                <Checkbox
                  label={'Select ' + p.code}
                  checked={selected.includes(p.id)}
                  onChange={(_, d) =>
                    select(d.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))
                  }
                />
              )}
              {(
                [
                  ['code', 'Point code'],
                  ['tag', 'Point tag'],
                  ['description', 'Description'],
                  ['pid', 'P&ID'],
                  ['note', 'Note'],
                ] as const
              ).map(([key, label]) => (
                <Field key={key} label={label} required={key === 'code'}>
                  <Input
                    value={p[key] ?? ''}
                    onChange={(_, d) => patch(p.id, { [key]: d.value })}
                  />
                </Field>
              ))}
              <Field label={p.code + ' · Installed by'} required>
                <Input
                  maxLength={500}
                  value={p.installedBy}
                  onChange={(_, d) =>
                    patch(p.id, { effectiveFrom: undefined, installedBy: d.value })
                  }
                />
              </Field>
              <Field label={p.code + ' · Effective from'}>
                <Input
                  type="date"
                  value={
                    p.effectiveFrom ??
                    (!existing
                      ? (draft.effectiveFrom ?? earliest)
                      : !p.version && p.installedDate && p.installedDate < today
                        ? p.installedDate
                        : today)
                  }
                  onChange={(_, d) => patch(p.id, { effectiveFrom: d.value || undefined })}
                />
              </Field>
              <Field label={p.code + ' · Installed date'}>
                <Input
                  type="date"
                  value={p.installedDate ?? ''}
                  onChange={(_, d) => patch(p.id, { installedDate: d.value || undefined })}
                />
              </Field>
              <Button onClick={() => replace(points.filter((row) => row.id !== p.id))}>
                Remove point
              </Button>
            </fieldset>
          ))}
        </>
      )}
    </div>
  );
}

export function PointCell({
  item,
  edit,
  refresh,
}: {
  item: EquipmentItem;
  edit?: () => void;
  refresh: () => void;
}) {
  const points = pointsOf(item.process);
  const [value, setValue] = useState(points[0]?.installedDate ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!points.length) return item.process?.status === 'na' ? 'N/A' : 'To clarify';
  if (!edit) return count(completion(points));
  if (points.length > 1)
    return (
      <Button
        size="small"
        onClick={(e) => {
          e.stopPropagation();
          edit();
        }}
      >
        {count(completion(points))}
      </Button>
    );
  const save = async () => {
    setBusy(true);
    try {
      await saveEquipment(
        item.projectId,
        {
          ...asInput(item),
          process: {
            status: 'required',
            points: [{ ...points[0], installedDate: value || undefined }],
          },
        },
        item,
      );
      setError('');
      refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div onClick={(e) => e.stopPropagation()}>
      <input
        aria-label={item.tag + ' ' + points[0].code + ' date'}
        type="date"
        disabled={busy}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {value !== (points[0].installedDate ?? '') && (
        <Button disabled={busy} onClick={save}>
          Save date
        </Button>
      )}
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
