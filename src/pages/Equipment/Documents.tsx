import { useEffect, useRef, useState } from 'react';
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
  Spinner,
  Title3,
} from '@fluentui/react-components';
import { useAuth } from '@/context/AuthContext';
import { uploadTemplateFile } from '@/api/templateFiles';
import { uploadProjectFile } from '@/api/projectFiles';
import {
  assignFiles,
  detachFile,
  documentChoices,
  downloadAssigned,
  listAssignments,
} from '@/api/equipmentDocuments';
import { downloadBlob } from '@/pages/Materials/Materials.utils';
import type {
  Source,
  EquipmentDocument,
  DocumentChoice,
  Assignment,
} from '../../../shared/equipmentDocuments';
import { equipmentKey, type EquipmentItem } from '../../../shared/equipment';
import { categoryLabels, errorMessage } from './fields';
import { useStyles } from './styles';

type Props = { project: string; items: EquipmentItem[]; saved: () => void };
type Picked = Assignment['files'][number];
export function AssignDocuments({
  project,
  items,
  saved,
  component,
}: Props & { component?: EquipmentItem[] }) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  return (
    <>
      <Button
        disabled={!items.length}
        onClick={() => {
          setNotice('');
          setOpen(true);
        }}
      >
        Assign document
      </Button>
      {notice && <span role="status">{notice}</span>}
      {open && (
        <Picker
          project={project}
          items={items}
          component={component}
          close={() => setOpen(false)}
          saved={() => {
            setOpen(false);
            setNotice('Documents assigned.');
            saved();
          }}
        />
      )}
    </>
  );
}
function Picker({
  project,
  items,
  component,
  close,
  saved,
}: Props & { component?: EquipmentItem[]; close: () => void }) {
  const { token, user } = useAuth();
  const styles = useStyles();
  const [source, setSource] = useState<Source>('Documents');
  const [all, setAll] = useState(false);
  const [choices, setChoices] = useState<DocumentChoice[]>();
  const [selected, setSelected] = useState<Picked[]>([]);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [sheet, setSheet] = useState('');
  const [revision, setRevision] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, refresh] = useState(0);
  const [uploaded, setUploaded] = useState('');
  const targets = all && component ? component : items;
  useEffect(() => {
    const ctrl = new AbortController();
    setChoices(undefined);
    documentChoices(project, source, ctrl.signal)
      .then((result) => {
        if (ctrl.signal.aborted) return;
        setChoices(result);
        if (uploaded) setSearch(result.find((f) => f.id === uploaded && f.current)?.name ?? '');
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          setChoices([]);
          setError(errorMessage(e));
        }
      });
    return () => ctrl.abort();
  }, [project, source, reload, uploaded]);
  const versions = new Map<string, DocumentChoice[]>();
  for (const file of choices ?? []) {
    if (!versions.has(file.id)) versions.set(file.id, []);
    versions.get(file.id)!.push(file);
  }
  const visible = choices?.filter(
    (f) =>
      f.current &&
      (selected.some((c) => c.id === f.id) ||
        versions
          .get(f.id)!
          .some((v) => v.name.toLowerCase().includes(search.trim().toLowerCase()))),
  );
  function pick(id: string, choice?: Picked) {
    setSelected((old) => [...old.filter((f) => f.id !== id), ...(choice ? [choice] : [])]);
  }
  async function upload(file: File) {
    if (!token) return;
    setBusy(true);
    setError('');
    try {
      const result =
        source === 'Documents'
          ? await uploadTemplateFile(token, file)
          : await uploadProjectFile(token, project, file);
      setUploaded(result.file.id);
      refresh((n) => n + 1);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    setBusy(true);
    setError('');
    try {
      await assignFiles(project, {
        source,
        targets: targets.map(({ id, version }) => ({ id, version })),
        componentOf: all ? items[0].id : undefined,
        files: selected,
        type,
        sheet,
        revision,
        note,
      });
      saved();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(_, d) => {
        if (!d.open && !busy) close();
      }}
    >
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Assign document</DialogTitle>
          <DialogContent>
            <fieldset disabled={busy} style={{ border: 0, padding: 0, display: 'grid', gap: 10 }}>
              {component && component.length > 1 && (
                <Checkbox
                  label="Entire component"
                  checked={all}
                  onChange={(_, d) => setAll(!!d.checked)}
                />
              )}
              <strong>Equipment ({targets.length})</strong>
              <ul style={{ maxHeight: 100, overflow: 'auto', margin: 0 }}>
                {targets.map((t) => (
                  <li key={t.id}>
                    {categoryLabels[t.category]} #{t.number} · {t.tag} · {t.orderNo} {t.element}
                  </li>
                ))}
              </ul>
              <Field label="Source">
                <Select
                  value={source}
                  onChange={(_, d) => {
                    setSource(d.value as Source);
                    setChoices(undefined);
                    setSelected([]);
                    setUploaded('');
                    setSearch('');
                    setError('');
                  }}
                >
                  <option value="Documents">Documents · all projects</option>
                  <option value="Files">Files · this project</option>
                </Select>
              </Field>
              {(source === 'Files' || user?.isAdmin) && (
                <label>
                  {source === 'Documents'
                    ? 'New uploads are shared across all projects.'
                    : 'New uploads are available in this project only.'}
                  <input
                    aria-label="Upload to library"
                    type="file"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void upload(file);
                    }}
                  />
                </label>
              )}
              <Field label="Search files">
                <Input type="search" value={search} onChange={(_, d) => setSearch(d.value)} />
              </Field>
              <div style={{ maxHeight: 230, overflow: 'auto' }}>
                {!choices ? (
                  <Spinner label="Loading files" />
                ) : !visible?.length ? (
                  'No matching files.'
                ) : null}
                {visible?.map((f) => {
                  const choice = selected.find((c) => c.id === f.id);
                  const options = versions.get(f.id)!;

                  return (
                    <div key={f.id}>
                      <Checkbox
                        label={f.name}
                        checked={!!choice}
                        onChange={(_, d) =>
                          pick(
                            f.id,
                            d.checked
                              ? {
                                  id: f.id,
                                  upload: f.upload,
                                  mode: source === 'Documents' ? 'Latest' : 'Fixed version',
                                }
                              : undefined,
                          )
                        }
                      />
                      {choice && (
                        <Select
                          aria-label={'Version for ' + f.name}
                          value={choice.mode === 'Latest' ? 'latest' : choice.upload}
                          onChange={(_, d) =>
                            pick(f.id, {
                              id: f.id,
                              mode: d.value === 'latest' ? 'Latest' : 'Fixed version',
                              upload: d.value === 'latest' ? f.upload : d.value,
                            })
                          }
                        >
                          <option value="latest">Latest · upload {f.number}</option>
                          {options.map((v) => (
                            <option key={v.upload} value={v.upload}>
                              Fixed version · upload {v.number} · {v.name}
                            </option>
                          ))}
                        </Select>
                      )}
                    </div>
                  );
                })}
              </div>
              <Field label="Document type" required>
                <Input value={type} maxLength={100} onChange={(_, d) => setType(d.value)} />
              </Field>
              <div className={styles.row}>
                <Field label="Project revision">
                  <Input
                    value={revision}
                    maxLength={100}
                    onChange={(_, d) => setRevision(d.value)}
                  />
                </Field>
                <Field label="Sheet / page">
                  <Input value={sheet} maxLength={100} onChange={(_, d) => setSheet(d.value)} />
                </Field>
              </div>
              <Field label="Note">
                <Input value={note} maxLength={1000} onChange={(_, d) => setNote(d.value)} />
              </Field>
            </fieldset>
            {error && <p role="alert">{error}</p>}
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button
              appearance="primary"
              disabled={busy || !choices || !selected.length || !type.trim() || !targets.length}
              onClick={submit}
            >
              Assign {selected.length} {selected.length === 1 ? 'file' : 'files'} to{' '}
              {targets.length} {targets.length === 1 ? 'item' : 'items'}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
