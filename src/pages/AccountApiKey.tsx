import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Body1, Button, Field, makeStyles, tokens, Title3 } from '@fluentui/react-components';
import { accountKeyStatus, canManageApiKey, keyRequest } from '@/api/accountApiKey';

const useStyles = makeStyles({
  input: {
    minHeight: '32px',
    paddingInline: '10px',
    borderRadius: tokens.borderRadiusMedium,
    border: '1px solid ' + tokens.colorNeutralStroke1,
    backgroundColor: tokens.colorNeutralBackground1,
    color: tokens.colorNeutralForeground1,
    fontFamily: 'inherit',
    fontSize: 'inherit',
  },
});

export function AccountApiKey({ token, className }: { token: string; className: string }) {
  const inputId = useId();
  const styles = useStyles();
  const field = useRef<HTMLInputElement>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const secure = canManageApiKey();

  async function change(method: 'PUT' | 'DELETE', event?: FormEvent) {
    event?.preventDefault();
    if (!secure || busy || configured === null || !field.current) return;
    const operation = keyRequest(
      token,
      method,
      method === 'PUT' ? field.current.value.trim() : undefined,
    );
    field.current.value = '';
    setError('');
    setBusy(true);
    try {
      setConfigured(await operation);
    } catch (failure) {
      setError(
        failure instanceof Error && failure.constructor === Error
          ? failure.message
          : 'Could not update your API key.',
      );
      setAttempt((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!secure) return;
    const abort = new AbortController();
    setConfigured(null);
    accountKeyStatus(token, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setConfigured(value);
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Could not load API key status.');
      });
    const clear = () => {
      if (field.current) field.current.value = '';
    };
    window.addEventListener('pagehide', clear);
    return () => {
      abort.abort();
      window.removeEventListener('pagehide', clear);
    };
  }, [secure, token, attempt]);

  return (
    <form
      className={className}
      aria-label="Assistant API key"
      autoComplete="off"
      onSubmit={(event) => void change('PUT', event)}
    >
      <Title3 as="h3">Assistant API key</Title3>
      {secure ? (
        <>
          <Body1 role="status">
            {configured === null
              ? error
                ? 'Status unavailable.'
                : 'Loading key status…'
              : configured
                ? 'Personal OpenAI key saved.'
                : 'Add your personal OpenAI key to use Assistant.'}
          </Body1>
          <Field
            label={{
              htmlFor: inputId,
              children: configured ? 'New OpenAI API key' : 'OpenAI API key',
            }}
          >
            <input
              id={inputId}
              className={styles.input}
              ref={field}
              type="password"
              required
              maxLength={4010}
              disabled={busy || configured === null}
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
            />
          </Field>
          <div>
            <Button type="submit" appearance="primary" disabled={busy || configured === null}>
              {configured ? 'Replace API key' : 'Save API key'}
            </Button>{' '}
            {configured && (
              <Button type="button" disabled={busy} onClick={() => void change('DELETE')}>
                Delete API key
              </Button>
            )}
            {configured === null && error && (
              <Button
                type="button"
                onClick={() => {
                  setError('');
                  setAttempt((value) => value + 1);
                }}
              >
                Retry
              </Button>
            )}
          </div>
          {error && <Body1 role="alert">{error}</Body1>}
        </>
      ) : (
        <Body1>Open WFC over HTTPS or localhost to manage your API key.</Body1>
      )}
    </form>
  );
}
