import { useEffect, useState, type ReactNode } from 'react';
import { Button, Spinner } from '@fluentui/react-components';
import { accountKeyStatus } from '@/api/accountApiKey';

export function AssistantKeyGate({ token, children }: { token: string; children: ReactNode }) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'missing' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    async function refresh() {
      try {
        const saved = await accountKeyStatus(token, abort.signal);
        if (!abort.signal.aborted) setStatus(saved ? 'ready' : 'missing');
      } catch {
        if (!abort.signal.aborted) setStatus('error');
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      abort.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [token, attempt]);
  if (status === 'ready') return children;
  if (status === 'loading') return <Spinner size="small" label="Checking personal API key" />;
  if (status === 'missing')
    return (
      <p>
        Add your personal OpenAI API key in <a href="/account">Account overview</a> to use
        Assistant.
      </p>
    );
  return (
    <p role="alert">
      Could not verify your API key. <Button onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
    </p>
  );
}
