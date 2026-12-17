import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi, onTestFinished } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { DeliveryGrid } from './DeliveryGrid';
import { CableReportTab } from './CableReportTab';
import { RoxtecTab } from './RoxtecTab';
import type { ProjectDetailsStyles } from '../ProjectDetails.styles';

const styles = {} as ProjectDetailsStyles;
vi.mock('@/api/roxtec', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/roxtec')>()),
  fetchRoxtecEntries: async () => ({
    entries: [
      {
        id: 2,
        tag: 'RX-2',
        description: 'Fire seal',
        revision: '01',
        type: 'R',
        updatedAt: '2026-03-01',
      },
    ],
    changeLog: [],
  }),
}));

describe('Delivery tables', () => {
  it('sorts the full set before paging, restores that page and isolates account and filter', () => {
    const table = (accountId = 'engineer', query = '') => (
      <FluentProvider theme={webLightTheme}>
        <DeliveryGrid
          accountId={accountId}
          projectId="p1"
          section="orders"
          label="Orders"
          query={query}
          size={1}
          rows={[
            { id: 'one', title: 'B' },
            { id: 'two', title: 'A' },
          ]}
          columns={[{ id: 'title', label: 'Title' }]}
        />
      </FluentProvider>
    );
    const { rerender } = render(table());
    fireEvent.click(screen.getByRole('button', { name: 'Title' }));
    expect(screen.getByRole('cell', { name: 'A' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    rerender(table('reviewer'));
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    rerender(table());
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    rerender(table('engineer', 'filter'));
    expect(screen.getByRole('cell', { name: 'A' })).toBeInTheDocument();
  });

  it('keeps Roxtec details and history available without exposing edit controls to readers', async () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <MemoryRouter>
          <RoxtecTab styles={styles} projectId="p1" token={null} />
        </MemoryRouter>
      </FluentProvider>,
    );
    fireEvent.click(await screen.findByRole('cell', { name: 'RX-2' }));
    const preview = screen.getByRole('complementary', { name: 'Roxtec preview' });
    expect(preview).toHaveTextContent('Fire seal');
    expect(screen.getByRole('button', { name: 'Details' })).toBeEnabled();
    expect(screen.getByText('Change log')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Edit|Delete|Add Roxtec/ }),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(preview, { key: 'Escape' });
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('keeps the selected MTO, missing-data warnings and material totals during inspection and export', () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const onExport = vi.fn();
    const summary = {
      cableCount: 2,
      cableTypeCount: 1,
      totalDesignLength: 25,
      omittedMaterialCount: 2,
      missingDesignLengthMaterialCount: 1,
      cableTypeSummaries: [
        {
          cableTypeId: 't1',
          typeName: 'A1',
          cableCount: 2,
          totalDesignLength: 25,
          materials: [
            {
              name: 'Clip',
              unit: 'pcs',
              totalQuantity: 12,
              cableCount: 2,
              missingDesignLengthCount: 1,
            },
          ],
        },
      ],
    };
    render(
      <FluentProvider theme={webLightTheme}>
        <CableReportTab
          styles={styles}
          canManageCables
          isRefreshing={false}
          onRefresh={vi.fn()}
          onExport={onExport}
          isExporting={false}
          filterText=""
          onFilterTextChange={vi.fn()}
          filterCriteria="all"
          onFilterCriteriaChange={vi.fn()}
          selectedMto="LV"
          onSelectedMtoChange={vi.fn()}
          summary={{
            ...summary,
            deliverySummaries: [{ ...summary, delivery: 'A', deliveryName: 'Area A' }],
          }}
          summaryError={null}
          summaryLoading={false}
        />
      </FluentProvider>,
    );
    fireEvent.click(
      within(screen.getByRole('table', { name: 'Area A material totals' })).getByRole('cell', {
        name: 'Clip',
      }),
    );
    expect(screen.getByRole('complementary')).toHaveTextContent('LV · Area A');
    expect(screen.getByText(/2 material rows without quantity/)).toBeInTheDocument();
    expect(screen.getByText(/1 pcs.m material row could not/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Export to Excel' }));
    expect(onExport).toHaveBeenCalledWith('LV');
  });
});
