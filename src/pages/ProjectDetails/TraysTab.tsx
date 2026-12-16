import { EngineeringGrid, GridTools, useGridLayout } from './EngineeringGrid';
import { type GridView, type TrayCapacity, trayFilters } from './engineeringView';
import { TrayInspector, CapacityStatus } from './TrayInspector';
import { useAuth } from '@/context/AuthContext';
import type { ChangeEvent, ReactNode, RefObject } from 'react';
import { useMemo, useState } from 'react';
import { CompareTrays } from './CompareTrays';
import { SavedGridViews } from './SavedGridViews';

import {
  Body1,
  Button,
  Caption1,
  Dropdown,
  Input,
  Option,
  Spinner,
  mergeClasses,
} from '@fluentui/react-components';

import type { Tray } from '@/api/client';
import type { TraySearchCriteria } from './hooks/useTraysSection';
import { TablePagination } from './TablePagination';

import type { ProjectDetailsStyles } from '../ProjectDetails.styles';

const trayColumns = Object.entries({
  name: 'Name',
  type: 'Type',
  purpose: 'Purpose',
  widthMm: 'Width [mm]',
  heightMm: 'Height [mm]',
  lengthMm: 'Length [mm]',
  occupied: 'Occupied [mm]',
  free: 'Free [mm]',
  percent: 'Free [%]',
  status: 'Status',
  actions: 'Actions',
}).map(([id, label]) => ({ id, label }));

type TraysTabProps = {
  grid: GridView<Tray>;
  all: Tray[];
  capacities: Record<string, TrayCapacity>;
  revision?: string;
  inputHashes: Record<string, string>;
  onShow?: (tray: Tray) => void;
  onReport?: (tray: Tray) => void;
  onEdit?: (tray: Tray) => void;
  canExportHistory: boolean;
  changeLog?: ReactNode;
  styles: ProjectDetailsStyles;
  isAdmin: boolean;
  canExport?: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onCreate: () => void;
  onImportClick: () => void;
  onExport: () => void;
  onGetTemplate: () => void;
  onImportFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  isImporting: boolean;
  isExporting: boolean;
  isGettingTemplate: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  searchText: string;
  searchCriteria: TraySearchCriteria;
  onSearchTextChange: (value: string) => void;
  onSearchCriteriaChange: (value: TraySearchCriteria) => void;
  error: string | null;
  isLoading: boolean;
  metricsLoading?: boolean;
  metricsError?: string | null;
  items: Tray[];
  pendingId: string | null;
  onDetails: (tray: Tray) => void;
  onDelete: (tray: Tray) => void;
  formatNumeric: (value: number | null) => string;
  showPagination: boolean;
  page: number;
  totalPages: number;
  onPreviousPage: () => void;
  onNextPage: () => void;
  onPageSelect: (page: number) => void;
};

