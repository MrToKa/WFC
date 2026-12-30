import { useEffect, useState } from 'react';
import { Button, Caption1, Select, Spinner } from '@fluentui/react-components';
import { Link, useLocation } from 'react-router-dom';
import { fetchCableProgress } from '@/api/progress';
import {
  cableFilters,
  cableGroups,
  cableStages,
  progressQuery,
  remainingFilters,
  reviewFilters,
  type CableFilter,
  type CableGroup,
  type CableProgressReport,
  type CableStage,
  type ProgressQuery,
} from '../../../shared/progressReport';
import { useProgressStyles } from './progressStyles';
import { useProgressParams } from './progressParams';

const stages: Record<CableStage, string> = {
  pulled: 'Pulled',
  connectedFrom: 'Connected FROM',
  connectedTo: 'Connected TO',
  bothEnds: 'Both ends connected',
  tested: 'Tested',
};
const labels: Record<CableFilter, string> = {
  onHold: 'Confirmed on hold',
  onlyFrom: 'Only FROM',
  onlyTo: 'Only TO',
  neither: 'Neither end',
  pulledWithoutBoth: 'Pulled without both ends',
  awaitingTest: 'Both ends without test',
  testBeforeBothEnds: 'Test before both ends',
  pulledWithoutLength: 'Pulled without length',
  cancellationHint: 'Possible cancellation',
  holdHint: 'On hold flag',
};
type Props = {
  actions?: React.ReactNode;
  projectId: string;
  token: string;
  revision: number;
  date: string;
};

