import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { PageAssistant } from './PageAssistant';
import { request } from '@/api/http';

vi.mock('@/api/http', () => ({ request: vi.fn() }));

it('sends one complete cable command and refreshes the catalog after a confirmed write', async () => {
  const prompt = 'Провери в HELUKABEL и добави:\nType (132) - Cable type "NYY-J 5x2,5 RE" was not found in this project. Add it to Cable Types first.';
  const product = { name: 'NYY-J 5x2,5 RE', manufacturer: 'HELUKABEL', diameterMm: 10, weightKgPerM: null, source: 'https://example.test/a' };
  vi.mocked(request).mockResolvedValueOnce({ answer: '', created: 1, report: {
    added: [product.name], existing: [], conflicts: [], unresolved: [], materials: [product],
  } });
  const onCreated = vi.fn();
  render(<PageAssistant page="/materials" token="token" catalog={{ endpoint: 'cable-types', label: 'Cable types', onCreated }} />);
  expect(screen.getAllByRole('textbox')).toHaveLength(1);
  fireEvent.change(screen.getByLabelText('Message to Assistant'), { target: { value: prompt } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Added to Cable types (1)');
  expect(screen.getByRole('link', { name: 'Datasheet' })).toHaveAttribute('href', product.source);
  expect(request).toHaveBeenCalledWith('/api/materials/cable-types/assistant', { method: 'POST', token: 'token', body: { prompt } });
  expect(onCreated).toHaveBeenCalledOnce();
});

it('sends installation material instructions only to the active installation catalog', async () => {
  const prompt = 'Добави монтажна скоба A-123.';
  vi.mocked(request).mockResolvedValueOnce({ answer: '', created: 1 });
  const onCreated = vi.fn();
  render(<PageAssistant token="token" page="/materials" catalog={{
    label: 'Cable installation materials', endpoint: 'cable-installation-materials', onCreated,
  }} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: prompt } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Added 1 item(s) to Cable installation materials');
  expect(request).toHaveBeenLastCalledWith('/api/materials/cable-installation-materials/assistant',
    { method: 'POST', token: 'token', body: { prompt } });
});

it('uses the read-only question route for the selected catalog', async () => {
  vi.mocked(request).mockResolvedValueOnce({ answer: '12 supports.' });
  const onCreated = vi.fn();
  render(<PageAssistant token="token" page="/materials" readOnly catalog={{ endpoint: 'supports', label: 'Supports', onCreated }} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'How many?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByRole('status')).toHaveTextContent('12 supports.');
  expect(request).toHaveBeenLastCalledWith('/api/materials/supports/assistant/question',
    { method: 'POST', token: 'token', body: { prompt: 'How many?' } });
  expect(onCreated).not.toHaveBeenCalled();
});
