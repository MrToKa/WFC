import { request } from './http';
import type { ModelCommand, ModelInventory } from '../../shared/equipmentModel';
const path = (p: string) => '/api/projects/' + encodeURIComponent(p) + '/equipment/model';
export const readModelInventory = (p: string, signal?: AbortSignal) =>
  request<ModelInventory>(path(p), { signal });
export const writeModelLinks = (p: string, body: ModelCommand, signal?: AbortSignal) =>
  request<{ saved: number }>(path(p), { method: 'POST', body, signal });
