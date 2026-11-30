import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CableImportDialog, type CableImportDialogState } from './CableImportDialog';
const state = (): CableImportDialogState => ({ open: true, fileName: 'cables.xlsx', protectRouting: false, loading: false, committing: false,
  completed: false, error: null, summary: { inserted: 1, updated: 2, skipped: 0, unchanged: 3, blockedRouting: [] } });
describe('reviewed cable workbook import', () => {
  it('defaults protection off and requires an explicit commit after the preview', () => {
    const onCommit = vi.fn(), onProtectChange = vi.fn();
    render(<CableImportDialog state={state()} onCommit={onCommit} onProtectChange={onProtectChange} onClose={vi.fn()} />);
    expect(screen.getByRole('checkbox')).not.toBeChecked(); expect(onCommit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox')); expect(onProtectChange).toHaveBeenCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Import reviewed changes' })); expect(onCommit).toHaveBeenCalledOnce();
  });
  it.each(['loading', 'committing', 'error', 'missing-preview'] as const)('prevents stale or unverified commit for %s', cause => {
    const value = state(); if (cause === 'error') value.error = { message: 'The project changed. Review the workbook again.' };
    else if (cause === 'missing-preview') value.summary = null; else value[cause] = true;
    render(<CableImportDialog state={value} onCommit={vi.fn()} onProtectChange={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Import reviewed changes' })).toBeDisabled();
  });
  it('shows each returned Excel row, column and reason and identifies a partial report', () => {
    const value = state();
    value.summary = null;
    value.error = {
      message: 'Import cancelled: 172 validation errors. No data was changed.',
      issues: [
        { row: 5, column: 'Type', message: 'Add cable type "AC-1" to Cable Types first.' },
        { row: 8, column: 'Design length [m]', message: 'Enter a whole number.' },
      ],
      totalIssues: 172,
    };
    render(<CableImportDialog state={value} onCommit={vi.fn()} onProtectChange={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('No data was changed.');
    expect(screen.getByText('Showing 2 of 172 validation errors.')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Workbook validation details' })).toHaveAttribute('tabindex', '0');
    const entries = screen.getAllByRole('listitem');
    expect(entries).toHaveLength(2);
    expect(entries[0]).toHaveTextContent('Row 5, Type — Add cable type "AC-1" to Cable Types first.');
    expect(entries[1]).toHaveTextContent('Row 8, Design length [m] — Enter a whole number.');
    expect(screen.getByRole('button', { name: 'Import reviewed changes' })).toBeDisabled();
  });
  it('shows every retained cable and all execution reasons without blocking other changes', () => {
    const value = state(); value.summary!.blockedRouting = [{ cableId: 1, tag: '-WG-1', reasons: ['PULL_DATE_RECORDED', 'CONNECTED_FROM_RECORDED'] },
      { cableId: 2, tag: '-WG-2', reasons: ['INSTALL_LENGTH_RECORDED', 'TESTED_DATE_RECORDED'] }];
    render(<CableImportDialog state={value} onCommit={vi.fn()} onProtectChange={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText(/-WG-1: Pull date is recorded; Connected From is recorded/)).toBeVisible();
    expect(screen.getByText(/-WG-2: Install length is recorded; Cable tested date is recorded/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Import reviewed changes' })).toBeEnabled();
  });
  it('shows missing types beyond the row limit in the validation summary', () => {
    const value = state();
    value.summary = null;
    const firstType = 'Cable type "NYY-J 5x2,5 RE" was not found in this project. Add it to Cable Types first.';
    const laterType = 'Cable type "NYY-J 3x2,5 RE" was not found in this project. Add it to Cable Types first.';
    value.error = {
      message: 'Import cancelled: 172 validation errors. No data was changed.',
      issues: [{ row: 2, column: 'Type', message: firstType }],
      issueGroups: [
        { column: 'Type', message: firstType, count: 132 },
        { column: 'Type', message: laterType, count: 11 },
      ],
      totalIssues: 172,
    };
    render(<CableImportDialog state={value} onCommit={vi.fn()} onProtectChange={vi.fn()} onClose={vi.fn()} />);
    const reasons = screen.getByRole('region', { name: 'Validation errors by reason' });
    const laterReason = within(reasons).getAllByRole('listitem')[1];
    expect(laterReason).toHaveTextContent('Type (11)');
    expect(laterReason).toHaveTextContent(laterType);
    expect(within(reasons).getByText('The reason summary covers 143 of 172 validation errors.')).toBeVisible();
    const details = screen.getByRole('region', { name: 'Workbook validation details' });
    const firstDetail = within(details).getByRole('listitem');
    expect(firstDetail).toHaveTextContent('Row 2, Type');
    expect(firstDetail).toHaveTextContent(firstType);
    expect(screen.getByRole('button', { name: 'Import reviewed changes' })).toBeDisabled();
  });
  it('retains the completed report but offers no second implicit import', () => {
    render(<CableImportDialog state={{ ...state(), completed: true }} onCommit={vi.fn()} onProtectChange={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('dialog')).toHaveTextContent('Cable import results');
    expect(screen.queryByRole('button', { name: 'Import reviewed changes' })).not.toBeInTheDocument();
  });
});
