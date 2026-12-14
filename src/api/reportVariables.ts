import { request } from './http';
import { resolverRevision, type Catalog } from '../../shared/reportVariables';

export async function getCatalog(token: string) {
  const catalog = await request<Catalog & { resolverRevision: number }>('/api/variables', {
    token,
  });
  if (catalog.resolverRevision !== resolverRevision)
    throw new Error('Refresh the application to use this catalog.');
  return catalog;
}
