import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { TOKEN_STORAGE_KEY } from '@/api/session';
import { prepareGvlStage4Recovery } from '@/api/gvlStage4Recovery';

const projectId='da667921-1f13-4c1d-9f87-063d127b98ce';
const planSha='6d194edb58d5e29f1b7020b97e2f447c635a86520db8a68105782ddfc52c3ea3';
const auditSha=import.meta.env.VITE_GVL244_VERIFIED_AUDIT_SHA256 as string;
const expiredPairOnly=import.meta.env.VITE_GVL244_RECOVERY_MODE==='expired-pair';
type Plan=NonNullable<Awaited<ReturnType<typeof prepareGvlStage4Recovery>>>;
type Acknowledgement=Awaited<ReturnType<Plan['submit']>>;
async function verifiedJson(file:File,expected:string,limit:number):Promise<unknown> {
  if(file.size>limit)throw Error('Избраният файл надвишава размера на очакваните проектни данни.');
  const bytes=await file.arrayBuffer();
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  if(digest!==expected)throw Error('Файлът '+file.name+' се различава от проверената версия.');
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}
function Download({ack}:{ack:Acknowledgement}) {
  const [url,setUrl]=useState('');
  useEffect(()=>{
    const link=URL.createObjectURL(new Blob([JSON.stringify(ack,null,2)],{type:'application/json'}));
    setUrl(link);return ()=>URL.revokeObjectURL(link);
  },[ack]);
  const job=ack.jobs[0];
  return <section><h2>WFC прие задачата</h2>
    <p>{job.cableIds.length} кабела · Задача <code>{job.jobId}</code></p>
    <p>Запази потвърждението в папката <code>stage4/cache</code> за крайния отчет.</p>
    {url&&<div className="actions"><a className="button" href={url} download={expiredPairOnly?'expired-pair-submission.json':'recovery-submissions.json'}>Изтегли потвърждението</a></div>}
  </section>;
}
function Recovery(){
  const {user,token,initializing}=useAuth();
  const [packFile,setPackFile]=useState<File|null>(null),[auditFile,setAuditFile]=useState<File|null>(null);
  const [plan,setPlan]=useState<Plan|null>(null),[ack,setAck]=useState<Acknowledgement|null>(null);
  const [busy,setBusy]=useState<'checking'|'submitting'|null>(null),[error,setError]=useState(''),[empty,setEmpty]=useState(false);
  const active=useRef<AbortController|null>(null),locked=useRef(false);
  useEffect(()=>()=>{active.current?.abort();},[token]);
  useEffect(()=>{
    const handler=(e:StorageEvent)=>{if(!token&&e.key===TOKEN_STORAGE_KEY)window.location.reload();};
    window.addEventListener('storage',handler);return ()=>window.removeEventListener('storage',handler);
  },[token]);
  function select(file:File|undefined,kind:'pack'|'audit'){
    active.current?.abort();active.current=null;setPlan(null);setEmpty(false);setError('');
    if(kind==='pack')setPackFile(file??null);else setAuditFile(file??null);
  }
  async function check(){
    if(!token||!user?.isAdmin||!packFile||!auditFile||locked.current)return;
    locked.current=true;setBusy('checking');setPlan(null);setEmpty(false);setError('');
    active.current?.abort();const controller=new AbortController();active.current=controller;
    try{
      const [pack,audit]=await Promise.all([verifiedJson(packFile,planSha,4*1024**2),verifiedJson(auditFile,auditSha,32*1024**2)]);
      const result=await prepareGvlStage4Recovery({projectId,accountId:user.id,token,signal:controller.signal},pack,audit,expiredPairOnly?'expired-pair':'unfinished');
      if(!controller.signal.aborted){setPlan(result);setEmpty(result===null);}
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Проверката е прекъсната.');}
    finally{setBusy(null);locked.current=false;}
  }
  async function submit(){
    if(!plan||locked.current||!user?.isAdmin||!token||active.current?.signal.aborted)return;
    locked.current=true;setBusy('submitting');setError('');
    try{const acknowledged=await plan.submit();setAck(acknowledged);setPlan(null);}
    catch(e){setError(e instanceof Error?e.message:'WFC все още не е потвърдил заявката.');}
    finally{setBusy(null);locked.current=false;}
  }
  const correctOrigin=['localhost','127.0.0.1'].includes(location.hostname)&&location.port==='5181';
  const configured=correctOrigin&&/^[a-f0-9]{64}$/.test(auditSha);
  const disabled=busy!==null||Boolean(ack);
  return <><header><a href="/">WFC Engineering</a></header>
    <main><p className="project">GVL244 · Етап 4</p><h1>{expiredPairOnly?'Изчислени маршрути с изтекло право за запис':'Довършване на преизчисленията'}</h1>
      {!configured?<section>За стартиране е необходима проверената версия за текущия отчет в тестовата среда на WFC.</section>
      :initializing?<p role="status">Проверка на входа…</p>
      :!token||!user?<section><h2>Вход във WFC</h2><p>Влез със същия акаунт, който е присвоил локациите.</p><div className="actions">
        <a href="/login" className="button" target="_blank" rel="noreferrer">Вход в тестовата среда</a>
        <button className="secondary" onClick={()=>window.location.reload()}>Провери входа</button></div></section>
      :!user.isAdmin?<section>За тази операция WFC изисква администраторски права.</section>
      :<section><h2>Проверка на кабелите</h2><p>{expiredPairOnly?'WFC проверява двата кабела, чиито маршрути са изчислени, но срокът за автоматичен запис е изтекъл.':'WFC проверява за кабели с временно прекъснато изчисление и два валидни края.'}</p>
        <label htmlFor="pack">Одобрен пакет за присвояване</label><input type="file" id="pack" accept=".json,application/json" disabled={disabled} onChange={e=>select(e.target.files?.[0],'pack')}/>
        <label htmlFor="audit">Проверен окончателен отчет от първото изчисление</label><input type="file" id="audit" accept=".json,application/json" disabled={disabled} onChange={e=>select(e.target.files?.[0],'audit')}/>
        <div className="actions"><button disabled={disabled||!packFile||!auditFile||Boolean(plan)} onClick={()=>void check()}>{busy==='checking'?'Проверка…':'Провери в WFC'}</button></div>
      </section>}
      {plan&&<section><h2>{plan.resuming?'Възстановяване на започнатата заявка':'Кабели за повторно изчисление'} · {plan.preview.jobs[0].cableIds.length}</h2>
        <div className="actions"><button disabled={disabled} onClick={()=>void submit()}>{busy==='submitting'?'WFC приема заявката…':plan.resuming?'Продължи със същата заявка':'Стартирай преизчислението'}</button></div>
      </section>}
      {empty&&<section role="status">Няма потвърдени кабели за повторно изчисление.</section>}
      {ack&&<Download ack={ack}/>}
      {error&&<section role="alert"><h2>Необходимо е внимание</h2><p className="error">{error}</p></section>}
    </main>
  </>;
}
const root=document.getElementById('root');
if(root)createRoot(root).render(<AuthProvider><Recovery/></AuthProvider>);
