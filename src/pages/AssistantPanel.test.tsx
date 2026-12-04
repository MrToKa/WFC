import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AssistantPanel } from './AssistantPanel';
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'engineer', role: 'engineer' }, token: 'session' }),
}));
const key = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock('@/api/accountApiKey', () => ({ accountKeyStatus: key }));
vi.mock('./Assistant', () => ({ AssistantWorkspace: () => <textarea aria-label="draft" /> }));
it('loads on demand and preserves a draft when collapsed and reopened', async () => {
  render(<AssistantPanel projectId="project" writable />);
  const button = await screen.findByRole('button', { name: 'Assistant' });
  expect(button).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByLabelText('draft')).toBeNull();
  fireEvent.click(button);
  const draft = await screen.findByLabelText('draft');
  fireEvent.change(draft, { target: { value: 'GVL244' } });
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(button);
  expect(screen.getByLabelText('draft')).toHaveValue('GVL244');
});


it('sends a page request without a project selector', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ answer: 'Catalog information' }), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  try {
    render(<AssistantPanel page="/materials" initiallyOpen />);
    expect(screen.queryByText('Choose a project')).toBeNull();
    const field = await screen.findByRole('textbox', { name: 'Message to Assistant' });
    fireEvent.change(field, { target: { value: 'Explain ordering units' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('Catalog information')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/assistant/page'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ prompt: 'Explain ordering units', page: '/materials' }),
      }),
    );
  } finally {
    fetchMock.mockRestore();
  }
});
it('keeps the entire panel hidden until a personal key is configured', async () => {
  key.mockResolvedValueOnce(false);
  await act(async () => {
    render(<AssistantPanel page="/materials" initiallyOpen />);
  });
  expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();

  fireEvent.focus(window);
  expect(await screen.findByRole('button', { name: 'Assistant' })).toBeVisible();

  key.mockResolvedValueOnce(false);
  fireEvent.focus(window);
  await waitFor(() => {
    expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
  });
  expect(screen.queryByRole('textbox')).toBeNull();
});

it('keeps the panel hidden when the personal key status cannot be verified', async () => {
  key.mockRejectedValueOnce(new Error('Unavailable'));
  await act(async () => {
    render(<AssistantPanel projectId="project" writable />);
  });
  expect(screen.queryByRole('button', { name: 'Assistant' })).toBeNull();
});
