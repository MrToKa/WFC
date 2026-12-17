import { MaterialPreview } from '../CatalogPanel';
import { TrayStepStatus } from './TrayStepStatus';
import type { ChangeEvent, RefObject } from 'react';
import { useMemo } from 'react';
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
import type { MaterialCableInstallationMaterial } from '@/api/client';
import { TablePagination } from '../../ProjectDetails/TablePagination';
import type { FilterableTableSectionStyles } from '../../ProjectDetails.styles';
import type { CableInstallationMaterialSearchCriteria } from '../CableInstallationMaterials.forms';

type PaginationHandlers = {
  onPrevious: () => void;
  onNext: () => void;
  onPageSelect: (page: number) => void;
};

type CableInstallationMaterialsTabProps = {
  styles: FilterableTableSectionStyles;
  isAdmin: boolean;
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
  searchCriteria: CableInstallationMaterialSearchCriteria;
  purposeFilter: string;
  purposeOptions: string[];
  onSearchTextChange: (value: string) => void;
  onSearchCriteriaChange: (value: CableInstallationMaterialSearchCriteria) => void;
  onPurposeFilterChange: (value: string) => void;
  error: string | null;
  isLoading: boolean;
  items: MaterialCableInstallationMaterial[];
  pendingId: string | null;
  onDetails: (item: MaterialCableInstallationMaterial) => void;
  onStep?: (item: MaterialCableInstallationMaterial) => void;
  stepRevisions?: Record<string, number>;
  stepStatus?: 'ready' | 'loading' | 'error';
  onEdit: (item: MaterialCableInstallationMaterial) => void;
  onDelete: (item: MaterialCableInstallationMaterial) => void;
  showPagination: boolean;
  page: number;
  totalPages: number;
  pageSize?: number;
  onPageSizeChange?: (size: number) => void;
  paginationHandlers: PaginationHandlers;
  includeTabPanelRole?: boolean;
  catalogLabel?: string;
  itemLabel?: string;
  emptyStateTitle?: string;
  emptyStateBody?: string;
};

