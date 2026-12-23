import type { CableAction, CableSection, Connections } from '../../shared/equipmentCables';
import { request, downloadFile } from './http';
import { readStoredToken } from './session';
const projectPath = (p: string) => '/api/projects/' + encodeURIComponent(p);
const root = (p: string) => projectPath(p) + '/equipment/cables';
export function readCableSection(p: string, id: string, signal: AbortSignal) {
  return request<CableSection>(root(p) + '?itemId=' + encodeURIComponent(id), { signal });
}
export async function readConnections(p: string, ids: string[], signal: AbortSignal) {
  // Status filters can span the entire project. Bound the number of concurrent reads.
  const rows: Connections[] = [];
  for (let offset = 0; offset < ids.length; offset += 800) {
    const batches: Promise<Connections[]>[] = [];
    for (let n = offset; n < Math.min(offset + 800, ids.length); n += 200)
      batches.push(
        request<Connections[]>(
          root(p) + '?ids=' + encodeURIComponent(ids.slice(n, n + 200).join(',')),
          { signal },
        ),
      );
    rows.push(...(await Promise.all(batches)).flat());
  }
  return rows;
}
export function editConnection(p: string, body: CableAction) {
  return request(root(p), { method: 'POST', body });
}
export function exportEquipmentCables(p: string, id: string) {
  return downloadFile(
    projectPath(p) + '/cables/export?equipmentId=' + encodeURIComponent(id),
    readStoredToken() ?? '',
    'Could not export linked cables.',
  );
}
