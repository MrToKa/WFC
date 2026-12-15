import { useState } from 'react';
import { Button, Spinner } from '@fluentui/react-components';
import type { usePathFinder } from './hooks/usePathFinder';

type Props = {
  query: string;
  disabled: boolean;
  readObjects: ReturnType<typeof usePathFinder>['readObjects'];
  onPreview: (objectId: number) => void;
};

/** Mount per query and viewer scope so a late page cannot populate a new search. */
export function LocatorObjectSearch({ query, disabled, readObjects, onPreview }: Props) {
  const [page, setPage] = useState<Awaited<ReturnType<typeof readObjects>>>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function search(cursor: number) {
    if (!query || disabled || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const result = await readObjects(query, cursor);
      if (!result || result.query !== query || result.cursor !== cursor) setFailed(true);
      else setPage(result);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  return <>
    <Button type="button" disabled={!query || disabled || loading} onClick={() => void search(0)}>
      Find model objects
    </Button>
    {loading && <Spinner size="tiny" label="Searching object names…" />}
    {failed && <p role="alert">Could not read model objects. Check the active model and try again.</p>}
    {page && <section aria-label="Model object results" style={{ width: '100%' }}>
      {page.objects.length ? <>
        <strong>Model objects</strong>
        <p>Preview only. To change a location, open its tag, assign a selection and choose Save.</p>
        <ul style={{ paddingInlineStart: 18 }}>
          {page.objects.map(object => <li key={object.objectId}>
            {object.name} · ID {object.objectId}{' '}
            <Button appearance="subtle" size="small" type="button" disabled={disabled || loading}
              aria-label={`Show object ${object.objectId} in 3D`} onClick={() => onPreview(object.objectId)}>
              Show in 3D
            </Button>
          </li>)}
        </ul>
      </> : <p role="status">{page.cursor ? 'No more matching objects.' : 'No model object has this name.'}</p>}
      {page.nextCursor !== null && <Button type="button" disabled={disabled || loading}
        onClick={() => void search(page.nextCursor!)}>Next objects</Button>}
    </section>}
  </>;
}
