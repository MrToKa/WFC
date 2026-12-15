import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  Button,
  Caption1,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  ProgressBar,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { ArrowClockwise20Regular, Clock20Regular, Dismiss20Regular } from '@fluentui/react-icons';
import { Link, useLocation, useMatch } from 'react-router-dom';
import { z } from 'zod';
import { request } from '@/api/http';
import { pathFinderRequestDeadline } from '@/api/pathfinderRequestDeadline';
import { useAuth } from '@/context/AuthContext';
import {
  operationsResponse,
  operationIssues,
  type Operation,
} from '../../shared/backgroundOperations';

const useStyles = makeStyles({
  stack: { display: 'grid', gap: tokens.spacingVerticalM, minWidth: 0, overflowWrap: 'anywhere' },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalS,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  job: {
    borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    paddingTop: tokens.spacingVerticalM,
  },
  metrics: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(110px, 100%), 1fr))',
    gap: tokens.spacingHorizontalS,
    margin: 0,
  },
  value: { margin: 0, fontWeight: tokens.fontWeightSemibold, fontVariantNumeric: 'tabular-nums' },
  title: { margin: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold },
  link: { color: tokens.colorBrandForegroundLink },
  list: { margin: 0, paddingLeft: tokens.spacingHorizontalL },
});

type Summary = z.infer<typeof operationsResponse>;
type Page = z.infer<typeof operationIssues>;
type Feed = {
  token: string;
  data: Summary | null;
  updated: number | null;
  error: boolean;
  refresh: () => void;
};
const Context = createContext<Feed | null>(null);
const projectUuid = z.string().uuid();

async function read(path: string, token: string, signal: AbortSignal) {
  const deadline = pathFinderRequestDeadline(
    signal,
    20000,
    () => new Error('Operations request timed out'),
  );
  try {
    return await deadline.wait(() =>
      request<unknown>('/api/operations' + path, { token, signal: deadline.signal }),
    );
  } finally {
    deadline.dispose();
  }
}

// The outlet and the header share one poller. Scope every response to both
// the current login and project, including the render before effect cleanup.
export function OperationsProvider({ children }: { children: ReactNode }) {
  const { token, user } = useAuth();
  const match = useMatch('/projects/:projectId/*');
  const { search } = useLocation();
  const tab = new URLSearchParams(search).get('tab');
  const id = projectUuid.safeParse(match?.params.projectId);
  const scope = id.success ? '?projectId=' + id.data.toLowerCase() : '';
  const account = user?.isAdmin === true ? user.id : null;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    account: string;
    token: string;
    scope: string;
    data: Summary | null;
    updated: number | null;
  } | null>(null);
  useEffect(() => {
    if (!account || !token) {
      setResult(null);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    const poll = async () => {
      if (pending || signal.aborted || document.hidden) return;
      pending = true;
      clearTimeout(timer);
      let data: Summary | null = null;
      try {
        data = operationsResponse.parse(await read(scope, token, signal));
      } catch {
        /* Drop stale counters on failed or unauthorized reads. */
      }
      pending = false;
      if (signal.aborted) return;
      setResult({ account, token, scope, data, updated: data ? Date.now() : null });
      timer = setTimeout(() => void poll(), data?.activeCount ? 5000 : 30000);
    };
    void poll();
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('focus', poll);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('focus', poll);
    };
  }, [account, token, scope, revision, tab]);
  const current =
    result && result.account === account && result.token === token && result.scope === scope
      ? result
      : null;
  const feed =
    account && token
      ? {
          token,
          data: current?.data ?? null,
          error: current?.data === null,
          updated: current?.updated ?? null,
          refresh: () => setRevision((value) => value + 1),
        }
      : null;
  return <Context.Provider value={feed}>{children}</Context.Provider>;
}

