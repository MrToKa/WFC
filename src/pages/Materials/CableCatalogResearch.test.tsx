import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PageAssistant } from '../PageAssistant';
import { request } from '@/api/http';

vi.mock('@/api/http', () => ({ request: vi.fn() }));

it('previews datasheets and saves only selected cables without repeating the search', async () => {
  const a = { name: 'Cable A', manufacturer: 'Maker', diameterMm: 10, weightKgPerM: 0.12, source: 'https://example.test/a' };
  const b = { ...a, name: 'Cable B' };
  vi.mocked(request).mockResolvedValueOnce({ materials: [a, b], existing: ['Cable C'], unresolved: [], answer: '' })
    .mockResolvedValueOnce({ added: [a.name], existing: [] });
  const onCreated = vi.fn();
  render(<PageAssistant page="/materials" token="token" catalog={{ endpoint: 'cable-types', label: 'Cable types', onCreated }} />);
  fireEvent.change(screen.getByLabelText('Cable designations'), { target: { value: 'Cable A\nCable B\nCable C' } });
  fireEvent.click(screen.getByText('Find cable data'));
  expect(await screen.findByText('Already in catalog: Cable C')).toBeVisible();
  expect(screen.getAllByRole('link', { name: 'Datasheet' })[0]).toHaveAttribute('href', a.source);
  fireEvent.click(screen.getByLabelText('Select Cable B'));
  fireEvent.click(screen.getByRole('button', { name: 'Add selected (1)' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Added 1 cable type');
  expect(request).toHaveBeenNthCalledWith(2, '/api/materials/cable-types/assistant/save',
    { method: 'POST', token: 'token', body: { materials: [a] } });
  expect(onCreated).toHaveBeenCalledOnce();
});
