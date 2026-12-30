import { useEffect, useState } from 'react';
import { Card, Title3 } from '@fluentui/react-components';
import { useAuth } from '@/context/AuthContext';
import { readModelInventory } from '@/api/equipmentModel';
import type { ModelGroup, ModelInventory } from '../../../shared/equipmentModel';
import { errorMessage } from './fields';
export function modelStatus(g: ModelGroup, id: string) {
  const link = g.links.find((l) => l.itemId === id) ?? g.links.find((l) => !l.itemId);
  const assigned = link?.current && !link.review && link.objects.length === 1;
  const object = assigned ? link.objects[0] : undefined;
  const status = !link
    ? 'Not searched'
    : (link.reason ??
      (link.review
        ? 'Identity needs review'
        : !link.objects.length
          ? 'Not found'
          : link.objects.length > 1
            ? 'Multiple candidates'
            : link.verified
              ? 'Verified'
              : 'Recognized'));
  const action = object
    ? !link?.itemId && g.items.length > 1
      ? 'Show component'
      : 'Show in 3D'
    : g.point
      ? 'Show location'
      : 'Find in 3D';
  return { link, object, status, action };
}
export function useModelAccess() {
  const { user } = useAuth();
  return Boolean(user?.isAdmin || user?.role === 'engineer' || user?.role === 'technician');
}
export function ModelDetails({ project, id }: { project: string; id: string }) {
  const access = useModelAccess();
  const [data, setData] = useState<ModelInventory>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!access) return;
    const ctrl = new AbortController();
    readModelInventory(project, ctrl.signal)
      .then((result) => {
        if (!ctrl.signal.aborted) setData(result);
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(errorMessage(e));
      });
    return () => ctrl.abort();
  }, [access, project, id]);
  if (!access) return null;
  const group = data?.groups.find((g) => g.items.some((i) => i.id === id));
  const url = '/projects/' + project + '?tab=locator&equipmentId=' + id;
  const view = group && modelStatus(group, id);
  return (
    <Card>
      <Title3 as="h2">Location &amp; 3D</Title3>
      {error ||
        (!data ? (
          'Checking active model…'
        ) : !data.scope ? (
          'No active, ready model. Select a prepared model in Project settings.'
        ) : view ? (
          <>
            <div>
              {view.status} · {view.object?.name} {view.link?.actor}{' '}
              {view.link && new Date(view.link.at).toLocaleString()}
            </div>
            <a href={url + '&focus=' + (view.action === 'Find in 3D' ? 'find' : 'show')}>
              {view.action}
            </a>
            {view.action !== 'Find in 3D' && <a href={url + '&focus=find'}>Find in 3D</a>}
          </>
        ) : (
          'Equipment is not active.'
        ))}
    </Card>
  );
}
