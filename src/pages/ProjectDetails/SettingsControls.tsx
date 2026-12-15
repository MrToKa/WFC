import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';
import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle } from '@fluentui/react-components';
import type { DetailsTabProps } from './DetailsTab';
import type { SaveResult } from './hooks/useSettingsWrite';
import { settingsReview, type SettingChange } from './settingsReview';

export const DraftContext = createContext<((name: string, dirty: boolean) => void) | null>(null);

export function useSettingsDraft(name: string, dirty: boolean) {
  const report = useContext(DraftContext);
  useEffect(() => {
    if (!dirty || !report) return;
    report(name, true);
    return () => report(name, false);
  }, [dirty, report, name]);
}

function RouteGuard({ dirty }: { dirty: boolean }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && (currentLocation.pathname !== nextLocation.pathname ||
      new URLSearchParams(currentLocation.search).get('tab') !== new URLSearchParams(nextLocation.search).get('tab')));
  if (blocker.state !== 'blocked') return null;
  return <Dialog open onOpenChange={(_, data) => { if (!data.open) blocker.reset(); }}>
    <DialogSurface>
      <DialogBody>
        <DialogTitle>Leave without saving?</DialogTitle>
        <DialogContent>Unsaved edits will be discarded. Previously saved settings will be kept.</DialogContent>
        <DialogActions>
          <Button appearance="primary" onClick={blocker.reset}>Stay here</Button>
          <Button onClick={blocker.proceed}>Discard changes</Button>
        </DialogActions>
      </DialogBody>
    </DialogSurface>
  </Dialog>;
}

type Confirmation = {
  label: string;
  before: string;
  after: string;
  apply: () => void;
};

type Receipt = { labels: string; status: 'Saving' | 'Saved' | 'Not saved' | 'Saved · reload needed' };

export function useSettingsControls(props: DetailsTabProps) {
  const { styles } = props;
  const [drafts, setDrafts] = useState<string[]>([]);
  const report = useCallback((name: string, dirty: boolean) => {
    setDrafts(previous => dirty ? [...previous, name] : previous.filter(item => item !== name));
  }, []);
  const [confirmation, confirm] = useState<Confirmation | null>(null);
  const [results, setResults] = useState<Record<string, Receipt>>({});
  const changes = settingsReview(props);
  const dirty = Boolean(changes.length || drafts.length || confirmation || props.customBundleRanges.hasChanges && props.isAdmin && props.settings !== false);
  const router = useContext(UNSAFE_DataRouterContext);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const save = async (group: string, label: string, handler: () => Promise<SaveResult>) => {
    const labels = changes.filter(item => item.group === group).map(item => item.label).join(', ') || label;
    const record = (status: Receipt['status']) =>
      setResults(previous => ({ ...previous, [group]: { labels, status } }));
    record('Saving');
    const result = await handler();
    record(result === 'saved' ? 'Saved' : result === 'refresh-needed' ? 'Saved · reload needed' : 'Not saved');
  };
  const receipts = Object.entries(results);
  const partial = receipts.some(([, row]) => row.status.startsWith('Saved')) &&
    receipts.some(([, row]) => row.status === 'Not saved');

  return {
    report, save, confirm,
    policyDirty: drafts.includes('Routing permissions') || drafts.includes('Cable positioning'),
    controls: <>
      {router && <RouteGuard dirty={dirty} />}
      {confirmation && <Dialog open onOpenChange={(_, data) => { if (!data.open) confirm(null); }}>
        <DialogSurface>
          <DialogBody>
            <DialogTitle>{confirmation.label}</DialogTitle>
            <DialogContent>
              <p>Current value · {confirmation.before}</p>
              <p>New value · {confirmation.after}</p>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => confirm(null)}>Cancel</Button>
              <Button appearance="primary" onClick={() => { confirm(null); confirmation.apply(); }}>Save change</Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>}
      {(changes.length > 0 || drafts.length > 0) && <div className={styles.panel}>
        <strong>Unsaved changes</strong>
        {changes.length > 0 && <div className={styles.tableContainer}>
          <table className={styles.table} aria-label="Review unsaved settings">
            <thead><tr>{['Setting', 'Current', 'Proposed'].map(title =>
              <th className={styles.tableHeadCell} scope="col" key={title}>{title}</th>)}</tr></thead>
            <tbody>{changes.map((row: SettingChange) => <tr key={row.group + row.label}>
              <th className={styles.tableCell} scope="row">{row.label}</th>
              <td className={styles.tableCell}>{row.before}</td>
              <td className={styles.tableCell}>{row.after}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {drafts.length > 0 && <span>Review in section · {drafts.join(', ')}</span>}
      </div>}
      {receipts.length > 0 && <div className={styles.panel} role="status" aria-label="Save results">
        <strong>{partial ? 'Some settings were not saved' : 'Save results'}</strong>
        {receipts.map(([key, result]) => <span key={key}>{result.labels} · {result.status}</span>)}
      </div>}
    </>,
  };
}
