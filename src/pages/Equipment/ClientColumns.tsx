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
  Select,
} from '@fluentui/react-components';
import {
  equipmentCategories,
  listEquipment,
  saveEquipment,
  type EquipmentCategory,
  type EquipmentItem,
} from '@/api/equipment';
import { useAuth } from '@/context/AuthContext';
import { type ClientField, type ColumnConfig } from '../../../shared/equipmentExcel';
import { asInput, categoryLabels, errorMessage, technicalFields, labelFor } from './fields';
import { useStyles } from './styles';

type Preferences = { order: string[]; hidden: string[] };
export function useColumnView(project: string, category: EquipmentCategory, fields: ClientField[]) {
  const { user } = useAuth();
  const key = 'equipment.columns.' + user?.id + '.' + project + '.' + category;
  const empty: Preferences = { order: [], hidden: [] };
  const [view, setView] = useState<Preferences>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (Array.isArray(saved?.order) && Array.isArray(saved?.hidden)) return saved;
    } catch {
      /* Storage may be disabled. */
    }
    return empty;
  });
  const apply = (value: Preferences) => {
    setView(value);
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* Still apply in this tab. */
    }
  };
  const sorted = fields
    .slice()
    .sort(
      (a, b) =>
        (view.order.indexOf(a.id) + 1 || Infinity) - (view.order.indexOf(b.id) + 1 || Infinity),
    );
  const move = (index: number, delta: number) => {
    const order = sorted.map((f) => f.id);
    order.splice(index + delta, 0, ...order.splice(index, 1));
    apply({ ...view, order });
  };
  const controls = fields.length > 0 && (
    <details>
      <summary>My client columns</summary>
      {sorted.map((f, i) => (
        <div key={f.id}>
          <Checkbox
            label={f.name}
            checked={!view.hidden.includes(f.id)}
            onChange={(_, d) =>
              apply({
                ...view,
                hidden: d.checked
                  ? view.hidden.filter((id) => id !== f.id)
                  : [...view.hidden, f.id],
              })
            }
          />
          <Button
            size="small"
            disabled={!i}
            aria-label={'Move left ' + f.name}
            onClick={() => move(i, -1)}
          >
            ←
          </Button>
          <Button
            size="small"
            disabled={i === sorted.length - 1}
            aria-label={'Move right ' + f.name}
            onClick={() => move(i, 1)}
          >
            →
          </Button>
        </div>
      ))}
      <Button onClick={() => apply(empty)}>Reset view</Button>
    </details>
  );
  return { controls, visible: sorted.filter((f) => !view.hidden.includes(f.id)) };
}

export function MoveCategory({
  item,
  config,
  refresh,
}: {
  item: EquipmentItem;
  config: ColumnConfig;
  refresh: () => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [target, setTarget] = useState<EquipmentCategory>();
  const [schema, setSchema] = useState<ColumnConfig>();
  const [map, setMap] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const source = config.fields.filter((f) => item.clientValues?.[f.id]);
  const choose = async (category: EquipmentCategory) => {
    setTarget(category);
    setBusy(true);
    setError('');
    setSchema(undefined);
    setConfirm(false);
    setMap({});
    try {
      const data = await listEquipment(item.projectId, { category });
      setSchema(data.config);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const dropped = technicalFields[item.category].filter(
    (k) => item[k] && target && !technicalFields[target].includes(k),
  );
  const move = async () => {
    if (!target || !schema) return;
    setBusy(true);
    try {
      const input = asInput(item);
      for (const k of dropped) delete input[k];
      delete input.process;
      const values = Object.fromEntries(
        source.filter((f) => map[f.id]).map((f) => [map[f.id], item.clientValues![f.id]]),
      );
      await saveEquipment(
        item.projectId,
        {
          ...input,
          category: target,
          clientValues: values,
          correction: true,
          schemaVersion: schema.version,
        },
        item,
      );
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
        disabled={!!item.assemblyId}
        title={item.assemblyId ? 'Remove from Assembly before moving' : undefined}
        onClick={() => {
          setOpen(true);
          setError('');
          setTarget(undefined);
          setSchema(undefined);
          setConfirm(false);
        }}
      >
        Move to another tab
      </Button>
      {open && (
        <Dialog
          open
          onOpenChange={(_, d) => {
            if (!busy) setOpen(d.open);
          }}
        >
          <DialogSurface>
            <DialogBody>
              <DialogTitle>
                Move {item.tag} · #{item.number}
              </DialogTitle>
              <DialogContent>
                <div className={styles.stack}>
                  <Field label="Destination">
                    <Select
                      disabled={busy}
                      value={target ?? ''}
                      onChange={(_, d) => choose(d.value as EquipmentCategory)}
                    >
                      <option value="" disabled>
                        Choose tab
                      </option>
                      {equipmentCategories
                        .filter((c) => c !== item.category)
                        .map((c) => (
                          <option key={c} value={c}>
                            {categoryLabels[c]}
                          </option>
                        ))}
                    </Select>
                  </Field>
                  {schema && (
                    <>
                      {source.map((f) => (
                        <Field key={f.id} label={f.name + ' · ' + item.clientValues?.[f.id]}>
                          <Select
                            value={map[f.id] ?? ''}
                            onChange={(_, d) => {
                              setConfirm(false);
                              setMap({ ...map, [f.id]: d.value });
                            }}
                          >
                            <option value="">Previous version only</option>
                            {schema.fields
                              .filter((t) => t.active)
                              .map((t) => (
                                <option
                                  key={t.id}
                                  value={t.id}
                                  disabled={map[f.id] !== t.id && Object.values(map).includes(t.id)}
                                >
                                  {t.name} · {t.type}
                                </option>
                              ))}
                          </Select>
                        </Field>
                      ))}
                      {dropped.map((k) => (
                        <div key={k}>
                          {labelFor(k, item.category)} · {item[k]} → Previous version only
                        </div>
                      ))}
                      {item.process && (
                        <div>Process connections and dates → Previous version only</div>
                      )}
                      <Checkbox
                        label="Confirm mapping and allocation of a new number in the destination tab"
                        checked={confirm}
                        onChange={(_, d) => setConfirm(!!d.checked)}
                      />
                    </>
                  )}
                  {error && <div role="alert">{error}</div>}
                </div>
              </DialogContent>
              <DialogActions>
                <Button disabled={busy} onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button disabled={busy || !confirm} onClick={move}>
                  Move
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}