export function CableProgress({ projectId, token, revision, date, actions }: Props) {
  const s = useProgressStyles();
  const { search } = useLocation();
  const { values, select } = useProgressParams('cable');
  const parsed = progressQuery.safeParse({ ...values, asOf: date });
  const query: ProgressQuery = parsed.success ? parsed.data : { asOf: date, page: 1 };
  const { metric, state, group, filter } = query;
  const key = JSON.stringify(query);
  const [result, setResult] = useState<{ key: string; report: CableProgressReport }>();
  const [failed, setFailed] = useState(false);
  const [retry, reload] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setFailed(false);
    fetchCableProgress(projectId, token, query, ctrl.signal)
      .then((report) => {
        if (!ctrl.signal.aborted) setResult({ key, report });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => ctrl.abort();
  }, [projectId, token, key, revision, retry]);

  const report =
    result?.report.projectId === projectId && result.report.query.asOf === date
      ? result.report
      : undefined;
  const list = result?.key === key ? report?.list : undefined;
  const historical = report?.coverage === 'incomplete';
  const choose = (next: CableStage, bucket?: CableGroup) =>
    select({ metric: next, group: bucket, state: 'completed' });
  const close = () => select({});
  const change = (patch: Partial<ProgressQuery>) => select({ ...query, ...patch, page: 1 });

  function quickFilters(keys: readonly CableFilter[]) {
    return (
      <div className={s.actions}>
        {keys.map((k) => (
          <Button
            size="small"
            key={k}
            appearance={filter === k ? 'primary' : 'secondary'}
            onClick={() => select({ filter: k })}
          >
            {labels[k]} · {report?.filters[k].toLocaleString()}
          </Button>
        ))}
      </div>
    );
  }
  return (
    <section aria-label="Cable progress">
      <div className={s.header}>
        <h3 className={s.title}>Cable progress</h3>
        {report && !failed && (
          <Caption1>
            {report.total.cables.toLocaleString()}
            {report.coverage === 'verified'
              ? ' cables in scope on ' + date
              : report.coverage === 'current'
                ? ' cables in current scope'
                : ' cables in provisional scope'}
            {report.verifiedFrom && ' · Verified from ' + report.verifiedFrom}
          </Caption1>
        )}
        {actions}
      </div>
      {failed ? (
        <div role="alert">
          Could not load cable progress.{' '}
          <Button onClick={() => reload((v) => v + 1)}>Retry cables</Button>
        </div>
      ) : !report ? (
        <Spinner size="small" label="Loading cable progress" />
      ) : (
        <>
          {historical && (
            <div className={s.warningBox} role="note">
              Incomplete cable history. Work through {date} uses available records only. Historical
              scope and percentages are unavailable.
            </div>
          )}
          <div className={s.grid}>
            {cableStages.map((k) => {
              const count = report.total[k],
                scope = report.total.cables;
              const fraction = scope ? count / scope : 0;
              return (
                <button
                  type="button"
                  className={s.card}
                  key={k}
                  aria-pressed={metric === k && !group}
                  onClick={() => choose(k)}
                >
                  <span>{stages[k]}</span>
                  <span className={s.count}>
                    <strong className={s.number}>
                      {count.toLocaleString()} / {scope.toLocaleString()}
                    </strong>{' '}
                    <span>
                      {scope && !historical
                        ? fraction.toLocaleString(undefined, {
                            style: 'percent',
                            maximumFractionDigits: 1,
                          })
                        : '—'}
                    </span>
                  </span>
                  {!historical && !!scope && (
                    <span className={s.track} aria-hidden>
                      <span
                        className={s.bar}
                        style={{ display: 'block', width: fraction * 100 + '%' }}
                      />
                    </span>
                  )}
                  <Caption1>
                    {scope
                      ? (scope - count).toLocaleString() + ' remaining'
                      : 'No applicable cables'}
                  </Caption1>
                </button>
              );
            })}
          </div>
          <details className={s.disclosure}>
            <summary>By cable group</summary>
            <div className={s.scroll}>
              <table className={s.table} aria-label="Cable progress by group">
                <thead>
                  <tr>
                    <th>Group</th>
                    {cableStages.map((k) => (
                      <th key={k}>{stages[k]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {cableGroups.map((bucket) => {
                    const counts = report.groups[bucket];
                    return (
                      <tr key={bucket}>
                        <th scope="row">
                          {bucket === 'MV' || bucket === 'LV' ? '↳ ' + bucket : bucket}
                        </th>
                        {cableStages.map((k) => (
                          <td key={k}>
                            {counts.cables ? (
                              <Button
                                appearance="transparent"
                                size="small"
                                aria-label={bucket + ' · ' + stages[k]}
                                onClick={() => choose(k, bucket)}
                              >
                                {counts[k].toLocaleString()} / {counts.cables.toLocaleString()}
                              </Button>
                            ) : (
                              '—'
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
          <details className={s.disclosure}>
            <summary>Work remaining</summary>
            {quickFilters(remainingFilters)}
          </details>
          <details className={s.disclosure}>
            <summary>To clarify</summary>
            <p className={s.note}>Route and remark flags alone do not change reporting scope.</p>
            {quickFilters(reviewFilters)}
          </details>
          {(metric || filter) && (
            <section className={s.section} aria-label="Cable progress details">
              <div className={s.header}>
                <h4 className={s.title}>
                  {metric ? stages[metric] : filter && labels[filter]}
                  {list && ' (' + list.count.toLocaleString() + ')'}
                </h4>
                <Caption1>{date}</Caption1>
                <Button size="small" onClick={close}>
                  Close cable details
                </Button>
              </div>
              <div className={s.actions}>
                {metric && (
                  <div className={s.pills}>
                    {(['completed', 'remaining'] as const).map((value) => (
                      <Button
                        size="small"
                        key={value}
                        aria-pressed={state === value}
                        appearance={state === value ? 'primary' : 'secondary'}
                        onClick={() => change({ state: value })}
                      >
                        {value === 'completed' ? 'Completed' : 'Remaining'}
                      </Button>
                    ))}
                  </div>
                )}
                <Select
                  size="small"
                  aria-label="Cable group"
                  value={group ?? ''}
                  onChange={(_, d) =>
                    change({ group: (d.value || undefined) as CableGroup | undefined })
                  }
                >
                  <option value="">All groups</option>
                  {cableGroups.map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </Select>
                <Select
                  size="small"
                  aria-label="Cable work filter"
                  value={filter ?? ''}
                  onChange={(_, d) =>
                    change({ filter: (d.value || undefined) as CableFilter | undefined })
                  }
                >
                  {metric && <option value="">All cables</option>}
                  {cableFilters.map((k) => (
                    <option key={k} value={k}>
                      {labels[k]}
                    </option>
                  ))}
                </Select>
              </div>
              {!list ? (
                <Spinner size="small" label="Loading cable details" />
              ) : !list.count ? (
                <p>No matching cables.</p>
              ) : (
                <>
                  <div className={s.scroll}>
                    <table className={s.table} aria-label="Cable installation dates">
                      <thead>
                        <tr>
                          {[
                            'No.',
                            'Tag',
                            'Rev.',
                            'Group',
                            'MTO',
                            'FROM',
                            'TO',
                            'Pulled',
                            'Connected FROM',
                            'Connected TO',
                            'Tested',
                          ].map((h) => (
                            <th key={h}>{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {list.rows.map((row) => (
                          <tr key={row.id}>
                            <td>{row.number}</td>
                            <th scope="row">
                              {row.archived ? (
                                <span>{row.tag || 'Cable #' + row.number} · Archived</span>
                              ) : (
                                <Link
                                  className={s.link}
                                  to={'/projects/' + projectId + '/cables/' + row.id}
                                  state={{ progressSearch: search }}
                                  title="Open current cable details"
                                >
                                  {row.tag || 'Cable #' + row.number}
                                </Link>
                              )}
                              {row.onHold && <span> · On hold</span>}
                            </th>
                            <td>{row.revision || '—'}</td>
                            <td>{row.group}</td>
                            <td>{row.mto ?? '—'}</td>
                            <td>{row.fromLocation || '—'}</td>
                            <td>{row.toLocation || '—'}</td>
                            <td>{row.dates.pulled ?? '—'}</td>
                            <td>{row.dates.connectedFrom ?? '—'}</td>
                            <td>{row.dates.connectedTo ?? '—'}</td>
                            <td>{row.dates.tested ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {list.pages > 1 && (
                    <div className={s.line}>
                      <Button
                        size="small"
                        disabled={list.page <= 1}
                        onClick={() => select({ ...query, page: list.page - 1 })}
                      >
                        Previous
                      </Button>
                      {list.page} / {list.pages}
                      <Button
                        size="small"
                        disabled={list.page >= list.pages}
                        onClick={() => select({ ...query, page: list.page + 1 })}
                      >
                        Next
                      </Button>
                    </div>
                  )}
                </>
              )}
            </section>
          )}
        </>
      )}
    </section>
  );
}
