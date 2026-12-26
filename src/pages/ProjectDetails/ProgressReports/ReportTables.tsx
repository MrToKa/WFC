import { useState } from 'react';
import { Button, Caption1, mergeClasses, Select } from '@fluentui/react-components';
import { Link, useLocation } from 'react-router-dom';
import {
  metrics,
  type CableReport,
  type CableReportDetails,
  type Metric,
  type Segment,
} from '../../../../shared/cableReport';
import { useReportStyles } from './reportStyles';

const names: Record<Metric, string> = {
  cables: 'Cable scope',
  pulled: 'Pulled',
  pulledMetres: 'Pulled length (m)',
  missingLengths: 'Pulls without length',
  connectedFrom: 'Connected FROM',
  connectedTo: 'Connected TO',
  terminatedEnds: 'Terminated ends',
  bothEnds: 'Both ends connected',
  tested: 'Tested',
};
const segments: Record<Segment, string> = {
  opening: 'Opening',
  work: 'Work',
  changes: 'Changes',
  closing: 'Closing',
  remaining: 'Remaining',
  issues: 'To clarify',
};
export type Inspect = (segment: Segment, metric?: Metric, bucket?: string) => void;
const format = (n: number | null) => (n === null ? 'No data' : n.toLocaleString());
const signed = (n: number) => (n > 0 ? '+' : '') + format(n);
function Value({
  value,
  segment,
  metric,
  bucket,
  inspect,
}: {
  value: number | null;
  segment: Segment;
  metric?: Metric;
  bucket?: string;
  inspect: Inspect;
}) {
  const s = useReportStyles();
  const text = segment === 'changes' && value !== null ? signed(value) : format(value);
  return value === 0 ? (
    <span>0</span>
  ) : (
    <button
      className={s.value}
      type="button"
      aria-label={[segments[segment], metric && names[metric], bucket, text]
        .filter(Boolean)
        .join(' ')}
      onClick={() => inspect(segment, metric, bucket)}
    >
      {text}
    </button>
  );
}
type Props = { report: CableReport; inspect: Inspect };
export function Summary({ report, inspect }: Props) {
  const s = useReportStyles();
  const { totals: t } = report;
  return (
    <section className={s.card} aria-label="Summary">
      <div className={s.caption}>
        <h3 className={s.titleSmall}>Summary</h3>
        <span className={s.note}>Opening on {report.period.opening}</span>
        <span>
          {format(t.added)} added · {format(t.removed)} removed
        </span>
        <Button size="small" onClick={() => inspect('changes')}>
          Changes · {t.changeCount}
        </Button>
        <Button size="small" onClick={() => inspect('issues')}>
          To clarify · {t.issueCount}
        </Button>
      </div>
      <div className={s.scroll}>
        <table className={s.table} aria-label="Cable period summary">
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
            {metrics.map((k) => {
              const completion = t.completion[k];
              return (
                <tr key={k}>
                  <th scope="row">{names[k]}</th>
                  <td>
                    <Value value={t.opening[k]} metric={k} segment="opening" inspect={inspect} />
                  </td>
                  <td data-work="">
                    {k === 'cables' ? (
                      '—'
                    ) : (
                      <Value value={t.work[k]} metric={k} segment="work" inspect={inspect} />
                    )}
                  </td>
                  <td>
                    <Value value={t.changes[k]} metric={k} segment="changes" inspect={inspect} />
                  </td>
                  <td>
                    <Value value={t.closing[k]} metric={k} segment="closing" inspect={inspect} />
                  </td>
                  <td>{completion ? format(completion.scope) : '—'}</td>
                  <td>
                    {completion ? (
                      <Value
                        value={completion.remaining}
                        metric={k}
                        segment="remaining"
                        inspect={inspect}
                      />
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    {completion && completion.fraction !== null
                      ? completion.fraction.toLocaleString(undefined, {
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
          {!t.closing.cables ? 'No applicable cables at closing. ' : ''}Both ends marks the second
          connection. Terminated ends counts each side separately.
        </Caption1>
      </div>
    </section>
  );
}
export function Breakdown({ report, inspect }: Props) {
  const s = useReportStyles();
  const [basis, setBasis] = useState<'work' | 'closing'>('work');
  const keys = [
    'pulled',
    'pulledMetres',
    'missingLengths',
    'connectedFrom',
    'connectedTo',
    'terminatedEnds',
    'bothEnds',
    'tested',
  ] as const;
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
        <table className={s.table} aria-label={'Cable ' + basis + ' breakdown'}>
          <thead>
            <tr>
              <th>Period</th>
              {[
                'Pulled',
                'Metres',
                'Missing m',
                'FROM',
                'TO',
                'Ends',
                'Both ends',
                'Tested',
                'Δ scope',
                'Closing scope',
              ].map((k) => (
                <th key={k}>{k}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.breakdown.map((b) => (
              <tr
                key={b.from}
                data-muted={
                  basis === 'work' &&
                  !b.work.pulled &&
                  !b.work.terminatedEnds &&
                  !b.work.tested &&
                  !b.changes.cables
                    ? ''
                    : undefined
                }
              >
                <th scope="row">
                  {b.from}
                  {b.from !== b.to ? ' – ' + b.to : ''}
                </th>
                {keys.map((k) => (
                  <td key={k}>
                    <Value
                      value={b[basis][k]}
                      metric={k}
                      segment={basis}
                      inspect={inspect}
                      bucket={b.from}
                    />
                  </td>
                ))}
                <td>
                  <Value
                    value={b.changes.cables}
                    metric="cables"
                    segment="changes"
                    inspect={inspect}
                    bucket={b.from}
                  />
                </td>
                <td>
                  <Value
                    value={b.closing.cables}
                    metric="cables"
                    segment="closing"
                    inspect={inspect}
                    bucket={b.from}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
export function DetailTable({
  details,
  page,
}: {
  details: CableReportDetails;
  page: (n: number) => void;
}) {
  const s = useReportStyles();
  const { search } = useLocation();
  const { query: q } = details;
  return (
    <>
      <div className={s.caption}>
        <h3 className={s.titleSmall}>
          {segments[q.segment]}
          {q.metric ? ' · ' + names[q.metric] : ''}
          {q.bucket ? ' · ' + q.bucket : ''} ({format(details.count)})
        </h3>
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
          <table className={mergeClasses(s.table, s.detail)} aria-label="Cable report details">
            <thead>
              <tr>
                {[
                  'Day',
                  'No.',
                  'Tag',
                  'Item',
                  'Qty',
                  ...(q.segment === 'changes' || q.segment === 'issues' ? ['Reason'] : []),
                  'MTO',
                  'Type',
                  'In closing scope',
                  'FROM → TO',
                  'Pulled',
                  'Length (m)',
                  'FROM date',
                  'TO date',
                  'Tested',
                ].map((k) => (
                  <th key={k}>{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {details.rows.map((r, i) => {
                const tag = r.tag || 'Cable #' + r.number;
                return (
                  <tr key={i}>
                    <td>{r.day}</td>
                    <td>{r.number}</td>
                    <th scope="row">
                      {r.archived ? (
                        tag + ' · Archived'
                      ) : (
                        <Link
                          className={s.value}
                          to={'/projects/' + details.projectId + '/cables/' + r.id}
                          state={{ progressSearch: search }}
                        >
                          {tag}
                        </Link>
                      )}
                    </th>
                    <td>
                      {Object.hasOwn(names, r.operation)
                        ? names[r.operation as Metric]
                        : r.operation}
                    </td>
                    <td>
                      {q.segment === 'changes' && r.quantity !== null
                        ? signed(r.quantity)
                        : format(r.quantity)}
                    </td>
                    {(q.segment === 'changes' || q.segment === 'issues') && (
                      <td className={s.reason}>{r.reason ?? '—'}</td>
                    )}
                    <td>{r.mto ?? 'Unclassified'}</td>
                    <td>{r.typeName ?? '—'}</td>
                    <td>{r.inClosingScope ? 'Yes' : 'No'}</td>
                    <td>
                      {r.fromLocation ?? '—'} → {r.toLocation ?? '—'}
                    </td>
                    <td>{r.dates.pulled ?? '—'}</td>
                    <td>{r.installLength ?? '—'}</td>
                    <td>{r.dates.connectedFrom ?? '—'}</td>
                    <td>{r.dates.connectedTo ?? '—'}</td>
                    <td>{r.dates.tested ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
