import { useMemo, useState, type ChangeEvent, type RefObject } from 'react';

import {
  Body1,
  Button,
  Caption1,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  Spinner,
  Tab,
  TabList,
  TabValue,
  mergeClasses,
} from '@fluentui/react-components';

import type { ProjectFile, ProjectFileVersion } from '@/api/client';

import type { ProjectDetailsStyles } from '../ProjectDetails.styles';
import { PROJECT_FILES_PER_PAGE } from '../ProjectDetails.forms';
import {
  PROJECT_FILE_ACCEPT_TYPES,
  PROJECT_FILE_CATEGORIES,
  PROJECT_FILE_CATEGORY_LABELS,
  formatProjectFileSize,
  formatProjectFileTimestamp,
  getProjectFileCategory,
  type ProjectFileCategory,
} from './projectFileUtils';
import { DeliveryGrid } from './DeliveryGrid';
import { DocumentPreview } from './DocumentPreview';
import { Link } from 'react-router-dom';
type Category = ProjectFileCategory | 'csv';
const categories = [...PROJECT_FILE_CATEGORIES, 'csv'] as const;
const labels = { ...PROJECT_FILE_CATEGORY_LABELS, csv: 'CSV' };
const acceptTypes = { ...PROJECT_FILE_ACCEPT_TYPES, csv: '.csv' };
const fileCategory = (file: ProjectFile) =>
  /\.csv$/i.test(file.fileName) ? 'csv' : getProjectFileCategory(file);

type ProjectFilesTabProps = {
  accountId?: string;
  projectId: string;
  token: string | null;
  templates: Record<string, { fileId: string }>;
  canCopy: boolean;
  styles: ProjectDetailsStyles;
  files: ProjectFile[];
  isLoading: boolean;
  isRefreshing: boolean;
  isUploading: boolean;
  downloadingFileId: string | null;
  pendingFileId: string | null;
  error: string | null;
  canUpload: boolean;
  maxFileSizeBytes: number;
  onRefresh: () => void;
  onFileInputChange: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  onDownload: (file: ProjectFile) => Promise<void>;
  onDelete: (fileId: string) => Promise<void>;
  onOpenVersions: (file: ProjectFile) => void;
  onCloseVersions: () => void;
  versionsDialog: {
    open: boolean;
    file: ProjectFile | null;
    versions: ProjectFileVersion[];
    loading: boolean;
    error: string | null;
  };
  onDownloadVersion: (version: ProjectFileVersion) => Promise<void>;
  onDeleteVersion: (version: ProjectFileVersion) => Promise<void>;
  replaceDialog: {
    open: boolean;
    target: ProjectFile | null;
    pendingFileName: string | null;
    isReplacing: boolean;
  };
  onReplaceConfirm: () => Promise<void>;
  onReplaceCancel: () => void;
  fileInputRef: RefObject<HTMLInputElement | null>;
};

