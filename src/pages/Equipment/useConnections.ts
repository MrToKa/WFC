import { useEffect, useState } from 'react';
import { readConnections } from '@/api/equipmentCables';
import type { Connections } from '../../../shared/equipmentCables';
import { errorMessage } from './fields';
type CableRef = {
  id: string;
  projectId: string;
  fromLocation: string | null;
  toLocation: string | null;
  updatedAt?: string;
};
export function useConnections(cables: CableRef[]) {
  const [reload, setReload] = useState(0);
  const project = cables[0]?.projectId;
  const ids = cables.map((c) => c.id).join(',');
  const signature = JSON.stringify(
    cables.map((c) => [c.projectId, c.id, c.fromLocation, c.toLocation, c.updatedAt]),
  );
  const [data, setData] = useState<{ signature: string; map: Map<string, Connections> }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!ids || !project) {
      setData(undefined);
      setError('');
      return;
    }
    const ctrl = new AbortController();
    setError('');
    readConnections(project, ids.split(','), ctrl.signal)
      .then((rows) => {
        if (!ctrl.signal.aborted) setData({ signature, map: new Map(rows.map((r) => [r.id, r])) });
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) {
          setData(undefined);
          setError(errorMessage(e));
        }
      });
    return () => ctrl.abort();
  }, [ids, project, signature, reload]);
  useEffect(() => {
    if (!project) return;
    const refresh = () => setReload((n) => n + 1);
    window.addEventListener('focus', refresh);
    window.addEventListener('equipment-model-refresh', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('equipment-model-refresh', refresh);
    };
  }, [project]);
  return {
    loading: !!ids && !error && data?.signature !== signature,
    map: data?.signature === signature ? data.map : undefined,
    error,
    refresh: () => setReload((n) => n + 1),
  };
}
