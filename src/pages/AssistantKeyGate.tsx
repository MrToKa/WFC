import { useEffect, useState, type ReactNode } from 'react';
import { accountKeyStatus } from '@/api/accountApiKey';

export function AssistantKeyGate({ token, children }: { token: string; children: ReactNode }) {
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    let pending: AbortController | undefined;
    async function refresh() {
      pending?.abort();
      const abort = new AbortController();
      pending = abort;
      try {
        const saved = await accountKeyStatus(token, abort.signal);
        if (!abort.signal.aborted) setConfigured(saved);
      } catch {
        if (!abort.signal.aborted) setConfigured(false);
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      pending?.abort();
      window.removeEventListener('focus', refresh);
    };
  }, [token]);
  return configured ? children : null;
}
