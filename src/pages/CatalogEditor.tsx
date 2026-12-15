import { useState } from 'react';
import { Button, Field, Input } from '@fluentui/react-components';
import { request } from '@/api/http';
import {
  definitions,
  type Catalog,
  type Definition,
  type Override,
} from '../../shared/reportVariables';
import { z } from 'zod';

export type HistoryEntry = Catalog & {
  publishedAt: string | null;
  author: string;
  reason: string;
  active: boolean;
};
const sources = () =>
  Object.keys(localStorage).filter((key) => /^wfc:(variables-api|custom-variables):/.test(key));
const browserBackup = () =>
  Object.fromEntries(sources().map((key) => [key, localStorage.getItem(key)]));
function migrationRows(raw: unknown) {
  const data = z
    .record(z.string().regex(/^wfc:(variables-api|custom-variables):.+$/), z.string())
    .parse(raw);
  const keys = new Set(Object.keys(data).map((key) => key.split(':').slice(2).join(':')));
  return [...keys].flatMap((project) => {
    try {
      const mappings = z
        .record(z.string())
        .parse(JSON.parse(data['wfc:variables-api:' + project] ?? '{}'));
      const custom = z
        .array(z.object({ id: z.string(), name: z.string() }))
        .parse(JSON.parse(data['wfc:custom-variables:' + project] ?? '[]'));
      const names = new Map(custom.map((row) => [row.id, row.name]));
      return [...new Set([...Object.keys(mappings), ...names.keys()])].map((id) => ({
        id,
        project,
        token: mappings[id] ?? '',
        literal: names.get(id),
        invalid: false,
      }));
    } catch {
      return [
        { id: 'Invalid local settings', project, token: '', literal: undefined, invalid: true },
      ];
    }
  });
}
function downloadBackup() {
  const backup = browserBackup();
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' }),
  );
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'report-settings-backup.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function CatalogEditor({
  catalog,
  initial,
  fields,
  selected,
  token,
  onClose,
  onPublish,
}: {
  catalog: Catalog;
  initial?: Catalog;
  fields: Definition[];
  selected?: Definition;
  token: string;
  onClose: () => void;
  onPublish: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [changes, setChanges] = useState(initial?.changes ?? catalog.changes);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [impact, setImpact] = useState<{ affected: string[]; blockers: string[] }>();
  const [review, setReview] = useState(false);
  const [id, setId] = useState(selected?.id ?? '');
  const [marker, setMarker] = useState(selected?.source === 'Constant' ? selected.token : '');
  const [name, setName] = useState(selected?.source === 'Constant' ? selected.name : '');
  const [value, setValue] = useState(selected?.value ?? '');
  async function inspectBackup(file?: File) {
    try {
      if (file && file.size > 2 * 1024 * 1024) throw new Error('Backup too large.');
      const rows = migrationRows(file ? JSON.parse(await file.text()) : browserBackup());
      setLegacy(rows);
      setError(rows.length ? '' : 'No local report settings found.');
    } catch {
      setLegacy([]);
      setError('Select a valid report settings backup up to 2 MB.');
    }
  }
  const [legacy, setLegacy] = useState<ReturnType<typeof migrationRows>>([]);
  const current = definitions(changes);
  const aliasTarget = current.find((row) => row.id === id && row.source !== 'Constant');
  const replacesGeneratedContent = aliasTarget && ['Image', 'Table'].includes(aliasTarget.kind);
  const customization = changes.find((row) => row.id === id);
  const [base] = useState(initial?.base ?? catalog.version);
  const affected = [...new Set([...fields, ...current].map((row) => row.id))]
    .map((key) => ({
      before: fields.find((row) => row.id === key),
      after: current.find((row) => row.id === key),
    }))
    .filter((row) => JSON.stringify(row.before) !== JSON.stringify(row.after));
  function change(next: Override[]) {
    try {
      definitions(next);
      setChanges(next);
      setReview(false);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the marker and value.');
    }
  }
  function choose(row?: Definition) {
    setId(row?.id ?? '');
    setName(row?.source === 'Constant' ? row.name : '');
    setMarker(row?.source === 'Constant' ? row.token : '');
    setValue(row?.value ?? '');
  }
  function add() {
    const key = id || 'custom:' + crypto.randomUUID();
    const aliases = changes.find((row) => row.id === key)?.aliases ?? [];
    change([
      ...changes.filter((row) => row.id !== key),
      aliasTarget
        ? { ...customization, id: key, aliases: [...aliases, marker.trim()] }
        : {
            id: key,
            aliases,
            constant: { name: name.trim(), value: value.trim(), token: marker.trim() },
          },
    ]);
  }
  function setManualValue(manualValue?: string) {
    const aliases = customization?.aliases ?? [];
    change([
      ...changes.filter((row) => row.id !== id),
      ...(manualValue !== undefined || aliases.length ? [{ id, aliases, manualValue }] : []),
    ]);
  }
  async function save(publish = false) {
    setBusy(true);
    setError('');
    try {
      if (publish && draft && review) {
        await request('/api/variables/drafts/' + draft.version + '/publish', {
          token,
          method: 'POST',
          body: { base, revision: draft.revision, reason },
        });
        onPublish();
        return;
      }
      await request('/api/variables/import/preview', { token, method: 'POST', body: { changes } });
      const saved = await request<Catalog>(
        '/api/variables/drafts' + (draft ? '/' + draft.version : ''),
        {
          token,
          method: draft ? 'PATCH' : 'POST',
          body: { base, changes, revision: draft?.revision },
        },
      );
      setDraft(saved);
      const result = await request<{ impact: { affected: string[]; blockers: string[] } }>(
        '/api/variables/drafts/' + saved.version + '/validate',
        {
          token,
          method: 'POST',
          body: { base, revision: saved.revision },
        },
      );
      setImpact(result.impact);
      setReview(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to save draft.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <aside className="rvPanel">
      <h2>Global draft · based on v{base}</h2>
      <fieldset disabled={busy}>
        <Field label="Variable">
          <select
            value={id}
            onChange={(e) => choose(current.find((row) => row.id === e.target.value))}
          >
            <option value="">New constant</option>
            {current.map((row) => (
              <option key={row.id} value={row.id}>
                {row.name}
              </option>
            ))}
          </select>
        </Field>
        {!aliasTarget && (
          <>
            <Field label="Name">
              <Input value={name} onChange={(_, d) => setName(d.value)} />
            </Field>
            <Field label="Global value">
              <Input value={value} onChange={(_, d) => setValue(d.value)} />
            </Field>
          </>
        )}
        {aliasTarget && (
          <>
            <Field label="Manual value" hint={replacesGeneratedContent
              ? 'Replaces the generated content with this text in all projects after publication.'
              : 'A fixed value used in reports across all projects after publication.'}>
              <Input value={value} maxLength={500} onChange={(_, data) => setValue(data.value)} />
            </Field>
            <Button disabled={!value.trim() || value.trim() === aliasTarget.value}
              onClick={() => setManualValue(value.trim())}>Set manual value</Button>
            {aliasTarget.value !== undefined && (
              <Button onClick={() => { setManualValue(); setValue(''); }}>
                {aliasTarget.source === 'Document' ? 'Ask at export' : 'Use automatic value'}
              </Button>
            )}
          </>
        )}
        <Field label={aliasTarget ? 'Additional Word placeholder' : 'Word placeholder'}>
          <Input placeholder="{{NAME}}" value={marker} onChange={(_, d) => setMarker(d.value)} />
        </Field>
        <Button onClick={add}>{aliasTarget ? 'Add alias' : 'Set constant'}</Button>
        {changes.some((row) => row.id === id) && (
          <Button
            onClick={() => {
              change(changes.filter((row) => row.id !== id));
              choose();
            }}
          >
            Remove customization
          </Button>
        )}
        <details>
          <summary>Import browser settings</summary>
          <p>
            Review each source. Old custom names may contain project data. Confirm the global value
            separately.
          </p>
          <Button onClick={downloadBackup}>Back up local settings</Button>
          <Button onClick={() => void inspectBackup()}>Inspect this browser</Button>
          <Field label="Inspect a backup from another browser">
            <input
              type="file"
              accept=".json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void inspectBackup(file);
                event.target.value = '';
              }}
            />
          </Field>
          {legacy.map((row) => {
            if (row.invalid)
              return (
                <p role="alert" key={row.project}>
                  {row.project} · Invalid settings. Original data was preserved.
                </p>
              );
            const match = current.find((field) => field.id === row.id);
            const conflict = current.find((field) =>
              [field.token, ...field.aliases].includes(row.token),
            );
            return (
              <p key={row.project + row.id}>
                {row.project} · {row.id} · {row.token} {row.literal}
                {conflict ? (
                  conflict.id === row.id ? (
                    ' Already mapped'
                  ) : (
                    ' Conflict with ' + conflict.name
                  )
                ) : !match && !row.literal ? (
                  ' Unknown source'
                ) : (
                  <Button
                    onClick={() => {
                      choose(match);
                      setMarker(row.token);
                    }}
                  >
                    Review
                  </Button>
                )}
              </p>
            );
          })}
        </details>
        <Button
          onClick={() => {
            change([]);
            choose();
          }}
        >
          Propose defaults
        </Button>
        <h3>Changes across all projects ({affected.length})</h3>
        {affected.map(({ before, after }) => (
          <p key={(before ?? after)?.id}>
            {(after ?? before)?.name} · {(before ?? after)?.usage || 'Check project templates'}
            <br />
            <del>{before && [before.token, ...before.aliases, before.value].join(' ')}</del> →{' '}
            {after ? [after.token, ...after.aliases, after.value].join(' ') : 'Removed'}
          </p>
        ))}
        <Button
          disabled={base !== catalog.version || (!affected.length && (!draft || JSON.stringify(changes) === JSON.stringify(draft.changes)))}
          onClick={() => void save()}
        >
          Save and validate draft
        </Button>
        {review && (
          <>
            <strong>Assigned templates affected</strong>
            {impact?.affected.length
              ? impact.affected.map((item, i) => <p key={i}>{item}</p>)
              : 'None'}
            {impact?.blockers.map((item, i) => (
              <p role="alert" key={i}>
                {item}
              </p>
            ))}
            <Field label="Publication reason">
              <Input value={reason} onChange={(_, d) => setReason(d.value)} />
            </Field>
            <Button
              appearance="primary"
              disabled={!affected.length || !reason.trim() || base !== catalog.version || !!impact?.blockers.length}
              onClick={() => void save(true)}
            >
              Publish to all projects
            </Button>
          </>
        )}
        <Button onClick={onClose}>Close</Button>
      </fieldset>
      {base !== catalog.version && (
        <p role="alert">
          This draft is out of date. Review the current catalog before creating a new draft.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </aside>
  );
}