export const CableInstallationMaterialsTab = ({
  styles,
  isAdmin,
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
  purposeFilter,
  purposeOptions,
  onSearchTextChange,
  onSearchCriteriaChange,
  onPurposeFilterChange,
  error,
  isLoading,
  items,
  pendingId,
  onDetails,
  onStep,
  stepRevisions,
  stepStatus,
  onEdit,
  onDelete,
  showPagination,
  page,
  totalPages,
  pageSize,
  onPageSizeChange,
  paginationHandlers,
  includeTabPanelRole = true,
  catalogLabel = 'Cable installation materials',
  itemLabel = 'cable installation material',
  emptyStateTitle,
  emptyStateBody,
}: CableInstallationMaterialsTabProps) => {
  const selectedCriteria = useMemo<string[]>(() => [searchCriteria], [searchCriteria]);
  const selectedPurpose = useMemo<string[]>(
    () => (purposeFilter ? [purposeFilter] : []),
    [purposeFilter],
  );

  const catalogLabelLower = catalogLabel.toLocaleLowerCase();
  const resolvedEmptyStateTitle = emptyStateTitle ?? `No ${catalogLabelLower} found`;
  const resolvedEmptyStateBody =
    searchText.trim() || purposeFilter
      ? 'Try adjusting or clearing your filters.'
      : (emptyStateBody ??
        (isAdmin
          ? `Use the buttons above to add or import ${catalogLabelLower}.`
          : `There are no ${catalogLabelLower} recorded yet.`));

  const panelProps = includeTabPanelRole
    ? {
        role: 'tabpanel' as const,
        'aria-label': catalogLabel,
      }
    : {};

  return (
    <div className={styles.tabPanel} {...panelProps}>
      <div className={styles.actionsRow}>
        <Button onClick={onRefresh} disabled={isRefreshing}>
          {isRefreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
        {isAdmin ? (
          <>
            <Button appearance="primary" onClick={onCreate}>
              Add {itemLabel}
            </Button>
            <Button onClick={onImportClick} disabled={isImporting}>
              {isImporting ? 'Importing...' : 'Import from Excel'}
            </Button>
            <Button appearance="secondary" onClick={onExport} disabled={isExporting}>
              {isExporting ? 'Exporting...' : 'Export to Excel'}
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
      </div>

      <div className={styles.filtersRow}>
        <Input
          value={searchText}
          placeholder={`Filter ${catalogLabelLower}`}
          onChange={(_, data) => onSearchTextChange(data.value)}
          aria-label={`Filter ${catalogLabelLower}`}
        />
        <Dropdown
          selectedOptions={selectedCriteria}
          value={
            searchCriteria === 'all'
              ? 'All fields'
              : searchCriteria === 'type'
                ? 'Type'
                : searchCriteria === 'purpose'
                  ? 'Purpose'
                  : searchCriteria === 'material'
                    ? 'Material'
                    : searchCriteria === 'description'
                      ? 'Description'
                      : searchCriteria === 'manufacturer'
                        ? 'Manufacturer'
                        : 'Part No.'
          }
          onOptionSelect={(_, data) =>
            onSearchCriteriaChange(data.optionValue as CableInstallationMaterialSearchCriteria)
          }
          aria-label="Search criteria"
        >
          <Option value="all">All fields</Option>
          <Option value="type">Type</Option>
          <Option value="purpose">Purpose</Option>
          <Option value="material">Material</Option>
          <Option value="description">Description</Option>
          <Option value="manufacturer">Manufacturer</Option>
          <Option value="partNo">Part No.</Option>
        </Dropdown>
        <Dropdown
          selectedOptions={selectedPurpose}
          value={purposeFilter || 'All purposes'}
          onOptionSelect={(_, data) => onPurposeFilterChange(data.optionValue ?? '')}
          aria-label="Filter by purpose"
        >
          <Option value="">All purposes</Option>
          {purposeOptions.map((purposeOption) => (
            <Option key={purposeOption.toLocaleLowerCase()} value={purposeOption}>
              {purposeOption}
            </Option>
          ))}
        </Dropdown>
      </div>

      {error ? <Body1 className={styles.errorText}>{error}</Body1> : null}

      {isLoading ? (
        <Spinner label={`Loading ${catalogLabelLower}...`} />
      ) : items.length === 0 ? (
        <div className={styles.emptyState}>
          <Caption1>{resolvedEmptyStateTitle}</Caption1>
          <Body1>{resolvedEmptyStateBody}</Body1>
        </div>
      ) : (
        <>
          <div className={mergeClasses(styles.tableContainer, 'catalog-table')}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th className={styles.tableHeadCell}>Type</th>
                  <th className={styles.tableHeadCell}>Purpose</th>
                  <th className={styles.tableHeadCell}>Material</th>
                  <th className={styles.tableHeadCell}>Description</th>
                  <th className={styles.tableHeadCell}>Manufacturer</th>
                  <th className={styles.tableHeadCell}>Part No.</th>
                  <th className={styles.tableHeadCell}>Minimum order</th>
                  <th className={styles.tableHeadCell}>Packaging</th>
                  <th className={mergeClasses(styles.tableHeadCell, styles.numericCell)}>Price</th>
                  {stepStatus ? <th className={styles.tableHeadCell}>STEP</th> : null}
                  <th className={styles.tableHeadCell}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const isBusy = pendingId === item.id;
                  return (
                    <tr key={item.id}>
                      <td className={styles.tableCell}>{item.type}</td>
                      <td className={styles.tableCell}>{item.purpose ?? '-'}</td>
                      <td className={styles.tableCell}>{item.material ?? '-'}</td>
                      <td className={styles.tableCell}>{item.description ?? '-'}</td>
                      <td className={styles.tableCell}>{item.manufacturer ?? '-'}</td>
                      <td className={styles.tableCell}>{item.partNo ?? '-'}</td>
                      <td className={styles.tableCell}>
                        {item.minimumOrderQuantity} {item.orderMeasurement}
                      </td>
                      <td className={styles.tableCell}>{item.packaging}</td>
                      <td className={mergeClasses(styles.tableCell, styles.numericCell)}>
                        {item.unitPrice}
                      </td>
                      {stepStatus ? (
                        <td className={styles.tableCell}>
                          <TrayStepStatus
                            status={
                              stepStatus === 'ready'
                                ? stepRevisions?.[item.id] != null
                                  ? 'attached'
                                  : 'missing'
                                : stepStatus
                            }
                            revision={stepRevisions?.[item.id]}
                          />
                        </td>
                      ) : null}
                      <td className={styles.tableCell}>
                        <div className={styles.actionsCell}>
                          <MaterialPreview
                        title={item.type}
                        fields={{
                          'Manufacturer': item.manufacturer,
                          'Part number': item.partNo,
                          'Purpose': item.purpose,
                          'Material': item.material,
                          'Description': item.description,
                          'Packaging': item.packaging,
                          'Price': item.unitPrice,
                        }}
                        details={() => onDetails(item)}
                      />
                      <Button size="small" onClick={() => onDetails(item)}>
                            Details
                          </Button>
                          {onStep ? (
                            <Button size="small" onClick={() => onStep(item)} disabled={isBusy}>
                              STEP file
                            </Button>
                          ) : null}
                          {isAdmin ? (
                            <>
                              <Button size="small" onClick={() => onEdit(item)} disabled={isBusy}>
                                Edit
                              </Button>
                              <Button
                                size="small"
                                appearance="secondary"
                                onClick={() => onDelete(item)}
                                disabled={isBusy}
                              >
                                Mark obsolete
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {showPagination || pageSize !== undefined ? (
            <TablePagination
              pageSize={pageSize}
              onPageSizeChange={onPageSizeChange}
              styles={styles}
              page={page}
              totalPages={totalPages}
              onPrevious={paginationHandlers.onPrevious}
              onNext={paginationHandlers.onNext}
              onPageSelect={paginationHandlers.onPageSelect}
              dropdownAriaLabel={`Select ${catalogLabelLower} page`}
            />
          ) : null}
        </>
      )}
    </div>
  );
};
