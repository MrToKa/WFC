import { useLocation, useSearchParams } from 'react-router-dom';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Spinner, Tab, TabList } from '@fluentui/react-components';
import { Copy20Regular } from '@fluentui/react-icons';
import { useAuth } from '@/context/AuthContext';
import { getCatalog } from '@/api/reportVariables';
import { request } from '@/api/http';
import { definitions, type Catalog, type Definition } from '../../shared/reportVariables';
import { CatalogEditor, type HistoryEntry } from './CatalogEditor';
import { ReportPreview } from './ReportPreview';
import './reportVariables.css';

export function ReportsVariables() {
  const { user, token } = useAuth();
  const [catalog, setCatalog] = useState<Catalog>();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [tab, setTab] = useState('Catalog');
  const [limit, setLimit] = useState(25);
  const [search, setSearch] = useState('');
  const [source, setSource] = useState('');
  const [kind, setKind] = useState('');
  const [usage, setUsage] = useState('');
  const [selected, setSelected] = useState<Definition>();
  const [draft, setDraft] = useState<Catalog>();
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!token) return;
    let active = true,
      sequence = 0;
    const load = async () => {
      const current = ++sequence;
      try {
        const result = await getCatalog(token);
        if (active && sequence === current) {
          setCatalog((previous) => (previous?.version === result.version ? previous : result));
          setError('');
        }
      } catch (e) {
        if (active && sequence === current)
          setError(e instanceof Error ? e.message : 'Catalog unavailable.');
      }
    };
    void load();
    window.addEventListener('focus', load);
    return () => {
      active = false;
      window.removeEventListener('focus', load);
    };
  }, [token, refresh]);
  useEffect(() => {
    if (tab !== 'History' || !token) return;
    let active = true;
    request<HistoryEntry[]>('/api/variables/versions', { token })
      .then((data) => {
        if (active) setHistory(data);
      })
      .catch(() => {
        if (active) setError('History unavailable.');
      });
    return () => {
      active = false;
    };
  }, [tab, token, refresh]);
  const fields = useMemo(() => definitions(catalog?.changes), [catalog]);
  const [params] = useSearchParams();
  const navigation = useLocation();
  const requested = params.get('variable');
  const handled = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!catalog || !requested || handled.current === navigation.key) return;
    handled.current = navigation.key;
    const field = fields.find(row => row.id === requested);
    setTab('Catalog');
    setSource('');
    setUsage('');
    setKind('');
    setSearch(requested);
    // Keep an open draft intact when navigating from the search dialog.
    if (!editing) setSelected(field);
  }, [catalog, fields, requested, navigation.key, editing]);
  if (!token || !catalog)
    return error ? <p role="alert">{error}</p> : <Spinner label="Loading report variables…" />;
  const filtered = fields.filter(
    (row) =>
      (tab !== 'Custom variables' ||
        row.source === 'Constant' ||
        catalog.changes.some((item) => item.id === row.id)) &&
      (!source || row.source === source) &&
      (!kind || row.kind === kind) &&
      (!usage || row.usage.includes(usage)) &&
      [row.name, row.id, row.token, ...row.aliases]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  function openEditor(row?: Definition, saved?: Catalog) {
    setSelected(row);
    setDraft(saved);
    setEditing(true);
    setTab('Catalog');
  }
  async function restore(row: HistoryEntry) {
    if (!token || !catalog) return;
    try {
      openEditor(
        undefined,
        await request<Catalog>('/api/variables/versions/' + row.version + '/restore', {
          token,
          method: 'POST',
          body: { base: catalog.version },
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Restore unavailable.');
    }
  }
  const filter = (
    label: string,
    options: string[],
    value: string,
    change: (value: string) => void,
  ) => (
    <select aria-label={label} value={value} onChange={(event) => change(event.target.value)}>
      <option value="">All {label}</option>
      {[...new Set(options)].map((option) => (
        <option key={option}>{option}</option>
      ))}
    </select>
  );
  return (
    <section className="rv">
      <div className="rvBar">
        <h1>Reports Variables</h1>
        <span>Shared by all projects · v{catalog.version}</span>
        {user?.isAdmin && !editing && (
          <Button appearance="primary" onClick={() => openEditor()}>
            New draft
          </Button>
        )}
      </div>
      <TabList
        selectedValue={tab}
        onTabSelect={(_, data) => {
          setTab(String(data.value));
          setEditing(false);
          setSelected(undefined);
          setMessage('');
          setSource('');
          setSearch('');
          setKind('');
          setUsage('');
        }}
      >
        {['Catalog', 'Custom variables', 'Template check', 'History'].map((label) => (
          <Tab key={label} value={label}>
            {label}
          </Tab>
        ))}
      </TabList>
      {error && <p role="alert">{error} · Displayed data may be stale.</p>}
      <span role="status">{message}</span>
      {tab === 'Template check' ? (
        <ReportPreview
          checking
          token={token}
          version={catalog.version}
          fields={fields}
          key={catalog.version}
        />
      ) : tab === 'History' ? (
        <div className="rvGrid">
          <table>
            <thead>
              <tr>
                {['Version', 'Published', 'Author', 'Reason', 'Action'].map((name) => (
                  <th key={name}>{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {history.map((row) => (
                <tr key={row.version}>
                  <td>
                    v{row.version} {row.active && '· Current'}
                  </td>
                  <td>{row.publishedAt ? new Date(row.publishedAt).toLocaleString() : 'Draft'}</td>
                  <td>{row.author}</td>
                  <td>{row.reason}</td>
                  <td>
                    {user?.isAdmin && !row.active && (
                      <Button
                        onClick={() =>
                          row.publishedAt ? void restore(row) : openEditor(undefined, row)
                        }
                      >
                        {row.publishedAt ? 'Restore as draft' : 'Resume draft'}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rvContent">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="rvBar">
              <Input
                aria-label="Search variables"
                placeholder="Search name, ID or placeholder"
                value={search}
                onChange={(_, d) => setSearch(d.value)}
              />
              {filter(
                'sources',
                fields.map((row) => row.source),
                source,
                setSource,
              )}
              {filter(
                'types',
                fields.map((row) => row.kind),
                kind,
                setKind,
              )}
              {filter('templates', ['LV', 'MV', 'Space'], usage, setUsage)}
              <span>{filtered.length} variables</span>
            </div>
            <div className="rvGrid">
              <table>
                <thead>
                  <tr>
                    {[
                      'Variable',
                      'Word placeholder',
                      'Type',
                      'Unit',
                      'Source',
                      'Used in',
                      'Status',
                      'Actions',
                    ].map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, limit).map((row) => (
                    <tr key={row.id} aria-selected={selected?.id === row.id}>
                      <td>{row.name}</td>
                      <td>
                        <code>{row.token}</code>
                        {row.aliases.map((alias) => (
                          <small key={alias}>{alias}</small>
                        ))}
                      </td>
                      <td>{row.kind}</td>
                      <td>{row.unit || '—'}</td>
                      <td>{row.source}</td>
                      <td>{row.usage || '—'}</td>
                      <td>
                        {row.value !== undefined
                          ? row.source === 'Constant' ? 'Global' : 'Manual'
                          : row.source === 'Document' ? 'Required' : 'Context'}
                      </td>
                      <td>
                        <Button
                          appearance="subtle"
                          icon={<Copy20Regular />}
                          aria-label={'Copy ' + row.token}
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(row.token);
                              setMessage('Copied ' + row.token);
                            } catch {
                              setMessage(
                                'Copy the marker manually from the Word placeholder column.',
                              );
                            }
                          }}
                        />
                        {!editing && (
                          <>
                            <Button appearance="subtle" onClick={() => setSelected(row)}>
                              Preview
                            </Button>
                            {user?.isAdmin && (
                              <Button appearance="subtle" onClick={() => openEditor(row)}>
                                Edit
                              </Button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {limit < filtered.length && (
                <Button onClick={() => setLimit((n) => n + 25)}>Show more variables</Button>
              )}
              {!filtered.length && <p>No matching variables.</p>}
            </div>
          </div>
          {editing && user?.isAdmin ? (
            <CatalogEditor
              catalog={catalog}
              initial={draft}
              selected={selected}
              fields={fields}
              token={token}
              onClose={() => {
                setEditing(false);
                setSelected(undefined);
              }}
              onPublish={() => {
                setRefresh((n) => n + 1);
                setEditing(false);
                setSelected(undefined);
                setMessage('Published to all projects.');
              }}
            />
          ) : (
            selected && (
              <div>
                <Button onClick={() => setSelected(undefined)}>Close preview</Button>
                <ReportPreview
                  key={catalog.version}
                  selected={fields.find((row) => row.id === selected.id)}
                  token={token}
                  version={catalog.version}
                  fields={fields}
                />
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
}
