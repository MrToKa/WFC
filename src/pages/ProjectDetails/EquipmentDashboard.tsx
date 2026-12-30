import { useEffect, useState } from 'react';
import {
  Button,
  Caption1,
  Field,
  Input,
  Select,
  Spinner,
  tokens,
} from '@fluentui/react-components';
import { Link } from 'react-router-dom';
import { request } from '@/api/http';
import { equipmentCategories, type EquipmentCategory } from '../../../shared/equipment';
import {
  dashboardQuery,
  dashboardMetrics,
  dashboardStates,
  type DashboardMetric,
  type DashboardQuery,
  type DashboardRow,
  type EquipmentDashboard as Report,
  type ProgressCount,
} from '../../../shared/equipmentDashboard';
import { useProgressStyles as useStyles } from './progressStyles';
import { useProgressParams } from './progressParams';
import { categoryLabels } from '../Equipment/fields';

const labels: Record<DashboardMetric, string> = {
  installation: 'Installation',
  process: 'Process connections',
  points: 'Our process points',
  physical: 'Physical points',
  clarify: 'To clarify',
};
const descriptions: Record<DashboardMetric, string> = {
  installation: 'Units with all our installations complete',
  process: 'Units with all our process points complete',
  points: 'Individual points assigned to us',
  physical: 'All required points, including work by others',
  clarify: 'Unknown point counts or conflicting dates',
};
function ratio({ done, total }: ProgressCount) {
  return done.toLocaleString() + ' / ' + total.toLocaleString();
}
function detailLabel(row: DashboardRow, metric: DashboardMetric) {
  return metric === 'clarify'
    ? ''
    : row.state +
        ' · ' +
        ratio(row.work) +
        (metric === 'installation' ? ' elements' : ' points') +
        (row.date ? ' · ' + row.date : '');
}
function Result({
  row,
  metric,
  project,
}: {
  row: DashboardRow;
  metric: DashboardMetric;
  project: string;
}) {
  const s = useStyles();
  const singlePoint = metric === 'physical' || metric === 'points';
  const content = row.members.map((item) => (
    <div key={item.id}>
      <div className={s.line}>
        <Link className={s.link} to={'/projects/' + project + '/equipment/' + item.id}>
          {categoryLabels[item.category]} #{item.number} · {item.tag} · {item.orderNo}{' '}
          {item.element}
        </Link>
        {singlePoint && row.assemblyCode && <span>Assembly {row.assemblyCode}</span>}
        <span>Supplied by {item.supplierName}</span>
        <span>
          Installation · {item.installedBy} · {item.installedDate ?? 'Pending'}
        </span>
      </div>
      {item.points.map((p) => (
        <div key={p.id} className={s.line}>
          <strong>
            {p.code} {p.tag}
          </strong>
          <span>
            {p.installedBy} · {p.installedDate ?? 'Pending'}
          </span>
        </div>
      ))}
      {item.reasons.map((r) => (
        <div key={r} className={s.warning}>
          {r}
        </div>
      ))}
    </div>
  ));
  return (
    <div className={s.row}>
      {row.assemblyId && !singlePoint && metric !== 'clarify' ? (
        <details>
          <summary>
            Assembly {row.assemblyCode} · {detailLabel(row, metric)}
          </summary>
          {content}
        </details>
      ) : (
        <>
          {metric !== 'clarify' && !singlePoint && <strong>{detailLabel(row, metric)}</strong>}
          {content}
        </>
      )}
    </div>
  );
}
type Selection = Pick<DashboardQuery, 'metric' | 'category' | 'state' | 'page'>;

