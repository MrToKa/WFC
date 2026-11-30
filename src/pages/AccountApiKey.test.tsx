import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AccountApiKey } from './AccountApiKey';

it('clears the write-only field on submission and displays only key status after reload', async () => {
  let configured = false;
  const value = 'sk-synthetic-personal-key';
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
    expect(options?.cache).toBe('no-store');
    expect(options?.redirect).toBe('error');
    if (options?.method === 'PUT') {
      expect(options.body).toBe(JSON.stringify({ apiKey: value }));
      configured = true;
    }
    if (options?.method === 'DELETE') configured = false;
    return Response.json({ configured });
  });
  try {
    const props = { token: 'session', className: '' };
    const { unmount } = render(<AccountApiKey {...props} />);
    const input = screen.getByLabelText('OpenAI API key');
    await waitFor(() => expect(input).toBeEnabled());
    expect(input).toHaveAttribute('type', 'password');
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByText('Save API key'));
    expect(input).toHaveValue('');
    await screen.findByText('Personal OpenAI key saved.');
    expect(JSON.stringify(localStorage)).not.toContain(value);
    expect(JSON.stringify(sessionStorage)).not.toContain(value);
    unmount();
    render(<AccountApiKey {...props} />);
    const remove = await screen.findByText('Delete API key');
    expect(screen.getByLabelText('New OpenAI API key')).toHaveValue('');
    fireEvent.click(remove);
    await screen.findByText('Add your personal OpenAI key to use Assistant.');
  } finally {
    fetch.mockRestore();
  }
});