export const TraysTab = ({
  grid,
  all,
  capacities,
  revision,
  inputHashes,
  onShow,
  onReport,
  onEdit,
  canExportHistory,
  changeLog,
  styles,
  isAdmin,
  canExport = isAdmin,
  isRefreshing,
  onRefresh,
  onCreate,
  onImportClick,
  onExport,
  onGetTemplate,
  onImportFileChange,
  isImporting,
  isExporting,
  isGettingTemplate,
  fileInputRef,
  searchText,
  searchCriteria,
  onSearchTextChange,
  onSearchCriteriaChange,
  error,
  isLoading,
  metricsLoading = false,
  metricsError = null,
  items,
  pendingId,
  onDetails,
  onDelete,
  formatNumeric,
  showPagination,
  page,
  totalPages,
  onPreviousPage,
  onNextPage,
  onPageSelect,
}: TraysTabProps) => {
  const { user, token } = useAuth();
  const [comparison, setComparison] = useState<{ first: string; second?: string }>();
  const compareEnabled =
    import.meta.env.VITE_COMPARE_TRAYS !== 'false' && !!token && all.length >= 2;
  const layout = useGridLayout(user?.id ? '2jcp.layout.trays.' + user.id : '', trayColumns, true);
  const selectedCriteria = useMemo<string[]>(() => [searchCriteria], [searchCriteria]);

  const freeSpaceFormatter = useMemo(
    () =>
      new Intl.NumberFormat(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    [],
  );

  return (
    <div className={styles.tabPanel} role="tabpanel" aria-label="Trays">
      <div className={styles.actionsRow}>
        <Button onClick={onRefresh} disabled={isRefreshing}>
          {isRefreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
        {compareEnabled && (
          <Button
            onClick={() =>
              setComparison({
                first: all.find((t) => t.id === grid.selection)?.id ?? items[0]?.id ?? all[0].id,
              })
            }
          >
            Compare trays
          </Button>
        )}
        {isAdmin ? (
          <>
            <Button appearance="primary" onClick={onCreate}>
              Add tray
            </Button>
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
        {canExport ? (
          <Button appearance="secondary" onClick={onExport} disabled={isExporting}>
            {isExporting ? 'Exporting...' : 'Export to Excel'}
          </Button>
        ) : null}
      </div>

      <div className={styles.filtersRow}>
        <Input
          value={searchText}
          placeholder="Filter trays"
          onChange={(_, data) => onSearchTextChange(data.value)}
          aria-label="Filter trays"
        />
        <Dropdown
          selectedOptions={selectedCriteria}
          value={
            searchCriteria === 'all'
              ? 'All fields'
              : searchCriteria === 'name'
                ? 'Name'
                : searchCriteria === 'type'
                  ? 'Type'
                  : searchCriteria === 'purpose'
                    ? 'Purpose'
                    : searchCriteria === 'width'
                      ? 'Width'
                      : 'Height'
          }
          onOptionSelect={(_, data) =>
            onSearchCriteriaChange(data.optionValue as TraySearchCriteria)
          }
          aria-label="Search criteria"
        >
          <Option value="all">All fields</Option>
          <Option value="name">Name</Option>
          <Option value="type">Type</Option>
          <Option value="purpose">Purpose</Option>
          <Option value="width">Width</Option>
          <Option value="height">Height</Option>
        </Dropdown>
      </div>

      <GridTools
        view={isLoading ? undefined : grid}
        filters={trayFilters}
        tools={
          <>
            {layout.tools}
            {!isLoading && <SavedGridViews key={grid.scope} grid={grid} layout={layout} />}
          </>
        }
        reset={() => {
          grid.change({ selection: null, page: 1, quick: 'All trays', sort: [] });
          onSearchTextChange('');
          onSearchCriteriaChange('all');
        }}
      />
      {canExport && (searchText || grid.quick !== 'All trays') && (
        <Caption1>Excel export includes all project trays.</Caption1>
      )}
      {error ? <Body1 className={styles.errorText}>{error}</Body1> : null}

      {metricsLoading ? (
        <div role="status">
          <Spinner
            size="tiny"
            label="Calculating free-space percentages... Trays are available below."
          />
        </div>
      ) : null}
      {metricsError ? <Body1 role="status">{metricsError}</Body1> : null}

      {isLoading ? (
        <Spinner label="Loading trays..." />
      ) : items.length === 0 ? (
        <div className={styles.emptyState}>
          <Caption1>No trays found</Caption1>
          <Body1>
            {searchText || grid.quick !== 'All trays'
              ? 'Try another search or clear the filters.'
              : isAdmin
                ? 'Add or import trays for this project.'
                : 'There are no trays recorded for this project yet.'}
          </Body1>
        </div>
      ) : (
        <>
          <EngineeringGrid
            view={grid}
            label="Trays"
            rows={items}
            allRows={grid.allRows ?? items}
            canCopy={canExport}
            readValue={(row, id) => {
              if (id === 'occupied' || id === 'free' || id === 'percent' || id === 'status')
                return metricsLoading ? null : capacities[row.id][id];
              return row[id as keyof Tray];
            }}
            layout={layout}
            cells={(tray) => {
              const v = capacities[tray.id],
                isBusy = pendingId === tray.id;
              const numeric = mergeClasses(styles.tableCell, styles.numericCell);
              const width = (n?: number) => <td className={numeric}>{formatNumeric(n ?? null)}</td>;
              return {
                name: <td className={styles.tableCell}>{tray.name}</td>,
                type: <td className={styles.tableCell}>{tray.type ?? '—'}</td>,
                purpose: <td className={styles.tableCell}>{tray.purpose ?? '—'}</td>,
                widthMm: width(tray.widthMm ?? undefined),
                heightMm: width(tray.heightMm ?? undefined),
                lengthMm: (
                  <td className={numeric}>
                    {formatNumeric(tray.lengthMm)}
                    {tray.lengthSource && (
                      <div>
                        <Caption1>{tray.lengthSource}</Caption1>
                      </div>
                    )}
                  </td>
                ),
                occupied: width(v.occupied),
                free: width(v.free),
                percent: (
                  <td
                    className={mergeClasses(
                      numeric,
                      v.status === 'Over capacity' || v.status === 'Below reserve'
                        ? styles.lowFreeSpace
                        : v.status === 'Above target'
                          ? styles.highFreeSpace
                          : undefined,
                    )}
                  >
                    {v.percent == null ? '—' : freeSpaceFormatter.format(v.percent) + ' %'}
                  </td>
                ),
                status: (
                  <td className={styles.tableCell}>
                    {metricsLoading ? 'Calculating…' : <CapacityStatus value={v} />}
                  </td>
                ),
                actions: (
                  <td className={styles.tableCell}>
                    <div className="eg-buttons">
                      <Button size="small" onClick={() => onDetails(tray)} disabled={isBusy}>
                        Details
                      </Button>
                      {isAdmin && (
                        <Button size="small" onClick={() => onDelete(tray)} disabled={isBusy}>
                          Delete
                        </Button>
                      )}
                    </div>
                  </td>
                ),
              };
            }}
            panel={(tray) => (
              <TrayInspector
                tray={tray}
                onCompare={
                  compareEnabled ? (second) => setComparison({ first: tray.id, second }) : undefined
                }
                all={all}
                capacities={capacities}
                revision={revision}
                inputHash={inputHashes[tray.id]}
                token={token}
                refresh={onRefresh}
                onDetails={() => onDetails(tray)}
                onEdit={isAdmin && onEdit ? () => onEdit(tray) : undefined}
                onShow={onShow ? () => onShow(tray) : undefined}
                onReport={isAdmin && onReport ? () => onReport(tray) : undefined}
                canExportHistory={canExportHistory}
              />
            )}
          />
          {showPagination ? (
            <TablePagination
              styles={styles}
              page={page}
              totalPages={totalPages}
              onPrevious={onPreviousPage}
              onNext={onNextPage}
              onPageSelect={onPageSelect}
              dropdownAriaLabel="Select trays page"
            />
          ) : null}
        </>
      )}
      {compareEnabled && comparison && token && (
        <CompareTrays
          all={all}
          token={token}
          key={grid.scope}
          capacities={capacities}
          revision={revision}
          inputHashes={inputHashes}
          initial={comparison.first}
          second={comparison.second}
          close={() => setComparison(undefined)}
        />
      )}
      {changeLog}
    </div>
  );
};
