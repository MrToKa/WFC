import { useEffect, useRef, useState } from 'react';
import { Button } from '@fluentui/react-components';
import { ArrowDownload20Regular } from '@fluentui/react-icons';
import { ApiError } from '@/api/http';
import { exportPeriod, type PeriodResponse } from '@/api/progress';
import { downloadBlob } from '../../Materials/Materials.utils';
import type { PreviewQuery } from '../../../../shared/progressPreview';
import { useReportStyles } from './reportStyles';

export function ExportReport({
  token,
  report,
}: {
  token: string;
  report: PeriodResponse<PreviewQuery>;
}) {
  const s = useReportStyles();
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  useEffect(() => () => controller.current?.abort(), [token]);
  async function download(format: 'xlsx' | 'pdf') {
    const { projectId, query, dataVersion, period } = report;
    if (!dataVersion || busy) return;
    const ctrl = new AbortController();
    controller.current = ctrl;
    setBusy(true);
    setError(undefined);
    try {
      const { blob } = await exportPeriod(
        projectId,
        token,
        query,
        dataVersion,
        ctrl.signal,
        format,
      );
      if (!ctrl.signal.aborted)
        downloadBlob(
          blob,
          `WFC-${query.scope === 'cables' && query.layout ? 'detailed-weekly' : query.scope}-${period.from}-${period.to}.${format}`,
        );
    } catch (e) {
      if (ctrl.signal.aborted) return;
      if (e instanceof ApiError && e.status === 409) {
        setStale(true);
        setError('Data changed. Refresh the report before exporting.');
      } else setError(e instanceof ApiError ? e.message : 'Could not export the report.');
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <Button
        appearance="primary"
        icon={<ArrowDownload20Regular />}
        disabled={busy || stale || !report.dataVersion}
        onClick={() => download('xlsx')}
      >
        {busy ? 'Exporting…' : 'Export Excel'}
      </Button>
      <Button
        icon={<ArrowDownload20Regular />}
        disabled={busy || stale || !report.dataVersion}
        onClick={() => download('pdf')}
      >
        Export PDF
      </Button>
      {error && (
        <span role="alert" className={s.warning}>
          {error}
        </span>
      )}
    </>
  );
}
