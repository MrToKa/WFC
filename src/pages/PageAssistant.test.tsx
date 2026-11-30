import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { PageAssistant } from './PageAssistant';
import { request } from '@/api/http';

vi.mock('@/api/http', () => ({ request: vi.fn() }));

beforeEach(() => {
  vi.mocked(request).mockReset().mockResolvedValueOnce([]);
});

async function send() {
  const button = screen.getByRole('button', { name: 'Send' });
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => { fireEvent.click(button); });
}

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
  await send();
  expect(await screen.findByRole('status')).toHaveTextContent('Added to Cable types (1)');
  expect(screen.getByRole('link', { name: 'Datasheet' })).toHaveAttribute('href', product.source);
  expect(request).toHaveBeenCalledWith('/api/materials/cable-types/assistant', { method: 'POST', token: 'token', body: { prompt, chat: { after: 0 } } });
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
  await send();
  expect(await screen.findByRole('status')).toHaveTextContent('Added 1 item(s) to Cable installation materials');
  expect(request).toHaveBeenLastCalledWith('/api/materials/cable-installation-materials/assistant',
    { method: 'POST', token: 'token', body: { prompt, chat: { after: 0 } } });
});

it('uses the read-only question route for the selected catalog', async () => {
  vi.mocked(request).mockResolvedValueOnce({ answer: '12 supports.' });
  const onCreated = vi.fn();
  render(<PageAssistant token="token" page="/materials" readOnly catalog={{ endpoint: 'supports', label: 'Supports', onCreated }} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'How many?' } });
  await send();
  expect(await screen.findByRole('status')).toHaveTextContent('12 supports.');
  expect(request).toHaveBeenLastCalledWith('/api/materials/supports/assistant/question',
    { method: 'POST', token: 'token', body: { prompt: 'How many?', chat: { after: 0 } } });
  expect(onCreated).not.toHaveBeenCalled();
});

it('reopens a saved conversation, continues it and starts an independent chat', async () => {
  const id = 'efd77076-e8ae-49b5-8ac8-702963197b7c';
  const updatedAt = '2026-11-30T14:00:00Z';
  const first = { number: 1, prompt: 'Add the cables.', reply: { answer: 'Which types?' } };
  vi.mocked(request).mockReset().mockResolvedValueOnce([{ id, title: first.prompt, updatedAt }])
    .mockResolvedValueOnce([first])
    .mockResolvedValueOnce({ answer: 'Found both.', chatId: id, updatedAt })
    .mockResolvedValueOnce({ answer: 'New answer', chatId: 'new-id', updatedAt });
  render(<PageAssistant token="token" page="/materials" catalog={{ endpoint: 'cable-types', label: 'Cable types', onCreated: vi.fn() }} />);
  await screen.findByRole('option', { name: /Add the cables/ });
  fireEvent.change(screen.getByLabelText('Previous chats'), { target: { value: id } });
  expect(await screen.findByText('Which types?')).toBeVisible();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'NYY-J 5x16 RM and NYY-J 5x10 RM' } });
  await send();
  expect(await screen.findByText('Found both.')).toBeVisible();
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(request).toHaveBeenLastCalledWith('/api/materials/cable-types/assistant', expect.objectContaining({
    body: { prompt: 'NYY-J 5x16 RM and NYY-J 5x10 RM', chat: { id, after: 1 } },
  }));
  fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
  expect(screen.queryByRole('article')).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Different question' } });
  await send();
  expect(await screen.findByText('New answer')).toBeVisible();
  expect(request).toHaveBeenLastCalledWith('/api/materials/cable-types/assistant', expect.objectContaining({
    body: { prompt: 'Different question', chat: { after: 0 } },
  }));
});
