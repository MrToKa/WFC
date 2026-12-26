import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApiError, request } from '@/api/http';
import { CableScopePanel } from './CableScopePanel';

vi.mock('@/api/http', async (original) => ({
  ...(await original<typeof import('@/api/http')>()),
  request: vi.fn(),
}));

const current = {
  projectId: 'p',
  cableId: 'c',
  today: '2026-05-30',
  timeZone: 'Europe/Copenhagen',
  status: 'active',
  effectiveOn: '2026-04-01',
  reason: 'R1',
  eventId: '10',
};
function panel(editable: boolean) {
  vi.mocked(request).mockReset().mockResolvedValueOnce(current);
  render(
    <FluentProvider theme={webLightTheme}>
      <CableScopePanel token="token" projectId="p" cableId="c" editable={editable} />
    </FluentProvider>,
  );
}
it('shows the status to readers without edit controls', async () => {
  panel(false);
  await screen.findByText('Active · 2026-04-01');
  expect(screen.queryByText('Change scope')).toBeNull();
});
async function start() {
  panel(true);
  fireEvent.click(await screen.findByText('Change scope'));
  fireEvent.change(screen.getByLabelText('Scope status'), { target: { value: 'cancelled' } });
  expect(screen.getByRole('button', { name: 'Save scope' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: ' Order 7 ' } });
}
it('requires a valid effective day, explanation and the reviewed event version', async () => {
  await start();
  const day = screen.getByLabelText(/Effective from/);
  const save = screen.getByRole('button', { name: 'Save scope' });
  for (const value of ['2026-03-31', '2026-06-01']) {
    fireEvent.change(day, { target: { value } });
    expect(save).toBeDisabled();
  }
  fireEvent.change(day, { target: { value: '2026-05-05' } });
  vi.mocked(request).mockResolvedValueOnce({
    ...current,
    effectiveOn: '2026-05-05',
    status: 'cancelled',
    reason: 'Order 7',
    eventId: '11',
  });
  fireEvent.click(save);
  await screen.findByText('Cancelled · 2026-05-05');
  expect(request).toHaveBeenLastCalledWith('/api/projects/p/progress/cables/c/scope', {
    token: 'token',
    method: 'PATCH',
    body: {
      status: 'cancelled',
      effectiveOn: '2026-05-05',
      reason: 'Order 7',
      expectedEvent: '10',
    },
  });
});
it('reloads a newer decision on conflict', async () => {
  await start();
  vi.mocked(request)
    .mockRejectedValueOnce(new ApiError(409, 'Scope changed'))
    .mockResolvedValueOnce({ ...current, status: 'onHold', eventId: '12' });
  fireEvent.click(screen.getByText('Save scope'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Scope changed');
  fireEvent.click(screen.getByText('Reload scope'));
  await screen.findByText('On hold · 2026-04-01');
  expect(screen.queryByText('Save scope')).toBeNull();
});
