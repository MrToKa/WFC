import { useState } from 'react';
import { Link } from 'react-router-dom';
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
import { generateId } from '../../../viewer-runtime/generate-id.mjs';
import {
  type ClientField,
  type ColumnConfig,
  type ImportOptions,
  type ImportReview,
  type Scope,
  sheetNames,
} from '../../../shared/equipmentExcel';
import {
  equipmentDownload,
  importWorkbook,
  saveColumns,
  type EquipmentCategory,
  type EquipmentSupplier,
} from '@/api/equipment';
import { downloadBlob } from '@/pages/Materials/Materials.utils';
import { RevisionFields, RevisionReview, newRevision } from './RevisionReview';
import { ApiError } from '@/api/http';
import { errorMessage, hasVersions } from './fields';
import { useStyles } from './styles';

type Base = { projectId: string; category: EquipmentCategory };
type Edit = Base & { refresh: () => void };
export function Download({
  projectId,
  category,
  scope = {},
  template = false,
  rackId,
  revision,
}: {
  revision?: { id: string; code: string };
  scope?: Scope;
  template?: boolean;
  rackId?: string;
} & Base) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filtered, setFiltered] = useState(false);
  const save = async () => {
    setError('');
    setBusy(true);
    try {
      const { blob } = await equipmentDownload(
        projectId,
        category,
        template,
        revision ? { revisionId: revision.id } : rackId ? { rackId } : filtered ? scope : {},
      );
      downloadBlob(
        blob,
        (rackId ? 'Rack-instruments' : sheetNames[category]) +
          (revision ? '-Rev-' + revision.code : '') +
          '.xlsx',
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {!revision && !template && !rackId && (
        <Select
          aria-label="Export scope"
          value={filtered ? 'filtered' : 'all'}
          onChange={(_, d) => setFiltered(d.value === 'filtered')}
        >
          <option value="all">Entire active tab</option>
          <option value="filtered">Filtered rows · all pages</option>
        </Select>
      )}
      <Button disabled={busy} onClick={save}>
        {revision
          ? 'Export revision'
          : rackId
            ? 'Export instruments'
            : template
              ? 'Get upload template'
              : 'Export to Excel'}
      </Button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}

export function ManageColumns({
  projectId,
  category,
  config,
  refresh,
}: Edit & { config: ColumnConfig }) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<ClientField[]>([]);
  const [count, setCount] = useState('0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = fields.filter((f) => f.active).length;
  const update = (index: number, patch: Partial<ClientField>) =>
    setFields(fields.map((f, n) => (n === index ? { ...f, ...patch } : f)));
  const move = (index: number, offset: number) => {
    const next = fields.slice();
    next.splice(index + offset, 0, ...next.splice(index, 1));
    setFields(next);
  };
  const save = async () => {
    setBusy(true);
    try {
      await saveColumns(projectId, category, { version: config.version, fields });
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
          setFields(config.fields);
          setCount(String(config.fields.filter((f) => f.active).length));
          setError('');
        }}
      >
        Manage client columns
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
              <DialogTitle>Client columns · {sheetNames[category]}</DialogTitle>
              <DialogContent>
                <div className={styles.stack}>
                  <Field label="Active column count">
                    <Input
                      type="number"
                      min={0}
                      max={16300}
                      value={count}
                      onChange={(_, d) => setCount(d.value)}
                    />
                  </Field>
                  {Number(count) > active && (
                    <Button
                      disabled={!Number.isInteger(Number(count)) || Number(count) > 16300}
                      onClick={() =>
                        setFields([
                          ...fields,
                          ...Array.from(
                            { length: Number(count) - active },
                            (): ClientField => ({
                              id: generateId(),
                              name: '',
                              type: 'text',
                              active: true,
                            }),
                          ),
                        ])
                      }
                    >
                      Add {Number(count) - active} columns
                    </Button>
                  )}
                  {Number(count) < active && (
                    <div>Select {active - Number(count)} columns to archive.</div>
                  )}
                  {fields.map((f, n) => (
                    <div className={styles.row} key={f.id}>
                      <Input
                        aria-label={'Column ' + (n + 1)}
                        value={f.name}
                        onChange={(_, d) => update(n, { name: d.value })}
                      />
                      <Select
                        aria-label={'Type ' + (n + 1)}
                        value={f.type}
                        onChange={(_, d) => update(n, { type: d.value as ClientField['type'] })}
                      >
                        {['text', 'number', 'date'].map((t) => (
                          <option key={t}>{t}</option>
                        ))}
                      </Select>
                      <Button
                        disabled={!n}
                        aria-label={'Move up ' + f.name}
                        onClick={() => move(n, -1)}
                      >
                        ↑
                      </Button>
                      <Button
                        disabled={n === fields.length - 1}
                        aria-label={'Move down ' + f.name}
                        onClick={() => move(n, 1)}
                      >
                        ↓
                      </Button>
                      <span>
                        {config.counts?.[f.id] === 1
                          ? '1 value'
                          : (config.counts?.[f.id] ?? 0) + ' values'}
                      </span>
                      <Button
                        onClick={() => {
                          if (!config.fields.some((c) => c.id === f.id))
                            setFields(fields.filter((c) => c.id !== f.id));
                          else update(n, { active: !f.active });
                          if (Number(count) === active)
                            setCount(String(active + (f.active ? -1 : 1)));
                        }}
                      >
                        {!config.fields.some((c) => c.id === f.id)
                          ? 'Remove'
                          : f.active
                            ? 'Archive'
                            : 'Restore'}
                      </Button>
                    </div>
                  ))}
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
                    count === '' ||
                    active !== Number(count) ||
                    fields.some((f) => !f.name.trim())
                  }
                  onClick={save}
                >
                  Save columns
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}

export function ImportExcel({
  projectId,
  category,
  suppliers,
  refresh,
}: Edit & { suppliers: EquipmentSupplier[] }) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [options, setOptions] = useState<ImportOptions>({ choices: {} });
  const [review, setReview] = useState<ImportReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const update = (changes: Partial<ImportOptions>) => {
    setOptions({ ...options, ...changes });
    if (review) setReview({ ...review, token: undefined });
  };
  const run = async (commit = false) => {
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      const result = await importWorkbook(
        projectId,
        category,
        file,
        options,
        commit ? review?.token : undefined,
      );
      setReview(result);
      if (result.committed) refresh();
    } catch (e) {
      setError(errorMessage(e));
      if (!commit) setReview(undefined);
      else if (options.revision && e instanceof ApiError && e.status === 409) {
        setReview(undefined);
        try {
          setReview(await importWorkbook(projectId, category, file, options));
        } catch (reason) {
          setError(errorMessage(reason));
        }
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        onClick={() => {
          setFile(undefined);
          setReview(undefined);
          setOptions({ choices: {} });
          setOpen(true);
          setError('');
        }}
      >
        Import from Excel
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
              <DialogTitle>
                {sheetNames[category]} ·{' '}
                {review?.committed ? 'Import complete' : 'Import from Excel'}
              </DialogTitle>
              <DialogContent>
                <div className={styles.stack}>
                  {!review?.committed && (
                    <fieldset disabled={busy} className={styles.grid}>
                      <label className={styles.stack}>
                        Workbook
                        <input
                          type="file"
                          accept=".xlsx"
                          onChange={(e) => {
                            setFile(e.target.files?.[0]);
                            setReview(undefined);
                            setOptions({ choices: {} });
                          }}
                        />
                      </label>
                      <Field label="Default supplier for blank cells">
                        <Select
                          value={options.supplierId ?? ''}
                          onChange={(_, d) => update({ supplierId: d.value || undefined })}
                        >
                          <option value="">Keep existing</option>
                          {suppliers
                            .filter((s) => s.active)
                            .map((s) => (
                              <option value={s.id} key={s.id}>
                                {s.name}
                              </option>
                            ))}
                        </Select>
                      </Field>
                      <Field label="Effective from for blank dates">
                        <Input
                          type="date"
                          value={options.effectiveFrom ?? ''}
                          onChange={(_, d) => update({ effectiveFrom: d.value || undefined })}
                        />
                      </Field>
                      {hasVersions(category) && (
                        <Checkbox
                          label="Import as new revision"
                          checked={!!options.revision}
                          onChange={(_, d) =>
                            update({ revision: d.checked ? newRevision() : undefined })
                          }
                        />
                      )}
                      {options.revision && (
                        <RevisionFields
                          projectId={projectId}
                          value={options.revision}
                          change={(revision) => update({ revision })}
                        />
                      )}
                    </fieldset>
                  )}
                  {review && (
                    <>
                      {review.publication && review.token && (
                        <>
                          <strong>
                            Entire active list ·{' '}
                            {review.publication.latest
                              ? 'Compared with Rev. ' + review.publication.latest.code
                              : 'First revision'}
                          </strong>
                          <RevisionReview {...review.publication} />
                        </>
                      )}
                      {review.messages.map((m) => (
                        <div key={m}>{m}</div>
                      ))}
                      <strong>
                        {['New', 'Updated', 'Unchanged', 'Needs review', 'Errors']
                          .map((s) => s + ' ' + review.rows.filter((r) => r.status === s).length)
                          .join(' · ')}
                      </strong>
                      {review.rows.map((r, n) => (
                        <div key={n} className={styles.stack}>
                          <strong>
                            {r.row ? 'Row ' + r.row : 'Existing'} ·{' '}
                            {review.committed && r.id ? (
                              <Link to={'/projects/' + projectId + '/equipment/' + r.id}>
                                {r.tag}
                              </Link>
                            ) : (
                              r.tag
                            )}{' '}
                            · {r.status}
                          </strong>
                          {r.changes.map((c, i) => (
                            <div key={i}>{c}</div>
                          ))}
                          {!review.committed &&
                            r.choices.map((c) => {
                              const value = options.choices[c.key] ?? '';
                              const set = (v: string) =>
                                update({ choices: { ...options.choices, [c.key]: v } });
                              if (c.type === 'check')
                                return (
                                  <Checkbox
                                    key={c.key}
                                    disabled={busy}
                                    label={c.label}
                                    checked={value === 'yes'}
                                    onChange={(_, d) => set(d.checked ? 'yes' : '')}
                                  />
                                );
                              return (
                                <Field key={c.key} label={c.label}>
                                  {c.options ? (
                                    <Select
                                      disabled={busy}
                                      value={value}
                                      onChange={(_, d) => set(d.value)}
                                    >
                                      <option value="">Choose…</option>
                                      {c.options.map(([id, text]) => (
                                        <option key={id} value={id}>
                                          {text}
                                        </option>
                                      ))}
                                    </Select>
                                  ) : (
                                    <Input
                                      disabled={busy}
                                      placeholder={c.value}
                                      value={value}
                                      onChange={(_, d) => set(d.value)}
                                    />
                                  )}
                                </Field>
                              );
                            })}
                        </div>
                      ))}
                    </>
                  )}
                  {error && <div role="alert">{error}</div>}
                </div>
              </DialogContent>
              <DialogActions>
                <Button disabled={busy} onClick={() => setOpen(false)}>
                  {review?.committed ? 'Close' : 'Cancel'}
                </Button>
                {!review?.committed && (
                  <>
                    <Button
                      disabled={
                        !file ||
                        busy ||
                        !!(
                          options.revision &&
                          (!options.revision.code.trim() || !options.revision.date)
                        )
                      }
                      onClick={() => run()}
                    >
                      Preview
                    </Button>
                    <Button
                      appearance="primary"
                      disabled={busy || !review?.token}
                      onClick={() => run(true)}
                    >
                      {options.revision ? 'Import and publish revision' : 'Import reviewed changes'}
                    </Button>
                  </>
                )}
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}
