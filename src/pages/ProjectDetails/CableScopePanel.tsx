import { useEffect, useState } from 'react';
import {
  Button,
  Caption1,
  Field,
  Input,
  Select,
  Spinner,
  tokens,
} from '@fluentui/react-components';
import { ApiError, request } from '@/api/http';
import { scopeStatuses, type CableScope, type ScopeStatus } from '../../../shared/cableScope';

const labels: Record<ScopeStatus, string> = {
  active: 'Active',
  onHold: 'On hold',
  cancelled: 'Cancelled',
};

type Props = { projectId: string; cableId: string; token: string; editable: boolean };

export function CableScopePanel({ projectId, cableId, token, editable }: Props) {
  const path = '/api/projects/' + projectId + '/progress/cables/' + cableId + '/scope';
  const [scope, setScope] = useState<CableScope>();
  const [editing, edit] = useState(false);
  const [status, setStatus] = useState<ScopeStatus>('active');
  const [day, setDay] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [retry, reload] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setError('');
    setScope(undefined);
    edit(false);
    request<CableScope>(path, { token, signal: ctrl.signal })
      .then((value) => {
        if (value.projectId !== projectId || value.cableId !== cableId) throw Error();
        if (!ctrl.signal.aborted) setScope(value);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setError('Could not load reporting scope.');
      });
    return () => ctrl.abort();
  }, [projectId, cableId, path, token, retry]);

  async function save() {
    if (!scope || pending || !editable) return;
    setPending(true);
    setError('');
    try {
      const updated = await request<CableScope>(path, {
        token,
        method: 'PATCH',
        body: { status, effectiveOn: day, reason: reason.trim(), expectedEvent: scope.eventId },
      });
      setScope(updated);
      edit(false);
      setReason('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save reporting scope.');
    } finally {
      setPending(false);
    }
  }
  return (
    <section aria-label="Reporting scope" style={{ display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong>Reporting scope</strong>
        {scope && (
          <>
            <span>
              {labels[scope.status]}
              {scope.effectiveOn && ' · ' + scope.effectiveOn}
            </span>
            {editable && !editing && (
              <Button
                size="small"
                onClick={() => {
                  setStatus(scope.status);
                  setDay(scope.today);
                  setReason('');
                  edit(true);
                }}
              >
                Change scope
              </Button>
            )}
          </>
        )}
        {!scope && !error && <Spinner size="tiny" />}
      </div>
      {scope?.reason && <Caption1 style={{ overflowWrap: 'anywhere' }}>{scope.reason}</Caption1>}
      {error && (
        <div role="alert" style={{ color: tokens.colorPaletteRedForeground1 }}>
          {error}{' '}
          <Button size="small" disabled={pending} onClick={() => reload((v) => v + 1)}>
            Reload scope
          </Button>
        </div>
      )}
      {scope && editing && editable && (
        <>
          <Field label="Scope status">
            <Select
              disabled={pending}
              value={status}
              onChange={(_, d) => setStatus(d.value as ScopeStatus)}
            >
              {scopeStatuses.map((s) => (
                <option key={s} value={s}>
                  {labels[s]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={'Effective from · ' + scope.timeZone} required>
            <Input
              disabled={pending}
              type="date"
              min={scope.effectiveOn ?? undefined}
              max={scope.today}
              value={day}
              onChange={(_, d) => setDay(d.value)}
            />
          </Field>
          <Field label="Reason" required>
            <Input
              disabled={pending}
              maxLength={500}
              value={reason}
              onChange={(_, d) => setReason(d.value)}
            />
          </Field>
          <Caption1>
            {status === 'cancelled'
              ? 'Exclude this cable from progress from the selected date. The cable and its route are retained.'
              : 'Active and on-hold cables count towards progress.'}
          </Caption1>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              appearance="primary"
              disabled={
                pending ||
                !day ||
                day > scope.today ||
                day < (scope.effectiveOn ?? '') ||
                status === scope.status ||
                !reason.trim()
              }
              onClick={save}
            >
              Save scope
            </Button>
            <Button
              disabled={pending}
              onClick={() => {
                edit(false);
                setError('');
              }}
            >
              Discard
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
