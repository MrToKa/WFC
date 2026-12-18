import { ApiError, request } from './http';
import type {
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
  }: { category?: EquipmentCategory; search?: string; archived?: boolean } = {},
  options?: { signal?: AbortSignal; token?: string },
) {
  const query = new URLSearchParams();
  if (category) query.set('category', category);
  if (search?.trim()) query.set('search', search.trim());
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
  input: EquipmentInput,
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
) {
  const path = root(projectId) + '/suppliers';
  return request<EquipmentSupplier>(
    existing ? path + '/' + encodeURIComponent(existing.id) : path,
    {
      method: existing ? 'PATCH' : 'POST',
      body: existing ? { name, active } : { name },
    },
  );
}
