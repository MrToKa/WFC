import { useRef, useState } from 'react';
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
} from '@fluentui/react-components';
import {
  listRevisions,
  previewRevision,
  publishRevision,
  readRevision,
  type EquipmentCategory,
} from '@/api/equipment';
import { ApiError } from '@/api/http';
import type { Revision, RevisionPreview, Snapshot } from '../../../shared/equipmentRevisions';
import { RevisionFields, RevisionReview, newRevision } from './RevisionReview';
import { Download } from './Excel';
import { errorMessage, categoryLabels } from './fields';
import { useStyles } from './styles';

export function Revisions({
  projectId,
  category,
  canEdit,
  canExport,
}: {
  projectId: string;
  category: EquipmentCategory;
  canEdit: boolean;
  canExport?: boolean;
}) {
  const styles = useStyles();
  const title = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [entries, setEntries] = useState<Revision[]>([]);
  const [draft, setDraft] = useState<RevisionPreview>();
  const [input, setInput] = useState(newRevision);
  const [saved, setSaved] = useState<{
    entry: Revision;
    current: Snapshot;
    previous?: Snapshot;
    from: string;
  }>();
  async function run(action: () => Promise<void>) {
    // Keep focus inside the modal when the submit button is replaced.
    title.current?.focus();
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function view(entry: Revision, from = '') {
    const [current, previous] = await Promise.all([
      readRevision(projectId, category, entry.id),
      from ? readRevision(projectId, category, from) : undefined,
    ]);
    setSaved({ entry, current, previous, from });
  }
  async function load() {
    setSaved(undefined);
    setDraft(undefined);
    const list = await listRevisions(projectId, category);
    setEntries(list);
    if (list.length) await view(list[0], list[1]?.id);
  }
  async function publish() {
    if (!draft) return;
    try {
      await publishRevision(projectId, category, input, draft.token);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setDraft(await previewRevision(projectId, category));
      }
      throw e;
    }
    await load();
  }
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
          void run(load);
        }}
      >
        List revisions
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
              <DialogTitle ref={title} tabIndex={-1}>
                {categoryLabels[category]} · {draft ? 'New revision' : 'List revisions'}
              </DialogTitle>
              <DialogContent>
                <div className={styles.stack}>
                  {busy && <div role="status">Loading…</div>}
                  {error && (
                    <div role="alert" className={styles.error}>
                      {error}
                    </div>
                  )}
                  {draft ? (
                    <>
                      <fieldset disabled={busy} className={styles.grid}>
                        <RevisionFields projectId={projectId} value={input} change={setInput} />
                      </fieldset>
                      <strong>
                        Entire active list ·{' '}
                        {draft.latest
                          ? 'Compared with Rev. ' + draft.latest.code
                          : 'First revision'}
                      </strong>
                      <RevisionReview key={draft.token} {...draft} />
                    </>
                  ) : saved ? (
                    <>
                      <div className={styles.row}>
                        <Field label="Published revision">
                          <Select
                            disabled={busy}
                            value={saved.entry.id}
                            onChange={(_, d) => {
                              const entry = entries.find((e) => e.id === d.value)!;
                              void run(() => view(entry));
                            }}
                          >
                            {entries.map((e) => (
                              <option key={e.id} value={e.id}>
                                Rev. {e.code} · {e.date}
                              </option>
                            ))}
                          </Select>
                        </Field>
                        <Field label="Compare with">
                          <Select
                            disabled={busy}
                            value={saved.from}
                            onChange={(_, d) => void run(() => view(saved.entry, d.value))}
                          >
                            <option value="">View only</option>
                            {entries
                              .filter((e) => e.id !== saved.entry.id)
                              .map((e) => (
                                <option key={e.id} value={e.id}>
                                  Rev. {e.code} · {e.date}
                                </option>
                              ))}
                          </Select>
                        </Field>
                        {canExport && (
                          <Download
                            projectId={projectId}
                            category={category}
                            revision={saved.entry}
                          />
                        )}
                      </div>
                      <div>
                        Published by {saved.entry.actor} ·{' '}
                        {new Date(saved.entry.at).toLocaleString()} {saved.entry.fileName}{' '}
                        {saved.entry.comment}
                      </div>
                      <RevisionReview
                        viewOnly={!saved.from}
                        key={saved.entry.id + saved.from}
                        {...saved}
                      />
                    </>
                  ) : (
                    !busy && !error && <div>No published revisions.</div>
                  )}
                </div>
              </DialogContent>
              <DialogActions>
                <Button
                  disabledFocusable={busy}
                  onClick={() => {
                    if (!busy) setOpen(false);
                  }}
                >
                  Close
                </Button>
                {draft ? (
                  <>
                    <Button disabled={busy} onClick={() => void run(load)}>
                      Cancel
                    </Button>
                    <Button
                      appearance="primary"
                      disabled={busy || !input.code.trim() || !input.date}
                      onClick={() => void run(publish)}
                    >
                      Publish revision
                    </Button>
                  </>
                ) : (
                  canEdit && (
                    <Button
                      disabled={busy}
                      appearance="primary"
                      onClick={() =>
                        void run(async () => {
                          setInput(newRevision());
                          setDraft(await previewRevision(projectId, category));
                        })
                      }
                    >
                      New revision
                    </Button>
                  )
                )}
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}
