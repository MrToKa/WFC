import { locationStatuses, type LocationStatus } from '../../../shared/equipmentCables';
import { LocationMarker, Endpoint, Related, useConnections, EndLink } from '../Equipment/Endpoints';
import { EngineeringGrid, GridTools, useGridLayout } from './EngineeringGrid';
import { type GridView, cableFilters } from './engineeringView';
import { cableRoutingPresentation } from '@/components/pathfinder/CableRoutingValue';
import type { ChangeEvent, ReactNode, RefObject } from 'react';
import { useMemo, useState } from 'react';
import { SavedGridViews } from './SavedGridViews';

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
  Dropdown,
  Field,
  Input,
  Option,
  Spinner,
  Switch,
  Textarea,
} from '@fluentui/react-components';

import { CABLE_MTO_OPTIONS, type Cable, type CableType, type CableVersion } from '@/api/client';
import type { CableSearchCriteria } from './hooks/useCableListSection';
import {
  diffCableVersions,
  formatCableVersionSource,
  formatCableVersionTimestamp,
  formatCableVersionUser,
} from './cableVersionUtils';
import { TablePagination } from './TablePagination';
import { CABLE_LIST_COLUMNS, type CableListColumnId } from '@/api/cableListPreferences';
import { useAuth } from '@/context/AuthContext';
import { useCableListColumns } from './hooks/useCableListColumns';
import { CableListColumnsDialog } from './CableListColumnsDialog';
import { CableAutoCalculatedLength } from '@/components/pathfinder/CableAutoCalculatedLength';
import { CableObstacleRemarks, obstacleTextParts } from '@/components/pathfinder/ObstacleModelLink';
import {
  CableRoutingValue,
  routingCellAppearance,
} from '@/components/pathfinder/CableRoutingValue';

import type { ProjectDetailsStyles } from '../ProjectDetails.styles';
import { CABLE_LIST_PAGE_SIZE_OPTIONS, type CableFormState } from '../ProjectDetails.forms';

type CableListTabProps = {
  filteredLinks?: ReturnType<typeof useConnections>;
  grid?: GridView<Cable>;
  onPathFinder?: (cable: Cable) => void;
  onShowTray?: (name: string) => void;
  changeLog?: ReactNode;
  styles: ProjectDetailsStyles;
  canManageCables: boolean;
  isAdmin: boolean;
  canExport?: boolean;
  filterText: string;
  onFilterTextChange: (value: string) => void;
  filterCriteria: CableSearchCriteria;
  onFilterCriteriaChange: (value: CableSearchCriteria) => void;
  isRefreshing: boolean;
  onRefresh: () => void;
  onCreate: () => void;
  onImportClick: () => void;
  onExport: (columns: CableListColumnId[]) => void;
  onExportChangeTracker: () => void;
  onGetTemplate: () => void;
  onImportFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  isImporting: boolean;
  isExporting: boolean;
  isGettingTemplate: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  inlineEditingEnabled: boolean;
  onInlineEditingToggle: (checked: boolean) => void;
  inlineUpdatingIds: Set<string>;
  isInlineEditable: boolean;
  cableTypes: CableType[];
  items: Cable[];
  drafts: Record<string, CableFormState>;
  onDraftChange: (cableId: string, field: keyof CableFormState, value: string) => void;
  onTextFieldBlur: (
    cable: Cable,
    field:
      | 'revision'
      | 'tag'
      | 'fromLocation'
      | 'toLocation'
      | 'remarks'
      | 'routing'
      | 'delivery'
      | 'designLength',
  ) => void;
  onInlineMtoChange: (cable: Cable, nextMto: string) => void;
  onInlineCableTypeChange: (cable: Cable, nextCableTypeId: string) => void;
  onOpenVersions: (cable: Cable) => void;
  onCloseVersions: () => void;
  versionsDialog: {
    open: boolean;
    cable: Cable | null;
    versions: CableVersion[];
    loading: boolean;
    error: string | null;
  };
  pendingId: string | null;
  onDetails?: (cable: Cable) => void;
  onEdit: (cable: Cable) => void;
  onDelete: (cable: Cable) => void;
  error: string | null;
  isLoading: boolean;
  showPagination: boolean;
  page: number;
  pageSize: number;
  onPageSizeChange: (pageSize: number) => void;
  totalPages: number;
  onPreviousPage: () => void;
  onNextPage: () => void;
  onPageSelect: (page: number) => void;
};

