import { useMemo, useState } from 'react';
import { Button, Caption1, makeStyles, tokens } from '@fluentui/react-components';

const useStyles = makeStyles({
  root: { display: 'grid', gap: '6px', minWidth: 0 },
  track: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px',
    alignItems: 'center',
    maxHeight: '11rem',
    overflowY: 'auto',
    padding: '3px',
  },
  chip: { minWidth: 0, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' },
  logical: {
    padding: '3px 6px',
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground2,
  },
  tools: { display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' },
});

export function orderedSegments(route: string) {
  const seen = new Map<string, number>();
  return route
    .split('/')
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name, index) => {
      const key = name.normalize('NFC').toUpperCase();
      const occurrence = (seen.get(key) ?? 0) + 1;
      seen.set(key, occurrence);
      return { name, index, occurrence, logical: key === 'SECONDARY' };
    });
}

type Props = { route: string; source: string; onShowTray?: (name: string) => void };
export function RouteSegments(props: Props) {
  return <SegmentList key={props.route} {...props} />;
}
function SegmentList({ route, source, onShowTray }: Props) {
  const styles = useStyles();
  const stops = useMemo(() => orderedSegments(route), [route]);
  const [selected, select] = useState<number | null>(null);
  const [limit, setLimit] = useState(60);
  const [message, setMessage] = useState('');
  const current = selected === null ? null : stops[selected];
  if (!stops.length) return null;
  return (
    <section className={styles.root} aria-label={source + ' segments'}>
      <div className={styles.tools}>
        <strong>{source}</strong>
        <Caption1>{stops.length} segments</Caption1>
        <Button
          size="small"
          onClick={async (e) => {
            const clipboard = e.currentTarget.ownerDocument.defaultView?.navigator.clipboard;
            try {
              if (!clipboard) throw Error();
              await clipboard.writeText(route);
              setMessage('Route copied.');
            } catch {
              setMessage('Clipboard unavailable. Select the full route text to copy it.');
            }
          }}
        >
          Copy route
        </Button>
      </div>
      <div className={styles.track}>
        {stops.slice(0, limit).map((s) => {
          const label =
            s.index + 1 + ' · ' + s.name + (s.occurrence > 1 ? ' (' + s.occurrence + ')' : '');
          return s.logical ? (
            <span
              key={s.index}
              className={styles.logical}
              title="Logical connection, no tray geometry"
            >
              {label}
            </span>
          ) : (
            <Button
              size="small"
              className={styles.chip}
              key={s.index}
              aria-pressed={selected === s.index}
              appearance={selected === s.index ? 'primary' : 'secondary'}
              onClick={() => select(s.index)}
            >
              {label}
            </Button>
          );
        })}
        {limit < stops.length && (
          <Button size="small" onClick={() => setLimit((n) => n + 60)}>
            More segments
          </Button>
        )}
      </div>
      {current && (
        <div className={styles.tools}>
          <Caption1>
            Position {current.index + 1} · {current.name} · occurrence {current.occurrence}
          </Caption1>
          {onShowTray && (
            <Button size="small" onClick={() => onShowTray(current.name)}>
              Show tray in Network
            </Button>
          )}
        </div>
      )}
      {message && <Caption1 role="status">{message}</Caption1>}
    </section>
  );
}
