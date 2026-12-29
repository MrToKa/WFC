import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  pilotPageSize,
  type PilotField,
  type PilotPage,
  type PilotSession,
} from '../../shared/cablePilot';

const labels: Record<PilotField, string> = {
  cableId: 'Cable no.',
  revision: 'Revision',
  tag: 'Tag',
  typeName: 'Type',
  fromLocation: 'From',
  toLocation: 'To',
};

function Sheet({ session, end }: { session: PilotSession; end: (message: string) => void }) {
  const [sort, setSort] = useState<PilotField>('cableId');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [text, setText] = useState('');
  const [q, setQuery] = useState('');
  const [data, setData] = useState<PilotPage | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    if (text.trim() === q) return;
    const timer = setTimeout(() => {
      setData(null);
      setQuery(text.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [text, q]);
  useEffect(() => {
    const clear = () => {
      setData(null);
      setVisible(false);
    };
    const resume = () => {
      if (document.hidden) clear();
      else if (Date.now() >= session.expiresAt) end('Your session has ended.');
      else {
        setVisible(true);
        setRefresh((n) => n + 1);
      }
    };
    const tick = setInterval(() => setRefresh((n) => n + 1), 20000);
    const timeout = setTimeout(
      () => end('Your session has ended.'),
      Math.max(0, session.expiresAt - Date.now()),
    );
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pagehide', clear);
    window.addEventListener('pageshow', resume);
    return () => {
      clearInterval(tick);
      clearTimeout(timeout);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('pageshow', resume);
    };
  }, [session, end]);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ q, sort, direction, page: String(page) });
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const response = await fetch('/api/projects/' + session.projectId + '/cables?' + params, {
          headers: session.token ? { Authorization: 'Bearer ' + session.token } : {},
          signal: controller.signal,
          cache: 'no-store',
          redirect: 'error',
        });
        if (response.status === 429 && !controller.signal.aborted) {
          setData(null);
          retry = setTimeout(() => setRefresh((n) => n + 1), 2000);
          return;
        }
        if (!response.ok) throw Error();
        const result: PilotPage = await response.json();
        if (!controller.signal.aborted) {
          if (page > 1 && !result.cables.length) setPage(1);
          else setData(result);
        }
      } catch {
        if (!controller.signal.aborted) end('Access could not be verified. Please sign in again.');
      }
    };
    const timeout = setTimeout(() => {
      controller.abort();
      end('Connection lost. Please sign in again.');
    }, 12000);
    void load().finally(() => clearTimeout(timeout));
    return () => {
      clearTimeout(timeout);
      clearTimeout(retry);
      controller.abort();
    };
  }, [session, sort, direction, q, page, refresh, visible, end]);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pilotPageSize));
  return (
    <main className="sheet">
      <div className="title">
        <div>
          <p className="eyebrow">{data ? 'Project ' + data.projectNumber : 'Project'}</p>
          <h1>Cable list</h1>
        </div>
        <label>
          Search cables
          <input
            type="search"
            maxLength={120}
            placeholder="Search visible columns"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
      </div>
      <div className="grid">
        <div className="scroll">
          <table aria-label="Cable list">
            <thead>
              <tr>
                {session.fields.map((field) => (
                  <th
                    key={field}
                    scope="col"
                    aria-sort={
                      sort === field ? (direction === 'asc' ? 'ascending' : 'descending') : 'none'
                    }
                  >
                    <button
                      onClick={() => {
                        setDirection(sort === field && direction === 'asc' ? 'desc' : 'asc');
                        setSort(field);
                        setPage(1);
                        setData(null);
                      }}
                    >
                      {labels[field]}{' '}
                      <span aria-hidden="true">
                        {sort === field ? (direction === 'asc' ? '↑' : '↓') : '↕'}
                      </span>
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data?.cables.map((row, index) => (
                <tr key={index}>
                  {session.fields.map((field) => (
                    <td key={field}>{row[field] ?? '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data && (
          <p className="empty" role="status">
            Loading cable list…
          </p>
        )}
        {data && !data.total && (
          <p className="empty" role="status">
            {q ? 'No matching cables.' : 'No cables in this project.'}
          </p>
        )}
        {data && (
          <footer>
            <span aria-live="polite">
              {data.total} {data.total === 1 ? 'cable' : 'cables'}
            </span>
            <div>
              <button
                disabled={page === 1}
                onClick={() => {
                  setPage(page - 1);
                  setData(null);
                }}
              >
                Previous
              </button>
              <span>
                Page {page} of {pages}
              </span>
              <button
                disabled={page >= pages}
                onClick={() => {
                  setPage(page + 1);
                  setData(null);
                }}
              >
                Next
              </button>
            </div>
          </footer>
        )}
      </div>
    </main>
  );
}

export function CablePilot() {
  const [session, setSession] = useState<PilotSession | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<'entra' | 'local-test'>();
  useEffect(() => {
    const controller = new AbortController();
    async function init() {
      try {
        const response = await fetch('/api/auth/session', {
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (data.mode !== 'entra' && data.mode !== 'local-test') throw Error();
        if (controller.signal.aborted) return;
        setMode(data.mode);
        if (new URLSearchParams(location.search).has('denied')) {
          setError('Sign-in was not approved. Contact your pilot administrator.');
          history.replaceState(null, '', '/');
        } else if (data.mode === 'entra' && data.session) setSession(data.session);
      } catch {
        if (!controller.signal.aborted) setError('Sign-in is unavailable. Please reload the page.');
      }
    }
    void init();
    return () => controller.abort();
  }, []);
  const end = useCallback(
    (message: string) => {
      setSession(null);
      setError(message);
      if (session)
        void fetch('/api/auth/logout', {
          method: 'POST',
          headers: session.token
            ? { Authorization: 'Bearer ' + session.token }
            : { 'X-WFC-Logout': '1' },
          redirect: 'error',
          keepalive: true,
        }).catch(() => undefined);
    },
    [session],
  );
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || mode !== 'local-test') return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError('');
    try {
      const result = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: data.get('email'), password: data.get('password') }),
        redirect: 'error',
        cache: 'no-store',
      });
      if (!result.ok) throw Error();
      const user: PilotSession = await result.json();
      if (!user.token || !user.fields || !user.projectId || !user.expiresAt) throw Error();
      setSession(user);
    } catch {
      setError('Unable to sign in. Check your credentials and pilot access.');
    } finally {
      form.reset();
      setBusy(false);
    }
  }
  return (
    <>
      <header>
        <div>
          <strong>WFC</strong>
          <span> Cable list pilot</span>
        </div>
        {session && (
          <div>
            <span className="badge">Read only</span>
            <button onClick={() => end('')}>Sign out</button>
          </div>
        )}
      </header>
      {session ? (
        <Sheet session={session} end={end} />
      ) : (
        <main className="login">
          <form onSubmit={login}>
            <p className="eyebrow">Read-only access</p>
            <h1>Sign in</h1>
            <p>Use your pilot account to view the cable list for your assigned project.</p>
            {mode === 'local-test' && (
              <>
                <label>
                  Email
                  <input type="email" name="email" autoComplete="username" required />
                </label>
                <label>
                  Password
                  <input type="password" name="password" autoComplete="current-password" required />
                </label>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            {mode === 'local-test' && (
              <button disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
            )}
            {mode === 'entra' && (
              <button type="button" onClick={() => location.assign('/api/auth/entra')}>
                Sign in with Microsoft
              </button>
            )}
            {!mode && !error && <p role="status">Checking your session…</p>}
          </form>
        </main>
      )}
    </>
  );
}
