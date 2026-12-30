import { equipmentNames as names } from '../../../../shared/progressPreview';
import { useState } from 'react';
import { Button, Caption1, Select, mergeClasses } from '@fluentui/react-components';
import { Link, useLocation } from 'react-router-dom';
import { dashboardStates } from '../../../../shared/equipmentDashboard';
import {
  equipmentMeasures,
  type EquipmentMeasure,
  type EquipmentReport,
  type EquipmentReportDetails,
} from '../../../../shared/equipmentReport';
import type { Segment } from '../../../../shared/reportPeriod';
import { categoryLabels } from '../../Equipment/fields';
import { useReportStyles } from './reportStyles';

const segments = {
  opening: 'Opening',
  work: 'Work',
  changes: 'Changes',
  closing: 'Closing',
  remaining: 'Remaining',
  issues: 'To clarify',
};
type Inspect = (
  segment: Segment,
  metric?: EquipmentMeasure,
  bucket?: string,
  state?: string,
) => void;
type Props = { report: EquipmentReport; inspect: Inspect };
const signed = (n: number) => (n > 0 ? '+' : '') + n.toLocaleString();

function Count({ value, label, open }: { value: number; label: string; open: () => void }) {
  const s = useReportStyles();
  return value ? (
    <button type="button" className={s.value} aria-label={label + ' ' + value} onClick={open}>
      {value.toLocaleString()}
    </button>
  ) : (
    <>0</>
  );
}
export function EquipmentSummary({ report, inspect }: Props) {
  const s = useReportStyles();
  const t = report.totals;
  return (
    <section className={s.card} aria-label="Equipment summary">
      <div className={s.caption}>
        <h3 className={s.titleSmall}>Summary</h3>
        <span className={s.note}>Opening on {report.period.opening}</span>
        <Button size="small" onClick={() => inspect('changes')}>
          Changes · {t.changeCount}
        </Button>
        <Button size="small" onClick={() => inspect('issues')}>
          To clarify · {t.closing.clarify.total}
        </Button>
      </div>
      <div className={s.scroll}>
        <table className={s.table} aria-label="Equipment period summary">
          <thead>
            <tr>
              {[
                'Measure',
                'Opening',
                'Work',
                'Changes',
                'Closing',
                'Scope',
                'Remaining',
                'Complete',
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {equipmentMeasures.map((k) => {
              const end = t.closing[k];
              const delta = t.changes[k],
                scope = t.scopeChanges[k];
              function balance(segment: 'opening' | 'closing') {
                const n = t[segment][k];
                return n.total ? (
                  <button
                    className={s.value}
                    type="button"
                    aria-label={
                      segments[segment] + ' ' + names[k] + ' ' + n.done + ' of ' + n.total
                    }
                    onClick={() => inspect(segment, k)}
                  >
                    {n.done.toLocaleString()} / {n.total.toLocaleString()}
                  </button>
                ) : (
                  <>—</>
                );
              }
              return (
                <tr key={k}>
                  <th scope="row">{names[k]}</th>
                  <td>{balance('opening')}</td>
                  <td data-work="">
                    <Count
                      value={t.work[k]}
                      label={'Work ' + names[k]}
                      open={() => inspect('work', k)}
                    />
                  </td>
                  <td>
                    {delta || scope ? (
                      <button
                        className={s.value}
                        type="button"
                        aria-label={'Changes ' + names[k]}
                        onClick={() => inspect('changes', k)}
                      >
                        {signed(delta)} / {signed(scope)}
                      </button>
                    ) : (
                      '0 / 0'
                    )}
                  </td>
                  <td>{balance('closing')}</td>
                  <td>{end.total.toLocaleString()}</td>
                  <td>
                    <Count
                      label={'Remaining ' + names[k]}
                      value={end.total - end.done}
                      open={() => inspect('remaining', k)}
                    />
                    {end.partial > 0 && (
                      <div>
                        Partial{' '}
                        <Count
                          label={'Partial ' + names[k]}
                          value={end.partial}
                          open={() => inspect('closing', k, undefined, 'Partial')}
                        />
                      </div>
                    )}
                  </td>
                  <td>
                    {report.coverage.closing && end.total
                      ? (end.done / end.total).toLocaleString(undefined, {
                          style: 'percent',
                          maximumFractionDigits: 1,
                        })
                      : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className={s.caption}>
        <Caption1 className={s.note}>
          Opening, changes and closing show completed / in scope. Partial units are included in
          remaining. Member installations and physical points count individual operations.
        </Caption1>
      </div>
    </section>
  );
}

export function EquipmentBreakdown({ report, inspect }: Props) {
  const s = useReportStyles();
  const [basis, setBasis] = useState<'work' | 'closing'>('work');
  return (
    <section className={s.card}>
      <div className={s.caption}>
        <h3 className={s.titleSmall}>
          {basis === 'work' ? 'Work' : 'Closing balances'} by {report.period.groupBy}
        </h3>
        <Select
          size="small"
          aria-label="Breakdown measure"
          value={basis}
          onChange={(_, d) => setBasis(d.value === 'work' ? 'work' : 'closing')}
        >
          <option value="work">Work in period</option>
          <option value="closing">Closing balances</option>
        </Select>
        <Button size="small" onClick={() => inspect('work')}>
          All operations
        </Button>
      </div>
      <div className={s.scroll}>
        <table className={s.table} aria-label="Equipment breakdown">
          <thead>
            <tr>
              <th>Period</th>
              {equipmentMeasures.map((k) => (
                <th key={k}>{names[k]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.breakdown.map((b) => (
              <tr key={b.from}>
                <th scope="row">
                  {b.from}
                  {b.from !== b.to ? ' – ' + b.to : ''}
                </th>
                {equipmentMeasures.map((k) => {
                  const end = b.closing[k];
                  return (
                    <td key={k}>
                      {basis === 'work' ? (
                        <Count
                          label={b.from + ' ' + names[k]}
                          value={b.work[k]}
                          open={() => inspect('work', k, b.from)}
                        />
                      ) : end.total ? (
                        <button
                          className={s.value}
                          type="button"
                          aria-label={'Closing ' + b.to + ' ' + names[k]}
                          onClick={() => inspect('closing', k, b.from)}
                        >
                          {end.done.toLocaleString()} / {end.total.toLocaleString()}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function EquipmentDetails({
  details,
  page,
  filterState,
}: {
  details: EquipmentReportDetails;
  page: (n: number) => void;
  filterState: (state?: string) => void;
}) {
  const { search } = useLocation();
  const s = useReportStyles();
  const { query: q } = details;
  return (
    <>
      <div className={s.caption}>
        <h3 className={s.titleSmall}>
          {segments[q.segment]}
          {q.metric ? ' · ' + names[q.metric] : ''}
          {q.bucket ? ' · ' + q.bucket : ''} ({details.count})
        </h3>
        {['opening', 'closing', 'remaining'].includes(q.segment) && (
          <Select
            aria-label="Completion state"
            value={q.state ?? ''}
            onChange={(_, d) => filterState(d.value || undefined)}
          >
            <option value="">All states</option>
            {dashboardStates
              .filter((state) => q.segment !== 'remaining' || state !== 'Complete')
              .map((state) => (
                <option key={state}>{state}</option>
              ))}
          </Select>
        )}
        {details.pages > 1 && (
          <>
            <Button size="small" disabled={q.page <= 1} onClick={() => page(q.page - 1)}>
              Previous page
            </Button>
            {q.page} / {details.pages}
            <Button
              size="small"
              disabled={q.page >= details.pages}
              onClick={() => page(q.page + 1)}
            >
              Next page
            </Button>
          </>
        )}
      </div>
      {!details.rows.length ? (
        <div className={s.caption}>No matching rows.</div>
      ) : (
        <div className={s.scroll}>
          <table className={mergeClasses(s.table, s.detail)} aria-label="Equipment report details">
            <thead>
              <tr>
                {[
                  'Day',
                  'Measure',
                  'Unit',
                  'State',
                  ...(q.segment === 'changes' ? ['Change', 'Effect'] : []),
                  'Member · installer · date',
                  'Process points',
                  'In closing scope',
                ].map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {details.rows.map((r, i) => (
                <tr key={i}>
                  <td>{r.day}</td>
                  <td>{names[r.metric]}</td>
                  <th scope="row">
                    {r.assemblyCode ? 'Assembly ' + r.assemblyCode : r.members[0].tag}
                    <div className={s.note}>{categoryLabels[r.members[0].category]}</div>
                  </th>
                  <td>
                    {r.metric === 'clarify' ? (
                      r.members[0].reasons.join(' · ')
                    ) : (
                      <>
                        {r.state} · {r.work.done}/{r.work.total}
                        <div>{r.date}</div>
                      </>
                    )}
                  </td>
                  {r.change && (
                    <>
                      <td className={s.reason}>{r.change.reason}</td>
                      <td>
                        {signed(r.change.done)} / {signed(r.change.total)}
                      </td>
                    </>
                  )}
                  <td>
                    {r.members.map((m) => (
                      <div key={m.id}>
                        <Link
                          className={s.value}
                          to={'/projects/' + details.projectId + '/equipment/' + m.id}
                          state={{ progressSearch: search }}
                        >
                          {m.tag} · {m.orderNo}
                          {m.element ? ' · ' + m.element : ''}
                        </Link>
                        {' · '}
                        {m.installedBy} · {m.installedDate ?? 'Pending'}
                      </div>
                    ))}
                  </td>
                  <td>
                    {r.members.flatMap((m) =>
                      m.points.map((p) => (
                        <div key={m.id + ':' + p.id}>
                          {r.members.length > 1 ? m.tag + ' · ' : ''}
                          {p.code} {p.tag} · {p.installedBy} · {p.installedDate ?? 'Pending'}
                        </div>
                      )),
                    )}
                  </td>
                  <td>{r.inClosingScope ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
