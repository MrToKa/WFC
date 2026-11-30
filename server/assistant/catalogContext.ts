import { materialAuditPool } from '../services/materialAuditPool.js';
import { ordinaryComponentCondition } from '../materialCad/owners.js';

// Each projection mirrors the active catalog's list, excluding credentials, internal IDs and attachments.
const installation = (table: string) => `SELECT type AS name, manufacturer, part_no AS "partNo",
  left(purpose,120) AS purpose, left(material,120) AS material, left(dimension_mm,120) AS "dimensionMm",
  weight_kg AS "weightKg", left(description,160) AS description, order_measurement AS "orderMeasurement",
  packaging FROM ${table} WHERE obsolete_at IS NULL`;
const catalogs = new Map([
  ['Cable types', `SELECT name, manufacturer, part_no AS "partNo", diameter_mm AS "diameterMm",
    weight_kg_per_m AS "weightKgPerM", left(purpose,120) AS purpose FROM material_cable_types WHERE obsolete_at IS NULL`],
  ['Cable installation materials', installation('material_cable_installation_materials')],
  ['Tray installation material', installation('material_tray_installation_materials')],
  ['Instrument installation material', installation('material_instrument_installation_materials')],
  ['Instrument', installation('material_instruments')],
  ['Trays', `SELECT tray_type AS name, manufacturer, order_number AS "partNo", height_mm AS "heightMm",
    width_mm AS "widthMm", rung_height_mm AS "rungHeightMm", weight_kg_per_m AS "weightKgPerM" FROM material_trays`],
  ['Supports', `SELECT support_type AS name, manufacturer, NULL::text AS "partNo", height_mm AS "heightMm",
    width_mm AS "widthMm", length_mm AS "lengthMm", weight_kg AS "weightKg" FROM material_supports`],
  ['Load curves', `SELECT name, NULL::text AS manufacturer, NULL::text AS "partNo", left(description,160) AS description,
    (SELECT count(*) FROM material_load_curve_points p WHERE p.load_curve_id=c.id) AS "pointCount" FROM material_load_curves c`],
  ['Components', `SELECT c.name, c.manufacturer, c.part_number AS "partNo", f.name AS family, c.component_kind AS kind,
    c.width_mm AS "widthMm", c.height_mm AS "heightMm", c.length_mm AS "lengthMm"
    FROM material_components c JOIN material_product_families f ON c.family_id=f.id WHERE ${ordinaryComponentCondition}`],
]);
export const catalogEndpoints: Record<string, string> = {
  'cable-types': 'Cable types', 'cable-installation-materials': 'Cable installation materials',
  'tray-installation-materials': 'Tray installation material', instruments: 'Instrument',
  'instrument-installation-materials': 'Instrument installation material', trays: 'Trays',
  supports: 'Supports', 'load-curves': 'Load curves', components: 'Components',
};

export async function readCatalogContext(catalog: string, prompt: string) {
  const projection = catalogs.get(catalog);
  if (!projection) throw new Error('Unknown materials catalog');
  const words = [...new Set(prompt.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._/-]+/gu) ?? [])].slice(0, 100);
  const { rows } = await materialAuditPool.query<{ total: number; item: Record<string, unknown> }>(
    `SELECT count(*) OVER()::int AS total, jsonb_strip_nulls(to_jsonb(p)) AS item
     FROM (${projection}) p
     ORDER BY (NULLIF(p."partNo",'') IS NOT NULL AND strpos(lower($1),lower(p."partNo")) > 0) DESC,
       (strpos(lower($1),lower(p.name)) > 0) DESC,
       (NULLIF(p.manufacturer,'') IS NOT NULL AND strpos(lower($1),lower(p.manufacturer)) > 0) DESC,
       (SELECT count(*) FROM unnest($2::text[]) word WHERE strpos(lower(concat_ws(' ',p.name,p.manufacturer,p."partNo")),word)>0) DESC,
       p.name, p.manufacturer, p."partNo"
     LIMIT 12`, [prompt, words],
  );
  // Keep the worker's request bounded even for long, multilingual stored descriptions.
  const records = [];
  let bytes = 0;
  for (const { item } of rows) {
    bytes += Buffer.byteLength(JSON.stringify(item));
    if (bytes > 12000) break;
    records.push(item);
  }
  return { catalog, total: rows[0]?.total ?? 0, records };
}
