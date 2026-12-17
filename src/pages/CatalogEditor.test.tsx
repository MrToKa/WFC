import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { request } from '@/api/http';
import { definitions, type Catalog } from '../../shared/reportVariables';
import { CatalogEditor } from './CatalogEditor';

vi.mock('@/api/http', () => ({ request: vi.fn() }));

it('saves a fixed report date and restores the automatic date while retaining aliases', async () => {
  const id = 'tray-details:reported-at';
  const base: Catalog = { version: 3, revision: 1, base: null, changes: [{ id, aliases: ['{{ISSUEDATE}}'] }] };
  const expected = [{ id, aliases: ['{{ISSUEDATE}}'], manualValue: '14.12.2026' }];
  const draft = { version: 4, revision: 1, base: 3, changes: expected };
  vi.mocked(request)
    .mockResolvedValueOnce({ changes: expected })
    .mockResolvedValueOnce(draft)
    .mockResolvedValueOnce({ impact: { affected: [], blockers: [] } });
  const fields = definitions(base.changes);
  const selected = fields.find(field => field.id === id);
  render(<FluentProvider theme={webLightTheme}>
    <CatalogEditor catalog={base} fields={fields} selected={selected} token="admin" onClose={vi.fn()} onPublish={vi.fn()} />
  </FluentProvider>);
  fireEvent.change(screen.getByRole('textbox', { name: 'Manual value' }), { target: { value: '14.12.2026' } });
  fireEvent.click(screen.getByRole('button', { name: 'Set manual value' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save and validate draft' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith('/api/variables/drafts', expect.objectContaining({
    method: 'POST', body: expect.objectContaining({ changes: expected }),
  })));
  await screen.findByRole('button', { name: 'Publish to all projects' });
  expect(definitions(draft.changes).find(field => field.id === id)).toMatchObject({
    token: '{{REPORTDATE}}', aliases: ['{TodayDate}', '{{ISSUEDATE}}'], value: '14.12.2026',
  });

  fireEvent.click(screen.getByRole('button', { name: 'Use automatic value' }));
  expect(screen.getByRole('textbox', { name: 'Manual value' })).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Save and validate draft' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'Publish to all projects' })).toBeNull();
});

it('allows a literal value for every system variable and rejects nested placeholders', () => {
  const system = definitions();
  const changes = system.map(({ id }) => ({ id, aliases: [], manualValue: 'Manual' }));
  expect(definitions(changes)).toEqual(system.map(field => ({ ...field, value: 'Manual' })));
  expect(() => definitions([{ id: 'tray-details:reported-at', aliases: [], manualValue: '{{OTHER}}' }])).toThrow();
});

it('repeats a local import inspection by source without changing the catalog or original data', async () => {
  const sources = {
    'wfc:variables-api:first': JSON.stringify({ 'tray-details:width': '{{TRAYWIDTH}}' }),
    'wfc:variables-api:second': JSON.stringify({ 'tray-details:width': '{{TRAYWIDTH}}' }),
    'wfc:variables-api:conflict': JSON.stringify({ 'tray-details:width': '{{REPORTDATE}}' }),
    'wfc:variables-api:damaged': '{',
  };
  vi.mocked(request).mockClear();
  const publish = vi.fn();
  const fields = definitions();
  try {
    for (const [key, value] of Object.entries(sources)) localStorage.setItem(key, value);
    render(<FluentProvider theme={webLightTheme}>
      <CatalogEditor catalog={{ version: 3, revision: 1, base: null, changes: [] }}
        fields={fields} selected={fields[0]} token="admin" onClose={vi.fn()} onPublish={publish} />
    </FluentProvider>);
    fireEvent.click(screen.getByText('Import browser settings'));
    for (let scan = 0; scan < 2; scan++) {
      fireEvent.click(screen.getByRole('button', { name: 'Inspect this browser' }));
      expect(await screen.findByText(/^damaged .*Invalid settings/)).toBeInTheDocument();
      expect(screen.getAllByText(/Already mapped/)).toHaveLength(2);
      expect(screen.getByText(/^conflict .*Conflict with/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save and validate draft' })).toBeDisabled();
      for (const [key, value] of Object.entries(sources)) expect(localStorage.getItem(key)).toBe(value);
    }
    expect(request).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  } finally {
    for (const key of Object.keys(sources)) localStorage.removeItem(key);
  }
});
