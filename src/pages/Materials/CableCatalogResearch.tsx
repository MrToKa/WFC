import { useState, type FormEvent } from 'react';
import { Button, Field, Textarea } from '@fluentui/react-components';
import { request } from '@/api/http';
import type { MaterialCableTypeInput } from '@/api/types/material';

type Candidate = MaterialCableTypeInput & { manufacturer: string; source: string; diameterMm: number };
type Lookup = { materials: Candidate[]; existing: string[]; unresolved: string[]; answer: string };
const endpoint = '/api/materials/cable-types/assistant';

export function CableCatalogResearch({ token, onSaved }: { token: string; onSaved: () => void }) {
  const [input, setInput] = useState('');
  const [result, setResult] = useState<Lookup>();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<'search' | 'save'>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  async function search(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const names = input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    setError('');
    setStatus('');
    setResult(undefined);
    if (!names.length || names.length > 25 || names.some(name => name.length > 200)) {
      setError('Enter 1 to 25 cable designations of up to 200 characters each.');
      return;
    }
    setBusy('search');
    try {
      const lookup = await request<Lookup>(endpoint + '/research', { method: 'POST', token, body: { names } });
      setResult(lookup);
      setSelected(lookup.materials.map(row => row.name));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Cable lookup failed.');
    } finally {
      setBusy(undefined);
    }
  }

  async function save() {
    if (!result || busy || !selected.length) return;
    setBusy('save');
    setError('');
    try {
      const materials = result.materials.filter(row => selected.includes(row.name));
      const saved = await request<{ added: string[]; existing: string[] }>(endpoint + '/save', {
        method: 'POST', token, body: { materials },
      });
      setStatus(`Added ${saved.added.length} cable type(s). Already in catalog: ${saved.existing.length}.`);
      setResult({ ...result, existing: [...result.existing, ...saved.existing],
        materials: result.materials.filter(row => !selected.includes(row.name)) });
      setSelected([]);
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save cable types.');
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <section aria-label="Cable catalog lookup">
      <form onSubmit={search}>
        <Field label="Cable designations" hint="Paste one type per line. Missing types are searched in manufacturer datasheets using your API key.">
          <Textarea rows={4} value={input} disabled={Boolean(busy)} onChange={(_, data) => {
            setInput(data.value);
            setResult(undefined);
            setStatus('');
            setError('');
          }} />
        </Field>
        <Button type="submit" disabled={Boolean(busy) || !input.trim()}>
          {busy === 'search' ? 'Searching datasheets…' : 'Find cable data'}
        </Button>
      </form>
      {result && <>
        {result.existing.length > 0 && <p>Already in catalog: {result.existing.join(', ')}</p>}
        {result.unresolved.length > 0 && <p>Needs clarification: {result.unresolved.join(', ')}. {result.answer}</p>}
        {result.materials.length > 0 && <>
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead><tr>{['Select', 'Type', 'Manufacturer', 'Part No.', 'Purpose', 'Ø [mm]', 'Weight [kg/m]', 'Source'].map(
                title => <th scope="col" key={title}>{title}</th>,
              )}</tr></thead>
              <tbody>{result.materials.map(row => <tr key={row.name}>
                <td><input type="checkbox" aria-label={`Select ${row.name}`} disabled={Boolean(busy)}
                  checked={selected.includes(row.name)} onChange={event => {
                    setSelected(event.target.checked ? [...selected, row.name] : selected.filter(name => name !== row.name));
                  }} /></td>
                <th scope="row">{row.name}</th><td>{row.manufacturer}</td><td>{row.partNo ?? '—'}</td>
                <td>{row.purpose ?? '—'}</td><td>{row.diameterMm}</td><td>{row.weightKgPerM ?? '—'}</td>
                <td><a href={row.source} target="_blank" rel="noreferrer">Datasheet</a></td>
              </tr>)}</tbody>
            </table>
          </div>
          <Button appearance="primary" disabled={Boolean(busy) || !selected.length} onClick={save}>
            {busy === 'save' ? 'Saving…' : `Add selected (${selected.length})`}
          </Button>
        </>}
      </>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
