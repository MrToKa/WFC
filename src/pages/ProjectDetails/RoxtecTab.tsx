import { ChangeLogTable } from '@/components/ChangeLogTable';
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Spinner,
  Subtitle2,
  Textarea,
} from '@fluentui/react-components';
import { useNavigate } from 'react-router-dom';

import {
  createRoxtecEntry,
  deleteRoxtecEntry,
  fetchRoxtecEntries,
  updateRoxtecEntry,
} from '@/api/roxtec';
import type { ProjectChangeLogEntry, RoxtecEntry } from '@/api/types';

import type { ProjectDetailsStyles } from '../ProjectDetails.styles';
import { DeliveryGrid } from './DeliveryGrid';

const ROXTEC_PER_PAGE = 10;

type RoxtecDraft = Omit<RoxtecEntry, 'projectId' | 'createdAt' | 'updatedAt' | 'description'> & {
  description: string;
};

type RoxtecDialogMode = 'create' | 'edit';

const emptyDraft: RoxtecDraft = {
  id: 0,
  revision: '',
  tag: '',
  type: '',
  description: '',
};

type RoxtecTabProps = {
  accountId?: string;
  assistant?: React.ReactNode;
  canExport?: boolean;
  styles: ProjectDetailsStyles;
  projectId: string | undefined;
  token: string | null;
};

