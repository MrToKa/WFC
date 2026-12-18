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
  saveEquipmentSupplier,
  type EquipmentCategory,
  type EquipmentConfirmation,
  type EquipmentInput,
  type EquipmentItem,
  type EquipmentSupplier,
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
  | { mode: 'add' | 'suppliers' }
  | { mode: 'archive' | 'restore' | 'edit'; item: EquipmentItem };
type Props = {
  projectId: string;
  category: EquipmentCategory;
  suppliers: EquipmentSupplier[];
  action: Action;
  onCancel: () => void;
  onSaved: (item: EquipmentItem) => void;
  onSupplierSaved: (supplier: EquipmentSupplier) => void;
};

function Suppliers({ projectId, suppliers, onSupplierSaved, onCancel }: Props) {
  const styles = useStyles();
  const [selected, setSelected] = useState<EquipmentSupplier>();
  const [name, setName] = useState('');
  const [active, setActive] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const select = (supplier?: EquipmentSupplier) => {
    setSelected(supplier);
    setName(supplier?.name ?? '');
    setActive(supplier?.active ?? true);
    setError('');
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const saved = await saveEquipmentSupplier(projectId, name.trim(), selected, active);
      onSupplierSaved(saved);
      select();
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        if (!busy && !d.open) onCancel();
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Project suppliers</DialogTitle>
          <DialogContent>
            <div className={styles.stack}>
              <Field label="Supplier">
                <Select
                  disabled={busy}
                  value={selected?.id ?? ''}
                  onChange={(_, d) => select(suppliers.find((s) => s.id === d.value))}
                >
                  <option value="">New supplier</option>
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                      {!s.active ? ' (inactive)' : ''}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Supplier name" required>
                <Input disabled={busy} value={name} onChange={(_, d) => setName(d.value)} />
              </Field>
              {selected && (
                <Checkbox
                  disabled={busy}
                  label="Available for new equipment"
                  checked={active}
                  onChange={(_, d) => setActive(!!d.checked)}
                />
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
              Close
            </Button>
            <Button appearance="primary" disabled={busy || !name.trim()} onClick={save}>
              {selected ? 'Save changes' : 'Add supplier'}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function Editor(props: Props) {
  if (props.action.mode === 'suppliers') return <Suppliers {...props} />;
  return <ItemDialog {...props} />;
}

function ItemDialog({
  action,
  projectId,
  category,
  suppliers,
  onSaved,
  onSupplierSaved,
  onCancel,
}: Props) {
  const styles = useStyles();
  const existing = 'item' in action ? action.item : undefined;
  const mode = action.mode;
  const [draft, setDraft] = useState<EquipmentInput>(() =>
    existing
      ? { ...asInput(existing), archived: mode === 'archive' }
      : { category, tag: '', orderNo: '', supplierId: '' },
  );
  const [newSupplier, setNewSupplier] = useState('');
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
        ) : (
          <Input value={value} onChange={(_, d) => update(d.value)} />
        )}
      </Field>
    );
  };
  const addSupplier = async () => {
    setBusy(true);
    setError('');
    try {
      const supplier = await saveEquipmentSupplier(projectId, newSupplier.trim());
      onSupplierSaved(supplier);
      setDraft({ ...draft, supplierId: supplier.id });
      setNewSupplier('');
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const input = review ? { ...draft, element: review.rows[0].element.trim() } : draft;
      const saved = await saveEquipment(projectId, input, existing, review?.rows);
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
    : Boolean(draft.tag.trim() && draft.orderNo.trim() && draft.supplierId);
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
                      <Select
                        disabled={busy}
                        value={draft.supplierId}
                        onChange={(_, d) => setDraft({ ...draft, supplierId: d.value })}
                      >
                        <option value="">Select a supplier</option>
                        {suppliers
                          .filter((s) => s.active || s.id === existing?.supplierId)
                          .map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name}
                              {s.active ? '' : ' (inactive)'}
                            </option>
                          ))}
                      </Select>
                    </Field>
                    {basicFields.slice(3).map(textField)}
                  </div>
                  <details open={!suppliers.some((s) => s.active)}>
                    <summary>Add a project supplier</summary>
                    <div className={styles.row}>
                      <Input
                        aria-label="New supplier name"
                        value={newSupplier}
                        disabled={busy}
                        onChange={(_, d) => setNewSupplier(d.value)}
                      />
                      <Button disabled={busy || !newSupplier.trim()} onClick={addSupplier}>
                        Add supplier
                      </Button>
                    </div>
                  </details>
                  <Subtitle2>Technical information</Subtitle2>
                  <div className={styles.grid}>
                    {technicalFields[category].map(textField)}
                    {sourceFields.map(textField)}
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
            <Button appearance="primary" disabled={busy || !valid} onClick={save}>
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
