import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Button, Caption1, Input, Spinner } from '@fluentui/react-components';
import type { usePathFinder } from './hooks/usePathFinder';
import { useModelLocationMatch } from './hooks/useModelLocationMatch';
import { LocatorObjectSearch } from './LocatorObjectSearch';
import { modelLocationMatchCounts, type ModelLocationMatchResult } from '../../../shared/pathfinderModelLocationMatch';
import { normalizeEndpointLocation } from '../../../shared/pathfinderEndpointBindings';

export type MatchBeforeCalculation = ReturnType<typeof useModelLocationMatch>['beforeCalculation'];
type Props = { includeEquipment?:boolean; pf: ReturnType<typeof usePathFinder>; accountId: string | null; active: boolean; refreshRevision?: number; onChanged?: () => void;
  onBusyChange?: (busy: boolean) => void; calculationMatchRef?: Ref<MatchBeforeCalculation>;
  locationReport?: { editing: boolean; switchingDisabled?: boolean; selectedName?: string; lastSavedName?: string | null;
    onPreviewObject?: (objectId: number | null) => void;
    onOpen: (name: string, anchor: HTMLButtonElement) => void; canOpen: (name: string) => boolean;
    onShow?: (item: ModelLocationMatchResult) => void; showing?: string; showMessage?: { text: string; error: boolean } };
};
export function ModelLocationMatchPanel(props: Props) {
  const match = useModelLocationMatch(props);
  useImperativeHandle(props.calculationMatchRef, () => match.beforeCalculation, [match.beforeCalculation]);
  const [shown, setShown] = useState(128);
  const [shownAssigned, setShownAssigned] = useState(128);
  const [query, setQuery] = useState('');
  const assignedDetails = useRef<HTMLDetailsElement>(null);
  const problemDetails = useRef<HTMLDetailsElement>(null);
  useEffect(() => { props.onBusyChange?.(match.busy); return () => props.onBusyChange?.(false); }, [match.busy, props.onBusyChange]);
  useEffect(() => { setShown(128); setShownAssigned(128); }, [match.owner, match.complete]);
  const problems = match.results.filter(item => !['assigned', 'preserved'].includes(item.status));
  const assigned = match.results.filter(item => item.status === 'assigned' || item.status === 'preserved');
  const searchKey = normalizeEndpointLocation(query);
  const matches = (item: ModelLocationMatchResult) => normalizeEndpointLocation(item.name).includes(searchKey)
    || item.candidateObjectIds.some(id => String(id) === searchKey);
  const matchingAssigned = searchKey ? assigned.filter(matches) : assigned;
  const matchingProblems = searchKey ? problems.filter(matches) : problems;
  const counts = { assigned: 0, preserved: 0, missing: 0, ambiguous: 0, unavailable: 0 };
  for (const item of match.results) counts[item.status]++;
  const summary = modelLocationMatchCounts(match.results);
  if (!match.allowed) return null;
  const report = props.locationReport;
  const showDisabled = !props.active || report?.switchingDisabled || match.busy || match.summaryLoading
    || Boolean(match.pending) || Boolean(report?.showing);
  const label = (item: ModelLocationMatchResult) => {
    if (item.status === 'assigned') return 'assigned';
    if (item.status === 'preserved') return 'existing assignment kept';
    if (item.status === 'missing') return 'not found';
    if (item.status === 'ambiguous') return `multiple matching objects (${item.candidateObjectIds.length})`;
    return 'the matching object is hidden or has no usable location';
  };
  const row = (item: ModelLocationMatchResult, searchable = false) => (
    <li key={item.name} style={report ? { marginBlock: 6, overflowWrap: 'anywhere' } : undefined}>
      {report?.canOpen(item.name) ? <Button appearance="subtle" size="small"
        style={{ maxWidth: '100%', overflowWrap: 'anywhere', whiteSpace: 'normal' }}
        aria-current={report.selectedName === item.name || undefined}
        disabled={showDisabled}
        onClick={event => report.onOpen(item.name, event.currentTarget)}>{item.name}</Button> : item.name}
      {': '}{label(item)}.
      {report && item.candidateObjectIds.length > 0 && <div>
        <Caption1>Candidate IDs · {item.candidateObjectIds.join(', ')}</Caption1>
      </div>}
      {searchable && report?.onShow ? <Button appearance="subtle" size="small" disabled={showDisabled}
        aria-label={`Show ${item.name} in 3D`} onClick={() => report.onShow?.(item)}>Show in 3D</Button> : null}
    </li>
  );
  return <section aria-label="Find and assign model locations" style={{ marginBlock: 12 }}>
    <h3>From/To locations</h3>
    {report ? <p>Open a tag to edit its shared location. Save confirms the change for cables using it.
      {props.includeEquipment ? 'Find and assign From/To searches all cable ends and active equipment, including filtered-out tags.' : 'Assign from/to locations saves automatic matches across the project, including filtered-out tags.'}</p> :
      <p>Locations are saved and shared by all cables using the same From/To name. Finding locations keeps current assignments and checks missing names and assignments from an older model. A unique matching object within 25 cm of the previous location is assigned automatically. A manual change updates the shared location.</p>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBlock: 8 }}>
      <Button appearance="primary" disabled={!match.canStart || report?.editing || Boolean(report?.showing)} onClick={() => void match.start()}>
        {props.includeEquipment?'Find and assign From/To':report ? 'Assign from/to locations' : 'Find and assign From/To'}
      </Button>
      {match.busy ? <Button onClick={match.cancel}>Cancel finding locations</Button> : null}
      {match.pending ? <Button disabled={match.busy || match.summaryLoading || !props.active || !match.storageReady || report?.editing} onClick={() => void match.retry()}>Retry saved location assignment</Button> : null}
    </div>
    {match.busy ? <Spinner size="tiny" label={match.progress ?? 'Finding project From/To locations…'} /> : null}
    {match.summaryLoading ? <Spinner size="tiny" label={match.progress ?? 'Reading saved From/To matching results…'} /> : null}
    {match.error ? <p role="alert">{match.error}</p> : null}
    {match.waitingNames?.length ? <details>
      <summary>Cable names awaiting PathFinder preparation ({match.waitingNames.length})</summary>
      <p>{match.waitingNames.join(' · ')}</p>
    </details> : null}
    {match.notice ? <p role="status">{match.notice}</p> : null}
    {report?.lastSavedName ? <p role="status">Saved location {report.lastSavedName}.</p> : null}
    {!match.busy && !match.summaryLoading && match.progress && !match.complete ? <Caption1>Last progress: {match.progress}</Caption1> : null}
    {match.totalNames > 0 ? <p role="status">
      Searched: {summary.searched} of {match.totalNames}; found in model: {summary.found}; assigned: {summary.assigned}; kept: {summary.preserved}; manual attention: {summary.manualAttention}.
    </p> : null}
    {match.totalNames > 0 ? <p>Not found: {counts.missing}; multiple matches: {counts.ambiguous}; unavailable or hidden: {counts.unavailable}.
      {!match.busy && !match.complete ? ' Partial results; remaining names have no saved matching result.' : ''}
      {' '}Only saved matching results are counted. Found includes multiple or unavailable model matches.
    </p> : null}
    {report?.onShow ? <form aria-label="Search locations and model objects" onSubmit={event => {
      event.preventDefault();
      if (!searchKey || showDisabled) return;
      const exact = matchingAssigned.find(item => normalizeEndpointLocation(item.name) === searchKey);
      const target = exact ?? (matchingAssigned.length === 1 && !matchingProblems.length ? matchingAssigned[0] : undefined);
      if (target) report.onShow?.(target);
      else if (assignedDetails.current) assignedDetails.current.open = true;
    }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBlock: 8 }}>
        <Input type="search" aria-label="Location tag, candidate ID or object name" placeholder="Tag, candidate ID or object name"
          style={{ width: '100%', minWidth: 0 }} maxLength={256} value={query}
          onChange={(_, data) => {
            setQuery(data.value);
            setShown(128);
            setShownAssigned(128);
            if (normalizeEndpointLocation(data.value)) {
              if (assignedDetails.current) assignedDetails.current.open = true;
              if (problemDetails.current) problemDetails.current.open = true;
            }
          }} />
        <Button type="submit" disabled={!searchKey || !matchingAssigned.length || showDisabled}>Search</Button>
        {report.onPreviewObject && props.active && <LocatorObjectSearch key={JSON.stringify([match.owner, query.trim()])}
          query={query.trim()} disabled={Boolean(showDisabled || props.pf.busy)}
          readObjects={props.pf.readObjects} onPreview={report.onPreviewObject} />}
      </div>
      {searchKey && !matchingAssigned.length && !matchingProblems.length ? <p role="status">No matching location in the report.</p> : null}
      {report.showing ? <Spinner size="tiny" label={report.showing} /> : null}
      {report.showMessage ? <p role={report.showMessage.error ? 'alert' : 'status'}>{report.showMessage.text}</p> : null}
      {report.onPreviewObject && report.showMessage && <Button type="button" disabled={showDisabled}
        onClick={() => report.onPreviewObject?.(null)}>Clear 3D preview</Button>}
    </form> : null}
    {problems.length ? <details ref={problemDetails} open={report ? true : undefined}>
      <summary>{report ? 'Unassigned locations' : 'Locations that need attention'} ({searchKey ? `${matchingProblems.length} of ` : ''}{problems.length})</summary>
      {matchingProblems.length > 0 && <ul>{matchingProblems.slice(0, shown).map(item => row(item))}</ul>}
      {shown < matchingProblems.length ? <Button onClick={() => setShown(value => value + 128)}>Show more locations</Button> : null}
    </details> : null}
    {report && assigned.length ? <details ref={assignedDetails}><summary>Assigned locations ({searchKey ? `${matchingAssigned.length} of ` : ''}{assigned.length})</summary>
      {matchingAssigned.length ? <ul>{matchingAssigned.slice(0, shownAssigned).map(item => row(item, true))}</ul> : null}
      {shownAssigned < matchingAssigned.length ? <Button onClick={() => setShownAssigned(value => value + 128)}>Show more locations</Button> : null}
    </details> : null}
  </section>;
}
