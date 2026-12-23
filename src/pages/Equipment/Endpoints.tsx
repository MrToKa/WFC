import { useState } from 'react';
import {
  LocationFilled,
  LocationRegular,
  CheckmarkCircleFilled,
  WarningFilled,
} from '@fluentui/react-icons';
import { Button, Tooltip } from '@fluentui/react-components';
import { editConnection } from '@/api/equipmentCables';
import type { Connections, Match, Target, End } from '../../../shared/equipmentCables';
import { categoryLabels, errorMessage } from './fields';

export { useConnections } from './useConnections';
export function LocationMarker({
  match,
  end,
  detail = false,
}: {
  match?: Match;
  end: End;
  detail?: boolean;
}) {
  const loc = match?.location;
  if (!loc) return null;
  const [Icon, color] = (
    {
      Recognized: [LocationFilled, '#1167b1'],
      Verified: [CheckmarkCircleFilled, '#107c41'],
      'Needs review': [WarningFilled, '#bf8500'],
      Unassigned: [LocationRegular, '#767676'],
    } as const
  )[loc.status];
  const description = [loc.reason, loc.actor, loc.at && new Date(loc.at).toLocaleString()]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      <Tooltip content={description} relationship="description">
        <span
          tabIndex={0}
          role="img"
          aria-label={end + ' · ' + loc.status}
          style={{ display: 'inline-flex', verticalAlign: 'middle', marginInlineEnd: 4, color }}
        >
          <Icon aria-hidden fontSize={18} />
        </span>
      </Tooltip>
      {detail && (
        <span>
          {loc.status} · {description}
        </span>
      )}
    </>
  );
}
function url(p: string, i: Target) {
  return (
    '/projects/' +
    p +
    '/equipment/' +
    i.id +
    (new URLSearchParams(window.location.search).get('tab') === 'cable-list'
      ? '?fromCableList=1'
      : '')
  );
}
function label(i: Target) {
  return [categoryLabels[i.category] + ' #' + i.number, i.tag, i.orderNo, i.element, i.description]
    .filter(Boolean)
    .join(' · ');
}
export function EndLink({
  project,
  match,
  text,
}: {
  project: string;
  match?: Match;
  text: string;
}) {
  const item = match?.confirmed ?? (match?.kind === 'Direct' ? match.candidates[0] : undefined);
  if (item)
    return (
      <a href={url(project, item)} title={label(item)} onClick={(e) => e.stopPropagation()}>
        {text}
      </a>
    );
  if (!match?.candidates.length) return <>{text}</>;
  return (
    <details onClick={(e) => e.stopPropagation()}>
      <summary>
        {text} · {match.kind}
      </summary>
      {match.candidates.map((i) => (
        <div key={i.id}>
          <a href={url(project, i)}>{label(i)}</a> · {i.basis}
        </div>
      ))}
    </details>
  );
}
export function Endpoint({
  project,
  connection,
  end,
  edit,
  refresh,
  canShow = false,
}: {
  project: string;
  connection: Connections;
  end: End;
  edit: boolean;
  refresh: () => void;
  canShow?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const m = connection[end];
  const selected = m.confirmed ?? m.stale;
  const save = async (itemId: string, remove = false) => {
    setBusy(true);
    setError('');
    try {
      await editConnection(project, {
        kind: 'confirm',
        itemId,
        cableId: connection.id,
        end,
        token: m.token,
        remove,
      });
      refresh();
    } catch (e) {
      setError(errorMessage(e));
      refresh();
    } finally {
      setBusy(false);
    }
  };
  const options = m.confirmed ? m.candidates.filter((i) => i.id === m.confirmed?.id) : m.candidates;
  return (
    <div>
      <div>
        <LocationMarker match={m} end={end} detail />
        {canShow && m.location?.point && (
          <a
            style={{ marginInlineStart: 8 }}
            href={
              '/projects/' +
              project +
              '?tab=locator&focusCable=' +
              connection.id +
              '&focusEnd=' +
              end
            }
          >
            Show in 3D
          </a>
        )}
      </div>
      <strong>{m.kind}</strong>
      {!m.candidates.length && (
        <div>{m.text.trim() ? 'No matching tag or linked location' : 'Empty endpoint'}</div>
      )}
      {m.stale && <div>Review previous assignment · {label(m.stale)}</div>}
      {options.map((i) => (
        <div key={i.id}>
          <a href={url(project, i)}>Open equipment · {label(i)}</a> · {i.basis}
          {edit && !m.confirmed && (
            <Button size="small" disabled={busy} onClick={() => save(i.id)}>
              Confirm {end} · #{i.number}
            </Button>
          )}
        </div>
      ))}
      {edit && selected && (
        <Button size="small" disabled={busy} onClick={() => save(selected.id, true)}>
          Release {end}
        </Button>
      )}
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
export function Related({ project, connection }: { project: string; connection?: Connections }) {
  return (
    <>
      {connection?.related.map((i) => (
        <div key={i.id}>
          Related · <a href={url(project, i)}>{label(i)}</a> · {i.reason}
        </div>
      ))}
    </>
  );
}