export const CableListTab = ({
  grid,
  filteredLinks,
  onPathFinder,
  onShowTray,
  changeLog,
  styles,
  canManageCables,
  isAdmin,
  canExport = isAdmin,
  filterText,
  onFilterTextChange,
  filterCriteria,
  onFilterCriteriaChange,
  isRefreshing,
  onRefresh,
  onCreate,
  onImportClick,
  onExport,
  onExportChangeTracker,
  onGetTemplate,
  onImportFileChange,
  isImporting,
  isExporting,
  isGettingTemplate,
  fileInputRef,
  inlineEditingEnabled,
  onInlineEditingToggle,
  inlineUpdatingIds,
  isInlineEditable,
  cableTypes,
  items,
  drafts,
  onDraftChange,
  onTextFieldBlur,
  onInlineMtoChange,
  onInlineCableTypeChange,
  onOpenVersions,
  onCloseVersions,
  versionsDialog,
  pendingId,
  onDetails,
  onEdit,
  onDelete,
  error,
  isLoading,
  showPagination,
  page,
  pageSize,
  onPageSizeChange,
  totalPages,
  onPreviousPage,
  onNextPage,
  onPageSelect,
}: CableListTabProps) => {
  const { token, user } = useAuth();
  const pageLinks = useConnections(filteredLinks ? [] : items);
  const links = filteredLinks ?? pageLinks;
  const canShow = Boolean(
    user?.isAdmin || user?.role === 'engineer' || user?.role === 'technician',
  );
  const columnPreferences = useCableListColumns(token);
  const [viewColumns, setViewColumns] = useState<CableListColumnId[] | null>(null);
  const columns = viewColumns ?? columnPreferences.columns;
  const visibleColumns = new Set(columns);
  const selectedCriteria = useMemo<string[]>(() => [filterCriteria], [filterCriteria]);
  const canShowActions = Boolean(onDetails) || canManageCables;
  const showActions = canShowActions && visibleColumns.has('actions');
  const layout = useGridLayout(
    user?.id ? '2jcp.layout.cables.' + user.id : '',
    CABLE_LIST_COLUMNS.filter((c) => (c.id === 'actions' ? showActions : visibleColumns.has(c.id))),
  );
  const versionsDialogLabel =
    versionsDialog.cable?.tag?.trim() ||
    (versionsDialog.cable ? `Cable ${versionsDialog.cable.cableId}` : '');

  return (
    <div className={styles.tabPanel} role="tabpanel" aria-label="Cable list">
      <div className={styles.actionsRow}>
        <CableListColumnsDialog
          preferences={{
            ...columnPreferences,
            columns,
            save: async (next) => {
              const saved = await columnPreferences.save(next);
              if (saved) setViewColumns(null);
              return saved;
            },
          }}
          showActions={canShowActions}
        />
        <Button
          onClick={() => {
            onRefresh();
            links.refresh();
          }}
          disabled={isRefreshing}
        >
          {isRefreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
        {canManageCables ? (
          <>
            <Button appearance="primary" onClick={onCreate} disabled={cableTypes.length === 0}>
              Add cable
            </Button>
            {isAdmin ? (
              <>
                <Button onClick={onImportClick} disabled={isImporting}>
                  {isImporting ? 'Importing...' : 'Import from Excel'}
                </Button>
                <Button appearance="secondary" onClick={onGetTemplate} disabled={isGettingTemplate}>
                  {isGettingTemplate ? 'Getting template...' : 'Get upload template'}
                </Button>
                <input
                  ref={fileInputRef}
                  className={styles.hiddenInput}
                  type="file"
                  accept=".xlsx"
                  onChange={onImportFileChange}
                />
              </>
            ) : null}
            <Switch
              checked={inlineEditingEnabled}
              label="Inline edit"
              onChange={(_, data) => onInlineEditingToggle(Boolean(data.checked))}
              disabled={inlineUpdatingIds.size > 0}
            />
          </>
        ) : null}
        {canExport ? (
          <>
            <Button
              appearance="secondary"
              title="Exports the selected columns and text search results across all pages, independent of quick filters."
              onClick={() => onExport(layout.visible.map((c) => c.id))}
              disabled={isExporting || columnPreferences.loading}
            >
              {isExporting ? 'Exporting...' : 'Export to Excel'}
            </Button>
            <Button appearance="secondary" onClick={onExportChangeTracker} disabled={isExporting}>
              {isExporting ? 'Exporting...' : 'Change tracker'}
            </Button>
          </>
        ) : null}
      </div>

      <div className={styles.filtersRow}>
        <Input
          value={filterText}
          placeholder="Filter cables"
          onChange={(_, data) => onFilterTextChange(data.value)}
          aria-label="Filter cables"
        />
        <Dropdown
          selectedOptions={selectedCriteria}
          value={
            filterCriteria === 'all'
              ? 'All fields'
              : filterCriteria === 'tag'
                ? 'Tag'
                : filterCriteria === 'typeName'
                  ? 'Type'
                  : filterCriteria === 'fromLocation'
                    ? 'From location'
                    : filterCriteria === 'toLocation'
                      ? 'To location'
                      : filterCriteria === 'routing'
                        ? 'Routing'
                        : 'Delivery'
          }
          onOptionSelect={(_, data) =>
            onFilterCriteriaChange(data.optionValue as CableSearchCriteria)
          }
          aria-label="Search criteria"
        >
          <Option value="all">All fields</Option>
          <Option value="tag">Tag</Option>
          <Option value="typeName">Type</Option>
          <Option value="fromLocation">From location</Option>
          <Option value="toLocation">To location</Option>
          <Option value="routing">Routing</Option>
          <Option value="delivery">Delivery</Option>
        </Dropdown>
      </div>

      {grid && (
        <div className={styles.actionsRow}>
          <label>
            Location status{' '}
            <select
              value={grid.endpointStatus ?? ''}
              onChange={(e) =>
                grid.change({
                  endpointStatus: e.target.value as LocationStatus | '',
                  page: 1,
                  selection: null,
                })
              }
            >
              <option value="">All statuses</option>
              {locationStatuses.map((status) => (
                <option key={status}>{status}</option>
              ))}
            </select>
          </label>
          <label>
            Cable end{' '}
            <select
              value={grid.endpointSide ?? 'Either'}
              onChange={(e) =>
                grid.change({
                  endpointSide: e.target.value as 'Either' | 'From' | 'To',
                  page: 1,
                  selection: null,
                })
              }
            >
              <option value="Either">Either end</option>
              <option>From</option>
              <option>To</option>
            </select>
          </label>
        </div>
      )}
      {links.error && (
        <div role="alert">
          Could not load endpoint locations.{' '}
          <Button onClick={links.refresh}>Retry equipment links</Button>
        </div>
      )}
      <GridTools
        view={isLoading ? undefined : grid}
        filters={cableFilters}
        tools={
          <>
            {layout.tools}
            {grid && columnPreferences.ready && !isLoading && (
              <SavedGridViews
                key={grid.scope}
                grid={grid}
                layout={layout}
                cable={{ columns, apply: setViewColumns }}
              />
            )}
          </>
        }
        reset={() => {
          grid?.change({
            page: 1,
            quick: 'All cables',
            endpointSide: 'Either',
            endpointStatus: '',
            sort: [],
            selection: null,
          });
          onFilterTextChange('');
          onFilterCriteriaChange('all');
        }}
      />
      {grid && (grid.quick !== 'All cables' || grid.endpointStatus) && canExport && (
        <Caption1>
          Excel export includes all matches for the text search, across quick filters.
        </Caption1>
      )}
      {error ? <Body1 className={styles.errorText}>{error}</Body1> : null}
      {columnPreferences.loadError ? (
        <div className={styles.actionsRow}>
          <Body1 role="alert" className={styles.errorText}>
            {columnPreferences.loadError}
          </Body1>
          <Button onClick={columnPreferences.reload}>Retry column settings</Button>
        </div>
      ) : null}

      {isLoading || columnPreferences.loading || filteredLinks?.loading ? (
        <Spinner label="Loading cables..." />
      ) : items.length === 0 ? (
        <div className={styles.emptyState}>
          <Caption1>No cables found</Caption1>
          <Body1>
            {filterText || (grid && (grid.quick !== 'All cables' || grid.endpointStatus))
              ? 'Try another search or clear the filters.'
              : canManageCables
                ? isAdmin
                  ? 'Add a cable manually or import a list from Excel.'
                  : 'Add a cable manually to start building this list.'
                : 'No cables have been recorded for this project yet.'}
          </Body1>
        </div>
      ) : (
        <EngineeringGrid
          label="Cable list"
          view={grid}
          layout={layout}
          rows={items}
          allRows={grid?.allRows ?? items}
          canCopy={canExport}
          readValue={(row, id) => row[id as keyof Cable]}
          cells={(cable) => {
            const isBusy = pendingId === cable.id;
            const draft = drafts[cable.id];
            const isRowUpdating = inlineUpdatingIds.has(cable.id);
            const disableActions = isBusy || isRowUpdating;
            const currentCableType = cableTypes.find((type) => type.id === draft?.cableTypeId);
            const dates = Object.fromEntries(
              (['pullDate', 'connectedFrom', 'connectedTo', 'tested'] as const).map((field) => [
                field,
                <td key={field} className={styles.tableCell}>
                  {cable[field] ? (
                    <time dateTime={cable[field]!}>{cable[field]!.slice(0, 10)}</time>
                  ) : (
                    '-'
                  )}
                </td>,
              ]),
            );
            return {
              ...dates,
              cableId: visibleColumns.has('cableId') && (
                <td className={styles.tableCell}>{cable.cableId}</td>
              ),
              revision: visibleColumns.has('revision') && (
                <td className={styles.tableCell}>
                  {isInlineEditable && draft ? (
                    <Input
                      size="small"
                      value={draft.revision}
                      onChange={(_, data) => onDraftChange(cable.id, 'revision', data.value)}
                      onBlur={() => onTextFieldBlur(cable, 'revision')}
                      disabled={isRowUpdating}
                      aria-label="Cable revision"
                    />
                  ) : (
                    (cable.revision ?? '-')
                  )}
                </td>
              ),
              mto: visibleColumns.has('mto') && (
                <td className={styles.tableCell}>
                  {isInlineEditable && draft ? (
                    <Dropdown
                      size="small"
                      placeholder="Select MTO"
                      selectedOptions={draft.mto ? [draft.mto] : []}
                      value={draft.mto || undefined}
                      onOptionSelect={(_, data) => {
                        const nextMto = data.optionValue ?? '';
                        onDraftChange(cable.id, 'mto', nextMto);
                        onInlineMtoChange(cable, nextMto);
                      }}
                      clearable
                      disabled={isRowUpdating}
                      aria-label="Cable MTO"
                    >
                      {CABLE_MTO_OPTIONS.map((option) => (
                        <Option key={option} value={option}>
                          {option}
                        </Option>
                      ))}
                    </Dropdown>
                  ) : (
                    (cable.mto ?? '-')
                  )}
                </td>
              ),
              tag: visibleColumns.has('tag') && (
                <td className={styles.tableCell}>
                  {isInlineEditable && draft ? (
                    <Input
                      size="small"
                      value={draft.tag}
                      onChange={(_, data) => onDraftChange(cable.id, 'tag', data.value)}
                      onBlur={() => onTextFieldBlur(cable, 'tag')}
                      disabled={isRowUpdating}
                      aria-label="Cable tag"
                    />
                  ) : (
                    (cable.tag ?? '-')
                  )}
                </td>
              ),
              typeName: visibleColumns.has('typeName') && (
                <td className={styles.tableCell}>
                  {isInlineEditable && draft ? (
                    <Dropdown
                      size="small"
                      selectedOptions={draft.cableTypeId ? [draft.cableTypeId] : []}
                      value={currentCableType?.name ?? ''}
                      onOptionSelect={(_, data) => {
                        const nextTypeId = data.optionValue ?? '';
                        onDraftChange(cable.id, 'cableTypeId', nextTypeId);
                        if (!data.optionValue) {
                          return;
                        }
                        onInlineCableTypeChange(cable, data.optionValue);
                      }}
                      disabled={isRowUpdating}
                      aria-label="Cable type"
                    >
                      {cableTypes.map((type) => (
                        <Option key={type.id} value={type.id}>
                          {type.name}
                        </Option>
                      ))}
                    </Dropdown>
                  ) : (
                    cable.typeName
                  )}
                </td>
              ),
              diameterMm: visibleColumns.has('diameterMm') && (
                <td className={`${styles.tableCell} ${styles.numericCell}`}>
                  {cable.diameterMm ?? '-'}
                </td>
              ),
              weightKgPerM: visibleColumns.has('weightKgPerM') && (
                <td className={`${styles.tableCell} ${styles.numericCell}`}>
                  {cable.weightKgPerM ?? '-'}
                </td>
              ),
              fromLocation: visibleColumns.has('fromLocation') && (
                <td className={styles.tableCell}>
                  {(!isInlineEditable ||
                    !draft ||
                    draft.fromLocation === (cable.fromLocation ?? '')) && (
                    <LocationMarker end="From" match={links.map?.get(cable.id)?.From} />
                  )}
                  {isInlineEditable && draft ? (
                    <Input
                      size="small"
                      value={draft.fromLocation}
                      onChange={(_, data) => onDraftChange(cable.id, 'fromLocation', data.value)}
                      onBlur={() => onTextFieldBlur(cable, 'fromLocation')}
                      disabled={isRowUpdating}
                      aria-label="From location"
                    />
                  ) : (
                    <EndLink
                      project={cable.projectId}
                      match={links.map?.get(cable.id)?.From}
                      text={cable.fromLocation ?? '-'}
                    />
                  )}
                </td>
              ),
              toLocation: visibleColumns.has('toLocation') && (
                <td className={styles.tableCell}>
                  {(!isInlineEditable ||
                    !draft ||
                    draft.toLocation === (cable.toLocation ?? '')) && (
                    <LocationMarker end="To" match={links.map?.get(cable.id)?.To} />
                  )}
                  {isInlineEditable && draft ? (
                    <Input
                      size="small"
                      value={draft.toLocation}
                      onChange={(_, data) => onDraftChange(cable.id, 'toLocation', data.value)}
                      onBlur={() => onTextFieldBlur(cable, 'toLocation')}
                      disabled={isRowUpdating}
                      aria-label="To location"
                    />
                  ) : (
                    <EndLink
                      project={cable.projectId}
                      match={links.map?.get(cable.id)?.To}
                      text={cable.toLocation ?? '-'}
                    />
                  )}
                </td>
              ),
              routing: visibleColumns.has('routing') && (
                <td className={styles.tableCell} style={routingCellAppearance(cable)}>
                  {isInlineEditable && draft ? (
                    <Input
                      size="small"
                      value={draft.routing}
                      onChange={(_, data) => onDraftChange(cable.id, 'routing', data.value)}
                      onBlur={() => onTextFieldBlur(cable, 'routing')}
                      disabled={isRowUpdating}
                      aria-label="Routing"
                    />
                  ) : (
                    <CableRoutingValue cable={cable} />
                  )}
                </td>
              ),
              remarks: visibleColumns.has('remarks') && (
                <td className={styles.tableCell} style={{ whiteSpace: 'pre-wrap' }}>
                  {isInlineEditable && draft ? (
                    <>
                      <Textarea
                        value={draft.remarks ?? ''}
                        onChange={(_, data) => onDraftChange(cable.id, 'remarks', data.value)}
                        onBlur={() => onTextFieldBlur(cable, 'remarks')}
                        disabled={isRowUpdating}
                        maxLength={32767}
                        aria-label="Cable remarks"
                      />
                      {(draft.remarks ?? '') === (cable.remarks ?? '') &&
                      obstacleTextParts(cable.remarks ?? '', true).some(
                        (part) => part.dbId !== undefined,
                      ) ? (
                        <Caption1>
                          Show in 3D:{' '}
                          <CableObstacleRemarks
                            projectId={cable.projectId}
                            cableId={cable.id}
                            remarks={cable.remarks}
                            numbersOnly
                          />
                        </Caption1>
                      ) : null}
                    </>
                  ) : (
                    <CableObstacleRemarks
                      projectId={cable.projectId}
                      cableId={cable.id}
                      remarks={cable.remarks}
                    />
                  )}
                </td>
              ),
              delivery: visibleColumns.has('delivery') && (
                <td className={styles.tableCell}>
                  {isInlineEditable && draft ? (
                    <Input
                      size="small"
                      value={draft.delivery}
                      onChange={(_, data) => onDraftChange(cable.id, 'delivery', data.value)}
                      onBlur={() => onTextFieldBlur(cable, 'delivery')}
                      disabled={isRowUpdating}
                      aria-label="Delivery"
                    />
                  ) : (
                    (cable.delivery ?? '-')
                  )}
                </td>
              ),
              autoCalculatedLength: visibleColumns.has('autoCalculatedLength') && (
                <td className={`${styles.tableCell} ${styles.numericCell}`}>
                  <CableAutoCalculatedLength value={cable} compact />
                </td>
              ),
              designLength: visibleColumns.has('designLength') && (
                <td className={`${styles.tableCell} ${styles.numericCell}`}>
                  {isInlineEditable && draft ? (
                    <Input
                      size="small"
                      type="number"
                      min={0}
                      value={draft.designLength}
                      onChange={(_, data) => onDraftChange(cable.id, 'designLength', data.value)}
                      onBlur={() => onTextFieldBlur(cable, 'designLength')}
                      disabled={isRowUpdating}
                      aria-label="Design length"
                    />
                  ) : cable.designLength !== null ? (
                    cable.designLength
                  ) : (
                    '-'
                  )}
                </td>
              ),
              installLength: visibleColumns.has('installLength') && (
                <td className={`${styles.tableCell} ${styles.numericCell}`}>
                  {cable.installLength ?? '-'}
                </td>
              ),
              actions: showActions && (
                <td className={styles.tableCell}>
                  <div className={styles.actionsCell}>
                    {onDetails ? (
                      <Button size="small" onClick={() => onDetails(cable)}>
                        Details
                      </Button>
                    ) : null}
                    <Button
                      size="small"
                      appearance="secondary"
                      onClick={() => onOpenVersions(cable)}
                      disabled={disableActions}
                    >
                      Revisions
                    </Button>
                    {canManageCables ? (
                      <>
                        <Button
                          size="small"
                          onClick={() => onEdit(cable)}
                          disabled={disableActions}
                        >
                          Edit
                        </Button>
                        <Button
                          size="small"
                          appearance="secondary"
                          onClick={() => onDelete(cable)}
                          disabled={disableActions}
                        >
                          Delete
                        </Button>
                      </>
                    ) : null}
                  </div>
                </td>
              ),
            };
          }}
          panel={(cable) => {
            const connection = links.map?.get(cable.id);
            const draft = isInlineEditable ? drafts[cable.id] : undefined;
            const { control, tone, automatic } = cableRoutingPresentation(cable);
            const busy = pendingId === cable.id || inlineUpdatingIds.has(cable.id);
            const segments = [
              ...new Set(
                cable.routing
                  ?.split('/')
                  .map((name) => name.trim())
                  .filter((name) => name && name.toUpperCase() !== 'SECONDARY'),
              ),
            ];
            return (
              <>
                <h3>{cable.tag || 'Cable ' + cable.cableId}</h3>
                <div className="eg-buttons">
                  {canManageCables && (
                    <Button
                      size="small"
                      appearance="primary"
                      disabled={busy}
                      onClick={() => onEdit(cable)}
                    >
                      Edit
                    </Button>
                  )}
                  {onDetails && (
                    <Button size="small" disabled={busy} onClick={() => onDetails(cable)}>
                      Full details
                    </Button>
                  )}
                  <Button size="small" disabled={busy} onClick={() => onOpenVersions(cable)}>
                    Revisions
                  </Button>
                </div>
                <h4>Details</h4>
                <dl>
                  <dt>Type</dt>
                  <dd>{cable.typeName}</dd>
                  <dt>From</dt>
                  <dd>
                    {draft?.fromLocation ?? (cable.fromLocation || 'Missing')}
                    {connection &&
                      (!draft || draft.fromLocation === (cable.fromLocation ?? '')) && (
                        <Endpoint
                          canShow={canShow}
                          project={cable.projectId}
                          connection={connection}
                          end="From"
                          edit={canManageCables}
                          refresh={links.refresh}
                        />
                      )}
                  </dd>
                  <dt>To</dt>
                  <dd>
                    {draft?.toLocation ?? (cable.toLocation || 'Missing')}
                    {connection && (!draft || draft.toLocation === (cable.toLocation ?? '')) && (
                      <Endpoint
                        canShow={canShow}
                        project={cable.projectId}
                        connection={connection}
                        end="To"
                        edit={canManageCables}
                        refresh={links.refresh}
                      />
                    )}
                  </dd>
                  <dt>Design [m]</dt>
                  <dd>{cable.designLength ?? '—'}</dd>
                  <dt>Installed [m]</dt>
                  <dd>{cable.installLength ?? '—'}</dd>
                </dl>
                <Related connection={connection} project={cable.projectId} />

                <h4>Routing</h4>
                <CableRoutingValue cable={cable} />
                <dl>
                  <dt>Calculated route</dt>
                  <dd>{automatic || '—'}</dd>
                  <dt>Manual route</dt>
                  <dd>{control.manualRouting || '—'}</dd>
                  <dt>Protection</dt>
                  <dd>
                    {control.executionLocked
                      ? 'Execution lock'
                      : control.manualProtected
                        ? 'Protected'
                        : 'Unprotected'}
                  </dd>
                  <dt>Result</dt>
                  <dd>
                    {tone === 'warning'
                      ? 'Needs review'
                      : cable.autoRoutingStatus || 'Not calculated'}
                  </dd>
                </dl>
                <strong>Calculated length [m]</strong>
                <CableAutoCalculatedLength value={cable} />
                <h4>Remarks and obstacles</h4>
                <CableObstacleRemarks
                  projectId={cable.projectId}
                  cableId={cable.id}
                  remarks={cable.remarks}
                />
                <div className="eg-buttons">
                  {onPathFinder && (
                    <Button size="small" onClick={() => onPathFinder(cable)}>
                      Open in Path Finder
                    </Button>
                  )}
                  {onShowTray &&
                    segments.map((name) => (
                      <Button size="small" key={name} onClick={() => onShowTray(name)}>
                        Show tray {name}
                      </Button>
                    ))}
                </div>
              </>
            );
          }}
        />
      )}

      <div className={styles.pagination}>
        {!isLoading && !columnPreferences.loading && showPagination ? (
          <TablePagination
            styles={styles}
            page={page}
            totalPages={totalPages}
            onPrevious={onPreviousPage}
            onNext={onNextPage}
            onPageSelect={onPageSelect}
            dropdownAriaLabel="Select cable list page"
          />
        ) : null}
        <Field className={styles.rowsPerPageField} label="Rows per page" orientation="horizontal">
          <Dropdown
            className={styles.paginationDropdown}
            size="small"
            selectedOptions={[String(pageSize)]}
            value={String(pageSize)}
            onOptionSelect={(_, data) => onPageSizeChange(Number(data.optionValue))}
          >
            {CABLE_LIST_PAGE_SIZE_OPTIONS.map((size) => (
              <Option key={size} value={String(size)}>
                {String(size)}
              </Option>
            ))}
          </Dropdown>
        </Field>
      </div>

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
            <DialogTitle>Cable revisions - {versionsDialogLabel}</DialogTitle>
            <DialogContent className={styles.versionsDialogContent}>
              {versionsDialog.loading ? (
                <Spinner label="Loading revisions..." />
              ) : versionsDialog.error ? (
                <Body1 className={styles.errorText}>{versionsDialog.error}</Body1>
              ) : versionsDialog.versions.length === 0 ? (
                <Caption1>No saved revisions yet. New cable changes will appear here.</Caption1>
              ) : (
                <table className={styles.versionsDialogTable}>
                  <thead>
                    <tr>
                      <th className={styles.tableHeadCell}>Version</th>
                      <th className={styles.tableHeadCell}>Revision</th>
                      <th className={styles.tableHeadCell}>Change</th>
                      <th className={styles.tableHeadCell}>Changed by</th>
                      <th className={styles.tableHeadCell}>Changed at</th>
                      <th className={styles.tableHeadCell}>Field changes</th>
                    </tr>
                  </thead>
                  <tbody>
                    {versionsDialog.versions.map((version, index) => {
                      const previousVersion = versionsDialog.versions[index + 1] ?? null;
                      const changes = diffCableVersions(version, previousVersion);
                      const changeLabel = version.changeType === 'create' ? 'Created' : 'Updated';
                      const sourceLabel = formatCableVersionSource(version.changeSource);

                      return (
                        <tr key={version.id}>
                          <td className={styles.tableCell}>v{version.versionNumber}</td>
                          <td className={styles.tableCell}>{version.revision ?? '-'}</td>
                          <td className={styles.tableCell}>
                            {changeLabel} via {sourceLabel}
                          </td>
                          <td className={styles.tableCell}>{formatCableVersionUser(version)}</td>
                          <td className={styles.tableCell}>
                            {formatCableVersionTimestamp(version.changedAt)}
                          </td>
                          <td className={styles.tableCell}>
                            {previousVersion === null ? (
                              <Caption1>Initial snapshot</Caption1>
                            ) : changes.length === 0 ? (
                              <Caption1>No tracked field changes</Caption1>
                            ) : (
                              changes.map((change) => (
                                <div key={change.label}>
                                  <strong>{change.label}:</strong> {change.previousValue} to{' '}
                                  {change.nextValue}
                                </div>
                              ))
                            )}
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
      {changeLog}
    </div>
  );
};
