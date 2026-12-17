import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { Templates } from './Templates';

const { request, showToast } = vi.hoisted(() => ({ request: vi.fn(), showToast: vi.fn() }));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { isAdmin: false }, token: 'test' }),
}));
vi.mock('@/context/ToastContext', () => ({ useToast: () => ({ showToast }) }));
vi.mock('@/api/reportVariables', () => ({ getCatalog: async () => ({ version: 7 }) }));
vi.mock('@/api/http', () => ({ request }));
vi.mock('@/api/client', () => ({
  fetchTemplateFiles: async () => ({
    files: ['Проект.DOCX', 'Legacy.doc', 'Cost.xlsx'].map((fileName, id) => ({
      fileName,
      id: String(id),
      uploadedAt: '2026-10-10T00:00:00.000Z',
      sizeBytes: 30,
    })),
  }),
}));

function openTemplates() {
  render(
    <MemoryRouter>
      <FluentProvider theme={webLightTheme}>
        <Templates />
      </FluentProvider>
    </MemoryRouter>,
  );
}

it('checks only the selected global DOCX revision and links its occurrences to Reports Variables', async () => {
  request.mockResolvedValueOnce({
    occurrences: [{ id: 'tray:name', token: '{{TRAYNAME}}', location: 'header · paragraph 2' }],
    errors: ['Unknown marker in footer'],
  });
  openTemplates();
  await screen.findByText('Проект.DOCX');
  expect(screen.getByText('Legacy.doc')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Upload|Delete/ })).toBeNull();
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check placeholders' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Проект.DOCX' }));
  expect(await panel.findByText('Unknown marker in footer')).toBeVisible();
  expect(request).toHaveBeenCalledWith(
    '/api/variables/template-check',
    expect.objectContaining({
      method: 'POST',
      token: 'test',
      body: { templateId: '0', uploadedAt: '2026-10-10T00:00:00.000Z', catalogVersion: 7 },
    }),
  );
  expect(panel.getByRole('link', { name: '{{TRAYNAME}}' })).toHaveAttribute(
    'href',
    '/reports-variables?variable=tray%3Aname',
  );
  expect(panel.getByText(/header · paragraph 2/)).toBeVisible();
  fireEvent.click(panel.getByRole('button', { name: 'Close' }));
  fireEvent.change(screen.getByLabelText('Filter templates'), { target: { value: 'проект' } });
  expect(screen.queryByText('Legacy.doc')).toBeNull();
  expect(screen.getByText('Проект.DOCX')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Versions' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Download' })).toBeVisible();
});

it('shows stale revision errors without reporting a successful check', async () => {
  request.mockRejectedValueOnce(new Error('Refresh the catalog and template.'));
  openTemplates();
  fireEvent.click(await screen.findByRole('button', { name: 'Check placeholders' }));
  expect(await screen.findByText('Refresh the catalog and template.')).toBeVisible();
  expect(screen.queryByText(/matches/)).toBeNull();
});

it('shows template metadata without triggering a check or write', async () => {
  request.mockClear();
  openTemplates();
  const file = await screen.findByText('Legacy.doc');
  fireEvent.click(within(file.closest('tr')!).getByRole('button', { name: 'Quick view' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Legacy.doc' }));
  expect(panel.getByText('Uploaded at')).toBeVisible();
  expect(panel.getByRole('button', { name: 'View versions' })).toBeVisible();
  expect(request).not.toHaveBeenCalled();
});
