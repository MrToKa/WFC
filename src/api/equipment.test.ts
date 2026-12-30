import { afterEach, expect, it, vi } from 'vitest';
import {
  EquipmentCollisionError,
  listEquipment,
  saveEquipment,
  type EquipmentItem,
} from './equipment';
import { ApiError } from './http';

const row: EquipmentItem = {
  id: 'item',
  number: 12,
  version: 3,
  category: 'instruments',
  tag: '=PT+001',
  orderNo: '266DRH',
  projectId: 'site',
  supplierId: 'abb',
  supplierName: 'ABB',
  archived: false,
};
afterEach(() => {
  vi.unstubAllGlobals();
});

it('scopes the query and escapes punctuation in engineering tags', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ items: [row] }));
  vi.stubGlobal('fetch', fetcher);
  await listEquipment('site', { category: 'instruments', search: ' =PT+001 ', archived: true });
  expect(fetcher.mock.calls[0][0]).toMatch(
    /\/projects\/site\/equipment\?category=instruments&search=%3DPT%2B001&archived=true$/,
  );
});

it('sends the reviewed version on edits and distinguishes collisions from stale writes', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: 'Review', peers: [row] }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ error: 'Stale' }, { status: 409 }));
  vi.stubGlobal('fetch', fetcher);
  await expect(saveEquipment('site', row)).rejects.toBeInstanceOf(EquipmentCollisionError);
  await expect(saveEquipment('site', { ...row, orderNo: '00266' }, row)).rejects.toBeInstanceOf(
    ApiError,
  );
  const [url, options] = fetcher.mock.calls[1];
  expect(url).toMatch(/\/projects\/site\/equipment\/item$/);
  expect(options.method).toBe('PATCH');
  expect(JSON.parse(options.body)).toMatchObject({ expectedVersion: 3, orderNo: '00266' });
});
