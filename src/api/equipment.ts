import type { ColumnConfig, ImportOptions, ImportReview, Scope } from '../../shared/equipmentExcel';
import { readStoredToken } from './session';
import { ApiError, request, downloadFile } from './http';
import type {
  MountDecision,
  MountOption,
  RackAssignment,
  EquipmentCategory,
  EquipmentChange,
  EquipmentConfirmation,
  EquipmentInput,
  EquipmentItem,
  EquipmentSupplier,
} from '../../shared/equipment';

export { equipmentCategories } from '../../shared/equipment';
export type {
  EquipmentCategory,
  EquipmentChange,
  EquipmentConfirmation,
  EquipmentInput,
  EquipmentItem,
  EquipmentSupplier,
};

const root = (projectId: string) => '/api/projects/' + encodeURIComponent(projectId) + '/equipment';
const itemPath = (projectId: string, id: string) => root(projectId) + '/' + encodeURIComponent(id);

export interface EquipmentList {
  cableCounts?: import('../../shared/equipmentCables').CableCounts;
  directory?: MountOption[];
  config?: ColumnConfig;
  canExport?: boolean;
  items: EquipmentItem[];
  suppliers: EquipmentSupplier[];
  canEdit: boolean;
}

export function listEquipment(
  projectId: string,
  {
    category,
    search,
    archived,
    directory,
    fieldsFor,
  }: {
    category?: EquipmentCategory;
    search?: string;
    archived?: boolean;
    directory?: boolean;
    fieldsFor?: EquipmentCategory;
  } = {},
  options?: { signal?: AbortSignal; token?: string },
) {
  const query = new URLSearchParams();
  if (category) query.set('category', category);
  if (search?.trim()) query.set('search', search.trim());
  if (fieldsFor) query.set('fieldsFor', fieldsFor);
  if (directory) query.set('directory', 'true');
  if (archived) query.set('archived', 'true');
  return request<EquipmentList>(root(projectId) + (query.size ? '?' + query : ''), options);
}

export const getEquipment = (projectId: string, id: string) =>
  request<EquipmentItem>(itemPath(projectId, id));

export const getEquipmentHistory = (projectId: string, id: string) =>
  request<EquipmentChange[]>(itemPath(projectId, id) + '/history');

export const getEquipmentCategoryHistory = (projectId: string, category: EquipmentCategory) =>
  request<EquipmentChange[]>(root(projectId) + '/history?category=' + category);

export class EquipmentCollisionError extends Error {
  constructor(public peers: EquipmentItem[]) {
    super('Review and confirm each element with this tag and order number.');
  }
}

export async function saveEquipment(
  projectId: string,
  input: EquipmentInput & {
    correction?: boolean;
    schemaVersion?: number;
    mountDecision?: MountDecision;
  },
  existing?: EquipmentItem,
  confirmations?: EquipmentConfirmation[],
) {
  try {
    return await request<EquipmentItem>(
      existing ? itemPath(projectId, existing.id) : root(projectId),
      {
        method: existing ? 'PATCH' : 'POST',
        body: { ...input, expectedVersion: existing?.version, confirmations },
      },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      const peers = (error.conflict as { peers?: EquipmentItem[] } | null)?.peers;
      if (
        Array.isArray(peers) &&
        peers.length &&
        peers.every((row) => row?.projectId === projectId)
      ) {
        throw new EquipmentCollisionError(peers);
      }
    }
    throw error;
  }
}

export function saveEquipmentSupplier(
  projectId: string,
  name: string,
  existing?: EquipmentSupplier,
  active = existing?.active ?? true,
  own = existing?.own ?? false,
) {
  const path = root(projectId) + '/suppliers';
  return request<EquipmentSupplier>(
    existing ? path + '/' + encodeURIComponent(existing.id) : path,
    {
      method: existing ? 'PATCH' : 'POST',
      body: existing ? { name, active, own } : { name, own },
    },
  );
}

export function saveAssembly(
  projectId: string,
  input: import('../../shared/equipment').AssemblyRequest,
) {
  return request<EquipmentItem[]>(root(projectId) + '/assemblies', { method: 'POST', body: input });
}

export function assignRack(projectId: string, input: RackAssignment) {
  return request<EquipmentItem[]>(root(projectId) + '/rack-assignments', {
    method: 'POST',
    body: input,
  });
}
export function saveColumns(
  project: string,
  category: EquipmentCategory,
  { fields, version }: ColumnConfig,
) {
  return request<ColumnConfig>(root(project) + '/columns', {
    method: 'POST',
    body: { category, fields, version },
  });
}
export function equipmentDownload(
  project: string,
  category: EquipmentCategory,
  template: boolean,
  scope: Scope & { rackId?: string; revisionId?: string } = {},
) {
  return downloadFile(
    root(project) +
      (template ? '/template?' : '/export?') +
      new URLSearchParams({ category, ...scope }),
    readStoredToken() ?? '',
    'Could not download workbook.',
  );
}
export function importWorkbook(
  project: string,
  category: EquipmentCategory,
  file: File,
  options: ImportOptions,
  token?: string,
) {
  const form = new FormData();
  form.append('file', file);
  form.append('category', category);
  form.append('options', JSON.stringify(options));
  if (token) form.append('token', token);
  return request<ImportReview>(root(project) + '/import/' + (token ? 'commit' : 'preview'), {
    method: 'POST',
    body: form,
  });
}

import type {
  Revision,
  RevisionInput,
  RevisionPreview,
  Snapshot,
} from '../../shared/equipmentRevisions';
export function listRevisions(project: string, category: EquipmentCategory) {
  return request<Revision[]>(root(project) + '/revisions?category=' + category);
}
export function readRevision(project: string, category: EquipmentCategory, id: string) {
  return request<Snapshot>(root(project) + '/revisions?' + new URLSearchParams({ category, id }));
}
export function previewRevision(project: string, category: EquipmentCategory) {
  return request<RevisionPreview>(root(project) + '/revisions/preview', {
    method: 'POST',
    body: { category },
  });
}
export function publishRevision(
  project: string,
  category: EquipmentCategory,
  input: RevisionInput,
  token: string,
) {
  return request<Revision>(root(project) + '/revisions', {
    method: 'POST',
    body: { category, ...input, token },
  });
}
