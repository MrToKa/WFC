import { expect, it, vi } from 'vitest';
import { catalogEndpoints, readCatalogContext } from './catalogContext.js';
const query = vi.hoisted(() => vi.fn());
vi.mock('../services/materialAuditPool.js', () => ({ materialAuditPool: { query } }));
it.each(Object.entries({
  'cable-types': 'material_cable_types', instruments: 'material_instruments',
  'cable-installation-materials': 'material_cable_installation_materials',
  'tray-installation-materials': 'material_tray_installation_materials',
  'instrument-installation-materials': 'material_instrument_installation_materials',
  trays: 'material_trays', supports: 'material_supports', components: 'material_components', 'load-curves': 'material_load_curves',
}))('reads relevant context from %s with the prompt bound as data', async (endpoint, table) => {
  const item = { name: 'Example' };
  const prompt = "Find Maker's A-123";
  query.mockResolvedValueOnce({ rows: [{ total: 123, item }] });
  expect(await readCatalogContext(catalogEndpoints[endpoint], prompt)).toEqual({ catalog: catalogEndpoints[endpoint], total: 123, records: [item] });
  const [sql, args] = query.mock.lastCall!;
  expect(sql).toContain('FROM ' + table);
  expect(sql).toContain('LIMIT 12');
  expect(sql).not.toContain(prompt);
  expect(args[0]).toBe(prompt);
});
