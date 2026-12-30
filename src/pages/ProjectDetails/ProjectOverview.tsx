import { PeriodReport } from './ProgressReports/PeriodReport';
import { useProgressParams } from './progressParams';
import { CableProgress } from './CableProgress';
import { progressDay, siteDay } from '../../../shared/progressReport';
import { EquipmentDashboard } from './EquipmentDashboard';
import { useEffect, useState } from 'react';
import {
  Button,
  Caption1,
  Field,
  Input,
  makeStyles,
  Spinner,
  tokens,
} from '@fluentui/react-components';
import { ArrowClockwise20Regular } from '@fluentui/react-icons';
import { Link, useSearchParams } from 'react-router-dom';
import { request } from '@/api/http';
import { ProjectOperations } from '@/components/ProjectOperations';
import { cableMetrics, trayMetrics, type OverviewData } from '../../../shared/projectOverview';

const useStyles = makeStyles({
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '16px', minWidth: 0 },
  header: { display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center' },
  title: { margin: 0, marginRight: 'auto', fontSize: tokens.fontSizeBase500 },
  label: { margin: '0 0 8px', fontSize: tokens.fontSizeBase400 },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 138px), 1fr))',
    gap: '8px',
  },
  metric: {
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    padding: '12px',
    border: '1px solid ' + tokens.colorNeutralStroke2,
    borderRadius: tokens.borderRadiusMedium,
    textDecoration: 'none',
    color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorNeutralBackground1,
    ':hover': {
      border: '1px solid ' + tokens.colorBrandStroke1,
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
    ':focus-visible': { outline: '2px solid ' + tokens.colorStrokeFocus2 },
  },
  count: {
    color: tokens.colorBrandForeground1,
    fontSize: tokens.fontSizeBase500,
    lineHeight: tokens.lineHeightBase500,
  },
  note: { color: tokens.colorNeutralForeground2, margin: '6px 0 0' },
  row: {
    display: 'flex',
    gap: '12px',
    padding: '8px 0',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
  },
  link: { marginRight: 'auto', color: tokens.colorBrandForeground1, overflowWrap: 'anywhere' },
});

function Metrics<T extends string>({
  labels,
  counts,
  tab,
}: {
  labels: Record<T, string>;
  counts: Record<T, number | null>;
  tab: string;
}) {
  const styles = useStyles();
  return (
    <div className={styles.grid}>
      {(Object.keys(labels) as T[]).map((key) => (
        <Link
          key={key}
          className={styles.metric}
          to={'?tab=' + tab + '&metric=' + key}
          aria-label={labels[key] + ' ' + (counts[key]?.toLocaleString() ?? 'Unknown')}
        >
          <span>{labels[key]}</span>
          <strong className={styles.count}>{counts[key]?.toLocaleString() ?? 'Unknown'}</strong>
        </Link>
      ))}
    </div>
  );
}

