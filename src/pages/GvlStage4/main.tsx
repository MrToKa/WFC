import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { TOKEN_STORAGE_KEY } from '@/api/session';
import { runGvlStage4, type GvlStage4Progress } from '@/api/gvlStage4';

const projectId = 'da667921-1f13-4c1d-9f87-063d127b98ce';
const expectedSha = '6d194edb58d5e29f1b7020b97e2f447c635a86520db8a68105782ddfc52c3ea3';

function StageFour() {
  const {user,token,initializing}=useAuth();
  const [input,setInput]=useState<{name:string; pack:unknown}|null>(null);
  const [checking,setChecking]=useState(false);
  const [running,setRunning]=useState(false);
  const [error,setError]=useState('');
  const [progress,setProgress]=useState<GvlStage4Progress|null>(null);
  const fileVersion=useRef(0);
  const active=useRef<AbortController|null>(null);
  useEffect(()=>()=>{active.current?.abort();},[token]);
  useEffect(()=>{
    const handle=(event:StorageEvent)=>{
      if(!token && event.key===TOKEN_STORAGE_KEY) window.location.reload();
    };
    window.addEventListener('storage',handle);
    return ()=>window.removeEventListener('storage',handle);
  },[token]);

  async function choose(file?:File) {
    const version=++fileVersion.current;
    setInput(null);setError('');setProgress(null);setChecking(Boolean(file));
    if(!file) return;
    try {
      if(file.size>4*1024*1024) throw Error('Избраният файл е твърде голям за пакета на етап 4.');
      const bytes=await file.arrayBuffer();
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
        b=>b.toString(16).padStart(2,'0')).join('');
      if(digest!==expectedSha) throw Error('Избери одобрения файл gvl244-stage4-input.json от папката за етап 4.');
      const pack:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      if(version===fileVersion.current) setInput({name:file.name,pack});
    } catch(e) {
      if(version===fileVersion.current) setError(e instanceof Error?e.message:'Файлът не може да бъде прочетен.');
    } finally {
      if(version===fileVersion.current) setChecking(false);
    }
  }
  async function start() {
    if(!token || !user?.isAdmin || !input || active.current) return;
    const controller=new AbortController();
    active.current=controller;setRunning(true);setError('');
    try {
      const result=await runGvlStage4({projectId,token,accountId:user.id,pack:input.pack,
        onProgress:setProgress,signal:controller.signal});
      setProgress(result);
    } catch(e) {setError(e instanceof Error?e.message:'WFC прекъсна операцията.');}
    finally {active.current=null;setRunning(false);}
  }

  const complete=progress!==null && progress.assigned===progress.total;
  return <>
    <header><a href="/">WFC Engineering</a></header>
    <main>
      <p className="project">Проект GVL244 · Етап 4</p>
      <h1>Присвояване на локации</h1>
      {initializing ? <p role="status">Проверка на достъпа до WFC…</p>
        : !token || !user ? <section>
          <h2>Вход във WFC</h2>
          <p>Влез в тестовата среда с акаунт с права за присвояване на локации.</p>
          <div className="controls"><a className="action" href="/login" target="_blank" rel="noreferrer">Вход в тестовата среда</a>
          <button className="secondary" onClick={()=>window.location.reload()}>Провери входа</button></div>
        </section> : !user.isAdmin ? <section><h2>Достъп за присвояване</h2><p>За тази операция WFC изисква администраторски права. Текущият акаунт няма тези права.</p></section>
        : <section>
          <h2>279 готови локации</h2>
          <p>75 локации остават за проверка. WFC ще преизчисли засегнатите кабели с валидни From и To.</p>
          <label htmlFor="local-package">Локален пакет за присвояване</label>
          <input id="local-package" type="file" accept=".json,application/json" disabled={running||complete} onChange={e=>void choose(e.target.files?.[0])}/>
          <p className="muted" role="status">{checking?'Проверка на файла…':input?'Потвърден пакет: '+input.name:'Избери gvl244-stage4-input.json.'}</p>
          <div className="controls"><button disabled={!input||checking||running||complete} onClick={()=>void start()}>
            {running?'Присвояване…':complete?'Присвояването приключи':progress?'Продължи присвояването':'Старт'}
          </button></div>
        </section>}
      {progress && <section className="progress"><h2>Изпълнение</h2>
        <dl className="pairs"><dt>Потвърдени назначения</dt><dd>{progress.assigned} / {progress.total}</dd></dl>
        {progress.currentName && <p>Текуща локация <strong>{progress.currentName}</strong></p>}
        {complete && <p>WFC прие назначенията. Завършените изчисления се отчитат по резултатите на Routing Engine.</p>}
      </section>}
      {error && <section role="alert"><h2>Необходимо е внимание</h2><p className="error">{error}</p></section>}
    </main>
  </>;
}
const root=document.getElementById('root');
if(root) createRoot(root).render(<AuthProvider><StageFour/></AuthProvider>);
