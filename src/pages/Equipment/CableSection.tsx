import { useModelAccess } from './ModelDetails';
import { routingDiagnosticText } from '../../../shared/cableRoutingLabels';
import { useEffect, useState } from 'react';
import { Button, Card, Field, Input, Select, Title3 } from '@fluentui/react-components';
import { editConnection, exportEquipmentCables, readCableSection } from '@/api/equipmentCables';
import { downloadBlob } from '@/pages/Materials/Materials.utils';
import type { CableAction, CableSection as Data } from '../../../shared/equipmentCables';
import { errorMessage } from './fields';
import { EndLink } from './Endpoints';
import { useStyles } from './styles';

export function CableSection({
  project,
  itemId,
  edit,
  canExport,
  compact = false,
}: {
  project: string;
  itemId: string;
  edit?: boolean;
  canExport?: boolean;
  compact?: boolean;
}) {
  const styles = useStyles();
  const canShow = useModelAccess();
  const [data, setData] = useState<Data>();
  const [reload, setReload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [page, setPage] = useState(0);
  const [cableId, setCable] = useState('');
  const [reason, setReason] = useState('');
  const [locationId, setLocation] = useState('');
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const ctrl = new AbortController();
    setData(undefined);
    readCableSection(project, itemId, ctrl.signal)
      .then((result) => {
        if (!ctrl.signal.aborted) setData(result);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(errorMessage(e));
      });
    return () => ctrl.abort();
  }, [project, itemId, reload]);
  const refresh = () => {
    setReload((n) => n + 1);
    setPage(0);
  };
  async function run(action?: CableAction) {
    setBusy(true);
    setError('');
    try {
      if (action) {
        await editConnection(project, action);
        refresh();
        setCable('');
        setReason('');
        setLocation('');
      } else
        downloadBlob((await exportEquipmentCables(project, itemId)).blob, 'Equipment-cables.xlsx');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const rows =
    data?.rows.filter((c) =>
      [
        c.tag,
        c.cableId,
        c.typeName,
        c.From.text,
        c.To.text,
        c.relation,
        c.reason,
        c.routing,
        c.status,
      ]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    ) ?? [];
  const linked = new Set(data?.rows.map((r) => r.id));
  const path = '/projects/' + project + '/cables/';
  const size = 20;
  return (
    <Card>
      <div className={styles.between}>
        <Title3 as="h2">Cables &amp; Routes {data && '(' + data.rows.length + ')'}</Title3>
        {!compact && (
          <div className={styles.row}>
            <Button
              size="small"
              onClick={() => {
                setError('');
                refresh();
              }}
            >
              Refresh cables
            </Button>
            {canExport && (
              <Button disabled={busy || !data?.rows.length} onClick={() => run()}>
                Export cables
              </Button>
            )}
          </div>
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      {!data && !error && <div role="status">Loading cables…</div>}
      {data && (
        <>
          {!data.rows.length && <div>No linked cables.</div>}
          {compact ? (
            data.rows.slice(0, 5).map((c) => (
              <a key={c.id} href={path + c.id}>
                #{c.cableId} · {c.tag} · {c.relation}
              </a>
            ))
          ) : (
            <>
              {data.rows.length > 0 && (
                <>
                  <Input
                    aria-label="Filter linked cables"
                    placeholder="Filter linked cables"
                    value={filter}
                    onChange={(_, d) => {
                      setFilter(d.value);
                      setPage(0);
                    }}
                  />
                  <div className={styles.scroll}>
                    <table className={styles.table} aria-label="Linked cables">
                      <thead>
                        <tr>
                          {[
                            'Cable',
                            'Type',
                            'From',
                            'To',
                            'Relation',
                            'Via / Reason',
                            'Routing',
                            'Design [m]',
                            'Installed [m]',
                          ].map((h) => (
                            <th key={h}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.slice(page * size, (page + 1) * size).map((c) => (
                          <tr key={c.id}>
                            <td>
                              <a href={path + c.id}>
                                #{c.cableId} · {c.tag || 'Cable details'}
                              </a>
                            </td>
                            <td>{c.typeName}</td>
                            {(['From', 'To'] as const).map((end) => (
                              <td key={end}>
                                <EndLink
                                  project={project}
                                  match={c[end]}
                                  text={c[end].text || '—'}
                                />
                                {edit &&
                                  !c[end].confirmed &&
                                  c[end].candidates.some((i) => i.id === itemId) && (
                                    <Button
                                      disabled={busy}
                                      size="small"
                                      onClick={() =>
                                        run({
                                          kind: 'confirm',
                                          itemId,
                                          cableId: c.id,
                                          end,
                                          token: c[end].token,
                                          remove: false,
                                        })
                                      }
                                    >
                                      Confirm {end}
                                    </Button>
                                  )}
                                {edit && c[end].confirmed?.id === itemId && (
                                  <Button
                                    disabled={busy}
                                    size="small"
                                    onClick={() =>
                                      run({
                                        kind: 'confirm',
                                        itemId,
                                        cableId: c.id,
                                        end,
                                        token: c[end].token,
                                        remove: true,
                                      })
                                    }
                                  >
                                    Release {end}
                                  </Button>
                                )}
                              </td>
                            ))}
                            <td>{c.relation}</td>
                            <td>
                              {c.reason || '—'}
                              {edit && c.reason && (
                                <Button
                                  disabled={busy}
                                  size="small"
                                  onClick={() =>
                                    run({
                                      kind: 'related',
                                      itemId,
                                      cableId: c.id,
                                      reason: '',
                                      remove: true,
                                    })
                                  }
                                >
                                  Unlink related
                                </Button>
                              )}
                            </td>
                            <td>
                              {c.routing}
                              {canShow && c.routing?.trim() && (
                                <div>
                                  <a
                                    href={
                                      '/projects/' +
                                      project +
                                      '?tab=locator&equipmentRoute=' +
                                      c.id +
                                      '&equipmentId=' +
                                      itemId
                                    }
                                  >
                                    Show route
                                  </a>
                                </div>
                              )}
                              <div>{c.status}</div>
                              {c.diagnostics.map(routingDiagnosticText).join(' · ')}
                            </td>
                            <td>{c.designLength ?? '—'}</td>
                            <td>{c.installLength ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {!rows.length && <div>No matching cables.</div>}
                  {rows.length > size && (
                    <div className={styles.row}>
                      <Button disabled={!page} onClick={() => setPage(page - 1)}>
                        Previous cables
                      </Button>
                      {page + 1} / {Math.ceil(rows.length / size)}
                      <Button
                        disabled={(page + 1) * size >= rows.length}
                        onClick={() => setPage(page + 1)}
                      >
                        Next cables
                      </Button>
                    </div>
                  )}
                </>
              )}
              {data.locations
                .filter((l) => l.linked)
                .map((l) => (
                  <div key={l.id}>
                    Project location · {l.name}{' '}
                    {edit && (
                      <Button
                        disabled={busy}
                        onClick={() =>
                          run({ kind: 'location', itemId, locationId: l.id, remove: true })
                        }
                      >
                        Unlink location
                      </Button>
                    )}
                  </div>
                ))}
              {edit && (
                <>
                  <details>
                    <summary>Link related cable</summary>
                    <div className={styles.row}>
                      <label>
                        <input
                          type="checkbox"
                          checked={available}
                          onChange={(e) => {
                            setAvailable(e.target.checked);
                            setCable('');
                          }}
                        />
                        Only cables not linked here
                      </label>
                      <Field label="Cable">
                        <Select value={cableId} onChange={(_, d) => setCable(d.value)}>
                          <option value="">Choose cable</option>
                          {data.choices
                            .filter((c) => !available || !linked.has(c.id))
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.label}
                              </option>
                            ))}
                        </Select>
                      </Field>
                      <Field label="Via / Reason">
                        <Input
                          value={reason}
                          maxLength={500}
                          onChange={(_, d) => setReason(d.value)}
                        />
                      </Field>
                      <Button
                        disabled={busy || !reason.trim() || !cableId}
                        onClick={() =>
                          run({ kind: 'related', itemId, cableId, reason, remove: false })
                        }
                      >
                        Save related cable
                      </Button>
                    </div>
                  </details>
                  {data.locations.some((l) => !l.linked) && (
                    <div className={styles.row}>
                      <Field label="Project location">
                        <Select value={locationId} onChange={(_, d) => setLocation(d.value)}>
                          <option value="">Choose location</option>
                          {data.locations
                            .filter((l) => !l.linked)
                            .map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.name}
                              </option>
                            ))}
                        </Select>
                      </Field>
                      <Button
                        disabled={busy || !locationId}
                        onClick={() => run({ kind: 'location', itemId, locationId, remove: false })}
                      >
                        Link location
                      </Button>
                    </div>
                  )}
                </>
              )}
              {data.history.length > 0 && (
                <details>
                  <summary>Link change log</summary>
                  {data.history.map((h, n) => (
                    <p key={n}>
                      {new Date(h.at).toLocaleString()} · {h.actor} · {h.action}
                    </p>
                  ))}
                </details>
              )}
            </>
          )}
        </>
      )}
    </Card>
  );
}
