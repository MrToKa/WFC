import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Input,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { Dismiss20Regular, Search20Regular } from '@fluentui/react-icons';
import { useLocation, useMatch, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { useAuth } from '@/context/AuthContext';
import { commonTools, matches, searchCatalogs, searchProject, type Scope } from './globalSearch';

const styles = makeStyles({
  stack: { display: 'grid', gap: '8px', minWidth: 0 },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '6px',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
    padding: '8px 0',
    overflowWrap: 'anywhere',
  },
  meta: { color: tokens.colorNeutralForeground2, fontSize: tokens.fontSizeBase200 },
  actions: { display: 'flex', flexWrap: 'wrap', gap: '4px' },
  results: { overflowY: 'auto', maxHeight: '52vh' },
});

export function GlobalSearch() {
  const { user, token } = useAuth();
  const id = z.string().uuid().safeParse(useMatch('/projects/:projectId/*')?.params.projectId);
  const projectId = id.success ? id.data.toLowerCase() : undefined;
  const { key } = useLocation();
  return user && token ? (
    <SearchButton
      key={JSON.stringify([key, projectId, user.id, user.role, user.isAdmin, token])}
      user={user}
      token={token}
      projectId={projectId}
    />
  ) : null;
}

function SearchButton(initialScope: Scope) {
  // The key above remounts this button on every identity, access or route change.
  const [scope] = useState(initialScope);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        (event.code === 'KeyK' || event.key.toLowerCase() === 'k')
      ) {
        event.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  return (
    <>
      <Button
        icon={<Search20Regular />}
        aria-keyshortcuts="Control+k Meta+k"
        onClick={() => setOpen(true)}
      >
        Search · Ctrl+K
      </Button>
      {open && (
        <Dialog open onOpenChange={(_, data) => setOpen(data.open)}>
          <DialogSurface>
            <SearchContent scope={scope} close={() => setOpen(false)} />
          </DialogSurface>
        </Dialog>
      )}
    </>
  );
}

function SearchContent({ scope, close }: { scope: Scope; close: () => void }) {
  const css = styles();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(40);
  const [hits, setHits] = useState(() => commonTools(scope.user));
  const [projectPending, setProjectPending] = useState(!!scope.projectId);
  const [catalogPending, setCatalogPending] = useState(false);
  const [catalogRequested, setCatalogRequested] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  useEffect(() => {
    const { signal, abort } = newController();
    searchProject(scope, signal, (batch) => {
      if (!signal.aborted) setHits((previous) => previous.concat(batch));
    })
      .catch(() => {
        if (!signal.aborted)
          setWarnings((old) => [...old, 'Some project results are unavailable.']);
      })
      .finally(() => {
        if (!signal.aborted) setProjectPending(false);
      });
    return abort;
  }, [scope]);
  useEffect(() => {
    if (!catalogRequested) return;
    const { signal, abort } = newController();
    searchCatalogs(scope, signal, (batch) => {
      if (!signal.aborted) setHits((previous) => previous.concat(batch));
    })
      .catch(() => {
        if (!signal.aborted)
          setWarnings((old) => [...old, 'Some catalog results are unavailable.']);
      })
      .finally(() => {
        if (!signal.aborted) setCatalogPending(false);
      });
    return abort;
  }, [catalogRequested, scope]);
  const results = useMemo(() => matches(hits, query), [hits, query]);
  const pending = projectPending || catalogPending;
  const go = (to: string) => {
    close();
    navigate(to);
  };
  return (
    <DialogBody>
      <DialogTitle
        action={
          <Button
            appearance="subtle"
            aria-label="Close search"
            icon={<Dismiss20Regular />}
            onClick={close}
          />
        }
      >
        Search
      </DialogTitle>
      <DialogContent className={css.stack}>
        <Input
          ref={input}
          aria-label="Search"
          placeholder={
            scope.projectId ? 'Search this project and tools' : 'Search tools or open a project'
          }
          value={query}
          onChange={(_, data) => {
            setQuery(data.value);
            setLimit(40);
            if (!catalogRequested && data.value.trim()) {
              setCatalogRequested(true);
              setCatalogPending(true);
            }
          }}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.nativeEvent.isComposing &&
              !pending &&
              query.trim() &&
              results.length
            )
              go(results[0].actions[0].to);
          }}
        />
        <div role="status" className={css.meta}>
          {pending
            ? 'Searching…'
            : results.length === 0
              ? 'No results'
              : results.length + ' results'}{' '}
          {warnings.join(' ')}
        </div>
        <div className={css.results} key={query}>
          {results.slice(0, limit).map((hit) => (
            <div key={hit.actions[0].to} className={css.row}>
              <div>
                <strong>{hit.name}</strong>
                <div className={css.meta}>
                  {hit.type} · {hit.project || 'Global'}
                </div>
                {hit.terms?.length ? (
                  <div className={css.meta}>{hit.terms.slice(0, 2).join(' · ')}</div>
                ) : null}
              </div>
              <div className={css.actions}>
                {hit.actions.map((action) => (
                  <Button
                    key={action.to}
                    size="small"
                    aria-label={action.label + ' · ' + hit.name}
                    onClick={() => go(action.to)}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            </div>
          ))}
          {results.length > limit && (
            <Button onClick={() => setLimit(limit + 40)}>More results</Button>
          )}
        </div>
      </DialogContent>
    </DialogBody>
  );
}

function newController() {
  const controller = new AbortController();
  return { signal: controller.signal, abort: () => controller.abort() };
}
