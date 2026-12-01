// @vitest-environment-options {"url":"http://192.168.10.8:5173/account"}
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AccountApiKey } from './AccountApiKey';

it('shows the HTTP warning and accepts a key after the server enables this origin', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) =>
    Response.json(
      { configured: init?.method === 'PUT' },
      {
        headers: { 'WFC-Account-Key-Transport': 'lan-http' },
      },
    ),
  );
  try {
    render(<AccountApiKey token="test" className="" />);
    const input = await screen.findByLabelText('OpenAI API key');
    expect(screen.getByText(/unencrypted across the network/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'sk-test-synthetic' } });
    fireEvent.click(screen.getByText('Save API key'));
    await screen.findByText('Personal OpenAI key saved.');
    expect(input).toHaveValue('');
  } finally {
    fetch.mockRestore();
  }
});

it.each([200, 403])(
  'keeps the input hidden without explicit server approval (%s)',
  async (status) => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ configured: false }, { status }));
    try {
      render(<AccountApiKey token="test" className="" />);
      await screen.findByText(/ask your administrator to enable this LAN address/);
      expect(screen.queryByLabelText('OpenAI API key')).toBeNull();
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      fetch.mockRestore();
    }
  },
);
