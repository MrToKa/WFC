import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { TrayDrawingResponse } from '@/api/trayDrawing';
import { TrayCablePicker } from './TrayCablePicker';

const cables = [
  ['A', 'LS01', 'X', 'Power'],
  ['B', 'Y', 'LS02', 'Power'],
  ['C', 'LS01', 'Y', 'Control'],
  ['D', 'LS01', 'Y', 'Power'],
  ['E', 'Z', 'Y', 'Power'],
].map(([tag, fromLocation, toLocation, purpose], i) => ({
  id: tag,
  cableId: i + 1,
  tag,
  typeName: 'Type ' + i,
  fromLocation,
  toLocation,
  purpose,
  diameterMm: 10,
}));
const drawing = {
  data: {
    trayCables: cables,
    materialTrays: [],
    tray: {},
    project: {
      cableLayout: { customBundleRanges: { power: [{ min: 9, max: 11, id: 'custom' }] } },
    },
  },
  override: { value: null },
  snapshot: {},
} as unknown as TrayDrawingResponse;
function Picker() {
  const [selected, onChange] = useState<string[]>([]);
  return (
    <TrayCablePicker
      drawing={drawing}
      selected={selected}
      onChange={onChange}
      issues={new Map([['D', ['Manual protection']]])}
    />
  );
}
function change(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}
const row = (tag: string) => screen.getByRole('checkbox', { name: new RegExp('^' + tag + ' · #') });
it('combines LS at either endpoint and power with real drawing bundles and excludes protected cables', () => {
  render(<Picker />);
  change('Location', 'ls');
  change('Category', 'POWER');
  expect(screen.getByText('Manual protection')).toBeVisible();
  expect(row('D')).toBeDisabled();
  fireEvent.click(screen.getByText('Select eligible (2)'));
  expect(row('A')).toBeChecked();
  expect(row('B')).toBeChecked();
  change('Location end', 'From');
  expect(screen.getByRole('status')).toHaveTextContent('1 selected outside filters');
  fireEvent.click(screen.getByText('Clear filtered'));
  expect(row('A')).not.toBeChecked();
  change('Location end', 'To');
  expect(row('B')).toBeChecked();
  fireEvent.click(screen.getByText('Reset filters'));
  change('Drawing bundle', 'POWER · 9-11 mm');
  expect(screen.getByText('Select eligible (3)')).toBeVisible();
  expect(screen.queryByText('C · #3')).toBeNull();
  fireEvent.click(screen.getByText('Clear all'));
  expect(row('B')).not.toBeChecked();
});
it('filters by cable, purpose and eligibility without dropping hidden selections', () => {
  render(<Picker />);
  change('Cable', 'Type 2');
  fireEvent.click(row('C'));
  change('Cable', '');
  change('Cable purpose', 'Power');
  fireEvent.click(screen.getByLabelText('Eligible only'));
  expect(screen.queryByText('Manual protection')).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('1 selected outside filters');
  fireEvent.click(screen.getByText('Reset filters'));
  expect(row('C')).toBeChecked();
});
