import { ProgressEditor } from './Progress';
import { DateReview, mountLabel, validChoice } from './Mounting';
import { pointsOf, type MountDecision, type MountOption } from '../../../shared/equipment';
import { useState } from 'react';
import {
  Button,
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
  Textarea,
  Subtitle2,
} from '@fluentui/react-components';
import {
  EquipmentCollisionError,
  saveEquipment,
  type EquipmentCategory,
  type EquipmentConfirmation,
  type EquipmentInput,
  type EquipmentItem,
} from '@/api/equipment';
import {
  asInput,
  basicFields,
  categoryLabels,
  errorMessage,
  labelFor,
  sourceFields,
  technicalFields,
  type TextFieldName,
} from './fields';
import { useStyles } from './styles';

export type Action =
  { mode: 'add' } | { mode: 'archive' | 'restore' | 'edit'; item: EquipmentItem };
type Props = {
  config?: import('../../../shared/equipmentExcel').ColumnConfig;
  projectId: string;
  category: EquipmentCategory;
  directory: MountOption[];
  action: Action;
  onCancel: () => void;
  onSaved: (item: EquipmentItem) => void;
};

export function Editor({
  config,
  directory,
  action,
  projectId,
  category,
  onSaved,
  onCancel,
}: Props) {
  const styles = useStyles();
  const existing = 'item' in action ? action.item : undefined;
  const mode = action.mode;
  const [draft, setDraft] = useState<EquipmentInput>(() =>
    existing
      ? { ...asInput(existing), archived: mode === 'archive' }
      : { category, tag: '', orderNo: '', supplierName: '' },
  );
  const [supportSearch, setSupportSearch] = useState('');
  const oldSupport = directory.find((i) => i.id === existing?.mountedOnId);
  const newSupport = directory.find((i) => i.id === draft.mountedOnId);
  const [decision, setDecision] = useState<MountDecision>();
  const changedMount = (existing?.mountedOnId ?? null) !== (draft.mountedOnId ?? null);
  const reviewDate = !!(existing?.installedDate && changedMount);
  const [confirmed, setConfirmed] = useState(false);
  const removed = pointsOf(existing?.process).filter(
    (p) => p.installedDate && !pointsOf(draft.process).some((n) => n.id === p.id),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [review, setReview] = useState<{ peers: EquipmentItem[]; rows: EquipmentConfirmation[] }>();
  const archive = mode === 'archive';
  const editing = mode === 'edit' || mode === 'add';
  const title =
    mode === 'add'
      ? 'Add equipment'
      : (archive ? 'Archive' : mode === 'restore' ? 'Restore' : 'Edit') + ' ' + existing?.tag;
  const textField = (key: TextFieldName) => {
    const required = key === 'tag' || key === 'orderNo';
    const wide = key === 'description' || key === 'remarks';
    const value = draft[key] ?? '';
    const update = (text: string) => setDraft({ ...draft, [key]: text });
    return (
      <Field
        key={key}
        required={required}
        label={labelFor(key, category)}
        className={wide ? styles.span : undefined}
      >
        {wide ? (
          <Textarea value={value} onChange={(_, d) => update(d.value)} />
        ) : key === 'equipmentType' && category === 'others' ? (
          <>
            <Input list="equipment-kinds" value={value} onChange={(_, d) => update(d.value)} />
            <datalist id="equipment-kinds">
              <option value="Instrument Rack" />
            </datalist>
          </>
        ) : (
          <Input value={value} onChange={(_, d) => update(d.value)} />
        )}
      </Field>
    );
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const input = review ? { ...draft, element: review.rows[0].element.trim() } : draft;
      const saved = await saveEquipment(
        projectId,
        {
          ...input,
          schemaVersion: config?.version,
          ...(removed.length ? { correction: true } : {}),
          ...(reviewDate ? { mountDecision: decision } : {}),
        },
        existing,
        review?.rows,
      );
      onSaved(saved);
    } catch (reason) {
      if (reason instanceof EquipmentCollisionError) {
        const peers = reason.peers;
        setReview({
          peers,
          rows: [
            { id: null, version: null, element: draft.element ?? '', confirmed: false },
            ...peers.map((p) => ({
              id: p.id,
              version: p.version,
              element: p.element ?? '',
              confirmed: false,
            })),
          ],
        });
        if (review) setError(reason.message);
      } else setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const updateReview = (index: number, patch: Partial<EquipmentConfirmation>) => {
    if (!review) return;
    setReview({
      ...review,
      rows: review.rows.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    });
  };
  const codes = review?.rows.map((row) => row.element.trim().normalize('NFC').toUpperCase()) ?? [];
  const valid = review
    ? review.rows.every((row) => row.confirmed) &&
      codes.every(Boolean) &&
      new Set(codes).size === codes.length
    : Boolean(
        draft.tag.trim() &&
        draft.orderNo.trim() &&
        draft.supplierName?.trim() &&
        (draft.installedBy === undefined || draft.installedBy.trim()) &&
        pointsOf(draft.process).every((point) => point.installedBy.trim()),
      );
  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        if (!busy && !d.open) onCancel();
      }}
    >
      <DialogSurface className={styles.surface}>
        <DialogBody>
          <DialogTitle>{review ? 'Confirm matching elements' : title}</DialogTitle>
          <DialogContent>
            <div className={styles.stack} aria-busy={busy}>
              {review ? (
                <>
                  <div className={styles.notice}>
                    Tag <strong>{draft.tag}</strong> and order number{' '}
                    <strong>{draft.orderNo}</strong> are shared. Enter a different element code for
                    each row and confirm each one. If this is a duplicate, cancel and edit the
                    existing record.
                  </div>
                  {review.rows.map((row, i) => {
                    const item = i === 0 ? draft : review.peers[i - 1];
                    const label =
                      categoryLabels[item.category] +
                      ' ' +
                      (i === 0
                        ? existing
                          ? '#' + existing.number + ' (current)'
                          : '(new)'
                        : '#' + review.peers[i - 1].number);
                    return (
                      <div key={row.id ?? 'draft'} className={styles.grid}>
                        <div>
                          <strong>{label}</strong>
                          <div>{item.description}</div>
                        </div>
                        <Field label={'Element · ' + label} required>
                          <Input
                            disabled={busy}
                            value={row.element}
                            onChange={(_, d) =>
                              updateReview(i, { element: d.value, confirmed: false })
                            }
                          />
                        </Field>
                        <Checkbox
                          disabled={busy || !row.element.trim()}
                          label={'Confirm ' + label}
                          checked={row.confirmed}
                          onChange={(_, d) => updateReview(i, { confirmed: !!d.checked })}
                        />
                      </div>
                    );
                  })}
                  {codes.every(Boolean) && new Set(codes).size !== codes.length && (
                    <div role="alert" className={styles.error}>
                      Element codes must be different.
                    </div>
                  )}
                </>
              ) : editing ? (
                <>
                  <Subtitle2>
                    {categoryLabels[category]}
                    {existing ? ' #' + existing.number : ''}
                  </Subtitle2>
                  <div className={styles.grid}>
                    {basicFields.slice(0, 3).map(textField)}
                    <Field label="Supplied by" required>
                      <Input
                        maxLength={500}
                        value={draft.supplierName ?? ''}
                        onChange={(_, d) => setDraft({ ...draft, supplierName: d.value })}
                      />
                    </Field>
                    {basicFields.slice(3).map(textField)}
                  </div>
                  <ProgressEditor
                    existing={existing}
                    reviewingMount={reviewDate}
                    draft={draft}
                    update={(d) => {
                      setDraft(d);
                      setConfirmed(false);
                    }}
                  />
                  {removed.length > 0 && (
                    <Checkbox
                      checked={confirmed}
                      onChange={(_, d) => setConfirmed(!!d.checked)}
                      label={[
                        'Confirm',
                        ...removed.map((p) => 'Remove ' + p.code + ' · ' + p.installedDate),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    />
                  )}
                  <Subtitle2>Technical information</Subtitle2>
                  <div className={styles.grid}>
                    {technicalFields[category].map(textField)}
                    {sourceFields.map(textField)}
                    {config?.fields
                      .filter((f) => f.active)
                      .map((f) => (
                        <Field key={f.id} label={f.name}>
                          <Input
                            type={f.type}
                            value={draft.clientValues?.[f.id] ?? ''}
                            onChange={(_, d) =>
                              setDraft({
                                ...draft,
                                clientValues: { ...draft.clientValues, [f.id]: d.value },
                              })
                            }
                          />
                        </Field>
                      ))}
                  </div>
                </>
              ) : (
                <div>
                  {archive
                    ? 'Move this item to the archive? Its number and history will be retained.'
                    : 'Return this item to the active list?'}
                  <p>
                    {categoryLabels[category]} #{existing?.number} · {draft.tag} · {draft.orderNo}
                  </p>
                </div>
              )}
              {!archive && !review && (
                <>
                  <Input
                    type="search"
                    aria-label="Find support"
                    placeholder="Find support by tag, category, number or description"
                    value={supportSearch}
                    onChange={(_, d) => setSupportSearch(d.value)}
                  />
                  <Field label="Mounted on">
                    <Select
                      value={draft.mountedOnId ?? ''}
                      onChange={(_, d) => {
                        setDecision(undefined);
                        setDraft({
                          ...draft,
                          mountedOnId: d.value || null,
                          installedDate: existing?.installedDate ?? draft.installedDate,
                        });
                      }}
                    >
                      <option value="">No support</option>
                      {existing?.mountedOnId && !oldSupport && (
                        <option disabled value={existing.mountedOnId}>
                          {existing.mountedOnTag} (archived)
                        </option>
                      )}
                      {directory
                        .filter(
                          (i) =>
                            i.id !== existing?.id &&
                            !i.archived &&
                            (i.id === draft.mountedOnId ||
                              mountLabel(i)
                                .toLowerCase()
                                .includes(supportSearch.trim().toLowerCase())),
                        )
                        .map((i) => (
                          <option key={i.id} value={i.id}>
                            {mountLabel(i)}
                          </option>
                        ))}
                    </Select>
                  </Field>
                  {changedMount && existing && (
                    <div>
                      {oldSupport ? mountLabel(oldSupport) : (existing.mountedOnTag ?? '—')} →{' '}
                      {newSupport ? mountLabel(newSupport) : '—'}
                    </div>
                  )}
                  {reviewDate && existing && (
                    <DateReview
                      item={existing}
                      choice={{ decision, installedDate: draft.installedDate }}
                      onChange={(choice) => {
                        setDecision(choice.decision);
                        setDraft({ ...draft, installedDate: choice.installedDate });
                      }}
                    />
                  )}
                </>
              )}
              {error && (
                <div role="alert" className={styles.error}>
                  {error}
                </div>
              )}
            </div>
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
            {review && (
              <Button
                disabled={busy}
                onClick={() => {
                  setReview(undefined);
                  setError('');
                }}
              >
                Back
              </Button>
            )}
            <Button
              appearance="primary"
              disabled={
                busy ||
                !valid ||
                (reviewDate &&
                  !!existing &&
                  !validChoice(existing, { decision, installedDate: draft.installedDate })) ||
                (removed.length > 0 && !confirmed)
              }
              onClick={save}
            >
              {busy
                ? 'Saving…'
                : review
                  ? 'Confirm and save'
                  : archive
                    ? 'Archive'
                    : mode === 'restore'
                      ? 'Restore'
                      : 'Save'}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
