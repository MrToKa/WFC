import { WeeklyMtoTable } from './WeeklyMtoTable';
import {
  bothQuery,
  bothDetailsQuery,
  type BothDetailsQuery,
  type PreviewQuery,
} from '../../../../shared/progressPreview';
import { IssuedReports } from './IssuedReports';
import { ExportReport } from './ExportReport';
import { equipmentCategories } from '../../../../shared/equipment';
import {
  equipmentReportQuery,
  equipmentDetailsQuery,
  type EquipmentMeasure,
  type EquipmentReport,
  type EquipmentDetailsQuery,
  type EquipmentReportDetails,
} from '../../../../shared/equipmentReport';
import { categoryLabels } from '../../Equipment/fields';
import { EquipmentSummary, EquipmentBreakdown, EquipmentDetails } from './EquipmentTables';
import { useEffect, useRef, useState } from 'react';
import { Button, Field, Input, Select, Spinner } from '@fluentui/react-components';
import {
  ArrowLeft20Regular,
  ArrowClockwise20Regular,
  ChevronLeft20Regular,
  ChevronRight20Regular,
} from '@fluentui/react-icons';
import { ApiError } from '@/api/http';
import { fetchPeriod, type PeriodQuery, type PeriodResponse } from '@/api/progress';
import { cableGroups } from '../../../../shared/progressReport';
import {
  reportQuery,
  detailsQuery,
  type CableReportDetails,
  type Segment,
  type Metric,
  type CableReport,
  type DetailsQuery,
} from '../../../../shared/cableReport';
import { type PeriodInput } from '../../../../shared/reportPeriod';
import { useProgressParams } from '../progressParams';
import { Breakdown, Summary, DetailTable } from './ReportTables';
import { useReportStyles } from './reportStyles';