export function EquipmentDashboard({
  projectId,
  token,
  revision,
  date: sharedDate,
  actions,
}: {
  actions?: React.ReactNode;
  date?: string;
  projectId: string;
  token: string;
  revision: number;
}) {
  const s = useStyles();
  const { values, select } = useProgressParams('equipment');
  const localToday = () => new Date().toLocaleDateString('sv-SE');
  const [localDate, setLocalDate] = useState(localToday);
  const date = sharedDate ?? localDate;
  function changeDay(value: string) {
    setLocalDate(value || localToday());
    select({ ...values, page: 1 });
  }
  const parsed = dashboardQuery.safeParse({ ...values, asOf: date });
  const selection: Selection = parsed.success ? parsed.data : { page: 1 };
  const { metric, category, state, page } = selection;
  const [result, setResult] = useState<{ key: string; report: Report }>();
  const [failed, setFailed] = useState(false);
  const [retry, reload] = useState(0);
  const params = new URLSearchParams({ asOf: date, page: String(page) });
  if (metric) params.set('metric', metric);
  if (category) params.set('category', category);
  if (state) params.set('state', state);
  const key = '/api/projects/' + projectId + '/equipment/progress?' + params;
  useEffect(() => {
    const ctrl = new AbortController();
    setFailed(false);
    request<Report>(key, { token, signal: ctrl.signal })
      .then((report) => {
        if (report.projectId !== projectId || report.asOf !== date)
          throw Error('Mismatched report');
        if (!ctrl.signal.aborted) setResult({ key, report });
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => ctrl.abort();
  }, [key, token, projectId, date, revision, retry]);
  const report =
    result?.report.projectId === projectId && result.report.asOf === date
      ? result.report
      : undefined;
  const list = result?.key === key ? report?.list : undefined;
  const choose = (next: DashboardMetric, tab?: EquipmentCategory) =>
    select(
      metric === next && category === tab ? { page: 1 } : { metric: next, category: tab, page: 1 },
    );
  return (
    <section aria-label="Equipment progress">
      <div className={s.header}>
        <h3 className={s.title}>Equipment progress</h3>
        {report && !failed && (
          <Caption1>
            {report.total.installation.total.toLocaleString()} installation units in scope
          </Caption1>
        )}
        {actions}
        {!sharedDate && (
          <>
            <Field label="As of" orientation="horizontal">
              <Input
                type="date"
                size="small"
                value={date}
                onChange={(_, d) => changeDay(d.value)}
              />
            </Field>
            <Button size="small" onClick={() => changeDay('')}>
              Today
            </Button>
          </>
        )}
      </div>
      {failed ? (
        <div role="alert">
          Could not load equipment progress.{' '}
          <Button onClick={() => reload((v) => v + 1)}>Retry</Button>
        </div>
      ) : !report ? (
        <Spinner size="small" label="Loading equipment progress" />
      ) : (
        <>
          <div className={s.grid}>
            {dashboardMetrics.map((m) => {
              const count = report.total[m],
                percent = count.total ? count.done / count.total : 0;
              const display = percent.toLocaleString(undefined, {
                style: 'percent',
                maximumFractionDigits: 1,
              });
              return (
                <button
                  type="button"
                  className={s.card}
                  key={m}
                  aria-pressed={metric === m && !category}
                  onClick={() => choose(m)}
                >
                  <span>{labels[m]}</span>
                  {m === 'clarify' ? (
                    <>
                      <strong
                        className={count.total ? s.warning : s.number}
                        style={{ fontSize: tokens.fontSizeBase500 }}
                      >
                        {count.total.toLocaleString()}
                      </strong>
                      <Caption1>{descriptions[m]}</Caption1>
                    </>
                  ) : count.total ? (
                    <>
                      <span className={s.count}>
                        <strong className={s.number}>{ratio(count)}</strong> <span>{display}</span>
                      </span>
                      <span className={s.track} aria-hidden>
                        <span
                          className={s.bar}
                          style={{ display: 'block', width: percent * 100 + '%' }}
                        />
                      </span>
                      <Caption1>{(count.total - count.done).toLocaleString()} remaining</Caption1>
                    </>
                  ) : (
                    <strong>No applicable items</strong>
                  )}
                </button>
              );
            })}
          </div>
          <details className={s.disclosure}>
            <summary>By category</summary>
            <p className={s.note}>
              Installation and process connections count each assembly once for our work. Physical
              points include all installers.
            </p>
            <div className={s.scroll}>
              <table className={s.table} aria-label="Equipment progress by category">
                <thead>
                  <tr>
                    <th>Category</th>
                    {dashboardMetrics.map((m) => (
                      <th key={m}>{labels[m]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {equipmentCategories.map((tab) => (
                    <tr key={tab}>
                      <th scope="row">{categoryLabels[tab]}</th>
                      {dashboardMetrics.map((m) => {
                        const count = report.categories[tab][m];
                        return (
                          <td key={m}>
                            {count.total || m === 'clarify' ? (
                              <Button
                                size="small"
                                appearance="transparent"
                                aria-label={categoryLabels[tab] + ' · ' + labels[m]}
                                onClick={() => choose(m, tab)}
                              >
                                {m === 'clarify' ? count.total : ratio(count)}
                              </Button>
                            ) : (
                              <span aria-label="No applicable items">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          <details className={s.disclosure}>
            <summary>Work remaining</summary>
            <div className={s.actions}>
              {dashboardMetrics
                .filter((m) => m !== 'clarify')
                .map((m) => {
                  const { total, done } = report.total[m];
                  return (
                    <Button
                      key={m}
                      size="small"
                      appearance={metric === m && state === 'Remaining' ? 'primary' : 'secondary'}
                      onClick={() => select({ metric: m, state: 'Remaining' })}
                    >
                      {labels[m]} · {(total - done).toLocaleString()}
                    </Button>
                  );
                })}
            </div>
          </details>
          <details className={s.disclosure}>
            <summary>To clarify</summary>
            <p className={s.note}>{descriptions.clarify}</p>
            <div className={s.actions}>
              <Button
                size="small"
                appearance={metric === 'clarify' && !category ? 'primary' : 'secondary'}
                onClick={() => select({ metric: 'clarify' })}
              >
                All categories · {report.total.clarify.total.toLocaleString()}
              </Button>
              {equipmentCategories
                .filter((tab) => report.categories[tab].clarify.total > 0)
                .map((tab) => (
                  <Button
                    key={tab}
                    size="small"
                    appearance={metric === 'clarify' && category === tab ? 'primary' : 'secondary'}
                    onClick={() => select({ metric: 'clarify', category: tab })}
                  >
                    {categoryLabels[tab]} · {report.categories[tab].clarify.total.toLocaleString()}
                  </Button>
                ))}
            </div>
          </details>
          {metric && (
            <section className={s.section} aria-label="Progress details">
              <div className={s.header}>
                <h4 className={s.title}>
                  {labels[metric]}
                  {category ? ' · ' + categoryLabels[category] : ''}
                  {list ? ' (' + list.count + ')' : ''}
                </h4>
                {metric !== 'clarify' && (
                  <Select
                    size="small"
                    aria-label="Progress status"
                    value={state ?? ''}
                    onChange={(_, d) =>
                      select({
                        ...selection,
                        state: (d.value || undefined) as Selection['state'],
                        page: 1,
                      })
                    }
                  >
                    <option value="">All statuses</option>
                    <option value="Remaining">Remaining</option>
                    {dashboardStates
                      .filter(
                        (v) => v !== 'Partial' || metric === 'installation' || metric === 'process',
                      )
                      .map((v) => (
                        <option key={v}>{v}</option>
                      ))}
                  </Select>
                )}
                <Button size="small" onClick={() => select({ page: 1 })}>
                  Close details
                </Button>
              </div>
              <Caption1>
                {descriptions[metric]} · {date}
              </Caption1>
              {!list ? (
                <Spinner size="small" label="Loading progress details" />
              ) : !list.count ? (
                <p>No matching items.</p>
              ) : (
                <>
                  {list.rows.map((row) => (
                    <Result key={metric + row.id} project={projectId} row={row} metric={metric} />
                  ))}
                  {list.pages > 1 && (
                    <div className={s.line}>
                      <Button
                        disabled={list.page <= 1}
                        onClick={() => select({ ...selection, page: list.page - 1 })}
                      >
                        Previous
                      </Button>
                      {list.page} / {list.pages}
                      <Button
                        disabled={list.page >= list.pages}
                        onClick={() => select({ ...selection, page: list.page + 1 })}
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