export const RoxtecTab = ({
  accountId,
  assistant,
  styles,
  projectId,
  token,
  canExport = false,
}: RoxtecTabProps) => {
  const navigate = useNavigate();
  const [changeLog, setChangeLog] = useState<ProjectChangeLogEntry[]>([]);
  const [entries, setEntries] = useState<RoxtecEntry[]>([]);
  const [draft, setDraft] = useState<RoxtecDraft>(emptyDraft);
  const [error, setError] = useState<string | null>(null);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<RoxtecDialogMode>('create');
  const [editingEntryId, setEditingEntryId] = useState<number | null>(null);
  const [filterText, setFilterText] = useState('');

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<RoxtecEntry | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const canManageRoxtec = Boolean(token);

  const loadEntries = useCallback(async () => {
    if (!projectId) {
      setEntries([]);
      setChangeLog([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);

    try {
      const response = await fetchRoxtecEntries(projectId);
      setEntries(response.entries);
      setChangeLog(response.changeLog ?? []);
    } catch (loadError) {
      console.error('Failed to load Roxtec entries', loadError);
      setError('Failed to load Roxtec entries.');
      setEntries([]);
      setChangeLog([]);
    } finally {
      setIsLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const nextRoxtecId = useMemo(() => {
    const maxId = entries.reduce((max, entry) => Math.max(max, entry.id), 0);
    return maxId + 1;
  }, [entries]);

  const openCreateDialog = useCallback(() => {
    setDraft({
      ...emptyDraft,
      id: nextRoxtecId,
    });
    setDialogMode('create');
    setEditingEntryId(null);
    setError(null);
    setIsDialogOpen(true);
  }, [nextRoxtecId]);

  const openEditDialog = useCallback((entry: RoxtecEntry) => {
    setDraft({
      id: entry.id,
      revision: entry.revision,
      tag: entry.tag,
      type: entry.type,
      description: entry.description ?? '',
    });
    setDialogMode('edit');
    setEditingEntryId(entry.id);
    setError(null);
    setIsDialogOpen(true);
  }, []);

  const closeDialog = useCallback(() => {
    setIsDialogOpen(false);
    setError(null);
    setEditingEntryId(null);
    setDialogMode('create');
  }, []);

  const updateDraft = useCallback(
    (field: keyof RoxtecDraft, value: string) => {
      setDraft((previous) => ({
        ...previous,
        [field]: value,
      }));
      if (error) {
        setError(null);
      }
    },
    [error],
  );

  const handleSaveEntry = useCallback(async () => {
    if (!projectId) {
      setError('Project ID is missing.');
      return;
    }

    if (!token) {
      setError('Sign-in required.');
      return;
    }

    const nextId = draft.id;
    const nextRevision = draft.revision.trim();
    const nextTag = draft.tag.trim();
    const nextType = draft.type.trim();
    const nextDescription = draft.description.trim();

    if (!Number.isInteger(nextId) || nextId < 1 || !nextRevision || !nextTag || !nextType) {
      setError('Rev., Tag, and Type are required.');
      return;
    }

    setIsSaving(true);

    try {
      if (dialogMode === 'edit' && editingEntryId !== null) {
        await updateRoxtecEntry(token, projectId, editingEntryId, {
          revision: nextRevision,
          tag: nextTag,
          type: nextType,
          description: nextDescription || null,
        });
      } else {
        await createRoxtecEntry(token, projectId, {
          revision: nextRevision,
          tag: nextTag,
          type: nextType,
          description: nextDescription || null,
        });
      }

      await loadEntries();
      setDraft(emptyDraft);
      setError(null);
      setIsDialogOpen(false);
      setEditingEntryId(null);
      setDialogMode('create');
    } catch (saveError) {
      console.error('Failed to save Roxtec entry', saveError);
      setError('Failed to save Roxtec entry.');
    } finally {
      setIsSaving(false);
    }
  }, [dialogMode, draft, editingEntryId, loadEntries, projectId, token]);

  const handleDeleteEntry = useCallback(async () => {
    if (!projectId || !token || !deleteTarget) {
      return;
    }

    setIsSaving(true);
    setDeleteError(null);

    try {
      await deleteRoxtecEntry(token, projectId, deleteTarget.id);
      await loadEntries();
      setDeleteTarget(null);
    } catch (deleteError) {
      console.error('Failed to delete Roxtec entry', deleteError);
      setDeleteError('Failed to delete Roxtec entry.');
    } finally {
      setIsSaving(false);
    }
  }, [deleteTarget, loadEntries, projectId, token]);

  const openDeleteDialog = useCallback((entry: RoxtecEntry) => {
    setDeleteTarget(entry);
    setDeleteError(null);
  }, []);

  const closeDeleteDialog = useCallback(() => {
    if (isSaving) {
      return;
    }

    setDeleteTarget(null);
    setDeleteError(null);
  }, [isSaving]);

  const handleOpenDetails = useCallback(
    (entryId: number) => {
      if (!projectId) {
        return;
      }

      navigate(`/projects/${projectId}/roxtec/${entryId}`);
    },
    [navigate, projectId],
  );

  const filteredEntries = useMemo(() => {
    const normalizedFilter = filterText.trim().toLowerCase();

    if (!normalizedFilter) {
      return entries;
    }

    return entries.filter((entry) => {
      const searchable = [
        String(entry.id),
        entry.revision,
        entry.tag,
        entry.type,
        entry.description ?? '',
      ]
        .join(' ')
        .toLowerCase();

      return searchable.includes(normalizedFilter);
    });
  }, [entries, filterText]);

  return (
    <div className={styles.tabPanel} role="tabpanel" aria-label="Roxtec">
      <div className={styles.panel}>
        <div className={styles.actionsRow}>
          <div>
            <Subtitle2>Roxtec</Subtitle2>
            <Body1>Add Roxtec entries to build the table.</Body1>
          </div>
          <Button onClick={() => void loadEntries()} disabled={isLoading || isSaving}>
            {isLoading ? 'Refreshing...' : 'Refresh'}
          </Button>
          {canManageRoxtec ? (
            <Button appearance="primary" onClick={openCreateDialog} disabled={isSaving}>
              Add Roxtec
            </Button>
          ) : null}
        </div>

        <div className={styles.filtersRow}>
          <Input
            value={filterText}
            onChange={(_, data) => {
              setFilterText(data.value);
            }}
            placeholder="Filter Roxtec entries"
            aria-label="Filter Roxtec entries"
          />
        </div>

        <Caption1>
          {filteredEntries.length} of {entries.length} entries
        </Caption1>

        <Dialog
          open={isDialogOpen}
          onOpenChange={(_, data) => {
            if (!data.open) {
              closeDialog();
            }
          }}
        >
          <DialogSurface>
            <form
              className={styles.dialogForm}
              onSubmit={(event) => {
                event.preventDefault();
                void handleSaveEntry();
              }}
            >
              <DialogBody>
                <DialogTitle>{dialogMode === 'create' ? 'Add Roxtec' : 'Edit Roxtec'}</DialogTitle>
                <DialogContent>
                  <Field label="ID">
                    <Input value={String(draft.id)} readOnly />
                  </Field>
                  <Field label="Rev." required>
                    <Input
                      value={draft.revision}
                      onChange={(_, data) => updateDraft('revision', data.value)}
                    />
                  </Field>
                  <Field label="Tag" required>
                    <Input
                      value={draft.tag}
                      onChange={(_, data) => updateDraft('tag', data.value)}
                    />
                  </Field>
                  <Field label="Type" required>
                    <Input
                      value={draft.type}
                      onChange={(_, data) => updateDraft('type', data.value)}
                    />
                  </Field>
                  <Field label="Description">
                    <Textarea
                      value={draft.description}
                      onChange={(_, data) => updateDraft('description', data.value)}
                      resize="vertical"
                      rows={3}
                    />
                  </Field>
                  {error ? <Body1 className={styles.errorText}>{error}</Body1> : null}
                </DialogContent>
                <DialogActions className={styles.dialogActions}>
                  <Button
                    type="button"
                    appearance="secondary"
                    onClick={closeDialog}
                    disabled={isSaving}
                  >
                    Cancel
                  </Button>
                  <Button type="submit" appearance="primary" disabled={isSaving}>
                    {dialogMode === 'create' ? 'Add Roxtec' : 'Save changes'}
                  </Button>
                </DialogActions>
              </DialogBody>
            </form>
          </DialogSurface>
        </Dialog>

        <Dialog
          open={deleteTarget !== null}
          onOpenChange={(_, data) => {
            if (!data.open) {
              closeDeleteDialog();
            }
          }}
        >
          <DialogSurface>
            <DialogBody>
              <DialogTitle>Delete Roxtec</DialogTitle>
              <DialogContent>
                <Body1>
                  Delete Roxtec entry {deleteTarget?.id}
                  {deleteTarget?.tag ? ` (${deleteTarget.tag})` : ''}?
                </Body1>
                <Caption1>This action cannot be undone.</Caption1>
                {deleteError ? <Body1 className={styles.errorText}>{deleteError}</Body1> : null}
              </DialogContent>
              <DialogActions className={styles.dialogActions}>
                <Button
                  type="button"
                  appearance="secondary"
                  onClick={closeDeleteDialog}
                  disabled={isSaving}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  appearance="primary"
                  onClick={() => void handleDeleteEntry()}
                  disabled={isSaving}
                >
                  {isSaving ? 'Deleting...' : 'Delete'}
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>

        {isLoading ? (
          <Spinner label="Loading Roxtec entries..." />
        ) : !entries.length ? (
          <Body1>No Roxtec entries yet.</Body1>
        ) : !filteredEntries.length ? (
          <Body1>No Roxtec entries match the current filter.</Body1>
        ) : (
          <DeliveryGrid
            accountId={accountId}
            projectId={projectId}
            section="roxtec"
            label="Roxtec"
            query={filterText}
            size={ROXTEC_PER_PAGE}
            canCopy={canExport}
            rows={filteredEntries.map((entry) => ({ ...entry, id: String(entry.id), entry }))}
            columns={[
              { id: 'tag', label: 'Tag' },
              { id: 'id', label: 'ID' },
              { id: 'revision', label: 'Rev.' },
              { id: 'type', label: 'Type' },
              { id: 'description', label: 'Description' },
            ]}
            panel={({ entry }) => (
              <>
                <p>Updated {entry.updatedAt.slice(0, 10)}</p>
                <Button onClick={() => handleOpenDetails(entry.id)}>
                  View details and history
                </Button>
              </>
            )}
            actions={({ entry }) => (
              <div className={styles.actionsCell}>
                <Button appearance="secondary" onClick={() => handleOpenDetails(entry.id)}>
                  Details
                </Button>
                {canManageRoxtec ? (
                  <>
                    <Button appearance="secondary" onClick={() => openEditDialog(entry)}>
                      Edit
                    </Button>
                    <Button
                      appearance="subtle"
                      onClick={() => openDeleteDialog(entry)}
                      disabled={isSaving}
                    >
                      Delete
                    </Button>
                  </>
                ) : null}
              </div>
            )}
          />
        )}
      </div>
      {assistant}
      <Accordion collapsible defaultOpenItems={[]} key={projectId}>
        <AccordionItem value="change-log" className={styles.panel}>
          <AccordionHeader>Change log</AccordionHeader>
          <AccordionPanel>
            <ChangeLogTable
              entries={changeLog}
              fileName={`project-${projectId}-roxtec-change-log`}
              canExport={canExport}
            />
          </AccordionPanel>
        </AccordionItem>
      </Accordion>
    </div>
  );
};
