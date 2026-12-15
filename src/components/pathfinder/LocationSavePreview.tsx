import { useMemo } from 'react';
import { tokens } from '@fluentui/react-components';
type CableEndpoints = {
  id: string;
  fromLocation?: string | null;
  toLocation?: string | null;
  fromMatch?: { locationId?: string | null };
  toMatch?: { locationId?: string | null };
};

type Target = { name: string; id?: string | null };
type Props = {
  cables?: readonly CableEndpoints[];
  cableId: string;
  targets: Target[];
  calculate: boolean;
  automatic: boolean;
};
const key = (name: string) => name.normalize('NFC').trim().toUpperCase();

export function sharedCableCount(
  cables: readonly CableEndpoints[],
  current: string,
  targets: Target[],
) {
  const names = new Set(targets.map((t) => key(t.name)).filter(Boolean));
  const ids = new Set(targets.map((t) => t.id).filter(Boolean));
  return cables.reduce((count, row) => {
    if (row.id === current) return count;
    const matches =
      [row.fromLocation, row.toLocation].some((name) => name && names.has(key(name))) ||
      [row.fromMatch, row.toMatch].some((match) => match?.locationId && ids.has(match.locationId));
    return matches ? count + 1 : count;
  }, 0);
}

export function LocationSavePreview({ cables, cableId, targets, calculate, automatic }: Props) {
  const signature = JSON.stringify(targets);
  const count = useMemo(
    () => (cables && targets.length ? sharedCableCount(cables, cableId, targets) : null),
    [cables, cableId, signature],
  );
  return (
    <section
      aria-label="Location save impact"
      style={{
        padding: 10,
        borderRadius: 6,
        background: tokens.colorNeutralBackground3,
        overflowWrap: 'anywhere',
      }}
    >
      <strong>Before saving locations</strong>
      <div>{targets.map((t) => t.name).join(' · ')}</div>
      <div>
        {count === null
          ? 'Shared locations can affect other cables.'
          : count === 0
            ? 'No other matches in the loaded project.'
            : count +
              ' other ' +
              (count === 1 ? 'cable shares' : 'cables share') +
              ' these locations in the loaded project.'}{' '}
        The server checks the final scope.
      </div>
      <div>
        {calculate
          ? 'Changed assignments request recalculation for eligible cables.'
          : 'This save requests endpoint assignments only.'}
      </div>
      {calculate && (
        <div>
          {automatic
            ? 'Routing and Design length may update automatically for unprotected cables. Protected routes are retained.'
            : 'No automatic route update is requested.'}
        </div>
      )}
    </section>
  );
}
