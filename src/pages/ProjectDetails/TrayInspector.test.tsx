import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { fetchTrayDrawingSnapshot, type TrayDrawingResponse } from '@/api/trayDrawing';
import type { Tray } from '@/api/client';
import { TrayInspector } from './TrayInspector';
import { capacity } from './engineeringView';

vi.mock('@/api/trayDrawing', () => ({ fetchTrayDrawingSnapshot: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const tray = {
  id: 'a',
  projectId: 'p',
  name: 'A01',
  widthMm: 300,
  heightMm: 100,
  lengthMm: 6000,
  updatedAt: 'now',
} as Tray;
const other = { ...tray, id: 'b', name: 'B02' };
const props = {
  tray,
  all: [tray, other],
  revision: '3',
  inputHash: 'abc',
  token: 'reader',
  onDetails: vi.fn(),
  refresh: vi.fn(),
  canExportHistory: false,
  capacities: {
    a: capacity(tray, -5, { occupiedWidthMm: 280, freeWidthMm: -15 }, 20, null),
    b: capacity(other, 30, { occupiedWidthMm: 210, freeWidthMm: 90 }, 20, null),
  },
};
const drawing = {
  snapshot: {
    state: 'ready',
    drawingInputRevision: '3',
    inputSha256: 'abc',
    diagnostics: [],
    categoryModes: {},
  },
  data: {
    tray,
    project: { cableLayout: {}, supportDistanceOverrides: {} },
    trayCables: [],
    materialTrays: [],
    materialSupports: [],
    loadCurves: [],
    cableTypes: [],
  },
  layout: { placements: [], widthPx: 600, heightPx: 200 },
  override: { value: null },
} as unknown as TrayDrawingResponse;

it('compares saved widths and shows read-only layout without edit or report permissions', async () => {
  vi.mocked(fetchTrayDrawingSnapshot).mockResolvedValue(drawing);
  render(<TrayInspector {...props} />);
  expect(await screen.findByText('Cross-section')).toBeTruthy();
  expect(screen.getByText('Deficit 15 mm')).toBeTruthy();
  expect(screen.getByText('Reduce by 75 mm for reserve')).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'b' } });
  expect(screen.getByText('Within target')).toBeTruthy();
  expect(screen.queryByText('Edit')).toBeNull();
  expect(screen.queryByText('Export report…')).toBeNull();
  expect(fetchTrayDrawingSnapshot).toHaveBeenCalledTimes(1);
});

it('does not combine drawing data from a different input fingerprint with list metrics', async () => {
  vi.mocked(fetchTrayDrawingSnapshot).mockResolvedValue(drawing);
  render(<TrayInspector {...props} inputHash="new" onReport={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('revisions do not match');
  expect(screen.queryByText('Cross-section')).toBeNull();
  expect(screen.getByText('Export report…')).toBeDisabled();
});

it('cancels the drawing read when the user leaves', () => {
  vi.mocked(fetchTrayDrawingSnapshot).mockReturnValue(new Promise(() => {}));
  const view = render(<TrayInspector {...props} />);
  view.unmount();
  expect(vi.mocked(fetchTrayDrawingSnapshot).mock.calls[0][3]?.aborted).toBe(true);
});
