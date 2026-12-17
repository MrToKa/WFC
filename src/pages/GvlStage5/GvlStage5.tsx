import { useEffect, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { Button, Input, Spinner } from '@fluentui/react-components';
import { useAuth } from '@/context/AuthContext';
import { GVL_PILOT_ID } from './pilotId';
import { readPilotReport, type PilotReport } from './report';
import { label, scopeLabels } from './reportLabels';
import './review.css';

const pageSize = 25;
function DocumentRefs({items}: {items: {source:string;page:number|null}[]}) {
  return items.map((d,i)=><span className="pilot-line" key={i}>{d.source}{d.page!=null && ` · p. ${d.page}`}</span>);
}
const tabs = ['Locations to review', 'Cables to review', 'Assignment history'] as const;
type Section = (typeof tabs)[number];
type CableRef = {id:string; tag:string|null};
function CableLink({ project, cable }: {project: string; cable: CableRef}) {
  return <Link to={`/projects/${encodeURIComponent(project)}/cables/${encodeURIComponent(cable.id)}`}>{cable.tag || cable.id}</Link>;
}

export function ReviewWorkspace({ report }: {report: PilotReport}) {
  const [section, setSection] = useState<Section>(tabs[0]);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const q = query.trim().toLowerCase();
  const matches = (...fields: (string | number | null)[]) => fields.some(s => String(s ?? '').toLowerCase().includes(q));
  const project = report.projectId;
  const summary = report.summary;
  const locations = report.unresolved.filter(item => matches(item.name, item.reason, label(item.reason), item.status,
    ...item.cables.map(c => c.tag || c.id), ...item.candidates.flatMap(c => [c.tag,...c.objectIds])));
  const blocked = report.routingBlocked.filter(c => matches(c.tag || c.id, c.from, c.to, c.reason, label(c.reason)));
  const audit = (report.audit ?? report.assigned).filter(i => matches(i.name, i.equipmentTag ?? null, i.status, label(i.status), i.evidence, label(i.evidence), i.receiptId, i.jobId, ...i.objectIds));
  const sets = { [tabs[0]]: locations, [tabs[1]]: blocked, [tabs[2]]: audit };
  const total = sets[section].length;
  const offset = page * pageSize;
  return <>
    <p className="pilot-scope"><strong>{scopeLabels[report.scopeStatus]}</strong> · {new Date(report.capturedAt).toLocaleString('en-GB')}<br/>{report.modelLabel}</p>
    <dl className="pilot-summary">
      {([['Assigned locations',summary.assigned],['Preserved locations',summary.preserved],
        ['Locations to review',summary.unresolved],['Routed cables',summary.routed],
        ['Unrouted cables',summary.unrouted],['Protected manual routes',summary.manualProtected]] as const).map(([label,n]) =>
        <div key={label}><dt>{label}</dt><dd>{n.toLocaleString('en-GB')}</dd></div>)}
    </dl>
    {(summary.otherReady ?? 0)>0 && <p>Other valid project assignments: {summary.otherReady}.</p>}
    <p>Total {summary.locations} locations and {summary.cables} cables. Changed tags: {summary.changedTags}.</p>
    <details className="pilot-item">
      <summary><strong>Pilot checks and costs</strong></summary>
      {report.quality ? <div>
        <p>Data as of {new Date(report.quality.capturedAt).toLocaleString('en-GB')} · model {report.quality.modelVersionId}</p>
        <dl className="pilot-audit">
          <div><dt>Pages analyzed</dt><dd>{report.quality.pagesAnalyzed} of {report.quality.pagesTotal}</dd></div>
          <div><dt>Locations checked</dt><dd>{report.quality.locationsChecked}, including {report.quality.verifiedBindings} confirmed and {report.quality.reviewLocations} to review</dd></div>
          <div><dt>Successful automatic checks</dt><dd>{report.quality.checksPassed} of {report.quality.checksTotal}</dd></div>
          <div><dt>Requests to OpenAI</dt><dd>{report.quality.apiAttempts}</dd></div>
          <div><dt>Estimated cost</dt><dd>{report.quality.estimatedUsd.toLocaleString('en-GB', {maximumFractionDigits: 4})} USD with a budget of {report.quality.ceilingUsd} USD</dd></div>
          <div><dt>Share of cached results in reported analyses</dt><dd>{report.quality.cacheHitRate === null ? 'No data' : report.quality.cacheHitRate.toLocaleString('en-GB', {style: 'percent', maximumFractionDigits: 1})}</dd></div>
        </dl>
      </div> : <p>No verified quality report is available for this pilot.</p>}
    </details>
    <nav aria-label="Report sections" className="pilot-tabs">
      {tabs.map(tab => <Button key={tab} appearance={section===tab?'primary':'subtle'} aria-pressed={section===tab}
        onClick={()=>{setSection(tab);setPage(0);setQuery('');}}>{tab}</Button>)}
    </nav>
    <h2>{section}</h2>
    <div className="pilot-tools"><Input aria-label="Search this section" placeholder="Search this section" value={query}
      onChange={(_,d)=>{setQuery(d.value);setPage(0);}}/>
      <span role="status">{total ? `${offset+1}–${Math.min(total,offset+pageSize)} of ${total}` : '0 results'}</span></div>
    {total===0 && <p>{q ? 'No matches found.' : 'No records in this section.'}</p>}
    {section===tabs[0] && locations.slice(offset,offset+pageSize).map(item=><details className="pilot-item" key={item.locationId||item.name}>
      <summary><strong>{item.name}</strong><span>{label(item.reason)}</span></summary>
      <div><p><b>Next action</b><br/>{item.nextAction}</p>
        <p><b>Cables and endpoints</b><br/>{item.cables.map(c=><span className="pilot-cable" key={c.id+c.side}><CableLink project={project} cable={c}/> ({c.side})</span>)}</p>
        {Boolean(item.conflictingCableLoops?.length) && <p><b>Conflicting loops</b><br/>{item.conflictingCableLoops!.join(', ')}</p>}
        <p><b>Model candidates</b><br/>{item.candidates.length ? item.candidates.map((c,i)=><span className="pilot-line" key={i}>{c.tag || 'Object'}{c.objectIds.length>0 && ` · ID ${c.objectIds.join(', ')}`}</span>) : 'No confirmed candidate.'}</p>
        <p><b>Document evidence</b><br/>{item.documents.length ? <DocumentRefs items={item.documents}/> : 'No document specified.'}</p>
      </div></details>)}
    {section===tabs[1] && total>0 && <div className="pilot-scroll"><table><thead><tr><th>Cable</th><th>From</th><th>To</th><th>Reason</th></tr></thead><tbody>
      {blocked.slice(offset,offset+pageSize).map(c=><tr key={c.id}><td><CableLink project={project} cable={c}/></td><td>{c.from||'—'}</td><td>{c.to||'—'}</td><td>{label(c.reason)}{c.latestJobId && <details><summary>Latest job</summary><p>{c.latestJobMessage}</p><code>{c.latestJobStatus} · {c.latestJobId}</code></details>}</td></tr>)}
    </tbody></table></div>}
    {section===tabs[2] && audit.slice(offset,offset+pageSize).map(item=><details key={item.locationId} className="pilot-item">
      <summary><strong>{item.name}</strong><span>{label(item.status)}</span></summary><div><p>{label(item.evidence)}{item.equipmentTag && ` · ${item.equipmentTag}`}</p>
        {Boolean(item.documents?.length) && <p><DocumentRefs items={item.documents!}/></p>}
        <dl className="pilot-audit">{([['Model objects',item.objectIds.join(', ')],['Assignment',item.bindingId],
          ['Confirmation',item.receiptId],['Affected cables (ID)',item.impactId],['Automatic save',item.dispatchStatus ?? 'No recorded status'],['Initial job',item.jobStatus && item.jobId ? `${item.jobStatus} · ${item.jobId}` : item.jobId]] as const).map(([label,value])=>
          <div key={label}><dt>{label}</dt><dd>{value || 'None recorded ID'}</dd></div>)}</dl></div></details>)}
    {total>pageSize && <div className="pilot-tools"><Button disabled={page===0} onClick={()=>setPage(p=>p-1)}>Previous</Button>
      <Button disabled={offset+pageSize>=total} onClick={()=>setPage(p=>p+1)}>Next</Button></div>}
  </>;
}

export function PilotPage({ projectId, token }: {projectId:string; token:string}) {
  const [report,setReport] = useState<PilotReport|null>(null);
  const [error,setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    setReport(null);setError('');setExportError('');
    readPilotReport(projectId,token,controller.signal).then(value=>{
      if (!controller.signal.aborted) setReport(value);
    }).catch(e=>{if(!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Loading failed.');});
    return ()=>controller.abort();
  },[projectId,token,revision]);

  async function exportReport(targetDocument: Document) {
    if (!report || exporting) return;
    setExporting(true);
    setExportError('');
    try {
      const { downloadPilotReport } = await import('./exportPilotReport');
      await downloadPilotReport(report, targetDocument);
    } catch (error) {
      console.error('Failed to export pilot report', error);
      setExportError('Could not export the report. Try again.');
    } finally {
      setExporting(false);
    }
  }

  return <section className="pilot-review" aria-labelledby="pilot-title">
    <header><h2 id="pilot-title">Pilot report</h2>
      <div className="pilot-tools">
        <Button disabled={(!report && !error) || exporting} onClick={()=>refresh(n=>n+1)}>Refresh report</Button>
        <Button appearance="primary" disabled={!report || exporting}
          onClick={(event) => void exportReport(event.currentTarget.ownerDocument)}>
          {exporting ? 'Preparing Excel file…' : 'Export to Excel Excel'}
        </Button>
      </div>
    </header>
    {exportError && <p role="alert">{exportError}</p>}
    {error ? <p role="alert">{error}</p> : report ? <ReviewWorkspace report={report}/> : <Spinner label="Loading report…"/>}
  </section>;
}
export function GvlStage5() {
  const {projectId} = useParams();
  const {user,token} = useAuth();
  if(!projectId || projectId!==GVL_PILOT_ID || !user?.isAdmin || !token) return <p role="alert">Report unavailable.</p>;
  return <Navigate replace to={`/projects/${projectId}?tab=locator&panel=pilot`} />;
}
