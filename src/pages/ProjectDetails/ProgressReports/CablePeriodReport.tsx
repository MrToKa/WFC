import { useEffect, useRef, useState } from 'react';
import { Button, Field, Input, Select, Spinner } from '@fluentui/react-components';
import {
  ArrowLeft20Regular,
  ArrowClockwise20Regular,
  ChevronLeft20Regular,
  ChevronRight20Regular,
} from '@fluentui/react-icons';
import { ApiError } from '@/api/http';
import { fetchPeriod } from '@/api/progress';
import { cableGroups } from '../../../../shared/progressReport';
import {
  reportQuery,
  detailsQuery,
  type CableReport,
  type CableReportDetails,
  type ReportQuery,
  type DetailsQuery,
} from '../../../../shared/cableReport';
import { type PeriodInput } from '../../../../shared/reportPeriod';
import { useProgressParams } from '../progressParams';
import { Breakdown, Summary, DetailTable, type Inspect } from './ReportTables';
import { useReportStyles } from './reportStyles';

type Props = { projectId: string; token: string; date: string; today: string };
function useReport<T extends ReportQuery | DetailsQuery>(
  projectId: string,
  token: string,
  query: T | undefined,
  revision: number,
) {
  type Response = T extends DetailsQuery ? CableReportDetails : CableReport;
  const key = JSON.stringify([projectId, query, revision]);
  const [result, setResult] = useState<{ key: string; data?: Response; error?: string }>();
  useEffect(() => {
    if (!query) return;
    const ctrl = new AbortController();
    fetchPeriod(projectId, token, query, ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setResult({ key, data });
      })
      .catch((err) => {
        if (!ctrl.signal.aborted)
          setResult({
            key,
            error: err instanceof ApiError ? err.message : 'Could not load the requested report.',
          });
      });
    return () => ctrl.abort();
  }, [key, token]);
  return result?.key === key ? result : undefined;
}

