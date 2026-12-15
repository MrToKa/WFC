import { useEffect, useState, type RefObject } from 'react';
import { Button, makeStyles, tokens } from '@fluentui/react-components';

export const useWorkbenchStyles = makeStyles({
  header: {
    position: 'sticky',
    '@media (max-width: 639px), (max-height: 580px)': { position: 'static' },
    top: '-1rem',
    zIndex: 3,
    background: tokens.colorNeutralBackground1,
    paddingBlock: '6px',
    borderBottom: '1px solid ' + tokens.colorNeutralStroke2,
  },
  tabs: {
    justifyContent: 'space-between',
    '& [role="tab"]': { paddingInline: '4px', minWidth: 0, fontSize: tokens.fontSizeBase200 },
  },
  status: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px',
    marginBlock: '4px',
    fontSize: tokens.fontSizeBase100,
    lineHeight: '16px',
    color: tokens.colorNeutralForeground2,
    '& span': {
      background: tokens.colorNeutralBackground3,
      borderRadius: tokens.borderRadiusMedium,
      padding: '1px 5px',
    },
    '& [data-tone="ok"]': {
      background: tokens.colorStatusSuccessBackground1,
      color: tokens.colorStatusSuccessForeground1,
    },
    '& [data-tone="attention"]': {
      background: tokens.colorStatusWarningBackground1,
      color: tokens.colorStatusWarningForeground1,
    },
  },
  group: {
    borderTop: '1px solid ' + tokens.colorNeutralStroke2,
    paddingTop: '10px',
    margin: 0,
    fontSize: tokens.fontSizeBase300,
    color: tokens.colorBrandForeground1,
  },
  tools: { display: 'flex', gap: '4px', flexWrap: 'wrap', '& button': { minWidth: 0 } },
  legend: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '4px 10px',
    fontSize: tokens.fontSizeBase200,
    '& i': {
      display: 'inline-block',
      width: '9px',
      height: '9px',
      marginRight: '4px',
      borderRadius: '50%',
      border: '1px solid #0004',
    },
  },
});

export function RoutingStatus({
  model,
  network,
  ready,
  job,
  result,
}: {
  model: string;
  network?: string;
  ready: boolean;
  job: string;
  result: string;
}) {
  const styles = useWorkbenchStyles();
  const storage =
    network === 'stored-current'
      ? 'Saved'
      : network === 'stored-needs-update'
        ? 'Outdated'
        : network === 'missing'
          ? 'Missing'
          : network === 'loading'
            ? 'Checking'
            : network === 'unavailable'
              ? 'Unavailable'
              : 'Unchecked';
  return (
    <div className={styles.status} aria-label="Routing status" role="group" aria-live="polite">
      <span data-tone={model === 'ready' ? 'ok' : 'attention'}>Model · {model}</span>
      <span
        data-tone={
          storage === 'Saved'
            ? 'ok'
            : storage === 'Missing' || storage === 'Outdated'
              ? 'attention'
              : undefined
        }
      >
        Network · {storage}
      </span>
      <span data-tone={ready ? 'ok' : undefined}>
        Readiness · {ready ? 'Ready' : network ? 'Check required' : 'Unverified'}
      </span>
      <span>Job · {job}</span>
      <span data-tone={result === 'Review required' ? 'attention' : undefined}>
        Result · {result}
      </span>
    </div>
  );
}

export function FullscreenButton({ host }: { host: RefObject<HTMLElement | null> }) {
  const [active, setActive] = useState(false),
    [available, setAvailable] = useState(false),
    [error, setError] = useState(false);
  useEffect(() => {
    const doc = host.current?.ownerDocument;
    if (!doc) return;
    setAvailable(Boolean(doc.fullscreenEnabled && doc.documentElement.requestFullscreen));
    const update = () => setActive(Boolean(doc.fullscreenElement));
    update();
    doc.addEventListener('fullscreenchange', update);
    return () => doc.removeEventListener('fullscreenchange', update);
  }, [host]);
  return (
    <>
      <Button
        size="small"
        disabled={!available}
        onClick={async () => {
          const doc = host.current?.ownerDocument;
          if (!doc) return;
          setError(false);
          try {
            if (doc.fullscreenElement) await doc.exitFullscreen();
            else await doc.documentElement.requestFullscreen();
          } catch {
            setError(true);
          }
        }}
      >
        {active ? 'Exit fullscreen' : available ? 'Fullscreen' : 'Fullscreen unavailable'}
      </Button>
      {error && <span role="alert">Fullscreen was blocked by the browser.</span>}
    </>
  );
}

export function RoutingLegend() {
  const styles = useWorkbenchStyles();
  return (
    <div className={styles.legend} role="group" aria-label="Route legend">
      {Object.entries({
        Cable: '#ffe600',
        Tray: '#ff9a18',
        From: '#279653',
        To: '#2371ce',
        Conflict: '#d13438',
      }).map(([name, background]) => (
        <span key={name}>
          <i style={{ background }} />
          {name}
        </span>
      ))}
    </div>
  );
}