function previewType(name: string) {
  if (/\.pdf$/i.test(name)) return 'application/pdf';
  if (/\.png$/i.test(name)) return 'image/png';
  if (/\.jpe?g$/i.test(name)) return 'image/jpeg';
  return '';
}
export function Documents({
  project,
  item,
  items,
  edit,
}: {
  project: string;
  item: EquipmentItem;
  items: EquipmentItem[];
  edit: boolean;
}) {
  const { token, user } = useAuth();
  const allowed =
    !!token && (user?.isAdmin || user?.role === 'engineer' || user?.role === 'technician');
  const styles = useStyles();
  const [rows, setRows] = useState<EquipmentDocument[]>();
  const [error, setError] = useState('');
  const [reload, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [preview, setPreview] = useState<{ url: string; name: string; type: string }>();
  const operation = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!allowed) return;
    const ctrl = new AbortController();
    setError('');
    setRows(undefined);
    setPreview(undefined);
    listAssignments(project, item.id, ctrl.signal)
      .then((r) => {
        if (!ctrl.signal.aborted) setRows(r);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(errorMessage(e));
      });
    return () => {
      ctrl.abort();
      operation.current?.abort();
    };
  }, [project, item.id, reload, allowed, token]);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview.url);
    },
    [preview],
  );
  if (!allowed) return null;
  const update = () => refresh((n) => n + 1);
  async function access(d: EquipmentDocument, action: 'preview' | 'download' | 'remove') {
    if (!token) return;
    const ctrl = new AbortController();
    operation.current = ctrl;
    setBusy(true);
    setError('');
    try {
      if (action === 'remove') {
        await detachFile(project, item.id, d.id);
        setConfirm('');
        update();
        return;
      }
      const { blob } = await downloadAssigned(project, item.id, d.id, token, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (action === 'download') downloadBlob(blob, d.name);
      else {
        const type = previewType(d.name);
        setPreview({
          name: d.name,
          type,
          url: URL.createObjectURL(blob.slice(0, blob.size, type)),
        });
      }
    } catch (e) {
      if (!ctrl.signal.aborted) setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      <Title3 as="h2">Documents</Title3>
      <div className={styles.row}>
        {edit && !item.archived && (
          <AssignDocuments
            project={project}
            items={[item]}
            component={items.filter(
              (t) => !t.archived && equipmentKey(t.tag) === equipmentKey(item.tag),
            )}
            saved={update}
          />
        )}
        <Button disabled={busy} onClick={update}>
          Refresh documents
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!rows && !error && <Spinner label="Loading documents" />}
      {rows?.length === 0 && <div>No documents assigned.</div>}
      {rows?.map((d) => (
        <div key={d.id}>
          <strong>{d.name}</strong> · {d.type} · {d.source} · {d.mode} · Upload {d.number}
          {!d.current && <b> · Newer version available</b>}
          <div>
            {[d.revision && 'Revision ' + d.revision, d.sheet && 'Sheet / page ' + d.sheet, d.note]
              .filter(Boolean)
              .join(' · ')}
          </div>
          <div className={styles.row}>
            {previewType(d.name) && (
              <Button disabled={busy} onClick={() => access(d, 'preview')}>
                Preview
              </Button>
            )}
            <Button disabled={busy} onClick={() => access(d, 'download')}>
              Download
            </Button>
            {edit &&
              (confirm === d.id ? (
                <>
                  <Button disabled={busy} onClick={() => access(d, 'remove')}>
                    Confirm unassign
                  </Button>
                  <Button onClick={() => setConfirm('')}>Cancel</Button>
                </>
              ) : (
                <Button disabled={busy} onClick={() => setConfirm(d.id)}>
                  Unassign
                </Button>
              ))}
          </div>
        </div>
      ))}
      {preview && (
        <Dialog
          open
          onOpenChange={(_, d) => {
            if (!d.open) setPreview(undefined);
          }}
        >
          <DialogSurface>
            <DialogBody>
              <DialogTitle>{preview.name}</DialogTitle>
              <DialogContent>
                {preview.type === 'application/pdf' ? (
                  <iframe
                    title={preview.name}
                    src={preview.url}
                    style={{ width: '100%', height: '60vh' }}
                  />
                ) : (
                  <img src={preview.url} alt={preview.name} style={{ maxWidth: '100%' }} />
                )}
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setPreview(undefined)}>Close preview</Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </Card>
  );
}
