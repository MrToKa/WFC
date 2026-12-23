import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Button,
  Card,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Select,
  Title3,
} from '@fluentui/react-components';
import { assignRack, type EquipmentItem } from '@/api/equipment';
import {
  isRack,
  rackInstruments,
  type MountOption,
  type MountDecision,
  type RackAssignment,
} from '../../../shared/equipment';
import { categoryLabels, errorMessage } from './fields';
import { Download } from './Excel';
import { useStyles } from './styles';

export function mountLabel(item: MountOption) {
  return [item.tag, categoryLabels[item.category] + ' #' + item.number, item.description]
    .filter(Boolean)
    .join(' · ');
}
export function SupportLink({ item }: { item: EquipmentItem }) {
  const styles = useStyles();
  const { state } = useLocation();
  return (
    <div>
      Mounted on ·{' '}
      {item.mountedOnId ? (
        <Link
          className={styles.link}
          state={state}
          to={'/projects/' + item.projectId + '/equipment/' + item.mountedOnId}
        >
          {item.mountedOnTag}
        </Link>
      ) : (
        '—'
      )}
    </div>
  );
}

type DateChoice = { decision?: MountDecision; installedDate?: string | null };
export function validChoice(item: EquipmentItem, choice: DateChoice) {
  return (
    !item.installedDate ||
    choice.decision === 'keep' ||
    choice.decision === 'clear' ||
    (choice.decision === 'correct' &&
      !!choice.installedDate &&
      choice.installedDate !== item.installedDate)
  );
}
export function DateReview({
  item,
  choice,
  onChange,
}: {
  item: EquipmentItem;
  choice: DateChoice;
  onChange: (choice: DateChoice) => void;
}) {
  if (!item.installedDate) return null;
  return (
    <>
      <Field label={item.tag + ' · Installed date ' + item.installedDate} required>
        <Select
          value={choice.decision ?? ''}
          onChange={(_, d) => {
            const decision = d.value as MountDecision;
            onChange({ decision, installedDate: decision === 'keep' ? item.installedDate : null });
          }}
        >
          <option value="">Review installation date</option>
          <option value="keep">Keep date</option>
          <option value="correct">Correct date</option>
          <option value="clear">Clear for reinstallation</option>
        </Select>
      </Field>
      {choice.decision === 'correct' && (
        <Field label={item.tag + ' · Corrected date'} required>
          <Input
            type="date"
            value={choice.installedDate ?? ''}
            onChange={(_, d) => onChange({ ...choice, installedDate: d.value || null })}
          />
        </Field>
      )}
    </>
  );
}

function summary(rows: MountOption[]) {
  if (!rows.length) return 'No instruments assigned';
  const done = rows.filter((i) => i.installedDate).length;
  return (
    done +
    '/' +
    rows.length +
    ' installed (' +
    Math.round((100 * done) / rows.length) +
    '%) · ' +
    (rows.length - done) +
    ' remaining'
  );
}
export function RackPreview({
  item,
  directory,
  search,
}: {
  item: EquipmentItem;
  directory: MountOption[];
  search: string;
}) {
  const styles = useStyles();
  if (!isRack(item)) return null;
  return (
    <Link
      className={styles.link}
      state={{ equipmentSearch: search }}
      to={'/projects/' + item.projectId + '/equipment/' + item.id + '#instruments'}
    >
      Instruments · {summary(rackInstruments(directory, item.id))}
    </Link>
  );
}