function Elapsed({ job }: { job: Operation }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!job.active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [job.active]);
  const end = job.active ? now : Date.parse(job.finishedAt ?? '');
  if (!Number.isFinite(end)) return <>Unknown</>;
  const elapsed = Math.max(0, Math.floor((end - Date.parse(job.startedAt)) / 1000));
  return (
    <>
      {[Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':')}
    </>
  );
}

function Issues({ job, token }: { job: Operation; token: string }) {
  const styles = useStyles();
  const [cursor, setCursor] = useState('');
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ projectId: job.projectId, jobId: job.id });
    if (cursor) query.set('after', cursor);
    setPage(null);
    setError(false);
    void read('?' + query.toString(), token, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        const value = operationIssues.parse(result);
        if (value.projectId !== job.projectId || value.jobId !== job.id)
          throw new Error('Unrelated operation');
        setPage(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [token, job.id, job.projectId, job.issueCount, job.active, cursor, revision]);
  if (error)
    return (
      <div role="alert">
        Cannot read cable issues. <Button onClick={() => setRevision((n) => n + 1)}>Retry</Button>
      </div>
    );
  if (!page) return <span role="status">Loading cable issues…</span>;
  return (
    <div className={styles.stack}>
      {!page.issues.length ? (
        'No remaining issues on this page.'
      ) : (
        <ul className={styles.list}>
          {page.issues.map((issue) => (
            <li key={issue.id}>
              <Link className={styles.link} to={`/projects/${job.projectId}/cables/${issue.id}`}>
                {issue.tag}
              </Link>{' '}
              — {issue.reason}
              {issue.code && ` (${issue.code})`}
            </li>
          ))}
        </ul>
      )}
      <div className={styles.row}>
        {cursor && (
          <Button size="small" onClick={() => setCursor('')}>
            First issues
          </Button>
        )}
        {page.more && page.issues.length > 0 && (
          <Button size="small" onClick={() => setCursor(page.issues[page.issues.length - 1].id)}>
            Next issues
          </Button>
        )}
      </div>
    </div>
  );
}

const labels = {
  all: 'All cables',
  filtered: 'Filtered cables',
  automatic: 'Automatic recalculation',
};
function Job({ job, token }: { job: Operation; token: string }) {
  const styles = useStyles();
  const [expanded, setExpanded] = useState(false);
  const preparing = job.prepared !== null;
  const count = (value: number) => (!preparing && job.hasAllItems ? value : 'Unknown');
  const status =
    job.active && job.cancelRequested
      ? 'Stopping'
      : job.active && job.status === 'complete'
        ? 'Finishing saves'
        : job.status;
  const metrics: Record<string, ReactNode> = {
    [preparing ? 'Prepared' : 'Processed']:
      `${job.prepared ?? job.processed} / ${job.total || 'Unknown'}`,
    Calculated: count(job.calculated),
    Saved: count(job.saved),
    Saving: count(job.saving),
    'Need review': count(job.review),
    'Skipped/failed': count(job.blocked),
    Unchanged: count(job.unchanged),
    'Elapsed time': <Elapsed job={job} />,
  };
  return (
    <article className={styles.job}>
      <div className={styles.stack}>
        <div className={styles.row}>
          <strong>
            {job.projectNumber} · {labels[job.scope]}
          </strong>
          <span>{status[0].toUpperCase() + status.slice(1)}</span>
        </div>
        <Caption1>
          Started <time dateTime={job.startedAt}>{new Date(job.startedAt).toLocaleString()}</time>
          {job.finishedAt && (
            <>
              {' '}
              · Finished{' '}
              <time dateTime={job.finishedAt}>{new Date(job.finishedAt).toLocaleString()}</time>
            </>
          )}
        </Caption1>
        {job.active && (
          <ProgressBar
            aria-label={preparing ? 'Preparation progress' : 'Calculation progress'}
            max={job.total || 1}
            value={job.total ? Math.min(job.total, job.prepared ?? job.processed) : undefined}
          />
        )}
        <dl className={styles.metrics}>
          {Object.entries(metrics).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className={styles.value}>{value}</dd>
            </div>
          ))}
        </dl>
        {job.failure && <span>{job.failure}</span>}
        {!preparing && !job.hasAllItems && (
          <Caption1>Some cable results are no longer available.</Caption1>
        )}
        <div className={styles.row}>
          <Link className={styles.link} to={`/projects/${job.projectId}?tab=pathfinder`}>
            Open Path Finder
          </Link>
          {job.issueCount > 0 && (
            <Button
              size="small"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? 'Hide' : 'Show'} cable issues ({job.issueCount})
            </Button>
          )}
        </div>
        {expanded && job.issueCount > 0 && <Issues job={job} token={token} />}
        <Caption1>Job {job.id}</Caption1>
      </div>
    </article>
  );
}

