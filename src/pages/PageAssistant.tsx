import { useState, type FormEvent } from 'react';
import { Button, Field, Textarea } from '@fluentui/react-components';
import { request } from '@/api/http';
import type { CableCatalogCommandResult } from '../../shared/cableCatalogCommand';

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
type MaterialReport = { added: string[]; existing: string[]; unresolved: string[]; sources: { label: string; url: string }[] };
export function PageAssistant({ token, page, catalog, readOnly }: PageAssistantProps) {
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<CableCatalogCommandResult>();
  const [materialReport, setMaterialReport] = useState<MaterialReport>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !prompt.trim()) return;
    setBusy(true);
    setAnswer('');
    setReport(undefined);
    setMaterialReport(undefined);
    setError('');
    try {
      const result = await request<{ answer: string; created?: number; report?: CableCatalogCommandResult; catalogReport?: MaterialReport }>(
        catalog ? `/api/materials/${catalog.endpoint}/assistant${readOnly ? '/question' : ''}` : '/api/assistant/page',
        { method: 'POST', token, body: catalog ? { prompt } : { prompt, page } },
      );
      if (result.catalogReport) {
        setMaterialReport(result.catalogReport);
        if (result.created) catalog?.onCreated();
      } else if (result.report) {
        setReport(result.report);
        if (result.created) catalog?.onCreated();
      } else if (result.created) {
        setAnswer(`Added ${result.created} item(s) to ${catalog?.label}.`);
        catalog?.onCreated();
      } else {
        setAnswer(result.answer);
      }
      if (!result.report?.unresolved.length && !result.report?.conflicts.length && !result.catalogReport?.unresolved.length) setPrompt('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Assistant request failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <Field label="Message to Assistant"
        hint={catalog && readOnly ? `Ask about ${catalog.label}.` : catalog?.endpoint === 'cable-types'
          ? 'Enter your command and paste the cable list or import errors here. Include a manufacturer if required.'
          : catalog ? `Requests to add items are saved directly to ${catalog.label}.` : undefined}>
        <Textarea rows={4} value={prompt} onChange={(_, data) => setPrompt(data.value)} maxLength={12000} disabled={busy} />
      </Field>
      <Button type="submit" appearance="primary" disabled={busy || !prompt.trim()}>
        {busy ? 'Sending…' : 'Send'}
      </Button>
      {answer && <p role="status" style={{ whiteSpace: 'pre-wrap' }}>{answer}</p>}
      {materialReport && <div role="status">
        {materialReport.added.length > 0 && <p>Added to {catalog?.label} ({materialReport.added.length}): {materialReport.added.join(', ')}</p>}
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
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
