import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import type { ComponentProps } from 'react';
import { ProjectFilesTab } from './ProjectFilesTab';
import { officeExcerpt } from './DocumentPreview';
import { downloadProjectFile } from '@/api/client';

vi.mock('@/api/client', () => ({ downloadProjectFile: vi.fn() }));

function setup() {
  const file = {
    projectId: 'p',
    fileName: 'Тест.docx',
    sizeBytes: 12,
    uploadedAt: '2026-01-01T00:00:00Z',
    canDelete: true,
    contentType: null,
    uploadedBy: null,
  };
  const props = {
    projectId: 'p',
    accountId: 'user',
    token: 'session',
    styles: {},
    canUpload: false,
    canCopy: false,
    files: [
      { ...file, id: '1' },
      { ...file, id: '2', fileName: 'Free.docx' },
      { ...file, id: 'other', fileName: 'Foreign.docx', projectId: 'other' },
      { ...file, id: '3', fileName: 'Drawing.png', drawingTray: { id: 'tray-id', name: 'BC044' } },
      { ...file, id: '4', fileName: 'Данни.csv' },
    ],
    templates: { Lighting: { fileId: '1' }, Unknown: { fileId: 'absent' } },
    onOpenVersions: vi.fn(),
    onDownload: vi.fn(),
    versionsDialog: { open: false, versions: [], file: null },
    replaceDialog: { open: false, target: null },
  } as unknown as ComponentProps<typeof ProjectFilesTab>;
  const result = render(
    <MemoryRouter>
      <FluentProvider theme={webLightTheme}>
        <ProjectFilesTab {...props} />
      </FluentProvider>
    </MemoryRouter>,
  );
  return { ...result, props };
}

it('links only assigned documents in this project and preserves read-only history and download', () => {
  const { props } = setup();
  expect(screen.queryByText('Foreign.docx')).toBeNull();
  expect(screen.queryByText(/Unknown/)).toBeNull();
  expect(screen.getByText('Template for Lighting')).toHaveAttribute(
    'href',
    '/projects/p?tab=settings',
  );
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Linked object'), { target: { value: 'template' } });
  expect(screen.queryByText('Free.docx')).toBeNull();
  const row = within(screen.getByText('Тест.docx').closest('tr')!);
  fireEvent.click(row.getByText('Versions'));
  fireEvent.click(row.getByText('Download'));
  expect(props.onOpenVersions).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }));
  expect(props.onDownload).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }));
  fireEvent.click(screen.getByText('Clear filters'));
  fireEvent.click(screen.getByRole('tab', { name: /Pictures/ }));
  fireEvent.change(screen.getByRole('textbox', { name: /Search pictures/ }), {
    target: { value: 'bc044' },
  });
  expect(screen.getByText('BC044')).toHaveAttribute('href', '/projects/p/trays/tray-id');
});

it('requests preview on demand and aborts it on close', () => {
  vi.mocked(downloadProjectFile).mockReturnValueOnce(new Promise(() => {}));
  setup();
  fireEvent.click(screen.getByRole('tab', { name: /CSV/ }));
  fireEvent.click(screen.getByText('Данни.csv'));
  expect(downloadProjectFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Preview file'));
  expect(downloadProjectFile).toHaveBeenCalledWith('session', 'p', '4', expect.any(AbortSignal));
  const signal = vi.mocked(downloadProjectFile).mock.calls[0][3];
  fireEvent.click(screen.getByText('Close'));
  expect(signal?.aborted).toBe(true);
});

it('reads bounded Office excerpts without executing markup or formulas', async () => {
  const zip = new JSZip();
  zip.file(
    'word/document.xml',
    '<w:document xmlns:w="urn:word"><w:p><w:t>Пример</w:t></w:p></w:document>',
  );
  zip.file('xl/sharedStrings.xml', '<sst><si><t>Length</t></si></sst>');
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<worksheet><row><c t="s"><v>0</v></c><c><f>2+2</f><v>4</v></c></row></worksheet>',
  );
  const data = await zip.generateAsync({ type: 'arraybuffer' });
  const { signal } = new AbortController();
  expect(await officeExcerpt(data, true, signal)).toBe('Пример');
  expect(await officeExcerpt(data, false, signal)).toBe('Length\t4');
  zip.file('word/document.xml', 'x'.repeat(2100000));
  await expect(
    officeExcerpt(
      await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' }),
      true,
      signal,
    ),
  ).rejects.toThrow('Preview limit');
});