export function CablePeriodReport({ projectId, token, date, today }: Props) {
  const s = useReportStyles();
  const { values: v, select } = useProgressParams('report');
  const [revision, reload] = useState(0);
  const ref = useRef<HTMLElement>(null);
  const parsed = reportQuery.strip().safeParse({ ...v, scope: 'cables' });
  const query = parsed.success ? parsed.data : undefined;
  const result = useReport<ReportQuery>(projectId, token, query, revision);
  const report = result?.data;
  const period = report?.period;
  const detail =
    report && v.segment
      ? detailsQuery.safeParse({ ...v, scope: 'cables', dataVersion: report.dataVersion })
      : undefined;
  const list = useReport<DetailsQuery>(
    projectId,
    token,
    detail?.success ? detail.data : undefined,
    revision,
  );
  const retry = () => reload((r) => r + 1);
  const filters = { mto: v.mto, typeId: v.typeId, status: v.status };
  const dates = { period: v.period, anchor: v.anchor, from: v.from, to: v.to, groupBy: v.groupBy };
  const update = (patch: Record<string, string | undefined>) =>
    select({ ...dates, ...filters, ...patch });
  const move = (next: PeriodInput | null) => {
    if (next) select({ ...filters, ...next });
  };
  function changeMode(mode: string) {
    const anchor = v.anchor || v.from || date;
    select({
      ...filters,
      period: mode,
      ...(mode === 'custom'
        ? { from: period?.from ?? anchor, to: period?.to ?? anchor }
        : { anchor }),
    });
  }
  const inspect: Inspect = (segment, metric, bucket) =>
    select({ ...filters, ...dates, segment, metric, bucket });
  useEffect(() => {
    if (v.segment) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [v.segment, v.metric, v.bucket, v.page, list?.data]);
  function failure(message: string) {
    return (
      <div role="alert" className={s.warning}>
        {message}{' '}
        <Button size="small" onClick={retry}>
          Retry report
        </Button>
      </div>
    );
  }
  const custom = v.period === 'custom';
  return (
    <section aria-label="Cable progress report" className={s.root}>
      <div className={s.line}>
        <Button icon={<ArrowLeft20Regular />} appearance="subtle" onClick={() => select({})}>
          Back to overview
        </Button>
        <h2 className={s.title}>Progress report · Cables</h2>
        <Button icon={<ArrowClockwise20Regular />} onClick={retry}>
          Refresh report
        </Button>
      </div>
      <div className={s.filters}>
        <Field label="Period">
          <Select value={v.period} onChange={(_, d) => changeMode(d.value)}>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="custom">Custom range</option>
          </Select>
        </Field>
        {custom ? (
          <>
            <Field label="From date">
              <Input
                type="date"
                max={today}
                value={v.from ?? ''}
                onChange={(_, d) => update({ from: d.value })}
              />
            </Field>
            <Field label="To date">
              <Input type="date" value={v.to ?? ''} onChange={(_, d) => update({ to: d.value })} />
            </Field>
          </>
        ) : (
          <Field label="Anchor date">
            <Input
              type="date"
              max={today}
              value={v.anchor ?? ''}
              onChange={(_, d) => update({ anchor: d.value })}
            />
          </Field>
        )}
        {(custom || v.period === 'monthly') && (
          <Field label="Group by">
            <Select
              value={v.groupBy ?? (custom ? 'day' : 'week')}
              onChange={(_, d) => update({ groupBy: d.value })}
            >
              <option value="day">Day</option>
              <option value="week">Week</option>
              {custom && <option value="month">Month</option>}
            </Select>
          </Field>
        )}
        <Field label="MTO">
          <Select value={v.mto ?? ''} onChange={(_, d) => update({ mto: d.value || undefined })}>
            <option value="">All groups</option>
            {cableGroups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Cable type" className={s.field}>
          <Select
            value={v.typeId ?? ''}
            onChange={(_, d) => update({ typeId: d.value || undefined })}
          >
            <option value="">All types</option>
            {v.typeId && !report?.types.some((t) => t.id === v.typeId) && (
              <option value={v.typeId}>Selected type</option>
            )}
            {report?.types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Status">
          <Select
            value={v.status ?? ''}
            onChange={(_, d) => update({ status: d.value || undefined })}
          >
            <option value="">All in scope</option>
            <option value="active">Active</option>
            <option value="onHold">On hold</option>
          </Select>
        </Field>
      </div>
      {!query ? (
        failure('Select valid dates and filters.')
      ) : result?.error ? (
        failure(result.error)
      ) : !report || !period ? (
        <Spinner label="Preparing report" />
      ) : (
        <>
          <div className={s.line}>
            <Button
              size="small"
              aria-label="Previous period"
              icon={<ChevronLeft20Regular />}
              disabled={!period.previous}
              onClick={() => move(period.previous)}
            />
            <strong className={s.period}>
              {period.from}
              {period.to !== period.from ? ' – ' + period.to : ''}
              {period.clipped ? ' · through today' : ''}
            </strong>
            <Button
              size="small"
              aria-label="Next period"
              icon={<ChevronRight20Regular />}
              disabled={!period.next}
              onClick={() => move(period.next)}
            />
            <span className={s.note}>
              {report.timeZone}
              {report.coverage.verifiedFrom
                ? ' · Verified from ' + report.coverage.verifiedFrom
                : ''}
            </span>
            {report.reconciled && report.coverage.opening && (
              <span className={s.positive}>Reconciled</span>
            )}
          </div>
          {!!report.warnings.length && (
            <div role="note" className={s.warning}>
              {report.warnings.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </div>
          )}
          <Summary report={report} inspect={inspect} />
          {v.segment && (
            <section aria-label="Report details" className={s.card} ref={ref}>
              <div className={s.caption}>
                <strong className={s.titleSmall}>Details</strong>
                <Button size="small" onClick={() => update({})}>
                  Close details
                </Button>
              </div>
              {!detail?.success ? (
                failure('Invalid detail selection.')
              ) : list?.error ? (
                failure(list.error)
              ) : list?.data ? (
                <DetailTable details={list.data} page={(page) => select({ ...v, page })} />
              ) : (
                <Spinner size="small" label="Loading details" />
              )}
            </section>
          )}
          <Breakdown report={report} inspect={inspect} />
        </>
      )}
    </section>
  );
}
