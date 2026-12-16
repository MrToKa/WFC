import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Checkbox, Field, Input, Select, Spinner } from '@fluentui/react-components';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { request } from '@/api/http';
import type { Cable } from '@/api/types';
import type { WorkspaceState, AssistantProposal } from '../../shared/projectAssistant';

type Props = {
  projectId: string; token: string; writable: boolean; admin: boolean;
  cables: Cable[]; cableError: string | null; cablesLoading: boolean;
};
type RecheckResult = {
  checked: number; assigned: number; replaced?: number; preserved: number; review: number; failed: number;
  errors?: {id: string; code: string}[];
  proposals: AssistantProposal[];
  requestUsage: { tokens: number; estimatedUsd: number };
};

const normalize = (name: string) => name.normalize('NFC').trim().toUpperCase();
const changedObject = (p: AssistantProposal) =>
  p.existingModelObjectId != null && p.localModel != null && p.existingModelObjectId !== p.localModel.dbId;
const usd = new Intl.NumberFormat('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const quantity = (count: number, unit: 'suggestion' | 'token') =>
  `${count.toLocaleString('en-GB')} ${unit}${count === 1 ? '' : 's'}`;
const pageSize = 30;
const errorMessage = (e: unknown) => e instanceof Error ? e.message : 'Verification failed.';

export function ProjectLocationReview({ projectId, token, writable, admin, cables, cableError, cablesLoading }: Props) {
  const base = '/api/projects/' + projectId + '/assistant';
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [jobId, selectJob] = useState('');
  const [tag, setTag] = useState('');
  const [replaceConflicting, setReplaceConflicting] = useState(false);
  const [providerReview, setProviderReview] = useState(false);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<RecheckResult | null>(null);
  const reload = useCallback(() => request<WorkspaceState>(base, { token }), [base, token]);
  useEffect(() => {
    let live = true;
    reload().then(data => { if (live) setWorkspace(data); })
      .catch(e => { if (live) setError(errorMessage(e)); });
    return () => { live = false; };
  }, [reload]);

  const jobs = workspace?.jobs.filter(j => j.status === 'review' && j.follow_up_mode !== 'results' && j.proposals.length) ?? [];
  const job = jobs.find(j => j.id === jobId) ?? jobs[0];
  const inventory = useMemo(() => {
    const groups = new Map<string, { name: string; cables: Set<string> }>();
    for (const cable of cables) {
      if (cable.projectId !== projectId) continue;
      for (const endpoint of [cable.fromLocation, cable.toLocation]) {
        if (!endpoint?.trim()) continue;
        const key = normalize(endpoint);
        const group = groups.get(key) ?? { name: endpoint, cables: new Set<string>() };
        group.cables.add(cable.tag || String(cable.cableId));
        groups.set(key, group);
      }
    }
    return groups;
  }, [cables, projectId]);
  const [params] = useSearchParams();
  const navigation = useLocation();
  const requested = params.get('location');
  const target = requested ? inventory.get(normalize(requested))?.name : undefined;
  const inventoryPanel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!target || !inventoryPanel.current) return;
    setTag(target);
    setPage(0);
    setResult(null);
    setReplaceConflicting(false);
    setProviderReview(false);
    inventoryPanel.current.open = true;
    inventoryPanel.current.scrollIntoView?.({ block: 'center' });
    inventoryPanel.current.focus({ preventScroll: true });
  }, [target, navigation.key]);
  const query = normalize(tag);
  const proposals = job?.proposals ?? [];
  const selected = query ? proposals.filter(p => normalize(p.tag) === query) : proposals;
  // Object matches narrow the list only. A check must still use an exact location tag.
  const visible = proposals.filter(p => !query || [
    p.tag, p.target, p.localModel?.modelName, p.localModel?.rackName, p.localModel?.dbId,
    p.dbId, p.existingModelObjectId, ...p.candidates,
  ].some(value => value != null && normalize(String(value)).includes(query)));
  const canCheck = Boolean(writable && job && workspace?.modelVersionId && selected.length && !busy);
  const useOpenAI = admin && providerReview;
  const lastPage = Math.max(0, Math.ceil(visible.length / pageSize) - 1);
  const index = Math.min(page, lastPage);
  async function recheck(autoApply: boolean) {
    if (!canCheck || !job || (autoApply && !admin)) return;
    setBusy(true); setError(''); setResult(null);
    try {
      const receipt = await request<RecheckResult>(base + '/jobs/' + job.id + '/recheck', {
        token, method: 'POST', body: {
          autoApply,
          ...(query && { tag: selected[0].logicalTag ?? selected[0].tag }),
          ...(useOpenAI && { providerReview: true }),
          ...(autoApply && admin && replaceConflicting && { replaceConflicting: true }),
        },
      });
      setResult(receipt);
      if (autoApply) { setReplaceConflicting(false); setProviderReview(false); }
      setWorkspace(await reload());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return <section aria-label="Location review" style={{ display: 'grid', gap: 12, paddingBlock: 16, maxWidth: 1100, gridTemplateColumns: 'minmax(0, 1fr)', overflowWrap: 'anywhere' }}>
    <h2>Location review</h2>
    {error && <p role="alert">{error}</p>}
    <details ref={inventoryPanel} tabIndex={-1}>
      <summary>From/To locations in the cable list ({inventory.size})</summary>
      {cablesLoading && <Spinner size="small" label="Loading cables" />}
      {cableError && <p role="alert">{cableError}</p>}
      {!job && tag && <Button onClick={() => setTag('')}>Show all locations</Button>}
      <ul>{[...inventory.values()].filter(v => !query || normalize(v.name).includes(query)).map(v =>
        <li key={v.name}><b>{v.name}</b> · {[...v.cables].join(', ')}</li>)}</ul>
    </details>
    {!workspace && !error && <Spinner label="Loading saved analyses" />}
    {workspace && !job && <p>No completed analysis contains suggestions. <Link to={'/projects/' + projectId + '?tab=locator&assistant=open#project-assistant'}>Open project documents and analyses</Link></p>}
    {job && <>
      <Field label="Saved analysis"><Select value={job.id} disabled={busy} onChange={(_,d) => {
        selectJob(d.value); setPage(0); setTag(''); setReplaceConflicting(false); setProviderReview(false); setResult(null); setError('');
      }}>{jobs.map(j => <option key={j.id} value={j.id}>
        {new Date(j.created_at).toLocaleString('en-GB')} · {quantity(j.proposals.length, 'suggestion')}
      </option>)}</Select></Field>
      <p>Estimated total cost of the selected analysis · {usd.format(job.estimated_usd)} USD</p>
      <Field label="Location tag" hint={writable
        ? 'Filter by location tag, object name or ID. Enter an exact tag to check one location or leave it blank to check all suggestions.'
        : 'Filter by location tag, object name or ID.'}>
        <Input value={tag} maxLength={500} disabled={busy} onChange={(_,d) => { setTag(d.value); setReplaceConflicting(false); setProviderReview(false); setPage(0); setResult(null); }} />
      </Field>
      {query && !visible.length && <p>No suggestions match this location or object.</p>}
      {writable && query && visible.length > 0 && !selected.length && <p>Enter an exact location tag to enable checking.</p>}
      {workspace && !workspace.modelVersionId && <p>Select an active 3D model for this project.</p>}
      {writable && admin && <Checkbox checked={providerReview} disabled={!canCheck}
        onChange={(_,d) => setProviderReview(d.checked === true)}
        label="Send location data and 3D model candidates to OpenAI for object selection." />}
      {writable && admin && <Checkbox checked={replaceConflicting} disabled={!canCheck}
        onChange={(_,d) => setReplaceConflicting(d.checked === true)}
        label="Replace the existing link if verification identifies a different 3D object." />}
      {writable && admin && selected.length > 0 && <p>
        Checking alone leaves links unchanged. Assigning a location affects all cables that share it.
      </p>}
      {writable && <div style={{display:'flex',flexWrap:'wrap',gap:8}}>
        <Button disabled={!canCheck} onClick={() => void recheck(false)}>{useOpenAI ? 'Check with OpenAI' : 'Check locally'} ({selected.length})</Button>
        {admin && <Button appearance="primary" disabled={!canCheck} onClick={() => void recheck(true)}>
          {useOpenAI ? 'Check with OpenAI and assign confirmed matches' : 'Check and assign unambiguous matches'} ({selected.length})
        </Button>}
      </div>}
      {busy && <Spinner size="small" label={useOpenAI ? 'Checking with OpenAI' : 'Checking the current model'} />}
      {result && <div role="status">
        Checked {result.checked} · Newly assigned {result.assigned - (result.replaced ?? 0)} · Replaced {result.replaced ?? 0} · Preserved {result.preserved} · Ready {Math.max(0,result.checked-result.assigned-result.preserved-result.review-result.failed)} · For review {result.review} · Errors {result.failed}
        {result.requestUsage && <p>OpenAI usage for this check · {quantity(result.requestUsage.tokens, 'token')} · estimated cost {usd.format(result.requestUsage.estimatedUsd)} USD</p>}
        {result.proposals.some(changedObject) && <p>Checked locations where the proposed object differs from the previous one · {result.proposals.filter(changedObject).length}</p>}
        {!!result.errors?.length && <ul aria-label="Assignment errors">{result.errors.map(e =>
          <li key={e.id}>{result.proposals.find(p => p.id === e.id)?.tag ?? e.id} · {e.code}</li>)}</ul>}
      </div>}
      <p>{quantity(visible.length, 'suggestion')} · {Object.keys(job.applied).length} saved for this job</p>
      {visible.slice(index*pageSize,(index+1)*pageSize).map(p => {
        const current = result?.proposals?.find(row => row.id === p.id) ?? p;
        const assigned = Boolean(job.applied[current.id]);
        const conflict = changedObject(current);
        const failure = result?.errors?.find(e => e.id === current.id);
        return <details key={p.id}>
          <summary><b>{p.tag}</b> → {current.target} · {failure ? 'Assignment error · ' + failure.code : conflict
            ? (assigned && current.reason !== 'Existing assignment preserved' ? 'Link replaced' : 'Conflict with existing link')
            : (assigned ? 'Assigned' : current.reason)}</summary>
          {conflict && <p><b>Previous object ID {current.existingModelObjectId} → Proposed object ID {current.localModel?.dbId}</b></p>}
          {current.providerDecision && <p><b>{current.providerDecision.objectId == null
            ? 'OpenAI left the location for review'
            : 'OpenAI selected object ID ' + current.providerDecision.objectId}</b> · {current.providerDecision.reason}</p>}
          <p>{current.evidence} · {current.file}, p. {current.page}</p>
          {current.localModel && <p>{current.localModel.modelName} · ID {current.localModel.dbId}
            {' · Rack '}{current.localModel.rackName} · ID {current.localModel.rackDbId}</p>}
          {current.candidates.length > 0 && <p>Model candidates · {current.candidates.join(', ')}</p>}
          {current.dbId != null && <p>Model object · {current.dbId}</p>}
          {current.point && <p>Position (m) · {current.point.join(', ')}</p>}
        </details>;
      })}
      {lastPage>0 && <div><Button disabled={index===0} onClick={() => setPage(index-1)}>Previous</Button>
        {' '}{index+1} / {lastPage+1}{' '}
        <Button disabled={index===lastPage} onClick={() => setPage(index+1)}>Next</Button></div>}
    </>}
  </section>;
}
