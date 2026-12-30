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
} from '@fluentui/react-components';
import { saveAssembly, type EquipmentItem } from '@/api/equipment';
import { planAssembly, installationProgress } from '../../../shared/equipmentProgress';
import { errorMessage } from './fields';
import { count } from './Progress';
import { useStyles } from './styles';

export function Assembly({
  items,
  selection = [],
  onSaved,
}: {
  items: EquipmentItem[];
  selection?: string[];
  onSaved: () => void;
}) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [effective, setDate] = useState('');
  const [members, setMembers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const codes = [...new Set(items.flatMap((i) => (i.assemblyCode ? [i.assemblyCode] : [])))];
  function choose(value: string) {
    setCode(value);
    setMembers([
      ...new Set([...selection, ...items.filter((i) => i.assemblyCode === value).map((i) => i.id)]),
    ]);
  }
  const today = new Date().toLocaleDateString('sv-SE');
  let plan;
  let issue = '';
  if (open)
    try {
      plan = planAssembly(items, code, members);
    } catch (e) {
      issue = errorMessage(e);
    }
  const review = plan;
  const earliest = review?.affected
    .map((i) => i.assemblyEffective ?? '')
    .sort()
    .at(-1);
  const save = async () => {
    if (!review) return;
    setBusy(true);
    try {
      await saveAssembly(items[0].projectId, {
        category: items[0].category,
        code,
        effective,
        members,
        reviewed: review.affected.map(({ id, version }) => ({ id, version })),
      });
      setOpen(false);
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        disabled={!items.length}
        onClick={() => {
          const selected = items.find((i) => selection.includes(i.id));
          choose(selected?.assemblyCode ?? '');
          setDate(today);
          setError('');
          setOpen(true);
        }}
      >
        Assembly{selection.length > 1 ? ' (' + selection.length + ')' : ''}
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
              <DialogTitle>Assembly</DialogTitle>
              <DialogContent>
                <div className={styles.stack}>
                  <Field label="Existing assembly">
                    <Select
                      value={codes.includes(code) ? code : ''}
                      onChange={(_, d) => choose(d.value)}
                    >
                      <option value="">New assembly</option>
                      {codes.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Assembly code">
                    <Input value={code} onChange={(_, d) => setCode(d.value)} />
                  </Field>
                  <Field label="Effective date">
                    <Input
                      type="date"
                      min={earliest}
                      max={today}
                      value={effective}
                      onChange={(_, d) => setDate(d.value)}
                    />
                  </Field>
                  {codes.includes(code) && (
                    <Button onClick={() => setMembers([])}>Dissolve assembly</Button>
                  )}
                  <div style={{ maxHeight: '30vh', overflow: 'auto' }}>
                    {items.map((i) => (
                      <div key={i.id}>
                        <Checkbox
                          checked={members.includes(i.id)}
                          onChange={(_, d) =>
                            setMembers(
                              d.checked ? [...members, i.id] : members.filter((id) => id !== i.id),
                            )
                          }
                          label={
                            '#' +
                            i.number +
                            ' ' +
                            i.tag +
                            ' ' +
                            (i.element ?? '') +
                            ' · ' +
                            i.orderNo +
                            ' · ' +
                            (i.assemblyCode ?? 'Standalone')
                          }
                        />
                      </div>
                    ))}
                  </div>
                  {issue && <div>{issue}</div>}
                  {review && (
                    <>
                      <strong>
                        Our installation · {count(installationProgress(review.affected))} →{' '}
                        {count(installationProgress(review.after))}
                      </strong>
                      {effective < today && (
                        <div>
                          Recalculates periods from {effective}. On that date ·{' '}
                          {count(installationProgress(review.affected, effective))} →{' '}
                          {count(installationProgress(review.after, effective))}
                        </div>
                      )}
                      {review.affected.map((r, n) => (
                        <div key={r.id}>
                          #{r.number} {r.tag} {r.element} · {r.installedBy} {r.installedDate} ·{' '}
                          {r.assemblyCode ?? 'Standalone'} →{' '}
                          {review.after[n].assemblyCode ?? 'Standalone'}
                        </div>
                      ))}
                    </>
                  )}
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
                    !effective ||
                    effective > today ||
                    effective < (earliest ?? '') ||
                    !review?.after.some((i, n) => i.assemblyId !== review.affected[n].assemblyId)
                  }
                  onClick={save}
                >
                  Confirm membership
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}