export function ProjectOverview({
  projectId,
  token,
  timeZone = 'UTC',
  progressEnabled,
  canReadReports = false,
  canExportReports = false,
  canIssueReports = false,
  canReadEquipmentReports = false,
}: {
  projectId: string;
  token: string;
  timeZone?: string;
  progressEnabled: boolean;
  canReadReports?: boolean;
  canExportReports?: boolean;
  canIssueReports?: boolean;
  canReadEquipmentReports?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const reports = useProgressParams('report');
  const today = siteDay(timeZone);
  const requested = progressDay.safeParse(params.get('asOf'));
  const date = requested.success && requested.data <= today ? requested.data : today;
  const changeDay = (day: string) => {
    const next = new URLSearchParams(params);
    if (day && day > today) return;
    if (day && day !== today) next.set('asOf', day);
    else next.delete('asOf');
    next.delete('cable.page');
    next.delete('equipment.page');
    setParams(next, { replace: true });
  };
  const styles = useStyles();
  const [revision, refresh] = useState(0);
  const [data, setData] = useState<OverviewData>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setFailed(false);
    setData(undefined);
    void request<OverviewData>('/api/projects/' + projectId + '/overview', { token, signal })
      .then((result) => {
        if (result.projectId !== projectId) throw new Error('Project mismatch');
        if (!signal.aborted) setData(result);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [projectId, token, revision]);

  function reportButtons(scope: 'cables' | 'equipment') {
    if (!(scope === 'cables' ? canReadReports : canReadEquipmentReports)) return null;
    return (
      <>
        <Button
          appearance="primary"
          onClick={() => reports.select({ scope, period: 'daily', anchor: date })}
        >
          Progress report
        </Button>
        <Button
          onClick={() => reports.select({ scope, period: 'weekly', layout: 'mto', anchor: date })}
        >
          Detailed weekly report
        </Button>
      </>
    );
  }
  const reportAccess = progressEnabled && (canReadReports || canReadEquipmentReports);
  if (reportAccess && reports.values.period) {
    return (
      <PeriodReport
        canReadCables={canReadReports}
        canExport={canExportReports}
        canIssue={canIssueReports}
        key={projectId}
        projectId={projectId}
        token={token}
        date={date}
        today={today}
      />
    );
  }

  const current = data?.projectId === projectId ? data : undefined;
  return (
    <div className={styles.stack}>
      <div className={styles.header}>
        <h2 className={styles.title}>Overview</h2>
        {current && <Caption1>Updated {new Date(current.updatedAt).toLocaleString()}</Caption1>}
        <Button
          icon={<ArrowClockwise20Regular />}
          disabled={!failed && !current}
          onClick={() => refresh((value) => value + 1)}
        >
          Refresh overview
        </Button>
      </div>
      {progressEnabled && (
        <>
          <section className={styles.stack} aria-label="Installation progress" key={projectId}>
            <div className={styles.header}>
              <h2 className={styles.title}>Installation progress</h2>
              <Caption1>{timeZone}</Caption1>
              <Field label="As of" orientation="horizontal">
                <Input
                  type="date"
                  size="small"
                  max={today}
                  value={date}
                  onChange={(_, d) => changeDay(d.value)}
                />
              </Field>
              <Button size="small" onClick={() => changeDay('')}>
                Today
              </Button>
            </div>
            <CableProgress
              actions={reportButtons('cables')}
              projectId={projectId}
              token={token}
              revision={revision}
              date={date}
            />
            <EquipmentDashboard
              actions={reportButtons('equipment')}
              projectId={projectId}
              token={token}
              revision={revision}
              date={date}
            />
          </section>
          <h2 className={styles.title}>Engineering · current</h2>
        </>
      )}
      {failed ? (
        <div role="alert">Could not load the project overview. Refresh to try again.</div>
      ) : !current ? (
        <Spinner size="small" label="Loading project overview" />
      ) : (
        <>
          <section>
            <h3 className={styles.label}>{progressEnabled ? 'Cable routing' : 'Cables'}</h3>
            <Metrics labels={cableMetrics} counts={current.cables} tab="cable-list" />
            <p className={styles.note}>
              A cable can appear in several groups, including both Protected and Needs review.
            </p>
          </section>
          <section>
            <h3 className={styles.label}>Tray capacity</h3>
            <Metrics<keyof typeof trayMetrics>
              labels={trayMetrics}
              counts={current.trays}
              tab="trays"
            />
            <p className={styles.note}>
              {current.trays.measuredAt
                ? 'Measured ' +
                  current.trays.measured +
                  ' of ' +
                  current.trays.trays +
                  ' trays on ' +
                  new Date(current.trays.measuredAt).toLocaleString() +
                  '. Only measured trays are counted.'
                : 'Open Trays to check current capacity.'}
              {current.trays.measured > 0 &&
                current.trays.below === null &&
                ' No minimum reserve is set.'}
            </p>
          </section>
        </>
      )}
      {!progressEnabled && (
        <EquipmentDashboard
          key={projectId}
          projectId={projectId}
          token={token}
          revision={revision}
        />
      )}
      {current && (
        <section className={styles.header}>
          <h3 className={styles.title}>3D network</h3>
          <span>{current.network.status}</span>
          <span>Version {current.network.version ?? 'Unknown'}</span>
        </section>
      )}
      <ProjectOperations projectId={projectId} />
      {current && (
        <section>
          <h3 className={styles.label}>Recently changed cables and trays</h3>
          {!current.recent.length && <span>No cables or trays yet.</span>}
          {current.recent.map((item) => (
            <div key={item.kind + item.id} className={styles.row}>
              <Link
                className={styles.link}
                to={'/projects/' + projectId + '/' + item.kind + 's/' + item.id}
              >
                {item.kind === 'cable' ? 'Cable' : 'Tray'} · {item.label}
              </Link>
              <Caption1>{new Date(item.updatedAt).toLocaleString()}</Caption1>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
