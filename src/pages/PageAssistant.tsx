import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Field, Select, Textarea } from '@fluentui/react-components';
import { request } from '@/api/http';
import type { CatalogChatSummary, CatalogReply, CatalogTurn } from '../../shared/materialChat';

export type AssistantCatalog = {
  endpoint: string;
  label: string;
  onCreated: () => void;
};

type PageAssistantProps = {
  token: string;
  page: string;
  catalog?: AssistantCatalog;
  readOnly?: boolean;
};
function Reply({ reply, label }: { reply: CatalogReply; label?: string }) {
  const { report, catalogReport: materialReport } = reply;
  const answer = reply.answer || (reply.created && !report && !materialReport ? `Added ${reply.created} item(s) to ${label}.` : '');
  return <>
    {answer && <p role="status" style={{ whiteSpace: 'pre-wrap' }}>{answer}</p>}
    {materialReport && <div role="status">
      {materialReport.added.length > 0 && <p>Added to {label} ({materialReport.added.length}): {materialReport.added.join(', ')}</p>}
      {materialReport.existing.length > 0 && <p>Already in catalog or conflicting identity: {materialReport.existing.join(', ')}</p>}
      {materialReport.unresolved.length > 0 && <p>Needs clarification: {materialReport.unresolved.join('; ')}</p>}
      {materialReport.sources.length > 0 && <ul>{materialReport.sources.map((row, i) =>
        <li key={i}><a href={row.url} target="_blank" rel="noreferrer">{row.label}</a></li>)}</ul>}
    </div>}
    {report && <div role="status">
      {report.added.length > 0 && <p>Added to Cable types ({report.added.length}): {report.added.join(', ')}</p>}
      {report.existing.length > 0 && <p>Already in catalog: {report.existing.join(', ')}</p>}
      {report.conflicts.length > 0 && <p>Conflicting catalog name or product identity: {report.conflicts.join(', ')}</p>}
      {report.unresolved.length > 0 && <p>No single matching variant with a sourced overall diameter: {report.unresolved.join(', ')}</p>}
      {report.materials.length > 0 && <div style={{ overflowX: 'auto' }}>
        <table>
          <thead><tr>{['Type', 'Manufacturer', 'Part No.', 'Diameter [mm]', 'Weight [kg/m]', 'Source'].map(
            label => <th key={label} scope="col">{label}</th>,
          )}</tr></thead>
          <tbody>{report.materials.map(row => <tr key={row.name}>
            <th scope="row">{row.name}</th><td>{row.manufacturer}</td><td>{row.partNo ?? '—'}</td>
            <td>{row.diameterMm}</td><td>{row.weightKgPerM ?? '—'}</td>
            <td><a href={row.source} target="_blank" rel="noreferrer">Datasheet</a></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </div>}
  </>;
}

export function PageAssistant({ token, page, catalog, readOnly }: PageAssistantProps) {
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const transcript = useRef<HTMLDivElement>(null);
  const [chats, setChats] = useState<CatalogChatSummary[]>([]);
  const [id, setId] = useState('');
  const [turns, setTurns] = useState<CatalogTurn[]>([]);
  const [loadingList, setLoadingList] = useState(Boolean(catalog));
  const [listError, setListError] = useState('');
  const [retry, setRetry] = useState(0);
  const base = catalog && `/api/materials/${catalog.endpoint}/assistant`;

  useEffect(() => {
    if (!base) return;
    let active = true;
    setLoadingList(true);
    setListError('');
    request<CatalogChatSummary[]>(base + '/chats', { token }).then(
      result => { if (active) setChats(result); },
      failure => { if (active) setListError(failure instanceof Error ? failure.message : 'Could not load previous chats.'); },
    ).finally(() => { if (active) setLoadingList(false); });
    return () => { active = false; };
  }, [base, token, retry]);

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [turns]);

  async function selectChat(nextId: string) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const next = nextId ? await request<CatalogTurn[]>(base + '/chats/' + nextId, { token }) : [];
      setTurns(next);
      setId(nextId);
      setPrompt('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not open chat.');
    } finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loadingList || !prompt.trim()) return;
    setBusy(true);
    setError('');
    const after = turns.at(-1)?.number ?? 0;
    try {
      const result = await request<CatalogReply & { chatId?: string; updatedAt?: string }>(
        base ? base + (readOnly ? '/question' : '') : '/api/assistant/page',
        { method: 'POST', token, body: catalog ? { prompt, chat: { id: id || undefined, after } } : { prompt, page } },
      );
      const turn = { number: after + 1, prompt, reply: result };
      setTurns(previous => catalog ? [...previous, turn] : [turn]);
      if (result.chatId && result.updatedAt) {
        const updated = { id: result.chatId, title: turns[0]?.prompt.slice(0, 120) ?? prompt.slice(0, 120), updatedAt: result.updatedAt };
        setId(updated.id);
        setChats(previous => [updated, ...previous.filter(chat => chat.id !== updated.id)]);
      }
      setPrompt('');
      if (result.created) catalog?.onCreated();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Assistant request failed.');
    } finally { setBusy(false); }
  }

  return (
    <form onSubmit={submit}>
      {catalog && <>
        <Field label="Previous chats">
          <Select value={id} disabled={busy || loadingList} onChange={(_, data) => void selectChat(data.value)}>
            <option value="">New chat</option>
            {chats.map(chat => <option key={chat.id} value={chat.id}>
              {new Date(chat.updatedAt).toLocaleString()} · {chat.title}
            </option>)}
          </Select>
        </Field>
        <Button type="button" disabled={busy || (!id && !prompt)} onClick={() => void selectChat('')}>New chat</Button>
        {listError && <p role="alert">{listError} <Button type="button" disabled={busy} onClick={() => setRetry(value => value + 1)}>Retry</Button></p>}
        {turns.length > 0 && <div ref={transcript} role="region" aria-label="Conversation" tabIndex={0}
          style={{ maxHeight: '28rem', overflowY: 'auto', marginBlock: '1rem' }}>
          {turns.map(turn => <article key={turn.number}>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}><strong>You</strong><br />{turn.prompt}</p>
            <strong>Assistant</strong>
            <Reply reply={turn.reply} label={catalog.label} />
          </article>)}
        </div>}
      </>}
      <Field label="Message to Assistant"
        hint={catalog && readOnly ? `Ask about ${catalog.label}.` : catalog?.endpoint === 'cable-types'
          ? 'Enter your command and paste the cable list or import errors here. Include a manufacturer if required.'
          : catalog ? `Requests to add items are saved directly to ${catalog.label}.` : undefined}>
        <Textarea rows={4} value={prompt} onChange={(_, data) => setPrompt(data.value)} maxLength={12000} disabled={busy} />
      </Field>
      <Button type="submit" appearance="primary" disabled={busy || loadingList || !prompt.trim()}>
        {busy ? 'Sending…' : 'Send'}
      </Button>
      {!catalog && turns[0] && <Reply reply={turns[0].reply} />}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
