import { useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '@fluentui/react-components';
import { ApiError, request, downloadFile } from '@/api/http';
import type { PeriodResponse } from '@/api/progress';
import { downloadBlob } from '../../Materials/Materials.utils';
import type { PreviewQuery } from '../../../../shared/progressPreview';
import {
  filterLabel,
  issueLabel,
  type IssueList,
  type IssuedReport,
} from '../../../../shared/progressIssues';
import { useReportStyles } from './reportStyles';

type Props = {
  projectId: string;
  token: string;
  scope: PreviewQuery['scope'];
  report?: PeriodResponse<PreviewQuery>;
  detailed: boolean;
  canIssue: boolean;
  reconciled: boolean;
};
type Action = 'issue' | 'schedule';

export function IssuedReports({
  projectId,
  token,
  scope,
  detailed,
  report,
  canIssue,
  reconciled,
}: Props) {
  const s = useReportStyles();
  const base = '/api/projects/' + projectId + '/progress/';
  const selection = scope + (detailed ? '&layout=mto' : '');
  const label = detailed ? 'Detailed weekly report' : scope;
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [archive, setArchive] = useState<IssueList>();
  const [confirm, setConfirm] = useState<Action>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), [token]);
  async function perform(task: (signal: AbortSignal) => Promise<void>) {
    if (busy) return;
    const controller = new AbortController();
    active.current = controller;
    setError('');
    setMessage('');
    setBusy(true);
    try {
      await task(controller.signal);
    } catch (e) {
      if (!controller.signal.aborted)
        setError(e instanceof ApiError ? e.message : 'Could not access the report archive.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  async function load(signal: AbortSignal, target: number) {
    const data = await request<IssueList>(base + 'issues?scope=' + selection + '&page=' + target, {
      token,
      signal,
    });
    if (data.projectId !== projectId || data.scope !== scope) throw Error('Mismatched archive');
    if (!signal.aborted) {
      setArchive(data);
      setPage(target);
    }
  }
  function browse(target: number) {
    setOpen(true);
    setConfirm(undefined);
    void perform((signal) => load(signal, target));
  }
  function submit(action: Action) {
    if (!report?.dataVersion || !reconciled) return;
    const { query, dataVersion } = report;
    setConfirm(undefined);
    setOpen(true);
    void perform(async (signal) => {
      if (action === 'issue') {
        const { created, issue } = await request<{ created: boolean; issue: IssuedReport }>(
          base + 'issues',
          { method: 'POST', token, signal, body: { query, dataVersion } },
        );
        setMessage((created ? 'Issued ' : 'Already issued ') + issueLabel(issue));
      } else {
        await request(base + 'schedules', { method: 'POST', token, signal, body: { query } });
        setMessage('Automatic issuing enabled.');
      }
      await load(signal, 1);
    });
  }
  function stop(id: string) {
    void perform(async (signal) => {
      await request(base + 'schedules/' + id, { method: 'DELETE', token, signal });
      setMessage('Schedule stopped.');
      await load(signal, page);
    });
  }
  function download(issue: IssuedReport, format: 'pdf' | 'xlsx') {
    void perform(async (signal) => {
      const path = base + 'issues/' + issue.id + '/' + format + '?scope=' + selection;
      const { blob } = await downloadFile(
        path,
        token,
        'Could not download the issued report.',
        signal,
      );
      if (!signal.aborted)
        downloadBlob(
          blob,
          'WFC-' + issueLabel(issue) + '-' + (detailed ? 'detailed-weekly' : scope) + '.' + format,
        );
    });
  }
  const disabled = busy || !report?.dataVersion || !reconciled;
  return (
    <section className={s.root} aria-label="Report archive">
      <div className={s.line}>
        <Button
          disabled={busy}
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : browse(1))}
        >
          Issued reports
        </Button>
        {canIssue && (
          <>
            <Button disabled={disabled} onClick={() => setConfirm('issue')}>
              Issue report
            </Button>
            {report && report.query.period !== 'custom' && (
              <Button disabled={disabled} onClick={() => setConfirm('schedule')}>
                Schedule {report.query.period}
              </Button>
            )}
            {report?.dataVersion && !reconciled && (
              <span className={s.warning}>Reconcile the report before issuing.</span>
            )}
          </>
        )}
        {busy && <Spinner size="tiny" label="Accessing archive" />}
        {message && (
          <span className={s.positive} role="status">
            {message}
          </span>
        )}
      </div>
      {error && (
        <div role="alert" className={s.warning}>
          {error}
        </div>
      )}
      {confirm && report && (
        <div className={s.filters}>
          <div>
            <strong>
              {confirm === 'issue' ? 'Lock this revision?' : 'Enable automatic issuing?'}
            </strong>
            <div>
              {confirm === 'issue'
                ? `Save the PDF and Excel files for ${report.period.from} – ${report.period.to}. Issued revisions cannot be edited.`
                : `Issue the last completed period automatically at the start of each new period (${report.timeZone}). No email will be sent.`}
            </div>
            <div>
              {label} · {report.query.period} · grouped by {report.period.groupBy} · Filters ·{' '}
              {filterLabel(report.query)}
            </div>
          </div>
          <Button appearance="primary" disabled={disabled} onClick={() => submit(confirm)}>
            {confirm === 'issue' ? 'Confirm issue' : 'Enable schedule'}
          </Button>
          <Button onClick={() => setConfirm(undefined)}>Cancel</Button>
        </div>
      )}
      {open && archive && (
        <div className={s.card}>
          <div className={s.caption}>
            <h3 className={s.titleSmall}>Issued reports · {label}</h3>
            <Button size="small" disabled={busy} onClick={() => browse(1)}>
              Refresh archive
            </Button>
          </div>
          {archive.schedules.map((job) => (
            <div key={job.id} className={s.caption}>
              <strong>
                {job.query.period} · Next due {job.nextOn}
              </strong>
              <span>
                By {job.query.groupBy} · {filterLabel(job.query)} · {job.author}
              </span>
              {job.error && <span className={s.warning}>{job.error}</span>}
              {canIssue && (
                <Button size="small" disabled={busy} onClick={() => stop(job.id)}>
                  Stop schedule
                </Button>
              )}
            </div>
          ))}
          {!archive.issues.length ? (
            <div className={s.caption}>No reports issued for this scope.</div>
          ) : (
            <div className={s.scroll}>
              <table className={s.table} aria-label="Issued revisions">
                <thead>
                  <tr>
                    {['Revision', 'Files', 'Period', 'Filters', 'Issued (UTC)', 'Author'].map(
                      (title) => (
                        <th key={title}>{title}</th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {archive.issues.map((issue) => (
                    <tr key={issue.id}>
                      <th scope="row">{issueLabel(issue)}</th>
                      <td>
                        {(['pdf', 'xlsx'] as const).map((format) => (
                          <Button
                            key={format}
                            size="small"
                            appearance="subtle"
                            disabled={busy}
                            onClick={() => download(issue, format)}
                          >
                            {format === 'pdf' ? 'PDF' : 'Excel'}
                          </Button>
                        ))}
                      </td>
                      <td>
                        {issue.from} – {issue.to}
                        <div className={s.note}>
                          {issue.query.period} · by{' '}
                          {issue.query.groupBy ??
                            (issue.query.period === 'monthly' ? 'week' : 'day')}
                        </div>
                      </td>
                      <td>{filterLabel(issue.query)}</td>
                      <td>{issue.issuedAt.slice(0, 16).replace('T', ' ')}</td>
                      <td>
                        {issue.author}
                        {issue.scheduled ? ' · scheduled' : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(page > 1 || archive.more) && (
            <div className={s.caption}>
              <Button size="small" disabled={busy || page === 1} onClick={() => browse(page - 1)}>
                Newer
              </Button>
              <span>Page {page}</span>
              <Button
                size="small"
                disabled={busy || !archive.more}
                onClick={() => browse(page + 1)}
              >
                Older
              </Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
