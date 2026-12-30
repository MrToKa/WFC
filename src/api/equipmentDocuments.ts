import { request, downloadFile } from './http';
import type {
  Source,
  EquipmentDocument,
  DocumentChoice,
  Assignment,
} from '../../shared/equipmentDocuments';
const base = (p: string) => '/api/projects/' + encodeURIComponent(p) + '/equipment';
const links = (p: string, item: string) => base(p) + '/' + encodeURIComponent(item) + '/documents';
export const listAssignments = (p: string, item: string, signal: AbortSignal) =>
  request<EquipmentDocument[]>(links(p, item), { signal });
export const documentChoices = (p: string, source: Source, signal: AbortSignal) =>
  request<DocumentChoice[]>(base(p) + '/documents?source=' + source, { signal });
export const assignFiles = (p: string, body: Assignment) =>
  request<{ assigned: number }>(base(p) + '/documents', { method: 'POST', body });
export const detachFile = (p: string, item: string, id: string) =>
  request(links(p, item) + '/' + encodeURIComponent(id), { method: 'DELETE' });
export const downloadAssigned = (
  p: string,
  item: string,
  id: string,
  token: string,
  signal: AbortSignal,
) =>
  downloadFile(
    links(p, item) + '/' + encodeURIComponent(id) + '/download',
    token,
    'Document not available.',
    signal,
  );