export const ProjectFilesTab = ({
  accountId,
  projectId,
  token,
  templates,
  canCopy,
  styles,
  files,
  isLoading,
  isRefreshing,
  isUploading,
  downloadingFileId,
  pendingFileId,
  error,
  canUpload,
  maxFileSizeBytes,
  onRefresh,
  onFileInputChange,
  onDownload,
  onDelete,
  onOpenVersions,
  onCloseVersions,
  versionsDialog,
  onDownloadVersion,
  onDeleteVersion,
  replaceDialog,
  onReplaceConfirm,
  onReplaceCancel,
  fileInputRef,
}: ProjectFilesTabProps) => {
  const [selectedCategory, setSelectedCategory] = useState<Category>('word');
  const [searchTextByCategory, setSearchTextByCategory] = useState<
    Partial<Record<Category, string>>
  >({});
  const [linkFilter, setLinkFilter] = useState('all');
  const {
    open: replaceDialogOpen,
    target: replaceTarget,
    pendingFileName,
    isReplacing,
  } = replaceDialog;

  const versionsDialogFileName = versionsDialog.file?.fileName ?? '';
  const searchText = searchTextByCategory[selectedCategory] ?? '';
  const normalizedSearchText = searchText.trim().toLowerCase();
  const categoryLabel = labels[selectedCategory];
  const categorySearchLabel =
    selectedCategory === 'images' ? 'pictures' : `${categoryLabel.toLowerCase()} files`;
  const hasActiveSearch = normalizedSearchText !== '' || linkFilter !== 'all';
  const documents = useMemo(() => {
    const purposes = new Map<string, string[]>();
    for (const [purpose, template] of Object.entries(templates)) {
      const names = purposes.get(template.fileId) ?? [];
      names.push(purpose);
      purposes.set(template.fileId, names);
    }
    return files
      .filter((file) => file.projectId === projectId)
      .map((file) => {
        const assigned = purposes.get(file.id) ?? [];
        const context = [file.drawingTray?.name, ...assigned].filter(Boolean).join(', ');
        return {
          ...file,
          assigned,
          context,
          uploader:
            [file.uploadedBy?.firstName, file.uploadedBy?.lastName]
              .filter(Boolean)
              .join(' ')
              .trim() ||
            file.uploadedBy?.email ||
            '—',
        };
      });
  }, [files, projectId, templates]);
  const filteredFiles = documents.filter(
    (file) =>
      fileCategory(file) === selectedCategory &&
      (linkFilter === 'all' ||
        (linkFilter === 'tray' && file.drawingTray) ||
        (linkFilter === 'template' && file.assigned.length) ||
        (linkFilter === 'none' && !file.context)) &&
      [file.fileName, file.context, file.uploader].some((text) =>
        text.toLowerCase().includes(normalizedSearchText),
      ),
  );
  const currentAcceptTypes = acceptTypes[selectedCategory];
  const emptyMessage = hasActiveSearch
    ? `No matching ${categorySearchLabel}.`
    : selectedCategory === 'images'
      ? 'No picture files uploaded yet.'
      : `No ${labels[selectedCategory]} files uploaded yet.`;

  return (
    <div className={styles.tabPanel} role="tabpanel" aria-label="Project files">
      <TabList
        selectedValue={selectedCategory}
        onTabSelect={(_, data: { value: TabValue }) => setSelectedCategory(data.value as Category)}
        aria-label="File categories"
      >
        {categories.map((category) => (
          <Tab key={category} value={category}>
            {labels[category]} ({documents.filter((file) => fileCategory(file) === category).length}
            )
          </Tab>
        ))}
      </TabList>

      <div className={styles.actionsRow}>
        <Button onClick={onRefresh} disabled={isRefreshing}>
          {isRefreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
        {canUpload ? (
          <>
            <Button
              appearance="primary"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
            >
              {isUploading ? 'Uploading...' : `Upload ${labels[selectedCategory]} file`}
            </Button>
            <input
              ref={fileInputRef}
              className={styles.hiddenInput}
              type="file"
              accept={currentAcceptTypes}
              onChange={onFileInputChange}
            />
          </>
        ) : null}
      </div>

      <div className={styles.filtersRow + ' eg-tools'}>
        <Input
          value={searchText}
          style={{ width: 'min(100%, 300px)' }}
          placeholder="File name, object or uploader"
          onChange={(_, data) => {
            setSearchTextByCategory((previous) => ({
              ...previous,
              [selectedCategory]: data.value,
            }));
          }}
          aria-label={`Search ${categorySearchLabel}`}
        />
        <label>
          Linked object{' '}
          <select value={linkFilter} onChange={(event) => setLinkFilter(event.target.value)}>
            <option value="all">All documents</option>
            <option value="tray">Tray drawing</option>
            <option value="template">Tray purpose template</option>
            <option value="none">No linked object</option>
          </select>
        </label>
        {hasActiveSearch && (
          <Button
            onClick={() => {
              setSearchTextByCategory((old) => ({ ...old, [selectedCategory]: '' }));
              setLinkFilter('all');
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {canUpload ? (
        <Caption1>
          Accepted formats for {labels[selectedCategory]}: {currentAcceptTypes.replace(/,/g, ', ')}{' '}
          (up to {formatProjectFileSize(maxFileSizeBytes)}).
        </Caption1>
      ) : null}

      {error ? <Body1 className={styles.errorText}>{error}</Body1> : null}

      {isLoading ? (
        <Spinner label="Loading files..." />
      ) : filteredFiles.length === 0 ? (
        <div className={styles.emptyState}>
          <Caption1>{emptyMessage}</Caption1>
          <Body1>
            {hasActiveSearch
              ? `Try a different name or clear the filters for ${categoryLabel}.`
              : canUpload
                ? `Use the upload button above to attach ${labels[
                    selectedCategory
                  ].toLowerCase()} files to this project.`
                : `There are no ${labels[
                    selectedCategory
                  ].toLowerCase()} files uploaded for this project.`}
          </Body1>
        </div>
      ) : (
        <DeliveryGrid
          section={'files.' + selectedCategory}
          accountId={accountId}
          projectId={projectId}
          label={categoryLabel + ' documents'}
          rows={filteredFiles}
          size={PROJECT_FILES_PER_PAGE}
          query={JSON.stringify([normalizedSearchText, linkFilter])}
          canCopy={canCopy}
          columns={[
            { id: 'fileName', label: 'File name' },
            {
              id: 'context',
              label: 'Linked object',
              format: (file) => (
                <>
                  {file.drawingTray && (
                    <Link to={`/projects/${projectId}/trays/${file.drawingTray.id}`}>
                      {file.drawingTray.name}
                    </Link>
                  )}
                  {file.assigned.length > 0 && (
                    <div>
                      <Link to={`/projects/${projectId}?tab=settings`}>
                        Template for {file.assigned.join(', ')}
                      </Link>
                    </div>
                  )}
                  {!file.context && '—'}
                </>
              ),
            },
            {
              id: 'sizeBytes',
              label: 'Size',
              format: (file) => formatProjectFileSize(file.sizeBytes),
            },
            { id: 'uploader', label: 'Uploaded by' },
            {
              id: 'uploadedAt',
              label: 'Uploaded at',
              format: (file) => formatProjectFileTimestamp(file.uploadedAt),
            },
          ]}
          actions={(file) => {
            const isDeleting = pendingFileId === file.id;
            const isDownloading = downloadingFileId === file.id;
            return (
              <div className={styles.actionsCell}>
                <Button size="small" appearance="secondary" onClick={() => onOpenVersions(file)}>
                  Versions
                </Button>
                <Button
                  size="small"
                  appearance="secondary"
                  onClick={() => void onDownload(file)}
                  disabled={isDownloading}
                >
                  {isDownloading ? 'Downloading...' : 'Download'}
                </Button>
                {canUpload && file.canDelete ? (
                  <Button
                    size="small"
                    appearance="outline"
                    onClick={() => void onDelete(file.id)}
                    disabled={isDeleting}
                  >
                    {isDeleting ? 'Deleting...' : 'Delete'}
                  </Button>
                ) : null}
              </div>
            );
          }}
          panel={(file) => (
            <div className="eg-buttons">
              <DocumentPreview key={file.uploadedAt} file={file} token={token} />
              <Button onClick={() => onOpenVersions(file)}>Version history</Button>
              <Button disabled={downloadingFileId === file.id} onClick={() => void onDownload(file)}>
                Download
              </Button>
            </div>
          )}
        />
      )}

      <Dialog
        open={replaceDialogOpen}
        onOpenChange={(_, data) => {
          if (!data.open) {
            onReplaceCancel();
          }
        }}
      >
        <DialogSurface className={styles.replaceDialogSurface}>
          <DialogBody>
            <DialogTitle>Replace file?</DialogTitle>
            <DialogContent>
              <Body1>
                {replaceTarget && pendingFileName
                  ? `Do you want to replace "${replaceTarget.fileName}" with "${pendingFileName}"?`
                  : 'Do you want to replace the existing file?'}
              </Body1>
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={onReplaceCancel} disabled={isReplacing}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                onClick={() => void onReplaceConfirm()}
                disabled={isReplacing}
              >
                {isReplacing ? 'Replacing...' : 'Replace'}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <Dialog
        open={versionsDialog.open}
        onOpenChange={(_, data) => {
          if (!data.open) {
            onCloseVersions();
          }
        }}
      >
        <DialogSurface className={styles.versionsDialogSurface}>
          <DialogBody>
            <DialogTitle>Previous versions - {versionsDialogFileName}</DialogTitle>
            <DialogContent className={styles.versionsDialogContent}>
              {versionsDialog.loading ? (
                <Spinner label="Loading versions..." />
              ) : versionsDialog.error ? (
                <Body1 className={styles.errorText}>{versionsDialog.error}</Body1>
              ) : versionsDialog.versions.length === 0 ? (
                <Caption1>No previous versions.</Caption1>
              ) : (
                <table className={styles.versionsDialogTable}>
                  <thead>
                    <tr>
                      <th className={styles.tableHeadCell}>Version</th>
                      <th className={styles.tableHeadCell}>Size</th>
                      <th className={styles.tableHeadCell}>Uploaded by</th>
                      <th className={styles.tableHeadCell}>Uploaded at</th>
                      <th className={styles.tableHeadCell}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {versionsDialog.versions.map((version) => {
                      const rawVersionUploader = version.uploadedBy
                        ? [version.uploadedBy.firstName, version.uploadedBy.lastName]
                            .filter(Boolean)
                            .join(' ')
                            .trim()
                        : '';
                      const versionUploader =
                        rawVersionUploader && rawVersionUploader !== ''
                          ? rawVersionUploader
                          : (version.uploadedBy?.email ?? '—');

                      return (
                        <tr key={version.id}>
                          <td className={styles.tableCell}>v{version.versionNumber}</td>
                          <td className={mergeClasses(styles.tableCell, styles.numericCell)}>
                            {formatProjectFileSize(version.sizeBytes)}
                          </td>
                          <td className={styles.tableCell}>{versionUploader}</td>
                          <td className={styles.tableCell}>
                            {formatProjectFileTimestamp(version.uploadedAt)}
                          </td>
                          <td className={styles.tableCell}>
                            <div className={styles.actionsCell}>
                              <Button
                                size="small"
                                appearance="secondary"
                                onClick={() => void onDownloadVersion(version)}
                              >
                                Download
                              </Button>
                              {canUpload ? (
                                <Button
                                  size="small"
                                  appearance="outline"
                                  onClick={() => void onDeleteVersion(version)}
                                >
                                  Delete
                                </Button>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </DialogContent>
            <DialogActions>
              <Button onClick={onCloseVersions}>Close</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
};