function OperationsList({ feed, projectId }: { feed: Feed; projectId?: string }) {
  const styles = useStyles();
  const { data, updated, error, refresh } = feed;
  const jobs =
    data?.jobs.filter((job) => !projectId || job.projectId === projectId.toLowerCase()) ?? [];
  const active = jobs.filter((job) => job.active);
  const totalActive = projectId ? data?.projectActiveCount : data?.activeCount;
  const finished = jobs.filter((job) => !job.active).slice(0, projectId ? 1 : 3);
  return (
    <div className={styles.stack}>
      <div className={styles.row}>
        {error ? (
          <span role="alert">Background operations unavailable.</span>
        ) : updated ? (
          <Caption1>Updated {new Date(updated).toLocaleTimeString()}</Caption1>
        ) : (
          <span role="status">Checking operations…</span>
        )}
        <Button size="small" icon={<ArrowClockwise20Regular />} onClick={refresh}>
          {error ? 'Retry' : 'Refresh'}
        </Button>
      </div>
      {data && (
        <>
          <strong>Current tasks ({totalActive})</strong>
          {totalActive !== undefined && totalActive > active.length && (
            <Caption1>Showing {active.length} tasks, prioritizing the current project.</Caption1>
          )}
          {active.map((job) => (
            <Job key={job.id} job={job} token={feed.token} />
          ))}
          <strong>{projectId ? 'Last recalculation' : 'Recent recalculations'}</strong>
          {finished.length === 0 && <span>Unknown</span>}
          {finished.map((job) => (
            <Job key={job.id} job={job} token={feed.token} />
          ))}
        </>
      )}
    </div>
  );
}

export function OperationsButton() {
  const feed = useContext(Context);
  const { key } = useLocation();
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => setOpened(null), [key, feed?.token]);
  if (!feed) return null;
  const count = feed.data?.activeCount;
  const title =
    'Background operations' +
    (count !== undefined ? ` · ${count} active` : feed.error ? ' unavailable' : '');
  return (
    <Dialog
      open={opened === key}
      onOpenChange={(_, data) => {
        setOpened(data.open ? key : null);
        if (data.open) feed.refresh();
      }}
    >
      <DialogTrigger disableButtonEnhancement>
        <Button
          appearance={count ? 'primary' : 'subtle'}
          icon={<Clock20Regular />}
          aria-label={title}
          title={title}
        >
          {count || (feed.error ? '!' : null)}
        </Button>
      </DialogTrigger>
      <DialogSurface>
        <DialogBody>
          <DialogTitle
            action={
              <DialogTrigger disableButtonEnhancement>
                <Button
                  appearance="subtle"
                  aria-label="Close operations"
                  icon={<Dismiss20Regular />}
                />
              </DialogTrigger>
            }
          >
            Background operations
          </DialogTitle>
          <DialogContent>
            <OperationsList feed={feed} />
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

export function ProjectOperations({ projectId }: { projectId: string }) {
  const feed = useContext(Context);
  const styles = useStyles();
  if (!feed) return null;
  return (
    <section aria-label="Background operations" className={styles.stack}>
      <h2 className={styles.title}>Background operations</h2>
      <OperationsList feed={feed} projectId={projectId} />
    </section>
  );
}
