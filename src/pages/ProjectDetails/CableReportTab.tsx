import { DeliveryGrid } from './DeliveryGrid';
import { useMemo } from 'react';

import {
  Body1,
  Button,
  Caption1,
  Dropdown,
  Input,
  Option,
  Spinner,
  Tab,
  TabList,
  type TabValue,
  Title3,
  MessageBar,
  MessageBarBody,
} from '@fluentui/react-components';

import {
  CABLE_MTO_OPTIONS,
  type CableMtoOption,
  type CableReportCableTypeSummary,
  type CableReportSummary,
} from '@/api/client';
import type { CableSearchCriteria } from './hooks/useCableListSection';

import type { ProjectDetailsStyles } from '../ProjectDetails.styles';
import { formatNumeric } from '../ProjectDetails.utils';

type CableReportTabProps = {
  styles: ProjectDetailsStyles;
  accountId?: string;
  projectId?: string;
  canManageCables: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
  onExport: (mto: CableMtoOption | null) => void;
  isExporting: boolean;
  filterText: string;
  onFilterTextChange: (value: string) => void;
  filterCriteria: CableSearchCriteria;
  onFilterCriteriaChange: (value: CableSearchCriteria) => void;
  selectedMto: CableMtoOption | null;
  onSelectedMtoChange: (value: CableMtoOption | null) => void;
  summary: CableReportSummary | null;
  summaryError: string | null;
  summaryLoading: boolean;
};

const REPORT_SCOPE_OPTIONS = [
  { value: 'total', label: 'Total', mto: null },
  ...CABLE_MTO_OPTIONS.map((option) => ({
    value: option,
    label: option,
    mto: option,
  })),
] as const;

const formatCountLabel = (count: number, singular: string, plural: string): string =>
  `${count} ${count === 1 ? singular : plural}`;

type CableReportMaterialRow = {
  materialKey: string;
  name: string;
  unit: string;
  totalQuantity: number;
  cableCount: number;
  missingDesignLengthCount: number;
};

const buildMaterialRows = (
  cableTypeSummaries: CableReportCableTypeSummary[],
): CableReportMaterialRow[] => {
  const grouped = new Map<string, CableReportMaterialRow>();

  for (const cableTypeSummary of cableTypeSummaries) {
    for (const material of cableTypeSummary.materials) {
      const key = material.materialKey ?? `${material.name.toLowerCase()}::${material.unit}`;
      const existing = grouped.get(key);

      if (existing) {
        existing.totalQuantity += material.totalQuantity;
        existing.cableCount += material.cableCount;
        existing.missingDesignLengthCount += material.missingDesignLengthCount;
        continue;
      }

      grouped.set(key, {
        materialKey: key,
        name: material.name,
        unit: material.unit,
        totalQuantity: material.totalQuantity,
        cableCount: material.cableCount,
        missingDesignLengthCount: material.missingDesignLengthCount,
      });
    }
  }

  return Array.from(grouped.values())
    .map((material) => ({
      ...material,
      totalQuantity: Math.round(material.totalQuantity * 1000) / 1000,
    }))
    .sort((a, b) => {
      const nameCompare = a.name.localeCompare(b.name, undefined, {
        sensitivity: 'base',
      });

      if (nameCompare !== 0) {
        return nameCompare;
      }

      return a.unit.localeCompare(b.unit, undefined, {
        sensitivity: 'base',
      });
    });
};