type RackProps = { item: EquipmentItem; items: EquipmentItem[]; refresh: () => void };
function AssignInstruments({ item, items, refresh }: RackProps) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [changes, setChanges] = useState<RackAssignment['changes']>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const instruments = items.filter((i) => i.category === 'instruments' && !i.archived);
  const selected = new Map(changes.map((c) => [c.id, c]));
  const reviewed = instruments.filter((i) => selected.has(i.id));
  const save = async () => {
    setBusy(true);
    try {
      await assignRack(item.projectId, { rackId: item.id, version: item.version, changes });
      setOpen(false);
      refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
          setChanges([]);
          setError('');
          setSearch('');
        }}
      >
        Assign instruments
      </Button>
      {open && (
        <Dialog
          open
          onOpenChange={(_, d) => {
            if (!busy) setOpen(d.open);
          }}
        >
          <DialogSurface className={styles.surface}>
            <DialogBody>
              <DialogTitle>Assign instruments · {item.tag}</DialogTitle>
              <DialogContent>
                <div className={styles.stack}>
                  <Input
                    type="search"
                    aria-label="Find instruments"
                    placeholder="Tag, number, order no., description…"
                    value={search}
                    onChange={(_, d) => setSearch(d.value)}
                  />
                  <div style={{ maxHeight: '32vh', overflow: 'auto' }}>
                    {instruments
                      .filter((i) =>
                        (mountLabel(i) + ' ' + i.orderNo)
                          .toLowerCase()
                          .includes(search.trim().toLowerCase()),
                      )
                      .map((i) => {
                        const attach = i.mountedOnId !== item.id;
                        return (
                          <div key={i.id}>
                            <Checkbox
                              disabled={busy}
                              label={
                                (attach ? 'Assign ' : 'Detach ') + mountLabel(i) + ' · ' + i.orderNo
                              }
                              checked={selected.has(i.id)}
                              onChange={(_, d) =>
                                setChanges(
                                  d.checked
                                    ? [...changes, { id: i.id, version: i.version, attach }]
                                    : changes.filter((c) => c.id !== i.id),
                                )
                              }
                            />
                          </div>
                        );
                      })}
                  </div>
                  {reviewed.map((i) => {
                    const change = selected.get(i.id)!;
                    return (
                      <div key={i.id}>
                        <strong>
                          #{i.number} {i.tag}
                        </strong>{' '}
                        · {i.mountedOnTag ?? '—'} → {change.attach ? item.tag : '—'}
                        <DateReview
                          item={i}
                          choice={change}
                          onChange={(choice) =>
                            setChanges(
                              changes.map((c) => (c.id === i.id ? { ...c, ...choice } : c)),
                            )
                          }
                        />
                      </div>
                    );
                  })}
                  {error && <div role="alert">{error}</div>}
                </div>
              </DialogContent>
              <DialogActions>
                <Button disabled={busy} onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button
                  appearance="primary"
                  disabled={
                    busy ||
                    !changes.length ||
                    reviewed.length !== changes.length ||
                    reviewed.some((i) => !validChoice(i, selected.get(i.id)!))
                  }
                  onClick={save}
                >
                  Confirm changes ({changes.length})
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}

export function RackDetails({
  canEdit,
  canExport,
  ...props
}: RackProps & { canEdit: boolean; canExport?: boolean }) {
  const { item, items } = props;
  const styles = useStyles();
  const { hash, state } = useLocation();
  const [pending, setPending] = useState(false);
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (hash === '#instruments') heading.current?.focus();
  }, [hash]);
  if (!isRack(item)) return null;
  const all = rackInstruments(items, item.id);
  const rows = pending ? all.filter((i) => !i.installedDate) : all;
  return (
    <Card>
      <div className={styles.between}>
        <div id="instruments" ref={heading} tabIndex={-1}>
          <Title3 as="h2">Instruments · {summary(all)}</Title3>
        </div>
        {canExport && !item.archived && (
          <Download projectId={item.projectId} category="instruments" rackId={item.id} />
        )}
        {canEdit && !item.archived && <AssignInstruments {...props} />}
      </div>
      {all.length > 0 && (
        <>
          <Checkbox
            label="Not installed only"
            checked={pending}
            onChange={(_, d) => setPending(!!d.checked)}
          />
          <div className={styles.scroll}>
            <table className={styles.table} aria-label="Rack instruments">
              <thead>
                <tr>
                  {[
                    'No.',
                    'Tag',
                    'Order No.',
                    'Description',
                    'Installed by',
                    'Installed date',
                    'Status',
                  ].map((label) => (
                    <th key={label} scope="col">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => (
                  <tr key={i.id}>
                    <td>{i.number}</td>
                    <td>
                      <Link
                        className={styles.link}
                        state={state}
                        to={'/projects/' + item.projectId + '/equipment/' + i.id}
                      >
                        {i.tag}
                      </Link>
                    </td>
                    <td>{i.orderNo}</td>
                    <td>{i.description}</td>
                    <td>{i.installedBy}</td>
                    <td>{i.installedDate ?? '—'}</td>
                    <td>{i.installedDate ? 'Installed' : 'Pending'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!rows.length && <div>All instruments installed</div>}
        </>
      )}
    </Card>
  );
}
