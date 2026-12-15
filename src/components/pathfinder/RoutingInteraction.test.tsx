import { fireEvent, render, screen, within } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { RouteSegments } from './RouteSegments';
import { LocationSavePreview } from './LocationSavePreview';

it('selects repeated trays by position and copies the original text without giving SECONDARY geometry', async () => {
  const inspect = vi.fn(),
    writeText = vi.fn().mockResolvedValue(undefined);
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  try {
    const route = '/A/SECONDARY/B/A';
    const view = render(<RouteSegments source="Saved route" route={route} onShowTray={inspect} />);
    expect(screen.queryByRole('button', { name: /SECONDARY/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '4 · A (2)' }));
    expect(screen.getByText('Position 4 · A · occurrence 2')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show tray in Network' }));
    expect(inspect).toHaveBeenCalledWith('A');
    fireEvent.click(screen.getByRole('button', { name: 'Copy route' }));
    expect(await screen.findByText('Route copied.')).toBeVisible();
    expect(writeText).toHaveBeenCalledWith(route);
    view.rerender(<RouteSegments source="Saved route" route="/B" onShowTray={inspect} />);
    expect(screen.queryByRole('button', { name: 'Show tray in Network' })).toBeNull();
  } finally {
    if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('counts another cable once across both ends, excludes the current cable and explains endpoint-only saves', () => {
  const cables = [
    { id: 'current', fromLocation: 'LS' },
    { id: 'loop', fromLocation: ' LS ', toLocation: 'ls' },
    { id: 'by-id', fromMatch: { locationId: 'ref' } },
    { id: 'other', toLocation: 'X' },
  ];
  const props = { targets: [{ name: 'LS', id: 'ref' }], cables, cableId: 'current' };
  const view = render(<LocationSavePreview {...props} calculate automatic />);
  const panel = within(screen.getByRole('region', { name: 'Location save impact' }));
  expect(panel.getByText(/2 other cables share/)).toBeVisible();
  expect(panel.getByText(/may update automatically/)).toBeVisible();
  view.rerender(<LocationSavePreview {...props} calculate={false} automatic={false} />);
  expect(panel.getByText(/assignments only/)).toBeVisible();
  expect(panel.queryByText(/automatically/)).toBeNull();
});