export const CableReportTab = ({
  styles,
  accountId,
  projectId,
  canManageCables,
  isRefreshing,
  onRefresh,
  onExport,
  isExporting,
  filterText,
  onFilterTextChange,
  filterCriteria,
  onFilterCriteriaChange,
  selectedMto,
  onSelectedMtoChange,
  summary,
  summaryError,
  summaryLoading,
}: CableReportTabProps) => {
  const selectedReportTab = (selectedMto ?? 'total') as TabValue;
  const reportLabel = selectedMto ?? 'Total';
  const selectedCriteria = useMemo<string[]>(() => [filterCriteria], [filterCriteria]);

  const deliverySections = useMemo(
    () =>
      summary
        ? summary.deliverySummaries.map((deliverySummary) => ({
            ...deliverySummary,
            materialRows: buildMaterialRows(deliverySummary.cableTypeSummaries),
          }))
        : [],
    [summary],
  );

  const summaryNotes = useMemo(() => {
    if (!summary) {
      return { notes: [], warnings: [] };
    }

    const notes = [
      selectedMto
        ? `Totals use the current cable filter and the materials assigned to ${selectedMto} cables.`
        : 'Totals use the current cable filter and the materials assigned to each cable.',
    ];

    notes.push('Cable type and material totals are split by Delivery.');

    notes.push('Materials with unit pcs/m are converted to pcs using cable design length.');
    const warnings: string[] = [];
    if (summary.omittedMaterialCount > 0) {
      warnings.push(
        `${formatCountLabel(
          summary.omittedMaterialCount,
          'material row without quantity or unit is excluded from totals',
          'material rows without quantity or unit are excluded from totals',
        )}.`,
      );
    }

    if (summary.missingDesignLengthMaterialCount > 0) {
      warnings.push(
        `${formatCountLabel(
          summary.missingDesignLengthMaterialCount,
          'pcs/m material row could not be converted because the cable has no design length',
          'pcs/m material rows could not be converted because the cable has no design length',
        )}.`,
      );
    }

    return { notes, warnings };
  }, [selectedMto, summary]);

  return (
    <div className={styles.tabPanel} role="tabpanel" aria-label="Cable report">
      <div className={styles.actionsRow}>
        <Button onClick={onRefresh} disabled={isRefreshing}>
          {isRefreshing ? 'Refreshing' : 'Refresh'}
        </Button>
        {canManageCables ? (
          <>
            <Button onClick={() => onExport(selectedMto)} disabled={isExporting}>
              {isExporting ? 'Exporting' : 'Export to Excel'}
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

      <TabList
        selectedValue={selectedReportTab}
        onTabSelect={(_, data) => {
          if (data.value === 'total') {
            onSelectedMtoChange(null);
            return;
          }

          if (typeof data.value === 'string') {
            onSelectedMtoChange(data.value as CableMtoOption);
          }
        }}
      >
        {REPORT_SCOPE_OPTIONS.map((scope) => (
          <Tab key={scope.value} value={scope.value}>
            {scope.label}
          </Tab>
        ))}
      </TabList>

      <div className={styles.panel}>
        <div className={styles.header}>
          <Title3>{reportLabel} Materials Summary</Title3>
          <Caption1>
            Cable type totals and rolled-up material quantities for{' '}
            {selectedMto
              ? `${selectedMto} cables matching the current filter.`
              : 'the currently filtered cables.'}
          </Caption1>
        </div>

        {summaryLoading ? (
          <Spinner label="Loading cable report summary..." />
        ) : summaryError ? (
          <Body1 className={styles.errorText}>{summaryError}</Body1>
        ) : !summary || summary.cableCount === 0 ? (
          <div className={styles.emptyState}>
            <Caption1>No summary data available</Caption1>
            <Body1>
              Adjust the filter or add cables with design and material data for the selected report.
            </Body1>
          </div>
        ) : (
          <>
            {summaryNotes.warnings.map((warning) => (
              <MessageBar key={warning} intent="warning">
                <MessageBarBody>{warning}</MessageBarBody>
              </MessageBar>
            ))}
            {summaryNotes.notes.map((note) => (
              <Caption1 key={note}>{note}</Caption1>
            ))}

            {deliverySections.map((deliverySummary) => (
              <section key={deliverySummary.delivery ?? '__no_delivery__'}>
                <div className={styles.header}>
                  <Title3>{deliverySummary.deliveryName}</Title3>
                  <Caption1>
                    {formatCountLabel(deliverySummary.cableCount, 'cable', 'cables')},{' '}
                    {formatNumeric(deliverySummary.totalDesignLength)} m design length
                  </Caption1>
                </div>

                <Caption1>Cable type totals</Caption1>

                <DeliveryGrid
                  accountId={accountId}
                  projectId={projectId}
                  section={JSON.stringify(['mto-cable-types', deliverySummary.delivery])}
                  label={deliverySummary.deliveryName}
                  query={JSON.stringify([
                    reportLabel,
                    filterText,
                    filterCriteria,
                    deliverySummary.delivery,
                  ])}
                  rows={deliverySummary.cableTypeSummaries.map((row) => ({
                    ...row,
                    id: row.cableTypeId,
                  }))}
                  canCopy={canManageCables}
                  columns={[
                    { id: 'typeName', label: 'Cable type' },
                    {
                      id: 'cableCount',
                      label: 'Cables',
                      format: (row) => formatNumeric(row.cableCount),
                    },
                    {
                      id: 'totalDesignLength',
                      label: 'Design length [m]',
                      format: (row) => formatNumeric(row.totalDesignLength),
                    },
                  ]}
                  panel={(row) => (
                    <>
                      <strong>
                        {reportLabel} · {deliverySummary.deliveryName}
                      </strong>
                      {row.materials.length ? (
                        <ul>
                          {row.materials.map((material) => (
                            <li key={material.materialKey ?? JSON.stringify([material.name, material.unit])}>
                              {material.name} · {formatNumeric(material.totalQuantity)}{' '}
                              {material.unit}
                              {material.missingDesignLengthCount > 0 && (
                                <p>Missing design length: {material.missingDesignLengthCount}</p>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p>No summable materials found</p>
                      )}
                    </>
                  )}
                />
                <Caption1>Material totals</Caption1>
                {deliverySummary.materialRows.length === 0 ? (
                  <div className={styles.emptyState}>
                    <Caption1>No summable materials found</Caption1>
                    <Body1>
                      Add material quantities and units to cables or cable type defaults to see
                      totals.
                    </Body1>
                  </div>
                ) : (
                  <DeliveryGrid
                    accountId={accountId}
                    projectId={projectId}
                    section={JSON.stringify(['mto-materials', deliverySummary.delivery])}
                    label={deliverySummary.deliveryName + ' material totals'}
                    query={JSON.stringify([
                      reportLabel,
                      filterText,
                      filterCriteria,
                      deliverySummary.delivery,
                    ])}
                    rows={deliverySummary.materialRows.map((row) => ({
                      ...row,
                      id: row.materialKey,
                    }))}
                    canCopy={canManageCables}
                    columns={[
                      { id: 'name', label: 'Material' },
                      {
                        id: 'totalQuantity',
                        label: 'Total quantity',
                        format: (row) => formatNumeric(row.totalQuantity),
                      },
                      { id: 'unit', label: 'Unit' },
                      { id: 'missingDesignLengthCount', label: 'Missing design length' },
                    ]}
                    panel={(row) => (
                      <>
                        <strong>
                          {reportLabel} · {deliverySummary.deliveryName}
                        </strong>
                        <p>Cables: {row.cableCount}</p>
                      </>
                    )}
                  />
                )}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  );
};