type Props = {
  projectId: string;
  token: string;
  date: string;
  today: string;
  canReadCables: boolean;
  canExport: boolean;
  canIssue?: boolean;
};
function useReport<T extends PeriodQuery>(
  projectId: string,
  token: string,
  query: T | undefined,
  revision: number,
) {
  type Response = PeriodResponse<T>;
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

function isEquipmentList(
  result: CableReportDetails | EquipmentReportDetails,
): result is EquipmentReportDetails {
  return result.query.scope === 'equipment';
}
export function PeriodReport({
  projectId,
  token,
  date,
  today,
  canReadCables,
  canExport,
  canIssue = false,
}: Props) {
  const s = useReportStyles();
  const { values: v, select } = useProgressParams('report');
  const [revision, reload] = useState(0);
  const ref = useRef<HTMLElement>(null);
  const scope = canReadCables ? (v.scope ?? 'cables') : 'equipment';
  const mtoLayout = scope !== 'both' && v.layout === 'mto';
  const equipment = scope === 'equipment';
  const both = scope === 'both';
  const parsed = (both ? bothQuery : equipment ? equipmentReportQuery : reportQuery)
    .strip()
    .safeParse({ ...v, scope });
  const query = parsed.success ? parsed.data : undefined;
  const result = useReport<PreviewQuery>(projectId, token, query, revision);
  const report = result?.data;
  const period = report?.period;
  const cables =
    report && ('types' in report ? report : 'cables' in report ? report.cables : undefined);
  const items =
    report && ('totals' in report ? ('types' in report ? undefined : report) : report.equipment);
  const domain = both ? v.domain : scope;
  const section = domain === 'equipment' ? items : domain === 'cables' ? cables : undefined;
  const combined = both && !!report?.dataVersion;
  const detail =
    section && v.segment
      ? (combined
          ? bothDetailsQuery
          : domain === 'equipment'
            ? equipmentDetailsQuery
            : detailsQuery
        ).safeParse({
          ...(combined ? query : section.query),
          domain,
          segment: v.segment,
          metric: v.metric,
          bucket: v.bucket,
          page: v.page,
          pageSize: v.pageSize,
          ...(v.state !== undefined && { state: v.state }),
          dataVersion: combined ? report.dataVersion : section.dataVersion,
        })
      : undefined;
  const list = useReport<DetailsQuery | EquipmentDetailsQuery | BothDetailsQuery>(
    projectId,
    token,
    detail?.success ? detail.data : undefined,
    revision,
  );
  const retry = () => reload((r) => r + 1);
  function scopeFilters(scope: string) {
    return {
      scope,
      ...(mtoLayout && { layout: 'mto' }),
      ...(scope !== 'cables' && { category: v.category, installer: v.installer }),
      ...(scope !== 'equipment' && { mto: v.mto, typeId: v.typeId, status: v.status }),
    };
  }
  const filters = scopeFilters(scope);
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
  const inspect =
    (domain: 'cables' | 'equipment') =>
    (segment: Segment, metric?: Metric | EquipmentMeasure, bucket?: string, state?: string) =>
      select({ ...filters, ...dates, domain, segment, metric, bucket, state });
  useEffect(() => {
    if (v.segment) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [domain, v.segment, v.metric, v.bucket, v.page, list?.data]);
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
  function renderSection(key: 'cables' | 'equipment', part?: CableReport | EquipmentReport) {
    const label = key === 'cables' ? 'Cables' : 'Equipment';
    if (!part) return failure(label + ' unavailable. Refresh both sections to export.');
    return (
      <section aria-label={label + ' report section'} className={s.root}>
        {(both || part.coverage.verifiedFrom || (part.reconciled && part.coverage.opening)) && (
          <div className={s.line}>
            {both && <h2 className={s.title}>{label}</h2>}
            {part.coverage.verifiedFrom && (
              <span className={s.note}>Verified from {part.coverage.verifiedFrom}</span>
            )}
            {part.reconciled && part.coverage.opening && (
              <span className={s.positive}>Reconciled</span>
            )}
          </div>
        )}
        {!!part.warnings.length && (
          <div role="note" className={s.warning}>
            {part.warnings.map((w) => (
              <div key={w}>{w}</div>
            ))}
          </div>
        )}
        {'types' in part ? (
          part.weeklyMto ? (
            <WeeklyMtoTable report={part.weeklyMto} />
          ) : (
            <>
              <Summary report={part} inspect={inspect(key)} />
              <Breakdown report={part} inspect={inspect(key)} />
            </>
          )
        ) : part.weekly ? (
          <WeeklyMtoTable report={part.weekly} />
        ) : (
          <>
            <EquipmentSummary report={part} inspect={inspect(key)} />
            <EquipmentBreakdown report={part} inspect={inspect(key)} />
          </>
        )}
        {v.segment && domain === key && (
          <section aria-label="Report details" className={s.card} ref={ref}>
            <div className={s.caption}>
              <strong className={s.titleSmall}>Details{both ? ' · ' + label : ''}</strong>
              <Button size="small" onClick={() => update({})}>
                Close details
              </Button>
            </div>
            {!detail?.success ? (
              failure('Invalid detail selection.')
            ) : list?.error ? (
              failure(list.error)
            ) : list?.data ? (
              isEquipmentList(list.data) ? (
                <EquipmentDetails
                  details={list.data}
                  page={(page) => select({ ...v, page })}
                  filterState={(state) => select({ ...v, page: 1, state })}
                />
              ) : (
                <DetailTable details={list.data} page={(page) => select({ ...v, page })} />
              )
            ) : (
              <Spinner size="small" label="Loading details" />
            )}
          </section>
        )}
      </section>
    );
  }
  const custom = v.period === 'custom';
  return (
    <section
      aria-label={
        mtoLayout
          ? 'Detailed weekly report'
          : both
            ? 'Combined progress report'
            : equipment
              ? 'Equipment progress report'
              : 'Cable progress report'
      }
      className={s.root}
    >
      <div className={s.line}>
        <Button icon={<ArrowLeft20Regular />} appearance="subtle" onClick={() => select({})}>
          Back to overview
        </Button>
        <h2 className={s.title}>
          {mtoLayout
            ? 'Detailed weekly report'
            : 'Progress report · ' +
              (both ? 'Cables & equipment' : equipment ? 'Equipment' : 'Cables')}
        </h2>
        <Button icon={<ArrowClockwise20Regular />} onClick={retry}>
          Refresh report
        </Button>
        {canExport && report && (
          <ExportReport key={report.dataVersion ?? 'partial'} report={report} token={token} />
        )}
      </div>
      <div className={s.filters}>
        {canReadCables && !mtoLayout && (
          <Field label="Scope">
            <Select
              value={scope}
              onChange={(_, d) => select({ ...dates, ...scopeFilters(d.value) })}
            >
              <option value="both">Both</option>
              <option value="cables">Cables</option>
              <option value="equipment">Equipment</option>
            </Select>
          </Field>
        )}
        {!mtoLayout && (
          <Field label="Period">
            <Select value={v.period} onChange={(_, d) => changeMode(d.value)}>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="custom">Custom range</option>
            </Select>
          </Field>
        )}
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
          <Field label={mtoLayout ? 'Week containing' : 'Anchor date'}>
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
        {(equipment || both) && (
          <>
            <Field label="Category">
              <Select
                value={v.category ?? ''}
                onChange={(_, d) => update({ category: d.value || undefined })}
              >
                <option value="">All categories</option>
                {equipmentCategories.map((c) => (
                  <option key={c} value={c}>
                    {categoryLabels[c]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Installer">
              <Select
                value={v.installer ?? ''}
                onChange={(_, d) => update({ installer: d.value || undefined })}
              >
                <option value="">All installers</option>
                <option value="Us">Us</option>
                <option value="Others">Others</option>
              </Select>
            </Field>
          </>
        )}
        {!equipment && (
          <>
            <Field label="MTO">
              <Select
                value={v.mto ?? ''}
                onChange={(_, d) => update({ mto: d.value || undefined })}
              >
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
                {v.typeId && !(cables && cables.types.some((t) => t.id === v.typeId)) && (
                  <option value={v.typeId}>Selected type</option>
                )}
                {cables?.types.map((t) => (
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
          </>
        )}
      </div>
      {canExport && (
        <IssuedReports
          key={JSON.stringify([projectId, scope, query, revision, canIssue])}
          token={token}
          projectId={projectId}
          scope={equipment ? 'equipment' : both ? 'both' : 'cables'}
          detailed={mtoLayout}
          report={report}
          canIssue={canIssue}
          reconciled={
            !!((equipment || cables?.reconciled) && (scope === 'cables' || items?.reconciled))
          }
        />
      )}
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
            <span className={s.note}>{report.timeZone}</span>
          </div>
          {!equipment && renderSection('cables', cables)}
          {(equipment || both) && renderSection('equipment', items)}
        </>
      )}
    </section>
  );
}
